// File: server/test/tags-write.test.js
// Characterization of the two tag write routes, POST /api/tags and POST /api/updateTag.
// The tests freeze what the server does today, defects included. Each test runs on a fresh copy
// of the seeded database and reads the state the server left through a second connection.

import test, { after, afterEach, before, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { authed, connectFreshDb, openDb, startApp } from "./helpers.js"

let app
let db // second connection to the database the server writes

before(async () => { app = await startApp() })
after(() => app.stop())

beforeEach(async () => { db = await openDb(await connectFreshDb(app)) })
afterEach(() => db.close())

const post = async (route, json) => app.request(route, { method: "POST", json, headers: await authed(app) })

const assertAnswer = async (res, status, body) => {
    assert.equal(res.status, status)
    assert.deepEqual(await res.json(), body)
}

const tagRows = () => db.all("SELECT id, land_id, parent_id, name, sorting, color FROM tag ORDER BY id")

const taggedContentIds = async () => (await db.all("SELECT id FROM taggedcontent ORDER BY id")).map(row => row.id)

// The seeded tags of land 1, as rows and as the tree the interface sends back.
const seedRows = [
    { id: 1, land_id: 1, parent_id: null, name: "Actors", sorting: 0, color: "#ff0000" },
    { id: 2, land_id: 1, parent_id: 1, name: "Institutions", sorting: 0, color: "#00ff00" },
    { id: 3, land_id: 1, parent_id: 1, name: "Citizens", sorting: 1, color: "#0000ff" },
    { id: 4, land_id: 1, parent_id: null, name: "Themes", sorting: 1, color: "#999999" }
]
const seedTree = () => [
    { id: 1, name: "Actors", color: "#ff0000", children: [
        { id: 2, name: "Institutions", color: "#00ff00", children: [] },
        { id: 3, name: "Citizens", color: "#0000ff", children: [] }
    ] },
    { id: 4, name: "Themes", color: "#999999", children: [] }
]

test("POST /api/tags updates the name, order and parent of existing tags", async () => {
    const res = await post("/api/tags", {
        landId: 1,
        tags: [
            { id: 4, name: "Topics", color: "#999999", children: [
                { id: 3, name: "Citizens", color: "#0000ff", children: [] }
            ] },
            { id: 1, name: "Actors", color: "#ff0000", children: [
                { id: 2, name: "Institutions", color: "#00ff00", children: [] }
            ] }
        ]
    })

    await assertAnswer(res, 200, true)
    assert.deepEqual(await tagRows(), [
        { id: 1, land_id: 1, parent_id: null, name: "Actors", sorting: 1, color: "#ff0000" },
        { id: 2, land_id: 1, parent_id: 1, name: "Institutions", sorting: 0, color: "#00ff00" },
        { id: 3, land_id: 1, parent_id: 4, name: "Citizens", sorting: 0, color: "#0000ff" },
        { id: 4, land_id: 1, parent_id: null, name: "Topics", sorting: 0, color: "#999999" }
    ])
    assert.deepEqual(await taggedContentIds(), [1, 2, 3])
})

test("POST /api/tags inserts a new root tag", async () => {
    const res = await post("/api/tags", {
        landId: 1,
        tags: [...seedTree(), { name: "Places", color: "#123456", children: [] }]
    })

    await assertAnswer(res, 200, true)
    assert.deepEqual(await tagRows(), [
        ...seedRows,
        { id: 5, land_id: 1, parent_id: null, name: "Places", sorting: 2, color: "#123456" }
    ])
})

test("POST /api/tags attaches the child of a new tag to no parent (defect CLI-031)", async () => {
    const res = await post("/api/tags", {
        landId: 1,
        tags: [...seedTree(), { name: "Places", color: "#123456", children: [
            { name: "Cities", color: "#654321", children: [] }
        ] }]
    })

    await assertAnswer(res, 200, true)
    // The id of "Places" is not known yet when its child is inserted: "Cities" becomes a root tag.
    assert.deepEqual(await tagRows(), [
        ...seedRows,
        { id: 5, land_id: 1, parent_id: null, name: "Places", sorting: 2, color: "#123456" },
        { id: 6, land_id: 1, parent_id: null, name: "Cities", sorting: 0, color: "#654321" }
    ])
})

test("POST /api/tags deletes a tag missing from the tree with its tagged contents (defect CLI-030)", async () => {
    // Tag 2, which carries the tagged contents 1 and 3, is left out of the tree.
    const res = await post("/api/tags", {
        landId: 1,
        tags: [
            { id: 1, name: "Actors", color: "#ff0000", children: [
                { id: 3, name: "Citizens", color: "#0000ff", children: [] }
            ] },
            { id: 4, name: "Themes", color: "#999999", children: [] }
        ]
    })

    await assertAnswer(res, 200, true)
    assert.deepEqual(await tagRows(), [
        seedRows[0],
        { id: 3, land_id: 1, parent_id: 1, name: "Citizens", sorting: 0, color: "#0000ff" },
        seedRows[3]
    ])
    assert.deepEqual(await taggedContentIds(), [2])
})

test("POST /api/tags empties the land when the tree is empty", async () => {
    const res = await post("/api/tags", { landId: 1, tags: [] })

    await assertAnswer(res, 200, true)
    assert.deepEqual(await tagRows(), [])
    assert.deepEqual(await taggedContentIds(), [])
})

test("POST /api/tags answers true when the insert of a tag without color fails", async () => {
    const res = await post("/api/tags", {
        landId: 1,
        tags: [...seedTree(), { name: "Places", children: [] }]
    })

    await assertAnswer(res, 200, true)
    assert.deepEqual(await tagRows(), seedRows)
})

test("POST /api/tags answers 400 without tags", async () => {
    const res = await post("/api/tags", { landId: 1 })

    await assertAnswer(res, 400, { error: "Missing required parameters: landId and tags" })
    assert.deepEqual(await tagRows(), seedRows)
})

test("POST /api/updateTag renames and recolors a tag", async () => {
    const res = await post("/api/updateTag", { id: 4, name: "Topics", color: "#123456" })

    await assertAnswer(res, 200, true)
    assert.deepEqual(await tagRows(), [
        ...seedRows.slice(0, 3),
        { id: 4, land_id: 1, parent_id: null, name: "Topics", sorting: 1, color: "#123456" }
    ])
})

test("POST /api/updateTag answers 404 for an unknown tag", async () => {
    const res = await post("/api/updateTag", { id: 99, name: "Ghost", color: "#123456" })

    await assertAnswer(res, 404, { error: "Tag with id 99 not found." })
    assert.deepEqual(await tagRows(), seedRows)
})

test("POST /api/updateTag answers 400 without color", async () => {
    const res = await post("/api/updateTag", { id: 4, name: "Topics" })

    await assertAnswer(res, 400, { error: "Missing required parameters: id, name, and color" })
    assert.deepEqual(await tagRows(), seedRows)
})
