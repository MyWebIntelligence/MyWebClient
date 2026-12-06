// File: server/test/db-transfer.test.js
// Characterizes the two database transfer routes as they answer today, defects included:
// the upload of a database into DATA_ROOT and the download of a file by its path.
// They are the only routes behind the token guard. Every file sent or fetched is a disposable
// SQLite database, a copy of the seeded engine database created under os.tmpdir().

import test, { before, after } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { createEngineDb, login, openDb, seedUser, startApp } from "./helpers.js"

let app
let token

before(async () => {
    app = await startApp()
    token = await login(app, await seedUser(app))
})

after(() => app.stop())

const bearer = () => ({ Authorization: `Bearer ${token}` })

// Lengths first: under Node 26 a deepEqual of two large buffers of different lengths runs long
// enough for the runner to kill the file, and no named test fails.
const assertSameBytes = (actual, expected) => {
    assert.equal(actual.length, expected.length)
    assert.equal(actual.equals(expected), true, "same length, different bytes")
}

// Bytes of a fresh disposable database; a land name makes two of them differ.
const databaseBytes = async (landName) => {
    const file = await createEngineDb()
    if (landName) {
        const db = await openDb(file)
        await db.run("UPDATE land SET name = ? WHERE id = 1", [landName])
        await db.close()
    }
    return fs.readFileSync(file)
}

// Puts a disposable database at the given path and returns its bytes.
const placeDatabase = async (file) => {
    fs.copyFileSync(await createEngineDb(), file)
    return fs.readFileSync(file)
}

const upload = (name, bytes, headers = bearer()) => {
    const form = new FormData()
    form.append("dbFile", new Blob([bytes]), name)
    return app.request("/api/db/upload", { method: "POST", headers, body: form })
}

const download = (file, headers = bearer()) =>
    app.request(`/api/db/download?path=${encodeURIComponent(file)}`, { headers })

// Status and body of an answer; the body is parsed when the server says it is JSON.
const answer = async (response) => {
    const json = (response.headers.get("content-type") ?? "").startsWith("application/json")
    return { status: response.status, body: json ? await response.json() : await response.text() }
}

const stored = () => fs.readdirSync(app.dataRoot).sort()

test("POST /api/db/upload answers 401 without a token", async () => {
    const before = stored()

    const response = await upload("no-token.db", await databaseBytes(), {})

    assert.deepEqual(await answer(response), { status: 401, body: { error: "Non authentifié" } })
    assert.deepEqual(stored(), before)
})

test("POST /api/db/upload answers 400 without a file", async () => {
    const before = stored()
    const form = new FormData()
    form.append("comment", "no file in this form")

    const response = await app.request("/api/db/upload", { method: "POST", headers: bearer(), body: form })

    assert.deepEqual(await answer(response), { status: 400, body: { error: "Aucun fichier fourni" } })
    assert.deepEqual(stored(), before)
})

test("POST /api/db/upload stores a .db file under DATA_ROOT and returns its absolute path (defect CLI-024)", async () => {
    const bytes = await databaseBytes()
    const target = path.join(app.dataRoot, "stored.db")

    const response = await upload("stored.db", bytes)

    assert.equal(path.isAbsolute(target), true)
    assert.deepEqual(await answer(response), {
        status: 200,
        body: { success: true, path: target, filename: "stored.db", size: bytes.length }
    })
    assertSameBytes(fs.readFileSync(target), bytes)
})

test("POST /api/db/upload adds a timestamp suffix when the name is taken", async () => {
    const first = await databaseBytes("first upload")
    const second = await databaseBytes("second upload")
    assert.notDeepEqual(first, second)
    assert.equal((await upload("taken.db", first)).status, 200)

    const sentAt = Date.now()
    const response = await upload("taken.db", second)
    const { status, body } = await answer(response)
    const answeredAt = Date.now()

    assert.equal(status, 200)
    const suffix = /^taken_(\d+)\.db$/.exec(body.filename)
    assert.notEqual(suffix, null, body.filename)
    assert.equal(Number(suffix[1]) >= sentAt && Number(suffix[1]) <= answeredAt, true, body.filename)
    assert.deepEqual(body, {
        success: true,
        path: path.join(app.dataRoot, body.filename),
        filename: body.filename,
        size: second.length
    })
    assertSameBytes(fs.readFileSync(path.join(app.dataRoot, "taken.db")), first)
    assertSameBytes(fs.readFileSync(body.path), second)
})

test("POST /api/db/upload answers 500 for another extension", async () => {
    const before = stored()

    const response = await upload("renamed.txt", await databaseBytes())

    // The refusal of the file filter reaches the default error page, not the JSON shape of the other answers.
    assert.equal(response.status, 500)
    assert.match(response.headers.get("content-type"), /^text\/html/)
    assert.match(await response.text(), /Seuls les fichiers \.db et \.sqlite sont autorisés/)
    assert.deepEqual(stored(), before)
})

test("GET /api/db/download answers 401 without a valid token", async () => {
    const file = path.join(app.dataRoot, "guarded.db")
    await placeDatabase(file)

    const withoutToken = await download(file, {})
    const withMalformedToken = await download(file, { Authorization: "Bearer not-a-token" })

    assert.deepEqual(await answer(withoutToken), { status: 401, body: { error: "Non authentifié" } })
    assert.deepEqual(await answer(withMalformedToken), { status: 401, body: { error: "Token invalide ou expiré" } })
})

test("GET /api/db/download answers 400 without a path", async () => {
    const response = await app.request("/api/db/download", { headers: bearer() })

    assert.deepEqual(await answer(response), { status: 400, body: { error: "Aucun chemin spécifié" } })
})

test("GET /api/db/download answers 403 outside DATA_ROOT", async () => {
    // The accounts database exists, next to DATA_ROOT: the refusal is not a missing file.
    assert.equal(fs.existsSync(app.adminDbPath), true)

    const direct = await download(app.adminDbPath)
    const climbing = await download(`${app.dataRoot}${path.sep}..${path.sep}${path.basename(app.adminDbPath)}`)

    assert.deepEqual(await answer(direct), { status: 403, body: { error: "Accès interdit" } })
    assert.deepEqual(await answer(climbing), { status: 403, body: { error: "Accès interdit" } })
})

test("GET /api/db/download serves a sibling directory that shares the DATA_ROOT prefix (defect CLI-024)", async () => {
    const sibling = `${app.dataRoot}-sibling`
    fs.mkdirSync(sibling)
    const file = path.join(sibling, "outside.db")
    const bytes = await placeDatabase(file)
    assert.equal(path.relative(app.dataRoot, file).startsWith(".."), true)

    const response = await download(file)

    assert.equal(response.status, 200)
    assertSameBytes(Buffer.from(await response.arrayBuffer()), bytes)
})

test("GET /api/db/download answers 404 for a missing file", async () => {
    const response = await download(path.join(app.dataRoot, "missing.db"))

    assert.deepEqual(await answer(response), { status: 404, body: { error: "Fichier introuvable" } })
})

test("GET /api/db/download streams the file under a dated name", async () => {
    const file = path.join(app.dataRoot, "corpus.db")
    const bytes = await placeDatabase(file)

    const sentAt = Date.now()
    const response = await download(file)
    const received = Buffer.from(await response.arrayBuffer())
    const answeredAt = Date.now()

    assert.equal(response.status, 200)
    assert.equal(response.headers.get("content-type"), "application/octet-stream")
    const name = /^attachment; filename="corpus_(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})\.db"$/
        .exec(response.headers.get("content-disposition"))
    assert.notEqual(name, null, response.headers.get("content-disposition"))
    const stamp = Date.parse(`${name[1]}T${name[2]}:${name[3]}:${name[4]}Z`)
    assert.equal(stamp >= sentAt - 1000 && stamp <= answeredAt, true, name[0])
    assertSameBytes(received, bytes)
})
