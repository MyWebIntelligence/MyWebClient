// What the Docker build context leaves out. Both images copy the whole context (`COPY . .`): a
// secret, an accounts database or a research database present in the working tree would end up
// in an image layer. Docker reads the rules in order and the last one that matches a file wins,
// so a rule that starts with `!` can bring back what an earlier rule left out.

import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"

const rules = fs.readFileSync(new URL("../../.dockerignore", import.meta.url), "utf8")
    .split("\n").map(line => line.trim()).filter(line => line && !line.startsWith("#"))

test(".dockerignore keeps secrets, accounts and research data out of the build context", () => {
    const required = [
        // the history of the repository and the installed packages
        ".git", "node_modules",
        // at the root of the project, under the names the server gives them
        ".env", ".env.*", "admin.db", "admin_password.txt", "data", "Data", ".Rhistory",
        // anywhere in the tree: databases with their side files and their copies, environment
        // files, the password file, logs
        "**/*.db", "**/*.db-*", "**/*.db.*", "**/*.db~", "**/*.sqlite*", "**/.env", "**/.env.*",
        "**/admin_password.txt", "**/*.log",
        // anywhere in the tree: what a transfer writes while it runs
        "**/.upload-*.part", "**/.snapshots"
    ]

    for (const rule of required) {
        assert.equal(rules.includes(rule), true, `${rule} is missing from .dockerignore`)
    }
})

test(".dockerignore brings nothing back but the documented example, after the rules that leave it out", () => {
    const broughtBack = rules.filter(rule => rule.startsWith("!"))

    // Any other exception, even on the last line, would put a secret or a database back in.
    assert.deepEqual([...broughtBack].sort(), ["!**/.env.example", "!.env.example"])
    // `.env.*` and `**/.env.*` both match .env.example at the root: an exception written before
    // either of them would be overruled.
    for (const exception of broughtBack) {
        for (const rule of [".env.*", "**/.env.*"]) {
            assert.equal(rules.lastIndexOf(exception) > rules.lastIndexOf(rule), true, `${exception} must follow ${rule}`)
        }
    }
})
