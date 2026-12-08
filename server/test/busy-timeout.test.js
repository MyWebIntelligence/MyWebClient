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
import sqlite from "sqlite3"
import { authed, createEngineDb, eventually, openDb, startApp } from "./helpers.js"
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
// `mode` is "exclusive" for a lock that keeps readers out too, "read" for the shared lock of a
// reader, which keeps a commit out.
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
// POST /api/tags has tests of its own below, under the write lock and under the read lock of
// another process. POST /api/deleteTag has none here: it waits for the lock in withTransaction, as
// POST /api/deleteExpression does in this table.
const writes = [
    ["/api/readable", { id: 3, content: "Rewritten text." }, "SELECT id, readable, readable_at FROM expression ORDER BY id"],
    ["/api/updateTag", { id: 1, name: "Renamed", color: "#00ff00" }, "SELECT id, name, color FROM tag ORDER BY id"],
    ["/api/updateTagContent", { contentId: 1, tagId: 3, text: "first excerpt" }, "SELECT id, tag_id, text FROM taggedcontent ORDER BY id"],
    ["/api/deleteTaggedContent", { id: 1 }, "SELECT id FROM taggedcontent ORDER BY id"],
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

// The deletion of a media is withdrawn (CLI-037): its former path answers the 404 of an unknown
// route at once, under a wait long enough to tell, and no media goes.
test("POST /api/deleteMedia answers 404 while another process holds the write lock, and changes nothing", async (t) => {
    const { file, headers } = await openedWith("2000")
    const state = "SELECT id FROM media ORDER BY id"
    const before = await rowsOf(file, state)
    const release = await holdLock(t, file)

    const started = Date.now()
    const res = await app.request("/api/deleteMedia", { method: "POST", json: { url: "https://site-b.example.invalid/img/one.png", expressionId: 1 }, headers })
    const elapsed = Date.now() - started

    const body = await res.json()
    assert.equal(res.status, 404, JSON.stringify(body))
    assert.deepEqual(body, { error: "Route d'API inconnue" })
    assert.ok(elapsed < 1000, `${elapsed} ms`)
    assert.equal(await release(), 0)
    assert.deepEqual(await rowsOf(file, state), before)
})

// The tags of land 1 in the seed, as the interface sends them back, with tag 4 renamed and a new
// tag: a tree that writes if it can.
const changedTree = [
    { id: 1, name: "Actors", color: "#ff0000", children: [
        { id: 2, name: "Institutions", color: "#00ff00", children: [] },
        { id: 3, name: "Citizens", color: "#0000ff", children: [] }
    ] },
    { id: 4, name: "Topics", color: "#999999", children: [] },
    { name: "Places", color: "#123456", children: [] }
]
const tagState = "SELECT id, land_id, parent_id, name, sorting, color FROM tag ORDER BY id"

test("POST /api/tags answers 503 under the write lock of another process and writes nothing", async (t) => {
    const { file, headers } = await openedWith("200")
    const before = await rowsOf(file, tagState)
    const release = await holdLock(t, file)
    const logged = t.mock.method(console, "error", () => {})

    const res = await app.request("/api/tags", { method: "POST", json: { landId: 1, tags: changedTree }, headers })

    const body = await res.json()
    assert.equal(res.status, 503, JSON.stringify(body))
    assertBusy(body, "Database error in setTags", logged)
    assert.equal(await release(), 0)
    assert.deepEqual(await rowsOf(file, tagState), before)
})

// The rules of structure apply before any connection: a malformed tree does not wait for the lock.
test("POST /api/tags answers 400 for a malformed tree under the write lock of another process, without waiting", async (t) => {
    const { file, headers } = await openedWith("2000")
    const before = await rowsOf(file, tagState)
    const release = await holdLock(t, file)
    t.mock.method(console, "error", () => {})
    const malformed = [...changedTree, { id: 4, name: "Again", color: "#999999", children: [] }]

    const started = Date.now()
    const res = await app.request("/api/tags", { method: "POST", json: { landId: 1, tags: malformed }, headers })
    const elapsed = Date.now() - started

    const body = await res.json()
    assert.equal(res.status, 400, JSON.stringify(body))
    assert.deepEqual(body, { error: "Invalid tag tree", errors: [{ path: [3], rule: "duplicate-id" }] })
    assert.ok(elapsed < 1000, `${elapsed} ms`)
    assert.equal(await release(), 0)
    assert.deepEqual(await rowsOf(file, tagState), before)
})

// Records, in their order, the statements SQLite starts on the connections of the server to
// `file`, each with the number of its connection: a trace is set on a connection at the first
// call made on it once the recording has started.
const traceStatements = (t, file) => {
    const statements = []
    const connections = new Map()
    const real = fs.realpathSync(file)
    for (const method of ["all", "get", "each", "run", "exec", "prepare"]) {
        const original = sqlite.Database.prototype[method]
        t.mock.method(sqlite.Database.prototype, method, function (...args) {
            if (this.filename === real && !connections.has(this)) {
                const connection = connections.size + 1
                connections.set(this, connection)
                this.on("trace", sql => statements.push({ connection, sql }))
            }
            return original.apply(this, args)
        })
    }
    return statements
}

test("POST /api/tags issues BEGIN before any write, and answers 503 under the read lock of another process and writes nothing", async (t) => {
    const { file, headers } = await openedWith("200")
    const before = await rowsOf(file, tagState)
    // A reader of another process: the write lock can be taken and the writes made, but the commit
    // waits for the reader to end.
    const release = await holdLock(t, file, "read")
    const logged = t.mock.method(console, "error", () => {})
    const trace = traceStatements(t, file)

    const res = await app.request("/api/tags", { method: "POST", json: { landId: 1, tags: changedTree }, headers })
    const body = await res.json()
    // The trace of a statement may come after the answer: the recording ends with the transaction.
    await eventually(() => assert.ok(trace.some(({ sql }) => /^(COMMIT|ROLLBACK)\b/i.test(sql)), JSON.stringify(trace)))
    const statements = trace.slice()

    // Every write is issued after BEGIN, on the connection of BEGIN.
    const begin = statements.find(({ sql }) => /^BEGIN\b/i.test(sql))
    const writes = statements.filter(({ sql }) => /^(INSERT|UPDATE|DELETE)\b/i.test(sql))
    const outside = writes.filter(write => !begin || write.connection !== begin.connection || statements.indexOf(write) < statements.indexOf(begin))
    assert.deepEqual(
        { status: res.status, written: writes.length > 0, outside: outside.map(({ sql }) => sql) },
        { status: 503, written: true, outside: [] },
        statements.map(({ connection, sql }) => `${connection} ${sql}`).join("\n")
    )
    assertBusy(body, "Database error in setTags", logged)
    assert.equal(await release(), 0)
    assert.deepEqual(await rowsOf(file, tagState), before)
})

// The read of the stored values and the UPDATE run on the connection of the transaction, after
// BEGIN: a read on the shared handle would wait there for a lock held elsewhere.
test("POST /api/updateTag reads and writes the tag on the connection of its transaction, after BEGIN", async (t) => {
    const { file, headers } = await openedWith("200")
    const trace = traceStatements(t, file)

    const res = await app.request("/api/updateTag", { method: "POST", json: { id: 4, name: "Subjects", color: "#999999" }, headers })
    assert.deepEqual({ status: res.status, body: await res.json() }, { status: 200, body: true })
    await eventually(() => assert.ok(trace.some(({ sql }) => /^COMMIT\b/i.test(sql)), JSON.stringify(trace)))
    const statements = trace.slice()

    const begin = statements.find(({ sql }) => /^BEGIN\b/i.test(sql))
    const onTag = statements.filter(({ sql }) => /^(SELECT|UPDATE)\b/i.test(sql) && /\btag\b/i.test(sql))
    const outside = onTag.filter(statement => !begin || statement.connection !== begin.connection || statements.indexOf(statement) < statements.indexOf(begin))
    assert.deepEqual(
        { read: onTag.some(({ sql }) => /^SELECT\b/i.test(sql)), written: onTag.some(({ sql }) => /^UPDATE\b/i.test(sql)), outside: outside.map(({ sql }) => sql) },
        { read: true, written: true, outside: [] },
        statements.map(({ connection, sql }) => `${connection} ${sql}`).join("\n")
    )
    assert.deepEqual(await rowsOf(file, "SELECT name, color FROM tag WHERE id = 4"), [{ name: "Subjects", color: "#999999" }])
})

// More writes of the tags of one database than the 4 threads of the pool of libuv, under the
// write lock of another process. A transaction that waits for the lock waits on a thread of the
// pool: had each one waited there, the 4 threads taken would have kept every statement of the
// process, on any database, waiting up to DB_BUSY_TIMEOUT_MS. The file has other names too, hard
// links under DATA_ROOT: the writes sent through them wait in the same queue. A write of another
// database waits in none of them.
test("POST /api/tags writes queued on one locked database leave another database answering", { timeout: 20000 }, async (t) => {
    const { file, headers } = await openedWith("3000")
    const other = await openedWith("3000")
    const real = fs.realpathSync(file)
    const links = [1, 2, 3, 4].map((index) => {
        const link = path.join(app.dataRoot, `link-${index}-${path.basename(file)}`)
        fs.linkSync(file, link)
        return link
    })
    // The names of the file, as the server resolves them
    const names = new Set([real, ...links.map(link => fs.realpathSync(link))])
    const runs = t.mock.method(sqlite.Database.prototype, "run")
    const begun = () => runs.mock.calls.filter(call => names.has(call.this.filename) && call.arguments[0] === "BEGIN IMMEDIATE").length
    const release = await holdLock(t, file)
    const logged = t.mock.method(console, "error", () => {})
    const pause = () => new Promise((resolve) => setTimeout(resolve, 200))

    // The whole tree of land 1, tag 4 renamed and no new tag: each write that succeeds writes the
    // same rows.
    const tree = changedTree.slice(0, 2)
    const writeOn = (requestHeaders) => app.request("/api/tags", {
        method: "POST", json: { landId: 1, tags: tree }, headers: requestHeaders, signal: AbortSignal.timeout(15000)
    })
    const writes = Array.from({ length: 6 }, () => writeOn(headers))
    // A transaction waits for the lock; the others have the time to reach the pool, if they go there.
    await eventually(() => assert.ok(begun() >= 1), { timeout: 5000 })
    await pause()

    const started = Date.now()
    const lands = await app.request("/api/lands", { headers: other.headers })
    const waited = Date.now() - started
    assert.equal(lands.status, 200)
    assert.ok(waited < 1000, `${waited} ms`)
    // One transaction at a time on the locked file: the others wait for their turn.
    assert.equal(begun(), 1)

    // A write of another database does not wait behind the queue of the locked file: it answers
    // well before DB_BUSY_TIMEOUT_MS, or not at all within the bound.
    const otherStarted = Date.now()
    const otherWrite = writeOn(other.headers)
    const otherWaited = await Promise.race([
        otherWrite.then(() => Date.now() - otherStarted),
        new Promise((resolve) => setTimeout(() => resolve(Infinity), 1500))
    ])
    assert.ok(otherWaited < 1000, `${otherWaited} ms`)

    // Writes through the other names of the locked file join its queue: no other transaction
    // begins, and another database still answers.
    writes.push(...links.map(link => writeOn({ ...headers, "X-MWI-Database": path.basename(link) })))
    await pause()
    const linksStarted = Date.now()
    const again = await app.request("/api/lands", { headers: other.headers })
    const linksWaited = Date.now() - linksStarted
    assert.equal(again.status, 200)
    assert.ok(linksWaited < 1000, `${linksWaited} ms`)
    assert.equal(begun(), 1)

    assert.equal(await release(), 0)
    // Each write answers: 503 if the lock outlasts its wait, as any write under a lock, or true.
    for (const res of [...await Promise.all(writes), await otherWrite]) {
        const body = await res.json()
        if (res.status === 503) assertBusy(body, "Database error in setTags", logged)
        else assert.deepEqual({ status: res.status, body }, { status: 200, body: true })
    }
    assert.deepEqual(await rowsOf(file, "SELECT name FROM tag WHERE id = 4"), [{ name: "Topics" }])
    assert.deepEqual(await rowsOf(other.file, "SELECT name FROM tag WHERE id = 4"), [{ name: "Topics" }])
})

// No other process: the write lock is held by the transaction of a POST /api/tags of this one. A
// write made on the handle the requests share would wait there for that lock, and the reads of the
// same database behind it, until DB_BUSY_TIMEOUT_MS, the transaction itself waiting meanwhile for
// a process that no longer answers. The first write of the transaction is held until the reads
// have answered: the transaction holds the write lock all along.
test("POST /api/updateTag answers 200 while a POST /api/tags transaction and reads of the same database are in flight", { timeout: 10000 }, async (t) => {
    const { file, headers } = await openedWith("1000")
    const handle = await openDatabase(path.basename(file))
    const real = fs.realpathSync(file)
    let hold
    const held = new Promise((resolve) => { hold = resolve })
    let resume
    const resumed = new Promise((resolve) => { resume = resolve })
    const run = sqlite.Database.prototype.run
    t.mock.method(sqlite.Database.prototype, "run", function (sql, ...rest) {
        if (hold && this !== handle && this.filename === real && /^(INSERT|UPDATE)\b/.test(sql)) {
            hold()
            hold = null
            resumed.then(() => run.call(this, sql, ...rest))
            return this
        }
        return run.call(this, sql, ...rest)
    })
    const request = (route, options) => app.request(route, { headers, signal: AbortSignal.timeout(8000), ...options })

    const tags = request("/api/tags", { method: "POST", json: { landId: 1, tags: changedTree } })
    await held
    const update = request("/api/updateTag", { method: "POST", json: { id: 1, name: "Renamed", color: "#00ff00" } })
    // The update has the time to reach the shared handle, if it goes there.
    await new Promise((resolve) => setTimeout(resolve, 200))
    const started = Date.now()
    const reads = await Promise.all([0, 1].map(() => request("/api/tags?landId=1")))
    const waited = Date.now() - started
    resume()

    const updated = await update
    assert.deepEqual(
        { status: updated.status, body: await updated.json(), reads: reads.map(res => res.status), readsWaited: waited < 500 },
        { status: 200, body: true, reads: [200, 200], readsWaited: true },
        `reads answered in ${waited} ms`
    )
    const saved = await tags
    assert.deepEqual({ status: saved.status, body: await saved.json() }, { status: 200, body: true })
    // The update comes after the tree, in the order of the requests.
    assert.deepEqual(await rowsOf(file, "SELECT id, name, color FROM tag WHERE id IN (1, 4, 5) ORDER BY id"), [
        { id: 1, name: "Renamed", color: "#00ff00" },
        { id: 4, name: "Topics", color: "#999999" },
        { id: 5, name: "Places", color: "#123456" }
    ])
})

// The same, for the two writes of a tagged content: each reads before it writes, the tag and the
// expression, or the tagged content and the new tag. On the shared handle, they would wait there
// for the write lock of the transaction of the tree, and the reads of the same database behind
// them; in a transaction of their own, they wait for their turn in the queue of the file.
test("POST /api/tagContent and POST /api/updateTagContent answer while a POST /api/tags transaction and reads of the same database are in flight", { timeout: 10000 }, async (t) => {
    const { file, headers } = await openedWith("1000")
    const handle = await openDatabase(path.basename(file))
    const real = fs.realpathSync(file)
    let hold
    const held = new Promise((resolve) => { hold = resolve })
    let resume
    const resumed = new Promise((resolve) => { resume = resolve })
    const run = sqlite.Database.prototype.run
    t.mock.method(sqlite.Database.prototype, "run", function (sql, ...rest) {
        if (hold && this !== handle && this.filename === real && /^(INSERT|UPDATE)\b/.test(sql)) {
            hold()
            hold = null
            resumed.then(() => run.call(this, sql, ...rest))
            return this
        }
        return run.call(this, sql, ...rest)
    })
    const request = (route, options) => app.request(route, { headers, signal: AbortSignal.timeout(8000), ...options })

    const tags = request("/api/tags", { method: "POST", json: { landId: 1, tags: changedTree } })
    await held
    const created = request("/api/tagContent", { method: "POST", json: excerpt })
    // The text goes with the tag, as the interface sends it today; it is not read.
    const updated = request("/api/updateTagContent", { method: "POST", json: { contentId: 1, tagId: 3, text: "first excerpt" } })
    // The two writes have the time to reach the shared handle, if they go there.
    await new Promise((resolve) => setTimeout(resolve, 200))
    const started = Date.now()
    const reads = await Promise.all([0, 1].map(() => request("/api/tags?landId=1")))
    const waited = Date.now() - started
    resume()

    const [create, update] = await Promise.all([created, updated])
    assert.deepEqual(
        {
            created: { status: create.status, body: await create.json() },
            updated: { status: update.status, body: await update.json() },
            reads: reads.map(res => res.status),
            readsWaited: waited < 500
        },
        {
            created: { status: 201, body: { id: 4, message: "Tagged content created successfully" } },
            updated: { status: 200, body: true },
            reads: [200, 200],
            readsWaited: true
        },
        `reads answered in ${waited} ms`
    )
    const saved = await tags
    assert.deepEqual({ status: saved.status, body: await saved.json() }, { status: 200, body: true })
    assert.deepEqual(await rowsOf(file, "SELECT id, tag_id, expression_id, text, from_char, to_char FROM taggedcontent ORDER BY id"), [
        { id: 1, tag_id: 3, expression_id: 1, text: "first excerpt", from_char: 4, to_char: 17 },
        { id: 2, tag_id: 3, expression_id: 1, text: "second excerpt", from_char: 35, to_char: 49 },
        { id: 3, tag_id: 2, expression_id: 2, text: "third excerpt", from_char: 20, to_char: 33 },
        { id: 4, tag_id: 4, expression_id: 2, text: "Another page", from_char: 0, to_char: 12 }
    ])
})

// The same, for the readable text of an expression: it writes the text, then reads the tagged
// contents of the expression and writes the bounds that change. On the shared handle, the write
// would wait there for the write lock of the transaction of the tree, and the reads of the same
// database behind it; in a transaction of its own, it waits for its turn in the queue of the file.
test("POST /api/readable answers while a POST /api/tags transaction and reads of the same database are in flight", { timeout: 10000 }, async (t) => {
    const { file, headers } = await openedWith("1000")
    const handle = await openDatabase(path.basename(file))
    const real = fs.realpathSync(file)
    let hold
    const held = new Promise((resolve) => { hold = resolve })
    let resume
    const resumed = new Promise((resolve) => { resume = resolve })
    const run = sqlite.Database.prototype.run
    t.mock.method(sqlite.Database.prototype, "run", function (sql, ...rest) {
        if (hold && this !== handle && this.filename === real && /^(INSERT|UPDATE)\b/.test(sql)) {
            hold()
            hold = null
            resumed.then(() => run.call(this, sql, ...rest))
            return this
        }
        return run.call(this, sql, ...rest)
    })
    const request = (route, options) => app.request(route, { headers, signal: AbortSignal.timeout(8000), ...options })

    const tags = request("/api/tags", { method: "POST", json: { landId: 1, tags: changedTree } })
    await held
    // "first excerpt" stays at [4, 17); "second excerpt" is gone.
    const content = "The first excerpt stays, the second one is gone."
    const saved = request("/api/readable", { method: "POST", json: { id: 1, content } })
    // The write has the time to reach the shared handle, if it goes there.
    await new Promise((resolve) => setTimeout(resolve, 200))
    const started = Date.now()
    const reads = await Promise.all([0, 1].map(() => request("/api/tags?landId=1")))
    const waited = Date.now() - started
    resume()

    const save = await saved
    assert.deepEqual(
        { saved: { status: save.status, body: await save.json() }, reads: reads.map(res => res.status), readsWaited: waited < 500 },
        { saved: { status: 200, body: { saved: true, relevanceStale: true, unmatchedTaggedContent: [2] } }, reads: [200, 200], readsWaited: true },
        `reads answered in ${waited} ms`
    )
    const tree = await tags
    assert.deepEqual({ status: tree.status, body: await tree.json() }, { status: 200, body: true })
    const [expression] = await rowsOf(file, "SELECT readable, readable_at FROM expression WHERE id = 1")
    assert.equal(expression.readable, content)
    assert.match(expression.readable_at, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{6}$/)
    assert.deepEqual(await rowsOf(file, "SELECT id, from_char, to_char FROM taggedcontent ORDER BY id"), [
        { id: 1, from_char: 4, to_char: 17 },
        { id: 2, from_char: -1, to_char: -1 },
        { id: 3, from_char: 20, to_char: 33 }
    ])
})

// The handle on which POST /api/tags answered 503, its transaction refused by an exclusive lock, is
// retired once its file is replaced by a rename and designated again. closeAll() resolves once
// every close it waits for has ended, that of the retired handle included: the test waits for the
// end of that close, not for a fixed delay.
test("a handle on which POST /api/tags answered 503 under an exclusive lock closes once its file is replaced", { timeout: 10000 }, async (t) => {
    const { file, headers } = await openedWith("200")
    const handle = await openDatabase(path.basename(file))
    const release = await holdLock(t, file, "exclusive")
    const prepare = t.mock.method(handle, "prepare")
    const res = await app.request("/api/tags", { method: "POST", json: { landId: 1, tags: [] }, headers })
    // Nothing is prepared on the handle: no statement is left for the garbage collector to
    // finalize, whose timing would decide the close
    assert.equal(prepare.mock.callCount(), 0)
    assert.deepEqual({ status: res.status, error: (await res.json()).error }, { status: 503, error: "Database error in setTags" })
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
