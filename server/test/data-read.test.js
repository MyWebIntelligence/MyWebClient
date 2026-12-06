// File: server/test/data-read.test.js
// Characterization of the ten read routes of the data API, on the seeded engine database.
// The expected values are what the server answers today, defects included: a test that pins a
// defect carries the identifier of its finding in its name.

import test, { after, before } from "node:test"
import assert from "node:assert/strict"
import http from "node:http"
import { authed, connectFreshDb, openDb, startApp } from "./helpers.js"

let app
let engineDb // path of the database the server reads

before(async () => {
    app = await startApp()
    engineDb = await connectFreshDb(app)
})

after(() => app.stop())

const get = async (route) => {
    const response = await app.request(route, { headers: await authed(app) })
    return { status: response.status, body: await response.json() }
}

const ok = (body) => ({ status: 200, body })
const badRequest = (error) => ({ status: 400, body: { error } })

const ids = async (route) => {
    const { status, body } = await get(route)
    assert.equal(status, 200)
    return body.map(row => row.id)
}

// Bounds of relevance and depth of each land, over its expressions of status 200 whatever the
// filters: expressions 1, 2, 3 and 5 for land 1, expression 6 for land 2.
const bounds = {
    1: { minRelevance: 1, maxRelevance: 5, minDepth: 0, maxDepth: 4 },
    2: { minRelevance: 4, maxRelevance: 4, minDepth: 0, maxDepth: 0 }
}

const alpha = (expressionCount) => ok({ id: 1, name: "alpha", description: "First test land", expressionCount, ...bounds[1] })

// Rows of the expression list for the three expressions of land 1 that pass the default filters.
const listed = {
    1: {
        id: 1, title: "Charlie page", url: "https://site-b.example.invalid/charlie", httpStatus: "200",
        relevance: 3, domainId: 1, domainName: "site-b.example.invalid", tagCount: 2
    },
    2: {
        id: 2, title: "Alpha page", url: "https://site-a.example.invalid/alpha", httpStatus: "200",
        relevance: 5, domainId: 2, domainName: "site-a.example.invalid", tagCount: 1
    },
    3: {
        id: 3, title: "Bravo page", url: "https://site-b.example.invalid/bravo", httpStatus: "200",
        relevance: 1, domainId: 1, domainName: "site-b.example.invalid", tagCount: 0
    }
}

const excerpts = {
    1: { id: 1, tag_id: 2, expression_id: 1, text: "first excerpt", from_char: 4, to_char: 17 },
    2: { id: 2, tag_id: 3, expression_id: 1, text: "second excerpt", from_char: 35, to_char: 49 },
    3: { id: 3, tag_id: 2, expression_id: 2, text: "third excerpt", from_char: 20, to_char: 33 }
}

test("GET /api/lands lists the id and name of every land in the order of the ids", async (t) => {
    const db = await openDb(engineDb)
    t.after(async () => {
        await db.run("DELETE FROM land WHERE id = 3")
        await db.close()
    })
    // A third land whose name sorts first: the unique index on the name covers the query, and a
    // scan of that index would list it first.
    await db.run(
        "INSERT INTO land (id, name, description, lang, fullhtml, created_at)"
            + " VALUES (3, 'aardvark', 'Third test land', 'en', 0, '2026-01-07 09:00:00')"
    )

    assert.deepEqual(
        await get("/api/lands"),
        ok([{ id: 1, name: "alpha" }, { id: 2, name: "beta" }, { id: 3, name: "aardvark" }])
    )
})

test("GET /api/land counts the expressions that pass the relevance and depth filters", async () => {
    // By default: status 200, relevance >= 0 and depth <= 3, which leaves expressions 1, 2 and 3.
    assert.deepEqual(await get("/api/land?id=1"), alpha(3))
    assert.deepEqual(await get("/api/land?id=1&minRelevance=2&maxDepth=1"), alpha(1))
    assert.deepEqual(await get("/api/land?id=1&maxDepth=4"), alpha(4))
    assert.deepEqual(
        await get("/api/land?id=2"),
        ok({ id: 2, name: "beta", description: "Second test land", expressionCount: 1, ...bounds[2] })
    )
})

test("GET /api/land returns relevance and depth bounds", async (t) => {
    // The filters narrow the count, not the bounds.
    assert.deepEqual(await get("/api/land?id=1&minRelevance=4&maxDepth=0"), alpha(0))
    const db = await openDb(engineDb)
    t.after(async () => {
        await db.run("DELETE FROM land WHERE id = 3")
        await db.close()
    })
    // A land without any expression has no bounds.
    await db.run(
        "INSERT INTO land (id, name, description, lang, fullhtml, created_at)"
            + " VALUES (3, 'gamma', 'Third test land', 'en', 0, '2026-01-07 09:00:00')"
    )
    assert.deepEqual(await get("/api/land?id=3"), ok({
        id: 3, name: "gamma", description: "Third test land", expressionCount: 0,
        minRelevance: null, maxRelevance: null, minDepth: null, maxDepth: null
    }))
})

test("GET /api/land answers false for an unknown id", async () => {
    assert.deepEqual(await get("/api/land?id=99"), ok(false))
})

test("GET /api/land answers 400 without id", async () => {
    assert.deepEqual(await get("/api/land"), badRequest("Missing required parameter: id"))
})

test("GET /api/land keeps maxDepth 0", async () => {
    // Expression 1 alone is at depth 0, and two expressions are at depth 1 or less.
    assert.deepEqual(await get("/api/land?id=1&maxDepth=1"), alpha(2))
    assert.deepEqual(await get("/api/land?id=1&maxDepth=0"), alpha(1))
})

test("GET /api/land answers 400 on a non numeric maxDepth", async () => {
    const depth = badRequest("Invalid parameter: maxDepth must be an integer of 0 or more")
    for (const value of ["abc", "", "1abc", "1.5", "-1", "0x2"]) {
        assert.deepEqual(await get(`/api/land?id=1&maxDepth=${value}`), depth, value)
    }
    // The same rule for the relevance, a number
    const relevance = badRequest("Invalid parameter: minRelevance must be a number")
    for (const value of ["abc", "", "2a", "1e2"]) {
        assert.deepEqual(await get(`/api/land?id=1&minRelevance=${value}`), relevance, value)
    }
    assert.deepEqual(await get("/api/land?id=1&minRelevance=2.5&maxDepth=3"), alpha(2))
    assert.deepEqual(await get("/api/land?id=1&minRelevance=-1"), alpha(3))
})

test("GET /api/expressions pages through the list with offset and limit", async () => {
    // Without sortOrder=1 the list comes in descending order of id.
    assert.deepEqual(await get("/api/expressions?landId=1"), ok([listed[3], listed[2], listed[1]]))
    assert.deepEqual(await get("/api/expressions?landId=1&sortOrder=1&limit=2"), ok([listed[1], listed[2]]))
    assert.deepEqual(await get("/api/expressions?landId=1&sortOrder=1&offset=2&limit=2"), ok([listed[3]]))
    assert.deepEqual(await get("/api/expressions?landId=1&sortOrder=1&offset=3&limit=2"), ok([]))
})

test("GET /api/expressions keeps maxDepth 0", async () => {
    assert.deepEqual(await ids("/api/expressions?landId=1&sortOrder=1&maxDepth=0"), [1])
})

test("GET /api/expressions answers 400 on a numeric parameter out of its rule, naming it", async () => {
    const rules = {
        minRelevance: ["a number", ["abc", "", "1e2"]],
        maxDepth: ["an integer of 0 or more", ["abc", "1.5", "-1"]],
        offset: ["an integer of 0 or more", ["abc", "1.5", "-1"]],
        // The last one is beyond the integers that a number holds exactly
        limit: ["an integer of 1 or more", ["0", "abc", "1.5", "-1", "99999999999999999999"]]
    }
    for (const [name, [rule, values]] of Object.entries(rules)) {
        for (const value of values) {
            assert.deepEqual(
                await get(`/api/expressions?landId=1&${name}=${value}`),
                badRequest(`Invalid parameter: ${name} must be ${rule}`),
                `${name}=${value}`
            )
        }
    }
    // A repeated parameter, or one in the form of a list, is not a number either
    for (const query of ["limit=1&limit=2", "limit[]=1"]) {
        assert.deepEqual(
            await get(`/api/expressions?landId=1&${query}`),
            badRequest("Invalid parameter: limit must be an integer of 1 or more"),
            query
        )
    }
    // Within the rules: a decimal relevance, the first expression alone
    assert.deepEqual(await ids("/api/expressions?landId=1&sortOrder=1&minRelevance=2.5&offset=0&limit=1"), [1])
})

test("GET /api/expressions accepts the five logical sort identifiers", async () => {
    assert.deepEqual(await ids("/api/expressions?landId=1&sortColumn=id&sortOrder=1"), [1, 2, 3])
    assert.deepEqual(await ids("/api/expressions?landId=1&sortColumn=title&sortOrder=1"), [2, 3, 1])
    assert.deepEqual(await ids("/api/expressions?landId=1&sortColumn=domain&sortOrder=1"), [2, 1, 3])
    assert.deepEqual(await ids("/api/expressions?landId=1&sortColumn=relevance&sortOrder=1"), [3, 1, 2])
    // Tag counts 2, 1 and 0 for expressions 1, 2 and 3
    assert.deepEqual(await ids("/api/expressions?landId=1&sortColumn=tags&sortOrder=1"), [3, 2, 1])
    // 0 and -1 both sort in descending order
    assert.deepEqual(await ids("/api/expressions?landId=1&sortColumn=title&sortOrder=0"), [1, 3, 2])
    assert.deepEqual(await ids("/api/expressions?landId=1&sortColumn=title&sortOrder=-1"), [1, 3, 2])
})

test("GET /api/expressions, /api/prev and /api/next answer 400 on an unknown sort identifier", async () => {
    const error = badRequest("Invalid parameter: sortColumn must be one of id, title, domain, relevance, tags")
    // A column out of the list, the SQL expressions that the interface sent until now, a depth sort
    // that no view asks for, a name of the prototype of an object, an empty or repeated value
    const values = ["e.url", "e.id", "e.title", "d.name", "e.relevance", "COUNT(t.id)", "e.depth", "depth",
        "constructor", "__proto__", ""]
    for (const value of values) {
        const sort = `sortColumn=${encodeURIComponent(value)}`
        assert.deepEqual(await get(`/api/expressions?landId=1&${sort}`), error, value)
        assert.deepEqual(await get(`/api/prev?landId=1&id=2&${sort}`), error, `prev ${value}`)
        assert.deepEqual(await get(`/api/next?landId=1&id=2&${sort}`), error, `next ${value}`)
    }
    assert.deepEqual(await get("/api/expressions?landId=1&sortColumn=id&sortColumn=title"), error)
    // The bracket form, which the query parser reads as an array of a single value
    assert.deepEqual(await get("/api/expressions?landId=1&sortColumn[]=id"), error)
})

test("GET /api/expressions, /api/prev and /api/next answer 400 on a sort order other than 1, 0 or -1", async () => {
    const error = badRequest("Invalid parameter: sortOrder must be 1, 0 or -1")
    // parseInt read 1abc and 1.0 as 1, an ascending sort, and any other value as a descending one
    for (const value of ["abc", "", "2", "1abc", "1.0", "+1", "-0", "01"]) {
        const order = `sortOrder=${encodeURIComponent(value)}`
        assert.deepEqual(await get(`/api/expressions?landId=1&${order}`), error, value)
        assert.deepEqual(await get(`/api/prev?landId=1&id=2&${order}`), error, `prev ${value}`)
        assert.deepEqual(await get(`/api/next?landId=1&id=2&${order}`), error, `next ${value}`)
    }
    assert.deepEqual(await get("/api/expressions?landId=1&sortOrder=1&sortOrder=-1"), error)
    // The bracket form, which the query parser reads as an array of a single value
    assert.deepEqual(await get("/api/expressions?landId=1&sortOrder[]=1"), error)
})

test("GET /api/expressions sorts by tag count", async () => {
    // With maxDepth=4, tag counts 2, 1, 0 and 0 for expressions 1, 2, 3 and 5: the tie between 3
    // and 5 is broken by id, in the direction of the sort
    assert.deepEqual(await ids("/api/expressions?landId=1&maxDepth=4&sortColumn=tags&sortOrder=1"), [3, 5, 2, 1])
    assert.deepEqual(await ids("/api/expressions?landId=1&maxDepth=4&sortColumn=tags&sortOrder=-1"), [1, 2, 5, 3])
    assert.deepEqual(
        await ids("/api/expressions?landId=1&maxDepth=4&sortColumn=tags&sortOrder=-1&offset=1&limit=2"),
        [2, 5]
    )
})

test("GET /api/expressions and /api/next sort by the count of tagged contents, not of tags", async (t) => {
    const db = await openDb(engineDb)
    t.after(async () => {
        await db.run("DELETE FROM taggedcontent WHERE id IN (4, 5)")
        await db.close()
    })
    // Two more excerpts of tag 2 on expression 2: three tagged contents of a single tag, against
    // two contents of two tags on expression 1
    await db.run(
        "INSERT INTO taggedcontent (id, tag_id, expression_id, text, from_char, to_char) VALUES (4, 2, 2, 'page', 8, 12), (5, 2, 2, 'Another', 0, 7)"
    )

    assert.deepEqual(await ids("/api/expressions?landId=1&sortColumn=tags&sortOrder=1"), [3, 1, 2])
    assert.deepEqual(await get("/api/next?landId=1&id=1&sortColumn=tags&sortOrder=1"), ok(2))
})

test("GET /api/expressions answers 400 without landId", async () => {
    assert.deepEqual(await get("/api/expressions"), badRequest("Missing required parameter: landId"))
})

test("GET /api/expressions keeps the expressions at or above minRelevance", async () => {
    // Relevances 3, 5 and 1 for expressions 1, 2 and 3.
    assert.deepEqual(await ids("/api/expressions?landId=1&sortOrder=1&minRelevance=2"), [1, 2])
    assert.deepEqual(await ids("/api/expressions?landId=1&sortOrder=1&minRelevance=5"), [2])
})

test("GET /api/expressions keeps the expressions at or below maxDepth", async () => {
    // Depths 0, 2 and 1 for expressions 1, 2 and 3; expression 5, also of status 200, is at depth 4.
    assert.deepEqual(await ids("/api/expressions?landId=1&sortOrder=1&maxDepth=1"), [1, 3])
    assert.deepEqual(await ids("/api/expressions?landId=1&sortOrder=1&maxDepth=4"), [1, 2, 3, 5])
})

test("GET /api/expressions breaks ties by descending id in a descending sort", async () => {
    // Expressions 1 and 3 share the domain site-b, which sorts after site-a.
    assert.deepEqual(await ids("/api/expressions?landId=1&sortColumn=domain&sortOrder=0"), [3, 1, 2])
})

test("GET /api/expressions counts every tagged content of an expression in tagCount", async (t) => {
    const db = await openDb(engineDb)
    t.after(async () => {
        await db.run("DELETE FROM taggedcontent WHERE id = 4")
        await db.close()
    })
    // A second excerpt of tag 2 on expression 2: two tagged contents of a single tag.
    await db.run(
        "INSERT INTO taggedcontent (id, tag_id, expression_id, text, from_char, to_char) VALUES (4, 2, 2, 'page', 8, 12)"
    )

    const { status, body } = await get("/api/expressions?landId=1&sortOrder=1")
    assert.equal(status, 200)
    assert.deepEqual(body.map(row => [row.id, row.tagCount]), [[1, 2], [2, 2], [3, 0]])
})

test("GET /api/domain answers the domain with the count of its expressions", async () => {
    // The count has no filter: it includes the 404, the expression deeper than 3 and those of land 2.
    assert.deepEqual(await get("/api/domain?id=1"), ok({
        id: 1, name: "site-b.example.invalid", title: "Site B", description: "First test domain",
        keywords: "first, domain", expressionCount: 3
    }))
    assert.deepEqual(await get("/api/domain?id=2"), ok({
        id: 2, name: "site-a.example.invalid", title: "Site A", description: "Second test domain",
        keywords: "second, domain", expressionCount: 3
    }))
})

test("GET /api/domain answers null for an unknown id", async () => {
    assert.deepEqual(await get("/api/domain?id=99"), ok(null))
})

test("GET /api/expression answers null for an unknown id", async () => {
    assert.deepEqual(await get("/api/expression?id=99"), ok(null))
})

test("GET /api/expression joins the image URLs with commas (defect CLI-038)", async () => {
    const first = await get("/api/expression?id=1")
    assert.deepEqual(first, ok({
        id: 1, landId: 1, url: "https://site-b.example.invalid/charlie", title: "Charlie page",
        description: "Description of the first expression", keywords: "first, charlie",
        readable: "The first excerpt comes before the second excerpt in this page.",
        relevance: 3, depth: 0, domainId: 1, domainName: "site-b.example.invalid",
        images: "https://site-b.example.invalid/img/one.png,https://site-b.example.invalid/img/two,large.png"
    }))
    // Two images, one with a comma in its URL: a reader that splits on commas sees three.
    assert.equal(first.body.images.split(",").length, 3)

    // The only media of expression 2 is a video.
    const second = await get("/api/expression?id=2")
    assert.equal(second.status, 200)
    assert.equal(second.body.images, null)
})

test("GET /api/prev answers the previous neighbour in the sorted list", async () => {
    assert.deepEqual(await get("/api/prev?landId=1&id=2&sortOrder=1"), ok(1))
    // Descending order of id by default: 3, 2, 1.
    assert.deepEqual(await get("/api/prev?landId=1&id=2"), ok(3))
    // Ascending order of title: 2, 3, 1.
    assert.deepEqual(await get("/api/prev?landId=1&id=1&sortColumn=title&sortOrder=1"), ok(3))
})

test("GET /api/prev answers null at the head of the list", async () => {
    assert.deepEqual(await get("/api/prev?landId=1&id=1&sortOrder=1"), ok(null))
    assert.deepEqual(await get("/api/prev?landId=1&id=3"), ok(null))
})

test("GET /api/next answers the next neighbour in the sorted list", async () => {
    assert.deepEqual(await get("/api/next?landId=1&id=2&sortOrder=1"), ok(3))
    assert.deepEqual(await get("/api/next?landId=1&id=2"), ok(1))
    assert.deepEqual(await get("/api/next?landId=1&id=2&sortColumn=title&sortOrder=1"), ok(3))
})

test("GET /api/prev and /api/next follow the relevance and depth filters", async () => {
    // In the order of the ids: 1 and 2 pass minRelevance=2, 1 and 3 pass maxDepth=1.
    assert.deepEqual(await get("/api/next?landId=1&id=2&sortOrder=1&minRelevance=2"), ok(null))
    assert.deepEqual(await get("/api/next?landId=1&id=1&sortOrder=1&maxDepth=1"), ok(3))
    assert.deepEqual(await get("/api/prev?landId=1&id=3&sortOrder=1&maxDepth=1"), ok(1))
})

test("GET /api/prev and /api/next break ties by descending id in a descending sort", async () => {
    // Descending order of the domain name: 3 and 1 on site-b, then 2 on site-a.
    assert.deepEqual(await get("/api/next?landId=1&id=3&sortColumn=domain&sortOrder=0"), ok(1))
    assert.deepEqual(await get("/api/prev?landId=1&id=2&sortColumn=domain&sortOrder=0"), ok(1))
})

test("GET /api/next follows the tag count order", async () => {
    // Ascending tag count: 3, 2, 1
    assert.deepEqual(await get("/api/next?landId=1&id=3&sortColumn=tags&sortOrder=1"), ok(2))
    assert.deepEqual(await get("/api/next?landId=1&id=2&sortColumn=tags&sortOrder=1"), ok(1))
    assert.deepEqual(await get("/api/next?landId=1&id=1&sortColumn=tags&sortOrder=1"), ok(null))
    assert.deepEqual(await get("/api/prev?landId=1&id=2&sortColumn=tags&sortOrder=1"), ok(3))
    // Descending, with maxDepth=4: 1, 2, 5, 3, expressions 5 and 3 tied at no tag
    assert.deepEqual(await get("/api/next?landId=1&id=2&maxDepth=4&sortColumn=tags&sortOrder=-1"), ok(5))
    assert.deepEqual(await get("/api/prev?landId=1&id=3&maxDepth=4&sortColumn=tags&sortOrder=-1"), ok(5))
})

test("GET /api/next keeps maxDepth 0", async () => {
    // Expression 1 alone is at depth 0: it has no neighbour.
    assert.deepEqual(await get("/api/next?landId=1&id=1&sortOrder=1&maxDepth=0"), ok(null))
    assert.deepEqual(await get("/api/prev?landId=1&id=1&sortOrder=1&maxDepth=0"), ok(null))
})

test("GET /api/prev and /api/next answer 400 on a numeric filter out of its rule", async () => {
    for (const route of ["/api/prev", "/api/next"]) {
        assert.deepEqual(
            await get(`${route}?landId=1&id=2&maxDepth=abc`),
            badRequest("Invalid parameter: maxDepth must be an integer of 0 or more"),
            route
        )
        assert.deepEqual(
            await get(`${route}?landId=1&id=2&minRelevance=abc`),
            badRequest("Invalid parameter: minRelevance must be a number"),
            route
        )
    }
})

test("GET /api/next answers 400 without landId", async () => {
    assert.deepEqual(
        await get("/api/next?id=2"),
        badRequest("Missing required parameters: id and landId are required")
    )
})

test("GET /api/readable answers 400 without id", async () => {
    assert.deepEqual(await get("/api/readable"), badRequest("Missing required parameter: id"))
})

test("GET /api/readable answers null for an unknown id and for an empty URL", async () => {
    assert.deepEqual(await get("/api/readable?id=99"), ok(null))
    assert.deepEqual(await get("/api/readable?id=5"), ok(null))
})

test("GET /api/readable answers the text of a page served on the loopback interface", async (t) => {
    const paragraph = "<p>The zephyrquartz survey describes how a small town keeps its public archive open to every"
        + " resident. Volunteers scan the old registers each week, check the dates against the parish books and"
        + " publish the result. The work is slow, but the catalogue grows and the readers come back to it.</p>"
    const html = "<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>Loopback article</title></head>"
        + `<body><article><h1>Loopback article</h1>${paragraph.repeat(3)}</article></body></html>`

    const page = http.createServer((req, res) => {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
        res.end(html)
    })
    await new Promise((resolve, reject) => {
        page.once("error", reject)
        page.listen(0, "127.0.0.1", resolve)
    })
    t.after(() => new Promise((resolve) => {
        page.close(resolve)
        page.closeAllConnections()
    }))
    const db = await openDb(engineDb)
    t.after(async () => {
        await db.run("DELETE FROM expression WHERE id = 7")
        await db.run("DELETE FROM domain WHERE id = 3")
        await db.close()
    })

    // No seeded URL can be fetched: the test adds its own expression, in land 2, and removes it.
    await db.run("INSERT INTO domain (id, name, created_at) VALUES (3, '127.0.0.1', '2026-01-07 09:00:00')")
    await db.run(
        "INSERT INTO expression (id, land_id, url, domain_id, http_status, created_at, relevance, depth)"
            + " VALUES (7, 2, ?, 3, '200', '2026-01-07 10:00:00', 0, 0)",
        [`http://127.0.0.1:${page.address().port}/article.html`]
    )

    // Only the status and the marker word are pinned, not the Markdown the parser builds.
    const { status, body } = await get("/api/readable?id=7")
    assert.equal(status, 200)
    assert.match(body, /zephyrquartz/)
})

test("GET /api/tags answers the tag tree with the path of each tag", async () => {
    const leaf = (tag) => ({ ...tag, children: [], expanded: true })
    assert.deepEqual(await get("/api/tags?landId=1"), ok([
        {
            id: 1, land_id: 1, parent_id: null, name: "Actors", sorting: 0, color: "#ff0000", path: "Actors",
            children: [
                leaf({
                    id: 2, land_id: 1, parent_id: 1, name: "Institutions", sorting: 0, color: "#00ff00",
                    path: "Actors / Institutions"
                }),
                leaf({
                    id: 3, land_id: 1, parent_id: 1, name: "Citizens", sorting: 1, color: "#0000ff",
                    path: "Actors / Citizens"
                })
            ],
            expanded: true
        },
        leaf({ id: 4, land_id: 1, parent_id: null, name: "Themes", sorting: 1, color: "#999999", path: "Themes" })
    ]))
    assert.deepEqual(await get("/api/tags?landId=2"), ok([]))
})

test("GET /api/tags answers 400 without landId", async () => {
    assert.deepEqual(await get("/api/tags"), badRequest("Missing required parameter: landId"))
})

test("GET /api/taggedContent lists the tagged contents of an expression in the order of the ids", async () => {
    assert.deepEqual(await get("/api/taggedContent?expressionId=1"), ok([excerpts[1], excerpts[2]]))
    assert.deepEqual(await get("/api/taggedContent?expressionId=3"), ok([]))
})

test("GET /api/taggedContent filters the tagged contents of a land by tag in the order of the ids", async (t) => {
    const db = await openDb(engineDb)
    t.after(async () => {
        await db.run("DELETE FROM taggedcontent WHERE id = 4")
        await db.close()
    })
    // A fourth excerpt, on expression 1. The query reads the expressions of the land first, then the
    // tagged contents of each: in that order, the excerpts of expression 1 would all come first.
    await db.run(
        "INSERT INTO taggedcontent (id, tag_id, expression_id, text, from_char, to_char) VALUES (4, 3, 1, 'excerpt', 10, 17)"
    )
    const fourth = { id: 4, tag_id: 3, expression_id: 1, text: "excerpt", from_char: 10, to_char: 17 }

    assert.deepEqual(await get("/api/taggedContent?landId=1"), ok([excerpts[1], excerpts[2], excerpts[3], fourth]))
    assert.deepEqual(await get("/api/taggedContent?landId=1&tagId=2"), ok([excerpts[1], excerpts[3]]))
    assert.deepEqual(await get("/api/taggedContent?landId=1&tagId=3"), ok([excerpts[2], fourth]))
    assert.deepEqual(await get("/api/taggedContent?landId=1&tagId=4"), ok([]))
    assert.deepEqual(await get("/api/taggedContent?landId=2"), ok([]))
})

test("GET /api/taggedContent answers 400 without expressionId or landId", async () => {
    const missing = badRequest("Missing required parameter: expressionId or landId")
    assert.deepEqual(await get("/api/taggedContent"), missing)
    // A tag alone is not a key.
    assert.deepEqual(await get("/api/taggedContent?tagId=2"), missing)
})
