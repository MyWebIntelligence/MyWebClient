// File: server/test/error-leak.test.js
// A request that SQLite, or the parser of a page, makes fail answers its label and a request id,
// never the message of the error, which names tables, columns, files or addresses; the server log
// keeps that message, with the same id. The database of these tests lacks a table that several
// reads join; the parser and the statements that throw are mocks.

import test, { before, after } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import Mercury from "@postlight/mercury-parser"
import sqlite from "sqlite3"
import { authed, createEngineDb, openDb, startApp } from "./helpers.js"

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

let app
let headers // a token, and the name of the database without its domain table

before(async () => {
    app = await startApp()
    const file = await createEngineDb(app.dataRoot)
    const db = await openDb(file)
    try {
        // openDb() turns foreign keys on, and the expressions point to their domains.
        await db.run("PRAGMA foreign_keys = OFF")
        await db.run("DROP TABLE domain")
    } finally {
        await db.close()
    }
    headers = { ...(await authed(app)), "X-MWI-Database": path.basename(file) }
})

after(async () => {
    if (app) await app.stop()
})

const expressions = () => app.request("/api/expressions?landId=1", { headers })

// The answer is the label and a request id, and nothing of `leaks`.
const assertHidden = async (response, error, leaks) => {
    const text = await response.text()
    const { request_id: requestId, ...body } = JSON.parse(text)
    assert.deepEqual({ status: response.status, body }, { status: 500, body: { error } })
    assert.match(requestId, uuid)
    for (const leak of leaks) {
        assert.equal(text.includes(leak), false, leak)
    }
    return requestId
}

test("GET /api/expressions on a database without the domain table leaks neither a table name nor a path", async (t) => {
    t.mock.method(console, "error", () => {})
    await assertHidden(await expressions(), "Database error in getExpressions", ["domain", "SQLITE", app.dataRoot, app.root])
})

test("logs the SQL detail with the request id returned to the client", async (t) => {
    const logged = t.mock.method(console, "error", () => {})
    const { request_id: requestId } = await (await expressions()).json()
    const lines = logged.mock.calls.map(call => call.arguments.join(" "))
    assert.ok(lines.some(line => line.includes(requestId) && line.includes("SQLITE_ERROR: no such table: domain")), lines.join("\n"))
    // Each answer has an id of its own.
    const again = await (await expressions()).json()
    assert.notEqual(again.request_id, requestId)
})

test("the other reads of the domain table answer a request id and no SQLite message", async (t) => {
    t.mock.method(console, "error", () => {})
    const reads = [
        ["/api/domain?id=1", "Database error in getDomain"],
        ["/api/expression?id=1", "Database error in getExpression"],
        ["/api/prev?id=2&landId=1", "Database error in getSiblingExpression"],
        ["/api/next?id=2&landId=1", "Database error in getSiblingExpression"]
    ]
    for (const [route, error] of reads) {
        await assertHidden(await app.request(route, { headers }), error, ["domain", "SQLITE"])
    }
})

test("GET /api/readable answers a request id and not the message of a parser that fails", async (t) => {
    const logged = t.mock.method(console, "error", () => {})
    // Expression 3 has no readable text: the route asks the parser for its page.
    const failure = new Error("synthetic parser failure on https://private.example.invalid/page")
    const parse = t.mock.method(Mercury, "parse", async () => { throw failure })
    const rejected = await assertHidden(await app.request("/api/readable?id=3", { headers }), "Error parsing content with Mercury", ["private.example.invalid", "synthetic"])
    parse.mock.mockImplementation(() => { throw failure })
    const thrown = await assertHidden(await app.request("/api/readable?id=3", { headers }), "Exception during content parsing", ["private.example.invalid", "synthetic"])
    const lines = logged.mock.calls.map(call => call.arguments.join(" "))
    for (const requestId of [rejected, thrown]) {
        assert.ok(lines.some(line => line.includes(requestId) && line.includes(failure.message)), lines.join("\n"))
    }
})

test("a statement that throws answers a request id and not its message", async (t) => {
    t.mock.method(console, "error", () => {})
    const failure = "synthetic failure of a statement on /private/path/engine.db"
    // Only the statements of the two routes throw: the server runs others on the same prototype.
    const { all, run } = sqlite.Database.prototype
    t.mock.method(sqlite.Database.prototype, "all", function (sql, ...rest) {
        if (sql === "SELECT id, name FROM land ORDER BY id") throw new Error(failure)
        return all.call(this, sql, ...rest)
    })
    t.mock.method(sqlite.Database.prototype, "run", function (sql, ...rest) {
        if (sql.startsWith("UPDATE expression SET readable")) throw new Error(failure)
        return run.call(this, sql, ...rest)
    })
    await assertHidden(await app.request("/api/lands", { headers }), "Internal server error during database operation", ["private", "synthetic"])
    // The save runs in a transaction: the statement that throws rejects it, under the label of the
    // route.
    const save = await app.request("/api/readable", { method: "POST", json: { id: 3, content: "Rewritten text." }, headers })
    await assertHidden(save, "Database error in saveReadable", ["private", "synthetic"])
})

test("a read whose statement fails answers a request id and not its message", async (t) => {
    t.mock.method(console, "error", () => {})
    const failure = "SQLITE_ERROR: synthetic failure of a statement on /private/path/engine.db"
    // The statements of the routes fail through their callback; those of the registry still run.
    const failing = (original) => function (sql, ...rest) {
        if (/^(PRAGMA|SELECT name FROM sqlite_master)/.test(sql)) return original.call(this, sql, ...rest)
        const callback = rest.find(arg => typeof arg === "function")
        process.nextTick(() => callback.call(this, new Error(failure)))
        return this
    }
    t.mock.method(sqlite.Database.prototype, "all", failing(sqlite.Database.prototype.all))
    t.mock.method(sqlite.Database.prototype, "get", failing(sqlite.Database.prototype.get))
    const reads = [
        ["/api/lands", "Database error in getLands"],
        ["/api/land?id=1", "Database error in getLand"],
        ["/api/readable?id=1", "Database error in getReadable"],
        ["/api/tags?landId=1", "Database error in getTags"],
        ["/api/taggedContent?expressionId=1", "Database error in getTaggedContent"]
    ]
    for (const [route, error] of reads) {
        await assertHidden(await app.request(route, { headers }), error, ["private", "synthetic", "SQLITE"])
    }
})
