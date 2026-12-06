// Fichier: client/src/components/ExpressionExplorer/ExpressionExplorer.test.js
// Description: Tests de caractérisation de la liste des expressions, rendue sous un contexte
// simulé : affichage, tri, pagination, suppression de la sélection et raccourcis clavier.
// Un test qui fige un défaut porte l'identifiant du constat.

import React from 'react'
import {fireEvent} from '@testing-library/react'
import ExpressionExplorer from './ExpressionExplorer'
import {renderWithContext} from '../../testUtils'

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
    jest.spyOn(window, 'confirm').mockImplementation(() => true)
})

afterEach(() => {
    window.confirm.mockRestore()
})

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

test('column headers send sort identifiers (defect CLI-042)', () => {
    const {container, context} = renderWithContext(<ExpressionExplorer/>, LISTED)

    // #, Title, Domain, Relevance, Tags: SQL expressions, which the server checks against a list
    container.querySelectorAll('thead th > span').forEach(header => fireEvent.click(header))

    expect(context().setSortColumn.mock.calls).toEqual([
        ['e.id'], ['e.title'], ['d.name'], ['e.relevance'], ['COUNT(t.id)'],
    ])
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

test('drop selection reloads without waiting (defect CLI-044)', () => {
    const {container, context} = renderWithContext(<ExpressionExplorer/>, {
        ...LISTED,
        // A deletion the server has not answered yet
        deleteExpression: jest.fn(() => new Promise(() => {})),
    })
    selectRow(container, 8)

    fireEvent.click(button(container, 'Drop selection'))

    expect(window.confirm).toHaveBeenCalledWith('Are you sure to drop selected expressions?')
    expect(context().deleteExpression.mock.calls).toEqual([[[8]]])
    // The land and the list load again at once, before the deletion settles
    expect(context().getLand.mock.calls).toEqual([[1]])
    expect(context().getExpressions.mock.calls).toEqual([[1]])
    const order = [context().deleteExpression, context().getLand, context().getExpressions]
        .map(fn => fn.mock.invocationCallOrder[0])
    expect(order).toEqual([...order].sort((a, b) => a - b))
})

test('d key drops only with a selection', () => {
    const {container, context} = renderWithContext(<ExpressionExplorer/>, LISTED)

    press(KEY.d)

    expect(window.confirm).not.toHaveBeenCalled()
    expect(context().deleteExpression).not.toHaveBeenCalled()

    selectRow(container, 7)
    press(KEY.d)

    expect(window.confirm).toHaveBeenCalledTimes(1)
    expect(context().deleteExpression.mock.calls).toEqual([[[7]]])
})

test('shortcuts fire with modifier keys (defect CLI-046)', () => {
    const {container, context} = renderWithContext(<ExpressionExplorer/>, LISTED)

    // Cmd+Right, Ctrl+Left: browser shortcuts, taken by the list as well
    press(KEY.right, {metaKey: true})
    press(KEY.left, {ctrlKey: true})
    selectRow(container, 7)
    press(KEY.d, {altKey: true})

    expect(context().setCurrentPage.mock.calls).toEqual([[3], [1]])
    expect(context().deleteExpression.mock.calls).toEqual([[[7]]])
})
