// File: server/test/data-root.test.js
// A relative DATA_ROOT is read from the directory the server was launched from: the path an
// upload answers is absolute, and the connection accepts it.

import test, { after, before } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { authed, createEngineDb, startApp } from "./helpers.js"

let app

before(async () => { app = await startApp({ relativeDataRoot: true }) })
after(() => app.stop())

test("POST /api/db/upload answers a path that POST /api/connect accepts when DATA_ROOT is relative", async () => {
    assert.equal(process.env.DATA_ROOT, "data")
    const form = new FormData()
    form.append("dbFile", new Blob([fs.readFileSync(await createEngineDb())]), "relative.db")

    const uploaded = await app.request("/api/db/upload", { method: "POST", headers: await authed(app), body: form })
    const { path: stored } = await uploaded.json()

    assert.equal(uploaded.status, 200)
    assert.equal(path.isAbsolute(stored), true, stored)
    assert.equal(fs.realpathSync(stored), fs.realpathSync(path.join(app.dataRoot, "relative.db")))
    const connected = await app.request("/api/connect", { method: "POST", json: { db: stored }, headers: await authed(app) })
    assert.deepEqual({ status: connected.status, body: await connected.json() }, { status: 200, body: { database: "relative.db" } })
})
