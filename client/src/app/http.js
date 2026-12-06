// Fichier: client/src/app/http.js
// Description: Client HTTP unique de l'interface. Tous les appels axios passent par cette
// instance, qui joint le jeton d'authentification stocké à chaque requête.

import axios from 'axios'

const http = axios.create()

// The token is read on every request: a login or a logout applies without a reload.
http.interceptors.request.use(config => {
    const token = localStorage.getItem('auth_token')
    if (token) {
        config.headers.Authorization = `Bearer ${token}`
    }
    return config
})

export default http
