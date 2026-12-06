// Fichier: client/src/app/http.js
// Description: Client HTTP unique de l'interface. Tous les appels axios passent par cette
// instance, qui joint à chaque requête le jeton d'authentification stocké et, une fois une base
// connectée, l'en-tête X-MWI-Database qui la désigne au serveur.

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

export default http
