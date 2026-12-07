// What the Docker build context leaves out. .dockerignore denies everything, then brings back the
// files and folders that Dockerfile.prod copies, and nothing else: a secret, an accounts database or
// a research database of the working tree never reaches an image, whatever its name. Docker reads
// the rules in order and the last one that matches a file wins: the rules that keep secrets out of
// the folders brought back come after every exception.

import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"

const read = (file) => fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8")
const rules = read(".dockerignore")
    .split("\n").map(line => line.trim()).filter(line => line && !line.startsWith("#"))

// The sources that the COPY instructions of Dockerfile.prod take from the build context: those of
// the build stage, the others copying from it.
const copiedFromContext = () => read("Dockerfile.prod").split("\n")
    .map(line => line.trim())
    .filter(line => /^COPY\s/i.test(line) && !/--from=/.test(line))
    .flatMap(line => line.split(/\s+/).slice(1, -1))

test(".dockerignore keeps secrets, accounts and research data out of the directories it brings back", () => {
    const required = [
        // environment files, databases with their side files and their copies, the password file,
        // logs
        "**/.env", "**/.env.*", "**/*.db", "**/*.db-*", "**/*.db.*", "**/*.db~", "**/*.sqlite*",
        "**/admin_password.txt", "**/*.log",
        // what a transfer writes while it runs
        "**/.upload-*.part", "**/.snapshots",
        // installed packages, which the image installs itself
        "**/node_modules"
    ]
    const lastException = rules.findLastIndex(rule => rule.startsWith("!"))
    for (const rule of required) {
        assert.equal(rules.lastIndexOf(rule) > lastException, true, `${rule} is missing from .dockerignore, or an exception follows it`)
    }
})

test(".dockerignore denies everything and re-includes only the build inputs", () => {
    assert.equal(rules[0], "*")
    const broughtBack = rules.filter(rule => rule.startsWith("!")).map(rule => rule.slice(1))
    // Nothing else: the documented example of the .env file stays out like the rest.
    assert.deepEqual([...broughtBack].sort(), [...copiedFromContext()].sort())
    assert.deepEqual([...broughtBack].sort(), ["client/index.html", "client/package.json", "client/public", "client/src", "client/vite.config.mjs", "client/yarn.lock", "package.json", "server/src", "yarn.lock"])
})
