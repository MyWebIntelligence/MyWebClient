// File: server/test/database-registry.test.js
// Unit tests of the registry of engine databases: one handle per database, opened once, checked
// before it serves, and never kept when its opening fails.
// databases.js opens no database at import: the module is imported directly, with DATA_ROOT
// pointing to a temporary directory.

import test, { after } from "node:test"
import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import sqlite from "sqlite3"
import { createEngineDb, holdLock, openDb } from "./helpers.js"
import { closeAll, heldCount, openDatabase, selectDatabase } from "../src/databases.js"

const work = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-database-registry-"))
const root = path.join(work, "data")
fs.mkdirSync(root)
process.env.DATA_ROOT = root
// closeAll() waits without bound for the handles still held: every wait on it here is bounded.
after(async () => {
    await closeAll()
    fs.rmSync(work, { recursive: true, force: true })
}, { timeout: 5000 })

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

test("gives one handle to two spellings of one file", async () => {
    const file = await placeEngineDb("Cased.db")
    const handle = await openDatabase("Cased.db")
    const original = fs.statSync(file)
    const other = fs.statSync(path.join(root, "CASED.DB"), { throwIfNoEntry: false })

    if (other && other.dev === original.dev && other.ino === original.ino) {
        // A disk that ignores the letter case: both spellings lead to the file, and to its handle.
        assert.equal(await openDatabase("CASED.DB"), handle)
        assert.equal(await openDatabase(path.join(root, "cased.db")), handle)
    } else {
        // A disk that tells the cases apart: the other spelling designates no file.
        await refusal("CASED.DB", 404, "Base introuvable")
    }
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

test("closeAll closes every handle and empties the registry", { timeout: 5000 }, async () => {
    await placeEngineDb("closed.db")
    const before = await openDatabase("closed.db")

    await closeAll()

    await assert.rejects(query(before, "SELECT 1"), { code: "SQLITE_MISUSE" })
    const reopened = await openDatabase("closed.db")
    assert.notEqual(reopened, before)
    assert.deepEqual(await query(reopened, "SELECT count(*) AS n FROM land"), [{ n: 2 }])
})

// A request of the data routes as selectDatabase sees it: it holds the handle of the database it
// names until end() is called on its response, which emits "finish" as a real one does.
const hold = async (name, end = function () { this.emit("finish") }) => {
    const req = { get: () => name, socket: Object.assign(new EventEmitter(), { destroyed: false }) }
    const res = Object.assign(new EventEmitter(), { end })
    await new Promise((resolve, reject) => selectDatabase(req, res, (err) => (err ? reject(err) : resolve())))
    return { db: req.db, res }
}

// Puts another engine database under the name of `file` by a rename, as the engine does.
let replacements = 0
const replaceByRename = async (file) => {
    const replacement = path.join(work, `replacement-${++replacements}.db`)
    fs.copyFileSync(await createEngineDb(), replacement)
    fs.renameSync(replacement, file)
}

// Lets the pending callbacks run: a close() asked for by a release is called once they have.
const settle = () => new Promise(resolve => setImmediate(resolve))

test("closeAll waits until the last request holding each handle has answered, then closes it", { timeout: 5000 }, async () => {
    const file = await placeEngineDb("held.db")
    const retiredOne = await hold("held.db")
    // The file is replaced by a rename: the next opening retires the held handle, which stays open.
    await replaceByRename(file)
    const current = await hold("held.db")
    assert.notEqual(current.db, retiredOne.db)

    let resolved = false
    const closing = closeAll().then(() => { resolved = true })
    await settle()
    // Both requests still hold their handle: each serves, and closeAll has not resolved.
    assert.deepEqual(await query(retiredOne.db, "SELECT count(*) AS n FROM land"), [{ n: 2 }])
    assert.deepEqual(await query(current.db, "SELECT count(*) AS n FROM land"), [{ n: 2 }])
    assert.equal(resolved, false)

    retiredOne.res.end()
    await settle()
    await assert.rejects(query(retiredOne.db, "SELECT 1"), { code: "SQLITE_MISUSE" })
    assert.deepEqual(await query(current.db, "SELECT count(*) AS n FROM land"), [{ n: 2 }])
    assert.equal(resolved, false)

    current.res.end()
    await closing
    await assert.rejects(query(current.db, "SELECT 1"), { code: "SQLITE_MISUSE" })
})

test("closeAll never closes a handle still held, however long its request takes", { timeout: 5000 }, async (t) => {
    await placeEngineDb("answers-late.db")
    const late = await hold("answers-late.db")
    // The request answers after the test, whatever its outcome.
    t.after(() => late.res.end())

    let resolved = false
    const closing = closeAll().then(() => { resolved = true })
    await delay(300)
    // The request still holds its handle: its route queries it, and closeAll still waits.
    assert.deepEqual(await query(late.db, "SELECT count(*) AS n FROM land"), [{ n: 2 }])
    assert.equal(resolved, false)

    late.res.end()
    await closing
    await assert.rejects(query(late.db, "SELECT 1"), { code: "SQLITE_MISUSE" })
})

test("heldCount counts the handles a request still holds, retired ones included", async () => {
    assert.equal(heldCount(), 0)
    await placeEngineDb("count-free.db")
    await openDatabase("count-free.db")
    const file = await placeEngineDb("count-held.db")
    const held = await hold("count-held.db")
    // A free handle and a held one: only the held one counts.
    assert.equal(heldCount(), 1)

    // The file is replaced by a rename: the next opening retires the handle the request holds.
    await replaceByRename(file)
    assert.notEqual(await openDatabase("count-held.db"), held.db)
    assert.equal(heldCount(), 1)

    held.res.end()
    assert.equal(heldCount(), 0)
})

test("heldCount still counts a handle that closeAll has retired, until its request answers", { timeout: 5000 }, async () => {
    await placeEngineDb("count-closing.db")
    const held = await hold("count-closing.db")
    assert.equal(heldCount(), 1)

    let resolved = false
    const closing = closeAll().then(() => { resolved = true })
    await settle()
    // closeAll has emptied the registry: the handle the request holds counts all the same.
    assert.equal(heldCount(), 1)
    assert.equal(resolved, false)

    held.res.end()
    assert.equal(heldCount(), 0)
    await closing
    await assert.rejects(query(held.db, "SELECT 1"), { code: "SQLITE_MISUSE" })
})

// Queues a statement on a handle without waiting for it, as a request that answers before its
// statement has ended would: `ended` is null until its callback has run, then holds its outcome
// and time.
const queue = (db, sql) => {
    const statement = { ended: null }
    db.run(sql, (err) => { statement.ended = { outcome: err ? err.code : "ok", at: Date.now() } })
    return statement
}

// closeAll is asked for while a statement queued on a retired handle waits for the exclusive lock
// of another process (an outer lock taken on the file before its replacement, so on the inode the
// handle reads); the lock is released 300 ms later.
const closeAllWaitsForTheQueuedStatement = async (statement, request, release) => {
    let resolvedAt = null
    const closing = closeAll().then(() => { resolvedAt = Date.now() })
    await delay(300)
    assert.equal(statement.ended, null, "the statement no longer waits for the lock")
    assert.equal(resolvedAt, null, "closeAll resolved while a statement of the retired handle waited for the lock")
    // No request holds the handle: it does not count, though it is not closed yet.
    assert.equal(heldCount(), 0)

    assert.equal(await release(), 0)
    await closing
    assert.notEqual(statement.ended, null, "closeAll resolved before the statement ended")
    assert.ok(statement.ended.at <= resolvedAt, `the statement ended ${statement.ended.at - resolvedAt} ms after closeAll resolved`)
    // It ran on a handle still open, whatever SQLite made of it on the replaced file.
    assert.notEqual(statement.ended.outcome, "SQLITE_MISUSE")
    await assert.rejects(query(request.db, "SELECT 1"), { code: "SQLITE_MISUSE" })
}

test("closeAll waits for a handle retired with no request holding it until the statement queued on it has ended", { timeout: 5000 }, async (t) => {
    const file = await placeEngineDb("queued-free.db")
    const request = await hold("queued-free.db")
    const release = await holdLock(t, file, "exclusive")
    // The request queues its statement, which waits for the lock, then answers.
    const statement = queue(request.db, "DELETE FROM expression WHERE id = 3")
    request.res.end()
    // The file is replaced by a rename and designated again: the handle, which no request holds,
    // is retired, and its close waits behind the statement.
    await replaceByRename(file)
    assert.notEqual(await openDatabase("queued-free.db"), request.db)

    await closeAllWaitsForTheQueuedStatement(statement, request, release)
})

test("closeAll waits for a handle retired while held until the statement its last request queued has ended", { timeout: 5000 }, async (t) => {
    const file = await placeEngineDb("queued-held.db")
    const request = await hold("queued-held.db")
    const release = await holdLock(t, file, "exclusive")
    // The file is replaced by a rename and designated again while the request holds the handle.
    await replaceByRename(file)
    assert.notEqual(await openDatabase("queued-held.db"), request.db)
    // The request queues its statement, which waits for the lock, then answers: its handle goes
    // down to no holder, and its close waits behind the statement.
    const statement = queue(request.db, "DELETE FROM expression WHERE id = 3")
    request.res.end()

    await closeAllWaitsForTheQueuedStatement(statement, request, release)
})

test("a request gives its handle back once, even when its response is ended twice through a reference taken before", async () => {
    const file = await placeEngineDb("twice.db")
    const first = await hold("twice.db")
    const second = await hold("twice.db")
    assert.equal(first.db, second.db)
    // What a middleware that wraps end() after selectDatabase would call.
    const end = first.res.end
    await replaceByRename(file)
    assert.notEqual(await openDatabase("twice.db"), first.db)

    end.call(first.res)
    end.call(first.res)
    await settle()
    // The second request still holds the handle: it serves.
    assert.deepEqual(await query(second.db, "SELECT count(*) AS n FROM land"), [{ n: 2 }])

    second.res.end()
    await settle()
    await assert.rejects(query(second.db, "SELECT 1"), { code: "SQLITE_MISUSE" })
})

test("a request gives its handle back when the end of its response throws", async () => {
    const file = await placeEngineDb("throws.db")
    const failing = await hold("throws.db", () => { throw new Error("the response cannot be sent") })
    await replaceByRename(file)
    assert.notEqual(await openDatabase("throws.db"), failing.db)

    assert.throws(() => failing.res.end(), { message: "the response cannot be sent" })
    await settle()
    await assert.rejects(query(failing.db, "SELECT 1"), { code: "SQLITE_MISUSE" })
})
