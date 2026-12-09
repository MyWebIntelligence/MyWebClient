// Fichier: server/src/start.js
// Description: Point d'entrée du serveur backend Express.
// Ce fichier charge d'abord les variables d'environnement du fichier .env, sans jamais les afficher,
// importe l'application construite par app.js, attend que la base admin.db soit prête,
// puis démarre le serveur sur le port spécifié (par défaut 5001 ou via la variable d'environnement PORT)
// et sur l'adresse de HOST, la seule boucle locale 127.0.0.1 par défaut. La ligne de démarrage
// donne le port et l'adresse réellement ouverts.
// Si admin.db ne peut pas être ouverte ou initialisée, le serveur s'arrête avec le code 1.
// Sur SIGTERM (docker stop) ou SIGINT (Ctrl+C), il cesse d'accepter des connexions et laisse finir
// les requêtes en cours, sans jamais fermer une base sous l'une d'elles. Il sort au plus
// CLOSE_WAIT_MS (8 s) après avoir traité le signal, sous la réserve du gel ci-dessous : avec le code
// 0 si toutes ont répondu et que les instructions SQL qu'elles ont mises en file se sont achevées,
// admin.db fermée en dernier, après les écritures d'un login ; sinon par SIGKILL, après avoir écrit
// au journal le nombre de bases encore tenues par une requête. Ni une requête sans base, un envoi
// par exemple, ni une instruction encore en file après la réponse de sa requête n'y comptent ;
// les écritures en transaction (deleteExpression, setTags, deleteTag, updateTag, setTaggedContent,
// updateTagContent, saveReadable) n'en laissent aucune : chacune répond après le COMMIT ou le
// ROLLBACK de sa transaction, tenue sur une connexion qui lui est propre et fermée avant la
// réponse. Un second signal l'arrête sur-le-champ.
// Réserve : les écritures faites sur la connexion partagée d'une base (req.db :
// deleteTaggedContent) attendent le verrou de la
// base en tenant cette connexion quand un autre le tient : un autre programme, ou une transaction
// du serveur lui-même (setTags par exemple). Qu'une lecture ou une autre de ces écritures demande
// la connexion pendant cette attente, ce qui dépend de leur ordre d'envoi et varie d'un essai à
// l'autre, et la boucle d'événements se fige jusqu'à peu après que le verrou est rendu ; s'il ne
// l'est pas, un peu plus de DB_BUSY_TIMEOUT_MS pour chaque écriture qui attend ainsi, et
// l'écriture répond 503. Une transaction setTags qui tient le verrou n'achève alors son COMMIT
// qu'au dégel. Mesuré sous un délai de 2 s, verrou d'un autre programme : une écriture seule,
// aucun gel ; une écriture et une lecture, 2,1 à 2,2 s dans 5 essais sur 6 ; trois écritures, 4,3
// à 4,4 s. Sans écriture ni verrou, deux lectures simultanées de l'arbre d'un land de 2500 tags
// figent aussi la boucle, 0,3 s environ. Un signal reçu pendant un gel n'est traité qu'au dégel,
// les 8 s ne courent qu'à partir de là, et un second signal reçu pendant le même gel est perdu.
// Les transactions de withTransaction (deleteExpression, setTags, deleteTag, updateTag,
// setTaggedContent, updateTagContent, saveReadable) attendent le verrou sur leur propre
// connexion et ne figent pas la boucle par elles-mêmes : aucun gel mesuré, seules, à plusieurs
// ou avec des lectures (55 ms au plus entre deux tours d'une minuterie de 10 ms).

import 'dotenv/config' // En premier : .env est lu avant l'évaluation des modules qui lisent process.env
import fs from 'fs'
import http from 'http'
import app from './app.js'
import AdminDB from './AdminDB.js'
import { closeAll, heldCount, positiveInteger } from './databases.js'

const port = process.env.PORT || 5001 // Définit le port d'écoute du serveur
// Adresse d'écoute : sans HOST, le serveur n'est joignable que depuis le poste. Un conteneur dont
// le port est publié écoute sur toutes ses interfaces : HOST=0.0.0.0.
const host = process.env.HOST || '127.0.0.1'
// Délai de réception d'une requête entière, corps compris, en millisecondes, réglé par
// REQUEST_TIMEOUT_MS (règle commune de positiveInteger). Celui de Node, 300 s, couperait l'envoi
// d'une base que MAX_UPLOAD_SIZE_MB admet : 1100 Mo demandent plus de 3,7 Mo/s pour passer en
// cinq minutes. Une heure par défaut.
const requestTimeout = positiveInteger('REQUEST_TIMEOUT_MS', process.env.REQUEST_TIMEOUT_MS, 3600000)
// Échéance de l'arrêt, comptée depuis que le premier signal est traité (voir la réserve du gel, en
// tête) : sous les 10 secondes que docker stop laisse avant SIGKILL
const CLOSE_WAIT_MS = 8000

AdminDB.ready().then(
    () => {
        // Le port et l'adresse de la ligne sont ceux que le serveur a ouverts : le port est celui
        // que le système a choisi quand PORT vaut 0
        // Délai posé à la création du serveur : Node en tire celui des en-têtes, 60 s au plus et
        // jamais au-delà. Posé après, un délai sous 60 s ne vaudrait que les 60 s des en-têtes.
        const server = http.createServer({ requestTimeout }, app)
        server.listen(port, host, () => {
            const { address, port: opened } = server.address()
            console.log(`Listening on port ${opened}, host ${address}`)
        })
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
            // Une fois la dernière réponse envoyée, les bases du moteur, puis admin.db, dont la
            // fermeture attend les écritures qu'un login a lancées avant de répondre
            server.close(() => closeAll().then(() => AdminDB.close()).then(
                () => process.exit(0),
                (closeErr) => {
                    console.error(`[Arrêt] Fermeture de admin.db impossible: ${closeErr.code || closeErr.message}`)
                    process.exit(1)
                }
            ))
        }
        process.on('SIGTERM', shutdown)
        process.on('SIGINT', shutdown)
    },
    (err) => {
        console.error("Erreur initialisation admin.db :", err.message)
        process.exit(1)
    }
)
