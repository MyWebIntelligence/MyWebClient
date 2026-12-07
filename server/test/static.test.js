// File: server/test/static.test.js
// The interface the server sends in production: client/build, which a build of the interface
// produces, never the template client/index.html, whose script points at the sources, nor
// client/public, which only holds the files the build copies. The application is imported with
// NODE_ENV=production. The test creates nothing in the repository: without client/build, the pages
// of the interface answer 404. The pages carry the policy of every answer, and the built page no
// inline script, which that policy would block. The terminal error handler answers in JSON
// without a stack in production too. Outside production the server sends no page, as
// routing.test.js checks.

import test, { before, after } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import express from "express"
import { startApp } from "./helpers.js"

const builtIndex = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "client", "build", "index.html")

let app

before(async () => {
    app = await startApp({ production: true })
})

after(async () => {
    if (app) await app.stop()
})

// The page of the interface in production: the built index.html, or a 404 without a build.
const assertBuiltIndex = async (route) => {
    const response = await app.request(route)
    const text = await response.text()
    // Neither the old template nor the one that the development server of Vite transforms
    assert.doesNotMatch(text, /%PUBLIC_URL%|\/src\/index\.jsx/, route)
    // Scripts from self only
    assert.match(response.headers.get("content-security-policy") ?? "", /(^|;)\s*script-src 'self'\s*(;|$)/, route)
    if (fs.existsSync(builtIndex)) {
        assert.deepEqual({ status: response.status, text }, { status: 200, text: fs.readFileSync(builtIndex, "utf8") }, route)
        // No inline script, which the policy would block: each script element loads a file
        assert.doesNotMatch(text, /<script(?![^>]*\ssrc=)[^>]*>/i, route)
    } else {
        assert.deepEqual({ status: response.status, body: JSON.parse(text) }, { status: 404, body: { error: "Interface non construite" } }, route)
    }
}

test("in production a deep link is never answered with the unbuilt template", async () => {
    // A path that only starts with the letters of the API prefix is outside the API.
    for (const route of ["/login", "/lands/1/expressions", "/apidocs"]) {
        await assertBuiltIndex(route)
    }
})

test("in production the static files come from client/build, not client/public", async (t) => {
    for (const route of ["/", "/index.html"]) {
        await assertBuiltIndex(route)
    }
    // A file of client/public that the build copies: sent as it is from client/build, never from
    // client/public, without a build either.
    const builtManifest = path.join(path.dirname(builtIndex), "manifest.json")
    const stats = t.mock.method(fs, "stat")
    const response = await app.request("/manifest.json")
    // Looked for in client/build alone, with or without a build
    assert.deepEqual(stats.mock.calls.map(call => String(call.arguments[0])).filter(file => file.endsWith("manifest.json")), [builtManifest])
    if (fs.existsSync(builtManifest)) {
        assert.deepEqual({ status: response.status, text: await response.text() }, { status: 200, text: fs.readFileSync(builtManifest, "utf8") })
    } else {
        assert.deepEqual({ status: response.status, body: await response.json() }, { status: 404, body: { error: "Interface non construite" } })
    }
})

test("in production an error answers 500 in JSON, without a stack", async (t) => {
    t.mock.method(console, "error", () => {})
    // The first thing the fallback calls throws: the error reaches the terminal handler.
    t.mock.method(express.response, "sendFile", () => {
        throw new Error("synthetic failure at /synthetic/secret/path")
    })
    const response = await app.request("/login")
    assert.equal(response.status, 500)
    assert.match(response.headers.get("content-type"), /^application\/json/)
    const text = await response.text()
    assert.deepEqual(JSON.parse(text), { error: "Erreur interne du serveur" })
    assert.doesNotMatch(text, /synthetic|\bat /)
})
