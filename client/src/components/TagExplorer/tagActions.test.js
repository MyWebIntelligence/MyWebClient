// Fichier: client/src/components/TagExplorer/tagActions.test.js
// Description: Tests des fonctions de l'arbre des tags qui ne dépendent pas de son rendu :
// décompte des contenus tagués d'un tag et de ses descendants, message de confirmation de sa
// suppression, enchaînement de la lecture, de la confirmation et de la suppression, copie colorée.

import {countTaggedContent, removalMessage, removeTag, withColor} from './tagActions'

// The tags of a land as the server sends them: two roots, the first with two children; and a
// tag just added, which the server has not saved yet
const CITIZENS = {id: 3, name: 'Citizens', color: '#0000ff', children: []}
const ACTORS = {
    id: 1, name: 'Actors', color: '#ff0000', children: [
        {id: 2, name: 'Institutions', color: '#00ff00', children: []},
        CITIZENS,
    ],
}
const THEMES = {id: 4, name: 'Themes', color: '#999999', children: []}
const UNSAVED = {name: 'New tag', color: '#007bff', children: []}
// A tag on three levels
const PLACES = {
    id: 5, name: 'Places', color: '#000000', children: [
        {id: 6, name: 'Cities', color: '#000000', children: [{id: 7, name: 'Bordeaux', color: '#000000', children: []}]},
    ],
}
// The tagged contents of the land: three under Actors, one under Themes, one under Bordeaux, one
// of a tag of no tree
const CONTENTS = [
    {id: 11, tag_id: 2, expression_id: 1}, {id: 12, tag_id: 3, expression_id: 1},
    {id: 13, tag_id: 2, expression_id: 2}, {id: 14, tag_id: 4, expression_id: 2},
    {id: 15, tag_id: 9, expression_id: 3}, {id: 16, tag_id: 7, expression_id: 3},
]

afterEach(() => {
    if (console.error.mockRestore) {
        console.error.mockRestore()
    }
})

test('counts tagged content of tag and descendants', () => {
    expect([ACTORS, CITIZENS, THEMES, UNSAVED, PLACES].map(tag => countTaggedContent(tag, CONTENTS))).toEqual([3, 1, 1, 0, 1])
    expect(countTaggedContent(ACTORS, [])).toBe(0)
})

test('removal message states the count', () => {
    expect([
        removalMessage(ACTORS, 3),
        removalMessage({...ACTORS, children: [CITIZENS]}, 1),
        removalMessage(THEMES, 0),
        removalMessage(PLACES, 1),
    ]).toEqual([
        'Delete tag "Actors" and its 2 subtags? 3 tagged contents will be deleted.',
        'Delete tag "Actors" and its 1 subtag? 1 tagged content will be deleted.',
        'Delete tag "Themes"? No tagged content will be deleted.',
        'Delete tag "Places" and its 2 subtags? 1 tagged content will be deleted.',
    ])
})

test('removal goes on when user confirms', async () => {
    const read = jest.fn(() => Promise.resolve(CONTENTS))
    const confirm = jest.fn(() => true)
    const remove = jest.fn(() => Promise.resolve())

    await expect(removeTag(ACTORS, read, confirm, remove)).resolves.toBe(true)

    // The count is read before the question, and the removal comes after the answer
    expect(confirm.mock.calls).toEqual([['Delete tag "Actors" and its 2 subtags? 3 tagged contents will be deleted.']])
    expect(remove).toHaveBeenCalledTimes(1)
    expect(read.mock.invocationCallOrder[0]).toBeLessThan(confirm.mock.invocationCallOrder[0])
    expect(confirm.mock.invocationCallOrder[0]).toBeLessThan(remove.mock.invocationCallOrder[0])
})

test('removal is skipped when user declines', async () => {
    const confirm = jest.fn(() => false)
    const remove = jest.fn(() => Promise.resolve())

    await expect(removeTag(THEMES, () => Promise.resolve(CONTENTS), confirm, remove)).resolves.toBe(false)

    expect(confirm.mock.calls).toEqual([['Delete tag "Themes"? 1 tagged content will be deleted.']])
    expect(remove).not.toHaveBeenCalled()
})

test('removal is skipped when count request fails', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    const failure = Object.assign(new Error('Request failed with status code 503'), {response: {status: 503}})
    const confirm = jest.fn(() => true)
    const remove = jest.fn(() => Promise.resolve())

    await expect(removeTag(ACTORS, () => Promise.reject(failure), confirm, remove)).resolves.toBe(false)

    // Without the count, no question and no removal; the failure is logged
    expect(confirm).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
    expect(console.error.mock.calls).toEqual([['Failed to count the tagged contents of tag #1', failure]])
})

test('removal failure rejects', async () => {
    const failure = new Error('Request failed with status code 500')

    await expect(removeTag(THEMES, () => Promise.resolve([]), () => true, () => Promise.reject(failure))).rejects.toBe(failure)
})

test('with color returns a copy', () => {
    const recolored = withColor(ACTORS, '#123456')

    expect(recolored).toEqual({...ACTORS, color: '#123456'})
    expect(recolored).not.toBe(ACTORS)
    // The tag of the tree keeps its color
    expect(ACTORS.color).toBe('#ff0000')
})
