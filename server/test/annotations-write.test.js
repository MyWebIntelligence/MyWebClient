// File: server/test/annotations-write.test.js
// Characterization of the six other write routes: tagged contents (create, update, delete), the
// readable text of an expression, media and expressions.
// The tests freeze what the server does today, defects included. Each test runs on a fresh copy
// of the seeded database and reads the state the server left through a second connection.

import test, { after, afterEach, before, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { setTimeout as delay } from "node:timers/promises"
import { authed, connectFreshDb, openDb, startApp } from "./helpers.js"

let app
let db // second connection to the database the server writes

before(async () => { app = await startApp() })
after(() => app.stop())

beforeEach(async () => { db = await openDb(await connectFreshDb(app)) })
afterEach(() => db.close())

// With the token of an account of the given role, admin by default.
const get = async (route, role) => app.request(route, { headers: await authed(app, role) })
const post = async (route, json, role) => app.request(route, { method: "POST", json, headers: await authed(app, role) })

const assertAnswer = async (res, status, body) => {
    assert.equal(res.status, status)
    assert.deepEqual(await res.json(), body)
}

const ids = async (table) => (await db.all(`SELECT id FROM ${table} ORDER BY id`)).map(row => row.id)

const contentRows = () => db.all("SELECT id, tag_id, expression_id, text, from_char, to_char FROM taggedcontent ORDER BY id")

const links = () => db.all("SELECT source_id, target_id FROM expressionlink ORDER BY source_id, target_id")

const readableOf = (id) => db.get("SELECT readable, readable_at FROM expression WHERE id = ?", [id])

const seedContents = [
    { id: 1, tag_id: 2, expression_id: 1, text: "first excerpt", from_char: 4, to_char: 17 },
    { id: 2, tag_id: 3, expression_id: 1, text: "second excerpt", from_char: 35, to_char: 49 },
    { id: 3, tag_id: 2, expression_id: 2, text: "third excerpt", from_char: 20, to_char: 33 }
]

test("POST /api/tagContent answers 201 with the id of the new tagged content", async () => {
    const res = await post("/api/tagContent", { tagId: 4, expressionId: 2, text: "Another page", start: 0, end: 12 })

    await assertAnswer(res, 201, { id: 4, message: "Tagged content created successfully" })
    assert.deepEqual(await contentRows(), [
        ...seedContents,
        { id: 4, tag_id: 4, expression_id: 2, text: "Another page", from_char: 0, to_char: 12 }
    ])
})

test("POST /api/tagContent answers 201 for a user token", async () => {
    // Annotating is a right of the user role.
    const res = await post("/api/tagContent", { tagId: 4, expressionId: 2, text: "Another page", start: 0, end: 12 }, "user")

    await assertAnswer(res, 201, { id: 4, message: "Tagged content created successfully" })
    assert.deepEqual(await ids("taggedcontent"), [1, 2, 3, 4])
})

test("POST /api/tagContent accepts inverted bounds (defect CLI-033)", async () => {
    const res = await post("/api/tagContent", { tagId: 4, expressionId: 2, text: "Another page", start: 12, end: 0 })

    await assertAnswer(res, 201, { id: 4, message: "Tagged content created successfully" })
    assert.deepEqual(await contentRows(), [
        ...seedContents,
        { id: 4, tag_id: 4, expression_id: 2, text: "Another page", from_char: 12, to_char: 0 }
    ])
})

test("POST /api/tagContent answers 500 with a request id and no SQLite message", async (t) => {
    t.mock.method(console, "error", () => {})
    // An unknown tag: SQLite refuses the row on its foreign key (defect CLI-027 fixed).
    const res = await post("/api/tagContent", { tagId: 99, expressionId: 2, text: "Another page", start: 0, end: 12 })

    assert.equal(res.status, 500)
    const { request_id: requestId, ...body } = await res.json()
    assert.deepEqual(body, { error: "Database error in setTaggedContent" })
    assert.match(requestId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    assert.deepEqual(await contentRows(), seedContents)
})

test("POST /api/tagContent answers 400 without end", async () => {
    const res = await post("/api/tagContent", { tagId: 4, expressionId: 2, text: "Another page", start: 0 })

    await assertAnswer(res, 400, { error: "Missing required parameters: tagId, expressionId, text, start, end" })
    assert.deepEqual(await contentRows(), seedContents)
})

test("POST /api/updateTagContent changes the tag and the text and leaves the bounds (defect CLI-034)", async () => {
    // The new text is the slice [0, 30) of the readable text; the row keeps the bounds [4, 17).
    const res = await post("/api/updateTagContent", { contentId: 1, tagId: 3, text: "The first excerpt comes before" })

    await assertAnswer(res, 200, true)
    assert.deepEqual(await contentRows(), [
        { id: 1, tag_id: 3, expression_id: 1, text: "The first excerpt comes before", from_char: 4, to_char: 17 },
        ...seedContents.slice(1)
    ])
})

test("POST /api/updateTagContent answers 404 for an unknown tagged content", async () => {
    const res = await post("/api/updateTagContent", { contentId: 99, tagId: 3, text: "first excerpt" })

    await assertAnswer(res, 404, { error: "TaggedContent with id 99 not found." })
    assert.deepEqual(await contentRows(), seedContents)
})

test("POST /api/deleteTaggedContent deletes the tagged content", async () => {
    const res = await post("/api/deleteTaggedContent", { id: 1 })

    await assertAnswer(res, 200, true)
    assert.deepEqual(await contentRows(), seedContents.slice(1))
})

test("POST /api/deleteTaggedContent answers 404 for an unknown tagged content", async () => {
    const res = await post("/api/deleteTaggedContent", { id: 99 })

    await assertAnswer(res, 404, { error: "TaggedContent with id 99 not found." })
    assert.deepEqual(await contentRows(), seedContents)
})

// Designations a deletion refuses with 400 before it touches the database. parseInt read "1abc"
// and 1.5 as 1, and an array as its first element.
const malformedIds = [0, -1, 1.5, "abc", "1abc", "", null, [], [1, "x"], [0], { id: 1 }]
const missingId = { error: "Missing required parameter: id" }

// A POST without any body: the server reads an empty one.
const postWithoutBody = async (route) => app.request(route, { method: "POST", headers: await authed(app) })

test("POST /api/deleteTaggedContent answers 400 for an id that is not a positive integer and deletes nothing", async () => {
    for (const id of [[1], [1, 2], ...malformedIds]) {
        await assertAnswer(await post("/api/deleteTaggedContent", { id }), 400, { error: "Invalid parameter: id must be a positive integer" })
    }
    await assertAnswer(await postWithoutBody("/api/deleteTaggedContent"), 400, missingId)
    assert.deepEqual(await contentRows(), seedContents)
})

test("POST /api/deleteTaggedContent accepts an id written as a string of digits", async () => {
    await assertAnswer(await post("/api/deleteTaggedContent", { id: "2" }), 200, true)
    assert.deepEqual(await contentRows(), [seedContents[0], seedContents[2]])
})

test("GET /api/deleteTaggedContent answers 404 and deletes nothing", async () => {
    const res = await get("/api/deleteTaggedContent?id=1")

    // The answer of the API fallback: no handler of the route has run.
    await assertAnswer(res, 404, { error: "Route d'API inconnue" })
    assert.deepEqual(await contentRows(), seedContents)
})

test("POST /api/readable writes the text and an ISO readable_at (defect CLI-036)", async () => {
    const content = "# Bravo page\n\nRewritten text."
    const sent = new Date().toISOString()
    const res = await post("/api/readable", { id: 3, content })
    const answered = new Date().toISOString()

    await assertAnswer(res, 200, true)
    const row = await readableOf(3)
    assert.equal(row.readable, content)
    // The seeded dates read "2026-01-05 10:02:00"; the server writes the T, the milliseconds and the Z.
    assert.match(row.readable_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    assert.ok(sent <= row.readable_at && row.readable_at <= answered, row.readable_at)
})

test("POST /api/readable answers 404 for an unknown expression", async () => {
    const res = await post("/api/readable", { id: 99, content: "Rewritten text." })

    await assertAnswer(res, 404, { error: "Expression with id 99 not found for saving readable content." })
})

test("POST /api/readable answers 400 without content", async () => {
    const res = await post("/api/readable", { id: 3 })

    await assertAnswer(res, 400, { error: "Missing required parameters: id and content" })
    assert.deepEqual(await readableOf(3), { readable: null, readable_at: null })
})

test("POST /api/deleteMedia deletes the media of the expression", async () => {
    const res = await post("/api/deleteMedia", { url: "https://site-b.example.invalid/img/one.png", expressionId: 1 })

    await assertAnswer(res, 200, true)
    assert.deepEqual(await ids("media"), [2, 3])
})

test("POST /api/deleteMedia answers 404 when the URL differs", async () => {
    const res = await post("/api/deleteMedia", { url: "https://site-b.example.invalid/img/absent.png", expressionId: 1 })

    await assertAnswer(res, 404, { error: "Media not found for deletion." })
    assert.deepEqual(await ids("media"), [1, 2, 3])
})

test("POST /api/deleteExpression answers 403 for a user token and deletes nothing", async () => {
    const res = await post("/api/deleteExpression", { id: 1 }, "user")

    await assertAnswer(res, 403, { error: "Accès réservé au rôle admin" })
    // A deletion of the admin role, asked once the refusal is answered. The server answers it
    // once its transaction has committed: the state read then is final.
    await assertAnswer(await post("/api/deleteExpression", { id: 6 }), 200, { deleted: 1, taggedContentDeleted: 0 })
    assert.deepEqual(await ids("expression"), [1, 2, 3, 4, 5])
})

test("GET /api/deleteExpression answers 404 and deletes nothing", async () => {
    const res = await get("/api/deleteExpression?id=1")

    // The answer of the API fallback: no handler of the route has run.
    await assertAnswer(res, 404, { error: "Route d'API inconnue" })
    assert.deepEqual(await ids("expression"), [1, 2, 3, 4, 5, 6])
})

test("POST /api/deleteExpression answers after the commit with the deleted counts", async () => {
    // The test holds the write lock: the server can neither delete nor answer before it is released.
    await db.run("BEGIN IMMEDIATE")
    let answered = false
    const res = post("/api/deleteExpression", { id: 1 }).then((response) => {
        answered = true
        return response
    })
    await delay(300)
    assert.equal(answered, false, "the server answered while the write lock was held")
    assert.deepEqual(await ids("expression"), [1, 2, 3, 4, 5, 6])
    await db.run("ROLLBACK")

    // The answer counts the expression and the tagged contents of its cascade; when it comes, the
    // expression and every row that depends on it are gone.
    await assertAnswer(await res, 200, { deleted: 1, taggedContentDeleted: 2 })
    assert.deepEqual(await ids("expression"), [2, 3, 4, 5, 6])
    assert.deepEqual(await ids("media"), [3])
    assert.deepEqual(await links(), [{ source_id: 2, target_id: 3 }])
    assert.deepEqual(await ids("taggedcontent"), [3])
})

test("POST /api/deleteExpression dryRun reports the counts and deletes nothing", async () => {
    const res = await post("/api/deleteExpression", { id: [1, 2], dryRun: true })

    await assertAnswer(res, 200, { deleted: 2, taggedContentDeleted: 3 })
    // A dry run asked by anything but a boolean is refused: it is never read as a deletion.
    await assertAnswer(await post("/api/deleteExpression", { id: [1, 2], dryRun: "true" }), 400, { error: "Invalid parameter: dryRun must be a boolean" })
    assert.deepEqual(await ids("expression"), [1, 2, 3, 4, 5, 6])
    assert.deepEqual(await ids("media"), [1, 2, 3])
    assert.deepEqual(await links(), [{ source_id: 1, target_id: 2 }, { source_id: 2, target_id: 3 }])
    assert.deepEqual(await contentRows(), seedContents)
})

test("POST /api/deleteExpression answers 409 and deletes nothing on a schema without cascade clauses", async () => {
    await db.close()
    db = await openDb(await connectFreshDb(app, { cascade: false }))

    const res = await post("/api/deleteExpression", { id: 1 })

    await assertAnswer(res, 409, { error: "Deletion refused: the foreign keys of taggedcontent, media, expressionlink to expression are not ON DELETE CASCADE" })
    assert.deepEqual(await ids("expression"), [1, 2, 3, 4, 5, 6])
    assert.deepEqual(await ids("media"), [1, 2, 3])
    assert.deepEqual(await links(), [{ source_id: 1, target_id: 2 }, { source_id: 2, target_id: 3 }])
    assert.deepEqual(await contentRows(), seedContents)
})

test("POST /api/deleteExpression answers 404 when no expression matches", async () => {
    const res = await post("/api/deleteExpression", { id: [98, 99] })

    await assertAnswer(res, 404, { error: "No expression matches the given id(s)" })
    assert.deepEqual(await ids("expression"), [1, 2, 3, 4, 5, 6])
    assert.deepEqual(await ids("media"), [1, 2, 3])
    assert.deepEqual(await links(), [{ source_id: 1, target_id: 2 }, { source_id: 2, target_id: 3 }])
})

test("POST /api/deleteExpression deletes every expression of an id array", async () => {
    const res = await post("/api/deleteExpression", { id: [1, 2] })

    await assertAnswer(res, 200, { deleted: 2, taggedContentDeleted: 3 })
    assert.deepEqual(await ids("expression"), [3, 4, 5, 6])
    assert.deepEqual(await ids("media"), [])
    assert.deepEqual(await links(), [])
    assert.deepEqual(await ids("taggedcontent"), [])
})

test("POST /api/deleteExpression answers 400 without id", async () => {
    const res = await post("/api/deleteExpression", {})

    await assertAnswer(res, 400, { error: "Missing required parameter: id" })
    assert.deepEqual(await ids("expression"), [1, 2, 3, 4, 5, 6])
})

test("POST /api/deleteExpression answers 400 for an id that is neither a positive integer nor a non-empty array of them, and deletes nothing", async () => {
    const invalid = { error: "Invalid parameter: id must be a positive integer or a non-empty array of positive integers" }
    for (const id of malformedIds) {
        await assertAnswer(await post("/api/deleteExpression", { id }), 400, invalid)
    }
    await assertAnswer(await postWithoutBody("/api/deleteExpression"), 400, missingId)
    // A deletion asked last answers once its transaction has committed: the state read then shows
    // that none of the refused ones has deleted anything.
    await assertAnswer(await post("/api/deleteExpression", { id: 6 }), 200, { deleted: 1, taggedContentDeleted: 0 })
    assert.deepEqual(await ids("expression"), [1, 2, 3, 4, 5])
})

test("POST /api/deleteExpression accepts ids written as strings of digits", async () => {
    await assertAnswer(await post("/api/deleteExpression", { id: ["5", 6] }), 200, { deleted: 2, taggedContentDeleted: 0 })
    assert.deepEqual(await ids("expression"), [1, 2, 3, 4])
})
