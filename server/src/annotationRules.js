// Fichier: server/src/annotationRules.js
// Description: Règles pures des écritures d'annotation : ce que le serveur contrôle ou calcule
// avant d'écrire. Le module n'importe rien, ni base ni module du serveur : c'est la table de règles
// que l'API reprendra. Cinq exportations :
// - validateTagFields : les deux règles de champ d'un tag, nom et couleur, que POST /api/updateTag
//   applique aux champs qui changent, et validateTagTree à chaque nœud ;
// - validateTagTree : les règles de l'arbre des tags d'un land que reçoit POST /api/tags, de
//   structure et de champ ;
// - resolvePosition : la position d'un extrait (contenu tagué) qu'enregistre POST /api/tagContent,
//   exacte ou marquée inconnue (-1 et -1) ;
// - engineTimestamp : readable_at sous la forme qu'écrit le moteur, pour POST /api/readable ;
// - realignTaggedContent : les positions des contenus tagués d'une expression recalées sur son
//   nouveau texte lisible, pour POST /api/readable, par resolvePosition.
// Chaque erreur d'un tag nomme la règle enfreinte :
// - tag : un nœud de l'arbre est un objet, ni null, ni liste, ni valeur simple ;
// - name : le nom est une chaîne qui porte au moins un caractère autre qu'un blanc ;
// - color : la couleur est une chaîne #RRGGBB, chiffres hexadécimaux en majuscules ou en
//   minuscules ; elle s'enregistre telle qu'elle est reçue, jamais normalisée ;
// - duplicate-id : un identifiant ne figure qu'une fois dans l'arbre, et seule sa deuxième
//   occurrence et les suivantes sont signalées ; un nœud sans identifiant (absent ou null) est une
//   création. Un identifiant listé deux fois est le seul chemin vers un cycle dans un arbre reçu ;
// - children : l'arbre est une liste, et les enfants d'un nœud, s'ils sont donnés, aussi ; rien
//   n'est lu sous des enfants refusés ;
// - depth : un tag est au plus au niveau MAX_TREE_DEPTH, le premier niveau étant 1 ; rien n'est
//   lu d'un tag plus profond ni sous lui.
// Dans un arbre, l'erreur désigne aussi le nœud par son chemin d'index, comme l'interface
// (tagTreeOps.js) : [0, 2] est le troisième enfant du premier tag, le chemin vide l'arbre lui-même.

// Couleur d'un tag : celle qu'écrivent le moteur ('#FF0022') et le sélecteur de l'interface
// ('#007bff'). Sans drapeau m, $ ne s'arrête pas avant un saut de ligne final.
const COLOR = /^#[0-9A-Fa-f]{6}$/

// Plafond des erreurs d'un arbre : le parcours s'arrête à la vingtième, au milieu d'un nœud s'il le
// faut. POST /api/tags est ouvert à tout compte : le coût des erreurs et la taille du refus 400 qui
// les renvoie restent bornés. Sans plafond, un corps de 100 kio en chaîne de 6824 niveaux sans nom
// ni couleur donnerait 13648 erreurs, chacune avec son chemin, et 89 Mio de JSON.
const MAX_TREE_ERRORS = 20

// Profondeur d'un arbre : celle que la suppression d'un tag peut emporter. Sa cascade sur
// tag.parent_id bute, au-delà, sur la limite de récursion des déclencheurs de SQLite
// (SQLITE_MAX_TRIGGER_DEPTH ; avec le SQLite de sqlite3, une chaîne de 1000 niveaux se supprime par
// sa racine, une de 1001 non), et POST /api/deleteTag répondrait 500 sur la racine d'un sous-arbre
// plus profond.
const MAX_TREE_DEPTH = 1000

const isTag = node => typeof node === 'object' && node !== null && !Array.isArray(node)

// Le chemin d'index d'un nœud, relu en remontant ses parents : un chemin ne se construit que pour
// une erreur, et parcourir un arbre profond ne coûte pas une copie de chemin par nœud
const pathOf = entry => {
    const path = []
    for (let at = entry; at !== null; at = at.parent) {
        path.push(at.index)
    }
    return path.reverse()
}

/**
 * Applique les deux règles de champ d'un tag, nom puis couleur.
 * @param {{name: *, color: *}} fields - Les champs reçus.
 * @returns {Array<{rule: string}>} Les erreurs, vide si les deux champs sont valides.
 */
export const validateTagFields = ({ name, color }) => {
    const errors = []
    if (typeof name !== 'string' || name.trim() === '') {
        errors.push({ rule: 'name' })
    }
    if (typeof color !== 'string' || !COLOR.test(color)) {
        errors.push({ rule: 'color' })
    }
    return errors
}

/**
 * Applique les règles de l'arbre des tags d'un land, dans l'ordre de l'arbre : un nœud, puis ses
 * enfants. Seuls `name`, `color`, `id` et `children` sont lus ; les autres champs d'un nœud, ceux
 * que GET /api/tags ajoute par exemple, sont ignorés. Le parcours s'arrête à la vingtième erreur
 * (MAX_TREE_ERRORS), et ne descend pas sous le niveau MAX_TREE_DEPTH. Un nom ou une couleur égal à
 * la valeur stockée du tag de même identifiant passe sans contrôle, et ne compte pas parmi les 20.
 * @param {*} tags - L'arbre reçu : la liste des tags de premier niveau.
 * @param {Map<*, {name: *, color: *}>|null} [stored] - Les valeurs stockées des tags du land, par
 * identifiant ; vide par défaut, tout est contrôlé. null : aucune règle de champ, seules les
 * règles de structure (tag, duplicate-id, children, depth).
 * @returns {Array<{path: Array<number>, rule: string}>} Les erreurs, 20 au plus, les premières
 * dans l'ordre de l'arbre ; vide si l'arbre est valide.
 */
export const validateTagTree = (tags, stored = new Map()) => {
    if (!Array.isArray(tags)) {
        return [{ path: [], rule: 'children' }]
    }
    const errors = []
    const seen = new Set()
    // Parcours sans récursion, pour qu'un arbre très profond ne dépasse pas la pile d'appels : les
    // enfants s'empilent à rebours et se dépilent dans leur ordre
    const pending = []
    const push = (list, parent) => {
        const depth = parent === null ? 1 : parent.depth + 1
        for (let index = list.length - 1; index >= 0; index -= 1) {
            pending.push({ node: list[index], index, parent, depth })
        }
    }
    push(tags, null)
    while (pending.length > 0 && errors.length < MAX_TREE_ERRORS) {
        const entry = pending.pop()
        const node = entry.node
        if (entry.depth > MAX_TREE_DEPTH) {
            errors.push({ path: pathOf(entry), rule: 'depth' })
            continue
        }
        if (!isTag(node)) {
            errors.push({ path: pathOf(entry), rule: 'tag' })
            continue
        }
        // Chaque règle de champ porte le nom de son champ
        const storedTag = stored !== null && stored.get(node.id)
        const nodeErrors = stored === null ? [] : validateTagFields(node)
            .filter(error => !storedTag || node[error.rule] !== storedTag[error.rule])
        if (node.id !== undefined && node.id !== null) {
            if (seen.has(node.id)) {
                nodeErrors.push({ rule: 'duplicate-id' })
            }
            seen.add(node.id)
        }
        const children = node.children
        if (children !== undefined && !Array.isArray(children)) {
            nodeErrors.push({ rule: 'children' })
        }
        if (nodeErrors.length > 0) {
            const path = pathOf(entry)
            errors.push(...nodeErrors.map(error => ({ path, ...error })))
        }
        if (Array.isArray(children)) {
            push(children, entry)
        }
    }
    // Un nœud porte jusqu'à quatre erreurs : celles du dernier nœud lu s'arrêtent à la vingtième
    return errors.slice(0, MAX_TREE_ERRORS)
}

// Nombre de points de code d'une chaîne : un caractère hors du plan de base, un emoji par exemple,
// compte pour un, et non pour les deux unités UTF-16 de sa longueur
const codePoints = value => [...value].length

/**
 * Position d'un extrait dans le texte lisible de son expression, telle qu'elle s'enregistre
 * (taggedcontent.from_char et to_char) : en points de code, l'unité du moteur et de SQLite, fin
 * exclue. Seule une position exacte s'enregistre (E2) : l'intervalle reçu s'il redonne le texte,
 * sinon l'occurrence unique du texte, sinon le marqueur -1 et -1, position inconnue.
 * L'intervalle reçu est indicatif et se lit en unités UTF-16, les indices de chaîne JavaScript que
 * l'interface envoie : il est gardé si ses bornes sont des entiers, 0 <= start <= end <=
 * readable.length, et si readable.slice(start, end) est le texte. Sinon le texte se cherche dans le
 * texte lisible ; une seconde occurrence, chevauchante comprise, le rend non unique. Un texte
 * lisible absent ou qui n'est pas une chaîne, un texte vide ou qui n'est pas une chaîne rendent le
 * marqueur.
 * @param {*} readable - Le texte lisible enregistré de l'expression.
 * @param {*} text - Le texte de l'extrait.
 * @param {*} start - Le début indicatif de l'extrait, en unités UTF-16.
 * @param {*} end - La fin indicative de l'extrait, exclue, en unités UTF-16.
 * @returns {{start: number, end: number}} Les bornes en points de code ; -1 et -1 si la position
 * est inconnue.
 */
export const resolvePosition = (readable, text, start, end) => {
    const unknown = { start: -1, end: -1 }
    if (typeof readable !== 'string' || typeof text !== 'string' || text === '') {
        return unknown
    }
    let found
    if (Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start <= end
        && end <= readable.length && readable.slice(start, end) === text) {
        found = start
    } else {
        found = readable.indexOf(text)
        if (found === -1 || readable.indexOf(text, found + 1) !== -1) {
            return unknown
        }
    }
    const from = codePoints(readable.slice(0, found))
    return { start: from, end: from + codePoints(text) }
}

// Un nombre écrit sur width chiffres, zéros en tête
const digits = (value, width = 2) => String(value).padStart(width, '0')

/**
 * Horodatage d'un texte lisible (expression.readable_at) sous la forme qu'écrit le moteur : peewee
 * y enregistre datetime.datetime.now(), l'heure locale sans fuseau, « AAAA-MM-JJ HH:MM:SS.ffffff »
 * (relevé T2 : « 2026-06-11 19:59:23.099841 »). Une date JavaScript ne porte que des
 * millisecondes : trois zéros les complètent.
 * @param {Date} date - L'instant à écrire, lu dans le fuseau local du serveur.
 * @returns {string} L'horodatage, par exemple « 2026-01-05 07:03:09.042000 ».
 */
export const engineTimestamp = (date) => {
    const day = [digits(date.getFullYear(), 4), digits(date.getMonth() + 1), digits(date.getDate())]
    const time = [digits(date.getHours()), digits(date.getMinutes()), digits(date.getSeconds())]
    return `${day.join('-')} ${time.join(':')}.${digits(date.getMilliseconds(), 3)}000`
}

/**
 * Recale les contenus tagués d'une expression sur son nouveau texte lisible, quand POST
 * /api/readable l'enregistre (E2) : chaque extrait prend la position que rend resolvePosition, ses
 * bornes enregistrées si elles redonnent encore son texte, sinon l'occurrence unique de son texte,
 * sinon le marqueur -1 et -1. Les bornes enregistrées sont en points de code ; resolvePosition lit
 * des indices UTF-16 : elles sont converties dans le nouveau texte. Des bornes négatives, non
 * entières, inversées ou au-delà du texte ne se convertissent pas : l'extrait se cherche alors par
 * son texte.
 * @param {string} readable - Le nouveau texte lisible de l'expression.
 * @param {Array<{id: number, text: *, from_char: *, to_char: *}>} rows - Les contenus tagués de
 * l'expression, dans l'ordre des identifiants.
 * @returns {{updates: Array<{id: number, start: number, end: number}>, unmatched: Array<number>}}
 * Les bornes nouvelles, en points de code, des seuls extraits dont la position change ; les
 * identifiants des extraits dont la position est inconnue (-1 et -1), ceux qui l'étaient déjà
 * compris. Les deux listes dans l'ordre de rows.
 */
export const realignTaggedContent = (readable, rows) => {
    // L'indice UTF-16 de chaque point de code du texte, puis la longueur du texte : la borne de
    // fin d'un extrait placé au bout du texte
    const units = []
    let unit = 0
    for (const character of typeof readable === 'string' ? readable : '') {
        units.push(unit)
        unit += character.length
    }
    units.push(unit)
    const updates = []
    const unmatched = []
    for (const { id, text, from_char: from, to_char: to } of rows) {
        const convertible = Number.isInteger(from) && Number.isInteger(to) && from >= 0 && from <= to
            && to < units.length
        const position = convertible
            ? resolvePosition(readable, text, units[from], units[to])
            : resolvePosition(readable, text, -1, -1)
        if (position.start !== from || position.end !== to) {
            updates.push({ id, ...position })
        }
        if (position.start === -1) {
            unmatched.push(id)
        }
    }
    return { updates, unmatched }
}
