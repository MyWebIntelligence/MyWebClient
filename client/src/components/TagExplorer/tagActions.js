// Fichier: client/src/components/TagExplorer/tagActions.js
// Description: Fonctions de l'arbre des tags indépendantes de son rendu (TagTree.jsx) : message
// de confirmation de la suppression d'un tag, tiré du décompte du serveur, enchaînement de la
// suppression, copie colorée d'un tag.

/**
 * Message de confirmation de la suppression d'un tag : ses sous-tags et le nombre de contenus
 * tagués qui partent avec lui, tels que le serveur les compte (POST /api/deleteTag, dryRun). Le
 * serveur compte ce que la cascade emporte, même si l'arbre affiché est périmé.
 * @param {object} tag - Le tag.
 * @param {{deletedTags: number, deletedTaggedContent: number}} counts - Le décompte du serveur :
 * les tags du sous-arbre, le tag compris, et leurs contenus tagués.
 * @returns {string} Le message.
 */
export const removalMessage = (tag, counts) => {
    const subtags = counts.deletedTags - 1
    const count = counts.deletedTaggedContent
    const below = subtags === 0 ? '' : ` and its ${subtags} subtag${subtags > 1 ? 's' : ''}`
    const contents = count === 0 ? 'No tagged content' : `${count} tagged content${count > 1 ? 's' : ''}`
    return `Delete tag "${tag.name}"${below}? ${contents} will be deleted.`
}

/**
 * Supprime un tag après une confirmation qui dit, d'après le décompte du serveur, combien de
 * sous-tags et de contenus tagués partent avec lui. Le décompte et la suppression reçoivent le nom
 * que la question affiche. Le décompte se lit avant la question ; s'il ne se lit pas, l'échec est
 * journalisé et ni la question ni la suppression n'ont lieu. Un tag que le serveur n'a pas encore
 * enregistré n'a pas d'identifiant à supprimer : l'arbre du serveur est rechargé, sans décompte,
 * question ni suppression.
 * @param {object} tag - Le tag à supprimer.
 * @param {Function} count - Demande au serveur le décompte de la suppression, pour le nom
 * affiché (name) ; rend une promesse.
 * @param {Function} confirm - Pose la question (message) et rend la réponse, vrai ou faux.
 * @param {Function} remove - Supprime le tag par son identifiant, pour le nom affiché (name) ; peut
 * rendre une promesse.
 * @param {Function} reload - Recharge l'arbre du serveur ; peut rendre une promesse.
 * @returns {Promise<boolean>} Résolue avec vrai une fois la suppression faite, faux sans
 * suppression ; rejetée si la suppression ou le rechargement échoue.
 */
export const removeTag = (tag, count, confirm, remove, reload) => {
    if (tag.id === undefined || tag.id === null) {
        return Promise.resolve(reload()).then(_ => false)
    }
    return count(tag.name).then(
        counts => {
            if (!confirm(removalMessage(tag, counts))) {
                return false
            }
            return Promise.resolve(remove(tag.name)).then(_ => true)
        },
        error => {
            console.error(`Failed to count the tagged contents of tag #${tag.id}`, error)
            return false
        }
    )
}

/**
 * Copie d'un tag avec une autre couleur : le tag de l'arbre n'est pas modifié.
 * @param {object} tag - Le tag.
 * @param {string} color - La couleur, en notation hexadécimale.
 * @returns {object} La copie.
 */
export const withColor = (tag, color) => ({...tag, color: color})
