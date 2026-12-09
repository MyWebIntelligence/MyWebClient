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
import { engineTimestamp, realignTaggedContent, resolvePosition, validateTagFields, validateTagTree } from "./annotationRules.js"

// La base de chaque requête est `req.db`, posée par le middleware selectDatabase de databases.js
// d'après l'en-tête X-MWI-Database : la connexion de la base que la requête nomme, partagée par
// les seules requêtes qui nomment la même base. Les routes de lecture et deleteTaggedContent s'en
// servent ; les autres écritures d'annotation, jamais : withTransaction (databases.js) leur ouvre
// une connexion propre sur le même fichier (`req.dbPath`), une transaction à la fois par fichier.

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

// Tables dont une ligne dépend d'un tag, et leurs colonnes qui le désignent : une suppression de
// tag compte sur la cascade de chacune de ces clés pour emporter ses sous-tags et leurs contenus
// tagués (CLI-030).
const TAG_DEPENDENTS = {
    tag: ['parent_id'],
    taggedcontent: ['tag_id'],
}

// Un nœud de l'arbre des tags sans identifiant (absent ou null) est une création ; tout autre
// identifiant, 0 ou "" compris, désigne un tag existant (règle de validateTagTree)
const isNewTag = node => node.id === undefined || node.id === null

/**
 * Parcourt un arbre de tags validé en préordre : un nœud, puis ses enfants, dans l'ordre de
 * l'arbre ; sans récursion, comme validateTagTree. Chaque étape rend `{node, index, parent}`, où
 * `index` est le rang du nœud parmi ses frères et `parent` l'étape de son parent (null au premier
 * niveau). Les enfants d'un nœud ne sont lus qu'une fois son étape traitée : le traitement peut
 * poser sur l'étape ce que ses enfants liront, l'identifiant d'un tag inséré par exemple.
 * @param {Array} tags - L'arbre : la liste des tags de premier niveau.
 */
function* tagNodes(tags) {
    const pending = []
    const push = (list, parent) => {
        for (let index = list.length - 1; index >= 0; index -= 1) {
            pending.push({ node: list[index], index, parent })
        }
    }
    push(tags, null)
    while (pending.length > 0) {
        const entry = pending.pop()
        yield entry
        if (Array.isArray(entry.node.children)) {
            push(entry.node.children, entry)
        }
    }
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

    /**
     * API Route: POST /api/readable
     * Enregistre le texte lisible d'une expression dans une transaction (withTransaction), et
     * répond après sa validation. Avant toute connexion : l'identifiant est présent et numérique,
     * le contenu est présent et est une chaîne, vide permise. Puis, sur la connexion de la
     * transaction, qui attend son tour dans la file du fichier, et jamais sur la connexion
     * partagée : le texte s'écrit avec readable_at, l'heure locale sous la forme qu'écrit le moteur
     * (engineTimestamp, annotationRules.js) ; une expression absente répond 404. Les contenus
     * tagués de l'expression se lisent ensuite et se recalent sur le nouveau texte
     * (realignTaggedContent, E2) : chacun garde ses bornes si elles redonnent son texte, sinon
     * prend l'occurrence unique de son texte, sinon -1 et -1 ; seules les bornes qui changent
     * s'écrivent. La pertinence de l'expression, que le moteur calcule sur le texte lisible, n'est
     * pas recalculée : la réponse le dit.
     * @param {object} req - L'objet requête Express. `req.body` : `{id, content}`.
     * @param {object} res - L'objet réponse Express. Retourne `{saved: true, relevanceStale: true,
     * unmatchedTaggedContent}`, les identifiants des contenus tagués de l'expression dont la
     * position est inconnue (-1 et -1) après le recalage, dans l'ordre des identifiants. 400 pour
     * un paramètre absent, un identifiant non numérique ou un contenu qui n'est pas une chaîne ;
     * 404 si l'expression n'existe pas ; 503 si un autre processus tient la base au-delà de
     * DB_BUSY_TIMEOUT_MS, 500 sinon.
     */
    saveReadable: (req, res) => dbCheck(res, () => {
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
        // Un contenu qui n'est pas une chaîne s'écrivait, puis arrêtait le processus (E7)
        const content = req.body.content;
        if (typeof content !== 'string') {
            console.error("Invalid content for saveReadable:", typeof content);
            res.status(400).json({ error: "Invalid parameter: content must be a string" });
            return;
        }

        withTransaction(req, async ({ run, all }) => {
            const { changes } = await run('UPDATE expression SET readable = ?, readable_at = ? WHERE id = ?', [content, engineTimestamp(new Date()), expressionId]);
            if (changes === 0) {
                console.warn(`No rows updated for saveReadable on expression #${expressionId}. It might not exist.`);
                return { status: 404, body: { error: `Expression with id ${expressionId} not found for saving readable content.` } };
            }
            const rows = await all('SELECT id, text, from_char, to_char FROM taggedcontent WHERE expression_id = ? ORDER BY id', [expressionId]);
            const { updates, unmatched } = realignTaggedContent(content, rows);
            for (const { id, start, end } of updates) {
                await run('UPDATE taggedcontent SET from_char = ?, to_char = ? WHERE id = ?', [start, end, id]);
            }
            return { status: 200, body: { saved: true, relevanceStale: true, unmatchedTaggedContent: unmatched } };
        }).then(
            // La connexion de la transaction est fermée : la réponse part après la dernière instruction
            ({ status, body }) => res.status(status).json(body),
            err => sendDbError(res, err, "Database error in saveReadable")
        );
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
     * nombre d'expressions trouvées et celui de leurs contenus tagués. 400 pour une désignation
     * absente ou mal formée, ou un dryRun qui n'est pas un booléen, 404 si aucune expression ne
     * correspond, 409 sans les cascades, 503 si un autre processus tient la base au-delà de
     * DB_BUSY_TIMEOUT_MS, 500 sinon, et si une ligne dépendante reste après le DELETE.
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

    /**
     * API Route: GET /api/tags
     * Rend l'arbre des tags d'un land, lu sur la connexion partagée : les racines, puis sous chaque
     * tag ses enfants, dans l'ordre de `sorting` puis des identifiants. Les tags du land qu'aucune
     * racine n'atteint (parent absent, parent d'un autre land, cycle) viennent au premier niveau,
     * après les racines, sans parent : l'arbre que l'interface renvoie à POST /api/tags les porte
     * alors tous.
     * @param {object} req - L'objet requête Express. `req.query.landId` : le land.
     * @param {object} res - L'objet réponse Express. Retourne la liste des tags de premier niveau,
     * chacun `{id, land_id, parent_id, name, sorting, color, path, children, expanded}`, où `path`
     * joint les noms depuis la racine par ` / ` (le seul nom d'un tag remonté au premier niveau),
     * `parent_id` est null au premier niveau et `expanded` vaut true. 400 pour un landId absent ou
     * non numérique ; 503 si un autre processus tient la base au-delà de DB_BUSY_TIMEOUT_MS, 500
     * sinon.
     */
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

        // Les tags du land qu'aucune racine n'atteint (cycle, parent absent, parent d'un autre land)
        // viennent au premier niveau, après les racines, sans parent : l'arbre que l'interface
        // renvoie les porte alors tous, et son enregistrement leur donne le parent qu'il montre.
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
        SELECT id, land_id, parent_id, name, sorting, color, path FROM (
            SELECT t.id, t.land_id, t.parent_id, t.name, t.sorting, t.color, tp.path, 0 AS unreached
            FROM tag AS t JOIN tagPath AS tp ON tp.id = t.id WHERE t.land_id = ?
            UNION ALL
            SELECT t.id, t.land_id, NULL, t.name, t.sorting, t.color, t.name, 1
            FROM tag AS t WHERE t.land_id = ? AND t.id NOT IN (SELECT id FROM tagPath)
        ) ORDER BY parent_id, unreached, sorting, id`;


        db.all(sql, [landId, landId, landId, landId], (err, rows) => {
            if (err) {
                console.error("Error in getTags query:", err.message);
                sendDbError(res, err, "Database error in getTags");
            } else {
                res.json(buildTagTree(rows || []));
            }
        })
    }),

    /**
     * API Route: POST /api/tags
     * Enregistre l'arbre des tags d'un land dans une transaction (withTransaction), et répond après
     * sa validation. L'arbre passe par validateTagTree (annotationRules.js) : les règles de
     * structure d'abord, avant toute connexion, puis dans la transaction les règles de champ, avec
     * les noms et couleurs stockés des tags du land. Comme pour POST /api/updateTag, un nom ou une
     * couleur égal à la valeur stockée du tag de même identifiant passe sans contrôle ; un tag neuf
     * et une valeur qui change sont contrôlés. Si l'arbre enfreint une règle, rien n'est écrit
     * (400). L'arbre doit aussi porter exactement les identifiants des tags du land, ni plus ni
     * moins, sinon rien n'est écrit (409) : un tag absent de l'arbre n'est plus supprimé (CLI-030),
     * et un identifiant étranger au land n'est ni recréé ni modifié. Un nœud sans identifiant est
     * une création. Les nœuds s'écrivent en séquence, un nœud avant ses enfants : UPDATE d'un tag
     * existant, INSERT d'un tag neuf, dont l'identifiant devient le parent de ses enfants
     * (CLI-031). Aucun DELETE. Limite : un arbre périmé qui porte les mêmes identifiants réécrit
     * encore noms, couleurs, parents et rangs.
     * @param {object} req - L'objet requête Express. `req.body.landId` : le land ; `req.body.tags` :
     * la liste des tags de premier niveau, chacun `{id, name, color, children}`, `id` absent ou null
     * pour une création.
     * @param {object} res - L'objet réponse Express. Retourne `true` après la validation. 400 pour un
     * paramètre absent ou un landId non numérique, et, avec `errors`, les erreurs de
     * validateTagTree, 20 au plus, pour un arbre qui enfreint une règle ; 409 si l'arbre
     * ne porte pas exactement les tags du land, avec `missing`, les tags du land absents de
     * l'arbre, et `unknown`, les identifiants de l'arbre étrangers au land ; 503 si un autre
     * processus tient la base au-delà de DB_BUSY_TIMEOUT_MS, 500 sinon.
     */
    setTags: (req, res) => dbCheck(res, () => {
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
        const tags = req.body.tags;
        // Les règles de structure seules : les règles de champ attendent les valeurs stockées
        const structureErrors = validateTagTree(tags, null);
        if (structureErrors.length > 0) {
            console.error(`Invalid tag tree for setTags: ${structureErrors.length} error(s)`);
            res.status(400).json({ error: "Invalid tag tree", errors: structureErrors });
            return;
        }

        withTransaction(req, async ({ run, all }) => {
            const rows = await all('SELECT id, name, color FROM tag WHERE land_id = ? ORDER BY id', [landId]);
            const errors = validateTagTree(tags, new Map(rows.map(row => [row.id, row])));
            if (errors.length > 0) {
                console.error(`Invalid tag tree for setTags: ${errors.length} error(s)`);
                return { status: 400, body: { error: "Invalid tag tree", errors } };
            }
            const known = rows.map(row => row.id);
            const given = [];
            for (const { node } of tagNodes(tags)) {
                if (!isNewTag(node)) given.push(node.id);
            }
            const knownIds = new Set(known);
            const givenIds = new Set(given);
            const missing = known.filter(id => !givenIds.has(id));
            const unknown = given.filter(id => !knownIds.has(id));
            if (missing.length > 0 || unknown.length > 0) {
                return { status: 409, body: { error: "The tree does not carry exactly the tags of the land: reload it", missing, unknown } };
            }

            // Un nœud avant ses enfants : l'identifiant de chaque tag est connu quand ses enfants
            // s'écrivent
            for (const entry of tagNodes(tags)) {
                const { node, index, parent } = entry;
                const parentId = parent === null ? null : parent.id;
                if (isNewTag(node)) {
                    entry.id = (await run('INSERT INTO tag (land_id, parent_id, name, sorting, color) VALUES (?, ?, ?, ?, ?)', [landId, parentId, node.name, index, node.color])).lastID;
                } else {
                    await run('UPDATE tag SET parent_id = ?, name = ?, sorting = ?, color = ? WHERE id = ?', [parentId, node.name, index, node.color, node.id]);
                    entry.id = node.id;
                }
            }
            return { status: 200, body: true };
        }).then(
            // La connexion de la transaction est fermée : la réponse part après la dernière instruction
            ({ status, body }) => res.status(status).json(body),
            err => sendDbError(res, err, "Database error in setTags")
        );
    }),

    /**
     * API Route: POST /api/updateTag
     * Renomme et recolore un tag dans une transaction (withTransaction), et répond après sa
     * validation : le nom et la couleur stockés se lisent sur la connexion de la transaction, qui
     * attend son tour dans la file du fichier, et jamais sur la connexion partagée. Un tag absent
     * répond 404. Nom et couleur passent ensuite par validateTagFields (annotationRules.js), mais
     * seul un champ qui change est contrôlé : une valeur égale à celle qu'a le tag passe telle
     * quelle, pour qu'un nom ou une couleur qu'une version antérieure a laissés invalides se
     * réparent un champ à la fois. Une valeur qui change et enfreint une règle fait refuser
     * l'écriture (400). La couleur s'enregistre telle qu'elle est reçue.
     * @param {object} req - L'objet requête Express. `req.body` : `{id, name, color}`.
     * @param {object} res - L'objet réponse Express. Retourne `true`. 400 pour un paramètre absent ou
     * mal formé, avec `errors` pour le nom et la couleur ; 404 si le tag n'existe pas, avant tout
     * contrôle des champs ; 503 si un autre processus tient la base au-delà de DB_BUSY_TIMEOUT_MS,
     * 500 sinon.
     */
    updateTag: (req, res) => dbCheck(res, () => {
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

        withTransaction(req, async ({ run, get }) => {
            const stored = await get('SELECT name, color FROM tag WHERE id = ?', [tagId]);
            if (!stored) {
                console.warn(`No tag found with id ${tagId} to update.`);
                return { status: 404, body: { error: `Tag with id ${tagId} not found.` } };
            }
            // Chaque règle porte le nom de son champ
            const errors = validateTagFields({ name: req.body.name, color: req.body.color })
                .filter(error => req.body[error.rule] !== stored[error.rule]);
            if (errors.length > 0) {
                console.error("Invalid fields for updateTag:", errors.map(error => error.rule).join(", "));
                return { status: 400, body: { error: "Invalid tag fields", errors } };
            }

            await run('UPDATE tag SET name = ?, color = ? WHERE id = ?', [req.body.name, req.body.color, tagId]);
            return { status: 200, body: true };
        }).then(
            // La connexion de la transaction est fermée : la réponse part après la dernière instruction
            ({ status, body }) => res.status(status).json(body),
            err => sendDbError(res, err, "Database error in updateTag")
        );
    }),

    /**
     * API Route: POST /api/deleteTag
     * Supprime un tag, ses sous-tags et leurs contenus tagués dans une transaction
     * (withTransaction), et répond après sa validation. Un seul DELETE, sur le tag désigné :
     * sous-tags et contenus tagués partent par les cascades du schéma. Celles de tag.parent_id et
     * de taggedcontent.tag_id sont contrôlées d'abord ; s'il en manque une, rien n'est supprimé
     * (409). Le tag doit porter le nom que l'interface montre, comparé tel quel : un identifiant
     * repris par un autre tag après une suppression (la table tag n'a pas AUTOINCREMENT) fait
     * refuser le décompte comme la suppression (409). Le sous-arbre se lit par une requête
     * récursive, à toute profondeur : ce sont les tags que la cascade emporte. Après le DELETE,
     * aucune ligne de tag ni de taggedcontent ne doit plus désigner un tag du sous-arbre, sinon tout
     * est annulé.
     * @param {object} req - L'objet requête Express. `req.body.id` : l'identifiant du tag ;
     * `req.body.name` : son nom, tel que l'interface le montre ; `req.body.dryRun` : true pour le
     * seul décompte, sans rien écrire.
     * @param {object} res - L'objet réponse Express. Retourne `{deletedTags, deletedTaggedContent}`,
     * le nombre de tags du sous-arbre, le tag désigné compris, et celui de leurs contenus tagués.
     * 400 pour un identifiant ou un nom absents ou mal formés, ou un dryRun qui n'est pas un
     * booléen, 404 si le tag n'existe pas, 409 sans les cascades ou si le tag porte un autre nom,
     * 503 si un autre processus tient la base au-delà de DB_BUSY_TIMEOUT_MS, 500 sinon, et si une
     * ligne du sous-arbre reste après le DELETE.
     */
    deleteTag: (req, res) => dbCheck(res, () => {
        if (req.body.id === undefined) {
            console.error("Missing id for deleteTag");
            res.status(400).json({ error: "Missing required parameter: id" });
            return;
        }
        // Un seul identifiant : un tableau est refusé, il ne se lit pas comme son premier élément
        const tagId = positiveId(req.body.id);
        if (tagId === null) {
            console.error("Invalid id for deleteTag:", req.body.id);
            res.status(400).json({ error: "Invalid parameter: id must be a positive integer" });
            return;
        }
        const name = req.body.name;
        if (name === undefined) {
            console.error("Missing name for deleteTag");
            res.status(400).json({ error: "Missing required parameter: name" });
            return;
        }
        if (typeof name !== 'string') {
            console.error("Invalid name for deleteTag:", name);
            res.status(400).json({ error: "Invalid parameter: name must be a string" });
            return;
        }
        // Un décompte demandé par autre chose qu'un booléen n'est jamais lu comme une suppression
        if (req.body.dryRun !== undefined && typeof req.body.dryRun !== 'boolean') {
            console.error("Invalid dryRun for deleteTag:", req.body.dryRun);
            res.status(400).json({ error: "Invalid parameter: dryRun must be a boolean" });
            return;
        }
        const dryRun = req.body.dryRun === true;

        withTransaction(req, async ({ run, get, all }) => {
            // E4 : sans cascade sur l'une de ces clés, le DELETE échouerait, ou laisserait des
            // sous-tags et des contenus tagués orphelins si la clé n'est pas déclarée
            const withoutCascade = [];
            for (const [table, columns] of Object.entries(TAG_DEPENDENTS)) {
                const keys = await all(`PRAGMA foreign_key_list(${table})`);
                const cascades = column => keys.some(key => key.from === column && key.table.toLowerCase() === 'tag' && key.on_delete === 'CASCADE');
                if (!columns.every(cascades)) withoutCascade.push(table);
            }
            if (withoutCascade.length > 0) {
                return { status: 409, body: { error: `Deletion refused: the foreign keys of ${withoutCascade.join(', ')} to tag are not ON DELETE CASCADE` } };
            }

            // UNION et non UNION ALL : un cycle de parent_id ne relance pas la récursion
            const subtree = (await all(`WITH RECURSIVE subtree(id) AS (
                SELECT id FROM tag WHERE id = ?
                UNION
                SELECT tag.id FROM tag JOIN subtree ON tag.parent_id = subtree.id
            )
            SELECT id FROM subtree ORDER BY id`, [tagId])).map(row => row.id);
            if (subtree.length === 0) {
                return { status: 404, body: { error: `Tag with id ${tagId} not found.` } };
            }
            const stored = (await get('SELECT name FROM tag WHERE id = ?', [tagId])).name;
            if (stored !== name) {
                return { status: 409, body: { error: `Tag with id ${tagId} is named ${JSON.stringify(stored)}, not ${JSON.stringify(name)}: reload the tags` } };
            }
            const subtreePlaceholders = placeholders(subtree);
            const tagged = await get(`SELECT COUNT(*) AS n FROM taggedcontent WHERE tag_id IN (${subtreePlaceholders})`, subtree);
            const counts = { deletedTags: subtree.length, deletedTaggedContent: tagged.n };
            if (dryRun) {
                return { status: 200, body: counts };
            }

            await run('DELETE FROM tag WHERE id = ?', [tagId]);
            for (const [table, columns] of Object.entries(TAG_DEPENDENTS)) {
                const where = columns.map(column => `${column} IN (${subtreePlaceholders})`).join(' OR ');
                const left = await get(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`, columns.flatMap(() => subtree));
                if (left.n > 0) {
                    throw new Error(`${left.n} row(s) of ${table} still point to a deleted tag`);
                }
            }
            console.log(`Deleted ${counts.deletedTags} tag(s) and ${counts.deletedTaggedContent} tagged content(s)`);
            return { status: 200, body: counts };
        }).then(
            // La connexion de la transaction est fermée : la réponse part après la dernière instruction
            ({ status, body }) => res.status(status).json(body),
            err => sendDbError(res, err, "Database error in deleteTag")
        );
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

    /**
     * API Route: POST /api/tagContent
     * Enregistre un contenu tagué, l'extrait `text` d'une expression marqué par un tag, dans une
     * transaction (withTransaction), et répond après sa validation. Avant toute connexion : les
     * paramètres sont présents, le texte est une chaîne non vide, les bornes sont numériques, ni
     * négatives ni inversées (start égal à end est admis). Puis une seule lecture, sur la connexion
     * de la transaction, qui attend son tour dans la file du fichier, et jamais sur la connexion
     * partagée, rend le land du tag, celui de l'expression et son texte lisible : le tag et
     * l'expression doivent exister et appartenir au même land. La position enregistrée est celle que
     * rend resolvePosition (annotationRules.js), en points de code : l'intervalle reçu s'il redonne
     * le texte dans le texte lisible enregistré, sinon l'occurrence unique du texte, sinon -1 et -1.
     * @param {object} req - L'objet requête Express. `req.body` : `{tagId, expressionId, text, start,
     * end}`, où start et end bornent l'extrait dans le texte lisible, en unités UTF-16, à titre
     * indicatif.
     * @param {object} res - L'objet réponse Express. Retourne 201 et `{id, message}`. 400 pour un
     * paramètre absent ou mal formé, un texte vide, des bornes négatives ou inversées, ou un tag et
     * une expression de deux lands ; 404 si le tag ou l'expression n'existe pas ; 503 si un autre
     * processus tient la base au-delà de DB_BUSY_TIMEOUT_MS, 500 sinon.
     */
    setTaggedContent: (req, res) => dbCheck(res, () => {
        const { tagId, expressionId, text, start, end } = req.body;
        if (tagId === undefined || expressionId === undefined || text === undefined || start === undefined || end === undefined) {
            console.error("Missing parameters for setTaggedContent:", req.body);
            res.status(400).json({ error: "Missing required parameters: tagId, expressionId, text, start, end" });
            return;
        }
        if (typeof text !== 'string' || text === '') {
            console.error("Invalid text for setTaggedContent:", req.body);
            res.status(400).json({ error: "Invalid parameter: text must be a non-empty string" });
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
        // Des bornes inversées s'enregistraient telles quelles (CLI-033)
        if (pStart < 0 || pEnd < 0 || pStart > pEnd) {
            console.error("Invalid bounds for setTaggedContent:", req.body);
            res.status(400).json({ error: "Invalid parameters: start and end must not be negative, and start must not exceed end" });
            return;
        }

        withTransaction(req, async ({ run, get }) => {
            // Des sous-requêtes : une ligne même quand le tag ou l'expression manque, pour dire lequel
            const found = await get(`SELECT
                (SELECT land_id FROM tag WHERE id = ?) AS tagLand,
                (SELECT land_id FROM expression WHERE id = ?) AS expressionLand,
                (SELECT readable FROM expression WHERE id = ?) AS readable`, [pTagId, pExpressionId, pExpressionId]);
            if (found.tagLand === null) {
                console.warn(`No tag found with id ${pTagId} for setTaggedContent.`);
                return { status: 404, body: { error: `Tag with id ${pTagId} not found.` } };
            }
            if (found.expressionLand === null) {
                console.warn(`No expression found with id ${pExpressionId} for setTaggedContent.`);
                return { status: 404, body: { error: `Expression with id ${pExpressionId} not found.` } };
            }
            if (found.tagLand !== found.expressionLand) {
                console.error(`Tag ${pTagId} and expression ${pExpressionId} belong to different lands`);
                return { status: 400, body: { error: `Tag with id ${pTagId} and expression with id ${pExpressionId} belong to different lands.` } };
            }

            const position = resolvePosition(found.readable, text, pStart, pEnd);
            const sql = 'INSERT INTO taggedContent (tag_id, expression_id, `text`,  from_char, to_char) VALUES (?, ?, ?, ?, ?)'
            const { lastID } = await run(sql, [pTagId, pExpressionId, text, position.start, position.end]);
            return { status: 201, body: { id: lastID, message: "Tagged content created successfully" } };
        }).then(
            // La connexion de la transaction est fermée : la réponse part après la dernière instruction
            ({ status, body }) => res.status(status).json(body),
            err => sendDbError(res, err, "Database error in setTaggedContent")
        );
    }),

    /**
     * API Route: POST /api/updateTagContent
     * Change le tag d'un contenu tagué, et rien d'autre, dans une transaction (withTransaction), et
     * répond après sa validation. Le texte de l'extrait reste la copie de son intervalle dans le
     * texte lisible : corriger un extrait, c'est le supprimer et le reposer, et un `text` reçu n'est
     * pas lu. Une seule lecture, sur la connexion de la transaction, et jamais sur la connexion
     * partagée, rend le land de l'expression du contenu tagué et celui du nouveau tag : tous deux
     * doivent exister, et être le même.
     * @param {object} req - L'objet requête Express. `req.body` : `{contentId, tagId}`.
     * @param {object} res - L'objet réponse Express. Retourne `true`. 400 pour un paramètre absent ou
     * non numérique, ou un tag d'un autre land ; 404 si le contenu tagué ou le tag n'existe pas ;
     * 503 si un autre processus tient la base au-delà de DB_BUSY_TIMEOUT_MS, 500 sinon.
     */
    updateTagContent: (req, res) => dbCheck(res, () => {
        const { contentId, tagId } = req.body;
        if (contentId === undefined || tagId === undefined) {
            console.error("Missing parameters for updateTagContent:", req.body);
            res.status(400).json({ error: "Missing required parameters: contentId, tagId" });
            return;
        }
        const pContentId = parseInt(contentId);
        const pTagId = parseInt(tagId);

        if (isNaN(pContentId) || isNaN(pTagId)) {
            console.error("Invalid numeric parameters for updateTagContent:", req.body);
            res.status(400).json({ error: "Invalid parameters: contentId and tagId must be numeric" });
            return;
        }

        withTransaction(req, async ({ run, get }) => {
            // Des sous-requêtes : une ligne même quand le contenu tagué ou le tag manque
            const found = await get(`SELECT
                (SELECT expression.land_id FROM taggedContent JOIN expression ON expression.id = taggedContent.expression_id WHERE taggedContent.id = ?) AS contentLand,
                (SELECT land_id FROM tag WHERE id = ?) AS tagLand`, [pContentId, pTagId]);
            if (found.contentLand === null) {
                console.warn(`No taggedContent found with id ${pContentId} to update.`);
                return { status: 404, body: { error: `TaggedContent with id ${pContentId} not found.` } };
            }
            if (found.tagLand === null) {
                console.warn(`No tag found with id ${pTagId} for updateTagContent.`);
                return { status: 404, body: { error: `Tag with id ${pTagId} not found.` } };
            }
            if (found.tagLand !== found.contentLand) {
                console.error(`Tag ${pTagId} and taggedContent ${pContentId} belong to different lands`);
                return { status: 400, body: { error: `Tag with id ${pTagId} and tagged content with id ${pContentId} belong to different lands.` } };
            }

            const sql = `UPDATE taggedContent SET tag_id = ? WHERE id = ?`
            await run(sql, [pTagId, pContentId]);
            return { status: 200, body: true };
        }).then(
            // La connexion de la transaction est fermée : la réponse part après la dernière instruction
            ({ status, body }) => res.status(status).json(body),
            err => sendDbError(res, err, "Database error in updateTagContent")
        );
    })
}

export default DataQueries
