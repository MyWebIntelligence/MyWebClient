// File: server/test/database-per-request.test.js
// Each request of the data router names its database in the X-MWI-Database header: two clients
// on two databases no longer write into the database of whoever connected last.

import test, { after, before } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import path from "node:path"
import sqlite from "sqlite3"
import { authed, createEngineDb, eventually, holdLock, openDb, startApp } from "./helpers.js"

let app

// In production, as in the image: the search for a static file of the path comes before every
// route, the wait that "a request whose client has left before its route runs" holds. Outside
// production nothing comes between a request and its route.
before(async () => { app = await startApp({ production: true }) })
after(() => app.stop())

// The token of an admin account and the header that names the database.
const on = async (file) => ({ ...(await authed(app)), "X-MWI-Database": path.basename(file) })

const connect = async (file) => {
    const response = await app.request("/api/connect", { method: "POST", json: { db: path.basename(file) }, headers: await authed(app) })
    assert.deepEqual(await response.json(), { database: path.basename(file) })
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

test("POST /api/updateTag writes into the file that replaced the database by a rename", async (t) => {
    const file = await createEngineDb(app.dataRoot)
    const headers = await on(file)
    // The server opens the database and keeps its handle.
    const { handle } = await serverHandle(t, headers)
    const closes = t.mock.method(sqlite.Database.prototype, "close")

    // A new version takes the name of the database by a rename, as an upload or the engine does.
    const replacement = await createEngineDb(app.root)
    const prepared = await openDb(replacement)
    await prepared.run("UPDATE land SET name = 'replaced' WHERE id = 1")
    await prepared.close()
    fs.renameSync(replacement, file)

    const response = await app.request("/api/updateTag", { method: "POST", json: { id: 1, name: "Renamed", color: "#00ff00" }, headers })

    assert.deepEqual({ status: response.status, body: await response.json() }, { status: 200, body: true })
    // The handle of the file that lost its name is closed, once. The connection of the transaction
    // of the update bears the same file name.
    assert.equal(closes.mock.calls.filter(call => call.this === handle).length, 1)
    const db = await openDb(file)
    try {
        assert.deepEqual(await db.get("SELECT name, color FROM tag WHERE id = 1"), { name: "Renamed", color: "#00ff00" })
    } finally {
        await db.close()
    }
    // The query has no ORDER BY: the lands are sorted here.
    const lands = await (await app.request("/api/lands", { headers })).json()
    assert.deepEqual(lands.sort((x, y) => x.id - y.id), [{ id: 1, name: "replaced" }, { id: 2, name: "beta" }])
})

test("GET /api/lands reads a name outside ASCII encoded in X-MWI-Database, and answers 400 for a malformed encoding", async () => {
    // A header value carries no character outside latin-1: the interface sends the name encoded.
    fs.copyFileSync(await createEngineDb(), path.join(app.dataRoot, "été.db"))
    const encoded = { ...(await authed(app)), "X-MWI-Database": encodeURIComponent("été.db") }
    const lands = await app.request("/api/lands", { headers: encoded })
    assert.equal(lands.status, 200)
    assert.deepEqual(await lands.json(), [{ id: 1, name: "alpha" }, { id: 2, name: "beta" }])

    const malformed = await app.request("/api/lands", { headers: { ...(await authed(app)), "X-MWI-Database": "%E0%A4%A" } })
    assert.deepEqual({ status: malformed.status, body: await malformed.json() }, {
        status: 400,
        body: { error: "En-tête X-MWI-Database mal encodé" }
    })
})

test("GET /api/lands reads names with reserved characters and a percent sign, encoded as a URI component in X-MWI-Database", async () => {
    // Names the upload admits. decodeURI would leave %2B, %26 and %23 as they are, and a second
    // decoding would read the % of "50%.db" as the start of an escape.
    for (const name of ["a+b&c#1.db", "50%.db"]) {
        fs.copyFileSync(await createEngineDb(), path.join(app.dataRoot, name))
        const lands = await app.request("/api/lands", { headers: { ...(await authed(app)), "X-MWI-Database": encodeURIComponent(name) } })
        assert.equal(lands.status, 200, name)
        assert.deepEqual(await lands.json(), [{ id: 1, name: "alpha" }, { id: 2, name: "beta" }], name)
    }
})

// Statements of the server, to tell its calls apart in a spy.
const LANDS = "SELECT id, name FROM land ORDER BY id"

// Opens the database through the server, with a spy on the reads of every connection, and returns
// the handle the server keeps for it: the connection that read the lands.
const serverHandle = async (t, headers) => {
    const reads = t.mock.method(sqlite.Database.prototype, "all")
    assert.equal((await app.request("/api/lands", { headers })).status, 200)
    return { handle: reads.mock.calls.find(call => call.arguments[0] === LANDS).this, reads }
}

// A spy on the statements run by every connection. began() tells whether a connection of its own,
// on the file of `handle`, has asked for the write lock of a transaction.
const transactionSpy = (t, handle) => {
    const runs = t.mock.method(sqlite.Database.prototype, "run")
    return () => runs.mock.calls.some(call => call.this !== handle && call.this.filename === handle.filename && call.arguments[0] === "BEGIN IMMEDIATE")
}

// Puts a new version of the database under its name by a rename, as the engine does: its first
// land is named "replaced".
const replaceByRename = async (file) => {
    const replacement = await createEngineDb(app.root)
    const prepared = await openDb(replacement)
    await prepared.run("UPDATE land SET name = 'replaced' WHERE id = 1")
    await prepared.close()
    fs.renameSync(replacement, file)
}

// One request as a client writes it on a bare connection, with a JSON body when one is given.
const requestText = (method, route, headers, json) => {
    const body = json === undefined ? "" : JSON.stringify(json)
    const fields = json === undefined ? headers : { ...headers, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) }
    return [
        `${method} ${route} HTTP/1.1`,
        `Host: ${new URL(app.url).host}`,
        ...Object.entries(fields).map(([name, value]) => `${name}: ${value}`),
        "",
        body
    ].join("\r\n")
}

// Writes its requests in one block on a bare connection, as a client that does not wait for an
// answer before it asks again, and reads nothing. Resolves with the connection once the block is
// written: destroy() is the client leaving.
const writeAtOnce = (...requests) => new Promise((resolve, reject) => {
    const { hostname, port } = new URL(app.url)
    const socket = net.connect(Number(port), hostname)
    socket.on("error", reject) // has no effect once the block is written: a reset is not a failure
    socket.once("connect", () => socket.write(requests.join(""), () => resolve(socket)))
})

// Holds the first call of fs[method] that `matches` until release(). `resumed` resolves once the
// callback of the held call has returned.
const holdFsCall = (t, method, matches) => {
    const original = fs[method]
    let reach
    let release
    let resume
    let held = false
    const reached = new Promise((resolve) => { reach = resolve })
    const released = new Promise((resolve) => { release = resolve })
    const resumed = new Promise((resolve) => { resume = resolve })
    t.mock.method(fs, method, (...args) => {
        if (held || !matches(...args)) return original(...args)
        held = true
        reach()
        const callback = args.pop()
        released.then(() => original(...args, (...results) => {
            try {
                callback(...results)
            } finally {
                resume()
            }
        }))
    })
    return { reached, release, resumed }
}

// Records in their order the answers of the requests marked by an X-Probe header ("answered <its
// value>", once the route calls end() on its response) and the calls to close() on the handles
// that `isHandle` accepts ("closed"). Set up before the requests it watches.
const recordOrder = (t, isHandle) => {
    const events = []
    const end = http.ServerResponse.prototype.end
    t.mock.method(http.ServerResponse.prototype, "end", function (...args) {
        const probe = this.req && this.req.headers["x-probe"]
        if (probe) events.push(`answered ${probe}`)
        return end.apply(this, args)
    })
    const close = sqlite.Database.prototype.close
    t.mock.method(sqlite.Database.prototype, "close", function (...args) {
        if (isHandle(this)) events.push("closed")
        return close.apply(this, args)
    })
    return events
}

test("a request in flight keeps the handle of a database replaced under it, closed once it has answered", { timeout: 20000 }, async (t) => {
    const file = await createEngineDb(app.dataRoot)
    const headers = await on(file)
    const { handle } = await serverHandle(t, headers)
    const closes = t.mock.method(sqlite.Database.prototype, "close")
    const closed = () => closes.mock.calls.filter(call => call.this === handle).length
    const began = transactionSpy(t, handle)

    // A: a write of the tags that holds the handle of the file while its transaction, on a
    // connection of its own, waits for the exclusive lock of another process. Land 2 has no tag:
    // the empty tree is its whole tree.
    const release = await holdLock(t, file, "exclusive")
    const a = app.request("/api/tags", { method: "POST", json: { landId: 2, tags: [] }, headers, signal: AbortSignal.timeout(15000) })
    await eventually(() => assert.equal(began(), true), { timeout: 5000 })

    // The database is replaced by a rename. B, on the new file, answers from it.
    await replaceByRename(file)
    const b = await app.request("/api/lands", { headers })
    assert.equal(b.status, 200)
    assert.deepEqual((await b.json()).sort((x, y) => x.id - y.id), [{ id: 1, name: "replaced" }, { id: 2, name: "beta" }])
    // A still holds the handle of the file that lost its name: it is not closed under it.
    assert.equal(closed(), 0)

    assert.equal(await release(), 0)
    const answered = await a
    assert.deepEqual({ status: answered.status, body: await answered.json() }, { status: 200, body: true })
    // Once A has answered, the old handle is closed, once, and the server still answers.
    await eventually(() => assert.equal(closed(), 1))
    assert.equal((await app.request("/api/lands", { headers })).status, 200)
    assert.equal(closed(), 1)
})

// The rename comes between two writes of the transaction. SQLite refuses a write into a file that
// lost its name only at the first write of a transaction, in rollback journal mode, and never in
// WAL mode: the writes that follow would go to the old file (rollback journal), or to the WAL of
// the name, read as pages of the replacement (WAL).
test("POST /api/tags on a database replaced by rename during its transaction rolls back and answers 500", { timeout: 20000 }, async (t) => {
    let round // the file of the round, its replacement, and how far the transaction has gone
    const run = sqlite.Database.prototype.run
    t.mock.method(sqlite.Database.prototype, "run", function (sql, ...rest) {
        if (round && !round.renamed && this.filename === round.real) {
            if (round.wrote) {
                round.renamed = true
                fs.renameSync(round.replacement, round.file)
            } else if (/^(INSERT|UPDATE|DELETE)\b/.test(sql)) {
                round.wrote = true
            }
        }
        return run.call(this, sql, ...rest)
    })
    const logged = t.mock.method(console, "error", () => {})
    const state = async (file) => {
        const db = await openDb(file)
        try {
            return { lands: await db.all("SELECT id, name FROM land ORDER BY id"), tags: await db.all("SELECT id, land_id, name FROM tag ORDER BY id") }
        } finally {
            await db.close()
        }
    }

    for (const mode of ["delete", "wal"]) {
        const file = await createEngineDb(app.dataRoot)
        const headers = await on(file)
        // The replacement: its first land is named "replaced". Both files in the journal mode of
        // the round.
        const replacement = await createEngineDb(app.root)
        for (const target of [file, replacement]) {
            const db = await openDb(target)
            await db.all(`PRAGMA journal_mode = ${mode}`)
            if (target === replacement) await db.run("UPDATE land SET name = 'replaced' WHERE id = 1")
            await db.close()
        }
        // A hard link keeps the file that loses its name readable.
        const old = path.join(app.root, `old-${mode}.db`)
        fs.linkSync(file, old)
        const before = { named: await state(replacement), old: await state(file) }
        round = { file, real: fs.realpathSync(file), replacement, wrote: false, renamed: false }

        // Three new tags on land 2, which has none: the rename comes before the second INSERT.
        const res = await app.request("/api/tags", { method: "POST", json: { landId: 2, tags: [
            { name: "A", color: "#111111", children: [{ name: "B", color: "#222222", children: [] }] },
            { name: "C", color: "#333333", children: [] }
        ] }, headers })

        const { request_id: requestId, ...body } = await res.json()
        assert.deepEqual({ status: res.status, body, renamed: round.renamed }, { status: 500, body: { error: "Database error in setTags" }, renamed: true }, mode)
        const lines = logged.mock.calls.map(call => call.arguments.join(" "))
        assert.ok(lines.some(line => line.includes(requestId) && line.includes("SQLITE_READONLY_DBMOVED")), lines.join("\n"))
        // Neither file has any of the three tags.
        assert.deepEqual({ named: await state(file), old: await state(old) }, before, mode)
    }
})

// The file loses its name once the last check before the COMMIT has passed, while the COMMIT waits
// for a thread of the pool of libuv (a second and more when the pool is busy): here, in the call
// that asks for the COMMIT, before SQLite runs it. The COMMIT writes into the old file, which no
// name designates any longer; the check after the COMMIT refuses the success. Rollback journal
// mode: in WAL mode, the commit goes to the WAL of the name, which the check cannot take back.
test("POST /api/tags on a database replaced or deleted while its COMMIT waits answers 500", { timeout: 20000 }, async (t) => {
    let round // the file of the round, what takes its name, and whether the COMMIT has been asked for
    const run = sqlite.Database.prototype.run
    t.mock.method(sqlite.Database.prototype, "run", function (sql, ...rest) {
        if (round && !round.moved && sql === "COMMIT" && this.filename === round.real) {
            round.moved = true
            if (round.replacement) fs.renameSync(round.replacement, round.file)
            else fs.unlinkSync(round.file)
        }
        return run.call(this, sql, ...rest)
    })
    const logged = t.mock.method(console, "error", () => {})
    const tagsOf = async (file) => {
        const db = await openDb(file)
        try {
            return await db.all("SELECT id, land_id, name FROM tag ORDER BY id")
        } finally {
            await db.close()
        }
    }

    for (const [label, code] of [["replaced", "SQLITE_READONLY_DBMOVED"], ["deleted", "ENOENT"]]) {
        const file = await createEngineDb(app.dataRoot)
        const headers = await on(file)
        // A hard link keeps the file that loses its name readable.
        const old = path.join(app.root, `old-commit-${label}.db`)
        fs.linkSync(file, old)
        const before = await tagsOf(file)
        const replacement = label === "replaced" ? await createEngineDb(app.root) : null
        const replaced = replacement && await tagsOf(replacement)
        round = { file, real: fs.realpathSync(file), replacement, moved: false }

        const res = await app.request("/api/tags", { method: "POST", json: { landId: 2, tags: [{ name: "A", color: "#111111", children: [] }] }, headers })

        const body = await res.json()
        assert.deepEqual({ status: res.status, error: body.error, moved: round.moved }, { status: 500, error: "Database error in setTags", moved: true }, label)
        // The log names the cause under the id of the answer, never the path of the file; the
        // transaction, closed by its COMMIT, is not rolled back.
        const lines = logged.mock.calls.map(call => call.arguments.join(" "))
        assert.ok(lines.some(line => line.includes(body.request_id) && line.includes(code)), lines.join("\n"))
        assert.deepEqual(lines.filter(line => line.includes(app.root) || line.includes(fs.realpathSync(app.root)) || line.includes("Annulation")), [], label)
        // The write stays in the old file; the name keeps the replacement as it came, or nothing.
        assert.deepEqual(await tagsOf(old), [...before, { id: 5, land_id: 2, name: "A" }], label)
        assert.deepEqual(replacement ? await tagsOf(file) : fs.existsSync(file), replacement ? replaced : false, label)
    }
})

test("requests whose client leaves while they hold the handle give it back", { timeout: 20000 }, async (t) => {
    const file = await createEngineDb(app.dataRoot)
    const headers = await on(file)
    const { handle, reads } = await serverHandle(t, headers)
    const began = transactionSpy(t, handle)
    const closes = t.mock.method(sqlite.Database.prototype, "close")

    // The write lock of another process: the transaction of the update waits for it, on a
    // connection of its own, a read goes on.
    const release = await holdLock(t, file)
    // Two requests on one connection, the second one written once the first one waits for the
    // lock, whatever comes before the routes: the answer to the second one waits for the first
    // one. Under Node 20 that answer never hears that the client has left; only the connection
    // does.
    const socket = await writeAtOnce(requestText("POST", "/api/updateTag", headers, { id: 1, name: "Renamed", color: "#00ff00" }))
    await eventually(() => assert.equal(began(), true), { timeout: 5000 })
    socket.write(requestText("GET", "/api/lands", headers))
    // Both requests hold the handle: the update waits for the lock, the lands have been read.
    await eventually(() => {
        assert.equal(began(), true)
        assert.equal(reads.mock.calls.filter(call => call.this === handle && call.arguments[0] === LANDS).length, 2)
    }, { timeout: 5000 })
    socket.destroy()
    assert.equal(await release(), 0)
    // The update still runs to its end, in the file its client named.
    await eventually(async () => {
        const db = await openDb(file)
        try {
            assert.deepEqual(await db.get("SELECT name FROM tag WHERE id = 1"), { name: "Renamed" })
        } finally {
            await db.close()
        }
    })

    // Once the file is replaced, the handle that no request holds any longer is closed.
    await replaceByRename(file)
    assert.equal((await app.request("/api/lands", { headers })).status, 200)
    await eventually(() => assert.equal(closes.mock.calls.filter(call => call.this === handle).length, 1))
})

test("a write whose client leaves while it waits on a replaced database runs to its end, and the old handle closes once, after its answer", { timeout: 20000 }, async (t) => {
    const file = await createEngineDb(app.dataRoot)
    const headers = await on(file)
    const { handle } = await serverHandle(t, headers)
    const events = recordOrder(t, db => db === handle)
    const errors = t.mock.method(console, "error")
    const began = transactionSpy(t, handle)

    // A: a write of the tags that holds the handle of the file while its transaction, on a
    // connection of its own, waits for the exclusive lock of another process. Land 2 has no tag:
    // the empty tree is its whole tree.
    const release = await holdLock(t, file, "exclusive")
    const socket = await writeAtOnce(requestText("POST", "/api/tags", { ...headers, "X-Probe": "A" }, { landId: 2, tags: [] }))
    await eventually(() => assert.equal(began(), true), { timeout: 5000 })

    // The database is replaced by a rename: B, on the new file, retires the handle A holds.
    await replaceByRename(file)
    assert.equal((await app.request("/api/lands", { headers })).status, 200)
    // The client of A leaves. Once the server answers a request asked after, it has seen it leave.
    socket.destroy()
    assert.equal((await app.request("/api/auth/me")).status, 401)
    assert.deepEqual(events, [])

    assert.equal(await release(), 0)
    // A runs to its end, its answer lost; then the old handle is closed, once.
    await eventually(() => assert.deepEqual(events, ["answered A", "closed"]), { timeout: 5000 })
    assert.equal((await app.request("/api/lands", { headers })).status, 200)
    assert.deepEqual(events, ["answered A", "closed"])
    // A ran on the old file, never on a closed handle.
    assert.deepEqual(errors.mock.calls.map(call => call.arguments.join(" ")).filter(line => line.includes("SQLITE_MISUSE")), [])
})

test("a request whose client has left before its route runs still runs its route, then gives the handle back", { timeout: 20000 }, async (t) => {
    const file = await createEngineDb(app.dataRoot)
    const headers = await on(file)
    const { handle, reads } = await serverHandle(t, headers)
    const closes = t.mock.method(sqlite.Database.prototype, "close")

    // The search for a static file of the path comes before the route: it waits until the client
    // has left.
    const search = holdFsCall(t, "stat", target => String(target).endsWith(path.join("api", "lands")))
    const socket = await writeAtOnce(requestText("GET", "/api/lands", headers))
    await search.reached
    socket.destroy()
    // Once the server answers a request asked after, it has seen the client leave.
    assert.equal((await app.request("/api/auth/me")).status, 401)
    search.release()
    await search.resumed
    // The route of the request runs all the same: it reads the lands, for a client that is gone.
    await eventually(() => assert.equal(reads.mock.calls.filter(call => call.this === handle && call.arguments[0] === LANDS).length, 2))

    // Once it has answered, no request holds the handle: it is closed when the file is replaced.
    await replaceByRename(file)
    assert.equal((await app.request("/api/lands", { headers })).status, 200)
    await eventually(() => assert.equal(closes.mock.calls.filter(call => call.this === handle).length, 1))
})

test("a retired handle held by two requests closes once, after the second one has answered", { timeout: 20000 }, async (t) => {
    const file = await createEngineDb(app.dataRoot)
    const headers = await on(file)
    const { handle, reads } = await serverHandle(t, headers)
    const events = recordOrder(t, db => db === handle)

    // Two reads wait for the exclusive lock of another process, on the handle of the file.
    const release = await holdLock(t, file, "exclusive")
    const first = app.request("/api/lands", { headers: { ...headers, "X-Probe": "1" }, signal: AbortSignal.timeout(15000) })
    const second = app.request("/api/tags?landId=1", { headers: { ...headers, "X-Probe": "2" }, signal: AbortSignal.timeout(15000) })
    await eventually(() => {
        assert.equal(reads.mock.calls.filter(call => call.this === handle && call.arguments[0] === LANDS).length, 2)
        assert.equal(reads.mock.calls.some(call => call.this === handle && String(call.arguments[0]).startsWith("WITH RECURSIVE tagPath")), true)
    }, { timeout: 5000 })

    // The database is replaced by a rename: a read on the new file retires the handle both hold.
    await replaceByRename(file)
    assert.equal((await app.request("/api/lands", { headers })).status, 200)
    assert.deepEqual(events, [])

    assert.equal(await release(), 0)
    assert.equal((await first).status, 200)
    assert.equal((await second).status, 200)
    // Whichever answers first, the handle is closed once, after both answers.
    await eventually(() => assert.equal(events.length, 3))
    assert.deepEqual([...events.slice(0, 2)].sort(), ["answered 1", "answered 2"])
    assert.equal(events[2], "closed")
})

test("POST /api/connect holds no handle: the old one closes as soon as a request sees its file replaced", { timeout: 20000 }, async (t) => {
    const file = await createEngineDb(app.dataRoot)
    const headers = await on(file)
    await connect(file)
    const { handle } = await serverHandle(t, headers)
    const closes = t.mock.method(sqlite.Database.prototype, "close")

    await replaceByRename(file)
    assert.equal((await app.request("/api/lands", { headers })).status, 200)
    await eventually(() => assert.equal(closes.mock.calls.filter(call => call.this === handle).length, 1))
})

test("a replacement during the first opening of a database does not close the handle under the request that opens it", { timeout: 20000 }, async (t) => {
    // A database the server has never opened.
    const file = await createEngineDb(app.dataRoot)
    const real = fs.realpathSync(file)
    const headers = await on(file)
    const reads = t.mock.method(sqlite.Database.prototype, "all")
    let opened // the handle A opens, known once it runs its integrity check
    const events = recordOrder(t, db => db === opened)

    // A opens the database: its integrity check waits for the exclusive lock of another process.
    const release = await holdLock(t, file, "exclusive")
    const a = app.request("/api/lands", { headers: { ...headers, "X-Probe": "A" }, signal: AbortSignal.timeout(15000) })
    await eventually(() => {
        const check = reads.mock.calls.find(call => call.arguments[0] === "PRAGMA quick_check(1)" && call.this.filename === real)
        assert.ok(check, "no integrity check on the file yet")
        opened = check.this
    }, { timeout: 5000 })

    // The database is replaced by a rename: B, on the new file, retires the entry A is opening.
    await replaceByRename(file)
    const b = await app.request("/api/lands", { headers })
    assert.deepEqual((await b.json()).sort((x, y) => x.id - y.id), [{ id: 1, name: "replaced" }, { id: 2, name: "beta" }])
    assert.deepEqual(events, [])

    assert.equal(await release(), 0)
    const answered = await a
    assert.equal(answered.status, 200)
    // A read the file it opened, and its handle closes after its answer.
    assert.deepEqual((await answered.json()).sort((x, y) => x.id - y.id), [{ id: 1, name: "alpha" }, { id: 2, name: "beta" }])
    await eventually(() => assert.deepEqual(events, ["answered A", "closed"]))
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
