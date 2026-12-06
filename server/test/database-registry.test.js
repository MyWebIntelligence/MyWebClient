// File: server/test/database-registry.test.js
// Unit tests of the registry of engine databases: one handle per database, opened once, checked
// before it serves, and never kept when its opening fails.
// databases.js opens no database at import: the module is imported directly, with DATA_ROOT
// pointing to a temporary directory.

import test, { after } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import sqlite from "sqlite3"
import { createEngineDb, openDb } from "./helpers.js"
import { closeAll, openDatabase } from "../src/databases.js"

const work = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-database-registry-"))
const root = path.join(work, "data")
fs.mkdirSync(root)
process.env.DATA_ROOT = root
after(async () => {
    await closeAll()
    fs.rmSync(work, { recursive: true, force: true })
})

const notReadable = "Le fichier n'est pas une base SQLite lisible"
const notEngine = "Le fichier n'est pas une base du moteur : tables land et expression absentes"

// An engine database under DATA_ROOT, under the given name.
const placeEngineDb = async (name) => {
    const file = path.join(root, name)
    fs.copyFileSync(await createEngineDb(), file)
    return file
}

// A database of the test's own making: openDb() wants a file, and SQLite takes an empty one for
// an empty database.
const createDb = async (file, statements) => {
    fs.writeFileSync(file, "")
    const db = await openDb(file)
    for (const sql of statements) await db.run(sql)
    await db.close()
    return file
}

const query = (db, sql) => new Promise((resolve, reject) => db.all(sql, (err, rows) => (err ? reject(err) : resolve(rows))))

const refusal = async (value, status, error) => {
    await assert.rejects(openDatabase(value), (err) => {
        assert.equal(err.status, status)
        assert.equal(err.message, error)
        return true
    })
}

test("reuses one handle per database", async () => {
    const file = await placeEngineDb("shared.db")
    const other = await placeEngineDb("other.db")

    const [first, second] = await Promise.all([openDatabase("shared.db"), openDatabase("shared.db")])
    assert.equal(first, second)
    // An absolute path under DATA_ROOT comes down to its name.
    assert.equal(await openDatabase(file), first)
    assert.notEqual(await openDatabase("other.db"), first)
    assert.equal(await openDatabase(other), await openDatabase("other.db"))
    // The handle serves with foreign keys on, as the connection it replaces.
    assert.deepEqual(await query(first, "PRAGMA foreign_keys"), [{ foreign_keys: 1 }])
    assert.deepEqual(await query(first, "SELECT id, name FROM land ORDER BY id"), [{ id: 1, name: "alpha" }, { id: 2, name: "beta" }])
})

test("rejects and closes a SQLite file without land and expression tables", async (t) => {
    const file = await createDb(path.join(root, "other-schema.db"), ["CREATE TABLE land (id INTEGER PRIMARY KEY)"])
    const closes = t.mock.method(sqlite.Database.prototype, "close")

    await refusal("other-schema.db", 422, notEngine)
    assert.equal(closes.mock.calls.filter(call => call.this.filename === fs.realpathSync(file)).length, 1)
    // An empty file is an empty database to SQLite: no engine tables either.
    fs.writeFileSync(path.join(root, "empty.db"), "")
    await refusal("empty.db", 422, notEngine)
})

test("rejects a file that is not a SQLite database", async () => {
    fs.writeFileSync(path.join(root, "notes.db"), "This file is not a database.\n")
    await refusal("notes.db", 422, notReadable)
})

test("rejects a forged file whose table tree loops", { timeout: 5000 }, async () => {
    // Ten pages of 512 bytes: the schema page and the one leaf of an honest table, with eight
    // interior pages in between that each point seventy-one times to the next (the forge of
    // db-transfer.test.js). A scan of the table would not end; the integrity check refuses the
    // file before any table is looked at, hence the message of an unreadable file.
    const pageSize = 512
    const honest = await createDb(path.join(work, "two-pages.db"), [
        `PRAGMA page_size = ${pageSize}`,
        "CREATE TABLE t (a)",
        `INSERT INTO t (a) VALUES ${Array.from({ length: 40 }, (_, i) => `(${i + 1})`).join(", ")}`
    ])
    const base = fs.readFileSync(honest)
    assert.equal(base.length, 2 * pageSize)
    const cells = 70
    const interior = (child) => {
        const page = Buffer.alloc(pageSize)
        page[0] = 0x05 // interior page of a table tree
        page.writeUInt16BE(cells, 3)
        const content = pageSize - cells * 5
        page.writeUInt16BE(content, 5)
        page.writeUInt32BE(child, 8)
        for (let i = 0; i < cells; i++) {
            const at = content + i * 5
            page.writeUInt32BE(child, at)
            page[at + 4] = 0x01
            page.writeUInt16BE(at, 12 + i * 2)
        }
        return page
    }
    const pages = [Buffer.from(base.subarray(0, pageSize))]
    for (let child = 3; child <= 10; child++) pages.push(interior(child))
    pages.push(Buffer.from(base.subarray(pageSize)))
    pages[0].writeUInt32BE(pages.length, 28) // size of the database, in pages
    fs.writeFileSync(path.join(root, "looping.db"), Buffer.concat(pages))

    await refusal("looping.db", 422, notReadable)
})

test("rejects a database whose schema names an invalid root page", async () => {
    // The case the removed index rebuild was written for: the engine tables are there, but the
    // embedded SQLite calls the schema malformed.
    const file = await createDb(path.join(root, "malformed-schema.db"), [
        "CREATE TABLE land (id INTEGER PRIMARY KEY, name TEXT)",
        "CREATE TABLE expression (id INTEGER PRIMARY KEY)",
        "CREATE INDEX idx_media_dimensions ON land (name)",
        "PRAGMA writable_schema = ON",
        "UPDATE sqlite_master SET rootpage = 9999 WHERE name = 'idx_media_dimensions'"
    ])
    assert.equal(fs.existsSync(file), true)
    await refusal("malformed-schema.db", 422, notReadable)
})

test("does not cache a failed open and leaves other handles usable", async () => {
    await placeEngineDb("kept.db")
    const kept = await openDatabase("kept.db")

    await refusal("late.db", 404, "Base introuvable")
    fs.writeFileSync(path.join(root, "late.db"), "not yet a database")
    await refusal("late.db", 422, notReadable)
    await placeEngineDb("late.db")
    const late = await openDatabase("late.db")
    assert.deepEqual(await query(late, "SELECT count(*) AS n FROM land"), [{ n: 2 }])

    assert.equal(await openDatabase("kept.db"), kept)
    assert.deepEqual(await query(kept, "SELECT count(*) AS n FROM expression"), [{ n: 6 }])
})

test("closeAll closes every handle and empties the registry", async () => {
    await placeEngineDb("closed.db")
    const before = await openDatabase("closed.db")

    await closeAll()

    await assert.rejects(query(before, "SELECT 1"), { code: "SQLITE_MISUSE" })
    const reopened = await openDatabase("closed.db")
    assert.notEqual(reopened, before)
    assert.deepEqual(await query(reopened, "SELECT count(*) AS n FROM land"), [{ n: 2 }])
})
