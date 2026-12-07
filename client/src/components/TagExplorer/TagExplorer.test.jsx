// Fichier: client/src/components/TagExplorer/TagExplorer.test.jsx
// Description: Tests de l'arbre des tags rendu sous un contexte simulé : ajout, renommage,
// déplacement, suppression d'un tag après une confirmation chiffrée, couleur envoyée dans une copie
// du tag ; chaque changement de l'arbre part au contexte en entier. jsdom n'a pas de canevas, dont
// le sélecteur de couleur se passe. Le glisser-déposer se simule par ses événements ; le geste réel
// reste à contrôler dans un navigateur.

import React from 'react'
import {act, createEvent, fireEvent, wait} from '@testing-library/react'
import TagExplorer from './TagExplorer'
import {flushPromises, renderWithContext} from '../../testUtils'

const TAGS = [
    {id: 1, name: 'Actors', color: '#ff0000', expanded: true, children: [
        {id: 2, name: 'Institutions', color: '#00ff00', children: []},
    ]},
    {id: 4, name: 'Themes', color: '#999999', children: []},
]
// Two contents under Actors, one of them through Institutions, one under Themes
const CONTENTS = [{id: 11, tag_id: 1}, {id: 12, tag_id: 2}, {id: 13, tag_id: 4}]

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
})

const clone = value => JSON.parse(JSON.stringify(value))
const render = () => renderWithContext(<TagExplorer/>, {
    tags: clone(TAGS),
    currentLand: {id: 1},
    readTaggedContent: vi.fn(() => Promise.resolve(CONTENTS)),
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

test('remove goes through count confirmation', async () => {
    const {container, context} = render()

    // The button of a child row removes that child only
    await act(async () => {
        fireEvent.click(controls(container, 'fa-minus-circle')[1])
        await flushPromises()
    })

    expect(context().readTaggedContent.mock.calls).toEqual([[{landId: 1}]])
    expect(window.confirm.mock.calls).toEqual([['Delete tag "Institutions"? 1 tagged content will be deleted.']])
    expect(context().setTags.mock.calls.map(([tags]) => shape(tags))).toEqual([[[1, []], [4, []]]])
})

test('tag removal states the count then saves the tree without the tag', async () => {
    const {container, context} = render()

    await act(async () => {
        fireEvent.click(controls(container, 'fa-minus-circle')[0])
        await flushPromises()
    })

    expect(context().readTaggedContent.mock.calls).toEqual([[{landId: 1}]])
    expect(window.confirm.mock.calls).toEqual([['Delete tag "Actors" and its 1 subtag? 2 tagged contents will be deleted.']])
    // Actors goes with its child; Themes stays
    expect(context().setTags.mock.calls.map(([tags]) => tags.map(tag => tag.id))).toEqual([[4]])
})

test('declined tag removal saves nothing', async () => {
    const {container, context} = render()
    window.confirm.mockImplementation(() => false)

    await act(async () => {
        fireEvent.click(controls(container, 'fa-minus-circle')[2])
        await flushPromises()
    })

    expect(window.confirm.mock.calls).toEqual([['Delete tag "Themes"? 1 tagged content will be deleted.']])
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
    const {container, context} = renderWithContext(<TagExplorer/>, {
        tags: clone(TAGS),
        currentLand: {id: 1},
        readTaggedContent: vi.fn(() => Promise.resolve(CONTENTS)),
        setTags: vi.fn(() => Promise.reject(refusal(503))),
        updateTag: vi.fn(() => Promise.reject(refusal(404))),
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
        ['Failed to delete tag #4', 503],
        ['Failed to update tag #4', 404],
    ])
    console.error.mockRestore()
})
