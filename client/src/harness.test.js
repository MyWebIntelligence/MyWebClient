// Fichier: client/src/harness.test.js
// Description: Tests de la chaîne de test de l'interface elle-même : les modules que les vues
// chargent se résolvent sous jest comme dans le navigateur.

import * as marked from 'marked'
import {flushPromises} from './testUtils'

test('marked parses markdown', () => {
    // Expression.jsx imports the module this way and renders the readable text through marked.parse
    expect(marked.parse('Some *text*')).toBe('<p>Some <em>text</em></p>\n')
})

test('flushPromises runs chained promise callbacks under fake timers and leaves no timer', async () => {
    jest.useFakeTimers()
    const steps = []
    Promise.resolve()
        .then(() => steps.push(1))
        .then(() => Promise.resolve().then(() => steps.push(2)))
        .then(() => steps.push(3))

    await flushPromises()

    expect(steps).toEqual([1, 2, 3])
    // A test that checks no timer is left behind must not see the flush itself
    expect(jest.getTimerCount()).toBe(0)
    jest.useRealTimers()
})
