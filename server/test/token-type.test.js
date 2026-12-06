// File: server/test/token-type.test.js
// A token is accepted only as an access token. The API signs its access and refresh tokens with the
// same secret and marks them with a `typ` claim; it takes a token without that claim for an access
// token, as are the tokens this server issues. The tokens of this file are signed with the secret
// of the harness, as the server or the API would sign them.

import test, { before, after } from "node:test"
import assert from "node:assert/strict"
import jwt from "jsonwebtoken"
import { authed, connectFreshDb, openDb, seedUser, startApp } from "./helpers.js"

const invalid = { status: 401, body: { error: "Token invalide ou expiré" } }

let app

before(async () => {
    app = await startApp()
})

after(async () => {
    if (app) await app.stop()
})

const answer = async (response) => ({ status: response.status, body: await response.json() })

// A token for the account, with the given claims besides its own, signed as the server signs.
const tokenFor = (user, claims = {}) => jwt.sign(
    { id: user.id, username: user.username, role: user.role, ...claims },
    app.jwtSecret,
    { algorithm: "HS256", expiresIn: "1h" }
)

const me = (token) => app.request("/api/auth/me", { headers: { Authorization: `Bearer ${token}` } })

test("GET /api/auth/me answers 401 for a token whose typ is refresh", async () => {
    const user = await seedUser(app)
    assert.deepEqual(await answer(await me(tokenFor(user, { typ: "refresh" }))), invalid)
})

test("GET /api/lands answers 401 for a token whose typ is refresh", async () => {
    await connectFreshDb(app)
    // The database of the request is the one connectFreshDb() connected; only the token changes.
    const { "X-MWI-Database": database } = await authed(app)
    const user = await seedUser(app, { role: "admin" })
    const response = await app.request("/api/lands", {
        headers: { Authorization: `Bearer ${tokenFor(user, { typ: "refresh" })}`, "X-MWI-Database": database }
    })
    assert.deepEqual(await answer(response), invalid)
})

test("GET /api/auth/me answers 401 for a token whose typ is present and is not access", async () => {
    const user = await seedUser(app)
    for (const typ of ["id", "Access", "", null]) {
        assert.deepEqual(await answer(await me(tokenFor(user, { typ }))), invalid, JSON.stringify(typ))
    }
})

test("GET /api/auth/me answers 200 for a token whose typ is access", async () => {
    const user = await seedUser(app)
    assert.deepEqual(await answer(await me(tokenFor(user, { typ: "access" }))), {
        status: 200,
        body: { id: user.id, username: user.username, role: "user", last_session: null }
    })
})

test("GET /api/auth/me answers 404 for an account deleted after the token was issued", async () => {
    const user = await seedUser(app)
    const token = tokenFor(user)
    const accounts = await openDb(app.adminDbPath)
    try {
        await accounts.run("DELETE FROM users WHERE id = ?", [user.id])
    } finally {
        await accounts.close()
    }
    // The token is still valid: the route reads the account again and does not find it.
    assert.deepEqual(await answer(await me(token)), { status: 404, body: { error: "Utilisateur non trouvé" } })
})
