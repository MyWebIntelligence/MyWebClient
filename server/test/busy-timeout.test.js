// File: server/test/busy-timeout.test.js
// A write on a database whose lock another process holds waits DB_BUSY_TIMEOUT_MS, then answers
// 503. The lock is held by fixtures/hold-write-lock.js, started as a process of its own. The
// registry keeps a handle and its delay: each test sets the variable before the first opening of
// its own database.

import test, { after, before } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { authed, createEngineDb, openDb, startApp } from "./helpers.js"
import { closeAll, openDatabase } from "../src/databases.js"

const holdWriteLock = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "hold-write-lock.js")
const excerpt = { tagId: 4, expressionId: 2, text: "Another page", start: 0, end: 12 }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

// A 503 for a locked database: its label and a request id, never the message of SQLite, which the
// log keeps under the same id. `logged` is the mock of console.error.
const assertBusy = (body, error, logged) => {
    const { request_id: requestId, ...rest } = body
    assert.deepEqual(rest, { error })
    assert.match(requestId, uuid)
    const lines = logged.mock.calls.map(call => call.arguments.join(" "))
    assert.ok(lines.some(line => line.includes(requestId) && line.includes("SQLITE_BUSY: database is locked")), lines.join("\n"))
}

let app

before(async () => { app = await startApp() })
after(async () => {
    delete process.env.DB_BUSY_TIMEOUT_MS
    await app.stop()
})

// A fresh engine database under DATA_ROOT, opened by the server with the given delay, and the
// headers of a request on it.
const openedWith = async (delay) => {
    process.env.DB_BUSY_TIMEOUT_MS = delay
    const file = await createEngineDb(app.dataRoot)
    const headers = { ...(await authed(app)), "X-MWI-Database": path.basename(file) }
    assert.equal((await app.request("/api/lands", { headers })).status, 200)
    return { file, headers }
}

// Starts a process that holds the write lock of the database. Resolves, once the lock is held,
// with a function that releases it and resolves when the process has ended.
// `mode` is "exclusive" for a lock that keeps readers out too.
const holdLock = (t, file, mode) => new Promise((resolve, reject) => {
    const holder = spawn(process.execPath, [holdWriteLock, file, ...(mode ? [mode] : [])], { stdio: ["pipe", "pipe", "inherit"] })
    t.after(() => holder.kill())
    const exited = new Promise((done) => holder.once("exit", done))
    exited.then((code) => reject(new Error(`the lock holder ended before it held the lock, code ${code}`)))
    let out = ""
    holder.stdout.setEncoding("utf8")
    holder.stdout.on("data", (chunk) => {
        out += chunk
        if (out.includes("locked\n")) {
            resolve(() => {
                holder.stdin.end()
                return exited
            })
        }
    })
})

const tagContent = (headers) => app.request("/api/tagContent", { method: "POST", json: excerpt, headers })

const contentIds = async (file) => {
    const db = await openDb(file)
    try {
        return (await db.all("SELECT id FROM taggedcontent ORDER BY id")).map(row => row.id)
    } finally {
        await db.close()
    }
}

test("POST /api/tagContent answers 503 while another process holds the write lock", async (t) => {
    const { file, headers } = await openedWith("200")
    const release = await holdLock(t, file)
    const logged = t.mock.method(console, "error", () => {})

    const started = Date.now()
    const res = await tagContent(headers)
    const waited = Date.now() - started

    assert.equal(res.status, 503)
    assertBusy(await res.json(), "Database error in setTaggedContent", logged)
    // The server waited for the lock before it gave up.
    assert.ok(waited >= 150, `${waited} ms`)
    assert.equal(await release(), 0)
    assert.deepEqual(await contentIds(file), [1, 2, 3])
})

// The other write routes, each with a well-formed body and the query of what it would change.
// POST /api/tags is not among them: it answers true when its writes fail, and 503 when its first
// read fails (defect CLI-031, still open).
const writes = [
    ["/api/readable", { id: 3, content: "Rewritten text." }, "SELECT id, readable, readable_at FROM expression ORDER BY id"],
    ["/api/updateTag", { id: 1, name: "Renamed", color: "#00ff00" }, "SELECT id, name, color FROM tag ORDER BY id"],
    ["/api/updateTagContent", { contentId: 1, tagId: 3, text: "first excerpt" }, "SELECT id, tag_id, text FROM taggedcontent ORDER BY id"],
    ["/api/deleteTaggedContent", { id: 1 }, "SELECT id FROM taggedcontent ORDER BY id"],
    ["/api/deleteMedia", { url: "https://site-b.example.invalid/img/one.png", expressionId: 1 }, "SELECT id FROM media ORDER BY id"],
    ["/api/deleteExpression", { id: 1 }, "SELECT 'expression' AS name, id FROM expression UNION ALL SELECT 'media', id FROM media UNION ALL SELECT 'expressionlink', source_id || '>' || target_id FROM expressionlink UNION ALL SELECT 'taggedcontent', id FROM taggedcontent ORDER BY 1, 2"]
]

const rowsOf = async (file, sql) => {
    const db = await openDb(file)
    try {
        return await db.all(sql)
    } finally {
        await db.close()
    }
}

for (const [route, json, state] of writes) {
    test(`POST ${route} answers 503 while another process holds the write lock, and changes nothing`, async (t) => {
        const { file, headers } = await openedWith("200")
        const before = await rowsOf(file, state)
        const release = await holdLock(t, file)
        const logged = t.mock.method(console, "error", () => {})

        const res = await app.request(route, { method: "POST", json, headers })

        const body = await res.json()
        assert.equal(res.status, 503, JSON.stringify(body))
        assertBusy(body, body.error, logged)
        assert.equal(await release(), 0)
        assert.deepEqual(await rowsOf(file, state), before)
    })
}

test("POST /api/tags answers true under the write lock of another process and writes nothing (defect CLI-031)", async (t) => {
    const { file, headers } = await openedWith("200")
    const state = "SELECT id, parent_id, name, sorting, color FROM tag ORDER BY id"
    const before = await rowsOf(file, state)
    const release = await holdLock(t, file)

    // Its prepared statements run outside its transaction: each deletion fails on SQLITE_BUSY and is
    // only logged, the empty transaction commits, and the route answers true.
    const res = await app.request("/api/tags", { method: "POST", json: { landId: 1, tags: [] }, headers })

    assert.deepEqual({ status: res.status, body: await res.json() }, { status: 200, body: true })
    assert.equal(await release(), 0)
    assert.deepEqual(await rowsOf(file, state), before)
})

// The handle on which POST /api/tags answered 503, its first read refused by an exclusive lock, is
// retired once its file is replaced by a rename and designated again. closeAll() resolves once
// every close it waits for has ended, that of the retired handle included: the test waits for the
// end of that close, not for a fixed delay.
test("a handle on which POST /api/tags answered 503 under an exclusive lock closes once its file is replaced", { timeout: 10000 }, async (t) => {
    const { file, headers } = await openedWith("200")
    const handle = await openDatabase(path.basename(file))
    const release = await holdLock(t, file, "exclusive")
    const prepare = t.mock.method(handle, "prepare")
    const res = await app.request("/api/tags", { method: "POST", json: { landId: 1, tags: [] }, headers })
    // Nothing is prepared before the refused read: no statement is left for the garbage collector
    // to finalize, whose timing would decide the close
    assert.equal(prepare.mock.callCount(), 0)
    assert.deepEqual({ status: res.status, error: (await res.json()).error }, { status: 503, error: "Database error fetching current tags" })
    assert.equal(await release(), 0)

    const logged = t.mock.method(console, "error", () => {})
    fs.renameSync(await createEngineDb(), file)
    assert.equal((await app.request("/api/lands", { headers })).status, 200)
    await closeAll()

    const failures = logged.mock.calls.map(call => String(call.arguments[0])).filter(message => /Fermeture impossible/.test(message))
    assert.deepEqual(failures, [])
    await assert.rejects(new Promise((resolve, reject) => handle.all("SELECT 1", (err, rows) => (err ? reject(err) : resolve(rows)))), { code: "SQLITE_MISUSE" })
})

test("POST /api/connect answers 503 while another process holds an exclusive lock", async (t) => {
    process.env.DB_BUSY_TIMEOUT_MS = "200"
    // A database the server has not opened yet: the lock keeps its integrity check from reading.
    const file = await createEngineDb(app.dataRoot)
    const connect = async () => app.request("/api/connect", { method: "POST", json: { db: path.basename(file) }, headers: await authed(app) })
    const release = await holdLock(t, file, "exclusive")

    const res = await connect()

    assert.deepEqual({ status: res.status, body: await res.json() }, { status: 503, body: { error: "Base occupée, réessayer dans un instant" } })
    assert.equal(await release(), 0)
    // The refused opening is not kept: once the lock is gone, the database connects.
    assert.equal((await connect()).status, 200)
})

test("reports the configured busy timeout", async (t) => {
    const logged = t.mock.method(console, "error", () => {})
    const reports = () => logged.mock.calls.filter(call => /DB_BUSY_TIMEOUT_MS/.test(String(call.arguments[0]))).length
    const timeoutOf = async (value) => {
        if (value === undefined) delete process.env.DB_BUSY_TIMEOUT_MS
        else process.env.DB_BUSY_TIMEOUT_MS = value
        const db = await openDatabase(path.basename(await createEngineDb(app.dataRoot)))
        return new Promise((resolve, reject) => db.all("PRAGMA busy_timeout", (err, rows) => (err ? reject(err) : resolve(rows[0].timeout))))
    }

    assert.equal(await timeoutOf("250"), 250)
    // The largest delay SQLite takes: beyond it, SQLite would read the value as 0, no wait at all.
    assert.equal(await timeoutOf("2147483647"), 2147483647)
    // 5000 ms when the variable is missing or empty.
    assert.equal(await timeoutOf(undefined), 5000)
    assert.equal(await timeoutOf(""), 5000)
    assert.equal(reports(), 0)
    // Any other value keeps the default and is reported once, as the other numeric settings.
    for (const [index, value] of ["abc", "0", "-5", "1.5", "1e3", "2147483648"].entries()) {
        assert.equal(await timeoutOf(value), 5000, value)
        assert.equal(reports(), index + 1, value)
    }
})

test("POST /api/tagContent succeeds once the lock is released", async (t) => {
    const { file, headers } = await openedWith("200")
    const release = await holdLock(t, file)
    assert.equal((await tagContent(headers)).status, 503)

    assert.equal(await release(), 0)
    const res = await tagContent(headers)

    assert.equal(res.status, 201)
    assert.deepEqual(await res.json(), { id: 4, message: "Tagged content created successfully" })
    assert.deepEqual(await contentIds(file), [1, 2, 3, 4])
})
