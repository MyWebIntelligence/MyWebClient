// Fichier: client/src/components/ExpressionExplorer/ExpressionExplorer.test.jsx
// Description: Tests de caractérisation de la liste des expressions, rendue sous un contexte
// simulé : affichage, tri, pagination, suppression de la sélection et raccourcis clavier.
// Les derniers tests montent le vrai ConfigContext autour de la liste et de la fiche, le client
// HTTP simulé. Un test qui fige un défaut porte l'identifiant du constat.

import React from 'react'
import qs from 'qs'
import {act, fireEvent, render} from '@testing-library/react'
import http, {getDatabase} from '../../app/http'
import {ConfigContext, Context} from '../../app/Context'
import ExpressionExplorer from './ExpressionExplorer'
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

const LAND = {id: 1, name: 'land one', description: 'synthetic', expressionCount: 120}
const EXPRESSIONS = [
    {id: 7, title: 'seven', domainId: 3, domainName: 'example.org', relevance: 2, tagCount: 1, url: 'https://example.org/7'},
    {id: 8, title: 'eight', domainId: 4, domainName: 'example.net', relevance: 5, tagCount: 0, url: 'https://example.net/8'},
]
// The second page of three, the list sorted by id
const LISTED = {currentLand: LAND, expressions: EXPRESSIONS, currentPage: 2, pageCount: 3}

const KEY = {left: 37, right: 39, d: 68}
const press = (keyCode, modifiers = {}) => fireEvent.keyDown(document, {keyCode: keyCode, ...modifiers})
// The check box of the row of an expression
const selectRow = (container, id) => fireEvent.click(container.querySelector(`.expressionSelect[data-expressionid="${id}"]`))
// A button by its whole text: the underlined shortcut letter splits it in two elements
const button = (container, text) => [...container.querySelectorAll('button')].find(b => b.textContent === text)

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
})

// What console.error received: each message, with the status of the refusal it logs
const logged = () => console.error.mock.calls.map(([message, error]) => [message, error && error.response ? error.response.status : error])
// What the server counts before deleting the selection, answered at once
const counted = () => vi.fn(() => Promise.resolve({deleted: 1, taggedContentDeleted: 2}))

test('lists expressions with page indicator', () => {
    const {container} = renderWithContext(<ExpressionExplorer/>, LISTED)

    const rows = [...container.querySelectorAll('tbody tr')]
        .map(row => [...row.querySelectorAll('td')].map(cell => cell.textContent))
    expect(rows).toEqual([
        ['', '7', 'seven', 'example.org', '2', '1', ''],
        ['', '8', 'eight', 'example.net', '5', '0', ''],
    ])
    expect(container.querySelector('.paginator .h5').textContent).toBe('2/3')
    expect(container.querySelector('h2 .badge').textContent).toBe('120')
})

test('column headers send logical sort identifiers', () => {
    const {container, context, updateContext} = renderWithContext(<ExpressionExplorer/>, LISTED)
    // The header that carries the sort hint, and the direction of its caret
    const hinted = () => [...container.querySelectorAll('thead th > span .text-primary')]
        .map(hint => [hint.textContent.trim(), hint.querySelector('i').className])

    // #, Title, Domain, Relevance, Tags: the identifiers that the server translates
    container.querySelectorAll('thead th > span').forEach(header => fireEvent.click(header))

    expect(context().setSortColumn.mock.calls).toEqual([['id'], ['title'], ['domain'], ['relevance'], ['tags']])
    // The initial sort, by id in ascending order, then a descending sort by tag count
    expect(hinted()).toEqual([['#', 'fas fa-caret-up']])
    updateContext({sortColumn: 'tags', sortOrder: -1})
    expect(hinted()).toEqual([['Tags', 'fas fa-caret-down']])
})

test('arrows and arrow keys change page', () => {
    const {container, context, updateContext} = renderWithContext(<ExpressionExplorer/>, LISTED)

    fireEvent.click(container.querySelector('.fa-arrow-left'))
    fireEvent.click(container.querySelector('.fa-arrow-right'))
    press(KEY.left)
    press(KEY.right)

    expect(context().setCurrentPage.mock.calls).toEqual([[1], [3], [1], [3]])

    // On the last page, the next page does not exist
    context().setCurrentPage.mockClear()
    updateContext({currentPage: 3})
    fireEvent.click(container.querySelector('.fa-arrow-right'))
    press(KEY.right)
    expect(context().setCurrentPage).not.toHaveBeenCalled()
})

test('drop selection reloads after delete settles', async () => {
    let answer
    const {container, context} = renderWithContext(<ExpressionExplorer/>, {
        ...LISTED,
        countExpressionDeletion: counted(),
        // A deletion that the server answers when the test says so
        deleteExpression: vi.fn(() => new Promise(resolve => { answer = resolve })),
    })
    const reloads = () => ({land: context().getLand.mock.calls, list: context().getExpressions.mock.calls})
    selectRow(container, 8)

    fireEvent.click(button(container, 'Drop selection'))
    // The count answers, then the confirmation
    await flushPromises()

    expect(window.confirm).toHaveBeenCalledWith('Are you sure to drop selected expressions?\nThis deletes 1 expression(s) and 2 tagged content(s).')
    expect(context().deleteExpression.mock.calls).toEqual([[[8]]])
    // Nothing loads again while the deletion has no answer
    expect(reloads()).toEqual({land: [], list: []})

    answer(true)
    await flushPromises()

    expect(reloads()).toEqual({land: [[1]], list: [[1]]})
})

test('drop selection confirmation states counts', async () => {
    let answer
    const {container, context} = renderWithContext(<ExpressionExplorer/>, {
        ...LISTED,
        // A count that the server answers when the test says so
        countExpressionDeletion: vi.fn(() => new Promise(resolve => { answer = resolve })),
    })
    selectRow(container, 7)
    selectRow(container, 8)

    fireEvent.click(button(container, 'Drop selection'))

    // The count of the selection is asked for first; nothing is confirmed nor deleted before its answer
    expect(context().countExpressionDeletion.mock.calls).toEqual([[[7, 8]]])
    await flushPromises()
    expect(window.confirm).not.toHaveBeenCalled()
    expect(context().deleteExpression).not.toHaveBeenCalled()

    answer({deleted: 2, taggedContentDeleted: 5})
    await flushPromises()

    expect(window.confirm.mock.calls).toEqual([['Are you sure to drop selected expressions?\nThis deletes 2 expression(s) and 5 tagged content(s).']])
    expect(context().deleteExpression.mock.calls).toEqual([[[7, 8]]])
})

test('failed delete is logged then list reloads', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const {container, context} = renderWithContext(<ExpressionExplorer/>, {
        ...LISTED,
        countExpressionDeletion: counted(),
        deleteExpression: vi.fn(() => refuse(403)),
    })
    selectRow(container, 8)

    fireEvent.click(button(container, 'Drop selection'))
    await flushPromises()

    // The failure is logged, nothing else: the list the server keeps is loaded again
    expect(logged()).toEqual([['Failed to delete expressions 8', 403]])
    expect({land: context().getLand.mock.calls, list: context().getExpressions.mock.calls}).toEqual({land: [[1]], list: [[1]]})
})

test('drop answered after another land opened reloads nothing', async () => {
    let answer
    const {container, context, updateContext} = renderWithContext(<ExpressionExplorer/>, {
        ...LISTED,
        countExpressionDeletion: counted(),
        deleteExpression: vi.fn(() => new Promise(resolve => { answer = resolve })),
    })
    selectRow(container, 8)
    fireEvent.click(button(container, 'Drop selection'))
    // The count answers: the deletion is sent
    await flushPromises()
    expect(context().deleteExpression.mock.calls).toEqual([[[8]]])

    // The user opens the second land before the server answers the deletion
    updateContext({currentLand: {...LAND, id: 2, name: 'land two'}, expressions: []})
    await act(async () => {
        answer(true)
        await flushPromises()
    })

    // The first land, left, is not loaded again
    expect({land: context().getLand.mock.calls, list: context().getExpressions.mock.calls}).toEqual({land: [], list: []})
})

test('count answered after another land opened drops nothing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let answer
    const {container, context, updateContext} = renderWithContext(<ExpressionExplorer/>, {
        ...LISTED,
        // A count that the server answers when the test says so
        countExpressionDeletion: vi.fn(() => new Promise(resolve => { answer = resolve })),
    })
    selectRow(container, 8)
    fireEvent.click(button(container, 'Drop selection'))

    // The user opens the second land before the server answers the count
    updateContext({currentLand: {...LAND, id: 2, name: 'land two'}, expressions: []})
    await act(async () => {
        answer({deleted: 1, taggedContentDeleted: 2})
        await flushPromises()
    })

    // The gesture is abandoned: nothing is confirmed, deleted nor loaded again
    expect({
        confirmed: window.confirm.mock.calls,
        deleted: context().deleteExpression.mock.calls,
        land: context().getLand.mock.calls,
        list: context().getExpressions.mock.calls,
    }).toEqual({confirmed: [], deleted: [], land: [], list: []})
    // One line in the log says so
    expect(logged()).toEqual([
        ['Abandoned deleting expressions 8: the land in view changed before their count answered', undefined],
    ])
})

test('d key drops only with a selection', async () => {
    const {container, context} = renderWithContext(<ExpressionExplorer/>, {...LISTED, countExpressionDeletion: counted()})

    press(KEY.d)
    await flushPromises()

    // Without a selection, not even the count that comes before the confirmation
    expect(context().countExpressionDeletion).not.toHaveBeenCalled()
    expect(window.confirm).not.toHaveBeenCalled()
    expect(context().deleteExpression).not.toHaveBeenCalled()

    selectRow(container, 7)
    press(KEY.d)
    await flushPromises()

    expect(window.confirm).toHaveBeenCalledTimes(1)
    expect(context().deleteExpression.mock.calls).toEqual([[[7]]])
})

test('shortcuts ignore modifier keys', async () => {
    const {container, context} = renderWithContext(<ExpressionExplorer/>, LISTED)

    // Cmd+Right, Ctrl+Left, Alt+D: browser shortcuts, which the list leaves alone
    press(KEY.right, {metaKey: true})
    press(KEY.left, {ctrlKey: true})
    selectRow(container, 7)
    press(KEY.d, {altKey: true})

    expect(context().setCurrentPage).not.toHaveBeenCalled()
    expect(context().countExpressionDeletion).not.toHaveBeenCalled()
    expect(window.confirm).not.toHaveBeenCalled()
    expect(context().deleteExpression).not.toHaveBeenCalled()
    await flushPromises()
})

// The list and the expression view under the real ConfigContext

const id = url => Number(qs.parse(url.split('?')[1]).id)
// What the server answers at once, with the shapes of its routes
const SERVER = {
    '/api/lands': () => reply([{id: 1, name: 'land one'}, {id: 2, name: 'land two'}]),
    '/api/land': (body, url) => reply({...LAND, id: id(url), minRelevance: 0, maxRelevance: 9, minDepth: 0, maxDepth: 4}),
    '/api/expressions': () => reply(EXPRESSIONS),
    '/api/tags': () => reply([]),
    '/api/expression': (body, url) => reply({
        id: id(url), landId: 1, domainId: 3, domainName: 'example.org', title: `expression ${id(url)}`,
        readable: 'text', images: 'https://example.org/a.png', url: 'https://example.org/x',
    }),
    '/api/taggedContent': () => reply([]),
    '/api/next': () => reply(8),
}
// The paths of the GET requests sent since the last mockClear
const reads = () => http.get.mock.calls.map(([url]) => url.split('?')[0])

/**
 * Renders the real ConfigContext around the list, connects it, opens expression 7 of the first
 * land and turns edit mode on. The POST requests get the answers of `posts`.
 */
const openExpression = async posts => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    http.post.mockImplementation(route({'/api/connect': () => reply({database: 'mwi.db'}), ...posts}))
    http.get.mockImplementation(route(SERVER))
    let value
    const result = render(
        <ConfigContext>
            <ExpressionExplorer/>
            <Context.Consumer>{v => { value = v; return null }}</Context.Consumer>
        </ConfigContext>
    )
    await act(async () => {
        value.setDb('mwi.db')
        await flushPromises()
        value.getExpression(7)
        await flushPromises()
    })
    fireEvent.click(button(result.container, 'Edit'))
    http.get.mockClear()
    return {...result, context: () => value}
}

test('deleting from the expression view leaves the next expression open', async () => {
    const {container, context} = await openExpression({'/api/deleteExpression': () => reply(true)})

    // Every answer comes at once: the land reply, which closes the expression in view, comes after
    // the next expression has opened
    await act(async () => {
        fireEvent.click(button(container, 'Delete'))
        await flushPromises()
    })

    expect(context().currentExpression && context().currentExpression.id).toBe(8)
    // The next expression, then the land and its list, then the next expression again
    expect(reads()).toEqual([
        '/api/next', '/api/expression', '/api/taggedContent',
        '/api/land', '/api/expressions', '/api/expression', '/api/taggedContent',
    ])
    expect(console.error).not.toHaveBeenCalled()
})

test('next expression answered after the deletion stays open', async () => {
    const {container, context} = await openExpression({'/api/deleteExpression': () => reply(true)})
    // The next expression and the land wait for the test to release their answers
    const held = {}
    const hold = path => (body, url) => new Promise(resolve => { held[path] = () => resolve(SERVER[path](body, url)) })
    http.get.mockImplementation(route({...SERVER, '/api/next': hold('/api/next'), '/api/land': hold('/api/land')}))

    // The deletion has its answer, then the next expression, then the land
    await act(async () => {
        fireEvent.click(button(container, 'Delete'))
        await flushPromises()
    })
    await act(async () => {
        held['/api/next']()
        await flushPromises()
    })
    await act(async () => {
        held['/api/land']()
        await flushPromises()
    })

    expect(context().currentExpression && context().currentExpression.id).toBe(8)
})

test('deletion from the expression view answered after another land opened keeps that land', async () => {
    let answer
    const {container, context} = await openExpression({
        // The count is answered at once, the deletion when the test says so
        '/api/deleteExpression': body => body.dryRun ? reply({deleted: 1, taggedContentDeleted: 0})
            : new Promise(resolve => { answer = resolve }),
    })
    await act(async () => {
        fireEvent.click(button(container, 'Delete'))
        await flushPromises()
        // The user opens the second land before the server answers the deletion: the view closes
        context().getLand(2)
        await flushPromises()
    })
    http.get.mockClear()

    await act(async () => {
        answer({data: true})
        await flushPromises()
    })

    // The first land, left, is not loaded again
    expect(reads()).toEqual([])
    expect(context().currentLand.id).toBe(2)
    expect(console.error).not.toHaveBeenCalled()
})

test('an open expression sends no media deletion', async () => {
    const {container, context} = await openExpression({})
    http.post.mockClear()

    // A click on every slide of the media carousel and every element it holds: the deletion of a
    // media is withdrawn (CLI-037)
    await act(async () => {
        container.querySelectorAll('.carousel-item, .carousel-item *').forEach(element => fireEvent.click(element))
        await flushPromises()
    })

    // No request, no trash icon; nothing loads again, and the expression stays open
    expect(http.post).not.toHaveBeenCalled()
    expect(container.querySelectorAll('.carousel .fa-trash')).toHaveLength(0)
    expect(reads()).toEqual([])
    expect(context().currentExpression.id).toBe(7)
    expect(console.error).not.toHaveBeenCalled()
})

test('extracted text through the real context stays to be saved until saved', async () => {
    const {container, context} = await openExpression({'/api/readable': () => reply(true)})
    http.get.mockImplementation(route({...SERVER, '/api/readable': () => reply('extracted text')}))
    const view = () => ({text: container.querySelector('textarea').value, saveDisabled: button(container, 'Save').disabled})

    await act(async () => {
        fireEvent.click(button(container, 'Readabilize'))
        await flushPromises()
    })
    // The context writes the extracted text into the expression it holds; the view shows it, to save
    expect(view()).toEqual({text: 'extracted text', saveDisabled: false})
    // The expression loaded again from the server, which still holds the former text
    await act(async () => {
        context().getExpression(7)
        await flushPromises()
    })
    expect(view()).toEqual({text: 'extracted text', saveDisabled: false})

    await act(async () => {
        fireEvent.click(button(container, 'Save'))
        await flushPromises()
    })
    // Saved; a load of the list renders the context again and leaves the saved text
    await act(async () => {
        context().getExpressions(1)
        await flushPromises()
    })

    expect(http.post).toHaveBeenLastCalledWith('/api/readable', {id: 7, content: 'extracted text'})
    expect(view()).toEqual({text: 'extracted text', saveDisabled: true})
    expect(console.error).not.toHaveBeenCalled()
})

test('abandons deleting expressions when the database changed during their count', async () => {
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
    // a.db and b.db answer alike: their first land has the same id
    http.get.mockImplementation(route(SERVER))
    let value
    const {container} = render(
        <ConfigContext>
            <ExpressionExplorer/>
            <Context.Consumer>{v => { value = v; return null }}</Context.Consumer>
        </ConfigContext>
    )
    const connect = database => act(async () => {
        value.setDb(database)
        await flushPromises()
    })
    const drop = () => act(async () => {
        selectRow(container, 8)
        fireEvent.click(button(container, 'Drop selection'))
        await flushPromises()
    })
    const answer = () => act(async () => {
        answerCount()
        await flushPromises()
    })

    await connect('a.db')
    // The count of a.db waits; the user connects b.db, whose first land opens with the same id
    await drop()
    await connect('b.db')
    expect(value.currentLand.id).toBe(1)
    await answer()

    // The gesture is abandoned: nothing is confirmed nor deleted, and one line in the log says so
    expect({confirmed: window.confirm.mock.calls, deletions: deletions}).toEqual({
        confirmed: [],
        deletions: [{id: [8], dryRun: true, database: 'a.db'}],
    })
    expect(logged()).toEqual([
        ['Abandoned deleting expressions 8: the database in view changed before their count answered', undefined],
    ])

    // The same gesture, b.db still designated when the count answers, deletes in b.db
    deletions.length = 0
    await drop()
    await answer()

    expect({confirmed: window.confirm.mock.calls.length, deletions: deletions}).toEqual({
        confirmed: 1,
        deletions: [{id: [8], dryRun: true, database: 'b.db'}, {id: [8], database: 'b.db'}],
    })
})
