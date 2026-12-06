// File: server/test/auth.test.js
// Characterization of the five authentication routes: each test freezes what the server answers
// today, defects included, and a test that freezes a defect names its finding.
// Each login test seeds its own account. No test sends a login without a password: the rejection
// it causes in the login handler is not handled and would stop the test process.

import test, { before, after } from "node:test"
import assert from "node:assert/strict"
import bcrypt from "bcrypt"
import jwt from "jsonwebtoken"
import { eventually, login, openDb, seedUser, startApp } from "./helpers.js"

const wrongPassword = "Wrong-Passw0rd!"
const newPassword = "Renewed-Passw0rd!"
const failureLog = { status: "failure", reason: "bad password", ip: "127.0.0.1" }
const noMailService = { error: "Service d'envoi d'e-mail non configuré (RESEND_API_KEY manquant)" }
const oneHour = 60 * 60 * 1000

let app
let accounts // second connection to the accounts database, to read what the server wrote

before(async () => {
    app = await startApp()
    accounts = await openDb(app.adminDbPath)
})

after(async () => {
    if (accounts) await accounts.close()
    if (app) await app.stop()
})

const post = (route, json) => app.request(route, { method: "POST", json })

const answer = async (response) => ({ status: response.status, body: await response.json() })

const account = (id) => accounts.get("SELECT * FROM users WHERE id = ?", [id])

const accessLogs = (id) => accounts.all("SELECT status, reason, ip FROM access_logs WHERE user_id = ? ORDER BY id", [id])

test("POST /api/auth/login answers 200 with a token and the account", async () => {
    const user = await seedUser(app)
    // By e-mail address here; every other login of this file goes by username.
    const response = await post("/api/auth/login", { identifier: user.email, password: user.password })
    const { status, body: { token, ...body } } = await answer(response)
    assert.equal(status, 200)
    assert.deepEqual(body, {
        success: true,
        user: { id: user.id, username: user.username, role: "user", last_session: null }
    })
    const { iat, exp, ...claims } = jwt.verify(token, app.jwtSecret)
    assert.deepEqual(claims, { id: user.id, username: user.username, role: "user" })
    assert.equal(exp - iat, 7 * 24 * 60 * 60)
})

test("POST /api/auth/login answers 401 on an unknown identifier", async () => {
    const response = await post("/api/auth/login", { identifier: "nobody", password: wrongPassword })
    assert.deepEqual(await answer(response), { status: 401, body: { error: "Utilisateur non trouvé" } })
})

test("POST /api/auth/login answers 401 on a wrong password and writes the counter and the access log", async () => {
    const user = await seedUser(app)
    const response = await post("/api/auth/login", { identifier: user.username, password: wrongPassword })
    assert.deepEqual(await answer(response), { status: 401, body: { error: "Mot de passe incorrect" } })

    const { failed_attempts, is_blocked, blocked_until } = await account(user.id)
    assert.deepEqual({ failed_attempts, is_blocked, blocked_until }, { failed_attempts: 1, is_blocked: 0, blocked_until: null })
    // The server answers without waiting for the access log.
    await eventually(async () => assert.deepEqual(await accessLogs(user.id), [failureLog]))
})

test("POST /api/auth/login answers 401 on the fifth failure then 403 (defect CLI-020)", async () => {
    const user = await seedUser(app)
    const failures = []
    for (let attempt = 1; attempt <= 5; attempt++) {
        const response = await post("/api/auth/login", { identifier: user.username, password: wrongPassword })
        failures.push(await answer(response))
    }
    // The fifth failure blocks the account, yet it is answered like the first four: the handler
    // reads the account again through findUser(user.id), which searches by username or e-mail,
    // finds no row, and so does not see the block it has just written.
    assert.deepEqual(failures, Array(5).fill({ status: 401, body: { error: "Mot de passe incorrect" } }))
    const { failed_attempts, is_blocked, blocked_until } = await account(user.id)
    assert.deepEqual({ failed_attempts, is_blocked }, { failed_attempts: 5, is_blocked: 1 })
    assert.ok(new Date(blocked_until) > new Date(), "the block does not end in the future")

    // The next attempt is refused, even with the right password, and leaves no access log.
    const next = await post("/api/auth/login", { identifier: user.username, password: user.password })
    assert.deepEqual(await answer(next), { status: 403, body: { error: "Compte bloqué temporairement" } })
    await eventually(async () => assert.deepEqual(await accessLogs(user.id), Array(5).fill(failureLog)))
})

test("POST /api/auth/logout answers 500 without a session middleware (defect CLI-021)", async () => {
    const response = await app.request("/api/auth/logout", { method: "POST" })
    // The handler calls req.session.destroy() and no middleware sets req.session: the error page
    // of Express comes back, with the stack of the error since NODE_ENV is not "production".
    assert.equal(response.status, 500)
    assert.match(response.headers.get("content-type"), /^text\/html/)
    assert.match(await response.text(), /TypeError: Cannot read properties of undefined \(reading &#39;destroy&#39;\)/)
})

test("GET /api/auth/me answers 401 without a token", async () => {
    const response = await app.request("/api/auth/me")
    assert.deepEqual(await answer(response), { status: 401, body: { error: "Non authentifié" } })
})

test("GET /api/auth/me answers 401 on a malformed token", async () => {
    const response = await app.request("/api/auth/me", { headers: { Authorization: "Bearer not-a-token" } })
    assert.deepEqual(await answer(response), { status: 401, body: { error: "Token invalide ou expiré" } })
})

test("GET /api/auth/me answers 200 with the account", async () => {
    const user = await seedUser(app)
    const token = await login(app, user)
    // The login is answered before the last session is written.
    const { last_session } = await eventually(async () => {
        const row = await account(user.id)
        assert.notEqual(row.last_session, null)
        return row
    })
    const response = await app.request("/api/auth/me", { headers: { Authorization: `Bearer ${token}` } })
    assert.deepEqual(await answer(response), {
        status: 200,
        body: { id: user.id, username: user.username, role: "user", last_session }
    })
})

test("POST /api/auth/recover answers 501 without RESEND_API_KEY", async () => {
    const user = await seedUser(app)
    const response = await post("/api/auth/recover", { email: user.email })
    assert.deepEqual(await answer(response), { status: 501, body: noMailService })
})

test("POST /api/auth/recover writes a reset token for a known address", async () => {
    const user = await seedUser(app)
    const sent = Date.now()
    const response = await post("/api/auth/recover", { email: user.email })
    const answered = Date.now()
    assert.deepEqual(await answer(response), { status: 501, body: noMailService })

    // The token is stored although no e-mail carries it; it expires one hour later, in ISO form.
    const { reset_token, reset_token_expires } = await account(user.id)
    assert.match(reset_token, /^[0-9a-f]{64}$/)
    const expires = Date.parse(reset_token_expires)
    assert.equal(new Date(expires).toISOString(), reset_token_expires)
    assert.ok(expires >= sent + oneHour && expires <= answered + oneHour, `unexpected expiry: ${reset_token_expires}`)
})

test("POST /api/auth/recover answers 501 for an unknown address too", async () => {
    const response = await post("/api/auth/recover", { email: "nobody@example.invalid" })
    assert.deepEqual(await answer(response), { status: 501, body: noMailService })
})

test("POST /api/auth/reset answers 400 on a weak password", async () => {
    const response = await post("/api/auth/reset", { token: "any-token", newPassword: "weak" })
    assert.deepEqual(await answer(response), { status: 400, body: { error: "Mot de passe trop faible" } })
})

test("POST /api/auth/reset answers 400 on an unknown token", async () => {
    const response = await post("/api/auth/reset", { token: "unknown-token", newPassword })
    assert.deepEqual(await answer(response), { status: 400, body: { error: "Token invalide ou expiré" } })
})

test("POST /api/auth/reset answers 200 and replaces the hash with a token that expired at 00:00 UTC today (defect CLI-022)", async () => {
    const user = await seedUser(app)
    const { password_hash: previousHash } = await account(user.id)
    // The expiry is stored as an ISO string and compared, as text, with CURRENT_TIMESTAMP
    // ("YYYY-MM-DD HH:MM:SS"): on the same day the "T" sorts after the space, so a token that
    // expired at midnight UTC is accepted until the end of the day.
    const expires = `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`
    await accounts.run("UPDATE users SET reset_token = ?, reset_token_expires = ? WHERE id = ?", ["synthetic-reset-token", expires, user.id])

    const response = await post("/api/auth/reset", { token: "synthetic-reset-token", newPassword })
    assert.deepEqual(await answer(response), { status: 200, body: { success: true } })

    const { password_hash, reset_token, reset_token_expires } = await account(user.id)
    assert.notEqual(password_hash, previousHash)
    assert.equal(await bcrypt.compare(newPassword, password_hash), true)
    assert.deepEqual({ reset_token, reset_token_expires }, { reset_token: null, reset_token_expires: null })
})
