// Fichier: client/src/components/TagExplorer/TagExplorer.test.jsx
// Description: Tests de l'arbre des tags rendu sous un contexte simulé : ajout, renommage,
// déplacement, suppression d'un tag par son identifiant et son nom affiché après une confirmation
// chiffrée par le serveur, couleur envoyée dans une copie du tag ; les autres changements de
// l'arbre partent au contexte en entier ; les refus sont journalisés. jsdom n'a pas de canevas,
// dont le sélecteur de couleur se passe. Le glisser-déposer se simule par ses événements ; le
// geste réel reste à contrôler dans un navigateur. Le dernier test monte le vrai ConfigContext
// autour de l'arbre, le client HTTP simulé.

import React from 'react'
import {act, createEvent, fireEvent, render as mount, wait} from '@testing-library/react'
import http, {getDatabase} from '../../app/http'
import {ConfigContext, Context} from '../../app/Context'
import TagExplorer from './TagExplorer'
import {flushPromises, renderWithContext, reply, route} from '../../testUtils'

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

const TAGS = [
    {id: 1, name: 'Actors', color: '#ff0000', expanded: true, children: [
        {id: 2, name: 'Institutions', color: '#00ff00', children: []},
    ]},
    {id: 4, name: 'Themes', color: '#999999', children: []},
]
// What POST /api/deleteTag counts for each tag, with or without dryRun: Actors goes with
// Institutions and two contents, one of them through Institutions; Themes with one content
const COUNTS = {
    1: {deletedTags: 2, deletedTaggedContent: 2},
    2: {deletedTags: 1, deletedTaggedContent: 1},
    4: {deletedTags: 1, deletedTaggedContent: 1},
}

const getContext = HTMLCanvasElement.prototype.getContext
beforeAll(() => {
    // No 2D context: the checkerboard of the color picker is then left out
    HTMLCanvasElement.prototype.getContext = () => null
})
afterAll(() => {
    HTMLCanvasElement.prototype.getContext = getContext
})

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

const clone = value => JSON.parse(JSON.stringify(value))
const render = (tags = TAGS) => renderWithContext(<TagExplorer/>, {
    tags: clone(tags),
    currentLand: {id: 1},
    deleteTag: vi.fn(id => Promise.resolve(COUNTS[id])),
})
// The control of a row, by its icon, in the order of the rows: Actors, Institutions, Themes
const controls = (container, icon) => [...container.querySelectorAll(`.TagExplorer-nodeControl .${icon}`)]
    .map(i => i.closest('button'))
// The ids of a saved tree, each root with the ids of its children
const shape = tags => tags.map(tag => [tag.id, tag.children.map(child => child.id)])
// Starts a drag on the handle of a row; jsdom has no DataTransfer, the event carries what the
// tree uses of it
const startDrag = handle => {
    const event = createEvent.dragStart(handle)
    Object.defineProperty(event, 'dataTransfer', {value: {setData: vi.fn(), setDragImage: vi.fn()}})
    fireEvent(handle, event)
}

test('add root tag saves tree with new tag', async () => {
    const {getByText, context} = render()

    fireEvent.click(getByText('Add new'))

    expect(context().setTags.mock.calls).toEqual([[[...TAGS, {name: 'New tag', color: '#007bff', children: []}]]])
    await act(async () => {
        await flushPromises()
    })
})

test('rename saves once on blur', async () => {
    const {container, context} = render()
    const field = container.querySelectorAll('.TagTree-name')[1]

    fireEvent.change(field, {target: {value: 'Institution'}})
    fireEvent.change(field, {target: {value: 'Institutions publiques'}})
    // Each key stays in the tree on screen; nothing is saved while typing
    expect(field.value).toBe('Institutions publiques')
    expect(context().setTags).not.toHaveBeenCalled()

    fireEvent.blur(field)

    expect(context().setTags.mock.calls.map(([tags]) => tags.map(tag => [tag.name, tag.children.map(child => child.name)])))
        .toEqual([[['Actors', ['Institutions publiques']], ['Themes', []]]])
    await act(async () => {
        await flushPromises()
    })
})

test('move saves reordered tree', async () => {
    const {container, context} = render()
    const handles = container.querySelectorAll('.TagTree-handle')
    // The first gap of the page is the one before Actors
    const before = container.querySelector('.TagTree-gap')

    startDrag(handles[2])
    fireEvent.dragOver(before)
    fireEvent.drop(before)

    // Themes comes first; Actors keeps its child
    expect(context().setTags.mock.calls.map(([tags]) => shape(tags))).toEqual([[[4, []], [1, [2]]]])
    await act(async () => {
        await flushPromises()
    })
})

test('add child and toggle send the whole tree', async () => {
    const {container, getByLabelText, context} = render()

    // The plus button of Themes adds a tag under it, which opens; the button of Actors closes it
    fireEvent.click(controls(container, 'fa-plus-circle')[2])
    fireEvent.click(getByLabelText('Collapse'))

    const [added, toggled] = context().setTags.mock.calls.map(([tags]) => tags)
    expect(shape(added)).toEqual([[1, [2]], [4, [undefined]]])
    expect(added[1].children[0]).toEqual({name: 'New tag', color: '#007bff', children: []})
    expect(added.map(tag => tag.expanded === true)).toEqual([true, true])
    expect(shape(toggled)).toEqual([[1, [2]], [4, []]])
    expect(toggled.map(tag => tag.expanded === true)).toEqual([false, false])
    await act(async () => {
        await flushPromises()
    })
})

test('remove deletes the row tag by id after the server count, and reloads the tree for an unsaved tag', async () => {
    // Themes, open, holds a tag just added, which the server has not saved yet
    const {container, context} = render([
        TAGS[0],
        {...TAGS[1], expanded: true, children: [{name: 'New tag', color: '#007bff', children: []}]},
    ])

    // The button of a child row removes that child only
    await act(async () => {
        fireEvent.click(controls(container, 'fa-minus-circle')[1])
        await flushPromises()
    })

    // The count of the server, the question, then the deletion by id; the name on the row goes
    // with the count and with the deletion
    expect(context().deleteTag.mock.calls).toEqual([[2, {name: 'Institutions', dryRun: true}], [2, {name: 'Institutions'}]])
    expect(window.confirm.mock.calls).toEqual([['Delete tag "Institutions"? 1 tagged content will be deleted.']])
    expect(window.confirm.mock.invocationCallOrder[0]).toBeLessThan(context().deleteTag.mock.invocationCallOrder[1])
    expect(context().setTags).not.toHaveBeenCalled()
    expect(context().getTags).not.toHaveBeenCalled()

    // The unsaved tag, last row: no id to delete by, the tree of the land comes back
    await act(async () => {
        fireEvent.click(controls(container, 'fa-minus-circle')[3])
        await flushPromises()
    })

    expect(context().getTags.mock.calls).toEqual([[1]])
    expect(context().deleteTag).toHaveBeenCalledTimes(2)
    expect(window.confirm).toHaveBeenCalledTimes(1)
    expect(context().setTags).not.toHaveBeenCalled()
})

test('tag removal states the server count then deletes the tag by id without saving the tree', async () => {
    const {container, context} = render()

    await act(async () => {
        fireEvent.click(controls(container, 'fa-minus-circle')[0])
        await flushPromises()
    })

    expect(window.confirm.mock.calls).toEqual([['Delete tag "Actors" and its 1 subtag? 2 tagged contents will be deleted.']])
    // Actors goes by its id and its name alone, its child with it on the server; no tree is sent,
    // and the contents of the land are not read
    expect(context().deleteTag.mock.calls).toEqual([[1, {name: 'Actors', dryRun: true}], [1, {name: 'Actors'}]])
    expect(context().setTags).not.toHaveBeenCalled()
    expect(context().readTaggedContent).not.toHaveBeenCalled()
})

test('declined tag removal saves nothing', async () => {
    const {container, context} = render()
    window.confirm.mockImplementation(() => false)

    await act(async () => {
        fireEvent.click(controls(container, 'fa-minus-circle')[2])
        await flushPromises()
    })

    expect(window.confirm.mock.calls).toEqual([['Delete tag "Themes"? 1 tagged content will be deleted.']])
    // The count only: no deletion, no tree sent
    expect(context().deleteTag.mock.calls).toEqual([[4, {name: 'Themes', dryRun: true}]])
    expect(context().setTags).not.toHaveBeenCalled()
})

test('tag color is sent in a copy of the tag', async () => {
    const {container, context} = render()
    const shown = context().tags

    fireEvent.click(controls(container, 'fa-tint')[1])
    // The hex field of the color picker, in the modal
    const hex = [...document.body.querySelectorAll('.modal input')].find(input => input.value.toLowerCase() === '00ff00')
    fireEvent.change(hex, {target: {value: '123456'}})
    // The picker reports a completed change after a short delay
    await wait(() => expect(context().updateTag).toHaveBeenCalled())

    expect(context().updateTag.mock.calls).toEqual([[{id: 2, name: 'Institutions', color: '#123456', children: []}]])
    // The tag of the tree is left as it was, until the tags load again
    expect(context().updateTag.mock.calls[0][0]).not.toBe(shown[0].children[0])
    expect(shown[0].children[0].color).toBe('#00ff00')
    await act(async () => {
        await flushPromises()
    })
})

test('failed tag writes are logged', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const refusal = status => Object.assign(new Error(`Request failed with status code ${status}`), {response: {status: status}})
    const {container, getByText, getByLabelText, context} = renderWithContext(<TagExplorer/>, {
        tags: clone(TAGS),
        currentLand: {id: 1},
        // The tree refused, as Context.setTags rejects once it has reloaded the tree: a plain
        // function, since a vi.fn handles the rejection it returns, and vitest would then report
        // no unhandled rejection
        setTags: () => Promise.reject(refusal(409)),
        // The count answers, the deletion fails
        deleteTag: vi.fn((id, options) => options && options.dryRun ? Promise.resolve(COUNTS[id]) : Promise.reject(refusal(503))),
        updateTag: vi.fn(() => Promise.reject(refusal(404))),
    })

    // Each gesture that sends the whole tree: add, add child under Themes, rename on blur, move,
    // toggle
    fireEvent.click(getByText('Add new'))
    fireEvent.click(controls(container, 'fa-plus-circle')[2])
    const field = container.querySelectorAll('.TagTree-name')[1]
    fireEvent.change(field, {target: {value: 'Institutions publiques'}})
    fireEvent.blur(field)
    startDrag(container.querySelectorAll('.TagTree-handle')[2])
    fireEvent.dragOver(container.querySelector('.TagTree-gap'))
    fireEvent.drop(container.querySelector('.TagTree-gap'))
    fireEvent.click(getByLabelText('Collapse'))
    await act(async () => {
        await flushPromises()
    })
    await act(async () => {
        fireEvent.click(controls(container, 'fa-minus-circle')[2])
        await flushPromises()
    })
    fireEvent.click(controls(container, 'fa-tint')[2])
    const hex = [...document.body.querySelectorAll('.modal input')].find(input => input.value.toLowerCase() === '999999')
    fireEvent.change(hex, {target: {value: '123456'}})
    await wait(() => expect(context().updateTag).toHaveBeenCalled())
    await act(async () => {
        await flushPromises()
    })

    // Les avertissements de React (defaultProps, findDOMNode), émis au premier rendu du sélecteur de
    // couleur dans le fichier, donc ici quand ce test est lancé seul, ne sont pas ce que
    // l'interface journalise
    const logged = console.error.mock.calls.filter(([message]) => !String(message).startsWith('Warning: '))
    expect(logged.map(([message, error]) => [message, error.response.status])).toEqual([
        ['Failed to save tags', 409],
        ['Failed to save tags', 409],
        ['Failed to save tags', 409],
        ['Failed to save tags', 409],
        ['Failed to save tags', 409],
        ['Failed to delete tag #4', 503],
        ['Failed to update tag #4', 404],
    ])
    console.error.mockRestore()
})

test('abandons deleting a tag when the database changed during its count', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    // Each request to /api/deleteTag, count or not, with the database designated when it left
    const deletions = []
    let answerCount
    http.post.mockImplementation(route({
        '/api/connect': body => reply({database: body.db}),
        // The count waits for the test; the deletion is answered at once
        '/api/deleteTag': body => {
            deletions.push({...body, database: getDatabase()})
            return body.dryRun
                ? new Promise(resolve => { answerCount = () => resolve({data: COUNTS[body.id]}) })
                : reply(COUNTS[body.id])
        },
    }))
    // b.db is a copy of a.db: the same first land, the same tree, ids and names
    http.get.mockImplementation(route({
        '/api/lands': () => reply([{id: 1, name: 'land one'}]),
        '/api/land': () => reply({id: 1, name: 'land one', description: 'synthetic', expressionCount: 0, minRelevance: null, maxRelevance: null, minDepth: null, maxDepth: null}),
        '/api/expressions': () => reply([]),
        '/api/tags': () => reply(clone(TAGS)),
    }))
    let value
    const {container} = mount(
        <ConfigContext>
            <TagExplorer/>
            <Context.Consumer>{v => { value = v; return null }}</Context.Consumer>
        </ConfigContext>
    )
    const connect = database => act(async () => {
        value.setDb(database)
        await flushPromises()
    })
    // Removes Actors, the first row
    const remove = () => act(async () => {
        fireEvent.click(controls(container, 'fa-minus-circle')[0])
        await flushPromises()
    })
    const answer = () => act(async () => {
        answerCount()
        await flushPromises()
    })

    await connect('a.db')
    // The count of a.db waits; the user connects b.db, which shows the same tree
    await remove()
    await connect('b.db')
    expect(controls(container, 'fa-minus-circle')).toHaveLength(3)
    await answer()

    // The gesture is abandoned: nothing is confirmed nor deleted, and one line in the log says so
    expect({confirmed: window.confirm.mock.calls, deletions: deletions}).toEqual({
        confirmed: [],
        deletions: [{id: 1, name: 'Actors', dryRun: true, database: 'a.db'}],
    })
    expect(console.error.mock.calls).toEqual([
        ['Abandoned deleting tag #1: the database in view changed before its count answered'],
    ])

    // The same gesture, b.db still designated when the count answers, deletes in b.db
    deletions.length = 0
    await remove()
    await answer()

    expect({confirmed: window.confirm.mock.calls.length, deletions: deletions}).toEqual({
        confirmed: 1,
        deletions: [
            {id: 1, name: 'Actors', dryRun: true, database: 'b.db'},
            {id: 1, name: 'Actors', database: 'b.db'},
        ],
    })
})
