// File: server/test/routing.test.js
// Characterization of the routing: the 18 routes of the data router before any connection,
// /api/connect, and the two fallbacks that sit outside the routes. Each test freezes what the
// server answers today, defects included, and a test that freezes a defect names its finding.
// The order matters: the server keeps its engine connection in a module variable, so the 18
// tests of the unconnected state come before the first call to /api/connect.

import test, { before, after } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { createEngineDb, openDb, startApp } from "./helpers.js"

const indexHtml = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "client", "public", "index.html")
const notConnected = { error: "Database not connected. Please connect first via /api/connect." }

// One well-formed call per route of the data router.
const dataRoutes = [
    ["GET", "/api/lands"],
    ["GET", "/api/land?id=1"],
    ["GET", "/api/expressions?landId=1"],
    ["GET", "/api/domain?id=1"],
    ["GET", "/api/expression?id=1"],
    ["GET", "/api/deleteExpression?id=1"],
    ["GET", "/api/prev?id=2&landId=1"],
    ["GET", "/api/next?id=2&landId=1"],
    ["GET", "/api/readable?id=1"],
    ["POST", "/api/readable", { id: 1, content: "Readable text" }],
    ["GET", "/api/tags?landId=1"],
    ["POST", "/api/tags", { landId: 1, tags: [] }],
    ["POST", "/api/updateTag", { id: 1, name: "Actors", color: "#ff0000" }],
    ["GET", "/api/taggedContent?expressionId=1"],
    ["GET", "/api/deleteTaggedContent?id=1"],
    ["POST", "/api/tagContent", { tagId: 2, expressionId: 1, text: "first excerpt", start: 4, end: 17 }],
    ["POST", "/api/updateTagContent", { contentId: 1, tagId: 3, text: "first excerpt" }],
    ["POST", "/api/deleteMedia", { url: "https://site-b.example.invalid/img/one.png", expressionId: 1 }]
]

let app

before(async () => {
    app = await startApp()
})

after(async () => {
    if (app) await app.stop()
})

const answer = async (response) => ({ status: response.status, body: await response.json() })

const connect = (file) => app.request(`/api/connect?db=${encodeURIComponent(file)}`)

// No route of the data router asks for a token: the only refusal is the missing connection.
for (const [method, route, json] of dataRoutes) {
    test(`${method} ${route.split("?")[0]} answers 503 before any connection, without a token (defect CLI-001)`, async () => {
        const response = await app.request(route, { method, json })
        assert.deepEqual(await answer(response), { status: 503, body: notConnected })
    })
}

test("GET /api/connect answers 400 without db", async () => {
    const response = await app.request("/api/connect")
    assert.deepEqual(await answer(response), { status: 400, body: { error: "Missing required parameter: db" } })
})

test("GET /api/connect answers false for a missing file and leaves the next read unanswered (defect CLI-005)", async () => {
    const response = await connect(path.join(app.root, "missing.db"))
    assert.deepEqual(await answer(response), { status: 200, body: false })
    // The server replaced its connection before knowing whether the file opens: the read is
    // queued on a database that never opened and gets no answer, not even the 503 of the
    // unconnected state.
    await assert.rejects(app.request("/api/lands", { signal: AbortSignal.timeout(1000) }), { name: "TimeoutError" })
})

test("GET /api/connect answers true for any existing writable file, without a token or confinement (defect CLI-004)", async () => {
    // Neither a database nor a file under DATA_ROOT.
    const file = path.join(app.root, "notes.txt")
    fs.writeFileSync(file, "This file is not a database.\n")
    const response = await connect(file)
    assert.deepEqual(await answer(response), { status: 200, body: true })
})

test("GET /api/connect creates idx_media_dimensions in the connected database (defect CLI-006)", async (t) => {
    const file = await createEngineDb()
    const db = await openDb(file)
    t.after(() => db.close())
    const index = () => db.all("SELECT sql FROM sqlite_master WHERE name = 'idx_media_dimensions'")
    assert.deepEqual(await index(), [])

    const response = await connect(file)
    assert.deepEqual(await answer(response), { status: 200, body: true })
    // Connecting writes to the schema of the database it opens.
    assert.deepEqual(await index(), [{ sql: "CREATE INDEX idx_media_dimensions ON media(width, height)" }])
})

test("answers 404 with a text body on an unknown path under the API prefix", async () => {
    const response = await app.request("/api/unknown")
    assert.equal(response.status, 404)
    assert.equal(await response.text(), "API route not found")
})

test("serves client/public/index.html on a path outside the API", async () => {
    const response = await app.request("/reset-password")
    assert.equal(response.status, 200)
    assert.equal(await response.text(), fs.readFileSync(indexHtml, "utf8"))
})
