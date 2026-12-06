// File: server/test/init-admin.test.js
// initAdmin.js, run as a separate process with plain node from a temporary working directory, as
// admin-db.test.js does: it writes no file, prints a generated password once on stderr and never a
// password it is given, generates none in production, and loads .env as start.js does.
// The rejections of AdminDB.ready() are tried in this process, on copies of AdminDB.js placed in
// a temporary directory, as admin-db-path.test.js does. Every file is created under os.tmpdir().

import test from "node:test"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import bcrypt from "bcrypt"
import sqlite from "sqlite3"

const serverSrc = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src")
const repoRoot = path.join(serverSrc, "..", "..")
const givenPassword = "Synthetic-Given-Passw0rd!"

const tempDir = (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-init-admin-"))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    return dir
}

// An empty working directory under dir, and an accounts database outside it.
const layout = (dir, name = "cwd") => {
    const cwd = path.join(dir, name)
    fs.mkdirSync(cwd)
    return { cwd, adminDbPath: path.join(dir, `${name}-accounts.db`) }
}

// Runs initAdmin.js from cwd, with a reduced environment and the given arguments.
const runInitAdmin = (cwd, env = {}, args = []) => new Promise((resolve) => {
    execFile(process.execPath, [path.join(serverSrc, "initAdmin.js"), ...args], {
        cwd,
        env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
        timeout: 10000
    }, (error, stdout, stderr) => {
        resolve({ code: error ? error.code : 0, stdout, stderr })
    })
})

const readUsers = (dbPath) => new Promise((resolve, reject) => {
    const db = new sqlite.Database(dbPath, sqlite.OPEN_READONLY, (openErr) => {
        if (openErr) return reject(openErr)
        db.all("SELECT username, role, password_hash FROM users ORDER BY id", (err, rows) => {
            db.close(() => (err ? reject(err) : resolve(rows)))
        })
    })
})

test("writes no file in the working directory", { timeout: 30000 }, async (t) => {
    const dir = tempDir(t)
    for (const [name, env] of [["generated", {}], ["given", { ADMIN_PASSWORD: givenPassword }]]) {
        const { cwd, adminDbPath } = layout(dir, name)
        const run = await runInitAdmin(cwd, { ADMIN_DB_PATH: adminDbPath, ...env })
        assert.equal(run.code, 0, run.stderr)
        assert.equal((await readUsers(adminDbPath)).length, 1, name)
        assert.deepEqual(fs.readdirSync(cwd), [], name)
    }
    // Nor next to the accounts databases: the directory holds the two working directories and the two databases.
    assert.deepEqual(fs.readdirSync(dir).sort(), ["generated", "generated-accounts.db", "given", "given-accounts.db"])
})

test("prints a generated password once on stderr and never on stdout", { timeout: 15000 }, async (t) => {
    const { cwd, adminDbPath } = layout(tempDir(t))
    const run = await runInitAdmin(cwd, { ADMIN_DB_PATH: adminDbPath })
    assert.equal(run.code, 0, run.stderr)

    // The printed password is the one whose hash is stored: found among the words of stderr.
    const [{ password_hash }] = await readUsers(adminDbPath)
    const words = [...new Set(run.stderr.match(/[A-Za-z0-9]{12,}/g) || [])]
    const printed = []
    for (const word of words) {
        if (await bcrypt.compare(word, password_hash)) printed.push(word)
    }
    assert.equal(printed.length, 1, "no word of stderr is the generated password")
    assert.equal(run.stderr.split(printed[0]).length - 1, 1, "the password is printed more than once")
    assert.equal(run.stdout.includes(printed[0]), false, "the password is printed on stdout")
})

test("prints no password when ADMIN_PASSWORD is set", { timeout: 30000 }, async (t) => {
    const dir = tempDir(t)
    // Given by the variable, then as the argument the script also accepts: printed in neither case.
    for (const [name, env, args] of [["variable", { ADMIN_PASSWORD: givenPassword }, []], ["argument", {}, [givenPassword]]]) {
        const { cwd, adminDbPath } = layout(dir, name)
        const run = await runInitAdmin(cwd, { ADMIN_DB_PATH: adminDbPath, ...env }, args)
        assert.equal(run.code, 0, run.stderr)
        const [{ password_hash }] = await readUsers(adminDbPath)
        assert.equal(await bcrypt.compare(givenPassword, password_hash), true, name)
        assert.equal((run.stdout + run.stderr).includes(givenPassword), false, `${name}: the password is printed`)
    }
})

test("exits with code 1 in production without ADMIN_PASSWORD and creates no account", { timeout: 15000 }, async (t) => {
    const { cwd, adminDbPath } = layout(tempDir(t))
    const run = await runInitAdmin(cwd, { ADMIN_DB_PATH: adminDbPath, NODE_ENV: "production", ADMIN_PASSWORD: "" })
    assert.equal(run.code, 1)
    assert.match(run.stderr, /ADMIN_PASSWORD/)
    assert.deepEqual(await readUsers(adminDbPath), [])
    assert.deepEqual(fs.readdirSync(cwd), [])
})

test("requires nothing in production once the admin account exists", { timeout: 30000 }, async (t) => {
    const dir = tempDir(t)
    const { cwd: firstCwd, adminDbPath } = layout(dir, "first")
    const first = await runInitAdmin(firstCwd, { ADMIN_DB_PATH: adminDbPath, ADMIN_PASSWORD: givenPassword })
    assert.equal(first.code, 0, first.stderr)
    const created = await readUsers(adminDbPath)

    // A second run, from a working directory of its own, on the same accounts database.
    const { cwd } = layout(dir, "again")
    const again = await runInitAdmin(cwd, { ADMIN_DB_PATH: adminDbPath, NODE_ENV: "production" })
    assert.equal(again.code, 0, again.stderr)
    assert.deepEqual(await readUsers(adminDbPath), created)
    assert.equal((again.stdout + again.stderr).includes(givenPassword), false)
    assert.deepEqual(fs.readdirSync(cwd), [])
})

test("loads the .env file named by DOTENV_CONFIG_PATH, as start.js does", { timeout: 15000 }, async (t) => {
    const dir = tempDir(t)
    const { cwd } = layout(dir)
    // The .env file of the working directory names one database, the named file another.
    const local = path.join(dir, "local-accounts.db")
    const named = path.join(dir, "named-accounts.db")
    fs.writeFileSync(path.join(cwd, ".env"), `ADMIN_DB_PATH="${local}"\nADMIN_PASSWORD=${givenPassword}\n`)
    const envFile = path.join(dir, "elsewhere.env")
    fs.writeFileSync(envFile, `ADMIN_DB_PATH="${named}"\nADMIN_PASSWORD=${givenPassword}\n`)

    const run = await runInitAdmin(cwd, { DOTENV_CONFIG_PATH: envFile })
    assert.equal(run.code, 0, run.stderr)
    assert.equal(fs.existsSync(named), true, "no database at the path named by DOTENV_CONFIG_PATH")
    assert.deepEqual((await readUsers(named)).map(({ username, role }) => ({ username, role })), [{ username: "admin", role: "admin" }])
    assert.equal(fs.existsSync(local), false, "the .env file of the working directory was read")
})

// Rejects when the promise has not settled within 2 s: a ready() that never settles fails the test.
const settled = (promise) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("ready() did not settle within 2 s")), 2000)
    promise.then(resolve, reject).finally(() => clearTimeout(timer))
})

// A copy of AdminDB.js in a directory of its own, with the given files next to it, imported as a
// fresh module. `modules` links node_modules of the repository; a stub package may stand instead.
const copyOfAdminDB = async (t, files, { modules = true } = {}) => {
    const dir = tempDir(t)
    fs.copyFileSync(path.join(serverSrc, "AdminDB.js"), path.join(dir, "AdminDB.js"))
    fs.writeFileSync(path.join(dir, "package.json"), '{ "type": "module" }\n')
    for (const [name, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
        fs.writeFileSync(path.join(dir, name), content)
    }
    if (modules) {
        const link = path.join(dir, "node_modules")
        fs.symlinkSync(path.join(repoRoot, "node_modules"), link, "dir")
        // The link is removed on its own, before the directory, so that the removal never reaches its target.
        t.after(() => fs.rmSync(link, { force: true }))
    }
    const { default: AdminDB } = await import(pathToFileURL(path.join(dir, "AdminDB.js")).href)
    return { AdminDB, dir }
}

const closeDb = (db) => new Promise(resolve => db.close(() => resolve()))

test("ready rejects when foreign keys cannot be enabled", { timeout: 10000 }, async (t) => {
    // A stub of sqlite3 that opens, then refuses every statement run on the connection.
    const stub = [
        "class Database {",
        "    constructor(file, mode, cb) { setImmediate(() => cb(null)) }",
        "    run(sql, cb) { setImmediate(() => cb(new Error(`SQLITE_ERROR: stub refuses ${sql}`))) }",
        "    exec(sql, cb) { setImmediate(() => cb(null)) }",
        "    close(cb) { if (cb) setImmediate(() => cb(null)) }",
        "}",
        "module.exports = { Database, OPEN_READWRITE: 2, OPEN_CREATE: 4 }",
        ""
    ].join("\n")
    const { AdminDB, dir } = await copyOfAdminDB(t, {
        "migrations_auth.sql": fs.readFileSync(path.join(serverSrc, "migrations_auth.sql"), "utf8"),
        "node_modules/sqlite3/package.json": '{ "name": "sqlite3", "main": "index.js" }\n',
        "node_modules/sqlite3/index.js": stub
    }, { modules: false })
    AdminDB.connectAdminDB(path.join(dir, "admin.db"))
    await assert.rejects(settled(AdminDB.ready()), /stub refuses PRAGMA foreign_keys = ON/)
})

test("ready rejects when migrations_auth.sql cannot be read", { timeout: 10000 }, async (t) => {
    const { AdminDB, dir } = await copyOfAdminDB(t, {})
    const db = AdminDB.connectAdminDB(path.join(dir, "admin.db"))
    t.after(() => closeDb(db))
    await assert.rejects(settled(AdminDB.ready()), (err) => err.code === "ENOENT" && /migrations_auth\.sql/.test(err.message))
})

test("ready rejects when migrations_auth.sql fails to run", { timeout: 10000 }, async (t) => {
    const { AdminDB, dir } = await copyOfAdminDB(t, { "migrations_auth.sql": "CREATE TABLE users (\n" })
    const db = AdminDB.connectAdminDB(path.join(dir, "admin.db"))
    t.after(() => closeDb(db))
    await assert.rejects(settled(AdminDB.ready()), /SQLITE_ERROR/)
})
