// Fichier: server/src/accounts.js
// Description: Script de gestion des comptes de la base admin.db, lancé par `yarn accounts` ou
// `node server/src/accounts.js`, que le serveur tourne ou non :
//   create <nom> <e-mail> [--role user|admin]  crée un compte, de rôle user par défaut ;
//   passwd <nom>                               change le mot de passe d'un compte ;
//   unblock <nom>                              lève le blocage d'un compte et remet à zéro son
//                                              compteur d'échecs.
// passwd et unblock désignent le compte par son nom ou son adresse e-mail, comme la connexion.
// Le mot de passe est la première ligne de l'entrée standard, jamais un argument, que la liste
// des processus montrerait ; dans un terminal, il se saisit sans écho. Il n'est jamais affiché.
// Codes de sortie : 0 ; 1, avec un message sur la sortie d'erreur (compte inconnu ou déjà
// présent, mot de passe trop faible, saisie interrompue, base inutilisable) ; 2 pour un usage
// fautif, sans ouvrir la base.
// Le fichier .env se charge comme pour start.js : celui du répertoire courant, ou celui que nomme
// la variable DOTENV_CONFIG_PATH. La base est celle de ADMIN_DB_PATH (voir AdminDB.js).

import 'dotenv/config' // En premier, comme dans start.js : .env est lu avant les modules qui lisent process.env

import readline from "readline"
import { Writable } from "stream"
import { parseArgs } from "util"
import bcrypt from "bcrypt"
import AdminDB from "./AdminDB.js"

// Politique de mot de passe : 8 caractères au moins, dont une minuscule, une majuscule, un chiffre
// et un caractère autre
const PASSWORD_POLICY = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/
const BCRYPT_COST = 10 // Celui de initAdmin.js
const ROLES = ["user", "admin"]
// Nombre d'arguments de chaque opération, après son nom
const OPERATIONS = { create: 2, passwd: 1, unblock: 1 }
const USAGE = "Usage : yarn accounts create <nom> <e-mail> [--role user|admin] | passwd <nom> | unblock <nom>, mot de passe sur l'entrée standard"

// Refus attendu : son message s'écrit sur la sortie d'erreur, et le script sort en code 1
class Refusal extends Error {}

/**
 * Lit les arguments de la ligne de commande.
 * @param {string[]} args - Les arguments, après le nom du script.
 * @returns {object|null} { operation, names, role }, ou null pour un usage fautif : opération
 * inconnue, nombre d'arguments faux, argument vide, option inconnue, rôle inconnu ou rôle donné
 * à une autre opération que create.
 */
const parse = (args) => {
    let parsed
    try {
        parsed = parseArgs({ args, options: { role: { type: "string" } }, allowPositionals: true })
    } catch {
        return null
    }
    const [operation, ...names] = parsed.positionals
    const { role } = parsed.values
    if (!Object.hasOwn(OPERATIONS, operation) || names.length !== OPERATIONS[operation] || names.includes("")) return null
    if (role !== undefined && (operation !== "create" || !ROLES.includes(role))) return null
    return { operation, names, role: role ?? "user" }
}

// Une fonction de AdminDB à rappel (err, valeur), en promesse
const call = (fn, ...args) => new Promise((resolve, reject) => fn(...args, (err, value) => (err ? reject(err) : resolve(value))))

/**
 * Lit le mot de passe : la première ligne de l'entrée standard, "" si elle est vide. Dans un
 * terminal, readline gère la saisie, effacement compris, et écrit son écho dans un flux qui le
 * jette.
 * @returns {Promise<string>} Rejetée par un refus sur Ctrl+C.
 */
const readPassword = () => new Promise((resolve, reject) => {
    const terminal = Boolean(process.stdin.isTTY)
    const rl = readline.createInterface({
        input: process.stdin,
        output: terminal ? new Writable({ write: (chunk, encoding, done) => done() }) : undefined,
        terminal
    })
    // Une fois l'écho coupé par readline : ce qui se tape après l'invite ne s'affiche pas
    if (terminal) console.error("Mot de passe, saisi sans écho :")
    let line = ""
    let interrupted = false
    rl.once("line", (first) => {
        line = first
        rl.close()
    })
    rl.once("SIGINT", () => {
        interrupted = true
        rl.close()
    })
    rl.once("close", () => (interrupted ? reject(new Refusal("Saisie interrompue : rien n'est écrit")) : resolve(line)))
})

// Le mot de passe lu, s'il respecte la politique, en empreinte bcrypt
const newPasswordHash = async () => {
    const password = await readPassword()
    if (!PASSWORD_POLICY.test(password)) {
        throw new Refusal("Mot de passe refusé : 8 caractères au moins, dont une minuscule, une majuscule, un chiffre et un caractère autre")
    }
    return bcrypt.hash(password, BCRYPT_COST)
}

// Le compte que désigne son nom ou son adresse e-mail
const existing = async (identifier) => {
    const user = await call(AdminDB.findUser, identifier)
    if (!user) throw new Refusal(`Compte inconnu : ${identifier}`)
    return user
}

const operations = {
    create: async ([username, email], role) => {
        // Les contraintes UNIQUE ne croisent pas les colonnes : un nom égal à l'adresse d'un autre
        // compte, ou l'inverse, ferait désigner deux comptes par un même identifiant
        for (const identifier of [username, email]) {
            if (await call(AdminDB.findUser, identifier)) throw new Refusal(`Un compte porte déjà le nom ou l'adresse ${identifier}`)
        }
        const password_hash = await newPasswordHash()
        try {
            await call(AdminDB.addUser, { username, password_hash, email, role })
        } catch (err) {
            // Un compte écrit entre le contrôle et l'ajout, par un autre lancement : contraintes
            // UNIQUE de migrations_auth.sql, sur le nom comme sur l'adresse
            if (err.code === "SQLITE_CONSTRAINT") throw new Refusal(`Un compte porte déjà le nom ${username} ou l'adresse ${email}`)
            throw err
        }
        console.log(`Compte créé : ${username}, rôle ${role}`)
    },
    passwd: async ([identifier]) => {
        const user = await existing(identifier)
        await call(AdminDB.resetPassword, user.id, await newPasswordHash())
        console.log(`Mot de passe changé : ${user.username}`)
    },
    unblock: async ([identifier]) => {
        const user = await existing(identifier)
        // Lève le blocage, échu ou non, et remet le compteur d'échecs à zéro
        await call(AdminDB.resetFailedAttempts, user.id)
        console.log(`Compte débloqué : ${user.username}`)
    }
}

/**
 * Exécute l'opération demandée.
 * @returns {Promise<number>} Le code de sortie.
 */
const run = async () => {
    const args = parse(process.argv.slice(2))
    if (!args) {
        console.error(USAGE)
        return 2
    }
    AdminDB.connectAdminDB()
    try {
        await AdminDB.ready() // La table users n'existe qu'une fois les migrations exécutées
    } catch (readyErr) {
        console.error("Erreur initialisation admin.db :", readyErr.message)
        return 1
    }
    let code = 0
    try {
        await operations[args.operation](args.names, args.role)
    } catch (err) {
        console.error(err instanceof Refusal ? err.message : `Erreur admin.db : ${err.message}`)
        code = 1
    }
    // Après la dernière écriture : SQLite achève les instructions en file avant de fermer
    await AdminDB.close()
    return code
}

run().then(
    (code) => process.exit(code),
    (err) => {
        console.error(`Erreur admin.db : ${err.message}`)
        process.exit(1)
    }
)
