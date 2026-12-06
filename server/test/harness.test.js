// File: server/test/harness.test.js
// Self-test of the harness: the temporary engine database built from fixtures/schema.sql and
// fixtures/seed.sql, and the application started in memory by helpers.js.

import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import sqlite from "sqlite3"
import { authed, connectFreshDb, createEngineDb, eventually, login, openDb, seedUser, startApp } from "./helpers.js"

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..")

const engineTables = [
    "domain", "expression", "expressionlink", "land", "landdictionary", "media", "paragraph",
    "paragraph_embedding", "paragraph_similarity", "searchquery", "searchresultlog", "tag",
    "taggedcontent", "word"
]
const seedRows = { land: 2, domain: 2, expression: 6, media: 3, expressionlink: 2, tag: 4, taggedcontent: 3 }

const count = async (db, table, where = "1 = 1") => (await db.get(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`)).n

const underTmpdir = (file) => !path.relative(os.tmpdir(), file).startsWith("..")

test("builds a temporary engine database from the DDL file", async (t) => {
    const file = await createEngineDb()
    const other = await createEngineDb()
    assert.equal(underTmpdir(file), true)
    assert.notEqual(file, other)

    const db = await openDb(file)
    const otherDb = await openDb(other)
    t.after(async () => {
        await db.close()
        await otherDb.close()
    })

    const tables = await db.all("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    assert.deepEqual(tables.map(row => row.name), engineTables)
    assert.equal(await count(db, "sqlite_master", "type = 'index' AND sql IS NOT NULL"), 42)
    // The fixture schema has no such index, and the server no longer adds it when it connects.
    assert.equal(await count(db, "sqlite_master", "name = 'idx_media_dimensions'"), 0)

    for (const [table, rows] of Object.entries(seedRows)) {
        assert.equal(await count(db, table), rows, table)
    }
    assert.deepEqual(await db.all("PRAGMA foreign_key_check"), [])
    // Each seeded excerpt is the slice of the readable text its offsets point to.
    const excerpts = "taggedcontent AS tc JOIN expression AS e ON e.id = tc.expression_id"
    assert.equal(await count(db, excerpts, "substr(e.readable, tc.from_char + 1, tc.to_char - tc.from_char) = tc.text"), 3)

    // Each call returns its own copy of the template.
    await db.run("DELETE FROM land WHERE id = 2")
    assert.equal(await count(db, "land"), 1)
    assert.equal(await count(otherDb, "land"), 2)
})

test("cascades from expression to tagged content when foreign keys are on", async (t) => {
    const db = await openDb(await createEngineDb())
    t.after(() => db.close())

    assert.deepEqual(await db.get("PRAGMA foreign_keys"), { foreign_keys: 1 })
    assert.equal(await count(db, "taggedcontent", "expression_id = 1"), 2)

    await db.run("DELETE FROM expression WHERE id = 1")

    assert.equal(await count(db, "taggedcontent", "expression_id = 1"), 0)
    assert.equal(await count(db, "taggedcontent"), 1)
    assert.equal(await count(db, "media", "expression_id = 1"), 0)
    assert.equal(await count(db, "expressionlink"), 1)
})

test("starts the application on a loopback port", async (t) => {
    const app = await startApp()
    t.after(() => app.stop())

    assert.match(app.url, /^http:\/\/127\.0\.0\.1:\d+$/)
    assert.equal(underTmpdir(app.adminDbPath), true)
    assert.equal(underTmpdir(app.dataRoot), true)
    assert.equal(fs.existsSync(app.adminDbPath), true)
    assert.equal(fs.statSync(app.dataRoot).isDirectory(), true)
    assert.equal(process.env.RESEND_API_KEY, undefined)
    const appSource = fs.readFileSync(new URL("../src/app.js", import.meta.url), "utf8")
    assert.doesNotMatch(appSource, /dotenv/, "loading .env belongs to start.js, not to app.js")

    // The data routes ask for a token.
    assert.equal((await app.request("/api/lands")).status, 401)

    const user = await seedUser(app)
    const token = await login(app, user)
    const me = await app.request("/api/auth/me", { headers: { Authorization: `Bearer ${token}` } })
    assert.equal((await me.json()).username, user.username)
    // No engine database is named yet.
    assert.equal((await app.request("/api/lands", { headers: { Authorization: `Bearer ${token}` } })).status, 400)

    // The server writes the access log without waiting for it before it answers.
    const accounts = await openDb(app.adminDbPath)
    t.after(() => accounts.close())
    await eventually(async () => assert.equal(await count(accounts, "access_logs", "status = 'success'"), 1))

    // Run inside this test: the application starts once per file, and the access log above
    // counts one login only.
    await t.test("authed requests carry the token issued by login", async () => {
        for (const role of ["admin", "user"]) {
            const headers = await authed(app, role)
            assert.match(headers.Authorization, /^Bearer \S+$/)
            const account = await app.request("/api/auth/me", { headers })
            assert.equal(account.status, 200)
            assert.equal((await account.json()).role, role)
            assert.deepEqual(await authed(app, role), headers)
        }
        // One login per role, whatever the number of calls.
        await eventually(async () => assert.equal(await count(accounts, "access_logs", "status = 'success'"), 3))
    })

    const file = await connectFreshDb(app)
    assert.equal(underTmpdir(file), true)
    const lands = await app.request("/api/lands", { headers: await authed(app) })
    assert.deepEqual(await lands.json(), [{ id: 1, name: "alpha" }, { id: 2, name: "beta" }])

    const closes = t.mock.method(sqlite.Database.prototype, "close")
    await app.stop()
    await assert.rejects(app.request("/api/lands"))
    // stop() closes the handles of the engine databases as well.
    assert.equal(closes.mock.calls.filter(call => call.this.filename === fs.realpathSync(file)).length, 1)
})

test("refuses an ADMIN_DB_PATH outside the temporary directory", async () => {
    const outside = path.join(repoRoot, "harness-guard-accounts.db")
    await assert.rejects(startApp({ adminDbPath: outside }), /outside the temporary directory/)
    assert.equal(fs.existsSync(outside), false)
})
