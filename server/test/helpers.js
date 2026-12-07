// File: server/test/helpers.js
// Harness of the server suite. This is the only file that imports the application, and it does so
// dynamically, once ADMIN_DB_PATH, DATA_ROOT and JWT_SECRET point to temporary, synthetic values:
// a static import would open admin.db in the current working directory.
// Everything lives in one directory under os.tmpdir(), removed when the test process exits.
// The helpers never print a request line: the standard output of a test ends up in the TAP report.

import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import bcrypt from "bcrypt"
import sqlite from "sqlite3"

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures")
// Drawn at random for each test process: the server refuses a secret shorter than 32 characters.
const jwtSecret = crypto.randomBytes(32).toString("hex")

let root // temporary directory of this test process
let template // promise of the template database, built once
let templateWithoutCascade // the same, from schema.sql without its ON DELETE CASCADE clauses
let copies = 0
let users = 0
let started = false
const tokens = new Map() // role -> promise of the token of the account authed() seeded for it
let selected // file name of the database connectFreshDb() connected last, named by authed()

const tempRoot = () => {
    if (!root) {
        root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-server-test-"))
        process.on("exit", () => fs.rmSync(root, { recursive: true, force: true }))
    }
    return root
}

const assertUnderTmpdir = (file, label) => {
    const relative = path.relative(path.resolve(os.tmpdir()), path.resolve(file))
    if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
        throw new Error(`${label} is outside the temporary directory: ${file}`)
    }
}

const open = (file, mode) => new Promise((resolve, reject) => {
    const db = new sqlite.Database(file, mode, (openErr) => {
        if (openErr) return reject(openErr)
        const call = (method) => (sql, params = []) => new Promise((done, fail) => {
            db[method](sql, params, function (err, result) {
                if (err) fail(err)
                else done(method === "run" ? { lastID: this.lastID, changes: this.changes } : result)
            })
        })
        const all = call("all")
        resolve({
            all,
            // The first row of all(): a statement run by db.get() is not stepped to its end, and the
            // read lock it keeps makes a concurrent write of the server fail with SQLITE_BUSY.
            get: async (sql, params = []) => (await all(sql, params))[0],
            run: call("run"),
            exec: (sql) => new Promise((done, fail) => db.exec(sql, err => (err ? fail(err) : done()))),
            close: () => new Promise((done, fail) => db.close(err => (err ? fail(err) : done())))
        })
    })
})

/**
 * Opens a second connection to a temporary database, to read the state left by the server or to
 * add a row a test needs. Foreign keys are on, as in the server.
 * @param {string} file - Path of an existing database under os.tmpdir().
 * @returns {Promise<object>} all(sql, params) and get(sql, params) resolve with rows, run(sql, params)
 * with { lastID, changes }; exec(sql) and close() resolve with nothing.
 */
export const openDb = async (file) => {
    assertUnderTmpdir(file, "the database")
    const db = await open(file, sqlite.OPEN_READWRITE)
    await db.run("PRAGMA foreign_keys = ON")
    return db
}

const buildTemplate = async (name, schema) => {
    const file = path.join(tempRoot(), name)
    const db = await open(file, sqlite.OPEN_READWRITE | sqlite.OPEN_CREATE)
    await db.exec(schema)
    await db.exec(fs.readFileSync(path.join(fixtures, "seed.sql"), "utf8"))
    await db.close()
    return file
}

const readSchema = () => fs.readFileSync(path.join(fixtures, "schema.sql"), "utf8")

/**
 * Creates a fresh engine database: a copy of a template built once from schema.sql and seed.sql.
 * @param {string} [directory] - Directory of the copy, which must exist: DATA_ROOT of startApp()
 * for a database the server may open; the temporary directory of the test process by default.
 * @param {object} [options]
 * @param {boolean} [options.cascade] - false for a schema whose foreign keys keep their target but
 * lose their ON DELETE CASCADE clauses; true by default.
 * @returns {Promise<string>} Path of the copy, whose file name is unique in the test process.
 */
export const createEngineDb = async (directory = tempRoot(), { cascade = true } = {}) => {
    const file = path.join(directory, `engine-${++copies}.db`)
    if (cascade) template ??= buildTemplate("template.db", readSchema())
    else templateWithoutCascade ??= buildTemplate("template-without-cascade.db", readSchema().replaceAll(" ON DELETE CASCADE", ""))
    fs.copyFileSync(await (cascade ? template : templateWithoutCascade), file)
    return file
}

/**
 * Starts the application on 127.0.0.1, on a port chosen by the system. Runs once per test file:
 * the server modules keep their database connections in module singletons. No engine database
 * is connected. Call stop() in an after hook, or the test process does not end.
 * @param {object} [options]
 * @param {string} [options.adminDbPath] - Accounts database, under os.tmpdir(); a temporary one by default.
 * @param {boolean} [options.relativeDataRoot] - DATA_ROOT set to the relative path "data", read
 * from the working directory of the server; an absolute path by default.
 * @param {number} [options.authRateLimitMax] - Logins allowed per minute and per address. The
 * default is far above what a test file sends: every login of the suite comes from 127.0.0.1.
 * @param {boolean} [options.production] - NODE_ENV set to "production": the static files and the
 * pages of the interface come from client/build; NODE_ENV is unset by default, and the server
 * sends neither, the development server of Vite serving the interface.
 * @returns {Promise<object>} url, root (temporary directory), adminDbPath, dataRoot (absolute in
 * either case), jwtSecret, request(route, options) and stop(). request() is fetch() on the
 * application, bounded to 5 s; the `json` option sends a JSON body, and a `signal` option
 * replaces the bound.
 */
export const startApp = async ({ adminDbPath = path.join(tempRoot(), "admin.db"), relativeDataRoot = false, authRateLimitMax = 100000, production = false } = {}) => {
    assertUnderTmpdir(adminDbPath, "ADMIN_DB_PATH")
    if (started) throw new Error("startApp() runs once per test file")
    started = true

    const dataRoot = path.join(tempRoot(), relativeDataRoot ? path.join("cwd", "data") : "data")
    fs.mkdirSync(dataRoot, { recursive: true })
    process.env.ADMIN_DB_PATH = adminDbPath
    process.env.DATA_ROOT = relativeDataRoot ? "data" : dataRoot
    process.env.JWT_SECRET = jwtSecret
    if (production) process.env.NODE_ENV = "production"
    else delete process.env.NODE_ENV // no static file and no page of the interface
    delete process.env.MAX_UPLOAD_SIZE_MB // the default upload limit applies
    delete process.env.DB_BUSY_TIMEOUT_MS // the default wait on a locked database applies
    process.env.AUTH_RATE_LIMIT_MAX = String(authRateLimitMax)
    delete process.env.AUTH_RATE_LIMIT_WINDOW_MS // the default window of one minute applies
    // Should ADMIN_DB_PATH ever stop being read, the default admin.db lands in a temporary
    // directory of its own: not in the directory the suite was launched from, and not at
    // adminDbPath either, so that the tests reading the accounts database still fail.
    const workingDirectory = path.join(tempRoot(), "cwd")
    fs.mkdirSync(workingDirectory, { recursive: true })
    process.chdir(workingDirectory)

    const { default: app } = await import("../src/app.js")
    // app.js builds the application and leaves the listening to its caller: a server bound at
    // import would keep every test process alive.
    if (process.getActiveResourcesInfo().includes("TCPServerWrap")) {
        throw new Error("server/src/app.js listens on import")
    }
    const { default: AdminDB } = await import("../src/AdminDB.js")
    await AdminDB.ready()

    const server = await new Promise((resolve, reject) => {
        const listening = app.listen(0, "127.0.0.1", () => resolve(listening))
        listening.once("error", reject)
    })
    const url = `http://127.0.0.1:${server.address().port}`

    const request = (route, { json, ...options } = {}) => {
        const init = { signal: AbortSignal.timeout(5000), ...options }
        if (json !== undefined) {
            init.headers = { "Content-Type": "application/json", ...options.headers }
            init.body = JSON.stringify(json)
        }
        return fetch(url + route, init)
    }

    // Closes the server, then the handles of the engine databases, as start.js does on a signal.
    // closeAll() waits for the requests that still hold a handle, without bound: the wait is
    // bounded here, so that a handle never given back, or a close that never ends, fails the after
    // hook instead of hanging the suite.
    const stop = () => new Promise((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
    }).then(async () => {
        const { closeAll } = await import("../src/databases.js")
        let timer
        const late = new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(new Error("closeAll() did not resolve within 5000 ms: a request still holds an engine database, or a close never ended")), 5000)
        })
        try {
            await Promise.race([closeAll(), late])
        } finally {
            clearTimeout(timer)
        }
    })

    return { url, root: tempRoot(), adminDbPath, dataRoot, jwtSecret, request, stop }
}

/**
 * Inserts an account into the accounts database of the application.
 * @param {object} app - What startApp() returned.
 * @param {object} [overrides] - username, email, password or role; unique synthetic values by default.
 * @returns {Promise<object>} id, username, email, password (clear text) and role.
 */
export const seedUser = async (app, overrides = {}) => {
    const n = ++users
    const user = {
        username: `user${n}`,
        email: `user${n}@example.invalid`,
        password: `Synthetic-Passw0rd-${n}!`,
        role: "user",
        ...overrides
    }
    const hash = await bcrypt.hash(user.password, 4) // lowest cost: synthetic accounts, faster logins
    const db = await openDb(app.adminDbPath)
    try {
        const { lastID } = await db.run(
            "INSERT INTO users (username, password_hash, email, role, failed_attempts) VALUES (?, ?, ?, ?, 0)",
            [user.username, hash, user.email, user.role]
        )
        return { id: lastID, ...user }
    } finally {
        await db.close()
    }
}

/**
 * Logs an account in through the application.
 * @param {object} app - What startApp() returned.
 * @param {object} user - What seedUser() returned.
 * @returns {Promise<string>} The token issued by the server.
 */
export const login = async (app, user) => {
    const response = await app.request("/api/auth/login", {
        method: "POST",
        json: { identifier: user.username, password: user.password }
    })
    assert.equal(response.status, 200, "the login was refused")
    return (await response.json()).token
}

/**
 * Authorization header of a token issued by login() to an account of the given role. The account
 * is seeded on the first call for that role, and its token serves every later call: one login per
 * role and per test file. Once connectFreshDb() has connected a database, the X-MWI-Database
 * header names it too, read at each call: the database of the current test.
 * @param {object} app - What startApp() returned.
 * @param {string} [role] - "admin" by default, or "user".
 * @returns {Promise<object>} { Authorization: "Bearer <token>" }, and "X-MWI-Database".
 */
export const authed = async (app, role = "admin") => {
    if (!tokens.has(role)) tokens.set(role, seedUser(app, { role }).then(user => login(app, user)))
    const headers = { Authorization: `Bearer ${await tokens.get(role)}` }
    if (selected) headers["X-MWI-Database"] = selected
    return headers
}

/**
 * Connects the application to a fresh copy of the engine database, placed directly under
 * DATA_ROOT and designated by its file name, with the token of authed().
 * @param {object} app - What startApp() returned.
 * @param {object} [options] - cascade, as for createEngineDb().
 * @returns {Promise<string>} Path of the database, which later calls of authed() name.
 */
export const connectFreshDb = async (app, options) => {
    const file = await createEngineDb(app.dataRoot, options)
    const response = await app.request("/api/connect", {
        method: "POST",
        json: { db: path.basename(file) },
        headers: await authed(app)
    })
    assert.deepEqual(await response.json(), { database: path.basename(file) }, "the server did not connect to the fresh database")
    selected = path.basename(file)
    return file
}

/**
 * Holds the lock of a database in a process of its own (fixtures/hold-write-lock.js), as another
 * writer would: the engine, a job of the API. The process is killed after the test.
 * @param {object} t - The context of the test.
 * @param {string} file - Path of the database.
 * @param {string} [mode] - "exclusive" for a lock that keeps readers out too (rollback journal
 * mode); the write lock of BEGIN IMMEDIATE by default.
 * @returns {Promise<Function>} Resolves once the lock is held, with a function that releases it
 * and resolves with the exit code of the process.
 */
export const holdLock = (t, file, mode) => new Promise((resolve, reject) => {
    const holder = spawn(process.execPath, [path.join(fixtures, "hold-write-lock.js"), file, ...(mode ? [mode] : [])], { stdio: ["pipe", "pipe", "inherit"] })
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

/**
 * Calls `check` until it stops throwing, for a write the server does after it has answered.
 * @param {Function} check - May be async; its result is returned.
 * @param {object} [options] - timeout (2000 ms by default) and interval (25 ms) between calls.
 * @returns {Promise<any>} Rejects with the last error of `check` once the timeout has passed.
 */
export const eventually = async (check, { timeout = 2000, interval = 25 } = {}) => {
    const deadline = Date.now() + timeout
    for (;;) {
        try {
            return await check()
        } catch (err) {
            if (Date.now() >= deadline) throw err
            await delay(interval)
        }
    }
}
