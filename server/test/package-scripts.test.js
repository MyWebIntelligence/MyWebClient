// File: server/test/package-scripts.test.js
// How package.json starts the server: plain node on the entry point, which loads the .env file
// itself, and no Babel. The packages that nothing imports any longer (Babel, the session
// middleware, the mail client) are not declared.

import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"))

test("the start script runs plain node on the entry point", () => {
    assert.equal(pkg.scripts.start, "node server/src/start.js")
    // yarn server creates the first account, then restarts the entry point on each change: no
    // loader of the .env file, which start.js imports, and no OpenSSL option, which nothing needs.
    assert.equal(pkg.scripts.server, "node server/src/initAdmin.js && nodemon server/src/start.js")
    // yarn client starts the development server of the interface, without that option either
    assert.equal(pkg.scripts.client, "cd client && yarn start")
})

test("the accounts script runs the accounts command with plain node", () => {
    // yarn passes the arguments that follow on: yarn accounts passwd admin
    assert.equal(pkg.scripts.accounts, "node server/src/accounts.js")
})

test("the test script runs the server tests, then the interface tests in a single vitest run", () => {
    assert.equal(pkg.scripts.test, "node --test --test-reporter=tap server/test/*.test.js && yarn --cwd client test")
    // vitest run ends after one pass, CI or not; vitest alone would wait for changes in a terminal
    const clientPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "client", "package.json"), "utf8"))
    assert.equal(clientPkg.scripts.test, "./node_modules/.bin/vitest run")
})

test("no script calls babel-node and no Babel, session or mail package is declared", () => {
    for (const [name, script] of Object.entries(pkg.scripts)) {
        assert.doesNotMatch(script, /babel/, `script ${name}`)
    }
    const declared = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })
    assert.deepEqual(declared.filter(name => /^@babel\/|^express-session$|^resend$/.test(name)), [])
    // Nor the configuration that only babel-node read.
    assert.equal(fs.existsSync(path.join(repoRoot, ".babelrc")), false, ".babelrc is still there")
})
