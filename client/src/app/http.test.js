// Fichier: client/src/app/http.test.js
// Description: Tests du client HTTP partagé. L'adaptateur d'axios est remplacé pour chaque
// requête : aucune requête ne quitte le test et les en-têtes transmis se relisent.

import http, {setDatabase} from './http'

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
