// Fichier: client/src/components/TagExplorer/TaggedContent.test.jsx
// Description: Tests de la liste des contenus tagués rendue sous un contexte simulé : la modale
// d'édition d'un extrait montre son texte sans le laisser modifier, et l'enregistrement n'envoie
// que le nouveau tag (décision E3 de la carte CL1d : le texte reste la copie de l'intervalle).

import React from 'react'
import {fireEvent} from '@testing-library/react'
import TaggedContent from './TaggedContent'
import {renderWithContext} from '../../testUtils'

// The tags of the land, flattened with their depth, as flatTags returns them
const FLAT = [{id: 2, name: 'first', color: '#ff0000', depth: 0}, {id: 3, name: 'second', color: '#00ff00', depth: 1}]
const TAGGED = [{id: 9, tag_id: 2, expression_id: 7, text: 'excerpt'}]

const render = (forLand = false) => renderWithContext(<TaggedContent tags={TAGGED} forLand={forLand}/>, {
    tags: FLAT,
    currentLand: {id: 1},
    currentExpression: {id: 7},
    flatTags: vi.fn(() => FLAT),
    // The tagged content grouped under its tag, as categorizeTaggedContent returns it
    categorizeTaggedContent: vi.fn(() => [{...FLAT[0], path: 'first', contents: TAGGED}]),
})
// Opens the edit modal of the only tagged content; the modal renders in document.body
const openEditModal = container => fireEvent.click(container.querySelector('.fa-edit'))
const modal = () => document.body.querySelector('.modal')

test('edit modal shows the text read only', () => {
    const {container} = render()

    openEditModal(container)

    const text = modal().querySelector('textarea')
    expect({value: text.value, readOnly: text.readOnly}).toEqual({value: 'excerpt', readOnly: true})
})

test('edit modal saves the tag only', () => {
    // The land panel: the reload flag follows forLand
    const {container, getByText, context} = render(true)

    openEditModal(container)
    fireEvent.change(modal().querySelector('select'), {target: {value: '3'}})
    fireEvent.click(getByText('Save changes'))

    // The tagged content, its new tag and the reload flag; no text
    expect(context().updateTagContent.mock.calls).toEqual([[9, 3, true]])
})
