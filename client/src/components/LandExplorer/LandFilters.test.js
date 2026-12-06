// Fichier: client/src/components/LandExplorer/LandFilters.test.js
// Description: Tests de caractérisation des filtres d'un land, rendus sous un contexte simulé :
// bornes et valeurs des curseurs, et fonctions du contexte appelées après la temporisation.
// Un test qui fige un défaut porte l'identifiant du constat.

import React from 'react'
import {act, fireEvent} from '@testing-library/react'
import LandFilters from './LandFilters'
import {renderWithContext} from '../../testUtils'

const BOUNDS = {minRelevance: 1, maxRelevance: 9, currentRelevance: 2, minDepth: 0, maxDepth: 4, currentDepth: 3}

// The relevance slider comes first, the depth slider second
const sliders = container => container.querySelectorAll('input[type="range"]')
const move = (slider, value) => fireEvent.change(slider, {target: {value: value}})
const advance = ms => act(() => { jest.advanceTimersByTime(ms) })

// At the end of a test: runs every timer still set, React's scheduler included, then counts the
// calls to the filter functions they made and the timers left. A pending delay would call one.
const settle = context => {
    const calls = () => context.setCurrentRelevance.mock.calls.length + context.setCurrentDepth.mock.calls.length
    const before = calls()
    act(() => { jest.runAllTimers() })
    return {calls: calls() - before, timers: jest.getTimerCount()}
}

beforeEach(() => {
    jest.useFakeTimers()
})

afterEach(() => {
    jest.useRealTimers()
})

test('applies relevance after 400 ms', () => {
    const {container, context} = renderWithContext(<LandFilters/>, BOUNDS)

    move(sliders(container)[0], '5')
    advance(399)

    expect(context().setCurrentRelevance).not.toHaveBeenCalled()
    advance(1)
    // The value of the slider, a string, is passed on as an integer
    expect(context().setCurrentRelevance.mock.calls).toEqual([[5]])
    expect(context().setCurrentDepth).not.toHaveBeenCalled()
    expect(settle(context())).toEqual({calls: 0, timers: 0})
})

test('applies depth after 400 ms', () => {
    const {container, context} = renderWithContext(<LandFilters/>, BOUNDS)

    move(sliders(container)[1], '1')
    advance(399)

    expect(context().setCurrentDepth).not.toHaveBeenCalled()
    advance(1)
    expect(context().setCurrentDepth.mock.calls).toEqual([[1]])
    expect(context().setCurrentRelevance).not.toHaveBeenCalled()
    expect(settle(context())).toEqual({calls: 0, timers: 0})
})

test('second slider cancels first within 400 ms (defect CLI-048)', () => {
    const {container, context} = renderWithContext(<LandFilters/>, BOUNDS)

    move(sliders(container)[0], '5')
    advance(200)
    move(sliders(container)[1], '1')
    advance(400)

    // Both sliders share one timer: the relevance change is lost
    expect({
        relevance: context().setCurrentRelevance.mock.calls,
        depth: context().setCurrentDepth.mock.calls,
    }).toEqual({relevance: [], depth: [[1]]})
    expect(settle(context())).toEqual({calls: 0, timers: 0})
})

test('sliders take bounds from context', () => {
    const {container, context} = renderWithContext(<LandFilters/>, BOUNDS)

    const shown = [...sliders(container)].map(input => ({
        min: input.getAttribute('min'),
        max: input.getAttribute('max'),
        value: input.value,
    }))
    expect(shown).toEqual([
        {min: '1', max: '9', value: '2'},
        {min: '0', max: '4', value: '3'},
    ])
    expect(settle(context())).toEqual({calls: 0, timers: 0})
})
