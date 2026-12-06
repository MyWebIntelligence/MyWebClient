// File: server/test/env-example.test.js
// Keeps .env.example in step with the code: every environment variable the server reads has to be
// listed there, as an assignment line.

import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
const serverSrc = path.join(repoRoot, "server", "src")

test("lists every environment variable read by the server", () => {
    const read = new Set()
    for (const file of fs.readdirSync(serverSrc).filter(name => name.endsWith(".js")).sort()) {
        const source = fs.readFileSync(path.join(serverSrc, file), "utf8")
        for (const [, name] of source.matchAll(/process\.env\.([A-Za-z_][A-Za-z0-9_]*)/g)) read.add(name)
    }
    assert.notEqual(read.size, 0, "no environment variable found in server/src")

    const example = fs.readFileSync(path.join(repoRoot, ".env.example"), "utf8")
    const listed = new Set([...example.matchAll(/^([A-Za-z_][A-Za-z0-9_]*)=/gm)].map(([, name]) => name))

    assert.deepEqual([...read].filter(name => !listed.has(name)).sort(), [])
})
