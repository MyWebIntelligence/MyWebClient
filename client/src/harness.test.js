// Fichier: client/src/harness.test.js
// Description: Tests de la chaîne de test de l'interface elle-même : les modules que les vues
// chargent se résolvent sous vitest comme dans le navigateur, et React y est en version 18.

import * as marked from 'marked'
import React from 'react'
import ReactDOM from 'react-dom'
import {flushPromises} from './testUtils'

test('runs on react 18', () => {
    // Les vues et @testing-library/react chargent ce react et ce react-dom : une seule version, la 18
    expect(React.version).toMatch(/^18\./)
    expect(ReactDOM.version).toBe(React.version)
})

test('a legacy root render passes on what the tree logs and drops only the legacy root notice', () => {
    // setupTests.js retire l'avis de la racine héritée pendant ReactDOM.render : ce que l'arbre
    // journalise passe, et render rend toujours l'instance de la racine
    vi.spyOn(console, 'error').mockImplementation(() => {})
    class Logs extends React.Component {
        render() {
            console.error('rendered')
            // Un avertissement de React émis pendant le rendu passe lui aussi : une liste sans clés
            return React.createElement('ul', null, [React.createElement('li'), React.createElement('li')])
        }
    }
    const container = document.createElement('div')

    const instance = ReactDOM.render(React.createElement(Logs), container)

    expect(console.error.mock.calls.map(([message]) => message.split('%s')[0])).toEqual(['rendered', 'Warning: Each child in a list should have a unique "key" prop.'])
    expect(instance).toBeInstanceOf(Logs)
    // L'avis de unmountComponentAtNode est parti à l'amorce (setupTests.js), avant l'espion
    ReactDOM.unmountComponentAtNode(container)
    expect(console.error).toHaveBeenCalledTimes(2)
    console.error.mockRestore()
})

test('marked parses markdown', () => {
    // Expression.jsx imports the module this way and renders the readable text through marked.parse
    expect(marked.parse('Some *text*')).toBe('<p>Some <em>text</em></p>\n')
})

test('flushPromises runs chained promise callbacks under fake timers and leaves no timer', async () => {
    vi.useFakeTimers()
    const steps = []
    Promise.resolve()
        .then(() => steps.push(1))
        .then(() => Promise.resolve().then(() => steps.push(2)))
        .then(() => steps.push(3))

    await flushPromises()

    expect(steps).toEqual([1, 2, 3])
    // A test that checks no timer is left behind must not see the flush itself
    expect(vi.getTimerCount()).toBe(0)
    vi.useRealTimers()
})
