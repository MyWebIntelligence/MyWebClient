// Fichier: server/src/annotationRules.js
// Description: Règles pures des tags d'un land, appliquées avant toute écriture : à l'arbre que
// reçoit POST /api/tags (validateTagTree) et aux champs que reçoit POST /api/updateTag
// (validateTagFields). Le module n'importe rien, ni base ni module du serveur : c'est la table de
// règles que l'API reprendra. Chaque erreur nomme la règle enfreinte :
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
