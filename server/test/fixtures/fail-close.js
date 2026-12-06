// File: server/test/fixtures/fail-close.js
// Loaded by launch.test.js before the entry point (node --import). Every close of an SQLite
// database fails with SQLITE_BUSY, the database staying open.

import sqlite3 from "sqlite3"

sqlite3.Database.prototype.close = function (callback) {
    const err = Object.assign(new Error("SQLITE_BUSY: unable to close due to unfinalized statements"), { code: "SQLITE_BUSY" })
    process.nextTick(() => { if (callback) callback(err) })
    return this
}
