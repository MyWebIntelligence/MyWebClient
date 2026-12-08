// Fichier: server/src/app.js
// Description: Construit l'application Express du serveur backend, sans la mettre à l'écoute.
// Ce fichier configure les middlewares (en-têtes de sécurité, limite de débit du login, analyse du
// corps des requêtes), définit les routes API pour l'authentification, l'accès aux données et le
// transfert de bases (upload/download), et sert en production l'application client React
// construite.
// Il ne charge pas le fichier .env et n'ouvre aucun port : le point d'entrée start.js s'en charge,
// et les tests montent l'application exportée sur un port local.

import express from 'express'
import path from 'path' // Importer path
import { fileURLToPath } from 'url'; // Pour __dirname avec ES modules
import fs from 'fs' // Pour les opérations sur le système de fichiers
import crypto from 'crypto' // Pour les noms de fichiers temporaires
import { pipeline } from 'stream' // Pour relier deux flux et les fermer ensemble
import multer from 'multer' // Pour l'upload de fichiers
import sqlite from 'sqlite3' // Pour l'instantané des bases téléchargées
import DataQueries from './DataQueries.js' // Ajout de .js
import authRoutes, { verifyToken } from './authRoutes.js'
import { DATABASE_EXTENSIONS, dataRoot, positiveInteger, selectDatabase } from './databases.js'
import { createRateLimiter, securityHeaders } from './security.js'

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename); // Récupère le nom du répertoire courant

const app = express() // Crée une instance de l'application Express
app.disable('x-powered-by') // Aucune réponse ne nomme Express

// En-têtes de sécurité, en premier : toute réponse les porte, refus et erreurs compris
app.use(securityHeaders)

// Limite de débit du login, par adresse, lue une fois à la création de l'application. Montée avant
// l'analyse du corps et avant les routes d'authentification : une tentative refusée par la limite
// n'atteint ni bcrypt ni admin.db, où elle n'écrit rien. Elle passe par un routeur monté sous
// /api/auth comme authRoutes : tout chemin que reçoit la route de login, /api/auth//login compris,
// la traverse.
const loginLimit = express.Router()
loginLimit.use('/login', createRateLimiter({
    max: positiveInteger('AUTH_RATE_LIMIT_MAX', process.env.AUTH_RATE_LIMIT_MAX, 10),
    windowMs: positiveInteger('AUTH_RATE_LIMIT_WINDOW_MS', process.env.AUTH_RATE_LIMIT_WINDOW_MS, 60000)
}))
app.use('/api/auth', loginLimit)

// Middlewares de base pour l'analyse du corps des requêtes
app.use(express.json()) // Pour analyser les corps de requête JSON
app.use(express.urlencoded({ extended: true })) // Pour analyser les corps de requête URL-encoded

// Montage des routes d'authentification sous le préfixe /api/auth
app.use('/api/auth', authRoutes)

// Middleware pour servir les fichiers statiques de l'application client React, en production
// seulement : le dossier `build` du client, que produit le build de l'interface. Hors production,
// le serveur de développement de Vite sert l'interface et relaie /api vers ce serveur.
const production = process.env.NODE_ENV === 'production'
const clientPath = path.join(__dirname, '..', '..', 'client', 'build')

if (production) app.use(express.static(clientPath));

// Définition des routes API pour les données principales, déléguées à DataQueries.js
// Chaque route loggue l'action et appelle la fonction correspondante dans DataQueries.

const dataRouter = express.Router();

// Garde d'authentification de tout le routeur, monté sous /api après les routes
// d'authentification : les 19 routes de données, /api/connect, les routes de transfert (qui ont
// aussi leur garde) et tout chemin inconnu sous /api exigent un jeton. Le statique et les pages
// hors /api restent publics.
// Chaque route de données passe ensuite par selectDatabase, posé route par route : la base
// qu'elle lit ou écrit est celle que nomme l'en-tête X-MWI-Database de la requête. Un chemin sans
// route garde ainsi le 404 du repli.
dataRouter.use(requireAuth)

// Route pour récupérer la liste des "lands"
dataRouter.get('/lands', selectDatabase, (req, res) => {
    console.log(`Getting lands`)
    DataQueries.getLands(req, res)
})

// Route pour récupérer les détails d'un "land" spécifique
dataRouter.get('/land', selectDatabase, (req, res) => {
    console.log(`Getting land #${req.query.id}`)
    DataQueries.getLand(req, res)
})

// Route pour récupérer les expressions d'un "land" (avec filtres, tri, pagination)
dataRouter.get('/expressions', selectDatabase, (req, res) => {
    console.log(`Getting expressions for land #${req.query.landId}`)
    DataQueries.getExpressions(req, res)
})

// Route pour récupérer les détails d'un domaine
dataRouter.get('/domain', selectDatabase, (req, res) => {
    console.log(`Getting domain #${req.query.id}`)
    DataQueries.getDomain(req, res)
})

// Route pour récupérer les détails d'une expression
dataRouter.get('/expression', selectDatabase, (req, res) => {
    console.log(`Getting expression #${req.query.id}`)
    DataQueries.getExpression(req, res)
})

// Route pour supprimer une ou plusieurs expressions, réservée au rôle admin. En POST, identifiants
// dans le corps : une URL lue en base ne peut plus déclencher une suppression.
dataRouter.post('/deleteExpression', requireRole('admin'), selectDatabase, (req, res) => {
    console.log(`Deleting expression #${req.body.id}`)
    DataQueries.deleteExpression(req, res)
})

// Route pour obtenir l'expression précédente
dataRouter.get('/prev', selectDatabase, (req, res) => {
    console.log(`Getting prev expression #${req.query.id}`)
    DataQueries.getPrevExpression(req, res)
})

// Route pour obtenir l'expression suivante
dataRouter.get('/next', selectDatabase, (req, res) => {
    console.log(`Getting next expression #${req.query.id}`)
    DataQueries.getNextExpression(req, res)
})

// Route pour obtenir le contenu "lisible" (Markdown) d'une expression
dataRouter.get('/readable', selectDatabase, (req, res) => {
    console.log(`Getting readable for expression #${req.query.id}`)
    DataQueries.getReadable(req, res)
})

// Route pour sauvegarder le contenu "lisible" (Markdown) d'une expression
dataRouter.post('/readable', selectDatabase, (req, res) => {
    console.log(`Setting readable for expression #${req.body.id}`)
    DataQueries.saveReadable(req, res)
})

// Route pour récupérer les tags d'un "land"
dataRouter.get('/tags', selectDatabase, (req, res) => {
    console.log(`Getting tags for land #${req.query.landId}`)
    DataQueries.getTags(req, res)
})

// Route pour sauvegarder/mettre à jour la structure des tags d'un "land"
dataRouter.post('/tags', selectDatabase, (req, res) => {
    console.log(`Setting tags`)
    DataQueries.setTags(req, res)
})

// Route pour mettre à jour un tag spécifique
dataRouter.post('/updateTag', selectDatabase, (req, res) => {
    console.log(`Updating tag`)
    DataQueries.updateTag(req, res)
})

// Route pour supprimer un tag, ses sous-tags et leurs contenus tagués, par identifiant dans le
// corps ; ouverte au rôle user, comme l'écriture de l'arbre
dataRouter.post('/deleteTag', selectDatabase, (req, res) => {
    console.log(`Deleting tag #${req.body.id}`)
    DataQueries.deleteTag(req, res)
})

// Route pour récupérer le contenu taggué (pour un land ou une expression, avec filtre optionnel)
dataRouter.get('/taggedContent', selectDatabase, (req, res) => {
    console.log(`Getting tagged content for #${req.query.landId || req.query.expressionId}`)
    DataQueries.getTaggedContent(req, res)
})

// Route pour supprimer une instance de contenu taggué, en POST, identifiant dans le corps
dataRouter.post('/deleteTaggedContent', selectDatabase, (req, res) => {
    console.log(`Deleting tagged content #${req.body.id}`)
    DataQueries.deleteTaggedContent(req, res)
})

// Route pour créer une nouvelle instance de contenu taggué
dataRouter.post('/tagContent', selectDatabase, (req, res) => {
    console.log(`Saving tagged content`)
    DataQueries.setTaggedContent(req, res)
})

// Route pour mettre à jour une instance de contenu taggué
dataRouter.post('/updateTagContent', selectDatabase, (req, res) => {
    console.log(`Editing tagged content`)
    DataQueries.updateTagContent(req, res)
})

// Route pour supprimer un média associé à une expression
dataRouter.post('/deleteMedia', selectDatabase, (req, res) => {
    console.log(`Deleting media ${req.url}`)
    DataQueries.deleteMedia(req, res)
})


// Monter les routes de données
app.use('/api', dataRouter);

// Route pour établir la connexion à une base du moteur, désignée dans le corps et située sous
// DATA_ROOT. En POST : une URL lue en base ne peut plus déclencher une connexion. Sa propre garde
// ne dépend pas de l'ordre de montage du routeur de données.
app.post('/api/connect', requireAuth, (req, res) => {
    console.log(`Connecting to ${req.body.db}`)
    DataQueries.connect(req, res) // La fonction connect dans DataQueries se chargera de répondre
})

// ============================================
// Routes Upload/Download de bases de données
// ============================================

// Lu une fois, à l'import : le transfert reste sur le dossier de son démarrage
const DATA_ROOT = dataRoot()
const DEFAULT_MAX_SIZE_MB = 1100
const DEFAULT_IDLE_TIMEOUT_S = 120
// Plus long délai qu'une minuterie de Node accepte, 2147483647 ms, en secondes entières : au-delà,
// Node le ramène à cette valeur et émet un avertissement à chaque téléchargement
const MAX_IDLE_TIMEOUT_S = 2147483

// Les réglages numériques suivent la règle commune de positiveInteger (databases.js).
// Lue par parseInt, une valeur non numérique donnait NaN : le fichier envoyé était rangé vide.

// Taille maximale d'un envoi, en octets, lue à chaque envoi
const maxUploadBytes = () =>
    positiveInteger('MAX_UPLOAD_SIZE_MB', process.env.MAX_UPLOAD_SIZE_MB, DEFAULT_MAX_SIZE_MB) * 1024 * 1024

// Délai d'inactivité d'un téléchargement, en millisecondes, lu à chaque téléchargement
const downloadIdleMs = () =>
    positiveInteger('DOWNLOAD_IDLE_TIMEOUT_S', process.env.DOWNLOAD_IDLE_TIMEOUT_S, DEFAULT_IDLE_TIMEOUT_S, MAX_IDLE_TIMEOUT_S) * 1000

// Erreur dont le statut et le message partent tels quels vers le client :
// le message ne porte donc ni pile ni chemin.
class ApiError extends Error {
    constructor(status, message, options) {
        super(message, options)
        this.status = status
    }
}

// Nom du fichier envoyé, relu en UTF-8. multer 2.0.2 ne transmet pas `defParamCharset` à busboy,
// qui lit alors en latin-1 le nom qu'un navigateur envoie en UTF-8 : « été.db » arrive « Ã©tÃ©.db ».
// Un nom déjà bien décodé n'est pas touché : il porte un caractère hors latin-1, ou ses octets
// ne forment pas de l'UTF-8.
const uploadName = (name) => {
    if (/[^\x00-\xff]/.test(name)) return name
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(name, 'latin1'))
    } catch (decodeErr) {
        return name
    }
}

// Filtre de l'envoi : le nom est contrôlé avant tout appel au système de fichiers.
// Sont refusés un caractère de contrôle ou de formatage (classes Unicode Cc et Cf : octet nul,
// saut de ligne, U+0085, espace sans chasse, inversion du sens d'écriture), un séparateur de
// ligne ou de paragraphe (Zl, Zp), un guillemet double, un point en tête, un nom de plus de
// 200 octets en UTF-8 et un nom qui n'a que des espaces avant son extension.
// Le refus d'un séparateur de chemin n'est qu'une défense : le formulaire ne transmet que la fin
// d'un nom qui porte un chemin, busboy retirant tout ce qui précède le dernier séparateur.
const uploadFilter = (req, file, cb) => {
    const name = uploadName(file.originalname)
    if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}/\\"]/u.test(name) || name.startsWith('.') || Buffer.byteLength(name, 'utf8') > 200
        || path.parse(name).name.trim() === '') {
        return cb(new ApiError(400, 'Nom de fichier invalide'))
    }
    // La liste de la connexion : une base envoyée se connecte ensuite
    if (!DATABASE_EXTENSIONS.includes(path.extname(name).toLowerCase())) {
        return cb(new ApiError(400, 'Seuls les fichiers .db et .sqlite sont autorisés'))
    }
    file.originalname = name
    cb(null, true)
}

const SNAPSHOT_DIR = '.snapshots'
const LEFTOVER_AGE_MS = 60 * 60 * 1000

// Chemins des entrées d'un dossier dont le nom passe le filtre ; aucun si le dossier manque
const entriesOf = (directory, keep) => {
    try {
        return fs.readdirSync(directory).filter(keep).map((name) => path.join(directory, name))
    } catch (listErr) {
        if (listErr.code === 'ENOENT') {
            return []
        }
        throw listErr
    }
}

// Noms que le serveur donne à ses fichiers de passage : un envoi en cours, à la racine de
// DATA_ROOT ; un instantané et ce que SQLite pose à côté de lui, dans le dossier des instantanés
const PARTIAL_NAME = /^\.upload-[0-9a-f]+\.part$/
const SNAPSHOT_NAME = /^[0-9a-f]+\.db(-journal|-wal|-shm)?$/

// Retire d'un dossier les fichiers qui portent un de ces noms et dont la dernière écriture est
// antérieure à la limite : des fichiers ordinaires seulement, un à un, jamais un dossier ni ce
// qu'il contient. L'âge se lit sans suivre un lien ; un fichier disparu entre-temps n'est pas une
// erreur.
const removeOld = (directory, names, limit) => {
    for (const file of entriesOf(directory, (name) => names.test(name))) {
        const stats = fs.lstatSync(file, { throwIfNoEntry: false })
        if (stats && stats.isFile() && stats.mtimeMs < limit) {
            fs.rmSync(file, { force: true })
        }
    }
}

// Ménage fait à chaque transfert, avant toute écriture. Un arrêt du serveur pendant un transfert
// laisse un envoi partiel ou un instantané que plus rien ne retire : ils partent ici, une heure
// après leur dernière écriture, ce qui épargne les transferts en cours. Le ménage ne touche qu'aux
// fichiers du serveur. Le dossier des instantanés n'est balayé que s'il est un vrai dossier : à
// travers un lien, ce sont les fichiers d'un autre dossier qui partiraient ; son absence n'est pas
// une erreur. Un échec s'écrit dans le journal et n'empêche pas le transfert.
const sweepLeftovers = () => {
    try {
        const limit = Date.now() - LEFTOVER_AGE_MS
        removeOld(DATA_ROOT, PARTIAL_NAME, limit)
        const snapshots = path.join(DATA_ROOT, SNAPSHOT_DIR)
        const stats = fs.lstatSync(snapshots, { throwIfNoEntry: false })
        if (stats && !stats.isDirectory()) {
            console.error(`[Transfert] Ménage des restes impossible: ${SNAPSHOT_DIR} n'est pas un dossier`)
        } else if (stats) {
            removeOld(snapshots, SNAPSHOT_NAME, limit)
        }
    } catch (sweepErr) {
        console.error(`[Transfert] Ménage des restes impossible: ${sweepErr.code || sweepErr.message}`)
    }
}

// Stockage multer : le fichier reçu s'écrit sous un nom temporaire dans DATA_ROOT, créé au besoin.
// Il ne prend son nom définitif qu'une fois le formulaire lu en entier (placeUpload). Le stockage
// disque de multer ne convient pas : quand le client coupe, il ne ferme ni ne supprime le fichier.
const partialStorage = {
    _handleFile(req, file, cb) {
        sweepLeftovers()
        try {
            fs.mkdirSync(DATA_ROOT, { recursive: true })
        } catch (dirErr) {
            return cb(new ApiError(500, 'Dossier de données indisponible', { cause: dirErr }))
        }
        const partial = path.join(DATA_ROOT, `.upload-${crypto.randomBytes(12).toString('hex')}.part`)
        const out = fs.createWriteStream(partial, { flags: 'wx' })
        // Une requête fermée avant d'avoir été lue en entier : le client a coupé
        const onClose = () => {
            if (!req.complete) out.destroy()
        }
        req.once('close', onClose)
        pipeline(file.stream, out, (err) => {
            req.off('close', onClose)
            if (!err) {
                return cb(null, { path: partial, size: out.bytesWritten })
            }
            // Le flux d'écriture est fermé à ce stade : le partiel peut être supprimé
            fs.rm(partial, { force: true }, () => cb(err))
        })
    },
    // Appelé par multer quand le formulaire échoue après l'écriture : taille dépassée, par exemple
    _removeFile(req, file, cb) {
        fs.rm(file.path, { force: true }, cb)
    }
}

// Donne au fichier reçu son nom définitif, sans jamais écraser un fichier présent. Le nom est
// d'abord réservé par une création exclusive, que deux envois simultanés ne peuvent pas réussir
// tous les deux ; le partiel prend ensuite la place de ce fichier vide. Un nom déjà pris reçoit
// un suffixe d'horodatage.
const placeUpload = (partial, name) => {
    const ext = path.extname(name)
    const base = path.basename(name, ext)
    for (let candidate = name; ; candidate = `${base}_${Date.now()}${ext}`) {
        const target = path.join(DATA_ROOT, candidate)
        try {
            fs.closeSync(fs.openSync(target, 'wx'))
        } catch (reserveErr) {
            if (reserveErr.code === 'EEXIST') continue
            throw reserveErr
        }
        try {
            fs.renameSync(partial, target)
        } catch (renameErr) {
            fs.rmSync(target, { force: true })
            throw renameErr
        }
        return candidate
    }
}

// Garde d'authentification : le jeton est vérifié par verifyToken (authRoutes.js), seul point de
// vérification. Déclaration de fonction, hissée : les routes définies plus haut s'en servent.
function requireAuth(req, res, next) {
    const authHeader = req.headers.authorization
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
        return res.status(401).json({ error: "Non authentifié" })
    }
    const token = authHeader.split(" ")[1]
    try {
        const decoded = verifyToken(token)
        req.user = decoded
        next()
    } catch (e) {
        return res.status(401).json({ error: "Token invalide ou expiré" })
    }
}

// Garde de rôle, posée après requireAuth : le rôle est le claim `role` du jeton, sept jours durant.
// Déclaration de fonction, hissée elle aussi.
function requireRole(role) {
    return (req, res, next) => {
        if (req.user && req.user.role === role) {
            return next()
        }
        return res.status(403).json({ error: `Accès réservé au rôle ${role}` })
    }
}

// Lecture du formulaire d'envoi, multer étant configuré à chaque envoi pour la limite de taille.
// busboy signale un formulaire mal formé ou tronqué par une erreur sans code, que rien d'autre ne
// distingue d'une panne : elle devient ici une erreur de forme.
// busboy refuse un fichier dès qu'il atteint sa limite : elle vaut ici un octet de plus que la
// taille maximale, pour qu'un fichier de cette taille exactement soit accepté.
const receiveUpload = (req, res, next) => {
    const upload = multer({
        storage: partialStorage,
        fileFilter: uploadFilter,
        limits: { fileSize: maxUploadBytes() + 1 }
    })
    upload.single('dbFile')(req, res, (err) => {
        if (err && err.code === undefined && !(err instanceof ApiError)) {
            return next(new ApiError(400, 'Formulaire invalide', { cause: err }))
        }
        next(err)
    })
}

// Route UPLOAD, réservée au rôle admin. Le rôle se contrôle avant la lecture du formulaire :
// aucun fichier ne s'écrit avant le refus.
app.post('/api/db/upload', requireAuth, requireRole('admin'), receiveUpload, (req, res, next) => {
    if (!req.file) {
        return res.status(400).json({ error: 'Aucun fichier fourni' })
    }

    let filename
    try {
        filename = placeUpload(req.file.path, req.file.originalname)
    } catch (placeErr) {
        fs.rmSync(req.file.path, { force: true })
        return next(placeErr)
    }
    const filePath = path.join(DATA_ROOT, filename)

    console.log(`[Upload] ${req.user.username} → ${filename}`)

    res.json({
        success: true,
        path: filePath,
        filename,
        size: req.file.size
    })
})

// En-tête Content-Disposition selon la RFC 6266 : un nom de repli en ASCII, où une lettre perd ses
// accents (« été » devient « ete ») et où tout autre caractère hors [A-Za-z0-9._-] devient « _ »,
// puis le nom exact en UTF-8, encodé selon la RFC 5987. Le nom brut n'entre jamais dans l'en-tête :
// un guillemet y fermerait la valeur, un saut de ligne ou un caractère hors latin-1 feraient
// échouer la réponse.
const contentDisposition = (name) => {
    const fallback = name.normalize('NFD').replace(/\p{M}/gu, '').replace(/[^A-Za-z0-9._-]/gu, '_')
    const encoded = encodeURIComponent(name)
        .replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
    return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`
}

const SQLITE_HEADER = Buffer.from('SQLite format 3\0')
const NOT_A_DATABASE = "Le fichier n'est pas une base SQLite lisible"
const NO_SPACE = 'Espace disque insuffisant pour préparer le téléchargement'

// Ce que le téléchargement ne sert jamais : le dossier des instantanés et les envois en cours.
// Les noms se comparent en minuscules : un volume insensible à la casse ouvre « .SNAPSHOTS »
// comme « .snapshots », et la réponse ne doit pas dépendre du volume. Ils passent d'abord par la
// normalisation de compatibilité d'Unicode : un tel volume ouvre aussi « .ſnapshots », dont le
// s long (U+017F) est déjà une minuscule.
const folded = (name) => name.normalize('NFKC').toLowerCase()
const isReserved = (root, target) =>
    folded(path.relative(root, target).split(path.sep)[0]) === SNAPSHOT_DIR
    || /^\.upload-.*\.part$/.test(folded(path.basename(target)))

// Une base SQLite commence par un en-tête de 16 octets. Le contrôle se fait ici parce que SQLite
// prend un fichier vide pour une base vide, dont il ferait un instantané.
const hasSqliteHeader = async (file) => {
    const handle = await fs.promises.open(file, 'r')
    try {
        const { bytesRead, buffer } = await handle.read(Buffer.alloc(SQLITE_HEADER.length), 0, SQLITE_HEADER.length, 0)
        return bytesRead === SQLITE_HEADER.length && buffer.equals(SQLITE_HEADER)
    } finally {
        await handle.close()
    }
}

// Taille d'un fichier en octets, zéro s'il n'existe pas
const sizeOf = async (file) => {
    try {
        return (await fs.promises.stat(file)).size
    } catch (statErr) {
        if (statErr.code === 'ENOENT') {
            return 0
        }
        throw statErr
    }
}

// Erreur d'un dossier des instantanés qui ne se crée pas ou ne s'écrit pas
const unwritable = (cause) => new ApiError(503, 'Instantané impossible : le dossier de données doit être inscriptible', { cause })

// Copie d'une base page à page, par l'API de sauvegarde de SQLite, depuis une connexion en lecture
// seule. La copie ne parcourt aucune table : sa durée et sa taille sont celles du fichier, quoi
// que ses pages contiennent. La sauvegarde est terminée et la connexion fermée que la copie
// réussisse ou non : une base occupée, par exemple, fait échouer step() et laisse tout ouvert.
const backupInto = (source, target) => new Promise((resolve, reject) => {
    const db = new sqlite.Database(source, sqlite.OPEN_READONLY, (openErr) => {
        if (openErr) {
            return reject(openErr)
        }
        const backup = db.backup(target, (initErr) => {
            if (initErr) {
                // À cette étape, seule l'ouverture de la cible peut manquer. Le module sqlite3 a déjà
                // terminé la sauvegarde : finish() ne rappellerait jamais, il reste la connexion.
                return db.close(() => reject(initErr.code === 'SQLITE_CANTOPEN' ? unwritable(initErr) : initErr))
            }
            backup.step(-1, (stepErr) => {
                backup.finish((finishErr) => db.close((closeErr) => {
                    const err = stepErr || finishErr || closeErr
                    return err ? reject(err) : resolve()
                }))
            })
        })
    })
})

// Instantanés en cours d'écriture, chacun avec la taille qu'il aura. Le contrôle de l'espace compte
// ce qu'il leur reste à écrire : deux téléchargements demandés ensemble liraient sinon le même
// espace libre, et le second remplirait le volume. Ce qu'une copie a déjà écrit, l'espace libre
// que le système annonce l'a déjà retranché : le compter encore refuserait un téléchargement qui
// tient.
const pendingCopies = new Map()

const stillToWrite = () => {
    let total = 0
    for (const [file, bytes] of pendingCopies) {
        // Un fichier que la copie n'a pas encore créé compte en entier
        const written = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0
        total += Math.max(0, bytes - written)
    }
    return total
}

// Ouvre en lecture un instantané cohérent de la base, écrit sous DATA_ROOT/.snapshots. La lecture
// du seul fichier principal manquait les écritures validées qui attendent dans le fichier -wal :
// la copie de pages les porte, sans modifier la source. Le fichier de l'instantané est retiré de
// son dossier dès qu'il est ouvert, ou dès que sa fabrication échoue (une base occupée laisse une
// cible vide) : son espace se libère à la fermeture du descripteur, que l'envoi aille au bout,
// échoue ou soit coupé.
const openSnapshot = async (source) => {
    const directory = path.join(DATA_ROOT, SNAPSHOT_DIR)
    const snapshot = path.join(directory, `${crypto.randomBytes(12).toString('hex')}.db`)
    sweepLeftovers()
    // Rien ne s'écrit si la place manque : la copie pèse la base et son fichier -wal, et les copies
    // en cours d'écriture prendront encore la leur. Rien n'attend entre la comparaison et la
    // réservation : aucun autre téléchargement ne passe entre les deux.
    const { bavail, bsize } = await fs.promises.statfs(DATA_ROOT)
    const bytes = await sizeOf(source) + await sizeOf(`${source}-wal`)
    if (bavail * bsize < bytes + stillToWrite()) {
        throw new ApiError(507, NO_SPACE)
    }
    pendingCopies.set(snapshot, bytes)
    // La réservation tombe dès que la copie est écrite, ou qu'elle échoue : l'espace libre que le
    // système annonce en tient compte à partir de là
    const release = () => { pendingCopies.delete(snapshot) }
    try {
        await fs.promises.mkdir(directory, { recursive: true })
    } catch (dirErr) {
        release()
        throw dirErr.code === 'ENOSPC' ? dirErr : unwritable(dirErr)
    }
    let handle
    try {
        await backupInto(source, snapshot).finally(release)
        handle = await fs.promises.open(snapshot, 'r')
    } finally {
        try {
            await fs.promises.rm(snapshot, { force: true })
        } catch (removeErr) {
            // L'instantané ne servira pas : ouvert, il est fermé avant que l'erreur ne remonte
            if (handle) {
                await handle.close()
            }
            throw removeErr
        }
    }
    return handle
}

// Ce que répond un instantané qui n'a pas pu se faire : statut, message et, quand un nouvel essai
// a un sens, le délai à attendre en secondes
const snapshotFailure = (err) => {
    if (err instanceof ApiError) {
        return [err.status, err.message]
    }
    switch (err.code) {
        case 'SQLITE_NOTADB':
        case 'SQLITE_CORRUPT':
            // L'en-tête est celui d'une base, mais SQLite n'a pas pu lire la suite
            return [422, NOT_A_DATABASE]
        case 'SQLITE_BUSY':
        case 'SQLITE_LOCKED':
            return [503, 'Base occupée, réessayer dans un instant', 5]
        case 'ENOSPC':
        case 'SQLITE_FULL':
            return [507, NO_SPACE]
        default:
            console.error(`[Download] Lecture impossible: ${err.code || err.message}`)
            return [500, 'Lecture du fichier impossible']
    }
}

// Envoie au client un instantané du fichier, déjà contrôlé par la route. `closed` se résout quand
// la réponse est fermée ou que le client est parti ; une requête HEAD n'en a pas besoin.
const sendSnapshot = async (req, res, source, filename, closed) => {
    // L'en-tête se calcule avant l'instantané : rien ne doit pouvoir échouer une fois celui-ci ouvert
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const disposition = contentDisposition(`${path.parse(filename).name}_${timestamp}.db`)
    const idleMs = downloadIdleMs()
    let snapshot
    try {
        if (!(await hasSqliteHeader(source))) {
            return res.status(422).json({ error: NOT_A_DATABASE })
        }
        if (req.method !== 'HEAD') {
            snapshot = await openSnapshot(source)
        }
    } catch (readErr) {
        const [status, error, retryAfter] = snapshotFailure(readErr)
        if (retryAfter) {
            res.setHeader('Retry-After', String(retryAfter))
        }
        return res.status(status).json({ error })
    }

    // Tant que pipeline n'a pas pris l'instantané en charge, rien d'autre ne le fermerait : une
    // erreur levée d'ici là le ferme avant d'être relancée. Un descripteur oublié ne se ferme qu'au
    // passage du ramasse-miettes, ce que Node 26 tient pour une erreur qui arrête le processus.
    try {
        // Le client a pu couper pendant la fabrication de l'instantané : pipeline ne fermerait pas
        // toujours le flux d'une réponse déjà fermée (constaté sous Node 26)
        if (res.destroyed) {
            return snapshot && snapshot.close()
        }

        res.setHeader('Content-Type', 'application/octet-stream')
        res.setHeader('Content-Disposition', disposition)
        // Une requête HEAD s'arrête ici : les contrôles et les en-têtes de GET, sans instantané
        if (!snapshot) {
            return res.end()
        }

        console.log(`[Download] ${req.user.username} → ${filename}`)

        // Un client qui ne lit plus garderait son instantané et sa place : passé le délai
        // d'inactivité, sa réponse est détruite. Le délai se pose sur le socket, qu'une connexion
        // gardée ouverte réutilise : il reprend sa valeur d'avant dès que la réponse est finie,
        // avant que Node n'y règle le délai d'une connexion en attente, et aucun écouteur ne
        // s'ajoute au socket.
        const { socket } = req
        const previousTimeout = socket.timeout || 0
        res.setTimeout(idleMs, () => res.destroy())
        res.prependOnceListener('finish', () => socket.setTimeout(previousTimeout))
        // pipeline ferme le flux de lecture, et avec lui l'instantané, quand l'envoi se termine,
        // quand il échoue, quand le client coupe et quand la réponse est détruite. Une réponse qui
        // attend encore son socket ne se ferme pas quand on la détruit : la lecture est alors
        // fermée ici, quand la route sait le client parti.
        const file = snapshot.createReadStream()
        closed.then(() => file.destroy())
        pipeline(file, res, (streamErr) => {
            if (streamErr) {
                console.error(`[Download] Envoi interrompu: ${streamErr.code || streamErr.message}`)
            }
        })
    } catch (sendErr) {
        if (snapshot) {
            await snapshot.close()
        }
        throw sendErr
    }
}

// Téléchargements servis à la fois, de la préparation de l'instantané à la fermeture de la
// réponse : chacun écrit une copie de sa base sous DATA_ROOT et occupe un fil de travail
const MAX_DOWNLOADS = 2
let downloads = 0

// Route DOWNLOAD, réservée au rôle admin ; Express la sert aussi pour HEAD
app.get('/api/db/download', requireAuth, requireRole('admin'), (req, res, next) => {
    const requestedPath = req.query.path

    // `?path=a&path=b` donne un tableau et `?path[a]=b` un objet : seule une chaîne est un chemin
    if (!requestedPath || typeof requestedPath !== 'string') {
        return res.status(400).json({ error: 'Aucun chemin spécifié' })
    }

    // Sécurité : le chemin doit désigner un fichier situé sous DATA_ROOT.
    // Un préfixe commun ne suffit pas : "/data-autre" commence par "/data" sans être dessous.
    const isUnder = (root, target) => {
        const relative = path.relative(root, target)
        return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
    }
    const normalizedPath = path.resolve(path.normalize(requestedPath))
    const allowedRoot = path.resolve(DATA_ROOT)

    if (!isUnder(allowedRoot, normalizedPath)) {
        console.error(`[Download] Tentative d'accès hors DATA_ROOT: ${requestedPath}`)
        return res.status(403).json({ error: 'Accès interdit' })
    }

    if (isReserved(allowedRoot, normalizedPath)) {
        return res.status(403).json({ error: 'Accès interdit' })
    }

    // Un lien symbolique placé sous DATA_ROOT peut viser un fichier situé ailleurs
    let realPath
    let stats
    try {
        realPath = fs.realpathSync(normalizedPath)
        stats = fs.statSync(realPath)
    } catch (statErr) {
        return res.status(404).json({ error: 'Fichier introuvable' })
    }

    const realRoot = fs.realpathSync(allowedRoot)
    if (!isUnder(realRoot, realPath)) {
        console.error(`[Download] Lien sortant de DATA_ROOT: ${requestedPath}`)
        return res.status(403).json({ error: 'Accès interdit' })
    }

    // Un lien, ou une autre casse du nom, peut aussi mener à un fichier réservé
    if (isReserved(realRoot, realPath)) {
        return res.status(403).json({ error: 'Accès interdit' })
    }

    // Un répertoire existe mais ne se lit pas comme un fichier : sans ce contrôle, sa lecture
    // échouerait sur EISDIR.
    if (!stats.isFile()) {
        return res.status(404).json({ error: 'Fichier introuvable' })
    }

    const filename = path.basename(normalizedPath)
    // Une requête HEAD ne demande pas d'instantané : elle ne prend pas de place
    if (req.method === 'HEAD') {
        return sendSnapshot(req, res, realPath, filename).catch(next)
    }

    // En production, la route n'arrive ici qu'après la recherche d'un fichier statique : le client
    // a pu partir entre-temps, et la fermeture de sa connexion, qui rend la place, ne viendrait plus
    const { socket } = req
    if (socket.destroyed) {
        return
    }
    if (downloads >= MAX_DOWNLOADS) {
        res.setHeader('Retry-After', '30')
        return res.status(503).json({ error: 'Trop de téléchargements en cours, réessayer dans un instant' })
    }
    // La place se rend une fois : quand la réponse est fermée, qu'elle ait abouti, échoué ou été
    // coupée, et que la préparation de l'instantané a rendu la main. Un client parti pendant la
    // copie ne libère donc pas sa place avant la fin de celle-ci.
    // La réponse ne suffit pas à le savoir. Sous Node 20, celle d'une requête écrite à la suite
    // d'une autre sur la même connexion attend son socket tant que la première n'est pas servie :
    // si le client part, elle n'émet jamais « close ». La place se rend donc aussi quand la
    // connexion de la requête se ferme, et la réponse y est détruite, ce que la préparation de
    // l'instantané constate. L'écoute porte sur la connexion et non sur la requête, déjà fermée
    // quand un corps l'accompagnait et qu'il a été lu ; elle est retirée avec la réponse, pour
    // qu'une connexion gardée ouverte n'en accumule pas.
    downloads += 1
    const closed = new Promise((resolve) => {
        const gone = () => {
            res.destroy()
            resolve()
        }
        socket.once('close', gone)
        res.once('close', () => {
            socket.off('close', gone)
            resolve()
        })
    })
    sendSnapshot(req, res, realPath, filename, closed)
        .catch(next)
        .then(() => closed)
        .then(() => { downloads -= 1 })
})

// ============================================

// Gestion des routes client React : pour toutes les autres requêtes GET non-API, renvoyer index.html
// Cela permet à React Router de gérer la navigation côté client. En production seulement, comme
// le statique : celui de client/build ; sans build, la page répond 404, jamais par le gabarit
// client/index.html, que seul un build complète. Hors production, aucune page : 404.
if (production) app.get('*', (req, res, next) => {
    // Le préfixe d'API, dans toute casse : Express route /API/lands comme /api/lands
    if (/^\/api(\/|$)/i.test(req.path)) {
        return next()
    }
    res.sendFile(path.join(clientPath, 'index.html'), (sendErr) => {
        if (!sendErr) return
        if (sendErr.status === 404 && !res.headersSent) {
            return res.status(404).json({ error: 'Interface non construite' })
        }
        next(sendErr)
    });
});

// Tout chemin inconnu sous /api, quelle que soit la méthode : 404 en JSON. Sans jeton, la garde du
// routeur de données a déjà répondu 401.
app.use('/api', (req, res) => {
    res.status(404).json({ error: "Route d'API inconnue" })
})

// Middleware d'erreur, placé après toutes les routes et après le repli : une erreur que personne
// n'a rattrapée répond en JSON, sans pile ni chemin. Le journal reçoit la pile de l'erreur, jamais
// l'objet lui-même. Pour un corps de requête illisible, il ne reçoit que le type et le statut :
// body-parser joint le corps brut à son erreur, et le message de JSON.parse en cite un extrait,
// le mot de passe d'un login mal formé par exemple.
app.use((err, req, res, next) => {
    if (err.type !== undefined || err.body !== undefined) {
        console.error(`[Erreur] Corps de requête refusé: ${err.type} (${err.status})`)
    } else {
        console.error(err.stack)
    }
    if (res.headersSent) {
        return next(err)
    }
    let status = 500
    let message = 'Erreur interne du serveur'
    if (err instanceof ApiError) {
        status = err.status
        message = err.message
    } else if (err instanceof multer.MulterError) {
        // Erreur de forme de l'envoi : champ inattendu, trop de parties, taille dépassée
        const tooLarge = err.code === 'LIMIT_FILE_SIZE'
        status = tooLarge ? 413 : 400
        message = tooLarge ? 'Fichier trop volumineux' : 'Formulaire invalide'
    } else if (Number.isInteger(err.status) && err.status >= 400 && err.status <= 499) {
        // Erreur d'un autre middleware (corps JSON illisible, par exemple) : son statut, pas son texte
        status = err.status
        message = 'Requête invalide'
    }
    res.status(status).json({ error: message })
})

export default app
