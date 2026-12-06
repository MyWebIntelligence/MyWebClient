// Fichier: server/src/authRoutes.js
// Description: Ce module définit les routes Express dédiées à l'authentification des utilisateurs.
// Il gère la connexion, la déconnexion, la vérification de l'état d'authentification,
// la demande de réinitialisation de mot de passe et la réinitialisation effective du mot de passe.
// L'authentification tient dans un jeton JWT, le serveur n'en garde aucun état. Utilise bcrypt pour
// le hachage des mots de passe, et Resend pour l'envoi d'e-mails. Interagit avec AdminDB.js pour
// les opérations sur la base de données.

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

import crypto from "crypto"
import { Resend } from "resend"

// Configuration Resend
// La clé API doit être définie dans la variable d'environnement RESEND_API_KEY.
// Exemple: export RESEND_API_KEY="votre_clé_api"
// Ou via la commande de démarrage: RESEND_API_KEY="votre_clé_api" yarn server
let resend = null;
if (process.env.RESEND_API_KEY) {
  resend = new Resend(process.env.RESEND_API_KEY);
}

/**
 * Route POST /api/auth/recover
 * Gère la demande de réinitialisation de mot de passe.
 * Génère un token de réinitialisation unique et l'associe à l'email de l'utilisateur dans la base de données.
 * Envoie un e-mail à l'utilisateur contenant un lien avec ce token pour réinitialiser son mot de passe.
 * @param {object} req.body - Doit contenir `email`.
 * @returns {object} JSON avec `success: true` ou `error`.
 */
router.post("/recover", async (req, res) => {
    const { email } = req.body
    // Générer un token sécurisé
    const token = crypto.randomBytes(32).toString("hex")
    const expires = new Date(Date.now() + 60 * 60 * 1000).toISOString() // 1h
    AdminDB.setResetToken(email, token, expires, async (err) => {
        if (err) return res.status(500).json({ error: "Erreur lors de la génération du token" })

        const resetUrl = `http://localhost:3000/reset-password?token=${token}` // Modifié pour pointer vers le client React
        if (!resend) {
            // Si Resend n'est pas configuré, retournez une erreur claire ou simulez le succès pour debug local
            return res.status(501).json({ error: "Service d'envoi d'e-mail non configuré (RESEND_API_KEY manquant)" });
        }
        try {
            await resend.emails.send({
                from: "MyWebClient <no-reply@lakel.net>",
                to: email,
                subject: "Réinitialisation de votre mot de passe",
                html: `<p>Pour réinitialiser votre mot de passe, cliquez sur ce lien : <a href="${resetUrl}">${resetUrl}</a> (valable 1h)</p>`
            })
            res.json({ success: true })
        } catch (e) {
            console.error("Erreur Resend:", e)
            res.status(500).json({ error: "Erreur lors de l'envoi de l'email" })
        }
    })
})

/**
 * Route POST /api/auth/reset
 * Gère la soumission d'un nouveau mot de passe après qu'un utilisateur a cliqué sur le lien de réinitialisation.
 * Vérifie la validité du token, la complexité du nouveau mot de passe, puis met à jour le mot de passe
 * de l'utilisateur dans la base de données et invalide le token.
 * @param {object} req.body - Doit contenir `token` (le token de réinitialisation) et `newPassword`.
 * @returns {object} JSON avec `success: true` ou `error`.
 */
router.post("/reset", async (req, res) => {
    const { token, newPassword } = req.body
    if (!token || !newPassword) return res.status(400).json({ error: "Token ou mot de passe manquant" })
    // Politique de mot de passe : min 8, maj, min, chiffre, spécial
    const regex = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/
    if (!regex.test(newPassword)) return res.status(400).json({ error: "Mot de passe trop faible" })
    AdminDB.findUserByResetToken(token, async (err, user) => {
        if (err || !user) return res.status(400).json({ error: "Token invalide ou expiré" })
        const hash = await bcrypt.hash(newPassword, 10)
        AdminDB.resetPassword(user.id, hash, (err2) => {
            if (err2) {
                console.error("Erreur AdminDB.resetPassword:", err2); // Ajout du log de l'erreur
                return res.status(500).json({ error: "Erreur lors de la réinitialisation" });
            }
            res.json({ success: true })
        })
    })
})

export default router

// Vérification des jetons, en un seul point : app.js l'importe pour ses gardes.
export { verifyToken }
