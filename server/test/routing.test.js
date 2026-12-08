// File: server/test/routing.test.js
// Characterization of the routing: the token guard on 17 of the 18 routes of the data router (that
// of POST /api/deleteTag is tested in tags-write.test.js), the withdrawn POST /api/deleteMedia, a
// request that names no database, /api/connect, and what the server answers outside the routes: a
// 404 in JSON under the API prefix and, outside production, no page of the interface. Each test freezes what the server answers
// today, defects included, and a test that freezes a defect names its finding.

import test, { before, after } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import jwt from "jsonwebtoken"
import sqlite from "sqlite3"
import { authed, createEngineDb, openDb, startApp } from "./helpers.js"

const noDatabase = { error: "Aucune base désignée : en-tête X-MWI-Database absent" }
const unknownRoute = { error: "Route d'API inconnue" }

// One well-formed call per route of the data router, POST /api/deleteTag excepted.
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
    ["POST", "/api/tags", { landId: 2, tags: [] }],
    ["POST", "/api/updateTag", { id: 1, name: "Actors", color: "#ff0000" }],
    ["GET", "/api/taggedContent?expressionId=1"],
    ["POST", "/api/deleteTaggedContent", { id: 1 }],
    ["POST", "/api/tagContent", { tagId: 2, expressionId: 1, text: "first excerpt", start: 4, end: 17 }],
    ["POST", "/api/updateTagContent", { contentId: 1, tagId: 3, text: "first excerpt" }]
]
// The body the withdrawn POST /api/deleteMedia took: a media of expression 1
const mediaOfExpression = { url: "https://site-b.example.invalid/img/one.png", expressionId: 1 }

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

// Every route but deleteExpression and the transfer is open to the user role. Each
// call runs on a fresh database and expects the nominal answer of its route, never 403. The read
// of a readable text asks for an unknown expression: a known one would fetch its page.
const userRoutes = [
    ["POST", "/api/connect", (db) => ({ db }), 200],
    ...dataRoutes
        .filter(([, route]) => route !== "/api/deleteExpression")
        .map(([method, route, json]) => [
            method,
            route === "/api/readable?id=1" ? "/api/readable?id=99" : route,
            json && (() => json),
            route === "/api/tagContent" ? 201 : 200
        ])
]

for (const [method, route, json, status] of userRoutes) {
    test(`${method} ${route.split("?")[0]} answers ${status}, not 403, for a user token`, async () => {
        const db = path.basename(await createEngineDb(app.dataRoot))
        const headers = { ...(await authed(app, "user")), "X-MWI-Database": db }
        const response = await app.request(route, { method, json: json && json(db), headers })
        assert.equal(response.status, status, await response.text())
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

// Every route of the data router goes through selectDatabase: with a token, it answers 400 when no
// database is named and 404 when the named one does not exist, before its handler runs.
for (const [method, route, json] of dataRoutes) {
    test(`${method} ${route.split("?")[0]} answers 400 without X-MWI-Database and 404 for a missing database`, async () => {
        const { Authorization } = await authed(app)
        const unnamed = await app.request(route, { method, json, headers: { Authorization } })
        assert.deepEqual(await answer(unnamed), { status: 400, body: noDatabase })

        const missing = await app.request(route, { method, json, headers: { Authorization, "X-MWI-Database": "absent.db" } })
        assert.deepEqual(await answer(missing), { status: 404, body: { error: "Base introuvable" } })
    })
}

// The deletion of a media is withdrawn (CLI-037): its former path keeps the guard of the data
// router, then gets the 404 of an unknown route, for every role and before any database is read.
test("POST /api/deleteMedia answers 401 without a token", async () => {
    const response = await app.request("/api/deleteMedia", { method: "POST", json: mediaOfExpression })
    assert.deepEqual(await answer(response), { status: 401, body: { error: "Non authentifié" } })
})

test("POST /api/deleteMedia answers 404, not 403, for a user token", async () => {
    const db = path.basename(await createEngineDb(app.dataRoot))
    const headers = { ...(await authed(app, "user")), "X-MWI-Database": db }
    const response = await app.request("/api/deleteMedia", { method: "POST", json: mediaOfExpression, headers })
    assert.deepEqual(await answer(response), { status: 404, body: unknownRoute })
})

test("POST /api/deleteMedia answers 404 without X-MWI-Database and for a missing database", async () => {
    const { Authorization } = await authed(app)
    const unnamed = await app.request("/api/deleteMedia", { method: "POST", json: mediaOfExpression, headers: { Authorization } })
    assert.deepEqual(await answer(unnamed), { status: 404, body: unknownRoute })

    const missing = await app.request("/api/deleteMedia", { method: "POST", json: mediaOfExpression, headers: { Authorization, "X-MWI-Database": "absent.db" } })
    assert.deepEqual(await answer(missing), { status: 404, body: unknownRoute })
})

test("POST /api/connect answers 401 without a token", async () => {
    const response = await app.request("/api/connect", { method: "POST", json: { db: "engine.db" } })
    assert.deepEqual(await answer(response), { status: 401, body: { error: "Non authentifié" } })
})

test("POST /api/connect answers 400 without db", async () => {
    const response = await app.request("/api/connect", { method: "POST", json: {}, headers: await authed(app) })
    assert.deepEqual(await answer(response), { status: 400, body: { error: "Missing required parameter: db" } })
})

test("POST /api/connect answers the file name of an engine database under DATA_ROOT", async () => {
    const file = await createEngineDb(app.dataRoot)
    const connected = { status: 200, body: { database: path.basename(file) } }
    // By its file name, or by its absolute path directly under DATA_ROOT.
    assert.deepEqual(await answer(await connect(path.basename(file))), connected)
    assert.deepEqual(await answer(await connect(file)), connected)
})

test("POST /api/connect answers the name it resolved a designation ending with a separator to, which later requests name", async () => {
    const file = await createEngineDb(app.dataRoot)
    const name = path.basename(file)

    for (const db of [`${file}/`, `${file}/.`]) {
        const { status, body } = await answer(await connect(db))
        assert.deepEqual({ status, body }, { status: 200, body: { database: name } }, db)
        const headers = { ...(await authed(app)), "X-MWI-Database": body.database }
        assert.equal((await app.request("/api/lands", { headers })).status, 200, db)
    }
})

test("POST /api/connect answers the file name of an engine database uploaded as .sqlite, which later requests name", async () => {
    const file = path.join(app.dataRoot, "engine-upload.sqlite")
    fs.copyFileSync(await createEngineDb(), file)

    assert.deepEqual(await answer(await connect(file)), { status: 200, body: { database: "engine-upload.sqlite" } })
    const lands = await app.request("/api/lands", { headers: { ...(await authed(app)), "X-MWI-Database": "engine-upload.sqlite" } })
    assert.equal(lands.status, 200)
})

test("POST /api/connect answers 404 for a missing database and leaves later reads working", async () => {
    const file = await createEngineDb(app.dataRoot)
    assert.deepEqual(await answer(await connect(path.basename(file))), { status: 200, body: { database: path.basename(file) } })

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

test("GET /api/connect answers 404 and opens nothing", async (t) => {
    const file = await createEngineDb(app.dataRoot)
    // The server checks a database it opens through all(): its calls name the file they read.
    const reads = t.mock.method(sqlite.Database.prototype, "all")
    const readsOf = (db) => reads.mock.calls.filter(call => call.this.filename === fs.realpathSync(db)).length

    const response = await app.request(`/api/connect?db=${encodeURIComponent(path.basename(file))}`, { headers: await authed(app) })
    // The answer of the API fallback: no handler of the route has run.
    assert.deepEqual(await answer(response), { status: 404, body: unknownRoute })

    // A connection to another database, asked once the 404 has come: once it is answered, an
    // opening the GET had started would have run its checks as well.
    const barrier = await createEngineDb(app.dataRoot)
    assert.equal((await connect(path.basename(barrier))).status, 200)
    assert.notEqual(readsOf(barrier), 0)
    assert.equal(readsOf(file), 0)
})

test("POST /api/connect leaves sqlite_master unchanged", async (t) => {
    const file = await createEngineDb(app.dataRoot)
    const db = await openDb(file)
    t.after(() => db.close())
    const schema = () => db.all("SELECT type, name, tbl_name, rootpage, sql FROM sqlite_master ORDER BY type, name")
    const before = await schema()
    assert.deepEqual(before.filter(entry => entry.name === "idx_media_dimensions"), [])

    const response = await connect(file)
    assert.deepEqual(await answer(response), { status: 200, body: { database: path.basename(file) } })
    // Connecting writes nothing to the schema of the database it opens (defect CLI-006 fixed).
    assert.deepEqual(await schema(), before)
})

test("unknown API path answers 401 without a token", async () => {
    const response = await app.request("/api/unknown")
    assert.equal(response.status, 401)
    assert.deepEqual(await response.json(), { error: "Non authentifié" })
})

test("answers 404 in JSON on an unknown path under the API prefix, whatever the method", async () => {
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
        // The prefix itself, and in capitals: Express routes /API/lands as /api/lands.
        for (const route of ["/api/unknown", "/api/auth/unknown", "/api", "/API/unknown"]) {
            const response = await app.request(route, { method, headers: await authed(app) })
            assert.match(response.headers.get("content-type"), /^application\/json/, `${method} ${route}`)
            assert.deepEqual(await answer(response), { status: 404, body: unknownRoute }, `${method} ${route}`)
        }
    }
})

test("GET /login answers 404 outside production", async () => {
    // The development server of Vite serves the interface and relays /api to this server, which
    // sends no page of its own outside production: neither the template nor a built page.
    // static.test.js checks the pages of the interface in production. Nor is it the answer of the
    // fallback of production without a build, a 404 too.
    const response = await app.request("/login")
    assert.equal(response.status, 404)
    assert.doesNotMatch(await response.text(), /<div id="root">|Interface non construite/)
})

test("GET /manifest.json answers 404 outside production", async (t) => {
    // No static file either, from client/public or client/build: in production, static.test.js
    // checks that they come from client/build.
    const stats = t.mock.method(fs, "stat")
    const response = await app.request("/manifest.json")
    assert.equal(response.status, 404)
    await response.arrayBuffer()
    // Not even looked for, with or without a build: a 404 alone does not tell
    assert.deepEqual(stats.mock.calls.map(call => String(call.arguments[0])).filter(file => file.endsWith("manifest.json")), [])
})
