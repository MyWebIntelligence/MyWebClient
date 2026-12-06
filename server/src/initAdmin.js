// Fichier: server/src/initAdmin.js
// Description: Ce script est responsable de l'initialisation de l'utilisateur administrateur
// au démarrage du serveur. Il vérifie si un administrateur existe déjà dans la base de données `admin.db`.
// Si ce n'est pas le cas, il en crée un avec un nom d'utilisateur "admin", un email (configurable
// via la variable d'environnement ADMIN_EMAIL), et un mot de passe.
// Le mot de passe peut être fourni via la variable d'environnement ADMIN_PASSWORD ou en argument
// de ligne de commande ; sinon, un mot de passe aléatoire sécurisé est généré.
// Un mot de passe fourni n'est jamais affiché. Un mot de passe généré s'écrit une seule fois, sur
// la sortie d'erreur, et nulle part ailleurs : aucun fichier n'est écrit. Avec NODE_ENV=production,
// aucun mot de passe n'est généré : sans compte admin ni mot de passe fourni, le script sort en
// code 1 avec un message qui nomme ADMIN_PASSWORD. Un compte admin déjà présent n'exige rien.
// Le fichier .env se charge comme pour start.js : celui du répertoire courant, ou celui que nomme
// la variable DOTENV_CONFIG_PATH.

import 'dotenv/config' // En premier, comme dans start.js : .env est lu avant les modules qui lisent process.env

import AdminDB from "./AdminDB.js"
import bcrypt from "bcrypt"
import crypto from "crypto"

const adminUsername = "admin"
const adminEmail = process.env.ADMIN_EMAIL || "admin@mywebclient.local"

// Permet de passer le mot de passe en argument d'env ou ligne de commande
const argPassword = process.env.ADMIN_PASSWORD || process.argv[2] // Mot de passe admin optionnel via env/CLI

/**
 * Génère un mot de passe aléatoire et sécurisé.
 * @param {number} [length=16] - La longueur souhaitée du mot de passe.
 * @returns {string} Le mot de passe généré.
 */
function generatePassword(length = 16) {
    return crypto.randomBytes(length).toString("base64").replace(/[^a-zA-Z0-9]/g, '').slice(0, length)
}

/**
 * Vérifie si un utilisateur administrateur existe et le crée si nécessaire.
 * Utilise le nom d'utilisateur "admin" et l'email configuré.
 * Le mot de passe est soit celui fourni en argument/variable d'environnement, soit généré
 * aléatoirement, hors production seulement. Le mot de passe est ensuite haché avant d'être stocké.
 */
async function createAdminIfNeeded() {
    // S'assurer que la connexion à admin.db est initialisée
    AdminDB.connectAdminDB() // Assure que la connexion à la DB admin est prête
    try {
        await AdminDB.ready() // La table users n'existe qu'une fois les migrations exécutées
    } catch (readyErr) {
        console.error("Erreur initialisation admin.db :", readyErr.message)
        process.exit(1)
    }
    AdminDB.findUser(adminUsername, async (err, user) => {
        if (user) {
            // Admin déjà existant, rien à faire
            return
        }
        if (!argPassword && process.env.NODE_ENV === "production") {
            // En production, un mot de passe généré finirait dans les journaux du conteneur
            console.error("ADMIN_PASSWORD doit être défini en production pour créer le compte admin : aucun mot de passe n'est généré")
            process.exit(1)
        }
        const password = argPassword || generatePassword()
        const hash = await bcrypt.hash(password, 10)
        AdminDB.addUser({
            username: adminUsername,
            password_hash: hash,
            email: adminEmail,
            role: "admin"
        }, (err2, id) => {
            if (!err2 && id) {
                // Seul un mot de passe généré s'affiche, une fois, sur la sortie d'erreur
                if (!argPassword) {
                    console.error(`Mot de passe admin généré, affiché cette seule fois : ${password}`)
                }
            } else if (err2) {
                console.error("Erreur création admin :", err2)
            }
        })
    })
}

createAdminIfNeeded()
