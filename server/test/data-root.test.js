// File: server/test/data-root.test.js
// A relative DATA_ROOT is read from the directory the server was launched from: an upload stores
// its file there and answers its name, no path, and the connection accepts that name.

import test, { after, before } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { authed, createEngineDb, startApp } from "./helpers.js"

let app

before(async () => { app = await startApp({ relativeDataRoot: true }) })
after(() => app.stop())

test("POST /api/db/upload answers a name that POST /api/connect accepts when DATA_ROOT is relative", async () => {
    assert.equal(process.env.DATA_ROOT, "data")
    const bytes = fs.readFileSync(await createEngineDb())
    const form = new FormData()
    form.append("dbFile", new Blob([bytes]), "relative.db")

    const uploaded = await app.request("/api/db/upload", { method: "POST", headers: await authed(app), body: form })
    const body = await uploaded.json()

    assert.deepEqual({ status: uploaded.status, body }, {
        status: 200,
        body: { success: true, filename: "relative.db", size: bytes.length }
    })
    assert.equal(fs.readFileSync(path.join(app.dataRoot, "relative.db")).equals(bytes), true)
    const connected = await app.request("/api/connect", { method: "POST", json: { db: body.filename }, headers: await authed(app) })
    assert.deepEqual({ status: connected.status, body: await connected.json() }, { status: 200, body: { database: "relative.db" } })
})
