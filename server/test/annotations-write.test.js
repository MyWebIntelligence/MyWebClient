// File: server/test/annotations-write.test.js
// Characterization of the five other write routes: tagged contents (create, update, delete), the
// readable text of an expression and expressions; the former route of a media deletion is gone.
// The tests freeze what the server does today, defects included. Each test runs on a fresh copy
// of the seeded database and reads the state the server left through a second connection.

import test, { after, afterEach, before, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { setTimeout as delay } from "node:timers/promises"
import { authed, connectFreshDb, openDb, startApp } from "./helpers.js"
import { engineTimestamp } from "../src/annotationRules.js"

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

test("POST /api/tagContent answers 400 for inverted or negative bounds", async () => {
    // Inverted bounds were stored as received (defect CLI-033). Equal bounds are allowed.
    const invalid = { error: "Invalid parameters: start and end must not be negative, and start must not exceed end" }
    for (const [start, end] of [[12, 0], [-1, 12], [0, -1], [-12, -1]]) {
        const res = await post("/api/tagContent", { tagId: 4, expressionId: 2, text: "Another page", start, end })
        await assertAnswer(res, 400, invalid)
    }
    assert.deepEqual(await contentRows(), seedContents)
})

test("POST /api/tagContent answers 404 for an unknown tag or expression", async () => {
    // An unknown tag reached the INSERT, which SQLite refused on its foreign key (500): the server
    // reads the tag and the expression first, and says which one is missing.
    const unknownTag = await post("/api/tagContent", { tagId: 99, expressionId: 2, text: "Another page", start: 0, end: 12 })
    await assertAnswer(unknownTag, 404, { error: "Tag with id 99 not found." })
    const unknownExpression = await post("/api/tagContent", { tagId: 4, expressionId: 99, text: "Another page", start: 0, end: 12 })
    await assertAnswer(unknownExpression, 404, { error: "Expression with id 99 not found." })
    assert.deepEqual(await contentRows(), seedContents)
})

test("POST /api/tagContent answers 400 for an empty text", async () => {
    // A text that is not a string is refused alike.
    for (const text of ["", null, 42, ["Another page"]]) {
        const res = await post("/api/tagContent", { tagId: 4, expressionId: 2, text, start: 0, end: 0 })
        await assertAnswer(res, 400, { error: "Invalid parameter: text must be a non-empty string" })
    }
    assert.deepEqual(await contentRows(), seedContents)
})

test("POST /api/tagContent answers 400 when tag and expression belong to different lands", async () => {
    // Tag 4 belongs to land 1, expression 6 to land 2.
    const res = await post("/api/tagContent", { tagId: 4, expressionId: 6, text: "Foxtrot", start: 0, end: 7 })

    await assertAnswer(res, 400, { error: "Tag with id 4 and expression with id 6 belong to different lands." })
    assert.deepEqual(await contentRows(), seedContents)
})

test("POST /api/tagContent stores the unknown marker for a repeated text sent with 0 and 0", async () => {
    // The interface sends 0 and 0 when it cannot place the selection. "excerpt" is twice in the
    // readable text of expression 1: no position is exact, and -1 and -1 are stored.
    const repeated = await post("/api/tagContent", { tagId: 2, expressionId: 1, text: "excerpt", start: 0, end: 0 })
    await assertAnswer(repeated, 201, { id: 4, message: "Tagged content created successfully" })
    // A readable text with an emoji, one code point and two UTF-16 units, before the excerpts: the
    // repeated text sent with the UTF-16 bounds of its second occurrence, and a text that occurs
    // once sent with 0 and 0, are stored in code points.
    await db.run("UPDATE expression SET readable = ? WHERE id = 3", ["\u{1F642} A smile, then the excerpt, and the excerpt again."])
    const placed = await post("/api/tagContent", { tagId: 3, expressionId: 3, text: "excerpt", start: 38, end: 45 })
    await assertAnswer(placed, 201, { id: 5, message: "Tagged content created successfully" })
    const unique = await post("/api/tagContent", { tagId: 3, expressionId: 3, text: "smile", start: 0, end: 0 })
    await assertAnswer(unique, 201, { id: 6, message: "Tagged content created successfully" })

    assert.deepEqual(await contentRows(), [
        ...seedContents,
        { id: 4, tag_id: 2, expression_id: 1, text: "excerpt", from_char: -1, to_char: -1 },
        { id: 5, tag_id: 3, expression_id: 3, text: "excerpt", from_char: 37, to_char: 44 },
        { id: 6, tag_id: 3, expression_id: 3, text: "smile", from_char: 4, to_char: 9 }
    ])
})

test("POST /api/tagContent answers 400 without end", async () => {
    const res = await post("/api/tagContent", { tagId: 4, expressionId: 2, text: "Another page", start: 0 })

    await assertAnswer(res, 400, { error: "Missing required parameters: tagId, expressionId, text, start, end" })
    assert.deepEqual(await contentRows(), seedContents)
})

test("POST /api/updateTagContent changes the tag only", async () => {
    // A text sent with the tag is not read: the row keeps its text, the slice [4, 17) of the
    // readable text, which an update made a free field (defect CLI-034).
    const res = await post("/api/updateTagContent", { contentId: 1, tagId: 3, text: "The first excerpt comes before" })

    await assertAnswer(res, 200, true)
    assert.deepEqual(await contentRows(), [
        { id: 1, tag_id: 3, expression_id: 1, text: "first excerpt", from_char: 4, to_char: 17 },
        ...seedContents.slice(1)
    ])
    // No text is required.
    await assertAnswer(await post("/api/updateTagContent", { contentId: 2, tagId: 2 }), 200, true)
    assert.deepEqual(await contentRows(), [
        { id: 1, tag_id: 3, expression_id: 1, text: "first excerpt", from_char: 4, to_char: 17 },
        { id: 2, tag_id: 2, expression_id: 1, text: "second excerpt", from_char: 35, to_char: 49 },
        seedContents[2]
    ])
})

test("POST /api/updateTagContent answers 400 when the new tag belongs to another land", async () => {
    // Land 2 has no tag in the seed: tag 5 is added to it. Tagged content 1 is on expression 1, in
    // land 1. The text goes with the tag, as the interface sends it today.
    await db.run("INSERT INTO tag (id, land_id, parent_id, name, sorting, color) VALUES (5, 2, NULL, 'Places', 0, '#123456')")
    const res = await post("/api/updateTagContent", { contentId: 1, tagId: 5, text: "first excerpt" })

    await assertAnswer(res, 400, { error: "Tag with id 5 and tagged content with id 1 belong to different lands." })
    assert.deepEqual(await contentRows(), seedContents)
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

test("POST /api/readable writes readable_at in the engine format", async () => {
    const content = "# Bravo page\n\nRewritten text."
    const sent = engineTimestamp(new Date())
    const res = await post("/api/readable", { id: 3, content })
    const answered = engineTimestamp(new Date())

    // Expression 3 has no tagged content.
    await assertAnswer(res, 200, { saved: true, relevanceStale: true, unmatchedTaggedContent: [] })
    const row = await readableOf(3)
    assert.equal(row.readable, content)
    // The form the engine writes, local time and six digits of fraction; the server wrote the ISO
    // form, with the T, three digits and the Z (defect CLI-036).
    assert.match(row.readable_at, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{6}$/)
    assert.ok(sent <= row.readable_at && row.readable_at <= answered, row.readable_at)
})

test("POST /api/readable reports stale relevance and the unmatched tagged content", async () => {
    // Tagged content 4 is marked unknown, as POST /api/tagContent stores a repeated text: still
    // repeated in the new text, it stays unknown and is listed with the excerpt that left.
    await db.run("INSERT INTO taggedcontent (id, tag_id, expression_id, text, from_char, to_char) VALUES (4, 3, 1, 'excerpt', -1, -1)")
    const res = await post("/api/readable", { id: 1, content: "The first excerpt stays; the other excerpt left." })

    await assertAnswer(res, 200, { saved: true, relevanceStale: true, unmatchedTaggedContent: [2, 4] })
})

test("POST /api/readable realigns or marks the positions of the expression extracts", async () => {
    // Tagged content 4 is the first "excerpt" of the seeded text of expression 1, at [10, 17).
    await db.run("INSERT INTO taggedcontent (id, tag_id, expression_id, text, from_char, to_char) VALUES (4, 3, 1, 'excerpt', 10, 17)")
    // An emoji at the head of the new text, one code point and two UTF-16 units: "first excerpt"
    // moves to [17, 30) in code points, [18, 31) in UTF-16 units; "second excerpt" is gone;
    // "excerpt" is there twice, and [10, 17) no longer gives it back.
    const content = "\u{1F642} Rewritten: the first excerpt now comes after an excerpt of another kind."
    const res = await post("/api/readable", { id: 1, content })

    assert.equal(res.status, 200)
    assert.equal((await readableOf(1)).readable, content)
    // The texts stay; tagged content 3, of expression 2, does not move.
    assert.deepEqual(await contentRows(), [
        { id: 1, tag_id: 2, expression_id: 1, text: "first excerpt", from_char: 17, to_char: 30 },
        { id: 2, tag_id: 3, expression_id: 1, text: "second excerpt", from_char: -1, to_char: -1 },
        seedContents[2],
        { id: 4, tag_id: 3, expression_id: 1, text: "excerpt", from_char: -1, to_char: -1 }
    ])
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

test("POST /api/readable answers 400 for a content that is not a text and keeps the stored one", async () => {
    // Such a content was written, then stopped the server process (E7).
    const stored = await readableOf(1)
    for (const content of [42, null, true, ["text"], { text: "Rewritten text." }]) {
        const res = await post("/api/readable", { id: 1, content })
        await assertAnswer(res, 400, { error: "Invalid parameter: content must be a string" })
    }
    assert.deepEqual(await readableOf(1), stored)
    assert.deepEqual(await contentRows(), seedContents)
    // An empty text is a text: it is written, and no extract stays in it.
    const emptied = await post("/api/readable", { id: 1, content: "" })
    await assertAnswer(emptied, 200, { saved: true, relevanceStale: true, unmatchedTaggedContent: [1, 2] })
    assert.equal((await readableOf(1)).readable, "")
})

// The deletion of a media is withdrawn (CLI-037): past the token guard, its former path is an
// unknown route under the API prefix, whatever the database the request names.
test("POST /api/deleteMedia answers 404 with a token", async () => {
    const res = await post("/api/deleteMedia", { url: "https://site-b.example.invalid/img/one.png", expressionId: 1 })

    await assertAnswer(res, 404, { error: "Route d'API inconnue" })
})

test("POST /api/deleteMedia leaves the media row in place", async () => {
    // A media of the expression, which the former route deleted
    const res = await post("/api/deleteMedia", { url: "https://site-b.example.invalid/img/one.png", expressionId: 1 })

    assert.deepEqual(await ids("media"), [1, 2, 3])
    assert.equal(res.status, 404)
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
