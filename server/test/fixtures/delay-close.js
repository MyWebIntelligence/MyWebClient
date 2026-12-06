// File: server/test/fixtures/delay-close.js
// Loaded by launch.test.js before the entry point (node --import). Delays by 300 ms the end of every
// close of an SQLite database, then writes "closed <file>" on the error output, synchronously: a
// process that exits without waiting for the close of a database never writes its line.

import fs from "node:fs"
import sqlite3 from "sqlite3"

const close = sqlite3.Database.prototype.close
sqlite3.Database.prototype.close = function (callback) {
    return close.call(this, (err) => setTimeout(() => {
        fs.writeSync(2, `closed ${this.filename}\n`)
        if (callback) callback(err)
    }, 300))
}
