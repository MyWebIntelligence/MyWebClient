// File: server/test/vite-config.test.js
// The development server and the build of the interface as client/vite.config.mjs sets them, read
// from the configuration itself: the development server listens on the loopback unless HOST says
// otherwise, on port 3000 and no other, and relays the API prefix, and only it, to the server on
// 127.0.0.1:5001; the build goes to client/build, which the server sends in production.

import test from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const configFile = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "client", "vite.config.mjs")

// The configuration evaluated afresh under the given HOST (undefined: unset), then HOST restored.
const loadConfig = async (host) => {
    const saved = process.env.HOST
    if (host === undefined) delete process.env.HOST
    else process.env.HOST = host
    try {
        // One query string per value: a module is evaluated once per URL
        return (await import(`${pathToFileURL(configFile)}?host=${host ?? "unset"}`)).default
    } finally {
        if (saved === undefined) delete process.env.HOST
        else process.env.HOST = saved
    }
}

test("the development server of the interface listens on the loopback on port 3000 unless HOST says otherwise, relays only the API prefix to 127.0.0.1:5001, and the build goes to client/build", async () => {
    const { server, build } = await loadConfig(undefined)
    assert.deepEqual(
        { host: server.host, port: server.port, strictPort: server.strictPort, proxy: server.proxy },
        { host: "127.0.0.1", port: 3000, strictPort: true, proxy: { "^/api([/?]|$)": "http://127.0.0.1:5001" } }
    )
    // Vite reads a key that starts with ^ as a regular expression, tried on the path and its query:
    // the prefix and what lies under it, as the guard of server/src/app.js, never a path that only
    // starts with its letters, which stays a page of the interface.
    const relayed = new RegExp(Object.keys(server.proxy)[0])
    const routes = ["/api", "/api?probe=1", "/api/lands", "/api/expressions?landId=1", "/apidocs", "/login"]
    assert.deepEqual(routes.filter(route => relayed.test(route)), ["/api", "/api?probe=1", "/api/lands", "/api/expressions?landId=1"])
    assert.equal(build.outDir, "build")
    assert.equal((await loadConfig("0.0.0.0")).server.host, "0.0.0.0")
})
