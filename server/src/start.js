// Fichier: server/src/start.js
// Description: Point d'entrée du serveur backend Express.
// Ce fichier charge d'abord les variables d'environnement du fichier .env, sans jamais les afficher,
// importe l'application construite par app.js, attend que la base admin.db soit prête,
// puis démarre le serveur sur le port spécifié (par défaut 5001 ou via la variable d'environnement PORT).
// Si admin.db ne peut pas être ouverte ou initialisée, le serveur s'arrête avec le code 1.
// Sur SIGTERM (docker stop) ou SIGINT (Ctrl+C), il cesse d'accepter des connexions et laisse finir
// les requêtes en cours, sans jamais fermer une base sous l'une d'elles. Il sort au plus
// CLOSE_WAIT_MS (8 s) après le signal : avec le code 0 si toutes ont répondu et que les instructions
// SQL qu'elles ont mises en file se sont achevées, sinon par SIGKILL, après avoir écrit au journal
// le nombre de bases encore tenues par une requête. Ni une requête sans base, un envoi par exemple,
// ni une instruction déjà en file, celles que deleteExpression laisse après sa réponse par exemple,
// n'y comptent. Un second signal l'arrête sur-le-champ. Réserve : une écriture de tags qui attend
// une base verrouillée par un autre programme peut figer la boucle d'événements plus longtemps que
// DB_BUSY_TIMEOUT_MS, jusqu'à deux fois ce délai environ. Un signal reçu pendant le gel n'est
// traité qu'au dégel, les 8 s ne courent qu'à partir de là, et un second signal reçu pendant le
// même gel est perdu.

import 'dotenv/config' // En premier : .env est lu avant l'évaluation des modules qui lisent process.env
import fs from 'fs'
import app from './app.js'
import AdminDB from './AdminDB.js'
import { closeAll, heldCount } from './databases.js'

const port = process.env.PORT || 5001 // Définit le port d'écoute du serveur
// Échéance de l'arrêt, comptée depuis que le premier signal est traité (voir la réserve du gel, en
// tête) : sous les 10 secondes que docker stop laisse avant SIGKILL
const CLOSE_WAIT_MS = 8000

AdminDB.ready().then(
    () => {
        const server = app.listen(port, () => console.log(`Listening on port ${port}`))
        let closing = false
        // Pendant l'arrêt, une connexion que son client garde ouverte se ferme dès sa réponse
        // envoyée : sinon elle retiendrait server.close jusqu'à son délai de keep-alive.
        server.on('request', (req, res) => res.once('finish', () => {
            if (closing) server.closeIdleConnections()
        }))
        const shutdown = () => {
            closing = true
            // Sans écoute, un second signal, SIGTERM ou SIGINT, reprend son action par défaut
            process.off('SIGTERM', shutdown)
            process.off('SIGINT', shutdown)
            // Échéance unique. Les bases encore tenues ne se ferment pas : SQLite écarte à la
            // réouverture la transaction qu'une requête coupée laisse ouverte. SIGKILL plutôt que
            // process.exit, qui attendrait la fin de l'instruction SQL en cours ; la ligne du
            // journal s'écrit donc d'abord, de façon synchrone.
            setTimeout(() => {
                fs.writeSync(2, `[Arrêt] Délai de ${CLOSE_WAIT_MS} ms passé : ${heldCount()} base(s) encore tenue(s), arrêt forcé\n`)
                process.kill(process.pid, 'SIGKILL')
                // Repli : sous Linux, un PID 1 d'espace de noms (node lancé sans init dans un
                // conteneur) ignore le SIGKILL qu'il s'envoie. process.exit attend alors la fin de
                // l'instruction en cours, et docker stop tue le processus de l'extérieur à 10 s.
                process.exit(1)
            }, CLOSE_WAIT_MS)
            server.close(() => closeAll().then(() => process.exit(0)))
        }
        process.on('SIGTERM', shutdown)
        process.on('SIGINT', shutdown)
    },
    (err) => {
        console.error("Erreur initialisation admin.db :", err.message)
        process.exit(1)
    }
)
