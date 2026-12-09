// Fichier: client/src/components/ExpressionExplorer/Expression.test.jsx
// Description: Tests de caractérisation de la fiche d'une expression, rendue sous un contexte
// simulé : affichage, sélection et étiquetage d'un extrait, raccourcis clavier, extraction et
// sauvegarde du texte lisible. jsdom fournit window.getSelection, mais sans mise en page : ni
// rectangle ni position. Les tests du mode lecture posent une doublure qui donne le texte et son
// premier rectangle, puis remettent celle de jsdom ; la sélection réelle reste à contrôler dans
// un navigateur. Un test qui fige un défaut porte l'identifiant du constat. Le dernier test monte
// le vrai ConfigContext autour de la fiche, le client HTTP simulé.

import React from 'react'
import {act, fireEvent, render as mount} from '@testing-library/react'
import http, {getDatabase} from '../../app/http'
import {ConfigContext, Context} from '../../app/Context'
import Expression from './Expression'
import {flushPromises, refuse, renderWithContext, reply, route} from '../../testUtils'

vi.mock('../../app/http', () => {
    // The database designated last, which getDatabase reads back, as in http.js
    let database = null
    return {
        default: {get: vi.fn(), post: vi.fn()},
        setDatabase: vi.fn(name => { database = name || null }),
        getDatabase: () => database,
        setFailureHandler: vi.fn(),
    }
})

const EXPRESSION = {
    id: 7, landId: 1, domainId: 3, domainName: 'example.org', title: 'Seven', description: 'About seven',
    url: 'https://example.org/7', readable: 'Some **bold** text', relevance: 2, depth: 1,
    images: 'https://example.org/a.png,https://example.org/b.png',
}
const TAGS = [{id: 2, name: 'first', depth: 0}, {id: 3, name: 'second', depth: 1}]
const OPENED = {
    currentExpression: EXPRESSION,
    currentExpressionTS: 1,
    currentLand: {id: 1, name: 'land one', expressionCount: 120},
    tags: TAGS,
    taggedContent: [],
    flatTags: vi.fn(() => TAGS),
}
// What the server counts before deleting expression 7, answered at once
const counted = () => vi.fn(() => Promise.resolve({deleted: 1, taggedContentDeleted: 2}))

const KEY = {escape: 27, left: 37, right: 39, d: 68, e: 69, r: 82, s: 83}
const press = keyCode => fireEvent.keyDown(document, {keyCode: keyCode})
// A button by its whole text: the underlined shortcut letter splits it in two elements
const button = (container, text) => [...container.querySelectorAll('button')].find(b => b.textContent === text)
const textarea = container => container.querySelector('textarea')
// Every slide of the media carousel and every element it holds
const slideElements = container => container.querySelectorAll('.carousel-item, .carousel-item *')
const readView = container => container.querySelector('.markdown-editor-content')
// The Save button of the tagging popup, next to its tag list
const popupSave = container => container.querySelector('.input-group-append button')
// The lines of the notice shown after a save, null without notice
const notice = container => {
    const alert = container.querySelector('[role="alert"]')
    return alert && [...alert.querySelectorAll('p')].map(line => line.textContent)
}

// The selection of jsdom, put back after each test
const realGetSelection = window.getSelection
// Stands in for the browser selection in read mode: the selected text and its first rectangle
const selectInPage = text => {
    window.getSelection = vi.fn(() => ({
        toString: () => text,
        rangeCount: 1,
        getRangeAt: () => ({getClientRects: () => [{top: 100, left: 20}]}),
    }))
}

const render = (overrides = {}) => renderWithContext(<Expression/>, {...OPENED, ...overrides})
const edit = (container, text) => fireEvent.change(textarea(container), {target: {value: text}})

beforeEach(() => {
    vi.spyOn(window, 'confirm').mockImplementation(() => true)
})

afterEach(() => {
    window.confirm.mockRestore()
    // Restored here, so that a failing test leaves the console of the next one alone
    if (console.error.mockRestore) {
        console.error.mockRestore()
    }
    if (console.log.mockRestore) {
        console.log.mockRestore()
    }
    window.getSelection = realGetSelection
})

test('renders title readable and media', () => {
    const {container} = render()

    expect({
        domain: container.querySelector('h5 .App-link').textContent,
        title: container.querySelector('h2').textContent,
        url: container.querySelector('small a').getAttribute('href'),
        description: container.querySelector('p.lead').textContent,
        readable: readView(container).innerHTML,
        badges: [...container.querySelectorAll('h5 .badge')].map(badge => badge.textContent),
        images: [...container.querySelectorAll('.carousel img')].map(img => img.getAttribute('src')),
        tagged: container.querySelector('.taggedContent .alert').textContent,
    }).toEqual({
        domain: 'example.org',
        title: 'Seven',
        url: 'https://example.org/7',
        description: 'About seven',
        readable: '<p>Some <strong>bold</strong> text</p>\n',
        badges: ['7', '2', '1'],
        images: ['https://example.org/a.png', 'https://example.org/b.png'],
        tagged: 'No content tagged yet.',
    })
})

test('read mode renders the readable text without active HTML', () => {
    const readable = 'Some **bold** text <img src="x.png" onerror="alert(1)"><script>alert(2)</script> and [a link](javascript:alert(3))'
    const {container} = render({currentExpression: {...EXPRESSION, readable: readable}})

    expect(readView(container).innerHTML).toBe('<p>Some <strong>bold</strong> text <img src="x.png"> and <a>a link</a></p>\n')
})

test('edit mode selection reports textarea offsets', () => {
    const {container, context} = render()
    fireEvent.click(button(container, 'Edit'))

    textarea(container).setSelectionRange(5, 13)
    fireEvent.mouseUp(textarea(container))

    expect(container.querySelector('.App-text-excerpt').textContent).toBe('**bold**')
    fireEvent.click(popupSave(container))
    expect(context().tagContent.mock.calls).toEqual([['2', 7, '**bold**', 5, 13]])
})

test('read mode selection reports first occurrence', () => {
    const {container, context} = render({currentExpression: {...EXPRESSION, readable: 'A text and another text'}})
    // The second "text" of the page is selected
    selectInPage('text')

    fireEvent.mouseUp(readView(container))
    fireEvent.click(popupSave(container))

    // The offsets are those of the first "text" of the source
    expect(context().tagContent.mock.calls).toEqual([['2', 7, 'text', 2, 6]])
})

test('read mode selection reports zero offsets when text not found', () => {
    const {container, context} = render()
    // Across the markup: the rendered text is not in the markdown source
    selectInPage('bold text')

    fireEvent.mouseUp(readView(container))
    fireEvent.click(popupSave(container))

    expect(context().tagContent.mock.calls).toEqual([['2', 7, 'bold text', 0, 0]])
})

test('tagging popup sends selection to tagContent', () => {
    const {container, context} = render()
    selectInPage('bold')
    fireEvent.mouseUp(readView(container))

    const options = [...container.querySelectorAll('.alert-success option')]
        .map(option => [option.value, option.textContent])
    fireEvent.change(container.querySelector('.alert-success select'), {target: {value: '3'}})
    fireEvent.click(popupSave(container))

    // The tags indented by depth, the chosen id sent as the string of the list
    expect(options).toEqual([['2', ' first'], ['3', '\u00a0 second']])
    expect(context().tagContent.mock.calls).toEqual([['3', 7, 'bold', 7, 11]])
    // The popup closes
    expect(container.querySelector('.alert-success')).toBeNull()
})

test('e key toggles edit mode', () => {
    const {container} = render()

    press(KEY.e)
    expect(textarea(container).value).toBe('Some **bold** text')
    press(KEY.e)
    expect(textarea(container)).toBeNull()
    expect(readView(container)).not.toBeNull()
})

test('d key requires edit mode', async () => {
    const {container, context} = render({countExpressionDeletion: counted()})

    // Outside edit mode the key does nothing, as the Delete button is disabled: not even the count
    // that comes before the confirmation
    expect(button(container, 'Delete').disabled).toBe(true)
    press(KEY.d)
    await flushPromises()
    expect(context().countExpressionDeletion).not.toHaveBeenCalled()
    expect(window.confirm).not.toHaveBeenCalled()
    expect(context().deleteExpression).not.toHaveBeenCalled()

    fireEvent.click(button(container, 'Edit'))
    press(KEY.d)
    await flushPromises()

    expect(window.confirm).toHaveBeenCalledWith('Are you sure to delete expression?\nThis deletes 1 expression(s) and 2 tagged content(s).')
    expect({
        count: context().countExpressionDeletion.mock.calls,
        next: context().getNextExpression.mock.calls,
        deleted: context().deleteExpression.mock.calls,
    }).toEqual({count: [[7]], next: [[7, 1]], deleted: [[7]]})
})

test('delete confirmation states expression and tagged content counts', async () => {
    let answer
    const {container, context} = render({
        // A count that the server answers when the test says so
        countExpressionDeletion: vi.fn(() => new Promise(resolve => { answer = resolve })),
    })
    const sent = () => ({next: context().getNextExpression.mock.calls, deleted: context().deleteExpression.mock.calls})
    fireEvent.click(button(container, 'Edit'))

    fireEvent.click(button(container, 'Delete'))

    // The count is asked for first; nothing is confirmed nor sent before its answer
    expect(context().countExpressionDeletion.mock.calls).toEqual([[7]])
    await flushPromises()
    expect(window.confirm).not.toHaveBeenCalled()
    expect(sent()).toEqual({next: [], deleted: []})

    answer({deleted: 1, taggedContentDeleted: 4})
    await flushPromises()

    expect(window.confirm.mock.calls).toEqual([['Are you sure to delete expression?\nThis deletes 1 expression(s) and 4 tagged content(s).']])
    expect(sent()).toEqual({next: [[7, 1]], deleted: [[7]]})
})

test('failed count request cancels deletion', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const {container, context} = render({countExpressionDeletion: vi.fn(() => refuse(503))})
    fireEvent.click(button(container, 'Edit'))

    fireEvent.click(button(container, 'Delete'))
    await flushPromises()

    // The failure is logged; nothing is confirmed, deleted nor loaded again
    expect(console.error.mock.calls.map(([message, error]) => [message, error.response.status])).toEqual([
        ['Failed to count what deleting expression #7 removes', 503],
    ])
    expect(window.confirm).not.toHaveBeenCalled()
    expect({
        next: context().getNextExpression.mock.calls,
        deleted: context().deleteExpression.mock.calls,
        land: context().getLand.mock.calls,
        list: context().getExpressions.mock.calls,
    }).toEqual({next: [], deleted: [], land: [], list: []})
})

test('count answered after another expression opened deletes nothing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let answer
    const {container, context, updateContext} = render({
        // A count that the server answers when the test says so
        countExpressionDeletion: vi.fn(() => new Promise(resolve => { answer = resolve })),
    })
    fireEvent.click(button(container, 'Edit'))
    fireEvent.click(button(container, 'Delete'))

    // The user opens expression 8 before the server answers the count
    updateContext({currentExpression: {...EXPRESSION, id: 8, title: 'Eight'}, currentExpressionTS: 2})
    await act(async () => {
        answer({deleted: 1, taggedContentDeleted: 2})
        await flushPromises()
    })

    // The gesture is abandoned: nothing is confirmed, deleted nor loaded again
    expect({
        confirmed: window.confirm.mock.calls,
        next: context().getNextExpression.mock.calls,
        deleted: context().deleteExpression.mock.calls,
        land: context().getLand.mock.calls,
        list: context().getExpressions.mock.calls,
        expression: context().getExpression.mock.calls,
    }).toEqual({confirmed: [], next: [], deleted: [], land: [], list: [], expression: []})
    // One line in the log says so
    expect(console.error.mock.calls).toEqual([
        ['Abandoned deleting expression #7: the expression in view changed before its count answered'],
    ])
})

test('delete expression reloads after delete settles', async () => {
    let answer
    const {container, context} = render({
        countExpressionDeletion: counted(),
        // A deletion that the server answers when the test says so
        deleteExpression: vi.fn(() => new Promise(resolve => { answer = resolve })),
    })
    const reloads = () => ({land: context().getLand.mock.calls, list: context().getExpressions.mock.calls})
    fireEvent.click(button(container, 'Edit'))

    fireEvent.click(button(container, 'Delete'))
    // The count answers, then the confirmation
    await flushPromises()

    // The next expression is asked for before the deletion
    expect({next: context().getNextExpression.mock.calls, deleted: context().deleteExpression.mock.calls})
        .toEqual({next: [[7, 1]], deleted: [[7]]})
    expect(context().getNextExpression.mock.invocationCallOrder[0])
        .toBeLessThan(context().deleteExpression.mock.invocationCallOrder[0])
    // Nothing loads again while the deletion has no answer
    expect(reloads()).toEqual({land: [], list: []})

    answer(true)
    await flushPromises()

    expect(reloads()).toEqual({land: [[1]], list: [[1]]})
})

test('media carousel offers no delete control', () => {
    const {container} = render()
    // Each slide of the carousel: its image, and what it holds
    const slides = () => [...container.querySelectorAll('.carousel-item')].map(slide => ({
        src: slide.querySelector('img').getAttribute('src'),
        holds: [...slide.children].map(child => child.tagName),
    }))
    const imagesOnly = [
        {src: 'https://example.org/a.png', holds: ['IMG']},
        {src: 'https://example.org/b.png', holds: ['IMG']},
    ]

    // The deletion of a media is withdrawn (CLI-037): the images only, in read mode as in edit mode
    expect(slides()).toEqual(imagesOnly)
    expect(container.querySelectorAll('.carousel .fa-trash')).toHaveLength(0)
    fireEvent.click(button(container, 'Edit'))
    expect(slides()).toEqual(imagesOnly)
    expect(container.querySelectorAll('.carousel .fa-trash')).toHaveLength(0)
})

test('clicking in the media carousel sends nothing', async () => {
    const {container, context} = render()
    // How many times each function of the context has been called
    const calls = () => Object.fromEntries(Object.keys(context())
        .filter(key => vi.isMockFunction(context()[key]))
        .map(key => [key, context()[key].mock.calls.length]))
    const before = calls()

    slideElements(container).forEach(element => fireEvent.click(element))
    await act(async () => {
        await flushPromises()
    })

    // The deletion of a media is withdrawn (CLI-037): in read mode, a click in the carousel calls
    // no function of the context, neither a write nor a reload
    expect(calls()).toEqual(before)
})

test('failed expression deletion is logged then the views reload', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const {container, context} = render({
        countExpressionDeletion: counted(),
        deleteExpression: vi.fn(() => refuse(403)),
    })
    fireEvent.click(button(container, 'Edit'))

    fireEvent.click(button(container, 'Delete'))
    // The click on the images that deleted a media (CLI-037, withdrawn) adds nothing
    slideElements(container).forEach(element => fireEvent.click(element))
    await act(async () => {
        await flushPromises()
    })

    // The failure is logged, nothing else; the land and the list load again, not the expression
    // whose deletion failed
    expect(console.error.mock.calls.map(([message, error]) => [message, error && error.response ? error.response.status : error])).toEqual([
        ['Failed to delete expression #7', 403],
    ])
    expect({
        land: context().getLand.mock.calls,
        list: context().getExpressions.mock.calls,
        expression: context().getExpression.mock.calls,
    }).toEqual({land: [[1]], list: [[1]], expression: []})
})

test('r key requires edit mode', () => {
    const {container, context} = render()

    // Outside edit mode the key does nothing, as the Readabilize button is disabled
    expect(button(container, 'Readabilize').disabled).toBe(true)
    press(KEY.r)
    expect(context().getReadable).not.toHaveBeenCalled()

    fireEvent.click(button(container, 'Edit'))
    press(KEY.r)

    expect(context().getReadable.mock.calls).toEqual([[7]])
})

test('s key requires edit mode', async () => {
    const {container, context} = render()
    fireEvent.click(button(container, 'Edit'))
    // In edit mode with nothing changed, the Save button is disabled: the key does nothing
    press(KEY.s)
    edit(container, 'edited text')
    // Back to read mode: the Save button is disabled again, and so is the key
    press(KEY.e)
    expect(button(container, 'Save').disabled).toBe(true)
    press(KEY.s)
    expect(context().saveReadable).not.toHaveBeenCalled()

    // In edit mode, with a change: the text of the editor is saved
    press(KEY.e)
    press(KEY.s)

    expect(context().saveReadable.mock.calls).toEqual([[7, 'edited text']])
    await act(async () => {
        await flushPromises()
    })
})

test('shortcuts ignore modifier keys', () => {
    const {container, context} = render()
    fireEvent.click(button(container, 'Edit'))
    edit(container, 'edited text')
    const pressWith = (keyCode, modifier) => fireEvent.keyDown(document, {keyCode: keyCode, [modifier]: true})

    // Cmd+R, Ctrl+S, Alt+Left and the like belong to the browser or the system, not to the view
    pressWith(KEY.r, 'metaKey')
    pressWith(KEY.s, 'ctrlKey')
    pressWith(KEY.d, 'altKey')
    pressWith(KEY.e, 'metaKey')
    pressWith(KEY.left, 'altKey')
    pressWith(KEY.right, 'ctrlKey')
    pressWith(KEY.escape, 'metaKey')

    expect({
        readable: context().getReadable.mock.calls,
        saved: context().saveReadable.mock.calls,
        counted: context().countExpressionDeletion.mock.calls,
        deleted: context().deleteExpression.mock.calls,
        prev: context().getPrevExpression.mock.calls,
        next: context().getNextExpression.mock.calls,
        closed: context().getExpression.mock.calls,
    }).toEqual({readable: [], saved: [], counted: [], deleted: [], prev: [], next: [], closed: []})
    expect(window.confirm).not.toHaveBeenCalled()
    // Still in edit mode, the change kept
    expect(textarea(container).value).toBe('edited text')
})

test('shortcuts still act with Shift', () => {
    const {container, context} = render()
    const pressWithShift = keyCode => fireEvent.keyDown(document, {keyCode: keyCode, shiftKey: true})

    // Shift is not a modifier: with it, E and R act as they do without it
    pressWithShift(KEY.e)
    expect(textarea(container)).not.toBeNull()
    pressWithShift(KEY.r)

    expect(context().getReadable.mock.calls).toEqual([[7]])
})

test('readabilize waits for reply and flags only real change', async () => {
    let answer
    const {container, context} = render({
        // An extraction that the server answers when the test says so
        getReadable: vi.fn(() => new Promise(resolve => { answer = resolve })),
    })
    const view = () => ({text: textarea(container).value, saveDisabled: button(container, 'Save').disabled})
    const extract = async text => {
        fireEvent.click(button(container, 'Readabilize'))
        await act(async () => {
            answer(text)
            await flushPromises()
        })
    }
    fireEvent.click(button(container, 'Edit'))

    // Nothing changes while the server has not answered
    fireEvent.click(button(container, 'Readabilize'))
    await act(async () => {
        await flushPromises()
    })
    expect(context().getReadable.mock.calls).toEqual([[7]])
    expect(view()).toEqual({text: 'Some **bold** text', saveDisabled: true})
    // The saved text again: nothing to save
    await act(async () => {
        answer('Some **bold** text')
        await flushPromises()
    })
    expect(view()).toEqual({text: 'Some **bold** text', saveDisabled: true})
    // No text extracted, as for an expression without URL: nothing changes
    await extract(null)
    expect(view()).toEqual({text: 'Some **bold** text', saveDisabled: true})

    // Another text: shown, and to be saved
    await extract('Extracted text')

    expect(view()).toEqual({text: 'Extracted text', saveDisabled: false})
})

test('failed readabilize leaves content and flag', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const {container} = render({getReadable: vi.fn(() => refuse(502))})
    fireEvent.click(button(container, 'Edit'))
    edit(container, 'edited text')

    fireEvent.click(button(container, 'Readabilize'))
    await act(async () => {
        await flushPromises()
    })

    // The failure is logged; the edit stays, still to be saved
    expect(console.error.mock.calls.map(([message, error]) => [message, error.response.status])).toEqual([
        ['Failed to extract the readable text of expression #7', 502],
    ])
    expect(textarea(container).value).toBe('edited text')
    expect(button(container, 'Save').disabled).toBe(false)
})

test('quit with confirmation in read mode posts edited content', async () => {
    const {container, context} = render()
    fireEvent.click(button(container, 'Edit'))
    edit(container, 'edited text')
    press(KEY.e)

    press(KEY.escape)

    expect(window.confirm).toHaveBeenCalledWith('Would you want to save your changes before quit?')
    // The text that the view holds, read mode included, where the view has no text field
    expect(context().saveReadable.mock.calls).toEqual([[7, 'edited text']])
    expect(context().getExpression.mock.calls).toEqual([[null]])
    await act(async () => {
        await flushPromises()
    })
})

test('save lowers changed flag once the server answers, for the text it sent', async () => {
    let answer
    const {container, context, updateContext} = render({
        saveReadable: vi.fn(() => new Promise(resolve => { answer = resolve })),
    })
    fireEvent.click(button(container, 'Edit'))
    edit(container, 'edited text')

    fireEvent.click(button(container, 'Save'))
    // Still to be saved while the server has not answered, and typed further meanwhile
    expect(button(container, 'Save').disabled).toBe(false)
    edit(container, 'edited text, then more')
    await act(async () => {
        answer(true)
        await flushPromises()
    })

    // The text sent is saved, the text typed since is not
    expect(context().saveReadable.mock.calls).toEqual([[7, 'edited text']])
    expect(button(container, 'Save').disabled).toBe(false)

    fireEvent.click(button(container, 'Save'))
    await act(async () => {
        answer(true)
        await flushPromises()
    })

    expect(context().saveReadable.mock.calls).toEqual([[7, 'edited text'], [7, 'edited text, then more']])
    expect(button(container, 'Save').disabled).toBe(true)
    // The context still holds the text loaded before: a new render of it leaves the saved text
    updateContext({isLoadingExpressions: true})
    expect(textarea(container).value).toBe('edited text, then more')
})

test('replies about an expression left change nothing in the next one', async () => {
    const answer = {}
    const {container, updateContext} = render({
        saveReadable: vi.fn(() => new Promise(resolve => { answer.save = resolve })),
        getReadable: vi.fn(() => new Promise(resolve => { answer.extract = resolve })),
    })
    fireEvent.click(button(container, 'Edit'))
    edit(container, 'edited text')
    fireEvent.click(button(container, 'Save'))
    fireEvent.click(button(container, 'Readabilize'))

    // Expression 8 opened before the server answers about expression 7
    updateContext({currentExpression: {...EXPRESSION, id: 8, readable: 'Eight text'}, currentExpressionTS: 2})
    await act(async () => {
        answer.save(true)
        answer.extract('Extracted text')
        await flushPromises()
    })

    expect(textarea(container).value).toBe('Eight text')
    expect(button(container, 'Save').disabled).toBe(true)
})

test('failed save keeps changed flag', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const {container} = render({saveReadable: vi.fn(() => refuse(500))})
    fireEvent.click(button(container, 'Edit'))
    edit(container, 'edited text')

    fireEvent.click(button(container, 'Save'))
    await act(async () => {
        await flushPromises()
    })

    expect(console.error.mock.calls.map(([message, error]) => [message, error.response.status])).toEqual([
        ['Failed to save the readable text of expression #7', 500],
    ])
    expect(textarea(container).value).toBe('edited text')
    expect(button(container, 'Save').disabled).toBe(false)
})

test('save shows the stale relevance notice', async () => {
    let answer
    const {container, updateContext} = render({
        saveReadable: vi.fn(() => new Promise(resolve => { answer = resolve })),
    })
    // The answer of the server: the relevance is not computed again on save
    const saved = {saved: true, relevanceStale: true, unmatchedTaggedContent: []}
    fireEvent.click(button(container, 'Edit'))
    edit(container, 'edited text')

    fireEvent.click(button(container, 'Save'))
    // No notice while the server has not answered
    expect(notice(container)).toBeNull()
    await act(async () => {
        answer(saved)
        await flushPromises()
    })

    expect(notice(container)).toEqual([
        'Relevance is out of date until land consolidate runs.',
        '0 tagged content(s) no longer located in the text.',
    ])
    // The same expression loaded again, as after tagging an excerpt: the notice stays
    updateContext({currentExpression: {...EXPRESSION}, currentExpressionTS: 2})
    expect(notice(container)).not.toBeNull()
    // Another expression opened: the notice, about expression 7, goes
    updateContext({currentExpression: {...EXPRESSION, id: 8, readable: 'Eight text'}, currentExpressionTS: 3})
    expect(notice(container)).toBeNull()
    // A save of expression 8 answered once expression 9 is open shows nothing in expression 9
    edit(container, 'edited eight')
    fireEvent.click(button(container, 'Save'))
    updateContext({currentExpression: {...EXPRESSION, id: 9, readable: 'Nine text'}, currentExpressionTS: 4})
    await act(async () => {
        answer(saved)
        await flushPromises()
    })
    expect(notice(container)).toBeNull()
})

test('save states how many extracts left the text', async () => {
    let answer
    const {container} = render({
        saveReadable: vi.fn(() => new Promise(resolve => { answer = resolve })),
    })
    const save = async unmatched => {
        fireEvent.click(button(container, 'Save'))
        await act(async () => {
            answer({saved: true, relevanceStale: true, unmatchedTaggedContent: unmatched})
            await flushPromises()
        })
    }
    fireEvent.click(button(container, 'Edit'))
    edit(container, 'edited text')

    // Two tagged contents, 4 and 9, whose text the server no longer locates in the saved text
    await save([4, 9])
    expect(notice(container)).toEqual([
        'Relevance is out of date until land consolidate runs.',
        '2 tagged content(s) no longer located in the text.',
    ])

    // The notice follows the last save, none left out of the text included
    edit(container, 'edited text, then more')
    await save([])
    expect(notice(container)).toEqual([
        'Relevance is out of date until land consolidate runs.',
        '0 tagged content(s) no longer located in the text.',
    ])
})

test('escape and arrows offer to save then navigate', async () => {
    const {container, context} = render()
    fireEvent.click(button(container, 'Edit'))
    edit(container, 'edited text')

    // Declined: no save, the change stays flagged
    window.confirm.mockImplementationOnce(() => false)
    press(KEY.left)
    // Accepted: the text of the editor is saved, once the server has answered
    press(KEY.right)
    await act(async () => {
        await flushPromises()
    })
    // Nothing left to save: no question
    press(KEY.escape)

    expect(window.confirm).toHaveBeenCalledTimes(2)
    expect({
        saved: context().saveReadable.mock.calls,
        prev: context().getPrevExpression.mock.calls,
        next: context().getNextExpression.mock.calls,
        closed: context().getExpression.mock.calls,
    }).toEqual({saved: [[7, 'edited text']], prev: [[7, 1]], next: [[7, 1]], closed: [[null]]})
})

test('context refresh keeps unsaved edit', () => {
    const {container, updateContext} = render()
    fireEvent.click(button(container, 'Edit'))
    edit(container, 'edited text')

    // A new value of the context, here a list being loaded, then the same expression loaded again,
    // as after tagging an excerpt
    updateContext({isLoadingExpressions: true})
    updateContext({currentExpression: {...EXPRESSION}, currentExpressionTS: 2})

    // The edit stays, still to be saved
    expect(textarea(container).value).toBe('edited text')
    expect(button(container, 'Save').disabled).toBe(false)
})

test('media carousel keeps unsaved edit', async () => {
    const {container, context} = render()
    fireEvent.click(button(container, 'Edit'))
    edit(container, 'edited text')

    slideElements(container).forEach(element => fireEvent.click(element))
    await act(async () => {
        await flushPromises()
    })

    // The expression is not loaded again, and the edit stays, still to be saved
    expect(context().getExpression).not.toHaveBeenCalled()
    expect(textarea(container).value).toBe('edited text')
    expect(button(container, 'Save').disabled).toBe(false)
})

test('reload discards unsaved edit', () => {
    const {container, context, updateContext} = render()
    fireEvent.click(button(container, 'Edit'))
    edit(container, 'edited text')

    fireEvent.click(button(container, 'Reload'))
    expect(context().getExpression.mock.calls).toEqual([[7]])
    // The expression as the server holds it
    updateContext({currentExpression: {...EXPRESSION, readable: 'Saved text'}, currentExpressionTS: 2})

    expect(textarea(container).value).toBe('Saved text')
    expect(button(container, 'Save').disabled).toBe(true)
})

test('another expression opened replaces unsaved edit', () => {
    const {container, updateContext} = render()
    fireEvent.click(button(container, 'Edit'))
    edit(container, 'edited text')

    // The user moves on to expression 8 and declines to save
    updateContext({currentExpression: {...EXPRESSION, id: 8, readable: 'Eight text'}, currentExpressionTS: 2})

    // The text of expression 8, with nothing to save
    expect(textarea(container).value).toBe('Eight text')
    expect(button(container, 'Save').disabled).toBe(true)
    // An edit of expression 8 is then kept as that of expression 7 was
    edit(container, 'edited eight')
    updateContext({currentExpression: {...EXPRESSION, id: 8, readable: 'Eight text'}, currentExpressionTS: 3})
    expect(textarea(container).value).toBe('edited eight')
})

test('abandons deleting the expression when the database changed during its count', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    // Each request to /api/deleteExpression, count or not, with the database designated as it left
    const deletions = []
    let answerCount
    http.post.mockImplementation(route({
        '/api/connect': body => reply({database: body.db}),
        // The count waits for the test; the deletion is answered at once
        '/api/deleteExpression': body => {
            deletions.push({...body, database: getDatabase()})
            return body.dryRun
                ? new Promise(resolve => { answerCount = () => resolve({data: {deleted: 1, taggedContentDeleted: 2}}) })
                : reply({deleted: 1, taggedContentDeleted: 2})
        },
    }))
    // a.db and b.db answer alike: the same first land, the same expression 7, and no next one
    http.get.mockImplementation(route({
        '/api/lands': () => reply([{id: 1, name: 'land one'}]),
        '/api/land': () => reply({id: 1, name: 'land one', description: 'synthetic', expressionCount: 1, minRelevance: 0, maxRelevance: 9, minDepth: 0, maxDepth: 4}),
        '/api/expressions': () => reply([]),
        '/api/tags': () => reply([]),
        '/api/expression': () => reply({...EXPRESSION}),
        '/api/taggedContent': () => reply([]),
        '/api/next': () => reply(null),
    }))
    let value
    const {container} = mount(
        <ConfigContext>
            <Context.Consumer>{v => {
                value = v
                return v.currentExpression ? <Expression/> : null
            }}</Context.Consumer>
        </ConfigContext>
    )
    // Connects the database, opens expression 7 of its first land and turns edit mode on
    const open = async database => {
        await act(async () => {
            value.setDb(database)
            await flushPromises()
            value.getExpression(7)
            await flushPromises()
        })
        fireEvent.click(button(container, 'Edit'))
    }
    const remove = () => act(async () => {
        fireEvent.click(button(container, 'Delete'))
        await flushPromises()
    })
    const answer = () => act(async () => {
        answerCount()
        await flushPromises()
    })

    await open('a.db')
    // The count of a.db waits; the user connects b.db and opens its expression of the same id
    await remove()
    await open('b.db')
    expect(value.currentExpression.id).toBe(7)
    await answer()

    // The gesture is abandoned: nothing is confirmed nor deleted, and one line in the log says so
    expect({confirmed: window.confirm.mock.calls, deletions: deletions}).toEqual({
        confirmed: [],
        deletions: [{id: 7, dryRun: true, database: 'a.db'}],
    })
    expect(console.error.mock.calls).toEqual([
        ['Abandoned deleting expression #7: the database in view changed before its count answered'],
    ])

    // The same gesture, b.db still designated when the count answers, deletes in b.db
    deletions.length = 0
    await remove()
    await answer()

    expect({confirmed: window.confirm.mock.calls.length, deletions: deletions}).toEqual({
        confirmed: 1,
        deletions: [{id: 7, dryRun: true, database: 'b.db'}, {id: 7, database: 'b.db'}],
    })
})
