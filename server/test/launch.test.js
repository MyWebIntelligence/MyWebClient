// File: server/test/launch.test.js
// Launches the real entry point with plain node, as a separate process, from a temporary working
// directory that holds a test .env file (a synthetic JWT_SECRET and a sentinel key).
// The server only receives PATH, HOME, PORT and ADMIN_DB_PATH, and DATA_ROOT when a test connects
// a database; the admin account is created by initAdmin.js, run first from the same directory.
// PORT is 0: the system picks a free port when the server listens, and the tests read it from the
// line the server prints then. No port is chosen ahead and released, which another program could
// take in between. Every file is created under os.tmpdir().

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
import { fileURLToPath, pathToFileURL } from "node:url"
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

// Every process launched by the file: the after hook stops those a failed test left running.
const launched = new Set()

// Starts start.js with plain node, on PORT=0 unless `env` gives one, and collects what it writes;
// `exitedAt` is the time of its exit. `preload` names a module that node loads first.
const launchServer = (env, { preload } = {}) => {
    const args = [...(preload ? ["--import", pathToFileURL(preload).href] : []), path.join(serverSrc, "start.js")]
    const child = spawn(process.execPath, args, {
        cwd,
        env: { PATH: process.env.PATH, HOME: process.env.HOME, PORT: "0", ...env },
        stdio: ["ignore", "pipe", "pipe"]
    })
    const run = { child, stdout: "", stderr: "" }
    launched.add(run)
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

// The port of the line the server prints once it listens. Rejects when the process exits first,
// or prints no such line within 10 s.
const listening = async (run) => {
    const deadline = Date.now() + 10000
    for (;;) {
        const line = /^Listening on port (\d+)/m.exec(run.stdout)
        if (line) return Number(line[1])
        if (run.child.exitCode !== null) {
            throw new Error(`the server exited with code ${run.child.exitCode}: ${run.stderr}`)
        }
        if (Date.now() > deadline) throw new Error("the server printed no listening line within 10 s")
        await delay(25)
    }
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

    server = launchServer({ ADMIN_DB_PATH: adminDbPath })
    port = await listening(server)
})

after(async () => {
    await Promise.all([...launched].map(stop))
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
})

test("starts with plain node from a foreign working directory", async () => {
    // A route of the application answers: outside production the server sends no page.
    const response = await request("/api/auth/me")
    assert.equal(response.status, 401)
    await response.arrayBuffer()
    assert.equal(jwtSecret.length, 32, "the JWT_SECRET of the .env file is not at the lower bound")
    assert.match(server.stdout, new RegExp(`Listening on port ${port}`))
    assert.equal(server.child.exitCode, null, "the server has exited")
    assert.equal(fs.existsSync(path.join(cwd, "admin.db")), false, "admin.db was created in the working directory")
})

test("starts many servers at once on PORT=0, each answering on the port it prints", async () => {
    // Each server reads its accounts from a copy of its own: they all run the migrations at once,
    // and the accounts database only has the 1000 ms default wait of the sqlite3 module.
    const runs = Array.from({ length: 10 }, (_, i) => {
        const accounts = path.join(dir, `accounts-at-once-${i}.db`)
        fs.copyFileSync(adminDbPath, accounts)
        return launchServer({ ADMIN_DB_PATH: accounts })
    })
    try {
        const ports = await Promise.all(runs.map(listening))
        assert.equal(new Set(ports).size, runs.length, `ports ${ports.join(" ")}`)
        for (const at of ports) {
            const response = await request("/api/auth/me", {}, at)
            assert.equal(response.status, 401, `port ${at}`)
            await response.arrayBuffer()
        }
        for (const run of runs) run.child.kill("SIGTERM")
        for (const run of runs) {
            assert.deepEqual(await exitWithin(run, 5000), { code: 0, signal: null }, run.stderr)
        }
    } finally {
        await Promise.all(runs.map(stop))
    }
})

// Addresses of this machine other than its loopback, as os.networkInterfaces() lists them. An IPv6
// link-local address is left out: a connection reaches it only through the interface it names.
const nonLocalAddresses = () => Object.values(os.networkInterfaces()).flat()
    .filter(({ internal, family, scopeid }) => !internal && !(family === "IPv6" && scopeid))
    .map(({ address }) => address)

// Resolves with "connected", or with the error code of a connection to the address and port.
const connectTo = (address, at) => new Promise((resolve) => {
    const socket = net.connect({ host: address, port: at })
    socket.setTimeout(2000, () => {
        socket.destroy()
        resolve("timeout")
    })
    socket.once("connect", () => {
        socket.destroy()
        resolve("connected")
    })
    socket.once("error", (err) => resolve(err.code))
})

test("listens on 127.0.0.1 only when HOST is unset", async () => {
    // The server of this file is launched without HOST.
    assert.match(server.stdout, new RegExp(`^Listening on port ${port}, host 127\\.0\\.0\\.1$`, "m"))
    assert.equal(await connectTo("127.0.0.1", port), "connected")
    // Without such an address, the line is the proof.
    for (const address of nonLocalAddresses()) {
        assert.equal(await connectTo(address, port), "ECONNREFUSED", address)
    }
})

const reportAddress = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "report-address.js")

test("binds the address given by HOST", async () => {
    // The IPv6 loopback: another address than the default, that stays on the machine. The address
    // opened is read from the server itself: the port number is reserved on ::1 only, so a refused
    // connection on 127.0.0.1 would prove nothing, another program may listen there on that number.
    const run = launchServer({ ADMIN_DB_PATH: adminDbPath, HOST: "::1" }, { preload: reportAddress })
    const at = await listening(run)
    assert.match(run.stdout, new RegExp(`^Listening on port ${at}, host ::1$`, "m"))
    await eventually(() => assert.match(run.stderr, /^address \S+ port \d+$/m), { timeout: 5000 })
    assert.deepEqual(/^address (\S+) port (\d+)$/m.exec(run.stderr).slice(1), ["::1", String(at)])
    assert.equal(await connectTo("::1", at), "connected")
    run.child.kill("SIGTERM")
    assert.deepEqual(await exitWithin(run, 5000), { code: 0, signal: null }, run.stderr)
    // Read once the process has exited: one HTTP server only, on ::1
    assert.deepEqual([...run.stderr.matchAll(/^address (\S+) port (\d+)$/gm)].map(([, address, opened]) => [address, opened]), [["::1", String(at)]])
})

const reportRequestTimeout = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "report-request-timeout.js")

test("sets the request timeout from REQUEST_TIMEOUT_MS, one hour by default", async () => {
    // Node's own default, 300 s, would cut the upload of a large database.
    const cases = [[undefined, 3600000], ["120000", 120000], ["1000", 1000], ["ten minutes", 3600000], ["0", 3600000]]
    for (const [value, expected] of cases) {
        const run = launchServer({ ADMIN_DB_PATH: adminDbPath, ...(value === undefined ? {} : { REQUEST_TIMEOUT_MS: value }) }, { preload: reportRequestTimeout })
        await listening(run)
        await eventually(() => assert.match(run.stderr, /^headers timeout \d+$/m), { timeout: 5000 })
        assert.equal(Number(/^request timeout (\d+)$/m.exec(run.stderr)[1]), expected, `REQUEST_TIMEOUT_MS=${value}`)
        // Node cuts a request at the later of its two delays: that of the headers never exceeds it.
        assert.ok(Number(/^headers timeout (\d+)$/m.exec(run.stderr)[1]) <= expected, run.stderr)
        // A value that is not a strictly positive integer is reported, and the default applies.
        assert.equal(/REQUEST_TIMEOUT_MS n'est pas un entier strictement positif/.test(run.stderr), value !== undefined && expected !== Number(value), run.stderr)
        await stop(run)
    }
})

test("answers 429 to the eleventh login of a minute without AUTH_RATE_LIMIT_MAX", async () => {
    const run = launchServer({ ADMIN_DB_PATH: adminDbPath })
    const at = await listening(run)
    // An unknown account: no bcrypt comparison, so the eleven attempts fit well within the window.
    const attempt = async () => {
        const response = await request("/api/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ identifier: "nobody", password: "Wrong-Passw0rd!" })
        }, at)
        await response.arrayBuffer()
        return response
    }
    for (let i = 0; i < 10; i++) {
        assert.equal((await attempt()).status, 401, `attempt ${i + 1}`)
    }
    const limited = await attempt()
    assert.equal(limited.status, 429)
    // The window of one minute: well above what the eleven attempts took.
    assert.ok(Number(limited.headers.get("retry-after")) >= 50, limited.headers.get("retry-after"))
    await stop(run)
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

        const run = launchServer({ ADMIN_DB_PATH: adminDbPath, DATA_ROOT: dataRoot })
        try {
            const at = await listening(run)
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

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures")
const delayClose = path.join(fixtures, "delay-close.js")
const failClose = path.join(fixtures, "fail-close.js")

test("exits with code 1, saying so, when the accounts database cannot be closed on SIGTERM", async () => {
    const run = launchServer({ ADMIN_DB_PATH: adminDbPath }, { preload: failClose })
    await listening(run)
    run.child.kill("SIGTERM")
    assert.deepEqual(await exitWithin(run, 5000), { code: 1, signal: null }, run.stderr)
    assert.match(run.stderr, /^\[Arrêt\] Fermeture de admin\.db impossible: SQLITE_BUSY$/m)
})

test("makes the writes of a login, then closes the accounts database and exits with code 0, on SIGTERM at once", async () => {
    // A copy of the accounts database of its own, in WAL mode: its -wal and -shm files then tell
    // whether the server closed it before it exited.
    const accounts = path.join(dir, "accounts-wal.db")
    fs.copyFileSync(adminDbPath, accounts)
    const db = await openDb(accounts)
    let logsBefore
    try {
        await db.all("PRAGMA journal_mode = WAL")
        await db.run("UPDATE users SET last_session = NULL WHERE username = 'admin'")
        logsBefore = await db.all("SELECT status, reason FROM access_logs ORDER BY id")
    } finally {
        await db.close()
    }
    assert.deepEqual(walFiles(accounts), [])

    // Each close ends 300 ms late, then says so: an exit that does not wait for it misses the line.
    const run = launchServer({ ADMIN_DB_PATH: accounts }, { preload: delayClose })
    const at = await listening(run)
    await login(at)
    // The login answers before its three writes are made; the signal follows the answer.
    run.child.kill("SIGTERM")
    assert.deepEqual(await exitWithin(run, 5000), { code: 0, signal: null }, run.stderr)
    assert.deepEqual(walFiles(accounts), [], "the accounts database was left open")
    assert.match(run.stderr, /^closed .*accounts-wal\.db$/m, "the server exited before the close of the accounts database ended")

    const reopened = await openDb(accounts)
    try {
        assert.deepEqual(await reopened.all("SELECT status, reason FROM access_logs ORDER BY id"), [...logsBefore, { status: "success", reason: "login" }])
        const admin = await reopened.get("SELECT failed_attempts, last_session FROM users WHERE username = 'admin'")
        assert.equal(admin.failed_attempts, 0)
        assert.notEqual(admin.last_session, null)
    } finally {
        await reopened.close()
    }
})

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

    const run = launchServer({ ADMIN_DB_PATH: adminDbPath, DATA_ROOT: dataRoot })
    try {
        const at = await listening(run)
        const headers = { Authorization: `Bearer ${await login(at)}`, "X-MWI-Database": "engine.db" }
        const connected = await postOnItsOwnConnection(at, "/api/connect", headers, { db: "engine.db" })
        assert.deepEqual(connected, { status: 200, body: { database: "engine.db" } })

        // The transaction of the write waits for the exclusive lock of another process. Land 2 has
        // no tag: the empty tree is its whole tree.
        const release = await holdLock(t, file, "exclusive")
        const write = postOnItsOwnConnection(at, "/api/tags", headers, { landId: 2, tags: [] })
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
    const run = launchServer({ ADMIN_DB_PATH: adminDbPath, DATA_ROOT: dataRoot, ...env })
    const at = await listening(run)
    const headers = { Authorization: `Bearer ${await login(at)}`, "X-MWI-Database": "engine.db" }
    if (connect) {
        assert.deepEqual(await postOnItsOwnConnection(at, "/api/connect", headers, { db: "engine.db" }), { status: 200, body: { database: "engine.db" } })
    }
    return { run, at, file, headers }
}

test("stays up when the client of a write on a replaced database leaves, then exits with code 0 on SIGTERM", async (t) => {
    const { run, at, file, headers } = await launchOnEngineDb("data-replaced-left")
    try {
        // The transaction of the write, on a connection of its own to the file, waits for the
        // exclusive lock of another process. The write adds a tag to land 2, which has none.
        const release = await holdLock(t, file, "exclusive")
        const write = postThenLeave(at, "/api/tags", headers, { landId: 2, tags: [{ name: "Never written", color: "#123456", children: [] }] })
        await eventually(() => assert.match(run.stdout, /Setting tags/), { timeout: 5000 })
        // The database is replaced by a rename: a read on the new file retires the handle the
        // write holds.
        const replacement = path.join(path.dirname(file), "replacement.db")
        fs.copyFileSync(await createEngineDb(), replacement)
        fs.renameSync(replacement, file)
        assert.equal(await getOnItsOwnConnection(at, "/api/lands", headers), 200)
        // The client of the write leaves, then the lock is released: the write goes on, on the old
        // file, where SQLite refuses to insert the tag; the transaction is rolled back and the
        // refusal answered to a client that is gone.
        write.leave()
        assert.equal(await write.left, "ECONNRESET")
        assert.equal(await release(), 0)
        await eventually(() => assert.equal(run.stderr.match(/Database error in setTags \(requête [^)]*\): SQLITE_READONLY/g)?.length, 1), { timeout: 5000 })

        // The server is still up once the write has answered.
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
        // The transaction of the write waits for the exclusive lock of another process. The write
        // adds a tag to land 2, which has none.
        const release = await holdLock(t, file, "exclusive")
        const tag = { name: "Written after SIGTERM", color: "#123456", children: [] }
        const write = postThenLeave(at, "/api/tags", headers, { landId: 2, tags: [tag] })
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
            assert.deepEqual(await db.all("SELECT name, color FROM tag WHERE land_id = 2"), [{ name: tag.name, color: tag.color }])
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

// The first two tests wait for the deadline of 8 s, the third shows a shutdown that does not reach
// it: they run at the same time, each on a server of its own.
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

    test("exits with code 0 within 2 s of SIGTERM once a deletion has answered 503 under the lock of another process, and leaves the replaced database as it was", async (t) => {
        // A wait for the lock shorter than the 5 s the client of the deletion waits for its answer.
        const { run, at, file, headers } = await launchOnEngineDb("data-delete-replaced", { env: { ADMIN_DB_PATH: thirdAccounts, DB_BUSY_TIMEOUT_MS: "500" } })
        try {
            // A second name of the file, which stays on it once the database is replaced.
            const former = path.join(dir, "data-delete-replaced-former.db")
            fs.linkSync(file, former)
            // The deletion answers once its transaction has ended: it waits for the exclusive lock of
            // another process, then gives up, and nothing of it is left to run after its answer.
            const release = await holdLock(t, file, "exclusive")
            const deletion = await postOnItsOwnConnection(at, "/api/deleteExpression", headers, { id: 3 })
            assert.deepEqual({ status: deletion.status, error: deletion.body.error }, { status: 503, error: "Database error in deleteExpression" })
            // The database is replaced by a rename and designated again: the former handle, which
            // no request holds and on which nothing waits, is retired and closes at once.
            const replacement = path.join(path.dirname(file), "replacement.db")
            fs.copyFileSync(await createEngineDb(), replacement)
            fs.renameSync(replacement, file)
            assert.equal(await getOnItsOwnConnection(at, "/api/lands", headers), 200)
            run.child.kill("SIGTERM")

            // The server exits while the other process still holds its lock.
            assert.deepEqual(await exitWithin(run, 2000), { code: 0, signal: null }, run.stderr)
            assert.doesNotMatch(run.stderr, /SQLITE_MISUSE/)
            assert.equal(await release(), 0)
            // The former database lost nothing: neither the expression nor a row that depends on it.
            const db = await openDb(former)
            try {
                assert.deepEqual((await db.all("SELECT id FROM expression ORDER BY id")).map(row => row.id), [1, 2, 3, 4, 5, 6])
                assert.deepEqual(await db.all("SELECT source_id, target_id FROM expressionlink ORDER BY source_id"), [{ source_id: 1, target_id: 2 }, { source_id: 2, target_id: 3 }])
                assert.deepEqual(await db.all("PRAGMA quick_check"), [{ quick_check: "ok" }])
            } finally {
                await db.close()
            }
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
    // connection B is answered; the second request of A then goes on the same socket. A route of
    // the application answers, without a token: outside production the server sends no page.
    const get = (conn, close) => conn.socket.write(["GET /api/auth/me HTTP/1.1", `Host: 127.0.0.1:${port}`, ...(close ? ["Connection: close"] : []), "", ""].join("\r\n"))
    const answered = (conn) => conn.text.match(/HTTP\/1\.1 401 /g)?.length ?? 0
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
    const run = launchServer({ ADMIN_DB_PATH: path.join(dir, "missing-directory", "accounts.db") })
    const exit = await exitWithin(run, 10000)
    await stop(run)
    assert.notEqual(exit, null, "the server is still running after 10 s")
    assert.equal(exit.code, 1)
    assert.match(run.stderr, /SQLITE_CANTOPEN/)
    assert.doesNotMatch(run.stdout, /Listening on port/)
})
