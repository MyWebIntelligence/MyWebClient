// File: server/test/deploy-files.test.js
// What the two Dockerfiles and the two compose files say, read as text: no image is built and no
// container runs here. The production image installs from the lockfiles, builds the interface, then
// keeps only what the server runs, under a user that is not root; node is started directly, under
// the init process of the compose files. The compose files publish on 127.0.0.1 only and keep the
// accounts database on a named volume. The workflow, read the same way and never run here, runs on
// pushes to update2025 and on pull requests, under Node 20 and 26, every step unconditional; it
// installs both lockfiles frozen, the interface first, then builds the interface before the tests.

import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
const read = (file) => fs.readFileSync(path.join(repoRoot, file), "utf8")

// The port start.js listens on when PORT is unset.
const defaultPort = /process\.env\.PORT \|\| (\d+)/.exec(read("server/src/start.js"))[1]

// The instructions of a Dockerfile, as { keyword, args }: comments and blank lines left out,
// continued lines joined.
const instructions = (file) => {
    const list = []
    let current = ""
    for (const line of read(file).split("\n")) {
        const text = line.trim()
        if (text.startsWith("#") || (current === "" && text === "")) continue
        current += (current ? " " : "") + text.replace(/\\$/, "").trim()
        if (!text.endsWith("\\")) {
            const [, keyword, args] = /^(\S+)\s*(.*)$/.exec(current)
            list.push({ keyword: keyword.toUpperCase(), args })
            current = ""
        }
    }
    return list
}

// The stages of a Dockerfile: its instructions, cut at each FROM.
const stages = (list) => {
    const all = []
    for (const instruction of list) {
        if (instruction.keyword === "FROM") all.push([])
        all.at(-1).push(instruction)
    }
    return all
}

const only = (stage, keyword) => stage.filter(instruction => instruction.keyword === keyword)

// The second and last stage of Dockerfile.prod, which runs the server.
const runtimeStage = () => {
    const all = stages(instructions("Dockerfile.prod"))
    assert.equal(all.length, 2, "Dockerfile.prod has no build stage and runtime stage")
    return all[1]
}

// The variables of the ENV instructions of a stage, in the NAME=value form.
const envOf = (stage) => Object.fromEntries(only(stage, "ENV").flatMap(({ args }) => args.split(/\s+/).map(pair => pair.split("="))))

// A small reader of the compose files: maps and lists of scalars, nested by indentation, as these
// two files are written. Comments and the quotes around a value are left out.
const readCompose = (file) => {
    const lines = read(file).split("\n").filter(line => line.trim() !== "" && !line.trim().startsWith("#"))
    const indentOf = (line) => line.length - line.trimStart().length
    const unquote = (value) => value.replace(/^(["'])(.*)\1$/, "$2")
    const root = {}
    const stack = [{ indent: -1, node: root }]
    lines.forEach((line, i) => {
        const indent = indentOf(line)
        while (indent <= stack.at(-1).indent) stack.pop()
        const { node } = stack.at(-1)
        const text = line.trim()
        if (text.startsWith("- ")) {
            node.push(unquote(text.slice(2).trim()))
            return
        }
        const [, key, value] = /^([^:]+):\s*(.*)$/.exec(text)
        if (value !== "") {
            node[key] = unquote(value)
            return
        }
        // A key without a value opens a list or a map, as the next line tells, or an empty map.
        const next = lines[i + 1]
        const opens = next !== undefined && indentOf(next) > indent
        node[key] = opens && next.trim().startsWith("- ") ? [] : {}
        stack.push({ indent, node: node[key] })
    })
    return root
}

const composeFiles = ["docker-compose.yml", "docker-compose.prod.yml"]
const service = (file) => readCompose(file).services.mywebclient

test("Dockerfile.prod has two stages, frozen lockfile installs, the server packages for production after the build, a non-root user and a health check", () => {
    const all = stages(instructions("Dockerfile.prod"))
    assert.equal(all.length, 2)
    const [build, runtime] = all
    // The interface and the server are installed from their lockfiles, never re-resolved; the
    // server packages without the development dependencies.
    const runs = only(build, "RUN").map(({ args }) => args)
    const installs = runs.filter(args => /\byarn\b.*\binstall\b/.test(args))
    assert.deepEqual(installs, [
        "yarn --cwd client install --frozen-lockfile",
        "yarn install --frozen-lockfile --production"
    ])
    // The postinstall of package.json runs yarn install in client again: once the interface is
    // built, whatever that install leaves out no longer matters to the build.
    const builds = runs.filter(args => /\byarn\b.*\bbuild\b/.test(args))
    assert.ok(runs.indexOf(installs[1]) > runs.indexOf(builds[0]), "the server packages are installed before the interface is built")
    // A user of its own, whose uid is a build argument, owns /state, where admin.db lives.
    assert.deepEqual(only(runtime, "ARG").map(({ args }) => args), ["APP_UID=10001"])
    assert.ok(only(runtime, "RUN").some(({ args }) => /adduser .*-u "\$APP_UID" mwi\b/.test(args) && /chown mwi \/state\b/.test(args)), "no user created with APP_UID and owning /state")
    assert.deepEqual(only(runtime, "USER").map(({ args }) => args), ["mwi"])
    // The health check asks the server for its home page, on the port it listens on.
    const health = only(runtime, "HEALTHCHECK")
    assert.equal(health.length, 1)
    assert.match(health[0].args, new RegExp(`CMD wget -q --spider "http://127\\.0\\.0\\.1:\\$\\{PORT:-${defaultPort}\\}/" \\|\\| exit 1$`))
})

test("Dockerfile.prod starts the server with node, and the production install leaves nodemon and concurrently out", () => {
    const runtime = runtimeStage()
    assert.deepEqual(only(runtime, "ENTRYPOINT"), [])
    const commands = only(runtime, "CMD")
    assert.equal(commands.length, 1)
    // Exec form: no shell of Docker in between. The shell of the command runs the creation of the
    // first account, then gives its process to node, which receives the signals of docker stop.
    assert.deepEqual(JSON.parse(commands[0].args), ["sh", "-c", "node server/src/initAdmin.js && exec node server/src/start.js"])
    // nodemon and concurrently, which only yarn server and yarn standalone run, are development
    // dependencies: the production install never puts them in the packages that the runtime stage
    // copies, and no line has to remove them.
    const pkg = JSON.parse(read("package.json"))
    for (const name of ["nodemon", "concurrently"]) {
        assert.equal(Object.hasOwn(pkg.dependencies, name), false, `${name} is a runtime dependency`)
        assert.equal(Object.hasOwn(pkg.devDependencies, name), true, `${name} is not a development dependency`)
    }
    const build = stages(instructions("Dockerfile.prod"))[0]
    assert.deepEqual(only(build, "RUN").filter(({ args }) => /nodemon|concurrently/.test(args)), [])
})

test("the runtime stage of Dockerfile.prod holds the server, its packages and the built interface only", () => {
    const runtime = runtimeStage()
    assert.deepEqual(only(runtime, "COPY").map(({ args }) => args), [
        "--from=build /app/node_modules node_modules",
        "--from=build /app/package.json package.json",
        "--from=build /app/server/src server/src",
        "--from=build /app/client/build client/build"
    ])
    // Published ports reach the server only if it listens on every interface of the container.
    assert.deepEqual(envOf(runtime), { NODE_ENV: "production", HOST: "0.0.0.0", ADMIN_DB_PATH: "/state/admin.db" })
})

test("Dockerfile.prod builds the interface with yarn --cwd client build, without the legacy OpenSSL option", () => {
    const build = stages(instructions("Dockerfile.prod"))[0]
    const builds = only(build, "RUN").filter(({ args }) => /\byarn\b.*\bbuild\b/.test(args))
    // Vite builds without that option under the versions of Node.js its engines field admits
    // (^20.19.0 || >=22.12.0), and its page loads its script from a file: no variable against an
    // inline script either.
    assert.deepEqual(builds.map(({ args }) => args), ["yarn --cwd client build"])
    // Nor anywhere else in the file, by ENV or ARG
    assert.doesNotMatch(read("Dockerfile.prod"), /openssl-legacy-provider/)
})

test("Dockerfile installs both lockfiles frozen", () => {
    const installs = only(instructions("Dockerfile"), "RUN").filter(({ args }) => /\byarn\b.*\binstall\b/.test(args))
    assert.deepEqual(installs.map(({ args }) => args), [
        "yarn --cwd client install --frozen-lockfile",
        "yarn install --frozen-lockfile"
    ])
})

test("no compose file exports PORT or keeps the version key", () => {
    for (const file of composeFiles) {
        assert.equal("version" in readCompose(file), false, `${file} keeps the version key`)
        assert.equal("PORT" in service(file).environment, false, `${file} exports PORT`)
    }
})

test("both compose files publish their ports on 127.0.0.1 only", () => {
    for (const file of composeFiles) {
        const { ports } = service(file)
        assert.ok(ports.length > 0, file)
        for (const port of ports) {
            assert.match(port, /^127\.0\.0\.1:/, `${file}: ${port}`)
        }
    }
})

test("the development file has the servers listen on every interface of the container", () => {
    // Without it, start.js would listen on the loopback of the container, which no published port
    // reaches. The production image sets HOST itself.
    assert.equal(service("docker-compose.yml").environment.HOST, "0.0.0.0")
})

test("the development file keeps the packages of the container, those of the interface included, on named volumes", () => {
    // The file mounts the working tree on /app: without volumes of their own, the container would
    // run the packages installed on the host, whose native bindings are built for another system.
    const compose = readCompose("docker-compose.yml")
    const { volumes } = compose.services.mywebclient
    for (const target of ["/app/node_modules", "/app/client/node_modules"]) {
        const mounted = volumes.filter(volume => volume.endsWith(`:${target}`))
        assert.equal(mounted.length, 1, target)
        assert.ok(Object.hasOwn(compose.volumes, mounted[0].split(":")[0]), `${mounted[0]} is not a named volume`)
    }
})

test("both compose files publish the port that start.js listens on by default", () => {
    for (const file of composeFiles) {
        // The published port of the server is set by MWI_SERVER_PORT; its target is in the container.
        const published = service(file).ports.filter(port => port.includes("MWI_SERVER_PORT"))
        assert.deepEqual(published.map(port => port.split(":").at(-1)), [defaultPort], file)
    }
})

test("both compose files keep admin.db on a named volume", () => {
    for (const file of composeFiles) {
        const compose = readCompose(file)
        const { environment, volumes } = compose.services.mywebclient
        assert.equal(environment.ADMIN_DB_PATH, "/state/admin.db", file)
        const state = volumes.filter(volume => volume.endsWith(":/state"))
        assert.equal(state.length, 1, file)
        assert.ok(Object.hasOwn(compose.volumes, state[0].split(":")[0]), `${file}: ${state[0]} is not a named volume`)
    }
    // The development container runs as root: a volume shared with the production image, which
    // runs as UID 10001, would leave it an admin.db it cannot write.
    const [development, production] = composeFiles.map(file => service(file).volumes.find(volume => volume.endsWith(":/state")).split(":")[0])
    assert.notEqual(development, production)
    // Nor does the production file run the container under another user than that of the image.
    assert.equal("user" in service("docker-compose.prod.yml"), false)
})

test("both compose files set DATA_ROOT to /data, where the data volume is mounted, without substitution", () => {
    for (const file of composeFiles) {
        const { environment, volumes } = service(file)
        // A DATA_ROOT of the .env file, meant for a server outside Docker, never reaches the container.
        assert.equal(environment.DATA_ROOT, "/data", file)
        assert.equal(volumes.filter(volume => volume.endsWith(":/data")).length, 1, file)
    }
})

test("both compose files run the container under an init process", () => {
    // node is then never PID 1: Linux would not let it end itself by SIGKILL on a stuck shutdown.
    for (const file of composeFiles) {
        assert.equal(service(file).init, "true", file)
    }
})

test("the workflow installs both lockfiles frozen, the interface first, and builds the interface before the test suites", () => {
    // Its steps, in order, one line each: the repository checked out and the Node of the matrix set
    // up, then the commands. The interface installs first: the postinstall of the root then finds
    // it up to date instead of installing it without a frozen lockfile. The build comes before the
    // suites: the tests of the page that the server sends in production only compare it with the
    // built page, and look for inline scripts, when client/build exists; without it they expect a
    // 404.
    const workflow = read(".github/workflows/ci.yml")
    const lines = workflow.split("\n")
    const steps = lines.map(line => /^\s*(?:-\s+)?(uses|run):\s*(.*)$/.exec(line)).filter(Boolean).map(([, key, value]) => `${key} ${value.trim()}`)
    assert.deepEqual(steps, [
        "uses actions/checkout@v7",
        "uses actions/setup-node@v7",
        "run yarn --cwd client install --frozen-lockfile",
        "run yarn install --frozen-lockfile",
        "run yarn --cwd client build",
        "run yarn test"
    ])
    assert.match(workflow, /^\s+node-version: \$\{\{ matrix\.node \}\}$/m)
    // Every step runs, and its failure fails the job: no condition on the job or on a step, and no
    // failure allowed.
    assert.doesNotMatch(workflow, /^\s*(?:-\s+)?(?:if|continue-on-error):/m)
    // On pushes to update2025 and on every pull request, under Node 20 and 26
    const on = lines.slice(lines.indexOf("on:") + 1)
    const triggers = on.slice(0, on.findIndex(line => /^\S/.test(line))).filter(line => line.trim() !== "" && !line.trim().startsWith("#"))
    assert.deepEqual(triggers, ["  push:", "    branches: [update2025]", "  pull_request:"])
    assert.match(workflow, /^\s+node: \["20", "26"\]$/m)
})
