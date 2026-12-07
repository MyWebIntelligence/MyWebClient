// Fichier: client/src/components/App/App.test.jsx
// Description: Tests de caractérisation de l'application montée en entier : routage selon le
// jeton, rendu de l'application principale et déconnexion. La vérification du jeton (fetch) et
// le client HTTP partagé (http.js) sont simulés ; les minuteurs simulés tiennent l'attente de
// la première connexion à la base. Un test qui fige un défaut porte l'identifiant du constat.

import React from 'react'
import {act, fireEvent, render} from '@testing-library/react'
import App from './App'
import http, {setFailureHandler} from '../../app/http'
import {flushPromises, refuse, reported, route} from '../../testUtils'

jest.mock('../../app/http', () => ({
    __esModule: true,
    default: {get: jest.fn(), post: jest.fn()},
    setDatabase: jest.fn(),
    setFailureHandler: jest.fn(),
}))

const USER = {id: 1, username: 'reader', role: 'user'}
const originalFetch = global.fetch

// Answers the check of the token, GET /api/auth/me, with the given user
const answerMe = user => {
    global.fetch = jest.fn(() => Promise.resolve({ok: true, json: () => Promise.resolve(user)}))
}

// Renders the application and lets the check of the token answer
const mountApp = async () => {
    const result = render(<App/>)
    await act(async () => {
        await flushPromises()
    })
    return result
}

// The application waits one second before it connects to the database it remembers
const waitForConnection = () => act(() => { jest.advanceTimersByTime(1000) })

// At the end of a test: runs every timer still set, React's scheduler included, then counts the
// requests they sent and the timers left
const settle = async () => {
    const sent = () => http.get.mock.calls.length + http.post.mock.calls.length
    const before = sent()
    act(() => { jest.runAllTimers() })
    await act(async () => {
        await flushPromises()
    })
    return {requests: sent() - before, timers: jest.getTimerCount()}
}

beforeEach(() => {
    // Before the fake timers, which are mocks too: a reset after them would empty them
    jest.resetAllMocks()
    jest.useFakeTimers()
    localStorage.clear()
    window.history.pushState({}, '', '/')
    jest.spyOn(console, 'log').mockImplementation(() => {})
    // A request that the test does not answer stays pending
    http.get.mockImplementation(route({}))
    http.post.mockImplementation(route({}))
})

afterEach(() => {
    console.log.mockRestore()
    global.fetch = originalFetch
    jest.useRealTimers()
})

test('redirects to login without token', async () => {
    answerMe(USER)

    const {getByText} = await mountApp()

    expect(window.location.pathname).toBe('/login')
    expect(getByText('Se connecter')).toBeInTheDocument()
    expect(global.fetch).not.toHaveBeenCalled()
    expect(await settle()).toEqual({requests: 0, timers: 0})
})

test('renders main app for authenticated user', async () => {
    localStorage.setItem('auth_token', 'synthetic-test-token')
    answerMe(USER)

    const {container, getByText, getByPlaceholderText} = await mountApp()

    expect(global.fetch.mock.calls).toEqual([
        ['/api/auth/me', {headers: {Authorization: 'Bearer synthetic-test-token'}}],
    ])
    expect(window.location.pathname).toBe('/')
    // The header, the side bar with the land and the tags, the main view waiting for a database
    expect(getByPlaceholderText('Paste database file path here')).toBeInTheDocument()
    expect(getByText('Déconnexion')).toBeInTheDocument()
    expect(getByText('Waiting for database connection...')).toBeInTheDocument()
    expect(getByText('Tags')).toBeInTheDocument()
    expect(container.querySelector('.ExpressionExplorer')).not.toBeNull()

    // No database remembered: the first connection clears the designation and sends nothing
    waitForConnection()
    expect(http.post).not.toHaveBeenCalled()
    expect(await settle()).toEqual({requests: 0, timers: 0})
})

test('failed request shows the error banner', async () => {
    localStorage.setItem('auth_token', 'synthetic-test-token')
    localStorage.setItem('dbFile', 'missing.db')
    answerMe(USER)
    // The connection to the remembered database is refused
    http.post.mockImplementation(route({'/api/connect': () => reported(setFailureHandler, refuse(404, {error: 'Database not found'}))}))
    const {container, getByText} = await mountApp()

    waitForConnection()
    await act(async () => {
        await flushPromises()
    })

    expect(container.querySelector('[role="alert"]').textContent).toBe('La requête a échoué (statut 404) : Database not found×')
    fireEvent.click(container.querySelector('button[aria-label="Fermer"]'))
    expect(container.querySelector('[role="alert"]')).toBeNull()
    // The rest of the application stays in place
    expect(getByText('Déconnexion')).toBeInTheDocument()
    expect(await settle()).toEqual({requests: 0, timers: 0})
})

test('logout removes token and db file key', async () => {
    localStorage.setItem('auth_token', 'synthetic-test-token')
    localStorage.setItem('dbFile', '/data/mwi.db')
    answerMe(USER)
    const {getByText} = await mountApp()
    waitForConnection()
    expect(http.post.mock.calls).toEqual([['/api/connect', {db: '/data/mwi.db'}]])

    fireEvent.click(getByText('Déconnexion'))

    expect(window.location.pathname).toBe('/login')
    expect(getByText('Se connecter')).toBeInTheDocument()
    // Neither the session nor the path of the database stay for the next session
    expect({token: localStorage.getItem('auth_token'), dbFile: localStorage.getItem('dbFile')})
        .toEqual({token: null, dbFile: null})
    expect(await settle()).toEqual({requests: 0, timers: 0})
})
