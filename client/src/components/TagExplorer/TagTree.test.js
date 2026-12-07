// Fichier: client/src/components/TagExplorer/TagTree.test.js
// Description: Tests de l'arbre des tags rendu seul : liste imbriquée, ouverture et fermeture d'un
// tag, et chaque geste remonté à sa fonction de rappel avec le chemin d'index du tag et le tag.
// Le composant ne garde aucune donnée : il rend l'arbre qu'il reçoit.

import React from 'react'
import {fireEvent, render} from '@testing-library/react'
import TagTree from './TagTree'
import {toggleExpanded} from './tagTreeOps'

// Two roots: Actors, open, with one child; Themes, closed, with one child
const TAGS = [
    {id: 1, name: 'Actors', color: '#ff0000', expanded: true, children: [
        {id: 2, name: 'Institutions', color: '#00ff00', children: []},
    ]},
    {id: 4, name: 'Themes', color: '#999999', children: [
        {id: 5, name: 'Places', color: '#000000', children: []},
    ]},
]

const CALLBACKS = ['onRename', 'onRenameCommit', 'onAddChild', 'onRemove', 'onPickColor', 'onToggle', 'onMove']
const renderTree = (tree = TAGS) => {
    const callbacks = Object.fromEntries(CALLBACKS.map(name => [name, jest.fn()]))
    return {...render(<TagTree tree={tree} {...callbacks}/>), callbacks: callbacks}
}
// The callbacks that were called, each with its calls
const called = callbacks => Object.entries(callbacks)
    .filter(([, callback]) => callback.mock.calls.length > 0)
    .map(([name, callback]) => [name, callback.mock.calls])
// The name fields, in the order of the rows
const names = container => [...container.querySelectorAll('.TagTree-name')].map(input => input.value)
// The control of a row, by its icon, in the order of the rows
const controls = (container, icon) => [...container.querySelectorAll(`.TagExplorer-nodeControl .${icon}`)]
    .map(i => i.closest('button'))

test('renders nested tag names', () => {
    const {container, callbacks} = renderTree()

    // The children of a closed tag are not rendered
    expect(names(container)).toEqual(['Actors', 'Institutions', 'Themes'])
    // Institutions is in the list nested under the row of Actors
    const nested = container.querySelector('.TagTree-list .TagTree-list')
    expect(nested.closest('li').querySelector('.TagTree-name').value).toBe('Actors')
    expect([...nested.querySelectorAll('.TagTree-name')].map(input => input.value)).toEqual(['Institutions'])
    expect(called(callbacks)).toEqual([])

    expect(names(renderTree([]).container)).toEqual([])
})

test('collapse hides children', () => {
    const {container, getByLabelText, getAllByLabelText, callbacks, rerender} = renderTree()
    // Only the tags with children have the button: Actors, open, and Themes, closed
    expect(getAllByLabelText(/^(Collapse|Expand)$/).map(button => button.getAttribute('aria-label')))
        .toEqual(['Collapse', 'Expand'])

    fireEvent.click(getByLabelText('Collapse'))
    expect(called(callbacks)).toEqual([['onToggle', [[[0], TAGS[0]]]]])

    // The parent toggles the tag and renders the tree again
    rerender(<TagTree tree={toggleExpanded(TAGS, [0])} {...callbacks}/>)
    expect(names(container)).toEqual(['Actors', 'Themes'])
    expect(getAllByLabelText('Expand')).toHaveLength(2)

    fireEvent.click(getAllByLabelText('Expand')[1])
    expect(callbacks.onToggle.mock.calls[1]).toEqual([[1], TAGS[1]])
    rerender(<TagTree tree={toggleExpanded(TAGS, [1])} {...callbacks}/>)
    expect(names(container)).toEqual(['Actors', 'Institutions', 'Themes', 'Places'])
})

test('typing calls onRename with path', () => {
    const {container, callbacks} = renderTree()
    const field = container.querySelectorAll('.TagTree-name')[1]

    fireEvent.change(field, {target: {value: 'Bodies'}})

    expect(called(callbacks)).toEqual([['onRename', [[[0, 0], 'Bodies']]]])
    // The field shows the name of the tree it receives, until its parent renders it again
    expect(field.value).toBe('Institutions')
})

test('blur calls onRenameCommit', () => {
    const {container, callbacks} = renderTree()

    fireEvent.blur(container.querySelectorAll('.TagTree-name')[2])

    expect(called(callbacks)).toEqual([['onRenameCommit', [[[1], TAGS[1]]]]])
})

test('plus button calls onAddChild', () => {
    const {container, callbacks} = renderTree()

    fireEvent.click(controls(container, 'fa-plus-circle')[1])

    expect(called(callbacks)).toEqual([['onAddChild', [[[0, 0], TAGS[0].children[0]]]]])
})

test('minus button calls onRemove', () => {
    const {container, callbacks} = renderTree()

    fireEvent.click(controls(container, 'fa-minus-circle')[2])

    expect(called(callbacks)).toEqual([['onRemove', [[[1], TAGS[1]]]]])
})

test('tint button calls onPickColor', () => {
    const {container, callbacks} = renderTree()
    // Each tint icon has the color of its tag
    expect(controls(container, 'fa-tint').map(button => button.querySelector('i').style.color))
        .toEqual(['rgb(255, 0, 0)', 'rgb(0, 255, 0)', 'rgb(153, 153, 153)'])

    fireEvent.click(controls(container, 'fa-tint')[1])

    expect(called(callbacks)).toEqual([['onPickColor', [[[0, 0], TAGS[0].children[0]]]]])
})
