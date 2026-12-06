// File: server/test/accounts.test.js
// server/src/accounts.js, run as a separate process with plain node from a temporary working
// directory, its arguments in a list and the password on its standard input, on the accounts
// database of the application that this file starts: what the script writes, the login route
// reads. Every file is created under os.tmpdir().

import test, { after, before } from "node:test"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { openDb, seedUser, startApp } from "./helpers.js"

const serverSrc = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src")

let app
let cwd // working directory of the script, empty: no .env file is read

before(async () => {
    app = await startApp()
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-accounts-"))
})

after(async () => {
    await app.stop()
    fs.rmSync(cwd, { recursive: true, force: true })
})

// Runs accounts.js with the given arguments and `input` on its standard input, on the accounts
// database of the application unless `env` names another one, from the working directory `at`.
const runAccounts = (args, input = "", env = {}, at = cwd) => new Promise((resolve) => {
    const child = execFile(process.execPath, [path.join(serverSrc, "accounts.js"), ...args], {
        cwd: at,
        env: { PATH: process.env.PATH, HOME: process.env.HOME, ADMIN_DB_PATH: app.adminDbPath, ...env },
        timeout: 10000
    }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }))
    child.stdin.end(input)
})

// The status of a login through the application, and the role it reports.
const loginAs = async (identifier, password) => {
    const response = await app.request("/api/auth/login", { method: "POST", json: { identifier, password } })
    const body = await response.json()
    return { status: response.status, role: body.user?.role }
}

// The rows of the accounts database for a user name; hash_prefix gives the bcrypt version and cost.
const accountRows = async (username) => {
    const db = await openDb(app.adminDbPath)
    try {
        return await db.all("SELECT username, email, role, is_blocked, blocked_until, failed_attempts, substr(password_hash, 1, 7) AS hash_prefix FROM users WHERE username = ?", [username])
    } finally {
        await db.close()
    }
}

const POLICY = /8 caractères au moins, dont une minuscule, une majuscule, un chiffre et un caractère autre/

test("create adds an account that can log in", async () => {
    // Only the first line of the input is the password; the last one may lack its line feed.
    const created = await runAccounts(["create", "alice", "alice@example.invalid"], "Alice-Passw0rd!\nnot the password\n")
    assert.equal(created.code, 0, created.stderr)
    const admin = await runAccounts(["create", "albert", "albert@example.invalid", "--role", "admin"], "Albert-Passw0rd!")
    assert.equal(admin.code, 0, admin.stderr)

    // Hashed at the cost of initAdmin.js
    assert.deepEqual(await accountRows("alice"), [{ username: "alice", email: "alice@example.invalid", role: "user", is_blocked: 0, blocked_until: null, failed_attempts: 0, hash_prefix: "$2b$10$" }])
    assert.deepEqual(await loginAs("alice", "Alice-Passw0rd!"), { status: 200, role: "user" })
    assert.deepEqual(await loginAs("albert@example.invalid", "Albert-Passw0rd!"), { status: 200, role: "admin" })

    // On an accounts database that does not exist yet, the migrations run first
    const fresh = path.join(cwd, "fresh-accounts.db")
    const first = await runAccounts(["create", "anna", "anna@example.invalid"], "Anna-Passw0rd!\n", { ADMIN_DB_PATH: fresh })
    assert.equal(first.code, 0, first.stderr)
    const db = await openDb(fresh)
    try {
        assert.deepEqual(await db.all("SELECT username, role FROM users"), [{ username: "anna", role: "user" }])
    } finally {
        await db.close()
    }
})

test("create refuses a duplicate username with exit code 1", async () => {
    const first = await runAccounts(["create", "bruno", "bruno@example.invalid"], "Bruno-Passw0rd!\n")
    assert.equal(first.code, 0, first.stderr)

    const sameName = await runAccounts(["create", "bruno", "other@example.invalid", "--role", "admin"], "Other-Passw0rd!\n")
    assert.equal(sameName.code, 1)
    assert.match(sameName.stderr, /^Un compte porte déjà le nom ou l'adresse bruno$/m)
    // Nor an address already taken
    const sameEmail = await runAccounts(["create", "bruna", "bruno@example.invalid"], "Other-Passw0rd!\n")
    assert.equal(sameEmail.code, 1)
    assert.deepEqual(await accountRows("bruna"), [])

    // The first account is left as it was
    assert.deepEqual(await accountRows("bruno"), [{ username: "bruno", email: "bruno@example.invalid", role: "user", is_blocked: 0, blocked_until: null, failed_attempts: 0, hash_prefix: "$2b$10$" }])
    assert.deepEqual(await loginAs("bruno", "Bruno-Passw0rd!"), { status: 200, role: "user" })
    assert.equal((await loginAs("bruno", "Other-Passw0rd!")).status, 401)
})

test("create refuses a user name that is the e-mail address of another account, and the reverse", async () => {
    const first = await runAccounts(["create", "dino", "dino@example.invalid"], "Dino-Passw0rd!\n")
    assert.equal(first.code, 0, first.stderr)

    // The UNIQUE constraints do not cross the two columns: either account would let one identifier
    // name two accounts, at the login as for passwd and unblock
    const nameIsAddress = await runAccounts(["create", "dino@example.invalid", "other-dino@example.invalid"], "Other-Passw0rd!\n")
    assert.equal(nameIsAddress.code, 1, nameIsAddress.stderr)
    assert.match(nameIsAddress.stderr, /^Un compte porte déjà le nom ou l'adresse dino@example\.invalid$/m)
    const addressIsName = await runAccounts(["create", "dina", "dino"], "Other-Passw0rd!\n")
    assert.equal(addressIsName.code, 1, addressIsName.stderr)
    assert.match(addressIsName.stderr, /^Un compte porte déjà le nom ou l'adresse dino$/m)

    assert.deepEqual(await accountRows("dino@example.invalid"), [])
    assert.deepEqual(await accountRows("dina"), [])
})

test("create refuses a weak password and writes no row", async () => {
    // Each misses one rule of the policy; the first has all four kinds of characters, but 7 of them.
    for (const weak of ["Ab1!xyz", "lower-case-1", "UPPER-CASE-1", "No-Digits-Here", "NoSpecial123", ""]) {
        const run = await runAccounts(["create", "weak", "weak@example.invalid"], `${weak}\n`)
        assert.equal(run.code, 1, `${JSON.stringify(weak)}: ${run.stderr}`)
        assert.match(run.stderr, POLICY, JSON.stringify(weak))
    }
    assert.deepEqual(await accountRows("weak"), [])
    // A password at the lower bound, 8 characters of the four kinds, is taken
    const bound = await runAccounts(["create", "weak", "weak@example.invalid"], "Ab1!wxyz\n")
    assert.equal(bound.code, 0, bound.stderr)
})

test("passwd makes the old password fail and the new one work", async () => {
    const user = await seedUser(app)
    // A weak password changes nothing
    const weak = await runAccounts(["passwd", user.username], "weak\n")
    assert.equal(weak.code, 1)
    assert.match(weak.stderr, POLICY)
    assert.equal((await loginAs(user.username, user.password)).status, 200)

    const run = await runAccounts(["passwd", user.username], "Changed-Passw0rd!\n")
    assert.equal(run.code, 0, run.stderr)
    assert.equal((await loginAs(user.username, user.password)).status, 401)
    assert.equal((await loginAs(user.username, "Changed-Passw0rd!")).status, 200)

    // The account named by its e-mail address, as at the login
    const byEmail = await runAccounts(["passwd", user.email], "Mailed-Passw0rd!\n")
    assert.equal(byEmail.code, 0, byEmail.stderr)
    assert.equal((await loginAs(user.username, "Mailed-Passw0rd!")).status, 200)
})

test("unblock clears the block and the failure counter", async () => {
    const user = await seedUser(app)
    const db = await openDb(app.adminDbPath)
    try {
        await db.run("UPDATE users SET is_blocked = 1, blocked_until = ?, failed_attempts = 5 WHERE id = ?", [new Date(Date.now() + 3600000).toISOString(), user.id])
    } finally {
        await db.close()
    }
    assert.equal((await loginAs(user.username, user.password)).status, 403)

    const run = await runAccounts(["unblock", user.username])
    assert.equal(run.code, 0, run.stderr)
    // Read before any login, which would reset the counter itself
    const [row] = await accountRows(user.username)
    assert.deepEqual({ is_blocked: row.is_blocked, blocked_until: row.blocked_until, failed_attempts: row.failed_attempts }, { is_blocked: 0, blocked_until: null, failed_attempts: 0 })
    assert.equal((await loginAs(user.username, user.password)).status, 200)
})

test("never writes the password to stdout or stderr", async () => {
    const passwords = ["Printed-Passw0rd-1!", "Printed-Passw0rd-2!", "printed-weak-password"]
    const runs = [
        await runAccounts(["create", "carla", "carla@example.invalid"], `${passwords[0]}\n`),
        await runAccounts(["create", "carla", "carla@example.invalid"], `${passwords[0]}\n`),
        await runAccounts(["create", "carlo", "carlo@example.invalid"], `${passwords[2]}\n`),
        await runAccounts(["passwd", "carla"], `${passwords[1]}\n`),
        await runAccounts(["passwd", "carla"], `${passwords[2]}\n`)
    ]
    assert.deepEqual(runs.map(run => run.code), [0, 1, 1, 0, 1], runs.map(run => run.stderr).join(""))
    for (const run of runs) {
        for (const password of passwords) {
            assert.equal(run.stdout.includes(password) || run.stderr.includes(password), false, `${password} in ${run.stdout}${run.stderr}`)
        }
    }
})

test("answers a wrong usage with exit code 2 and opens no accounts database", async () => {
    const neverOpened = path.join(cwd, "never-opened.db")
    const usages = [
        [],
        ["create"],
        ["create", "dora"],
        ["create", "dora", "dora@example.invalid", "extra"],
        ["create", "", "dora@example.invalid"],
        ["create", "dora", "dora@example.invalid", "--role", "root"],
        ["create", "dora", "dora@example.invalid", "--role"],
        ["create", "dora", "dora@example.invalid", "--force"],
        ["passwd"],
        ["passwd", "dora", "dina"],
        ["unblock", "dora", "--role", "admin"],
        ["remove", "dora"],
        ["toString", "dora"]
    ]
    for (const args of usages) {
        const run = await runAccounts(args, "Dora-Passw0rd!\n", { ADMIN_DB_PATH: neverOpened })
        assert.equal(run.code, 2, `${JSON.stringify(args)}: ${run.stderr}`)
        assert.match(run.stderr, /^Usage : yarn accounts create <nom> <e-mail> \[--role user\|admin\] \| passwd <nom> \| unblock <nom>/m, JSON.stringify(args))
    }
    assert.equal(fs.existsSync(neverOpened), false)
})

test("exits with code 1 for an unknown account or an accounts database that cannot be opened", async () => {
    for (const args of [["passwd", "nobody"], ["unblock", "nobody"]]) {
        const run = await runAccounts(args, "Nobody-Passw0rd!\n")
        assert.equal(run.code, 1, run.stderr)
        assert.match(run.stderr, /^Compte inconnu : nobody$/m)
    }
    assert.deepEqual(await accountRows("nobody"), [])

    const run = await runAccounts(["unblock", "admin"], "", { ADMIN_DB_PATH: path.join(cwd, "missing-directory", "accounts.db") })
    assert.equal(run.code, 1)
    assert.match(run.stderr, /SQLITE_CANTOPEN/)
})

test("reads ADMIN_DB_PATH from the .env file of its working directory, as the server does", async () => {
    const at = fs.mkdtempSync(path.join(cwd, "dotenv-"))
    const accounts = path.join(at, "from-dotenv.db")
    fs.writeFileSync(path.join(at, ".env"), `ADMIN_DB_PATH=${accounts}\n`)
    const run = await runAccounts(["create", "erin", "erin@example.invalid"], "Erin-Passw0rd!\n", { ADMIN_DB_PATH: undefined }, at)
    assert.equal(run.code, 0, run.stderr)

    // Not the default, admin.db in the working directory
    assert.equal(fs.existsSync(path.join(at, "admin.db")), false, "admin.db was created in the working directory")
    const db = await openDb(accounts)
    try {
        assert.deepEqual(await db.all("SELECT username FROM users"), [{ username: "erin" }])
    } finally {
        await db.close()
    }
})
