// Fichier: server/src/app.js
// Description: Construit l'application Express du serveur backend, sans la mettre à l'écoute.
// Ce fichier configure les middlewares (analyse du corps des requêtes), définit les routes API
// pour l'authentification, l'accès aux données et le transfert de bases (upload/download),
// et sert les fichiers statiques de l'application client React.
// Il ne charge pas le fichier .env et n'ouvre aucun port : le point d'entrée start.js s'en charge,
// et les tests montent l'application exportée sur un port local.

import express from 'express'
import bodyParser from 'body-parser' // Middleware pour analyser le corps des requêtes
import path from 'path' // Importer path
import { fileURLToPath } from 'url'; // Pour __dirname avec ES modules
import fs from 'fs' // Pour les opérations sur le système de fichiers
import multer from 'multer' // Pour l'upload de fichiers
import jwt from 'jsonwebtoken' // Pour la vérification JWT
import DataQueries from './DataQueries.js' // Ajout de .js
import authRoutes, { JWT_SECRET } from './authRoutes.js'

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename); // Récupère le nom du répertoire courant

const app = express() // Crée une instance de l'application Express

// Middlewares de base pour l'analyse du corps des requêtes
app.use(express.json()) // Pour analyser les corps de requête JSON
app.use(express.urlencoded({ extended: true })) // Pour analyser les corps de requête URL-encoded

// Suppression du middleware de session : tout est géré par JWT désormais

// Montage des routes d'authentification sous le préfixe /api/auth
app.use('/api/auth', authRoutes)

// Middleware pour servir les fichiers statiques de l'application client React.
// En développement, cela pointe vers le dossier `public` du client.
// En production, cela devrait pointer vers le dossier `build` du client après la compilation.
const clientPath = process.env.NODE_ENV === 'production'
    ? path.join(__dirname, '..', '..', 'client', 'build')
    : path.join(__dirname, '..', '..', 'client', 'public');

app.use(express.static(clientPath));


// Middlewares body-parser (redondant avec express.json et express.urlencoded, mais conservé pour compatibilité si DataQueries les attend)
app.use(bodyParser.json())
app.use(bodyParser.urlencoded({ extended: true }))

// Définition des routes API pour les données principales, déléguées à DataQueries.js
// Chaque route loggue l'action et appelle la fonction correspondante dans DataQueries.

const dataRouter = express.Router();

// Route pour récupérer la liste des "lands"
dataRouter.get('/lands', (req, res) => {
    console.log(`Getting lands`)
    DataQueries.getLands(req, res)
})

// Route pour récupérer les détails d'un "land" spécifique
dataRouter.get('/land', (req, res) => {
    console.log(`Getting land #${req.query.id}`)
    DataQueries.getLand(req, res)
})

// Route pour récupérer les expressions d'un "land" (avec filtres, tri, pagination)
dataRouter.get('/expressions', (req, res) => {
    console.log(`Getting expressions for land #${req.query.landId}`)
    DataQueries.getExpressions(req, res)
})

// Route pour récupérer les détails d'un domaine
dataRouter.get('/domain', (req, res) => {
    console.log(`Getting domain #${req.query.id}`)
    DataQueries.getDomain(req, res)
})

// Route pour récupérer les détails d'une expression
dataRouter.get('/expression', (req, res) => {
    console.log(`Getting expression #${req.query.id}`)
    DataQueries.getExpression(req, res)
})

// Route pour supprimer une ou plusieurs expressions
dataRouter.get('/deleteExpression', (req, res) => {
    console.log(`Deleting expression #${req.query.id}`)
    DataQueries.deleteExpression(req, res)
})

// Route pour obtenir l'expression précédente
dataRouter.get('/prev', (req, res) => {
    console.log(`Getting prev expression #${req.query.id}`)
    DataQueries.getPrevExpression(req, res)
})

// Route pour obtenir l'expression suivante
dataRouter.get('/next', (req, res) => {
    console.log(`Getting next expression #${req.query.id}`)
    DataQueries.getNextExpression(req, res)
})

// Route pour obtenir le contenu "lisible" (Markdown) d'une expression
dataRouter.get('/readable', (req, res) => {
    console.log(`Getting readable for expression #${req.query.id}`)
    DataQueries.getReadable(req, res)
})

// Route pour sauvegarder le contenu "lisible" (Markdown) d'une expression
dataRouter.post('/readable', (req, res) => {
    console.log(`Setting readable for expression #${req.body.id}`)
    DataQueries.saveReadable(req, res)
})

// Route pour récupérer les tags d'un "land"
dataRouter.get('/tags', (req, res) => {
    console.log(`Getting tags for land #${req.query.landId}`)
    DataQueries.getTags(req, res)
})

// Route pour sauvegarder/mettre à jour la structure des tags d'un "land"
dataRouter.post('/tags', (req, res) => {
    console.log(`Setting tags`)
    DataQueries.setTags(req, res)
})

// Route pour mettre à jour un tag spécifique
dataRouter.post('/updateTag', (req, res) => {
    console.log(`Updating tag`)
    DataQueries.updateTag(req, res)
})

// Route pour récupérer le contenu taggué (pour un land ou une expression, avec filtre optionnel)
dataRouter.get('/taggedContent', (req, res) => {
    console.log(`Getting tagged content for #${req.query.landId || req.query.expressionId}`)
    DataQueries.getTaggedContent(req, res)
})

// Route pour supprimer une instance de contenu taggué
dataRouter.get('/deleteTaggedContent', (req, res) => {
    console.log(`Deleting tagged content #${req.query.id}`)
    DataQueries.deleteTaggedContent(req, res)
})

// Route pour créer une nouvelle instance de contenu taggué
dataRouter.post('/tagContent', (req, res) => {
    console.log(`Saving tagged content`)
    DataQueries.setTaggedContent(req, res)
})

// Route pour mettre à jour une instance de contenu taggué
dataRouter.post('/updateTagContent', (req, res) => {
    console.log(`Editing tagged content`)
    DataQueries.updateTagContent(req, res)
})

// Route pour supprimer un média associé à une expression
dataRouter.post('/deleteMedia', (req, res) => {
    console.log(`Deleting media ${req.url}`)
    DataQueries.deleteMedia(req, res)
})


// Monter les routes de données
app.use('/api', dataRouter);

// Route pour établir la connexion à la base de données principale
app.get('/api/connect', (req, res) => {
    console.log(`Connecting to ${req.query.db}`)
    DataQueries.connect(req, res) // La fonction connect dans DataQueries se chargera de répondre
})

// ============================================
// Routes Upload/Download de bases de données
// ============================================

const DATA_ROOT = process.env.DATA_ROOT || '/data'
const MAX_SIZE_MB = parseInt(process.env.MAX_UPLOAD_SIZE_MB || '1100', 10)

// Configuration multer pour upload
const upload = multer({
    storage: multer.diskStorage({
        destination: (req, file, cb) => cb(null, DATA_ROOT),
        filename: (req, file, cb) => {
            // Ajouter timestamp si fichier existe déjà
            const targetPath = path.join(DATA_ROOT, file.originalname)
            if (fs.existsSync(targetPath)) {
                const ext = path.extname(file.originalname)
                const base = path.basename(file.originalname, ext)
                cb(null, `${base}_${Date.now()}${ext}`)
            } else {
                cb(null, file.originalname)
            }
        }
    }),
    fileFilter: (req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase()
        if (ext === '.db' || ext === '.sqlite') {
            cb(null, true)
        } else {
            cb(new Error('Seuls les fichiers .db et .sqlite sont autorisés'))
        }
    },
    limits: { fileSize: MAX_SIZE_MB * 1024 * 1024 }
})

// Fonction de vérification JWT (copier le pattern de authRoutes.js)
function requireAuth(req, res, next) {
    const authHeader = req.headers.authorization
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
        return res.status(401).json({ error: "Non authentifié" })
    }
    const token = authHeader.split(" ")[1]
    try {
        const decoded = jwt.verify(token, JWT_SECRET)
        req.user = decoded
        next()
    } catch (e) {
        return res.status(401).json({ error: "Token invalide ou expiré" })
    }
}

// Route UPLOAD
app.post('/api/db/upload', requireAuth, upload.single('dbFile'), (req, res) => {
    if (!req.file) {
        return res.status(400).json({ error: 'Aucun fichier fourni' })
    }

    const filePath = path.join(DATA_ROOT, req.file.filename)

    console.log(`[Upload] ${req.user.username} → ${req.file.filename}`)

    res.json({
        success: true,
        path: filePath,
        filename: req.file.filename,
        size: req.file.size
    })
})

// Route DOWNLOAD
app.get('/api/db/download', requireAuth, (req, res) => {
    const requestedPath = req.query.path

    if (!requestedPath) {
        return res.status(400).json({ error: 'Aucun chemin spécifié' })
    }

    // Sécurité : vérifier que le chemin est dans DATA_ROOT
    const normalizedPath = path.resolve(path.normalize(requestedPath))
    const allowedRoot = path.resolve(DATA_ROOT)

    if (!normalizedPath.startsWith(allowedRoot)) {
        console.error(`[Download] Tentative d'accès hors DATA_ROOT: ${requestedPath}`)
        return res.status(403).json({ error: 'Accès interdit' })
    }

    if (!fs.existsSync(normalizedPath)) {
        return res.status(404).json({ error: 'Fichier introuvable' })
    }

    const filename = path.basename(normalizedPath)
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const downloadName = `${path.parse(filename).name}_${timestamp}.db`

    console.log(`[Download] ${req.user.username} → ${filename}`)

    res.setHeader('Content-Type', 'application/octet-stream')
    res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`)

    const fileStream = fs.createReadStream(normalizedPath)
    fileStream.pipe(res)
})

// ============================================

// Gestion des routes client React : pour toutes les autres requêtes GET non-API, renvoyer index.html
// Cela permet à React Router de gérer la navigation côté client.
app.get('*', (req, res) => {
    if (!req.path.startsWith('/api/')) {
        res.sendFile(path.join(__dirname, '..', '..', 'client', 'public', 'index.html'));
    } else {
        // Si c'est une route API non trouvée, laisser Express gérer (404 par défaut)
        // Ou gérer explicitement si nécessaire
        res.status(404).send('API route not found');
    }
});

export default app
