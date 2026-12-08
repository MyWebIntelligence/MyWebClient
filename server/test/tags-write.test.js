// File: server/test/tags-write.test.js
// The three tag write routes, POST /api/tags, POST /api/updateTag and POST /api/deleteTag: what
// they write, and what they refuse without writing; and the tree of GET /api/tags that POST
// /api/tags takes back. Each test runs on a fresh copy of the seeded database and reads the state
// the server left through a second connection.

import test, { after, afterEach, before, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { authed, connectFreshDb, openDb, startApp } from "./helpers.js"

let app
let db // second connection to the database the server writes

before(async () => { app = await startApp() })
after(() => app.stop())

beforeEach(async () => { db = await openDb(await connectFreshDb(app)) })
afterEach(() => db.close())

// With the token of an account of the given role, admin by default.
const post = async (route, json, role) => app.request(route, { method: "POST", json, headers: await authed(app, role) })

const assertAnswer = async (res, status, body) => {
    assert.equal(res.status, status)
    assert.deepEqual(await res.json(), body)
}

const tagRows = () => db.all("SELECT id, land_id, parent_id, name, sorting, color FROM tag ORDER BY id")

const taggedContentIds = async () => (await db.all("SELECT id FROM taggedcontent ORDER BY id")).map(row => row.id)

// The refusal of a tree that does not carry exactly the tags of the land.
const outOfDate = (missing, unknown) => ({
    error: "The tree does not carry exactly the tags of the land: reload it",
    missing,
    unknown
})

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

test("POST /api/tags creates a three level tree with the right parents", async () => {
    const tree = seedTree()
    tree[1].children.push({ name: "Economy", color: "#00AA00", children: [] })
    const res = await post("/api/tags", {
        landId: 1,
        tags: [...tree, { name: "Places", color: "#123456", children: [
            { name: "Cities", color: "#654321", children: [
                { name: "Districts", color: "#ABCDEF", children: [] }
            ] }
        ] }]
    })

    await assertAnswer(res, 200, true)
    // Written in the order of the tree, a tag before its children: the id of each new tag is the
    // parent of its children. A color is stored as it was sent.
    assert.deepEqual(await tagRows(), [
        ...seedRows,
        { id: 5, land_id: 1, parent_id: 4, name: "Economy", sorting: 0, color: "#00AA00" },
        { id: 6, land_id: 1, parent_id: null, name: "Places", sorting: 2, color: "#123456" },
        { id: 7, land_id: 1, parent_id: 6, name: "Cities", sorting: 0, color: "#654321" },
        { id: 8, land_id: 1, parent_id: 7, name: "Districts", sorting: 0, color: "#ABCDEF" }
    ])
})

test("POST /api/tags answers 409 and deletes nothing when the tree misses a tag of the land", async () => {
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

    await assertAnswer(res, 409, outOfDate([2], []))
    assert.deepEqual(await tagRows(), seedRows)
    assert.deepEqual(await taggedContentIds(), [1, 2, 3])
})

test("POST /api/tags answers 409 for an empty tree on a land with tags", async () => {
    const res = await post("/api/tags", { landId: 1, tags: [] })

    await assertAnswer(res, 409, outOfDate([1, 2, 3, 4], []))
    assert.deepEqual(await tagRows(), seedRows)
    assert.deepEqual(await taggedContentIds(), [1, 2, 3])
})

test("POST /api/tags answers 409 for an identifier unknown to the land", async () => {
    // Tag 5 belongs to land 2; no tag has the id 99.
    await db.run("INSERT INTO tag (id, land_id, parent_id, name, sorting, color) VALUES (5, 2, NULL, 'Elsewhere', 0, '#abcdef')")
    const before = await tagRows()
    const res = await post("/api/tags", {
        landId: 1,
        tags: [
            ...seedTree(),
            { id: 5, name: "Elsewhere", color: "#abcdef", children: [] },
            { id: 99, name: "Ghost", color: "#123456", children: [] }
        ]
    })

    await assertAnswer(res, 409, outOfDate([], [5, 99]))
    assert.deepEqual(await tagRows(), before)
})

test("GET /api/tags lists at the first level the tags of the land that no root reaches", async () => {
    // States an older version could leave, out of reach of the roots of land 1: a cycle (tags 1
    // and 2 each under the other, tag 3 under tag 1), tag 6 under tag 5 of land 2, and tag 7 under
    // a tag that does not exist.
    await db.run("UPDATE tag SET parent_id = 2 WHERE id = 1")
    await db.run("INSERT INTO tag (id, land_id, parent_id, name, sorting, color) VALUES (5, 2, NULL, 'Elsewhere', 0, '#abcdef'), (6, 1, 5, 'Lost', 0, '#123456')")
    await db.run("PRAGMA foreign_keys = OFF")
    await db.run("INSERT INTO tag (id, land_id, parent_id, name, sorting, color) VALUES (7, 1, 99, 'Orphan', 0, '#654321')")
    await db.run("PRAGMA foreign_keys = ON")

    const res = await app.request("/api/tags?landId=1", { headers: await authed(app) })
    const tree = await res.json()

    // After the roots, in the order of their rank then of their id, each without parent and with
    // its name as its path.
    const firstLevel = (row) => ({ ...row, parent_id: null, path: row.name, children: [], expanded: true })
    assert.deepEqual({ status: res.status, body: tree }, {
        status: 200,
        body: [
            firstLevel(seedRows[3]),
            firstLevel(seedRows[0]),
            firstLevel(seedRows[1]),
            firstLevel({ id: 6, land_id: 1, name: "Lost", sorting: 0, color: "#123456" }),
            firstLevel({ id: 7, land_id: 1, name: "Orphan", sorting: 0, color: "#654321" }),
            firstLevel(seedRows[2])
        ]
    })
    // The next gesture sends that tree back: the land is no longer refused, and each tag gets the
    // parent and the rank the tree gives it.
    await assertAnswer(await post("/api/tags", { landId: 1, tags: tree }), 200, true)
    assert.deepEqual(await tagRows(), [
        { ...seedRows[0], sorting: 1 },
        { ...seedRows[1], parent_id: null, sorting: 2 },
        { ...seedRows[2], parent_id: null, sorting: 5 },
        { ...seedRows[3], sorting: 0 },
        { id: 5, land_id: 2, parent_id: null, name: "Elsewhere", sorting: 0, color: "#abcdef" },
        { id: 6, land_id: 1, parent_id: null, name: "Lost", sorting: 3, color: "#123456" },
        { id: 7, land_id: 1, parent_id: null, name: "Orphan", sorting: 4, color: "#654321" }
    ])
})

test("POST /api/tags answers 400 and writes nothing for an invalid tag", async () => {
    const res = await post("/api/tags", {
        landId: 1,
        tags: [...seedTree(), { name: "Places", children: [] }]
    })

    await assertAnswer(res, 400, { error: "Invalid tag tree", errors: [{ path: [2], rule: "color" }] })
    assert.deepEqual(await tagRows(), seedRows)
})

test("POST /api/tags answers 400 and writes nothing for tags or children that are not a list, and the server stays up", async () => {
    const tree = seedTree()
    tree[1].children = "Places"
    for (const [tags, errors] of [[1, [{ path: [], rule: "children" }]], [tree, [{ path: [1], rule: "children" }]]]) {
        const res = await post("/api/tags", { landId: 1, tags })
        assert.deepEqual({ status: res.status, body: await res.json() }, { status: 400, body: { error: "Invalid tag tree", errors } })
    }

    assert.deepEqual(await tagRows(), seedRows)
    // The server still answers.
    const res = await app.request("/api/tags?landId=1", { headers: await authed(app) })
    assert.equal(res.status, 200)
})

test("POST /api/tags answers 500 when the tag table lacks a column, and the server stays up", async (t) => {
    await db.run("ALTER TABLE tag DROP COLUMN color")
    const state = () => db.all("SELECT id, land_id, parent_id, name, sorting FROM tag ORDER BY id")
    const before = await state()
    const logged = t.mock.method(console, "error", () => {})
    // A tree that writes if it can: a renamed tag and a new one.
    const tree = seedTree()
    tree[1].name = "Topics"
    const res = await post("/api/tags", { landId: 1, tags: [...tree, { name: "Places", color: "#123456", children: [] }] })

    const { request_id: requestId, ...body } = await res.json()
    assert.deepEqual({ status: res.status, body }, { status: 500, body: { error: "Database error in setTags" } })
    // The message of SQLite goes to the log only, under the id of the answer.
    const lines = logged.mock.calls.map(call => call.arguments.join(" "))
    assert.ok(lines.some(line => line.includes(requestId) && line.includes("SQLITE_ERROR")), lines.join("\n"))
    assert.deepEqual(await state(), before)
    // The server still answers.
    assert.equal((await app.request("/api/lands", { headers: await authed(app) })).status, 200)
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
    // The tag is looked up before its fields are checked: invalid fields change nothing
    await assertAnswer(await post("/api/updateTag", { id: 99, name: " ", color: "red" }), 404, { error: "Tag with id 99 not found." })
    assert.deepEqual(await tagRows(), seedRows)
})

test("POST /api/updateTag answers 400 for a blank name or a malformed color", async () => {
    for (const [fields, errors] of [
        [{ name: " \u00a0", color: "#123456" }, [{ rule: "name" }]],
        [{ name: "Topics", color: "#12345g" }, [{ rule: "color" }]],
        [{ name: "", color: "red" }, [{ rule: "name" }, { rule: "color" }]]
    ]) {
        const res = await post("/api/updateTag", { id: 4, ...fields })
        assert.deepEqual({ status: res.status, body: await res.json() }, { status: 400, body: { error: "Invalid tag fields", errors } }, JSON.stringify(fields))
    }

    assert.deepEqual(await tagRows(), seedRows)
})

test("POST /api/updateTag answers 400 without color", async () => {
    const res = await post("/api/updateTag", { id: 4, name: "Topics" })

    await assertAnswer(res, 400, { error: "Missing required parameters: id, name, and color" })
    assert.deepEqual(await tagRows(), seedRows)
})

test("POST /api/updateTag changes the color of a tag whose stored name is blank, and still refuses a new blank name", async () => {
    // Values an older version stored unchecked: a blank name on tag 3, and on tag 4 the color the
    // color picker gives for black at alpha 0.
    await db.run("UPDATE tag SET name = '' WHERE id = 3")
    await db.run("UPDATE tag SET color = 'transparent' WHERE id = 4")

    // A stored value sent back as it is passes unchecked: each field is repaired on its own.
    await assertAnswer(await post("/api/updateTag", { id: 3, name: "", color: "#123456" }), 200, true)
    await assertAnswer(await post("/api/updateTag", { id: 4, name: "Topics", color: "transparent" }), 200, true)
    const repaired = [
        seedRows[0],
        seedRows[1],
        { ...seedRows[2], name: "", color: "#123456" },
        { ...seedRows[3], name: "Topics", color: "transparent" }
    ]
    assert.deepEqual(await tagRows(), repaired)
    // A value that changes is checked: another blank name, on the blank tag as on a named one.
    for (const [id, name] of [[3, " "], [2, ""]]) {
        const res = await post("/api/updateTag", { id, name, color: "#123456" })
        assert.deepEqual({ status: res.status, body: await res.json() }, { status: 400, body: { error: "Invalid tag fields", errors: [{ rule: "name" }] } }, JSON.stringify({ id, name }))
    }
    assert.deepEqual(await tagRows(), repaired)
})

test("POST /api/tags saves a tree whose stored tags keep invalid stored values, and still refuses a new invalid value", async () => {
    // Values an older version stored unchecked: a blank name on tags 3 and 4.
    await db.run("UPDATE tag SET name = '' WHERE id IN (3, 4)")
    const tree = seedTree()
    tree[0].children[1].name = ""
    tree[1].name = ""

    // Sent back as they are, the stored values pass unchecked: tag 2 is renamed, then a tag added.
    tree[0].children[0].name = "Agencies"
    await assertAnswer(await post("/api/tags", { landId: 1, tags: tree }), 200, true)
    tree.push({ name: "Places", color: "#123456", children: [] })
    await assertAnswer(await post("/api/tags", { landId: 1, tags: tree }), 200, true)
    tree[2].id = 5
    const saved = [
        seedRows[0],
        { ...seedRows[1], name: "Agencies" },
        { ...seedRows[2], name: "" },
        { ...seedRows[3], name: "" },
        { id: 5, land_id: 1, parent_id: null, name: "Places", sorting: 2, color: "#123456" }
    ]
    assert.deepEqual(await tagRows(), saved)
    // A value that changes is checked: a blank name on a new tag, on a named tag, and another
    // blank name on a blank one.
    for (const [change, path] of [
        [nodes => nodes.push({ name: " ", color: "#654321", children: [] }), [3]],
        [nodes => { nodes[0].name = "" }, [0]],
        [nodes => { nodes[1].name = " " }, [1]]
    ]) {
        const changed = structuredClone(tree)
        change(changed)
        const res = await post("/api/tags", { landId: 1, tags: changed })
        assert.deepEqual({ status: res.status, body: await res.json() }, { status: 400, body: { error: "Invalid tag tree", errors: [{ path, rule: "name" }] } }, JSON.stringify(path))
    }
    assert.deepEqual(await tagRows(), saved)
})

// A third level and a second land: tag 5, a child of tag 2, and tag 6, a root tag of land 2, each
// carry a tagged content. The subtree of tag 1 is then tags 1, 2, 3 and 5, with the tagged
// contents 1 to 4; tag 4, and tag 6 with its tagged content 5, stay out of it.
const subtreeRow = { id: 5, land_id: 1, parent_id: 2, name: "Ministries", sorting: 0, color: "#123456" }
const otherLandRow = { id: 6, land_id: 2, parent_id: null, name: "Elsewhere", sorting: 0, color: "#abcdef" }
const addThirdLevelAndOtherLand = async () => {
    await db.run("INSERT INTO tag (id, land_id, parent_id, name, sorting, color) VALUES (5, 1, 2, 'Ministries', 0, '#123456'), (6, 2, NULL, 'Elsewhere', 0, '#abcdef')")
    await db.run("INSERT INTO taggedcontent (id, tag_id, expression_id, text, from_char, to_char) VALUES (4, 5, 1, 'first excerpt', 4, 17), (5, 6, 6, 'Foxtrot page', 0, 12)")
}

test("POST /api/deleteTag dryRun reports the subtree and tagged content counts and deletes nothing", async () => {
    await addThirdLevelAndOtherLand()

    await assertAnswer(await post("/api/deleteTag", { id: 1, name: "Actors", dryRun: true }), 200, { deletedTags: 4, deletedTaggedContent: 4 })
    // A dry run asked by anything but a boolean is refused: it is never read as a deletion.
    await assertAnswer(await post("/api/deleteTag", { id: 1, name: "Actors", dryRun: "true" }), 400, { error: "Invalid parameter: dryRun must be a boolean" })
    assert.deepEqual(await tagRows(), [...seedRows, subtreeRow, otherLandRow])
    assert.deepEqual(await taggedContentIds(), [1, 2, 3, 4, 5])
})

test("POST /api/deleteTag deletes the subtree and reports the counts", async () => {
    await addThirdLevelAndOtherLand()

    // Open to the user role, as the tree is.
    const res = await post("/api/deleteTag", { id: 1, name: "Actors" }, "user")

    await assertAnswer(res, 200, { deletedTags: 4, deletedTaggedContent: 4 })
    assert.deepEqual(await tagRows(), [seedRows[3], otherLandRow])
    assert.deepEqual(await taggedContentIds(), [5])
})

test("POST /api/deleteTag answers 404 for an unknown tag", async () => {
    await assertAnswer(await post("/api/deleteTag", { id: 99, name: "Ghost" }), 404, { error: "Tag with id 99 not found." })
    // An id that is not a positive integer designates no tag either: refused before any read.
    await assertAnswer(await post("/api/deleteTag", {}), 400, { error: "Missing required parameter: id" })
    for (const id of [0, -1, 1.5, "1abc", [1], null]) {
        await assertAnswer(await post("/api/deleteTag", { id, name: "Actors" }), 400, { error: "Invalid parameter: id must be a positive integer" })
    }
    // Without the name the interface shows, or with a name that is not a string: refused before
    // any read too.
    await assertAnswer(await post("/api/deleteTag", { id: 1 }), 400, { error: "Missing required parameter: name" })
    for (const name of [null, 1, ["Actors"]]) {
        await assertAnswer(await post("/api/deleteTag", { id: 1, name }), 400, { error: "Invalid parameter: name must be a string" })
    }

    assert.deepEqual(await tagRows(), seedRows)
    assert.deepEqual(await taggedContentIds(), [1, 2, 3])
})

test("POST /api/deleteTag answers 409 and deletes nothing when the name differs from the stored tag", async () => {
    // A tab shows Places, tag 5. Another one deletes it, then creates Cities, which gets the id 5
    // again (the tag table has no AUTOINCREMENT), and tags an excerpt with it.
    await assertAnswer(await post("/api/tags", { landId: 1, tags: [...seedTree(), { name: "Places", color: "#123456", children: [] }] }), 200, true)
    await assertAnswer(await post("/api/deleteTag", { id: 5, name: "Places" }), 200, { deletedTags: 1, deletedTaggedContent: 0 })
    await assertAnswer(await post("/api/tags", { landId: 1, tags: [...seedTree(), { name: "Cities", color: "#654321", children: [] }] }), 200, true)
    await db.run("INSERT INTO taggedcontent (id, tag_id, expression_id, text, from_char, to_char) VALUES (4, 5, 1, 'first excerpt', 4, 17)")
    const cities = { id: 5, land_id: 1, parent_id: null, name: "Cities", sorting: 2, color: "#654321" }
    assert.deepEqual(await tagRows(), [...seedRows, cities])

    // The first tab still names Places: neither its count nor its deletion reaches Cities. The
    // names are compared as they are, case included.
    for (const [name, dryRun] of [["Places", true], ["Places", undefined], ["cities", undefined]]) {
        const res = await post("/api/deleteTag", { id: 5, name, dryRun })
        assert.deepEqual({ status: res.status, body: await res.json() }, {
            status: 409,
            body: { error: `Tag with id 5 is named "Cities", not ${JSON.stringify(name)}: reload the tags` }
        }, JSON.stringify({ name, dryRun }))
    }
    assert.deepEqual(await tagRows(), [...seedRows, cities])
    assert.deepEqual(await taggedContentIds(), [1, 2, 3, 4])
})

test("POST /api/deleteTag answers 409 on a schema without cascade clauses", async () => {
    await db.close()
    db = await openDb(await connectFreshDb(app, { cascade: false }))
    const refused = { error: "Deletion refused: the foreign keys of tag, taggedcontent to tag are not ON DELETE CASCADE" }

    await assertAnswer(await post("/api/deleteTag", { id: 1, name: "Actors" }), 409, refused)
    // A dry run is refused too: no count is offered for a deletion the server would refuse.
    await assertAnswer(await post("/api/deleteTag", { id: 1, name: "Actors", dryRun: true }), 409, refused)
    assert.deepEqual(await tagRows(), seedRows)
    assert.deepEqual(await taggedContentIds(), [1, 2, 3])
})

test("POST /api/deleteTag answers 401 without a token", async () => {
    const res = await app.request("/api/deleteTag", { method: "POST", json: { id: 1 } })

    await assertAnswer(res, 401, { error: "Non authentifié" })
    assert.deepEqual(await tagRows(), seedRows)
})
