// Fichier: server/src/start.js
// Description: Point d'entrée du serveur backend Express.
// Ce fichier charge d'abord les variables d'environnement du fichier .env, sans jamais les afficher,
// importe l'application construite par app.js, attend que la base admin.db soit prête,
// puis démarre le serveur sur le port spécifié (par défaut 5001 ou via la variable d'environnement PORT).
// Si admin.db ne peut pas être ouverte ou initialisée, le serveur s'arrête avec le code 1.

import 'dotenv/config' // En premier : .env est lu avant l'évaluation des modules qui lisent process.env
import app from './app.js'
import AdminDB from './AdminDB.js'

const port = process.env.PORT || 5001 // Définit le port d'écoute du serveur

AdminDB.ready().then(
    () => app.listen(port, () => console.log(`Listening on port ${port}`)),
    (err) => {
        console.error("Erreur initialisation admin.db :", err.message)
        process.exit(1)
    }
)
