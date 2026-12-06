// File: server/test/login-input.test.js
// Logins whose body the route has to refuse, and a stored hash that cannot be compared. They are
// sent to the real entry point, launched with plain node as a separate process, as launch.test.js
// does: an error that the login handler would leave unhandled stops that process, not the process
// of the test. The accounts are seeded in the accounts database of the launched server once its
// migrations have run. Every file is created under os.tmpdir().

import test, { before, after } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { openDb, seedUser } from "./helpers.js"

const startJs = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "start.js")
const invalidBody = { status: 400, body: { error: "Identifiant et mot de passe requis" } }

let dir
let accounts // { adminDbPath } of the launched server, as seedUser() takes it
let port
let server // { child, stdout, stderr, exited }

// Asks the system for a free port, then releases it for the process to launch, as launch.test.js does.
const freePort = () => new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.once("error", reject)
    probe.listen(0, "127.0.0.1", () => {
        const { port: free } = probe.address()
        probe.close(() => resolve(free))
    })
})

const request = (route, options = {}) => fetch(`http://127.0.0.1:${port}${route}`, {
    ...options,
    signal: AbortSignal.timeout(5000)
})

const login = async (body) => {
    const response = await request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
    })
    return { status: response.status, body: await response.json() }
}

// The server still answers, and its process has not exited.
const assertUp = async () => {
    assert.equal(server.child.exitCode, null, `the server has exited: ${server.stderr}`)
    const response = await request("/")
    assert.equal(response.status, 200)
    await response.arrayBuffer()
}

before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-login-input-"))
    const cwd = path.join(dir, "cwd")
    fs.mkdirSync(cwd)
    accounts = { adminDbPath: path.join(dir, "accounts.db") }
    port = await freePort()
    const child = spawn(process.execPath, [startJs], {
        cwd,
        env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            PORT: String(port),
            ADMIN_DB_PATH: accounts.adminDbPath,
            JWT_SECRET: crypto.randomBytes(32).toString("hex")
        },
        stdio: ["ignore", "pipe", "pipe"]
    })
    server = { child, stdout: "", stderr: "" }
    child.stdout.on("data", (chunk) => { server.stdout += chunk })
    child.stderr.on("data", (chunk) => { server.stderr += chunk })
    server.exited = new Promise(resolve => child.once("close", resolve))
    const deadline = Date.now() + 10000
    while (!/Listening on port/.test(server.stdout)) {
        if (child.exitCode !== null) throw new Error(`the server exited with code ${child.exitCode}: ${server.stderr}`)
        if (Date.now() > deadline) throw new Error("the server did not listen within 10 s")
        await delay(50)
    }
})

after(async () => {
    if (server) {
        if (server.child.exitCode === null && server.child.signalCode === null) server.child.kill("SIGTERM")
        await server.exited
    }
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
})

test("POST /api/auth/login answers 400 without a password and the server stays up", async () => {
    const user = await seedUser(accounts)
    for (const body of [{ identifier: user.username }, { identifier: user.username, password: "" }, { password: user.password }, { identifier: "", password: user.password }, {}]) {
        assert.deepEqual(await login(body), invalidBody, JSON.stringify(body))
    }
    await assertUp()
})

test("POST /api/auth/login answers 400 when a field is not a string", async () => {
    const user = await seedUser(accounts)
    const bodies = [
        { identifier: user.username, password: 1234 },
        { identifier: user.username, password: null },
        { identifier: user.username, password: { $ne: "" } },
        { identifier: 42, password: user.password },
        { identifier: [user.username], password: user.password }
    ]
    for (const body of bodies) {
        assert.deepEqual(await login(body), invalidBody, JSON.stringify(body))
    }
    await assertUp()
    // Refused before the account is read: no failure is counted.
    const db = await openDb(accounts.adminDbPath)
    try {
        assert.deepEqual(await db.get("SELECT failed_attempts FROM users WHERE id = ?", [user.id]), { failed_attempts: 0 })
    } finally {
        await db.close()
    }
})

test("POST /api/auth/login answers 500 when the stored hash cannot be compared, and the server stays up", async () => {
    const user = await seedUser(accounts)
    // A hash stored as a BLOB comes back as a Buffer, which bcrypt.compare() rejects.
    const db = await openDb(accounts.adminDbPath)
    try {
        await db.run("UPDATE users SET password_hash = ? WHERE id = ?", [Buffer.from("not a hash"), user.id])
    } finally {
        await db.close()
    }
    assert.deepEqual(await login({ identifier: user.username, password: user.password }), {
        status: 500,
        body: { error: "Erreur lors de la connexion" }
    })
    await assertUp()
    assert.match(server.stderr, /Vérification du mot de passe impossible/)
})
