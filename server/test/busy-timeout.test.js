// File: server/test/busy-timeout.test.js
// A write on a database whose lock another process holds waits DB_BUSY_TIMEOUT_MS, then answers
// 503. The lock is held by fixtures/hold-write-lock.js, started as a process of its own. The
// registry keeps a handle and its delay: each test sets the variable before the first opening of
// its own database.

import test, { after, before } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { authed, createEngineDb, openDb, startApp } from "./helpers.js"
import { openDatabase } from "../src/databases.js"

const holdWriteLock = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "hold-write-lock.js")
const excerpt = { tagId: 4, expressionId: 2, text: "Another page", start: 0, end: 12 }
const busy = { error: "Database error in setTaggedContent", details: "SQLITE_BUSY: database is locked" }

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
const holdLock = (t, file) => new Promise((resolve, reject) => {
    const holder = spawn(process.execPath, [holdWriteLock, file], { stdio: ["pipe", "pipe", "inherit"] })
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

    const started = Date.now()
    const res = await tagContent(headers)
    const waited = Date.now() - started

    assert.equal(res.status, 503)
    assert.deepEqual(await res.json(), busy)
    // The server waited for the lock before it gave up.
    assert.ok(waited >= 150, `${waited} ms`)
    assert.equal(await release(), 0)
    assert.deepEqual(await contentIds(file), [1, 2, 3])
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
    // 5000 ms when the variable is missing or empty.
    assert.equal(await timeoutOf(undefined), 5000)
    assert.equal(await timeoutOf(""), 5000)
    assert.equal(reports(), 0)
    // Any other value keeps the default and is reported once, as the other numeric settings.
    for (const [index, value] of ["abc", "0", "-5", "1.5", "1e3"].entries()) {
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
