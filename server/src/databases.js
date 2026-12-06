// Fichier: server/src/databases.js
// Description: Désignation et registre des bases du moteur que le serveur lit et écrit.
// Une base se désigne par un nom de fichier .db, ou par un chemin absolu situé directement sous
// DATA_ROOT, ramené à son nom. Le registre garde une connexion par base, ouverte à la première
// demande et contrôlée avant de servir. Ce module n'importe ni app.js ni authRoutes.js : il
// n'ouvre aucune base à l'import.

import fs from 'fs'
import path from 'path'
import sqlite from 'sqlite3'

const DEFAULT_DATA_ROOT = '/data'
// Attente d'une écriture sur une base verrouillée par un autre processus. Le défaut
// du module sqlite3 sur une connexion neuve est de 1000 ms.
const DEFAULT_BUSY_TIMEOUT_MS = 5000
const NOT_READABLE = "Le fichier n'est pas une base SQLite lisible"
const NOT_ENGINE = "Le fichier n'est pas une base du moteur : tables land et expression absentes"

// Erreur dont le statut et le message partent tels quels vers le client : le message ne porte
// donc aucun chemin absolu.
export class DatabaseError extends Error {
    constructor(status, message) {
        super(message)
        this.status = status
    }
}

/**
 * Règle commune aux réglages numériques du serveur : un entier strictement positif, qui ne
 * dépasse pas `max` quand le réglage en a un ; toute autre valeur laisse la valeur par défaut et
 * s'écrit dans le journal, une ligne par lecture.
 * @param {string} name - Nom de la variable, pour le journal.
 * @param {string} [value] - Sa valeur ; vide ou absente, le défaut s'applique sans journal.
 * @param {number} fallback - La valeur par défaut.
 * @param {number} [max] - La plus grande valeur admise.
 * @returns {number} La valeur retenue.
 */
export const positiveInteger = (name, value, fallback, max = Infinity) => {
    const raw = (value || '').trim()
    if (/^\d+$/.test(raw) && Number(raw) > 0 && Number.isSafeInteger(Number(raw)) && Number(raw) <= max) {
        return Number(raw)
    }
    if (raw !== '') {
        const bound = max === Infinity ? '' : `, ${max} au plus`
        console.error(`${name} n'est pas un entier strictement positif${bound} (${JSON.stringify(raw)}) : la valeur par défaut de ${fallback} s'applique`)
    }
    return fallback
}

/**
 * Dossier des bases, lu à chaque appel : la variable DATA_ROOT, `/data` à défaut.
 * @returns {string} Le chemin du dossier, tel que la variable le donne.
 */
export const dataRoot = () => process.env.DATA_ROOT || DEFAULT_DATA_ROOT

const outside = () => new DatabaseError(403, 'Base hors du dossier de données')

/**
 * Résout la désignation d'une base en chemin réel d'un fichier .db situé directement sous la
 * racine. Contrôles, dans cet ordre : désignation (400), confinement (403), extension (400),
 * existence (404), puis confinement du chemin réel, qu'un lien peut faire sortir (403).
 * Les chemins se comparent après résolution des liens : le dossier temporaire de macOS, par
 * exemple, se traverse par un lien (/tmp vers /private/tmp).
 * @param {*} value - Nom de fichier, ou chemin absolu, reçu du client.
 * @param {string} root - Le dossier des bases.
 * @returns {string} Le chemin réel du fichier.
 * @throws {DatabaseError} Statut 400, 403, 404, ou 500 si la racine manque.
 */
export const resolveDatabasePath = (value, root) => {
    if (typeof value !== 'string' || value === '' || value.includes('\0')) {
        throw new DatabaseError(400, 'Désignation de base invalide')
    }
    let realRoot
    try {
        realRoot = fs.realpathSync(root)
    } catch (rootErr) {
        console.error(`[Bases] Dossier de données introuvable: ${rootErr.code || rootErr.message}`)
        throw new DatabaseError(500, 'Dossier de données introuvable : DATA_ROOT doit désigner un dossier existant')
    }

    // Les barres obliques inverses d'un chemin Windows comptent comme des séparateurs
    const candidate = path.resolve(realRoot, value.replace(/\\/g, '/'))
    let directory
    try {
        directory = fs.realpathSync(path.dirname(candidate))
    } catch (dirErr) {
        throw outside()
    }
    const name = path.basename(candidate)
    const relative = path.relative(realRoot, path.join(directory, name))
    if (relative === '' || relative === '..' || relative.includes(path.sep) || path.isAbsolute(relative)) {
        throw outside()
    }

    if (path.extname(name).toLowerCase() !== '.db') {
        throw new DatabaseError(400, 'Seuls les fichiers .db se connectent')
    }

    let file
    try {
        file = fs.realpathSync(path.join(realRoot, name))
    } catch (fileErr) {
        if (fileErr.code === 'ENOENT' || fileErr.code === 'ENOTDIR') {
            throw new DatabaseError(404, 'Base introuvable')
        }
        throw fileErr
    }
    // Un lien placé sous la racine peut viser un fichier situé ailleurs, ou plus bas
    if (path.dirname(file) !== realRoot) {
        throw outside()
    }
    if (!fs.statSync(file).isFile()) {
        throw new DatabaseError(404, 'Base introuvable')
    }
    return file
}

// Ce que répond une base qui ne s'ouvre pas ou ne passe pas les contrôles. Le journal reçoit la
// raison, jamais le chemin.
const failure = (err) => {
    if (err instanceof DatabaseError) {
        return err
    }
    console.error(`[Bases] Ouverture refusée: ${err.code || err.message}`)
    switch (err.code) {
        case 'SQLITE_NOTADB':
        case 'SQLITE_CORRUPT':
            return new DatabaseError(422, NOT_READABLE)
        case 'SQLITE_BUSY':
        case 'SQLITE_LOCKED':
            return new DatabaseError(503, 'Base occupée, réessayer dans un instant')
        default:
            return new DatabaseError(500, 'Ouverture de la base impossible')
    }
}

const query = (db, sql) => new Promise((resolve, reject) => {
    db.all(sql, (err, rows) => (err ? reject(err) : resolve(rows)))
})

// Contrôles d'une connexion neuve, avant qu'elle ne serve. Le contrôle d'intégrité passe en
// premier : il refuse un fichier forgé dont un parcours de table ne finirait pas, et un schéma que
// le SQLite embarqué tient pour mal formé (racine d'index invalide).
const check = async (db) => {
    await query(db, 'PRAGMA foreign_keys = ON')
    // Délai lu à chaque ouverture, puis gardé par la connexion : une écriture sur une base que
    // tient un autre processus attend jusque-là, puis échoue sur SQLITE_BUSY
    const busyTimeout = positiveInteger('DB_BUSY_TIMEOUT_MS', process.env.DB_BUSY_TIMEOUT_MS, DEFAULT_BUSY_TIMEOUT_MS)
    await query(db, `PRAGMA busy_timeout = ${busyTimeout}`)
    const [integrity] = await query(db, 'PRAGMA quick_check(1)')
    if (!integrity || integrity.quick_check !== 'ok') {
        console.error(`[Bases] Contrôle d'intégrité refusé: ${integrity ? integrity.quick_check : 'aucun résultat'}`)
        throw new DatabaseError(422, NOT_READABLE)
    }
    const tables = await query(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('land', 'expression')")
    if (tables.length !== 2) {
        throw new DatabaseError(422, NOT_ENGINE)
    }
}

// Ouvre et contrôle une connexion ; refusée, elle est fermée avant que l'erreur ne remonte
const openHandle = (file) => new Promise((resolve, reject) => {
    const db = new sqlite.Database(file, sqlite.OPEN_READWRITE, (openErr) => {
        if (openErr) {
            return reject(failure(openErr))
        }
        check(db).then(() => resolve(db), (checkErr) => db.close(() => reject(failure(checkErr))))
    })
})

// Chemin réel d'une base -> promesse de sa connexion. Une ouverture qui échoue n'y reste pas.
const registry = new Map()

/**
 * Connexion à une base du moteur, ouverte à la première demande puis partagée par toutes les
 * requêtes qui la désignent.
 * @param {*} value - Désignation de la base : nom de fichier, ou chemin absolu sous DATA_ROOT.
 * @returns {Promise<object>} La connexion sqlite3, clés étrangères actives.
 * Rejetée par une DatabaseError : 400, 403, 404 (désignation), 422 (fichier qui n'est pas une
 * base du moteur lisible), 503 (base occupée), 500.
 */
export const openDatabase = (value) => {
    let file
    try {
        file = resolveDatabasePath(value, dataRoot())
    } catch (resolveErr) {
        return Promise.reject(failure(resolveErr))
    }
    let opening = registry.get(file)
    if (!opening) {
        opening = openHandle(file)
        registry.set(file, opening)
        opening.catch(() => {
            if (registry.get(file) === opening) {
                registry.delete(file)
            }
        })
    }
    return opening
}

/**
 * Middleware des routes de données : ouvre la base que nomme l'en-tête X-MWI-Database, lu tel
 * quel, et la pose en `req.db`. Répond lui-même : 400 sans en-tête, sinon le statut du refus.
 */
export const selectDatabase = (req, res, next) => {
    const name = req.get('X-MWI-Database')
    if (!name) {
        return res.status(400).json({ error: 'Aucune base désignée : en-tête X-MWI-Database absent' })
    }
    openDatabase(name).then(
        (db) => {
            req.db = db
            next()
        },
        (err) => {
            res.status(err.status).json({ error: err.message })
        }
    ).catch(next)
}

/**
 * Ferme toutes les connexions du registre et le vide.
 * @returns {Promise<void>} Résolue une fois chaque connexion fermée.
 */
export const closeAll = async () => {
    const openings = [...registry.values()]
    registry.clear()
    await Promise.all(openings.map((opening) => opening.then(
        (db) => new Promise((resolve) => db.close((closeErr) => {
            if (closeErr) {
                console.error(`[Bases] Fermeture impossible: ${closeErr.code || closeErr.message}`)
            }
            resolve()
        })),
        // Une ouverture refusée n'a laissé aucune connexion ouverte
        () => {}
    )))
}
