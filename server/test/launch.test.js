// File: server/test/launch.test.js
// Launches the real entry point with plain node, as a separate process, from a temporary working
// directory that holds a test .env file (a synthetic JWT_SECRET and a sentinel key).
// The server only receives PATH, HOME, PORT and ADMIN_DB_PATH, and DATA_ROOT when a test connects
// a database; the admin account is created by initAdmin.js, run first from the same directory.
// Every file is created under os.tmpdir().

import test, { before, after, describe } from "node:test"
import assert from "node:assert/strict"
import { execFile, spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import jwt from "jsonwebtoken"
import { createEngineDb, eventually, holdLock, openDb } from "./helpers.js"

const serverSrc = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src")
const adminPassword = "Synthetic-Passw0rd!"
// Exactly the 32 characters the server requires at least: the launch also checks that bound.
const jwtSecret = `launch-secret-${crypto.randomBytes(9).toString("hex")}`
const sentinel = `launch-sentinel-${crypto.randomBytes(12).toString("hex")}`
// The .env file holds secrets only. ADMIN_DB_PATH and PORT, which the server prints on purpose,
// come from the environment of the process.
const dotenv = { JWT_SECRET: jwtSecret, MWI_LAUNCH_SENTINEL: sentinel }

let dir // temporary root of this file
let cwd // foreign working directory of the launched processes
let adminDbPath
let port
let server

// Asks the system for a free port, then releases it for the process to launch.
const freePort = () => new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.once("error", reject)
    probe.listen(0, "127.0.0.1", () => {
        const { port: free } = probe.address()
        probe.close(() => resolve(free))
    })
})

// Starts start.js with plain node and collects what it writes; `exitedAt` is the time of its exit.
const launchServer = (env) => {
    const child = spawn(process.execPath, [path.join(serverSrc, "start.js")], {
        cwd,
        env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
        stdio: ["ignore", "pipe", "pipe"]
    })
    const run = { child, stdout: "", stderr: "" }
    child.stdout.on("data", (chunk) => { run.stdout += chunk })
    child.stderr.on("data", (chunk) => { run.stderr += chunk })
    child.once("exit", () => { run.exitedAt = Date.now() })
    run.exited = new Promise(resolve => child.once("close", (code, signal) => resolve({ code, signal })))
    return run
}

// Resolves with the exit of the process, or with null when it is still running after `ms`.
const exitWithin = (run, ms) => new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms)
    run.exited.then((result) => {
        clearTimeout(timer)
        resolve(result)
    })
})

const stop = async (run) => {
    if (run.child.exitCode === null && run.child.signalCode === null) run.child.kill("SIGTERM")
    await run.exited
}

// On the server of this file, or on the one listening on `at`.
const request = (route, options = {}, at = port) => fetch(`http://127.0.0.1:${at}${route}`, {
    ...options,
    signal: AbortSignal.timeout(5000)
})

const waitUntilAnswering = async (run, at = port) => {
    const deadline = Date.now() + 10000
    while (Date.now() < deadline) {
        if (run.child.exitCode !== null) {
            throw new Error(`the server exited with code ${run.child.exitCode}: ${run.stderr}`)
        }
        try {
            await request("/", {}, at)
            return
        } catch {
            await delay(50)
        }
    }
    throw new Error("the server did not answer within 10 s")
}

const login = async (at = port) => {
    const response = await request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifier: "admin", password: adminPassword })
    }, at)
    assert.equal(response.status, 200)
    return (await response.json()).token
}

before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-launch-"))
    cwd = path.join(dir, "foreign-working-directory")
    fs.mkdirSync(cwd)
    adminDbPath = path.join(dir, "accounts.db")
    fs.writeFileSync(path.join(cwd, ".env"), Object.entries(dotenv).map(([name, value]) => `${name}=${value}\n`).join(""))

    await new Promise((resolve, reject) => {
        execFile(process.execPath, [path.join(serverSrc, "initAdmin.js")], {
            cwd,
            env: { PATH: process.env.PATH, HOME: process.env.HOME, ADMIN_DB_PATH: adminDbPath, ADMIN_PASSWORD: adminPassword },
            timeout: 10000
        }, (error, stdout, stderr) => {
            if (error) reject(new Error(`initAdmin.js failed: ${stderr}`))
            else resolve()
        })
    })

    port = await freePort()
    server = launchServer({ PORT: String(port), ADMIN_DB_PATH: adminDbPath })
    await waitUntilAnswering(server)
})

after(async () => {
    if (server) await stop(server)
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
})

test("starts with plain node from a foreign working directory", async () => {
    const response = await request("/")
    assert.equal(response.status, 200)
    assert.equal(jwtSecret.length, 32, "the JWT_SECRET of the .env file is not at the lower bound")
    assert.match(server.stdout, new RegExp(`Listening on port ${port}`))
    assert.equal(server.child.exitCode, null, "the server has exited")
    assert.equal(fs.existsSync(path.join(cwd, "admin.db")), false, "admin.db was created in the working directory")
})

test("prints no secret read from the .env file", async () => {
    await login()
    const output = server.stdout + server.stderr
    for (const [name, value] of Object.entries(dotenv)) {
        assert.equal(output.includes(value), false, `the ${name} value appears in the server output`)
    }
})

test("signs tokens with the JWT_SECRET of the .env file", async () => {
    const token = await login()
    const payload = jwt.verify(token, jwtSecret)
    assert.equal(payload.username, "admin")
})

test("accepts on a guarded route the token it has just issued", async () => {
    const token = await login()
    const withoutToken = await request("/api/db/download")
    assert.equal(withoutToken.status, 401)
    // Past the guard, the handler answers 400 because no path is given.
    const withToken = await request("/api/db/download", { headers: { Authorization: `Bearer ${token}` } })
    assert.equal(withToken.status, 400)
})

// Files SQLite keeps next to a database in WAL mode while a connection has it open; closing the
// last connection removes them. Their presence after the exit tells whether the handle was closed.
const walFiles = (file) => ["-wal", "-shm"].filter(suffix => fs.existsSync(file + suffix))

for (const signal of ["SIGTERM", "SIGINT"]) {
    test(`closes the engine databases, then exits with code 0, on ${signal}`, async () => {
        const dataRoot = path.join(dir, `data-${signal}`)
        fs.mkdirSync(dataRoot)
        const file = path.join(dataRoot, "engine.db")
        fs.copyFileSync(await createEngineDb(), file)
        const db = await openDb(file)
        await db.all("PRAGMA journal_mode = WAL")
        await db.close()
        assert.deepEqual(walFiles(file), [])

        const at = await freePort()
        const run = launchServer({ PORT: String(at), ADMIN_DB_PATH: adminDbPath, DATA_ROOT: dataRoot })
        try {
            await waitUntilAnswering(run, at)
            const connected = await request("/api/connect", {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${await login(at)}` },
                body: JSON.stringify({ db: "engine.db" })
            }, at)
            assert.equal(connected.status, 200)
            assert.deepEqual(walFiles(file), ["-wal", "-shm"])

            run.child.kill(signal)
            const exit = await exitWithin(run, 10000)

            assert.deepEqual(exit, { code: 0, signal: null }, run.stderr)
            assert.deepEqual(walFiles(file), [])
        } finally {
            await stop(run)
        }
    })
}

// A POST with a JSON body on a connection of its own, which the server closes once it has answered
// (agent: false): a server that is stopping waits for its open connections.
const postOnItsOwnConnection = (at, route, headers, json) => new Promise((resolve, reject) => {
    const body = JSON.stringify(json)
    const sent = http.request({
        host: "127.0.0.1",
        port: at,
        path: route,
        method: "POST",
        agent: false,
        timeout: 5000,
        headers: { ...headers, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) }
    }, (response) => {
        const chunks = []
        response.on("data", chunk => chunks.push(chunk))
        response.on("end", () => resolve({ status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) }))
    })
    sent.on("timeout", () => sent.destroy(new Error("no answer within 5 s")))
    sent.on("error", reject)
    sent.end(body)
})

// Resolves once nothing listens on the port any longer: a connection is refused.
const refused = (at) => eventually(() => new Promise((resolve, reject) => {
    const socket = net.connect(at, "127.0.0.1")
    socket.once("connect", () => {
        socket.destroy()
        reject(new Error("the server still takes connections"))
    })
    socket.once("error", (err) => (err.code === "ECONNREFUSED" ? resolve() : reject(err)))
}), { timeout: 5000 })

test("answers a write in flight on SIGTERM, then exits with code 0", async (t) => {
    const dataRoot = path.join(dir, "data-in-flight")
    fs.mkdirSync(dataRoot)
    const file = path.join(dataRoot, "engine.db")
    fs.copyFileSync(await createEngineDb(), file)

    const at = await freePort()
    const run = launchServer({ PORT: String(at), ADMIN_DB_PATH: adminDbPath, DATA_ROOT: dataRoot })
    try {
        await waitUntilAnswering(run, at)
        const headers = { Authorization: `Bearer ${await login(at)}`, "X-MWI-Database": "engine.db" }
        const connected = await postOnItsOwnConnection(at, "/api/connect", headers, { db: "engine.db" })
        assert.deepEqual(connected, { status: 200, body: { database: "engine.db" } })

        // The first read of the write waits for the exclusive lock of another process.
        const release = await holdLock(t, file, "exclusive")
        const write = postOnItsOwnConnection(at, "/api/tags", headers, { landId: 1, tags: [] })
        await eventually(() => assert.match(run.stdout, /Setting tags/), { timeout: 5000 })
        run.child.kill("SIGTERM")
        // The server no longer takes connections: it has received the signal.
        await refused(at)
        assert.equal(await release(), 0)

        assert.deepEqual(await write, { status: 200, body: true })
        assert.deepEqual(await exitWithin(run, 10000), { code: 0, signal: null }, run.stderr)
    } finally {
        await stop(run)
    }
})

// A GET on a connection of its own, as postOnItsOwnConnection; resolves with the status.
const getOnItsOwnConnection = (at, route, headers) => new Promise((resolve, reject) => {
    const sent = http.get({ host: "127.0.0.1", port: at, path: route, agent: false, timeout: 5000, headers }, (response) => {
        response.resume()
        response.on("end", () => resolve(response.statusCode))
    })
    sent.on("timeout", () => sent.destroy(new Error("no answer within 5 s")))
    sent.on("error", reject)
})

// A POST with a JSON body on a connection of its own, whose client leaves before the answer:
// leave() destroys the request; `left` resolves with the error code the client then sees.
const postThenLeave = (at, route, headers, json) => {
    const body = JSON.stringify(json)
    const sent = http.request({
        host: "127.0.0.1",
        port: at,
        path: route,
        method: "POST",
        agent: false,
        headers: { ...headers, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) }
    })
    const left = new Promise((resolve, reject) => {
        sent.on("response", () => reject(new Error("the server answered before the client left")))
        sent.on("error", (err) => resolve(err.code))
    })
    sent.end(body)
    return { leave: () => sent.destroy(), left }
}

// Starts the server on a data directory of its own that holds one engine database, connected
// unless `connect` is false; `env` adds to the environment of the server.
const launchOnEngineDb = async (name, { env = {}, connect = true } = {}) => {
    const dataRoot = path.join(dir, name)
    fs.mkdirSync(dataRoot)
    const file = path.join(dataRoot, "engine.db")
    fs.copyFileSync(await createEngineDb(), file)
    const at = await freePort()
    const run = launchServer({ PORT: String(at), ADMIN_DB_PATH: adminDbPath, DATA_ROOT: dataRoot, ...env })
    await waitUntilAnswering(run, at)
    const headers = { Authorization: `Bearer ${await login(at)}`, "X-MWI-Database": "engine.db" }
    if (connect) {
        assert.deepEqual(await postOnItsOwnConnection(at, "/api/connect", headers, { db: "engine.db" }), { status: 200, body: { database: "engine.db" } })
    }
    return { run, at, file, headers }
}

test("stays up when the client of a write on a replaced database leaves, then exits with code 0 on SIGTERM", async (t) => {
    const { run, at, file, headers } = await launchOnEngineDb("data-replaced-left")
    try {
        // The first read of the write waits for the exclusive lock of another process.
        const release = await holdLock(t, file, "exclusive")
        const write = postThenLeave(at, "/api/tags", headers, { landId: 1, tags: [] })
        await eventually(() => assert.match(run.stdout, /Setting tags/), { timeout: 5000 })
        // The database is replaced by a rename: a read on the new file retires the handle the
        // write holds.
        const replacement = path.join(path.dirname(file), "replacement.db")
        fs.copyFileSync(await createEngineDb(), replacement)
        fs.renameSync(replacement, file)
        assert.equal(await getOnItsOwnConnection(at, "/api/lands", headers), 200)
        // The client of the write leaves, then the lock is released: the write goes on, on the old
        // file, where SQLite refuses to delete the four tags of the land.
        write.leave()
        assert.equal(await write.left, "ECONNRESET")
        assert.equal(await release(), 0)
        await eventually(() => assert.equal(run.stderr.match(/Error removing tag: SQLITE_READONLY/g)?.length, 4), { timeout: 5000 })

        // The server is still up once the write has reached its commit.
        assert.equal(await getOnItsOwnConnection(at, "/api/lands", headers), 200)
        assert.equal(run.child.exitCode, null, run.stderr)
        // The shutdown waits for the write to answer: the exit code tells that nothing failed
        // until then.
        run.child.kill("SIGTERM")
        assert.deepEqual(await exitWithin(run, 10000), { code: 0, signal: null }, run.stderr)
    } finally {
        await stop(run)
    }
})

test("makes a write whose client has left after SIGTERM, then exits with code 0", async (t) => {
    const { run, at, file, headers } = await launchOnEngineDb("data-left-on-sigterm")
    try {
        // The first read of the write waits for the exclusive lock of another process.
        const release = await holdLock(t, file, "exclusive")
        const tag = { name: "Written after SIGTERM", color: "#123456", children: [] }
        const write = postThenLeave(at, "/api/tags", headers, { landId: 1, tags: [tag] })
        await eventually(() => assert.match(run.stdout, /Setting tags/), { timeout: 5000 })
        run.child.kill("SIGTERM")
        // The server no longer takes connections: it has received the signal.
        await refused(at)
        // Its last connection closes with the client of the write; the lock is then released.
        write.leave()
        assert.equal(await write.left, "ECONNRESET")
        assert.equal(await release(), 0)

        assert.deepEqual(await exitWithin(run, 10000), { code: 0, signal: null }, run.stderr)
        // The write was made, in the database that was never replaced.
        const db = await openDb(file)
        try {
            assert.deepEqual(await db.all("SELECT name, color FROM tag WHERE land_id = 1"), [{ name: tag.name, color: tag.color }])
        } finally {
            await db.close()
        }
    } finally {
        await stop(run)
    }
})

// The tags of the first land and the integrity check of a database, read by a connection of the
// test once the server is gone.
const stateOf = async (file) => {
    const db = await openDb(file)
    try {
        return {
            tags: await db.all("SELECT id, parent_id, name, sorting, color FROM tag WHERE land_id = 1 ORDER BY id"),
            check: await db.all("PRAGMA quick_check")
        }
    } finally {
        await db.close()
    }
}

test("exits with code 0 within 2 s of SIGTERM once its requests have answered, a database left open", async () => {
    const { run, at, headers } = await launchOnEngineDb("data-answered")
    try {
        assert.equal(await getOnItsOwnConnection(at, "/api/lands", headers), 200)
        run.child.kill("SIGTERM")
        assert.deepEqual(await exitWithin(run, 2000), { code: 0, signal: null }, run.stderr)
    } finally {
        await stop(run)
    }
})

// The three tests wait for the deadline of 8 s: they run at the same time, each on a server of its
// own.
describe("the deadline of the shutdown", { concurrency: true }, () => {
    // The second and the third server each read their accounts from a copy of their own, made before
    // any test starts: the accounts database only has the 1000 ms default wait of the sqlite3 module,
    // and a login of one server could otherwise meet a write of another.
    let accounts
    let thirdAccounts
    before(() => {
        accounts = path.join(dir, "accounts-copy.db")
        fs.copyFileSync(adminDbPath, accounts)
        thirdAccounts = path.join(dir, "accounts-copy-third.db")
        fs.copyFileSync(adminDbPath, thirdAccounts)
    })

    test("stops by SIGKILL 8 s after SIGTERM while a request still holds a database, and leaves it as it was", async (t) => {
        // The write waits for the exclusive lock of another process far longer than the shutdown may.
        const { run, at, file, headers } = await launchOnEngineDb("data-deadline", { env: { DB_BUSY_TIMEOUT_MS: "30000" } })
        try {
            const before = await stateOf(file)
            assert.equal(before.tags.length, 4)
            const release = await holdLock(t, file, "exclusive")
            // The client of the write stays until the server is gone.
            const write = postThenLeave(at, "/api/tags", headers, { landId: 1, tags: [] })
            write.left.catch(() => {})
            await eventually(() => assert.match(run.stdout, /Setting tags/), { timeout: 5000 })
            run.child.kill("SIGTERM")
            const signalled = Date.now()

            assert.deepEqual(await exitWithin(run, 9900), { code: null, signal: "SIGKILL" }, run.stderr)
            const elapsed = run.exitedAt - signalled
            assert.ok(elapsed >= 7500 && elapsed <= 9900, `stopped ${elapsed} ms after SIGTERM`)
            assert.match(run.stderr, /Délai de 8000 ms passé : 1 base\(s\) encore tenue\(s\)/)
            assert.doesNotMatch(run.stderr, /SQLITE_MISUSE/)
            // The client never got an answer: its connection went down with the server.
            assert.equal(await write.left, "ECONNRESET")

            assert.equal(await release(), 0)
            assert.deepEqual(await stateOf(file), { tags: before.tags, check: [{ quick_check: "ok" }] })
        } finally {
            await stop(run)
        }
    })

    test("stops by SIGKILL 8 s after SIGTERM while a request that holds no database waits for its body", async () => {
        // A connection whose body never comes: the server holds no database, and the request under
        // way is all that keeps it from exiting.
        const { run, at } = await launchOnEngineDb("data-body-never", { env: { ADMIN_DB_PATH: accounts }, connect: false })
        let conn
        try {
            conn = await sendConnectHead(at, false)
            run.child.kill("SIGTERM")
            const signalled = Date.now()

            assert.deepEqual(await exitWithin(run, 9900), { code: null, signal: "SIGKILL" }, run.stderr)
            const elapsed = run.exitedAt - signalled
            assert.ok(elapsed >= 7500 && elapsed <= 9900, `stopped ${elapsed} ms after SIGTERM`)
            assert.match(run.stderr, /Délai de 8000 ms passé : 0 base\(s\) encore tenue\(s\)/)
            assert.equal(conn.response(), null, "the request was answered")
        } finally {
            conn?.socket.destroy()
            await stop(run)
        }
    })

    test("stops by SIGKILL 8 s after SIGTERM while the deletions an answered request queued on a replaced database still wait", async (t) => {
        const { run, at, file, headers } = await launchOnEngineDb("data-delete-replaced", { env: { ADMIN_DB_PATH: thirdAccounts } })
        try {
            // The deletion answers before its three statements run; they wait for the exclusive lock
            // of another process one after the other, 5000 ms each by default: longer than the
            // shutdown may.
            const release = await holdLock(t, file, "exclusive")
            assert.deepEqual(await postOnItsOwnConnection(at, "/api/deleteExpression", headers, { id: 3 }), { status: 200, body: true })
            // The database is replaced by a rename and designated again: the former handle, which
            // no request holds, is retired, and its close waits behind the deletions.
            const replacement = path.join(path.dirname(file), "replacement.db")
            fs.copyFileSync(await createEngineDb(), replacement)
            fs.renameSync(replacement, file)
            assert.equal(await getOnItsOwnConnection(at, "/api/lands", headers), 200)
            run.child.kill("SIGTERM")
            const signalled = Date.now()

            assert.deepEqual(await exitWithin(run, 9900), { code: null, signal: "SIGKILL" }, run.stderr)
            const elapsed = run.exitedAt - signalled
            assert.ok(elapsed >= 7500 && elapsed <= 9900, `stopped ${elapsed} ms after SIGTERM`)
            assert.match(run.stderr, /Délai de 8000 ms passé : 0 base\(s\) encore tenue\(s\)/)
            assert.doesNotMatch(run.stderr, /SQLITE_MISUSE/)
            assert.equal(await release(), 0)
        } finally {
            await stop(run)
        }
    })
})

// The second signal, whichever it is, takes its default action: neither listener outlives the first.
for (const second of ["SIGINT", "SIGTERM"]) {
    test(`stops at once on ${second} after SIGTERM while a request still holds a database`, async (t) => {
        const { run, at, file, headers } = await launchOnEngineDb(`data-second-${second}`, { env: { DB_BUSY_TIMEOUT_MS: "30000" } })
        try {
            const release = await holdLock(t, file, "exclusive")
            const write = postThenLeave(at, "/api/tags", headers, { landId: 1, tags: [] })
            write.left.catch(() => {})
            await eventually(() => assert.match(run.stdout, /Setting tags/), { timeout: 5000 })
            run.child.kill("SIGTERM")
            // The server no longer takes connections: it has handled the first signal.
            await refused(at)
            run.child.kill(second)
            const signalled = Date.now()

            assert.deepEqual(await exitWithin(run, 1000), { code: null, signal: second }, run.stderr)
            assert.ok(run.exitedAt - signalled < 1000, `stopped ${run.exitedAt - signalled} ms after the second signal`)
            assert.equal(await release(), 0)
        } finally {
            await stop(run)
        }
    })
}

// A raw connection to the server: what it sends gathers in `text`, and `endedAt` is the time it
// ended the connection. response() is the final response once whole, a 100 Continue left out:
// its status and JSON body, or null.
const rawConnection = (at) => new Promise((resolve, reject) => {
    const socket = net.connect(at, "127.0.0.1")
    const conn = {
        socket,
        text: "",
        endedAt: null,
        response: () => {
            const text = conn.text.replace(/^HTTP\/1\.1 100 Continue\r\n\r\n/, "")
            const head = text.indexOf("\r\n\r\n")
            if (head < 0) return null
            const length = Number(/^content-length: *(\d+)/im.exec(text.slice(0, head))?.[1])
            const body = text.slice(head + 4)
            if (!(body.length >= length)) return null
            return { status: Number(text.split(" ")[1]), body: JSON.parse(body.slice(0, length)) }
        }
    }
    socket.setEncoding("utf8")
    socket.on("data", (chunk) => { conn.text += chunk })
    socket.on("end", () => { conn.endedAt = Date.now() })
    // A connection the server drops shows in what was received; the error itself is not needed.
    socket.on("error", () => {})
    socket.once("connect", () => resolve(conn))
    socket.once("error", reject)
})

// The body of the POST /api/connect requests below.
const connectBody = JSON.stringify({ db: "engine.db" })

// The headers of a POST /api/connect, on a raw connection, without its body. With Expect:
// 100-continue, the server tells when it has taken the request. With `keepAlive`, the client keeps
// its connection open after the answer; without it, it asks for Connection: close. Resolves with
// the connection once the server has taken the request.
const sendConnectHead = async (at, keepAlive) => {
    const token = await login(at)
    const conn = await rawConnection(at)
    conn.socket.write([
        "POST /api/connect HTTP/1.1",
        `Host: 127.0.0.1:${at}`,
        `Authorization: Bearer ${token}`,
        "Content-Type: application/json",
        `Content-Length: ${Buffer.byteLength(connectBody)}`,
        "Expect: 100-continue",
        ...(keepAlive ? [] : ["Connection: close"]),
        "",
        ""
    ].join("\r\n"))
    await eventually(() => assert.match(conn.text, /^HTTP\/1\.1 100 Continue\r\n\r\n/), { timeout: 5000 })
    return conn
}

// POST /api/connect whose headers reach the server before SIGTERM and whose body follows the
// signal: a request under way that holds no database. Resolves with the connection once answered.
const connectAcrossSigterm = async (run, at, keepAlive) => {
    const conn = await sendConnectHead(at, keepAlive)
    run.child.kill("SIGTERM")
    // The server no longer takes connections: it has handled the signal.
    await refused(at)
    conn.socket.write(connectBody)
    await eventually(() => assert.deepEqual(conn.response(), { status: 200, body: { database: "engine.db" } }), { timeout: 5000 })
    return conn
}

test("answers a request whose body arrives after SIGTERM, then exits with code 0", async () => {
    // No database is open at the signal: the request is all the server has to wait for.
    const { run, at } = await launchOnEngineDb("data-body-after-signal", { connect: false })
    try {
        await connectAcrossSigterm(run, at, false)
        assert.deepEqual(await exitWithin(run, 5000), { code: 0, signal: null }, run.stderr)
    } finally {
        await stop(run)
    }
})

test("ends a connection its client keeps open once answered after SIGTERM, then exits with code 0 at once", async () => {
    const { run, at } = await launchOnEngineDb("data-kept-alive", { connect: false })
    try {
        const conn = await connectAcrossSigterm(run, at, true)
        assert.deepEqual(await exitWithin(run, 2000), { code: 0, signal: null }, run.stderr)
        assert.notEqual(conn.endedAt, null, "the server did not end the connection")
    } finally {
        await stop(run)
    }
})

test("keeps an idle connection open while it answers another, then answers on it again, when no signal came", async () => {
    // On the server of this file, in service: connection A is answered and stays idle while
    // connection B is answered; the second request of A then goes on the same socket.
    const get = (conn, close) => conn.socket.write(["GET / HTTP/1.1", `Host: 127.0.0.1:${port}`, ...(close ? ["Connection: close"] : []), "", ""].join("\r\n"))
    const answered = (conn) => conn.text.match(/HTTP\/1\.1 200 /g)?.length ?? 0
    const a = await rawConnection(port)
    const b = await rawConnection(port)
    try {
        get(a, false)
        await eventually(() => assert.equal(answered(a), 1), { timeout: 5000 })
        get(b, true)
        await eventually(() => assert.equal(answered(b), 1), { timeout: 5000 })

        get(a, false)
        await eventually(() => assert.equal(answered(a), 2), { timeout: 5000 })
        assert.equal(a.endedAt, null, "the server ended the idle connection")
    } finally {
        a.socket.destroy()
        b.socket.destroy()
    }
})

test("exits with code 1 when the admin database cannot be opened", async () => {
    const run = launchServer({
        PORT: String(await freePort()),
        ADMIN_DB_PATH: path.join(dir, "missing-directory", "accounts.db")
    })
    const exit = await exitWithin(run, 10000)
    await stop(run)
    assert.notEqual(exit, null, "the server is still running after 10 s")
    assert.equal(exit.code, 1)
    assert.match(run.stderr, /SQLITE_CANTOPEN/)
    assert.doesNotMatch(run.stdout, /Listening on port/)
})
