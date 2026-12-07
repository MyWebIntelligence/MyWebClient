// Fichier: client/src/components/TagExplorer/tagTreeOps.js
// Description: Opérations pures sur l'arbre des tags : ajout d'un enfant, renommage, retrait,
// déplacement, bascule de l'ouverture. Un tag se désigne par son chemin d'index, parce qu'un tag
// que le serveur n'a pas encore enregistré n'a pas d'identifiant : [0, 2] est le troisième enfant
// du premier tag, et le chemin vide désigne la liste des tags de premier niveau. Chaque opération
// rend un arbre neuf et laisse intact l'arbre reçu : seuls les tags du chemin sont copiés, les
// autres sont partagés. Un chemin qui ne mène à aucun tag lève une erreur.

const childrenOf = node => (Array.isArray(node.children) ? node.children : [])

const show = path => `[${path.join(', ')}]`

/**
 * Vrai si le chemin `path` désigne le tag `ancestor` ou l'un de ses descendants ; tout chemin
 * est sous le chemin vide.
 * @param {Array<number>} path - Le chemin examiné.
 * @param {Array<number>} ancestor - Le chemin de l'ancêtre.
 * @returns {boolean}
 */
export const isWithin = (path, ancestor) =>
    ancestor.length <= path.length && ancestor.every((index, depth) => path[depth] === index)

// Le tag au chemin donné ; lève une erreur si le chemin est vide ou ne mène à aucun tag
const nodeAt = (tree, path) => {
    if (path.length === 0) {
        throw new Error(`No tag at path ${show(path)}`)
    }
    return path.reduce((node, index, depth) => {
        const list = depth === 0 ? tree : childrenOf(node)
        if (!Number.isInteger(index) || index < 0 || index >= list.length) {
            throw new Error(`No tag at path ${show(path)}`)
        }
        return list[index]
    }, null)
}

// La liste des enfants au chemin donné : celle des tags de premier niveau pour le chemin vide
const childrenAt = (tree, path) => (path.length === 0 ? tree : childrenOf(nodeAt(tree, path)))

// Copie de l'arbre où la liste des enfants au chemin `parentPath` devient change(liste) ; le
// chemin a été vérifié
const updateList = (list, parentPath, change) => {
    if (parentPath.length === 0) {
        return change(list)
    }
    const [index, ...rest] = parentPath
    return list.map((node, i) => (i === index ? {...node, children: updateList(childrenOf(node), rest, change)} : node))
}

// Copie de l'arbre où le tag au chemin `path` devient change(tag) ; le chemin a été vérifié
const updateNode = (tree, path, change) => {
    const index = path[path.length - 1]
    return updateList(tree, path.slice(0, -1), list => list.map((node, i) => (i === index ? change(node) : node)))
}

// Le tag parent s'ouvre quand il reçoit un enfant, pour que celui-ci se voie
const withChildren = (tree, parentPath, change) => (parentPath.length === 0
    ? change(tree)
    : updateNode(tree, parentPath, parent => ({...parent, expanded: true, children: change(childrenOf(parent))})))

/**
 * Ajoute un tag à la fin des enfants d'un tag, ou des tags de premier niveau.
 * @param {Array} tree - L'arbre des tags.
 * @param {Array<number>} parentPath - Le chemin du parent ; vide pour le premier niveau.
 * @param {object} node - Le tag ajouté.
 * @returns {Array} L'arbre neuf.
 */
export const addChild = (tree, parentPath, node) => {
    childrenAt(tree, parentPath)
    return withChildren(tree, parentPath, list => [...list, node])
}

/**
 * Renomme un tag.
 * @param {Array} tree - L'arbre des tags.
 * @param {Array<number>} path - Le chemin du tag.
 * @param {string} name - Le nouveau nom.
 * @returns {Array} L'arbre neuf.
 */
export const renameNode = (tree, path, name) => {
    nodeAt(tree, path)
    return updateNode(tree, path, node => ({...node, name: name}))
}

/**
 * Retire un tag et tous ses descendants.
 * @param {Array} tree - L'arbre des tags.
 * @param {Array<number>} path - Le chemin du tag.
 * @returns {Array} L'arbre neuf.
 */
export const removeNode = (tree, path) => {
    nodeAt(tree, path)
    const index = path[path.length - 1]
    return updateList(tree, path.slice(0, -1), list => list.filter((_, i) => i !== index))
}

/**
 * Déplace un tag, avec ses descendants, à un rang des enfants d'un autre tag ou du premier niveau.
 * Le rang compte les interstices de la liste visée avant le déplacement : 0 avant le premier
 * enfant, le nombre d'enfants après le dernier. Un tag ne se déplace ni sous lui-même ni sous l'un
 * de ses descendants.
 * @param {Array} tree - L'arbre des tags.
 * @param {Array<number>} fromPath - Le chemin du tag déplacé.
 * @param {Array<number>} parentPath - Le chemin du nouveau parent ; vide pour le premier niveau.
 * @param {number} index - Le rang visé.
 * @returns {Array} L'arbre neuf.
 */
export const moveNode = (tree, fromPath, parentPath, index) => {
    const node = nodeAt(tree, fromPath)
    const siblings = childrenAt(tree, parentPath)
    if (!Number.isInteger(index) || index < 0 || index > siblings.length) {
        throw new Error(`No place ${index} under path ${show(parentPath)}`)
    }
    if (isWithin(parentPath, fromPath)) {
        throw new Error(`Tag at path ${show(fromPath)} cannot move under itself`)
    }
    // Le retrait du tag avance d'un rang ce qui le suit dans sa liste : le rang visé, si la liste
    // visée est la sienne, ou le parent visé, s'il descend d'un tag qui le suit
    const depth = fromPath.length - 1
    const from = fromPath[depth]
    let target = parentPath
    let at = index
    if (isWithin(parentPath, fromPath.slice(0, -1))) {
        if (parentPath.length === depth) {
            at = index > from ? index - 1 : index
        } else if (parentPath[depth] > from) {
            target = [...parentPath.slice(0, depth), parentPath[depth] - 1, ...parentPath.slice(depth + 1)]
        }
    }
    return withChildren(removeNode(tree, fromPath), target, list => [...list.slice(0, at), node, ...list.slice(at)])
}

/**
 * Ouvre un tag fermé, ferme un tag ouvert.
 * @param {Array} tree - L'arbre des tags.
 * @param {Array<number>} path - Le chemin du tag.
 * @returns {Array} L'arbre neuf.
 */
export const toggleExpanded = (tree, path) => {
    nodeAt(tree, path)
    return updateNode(tree, path, node => ({...node, expanded: !node.expanded}))
}
