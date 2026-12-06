// Fichier: client/src/app/Util.test.js
// Description: Tests des temporisations de Util.js : chaque temporisation créée a son propre
// minuteur, qu'un nouvel appel de la même temporisation remplace.

import {createDelay} from './Util'

beforeEach(() => {
    jest.useFakeTimers()
})

afterEach(() => {
    jest.useRealTimers()
})

test('two instances both fire', () => {
    const first = jest.fn()
    const second = jest.fn()
    const delayFirst = createDelay()
    const delaySecond = createDelay()

    delayFirst(400, first, 'a')
    jest.advanceTimersByTime(200)
    delaySecond(400, second, 'b')
    jest.advanceTimersByTime(400)

    // Neither cancels the other
    expect({first: first.mock.calls, second: second.mock.calls}).toEqual({first: [['a']], second: [['b']]})
    expect(jest.getTimerCount()).toBe(0)
})

test('same instance debounces', () => {
    const callback = jest.fn()
    const delay = createDelay()

    delay(400, callback, 'first')
    jest.advanceTimersByTime(200)
    delay(400, callback, 'second')
    jest.advanceTimersByTime(399)

    expect(callback).not.toHaveBeenCalled()
    jest.advanceTimersByTime(1)
    // Only the last call fires, 400 ms after it, with its own argument
    expect(callback.mock.calls).toEqual([['second']])
    expect(jest.getTimerCount()).toBe(0)
})
