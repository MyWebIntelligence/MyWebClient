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
import { authed, connectFreshDb, createEngineDb, eventually, openDb, seedUser, startApp } from "./helpers.js"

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

// The bound counts code points, as the API does (len() in Python), and a value of blanks alone
// is no secret. The refusal names the variable and the rule, never the value.
const assertRuleNamed = (run) => assert.match(run.stderr, /JWT_SECRET.*32/)

test("refuses to start with a JWT_SECRET of 32 spaces", async () => {
    const run = await launch("blank-secret", { JWT_SECRET: " ".repeat(32) })
    assertRefused(run)
    assertRuleNamed(run)
})

test("refuses to start with a JWT_SECRET of 32 tabulations", async () => {
    // A blank other than the space is no secret either.
    const run = await launch("tab-secret", { JWT_SECRET: "\t".repeat(32) })
    assertRefused(run)
    assertRuleNamed(run)
})

test("refuses to start with a JWT_SECRET of 16 characters outside the basic plane, 32 UTF-16 code units", async () => {
    const astral = "\u{1F511}".repeat(16)
    assert.equal(astral.length, 32)
    const run = await launch("astral-secret", { JWT_SECRET: astral })
    assertRefused(run)
    assertRuleNamed(run)
    assert.equal((run.stdout + run.stderr).includes("\u{1F511}"), false, "the value of JWT_SECRET appears in the output")
})

test("starts with a JWT_SECRET of 32 accented letters", async () => {
    const run = await launch("accented-secret", { JWT_SECRET: "é".repeat(32) })
    assert.match(run.stdout, /Listening on port/, run.stderr)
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

// A token of the admin role that this server did not issue: HS256, well formed and not expired,
// but signed with a key drawn at random for the call. Only the check of the signature refuses it.
const foreign = () => jwt.sign(
    { id: 1, username: "admin", role: "admin" },
    crypto.randomBytes(32).toString("hex"),
    { algorithm: "HS256", expiresIn: "1h" }
)

test("GET /api/lands answers 401 for an HS256 token signed with another key", async () => {
    const file = await connectFreshDb(app)
    const headers = { ...bearer(foreign()), "X-MWI-Database": path.basename(file) }

    assert.deepEqual(await answer(await app.request("/api/lands", { headers })), invalid)
})

test("GET /api/auth/me answers 401 for an HS256 token signed with another key", async () => {
    assert.deepEqual(await answer(await app.request("/api/auth/me", { headers: bearer(foreign()) })), invalid)
})

test("POST /api/deleteExpression answers 401 for an HS256 token signed with another key and deletes nothing", async () => {
    const file = await connectFreshDb(app)
    const headers = { ...bearer(foreign()), "X-MWI-Database": path.basename(file) }

    const response = await app.request("/api/deleteExpression", { method: "POST", json: { id: [1, 2] }, headers })

    assert.deepEqual(await answer(response), invalid)
    const db = await openDb(file)
    try {
        assert.deepEqual((await db.all("SELECT id FROM expression ORDER BY id")).map(row => row.id), [1, 2, 3, 4, 5, 6])
    } finally {
        await db.close()
    }
})

test("POST /api/db/upload answers 401 for an HS256 token signed with another key and writes no file", async () => {
    const before = fs.readdirSync(app.dataRoot).sort()
    const form = new FormData()
    form.append("dbFile", new Blob([fs.readFileSync(await createEngineDb())]), "foreign-token.db")

    const response = await app.request("/api/db/upload", { method: "POST", headers: bearer(foreign()), body: form })

    assert.deepEqual(await answer(response), invalid)
    assert.deepEqual(fs.readdirSync(app.dataRoot).sort(), before)
})

// Tokens this server did sign, HS256 and not expired, whose role is neither admin nor user, or
// that carry no role at all: the guard of the admin role refuses them as it refuses a user.
const roleRefused = { status: 403, body: { error: "Accès réservé au rôle admin" } }
const otherRoles = { "the guest role": { role: "guest" }, "no role": {} }
const signedWith = (claims) => sign({ id: 1, username: "admin", ...claims }, "HS256")

const expressionIds = async (file) => {
    const db = await openDb(file)
    try {
        return (await db.all("SELECT id FROM expression ORDER BY id")).map(row => row.id)
    } finally {
        await db.close()
    }
}

for (const [label, claims] of Object.entries(otherRoles)) {
    test(`POST /api/deleteExpression answers 403 for a token of this server with ${label}, and deletes nothing`, async () => {
        const file = await connectFreshDb(app)
        const database = { "X-MWI-Database": path.basename(file) }

        const response = await app.request("/api/deleteExpression", { method: "POST", json: { id: [1, 2] }, headers: { ...bearer(signedWith(claims)), ...database } })

        assert.deepEqual(await answer(response), roleRefused)
        // A deletion of the admin role, asked once the refusal is answered. It answers after the
        // COMMIT of its transaction, on a connection of its own: it runs after a write transaction
        // the refused request would have opened first, which holds the write lock, but nothing
        // orders it after one opened later.
        const barrier = await app.request("/api/deleteExpression", { method: "POST", json: { id: 6 }, headers: { ...(await authed(app)), ...database } })
        assert.equal(barrier.status, 200)
        await eventually(async () => assert.equal((await expressionIds(file)).includes(6), false))
        assert.deepEqual(await expressionIds(file), [1, 2, 3, 4, 5])
    })

    test(`POST /api/db/upload answers 403 for a token of this server with ${label}, and writes no file`, async () => {
        const before = fs.readdirSync(app.dataRoot).sort()
        const form = new FormData()
        form.append("dbFile", new Blob([fs.readFileSync(await createEngineDb())]), "other-role.db")

        const response = await app.request("/api/db/upload", { method: "POST", headers: bearer(signedWith(claims)), body: form })

        assert.deepEqual(await answer(response), roleRefused)
        assert.deepEqual(fs.readdirSync(app.dataRoot).sort(), before)
    })
}
