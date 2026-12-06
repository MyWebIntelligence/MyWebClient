// Fichier: client/src/components/TagExplorer/tagActions.js
// Description: Fonctions de l'arbre des tags indépendantes de son rendu (react-sortable-tree) :
// décompte des contenus tagués d'un tag et de ses descendants, message de confirmation de sa
// suppression, enchaînement de la suppression, copie colorée d'un tag.

// Le tag et tous ses descendants
const subtree = tag => [tag, ...(Array.isArray(tag.children) ? tag.children : []).flatMap(subtree)]

/**
 * Nombre de contenus tagués par le tag ou l'un de ses descendants : la suppression d'un tag retire
 * ses descendants et, avec eux, tous ces contenus. Un tag que le serveur n'a pas encore enregistré
 * n'a pas d'identifiant, donc aucun contenu.
 * @param {object} tag - Le tag, avec ses enfants.
 * @param {Array} taggedContent - Les contenus tagués du land, chacun avec son `tag_id`.
 * @returns {number} Le nombre de contenus.
 */
export const countTaggedContent = (tag, taggedContent) => {
    const ids = subtree(tag).map(node => node.id)
    return taggedContent.filter(content => ids.includes(content.tag_id)).length
}

/**
 * Message de confirmation de la suppression d'un tag : ses descendants et le nombre de contenus
 * tagués qui partent avec lui.
 * @param {object} tag - Le tag, avec ses enfants.
 * @param {number} count - Le nombre de contenus tagués, rendu par countTaggedContent.
 * @returns {string} Le message.
 */
export const removalMessage = (tag, count) => {
    const subtags = subtree(tag).length - 1
    const below = subtags === 0 ? '' : ` and its ${subtags} subtag${subtags > 1 ? 's' : ''}`
    const contents = count === 0 ? 'No tagged content' : `${count} tagged content${count > 1 ? 's' : ''}`
    return `Delete tag "${tag.name}"${below}? ${contents} will be deleted.`
}

/**
 * Supprime un tag après une confirmation qui dit combien de contenus tagués partent avec lui.
 * Le décompte se lit avant la question ; s'il ne se lit pas, l'échec est journalisé et ni la
 * question ni la suppression n'ont lieu.
 * @param {object} tag - Le tag à supprimer, avec ses enfants.
 * @param {Function} readTaggedContent - Lit les contenus tagués du land ; rend une promesse.
 * @param {Function} confirm - Pose la question (message) et rend la réponse, vrai ou faux.
 * @param {Function} remove - Supprime le tag ; peut rendre une promesse.
 * @returns {Promise<boolean>} Résolue avec vrai une fois la suppression faite, faux sans
 * suppression ; rejetée si la suppression échoue.
 */
export const removeTag = (tag, readTaggedContent, confirm, remove) => readTaggedContent().then(
    contents => {
        if (!confirm(removalMessage(tag, countTaggedContent(tag, contents)))) {
            return false
        }
        return Promise.resolve(remove()).then(_ => true)
    },
    error => {
        console.error(`Failed to count the tagged contents of tag #${tag.id}`, error)
        return false
    }
)

/**
 * Copie d'un tag avec une autre couleur : le tag de l'arbre n'est pas modifié.
 * @param {object} tag - Le tag.
 * @param {string} color - La couleur, en notation hexadécimale.
 * @returns {object} La copie.
 */
export const withColor = (tag, color) => ({...tag, color: color})
