// File: server/test/launch.test.js
// Launches the real entry point with plain node, as a separate process, from a temporary working
// directory that holds a test .env file (a synthetic JWT_SECRET and a sentinel key).
// The server only receives PATH, HOME, PORT and ADMIN_DB_PATH; the admin account is created by
// initAdmin.js, run first from the same directory. Every file is created under os.tmpdir().

import test, { before, after } from "node:test"
import assert from "node:assert/strict"
import { execFile, spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import jwt from "jsonwebtoken"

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

// Starts start.js with plain node and collects what it writes.
const launchServer = (env) => {
    const child = spawn(process.execPath, [path.join(serverSrc, "start.js")], {
        cwd,
        env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
        stdio: ["ignore", "pipe", "pipe"]
    })
    const run = { child, stdout: "", stderr: "" }
    child.stdout.on("data", (chunk) => { run.stdout += chunk })
    child.stderr.on("data", (chunk) => { run.stderr += chunk })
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

const request = (route, options = {}) => fetch(`http://127.0.0.1:${port}${route}`, {
    ...options,
    signal: AbortSignal.timeout(5000)
})

const waitUntilAnswering = async (run) => {
    const deadline = Date.now() + 10000
    while (Date.now() < deadline) {
        if (run.child.exitCode !== null) {
            throw new Error(`the server exited with code ${run.child.exitCode}: ${run.stderr}`)
        }
        try {
            await request("/")
            return
        } catch {
            await delay(50)
        }
    }
    throw new Error("the server did not answer within 10 s")
}

const login = async () => {
    const response = await request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifier: "admin", password: adminPassword })
    })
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
