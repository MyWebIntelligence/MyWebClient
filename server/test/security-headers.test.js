// File: server/test/security-headers.test.js
// The headers every answer carries: three of them as the API sets them, a Content-Security-Policy
// that blocks, and no X-Powered-By, on an answer of the API as on its refusal. Outside production
// the server sends no page of the interface; static.test.js checks the headers of the pages in
// production.

import test, { before, after } from "node:test"
import assert from "node:assert/strict"
import { authed, startApp } from "./helpers.js"

const expected = {
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer"
}

let app

before(async () => {
    app = await startApp()
})

after(async () => {
    if (app) await app.stop()
})

// The headers of `expected` and the policy, as the response carries them; whether it carries
// X-Powered-By.
const securityOf = async (response) => {
    await response.arrayBuffer()
    const headers = Object.fromEntries(Object.keys(expected).map(name => [name, response.headers.get(name)]))
    return { headers, policy: response.headers.get("content-security-policy"), poweredBy: response.headers.has("x-powered-by") }
}

// The directives of a policy, by name.
const directives = (policy) => Object.fromEntries(policy.split(";").map(part => part.trim().split(/\s+/)).map(([name, ...values]) => [name, values]))

// An answer of the API that succeeds: the account of the token.
const signedIn = async () => app.request("/api/auth/me", { headers: await authed(app) })

test("GET /api/auth/me with a token carries the security headers and no X-Powered-By", async () => {
    const response = await signedIn()
    assert.equal(response.status, 200)
    const { headers, policy, poweredBy } = await securityOf(response)
    assert.deepEqual(headers, expected)
    assert.notEqual(policy, null, "no Content-Security-Policy")
    assert.equal(poweredBy, false, "X-Powered-By is sent")
})

test("GET /api/auth/me carries the same headers on a 401", async () => {
    const response = await app.request("/api/auth/me")
    assert.equal(response.status, 401)
    const refusal = await securityOf(response)
    assert.deepEqual(refusal.headers, expected)
    // The policy too, and no X-Powered-By: what an answer that succeeds carries.
    assert.deepEqual(refusal, await securityOf(await signedIn()))
})

test("the Content-Security-Policy allows scripts from self only and forbids objects and framing", async () => {
    const { policy } = await securityOf(await signedIn())
    assert.deepEqual(directives(policy), {
        "default-src": ["'self'"],
        "script-src": ["'self'"],
        "style-src": ["'self'"],
        // The images of the crawled pages come from any host.
        "img-src": ["*", "data:"],
        "font-src": ["'self'"],
        "connect-src": ["'self'"],
        "object-src": ["'none'"],
        "base-uri": ["'self'"],
        "frame-ancestors": ["'none'"],
        "form-action": ["'self'"]
    })
    // Not the report-only header, which would block nothing.
    const response = await signedIn()
    await response.arrayBuffer()
    assert.equal(response.headers.has("content-security-policy-report-only"), false)
})
