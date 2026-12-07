// Fichier: client/src/app/Context.requests.test.jsx
// Description: Tests des requêtes que ConfigContext adresse au serveur. Le client HTTP partagé
// (http.js) est simulé : chaque requête reçoit la réponse de sa route, et les appels se relisent.

import React from 'react'
import {render, wait} from '@testing-library/react'
import http, {setDatabase} from './http'
import {ConfigContext, Context} from './Context'

jest.mock('./http', () => ({
    __esModule: true,
    default: {get: jest.fn(), post: jest.fn()},
    setDatabase: jest.fn(),
    setFailureHandler: jest.fn(),
}))

const reply = data => Promise.resolve({data: data})

// Rejects as axios does when the server answers with an error status.
const refuse = status => Promise.reject(Object.assign(
    new Error(`Request failed with status code ${status}`),
    {response: {status: status, data: {error: 'refused'}}}
))

// What an engine database with one land answers to the loads that follow a connection.
const ENGINE = {
    '/api/lands': () => reply([{id: 1, name: 'land'}]),
    '/api/land': () => reply({id: 1, name: 'land', expressionCount: 0}),
    '/api/expressions': () => reply([]),
    '/api/tags': () => reply([]),
}

// Answers each request with the handler of its path. A request that no handler serves stays
// pending, like a server that never answers: it shows in the recorded calls, and nothing rejects
// once the test is over.
const route = handlers => (url, body) => {
    const handler = handlers[url.split('?')[0]]
    return handler ? handler(body) : new Promise(() => {})
}

// Renders the provider and returns a reader of its current value.
const mount = () => {
    let value
    render(
        <ConfigContext>
            <Context.Consumer>{v => {
                value = v
                return null
            }}</Context.Consumer>
        </ConfigContext>
    )
    return () => value
}

beforeEach(() => {
    jest.resetAllMocks()
    localStorage.clear()
    // Context.jsx logs every load; the test output keeps only the failures
    jest.spyOn(console, 'log').mockImplementation(() => {})
    http.get.mockImplementation(route({}))
    http.post.mockImplementation(route({}))
})

afterEach(() => {
    console.log.mockRestore()
})

test('deleteExpression posts the ids in the request body', () => {
    http.post.mockImplementation(route({'/api/deleteExpression': () => reply(true)}))
    const context = mount()

    // The expression list sends an array of ids, the expression view a single id
    context().deleteExpression([3, 4])
    context().deleteExpression(5)

    expect(http.get).not.toHaveBeenCalled()
    expect(http.post.mock.calls).toEqual([
        ['/api/deleteExpression', {id: [3, 4]}],
        ['/api/deleteExpression', {id: 5}],
    ])
})

test('deleteTaggedContent posts the id in the request body', async () => {
    http.get.mockImplementation(route({
        '/api/expression': () => reply({id: 7}),
        '/api/taggedContent': () => reply([]),
    }))
    http.post.mockImplementation(route({'/api/deleteTaggedContent': () => reply(true)}))
    const context = mount()
    context().getExpression(7)
    await wait(() => expect(context().currentExpression).toEqual({id: 7}))
    const reloads = () => http.get.mock.calls.filter(([url]) => url === '/api/taggedContent?expressionId=7')
    await wait(() => expect(reloads()).toHaveLength(1))

    context().deleteTaggedContent(9)

    expect(http.get).not.toHaveBeenCalledWith('/api/deleteTaggedContent?id=9')
    expect(http.post).toHaveBeenCalledWith('/api/deleteTaggedContent', {id: 9})
    // The deletion is still followed by a reload of the expression's tagged content
    await wait(() => expect(reloads()).toHaveLength(2))
})

// The server answers a connection with the name of the file it resolved the designation to
const connected = name => () => reply({database: name})

test('setDb posts the database designation', async () => {
    http.post.mockImplementation(route({'/api/connect': connected('mwi.db')}))
    http.get.mockImplementation(route(ENGINE))
    const context = mount()

    context().setDb('/data/mwi.db')

    expect(http.get).not.toHaveBeenCalledWith('/api/connect?db=/data/mwi.db')
    expect(http.post).toHaveBeenCalledWith('/api/connect', {db: '/data/mwi.db'})
    await wait(() => expect(context().isConnected).toBe(true))
    // The loads that follow the connection run to their end before the test unmounts
    await wait(() => expect(http.get).toHaveBeenCalledWith('/api/tags?landId=1'))

    // A designation with a space and accents leaves as it was typed: the body is JSON, not a URL
    context().setDb('/data/ma base été.db')
    expect(http.post).toHaveBeenLastCalledWith('/api/connect', {db: '/data/ma base été.db'})
    const tagLoads = () => http.get.mock.calls.filter(([url]) => url === '/api/tags?landId=1')
    await wait(() => expect(tagLoads()).toHaveLength(2))
})

test('setDb flags a refused connection', async () => {
    http.post.mockImplementation(route({'/api/connect': () => refuse(403)}))
    const context = mount()

    context().setDb('/elsewhere/mwi.db')

    await wait(() => expect(context().connectionError).toBe(true))
    expect(context().connecting).toBe(false)
    expect(context().isConnected).toBe(false)
    expect(http.get).not.toHaveBeenCalled()
    // The refused database is never selected, not even before the answer
    expect(setDatabase).not.toHaveBeenCalledWith('mwi.db')
})

test('setDb keeps the latest designation when an earlier connection answers last', async () => {
    // Each connection waits until the test answers it
    const answer = {}
    http.post.mockImplementation((url, body) => new Promise(resolve => {
        answer[body.db] = () => resolve({data: {database: body.db}})
    }))
    // The server answers with the lands of the database the request names
    const lands = {'a.db': [{id: 1, name: 'land of a'}], 'b.db': [{id: 2, name: 'land of b'}]}
    const selected = () => setDatabase.mock.calls[setDatabase.mock.calls.length - 1][0]
    http.get.mockImplementation(route({...ENGINE, '/api/lands': () => reply(lands[selected()])}))
    const context = mount()

    context().setDb('a.db')
    context().setDb('b.db')
    answer['b.db']()
    await wait(() => expect(http.get).toHaveBeenCalledWith('/api/tags?landId=2'))
    answer['a.db']()
    // A macrotask: every callback the late answer could chain has run before it
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(setDatabase).toHaveBeenLastCalledWith('b.db')
    expect(setDatabase).not.toHaveBeenCalledWith('a.db')
    expect(context().lands).toEqual(lands['b.db'])
    expect(http.get).not.toHaveBeenCalledWith('/api/tags?landId=1')
})

test('setDb keeps the lands of the latest designation when the lands of an earlier one answer last', async () => {
    http.post.mockImplementation((url, body) => reply({database: body.db}))
    const lands = {'a.db': [{id: 1, name: 'land of a'}], 'b.db': [{id: 2, name: 'land of b'}]}
    const selected = () => setDatabase.mock.calls[setDatabase.mock.calls.length - 1][0]
    // The lands of a.db wait until the test answers them; those of b.db come at once
    let answerLandsOfA
    http.get.mockImplementation(route({
        ...ENGINE,
        '/api/lands': () => selected() === 'a.db'
            ? new Promise(resolve => { answerLandsOfA = () => resolve({data: lands['a.db']}) })
            : reply(lands[selected()]),
    }))
    const context = mount()

    context().setDb('a.db')
    await wait(() => expect(answerLandsOfA).toBeDefined())
    context().setDb('b.db')
    await wait(() => expect(http.get).toHaveBeenCalledWith('/api/tags?landId=2'))
    answerLandsOfA()
    // A macrotask: every callback the late lands could chain has run before it
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(context().lands).toEqual(lands['b.db'])
    expect(http.get).not.toHaveBeenCalledWith('/api/tags?landId=1')
    expect(setDatabase).toHaveBeenLastCalledWith('b.db')
})

test('setDb stays connected when an earlier connection is refused after a later one has succeeded', async () => {
    // The connection to a.db waits until the test refuses it; the one to b.db succeeds at once
    let refuseA
    http.post.mockImplementation((url, body) => body.db === 'a.db'
        ? new Promise((resolve, reject) => { refuseA = () => refuse(404).then(resolve, reject) })
        : reply({database: body.db}))
    http.get.mockImplementation(route(ENGINE))
    const context = mount()

    context().setDb('a.db')
    context().setDb('b.db')
    await wait(() => expect(context().isConnected).toBe(true))
    await wait(() => expect(http.get).toHaveBeenCalledWith('/api/tags?landId=1'))
    refuseA()
    // A macrotask: the late refusal has been handled before it
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(context().isConnected).toBe(true)
    expect(context().connectionError).toBe(false)
    expect(setDatabase).toHaveBeenLastCalledWith('b.db')
})

test('setDb names in the header the file the server resolved a designation ending with a separator to', async () => {
    http.post.mockImplementation(route({'/api/connect': connected('mwi.db')}))
    http.get.mockImplementation(route(ENGINE))

    for (const designation of ['/data/mwi.db/', '/data/mwi.db/.']) {
        setDatabase.mockClear()
        const context = mount()
        context().setDb(designation)
        await wait(() => expect(http.get).toHaveBeenCalledWith('/api/tags?landId=1'))
        expect(http.post).toHaveBeenLastCalledWith('/api/connect', {db: designation})
        expect(setDatabase).toHaveBeenLastCalledWith('mwi.db')
        http.get.mockClear()
    }
})

test('setDb selects the database before loading lands and clears it on disconnect', async () => {
    http.post.mockImplementation(route({'/api/connect': connected('mwi.db')}))
    http.get.mockImplementation(route(ENGINE))
    const context = mount()

    context().setDb('/data/mwi.db')
    await wait(() => expect(http.get).toHaveBeenCalledWith('/api/tags?landId=1'))

    // The header carries the file name alone, set before the first data request
    const selection = setDatabase.mock.calls.findIndex(([name]) => name === 'mwi.db')
    const lands = http.get.mock.calls.findIndex(([url]) => url === '/api/lands')
    expect(selection).not.toBe(-1)
    expect(setDatabase.mock.invocationCallOrder[selection])
        .toBeLessThan(http.get.mock.invocationCallOrder[lands])

    context().setDb('')

    expect(setDatabase).toHaveBeenLastCalledWith(null)
})
