// Fichier: server/src/databases.js
// Description: Désignation et registre des bases du moteur que le serveur lit et écrit.
// Une base se désigne par un nom de fichier .db ou .sqlite, ou par un chemin absolu situé
// directement sous DATA_ROOT, ramené à son nom. Le registre garde une connexion par fichier,
// ouverte à la première demande et contrôlée avant de servir, rouverte quand le fichier est
// remplacé sous son nom, et fermée à l'arrêt du serveur ; l'ancienne connexion d'un fichier
// remplacé se ferme quand la dernière requête qui la tenait l'a rendue. Une transaction ne
// s'ouvre jamais sur cette connexion partagée : withTransaction lui ouvre une connexion propre sur
// le même fichier, une transaction à la fois par fichier. Ce module n'importe ni app.js ni
// authRoutes.js : il n'ouvre aucune base à l'import.

import fs from 'fs'
import path from 'path'
import sqlite from 'sqlite3'

const DEFAULT_DATA_ROOT = '/data'
// Attente d'une écriture sur une base verrouillée par un autre processus. Le défaut
// du module sqlite3 sur une connexion neuve est de 1000 ms.
const DEFAULT_BUSY_TIMEOUT_MS = 5000
// Plus long délai que SQLite accepte, un entier signé sur 32 bits : au-delà, il le lit comme 0 et
// n'attend plus du tout
const MAX_BUSY_TIMEOUT_MS = 2147483647
/**
 * Extensions d'une base, en minuscules : les seules qui se connectent et se téléchargent. L'envoi
 * n'en admet qu'une, .db (UPLOAD_EXTENSIONS, app.js), que cette liste contient.
 */
export const DATABASE_EXTENSIONS = ['.db', '.sqlite']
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
 * Dossier des bases, lu à chaque appel : la variable DATA_ROOT, `/data` à défaut. Un chemin
 * relatif se résout depuis le dossier de lancement du serveur. L'envoi ne répond que le nom du
 * fichier rangé, sans chemin : la connexion l'accepte, que DATA_ROOT soit relatif ou absolu.
 * @returns {string} Le chemin absolu du dossier.
 */
export const dataRoot = () => path.resolve(process.env.DATA_ROOT || DEFAULT_DATA_ROOT)

const outside = () => new DatabaseError(403, 'Base hors du dossier de données')

/**
 * Résout la désignation d'une base en chemin réel d'un fichier .db ou .sqlite situé directement
 * sous la racine. Contrôles, dans cet ordre : désignation (400), confinement (403), extension (400),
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

    if (!DATABASE_EXTENSIONS.includes(path.extname(name).toLowerCase())) {
        throw new DatabaseError(400, 'Seuls les fichiers .db et .sqlite se connectent')
    }

    let file
    try {
        file = fs.realpathSync(path.join(realRoot, name))
    } catch (fileErr) {
        // Un lien qui boucle ne mène à aucun fichier
        if (fileErr.code === 'ENOENT' || fileErr.code === 'ENOTDIR' || fileErr.code === 'ELOOP') {
            throw new DatabaseError(404, 'Base introuvable')
        }
        // Un nom que le système de fichiers refuse de lire n'est pas une désignation
        if (fileErr.code === 'ENAMETOOLONG') {
            throw new DatabaseError(400, 'Désignation de base invalide')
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
    const busyTimeout = positiveInteger('DB_BUSY_TIMEOUT_MS', process.env.DB_BUSY_TIMEOUT_MS, DEFAULT_BUSY_TIMEOUT_MS, MAX_BUSY_TIMEOUT_MS)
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

// Clé d'un fichier -> entrée de sa connexion : `opening`, la promesse de la connexion, et
// `holders`, le nombre de requêtes qui la tiennent. La clé est `${dev}:${ino}` : deux noms du même
// fichier (une autre casse sur un disque qui l'ignore, un lien physique) partagent la connexion, et
// un fichier remplacé sous son nom par un renommage en reçoit une autre. Une ouverture qui échoue
// n'y reste pas.
const registry = new Map()
// Chemin réel d'une base -> clé du fichier qu'il désignait à la dernière demande
const keysByPath = new Map()
// Entrées retirées du registre, leur fichier ayant été remplacé ou le serveur s'arrêtant, suivies
// tant que des requêtes les tiennent ou que leur fermeture n'est pas finie : chacune se ferme dès
// qu'aucune requête ne la tient, et jamais avant ; sa fermeture attend les instructions déjà en file.
const retired = new Set()

// Ferme la connexion d'une entrée, une seule fois, une fois ouverte ; une fermeture qui échoue
// s'écrit au journal. L'entrée quitte `retired` une fois la fermeture finie. `closed`, la promesse
// que closeAll attend, suit alors cette fermeture.
const closeEntry = (entry) => {
    if (!entry.closing) {
        entry.closing = entry.opening.then(
            (db) => new Promise((resolve) => db.close((closeErr) => {
                if (closeErr) {
                    console.error(`[Bases] Fermeture impossible: ${closeErr.code || closeErr.message}`)
                }
                resolve()
            })),
            // Une ouverture refusée n'a laissé aucune connexion ouverte
            () => {}
        ).then(() => { retired.delete(entry) })
        entry.markClosed(entry.closing)
    }
    return entry.closing
}

// Retire du registre l'entrée d'un fichier remplacé. Fermer sa connexion pendant qu'une requête la
// tient ferait échouer ce que cette requête n'a pas encore demandé (SQLITE_MISUSE) : elle ne se
// ferme qu'une fois rendue par sa dernière requête. Elle reste dans `retired` jusqu'à la fin de sa
// fermeture, qu'elle ait encore des détenteurs ou non : closeAll l'attend ainsi, même quand sa
// fermeture attend une instruction mise en file après une réponse.
const retire = (entry) => {
    entry.retired = true
    retired.add(entry)
    if (entry.holders === 0) {
        closeEntry(entry)
    }
}

// Désignation -> chemin réel du fichier et clé de son inode ; lève l'erreur de la désignation
const locate = (value) => {
    const file = resolveDatabasePath(value, dataRoot())
    const { dev, ino } = fs.statSync(file)
    return { file, key: `${dev}:${ino}` }
}

/**
 * Connexion à une base du moteur, ouverte à la première demande puis partagée par toutes les
 * requêtes qui désignent le même fichier.
 * @param {*} value - Désignation de la base : nom de fichier, ou chemin absolu sous DATA_ROOT.
 * @returns {Promise<object>} La connexion sqlite3, clés étrangères actives.
 * Rejetée par une DatabaseError : 400, 403, 404 (désignation), 422 (fichier qui n'est pas une
 * base du moteur lisible), 503 (base occupée), 500.
 */
export const openDatabase = (value) => {
    let located
    try {
        located = locate(value)
    } catch (resolveErr) {
        return Promise.reject(failure(resolveErr))
    }
    return entryOf(located).opening
}

/**
 * Ouvre la base comme openDatabase, et rend le nom du fichier que la désignation a résolu : le
 * nom que les requêtes suivantes portent dans l'en-tête X-MWI-Database.
 * @param {*} value - Désignation de la base : nom de fichier, ou chemin absolu sous DATA_ROOT.
 * @returns {Promise<string>} Le nom du fichier, sans chemin. Rejetée comme openDatabase.
 */
export const connectDatabase = (value) => {
    let located
    try {
        located = locate(value)
    } catch (resolveErr) {
        return Promise.reject(failure(resolveErr))
    }
    return entryOf(located).opening.then(() => path.basename(located.file))
}

// Entrée de la connexion du fichier localisé : celle du registre, ou une neuve
const entryOf = ({ file, key }) => {
    // Le fichier de ce chemin a été remplacé : l'ancienne connexion lit un fichier qui n'a plus de
    // nom, où SQLite refuse une écriture en mode rollback journal, mais non en mode WAL. Elle quitte
    // le registre, une neuve s'ouvre sur le fichier présent.
    const previous = keysByPath.get(file)
    if (previous !== undefined && previous !== key && registry.has(previous)) {
        retire(registry.get(previous))
        registry.delete(previous)
    }
    keysByPath.set(file, key)
    let entry = registry.get(key)
    if (!entry) {
        const opened = { opening: openHandle(file), holders: 0, retired: false }
        opened.closed = new Promise((resolve) => { opened.markClosed = resolve })
        registry.set(key, opened)
        opened.opening.catch(() => {
            if (registry.get(key) === opened) {
                registry.delete(key)
            }
        })
        entry = opened
    }
    return entry
}

// Prend la connexion de la base désignée pour une requête : un détenteur de plus. La fonction
// `release` qu'elle rend en retire un ; la dernière requête à rendre une connexion retirée du
// registre la ferme. Rend aussi `file`, le chemin réel du fichier, et `key`, la clé de son inode.
// Lève l'erreur de la désignation.
const holdDatabase = (value) => {
    const located = locate(value)
    const entry = entryOf(located)
    entry.holders += 1
    const release = () => {
        entry.holders -= 1
        if (entry.retired && entry.holders === 0) {
            closeEntry(entry)
        }
    }
    return { opening: entry.opening, file: located.file, key: located.key, release }
}

/**
 * Middleware des routes de données : ouvre la base que nomme l'en-tête X-MWI-Database et la pose
 * en `req.db`, que la requête tient jusqu'à sa réponse, avec le chemin réel de son fichier en
 * `req.dbPath`, sur lequel withTransaction ouvre sa propre connexion, et la clé de son inode en
 * `req.dbKey`, celle du registre, qui désigne sa file de transactions. Le nom y arrive encodé par
 * encodeURIComponent, car un nom hors ASCII ne passe pas tel quel dans un en-tête HTTP ; il est
 * décodé ici. Répond lui-même : 400 sans en-tête ou pour un encodage mal formé, sinon le statut du
 * refus.
 * Contrainte pour toute route qui passe par ici : aucune instruction SQL après sa réponse. La
 * connexion se rend à la réponse ; celle d'un fichier remplacé se ferme alors, et une instruction
 * demandée ensuite échouerait sur SQLITE_MISUSE. Une instruction mise en file avant la réponse
 * s'exécute avant la fermeture.
 */
export const selectDatabase = (req, res, next) => {
    const header = req.get('X-MWI-Database')
    if (!header) {
        return res.status(400).json({ error: 'Aucune base désignée : en-tête X-MWI-Database absent' })
    }
    let name
    try {
        name = decodeURIComponent(header)
    } catch (decodeErr) {
        return res.status(400).json({ error: 'En-tête X-MWI-Database mal encodé' })
    }
    let held
    try {
        held = holdDatabase(name)
    } catch (resolveErr) {
        const err = failure(resolveErr)
        return res.status(err.status).json({ error: err.message })
    }
    // La requête rend la connexion quand sa route a répondu, et seulement alors : au premier appel
    // de res.end, une seule fois, même si l'envoi lève. Le départ du client ne rend rien : la route
    // tient req.db jusqu'à sa réponse, et une requête reçue s'exécute jusqu'au bout, que son client
    // reste ou parte ; sa réponse se perd s'il est parti. Le drapeau vaut pour un appel passé par
    // une référence prise avant le premier, celle d'un middleware qui enrobe res.end à son tour.
    const end = res.end
    let given = false
    res.end = function (...args) {
        res.end = end
        try {
            return end.apply(this, args)
        } finally {
            if (!given) {
                given = true
                held.release()
            }
        }
    }
    held.opening.then(
        (db) => {
            req.db = db
            req.dbPath = held.file
            req.dbKey = held.key
            next()
        },
        (err) => {
            res.status(err.status).json({ error: err.message })
        }
    ).catch(next)
}

// Clé d'un fichier, `${dev}:${ino}` comme dans le registre -> fin de la dernière transaction
// demandée sur ce fichier ; l'entrée disparaît quand plus aucune transaction n'y est en cours ni en
// attente
const transactionQueues = new Map()

/**
 * Exécute `work` dans une transaction, sur une connexion ouverte pour elle sur le fichier de la
 * base que la requête désigne (`req.dbPath`, posé par selectDatabase), et jamais sur la connexion
 * partagée `req.db` : une transaction ouverte sur celle-ci recevrait les écritures des autres
 * requêtes qui nomment la même base, et son annulation les emporterait.
 * Les transactions d'un même fichier passent une à une dans ce processus, dans l'ordre de leurs
 * demandes. Le fichier se reconnaît à son inode (`req.dbKey`, la clé du registre), et non à son
 * chemin : deux noms d'un même fichier, une autre casse sur un disque qui l'ignore ou un lien
 * physique, partagent une file. Celle qui attend son tour attend dans la boucle d'événements, et
 * non sur l'un des fils du pool de libuv (4 par défaut), où une transaction attend le verrou d'un
 * autre programme ; une transaction d'un autre fichier ne l'attend jamais. Sous un tel verrou,
 * chacune attend donc jusqu'au délai une fois son tour venu, et la n-ième en file répond au plus
 * tard après environ n fois ce délai. Une transaction en file quand son fichier est remplacé sous
 * son nom garde sa place dans la file de l'ancien fichier : son tour venu, elle s'ouvre sur le
 * fichier que le chemin désigne alors, le remplaçant, et peut y courir en même temps qu'une
 * transaction de la file de celui-ci ; la seconde à demander le verrou l'attend sur un fil du
 * pool, jusqu'au délai.
 * Avant toute transaction, la connexion reçoit les clés étrangères et le délai d'attente d'un
 * verrou (DB_BUSY_TIMEOUT_MS), puis relit les clés étrangères et refuse de servir si elles ne sont
 * pas actives. BEGIN IMMEDIATE prend le verrou d'écriture d'emblée : tenu par un autre écrivain, il
 * s'attend jusqu'au délai, puis la transaction échoue sur SQLITE_BUSY. Les instructions du travail
 * s'exécutent dans l'ordre où il les attend. COMMIT quand le travail est tenu ; ROLLBACK quand il
 * est rompu ou que le COMMIT échoue, puis l'erreur est relancée. La connexion se ferme dans tous
 * les cas, avant que la promesse rendue ne se règle.
 * Fichier remplacé sous son nom : l'inode du chemin, relevé avant l'ouverture, est relu deux fois
 * quand le travail a écrit ; s'il a changé, erreur de code SQLITE_READONLY_DBMOVED. La relecture
 * d'avant le COMMIT garantit que rien n'est validé dans un fichier qui a déjà perdu son nom :
 * ROLLBACK, aucun fichier changé. Celle d'après garantit que le client ne reçoit pas de succès
 * quand le fichier a perdu son nom avant la fin du COMMIT : l'écriture reste dans l'ancien
 * fichier, mais la promesse est rejetée. Cette fenêtre, de la première relecture à la fin du
 * COMMIT, qui attend un fil du pool, va de moins d'une milliseconde au repos à une centaine de
 * millisecondes quand des connexions de comptes (bcrypt) occupent le pool, et jusqu'à plus d'une
 * seconde quand il est saturé (mesuré : 0,7 ms au plus ; 72 à 122 ms ; 0,5 à 1,4 s).
 * Aucune relecture ne voit un fichier remplacé puis remis sous son nom entre deux relevés. En mode
 * WAL, ce que le COMMIT écrit dans le WAL du nom peut se lire ensuite comme des pages du
 * remplaçant : la seconde relecture n'en rend que l'échec. Un fichier disparu fait échouer la
 * transaction par son code, ENOENT ; le journal ne reçoit jamais le chemin.
 * Limites : un travail qui appelle withTransaction sur son propre fichier ne se règle jamais, la
 * transaction qu'il demande attendant la fin de la sienne. Seul `run` marque le travail comme
 * écrivain : une écriture faite par `get` ou `all` (INSERT … RETURNING) échapperait aux relectures
 * de l'inode ; `get` et `all` servent aux lectures.
 * @param {object} req - Une requête passée par selectDatabase.
 * @param {Function} work - Reçoit { run, get, all }, qui rendent des promesses : run(sql, params)
 * se résout en { lastID, changes }, get(sql, params) en la première ligne, all(sql, params) en
 * toutes les lignes. Rend une promesse.
 * @returns {Promise<*>} Ce que le travail a rendu, une fois validé. Rejetée, une fois la
 * transaction annulée ou après un COMMIT dans un fichier remplacé, par l'erreur du travail ou de la
 * base, dont le `code` reste lisible par l'appelant (SQLITE_BUSY : base verrouillée par un autre
 * processus).
 */
export const withTransaction = (req, work) => {
    const key = req.dbKey
    const result = (transactionQueues.get(key) || Promise.resolve()).then(() => runTransaction(req, work))
    // La suivante attend la fin de celle-ci, validée ou non
    const settled = result.then(() => {}, () => {})
    transactionQueues.set(key, settled)
    settled.then(() => {
        if (transactionQueues.get(key) === settled) {
            transactionQueues.delete(key)
        }
    })
    return result
}

// Clé de l'inode que porte le chemin. Une erreur de stat, celle d'un fichier disparu par exemple,
// ne garde que son code : son message nommerait le chemin, que le journal ne reçoit jamais.
const inodeOf = (file) => {
    let stats
    try {
        stats = fs.statSync(file)
    } catch (statErr) {
        throw Object.assign(new Error(`Fichier de la base illisible: ${statErr.code}`), { code: statErr.code })
    }
    return `${stats.dev}:${stats.ino}`
}

const moved = (when) => Object.assign(new Error(`SQLITE_READONLY_DBMOVED: base remplacée ${when}`), { code: 'SQLITE_READONLY_DBMOVED' })

// Une transaction de withTransaction, son tour venu
const runTransaction = async (req, work) => {
    // Relevé avant l'ouverture : un renommage placé entre les deux fait refuser à tort la
    // validation d'un travail qui a écrit, jamais valider dans un fichier qui n'a plus le nom
    const inode = inodeOf(req.dbPath)
    const db = await new Promise((resolve, reject) => {
        const opened = new sqlite.Database(req.dbPath, sqlite.OPEN_READWRITE, (openErr) => (openErr ? reject(openErr) : resolve(opened)))
    })
    const call = (method) => (sql, params = []) => new Promise((resolve, reject) => {
        db[method](sql, params, function (err, result) {
            if (err) {
                return reject(err)
            }
            resolve(method === 'run' ? { lastID: this.lastID, changes: this.changes } : result)
        })
    })
    const run = call('run')
    const all = call('all')
    // La première ligne de all, comme dans le harnais des tests : une instruction de db.get n'est
    // pas menée à son terme
    const get = async (sql, params) => (await all(sql, params))[0]
    let begun = false
    try {
        await query(db, 'PRAGMA foreign_keys = ON')
        const busyTimeout = positiveInteger('DB_BUSY_TIMEOUT_MS', process.env.DB_BUSY_TIMEOUT_MS, DEFAULT_BUSY_TIMEOUT_MS, MAX_BUSY_TIMEOUT_MS)
        await query(db, `PRAGMA busy_timeout = ${busyTimeout}`)
        const [foreignKeys] = await query(db, 'PRAGMA foreign_keys')
        if (!foreignKeys || foreignKeys.foreign_keys !== 1) {
            throw new Error('Clés étrangères inactives sur la connexion de la transaction')
        }
        await run('BEGIN IMMEDIATE')
        begun = true
        let wrote = false
        const result = await work({ run: (sql, params) => { wrote = true; return run(sql, params) }, get, all })
        // SQLite ne refuse l'écriture dans un fichier qui a perdu son nom qu'à la première écriture
        // d'une transaction, en mode rollback journal, et jamais en mode WAL
        if (wrote && inodeOf(req.dbPath) !== inode) {
            throw moved('pendant la transaction')
        }
        await run('COMMIT')
        // Transaction close : plus rien à annuler. Le COMMIT a attendu un fil du pool ; un
        // remplacement survenu avant sa fin a laissé l'écriture dans l'ancien fichier.
        begun = false
        if (wrote && inodeOf(req.dbPath) !== inode) {
            throw moved("avant la fin du COMMIT : l'écriture est restée dans l'ancien fichier")
        }
        return result
    } catch (err) {
        if (begun) {
            // Une annulation qui échoue s'écrit au journal sans masquer l'erreur qui l'a demandée ;
            // la fermeture de la connexion abandonne alors la transaction
            await run('ROLLBACK').catch((rollbackErr) => {
                console.error(`[Bases] Annulation impossible: ${rollbackErr.code || rollbackErr.message}`)
            })
        }
        throw err
    } finally {
        await new Promise((resolve) => db.close((closeErr) => {
            if (closeErr) {
                console.error(`[Bases] Fermeture impossible: ${closeErr.code || closeErr.message}`)
            }
            resolve()
        }))
    }
}

/**
 * Ferme toutes les connexions, celles du registre comme celles qui en ont été retirées et que des
 * requêtes tiennent encore ou dont la fermeture n'est pas finie, et vide le registre. Appelée à
 * l'arrêt du serveur (start.js), une fois le serveur HTTP fermé : celui-ci ne compte que ses
 * connexions, et une requête dont le client est parti peut tenir encore une base.
 * Une connexion que personne ne tient se ferme sur-le-champ ; une autre, quand sa dernière requête
 * a répondu, et jamais avant, quoi que dure cette requête. Chaque fermeture attend les instructions
 * déjà en file sur sa connexion, celles qu'une requête a laissées après sa réponse comprises.
 * closeAll ne borne donc rien : c'est l'appelant qui borne l'attente, et start.js arrête le
 * processus 8 secondes après avoir traité le signal, sans fermer les connexions encore tenues ni
 * attendre celles dont la fermeture n'est pas finie.
 * @returns {Promise<void>} Résolue une fois chaque connexion fermée.
 */
export const closeAll = () => {
    const entries = [...registry.values(), ...retired]
    registry.clear()
    keysByPath.clear()
    retired.clear()
    // Chaque entrée est retirée : celle que personne ne tient se ferme ici, une autre au rendu qui
    // la fait tomber à zéro détenteur
    entries.forEach(retire)
    return Promise.all(entries.map(entry => entry.closed)).then(() => {})
}

/**
 * Nombre de connexions, du registre ou retirées, qu'au moins une requête tient encore : celui que
 * start.js écrit au journal quand l'arrêt passe son échéance.
 * @returns {number} Le nombre de ces connexions.
 */
export const heldCount = () => [...registry.values(), ...retired].filter(entry => entry.holders > 0).length
