// Fichier: client/src/components/TagExplorer/TagExplorer.test.js
// Description: Tests de l'arbre des tags rendu sous un contexte simulé : suppression d'un tag
// après une confirmation chiffrée, couleur envoyée dans une copie du tag. react-sortable-tree ne
// rend ses lignes que dans un conteneur qui a une taille, que jsdom ne calcule pas : les tests en
// donnent une à tout élément. jsdom n'a pas non plus de canevas, dont le sélecteur de couleur se
// passe. Le glisser-déposer reste à contrôler dans un navigateur.

import React from 'react'
import {act, fireEvent, wait} from '@testing-library/react'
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

const sizes = ['offsetHeight', 'offsetWidth'].map(name => [name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)])
const getContext = HTMLCanvasElement.prototype.getContext
beforeAll(() => {
    sizes.forEach(([name]) => Object.defineProperty(HTMLElement.prototype, name, {configurable: true, get: () => 500}))
    // No 2D context: the checkerboard of the color picker is then left out
    HTMLCanvasElement.prototype.getContext = () => null
})
afterAll(() => {
    sizes.forEach(([name, descriptor]) => Object.defineProperty(HTMLElement.prototype, name, descriptor))
    HTMLCanvasElement.prototype.getContext = getContext
})

beforeEach(() => {
    jest.spyOn(window, 'confirm').mockImplementation(() => true)
})
afterEach(() => {
    window.confirm.mockRestore()
})

const clone = value => JSON.parse(JSON.stringify(value))
const render = () => renderWithContext(<TagExplorer/>, {
    tags: clone(TAGS),
    currentLand: {id: 1},
    readTaggedContent: jest.fn(() => Promise.resolve(CONTENTS)),
})
// The control of a row, by its icon, in the order of the rows: Actors, Institutions, Themes
const controls = (container, icon) => [...container.querySelectorAll(`.TagExplorer-nodeControl .${icon}`)]
    .map(i => i.closest('button'))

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
    jest.spyOn(console, 'error').mockImplementation(() => {})
    const refusal = status => Object.assign(new Error(`Request failed with status code ${status}`), {response: {status: status}})
    const {container, context} = renderWithContext(<TagExplorer/>, {
        tags: clone(TAGS),
        currentLand: {id: 1},
        readTaggedContent: jest.fn(() => Promise.resolve(CONTENTS)),
        setTags: jest.fn(() => Promise.reject(refusal(503))),
        updateTag: jest.fn(() => Promise.reject(refusal(404))),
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

    expect(console.error.mock.calls.map(([message, error]) => [message, error.response.status])).toEqual([
        ['Failed to delete tag #4', 503],
        ['Failed to update tag #4', 404],
    ])
    console.error.mockRestore()
})
