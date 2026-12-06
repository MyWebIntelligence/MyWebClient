// Fichier: client/src/app/http.test.js
// Description: Tests du client HTTP partagé. L'adaptateur d'axios est remplacé pour chaque
// requête : aucune requête ne quitte le test et les en-têtes transmis se relisent.

import http from './http'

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
