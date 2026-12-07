// File: server/test/dependencies.test.js
// What package.json declares for the server at run time: each dependency is imported by a module
// of server/src, as the package itself or one of its subpaths, and each package that server/src
// imports is such a dependency. What only development runs (nodemon, concurrently) belongs to the
// development dependencies.

import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import { builtinModules } from "node:module"
import path from "node:path"
import { fileURLToPath } from "node:url"

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"))
const sourceDir = path.join(repoRoot, "server", "src")

// The module names of the static imports of a source, with or without bindings: an import for its
// side effect only, such as import 'dotenv/config', counts as a use.
const importsOf = (source) => [...source.matchAll(/^\s*import\s+(?:[^'"]*?\sfrom\s+)?["']([^"']+)["']/gm)].map(match => match[1])

// The package a bare module name belongs to: @scope/name/sub gives @scope/name, name/sub gives name.
const packageOf = (name) => name.split("/").slice(0, name.startsWith("@") ? 2 : 1).join("/")

const imported = new Set(fs.readdirSync(sourceDir)
    .filter(file => file.endsWith(".js"))
    .flatMap(file => importsOf(fs.readFileSync(path.join(sourceDir, file), "utf8")))
    .filter(name => !name.startsWith(".") && !name.startsWith("node:"))
    .map(packageOf))

test("every runtime dependency is imported by the server", () => {
    assert.deepEqual(Object.keys(pkg.dependencies).filter(name => !imported.has(name)), [])
})

test("every package the server imports is a runtime dependency", () => {
    // The image installs the runtime dependencies only: a package that only a development
    // dependency brings in would be missing when the server starts. A module of node itself
    // imported without the node: prefix, such as fs, is no package.
    assert.deepEqual([...imported].filter(name => !builtinModules.includes(name) && !Object.hasOwn(pkg.dependencies, name)), [])
})
