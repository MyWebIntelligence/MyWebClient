// File: server/test/routing.test.js
// Characterization of the routing: the token guard on the 18 routes of the data router, a request
// that names no database, /api/connect, and the two fallbacks that sit outside the routes. Each
// test freezes what the server answers today, defects included, and a test that freezes a defect
// names its finding.

import test, { before, after } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import jwt from "jsonwebtoken"
import { authed, createEngineDb, openDb, startApp } from "./helpers.js"

const indexHtml = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "client", "public", "index.html")
const noDatabase = { error: "Aucune base désignée : en-tête X-MWI-Database absent" }

// One well-formed call per route of the data router.
const dataRoutes = [
    ["GET", "/api/lands"],
    ["GET", "/api/land?id=1"],
    ["GET", "/api/expressions?landId=1"],
    ["GET", "/api/domain?id=1"],
    ["GET", "/api/expression?id=1"],
    ["POST", "/api/deleteExpression", { id: 1 }],
    ["GET", "/api/prev?id=2&landId=1"],
    ["GET", "/api/next?id=2&landId=1"],
    ["GET", "/api/readable?id=1"],
    ["POST", "/api/readable", { id: 1, content: "Readable text" }],
    ["GET", "/api/tags?landId=1"],
    ["POST", "/api/tags", { landId: 1, tags: [] }],
    ["POST", "/api/updateTag", { id: 1, name: "Actors", color: "#ff0000" }],
    ["GET", "/api/taggedContent?expressionId=1"],
    ["POST", "/api/deleteTaggedContent", { id: 1 }],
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

const connect = async (db) => app.request("/api/connect", { method: "POST", json: { db }, headers: await authed(app) })

// Every route of the data router asks for a token: without one, the guard answers before the
// handler, connected or not.
for (const [method, route, json] of dataRoutes) {
    test(`${method} ${route.split("?")[0]} answers 401 without a token`, async () => {
        const response = await app.request(route, { method, json })
        assert.deepEqual(await answer(response), { status: 401, body: { error: "Non authentifié" } })
    })
}

test("GET /api/lands answers 401 for an expired or malformed token", async () => {
    const now = Math.floor(Date.now() / 1000)
    const claims = { id: 1, username: "admin", role: "admin", iat: now - 120, exp: now - 60 }
    const expired = jwt.sign(claims, app.jwtSecret, { algorithm: "HS256" })
    const invalid = { status: 401, body: { error: "Token invalide ou expiré" } }

    for (const token of [expired, "not-a-token"]) {
        const response = await app.request("/api/lands", { headers: { Authorization: `Bearer ${token}` } })
        assert.deepEqual(await answer(response), invalid)
    }
})

// Past the guard, a request of the data router names its database in X-MWI-Database.
test("GET /api/lands answers 400 when no database is named", async () => {
    const response = await app.request("/api/lands", { headers: await authed(app) })
    assert.deepEqual(await answer(response), { status: 400, body: noDatabase })
})

test("POST /api/connect answers 401 without a token", async () => {
    const response = await app.request("/api/connect", { method: "POST", json: { db: "engine.db" } })
    assert.deepEqual(await answer(response), { status: 401, body: { error: "Non authentifié" } })
})

test("POST /api/connect answers 400 without db", async () => {
    const response = await app.request("/api/connect", { method: "POST", json: {}, headers: await authed(app) })
    assert.deepEqual(await answer(response), { status: 400, body: { error: "Missing required parameter: db" } })
})

test("POST /api/connect answers true for an engine database under DATA_ROOT", async () => {
    const file = await createEngineDb(app.dataRoot)
    // By its file name, or by its absolute path directly under DATA_ROOT.
    assert.deepEqual(await answer(await connect(path.basename(file))), { status: 200, body: true })
    assert.deepEqual(await answer(await connect(file)), { status: 200, body: true })
})

test("POST /api/connect answers 404 for a missing database and leaves later reads working", async () => {
    const file = await createEngineDb(app.dataRoot)
    assert.deepEqual(await answer(await connect(path.basename(file))), { status: 200, body: true })

    const response = await connect("missing.db")
    assert.deepEqual(await answer(response), { status: 404, body: { error: "Base introuvable" } })
    // A refused connection replaces nothing: the next read is answered (defect CLI-005 fixed).
    const headers = { ...(await authed(app)), "X-MWI-Database": path.basename(file) }
    const lands = await app.request("/api/lands", { headers })
    assert.deepEqual(await answer(lands), { status: 200, body: [{ id: 1, name: "alpha" }, { id: 2, name: "beta" }] })
})

test("POST /api/connect answers 403 outside DATA_ROOT", async () => {
    // An engine database that would open, and a text file, both next to DATA_ROOT: confinement
    // comes before any other check (defect CLI-004 fixed).
    const database = path.join(app.root, "outside.db")
    fs.copyFileSync(await createEngineDb(), database)
    const text = path.join(app.root, "notes.txt")
    fs.writeFileSync(text, "This file is not a database.\n")
    const refused = { status: 403, body: { error: "Base hors du dossier de données" } }

    for (const db of [database, text, `..${path.sep}outside.db`]) {
        assert.deepEqual(await answer(await connect(db)), refused, db)
    }
})

test("POST /api/connect answers 422 for a file that is not an engine database", async () => {
    fs.writeFileSync(path.join(app.dataRoot, "notes.db"), "This file is not a database.\n")
    // An empty file is an empty database to SQLite; this one gets a land table and nothing else.
    fs.writeFileSync(path.join(app.dataRoot, "other-schema.db"), "")
    const other = await openDb(path.join(app.dataRoot, "other-schema.db"))
    await other.run("CREATE TABLE land (id INTEGER PRIMARY KEY)")
    await other.close()

    assert.deepEqual(await answer(await connect("notes.db")), {
        status: 422,
        body: { error: "Le fichier n'est pas une base SQLite lisible" }
    })
    assert.deepEqual(await answer(await connect("other-schema.db")), {
        status: 422,
        body: { error: "Le fichier n'est pas une base du moteur : tables land et expression absentes" }
    })
})

test("GET /api/connect answers 404 and opens nothing", async () => {
    const file = await createEngineDb(app.dataRoot)
    const response = await app.request(`/api/connect?db=${encodeURIComponent(path.basename(file))}`, { headers: await authed(app) })
    // The text of the API fallback: no handler of the route has run.
    assert.equal(response.status, 404)
    assert.equal(await response.text(), "API route not found")
})

test("POST /api/connect leaves sqlite_master unchanged", async (t) => {
    const file = await createEngineDb(app.dataRoot)
    const db = await openDb(file)
    t.after(() => db.close())
    const schema = () => db.all("SELECT type, name, tbl_name, rootpage, sql FROM sqlite_master ORDER BY type, name")
    const before = await schema()
    assert.deepEqual(before.filter(entry => entry.name === "idx_media_dimensions"), [])

    const response = await connect(file)
    assert.deepEqual(await answer(response), { status: 200, body: true })
    // Connecting writes nothing to the schema of the database it opens (defect CLI-006 fixed).
    assert.deepEqual(await schema(), before)
})

test("unknown API path answers 401 without a token", async () => {
    const response = await app.request("/api/unknown")
    assert.equal(response.status, 401)
    assert.deepEqual(await response.json(), { error: "Non authentifié" })
})

test("answers 404 with a text body on an unknown path under the API prefix", async () => {
    const response = await app.request("/api/unknown", { headers: await authed(app) })
    assert.equal(response.status, 404)
    assert.equal(await response.text(), "API route not found")
})

test("serves client/public/index.html on a path outside the API", async () => {
    const response = await app.request("/reset-password")
    assert.equal(response.status, 200)
    assert.equal(await response.text(), fs.readFileSync(indexHtml, "utf8"))
})
