// Fichier: client/src/app/http.test.js
// Description: Tests du client HTTP partagé. L'adaptateur d'axios est remplacé pour chaque
// requête : aucune requête ne quitte le test et les en-têtes transmis se relisent.

import http, {setDatabase, setFailureHandler} from './http'

// Stands in for the network: resolves with the config the adapter received.
const echoAdapter = config => Promise.resolve({
    data: null,
    status: 200,
    statusText: 'OK',
    headers: {},
    config: config,
})

beforeEach(() => {
    localStorage.clear()
    // The selection lives in the module: one test must not leave it to the next
    setDatabase(null)
})

test('attaches the stored token as a Bearer Authorization header', async () => {
    localStorage.setItem('auth_token', 'synthetic-test-token')

    const res = await http.get('/api/lands', {adapter: echoAdapter})

    expect(res.config.headers.Authorization).toBe('Bearer synthetic-test-token')
})

test('sends no Authorization header without a stored token', async () => {
    const res = await http.get('/api/lands', {adapter: echoAdapter})

    expect(res.config.headers).not.toHaveProperty('Authorization')
})

test('sends the selected database as X-MWI-Database', async () => {
    setDatabase('mwi.db')
    const selected = await http.get('/api/lands', {adapter: echoAdapter})
    setDatabase(null)
    const cleared = await http.get('/api/lands', {adapter: echoAdapter})

    expect(selected.config.headers['X-MWI-Database']).toBe('mwi.db')
    expect(cleared.config.headers).not.toHaveProperty('X-MWI-Database')
})

test('sends the token and the selected database together', async () => {
    localStorage.setItem('auth_token', 'synthetic-test-token')
    setDatabase('mwi.db')

    const res = await http.get('/api/lands', {adapter: echoAdapter})

    expect(res.config.headers.Authorization).toBe('Bearer synthetic-test-token')
    expect(res.config.headers['X-MWI-Database']).toBe('mwi.db')
})

test('sends a database name outside ASCII encoded as a URI component', async () => {
    setDatabase('été.db')

    const res = await http.get('/api/lands', {adapter: echoAdapter})

    expect(res.config.headers['X-MWI-Database']).toBe('%C3%A9t%C3%A9.db')
})

test('failed response reaches the registered handler', async () => {
    const handler = jest.fn()
    // Refused with an error status, as axios rejects it; and left unanswered, with no response
    const refused = Object.assign(new Error('Request failed with status code 503'), {
        response: {status: 503, data: {error: 'Database is busy'}, headers: {}},
    })
    const unanswered = new Error('Network Error')
    setFailureHandler(handler)

    // The caller still gets the rejection
    await expect(http.get('/api/lands', {adapter: () => Promise.reject(refused)})).rejects.toBe(refused)
    await expect(http.post('/api/tags', {}, {adapter: () => Promise.reject(unanswered)})).rejects.toBe(unanswered)
    await http.get('/api/lands', {adapter: echoAdapter})

    // Each failure once, the success not at all
    expect(handler.mock.calls).toEqual([[refused], [unanswered]])

    // Without a handler, the failure only reaches the caller
    setFailureHandler(null)
    await expect(http.get('/api/lands', {adapter: () => Promise.reject(refused)})).rejects.toBe(refused)
    expect(handler).toHaveBeenCalledTimes(2)
})
