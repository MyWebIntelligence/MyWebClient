// File: server/test/db-transfer.test.js
// Tests of the two database transfer routes, reserved to a token of the admin role: the upload
// of a database into DATA_ROOT and the download of a snapshot of a database by its path. The
// error middleware that closes the application is tested here too, through these routes.
// A test that still freezes a defect names its finding. Every file sent or fetched is disposable:
// most are copies of the seeded engine database, all are created under os.tmpdir().

import test, { before, after } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import path from "node:path"
import util from "node:util"
import sqlite from "sqlite3"
import { authed, createEngineDb, eventually, login, openDb, seedUser, startApp } from "./helpers.js"

let app
let token // of an admin account

const roleRefused = { status: 403, body: { error: "Accès réservé au rôle admin" } }
// Refusals of the designation of a database to download, the words of POST /api/connect: a path
// that is not directly under DATA_ROOT, and a name without the extension of a database.
const outsideRoot = { status: 403, body: { error: "Base hors du dossier de données" } }
const otherExtension = { status: 400, body: { error: "Seuls les fichiers .db et .sqlite se connectent" } }

before(async () => {
    // In production, as in the image: the search for a static file of the path comes before every
    // route, and the page of the interface is sent from client/build, the waits that two tests
    // below hold. Outside production nothing comes between a request and its route.
    app = await startApp({ production: true })
    token = await login(app, await seedUser(app, { role: "admin" }))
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

let large // promise of the large database, built once

// A database too large for the buffers between the server and its client: the server is still
// sending it when the client leaves.
const largeDatabase = () => {
    large ??= (async () => {
        const file = path.join(app.dataRoot, "large.db")
        await placeDatabase(file)
        const db = await openDb(file)
        await db.run("CREATE TABLE filler (bytes BLOB)")
        await db.run("INSERT INTO filler (bytes) VALUES (zeroblob(?))", [32 * 1024 * 1024])
        await db.close()
        return file
    })()
    return large
}

// A copy of the large database for one test: its copy lasts as long, and its name tells its
// downloads from the others in the log of the server.
const ownLargeDatabase = async (t, name) => {
    const file = path.join(app.dataRoot, name)
    fs.copyFileSync(await largeDatabase(), file)
    t.after(() => fs.rmSync(file))
    return file
}

// A database of the test's own making: openDb() wants a file, and SQLite takes an empty one for
// an empty database.
const createDb = async (file, statements) => {
    fs.writeFileSync(file, "")
    const db = await openDb(file)
    for (const sql of statements) await db.run(sql)
    await db.close()
    return file
}

// Bytes of a forged file of ten pages of 512 bytes: the schema page and the one leaf of an honest
// table, with eight interior pages in between that each point seventy-one times to the next.
// SQLite reads its first rows; a scan of the table would return 40 x 71^8 of them.
const loopingDatabase = async () => {
    const pageSize = 512
    const honest = await createDb(path.join(app.root, "two-pages.db"), [
        `PRAGMA page_size = ${pageSize}`,
        "CREATE TABLE t (a)",
        `INSERT INTO t (a) VALUES ${Array.from({ length: 40 }, (_, i) => `(${i + 1})`).join(", ")}`
    ])
    const base = fs.readFileSync(honest)
    assert.equal(base.length, 2 * pageSize)
    assert.equal(base[pageSize], 0x0d, "the second page is not a table leaf")
    const cells = 70 // per interior page, next to its right-most pointer
    const interior = (child) => {
        const page = Buffer.alloc(pageSize)
        page[0] = 0x05 // interior page of a table tree
        page.writeUInt16BE(cells, 3)
        const content = pageSize - cells * 5
        page.writeUInt16BE(content, 5)
        page.writeUInt32BE(child, 8)
        for (let i = 0; i < cells; i++) {
            const at = content + i * 5
            page.writeUInt32BE(child, at)
            page[at + 4] = 0x01
            page.writeUInt16BE(at, 12 + i * 2)
        }
        return page
    }
    const pages = [Buffer.from(base.subarray(0, pageSize))]
    for (let child = 3; child <= 10; child++) pages.push(interior(child)) // pages 2 to 9
    pages.push(Buffer.from(base.subarray(pageSize))) // page 10: the leaf
    pages[0].writeUInt32BE(pages.length, 28) // size of the database, in pages
    return Buffer.concat(pages)
}

// Everything a database holds: its schema, the rows of each table, and what SQLite thinks of it.
const contentOf = async (file) => {
    const db = await openDb(file)
    try {
        const schema = await db.all("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name")
        const rows = {}
        for (const { name } of schema.filter(entry => entry.type === "table")) {
            rows[name] = await db.all(`SELECT * FROM "${name}"`)
        }
        return { schema, rows, integrity: await db.all("PRAGMA integrity_check") }
    } finally {
        await db.close()
    }
}

const upload = (name, bytes, headers = bearer()) => {
    const form = new FormData()
    form.append("dbFile", new Blob([bytes]), name)
    return app.request("/api/db/upload", { method: "POST", headers, body: form })
}

// A multipart body written by hand, for what FormData cannot send: a chosen Content-Disposition
// parameter, a form that stops short.
const multipart = (parts, { closed = true } = {}) => {
    const boundary = "----transfer-test-boundary"
    const chunks = parts.flatMap(({ field = "dbFile", disposition, bytes }) => [
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${field}"; ${disposition}\r\n`
            + "Content-Type: application/octet-stream\r\n\r\n"),
        bytes,
        Buffer.from("\r\n")
    ])
    if (closed) chunks.push(Buffer.from(`--${boundary}--\r\n`))
    else chunks.pop()
    return { type: `multipart/form-data; boundary=${boundary}`, body: Buffer.concat(chunks) }
}

const rawUpload = (parts, options) => {
    const { type, body } = multipart(parts, options)
    return app.request("/api/db/upload", { method: "POST", headers: { ...bearer(), "Content-Type": type }, body })
}

// Opens an upload and sends its first `sent` bytes only, as a client that is still sending.
// `request.end(rest)` completes it, `request.destroy()` drops the connection.
const startUpload = (name, bytes, sent) => {
    const { type, body } = multipart([{ disposition: `filename="${name}"`, bytes }])
    const request = http.request(`${app.url}/api/db/upload`, {
        method: "POST",
        headers: { ...bearer(), "Content-Type": type, "Content-Length": body.length }
    })
    const answered = new Promise((resolve, reject) => {
        request.on("error", reject)
        request.on("response", (response) => {
            const chunks = []
            response.on("data", chunk => chunks.push(chunk))
            response.on("end", () => resolve({
                status: response.statusCode,
                body: JSON.parse(Buffer.concat(chunks).toString("utf8"))
            }))
        })
    })
    answered.catch(() => {}) // a dropped upload gets no answer: its test looks at DATA_ROOT
    request.write(body.subarray(0, sent))
    return { request, rest: body.subarray(sent), answered }
}

const downloadRoute = (file) => `/api/db/download?path=${encodeURIComponent(file)}`

const download = (file, headers = bearer()) => app.request(downloadRoute(file), { headers })

// Starts a download, reads its first bytes, then leaves as a closed browser tab would.
const abandonDownload = async (file) => {
    const controller = new AbortController()
    const response = await app.request(downloadRoute(file), { headers: bearer(), signal: controller.signal })
    assert.equal(response.status, 200)
    const reader = response.body.getReader()
    assert.equal((await reader.read()).done, false)
    controller.abort()
    await assert.rejects(reader.read(), { name: "AbortError" })
}

// Writes the body of a download next to DATA_ROOT and returns the path of the copy.
const saveBody = async (response, name) => {
    const copy = path.join(app.root, name)
    fs.writeFileSync(copy, Buffer.from(await response.arrayBuffer()))
    return copy
}

// Status and body of an answer; the body is parsed when the server says it is JSON.
const answer = async (response) => {
    const json = (response.headers.get("content-type") ?? "").startsWith("application/json")
    return { status: response.status, body: json ? await response.json() : await response.text() }
}

const stored = () => fs.readdirSync(app.dataRoot).sort()

const snapshotsDir = () => path.join(app.dataRoot, ".snapshots")

const snapshots = () => fs.readdirSync(snapshotsDir())

// Descriptors this process holds on regular files. Sockets are left out: the client of the tests
// lives in this process, and its pool keeps idle connections open for a few seconds.
const openFiles = () => fs.readdirSync("/dev/fd").filter((name) => {
    try {
        return fs.fstatSync(Number(name)).isFile()
    } catch {
        return false // the descriptor of the listing itself, closed by now
    }
}).length

const withoutDevFd = process.platform === "win32" ? "no /dev/fd to count the open descriptors" : false

// Bounds the wait for something the server is expected to do: the test fails, it does not hang.
const within = async (promise, label, ms = 5000) => {
    let timer
    const late = new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label}: nothing after ${ms} ms`)), ms)
    })
    try {
        return await Promise.race([promise, late])
    } finally {
        clearTimeout(timer)
    }
}

// Makes the server wait at a call to the file system, the first one `matches` accepts, until
// release(): the test decides what happens meanwhile. `reached` resolves when the server is there.
const holdCall = (t, object, method, matches = () => true) => {
    const original = object[method]
    let reach
    let release
    let held = false
    const reached = new Promise((resolve) => { reach = resolve })
    const released = new Promise((resolve) => { release = resolve })
    const mocked = t.mock.method(object, method, (...args) => {
        if (held || !matches(...args)) return original(...args)
        held = true
        reach()
        return released.then(() => original(...args))
    })
    return {
        reached,
        release: () => {
            mocked.mock.restore()
            release()
        }
    }
}

// Asks for `count` downloads, one after the other, with a bare client that never reads the body.
// A file too large for the buffers in between keeps the server sending, hence the place taken,
// until release(), which resolves once the server has closed the snapshot of each download it
// served: by then it has given their places back. Always released in a `finally`.
const holdDownloads = async (file, count) => {
    const requests = []
    const responses = []
    try {
        for (let i = 0; i < count; i++) {
            const request = http.get(app.url + downloadRoute(file), { headers: bearer(), agent: false })
            requests.push(request)
            responses.push(await within(new Promise((resolve, reject) => {
                request.on("error", reject)
                request.on("response", resolve)
            }), "the answer to a download held open"))
        }
    } catch (err) {
        requests.forEach(request => request.destroy())
        throw err
    }
    const statuses = responses.map(response => response.statusCode)
    const filesWhileHeld = openFiles()
    const served = statuses.filter(status => status === 200).length
    // Resolves once the server has closed the snapshots, whoever ended the downloads.
    const closed = (options) => eventually(() => {
        const now = openFiles()
        assert.equal(now <= filesWhileHeld - served, true, `${now} files open, ${filesWhileHeld} while ${served} downloads were held`)
    }, options)
    const release = () => {
        requests.forEach(request => request.destroy())
        return closed()
    }
    return { statuses, responses, closed, release }
}

// Both places of the download are free, and there are two of them only: two downloads held open
// are served, a third one is refused. A place is given back a moment after its client has left.
const assertTwoPlaces = async (label) => {
    const file = await largeDatabase()
    await eventually(async () => {
        const held = await holdDownloads(file, 2)
        try {
            assert.deepEqual(held.statuses, [200, 200], label)
            const third = await download(file)
            await third.arrayBuffer()
            assert.equal(third.status, 503, label)
        } finally {
            await held.release()
        }
    })
}

// One GET request as a client writes it on a bare connection; a body needs its Content-Length.
const requestText = (route, headers = {}, body = "") => [
    `GET ${route} HTTP/1.1`,
    `Host: ${new URL(app.url).host}`,
    ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
    "",
    body
].join("\r\n")

// Writes its requests in one block on a bare connection, as a client that does not wait for an
// answer before it asks again, and reads nothing. Resolves with the connection once the block is
// written: destroy() is the client leaving.
const writeAtOnce = (...requests) => within(new Promise((resolve, reject) => {
    const { hostname, port } = new URL(app.url)
    const socket = net.connect(Number(port), hostname)
    socket.on("error", reject) // has no effect once the block is written: a reset is not a failure
    socket.once("connect", () => socket.write(requests.join(""), () => resolve(socket)))
}), "a connection that takes requests written in one block")

// Moves DATA_ROOT away for one test; `occupy` puts a plain file where the directory was.
const withoutDataRoot = (t, { occupy = false } = {}) => {
    const parked = `${app.dataRoot}.parked`
    fs.renameSync(app.dataRoot, parked)
    if (occupy) fs.writeFileSync(app.dataRoot, "a file where the directory should be\n")
    t.after(() => {
        fs.rmSync(app.dataRoot, { recursive: true, force: true })
        fs.renameSync(parked, app.dataRoot)
    })
}

// The limit is read when an upload comes in: a test sets it for its own uploads only.
const withUploadLimit = (t) => {
    t.after(() => { delete process.env.MAX_UPLOAD_SIZE_MB })
    return (value) => { process.env.MAX_UPLOAD_SIZE_MB = value }
}

test("POST /api/db/upload answers 401 without a token", async () => {
    const before = stored()

    const response = await upload("no-token.db", await databaseBytes(), {})

    assert.deepEqual(await answer(response), { status: 401, body: { error: "Non authentifié" } })
    assert.deepEqual(stored(), before)
})

// Sends one upload on a connection of its own. Resolves with its answer once the answer has ended
// and the whole body has been written, or the connection has closed: by then the server holds all
// of the form it will ever get. An error once the answer has come is the server leaving early.
const sendWholeUpload = (name, bytes, headers) => new Promise((resolve, reject) => {
    const { type, body } = multipart([{ disposition: `filename="${name}"`, bytes }])
    const agent = new http.Agent({ keepAlive: true })
    const request = http.request(`${app.url}/api/db/upload`, {
        method: "POST",
        agent,
        headers: { ...headers, "Content-Type": type, "Content-Length": body.length }
    })
    let answered
    let sent = false
    const settle = () => {
        if (!answered || !sent) return
        agent.destroy()
        resolve(answered)
    }
    request.on("finish", () => { sent = true; settle() })
    request.on("close", () => { sent = true; settle() })
    request.on("error", (err) => { if (!answered) reject(err) })
    request.on("response", (response) => {
        const chunks = []
        response.on("data", chunk => chunks.push(chunk))
        response.on("end", () => {
            answered = { status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) }
            settle()
        })
    })
    request.end(body)
})

test("POST /api/db/upload answers 403 for a user token and writes no file", async () => {
    const before = stored()
    const bytes = await databaseBytes()

    const refused = await sendWholeUpload("user-token.db", bytes, await authed(app, "user"))
    assert.deepEqual(refused, roleRefused)

    // An upload of the admin role, sent once the server holds the whole refused form: once it is
    // answered, the directory shows whatever the refused upload could have left.
    const barrier = await upload("after-refusal.db", bytes)
    assert.equal(barrier.status, 200)
    assert.deepEqual(stored(), [...before, "after-refusal.db"].sort())
})

test("POST /api/db/upload answers 400 without a file", async () => {
    const before = stored()
    const form = new FormData()
    form.append("comment", "no file in this form")

    const response = await app.request("/api/db/upload", { method: "POST", headers: bearer(), body: form })

    assert.deepEqual(await answer(response), { status: 400, body: { error: "Aucun fichier fourni" } })
    assert.deepEqual(stored(), before)
})

test("POST /api/db/upload stores the file and answers its name only", async () => {
    const bytes = await databaseBytes()

    const response = await upload("stored.db", bytes)
    const text = await response.text()

    // The name designates the database afterwards: the body says nothing of where the server
    // keeps it, under no key, neither DATA_ROOT as given nor as the system resolves it.
    assert.deepEqual({ status: response.status, body: JSON.parse(text) }, {
        status: 200,
        body: { success: true, filename: "stored.db", size: bytes.length }
    })
    for (const root of [app.dataRoot, fs.realpathSync(app.dataRoot)]) {
        assert.equal(text.includes(root), false, `${root} in ${text}`)
    }
    assertSameBytes(fs.readFileSync(path.join(app.dataRoot, "stored.db")), bytes)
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
        filename: body.filename,
        size: second.length
    })
    assertSameBytes(fs.readFileSync(path.join(app.dataRoot, "taken.db")), first)
    assertSameBytes(fs.readFileSync(path.join(app.dataRoot, body.filename)), second)
})

test("POST /api/db/upload gives a file each to two uploads of one name sent together", async () => {
    const first = await databaseBytes("one of the pair")
    const second = await databaseBytes("the other of the pair")

    const responses = await Promise.all([upload("pair.db", first), upload("pair.db", second)])
    const answers = await Promise.all(responses.map(answer))

    assert.deepEqual(answers.map(({ status }) => status), [200, 200])
    const names = answers.map(({ body }) => body.filename).sort()
    assert.equal(names[0], "pair.db")
    assert.match(names[1], /^pair_\d+\.db$/)
    // Each file holds one of the two uploads in full, and neither upload is lost.
    const files = names.map(name => fs.readFileSync(path.join(app.dataRoot, name)))
    assert.equal(files.some(file => file.equals(first)) && files.some(file => file.equals(second)), true)
})

test("POST /api/db/upload stores a file under a temporary name until the whole form has come", async () => {
    const before = stored()
    const added = () => stored().filter(name => !before.includes(name))
    const bytes = await databaseBytes()
    const sending = startUpload("staged.db", bytes, 100000)
    await eventually(() => assert.equal(added().length, 1))
    assert.match(added()[0], /^\.upload-[0-9a-f]+\.part$/)

    sending.request.end(sending.rest)

    assert.deepEqual(await sending.answered, {
        status: 200,
        body: { success: true, filename: "staged.db", size: bytes.length }
    })
    assert.deepEqual(added(), ["staged.db"])
    assertSameBytes(fs.readFileSync(path.join(app.dataRoot, "staged.db")), bytes)
})

test("POST /api/db/upload keeps nothing of an upload its client dropped", { skip: withoutDevFd }, async () => {
    const before = stored()
    const filesAtStart = openFiles()
    const sending = startUpload("dropped.db", Buffer.alloc(4 * 1024 * 1024, 0x44), 1024 * 1024)
    // The server has started to store what it received.
    await eventually(() => assert.notDeepEqual(stored(), before))

    sending.request.destroy()

    // Neither a truncated file under the name asked for, nor the partial one, nor its descriptor.
    await eventually(() => {
        assert.deepEqual(stored(), before)
        assert.equal(openFiles() <= filesAtStart, true, `${openFiles()} files open, ${filesAtStart} before the upload`)
    })
})

test("POST /api/db/upload answers 400 for another extension", async () => {
    const before = stored()

    const response = await upload("renamed.txt", await databaseBytes())

    assert.deepEqual(await answer(response), {
        status: 400,
        body: { error: "Seuls les fichiers .db sont autorisés" }
    })
    assert.deepEqual(stored(), before)
})

test("POST /api/db/upload answers 400 for a .sqlite file", async () => {
    // The upload takes .db only; the connection still takes a .sqlite database already in place.
    const before = stored()

    for (const name of ["engine.sqlite", "ENGINE.SQLite"]) {
        const response = await upload(name, await databaseBytes())

        assert.deepEqual(await answer(response), {
            status: 400,
            body: { error: "Seuls les fichiers .db sont autorisés" }
        }, name)
    }
    assert.deepEqual(stored(), before)
})

test("POST /api/db/upload answers 400 for a .sqlite3 file, which the connection refuses too", async () => {
    // The extension the upload takes is one the connection takes: a database sent always connects.
    const before = stored()

    const response = await upload("engine.sqlite3", await databaseBytes())

    assert.deepEqual(await answer(response), {
        status: 400,
        body: { error: "Seuls les fichiers .db sont autorisés" }
    })
    assert.deepEqual(stored(), before)
})

test("POST /api/db/upload answers 400 for a file name with a null byte and the server keeps answering", async () => {
    const before = stored()

    const response = await rawUpload([{ disposition: "filename*=UTF-8''nul%00.db", bytes: await databaseBytes() }])

    assert.deepEqual(await answer(response), { status: 400, body: { error: "Nom de fichier invalide" } })
    assert.deepEqual(stored(), before)
    // Under Node 20 the name used to reach createWriteStream, which threw outside any handler:
    // the process went down.
    const afterwards = await download(path.join(app.dataRoot, "missing.db"))
    assert.equal(afterwards.status, 404)
})

test("POST /api/db/upload answers 400 for a file name it does not accept", async () => {
    const bytes = await databaseBytes()
    const refused = {
        "a line feed": "filename*=UTF-8''nl%0Aline.db",
        "a carriage return and a line feed": "filename*=UTF-8''cr%0D%0Aline.db",
        "the last control character below the space": "filename*=UTF-8''unit%1Fseparator.db",
        "the delete character": "filename*=UTF-8''del%7Fete.db",
        "a double quote": "filename=\"q\\\"uote.db\"",
        "a leading dot": "filename=\".hidden.db\"",
        "nothing before the extension": "filename=\".db\"",
        "201 bytes": `filename="${"n".repeat(198)}.db"`,
        "201 bytes in 102 characters": `filename="${"é".repeat(99)}.db"`
    }
    const before = stored()

    for (const [label, disposition] of Object.entries(refused)) {
        const response = await rawUpload([{ disposition, bytes }])

        assert.deepEqual(await answer(response), { status: 400, body: { error: "Nom de fichier invalide" } }, label)
    }
    assert.deepEqual(stored(), before)
})

test("POST /api/db/upload answers 400 for a file name with a character nobody sees, or with nothing but spaces before its extension", async () => {
    const bytes = await databaseBytes()
    const refused = {
        "a next line control (U+0085)": "filename*=UTF-8''next%C2%85line.db",
        "a line separator (U+2028)": "filename*=UTF-8''line%E2%80%A8separator.db",
        "a paragraph separator (U+2029)": "filename*=UTF-8''paragraph%E2%80%A9separator.db",
        "a right-to-left override (U+202E)": "filename*=UTF-8''override%E2%80%AEbd.exe.db",
        "a zero-width space (U+200B)": "filename*=UTF-8''zero%E2%80%8Bwidth.db",
        "a zero-width space sent as a browser sends it": `filename="zero${String.fromCodePoint(0x200b)}width.db"`,
        "spaces before the extension": "filename=\"   .db\"",
        "no-break spaces before the extension": "filename*=UTF-8''%C2%A0%C2%A0.db"
    }
    const before = stored()

    for (const [label, disposition] of Object.entries(refused)) {
        const response = await rawUpload([{ disposition, bytes }])

        assert.equal(response.status, 400, label)
        assert.deepEqual(await answer(response), { status: 400, body: { error: "Nom de fichier invalide" } }, label)
    }
    assert.deepEqual(stored(), before)
})

test("POST /api/db/upload keeps the end of a file name that comes with a path", async () => {
    const bytes = await databaseBytes()
    // The form parser drops everything up to the last separator before the server sees the name.
    const sent = {
        "from-a-unix-path.db": "filename=\"some/folder/from-a-unix-path.db\"",
        "from-a-windows-path.db": "filename=\"C:\\\\folder\\\\from-a-windows-path.db\"",
        "from-an-encoded-path.db": "filename*=UTF-8''up%2Fto%2Ffrom-an-encoded-path.db"
    }

    for (const [name, disposition] of Object.entries(sent)) {
        const response = await rawUpload([{ disposition, bytes }])

        assert.deepEqual(await answer(response), {
            status: 200,
            body: { success: true, filename: name, size: bytes.length }
        })
    }
})

test("POST /api/db/upload stores a file under the name its client sent in UTF-8", async () => {
    const bytes = await databaseBytes()
    const longest = `${"é".repeat(98)}a.db` // 200 bytes: the longest name accepted
    const sent = [
        // What a browser sends: the bytes of the name, in UTF-8, between the quotes.
        ["œuvre-été.db", () => upload("œuvre-été.db", bytes)],
        [longest, () => upload(longest, bytes)],
        // The extended form, whose bytes are percent-encoded and whose charset is said.
        ["café.db", () => rawUpload([{ disposition: "filename*=UTF-8''caf%C3%A9.db", bytes }])]
    ]

    for (const [name, send] of sent) {
        const response = await send()

        assert.deepEqual(await answer(response), {
            status: 200,
            body: { success: true, filename: name, size: bytes.length }
        })
        assert.equal(stored().includes(name), true, name)
    }
})

test("POST /api/db/upload answers 400 for a file in an unexpected field and logs the stack of the error", async (t) => {
    const before = stored()
    const logged = t.mock.method(console, "error", () => {})
    const form = new FormData()
    form.append("file", new Blob([await databaseBytes()]), "field.db")

    const response = await app.request("/api/db/upload", { method: "POST", headers: bearer(), body: form })

    // The whole body is the message: neither a stack nor a path of the server comes with it.
    assert.deepEqual(await answer(response), { status: 400, body: { error: "Formulaire invalide" } })
    assert.deepEqual(stored(), before)
    // The log receives the stack as text, never the error: a parser may hang the body on its error.
    const received = logged.mock.calls.flatMap(call => call.arguments)
    assert.deepEqual(received.map(argument => typeof argument), ["string"])
    assert.match(received[0], /^MulterError: Unexpected field\n\s+at /)
})

test("POST /api/db/upload answers 400 for a form that stops before its closing boundary and keeps nothing of it", async () => {
    const before = stored()

    const response = await rawUpload([{ disposition: "filename=\"cut.db\"", bytes: await databaseBytes() }], { closed: false })

    assert.deepEqual(await answer(response), { status: 400, body: { error: "Formulaire invalide" } })
    // The server answers as soon as the form fails, then removes what it had written.
    await eventually(() => assert.deepEqual(stored(), before))
})

test("POST /api/db/upload answers 413 beyond MAX_UPLOAD_SIZE_MB and keeps nothing of the file", async (t) => {
    withUploadLimit(t)("1")
    const before = stored()
    const bytes = await databaseBytes()

    const beyond = await upload("beyond.db", Buffer.alloc(1024 * 1024 + 1, 0x4c))
    const within = await upload("within.db", bytes)

    assert.deepEqual(await answer(beyond), { status: 413, body: { error: "Fichier trop volumineux" } })
    assert.equal(within.status, 200)
    assert.deepEqual(stored().filter(name => !before.includes(name)), ["within.db"])
    assertSameBytes(fs.readFileSync(path.join(app.dataRoot, "within.db")), bytes)
})

test("POST /api/db/upload accepts a file of exactly MAX_UPLOAD_SIZE_MB and answers 413 for one byte more", async (t) => {
    withUploadLimit(t)("1")
    const before = stored()
    const megabyte = 1024 * 1024

    const atTheLimit = await upload("at-the-limit.db", Buffer.alloc(megabyte, 0x4c))
    const oneByteMore = await upload("one-byte-more.db", Buffer.alloc(megabyte + 1, 0x4c))

    assert.deepEqual(await answer(atTheLimit), {
        status: 200,
        body: { success: true, filename: "at-the-limit.db", size: megabyte }
    })
    assert.deepEqual(await answer(oneByteMore), { status: 413, body: { error: "Fichier trop volumineux" } })
    assert.deepEqual(stored().filter(name => !before.includes(name)), ["at-the-limit.db"])
    assert.equal(fs.statSync(path.join(app.dataRoot, "at-the-limit.db")).size, megabyte)
})

test("POST /api/db/upload keeps the default limit and logs a line when MAX_UPLOAD_SIZE_MB is not a positive integer", async (t) => {
    const setLimit = withUploadLimit(t)
    const logged = t.mock.method(console, "error", () => {})
    const reports = () => logged.mock.calls.filter(call => /MAX_UPLOAD_SIZE_MB/.test(String(call.arguments[0]))).length
    // Larger than one megabyte: "1e3" and "1.5" must not be read as a limit of 1.
    const bytes = Buffer.alloc(1024 * 1024 + 1, 0x4c)

    for (const [index, value] of ["abc", "0", "-5", "1.5", "1e3", "1 Mo"].entries()) {
        setLimit(value)
        const name = `default-limit-${index}.db`

        const response = await upload(name, bytes)

        // A value that is not a number used to make the server answer 200 and store an empty file.
        assert.deepEqual(await answer(response), {
            status: 200,
            body: { success: true, filename: name, size: bytes.length }
        }, value)
        assert.equal(fs.statSync(path.join(app.dataRoot, name)).size, bytes.length, value)
        assert.equal(reports(), index + 1, value)
    }
})

test("POST /api/db/upload creates DATA_ROOT when it is missing", async (t) => {
    withoutDataRoot(t)
    const bytes = await databaseBytes()

    const response = await upload("first.db", bytes)

    assert.deepEqual(await answer(response), {
        status: 200,
        body: { success: true, filename: "first.db", size: bytes.length }
    })
    assertSameBytes(fs.readFileSync(path.join(app.dataRoot, "first.db")), bytes)
})

test("POST /api/db/upload answers 500, without a path, when DATA_ROOT cannot be created", async (t) => {
    withoutDataRoot(t, { occupy: true })

    const response = await upload("nowhere.db", await databaseBytes())

    assert.deepEqual(await answer(response), { status: 500, body: { error: "Dossier de données indisponible" } })
})

test("POST /api/db/upload answers 500 in JSON and keeps nothing of a file that cannot take its name", async (t) => {
    const before = stored()
    const bytes = await databaseBytes()
    const logged = t.mock.method(console, "error", () => {})
    const renaming = t.mock.method(fs, "renameSync", () => {
        throw Object.assign(new Error("synthetic failure of a rename"), { code: "EIO" })
    })

    const response = await upload("unplaced.db", bytes)
    renaming.mock.restore()

    assert.equal(renaming.mock.callCount(), 1)
    assert.deepEqual(await answer(response), { status: 500, body: { error: "Erreur interne du serveur" } })
    // Neither the partial file, nor the empty file that had reserved the name.
    assert.deepEqual(stored(), before)
    assert.match(logged.mock.calls.map(call => call.arguments.join(" ")).join("\n"), /synthetic failure of a rename/)
})

test("POST /api/auth/login answers 400 in JSON for a body that is not JSON, as any route does", async () => {
    const response = await app.request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{ \"identifier\": "
    })

    // The parser refuses the body before any route: the error keeps its status and loses its text.
    assert.deepEqual(await answer(response), { status: 400, body: { error: "Requête invalide" } })
})

test("POST /api/auth/login keeps a password out of the error log when the body is not JSON", async (t) => {
    const logged = t.mock.method(console, "error", () => {})
    // A quote is missing before the password: the parser stops there, its error carries the whole
    // body, and the message of JSON.parse quotes what surrounds the fault.
    const password = "Zq7-synth"
    const body = `{"identifier":"user1","password":${password}"}`
    assert.throws(() => JSON.parse(body), error => error.message.includes(password))

    const response = await app.request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body
    })

    assert.deepEqual(await answer(response), { status: 400, body: { error: "Requête invalide" } })
    // Everything the log received, as the log prints it: an object with all its properties.
    const printed = logged.mock.calls.flatMap(call => call.arguments)
        .map(argument => (typeof argument === "string" ? argument : util.inspect(argument, { depth: null })))
    assert.equal(printed.length, 1)
    assert.match(printed[0], /entity\.parse\.failed/)
    assert.match(printed[0], /400/)
    // Neither the password nor four characters in a row of it.
    const pieces = Array.from({ length: password.length - 3 }, (_, start) => password.slice(start, start + 4))
    assert.deepEqual(pieces.filter(piece => printed[0].includes(piece)), [])
})

test("GET /api/db/download answers 401 without a valid token", async () => {
    const file = path.join(app.dataRoot, "guarded.db")
    await placeDatabase(file)

    const withoutToken = await download(file, {})
    const withMalformedToken = await download(file, { Authorization: "Bearer not-a-token" })

    assert.deepEqual(await answer(withoutToken), { status: 401, body: { error: "Non authentifié" } })
    assert.deepEqual(await answer(withMalformedToken), { status: 401, body: { error: "Token invalide ou expiré" } })
})

test("GET /api/db/download answers 403 for a user token", async () => {
    const file = path.join(app.dataRoot, "role-guarded.db")
    await placeDatabase(file)

    const response = await download(file, await authed(app, "user"))

    assert.deepEqual(await answer(response), roleRefused)
})

test("HEAD /api/db/download answers 403 for a user token", async () => {
    const file = path.join(app.dataRoot, "role-guarded-head.db")
    await placeDatabase(file)

    const response = await app.request(downloadRoute(file), { method: "HEAD", headers: await authed(app, "user") })

    assert.equal(response.status, 403)
    assert.equal(response.headers.get("content-disposition"), null)
})

test("GET /api/db/download answers 400 without a path", async () => {
    const response = await app.request("/api/db/download", { headers: bearer() })

    assert.deepEqual(await answer(response), { status: 400, body: { error: "Aucun chemin spécifié" } })
})

test("GET /api/db/download answers 400 when the path is not one string", async () => {
    const file = path.join(app.dataRoot, "typed.db")
    await placeDatabase(file)
    const query = encodeURIComponent(file)

    const twice = await app.request(`/api/db/download?path=${query}&path=${query}`, { headers: bearer() })
    const keyed = await app.request(`/api/db/download?path[a]=${query}`, { headers: bearer() })

    assert.deepEqual(await answer(twice), { status: 400, body: { error: "Aucun chemin spécifié" } })
    assert.deepEqual(await answer(keyed), { status: 400, body: { error: "Aucun chemin spécifié" } })
})

test("GET /api/db/download answers 403 outside DATA_ROOT", async () => {
    // The accounts database exists, next to DATA_ROOT: the refusal is not a missing file.
    assert.equal(fs.existsSync(app.adminDbPath), true)

    const direct = await download(app.adminDbPath)
    const climbing = await download(`${app.dataRoot}${path.sep}..${path.sep}${path.basename(app.adminDbPath)}`)

    assert.deepEqual(await answer(direct), outsideRoot)
    assert.deepEqual(await answer(climbing), outsideRoot)
})

test("GET /api/db/download answers 403 for a sibling directory that shares the DATA_ROOT prefix", async () => {
    const sibling = `${app.dataRoot}-sibling`
    fs.mkdirSync(sibling)
    const file = path.join(sibling, "outside.db")
    await placeDatabase(file)
    assert.equal(path.relative(app.dataRoot, file).startsWith(".."), true)

    const response = await download(file)

    assert.deepEqual(await answer(response), outsideRoot)
})

test("GET /api/db/download answers 403, not 404, for a missing file in a directory that shares the DATA_ROOT prefix", async () => {
    // Nothing exists at this path, not even its directory: the path is refused as outside DATA_ROOT
    // before the file is looked for, although its text begins with that of DATA_ROOT.
    const file = path.join(`${app.dataRoot}-nowhere`, "missing.db")
    assert.equal(file.startsWith(app.dataRoot), true)
    assert.equal(fs.existsSync(path.dirname(file)), false)

    const response = await download(file)

    assert.deepEqual(await answer(response), outsideRoot)
})

test("GET /api/db/download answers 403 for a link that leaves DATA_ROOT", async () => {
    const link = path.join(app.dataRoot, "accounts-link.db")
    fs.symlinkSync(app.adminDbPath, link)

    const response = await download(link)

    assert.deepEqual(await answer(response), outsideRoot)
})

test("GET /api/db/download answers 403 or 400 for the snapshots directory and for a partial upload", async (t) => {
    fs.mkdirSync(snapshotsDir(), { recursive: true })
    const held = path.join(snapshotsDir(), "held.db")
    const partial = path.join(app.dataRoot, ".upload-0123456789abcdef.part")
    const link = path.join(app.dataRoot, "snapshot-link.db")
    await placeDatabase(held)
    await placeDatabase(partial)
    fs.symlinkSync(held, link)
    t.after(() => [held, partial, link].forEach(file => fs.rmSync(file)))
    const refused = {
        "the directory": [snapshotsDir(), otherExtension],
        "a database in the directory": [held, outsideRoot],
        "a missing file in the directory": [path.join(snapshotsDir(), "missing.db"), outsideRoot],
        "a link to a database in the directory": [link, outsideRoot],
        "a partial upload": [partial, otherExtension]
    }

    for (const [label, [file, expected]] of Object.entries(refused)) {
        const response = await download(file)

        assert.deepEqual(await answer(response), expected, label)
    }
})

test("GET /api/db/download answers 403 or 400 for the snapshots directory and for a partial upload in any letter case, present or not", async (t) => {
    fs.mkdirSync(snapshotsDir(), { recursive: true })
    const held = path.join(snapshotsDir(), "cased.db")
    const partial = path.join(app.dataRoot, ".upload-0123456789abcdef.part")
    await placeDatabase(held)
    await placeDatabase(partial)
    t.after(() => [held, partial].forEach(file => fs.rmSync(file)))
    // On a volume that ignores the case of names, the first and the fourth are the two files above.
    const refused = {
        "a database in the directory": [path.join(app.dataRoot, ".SNAPSHOTS", "cased.db"), outsideRoot],
        "a missing file in the directory": [path.join(app.dataRoot, ".Snapshots", "missing.db"), outsideRoot],
        "the directory": [path.join(app.dataRoot, ".SNAPSHOTS"), otherExtension],
        "a partial upload": [path.join(app.dataRoot, ".UPLOAD-0123456789ABCDEF.PART"), otherExtension],
        "a missing partial upload": [path.join(app.dataRoot, ".UPLOAD-ab.PART"), otherExtension],
        // Letters that are no upper case of the expected ones, and that Unicode holds for the same:
        // a volume may open the directory under the first of these names (seen on APFS).
        "a database in the directory, written with a long s (U+017F)": [path.join(app.dataRoot, ".ſnapshots", "cased.db"), outsideRoot],
        "a missing file in the directory, written with a long s": [path.join(app.dataRoot, ".ſnapshots", "x.db"), outsideRoot],
        "a missing partial upload, written with a full-width p (U+FF50)": [path.join(app.dataRoot, ".upload-ab.ｐart"), otherExtension]
    }

    for (const [label, [file, expected]] of Object.entries(refused)) {
        const response = await download(file)

        assert.equal(response.status, expected.status, label)
        assert.deepEqual(await answer(response), expected, label)
    }
})

test("GET /api/db/download answers 404 for a directory, 403 for DATA_ROOT itself, and the server keeps answering", async () => {
    const directory = path.join(app.dataRoot, "folder.db")
    fs.mkdirSync(directory)

    const onDirectory = await download(directory)
    const onRoot = await download(app.dataRoot)

    assert.deepEqual(await answer(onDirectory), { status: 404, body: { error: "Base introuvable" } })
    assert.deepEqual(await answer(onRoot), outsideRoot)
    // Reading a directory used to raise EISDIR on a stream nobody listened to: the process went down.
    const afterwards = await download(path.join(app.dataRoot, "missing.db"))
    assert.equal(afterwards.status, 404)
})

const asRoot = typeof process.getuid === "function" && process.getuid() === 0

test("GET /api/db/download answers 500 when the file cannot be read and the server keeps answering", {
    skip: asRoot ? "root reads any file, the read cannot fail this way" : false
}, async (t) => {
    const file = path.join(app.dataRoot, "unreadable.db")
    await placeDatabase(file)
    fs.chmodSync(file, 0o000)
    t.after(() => fs.chmodSync(file, 0o600))

    const response = await download(file)

    assert.equal(response.headers.get("content-disposition"), null)
    assert.deepEqual(await answer(response), { status: 500, body: { error: "Lecture du fichier impossible" } })
    const afterwards = await download(path.join(app.dataRoot, "missing.db"))
    assert.equal(afterwards.status, 404)
})

test("GET /api/db/download answers 404 for a missing file", async () => {
    const response = await download(path.join(app.dataRoot, "missing.db"))

    assert.deepEqual(await answer(response), { status: 404, body: { error: "Base introuvable" } })
})

test("GET /api/db/download answers 400 for another extension", async () => {
    // A database of the engine under a name the connection refuses: the extension alone decides.
    const file = path.join(app.dataRoot, "engine.txt")
    await placeDatabase(file)

    const response = await download(file)
    const answered = await answer(response)

    assert.equal(response.headers.get("content-disposition"), null)
    assert.deepEqual(answered, otherExtension)
})

test("GET /api/db/download answers 422 for a file that is not a readable SQLite database", async () => {
    const database = await databaseBytes()
    const files = {
        // Plain text under the extension of a database: under another one, it is refused with 400
        "notes.db": Buffer.from("plain text, not a database\n".repeat(40)),
        "empty.db": Buffer.alloc(0),
        "shorter-than-a-header.db": database.subarray(0, 10),
        // The sixteen bytes of the header are those of a database: SQLite refuses what follows.
        "header-only.db": database.subarray(0, 16),
        "header-then-noise.db": Buffer.concat([database.subarray(0, 16), Buffer.alloc(8176, 0x5a)]),
        // The header announces more pages than the file holds: SQLite finds out as it copies.
        "cut-in-half.db": database.subarray(0, Math.floor(database.length / 2))
    }

    for (const [name, bytes] of Object.entries(files)) {
        fs.writeFileSync(path.join(app.dataRoot, name), bytes)

        const response = await download(path.join(app.dataRoot, name))

        assert.equal(response.headers.get("content-disposition"), null, name)
        assert.deepEqual(await answer(response), {
            status: 422,
            body: { error: "Le fichier n'est pas une base SQLite lisible" }
        }, name)
    }
})

test("GET /api/db/download serves a snapshot of the database under a dated name", async () => {
    const file = path.join(app.dataRoot, "corpus.db")
    const bytes = await placeDatabase(file)

    const sentAt = Date.now()
    const response = await download(file)
    const copy = await saveBody(response, "corpus-copy.db")
    const answeredAt = Date.now()

    assert.equal(response.status, 200)
    assert.equal(response.headers.get("content-type"), "application/octet-stream")
    const name = /^attachment; filename="(corpus_(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})\.db)"; filename\*=UTF-8''(.+)$/
        .exec(response.headers.get("content-disposition"))
    assert.notEqual(name, null, response.headers.get("content-disposition"))
    assert.equal(name[6], name[1])
    const stamp = Date.parse(`${name[2]}T${name[3]}:${name[4]}:${name[5]}Z`)
    assert.equal(stamp >= sentAt - 1000 && stamp <= answeredAt, true, name[0])
    // The snapshot is written by SQLite: the same database as the source, not the same bytes.
    const content = await contentOf(copy)
    assert.deepEqual(content.integrity, [{ integrity_check: "ok" }])
    assert.deepEqual(content, await contentOf(file))
    assertSameBytes(fs.readFileSync(file), bytes)
})

test("GET /api/db/download names the file twice, in plain ASCII and in UTF-8 (RFC 6266)", async () => {
    // Each name with the stem of its ASCII fallback: a letter loses its accents, and what is
    // left outside [A-Za-z0-9._-] becomes an underscore.
    const names = {
        "a ligature outside latin-1": ["œuvre.db", "_uvre"],
        "a decomposed accent": ["données.db", "donnees"],
        "precomposed accents": ["été-garçon-señor.db", "ete-garcon-senor"],
        "ideograms": ["日本.db", "__"],
        "a line feed": ["new\nline.db", "new_line"],
        "a double quote and a parameter after it": ["x\"; filename*=UTF-8''evil.html; y=\".db", "x___filename__UTF-8__evil.html__y__"],
        "the characters the UTF-8 form has to escape": ["it's (a) *star*.db", "it_s__a___star_"]
    }

    for (const [label, [name, fallback]] of Object.entries(names)) {
        const file = path.join(app.dataRoot, name)
        await placeDatabase(file)

        const response = await download(file)
        await response.arrayBuffer()

        assert.equal(response.status, 200, label)
        const header = response.headers.get("content-disposition")
        // A quoted fallback that cannot close its quotes early, then one token of the RFC 5987 syntax.
        const parts = /^attachment; filename="([A-Za-z0-9._-]+)"; filename\*=UTF-8''([A-Za-z0-9._~!%-]+)$/.exec(header)
        assert.notEqual(parts, null, `${label}: ${header}`)
        const exact = decodeURIComponent(parts[2])
        const stem = path.parse(name).name
        assert.equal(exact.slice(0, stem.length), stem, label)
        assert.match(exact.slice(stem.length), /^_\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.db$/, label)
        assert.equal(parts[1], `${fallback}${exact.slice(stem.length)}`, label)
    }
})

test("GET /api/db/download serves a write the server has just committed to a database in WAL mode and leaves the source as it was", async (t) => {
    const file = path.join(app.dataRoot, "live.db")
    await placeDatabase(file)
    const setup = await openDb(file)
    assert.deepEqual(await setup.all("PRAGMA journal_mode = WAL"), [{ journal_mode: "wal" }])
    await setup.close()
    const connected = await app.request("/api/connect", { method: "POST", json: { db: file }, headers: bearer() })
    assert.deepEqual(await connected.json(), { database: "live.db" })
    const marker = "annotation saved through the server, a moment before the download"
    const saved = await app.request("/api/readable", {
        method: "POST",
        json: { id: 1, content: marker },
        headers: { ...bearer(), "X-MWI-Database": path.basename(file) }
    })
    // The marker holds neither excerpt of expression 1.
    assert.deepEqual(await saved.json(), { saved: true, relevanceStale: true, unmatchedTaggedContent: [1, 2] })
    // The write is committed and waits in the -wal file: the main file does not hold it yet.
    const source = fs.readFileSync(file)
    assert.equal(source.includes(marker), false)
    assert.equal(fs.statSync(`${file}-wal`).size > 0, true)

    const response = await download(file)
    const copy = await saveBody(response, "live-copy.db")

    assert.equal(response.status, 200)
    const copied = await openDb(copy)
    t.after(() => copied.close())
    assert.deepEqual(await copied.all("SELECT readable FROM expression WHERE id = 1"), [{ readable: marker }])
    // The download reads the source and does not write to it.
    assertSameBytes(fs.readFileSync(file), source)
})

test("GET /api/db/download closes what it was reading when the client leaves", { skip: withoutDevFd }, async () => {
    const file = await largeDatabase()
    const abandoned = 8
    const atStart = openFiles()

    for (let i = 0; i < abandoned; i++) await abandonDownload(file)

    // Each abandoned download used to keep its read stream, hence a descriptor, until the restart.
    await eventually(() => {
        const now = openFiles()
        assert.equal(now <= atStart, true, `${now} files open, ${atStart} before the ${abandoned} downloads`)
    })
})

test("GET /api/db/download leaves no snapshot behind, whether the download ends, fails or loses its client", {
    skip: withoutDevFd
}, async () => {
    const file = path.join(app.dataRoot, "tidy.db")
    const database = await placeDatabase(file)
    const cut = path.join(app.dataRoot, "cut-tidy.db")
    fs.writeFileSync(cut, database.subarray(0, Math.floor(database.length / 2)))
    const largeFile = await largeDatabase()
    const filesAtStart = openFiles()
    // What is left once the server has done with a download: neither the file of its snapshot nor
    // a descriptor on it.
    const tidy = (label) => eventually(() => {
        assert.deepEqual(snapshots(), [], label)
        assert.equal(openFiles() <= filesAtStart, true, `${label}: ${openFiles()} files open, ${filesAtStart} before`)
    })

    const complete = await download(file)
    await complete.arrayBuffer()
    assert.equal(complete.status, 200)
    await tidy("after a complete download")

    // SQLite gives up where the file stops, once it has created the file of the snapshot.
    const failed = await download(cut)
    assert.equal(failed.status, 422)
    await tidy("after a download that failed")

    // The client leaves as soon as its request is written: before the answer. Its place comes
    // back once the server has done with its snapshot.
    const early = http.get(app.url + downloadRoute(largeFile), { headers: bearer(), agent: false })
    early.on("error", () => {})
    await within(new Promise(resolve => early.once("finish", resolve)), "the request of a client about to leave")
    early.destroy()
    await assertTwoPlaces("after a client that left before the answer")
    await tidy("after a client that left before the answer")

    // The client leaves while it receives the file.
    await abandonDownload(largeFile)
    await assertTwoPlaces("after a client that left during the transfer")
    await tidy("after a client that left during the transfer")
})

test("GET /api/db/download closes the snapshot it has prepared for a client that left meanwhile", {
    skip: withoutDevFd
}, async (t) => {
    const file = await ownLargeDatabase(t, "left-meanwhile.db")
    const announced = t.mock.method(console, "log", () => {})
    const filesAtStart = openFiles()
    // The server asks for the free space before it copies: here the answer waits until the server
    // has seen the client gone.
    const space = holdCall(t, fs.promises, "statfs")
    const leaving = http.get(app.url + downloadRoute(file), { headers: bearer(), agent: false })
    leaving.on("error", () => {})
    try {
        await within(space.reached, "the question about the free space")
        leaving.destroy()
        // One exchange with the server, for it to see the client gone.
        assert.equal((await app.request("/api/auth/me")).status, 401)
    } finally {
        leaving.destroy()
        space.release()
    }

    // The copy is made all the same. Its place comes back once the server has done with it: the
    // snapshot is closed by then, and nothing of it waits for the garbage collector.
    await assertTwoPlaces("after a client that left while its snapshot was being prepared")
    assert.deepEqual(snapshots(), [])
    assert.equal(openFiles() <= filesAtStart, true, `${openFiles()} files open, ${filesAtStart} before`)
    // The server has closed the snapshot without starting to send it: it has announced no
    // download of this database.
    const lines = announced.mock.calls.map(call => call.arguments.join(" "))
    assert.deepEqual(lines.filter(line => line.includes(path.basename(file))), [])
})

test("GET /api/db/download serves a forged file whose table tree loops as the 5120 bytes it is, and the server keeps answering", async () => {
    const forged = await loopingDatabase()
    const sent = await answer(await upload("looping.db", forged))
    assert.equal(sent.status, 200)

    // A copy that scans the table would not end: the request is bounded, as every request of the suite.
    const response = await download(sent.body.filename)
    const received = Buffer.from(await response.arrayBuffer())

    assert.equal(response.status, 200)
    assert.equal(received.length, 5120)
    // Such a copy also kept a worker thread busy for ever: four of them and no route answered.
    const honest = path.join(app.dataRoot, "after-the-forged-file.db")
    await placeDatabase(honest)
    const afterwards = await download(honest)
    assert.equal(afterwards.status, 200)
    assert.equal((await afterwards.arrayBuffer()).byteLength, fs.statSync(honest).size)
})

test("GET /api/db/download serves the write that waits in the -wal file of a database nobody has open, and leaves its main file as it was", async (t) => {
    const marker = "committed by a writer that stopped before its checkpoint"
    const live = path.join(app.root, "writer.db")
    await placeDatabase(live)
    const writer = await openDb(live)
    t.after(() => writer.close())
    assert.deepEqual(await writer.all("PRAGMA journal_mode = WAL"), [{ journal_mode: "wal" }])
    await writer.run("UPDATE expression SET readable = ? WHERE id = 1", [marker])
    // What a writer that stopped leaves: the main file and its -wal, no -shm, no connection.
    const file = path.join(app.dataRoot, "orphan.db")
    fs.copyFileSync(live, file)
    fs.copyFileSync(`${live}-wal`, `${file}-wal`)
    const source = fs.readFileSync(file)
    assert.equal(source.includes(marker), false)
    assert.equal(fs.readFileSync(`${file}-wal`).includes(marker), true)

    const response = await download(file)
    const copy = await saveBody(response, "orphan-copy.db")

    assert.equal(response.status, 200)
    const copied = await openDb(copy)
    t.after(() => copied.close())
    assert.deepEqual(await copied.all("SELECT readable FROM expression WHERE id = 1"), [{ readable: marker }])
    // A connection allowed to write would move the -wal into the main file as it closes.
    assertSameBytes(fs.readFileSync(file), source)
})

test("GET /api/db/download serves a database whose schema the embedded SQLite calls malformed", async () => {
    // The case server/src/DataQueries.js describes: an index whose root page is invalid.
    const file = await createDb(path.join(app.dataRoot, "malformed-schema.db"), [
        "CREATE TABLE land (id INTEGER PRIMARY KEY, name TEXT)",
        "CREATE INDEX idx_media_dimensions ON land (name)",
        "INSERT INTO land (name) VALUES ('kept')",
        "PRAGMA writable_schema = ON",
        "UPDATE sqlite_master SET rootpage = 9999 WHERE name = 'idx_media_dimensions'"
    ])
    await assert.rejects(contentOf(file), { code: "SQLITE_CORRUPT" })

    const response = await download(file)
    const received = Buffer.from(await response.arrayBuffer())

    assert.equal(response.status, 200)
    assert.equal(received.length, fs.statSync(file).size)
})

test("GET /api/db/download answers 503 while another connection holds the database, and leaves nothing of the copy it began", {
    skip: withoutDevFd
}, async (t) => {
    const file = path.join(app.dataRoot, "busy.db")
    await placeDatabase(file)
    const holder = await openDb(file)
    t.after(() => holder.close())
    assert.deepEqual(await holder.all("PRAGMA journal_mode"), [{ journal_mode: "delete" }])
    await holder.run("BEGIN EXCLUSIVE")
    const filesAtStart = openFiles()

    // SQLite waits about one second for the lock before it gives up.
    const response = await download(file)

    assert.equal(response.headers.get("retry-after"), "5")
    assert.deepEqual(await answer(response), { status: 503, body: { error: "Base occupée, réessayer dans un instant" } })
    // The server has ended its copy and closed its connection before it answers: of the two
    // descriptors it had opened, one at most is left, which SQLite keeps as long as the holder
    // has its lock (see below). Counted at once: later, the garbage collector may have closed
    // what the server forgot.
    assert.equal(openFiles() <= filesAtStart + 1, true, `${openFiles()} files open, ${filesAtStart} before`)
    // The file of the copy existed, empty, when SQLite met the lock.
    assert.deepEqual(snapshots(), [])
    await assertTwoPlaces("after a database that was held")
    await holder.run("COMMIT")
    // Both databases were open then. SQLite keeps the descriptor of a file that another
    // connection of the same process has locked, here the holder, until the lock is gone.
    await eventually(() => assert.equal(openFiles() <= filesAtStart, true, `${openFiles()} files open, ${filesAtStart} before`))
    const afterwards = await download(file)
    assert.equal(afterwards.status, 200)
    await afterwards.arrayBuffer()
})

test("GET /api/db/download answers 503 when the snapshots directory cannot be created or written", {
    skip: asRoot ? "root writes where the mode forbids it" : withoutDevFd
}, async (t) => {
    const file = path.join(app.dataRoot, "read-only.db")
    await placeDatabase(file)
    const unwritable = {
        status: 503,
        body: { error: "Instantané impossible : le dossier de données doit être inscriptible" }
    }
    const writable = fs.statSync(app.dataRoot).mode
    t.after(() => {
        fs.chmodSync(app.dataRoot, writable)
        if (fs.existsSync(snapshotsDir())) fs.chmodSync(snapshotsDir(), writable)
    })

    const filesAtStart = openFiles()
    // What the server had opened is closed before it answers. Counted at once: later, the garbage
    // collector may have closed what the server forgot.
    const assertNothingLeftOpen = (label) => assert.equal(openFiles() <= filesAtStart, true, `${label}: ${openFiles()} files open, ${filesAtStart} before`)

    // DATA_ROOT is read-only and has no snapshots directory yet.
    fs.rmSync(snapshotsDir(), { recursive: true, force: true })
    fs.chmodSync(app.dataRoot, 0o555)
    const withoutDirectory = await download(file)
    assert.deepEqual(await answer(withoutDirectory), unwritable)
    assertNothingLeftOpen("without a snapshots directory")

    // The snapshots directory exists and is read-only.
    fs.chmodSync(app.dataRoot, writable)
    fs.mkdirSync(snapshotsDir())
    fs.chmodSync(snapshotsDir(), 0o555)
    const withReadOnlyDirectory = await download(file)
    assert.deepEqual(await answer(withReadOnlyDirectory), unwritable)
    assertNothingLeftOpen("with a read-only snapshots directory")

    fs.chmodSync(snapshotsDir(), writable)
    await assertTwoPlaces("after two downloads that could not write their snapshot")
})

test("GET /api/db/download answers 503, 507 or 500 for a snapshot that fails as it is written, and leaves nothing of it", async (t) => {
    const file = path.join(app.dataRoot, "unlucky.db")
    await placeDatabase(file)
    const failure = (code) => Object.assign(new Error(`synthetic failure: ${code}`), { code })
    const noSpace = { status: 507, body: { error: "Espace disque insuffisant pour préparer le téléchargement" } }
    const logged = t.mock.method(console, "error", () => {})

    // The system has no room for the directory of the snapshots.
    const creation = t.mock.method(fs.promises, "mkdir", async () => { throw failure("ENOSPC") })
    const withoutDirectory = await download(file)
    creation.mock.restore()
    assert.deepEqual(await answer(withoutDirectory), noSpace)

    // SQLite reports the failure when it copies the pages: the copy of the module is replaced by
    // one that fails there.
    const duringTheCopy = {
        SQLITE_FULL: [noSpace, null],
        SQLITE_LOCKED: [{ status: 503, body: { error: "Base occupée, réessayer dans un instant" } }, "5"],
        SQLITE_IOERR: [{ status: 500, body: { error: "Lecture du fichier impossible" } }, null]
    }
    for (const [code, [expected, retryAfter]] of Object.entries(duringTheCopy)) {
        const copy = t.mock.method(sqlite.Database.prototype, "backup", (target, started) => {
            setImmediate(started, null)
            return {
                step: (pages, stepped) => setImmediate(stepped, failure(code)),
                finish: (finished) => setImmediate(finished)
            }
        })

        const response = await download(file)
        copy.mock.restore()

        assert.equal(response.status, expected.status, code)
        assert.equal(response.headers.get("retry-after"), retryAfter, code)
        assert.deepEqual(await answer(response), expected, code)
        assert.deepEqual(snapshots(), [], code)
    }
    // Only the failure the server has no answer for is logged, by its code.
    assert.deepEqual(logged.mock.calls.map(call => call.arguments), [["[Download] Lecture impossible: SQLITE_IOERR"]])
})

test("GET /api/db/download answers 500 in JSON, closes its snapshot and gives its place back when the answer fails once the snapshot is open", {
    skip: withoutDevFd
}, async (t) => {
    const file = path.join(app.dataRoot, "unsent.db")
    await placeDatabase(file)
    const logged = t.mock.method(console, "error", () => {})
    const filesAtStart = openFiles()
    // The first thing the server does to its answer once the snapshot is open: it fails, once.
    const setHeader = http.ServerResponse.prototype.setHeader
    let failures = 0
    const failing = t.mock.method(http.ServerResponse.prototype, "setHeader", function (name, value) {
        if (name === "Content-Type" && value === "application/octet-stream" && failures++ === 0) {
            throw new Error("synthetic failure of a header")
        }
        return setHeader.call(this, name, value)
    })

    const response = await download(file)
    failing.mock.restore()

    assert.deepEqual(await answer(response), { status: 500, body: { error: "Erreur interne du serveur" } })
    assert.equal(failures, 1)
    // The server has closed the snapshot before it answers: no descriptor waits for the garbage
    // collector, which under Node 26 stops the process when it has to close one.
    assert.equal(openFiles() <= filesAtStart, true, `${openFiles()} files open, ${filesAtStart} before`)
    assert.deepEqual(snapshots(), [])
    assert.match(logged.mock.calls.map(call => call.arguments.join(" ")).join("\n"), /synthetic failure of a header/)
    await assertTwoPlaces("after an answer that failed once its snapshot was open")
})

test("GET /api/db/download answers 500 and closes its snapshot when the file of the snapshot cannot be removed", {
    skip: withoutDevFd
}, async (t) => {
    const file = path.join(app.dataRoot, "unremoved.db")
    await placeDatabase(file)
    const logged = t.mock.method(console, "error", () => {})
    const filesAtStart = openFiles()
    const removal = t.mock.method(fs.promises, "rm", async () => {
        throw Object.assign(new Error("synthetic failure of a removal"), { code: "EIO" })
    })

    const response = await download(file)
    removal.mock.restore()
    // The file of the snapshot is still there, as a leftover the server removes an hour later.
    const left = snapshots()
    left.forEach(name => fs.rmSync(path.join(snapshotsDir(), name)))

    assert.equal(removal.mock.callCount(), 1)
    assert.deepEqual(await answer(response), { status: 500, body: { error: "Lecture du fichier impossible" } })
    assert.equal(left.length, 1)
    assert.equal(openFiles() <= filesAtStart, true, `${openFiles()} files open, ${filesAtStart} before`)
    assert.deepEqual(logged.mock.calls.map(call => call.arguments), [["[Download] Lecture impossible: EIO"]])
    await assertTwoPlaces("after a snapshot whose file could not be removed")
})

test("GET /api/db/download serves two downloads at a time and answers 503 to a third one until a place is given back", {
    skip: withoutDevFd
}, async () => {
    const largeFile = await largeDatabase()
    const file = path.join(app.dataRoot, "third.db")
    const bytes = await placeDatabase(file)

    const first = await holdDownloads(largeFile, 1)
    try {
        const second = await holdDownloads(largeFile, 1)
        try {
            assert.deepEqual([...first.statuses, ...second.statuses], [200, 200])

            const refused = await download(file)

            assert.equal(refused.headers.get("retry-after"), "30")
            assert.deepEqual(await answer(refused), {
                status: 503,
                body: { error: "Trop de téléchargements en cours, réessayer dans un instant" }
            })
        } finally {
            await second.release()
        }

        const served = await download(file)

        assert.equal(served.status, 200)
        assert.equal((await served.arrayBuffer()).byteLength, bytes.length)
    } finally {
        await first.release()
    }
})

test("GET /api/db/download gives a place back once, and once only, however the download ends", {
    skip: withoutDevFd
}, async (t) => {
    const largeFile = await largeDatabase()
    const file = path.join(app.dataRoot, "places.db")
    const database = await placeDatabase(file)
    const cut = path.join(app.dataRoot, "cut-places.db")
    fs.writeFileSync(cut, database.subarray(0, Math.floor(database.length / 2)))
    const text = path.join(app.dataRoot, "places-text.db")
    fs.writeFileSync(text, "plain text, not a database\n")
    const answered = async (target, status) => {
        const response = await download(target)
        await response.arrayBuffer()
        assert.equal(response.status, status)
    }
    const endings = {
        "a complete download": () => answered(file, 200),
        "a path outside DATA_ROOT": () => answered(app.adminDbPath, 403),
        "a path in the snapshots directory": () => answered(path.join(snapshotsDir(), "any.db"), 403),
        "a missing file": () => answered(path.join(app.dataRoot, "missing.db"), 404),
        "DATA_ROOT itself": () => answered(app.dataRoot, 403),
        "a file without the header of a database": () => answered(text, 422),
        "a file SQLite gives up on while it copies": () => answered(cut, 422),
        // Root reads any file: the read cannot fail this way.
        ...(asRoot ? {} : {
            "a file that cannot be read": async () => {
                fs.chmodSync(file, 0o000)
                try {
                    await answered(file, 500)
                } finally {
                    fs.chmodSync(file, 0o600)
                }
            }
        }),
        "a download refused for want of a place": async () => {
            const held = await holdDownloads(largeFile, 2)
            try {
                await answered(file, 503)
            } finally {
                await held.release()
            }
        },
        "a client that has left before the route runs": async () => {
            // The route comes after the search for a static file of the same path, which asks the
            // file system: here the answer waits until the client has gone.
            const search = holdCall(t, fs, "stat", target => String(target).endsWith(path.join("api", "db", "download")))
            const leaving = http.get(app.url + downloadRoute(largeFile), { headers: bearer(), agent: false })
            leaving.on("error", () => {})
            try {
                await within(search.reached, "the search for a static file")
                leaving.destroy()
                // One exchange with the server, on a route that searches no file, for it to see the client gone.
                assert.equal((await app.request("/api/auth/me")).status, 401)
            } finally {
                leaving.destroy()
                search.release()
            }
        },
        "a client that leaves while its snapshot is being prepared": async () => {
            // The server asks for the free space before it copies: here the answer waits until
            // the client has gone.
            const space = holdCall(t, fs.promises, "statfs")
            const leaving = http.get(app.url + downloadRoute(largeFile), { headers: bearer(), agent: false })
            leaving.on("error", () => {})
            try {
                await within(space.reached, "the question about the free space")
                leaving.destroy()
                assert.equal((await app.request("/api/auth/me")).status, 401)
                // The copy is still to come, for a client nobody waits for: its place stays taken.
                const held = await holdDownloads(largeFile, 2)
                try {
                    assert.deepEqual(held.statuses, [200, 503])
                } finally {
                    await held.release()
                }
            } finally {
                leaving.destroy()
                space.release()
            }
        },
        "a client that leaves as soon as its request is written": async () => {
            const early = http.get(app.url + downloadRoute(largeFile), { headers: bearer(), agent: false })
            early.on("error", () => {})
            await within(new Promise(resolve => early.once("finish", resolve)), "the request of a client about to leave")
            early.destroy()
        },
        "a client that leaves while it receives the file": () => abandonDownload(largeFile)
    }

    for (const [label, end] of Object.entries(endings)) {
        await end()

        // A place kept would refuse the second download; a place given back twice would serve the third.
        await assertTwoPlaces(`after ${label}`)
    }
})

test("GET /api/db/download gives its place back and closes its snapshot when it was asked behind another request on a connection the client then drops", {
    skip: withoutDevFd
}, async (t) => {
    const file = await ownLargeDatabase(t, "asked-behind.db")
    const page = requestText("/")
    const asked = requestText(downloadRoute(file), bearer())
    const announced = t.mock.method(console, "log", () => {})
    const filesAtStart = openFiles()
    // The server has seen a client gone once it has answered a request that came after.
    const leave = async (socket) => {
        socket.destroy()
        assert.equal((await app.request("/api/auth/me")).status, 401)
    }
    // The client leaves while the server, which has not answered the first request of the block,
    // waits for the free space it asks about before it copies.
    const dropDuringThePreparation = async (download) => {
        const firstAnswer = holdCall(t, fs, "stat", target => String(target).endsWith("index.html"))
        const space = holdCall(t, fs.promises, "statfs")
        const socket = await writeAtOnce(page, download)
        try {
            await within(space.reached, "the question about the free space")
            await leave(socket)
        } finally {
            socket.destroy()
            space.release()
            firstAnswer.release()
        }
    }
    const body = JSON.stringify({ sent: "with a download" })
    // The answer to the second request of a block has no connection as long as the first one is
    // not answered: under Node 20 it never hears that the client has left. Each client leaves
    // while its first request waits. `sent` is the number of downloads the server starts to send.
    const moments = {
        // The answer is destroyed when the client leaves: once the copy is made, nothing is sent.
        "while its snapshot is being prepared": { drop: () => dropDuringThePreparation(asked), sent: 0 },
        // A request whose body the server has read is closed before its route runs: it has
        // nothing left to say when the client leaves, only the connection has.
        "while its snapshot is being prepared, its request sent with a body": {
            drop: () => dropDuringThePreparation(
                requestText(downloadRoute(file), { ...bearer(), "Content-Type": "application/json", "Content-Length": body.length }, body)
            ),
            sent: 0
        },
        "while the server sends the file": {
            drop: async () => {
                const firstAnswer = holdCall(t, fs, "stat", target => String(target).endsWith("index.html"))
                // The server sets the idle delay of a download as it starts to send the snapshot.
                const delays = t.mock.method(http.ServerResponse.prototype, "setTimeout")
                const socket = await writeAtOnce(page, asked)
                try {
                    await eventually(() => assert.equal(delays.mock.callCount(), 1), { timeout: 5000 })
                    await leave(socket)
                } finally {
                    socket.destroy()
                    delays.mock.restore()
                    firstAnswer.release()
                }
            },
            sent: 1
        },
        "before the route runs": {
            // Two downloads in the block: the first one is still being prepared when the client
            // leaves, and the second one waits at the search for a static file of its path, which
            // comes before the route, until the client has gone.
            drop: async () => {
                let searches = 0
                const search = holdCall(t, fs, "stat", target => String(target).endsWith(path.join("api", "db", "download")) && ++searches === 2)
                const socket = await writeAtOnce(asked, asked)
                try {
                    await within(search.reached, "the search for a static file")
                    await leave(socket)
                } finally {
                    socket.destroy()
                    search.release()
                }
            }
        }
    }

    for (const [label, { drop, sent }] of Object.entries(moments)) {
        announced.mock.resetCalls()

        await drop()

        // A place kept by the connection would refuse the second of these downloads.
        await assertTwoPlaces(`after a client that left ${label}`)
        await eventually(() => {
            assert.deepEqual(snapshots(), [], label)
            assert.equal(openFiles() <= filesAtStart, true, `${label}: ${openFiles()} files open, ${filesAtStart} before`)
        })
        // The server announces a download when it starts to send it.
        const lines = announced.mock.calls.map(call => call.arguments.join(" ")).filter(line => line.includes(path.basename(file)))
        if (sent !== undefined) assert.equal(lines.length, sent, label)
    }
})

test("GET /api/db/download answers 507, and writes nothing, when DATA_ROOT has less free space than the database and its -wal file take", {
    skip: withoutDevFd
}, async (t) => {
    // A database whose last write waits in its -wal file: the copy will hold both.
    const live = path.join(app.root, "roomy-writer.db")
    await placeDatabase(live)
    const writer = await openDb(live)
    t.after(() => writer.close())
    assert.deepEqual(await writer.all("PRAGMA journal_mode = WAL"), [{ journal_mode: "wal" }])
    await writer.run("UPDATE expression SET readable = 'waiting in the -wal file' WHERE id = 1")
    const file = path.join(app.dataRoot, "roomy.db")
    fs.copyFileSync(live, file)
    fs.copyFileSync(`${live}-wal`, `${file}-wal`)
    const main = fs.statSync(file).size
    const wal = fs.statSync(`${file}-wal`).size
    assert.equal(main > 0 && wal > 0, true)
    // What the file system says of its free space: a number of blocks and the size of one.
    const plenty = { bsize: 4096, bavail: 2 ** 32 }
    let space = plenty
    const statfs = t.mock.method(fs.promises, "statfs", async () => space)
    fs.rmSync(snapshotsDir(), { recursive: true, force: true })

    space = { bsize: 1, bavail: main + wal - 1 }
    const short = await download(file)

    assert.equal(short.status, 507)
    assert.deepEqual(await answer(short), {
        status: 507,
        body: { error: "Espace disque insuffisant pour préparer le téléchargement" }
    })
    assert.deepEqual(statfs.mock.calls.map(call => call.arguments), [[app.dataRoot]])
    // Not even the directory of the snapshots was created.
    assert.equal(fs.existsSync(snapshotsDir()), false)
    space = plenty
    await assertTwoPlaces("after a download that had no room")

    // Room for the copy, to the byte, then in blocks of the usual size.
    for (const enough of [{ bsize: 1, bavail: main + wal }, { bsize: 4096, bavail: Math.ceil((main + wal) / 4096) }]) {
        space = enough
        const response = await download(file)
        await response.arrayBuffer()
        assert.equal(response.status, 200, JSON.stringify(enough))
    }
})

test("GET /api/db/download answers 507 when the copy another download is preparing leaves DATA_ROOT too little room, and counts that copy no longer than it is being written", async (t) => {
    const file = path.join(app.dataRoot, "shared-room.db")
    await placeDatabase(file)
    const size = fs.statSync(file).size
    assert.equal(fs.existsSync(`${file}-wal`), false)
    const noSpace = { status: 507, body: { error: "Espace disque insuffisant pour préparer le téléchargement" } }
    // Room for one copy and a half, whoever asks and whenever.
    t.mock.method(fs.promises, "statfs", async () => ({ bsize: 1, bavail: Math.floor(size * 1.5) }))
    const served = async (label) => {
        const response = await download(file)
        assert.equal(response.status, 200, label)
        assert.equal((await response.arrayBuffer()).byteLength, size, label)
    }

    // Two downloads asked together: the first one has been told the free space and waits where
    // its copy begins, at the directory of the snapshots, while the second one asks in its turn.
    const copy = holdCall(t, fs.promises, "mkdir")
    const first = download(file)
    try {
        await within(copy.reached, "the copy of the first download")

        const second = await download(file)

        assert.equal(second.status, 507)
        assert.deepEqual(await answer(second), noSpace)
    } finally {
        copy.release()
    }
    const response = await first
    assert.equal(response.status, 200)
    assert.equal((await response.arrayBuffer()).byteLength, size)

    // A copy counts as long as it is being written, however that ends: a download asked
    // afterwards has the room to itself.
    await served("after a copy that was written")
    const directory = t.mock.method(fs.promises, "mkdir", async () => {
        throw Object.assign(new Error("synthetic failure of a directory"), { code: "EACCES" })
    })
    const withoutDirectory = await download(file)
    directory.mock.restore()
    assert.equal(withoutDirectory.status, 503)
    await withoutDirectory.arrayBuffer()
    await served("after a copy whose directory could not be created")
    const pages = t.mock.method(sqlite.Database.prototype, "backup", (target, started) => {
        setImmediate(started, null)
        return {
            step: (count, stepped) => setImmediate(stepped, Object.assign(new Error("synthetic failure of a copy"), { code: "SQLITE_LOCKED" })),
            finish: (finished) => setImmediate(finished)
        }
    })
    const withoutCopy = await download(file)
    pages.mock.restore()
    assert.equal(withoutCopy.status, 503)
    await withoutCopy.arrayBuffer()
    await served("after a copy that failed")
})

test("GET /api/db/download counts of a copy under way only what it has still to write, the free space having taken the rest already", async (t) => {
    const file = path.join(app.dataRoot, "half-written.db")
    await placeDatabase(file)
    const size = fs.statSync(file).size
    const half = Math.floor(size / 2)
    // What the file system announces once half of the first copy is on the disk: room for the
    // rest of that copy and for a whole second one, and not one byte more.
    t.mock.method(fs.promises, "statfs", async () => ({ bsize: 1, bavail: (size - half) + size }))
    const realBackup = sqlite.Database.prototype.backup
    let reach
    let release
    const reached = new Promise((resolve) => { reach = resolve })
    const released = new Promise((resolve) => { release = resolve })
    let held = false
    // The first copy stops with half of its bytes written, until release(); it is then made for
    // real. Every other copy is made at once.
    t.mock.method(sqlite.Database.prototype, "backup", function (target, started) {
        if (held) return realBackup.call(this, target, started)
        held = true
        fs.writeFileSync(target, Buffer.alloc(half))
        reach()
        setImmediate(started, null)
        let copy
        return {
            step: (count, stepped) => {
                released.then(() => {
                    fs.rmSync(target, { force: true })
                    copy = realBackup.call(this, target, (startErr) => {
                        if (startErr) return stepped(startErr)
                        copy.step(count, stepped)
                    })
                })
            },
            finish: (finished) => (copy ? copy.finish(finished) : setImmediate(finished))
        }
    })

    const first = download(file)
    try {
        await within(reached, "half of the first copy")

        const second = await download(file)

        assert.equal(second.status, 200)
        assert.equal((await second.arrayBuffer()).byteLength, size)
    } finally {
        release()
    }
    const response = await first
    assert.equal(response.status, 200)
    assert.equal((await response.arrayBuffer()).byteLength, size)
})

test("HEAD /api/db/download runs the checks of GET and names the file as GET does, without a snapshot and without a place", {
    skip: withoutDevFd
}, async () => {
    const largeFile = await largeDatabase()
    const file = path.join(app.dataRoot, "asked.db")
    await placeDatabase(file)
    const text = path.join(app.dataRoot, "asked-text.db")
    fs.writeFileSync(text, "plain text, not a database\n")
    const head = (target, headers = bearer()) => app.request(downloadRoute(target), { method: "HEAD", headers })
    const sent = await download(file)
    await sent.arrayBuffer()
    fs.rmSync(snapshotsDir(), { recursive: true, force: true })

    // Both places are taken: a download would be refused.
    const held = await holdDownloads(largeFile, 2)
    try {
        assert.deepEqual(held.statuses, [200, 200])
        fs.rmSync(snapshotsDir(), { recursive: true, force: true })

        const response = await head(file)

        assert.equal(response.status, 200)
        assert.equal(response.headers.get("content-type"), sent.headers.get("content-type"))
        const stamp = /_\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.db/g
        assert.match(response.headers.get("content-disposition"), /^attachment; filename="asked_[\dT-]+\.db"; filename\*=UTF-8''asked_[\dT-]+\.db$/)
        assert.equal(response.headers.get("content-disposition").replace(stamp, ""), sent.headers.get("content-disposition").replace(stamp, ""))
        assert.equal((await response.arrayBuffer()).byteLength, 0)
        // A snapshot is written in a directory the server creates when it is missing.
        assert.equal(fs.existsSync(snapshotsDir()), false)
        const refusals = [
            [(await head(file, {})).status, 401],
            [(await app.request("/api/db/download", { method: "HEAD", headers: bearer() })).status, 400],
            [(await head(app.adminDbPath)).status, 403],
            [(await head(path.join(snapshotsDir(), "any.db"))).status, 403],
            [(await head(path.join(app.dataRoot, "missing.db"))).status, 404],
            [(await head(text)).status, 422]
        ]
        for (const [actual, expected] of refusals) assert.equal(actual, expected)
    } finally {
        await held.release()
    }
    await assertTwoPlaces("after requests that took no place")
})

const hour = 60 * 60 * 1000

// A file as a server that stopped during a transfer left it, last written `age` milliseconds ago.
const leftover = (file, age) => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, "left by a server that stopped\n")
    const written = new Date(Date.now() - age)
    fs.utimesSync(file, written, written)
    return file
}

const present = (files) => files.filter(file => fs.existsSync(file))

test("POST /api/db/upload and GET /api/db/download first remove the partial uploads and the snapshots left more than an hour ago", async (t) => {
    const stale = {
        [path.join(app.dataRoot, ".upload-0123456789abcdef01234567.part")]: hour + 60000,
        [path.join(snapshotsDir(), "0123456789abcdef01234567.db")]: hour + 60000,
        [path.join(snapshotsDir(), "0123456789abcdef01234567.db-journal")]: 2 * hour
    }
    const old = () => Object.entries(stale).map(([file, age]) => leftover(file, age))
    const recent = [
        leftover(path.join(app.dataRoot, ".upload-76543210fedcba9876543210.part"), hour - 60000),
        leftover(path.join(snapshotsDir(), "76543210fedcba9876543210.db"), hour - 60000)
    ]
    t.after(() => [...Object.keys(stale), ...recent].forEach(file => fs.rmSync(file, { force: true })))
    // A database is no leftover, however old.
    const corpus = path.join(app.dataRoot, "old-corpus.db")
    const bytes = await placeDatabase(corpus)
    fs.utimesSync(corpus, new Date(Date.now() - 2 * hour), new Date(Date.now() - 2 * hour))

    let left = old()
    const sent = await upload("after-a-stop.db", bytes)

    assert.equal(sent.status, 200)
    assert.deepEqual(present(left), [], "after an upload")
    assert.deepEqual(present([...recent, corpus]), [...recent, corpus], "after an upload")

    left = old()
    const response = await download(corpus)

    assert.equal(response.status, 200)
    assert.equal((await response.arrayBuffer()).byteLength, bytes.length)
    assert.deepEqual(present(left), [], "after a download")
    assert.deepEqual(present([...recent, corpus]), [...recent, corpus], "after a download")
})

test("POST /api/db/upload and GET /api/db/download go on, and log a line, when the leftovers cannot be removed", async (t) => {
    const old = leftover(path.join(app.dataRoot, ".upload-0123456789abcdef01234567.part"), 2 * hour)
    t.after(() => fs.rmSync(old, { force: true }))
    const bytes = await databaseBytes()
    const logged = t.mock.method(console, "error", () => {})
    const removal = t.mock.method(fs, "rmSync", () => {
        throw Object.assign(new Error("synthetic failure of a removal"), { code: "EPERM" })
    })

    const sent = await answer(await upload("unswept.db", bytes))
    const response = await download(sent.body.filename)
    const received = await response.arrayBuffer()
    removal.mock.restore()

    assert.equal(sent.status, 200)
    assert.equal(response.status, 200)
    assert.equal(received.byteLength, bytes.length)
    assert.equal(fs.existsSync(old), true)
    // One line for each transfer, with the code of the failure and nothing of the paths.
    const lines = logged.mock.calls.map(call => call.arguments.join(" "))
    assert.deepEqual(lines, Array(2).fill("[Transfert] Ménage des restes impossible: EPERM"))
})

// A directory last written `age` milliseconds ago.
const oldDirectory = (directory, age) => {
    fs.mkdirSync(directory, { recursive: true })
    const written = new Date(Date.now() - age)
    fs.utimesSync(directory, written, written)
    return directory
}

// Those of the paths that are still there; a link counts for itself, broken or not.
const remaining = (files) => files.filter(file => fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined)

// Puts the snapshots directory back, empty, whatever a test has put in its place.
const restoreSnapshotsDir = () => {
    const stats = fs.lstatSync(snapshotsDir(), { throwIfNoEntry: false })
    fs.rmSync(snapshotsDir(), { recursive: stats !== undefined && stats.isDirectory(), force: true })
    fs.mkdirSync(snapshotsDir())
}

test("POST /api/db/upload and GET /api/db/download remove the old partial uploads, and log nothing, when there is no snapshots directory", async (t) => {
    const logged = t.mock.method(console, "error", () => {})
    const partial = path.join(app.dataRoot, ".upload-0123456789abcdef01234567.part")
    t.after(() => {
        fs.rmSync(partial, { force: true })
        restoreSnapshotsDir()
    })
    const bytes = await databaseBytes()

    fs.rmSync(snapshotsDir(), { recursive: true, force: true })
    leftover(partial, 2 * hour)
    const sent = await answer(await upload("without-snapshots.db", bytes))

    assert.equal(sent.status, 200)
    assert.deepEqual(remaining([partial, snapshotsDir()]), [], "after an upload")

    leftover(partial, 2 * hour)
    const response = await download(sent.body.filename)

    assert.equal(response.status, 200)
    assert.equal((await response.arrayBuffer()).byteLength, bytes.length)
    assert.deepEqual(remaining([partial]), [], "after a download")
    assert.deepEqual(logged.mock.calls.map(call => call.arguments), [])
})

test("POST /api/db/upload and GET /api/db/download leave alone what stands for the snapshots directory without being one, log a line and remove the old partial uploads all the same", async (t) => {
    const logged = t.mock.method(console, "error", () => {})
    const lines = () => logged.mock.calls.map(call => call.arguments.join(" "))
    const notADirectory = "[Transfert] Ménage des restes impossible: .snapshots n'est pas un dossier"
    // A neighbour of DATA_ROOT, with an old file that bears the name of a snapshot.
    const neighbour = `${app.dataRoot}-neighbour`
    const beside = leftover(path.join(neighbour, "0123456789abcdef01234567.db"), 3 * hour)
    const partial = path.join(app.dataRoot, ".upload-0123456789abcdef01234567.part")
    t.after(() => {
        fs.rmSync(partial, { force: true })
        restoreSnapshotsDir()
        fs.rmSync(neighbour, { recursive: true, force: true })
    })
    const bytes = await databaseBytes()

    // A link to the neighbour: the server would sweep the files of another directory.
    fs.rmSync(snapshotsDir(), { recursive: true, force: true })
    fs.symlinkSync(neighbour, snapshotsDir())
    leftover(partial, 2 * hour)
    const sent = await answer(await upload("beside-a-link.db", bytes))

    assert.equal(sent.status, 200)
    assert.deepEqual(remaining([beside, partial]), [beside], "after an upload")

    leftover(partial, 2 * hour)
    const response = await download(sent.body.filename)

    assert.equal(response.status, 200)
    assert.equal((await response.arrayBuffer()).byteLength, bytes.length)
    assert.deepEqual(remaining([beside, partial]), [beside], "after a download")
    assert.deepEqual(lines(), Array(2).fill(notADirectory))

    // A plain file under the name of the directory.
    fs.rmSync(snapshotsDir())
    fs.writeFileSync(snapshotsDir(), "a file where the directory should be\n")
    leftover(partial, 2 * hour)
    const besideAFile = await upload("beside-a-file.db", bytes)

    assert.equal(besideAFile.status, 200)
    assert.deepEqual(remaining([partial]), [], "after an upload beside a file")
    assert.deepEqual(lines(), Array(3).fill(notADirectory))
})

test("POST /api/db/upload and GET /api/db/download remove nothing but old plain files that bear the names the server gives", async (t) => {
    const logged = t.mock.method(console, "error", () => {})
    const neighbour = `${app.dataRoot}-linked`
    const target = leftover(path.join(neighbour, "old-target.db"), 3 * hour)
    fs.mkdirSync(snapshotsDir(), { recursive: true })
    // What SQLite may have left next to a snapshot: removed, as the snapshot is.
    const own = () => [
        leftover(path.join(snapshotsDir(), "0123456789abcdef01234567.db-wal"), 2 * hour),
        leftover(path.join(snapshotsDir(), "0123456789abcdef01234567.db-shm"), 2 * hour)
    ]
    // A link is read as a link: neither followed to an old file nor a failure when it leads nowhere.
    const links = {
        [path.join(snapshotsDir(), "aaaaaaaaaaaaaaaaaaaaaaaa.db")]: target,
        [path.join(snapshotsDir(), "bbbbbbbbbbbbbbbbbbbbbbbb.db")]: path.join(neighbour, "missing.db")
    }
    for (const [link, to] of Object.entries(links)) fs.symlinkSync(to, link)
    // Whatever else is there stays, however old.
    const foreign = [
        leftover(path.join(app.dataRoot, ".upload-notes.part"), 2 * hour),
        oldDirectory(path.join(app.dataRoot, ".upload-76543210fedcba9876543210.part"), 2 * hour),
        leftover(path.join(snapshotsDir(), "notes.txt"), 2 * hour),
        leftover(path.join(snapshotsDir(), "notes.db"), 2 * hour),
        leftover(path.join(snapshotsDir(), "0123456789abcdef01234567.db.bak"), 2 * hour),
        leftover(path.join(snapshotsDir(), "fedcba987654321076543210.db", "inside.db"), 2 * hour),
        oldDirectory(path.join(snapshotsDir(), "fedcba987654321076543210.db"), 2 * hour),
        ...Object.keys(links),
        target
    ]
    t.after(() => {
        foreign.slice(0, 2).forEach(file => fs.rmSync(file, { recursive: true, force: true }))
        restoreSnapshotsDir()
        fs.rmSync(neighbour, { recursive: true, force: true })
    })
    const bytes = await databaseBytes()

    let left = own()
    const sent = await answer(await upload("among-strangers.db", bytes))

    assert.equal(sent.status, 200)
    assert.deepEqual(remaining(left), [], "after an upload")
    assert.deepEqual(remaining(foreign), foreign, "after an upload")

    left = own()
    const response = await download(sent.body.filename)

    assert.equal(response.status, 200)
    assert.equal((await response.arrayBuffer()).byteLength, bytes.length)
    assert.deepEqual(remaining(left), [], "after a download")
    assert.deepEqual(remaining(foreign), foreign, "after a download")
    // The sweep went to its end both times.
    assert.deepEqual(logged.mock.calls.map(call => call.arguments), [])
})

// Downloads a file to its end on the connection an agent keeps open between two requests.
const downloadWith = (agent, file) => within(new Promise((resolve, reject) => {
    const request = http.get(app.url + downloadRoute(file), { headers: bearer(), agent }, (response) => {
        const chunks = []
        response.on("error", reject)
        response.on("data", chunk => chunks.push(chunk))
        response.on("end", () => resolve({
            status: response.statusCode,
            bytes: Buffer.concat(chunks).length,
            onTheSameConnection: request.reusedSocket
        }))
    })
    request.on("error", reject)
}), "a download on a connection kept open")

// The delay is read when a download comes in: a test sets it for its own downloads only.
const withIdleDelay = (t) => {
    t.after(() => { delete process.env.DOWNLOAD_IDLE_TIMEOUT_S })
    return (value) => { process.env.DOWNLOAD_IDLE_TIMEOUT_S = value }
}

test("GET /api/db/download closes a download whose client stays idle for DOWNLOAD_IDLE_TIMEOUT_S, and no connection it has finished with", {
    skip: withoutDevFd
}, async (t) => {
    withIdleDelay(t)("1")
    const largeFile = await largeDatabase()
    const file = path.join(app.dataRoot, "kept-alive.db")
    const bytes = await placeDatabase(file)
    // The answers of the server live in this process: a spy on the method that sets their delay
    // hands them over, and their connections with them.
    const delays = t.mock.method(http.ServerResponse.prototype, "setTimeout")
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 })
    t.after(() => agent.destroy())
    const listeners = (socket) => Object.fromEntries(socket.eventNames().map(name => [name, socket.listenerCount(name)]))

    // A client downloads a file to its end and keeps the connection open.
    const first = await downloadWith(agent, file)
    assert.deepEqual(first, { status: 200, bytes: bytes.length, onTheSameConnection: false })
    assert.deepEqual(delays.mock.calls.map(call => call.arguments[0]), [1000])
    const connection = delays.mock.calls[0].this.req.socket
    const afterOneDownload = listeners(connection)
    // The delay the server gives to the connections it keeps open, a few seconds, has replaced
    // the one of the download.
    const { server } = connection
    const keepAliveTimeout = server.keepAliveTimeout
    assert.equal(keepAliveTimeout > 1000, true)
    await eventually(() => assert.equal(connection.timeout >= keepAliveTimeout, true, `${connection.timeout} ms`))
    // Without such a delay, the server leaves on a connection whatever its last answer has set.
    server.keepAliveTimeout = 0
    t.after(() => { server.keepAliveTimeout = keepAliveTimeout })
    const second = await downloadWith(agent, file)
    assert.deepEqual(second, { status: 200, bytes: bytes.length, onTheSameConnection: true })
    await eventually(() => assert.equal(connection.timeout, 0))
    assert.deepEqual(listeners(connection), afterOneDownload)

    // Another client asks for a large file and never reads it.
    const idle = await holdDownloads(largeFile, 1)
    try {
        const servedAt = Date.now()
        assert.deepEqual(idle.statuses, [200])

        await idle.closed({ timeout: 5000 })

        const idleFor = Date.now() - servedAt
        assert.equal(idleFor >= 900, true, `closed after ${idleFor} ms`)
        // What the client finds when it reads at last: the connection was closed before the end.
        const [response] = idle.responses
        response.on("error", () => {})
        const received = await within(new Promise((resolve) => {
            let length = 0
            response.on("data", (chunk) => { length += chunk.length })
            response.on("close", () => resolve(length))
        }), "the end of a download the server has closed")
        assert.equal(response.complete, false)
        assert.equal(received < fs.statSync(largeFile).size, true)
    } finally {
        await idle.release()
    }
    await assertTwoPlaces("after an idle client")

    // The first connection has been idle for longer than the delay: it is still there.
    const third = await downloadWith(agent, file)
    assert.deepEqual(third, { status: 200, bytes: bytes.length, onTheSameConnection: true })
})

test("GET /api/db/download keeps the default idle delay and logs a line when DOWNLOAD_IDLE_TIMEOUT_S is not a positive integer or exceeds what a timer takes", async (t) => {
    const setDelay = withIdleDelay(t)
    const logged = t.mock.method(console, "error", () => {})
    const delays = t.mock.method(http.ServerResponse.prototype, "setTimeout")
    const reports = () => logged.mock.calls.filter(call => /DOWNLOAD_IDLE_TIMEOUT_S/.test(String(call.arguments[0]))).length
    const file = path.join(app.dataRoot, "delayed.db")
    await placeDatabase(file)
    const delayOfADownload = async () => {
        const response = await download(file)
        await response.arrayBuffer()
        assert.equal(response.status, 200)
        return delays.mock.calls.at(-1)?.arguments[0]
    }

    // The last one is a positive integer, one second beyond the longest delay a timer of Node
    // takes, 2147483647 ms: Node would cut it down to that and warn at each download.
    for (const [index, value] of ["abc", "0", "-5", "1.5", "1e3", "2 s", "2147484"].entries()) {
        setDelay(value)

        assert.equal(await delayOfADownload(), 120000, value)
        assert.equal(reports(), index + 1, value)
    }
    setDelay("7")
    assert.equal(await delayOfADownload(), 7000)
    // The longest delay accepted.
    setDelay("2147483")
    assert.equal(await delayOfADownload(), 2147483000)
    delete process.env.DOWNLOAD_IDLE_TIMEOUT_S
    assert.equal(await delayOfADownload(), 120000)
    // Neither a valid value nor a missing one is reported, and each download has set one delay.
    assert.equal(reports(), 7)
    // Each line names the bound, which a positive integer may still break.
    assert.equal(logged.mock.calls.filter(call => /2147483 au plus/.test(String(call.arguments[0]))).length, 7)
    assert.equal(delays.mock.callCount(), 10)
    // An answer that sends no file sets none.
    assert.equal((await download(path.join(app.dataRoot, "missing.db"))).status, 404)
    assert.equal((await upload("delayed.txt", Buffer.from("not a database"))).status, 400)
    assert.equal(delays.mock.callCount(), 10)
})
