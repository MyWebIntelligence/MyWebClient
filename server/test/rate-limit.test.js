// File: server/test/rate-limit.test.js
// The fixed window limiter of security.js, under a clock the tests move, and its place in the
// application: on the login only, before the authentication routes, so that a refused attempt
// reaches neither bcrypt nor the accounts database. startApp() sets a ceiling high enough for the
// rest of the suite, which logs in from 127.0.0.1 alone; this file is the only one that lowers it.

import test, { before, after } from "node:test"
import assert from "node:assert/strict"
import { createRateLimiter } from "../src/security.js"
import { eventually, openDb, seedUser, startApp } from "./helpers.js"

const tooMany = { error: "Trop de tentatives, réessayer plus tard" }

// Calls the middleware with a request from `ip`, and tells what it did: passed to the next
// middleware, or answered with a status, headers and a JSON body.
const call = (limiter, ip) => {
    const outcome = { passed: false, status: undefined, headers: {}, body: undefined }
    const res = {
        setHeader: (name, value) => { outcome.headers[name.toLowerCase()] = value },
        status: (code) => {
            outcome.status = code
            return res
        },
        json: (body) => {
            outcome.body = body
            return res
        }
    }
    limiter({ ip }, res, () => { outcome.passed = true })
    return outcome
}

test("createRateLimiter allows max requests per window then answers 429", () => {
    let now = 0
    const limiter = createRateLimiter({ windowMs: 60000, max: 3, now: () => now })
    for (let i = 0; i < 3; i++) {
        assert.equal(call(limiter, "192.0.2.1").passed, true, `request ${i + 1}`)
    }
    now = 15000
    assert.deepEqual(call(limiter, "192.0.2.1"), { passed: false, status: 429, headers: { "retry-after": "45" }, body: tooMany })
    now = 59999
    assert.deepEqual(call(limiter, "192.0.2.1").headers, { "retry-after": "1" })
    // Each address has a window of its own.
    assert.equal(call(limiter, "192.0.2.2").passed, true)
})

test("createRateLimiter forgets a key once its window has passed", () => {
    let now = 0
    const limiter = createRateLimiter({ windowMs: 1000, max: 2, now: () => now })
    call(limiter, "192.0.2.1")
    call(limiter, "192.0.2.1")
    now = 999
    assert.equal(call(limiter, "192.0.2.1").status, 429)
    now = 1000
    // A new window opens for the address, with its whole allowance.
    assert.equal(call(limiter, "192.0.2.1").passed, true)
    assert.equal(call(limiter, "192.0.2.1").passed, true)
    assert.equal(call(limiter, "192.0.2.1").status, 429)
    assert.equal(limiter.size(), 1)
    // The window of the first address has passed when another one comes: its entry is dropped.
    now = 2500
    call(limiter, "192.0.2.2")
    assert.equal(limiter.size(), 1)
})

test("createRateLimiter reopens a window that has passed, or that opened later than now, after the clock went back", () => {
    let now = 3600000
    const limiter = createRateLimiter({ windowMs: 60000, max: 3, now: () => now })
    call(limiter, "192.0.2.1")
    for (let i = 0; i < 4; i++) call(limiter, "192.0.2.3")
    // The system clock is set back by one hour: the windows opened before now end in an hour.
    now = 0
    for (let i = 0; i < 3; i++) call(limiter, "192.0.2.2")
    assert.equal(call(limiter, "192.0.2.2").status, 429)
    now = 120000
    // The window of 192.0.2.2 has passed, behind that of 192.0.2.1, which the clock put an hour ahead.
    assert.equal(call(limiter, "192.0.2.2").passed, true)
    // An address refused before the clock went back does not wait for that hour either.
    assert.equal(call(limiter, "192.0.2.3").passed, true)
})

test("createRateLimiter keeps its windows in the order they open, a reopened one last", () => {
    let now = 3600000
    const limiter = createRateLimiter({ windowMs: 60000, max: 3, now: () => now })
    call(limiter, "192.0.2.1")
    // The clock is set back by one hour, then the window of 192.0.2.1, opened later than now, reopens.
    now = 0
    call(limiter, "192.0.2.2")
    now = 10000
    call(limiter, "192.0.2.1")
    // The window of 192.0.2.2 has passed: the removal reaches it before that of 192.0.2.1, which runs.
    now = 61000
    call(limiter, "192.0.2.3")
    assert.equal(limiter.size(), 2)
})

let app

before(async () => {
    app = await startApp({ authRateLimitMax: 3 })
})

after(async () => {
    if (app) await app.stop()
})

test("GET /api/auth/me is not rate limited", async () => {
    for (let i = 0; i < 5; i++) {
        const response = await app.request("/api/auth/me")
        assert.deepEqual({ status: response.status, body: await response.json() }, { status: 401, body: { error: "Non authentifié" } })
    }
})

test("POST /api/auth/login answers 429 with a Retry-After header beyond the limit", async () => {
    const user = await seedUser(app)
    const attempt = (password) => app.request("/api/auth/login", { method: "POST", json: { identifier: user.username, password } })
    const accounts = await openDb(app.adminDbPath)
    try {
        const logs = async () => (await accounts.all("SELECT status FROM access_logs WHERE user_id = ?", [user.id])).length
        for (let i = 0; i < 3; i++) {
            const refused = await attempt("Wrong-Passw0rd!")
            assert.equal(refused.status, 401)
            await refused.arrayBuffer()
        }
        await eventually(async () => assert.equal(await logs(), 3))

        // The fourth attempt, with the right password, is refused before the route.
        const limited = await attempt(user.password)
        assert.equal(limited.status, 429)
        assert.deepEqual(await limited.json(), tooMany)
        const retryAfter = Number(limited.headers.get("retry-after"))
        assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= 60, `Retry-After ${retryAfter}`)
        // Nothing was written for it: neither an access log row nor a session.
        assert.equal(await logs(), 3)
        assert.deepEqual(await accounts.get("SELECT failed_attempts, last_session FROM users WHERE id = ?", [user.id]), { failed_attempts: 3, last_session: null })

        // Refused before the body parsers: a body that is not JSON gets the 429, not the 400.
        const unparsed = await app.request("/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{ \"identifier\": " })
        assert.equal(unparsed.status, 429)
        await unparsed.arrayBuffer()

        // Every path that the login route receives counts against the same limit.
        for (const route of ["/api/auth//login", "/api/auth/login/", "/API/AUTH/LOGIN"]) {
            const other = await app.request(route, { method: "POST", json: { identifier: user.username, password: user.password } })
            assert.equal(other.status, 429, route)
            await other.arrayBuffer()
        }
        assert.equal(await logs(), 3)
    } finally {
        await accounts.close()
    }
})
