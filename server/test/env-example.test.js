// File: server/test/env-example.test.js
// Keeps .env.example in step with the code: every environment variable the server reads has to be
// listed there, as an assignment line. The server reads them in one form only, process.env.NAME,
// and the test admits that form and no other. In the code of server/src without its comments:
// - a process that no dot precedes has to be followed by .env.NAME, or by one of the members of
//   process the server uses (USED_MEMBERS); anything else is refused, whatever its shape: an alias
//   of process or of process.env, a destructuring, brackets, an optional chain, an import of the
//   process module;
// - a process that a dot precedes, a member of something else or a spread, is refused;
// - global and globalThis are refused wherever they appear, Function and eval when called or used
//   as a tag: through them, process can be reached without being named so.
// Comments are left out by a small reader that copies string, template and regular expression
// literals whole, escapes included, so that what looks like a comment inside a literal hides
// nothing.
// Limit: the check is lexical. It sees words, not what the code computes: a name built from pieces
// (['pro' + 'cess']) on an object reached otherwise ([].constructor.constructor) escapes it. The
// reader does not follow a template literal nested in the ${} of another, and takes a slash after
// a closing parenthesis for a division. The test guards against a slip, not against code written
// to get round it.

import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
const serverSrc = path.join(repoRoot, "server", "src")

// Members of process that server/src uses besides env: initAdmin.js (argv, exit), start.js (exit,
// on, off, kill, pid) and accounts.js (argv, exit, stdin).
const USED_MEMBERS = ["argv", "exit", "kill", "off", "on", "pid", "stdin"]
const admitted = new RegExp(`^process\\.(?:env\\.[A-Za-z_]|(?:${USED_MEMBERS.join("|")})\\b)`)

// What may come before a slash that opens a regular expression literal rather than a division: an
// operator, an opening bracket, a comma, a semicolon, a brace, or one of these keywords.
const beforeRegExp = /(?:[-+*%=<>!&|^~?:;,([{}]|\b(?:return|typeof|case|do|else|in|of|new|delete|void|throw|yield|await))$/

// The source without its comments.
const code = (source) => {
    let out = ""
    let i = 0
    // Copies the literal that opens at i, up to its closing character; a backslash escapes the
    // character after it, and a slash inside the brackets of a regular expression does not close it.
    const literal = (closing) => {
        let j = i + 1
        let inClass = false
        while (j < source.length) {
            const c = source[j]
            if (c === "\\") j += 2
            else if (closing === "/" && (c === "[" || c === "]")) { inClass = c === "["; j += 1 }
            else if (c === closing && !inClass) break
            else j += 1
        }
        out += source.slice(i, j + 1)
        i = j + 1
    }
    while (i < source.length) {
        const c = source[i]
        if (source.startsWith("/*", i)) {
            const end = source.indexOf("*/", i + 2)
            i = end < 0 ? source.length : end + 2
        } else if (source.startsWith("//", i)) {
            const end = source.indexOf("\n", i)
            i = end < 0 ? source.length : end
        } else if (c === "'" || c === "\"" || c === "`") {
            literal(c)
        } else if (c === "/" && (out.trim() === "" || beforeRegExp.test(out.slice(-40).trimEnd()))) {
            literal("/")
        } else {
            out += c
            i += 1
        }
    }
    return out
}

// The forms that the rules above refuse, in a source without its comments.
const refused = (source) => {
    const forms = []
    // Every process, with the dot that may precede it. What follows it is read ahead, not taken, so
    // that a second process on the line is checked too.
    for (const [, dot, after] of source.matchAll(/(\.\s*)?\bprocess\b(?=(.{0,20}))/g)) {
        if (dot !== undefined || !admitted.test(`process${after}`)) forms.push(`${dot ?? ""}process${after}`)
    }
    for (const [form] of source.matchAll(/\b(?:global|globalThis)\b.{0,20}|\b(?:Function|eval)\s*[(`].{0,20}/g)) forms.push(form)
    return forms
}

test("leaves comments out and keeps whole the literals, even what looks like a comment in them", () => {
    const fixtures = [
        "const a = '/*'; const p = process; const b = '*/'",
        "const a = \"/*\"; const p = process; const b = \"*/\"",
        "const u = `http://host`; const p = process",
        "const a = '\\'/*'; const p = process; const b = '*/'",
        "const r = /[/*]/; const p = process; const q = /[*/]/",
        "const r = /[/]\\/*/; const p = process",
        "s.split(/[/*]/); const p = process; s.split(/[*/]/)",
    ]
    // None of them holds a comment: each comes out whole.
    for (const fixture of fixtures) assert.equal(code(fixture), fixture, fixture)
    assert.equal(code("a /* process */ b // process\nc"), "a  b \nc")
    // A literal ends where it closes: the comments after it are left out.
    assert.equal(code("const t = `${process}` /* a */ // b\nx"), "const t = `${process}`  \nx")
})

test("refuses each form through which process can be reached otherwise than as admitted", () => {
    const forms = [
        "const p = process",
        "const { env } = process",
        "process['env'].A",
        "process?.env.A",
        "x.process.env.A",
        "global['pro' + 'cess']",
        "globalThis['pro' + 'cess']",
        "Function('return this')()",
        "Function`return this`",
        "eval('this')",
        "eval`this`",
        "const e = process.env",
        "const q = process.exit, p = process",
        "x. process.env.A",
        "Function ('return this')()",
        "eval ('this')",
    ]
    for (const form of forms) assert.notDeepEqual(refused(form), [], form)
    assert.deepEqual(refused("process.env.A; process.exit(1); process.on('SIGTERM', f); process.kill(process.pid, 'SIGKILL')"), [])
})

test("lists every environment variable read by the server, which reads them only as process.env.NAME", () => {
    const read = new Set()
    const otherForms = []
    for (const file of fs.readdirSync(serverSrc).filter(name => name.endsWith(".js")).sort()) {
        const source = code(fs.readFileSync(path.join(serverSrc, file), "utf8"))
        for (const [, name] of source.matchAll(/process\.env\.([A-Za-z_][A-Za-z0-9_]*)/g)) read.add(name)
        otherForms.push(...refused(source).map(form => `${file}: ${form}`))
    }
    assert.notEqual(read.size, 0, "no environment variable found in server/src")
    assert.deepEqual(otherForms, [])

    const example = fs.readFileSync(path.join(repoRoot, ".env.example"), "utf8")
    const listed = new Set([...example.matchAll(/^([A-Za-z_][A-Za-z0-9_]*)=/gm)].map(([, name]) => name))

    assert.deepEqual([...read].filter(name => !listed.has(name)).sort(), [])
})
