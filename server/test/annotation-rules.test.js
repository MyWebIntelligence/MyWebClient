// File: server/test/annotation-rules.test.js
// Unit tests of the pure rules of the tags of a land, server/src/annotationRules.js: the rules a
// tree received by POST /api/tags and the fields received by POST /api/updateTag follow before
// anything is written. Each error names the rule it breaks and, in a tree, the index path of the
// node: [0, 2] is the third child of the first tag, the empty path is the tree itself. Then the
// position that POST /api/tagContent stores for a tagged content (resolvePosition), and what
// POST /api/readable writes: readable_at in the form of the engine (engineTimestamp), and the
// positions of the tagged contents of the expression on its new readable text
// (realignTaggedContent).

import test from "node:test"
import assert from "node:assert/strict"
import { engineTimestamp, realignTaggedContent, resolvePosition, validateTagFields, validateTagTree } from "../src/annotationRules.js"

test("accepts a three level tree", () => {
    // Tags read from GET /api/tags carry more fields than the rules read; a new tag has no id; a
    // leaf may omit its children. Colors in upper or lower case, as the engine and the interface
    // write them.
    const tree = [
        { id: 1, land_id: 1, parent_id: null, name: "Actors", sorting: 0, color: "#ff0000", path: "Actors", expanded: true, children: [
            { id: 2, name: "Institutions", color: "#00FF00", children: [
                { name: "Mayors", color: "#FF0022", children: [] },
                { name: " Prefects ", color: "#007bff" }
            ] }
        ] },
        { name: "New tag", color: "#007bff", children: [] },
        { name: "New tag", color: "#007bff", children: [] }
    ]
    assert.deepEqual(validateTagTree(tree), [])
    assert.deepEqual(validateTagTree([]), [])
    assert.deepEqual(validateTagFields({ name: "Actors", color: "#FF0022" }), [])
    assert.deepEqual(validateTagFields({ name: "a", color: "#aBcDeF" }), [])
})

test("rejects a blank name", () => {
    const blanks = [undefined, null, 42, ["Actors"], "", " ", "\t\n", " ", " 　"]
    for (const name of blanks) {
        assert.deepEqual(validateTagFields({ name, color: "#ff0000" }), [{ rule: "name" }], JSON.stringify(name))
    }
    const tree = [
        { id: 1, name: "Actors", color: "#ff0000", children: [
            { id: 2, name: "Institutions", color: "#00ff00", children: [] },
            { id: 3, name: "   ", color: "#0000ff", children: [] }
        ] },
        { color: "#999999", children: [] }
    ]
    assert.deepEqual(validateTagTree(tree), [
        { path: [0, 1], rule: "name" },
        { path: [1], rule: "name" }
    ])
    // With the stored values of the land, by id, a field equal to the stored value of its tag
    // passes unchecked; a new tag is checked, and so is a value that differs from the stored one
    // or equals that of another tag.
    assert.deepEqual(validateTagTree(tree, new Map([[3, { name: "   ", color: "#ff0000" }]])), [
        { path: [1], rule: "name" }
    ])
    for (const stored of [new Map([[3, { name: " ", color: "#0000ff" }]]), new Map([[2, { name: "   ", color: "#00ff00" }]])]) {
        assert.deepEqual(validateTagTree(tree, stored), [
            { path: [0, 1], rule: "name" },
            { path: [1], rule: "name" }
        ], JSON.stringify([...stored]))
    }
    // Values passed unchecked do not count against the 20 errors: 25 stored blank names before a
    // new one leave its error reported.
    const storedBlanks = Array.from({ length: 25 }, (_, index) => ({ id: index + 1, name: "", color: "#ff0000" }))
    const storedMap = new Map(storedBlanks.map(node => [node.id, node]))
    assert.deepEqual(validateTagTree([...storedBlanks, { name: "", color: "#ff0000" }], storedMap), [
        { path: [25], rule: "name" }
    ])
    // Without stored values (null), no field rule applies: the rules of the structure alone.
    assert.deepEqual(validateTagTree(tree, null), [])
    assert.deepEqual(validateTagTree([...tree, { id: 3, children: "Places" }], null), [
        { path: [2], rule: "duplicate-id" },
        { path: [2], rule: "children" }
    ])
})

test("rejects a color that is not #RRGGBB", () => {
    const malformed = [
        undefined, null, 0xff0000, ["#FF0022"], "", "red", "ff0000", "#fff", "#ff000", "#ff00000",
        "#ff0000ff", "#gg0000", "# ff0000", " #ff0000", "#ff0000 ", "#ff0000\n", "#ff0000\u0000", "＃ff0000"
    ]
    for (const color of malformed) {
        assert.deepEqual(validateTagFields({ name: "Actors", color }), [{ rule: "color" }], JSON.stringify(color))
    }
    // A node that breaks both field rules gets both errors, the name first.
    assert.deepEqual(validateTagFields({ name: "", color: "#fff" }), [{ rule: "name" }, { rule: "color" }])
    const tree = [
        { id: 1, name: "Actors", color: "#ff0000", children: [
            { id: 2, name: "Institutions", color: "#00ff00", children: [
                { name: "Mayors", color: "#f02", children: [] }
            ] }
        ] },
        { id: 4, name: "", children: [] }
    ]
    assert.deepEqual(validateTagTree(tree), [
        { path: [0, 0, 0], rule: "color" },
        { path: [1], rule: "name" },
        { path: [1], rule: "color" }
    ])
    // Past 20 errors the walk stops, inside a node if need be: 23 invalid nodes among valid ones,
    // and 45 errors, give the first 20, in the order of the tree, the 20th being the name of
    // [5, 2]; the last node throws if the walk reads it.
    const valid = { name: "Valid", color: "#000000" }
    const invalid = { name: " ", color: "red" }
    const large = [{ name: "", color: "#ff0000" }]
    for (let index = 1; index <= 11; index += 1) {
        large.push({ name: "", color: "#fff", children: [valid, valid, invalid] })
    }
    large.push({ get name() { throw new Error("read past the 20th error") }, color: "#ff0000" })
    const first = [{ path: [0], rule: "name" }]
    for (let index = 1; index <= 4; index += 1) {
        first.push(
            { path: [index], rule: "name" }, { path: [index], rule: "color" },
            { path: [index, 2], rule: "name" }, { path: [index, 2], rule: "color" }
        )
    }
    first.push(
        { path: [5], rule: "name" }, { path: [5], rule: "color" },
        { path: [5, 2], rule: "name" }
    )
    assert.deepEqual(validateTagTree(large), first)
})

test("rejects an identifier listed twice", () => {
    // Every occurrence after the first is reported, in the order of the tree; nodes without an
    // identifier are creations and never clash.
    const tree = [
        { id: 1, name: "Actors", color: "#ff0000", children: [
            { id: 2, name: "Institutions", color: "#00ff00", children: [] },
            { name: "New tag", color: "#007bff", children: [] },
            { id: null, name: "New tag", color: "#007bff", children: [] }
        ] },
        { id: 2, name: "Institutions", color: "#00ff00", children: [] },
        { id: null, name: "New tag", color: "#007bff", children: [] },
        { id: 2, name: "Institutions", color: "#00ff00", children: [] }
    ]
    assert.deepEqual(validateTagTree(tree), [
        { path: [1], rule: "duplicate-id" },
        { path: [3], rule: "duplicate-id" }
    ])
    // A tag listed under itself: the only way a received tree can hold a cycle.
    const cycle = [{ id: 1, name: "Actors", color: "#ff0000", children: [
        { id: 1, name: "Actors", color: "#ff0000", children: [] }
    ] }]
    assert.deepEqual(validateTagTree(cycle), [{ path: [0, 0], rule: "duplicate-id" }])
})

test("rejects children that are not a list", () => {
    // The tree itself is the list of the tags of the first level: the body of CL1b's finding,
    // {"landId":1,"tags":1}, among others.
    for (const tags of [1, "tags", null, undefined, {}, { id: 1, name: "Actors", color: "#ff0000" }]) {
        assert.deepEqual(validateTagTree(tags), [{ path: [], rule: "children" }], JSON.stringify(tags))
    }
    // Children in a string, an object or null: reported once on their node, and nothing under it
    // is read.
    const tree = [
        { id: 1, name: "Actors", color: "#ff0000", children: "Institutions" },
        { id: 4, name: "Themes", color: "#999999", children: [
            { id: 5, name: "Places", color: "#123456", children: { 0: { name: "", color: "" } } },
            { id: 6, name: "Dates", color: "#654321", children: null }
        ] }
    ]
    assert.deepEqual(validateTagTree(tree), [
        { path: [0], rule: "children" },
        { path: [1, 0], rule: "children" },
        { path: [1, 1], rule: "children" }
    ])
    // A list whose items are not tags, null, a string or a list, is refused item by item.
    assert.deepEqual(validateTagTree([null, "Actors", [], { name: "Themes", color: "#999999", children: [7] }]), [
        { path: [0], rule: "tag" },
        { path: [1], rule: "tag" },
        { path: [2], rule: "tag" },
        { path: [3, 0], rule: "tag" }
    ])
    // Children nest 1000 levels at most, the depth at which the cascade of a deletion still
    // works: a tag of level 1001 is refused, and nothing under it is read (its children throw if
    // the walk reads them).
    const chainOf = (levels, deepest) => {
        let tags = [deepest]
        for (let level = 1; level < levels; level += 1) {
            tags = [{ name: "Level", color: "#123456", children: tags }]
        }
        return tags
    }
    assert.deepEqual(validateTagTree(chainOf(1000, { name: "Level", color: "#123456", children: [] })), [])
    const tooDeep = { name: "Level", color: "#123456", get children() { throw new Error("read past the depth limit") } }
    assert.deepEqual(validateTagTree(chainOf(1001, tooDeep)), [{ path: Array(1001).fill(0), rule: "depth" }])
})

// The readable text of expression 1 in the seed: "excerpt" twice, at [10, 17) and [42, 49).
const readable = "The first excerpt comes before the second excerpt in this page."
const unknown = { start: -1, end: -1 }

test("keeps a client position that matches the stored text", () => {
    // A repeated text: the occurrence the client chose stands, the first or the second.
    assert.deepEqual(resolvePosition(readable, "excerpt", 10, 17), { start: 10, end: 17 })
    assert.deepEqual(resolvePosition(readable, "excerpt", 42, 49), { start: 42, end: 49 })
    assert.deepEqual(resolvePosition(readable, "e", 2, 3), { start: 2, end: 3 })
    // Bounds at the end of the text, and the whole text.
    assert.deepEqual(resolvePosition("abab", "ab", 2, 4), { start: 2, end: 4 })
    assert.deepEqual(resolvePosition(readable, readable, 0, 63), { start: 0, end: 63 })
})

test("falls back to the only occurrence", () => {
    // Bounds of no use: none (0 and 0), beside the text, out of the readable text, inverted,
    // negative, not integers.
    const useless = [[0, 0], [5, 18], [4, 16], [100, 113], [17, 4], [-4, 17], [4.5, 17.5], ["4", "17"], [undefined, undefined], [null, null]]
    for (const [start, end] of useless) {
        assert.deepEqual(resolvePosition(readable, "first excerpt", start, end), { start: 4, end: 17 }, JSON.stringify([start, end]))
    }
    assert.deepEqual(resolvePosition(readable, "page.", 0, 0), { start: 58, end: 63 })
})

test("marks an absent or repeated text as unknown", () => {
    // A repeated text, without bounds that give it back.
    assert.deepEqual(resolvePosition(readable, "excerpt", 0, 0), unknown)
    assert.deepEqual(resolvePosition(readable, "excerpt", 11, 18), unknown)
    // Overlapping occurrences count: "aa" is at 0 and at 1.
    assert.deepEqual(resolvePosition("aaa", "aa", 0, 0), unknown)
    // Bounds that are not integers within the readable text, though their slice gives the text
    // back: a fraction, digits in a string, a negative start counted from the end, an end beyond
    // the text.
    assert.deepEqual(resolvePosition(readable, "excerpt", 42.5, 49), unknown)
    assert.deepEqual(resolvePosition(readable, "excerpt", "42", "49"), unknown)
    assert.deepEqual(resolvePosition("abab", "ab", -2, 4), unknown)
    assert.deepEqual(resolvePosition("abab", "ab", 2, 9), unknown)
    // An absent text, letter case included.
    assert.deepEqual(resolvePosition(readable, "third excerpt", 0, 0), unknown)
    assert.deepEqual(resolvePosition(readable, "First excerpt", 4, 17), unknown)
    // An empty text, which every bounds of length 0 would give back.
    assert.deepEqual(resolvePosition(readable, "", 0, 0), unknown)
    assert.deepEqual(resolvePosition(readable, "", 4, 4), unknown)
    // No readable text, or one that is not a string.
    for (const absent of [null, undefined, "", 42, ["first excerpt"]]) {
        assert.deepEqual(resolvePosition(absent, "first excerpt", 4, 17), unknown, JSON.stringify(absent))
    }
})

test("counts positions in code points", () => {
    // An emoji outside the basic plane is one code point and two UTF-16 units: the positions that
    // follow it are one less than the indices of the client.
    const smiling = "\u{1F642} A smile, then the excerpt, and the excerpt again."
    assert.deepEqual(resolvePosition(smiling, "excerpt", 21, 28), { start: 20, end: 27 })
    assert.deepEqual(resolvePosition(smiling, "excerpt", 38, 45), { start: 37, end: 44 })
    assert.deepEqual(resolvePosition(smiling, "smile", 0, 0), { start: 4, end: 9 })
    // A text that holds emojis counts each one once.
    const smiles = "\u{1F642}\u{1F642} Two smiles before one word: \u{1F642}unique."
    assert.deepEqual(resolvePosition(smiles, "\u{1F642}unique", 33, 41), { start: 31, end: 38 })
    assert.deepEqual(resolvePosition(smiles, "\u{1F642}\u{1F642}", 0, 0), { start: 0, end: 2 })
    // Characters of the basic plane, accented or not, are one unit and one code point.
    assert.deepEqual(resolvePosition("Été à Lüe, puis l'été.", "Lüe", 0, 0), { start: 6, end: 9 })
})

test("formats a date as the engine does", () => {
    // The engine writes readable_at through peewee with datetime.now(): local time without a zone,
    // six digits of fraction, as "2026-06-11 19:59:23.099841". A JavaScript date has milliseconds
    // only: three zeros follow them.
    assert.equal(engineTimestamp(new Date(2026, 0, 5, 7, 3, 9, 42)), "2026-01-05 07:03:09.042000")
    assert.equal(engineTimestamp(new Date(2026, 5, 11, 19, 59, 23, 99)), "2026-06-11 19:59:23.099000")
    assert.equal(engineTimestamp(new Date(2026, 11, 31, 23, 59, 59, 999)), "2026-12-31 23:59:59.999000")
    assert.equal(engineTimestamp(new Date(2027, 0, 1, 0, 0, 0, 0)), "2027-01-01 00:00:00.000000")
    // Local time, and not UTC, whatever the zone of the machine that runs the tests: under a zone
    // 5 h 30 ahead of UTC, the same instant reads 5 h 30 later, a day later near midnight.
    const zone = process.env.TZ
    process.env.TZ = "Asia/Kolkata"
    try {
        assert.equal(engineTimestamp(new Date(Date.UTC(2026, 0, 5, 7, 3, 9, 42))), "2026-01-05 12:33:09.042000")
        assert.equal(engineTimestamp(new Date(Date.UTC(2026, 11, 31, 20, 0, 0, 0))), "2027-01-01 01:30:00.000000")
    } finally {
        if (zone === undefined) {
            delete process.env.TZ
        } else {
            process.env.TZ = zone
        }
    }
})

test("lists the extracts whose text left the readable", () => {
    // A new readable text with an emoji at its head, one code point and two UTF-16 units: the
    // stored bounds, in code points, are one less than the indices of the text after it.
    const rewritten = "\u{1F642} Rewritten: one excerpt, then the first excerpt, a smile, and an excerpt at the end"
    const rows = [
        // Once in the new text, elsewhere: its new place, in code points.
        { id: 1, text: "first excerpt", from_char: 4, to_char: 17 },
        // Gone from the new text.
        { id: 2, text: "second excerpt", from_char: 35, to_char: 49 },
        // Three times in the new text, the stored bounds on the third: kept, once converted.
        { id: 3, text: "excerpt", from_char: 66, to_char: 73 },
        // Three times, and the stored bounds on none of them.
        { id: 4, text: "excerpt", from_char: 10, to_char: 17 },
        // Already marked unknown: found once now, or still absent.
        { id: 5, text: "smile", from_char: -1, to_char: -1 },
        { id: 6, text: "frown", from_char: -1, to_char: -1 },
        // At the very end of the text: kept.
        { id: 7, text: "the end", from_char: 77, to_char: 84 },
        // Bounds beyond the text, or inverted: the text is looked for.
        { id: 8, text: "smile", from_char: 200, to_char: 205 },
        { id: 9, text: "first excerpt", from_char: 17, to_char: 4 }
    ]
    assert.deepEqual(realignTaggedContent(rewritten, rows), {
        updates: [
            { id: 1, start: 35, end: 48 },
            { id: 2, start: -1, end: -1 },
            { id: 4, start: -1, end: -1 },
            { id: 5, start: 52, end: 57 },
            { id: 8, start: 52, end: 57 },
            { id: 9, start: 35, end: 48 }
        ],
        unmatched: [2, 4, 6]
    })
    // An empty readable text keeps no extract; an expression without extracts has nothing to do.
    assert.deepEqual(realignTaggedContent("", [rows[0], rows[5]]), { updates: [{ id: 1, start: -1, end: -1 }], unmatched: [1, 6] })
    assert.deepEqual(realignTaggedContent(rewritten, []), { updates: [], unmatched: [] })
})
