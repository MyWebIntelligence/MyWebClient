// Fichier: client/src/components/TagExplorer/tagActions.test.js
// Description: Tests des fonctions de l'arbre des tags qui ne dépendent pas de son rendu :
// message de confirmation de la suppression d'un tag, tiré du décompte du serveur, enchaînement du
// décompte, de la confirmation et de la suppression, rechargement de l'arbre pour un tag que le
// serveur n'a pas enregistré, copie colorée.

import {removalMessage, removeTag, withColor} from './tagActions'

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
// What POST /api/deleteTag counts with dryRun, for the tags above: the tags of the subtree, the
// tag itself included, and their tagged contents
const ACTORS_COUNT = {deletedTags: 3, deletedTaggedContent: 3}
const THEMES_COUNT = {deletedTags: 1, deletedTaggedContent: 1}

afterEach(() => {
    if (console.error.mockRestore) {
        console.error.mockRestore()
    }
})

test('removal reads the server count', async () => {
    // The server counts what the cascade removes, whatever the tree on screen shows: here Themes,
    // without a child on screen, has two subtags and four tagged contents that another tab added
    const count = vi.fn(() => Promise.resolve({deletedTags: 3, deletedTaggedContent: 4}))
    const confirm = vi.fn(() => false)
    const remove = vi.fn(() => Promise.resolve())

    await expect(removeTag(THEMES, count, confirm, remove, vi.fn())).resolves.toBe(false)

    // The count is asked for the name the question shows
    expect(count.mock.calls).toEqual([['Themes']])
    expect(confirm.mock.calls).toEqual([['Delete tag "Themes" and its 2 subtags? 4 tagged contents will be deleted.']])
    expect(remove).not.toHaveBeenCalled()
})

test('removal message states the count', () => {
    expect([
        removalMessage(ACTORS, ACTORS_COUNT),
        removalMessage({...ACTORS, children: [CITIZENS]}, {deletedTags: 2, deletedTaggedContent: 1}),
        removalMessage(THEMES, {deletedTags: 1, deletedTaggedContent: 0}),
        removalMessage(PLACES, {deletedTags: 3, deletedTaggedContent: 1}),
    ]).toEqual([
        'Delete tag "Actors" and its 2 subtags? 3 tagged contents will be deleted.',
        'Delete tag "Actors" and its 1 subtag? 1 tagged content will be deleted.',
        'Delete tag "Themes"? No tagged content will be deleted.',
        'Delete tag "Places" and its 2 subtags? 1 tagged content will be deleted.',
    ])
})

test('removal goes on when user confirms', async () => {
    const count = vi.fn(() => Promise.resolve(ACTORS_COUNT))
    const confirm = vi.fn(() => true)
    const remove = vi.fn(() => Promise.resolve())
    const reload = vi.fn(() => Promise.resolve())

    await expect(removeTag(ACTORS, count, confirm, remove, reload)).resolves.toBe(true)

    // The count is read before the question, and the removal comes after the answer
    expect(confirm.mock.calls).toEqual([['Delete tag "Actors" and its 2 subtags? 3 tagged contents will be deleted.']])
    // The count and the removal carry the name the question shows
    expect(count.mock.calls).toEqual([['Actors']])
    expect(remove.mock.calls).toEqual([['Actors']])
    expect(count.mock.invocationCallOrder[0]).toBeLessThan(confirm.mock.invocationCallOrder[0])
    expect(confirm.mock.invocationCallOrder[0]).toBeLessThan(remove.mock.invocationCallOrder[0])
    // A saved tag is deleted by its id: the tree is not reloaded here
    expect(reload).not.toHaveBeenCalled()
})

test('removal is skipped when user declines', async () => {
    const confirm = vi.fn(() => false)
    const remove = vi.fn(() => Promise.resolve())

    await expect(removeTag(THEMES, () => Promise.resolve(THEMES_COUNT), confirm, remove, vi.fn())).resolves.toBe(false)

    expect(confirm.mock.calls).toEqual([['Delete tag "Themes"? 1 tagged content will be deleted.']])
    expect(remove).not.toHaveBeenCalled()
})

test('unsaved tag removal reloads the tree without delete request', async () => {
    const count = vi.fn(() => Promise.resolve({deletedTags: 1, deletedTaggedContent: 0}))
    const confirm = vi.fn(() => true)
    const remove = vi.fn(() => Promise.resolve())
    const reload = vi.fn(() => Promise.resolve())

    // A tag just added, without an id, or with a null id
    await expect(removeTag(UNSAVED, count, confirm, remove, reload)).resolves.toBe(false)
    await expect(removeTag({...UNSAVED, id: null}, count, confirm, remove, reload)).resolves.toBe(false)

    // Nothing to delete by id: the tree of the server comes back, without a count or a question
    expect(reload).toHaveBeenCalledTimes(2)
    expect(count).not.toHaveBeenCalled()
    expect(confirm).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
})

test('removal is skipped when count request fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const failure = Object.assign(new Error('Request failed with status code 503'), {response: {status: 503}})
    const confirm = vi.fn(() => true)
    const remove = vi.fn(() => Promise.resolve())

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
