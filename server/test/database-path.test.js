// File: server/test/database-path.test.js
// Unit tests of the designation of a database: a file name, or an absolute path that sits
// directly under DATA_ROOT, resolved to the real path of a .db or .sqlite file of that directory.
// databases.js opens no database at import: the module is imported directly.

import test, { after } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { dataRoot, resolveDatabasePath } from "../src/databases.js"

const work = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-database-path-"))
after(() => fs.rmSync(work, { recursive: true, force: true }))

const root = path.join(work, "data")
fs.mkdirSync(root)
const realRoot = fs.realpathSync(root)
fs.writeFileSync(path.join(root, "corpus.db"), "")

// The refusal of a designation: its status, and a message that names no absolute path.
const refused = (value, status, from = root) => {
    assert.throws(() => resolveDatabasePath(value, from), (err) => {
        assert.equal(err.status, status, String(value))
        assert.equal(err.message.includes(work), false, err.message)
        assert.equal(err.message.includes(realRoot), false, err.message)
        return true
    })
}

test("accepts a bare file name", () => {
    assert.equal(resolveDatabasePath("corpus.db", root), path.join(realRoot, "corpus.db"))
})

test("accepts an absolute path directly under the root", () => {
    assert.equal(resolveDatabasePath(path.join(root, "corpus.db"), root), path.join(realRoot, "corpus.db"))
    // The same directory reached through a link, on either side: the temporary directory of
    // macOS is itself reached through one (/tmp, /var).
    const linkedRoot = path.join(work, "linked-data")
    fs.symlinkSync(root, linkedRoot)
    assert.equal(resolveDatabasePath(path.join(linkedRoot, "corpus.db"), root), path.join(realRoot, "corpus.db"))
    assert.equal(resolveDatabasePath(path.join(root, "corpus.db"), linkedRoot), path.join(realRoot, "corpus.db"))
    assert.equal(resolveDatabasePath("corpus.db", linkedRoot), path.join(realRoot, "corpus.db"))
})

test("rejects a parent traversal with 403", () => {
    fs.writeFileSync(path.join(work, "outside.db"), "")
    refused("../outside.db", 403)
    refused(`${root}${path.sep}..${path.sep}outside.db`, 403)
    refused(path.join(work, "outside.db"), 403)
    refused("..", 403)
    refused(".", 403)
})

test("rejects a sibling directory sharing the root prefix with 403", () => {
    const sibling = `${root}-sibling`
    fs.mkdirSync(sibling)
    fs.writeFileSync(path.join(sibling, "corpus.db"), "")
    assert.equal(path.join(sibling, "corpus.db").startsWith(root), true)
    refused(path.join(sibling, "corpus.db"), 403)
    refused(`../${path.basename(sibling)}/corpus.db`, 403)
})

test("rejects a symlink leaving the root with 403", () => {
    fs.writeFileSync(path.join(work, "elsewhere.db"), "")
    fs.symlinkSync(path.join(work, "elsewhere.db"), path.join(root, "leaving.db"))
    refused("leaving.db", 403)
    // A link that stays in DATA_ROOT but leads into a subdirectory leaves it all the same.
    fs.mkdirSync(path.join(root, "nested"))
    fs.writeFileSync(path.join(root, "nested", "deep.db"), "")
    fs.symlinkSync(path.join(root, "nested", "deep.db"), path.join(root, "to-nested.db"))
    refused("to-nested.db", 403)
})

test("rejects a nested path with 403", () => {
    fs.mkdirSync(path.join(root, "sub"), { recursive: true })
    fs.writeFileSync(path.join(root, "sub", "corpus.db"), "")
    refused("sub/corpus.db", 403)
    refused(path.join(root, "sub", "corpus.db"), 403)
    refused("sub\\corpus.db", 403)
    refused("missing-dir/corpus.db", 403)
})

test("accepts .sqlite as the upload does, and rejects any other extension with 400", () => {
    fs.writeFileSync(path.join(root, "notes.txt"), "")
    fs.writeFileSync(path.join(root, "corpus.sqlite"), "")
    // One list of extensions for the upload and the connection: an uploaded .sqlite connects.
    assert.equal(resolveDatabasePath("corpus.sqlite", root), path.join(realRoot, "corpus.sqlite"))
    refused("notes.txt", 400)
    refused("corpus.sqlite3", 400)
    refused("corpus", 400)
    // Confinement comes first: outside DATA_ROOT, the extension is not looked at.
    refused("../notes.txt", 403)
})

test("rejects a designation that is not a non-empty string with 400", () => {
    for (const value of [undefined, null, "", 42, ["corpus.db"], { name: "corpus.db" }, "corpus\0.db"]) {
        refused(value, 400)
    }
})

test("reports a missing file with 404", () => {
    refused("missing.db", 404)
    refused(path.join(root, "missing.db"), 404)
    fs.mkdirSync(path.join(root, "folder.db"))
    refused("folder.db", 404)
})

test("reports a link that loops with 404", () => {
    fs.symlinkSync("loop.db", path.join(root, "loop.db"))
    refused("loop.db", 404)
})

test("rejects a name too long for the file system with 400", () => {
    refused(`${"a".repeat(4997)}.db`, 400)
})

test("reports a missing root with a named error, without its path", () => {
    const missing = path.join(work, "absent")
    assert.throws(() => resolveDatabasePath("corpus.db", missing), (err) => {
        assert.equal(err.status, 500)
        assert.match(err.message, /DATA_ROOT/)
        assert.equal(err.message.includes(work), false, err.message)
        return true
    })
})

test("reads DATA_ROOT at each call and defaults to /data", (t) => {
    const saved = process.env.DATA_ROOT
    t.after(() => {
        if (saved === undefined) delete process.env.DATA_ROOT
        else process.env.DATA_ROOT = saved
    })
    delete process.env.DATA_ROOT
    assert.equal(dataRoot(), "/data")
    process.env.DATA_ROOT = ""
    assert.equal(dataRoot(), "/data")
    process.env.DATA_ROOT = root
    assert.equal(dataRoot(), root)
    // A relative path is read from the working directory of the server.
    process.env.DATA_ROOT = path.join("relative", "data")
    assert.equal(dataRoot(), path.resolve("relative", "data"))
})
