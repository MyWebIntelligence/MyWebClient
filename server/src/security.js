// Fichier: server/src/security.js
// Description: Limite de débit des tentatives de connexion et en-têtes de sécurité, sans
// dépendance. L'état de la limite vit en mémoire et se perd au redémarrage.

// Politique de contenu de l'interface : scripts, styles, polices et connexions de la seule
// origine du serveur ; images de tout hôte et en data:, celles des pages moissonnées venant de
// partout ; ni objet, ni cadre, ni formulaire vers un autre hôte. Elle bloque : un script en
// ligne ne s'exécute pas, d'où un build de l'interface sans script d'amorçage en ligne.
const CONTENT_SECURITY_POLICY = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    'img-src * data:',
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "form-action 'self'"
].join('; ')

/**
 * Pose sur chaque réponse les trois en-têtes de sécurité de l'API et la politique de contenu.
 * Premier middleware de l'application : un refus, une erreur ou un fichier statique les portent
 * aussi. Pas de Strict-Transport-Security : le serveur ne sert pas en TLS.
 */
export const securityHeaders = (req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY)
    next()
}

/**
 * Limiteur à fenêtre fixe, par adresse (req.ip) : au plus `max` requêtes par fenêtre de
 * `windowMs` millisecondes, la fenêtre s'ouvrant à la première requête de l'adresse. Au-delà, il
 * répond 429 en JSON, avec Retry-After en secondes entières jusqu'à la fin de la fenêtre.
 * Les fenêtres échues sont retirées à chaque requête : la table garde dans l'ordre d'ouverture
 * ses fenêtres, chacune de même durée, et le retrait s'arrête à la première qui court encore.
 * Après un recul de l'horloge, une fenêtre ouverte avant lui arrête le retrait jusqu'à son
 * échéance ; la fenêtre d'une adresse se contrôle encore à chacune de ses requêtes.
 * Derrière un relais, toutes les requêtes partagent l'adresse du relais.
 * @param {object} options
 * @param {number} options.windowMs - Durée d'une fenêtre, en millisecondes.
 * @param {number} options.max - Requêtes admises par fenêtre et par adresse.
 * @param {Function} [options.now] - Horloge en millisecondes, Date.now par défaut.
 * @returns {Function} Le middleware ; size() donne le nombre de fenêtres qu'il garde.
 */
export const createRateLimiter = ({ windowMs, max, now = Date.now }) => {
    const windows = new Map() // adresse -> { start, count }
    const limiter = (req, res, next) => {
        const time = now()
        for (const [key, window] of windows) {
            if (time - window.start < windowMs) break
            windows.delete(key)
        }
        let window = windows.get(req.ip)
        // Après un recul de l'horloge, une fenêtre passée que le retrait n'a pas atteinte, ou ouverte
        // plus tard que l'heure lue, se rouvre : sans cela l'adresse attendrait la durée du recul
        if (!window || time - window.start >= windowMs || time < window.start) {
            windows.delete(req.ip)
            window = { start: time, count: 0 }
            windows.set(req.ip, window)
        }
        window.count += 1
        if (window.count > max) {
            res.setHeader('Retry-After', String(Math.ceil((window.start + windowMs - time) / 1000)))
            return res.status(429).json({ error: 'Trop de tentatives, réessayer plus tard' })
        }
        next()
    }
    limiter.size = () => windows.size
    return limiter
}
