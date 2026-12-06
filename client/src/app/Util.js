// Fichier: client/src/app/Util.js
// Description: Ce fichier fournit des fonctions utilitaires génériques
// pouvant être utilisées à travers l'application frontend.

/**
 * Crée une temporisation qui a son propre minuteur.
 * La fonction rendue exécute un callback après un délai spécifié. Si elle est appelée à nouveau
 * avant la fin du délai précédent, son minuteur précédent est annulé et un nouveau est démarré.
 * Ceci est utile pour "débouncer" des actions (ex: saisie utilisateur). Chaque appelant crée la
 * sienne : deux temporisations ne s'annulent pas l'une l'autre.
 * @returns {Function} La temporisation, (time, callback, arg) : le délai en millisecondes, la
 * fonction à exécuter après le délai et l'argument à lui passer.
 */
export const createDelay = () => {
    let timer = null
    return (time, callback, arg) => {
        clearTimeout(timer)
        timer = setTimeout((value) => {
            callback(value)
        }, time, arg)
    }
}

/**
 * Dit si un événement clavier porte Ctrl, Alt ou Meta (Cmd) : la touche est alors un raccourci du
 * navigateur ou du système, que les raccourcis de l'interface laissent passer.
 * @param {KeyboardEvent} event - L'événement clavier.
 * @returns {boolean} Vrai si l'une de ces touches est enfoncée.
 */
export const hasModifier = event => Boolean(event.ctrlKey || event.altKey || event.metaKey)
