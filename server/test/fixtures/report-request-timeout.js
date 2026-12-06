// File: server/test/fixtures/report-request-timeout.js
// Loaded by launch.test.js before the entry point (node --import). Once an HTTP server of the
// process listens, writes its requestTimeout and its headersTimeout on the error output, as
// "request timeout <ms>" then "headers timeout <ms>": the values the server holds, read from the
// server itself.

import http from "node:http"

const listen = http.Server.prototype.listen
http.Server.prototype.listen = function (...args) {
    // After the listeners of the entry point, which run on the same event
    this.once("listening", () => setImmediate(() => process.stderr.write(`request timeout ${this.requestTimeout}\nheaders timeout ${this.headersTimeout}\n`)))
    return listen.apply(this, args)
}
