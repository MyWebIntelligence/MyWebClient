// Fichier: client/src/components/App/ErrorBanner.test.jsx
// Description: Tests du bandeau qui affiche la dernière requête en échec, rendu sous un contexte
// simulé : message, référence de la ligne du journal du serveur, fermeture. Le dernier test monte
// le vrai ConfigContext et le vrai client HTTP, dont seul l'adaptateur est remplacé : aucune
// requête ne quitte le test.

import React from 'react'
import {act, fireEvent, render} from '@testing-library/react'
import http from '../../app/http'
import {ConfigContext, Context} from '../../app/Context'
import ErrorBanner from './ErrorBanner'
import {flushPromises, renderWithContext} from '../../testUtils'

const FAILED = {status: 500, message: 'La requête a échoué (statut 500) : Database error in getExpressions', requestId: 'f00d'}
const banner = container => container.querySelector('[role="alert"]')

test('shows message and dismisses', () => {
    const {container, updateContext} = renderWithContext(<ErrorBanner/>, {lastError: FAILED})

    expect(banner(container).textContent).toBe('La requête a échoué (statut 500) : Database error in getExpressions Référence : f00d×')

    fireEvent.click(container.querySelector('button[aria-label="Fermer"]'))
    expect(banner(container)).toBeNull()

    // The next failure shows again, here without a reference
    updateContext({lastError: {status: null, message: 'Le serveur ne répond pas : la requête n\'a pas abouti', requestId: null}})
    expect(banner(container).textContent).toBe('Le serveur ne répond pas : la requête n\'a pas abouti×')

    // Closed, then a failure of the same text, as each request to a stopped server gives: shown again
    fireEvent.click(container.querySelector('button[aria-label="Fermer"]'))
    updateContext({lastError: {status: null, message: 'Le serveur ne répond pas : la requête n\'a pas abouti', requestId: null}})
    expect(banner(container).textContent).toBe('Le serveur ne répond pas : la requête n\'a pas abouti×')
})

test('shows nothing without a failure', () => {
    const {container} = renderWithContext(<ErrorBanner/>)

    expect(container.innerHTML).toBe('')
})

test('failed request of the real context reaches the banner', async () => {
    const adapter = http.defaults.adapter
    // The server refuses every request, as axios rejects an error status
    http.defaults.adapter = config => Promise.reject(Object.assign(new Error('Request failed with status code 503'), {
        config: config,
        response: {status: 503, data: {error: 'Database is busy', request_id: 'cafe'}, headers: {}},
    }))
    let value
    const {container} = render(
        <ConfigContext>
            <ErrorBanner/>
            <Context.Consumer>{v => { value = v; return null }}</Context.Consumer>
        </ConfigContext>
    )
    try {
        let rejected
        await act(async () => {
            value.getDomain(4).catch(error => { rejected = error.response.status })
            await flushPromises()
        })

        // The caller gets the rejection, the banner the message
        expect(rejected).toBe(503)
        expect(container.querySelector('[role="alert"]').textContent)
            .toBe('La requête a échoué (statut 503) : Database is busy Référence : cafe×')
    } finally {
        http.defaults.adapter = adapter
    }
})
