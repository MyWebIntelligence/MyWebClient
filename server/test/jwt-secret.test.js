// File: server/test/jwt-secret.test.js
// The secret of the JWT is required, and a token is accepted only when it is signed with HS256.
// The refusals to start launch the real entry point with plain node, as launch.test.js does, from
// a temporary working directory that holds no .env file; the tokens are tried on the application
// started in memory by helpers.js. The values of the secrets never reach the output of a test.

import test, { before, after } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import jwt from "jsonwebtoken"
import { seedUser, startApp } from "./helpers.js"

const startJs = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "start.js")
const invalid = { status: 401, body: { error: "Token invalide ou expiré" } }

let dir // temporary root of the launched processes
let app

before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-jwt-secret-"))
    app = await startApp()
})

after(async () => {
    if (app) await app.stop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
})

// Starts start.js with plain node, without .env, and resolves once the process has exited. A
// server that says it listens is stopped at once: the test then reports that it started.
const launch = (name, env) => {
    const cwd = path.join(dir, name)
    fs.mkdirSync(cwd)
    const adminDbPath = path.join(dir, `${name}-accounts.db`)
    const child = spawn(process.execPath, [startJs], {
        cwd,
        env: { PATH: process.env.PATH, HOME: process.env.HOME, PORT: "0", ADMIN_DB_PATH: adminDbPath, ...env },
        stdio: ["ignore", "pipe", "pipe"]
    })
    const run = { cwd, adminDbPath, stdout: "", stderr: "" }
    return new Promise((resolve) => {
        const bound = setTimeout(() => child.kill("SIGKILL"), 10000)
        child.stdout.on("data", (chunk) => {
            run.stdout += chunk
            if (/Listening on port/.test(run.stdout)) child.kill("SIGTERM")
        })
        child.stderr.on("data", (chunk) => { run.stderr += chunk })
        child.once("close", (code, signal) => {
            clearTimeout(bound)
            resolve({ ...run, code, signal })
        })
    })
}

const assertRefused = (run) => {
    assert.doesNotMatch(run.stdout, /Listening on port/, "the server started")
    assert.equal(run.code, 1)
    assert.match(run.stderr, /JWT_SECRET/)
    // The refusal comes before the accounts database is opened: nothing is created.
    assert.equal(fs.existsSync(run.adminDbPath), false, "the accounts database was created")
    assert.deepEqual(fs.readdirSync(run.cwd), [])
}

const answer = async (response) => ({ status: response.status, body: await response.json() })

const bearer = (token) => ({ Authorization: `Bearer ${token}` })

const sign = (claims, algorithm) => jwt.sign(claims, app.jwtSecret, { algorithm, expiresIn: "1h" })

test("refuses to start without JWT_SECRET", async () => {
    assertRefused(await launch("without-secret", {}))
})

test("refuses to start with a JWT_SECRET shorter than 32 characters", async () => {
    const short = crypto.randomBytes(16).toString("hex").slice(0, 31)
    const run = await launch("short-secret", { JWT_SECRET: short })
    assertRefused(run)
    assert.equal((run.stdout + run.stderr).includes(short), false, "the value of JWT_SECRET appears in the output")
})

test("GET /api/auth/me answers 401 for a token signed with HS512", async () => {
    const user = await seedUser(app)
    const claims = { id: user.id, username: user.username, role: user.role }

    const pinned = await app.request("/api/auth/me", { headers: bearer(sign(claims, "HS256")) })
    const other = await app.request("/api/auth/me", { headers: bearer(sign(claims, "HS512")) })

    assert.equal(pinned.status, 200)
    assert.deepEqual(await answer(other), invalid)
})

test("GET /api/db/download answers 401 for a token signed with HS512", async () => {
    // requireAuth guards the route: past the guard, the handler answers 400 because no path is given.
    const admin = await seedUser(app, { role: "admin" })
    const claims = { id: admin.id, username: admin.username, role: admin.role }

    const pinned = await app.request("/api/db/download", { headers: bearer(sign(claims, "HS256")) })
    const other = await app.request("/api/db/download", { headers: bearer(sign(claims, "HS512")) })

    assert.equal(pinned.status, 400)
    assert.deepEqual(await answer(other), invalid)
})
