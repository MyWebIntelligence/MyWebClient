// File: server/test/database-per-request.test.js
// Each request of the data router names its database in the X-MWI-Database header: two clients
// on two databases no longer write into the database of whoever connected last.

import test, { after, before } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { authed, createEngineDb, openDb, startApp } from "./helpers.js"

let app

before(async () => { app = await startApp() })
after(() => app.stop())

// The token of an admin account and the header that names the database.
const on = async (file) => ({ ...(await authed(app)), "X-MWI-Database": path.basename(file) })

const connect = async (file) => {
    const response = await app.request("/api/connect", { method: "POST", json: { db: path.basename(file) }, headers: await authed(app) })
    assert.equal(await response.json(), true)
}

const contentIds = async (file) => {
    const db = await openDb(file)
    try {
        return (await db.all("SELECT id FROM taggedcontent ORDER BY id")).map(row => row.id)
    } finally {
        await db.close()
    }
}

test("writes addressed to database A do not appear in database B", async () => {
    const a = await createEngineDb(app.dataRoot)
    const b = await createEngineDb(app.dataRoot)
    // Two annotators: the first connects to A, then the second to B.
    await connect(a)
    await connect(b)

    const response = await app.request("/api/tagContent", {
        method: "POST",
        json: { tagId: 4, expressionId: 2, text: "Another page", start: 0, end: 12 },
        headers: await on(a)
    })

    assert.equal(response.status, 201)
    assert.deepEqual(await contentIds(a), [1, 2, 3, 4])
    assert.deepEqual(await contentIds(b), [1, 2, 3])
    // Each read answers from the database it names.
    // The query has no ORDER BY: the ids are sorted here.
    const read = async (file) => {
        const rows = await (await app.request("/api/taggedContent?expressionId=2", { headers: await on(file) })).json()
        return rows.map(row => row.id).sort((x, y) => x - y)
    }
    assert.deepEqual(await read(a), [3, 4])
    assert.deepEqual(await read(b), [3])
})

test("GET /api/lands answers 403 for a database outside DATA_ROOT and keeps other databases usable", async () => {
    const inside = await createEngineDb(app.dataRoot)
    // An engine database that would open, next to DATA_ROOT.
    const outside = path.join(app.root, "outside-per-request.db")
    fs.copyFileSync(await createEngineDb(), outside)

    const refused = await app.request("/api/lands", { headers: { ...(await authed(app)), "X-MWI-Database": outside } })
    assert.equal(refused.status, 403)
    assert.deepEqual(await refused.json(), { error: "Base hors du dossier de données" })

    const lands = await app.request("/api/lands", { headers: await on(inside) })
    assert.equal(lands.status, 200)
    assert.deepEqual(await lands.json(), [{ id: 1, name: "alpha" }, { id: 2, name: "beta" }])
})
