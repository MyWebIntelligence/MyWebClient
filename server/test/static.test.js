// File: server/test/static.test.js
// The interface the server sends in production: client/build, which a build of the interface
// produces, never client/public, whose template keeps %PUBLIC_URL% until a build replaces it. The
// application is imported with NODE_ENV=production. The test creates nothing in the repository:
// without client/build, the pages of the interface answer 404. The terminal error handler answers
// in JSON without a stack in production too. Outside production, routing.test.js covers both.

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
    assert.doesNotMatch(text, /%PUBLIC_URL%/, route)
    if (fs.existsSync(builtIndex)) {
        assert.deepEqual({ status: response.status, text }, { status: 200, text: fs.readFileSync(builtIndex, "utf8") }, route)
    } else {
        assert.deepEqual({ status: response.status, body: JSON.parse(text) }, { status: 404, body: { error: "Interface non construite" } }, route)
    }
}

test("in production a deep link is never answered with the unbuilt template", async () => {
    for (const route of ["/login", "/lands/1/expressions"]) {
        await assertBuiltIndex(route)
    }
})

test("in production the static files come from client/build, not client/public", async () => {
    // Both name index.html, which express.static serves from the folder it was given.
    for (const route of ["/", "/index.html"]) {
        await assertBuiltIndex(route)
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
