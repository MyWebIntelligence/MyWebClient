// File: server/test/fixtures/report-address.js
// Loaded by launch.test.js before the entry point (node --import). Once an HTTP server of the
// process listens, writes the address and the port it opened on the error output, as
// "address <address> port <port>": what server.address() gives, read from the server itself,
// whatever the line of the entry point says.

import http from "node:http"

const listen = http.Server.prototype.listen
http.Server.prototype.listen = function (...args) {
    this.once("listening", () => {
        const { address, port } = this.address()
        process.stderr.write(`address ${address} port ${port}\n`)
    })
    return listen.apply(this, args)
}
