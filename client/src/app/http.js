// Fichier: client/src/app/http.js
// Description: Client HTTP unique de l'interface. Tous les appels axios passent par cette
// instance, qui joint à chaque requête le jeton d'authentification stocké et, une fois une base
// connectée, l'en-tête X-MWI-Database qui la désigne au serveur. Toute requête en échec passe par
// un gestionnaire unique, que le contexte enregistre, avant de rejoindre son appelant.

import axios from 'axios'

const http = axios.create()

// Base désignée par la dernière connexion réussie : un nom de fichier, ou null. Elle vit dans le
// module, donc par onglet, et non dans localStorage.
let database = null

/**
 * Sélectionne la base que nomme l'en-tête X-MWI-Database des requêtes suivantes.
 * @param {string|null} name - Nom de fichier de la base, tel que le serveur l'a rendu à la
 * connexion ; envoyé encodé par encodeURIComponent, car un nom hors ASCII ne passe pas tel quel
 * dans un en-tête HTTP. null retire l'en-tête.
 */
export const setDatabase = name => {
    database = name || null
}

/**
 * La base que nomme l'en-tête X-MWI-Database des requêtes suivantes : celle du dernier appel de
 * setDatabase.
 * @returns {string|null} Son nom de fichier, ou null sans base désignée.
 */
export const getDatabase = () => database

// The token is read on every request: a login or a logout applies without a reload.
http.interceptors.request.use(config => {
    const token = localStorage.getItem('auth_token')
    if (token) {
        config.headers.Authorization = `Bearer ${token}`
    }
    if (database) {
        config.headers['X-MWI-Database'] = encodeURIComponent(database)
    }
    return config
})

// Gestionnaire des requêtes en échec, ou null
let failureHandler = null

/**
 * Enregistre le gestionnaire unique des requêtes en échec : une réponse d'erreur du serveur comme
 * une requête restée sans réponse (serveur arrêté, réseau coupé).
 * @param {Function|null} handler - Reçoit l'erreur d'axios ; null retire le gestionnaire.
 */
export const setFailureHandler = handler => {
    failureHandler = handler || null
}

// L'échec passe par le gestionnaire, puis le rejet suit son cours jusqu'à l'appelant
http.interceptors.response.use(response => response, error => {
    if (failureHandler) {
        failureHandler(error)
    }
    return Promise.reject(error)
})

export default http
