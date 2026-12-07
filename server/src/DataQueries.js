// Fichier: server/src/DataQueries.js
// Description: Ce module gère toutes les requêtes vers les bases du moteur (hors admin).
// Il exécute, sur la base que désigne chaque requête, les requêtes SQL qui récupèrent et
// manipulent les données relatives aux "lands", "expressions", "domaines", "tags", contenu taggué,
// et médias. Les connexions elles-mêmes sont ouvertes, contrôlées et gardées par databases.js ;
// le serveur n'écrit jamais dans le schéma d'une base.
// Les fonctions de cet objet sont généralement exposées comme des points de terminaison API.

import crypto from "crypto" // Pour l'identifiant d'une réponse d'erreur
import Mercury from "@postlight/mercury-parser" // Utilisé pour extraire le contenu "lisible" d'URLs
import { connectDatabase, withTransaction } from "./databases.js"

// La base de chaque requête est `req.db`, posée par le middleware selectDatabase de databases.js
// d'après l'en-tête X-MWI-Database : la connexion de la base que la requête nomme, partagée par
// les seules requêtes qui nomment la même base.

/**
 * Génère une chaîne de placeholders SQL (?) pour les requêtes préparées,
 * en fonction du nombre de paramètres.
 * @param {Array|any} params - Un tableau de paramètres ou une seule valeur.
 * @returns {string} Une chaîne de placeholders (ex: "?,?,?" ou "?").
 */
const placeholders = params => {
    if (Array.isArray(params)) {
        return params.map(_ => '?').join(',')
    }
    return '?'
}

// Identifiants de tri de la liste des expressions et de leur voisinage, et l'expression SQL de
// chacun : seule une expression de cette table entre dans la requête. « tags » trie sur le nombre
// de contenus tagués, que les deux requêtes comptent par la même jointure.
const SORT_COLUMNS = {
    id: 'e.id',
    title: 'e.title',
    domain: 'd.name',
    relevance: 'e.relevance',
    tags: 'COUNT(tc.tag_id)',
}

// Ordres de tri : 1 croissant, 0 et -1 décroissant
const SORT_ORDERS = { '1': 'ASC', '0': 'DESC', '-1': 'DESC' }

/**
 * Lit le tri d'une lecture : `sortColumn`, l'un des identifiants de SORT_COLUMNS (id sans
 * paramètre), et `sortOrder`, 1, 0 ou -1 (décroissant sans paramètre). Une autre valeur, vide ou
 * répétée comprise, reçoit une erreur 400 qui nomme le paramètre ; elle tombait jusqu'ici sans le
 * dire sur le tri par identifiant, et parseInt lisait « 1abc » comme 1.
 * @param {object} req - L'objet requête Express.
 * @param {object} res - L'objet réponse Express, qui reçoit l'erreur 400.
 * @returns {object|null} `{ column, order }`, l'expression SQL et le sens, ou null quand l'erreur
 * a été envoyée.
 */
const readSort = (req, res) => {
    const { sortColumn = 'id', sortOrder = '-1' } = req.query
    if (typeof sortColumn !== 'string' || !Object.hasOwn(SORT_COLUMNS, sortColumn)) {
        res.status(400).json({ error: `Invalid parameter: sortColumn must be one of ${Object.keys(SORT_COLUMNS).join(', ')}` })
        return null
    }
    if (typeof sortOrder !== 'string' || !Object.hasOwn(SORT_ORDERS, sortOrder)) {
        res.status(400).json({ error: 'Invalid parameter: sortOrder must be 1, 0 or -1' })
        return null
    }
    return { column: SORT_COLUMNS[sortColumn], order: SORT_ORDERS[sortOrder] }
}

// Paramètres numériques des lectures : la valeur prise quand le paramètre est absent, et la forme
// qu'il doit avoir quand il est présent. Les replis « || défaut » lisaient 0 comme le défaut, et
// parseInt lisait « 1abc » comme 1 : une valeur hors de sa règle reçoit désormais une erreur 400.
const READ_PARAMETERS = {
    minRelevance: { fallback: 0, pattern: /^-?\d+(\.\d+)?$/, integer: false, min: -Infinity, rule: 'a number' },
    maxDepth: { fallback: 3, pattern: /^\d+$/, integer: true, min: 0, rule: 'an integer of 0 or more' },
    offset: { fallback: 0, pattern: /^\d+$/, integer: true, min: 0, rule: 'an integer of 0 or more' },
    limit: { fallback: 50, pattern: /^\d+$/, integer: true, min: 1, rule: 'an integer of 1 or more' },
}

/**
 * Lit les paramètres numériques nommés d'une lecture, selon READ_PARAMETERS. Un paramètre absent
 * prend sa valeur par défaut ; un paramètre présent hors de sa règle (texte, nombre décimal pour
 * un entier, valeur sous le minimum, paramètre répété) reçoit une erreur 400 qui le nomme.
 * @param {object} req - L'objet requête Express.
 * @param {object} res - L'objet réponse Express, qui reçoit l'erreur 400.
 * @param {string[]} names - Les paramètres à lire.
 * @returns {object|null} Les valeurs par nom, ou null quand l'erreur a été envoyée.
 */
const readParameters = (req, res, names) => {
    const values = {}
    for (const name of names) {
        const { fallback, pattern, integer, min, rule } = READ_PARAMETERS[name]
        const text = req.query[name]
        if (text === undefined) {
            values[name] = fallback
            continue
        }
        const value = typeof text === 'string' && pattern.test(text) ? Number(text) : NaN
        const valid = integer ? Number.isSafeInteger(value) : Number.isFinite(value)
        if (!valid || value < min) {
            res.status(400).json({ error: `Invalid parameter: ${name} must be ${rule}` })
            return null
        }
        values[name] = value
    }
    return values
}

/**
 * Récupère l'ID de l'expression précédente ou suivante dans un "land" donné,
 * en fonction des critères de tri et de filtrage actuels.
 * @param {number} offset - -1 pour l'expression précédente, 1 pour la suivante.
 * @param {object} req - L'objet requête Express, contenant les paramètres dans req.query (landId, minRelevance, maxDepth, id, sortColumn, sortOrder).
 * @param {object} res - L'objet réponse Express.
 */
const getSiblingExpression = (offset, req, res) => {
    const db = req.db
    // Validation des paramètres requis
    if (!req.query.id || !req.query.landId) {
        console.error("Missing required parameters for getSiblingExpression: id or landId");
        res.status(400).json({ error: "Missing required parameters: id and landId are required" });
        return;
    }

    const landId = parseInt(req.query.landId)
    const id = parseInt(req.query.id)

    // Validation des identifiants
    if (isNaN(landId) || isNaN(id)) {
        console.error("Invalid parameters for getSiblingExpression:", req.query);
        res.status(400).json({ error: "Invalid parameters - id and landId must be numeric" });
        return;
    }

    const filters = readParameters(req, res, ['minRelevance', 'maxDepth'])
    if (!filters) {
        return;
    }
    const sort = readSort(req, res)
    if (!sort) {
        return;
    }
    const params = [landId, filters.minRelevance, filters.maxDepth, id]

    const { column, order } = sort;
    const tieBreakerOrder = order === 'ASC' ? 'ASC' : 'DESC';
    const windowOrder = `${column} ${order}, e.id ${tieBreakerOrder}`;
    const operator = offset < 0 ? '-' : '+';
    const step = offset < 0 ? -1 : 1;

    const sql = `WITH ordered AS (
                        SELECT e.id,
                               ROW_NUMBER() OVER (ORDER BY ${windowOrder}) AS position
                        FROM expression AS e
                                 JOIN domain AS d ON d.id = e.domain_id
                                 LEFT JOIN taggedcontent AS tc ON tc.expression_id = e.id
                        WHERE e.land_id = ?
                          AND e.http_status = 200
                          AND e.relevance >= ?
                          AND e.depth <= ?
                        GROUP BY e.id
                   ),
                   current AS (
                        SELECT position
                        FROM ordered
                        WHERE id = ?
                   )
                   SELECT ordered.id AS sibling
                   FROM ordered
                   WHERE ordered.position = (
                        SELECT position ${operator} ${Math.abs(step)}
                        FROM current
                   )`

    console.log("Executing getSiblingExpression with params:", params, "SQL:", sql);
    db.get(sql, params, (err, row) => {
        if (err) {
            console.error("Error in getSiblingExpression query:", err.message);
            console.error("SQL:", sql);
            console.error("Params:", params);
            sendDbError(res, err, "Database error in getSiblingExpression");
            return;
        }
        const response = row ? row.sibling : null;
        console.log("getSiblingExpression result:", response);
        res.json(response);
    })
}

/**
 * Identifiant de ligne lu dans le corps d'une suppression : un entier strictement positif, donné
 * en nombre ou en chaîne de chiffres. parseInt lisait « 1abc » ou 1.5 comme 1.
 * @param {*} value - La valeur reçue.
 * @returns {number|null} L'entier, ou null pour toute autre valeur.
 */
const positiveId = value => {
    const id = typeof value === 'number' ? value
        : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
    return Number.isSafeInteger(id) && id > 0 ? id : null;
}

// Tables dont une ligne dépend d'une expression, et leurs colonnes qui la désignent : une
// suppression d'expressions compte sur la cascade de chacune de ces clés (CLI-028).
const EXPRESSION_DEPENDENTS = {
    taggedcontent: ['expression_id'],
    media: ['expression_id'],
    expressionlink: ['source_id', 'target_id'],
}

// Réponse d'une requête que la base, ou l'analyse d'une page par Mercury, a fait échouer : 503 quand
// la base est restée verrouillée par un autre processus au-delà du délai d'attente
// (DB_BUSY_TIMEOUT_MS), 500 sinon. Le client reçoit le libellé et un identifiant tiré pour cette
// réponse ; le message de l'erreur, qui peut nommer une table, une colonne, un fichier ou une
// adresse, ne va qu'au journal, avec le même identifiant.
const sendDbError = (res, err, error) => {
    const requestId = crypto.randomUUID();
    console.error(`[Erreur] ${error} (requête ${requestId}): ${err.message}`);
    res.status(err.code === 'SQLITE_BUSY' ? 503 : 500).json({ error, request_id: requestId });
};

const dbCheck = (res, callback) => {
    try {
        return callback();
    } catch (error) {
        console.error("Error in dbCheck callback execution:", error);
        if (res && typeof res.status === 'function') {
            sendDbError(res, error, "Internal server error during database operation");
        }
        return false;
    }
};

const DataQueries = {
    /**
     * API Route: POST /api/connect
     * Ouvre, par le registre de databases.js, la base désignée par `req.body.db` : un nom de
     * fichier .db, ou un chemin absolu situé directement sous DATA_ROOT. La base est contrôlée
     * (intégrité, tables land et expression) et ouverte clés étrangères actives.
     * @param {object} req - L'objet requête Express. `req.body.db` désigne la base.
     * @param {object} res - L'objet réponse Express. Retourne `{ database }`, le nom du fichier
     * que la désignation a résolu, si la base s'ouvre : c'est ce nom que l'interface porte ensuite
     * dans l'en-tête X-MWI-Database. Sinon `{ error }` avec le statut 400 (désignation), 403 (hors
     * DATA_ROOT), 404 (base absente), 422 (fichier qui n'est pas une base du moteur lisible),
     * 503 (base occupée) ou 500.
     */
    connect: (req, res) => {
        if (!req.body.db) {
            console.error("Missing db path for connect");
            res.status(400).json({ error: "Missing required parameter: db" });
            return;
        }
        connectDatabase(req.body.db).then((database) => {
            console.log(`Connected to ${database}`);
            res.json({ database });
        }, (err) => {
            res.status(err.status).json({ error: err.message });
        })
    },

    /**
     * API Route: /api/lands
     * Récupère la liste de tous les "lands" (id et nom), dans l'ordre des identifiants.
     * @param {object} req - L'objet requête Express.
     * @param {object} res - L'objet réponse Express. Retourne un tableau d'objets land [{id, name}].
     */
    getLands: (req, res) => dbCheck(res, () => {
        const db = req.db
        // Sans ORDER BY, l'ordre serait celui du plan de requête : l'index unique sur le nom
        const sql = `SELECT id, name FROM land ORDER BY id`;
        db.all(sql, (err, rows) => {
            if (err) {
                console.error("Error in getLands query:", err.message);
                sendDbError(res, err, "Database error in getLands");
            } else {
                res.json(rows || []);
            }
        })
    }),

    /**
     * API Route: /api/land
     * Récupère les détails d'un "land" spécifique, y compris le nombre d'expressions
     * correspondant aux filtres de pertinence et de profondeur, et les bornes de pertinence et de
     * profondeur de ses expressions de statut 200, calculées sans ces filtres (null sans
     * expression).
     * @param {object} req - L'objet requête Express. `req.query` doit contenir `id` (du land),
     *                       et optionnellement `minRelevance` et `maxDepth`.
     * @param {object} res - L'objet réponse Express. Retourne un objet land détaillé ou `false` en cas d'erreur.
     */
    getLand: (req, res) => dbCheck(res, () => {
        const db = req.db
        if (!req.query.id) {
            console.error("Missing id for getLand");
            res.status(400).json({ error: "Missing required parameter: id" });
            return;
        }

        const landId = parseInt(req.query.id);

        if (isNaN(landId)) {
            console.error("Invalid parameters for getLand:", req.query);
            res.status(400).json({ error: "Invalid parameter: id must be a number" });
            return;
        }

        const filters = readParameters(req, res, ['minRelevance', 'maxDepth'])
        if (!filters) {
            return;
        }

        const params = [landId, filters.minRelevance, filters.maxDepth, landId, landId];


        const sql = `SELECT l.id,
                            l.name,
                            l.description,
                            (SELECT COUNT(*)
                             FROM expression
                             WHERE land_id = ?
                               AND http_status = 200
                               AND relevance >= ?
                               AND depth <= ?
                            ) AS expressionCount,
                            bounds.minRelevance,
                            bounds.maxRelevance,
                            bounds.minDepth,
                            bounds.maxDepth
                     FROM land AS l,
                          (SELECT MIN(relevance) AS minRelevance,
                                  MAX(relevance) AS maxRelevance,
                                  MIN(depth)     AS minDepth,
                                  MAX(depth)     AS maxDepth
                           FROM expression
                           WHERE land_id = ?
                             AND http_status = 200
                          ) AS bounds
                     WHERE l.id = ?`

        db.get(sql, params, (err, row) => {
            if (err) {
                console.error("Error in getLand query:", err.message);
                sendDbError(res, err, "Database error in getLand");
            } else {
                res.json(row || false); 
            }
        })
    }),

    /**
     * API Route: /api/expressions
     * Récupère une liste paginée et triée d'expressions pour un "land" donné,
     * en appliquant les filtres de pertinence et de profondeur.
     * @param {object} req - L'objet requête Express. `req.query` doit contenir `landId`,
     *                       et optionnellement `minRelevance`, `maxDepth`, `offset`, `limit`, `sortColumn`, `sortOrder`.
     * @param {object} res - L'objet réponse Express. Retourne un tableau d'objets expression.
     */
    getExpressions: (req, res) => dbCheck(res, () => {
        const db = req.db
        if (!req.query.landId) {
            console.error("Missing landId for getExpressions");
            res.status(400).json({ error: "Missing required parameter: landId" });
            return;
        }

        const landId = parseInt(req.query.landId)

        if (isNaN(landId)) {
            console.error("Invalid parameters for getExpressions:", req.query);
            res.status(400).json({ error: "Invalid parameters for getExpressions" });
            return;
        }

        const filters = readParameters(req, res, ['minRelevance', 'maxDepth', 'offset', 'limit'])
        if (!filters) {
            return;
        }
        const sort = readSort(req, res)
        if (!sort) {
            return;
        }
        const params = [landId, filters.minRelevance, filters.maxDepth, filters.offset, filters.limit]

        const { column, order } = sort;

        const tieBreakerOrder = order === 'ASC' ? 'ASC' : 'DESC';

        const sql = `SELECT e.id AS id,
                            e.title,
                            e.url,
                            e.http_status AS httpStatus,
                            e.relevance,
                            d.id          AS domainId,
                            d.name        AS domainName,
                            COUNT(tc.tag_id) AS tagCount
                     FROM expression AS e
                     JOIN domain AS d ON d.id = e.domain_id
                     LEFT JOIN taggedcontent AS tc ON tc.expression_id = e.id
                     WHERE e.land_id = ?
                       AND e.http_status = 200
                       AND e.relevance >= ?
                       AND e.depth <= ?
                     GROUP BY e.id
                     ORDER BY ${column} ${order}, e.id ${tieBreakerOrder}
                     LIMIT ?, ?`
        
        console.log("Executing getExpressions query:", sql, "with params:", params);
        db.all(sql, params, (err, rows) => {
            if (err) {
                console.error("Error in getExpressions query:", err.message);
                sendDbError(res, err, "Database error in getExpressions");
            } else {
                console.log("getExpressions query result count:", rows ? rows.length : 0);
                res.json(rows || []);
            }
        })
    }),

    /**
     * API Route: /api/domain
     * Récupère les détails d'un domaine spécifique, y compris le nombre total d'expressions associées.
     * @param {object} req - L'objet requête Express. `req.query.id` doit contenir l'ID du domaine.
     * @param {object} res - L'objet réponse Express. Retourne un objet domaine détaillé ou `null` en cas d'erreur.
     */
    getDomain: (req, res) => dbCheck(res, () => {
        const db = req.db
        if (!req.query.id) {
            console.error("Missing id for getDomain");
            res.status(400).json({ error: "Missing required parameter: id" });
            return;
        }
        const domainId = parseInt(req.query.id);
        if (isNaN(domainId)) {
            console.error("Invalid id for getDomain:", req.query.id);
            res.status(400).json({ error: "Invalid parameter: id must be a number" });
            return;
        }

        const sql = `SELECT d.id,
                            d.name,
                            d.title,
                            d.description,
                            d.keywords,
                            COUNT(e.id) AS expressionCount
                     FROM domain AS d
                              LEFT JOIN expression AS e ON e.domain_id = d.id 
                     WHERE d.id = ?
                     GROUP BY d.id`

        db.get(sql, [domainId], (err, row) => {
            if (err) {
                console.error("Error in getDomain query:", err.message);
                sendDbError(res, err, "Database error in getDomain");
            } else {
                res.json(row || null);
            }
        })
    }),

    /**
     * API Route: /api/expression
     * Récupère les détails complets d'une expression spécifique, y compris son domaine associé et ses images.
     * @param {object} req - L'objet requête Express. `req.query.id` doit contenir l'ID de l'expression.
     * @param {object} res - L'objet réponse Express. Retourne un objet expression détaillé ou `null` en cas d'erreur.
     */
    getExpression: (req, res) => dbCheck(res, () => {
        const db = req.db
        if (!req.query.id) {
            console.error("Missing id for getExpression");
            res.status(400).json({ error: "Missing required parameter: id" });
            return;
        }

        const expressionId = parseInt(req.query.id);
        if (isNaN(expressionId)) {
            console.error("Invalid id for getExpression:", req.query.id);
            res.status(400).json({ error: "Invalid parameter: id must be a number" });
            return;
        }

        const sql = `SELECT e.id,
                            e.land_id           AS landId,
                            e.url,
                            e.title,
                            e.description,
                            e.keywords,
                            e.readable,
                            e.relevance,
                            e.depth,
                            d.id                AS domainId,
                            d.name              AS domainName,
                            GROUP_CONCAT(m.url) AS images
                     FROM expression AS e
                              JOIN domain AS d ON d.id = e.domain_id
                              LEFT JOIN media AS m ON m.expression_id = e.id AND m.type = 'img'
                     WHERE e.id = ?
                     GROUP BY e.id`

        console.log("Executing getExpression with id:", expressionId);
        db.get(sql, [expressionId], (err, row) => {
            if (err) {
                console.error("Error in getExpression query:", err.message);
                console.error("Expression ID:", expressionId);
                sendDbError(res, err, "Database error in getExpression");
            } else {
                console.log("getExpression result:", row ? "found" : "not found");
                res.json(row || null);
            }
        })
    }),

    getPrevExpression: (req, res) => dbCheck(res, () => {
        getSiblingExpression(-1, req, res)
    }),

    getNextExpression: (req, res) => dbCheck(res, () => {
        getSiblingExpression(1, req, res)
    }),

    getReadable: (req, res) => dbCheck(res, () => {
        const db = req.db
        if (!req.query.id) {
            console.error("Missing id for getReadable");
            res.status(400).json({ error: "Missing required parameter: id" });
            return;
        }
        const expressionId = parseInt(req.query.id);
        if (isNaN(expressionId)) {
            console.error("Invalid id for getReadable:", req.query.id);
            res.status(400).json({ error: "Invalid parameter: id must be a number" });
            return;
        }

        const sql = `SELECT e.id, e.url FROM expression AS e WHERE id = ?`

        db.get(sql, [expressionId], (err, row) => {
            if (err) {
                console.error("Error in getReadable (SQL query):", err.message);
                sendDbError(res, err, "Database error in getReadable");
                return;
            }

            if (row && row.url) {
                try {
                    Mercury.parse(row.url, { contentType: 'markdown' })
                        .then(result => { res.json(result.content); })
                        .catch(mercuryErr => {
                            console.error("Mercury parser error for URL", row.url, ":", mercuryErr);
                            sendDbError(res, mercuryErr, "Error parsing content with Mercury");
                        });
                } catch (parseErr) {
                    console.error("Exception during Mercury.parse call for URL", row.url, ":", parseErr);
                    sendDbError(res, parseErr, "Exception during content parsing");
                }
            } else {
                res.json(null); 
            }
        })
    }),

    saveReadable: (req, res) => dbCheck(res, () => {
        const db = req.db
        if (!req.body.id || req.body.content === undefined) {
            console.error("Missing id or content for saveReadable");
            res.status(400).json({ error: "Missing required parameters: id and content" });
            return;
        }
        const expressionId = parseInt(req.body.id);
        if (isNaN(expressionId)) {
            console.error("Invalid id for saveReadable:", req.body.id);
            res.status(400).json({ error: "Invalid parameter: id must be a number" });
            return;
        }

        try {
            db.run(
                'UPDATE expression SET readable = ?, readable_at = ? WHERE id = ?',
                [req.body.content, (new Date()).toISOString(), expressionId],
                function(err) { 
                    if (err) {
                        console.error(`Error : ${err.message} on processing readable #${expressionId}`);
                        sendDbError(res, err, "Database error in saveReadable");
                    } else if (this.changes === 0) {
                        console.warn(`No rows updated for saveReadable on expression #${expressionId}. It might not exist.`);
                        res.status(404).json({ error: `Expression with id ${expressionId} not found for saving readable content.` });
                    }
                    else {
                        const byteSize = Buffer.from(req.body.content).length;
                        console.log(`Saved ${byteSize} bytes from readable #${expressionId}`);
                        res.json(true);
                    }
                }
            )
        } catch (err) { 
            console.error(`Exception in saveReadable for expression #${expressionId}:`, err);
            sendDbError(res, err, "Server exception during saveReadable");
        }
    }),

    /**
     * API Route: POST /api/deleteExpression
     * Supprime une ou plusieurs expressions dans une transaction (withTransaction), et répond après
     * sa validation. Un seul DELETE, sur expression : contenus tagués, médias, liens et paragraphes
     * partent par les cascades du schéma. Celles de taggedcontent, media et expressionlink sont
     * contrôlées d'abord ; s'il en manque une, rien n'est supprimé (409). Après le DELETE, aucune
     * ligne de ces trois tables ne doit plus désigner une expression supprimée, sinon tout est annulé.
     * @param {object} req - L'objet requête Express. `req.body.id` : un identifiant ou un tableau
     * non vide d'identifiants ; `req.body.dryRun` : true pour le seul décompte, sans rien écrire.
     * @param {object} res - L'objet réponse Express. Retourne `{deleted, taggedContentDeleted}`, le
     * nombre d'expressions trouvées et celui de leurs contenus tagués. 400 pour une désignation ou
     * un dryRun mal formés, 404 si aucune expression ne correspond, 409 sans les cascades, 503 si un
     * autre processus tient la base au-delà de DB_BUSY_TIMEOUT_MS, 500 sinon.
     */
    deleteExpression: (req, res) => dbCheck(res, () => {
        if (req.body.id === undefined) {
            console.error("Missing id for deleteExpression");
            res.status(400).json({ error: "Missing required parameter: id" });
            return;
        }
        // Un entier strictement positif, ou un tableau non vide de tels entiers
        const ids = Array.isArray(req.body.id) ? req.body.id.map(positiveId) : [positiveId(req.body.id)];
        if (ids.length === 0 || ids.includes(null)) {
            console.error("Invalid id(s) for deleteExpression:", req.body.id);
            res.status(400).json({ error: "Invalid parameter: id must be a positive integer or a non-empty array of positive integers" });
            return;
        }
        // Un décompte demandé par autre chose qu'un booléen n'est jamais lu comme une suppression
        if (req.body.dryRun !== undefined && typeof req.body.dryRun !== 'boolean') {
            console.error("Invalid dryRun for deleteExpression:", req.body.dryRun);
            res.status(400).json({ error: "Invalid parameter: dryRun must be a boolean" });
            return;
        }
        const dryRun = req.body.dryRun === true;
        const idPlaceholders = placeholders(ids);

        withTransaction(req, async ({ run, get, all }) => {
            // E4 : sans cascade sur l'une de ces clés, le DELETE échouerait, ou laisserait des
            // lignes orphelines si la clé n'est pas déclarée
            const withoutCascade = [];
            for (const [table, columns] of Object.entries(EXPRESSION_DEPENDENTS)) {
                const keys = await all(`PRAGMA foreign_key_list(${table})`);
                const cascades = column => keys.some(key => key.from === column && key.table.toLowerCase() === 'expression' && key.on_delete === 'CASCADE');
                if (!columns.every(cascades)) withoutCascade.push(table);
            }
            if (withoutCascade.length > 0) {
                return { status: 409, body: { error: `Deletion refused: the foreign keys of ${withoutCascade.join(', ')} to expression are not ON DELETE CASCADE` } };
            }

            const counted = await get(`SELECT COUNT(*) AS n FROM expression WHERE id IN (${idPlaceholders})`, ids);
            if (counted.n === 0) {
                return { status: 404, body: { error: "No expression matches the given id(s)" } };
            }
            const tagged = await get(`SELECT COUNT(*) AS n FROM taggedcontent WHERE expression_id IN (${idPlaceholders})`, ids);
            const counts = { deleted: counted.n, taggedContentDeleted: tagged.n };
            if (dryRun) {
                return { status: 200, body: counts };
            }

            await run(`DELETE FROM expression WHERE id IN (${idPlaceholders})`, ids);
            for (const [table, columns] of Object.entries(EXPRESSION_DEPENDENTS)) {
                const where = columns.map(column => `${column} IN (${idPlaceholders})`).join(' OR ');
                const left = await get(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`, columns.flatMap(() => ids));
                if (left.n > 0) {
                    throw new Error(`${left.n} row(s) of ${table} still point to a deleted expression`);
                }
            }
            console.log(`Deleted ${counts.deleted} expression(s) and ${counts.taggedContentDeleted} tagged content(s)`);
            return { status: 200, body: counts };
        }).then(
            // La connexion de la transaction est fermée : la réponse part après la dernière instruction
            ({ status, body }) => res.status(status).json(body),
            err => sendDbError(res, err, "Database error in deleteExpression")
        );
    }),

    getTags: (req, res) => dbCheck(res, () => {
        const db = req.db
        if (!req.query.landId) {
            console.error("Missing landId for getTags");
            res.status(400).json({ error: "Missing required parameter: landId" });
            return;
        }
        const landId = parseInt(req.query.landId);
        if (isNaN(landId)) {
            console.error("Invalid landId for getTags:", req.query.landId);
            res.status(400).json({ error: "Invalid parameter: landId must be a number" });
            return;
        }

        const buildTagTree = rows => {
            const tree = []
            const lookup = {}
            rows.forEach((r) => {
                lookup[r.id] = { ...r, children: [] , expanded: true }; 
            })
            rows.forEach((r) => {
                if (r.parent_id !== null && lookup[r.parent_id]) { 
                    lookup[r.parent_id].children.push(lookup[r.id])
                } else {
                    tree.push(lookup[r.id])
                }
            })
            return tree
        }

        const sql = `WITH RECURSIVE tagPath(id, name, path, parent_id, sorting, color, land_id_rec) AS (
            SELECT id, name, name, parent_id, sorting, color, land_id
            FROM tag
            WHERE parent_id IS NULL AND land_id = ?
            UNION ALL
            SELECT t.id, t.name, tp.path || ' / ' || t.name, t.parent_id, t.sorting, t.color, t.land_id
            FROM tag AS t
            JOIN tagPath AS tp ON t.parent_id = tp.id
            WHERE t.land_id = ?
        )
        SELECT t.*, tp.path FROM tag AS t JOIN tagPath AS tp ON tp.id = t.id WHERE t.land_id = ? ORDER BY t.parent_id, t.sorting`;


        db.all(sql, [landId, landId, landId], (err, rows) => { 
            if (err) {
                console.error("Error in getTags query:", err.message);
                sendDbError(res, err, "Database error in getTags");
            } else {
                res.json(buildTagTree(rows || []));
            }
        })
    }),

    setTags: (req, res) => dbCheck(res, () => {
        const db = req.db
        if (!req.body.landId || !req.body.tags) {
            console.error("Missing landId or tags for setTags");
            res.status(400).json({ error: "Missing required parameters: landId and tags" });
            return;
        }
        const landId = parseInt(req.body.landId);
        if (isNaN(landId)) {
            console.error("Invalid landId for setTags:", req.body.landId);
            res.status(400).json({ error: "Invalid parameter: landId must be a number" });
            return;
        }

        db.all('SELECT id FROM tag WHERE land_id = ?', [landId], (err, currentDbRows) => {
            if (err) {
                console.error("Error fetching current tags in setTags:", err.message);
                sendDbError(res, err, "Database error fetching current tags");
                return;
            }

            // Préparées une fois la lecture faite : une lecture refusée ne laisse aucune instruction
            // préparée, qui empêcherait la fermeture de la connexion (SQLITE_BUSY)
            const insert = db.prepare("INSERT INTO tag (land_id, parent_id, name, sorting, color) VALUES (?, ?, ?, ?, ?)")
            const update = db.prepare("UPDATE tag SET parent_id = ?, name = ?, sorting = ?, color = ? WHERE id = ?")
            const remove = db.prepare("DELETE FROM tag WHERE id = ?")

            const prevIndex = currentDbRows.map(row => row.id)
            let nextIndex = [] // Doit être let pour être modifiable
            
            const processTagsRecursive = (tags, parentId) => {
                tags.forEach((tag, index) => {
                    let currentTagId = tag.id; 
                    const tagData = [
                        landId,
                        parentId,
                        tag.name,
                        index, 
                        tag.color
                    ];

                    if (currentTagId && prevIndex.includes(currentTagId)) { 
                        update.run([...tagData.slice(1), currentTagId], function(updateErr) { 
                            if (updateErr) console.error("Error updating tag:", updateErr.message, tag);
                        });
                        nextIndex.push(currentTagId);
                    } else { 
                        insert.run(tagData, function(insertErr) {
                            if (insertErr) console.error("Error inserting tag:", insertErr.message, tag);
                            else if (this.lastID) {
                                currentTagId = this.lastID; // Mettre à jour currentTagId pour les enfants
                                nextIndex.push(this.lastID);
                            }
                        });
                    }
                    if (tag.children && tag.children.length > 0) {
                        processTagsRecursive(tag.children, currentTagId); 
                    }
                });
            };
            
            db.serialize(() => {
                db.run("BEGIN TRANSACTION");
                processTagsRecursive(req.body.tags, null);

                insert.finalize(err => { if(err) console.error("Finalize insert error:", err.message)});
                update.finalize(err => { if(err) console.error("Finalize update error:", err.message)});

                const deletions = prevIndex.filter(id => !nextIndex.includes(id));
                deletions.forEach(id => {
                    remove.run([id], function(removeErr) {
                        if (removeErr) console.error("Error removing tag:", removeErr.message, id);
                    });
                });
                remove.finalize(err => { if(err) console.error("Finalize remove error:", err.message)});
                
                db.run("COMMIT", commitErr => {
                    if (commitErr) {
                        console.error("Error committing setTags transaction:", commitErr.message);
                        db.run("ROLLBACK"); 
                        sendDbError(res, commitErr, "Database error committing tags");
                    } else {
                        res.json(true);
                    }
                });
            });
        })
    }),

    updateTag: (req, res) => dbCheck(res, () => {
        const db = req.db
        if (!req.body.id || req.body.name === undefined || req.body.color === undefined) { 
            console.error("Missing parameters for updateTag");
            res.status(400).json({ error: "Missing required parameters: id, name, and color" });
            return;
        }
        const tagId = parseInt(req.body.id);
        if (isNaN(tagId)) {
            console.error("Invalid id for updateTag:", req.body.id);
            res.status(400).json({ error: "Invalid parameter: id must be a number" });
            return;
        }

        const sql = `UPDATE tag SET name  = ?, color = ? WHERE id = ?`
        db.run(sql, [req.body.name, req.body.color, tagId], function(err) {
            if (err) {
                console.error("Error in updateTag query:", err.message);
                sendDbError(res, err, "Database error in updateTag");
            } else if (this.changes === 0) {
                console.warn(`No tag found with id ${tagId} to update.`);
                res.status(404).json({ error: `Tag with id ${tagId} not found.` });
            }
            else {
                res.json(true);
            }
        })
    }),

    getTaggedContent: (req, res) => dbCheck(res, () => {
        const db = req.db
        let sql, params = [];
        let hasKeyParam = false;

        if ('expressionId' in req.query) {
            const expressionId = parseInt(req.query.expressionId);
            if (isNaN(expressionId)) {
                res.status(400).json({ error: "Invalid parameter: expressionId must be a number" }); return;
            }
            sql = `SELECT tc.* FROM taggedContent tc JOIN tag t ON t.id = tc.tag_id WHERE tc.expression_id = ?`;
            params.push(expressionId);
            hasKeyParam = true;
        } else if ('landId' in req.query) {
            const landId = parseInt(req.query.landId);
            if (isNaN(landId)) {
                res.status(400).json({ error: "Invalid parameter: landId must be a number" }); return;
            }
            sql = `SELECT tc.* FROM taggedContent AS tc JOIN expression AS e ON e.id = tc.expression_id JOIN tag t ON t.id = tc.tag_id WHERE e.land_id = ?`;
            params.push(landId);
            hasKeyParam = true;
        }
        
        if (!hasKeyParam) {
            res.status(400).json({ error: "Missing required parameter: expressionId or landId" });
            return;
        }

        if ('tagId' in req.query) {
            const tagId = parseInt(req.query.tagId);
            if (isNaN(tagId)) {
                res.status(400).json({ error: "Invalid parameter: tagId must be a number" }); return;
            }
            sql += ` AND t.id = ?`;
            params.push(tagId);
        }

        // Dans l'ordre des identifiants : sans ORDER BY, l'ordre serait celui du plan de requête
        sql += ` ORDER BY tc.id`;

        db.all(sql, params, (err, rows) => {
            if (err) {
                console.error("Error in getTaggedContent query:", err.message);
                sendDbError(res, err, "Database error in getTaggedContent");
            } else {
                res.json(rows || []);
            }
        })
    }),

    deleteTaggedContent: (req, res) => dbCheck(res, () => {
        const db = req.db
        if (req.body.id === undefined) {
            console.error("Missing id for deleteTaggedContent");
            res.status(400).json({ error: "Missing required parameter: id" });
            return;
        }
        // Un seul identifiant : un tableau est refusé, il ne se lit plus comme son premier élément
        const taggedContentId = positiveId(req.body.id);
        if (taggedContentId === null) {
            console.error("Invalid id for deleteTaggedContent:", req.body.id);
            res.status(400).json({ error: "Invalid parameter: id must be a positive integer" });
            return;
        }

        const sql = `DELETE FROM taggedContent WHERE id = ?`
        db.run(sql, [taggedContentId], function(err) {
            if (err) {
                console.error("Error in deleteTaggedContent query:", err.message);
                sendDbError(res, err, "Database error in deleteTaggedContent");
            } else if (this.changes === 0) {
                console.warn(`No taggedContent found with id ${taggedContentId} to delete.`);
                res.status(404).json({ error: `TaggedContent with id ${taggedContentId} not found.` });
            }
             else {
                res.json(true);
            }
        })
    }),

    setTaggedContent: (req, res) => dbCheck(res, () => {
        const db = req.db
        const { tagId, expressionId, text, start, end } = req.body;
        if (tagId === undefined || expressionId === undefined || text === undefined || start === undefined || end === undefined) {
            console.error("Missing parameters for setTaggedContent:", req.body);
            res.status(400).json({ error: "Missing required parameters: tagId, expressionId, text, start, end" });
            return;
        }
        const pTagId = parseInt(tagId);
        const pExpressionId = parseInt(expressionId);
        const pStart = parseInt(start);
        const pEnd = parseInt(end);

        if (isNaN(pTagId) || isNaN(pExpressionId) || isNaN(pStart) || isNaN(pEnd)) {
            console.error("Invalid numeric parameters for setTaggedContent:", req.body);
            res.status(400).json({ error: "Invalid parameters: tagId, expressionId, start, end must be numeric" });
            return;
        }

        const sql = 'INSERT INTO taggedContent (tag_id, expression_id, `text`,  from_char, to_char) VALUES (?, ?, ?, ?, ?)'
        db.run(sql, [pTagId, pExpressionId, text, pStart, pEnd], function(err) { 
            if (err) {
                console.error("Error in setTaggedContent query:", err.message);
                sendDbError(res, err, "Database error in setTaggedContent");
            } else {
                res.status(201).json({ id: this.lastID, message: "Tagged content created successfully" });
            }
        })
    }),

    updateTagContent: (req, res) => dbCheck(res, () => {
        const db = req.db
        const { contentId, tagId, text } = req.body;
        if (contentId === undefined || tagId === undefined || text === undefined) {
            console.error("Missing parameters for updateTagContent:", req.body);
            res.status(400).json({ error: "Missing required parameters: contentId, tagId, text" });
            return;
        }
        const pContentId = parseInt(contentId);
        const pTagId = parseInt(tagId);

        if (isNaN(pContentId) || isNaN(pTagId)) {
            console.error("Invalid numeric parameters for updateTagContent:", req.body);
            res.status(400).json({ error: "Invalid parameters: contentId and tagId must be numeric" });
            return;
        }

        const sql = `UPDATE taggedContent SET tag_id = ?, text = ? WHERE id = ?`
        db.run(sql, [pTagId, text, pContentId], function(err) {
            if (err) {
                console.error("Error in updateTagContent query:", err.message);
                sendDbError(res, err, "Database error in updateTagContent");
            } else if (this.changes === 0) {
                console.warn(`No taggedContent found with id ${pContentId} to update.`);
                res.status(404).json({ error: `TaggedContent with id ${pContentId} not found.` });
            }
            else {
                res.json(true);
            }
        })
    }),

    deleteMedia: (req, res) => dbCheck(res, () => {
        const db = req.db
        if (!req.body.url || !req.body.expressionId) {
            console.error("Missing url or expressionId for deleteMedia:", req.body);
            res.status(400).json({ error: "Missing required parameters: url and expressionId" });
            return;
        }
        const expressionId = parseInt(req.body.expressionId);
        if (isNaN(expressionId)) {
            console.error("Invalid expressionId for deleteMedia:", req.body.expressionId);
            res.status(400).json({ error: "Invalid parameter: expressionId must be a number" });
            return;
        }

        db.run('DELETE FROM media WHERE url = ? AND expression_id = ?', [req.body.url, expressionId], function(err) {
            if (err) {
                console.error("Error in deleteMedia query:", err.message);
                sendDbError(res, err, "Database error in deleteMedia");
            } else if (this.changes === 0) {
                console.warn(`No media found with url ${req.body.url} for expression ${expressionId} to delete.`);
                res.status(404).json({ error: `Media not found for deletion.` });
            }
            else {
                res.json(true);
            }
        })
    })
}

export default DataQueries
