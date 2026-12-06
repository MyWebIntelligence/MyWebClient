// Fichier: server/src/authRoutes.js
// Description: Ce module définit les routes Express dédiées à l'authentification des utilisateurs.
// Il gère la connexion, la déconnexion et la vérification de l'état d'authentification. Aucune
// récupération de mot de passe par e-mail : un compte se gère hors du serveur, sur admin.db.
// L'authentification tient dans un jeton JWT, le serveur n'en garde aucun état. Utilise bcrypt pour
// le hachage des mots de passe. Interagit avec AdminDB.js pour les opérations sur la base de
// données.

import express from "express"
import bcrypt from "bcrypt"
import jwt from "jsonwebtoken"
import AdminDB from "./AdminDB.js"

// Secret de signature des JWT, obligatoire et sans valeur de repli : 32 caractères au moins,
// comptés en points de code comme le fait l'API (len() de Python), un caractère hors du plan de
// base comptant pour un ; une valeur faite de blancs seulement est refusée.
// Le contrôle précède l'ouverture de admin.db, pour qu'un serveur qui refuse de démarrer ne crée
// aucun fichier. L'erreur levée à l'import arrête le processus en code 1 ; son message nomme la
// variable et la règle, jamais sa valeur.
const JWT_SECRET = process.env.JWT_SECRET
if (typeof JWT_SECRET !== "string" || [...JWT_SECRET].length < 32 || JWT_SECRET.trim() === "") {
    throw new Error("JWT_SECRET doit être défini, compter au moins 32 caractères (points de code) et ne pas être fait que de blancs")
}
const JWT_ALGORITHM = "HS256" // Seul algorithme admis, à la signature comme à la vérification
const JWT_EXPIRES_IN = "7d" // Durée de validité du token

const router = express.Router() // Crée un nouveau routeur Express
const adminDB = AdminDB.connectAdminDB() // Initialise la connexion à la base de données admin

/**
 * Vérifie un jeton émis par ce serveur : signature HS256 par JWT_SECRET et date d'expiration.
 * Seul point de vérification des jetons : /api/auth/me et les gardes de app.js passent par lui.
 * Seul un jeton d'accès passe. L'API signe du même secret ses jetons d'accès et de rafraîchissement
 * et les distingue par le claim `typ` ; un jeton sans ce claim, comme ceux que ce serveur émet, est
 * un jeton d'accès, ainsi que l'API le tient.
 * @param {string} token - Le jeton, sans le préfixe "Bearer ".
 * @returns {object} Les claims du jeton (id, username, role, iat, exp).
 * @throws {Error} Si le jeton est mal formé, expiré, signé par un autre secret ou par un autre
 * algorithme, ou si son claim `typ` est présent et vaut autre chose que "access".
 */
const verifyToken = (token) => {
    const claims = jwt.verify(token, JWT_SECRET, { algorithms: [JWT_ALGORITHM] })
    if (Object.hasOwn(claims, "typ") && claims.typ !== "access") {
        throw new Error("Jeton refusé : ce n'est pas un jeton d'accès")
    }
    return claims
}

// Compte inconnu ou mot de passe faux : même statut et même corps. Le temps de réponse (aucune
// comparaison bcrypt pour un compte inconnu) et le blocage, propre à un compte existant, le
// laissent encore deviner
const LOGIN_REFUSED = "Identifiant ou mot de passe incorrect"
const ACCOUNT_BLOCKED = "Compte bloqué temporairement"

// Un compte est bloqué tant que l'échéance de son blocage est à venir
const isBlocked = (user) => Boolean(user.is_blocked && user.blocked_until && new Date(user.blocked_until) > new Date())

// Identifiant et mot de passe doivent être des chaînes non vides
const isFilledString = (value) => typeof value === "string" && value !== ""

/**
 * Route POST /api/auth/login
 * Gère la tentative de connexion d'un utilisateur.
 * Vérifie l'identifiant et le mot de passe, gère les tentatives échouées et le blocage de compte.
 * En cas de succès, remet à zéro le compteur d'échecs et le blocage échu, et retourne un jeton et
 * les informations de l'utilisateur.
 * @param {object} req.body - Doit contenir `identifier` (username ou email) et `password`, deux
 * chaînes non vides, sinon 400 avant toute lecture du compte.
 * @returns {object} JSON avec `success: true` et `user` en cas de succès, ou `error` en cas d'échec.
 */
router.post("/login", (req, res) => {
    const { identifier, password } = req.body
    if (!isFilledString(identifier) || !isFilledString(password)) {
        return res.status(400).json({ error: "Identifiant et mot de passe requis" })
    }
    AdminDB.findUser(identifier, async (err, user) => {
        // Rappel asynchrone : une erreur levée dans son corps, celle de bcrypt.compare par exemple,
        // se journalise et rend 500, au lieu d'un rejet non traité qui arrêterait le serveur
        try {
            if (err || !user) {
                return res.status(401).json({ error: LOGIN_REFUSED })
            }
            if (isBlocked(user)) {
                AdminDB.addAccessLog({ user_id: user.id, ip: req.ip, status: "blocked", reason: "account blocked" }, () => {})
                return res.status(403).json({ error: ACCOUNT_BLOCKED })
            }
            const match = await bcrypt.compare(password, user.password_hash)
            if (!match) {
                // Incrémenter compteur d'échecs, bloquer si besoin
                const countFailure = () => AdminDB.incrementFailedAttempts(user.id, 5, (err2) => {
                    AdminDB.addAccessLog({ user_id: user.id, ip: req.ip, status: "failure", reason: "bad password" }, () => {})
                    if (err2) {
                        return res.status(500).json({ error: "Erreur lors de la gestion du blocage" })
                    }
                    // Vérifier si l'utilisateur est maintenant bloqué
                    AdminDB.findUserById(user.id, (err3, updatedUser) => {
                        if (updatedUser && isBlocked(updatedUser)) {
                            return res.status(403).json({ error: ACCOUNT_BLOCKED })
                        }
                        return res.status(401).json({ error: LOGIN_REFUSED })
                    })
                })
                // Un blocage encore inscrit est échu, sinon la route aurait répondu 403 : compteur
                // et blocage sont remis à zéro avant de compter cet échec, qui devient le premier
                if (user.is_blocked) {
                    AdminDB.resetFailedAttempts(user.id, (resetErr) => {
                        if (resetErr) {
                            return res.status(500).json({ error: "Erreur lors de la gestion du blocage" })
                        }
                        countFailure()
                    })
                } else {
                    countFailure()
                }
                return
            }
            // Remettre à zéro compteur d'échecs et blocage échu, générer le JWT, noter la connexion
            AdminDB.resetFailedAttempts(user.id, () => {})
            const payload = { id: user.id, username: user.username, role: user.role }
            const token = jwt.sign(payload, JWT_SECRET, { algorithm: JWT_ALGORITHM, expiresIn: JWT_EXPIRES_IN })
            AdminDB.updateLastSession(user.id, () => {})
            AdminDB.addAccessLog({ user_id: user.id, ip: req.ip, status: "success", reason: "login" }, () => {})
            res.json({
                success: true,
                token,
                user: { id: user.id, username: user.username, role: user.role, last_session: user.last_session }
            })
        } catch (loginErr) {
            console.error(`[Connexion] Vérification du mot de passe impossible: ${loginErr.message}`)
            if (!res.headersSent) {
                res.status(500).json({ error: "Erreur lors de la connexion" })
            }
        }
    })
})

/**
 * Route POST /api/auth/logout
 * Déconnexion sans état, comme celle de l'API : le serveur ne garde rien à détruire. Le client
 * oublie son jeton, qui reste valide jusqu'à son expiration ; changer JWT_SECRET les révoque tous.
 * @returns 204, sans corps.
 */
router.post("/logout", (req, res) => {
    res.status(204).end()
})

/**
 * Route GET /api/auth/me
 * Récupère les informations de l'utilisateur actuellement authentifié via le JWT.
 * @returns {object} JSON avec les informations de l'utilisateur (id, username, role, last_session)
 * ou une erreur 401 si non authentifié, ou 404 si l'utilisateur n'est plus trouvé.
 */
router.get("/me", (req, res) => {
    const authHeader = req.headers.authorization
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
        return res.status(401).json({ error: "Non authentifié" })
    }
    const token = authHeader.split(" ")[1]
    try {
        const decoded = verifyToken(token)
        AdminDB.findUserById(decoded.id, (err, user) => {
            if (err || !user) return res.status(404).json({ error: "Utilisateur non trouvé" })
            res.json({ id: user.id, username: user.username, role: user.role, last_session: user.last_session })
        })
    } catch (e) {
        return res.status(401).json({ error: "Token invalide ou expiré" })
    }
})

export default router

// Vérification des jetons, en un seul point : app.js l'importe pour ses gardes.
export { verifyToken }
