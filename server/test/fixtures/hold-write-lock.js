// File: server/test/fixtures/hold-write-lock.js
// Holds the write lock of a SQLite database in a process of its own, as another writer would
// (the engine, a job of the API): BEGIN IMMEDIATE, then "locked" on the standard output.
// With "exclusive", BEGIN EXCLUSIVE: in rollback journal mode, no other connection can even read.
// With "read", BEGIN then a read, as another reader would: in rollback journal mode, the shared
// lock it keeps until the end of its transaction lets another connection take the write lock and
// write, but not commit.
// A line on the standard input, or its end, rolls back and ends the process.
// Usage: node hold-write-lock.js <database> [exclusive|read]

import sqlite from "sqlite3"

const mode = process.argv[3]
const begin = mode === "exclusive" ? "BEGIN EXCLUSIVE" : mode === "read" ? "BEGIN" : "BEGIN IMMEDIATE"

const fail = (err) => {
    console.error(`hold-write-lock: ${err.code || err.message}`)
    process.exit(1)
}

let released = false
const release = () => {
    if (released) return
    released = true
    db.run("ROLLBACK", () => db.close(() => process.exit(0)))
}

const locked = () => {
    process.stdout.write("locked\n")
    process.stdin.once("data", release)
    process.stdin.once("end", release)
}

const db = new sqlite.Database(process.argv[2], sqlite.OPEN_READWRITE, (openErr) => {
    if (openErr) return fail(openErr)
    db.run(begin, (beginErr) => {
        if (beginErr) return fail(beginErr)
        if (mode !== "read") return locked()
        // The shared lock is taken by the first read of the transaction
        db.all("SELECT count(*) FROM sqlite_master", (readErr) => (readErr ? fail(readErr) : locked()))
    })
})
