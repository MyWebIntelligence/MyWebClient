// File: server/test/env-example.test.js
// Keeps .env.example in step with the code: every environment variable the server reads has to be
// listed there, as an assignment line. The server reads them in one form only, process.env.NAME:
// a read by destructuring, by brackets or through an alias of process.env would escape the list.

import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
const serverSrc = path.join(repoRoot, "server", "src")

// The source without its comments: a block comment, or a line comment that starts the line or
// follows a blank (not the // of a URL).
const code = (source) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1")

test("lists every environment variable read by the server, which reads them only as process.env.NAME", () => {
    const read = new Set()
    const otherForms = []
    for (const file of fs.readdirSync(serverSrc).filter(name => name.endsWith(".js")).sort()) {
        const source = code(fs.readFileSync(path.join(serverSrc, file), "utf8"))
        for (const [, name] of source.matchAll(/process\.env\.([A-Za-z_][A-Za-z0-9_]*)/g)) read.add(name)
        for (const [form] of source.matchAll(/process\.env(?!\.[A-Za-z_]).{0,20}/g)) otherForms.push(`${file}: ${form}`)
    }
    assert.notEqual(read.size, 0, "no environment variable found in server/src")
    assert.deepEqual(otherForms, [])

    const example = fs.readFileSync(path.join(repoRoot, ".env.example"), "utf8")
    const listed = new Set([...example.matchAll(/^([A-Za-z_][A-Za-z0-9_]*)=/gm)].map(([, name]) => name))

    assert.deepEqual([...read].filter(name => !listed.has(name)).sort(), [])
})
