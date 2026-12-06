// File: server/test/admin-db.test.js
// Covers the location of the accounts database (ADMIN_DB_PATH) and the wait for its migrations.
// AdminDB.js keeps its connection in a module singleton: each in-process case imports a fresh
// instance through a query suffix. Every file is created under os.tmpdir(), and initAdmin.js
// only runs from a temporary working directory, where it writes admin_password.txt.

import test from "node:test"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import sqlite from "sqlite3"

const serverSrc = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src")

const freshAdminDB = async (suffix) => (await import(`../src/AdminDB.js?case=${suffix}`)).default

const closeDb = (db) => new Promise(resolve => db.close(resolve))

const all = (db, sql) => new Promise((resolve, reject) => {
    db.all(sql, (err, rows) => {
        if (err) reject(err)
        else resolve(rows)
    })
})

const readUsers = async (dbPath) => {
    const db = await new Promise((resolve, reject) => {
        const handle = new sqlite.Database(dbPath, sqlite.OPEN_READONLY, (err) => {
            if (err) reject(err)
            else resolve(handle)
        })
    })
    try {
        return await all(db, "SELECT username, role FROM users ORDER BY id")
    } finally {
        await closeDb(db)
    }
}

// Runs initAdmin.js as a separate process, from the given directory, with a reduced environment.
const runInitAdmin = (cwd, env = {}) => new Promise((resolve) => {
    execFile(process.execPath, [path.join(serverSrc, "initAdmin.js")], {
        cwd,
        env: { PATH: process.env.PATH, HOME: process.env.HOME, ADMIN_PASSWORD: "Synthetic-Passw0rd!", ...env },
        timeout: 10000
    }, (error, stdout, stderr) => {
        resolve({ code: error ? error.code : 0, stdout, stderr })
    })
})

test("ready resolves once the users table exists", { timeout: 5000 }, async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-admin-db-"))
    const file = path.join(dir, "accounts.db")
    // A second connection, opened beforehand on an empty file: on the connection of the module a
    // query waits for the migrations, and would find the table even if ready() had resolved
    // before they ran.
    fs.writeFileSync(file, "")
    const reader = await new Promise((resolve, reject) => {
        const opened = new sqlite.Database(file, sqlite.OPEN_READONLY, err => (err ? reject(err) : resolve(opened)))
    })
    const AdminDB = await freshAdminDB("ready-resolves")
    const db = AdminDB.connectAdminDB(file)
    t.after(async () => {
        await closeDb(reader)
        await closeDb(db)
        fs.rmSync(dir, { recursive: true, force: true })
    })

    await AdminDB.ready()

    const tables = await all(reader, "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'")
    assert.deepEqual(tables, [{ name: "users" }])
})

test("ready rejects when the database file cannot be opened", { timeout: 5000 }, async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-admin-db-"))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    const AdminDB = await freshAdminDB("ready-rejects")
    AdminDB.connectAdminDB(path.join(dir, "missing-directory", "accounts.db"))

    // Nobody awaits the promise while the opening fails: the rejection must not stop the process.
    await delay(200)

    await assert.rejects(AdminDB.ready(), /SQLITE_CANTOPEN/)
})

test("initAdmin creates the admin account in the file named by ADMIN_DB_PATH, and in admin.db of its working directory without it", { timeout: 30000 }, async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-admin-db-"))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    const admin = [{ username: "admin", role: "admin" }]
    const workingDirectory = (name) => {
        const cwd = path.join(dir, name)
        fs.mkdirSync(cwd)
        return cwd
    }

    // Named by the environment.
    const envCwd = workingDirectory("from-environment")
    const envDb = path.join(dir, "accounts-environment.db")
    const envRun = await runInitAdmin(envCwd, { ADMIN_DB_PATH: envDb })
    assert.equal(envRun.code, 0, envRun.stderr)
    assert.equal(fs.existsSync(envDb), true, "no database at the path named by the environment")
    assert.deepEqual(await readUsers(envDb), admin)
    assert.equal(fs.existsSync(path.join(envCwd, "admin.db")), false, "admin.db was created in the working directory")

    // Named by the .env file of the working directory, which initAdmin.js loads once its imports
    // are evaluated: the variable has to be read when connecting, not when AdminDB.js is imported.
    const dotenvCwd = workingDirectory("from-dotenv")
    const dotenvDb = path.join(dir, "accounts-dotenv.db")
    fs.writeFileSync(path.join(dotenvCwd, ".env"), `ADMIN_DB_PATH="${dotenvDb}"\n`)
    const dotenvRun = await runInitAdmin(dotenvCwd)
    assert.equal(dotenvRun.code, 0, dotenvRun.stderr)
    assert.equal(fs.existsSync(dotenvDb), true, "no database at the path named by the .env file")
    assert.deepEqual(await readUsers(dotenvDb), admin)
    assert.equal(fs.existsSync(path.join(dotenvCwd, "admin.db")), false, "admin.db was created in the working directory")

    // Without the variable, or with an empty one, the location stays admin.db in the working directory.
    for (const [name, env] of [["variable-absent", {}], ["variable-empty", { ADMIN_DB_PATH: "" }]]) {
        const cwd = workingDirectory(name)
        const run = await runInitAdmin(cwd, env)
        assert.equal(run.code, 0, run.stderr)
        assert.deepEqual(await readUsers(path.join(cwd, "admin.db")), admin, name)
    }
})

test("initAdmin exits with code 1 when the accounts database cannot be opened", { timeout: 15000 }, async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-admin-db-"))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

    const run = await runInitAdmin(dir, { ADMIN_DB_PATH: path.join(dir, "missing-directory", "accounts.db") })

    assert.equal(run.code, 1)
    assert.match(run.stdout + run.stderr, /SQLITE_CANTOPEN/)
    assert.deepEqual(fs.readdirSync(dir), [])
})
