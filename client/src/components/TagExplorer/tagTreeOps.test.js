// Fichier: client/src/components/TagExplorer/tagTreeOps.test.js
// Description: Tests des opérations pures sur l'arbre des tags, adressées par chemin d'index :
// ajout d'un enfant, renommage, retrait, déplacement, bascule de l'ouverture. Chacune rend un
// arbre neuf sans toucher l'arbre reçu et, hors retrait, garde tous les identifiants.

import {addChild, moveNode, removeNode, renameNode, toggleExpanded} from './tagTreeOps'

// The tags of a land as the server sends them: two roots, the first with two children, the second
// of which has a child of its own
const tree = () => [
    {id: 1, name: 'Actors', color: '#ff0000', expanded: true, children: [
        {id: 2, name: 'Institutions', color: '#00ff00', expanded: true, children: []},
        {id: 3, name: 'Citizens', color: '#0000ff', expanded: true, children: [
            {id: 5, name: 'Voters', color: '#000000', expanded: true, children: []},
        ]},
    ]},
    {id: 4, name: 'Themes', color: '#999999', children: []},
]
// A tag just added, which the server has not saved yet: it has no id
const newTag = () => ({name: 'New tag', color: '#007bff', children: []})

// The names of a tree, depth first, each after one dash per level
const outline = (nodes, depth = 0) => nodes.flatMap(node => [
    `${'-'.repeat(depth)}${node.name}`, ...outline(node.children || [], depth + 1),
])
// The ids of a tree, sorted; a tag not saved yet has none
const ids = nodes => nodes.flatMap(node => [node.id, ...ids(node.children || [])])
    .filter(id => id !== undefined).sort((a, b) => a - b)
// The input of an operation, frozen at every level: changing it in place throws
const frozen = nodes => Object.freeze(nodes.map(node => Object.freeze({...node, children: frozen(node.children || [])})))

test('add child appends under parent', () => {
    const added = addChild(tree(), [0], newTag())
    expect(outline(added)).toEqual(['Actors', '-Institutions', '-Citizens', '--Voters', '-New tag', 'Themes'])
    expect(added[0].children[2]).toEqual(newTag())

    // A closed parent opens, so that its new child shows
    const underThemes = addChild(tree(), [1], newTag())
    expect(outline(underThemes)).toEqual(['Actors', '-Institutions', '-Citizens', '--Voters', 'Themes', '-New tag'])
    expect(underThemes[1].expanded).toBe(true)

    expect(outline(addChild(tree(), [0, 1, 0], newTag()))).toEqual(
        ['Actors', '-Institutions', '-Citizens', '--Voters', '---New tag', 'Themes'])
})

test('add child at root', () => {
    const added = addChild(tree(), [], newTag())
    expect(outline(added)).toEqual(['Actors', '-Institutions', '-Citizens', '--Voters', 'Themes', 'New tag'])
    expect(added[2]).toEqual(newTag())
    expect(addChild([], [], newTag())).toEqual([newTag()])
})

test('rename changes only target', () => {
    const expected = tree()
    expected[0].children[1].children[0].name = 'Electors'
    expect(renameNode(tree(), [0, 1, 0], 'Electors')).toEqual(expected)

    const root = tree()
    root[1].name = ''
    expect(renameNode(tree(), [1], '')).toEqual(root)
})

test('remove drops node and subtree', () => {
    expect(outline(removeNode(tree(), [0, 1]))).toEqual(['Actors', '-Institutions', 'Themes'])
    expect(ids(removeNode(tree(), [0, 1]))).toEqual([1, 2, 4])
    expect(outline(removeNode(tree(), [0]))).toEqual(['Themes'])
    expect(outline(removeNode(tree(), [1]))).toEqual(['Actors', '-Institutions', '-Citizens', '--Voters'])
    expect(removeNode([{id: 9, name: 'Alone', children: []}], [0])).toEqual([])
})

test('move reorders siblings', () => {
    // The place is a gap among the children of the parent, counted before the move
    expect(outline(moveNode(tree(), [0], [], 2))).toEqual(['Themes', 'Actors', '-Institutions', '-Citizens', '--Voters'])
    expect(outline(moveNode(tree(), [1], [], 0))).toEqual(['Themes', 'Actors', '-Institutions', '-Citizens', '--Voters'])
    expect(outline(moveNode(tree(), [0, 1], [0], 0))).toEqual(['Actors', '-Citizens', '--Voters', '-Institutions', 'Themes'])
    expect(outline(moveNode(tree(), [0, 0], [0], 2))).toEqual(['Actors', '-Citizens', '--Voters', '-Institutions', 'Themes'])
    // The gaps on either side of the tag leave the order as it is
    expect(moveNode(tree(), [0, 0], [0], 0)).toEqual(tree())
    expect(moveNode(tree(), [0, 0], [0], 1)).toEqual(tree())
})

test('move reparents with subtree', () => {
    const moved = moveNode(tree(), [0, 1], [1], 0)
    expect(outline(moved)).toEqual(['Actors', '-Institutions', 'Themes', '-Citizens', '--Voters'])
    // The new parent opens, the tag keeps its own state
    expect(moved[1].expanded).toBe(true)
    expect(moved[1].children[0]).toEqual(tree()[0].children[1])

    // The parent comes after the tag in the same list: the removal shifts it back by one
    expect(outline(moveNode(tree(), [0], [1], 0))).toEqual(['Themes', '-Actors', '--Institutions', '--Citizens', '---Voters'])
    // Up one level, then down into a cousin
    expect(outline(moveNode(tree(), [0, 1, 0], [], 1))).toEqual(['Actors', '-Institutions', '-Citizens', 'Voters', 'Themes'])
    expect(outline(moveNode(tree(), [0, 1, 0], [0, 0], 0))).toEqual(['Actors', '-Institutions', '--Voters', '-Citizens', 'Themes'])
    // Dropped on its own parent, as its last child
    expect(outline(moveNode(tree(), [0, 0], [0], 2))).toEqual(['Actors', '-Citizens', '--Voters', '-Institutions', 'Themes'])

    // Into a list of the same depth under another parent, or under a cousin: the removal shifts
    // neither the place nor the parent, whatever their rank
    const leaf = (id, name) => ({id: id, name: name, expanded: true, children: []})
    const twoParents = () => [
        {id: 1, name: 'A', expanded: true, children: [leaf(2, 'a0'), leaf(3, 'a1'), leaf(4, 'a2')]},
        {id: 5, name: 'B', expanded: true, children: [leaf(6, 'b0'), leaf(7, 'b1')]},
    ]
    expect(outline(moveNode(twoParents(), [1, 0], [0], 2))).toEqual(['A', '-a0', '-a1', '-b0', '-a2', 'B', '-b1'])
    expect(outline(moveNode(twoParents(), [1, 0], [0, 2], 0))).toEqual(['A', '-a0', '-a1', '-a2', '--b0', 'B', '-b1'])
})

test('move into own subtree is refused', () => {
    const input = tree()
    expect(() => moveNode(input, [0], [0], 0)).toThrow('Tag at path [0] cannot move under itself')
    expect(() => moveNode(input, [0], [0, 1], 0)).toThrow('Tag at path [0] cannot move under itself')
    expect(() => moveNode(input, [0, 1], [0, 1, 0], 0)).toThrow('Tag at path [0, 1] cannot move under itself')
    expect(input).toEqual(tree())
})

test('operations do not mutate input', () => {
    const input = frozen(tree())
    expect(outline(addChild(input, [0, 0], newTag()))).toEqual(
        ['Actors', '-Institutions', '--New tag', '-Citizens', '--Voters', 'Themes'])
    expect(outline(addChild(input, [], newTag()))).toEqual(
        ['Actors', '-Institutions', '-Citizens', '--Voters', 'Themes', 'New tag'])
    expect(renameNode(input, [0, 0], 'Bodies')[0].children[0].name).toBe('Bodies')
    expect(outline(removeNode(input, [0, 1, 0]))).toEqual(['Actors', '-Institutions', '-Citizens', 'Themes'])
    expect(outline(moveNode(input, [0, 1, 0], [1], 0))).toEqual(['Actors', '-Institutions', '-Citizens', 'Themes', '-Voters'])
    // The toggle closes an open tag and opens a closed one
    expect(toggleExpanded(input, [0, 1])[0].children[1].expanded).toBe(false)
    expect(toggleExpanded(input, [1])[1].expanded).toBe(true)
    expect(input).toEqual(tree())
})

test('operations keep every other id', () => {
    const all = [1, 2, 3, 4, 5]
    expect(ids(addChild(tree(), [0, 1], newTag()))).toEqual(all)
    expect(ids(renameNode(tree(), [0], 'People'))).toEqual(all)
    expect(ids(toggleExpanded(tree(), [0]))).toEqual(all)
    expect(ids(moveNode(tree(), [0, 1], [], 0))).toEqual(all)
    expect(ids(moveNode(tree(), [1], [0, 1, 0], 0))).toEqual(all)
    // The removal drops the tag and its descendants, and no other
    expect(ids(removeNode(tree(), [0, 1]))).toEqual([1, 2, 4])
    expect(ids(removeNode(tree(), [0, 1, 0]))).toEqual([1, 2, 3, 4])
})

test('unknown path throws', () => {
    const input = tree()
    expect(() => addChild(input, [2], newTag())).toThrow('No tag at path [2]')
    expect(() => addChild(input, [0, 5], newTag())).toThrow('No tag at path [0, 5]')
    expect(() => renameNode(input, [0, 0, 0], 'Bodies')).toThrow('No tag at path [0, 0, 0]')
    expect(() => removeNode(input, [-1])).toThrow('No tag at path [-1]')
    expect(() => toggleExpanded(input, [1, 0])).toThrow('No tag at path [1, 0]')
    expect(() => moveNode(input, [3], [], 0)).toThrow('No tag at path [3]')
    expect(() => moveNode(input, [0], [1, 0], 0)).toThrow('No tag at path [1, 0]')
    // The list of the roots is no tag
    expect(() => renameNode(input, [], 'Root')).toThrow('No tag at path []')
    expect(() => removeNode(input, [])).toThrow('No tag at path []')
    expect(() => toggleExpanded(input, [])).toThrow('No tag at path []')
    expect(() => moveNode(input, [], [1], 0)).toThrow('No tag at path []')
    // A place past the end of the list, or not a whole number
    expect(() => moveNode(input, [1], [0], 3)).toThrow('No place 3 under path [0]')
    expect(() => moveNode(input, [1], [], -1)).toThrow('No place -1 under path []')
    expect(() => moveNode(input, [1], [], 0.5)).toThrow('No place 0.5 under path []')
    expect(input).toEqual(tree())
})
