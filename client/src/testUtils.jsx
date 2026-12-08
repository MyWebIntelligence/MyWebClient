// Fichier: client/src/testUtils.jsx
// Description: Outils communs des tests de l'interface : contexte simulé et rendu d'un composant
// sous ce contexte, rendu du vrai ConfigContext avec accès à sa valeur courante, réponses HTTP
// scriptées pour le client simulé, vidage de la file des promesses.

import React from 'react'
import {render} from '@testing-library/react'
import {ConfigContext, Context} from './app/Context'

// The value ConfigContext passes down before any connection, read from the provider itself: the
// simulated context has the same keys as the real one, state and functions.
const realValue = () => new ConfigContext({}).render().props.value

// The functions of ConfigContext that send a request: each returns the promise of its request.
// Context.test.js checks this list against the real context.
export const REQUEST_FUNCTIONS = [
    'setDb', 'getLand', 'getExpressions', 'getDomain', 'getExpression', 'deleteExpression',
    'getPrevExpression', 'getNextExpression', 'getReadable', 'saveReadable', 'getTags', 'setTags',
    'updateTag', 'getTaggedContent', 'getAllTaggedContent', 'readTaggedContent', 'deleteTaggedContent',
    'tagContent', 'updateTagContent', 'deleteMedia', 'countExpressionDeletion', 'deleteTag',
]

/**
 * A context value for a component rendered alone: the initial state of ConfigContext, one
 * vi.fn() for each of its functions, then the overrides.
 * A function that sends a request resolves at once, as if the server had answered.
 * notFocused answers true, as when no field has the focus: the keyboard shortcuts listen.
 * @param {object} overrides - State values or functions that replace the defaults.
 */
export const mockContext = (overrides = {}) => {
    const value = {...realValue()}
    Object.keys(value).forEach(key => {
        if (typeof value[key] === 'function') {
            value[key] = REQUEST_FUNCTIONS.includes(key) ? vi.fn(() => Promise.resolve()) : vi.fn()
        }
    })
    value.notFocused = vi.fn(() => true)
    return {...value, ...overrides}
}

/**
 * Renders a component under a simulated context.
 * Returns what render returns, plus `context`, the value in place, and `updateContext`, which
 * renders again with some keys changed, as a new render of the provider would.
 * @param {JSX.Element} ui - The component to render.
 * @param {object} overrides - Passed to mockContext.
 */
export const renderWithContext = (ui, overrides = {}) => {
    let context = mockContext(overrides)
    // The land and the expression in view, read from the value in place at the time of the call,
    // as the real context reads its state
    context.shownLandId = vi.fn(() => context.currentLand ? context.currentLand.id : null)
    context.shownExpressionId = vi.fn(() => context.currentExpression ? context.currentExpression.id : null)
    const wrap = () => <Context.Provider value={context}>{ui}</Context.Provider>
    const result = render(wrap())
    return {
        ...result,
        context: () => context,
        updateContext: changes => {
            context = {...context, ...changes}
            result.rerender(wrap())
        },
    }
}

/**
 * Renders the real ConfigContext and returns what render returns, plus `context`, a reader of its
 * current value. The file that calls it simulates app/http.js with vi.mock.
 */
export const renderConfigContext = () => {
    let value
    const result = render(
        <ConfigContext>
            <Context.Consumer>{v => {
                value = v
                return null
            }}</Context.Consumer>
        </ConfigContext>
    )
    return {...result, context: () => value}
}

// An answer of the server, as axios resolves it
export const reply = data => Promise.resolve({data: data})

// A refusal of the server, as axios rejects it on an error status
export const refuse = (status, data = {error: 'refused'}) => Promise.reject(Object.assign(
    new Error(`Request failed with status code ${status}`),
    {response: {status: status, data: data}}
))

// A request that the server never answered, as axios rejects it when the server is down
export const unanswered = () => Promise.reject(new Error('Network Error'))

/**
 * Passes a failed request to the failure handler that the context registered, as the interceptor
 * of http.js does before the caller gets the rejection, and returns the rejection. The test file
 * simulates http.js: its setFailureHandler records the handler. Without a handler registered, the
 * rejection only reaches the caller.
 * @param {Function} setFailureHandler - The simulated setFailureHandler of the test file.
 * @param {Promise} rejection - A failed request, from refuse or unanswered.
 */
export const reported = (setFailureHandler, rejection) => {
    // The handler last registered, as in http.js: null once the context has removed it
    const calls = setFailureHandler.mock.calls
    const handler = calls.length > 0 ? calls[calls.length - 1][0] : null
    if (handler) {
        rejection.catch(handler)
    }
    return rejection
}

/**
 * An implementation for the simulated http.get or http.post: each request gets the answer of the
 * handler of its path, called with the body and the full URL. A request that no handler serves
 * stays pending, like a server that never answers: it shows in the recorded calls, and nothing
 * rejects once the test is over.
 * @param {object} handlers - Path (without query string) to a function that returns a promise.
 */
export const route = handlers => (url, body) => {
    const handler = handlers[url.split('?')[0]]
    return handler ? handler(body, url) : new Promise(() => {})
}

// The real setImmediate, kept before a test installs the fake timers of vitest: the fake one would
// count each flush among the pending timers that a test checks are gone.
const realSetImmediate = setImmediate

/**
 * Resolves after every promise callback already queued, and those they queue in turn, has run.
 * Works under the fake timers of vitest and leaves no timer behind. A test calls it before it ends,
 * so that no answer reaches a component or the context after the test, where vitest would report
 * it against whichever test runs then.
 */
export const flushPromises = () => new Promise(resolve => realSetImmediate(resolve))
