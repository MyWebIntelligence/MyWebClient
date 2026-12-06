// File: server/test/admin-db-path.test.js
// Guards the resolution of migrations_auth.sql when the server lives under a path
// that contains a space: the module is copied into such a directory and imported from there.
// ADMIN_DB_SOURCE names another AdminDB.js to copy (used to replay the faulty revision).

import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath, pathToFileURL } from "node:url"

const serverSrc = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src")
const repoRoot = path.join(serverSrc, "..", "..")
const source = process.env.ADMIN_DB_SOURCE || path.join(serverSrc, "AdminDB.js")

const tableExists = (db, name) => new Promise((resolve, reject) => {
    db.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", [name], (err, row) => {
        if (err) reject(err)
        else resolve(Boolean(row))
    })
})

test("runs the auth migrations when the module path contains a space", async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mwi admin db path "))
    const modulesLink = path.join(dir, "node_modules")
    let db
    t.after(async () => {
        if (db) await new Promise(resolve => db.close(resolve))
        // The link is removed on its own, so that the recursive removal never reaches its target.
        fs.rmSync(modulesLink, { force: true })
        fs.rmSync(dir, { recursive: true, force: true })
    })

    fs.copyFileSync(source, path.join(dir, "AdminDB.js"))
    fs.copyFileSync(path.join(serverSrc, "migrations_auth.sql"), path.join(dir, "migrations_auth.sql"))
    fs.writeFileSync(path.join(dir, "package.json"), '{ "type": "module" }\n')
    fs.symlinkSync(path.join(repoRoot, "node_modules"), modulesLink, "dir")

    const { default: AdminDB } = await import(pathToFileURL(path.join(dir, "AdminDB.js")).href)
    db = AdminDB.connectAdminDB(path.join(dir, "admin.db"))

    const deadline = Date.now() + 2000
    let found = await tableExists(db, "users")
    while (!found && Date.now() < deadline) {
        await delay(50)
        found = await tableExists(db, "users")
    }
    assert.equal(found, true, "the users table is still missing after 2 s")
})
