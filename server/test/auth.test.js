// File: server/test/auth.test.js
// Characterization of the three authentication routes, and of the two recovery paths, now
// removed: each test freezes what the server answers today, defects included, and a test that
// freezes a defect names its finding.
// Each login test seeds its own account. The logins whose body the route refuses, a field missing
// or not a string, are sent in login-input.test.js to a server launched as a separate process.
// The tests of the block move a mocked clock (Date only, through the mock of node:test) and give
// the real one back before they wait for a write that the server does after it has answered.

import test, { before, after } from "node:test"
import assert from "node:assert/strict"
import bcrypt from "bcrypt"
import jwt from "jsonwebtoken"
import { eventually, login, openDb, seedUser, startApp } from "./helpers.js"

const wrongPassword = "Wrong-Passw0rd!"
const newPassword = "Renewed-Passw0rd!"
// Unknown account or wrong password: one status and one body. The time of the answer and the
// block, which only an existing account reaches, still tell whether the account exists.
const refused = { status: 401, body: { error: "Identifiant ou mot de passe incorrect" } }
const blocked = { status: 403, body: { error: "Compte bloqué temporairement" } }
const failureLog = { status: "failure", reason: "bad password", ip: "127.0.0.1" }
const blockedLog = { status: "blocked", reason: "account blocked", ip: "127.0.0.1" }
const unauthenticated = { status: 401, body: { error: "Non authentifié" } }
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

test("POST /api/auth/login answers 200 for a body sent as an HTML form", async () => {
    const user = await seedUser(app)
    const response = await app.request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ identifier: user.username, password: user.password }).toString()
    })
    const { status, body: { token, ...body } } = await answer(response)
    assert.equal(status, 200)
    assert.equal(body.user.id, user.id)
    assert.equal(jwt.verify(token, app.jwtSecret).username, user.username)
})

test("POST /api/auth/login answers 401 with the common refusal on an unknown identifier", async () => {
    const response = await post("/api/auth/login", { identifier: "nobody", password: wrongPassword })
    assert.deepEqual(await answer(response), refused)
})

test("POST /api/auth/login answers 401 with the common refusal on a wrong password and writes the counter and the access log", async () => {
    const user = await seedUser(app)
    const response = await post("/api/auth/login", { identifier: user.username, password: wrongPassword })
    assert.deepEqual(await answer(response), refused)

    const { failed_attempts, is_blocked, blocked_until } = await account(user.id)
    assert.deepEqual({ failed_attempts, is_blocked, blocked_until }, { failed_attempts: 1, is_blocked: 0, blocked_until: null })
    // The server answers without waiting for the access log.
    await eventually(async () => assert.deepEqual(await accessLogs(user.id), [failureLog]))
})

test("POST /api/auth/login answers the same status and body for an unknown account and a wrong password", async () => {
    const user = await seedUser(app)
    const unknown = await answer(await post("/api/auth/login", { identifier: `${user.username}-unknown`, password: wrongPassword }))
    const wrong = await answer(await post("/api/auth/login", { identifier: user.username, password: wrongPassword }))
    assert.deepEqual(unknown, wrong)
})

test("POST /api/auth/login answers 403 on the fifth failure, then on the right password, and logs that refusal", async () => {
    const user = await seedUser(app)
    const failures = []
    for (let attempt = 1; attempt <= 5; attempt++) {
        const response = await post("/api/auth/login", { identifier: user.username, password: wrongPassword })
        failures.push(await answer(response))
    }
    // The fifth failure blocks the account and is answered as a block.
    assert.deepEqual(failures, [...Array(4).fill(refused), blocked])
    const { failed_attempts, is_blocked, blocked_until } = await account(user.id)
    assert.deepEqual({ failed_attempts, is_blocked }, { failed_attempts: 5, is_blocked: 1 })
    assert.ok(new Date(blocked_until) > new Date(), "the block does not end in the future")

    // The next attempt is refused, even with the right password, and leaves an access log.
    const next = await post("/api/auth/login", { identifier: user.username, password: user.password })
    assert.deepEqual(await answer(next), blocked)
    await eventually(async () => assert.deepEqual(await accessLogs(user.id), [...Array(5).fill(failureLog), blockedLog]))
})

// Five failures at the time the clock shows: the fifth blocks the account.
const failFiveTimes = async (user) => {
    for (let attempt = 1; attempt <= 5; attempt++) {
        await answer(await post("/api/auth/login", { identifier: user.username, password: wrongPassword }))
    }
}

test("POST /api/auth/login blocks the account for one hour from the fifth failure", async (t) => {
    const user = await seedUser(app)
    const start = Date.now()
    t.mock.timers.enable({ apis: ["Date"], now: start })
    await failFiveTimes(user)
    assert.equal((await account(user.id)).blocked_until, new Date(start + oneHour).toISOString())

    // One millisecond before its end, the block refuses the right password; at its end, it lets it in.
    t.mock.timers.setTime(start + oneHour - 1)
    assert.deepEqual(await answer(await post("/api/auth/login", { identifier: user.username, password: user.password })), blocked)
    t.mock.timers.setTime(start + oneHour)
    assert.equal((await answer(await post("/api/auth/login", { identifier: user.username, password: user.password }))).status, 200)
})

test("POST /api/auth/login counts a failure after the end of a block as the first one", async (t) => {
    const user = await seedUser(app)
    const start = Date.now()
    t.mock.timers.enable({ apis: ["Date"], now: start })
    await failFiveTimes(user)

    t.mock.timers.setTime(start + oneHour)
    const response = answer(await post("/api/auth/login", { identifier: user.username, password: wrongPassword }))
    // The ended block is lifted before the failure is counted: one failure, no block.
    const { failed_attempts, is_blocked, blocked_until } = await account(user.id)
    assert.deepEqual({ failed_attempts, is_blocked, blocked_until }, { failed_attempts: 1, is_blocked: 0, blocked_until: null })
    assert.deepEqual(await response, refused)
})

test("POST /api/auth/login clears the counter and an ended block on a successful login", async (t) => {
    const user = await seedUser(app)
    const start = Date.now()
    t.mock.timers.enable({ apis: ["Date"], now: start })
    await failFiveTimes(user)

    t.mock.timers.setTime(start + oneHour)
    const response = await post("/api/auth/login", { identifier: user.username, password: user.password })
    assert.equal((await answer(response)).status, 200)
    // The server answers before it resets the account: the real clock is back for the wait.
    t.mock.timers.reset()
    await eventually(async () => {
        const { failed_attempts, is_blocked, blocked_until } = await account(user.id)
        assert.deepEqual({ failed_attempts, is_blocked, blocked_until }, { failed_attempts: 0, is_blocked: 0, blocked_until: null })
    })
})

test("POST /api/auth/logout answers 204 without a session", async () => {
    const response = await app.request("/api/auth/logout", { method: "POST" })
    // A stateless logout, as the API's: the client forgets its token, which stays valid until it
    // expires. It was 500, req.session.destroy() being called without a session middleware (CLI-021).
    assert.equal(response.status, 204)
    assert.equal(await response.text(), "")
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

// The password recovery by e-mail is gone (CLI-022): its two paths answer 401 without a token, as
// every unknown path under the API prefix does behind the guard of the data routes.

test("POST /api/auth/recover answers 401 without a token", async () => {
    const user = await seedUser(app)
    const response = await post("/api/auth/recover", { email: user.email })
    assert.deepEqual(await answer(response), unauthenticated)
})

test("POST /api/auth/recover answers 401 without a token and writes no reset token", async () => {
    const user = await seedUser(app)
    const response = await post("/api/auth/recover", { email: user.email })
    assert.deepEqual(await answer(response), unauthenticated)

    const { reset_token, reset_token_expires } = await account(user.id)
    assert.deepEqual({ reset_token, reset_token_expires }, { reset_token: null, reset_token_expires: null })
})

test("POST /api/auth/recover answers 401 for an unknown address too", async () => {
    const response = await post("/api/auth/recover", { email: "nobody@example.invalid" })
    assert.deepEqual(await answer(response), unauthenticated)
})

test("POST /api/auth/recover and POST /api/auth/reset answer 404 with a token and write no reset token", async () => {
    const user = await seedUser(app)
    const headers = { Authorization: `Bearer ${await login(app, user)}` }
    for (const [route, json] of [["/api/auth/recover", { email: user.email }], ["/api/auth/reset", { token: "any-token", newPassword }]]) {
        const response = await app.request(route, { method: "POST", json, headers })
        // The answer of any unknown path under the API prefix.
        assert.deepEqual(await answer(response), { status: 404, body: { error: "Route d'API inconnue" } }, route)
    }
    assert.equal((await account(user.id)).reset_token, null)
})

test("POST /api/auth/reset answers 401 on a weak password", async () => {
    const response = await post("/api/auth/reset", { token: "any-token", newPassword: "weak" })
    assert.deepEqual(await answer(response), unauthenticated)
})

test("POST /api/auth/reset answers 401 on an unknown token", async () => {
    const response = await post("/api/auth/reset", { token: "unknown-token", newPassword })
    assert.deepEqual(await answer(response), unauthenticated)
})

test("POST /api/auth/reset answers 401 and keeps the password hash for a stored token", async () => {
    const user = await seedUser(app)
    // A token that the removed recovery could have stored, valid for one more hour.
    const expires = new Date(Date.now() + oneHour).toISOString()
    await accounts.run("UPDATE users SET reset_token = ?, reset_token_expires = ? WHERE id = ?", ["synthetic-reset-token", expires, user.id])
    const before = await account(user.id)

    const response = await post("/api/auth/reset", { token: "synthetic-reset-token", newPassword })
    assert.deepEqual(await answer(response), unauthenticated)

    const { password_hash, reset_token, reset_token_expires } = await account(user.id)
    assert.deepEqual({ password_hash, reset_token, reset_token_expires }, {
        password_hash: before.password_hash,
        reset_token: "synthetic-reset-token",
        reset_token_expires: expires
    })
    assert.equal(await bcrypt.compare(user.password, password_hash), true)
})
