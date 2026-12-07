// File: server/test/transaction.test.js
// Unit tests of withTransaction: a transaction on a connection of its own, opened on the file of
// the database a request designates, and never on the handle the requests share.
// databases.js opens no database at import: the module is imported directly, with DATA_ROOT
// pointing to a temporary directory. Each request goes through selectDatabase, which keeps the
// shared handle and the path of its file on the request.

import test, { after } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { createEngineDb, openDb } from "./helpers.js"
import { closeAll, selectDatabase, withTransaction } from "../src/databases.js"

const work = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-transaction-"))
const root = path.join(work, "data")
fs.mkdirSync(root)
process.env.DATA_ROOT = root
delete process.env.DB_BUSY_TIMEOUT_MS // the default wait on a locked database applies
// closeAll() waits without bound for the handles still held: every wait on it here is bounded.
after(async () => {
    await closeAll()
    fs.rmSync(work, { recursive: true, force: true })
}, { timeout: 5000 })

// An engine database under DATA_ROOT, under the given name.
const placeEngineDb = async (name) => {
    const file = path.join(root, name)
    fs.copyFileSync(await createEngineDb(), file)
    return file
}

// A request of the data routes once selectDatabase has let it through. It holds the handle of the
// database it names until end() is called on its response, after the test.
const designate = async (t, name) => {
    const req = { get: () => name }
    const res = { end: () => {} }
    await new Promise((resolve, reject) => selectDatabase(req, res, (err) => (err ? reject(err) : resolve())))
    t.after(() => res.end())
    return req
}

// Rows read on a connection of the test's own, closed before it returns.
const read = async (file, sql) => {
    const db = await openDb(file)
    try {
        return await db.all(sql)
    } finally {
        await db.close()
    }
}

const seededTags = [
    { id: 1, name: "Actors" },
    { id: 2, name: "Institutions" },
    { id: 3, name: "Citizens" },
    { id: 4, name: "Themes" }
]

test("commits the work and returns its result", async (t) => {
    const file = await placeEngineDb("commit.db")
    const req = await designate(t, "commit.db")
    let statements
    const result = await withTransaction(req, async (db) => {
        statements = db
        const { lastID, changes } = await db.run("INSERT INTO tag (land_id, parent_id, name, sorting, color) VALUES (1, 4, 'Committed', 0, '#123456')")
        await db.run("UPDATE tag SET name = ? WHERE id = ?", ["Renamed", 1])
        const row = await db.get("SELECT name FROM tag WHERE id = ?", [lastID])
        const rows = await db.all("SELECT id FROM tag WHERE land_id = ? ORDER BY id", [1])
        return { lastID, changes, name: row.name, ids: rows.map(r => r.id) }
    })

    assert.deepEqual(result, { lastID: 5, changes: 1, name: "Committed", ids: [1, 2, 3, 4, 5] })
    assert.deepEqual(await read(file, "SELECT id, parent_id, name FROM tag WHERE id IN (1, 5) ORDER BY id"), [
        { id: 1, parent_id: null, name: "Renamed" },
        { id: 5, parent_id: 4, name: "Committed" }
    ])
    // The connection of the transaction is closed once the work is committed.
    await assert.rejects(statements.run("SELECT 1"), { code: "SQLITE_MISUSE" })
})

test("rolls back every statement when the work rejects", async (t) => {
    const file = await placeEngineDb("rollback.db")
    const req = await designate(t, "rollback.db")
    const failure = new Error("the work failed")
    let statements
    await assert.rejects(withTransaction(req, async (db) => {
        statements = db
        await db.run("INSERT INTO tag (land_id, parent_id, name, sorting, color) VALUES (2, NULL, 'Inserted', 0, '#123456')")
        await db.run("UPDATE tag SET name = 'Renamed' WHERE id = 1")
        await db.run("DELETE FROM taggedcontent WHERE id = 3")
        throw failure
    }), (err) => err === failure)

    assert.deepEqual(await read(file, "SELECT id, name FROM tag ORDER BY id"), seededTags)
    assert.deepEqual(await read(file, "SELECT id FROM taggedcontent ORDER BY id"), [{ id: 1 }, { id: 2 }, { id: 3 }])
    // The connection of the transaction is closed once the work is rolled back.
    await assert.rejects(statements.run("SELECT 1"), { code: "SQLITE_MISUSE" })
})

test("enforces foreign keys on its own connection", async (t) => {
    const file = await placeEngineDb("foreign-keys.db")
    const req = await designate(t, "foreign-keys.db")
    await withTransaction(req, async (db) => {
        assert.deepEqual(await db.get("PRAGMA foreign_keys"), { foreign_keys: 1 })
        // Tag 99 does not exist: the row is refused.
        await assert.rejects(
            db.run("INSERT INTO taggedcontent (tag_id, expression_id, text, from_char, to_char) VALUES (99, 1, 'orphan', 0, 6)"),
            { code: "SQLITE_CONSTRAINT", message: /FOREIGN KEY constraint failed/ }
        )
        // Tag 1 takes its children, tags 2 and 3, and their tagged contents along by cascade.
        await db.run("DELETE FROM tag WHERE id = 1")
    })

    assert.deepEqual(await read(file, "SELECT id, name FROM tag ORDER BY id"), [{ id: 4, name: "Themes" }])
    assert.deepEqual(await read(file, "SELECT id FROM taggedcontent ORDER BY id"), [])
})

test("leaves a write issued meanwhile on the shared handle out of its rollback", async (t) => {
    const file = await placeEngineDb("shared-write.db")
    const req = await designate(t, "shared-write.db")
    const failure = new Error("the work failed")
    let shared
    await assert.rejects(withTransaction(req, async (db) => {
        await db.run("UPDATE tag SET name = 'In the transaction' WHERE id = 1")
        // Another request that names the same database writes on the shared handle while the
        // transaction is open. On the handle of the transaction, its write would join it within the
        // delay below, and fall with its rollback.
        shared = new Promise((resolve, reject) => {
            req.db.run("UPDATE tag SET name = 'Shared' WHERE id = 4", function (err) {
                if (err) reject(err)
                else resolve(this.changes)
            })
        })
        await delay(200)
        throw failure
    }), (err) => err === failure)

    // The shared write waited for the lock of the transaction, then went through on its own.
    assert.equal(await shared, 1)
    assert.deepEqual(await read(file, "SELECT id, name FROM tag WHERE id IN (1, 4) ORDER BY id"), [
        { id: 1, name: "Actors" },
        { id: 4, name: "Shared" }
    ])
})
