// Fichier: client/src/app/Context.jsx
// Description: Ce fichier définit le contexte React principal de l'application (ConfigContext).
// Il gère l'état global de l'application frontend, y compris la connexion à la base de données,
// les données des "lands", expressions, domaines, tags, et les interactions utilisateur associées.
// Toutes les opérations de récupération et de modification de données transitent par ce contexte.

import React, {Component} from 'react'
import http, {setDatabase, setFailureHandler} from './http'
import qs from 'qs'
import {createDelay} from "./Util"

export const DEFAULT_RELEVANCE = 0
export const DEFAULT_DEPTH = 2

/**
 * Erreur à afficher pour une requête en échec : le statut, un message de l'interface qui reprend
 * le libellé que le serveur a rendu (champ `error`), et l'identifiant de la ligne de son journal
 * (champ `request_id`) quand il en rend un. Ni pile ni corps brut.
 * @param {Error} error - Le rejet d'axios.
 * @returns {{status: (number|null), message: string, requestId: (string|null)}} L'erreur.
 */
const describeFailure = error => {
    const response = error && error.response
    if (!response) {
        return {status: null, message: 'Le serveur ne répond pas : la requête n\'a pas abouti', requestId: null}
    }
    const data = response.data
    const label = data && typeof data.error === 'string' ? ` : ${data.error}` : ''
    return {
        status: response.status,
        message: `La requête a échoué (statut ${response.status})${label}`,
        requestId: data && typeof data.request_id === 'string' ? data.request_id : null,
    }
}

// Crée un contexte React qui sera utilisé par les composants pour accéder à l'état et aux fonctions.
export const Context = React.createContext()

/**
 * ConfigContext est un composant React de type Provider qui enveloppe l'application
 * et fournit l'état global et les fonctions pour interagir avec cet état.
 * Il gère la logique de récupération des données depuis l'API backend et met à jour l'état
 * en conséquence, rendant ces données accessibles à tous les composants enfants.
 * Chaque fonction qui émet une requête renvoie sa promesse : résolue une fois la réponse traitée
 * et les rechargements qu'elle enchaîne terminés, rejetée si l'une de ces requêtes échoue, sauf
 * le refus de connexion, que setDb traite (connectionError) avant de se résoudre. Sans requête à
 * émettre (identifiant null), elle renvoie une promesse déjà résolue. Les fonctions de filtre et
 * de pagination ne renvoient rien. Toute requête en échec, quel que soit son appelant, écrit
 * `lastError`, que le bandeau d'erreur affiche, et rabaisse les indicateurs de chargement.
 */
export class ConfigContext extends Component {
    constructor(props) {
        super(props)
        this.initialState = {
            isConnected: false,
            connecting: false,
            connectionError: false,
            isLoadingExpressions: false,
            lands: [],
            currentDomain: null,
            currentDomainTS: null,
            currentLand: null,
            expressions: [],
            currentExpression: null,
            currentExpressionTS: null,
            currentRelevance: DEFAULT_RELEVANCE,
            minRelevance: 0,
            maxRelevance: 0,
            currentDepth: DEFAULT_DEPTH,
            minDepth: 0,
            maxDepth: 0,
            resultCount: 0,
            pageCount: 0,
            currentPage: 1,
            resultsPerPage: 50,
            // Identifiant de tri que le serveur traduit : id, title, domain, relevance ou tags
            sortColumn: 'id',
            sortOrder: 1,
            tags: [],
            taggedContent: [],
            allTaggedContent: null,
            allTaggedContentTS: null,
            currentTagFilter: null,
            // Dernière requête en échec : {status, message, requestId}, ou null
            lastError: null
        }
        this.state = this.initialState
        // Numéro de la dernière demande de connexion (setDb) : la réponse d'une demande plus
        // ancienne, arrivée après celle d'une plus récente, ne change plus rien
        this.connectRequest = 0
    }

    componentDidMount() {
        setFailureHandler(this.reportFailure)
    }

    componentWillUnmount() {
        setFailureHandler(null)
    }

    // Requête en échec, signalée par http.js avant que son appelant n'en reçoive le rejet :
    // l'erreur s'affiche, et une connexion ou un chargement de liste ne reste pas en cours
    reportFailure = error => {
        this.setState({
            lastError: describeFailure(error),
            connecting: false,
            isLoadingExpressions: false,
        })
    }

    // Retourne un timestamp basé sur window.performance.now().
    ts = _ => Math.round(window.performance.now())

    // Temporisation du chargement de la page courante, distincte de celles des curseurs de filtre
    delayPage = createDelay()

    /**
     * Configure la base de données à utiliser.
     * Stocke le chemin de la base de données dans localStorage et tente de se connecter via l'API.
     * Met à jour l'état de connexion et charge les "lands" initiales si la connexion réussit.
     * Une fois la connexion acceptée, chaque requête désigne la base par le nom de fichier que le
     * serveur a résolu et rendu (`{ database }`), posé en en-tête X-MWI-Database par http.js ;
     * une connexion refusée ou une déconnexion retire cette désignation. Seule la dernière
     * demande compte : la suite d'une connexion
     * (en-tête, état, chargement des lands) ne s'applique que si aucune autre n'a été demandée
     * depuis.
     * @param {string} dbPath - Nom du fichier de la base, ou son chemin absolu sous DATA_ROOT.
     */
    setDb = dbPath => {
        const request = ++this.connectRequest
        const latest = () => request === this.connectRequest
        // L'état initial, copié et non modifié : la déconnexion le reprend tel quel
        this.setState({...this.initialState, connecting: true})
        setDatabase(null)

        if (dbPath) {
            localStorage.setItem('dbFile', dbPath.toString())
            return http.post('/api/connect', {db: dbPath.toString()}).then(res => {
                if (!latest()) {
                    return
                }
                // Le nom vient du serveur, qui a résolu la désignation : une saisie terminée par
                // « / » ou « /. » désigne ainsi la même base que son nom seul
                const database = res.data && res.data.database
                const connected = typeof database === 'string' && database !== ''
                let loading = Promise.resolve()
                if (connected) {
                    setDatabase(database)
                    loading = http.get(`/api/lands`).then(res => {
                        if (!latest()) {
                            return
                        }
                        this.setState({
                            connecting: false,
                            lands: res.data,
                            land: null,
                            expressions: [],
                            currentExpression: null,
                            tags: [],
                            taggedContent: [],
                            allTaggedContent: null,
                        })
                        // Une base sans land n'a rien d'autre à charger
                        if (res.data.length > 0) {
                            return this.getLand(res.data[0].id)
                        }
                    })
                } else {
                    this.setState({
                        isConnected: false,
                        connecting: false,
                        connectionError: true,
                    })
                }

                this.setState({
                    isConnected: connected,
                })
                return loading
            }, _ => {
                if (!latest()) {
                    return
                }
                // Connexion refusée par le serveur (base hors DATA_ROOT, absente, illisible, occupée)
                this.setState({
                    isConnected: false,
                    connecting: false,
                    connectionError: true,
                })
            })
        } else {
            localStorage.removeItem('dbFile')
            this.setState(this.initialState)
            return Promise.resolve()
        }
    }

    /**
     * Récupère les informations d'un "land" spécifique par son ID.
     * Met à jour l'état avec les détails du "land" courant, y compris les comptes d'expressions
     * et les plages de pertinence/profondeur, que la réponse du serveur porte.
     * Si le "land" change, réinitialise les filtres et la page, et recharge les expressions et
     * tags ; sinon, la page courante reste celle de l'état.
     * @param {number} id - L'ID du "land" à charger.
     */
    getLand = id => {
        if (id === null) {
            this.setState({
                currentDomain: null,
                currentLand: null,
                expressions: [],
                currentExpression: null,
                currentRelevance: DEFAULT_RELEVANCE,
                currentDepth: DEFAULT_DEPTH,
                resultCount: 0,
                pageCount: 0,
                currentPage: 1,
                tags: [],
                taggedContent: [],
                allTaggedContent: null,
            })
            return Promise.resolve()
        } else {
            const switchingLand = !(this.state.currentLand && (this.state.currentLand.id === id))
            const relevance = switchingLand ? DEFAULT_RELEVANCE : this.state.currentRelevance
            const depth = switchingLand ? DEFAULT_DEPTH : this.state.currentDepth

            const params = {
                id: id,
                minRelevance: relevance,
                maxDepth: depth,
            }

            return http.get(`/api/land?${qs.stringify(params)}`).then(res => {
                console.log(`Loaded land #${id}`)
                // Le serveur répond false pour un land que la base n'a plus : aucun land, aucune page
                const count = res.data ? res.data.expressionCount : 0
                this.setState({
                    currentDomain: null,
                    currentLand: res.data || null,
                    currentExpression: null,
                    resultCount: count,
                    pageCount: Math.ceil(count / this.state.resultsPerPage),
                    // Bornes des curseurs, calculées par le serveur pour ce land
                    minRelevance: res.data.minRelevance,
                    maxRelevance: res.data.maxRelevance,
                    minDepth: res.data.minDepth,
                    maxDepth: res.data.maxDepth,
                })

                if (switchingLand) {
                    this.setState({
                        currentRelevance: DEFAULT_RELEVANCE,
                        currentDepth: DEFAULT_DEPTH,
                        currentPage: 1,
                        taggedContent: [],
                        allTaggedContent: null,
                    })
                    return Promise.all([this.getExpressions(id), this.getTags(id)])
                }
            })
        }
    }

    /**
     * Récupère une page d'expressions pour un "land" donné, en fonction des filtres actuels
     * (pertinence, profondeur, tri, pagination).
     * Met à jour l'état avec la liste des expressions chargées.
     * @param {number} landId - L'ID du "land" pour lequel charger les expressions.
     */
    getExpressions = landId => {
        const params = {
            landId: landId,
            minRelevance: this.state.currentRelevance,
            maxDepth: this.state.currentDepth,
            offset: (this.state.currentPage - 1) * this.state.resultsPerPage,
            limit: this.state.resultsPerPage,
            sortColumn: this.state.sortColumn,
            sortOrder: this.state.sortOrder,
        }
        return http.get(`/api/expressions?${qs.stringify(params)}`).then(res => {
            console.log(`Loaded expressions from land #${landId}`)
            this.setState({
                isLoadingExpressions: false,
                expressions: res.data
            })
        })
    }

    /**
     * Récupère les informations d'un domaine spécifique par son ID.
     * Met à jour l'état avec les détails du domaine courant.
     * @param {number} id - L'ID du domaine à charger.
     */
    getDomain = id => {
        if (id === null) {
            this.setState({currentDomain: null})
            return Promise.resolve()
        } else {
            return http.get(`/api/domain?id=${id}`).then(res => {
                console.log(`Loaded domain #${id}`)
                this.setState({currentDomain: res.data, currentDomainTS: this.ts()})
            })
        }
    }

    /**
     * Récupère les détails d'une expression spécifique par son ID.
     * Met à jour l'état avec l'expression courante et charge le contenu taggé associé.
     * @param {number} id - L'ID de l'expression à charger.
     */
    getExpression = id => {
        if (id === null) {
            this.setState({
                currentExpression: null,
                taggedContent: []
            })
            return Promise.resolve()
        } else {
            return http.get(`/api/expression?id=${id}`).then(res => {
                console.log(`Loaded expression #${id}`)
                this.setState({currentExpression: res.data, currentExpressionTS: this.ts()})
                return this.getTaggedContent({expressionId: id})
            })
        }
    }

    /**
     * Supprime une expression par son ID.
     * Met à jour l'état pour indiquer le chargement pendant la suppression.
     * En POST, identifiants dans le corps : une URL lue en base ne peut pas déclencher la suppression.
     * @param {number|number[]} id - L'ID de l'expression à supprimer, ou la liste des IDs.
     */
    deleteExpression = id => {
        this.setState({isLoadingExpressions: true})
        const ids = {id: id}
        return http.post(`/api/deleteExpression`, ids).then(_ => {
            console.log(`Deleted expression(s) #${id}`)
        })
    }

    /**
     * Compte, sans rien supprimer, ce que la suppression d'expressions emporterait : le serveur
     * répond au champ dryRun par son décompte. Aucun état ne change.
     * @param {number|number[]} id - L'ID de l'expression, ou la liste des IDs.
     * @returns {Promise<{deleted: number, taggedContentDeleted: number}>} Résolue avec le décompte
     * du serveur : expressions trouvées et contenus taggés qu'elles portent.
     */
    countExpressionDeletion = id => {
        return http.post(`/api/deleteExpression`, {id: id, dryRun: true}).then(res => res.data)
    }

    /**
     * Récupère l'expression précédente dans la liste triée et filtrée actuelle.
     * @param {number} id - L'ID de l'expression actuelle.
     * @param {number} landId - L'ID du "land" actuel.
     */
    getPrevExpression = (id, landId) => {
        const params = {
            id: id,
            landId: landId,
            minRelevance: this.state.currentRelevance,
            maxDepth: this.state.currentDepth,
            sortColumn: this.state.sortColumn,
            sortOrder: this.state.sortOrder,
        }
        return http.get(`/api/prev?${qs.stringify(params)}`).then(res => {
            if (res.data !== null) {
                console.log(`Prev expression is #${res.data}`)
            }
            return this.getExpression(res.data)
        })
    }

    /**
     * Récupère l'expression suivante dans la liste triée et filtrée actuelle.
     * @param {number} id - L'ID de l'expression actuelle.
     * @param {number} landId - L'ID du "land" actuel.
     */
    getNextExpression = (id, landId) => {
        const params = {
            id: id,
            landId: landId,
            minRelevance: this.state.currentRelevance,
            maxDepth: this.state.currentDepth,
            sortColumn: this.state.sortColumn,
            sortOrder: this.state.sortOrder,
        }
        return http.get(`/api/next?${qs.stringify(params)}`).then(res => {
            if (res.data !== null) {
                console.log(`Next expression is #${res.data}`)
            }
            return this.getExpression(res.data)
        })
    }

    /**
     * Met à jour la valeur du filtre de pertinence.
     * Réinitialise la page courante à 1 et recharge le "land" avec le nouveau filtre.
     * @param {number} value - La nouvelle valeur de pertinence.
     */
    setCurrentRelevance = value => {
        this.setState({currentRelevance: value}, () => {
            this.setCurrentPage(1)
            this.getLand(this.state.currentLand.id)
        })
    }

    /**
     * Met à jour la valeur du filtre de profondeur.
     * Réinitialise la page courante à 1 et recharge le "land" avec le nouveau filtre.
     * @param {number} value - La nouvelle valeur de profondeur.
     */
    setCurrentDepth = value => {
        this.setState({currentDepth: value}, () => {
            this.setCurrentPage(1)
            this.getLand(this.state.currentLand.id)
        })
    }

    /**
     * Met à jour la page courante pour la pagination des expressions.
     * Recharge les expressions pour la nouvelle page après un court délai.
     * @param {number} value - Le nouveau numéro de page.
     */
    setCurrentPage = value => {
        this.setState({
            isLoadingExpressions: true,
            currentPage: value
        }, () => {
            this.delayPage(400, this.getExpressions, this.state.currentLand.id)
        })
    }

    /**
     * Fait extraire par le serveur le texte lisible de la page de l'expression (Mercury, en
     * Markdown), puis remplace par ce texte celui de l'expression courante, sans l'enregistrer :
     * saveReadable l'enregistre. Le serveur répond null pour une expression sans URL. Une réponse
     * arrivée après que l'expression a été fermée ou quittée ne change rien.
     * @param {number} expressionId - L'ID de l'expression.
     * @returns {Promise} Résolue avec le texte extrait.
     */
    getReadable = expressionId => {
        return http.get(`/api/readable?id=${expressionId}&includeLinks=true&includeMedia=true`).then(res => {
            this.setState(state => {
                const expression = state.currentExpression
                // Rien à changer si l'utilisateur a fermé ou quitté cette expression entre-temps
                if (expression === null || expression.id !== expressionId) {
                    return null
                }
                expression.readable = res.data
                return {
                    currentExpression: expression,
                    currentExpressionTS: this.ts(),
                }
            })
            return res.data
        })
    }

    /**
     * Sauvegarde la version "lisible" (markdown) d'une expression.
     * @param {number} expressionId - L'ID de l'expression.
     * @param {string} content - Le contenu markdown à sauvegarder.
     * @returns {Promise} Résolue avec la réponse du serveur.
     */
    saveReadable = (expressionId, content) => {
        return http.post(`/api/readable`, {
            id: expressionId,
            content: content
        }).then(res => res.data)
    }

    /**
     * Définit la colonne de tri pour la liste des expressions.
     * Si la colonne est la même que l'actuelle, inverse l'ordre de tri.
     * Recharge les expressions avec les nouveaux paramètres de tri.
     * @param {string} column - Le nom de la colonne sur laquelle trier.
     */
    setSortColumn = column => {
        if (this.state.sortColumn === column) {
            this.setState(currentState => {
                return {sortOrder: currentState.sortOrder * -1}
            }, () => {
                this.getExpressions(this.state.currentLand.id)
            })
        } else {
            this.setState({sortColumn: column}, () => {
                this.getExpressions(this.state.currentLand.id)
            })
        }
    }

    /**
     * Récupère la liste des tags pour un "land" spécifique.
     * Met à jour l'état avec les tags chargés.
     * @param {number} landId - L'ID du "land".
     */
    getTags = landId => {
        if (landId === null) {
            this.setState({tags: []})
            return Promise.resolve()
        } else {
            return http.get(`/api/tags?${qs.stringify({landId: landId})}`).then(res => {
                console.log(`Loaded tags from land #${landId}`)
                this.setState({tags: res.data})
            })
        }
    }

    /**
     * Met à jour la structure des tags pour le "land" courant.
     * Détecte si des changements ont eu lieu avant d'envoyer une requête à l'API.
     * Si des changements sont détectés, sauvegarde les tags via l'API et recharge les tags et le contenu taggé.
     * @param {Array} tags - La nouvelle structure hiérarchique des tags.
     */
    setTags = tags => {
        const tagsHaveChanged = (a, b, d) => {
            if (a.length !== b.length) {
                console.log(`Size changed from ${a.length} to ${b.length}`)
                return true
            }

            return a.some((tag, i) => {
                if (!(i in b)) {
                    console.log(`Tag removed from tree`)
                    return true
                }

                if (tag.id !== b[i].id) {
                    console.log(`Sort changed from ${tag.id} to ${b[i].id}`)
                    return true
                }

                if (tag.name !== b[i].name) {
                    console.log(`Name changed from ${tag.name} to ${b[i].name}`)
                    return true
                }

                return tagsHaveChanged(tag.children, b[i].children, d + 1)
            })
        }

        let saving = Promise.resolve()
        if (tagsHaveChanged(this.state.tags, tags, 0)) {
            saving = http.post(`/api/tags`, {
                landId: this.state.currentLand.id,
                tags: tags
            }).then(_ => {
                console.log("Tags saved")
                const reloads = [this.getTags(this.state.currentLand.id)]
                if (this.state.currentExpression !== null) {
                    reloads.push(this.getTaggedContent({expressionId: this.state.currentExpression.id}))
                }
                return Promise.all(reloads)
            }, error => {
                // Arbre refusé : l'arbre local, déjà posé, revient à celui du serveur, et le rejet
                // suit son cours
                const propagate = _ => Promise.reject(error)
                return this.getTags(this.state.currentLand.id).then(propagate, propagate)
            })
        }

        this.setState({tags: tags})
        return saving
    }

    /**
     * Met à jour les informations d'un tag spécifique (nom, couleur).
     * Recharge la liste des tags après la mise à jour. Un tag que le serveur n'a pas encore
     * enregistré n'a pas d'identifiant : rien n'est envoyé, le serveur le refuserait (400).
     * @param {object} tag - L'objet tag contenant id, name, et color.
     */
    updateTag = tag => {
        if (tag.id === undefined || tag.id === null) {
            return Promise.resolve()
        }
        return http.post('/api/updateTag', {
            id: tag.id,
            name: tag.name,
            color: tag.color,
        }).then(res => {
            console.log(`Updated tag #${tag.id}`)
            return this.getTags(this.state.currentLand.id).then(_ => res.data)
        })
    }

    /**
     * Supprime un tag par son identifiant (POST /api/deleteTag), avec ses sous-tags et leurs
     * contenus taggés, que le serveur emporte par cascade ; l'arbre n'est pas envoyé. Le nom
     * affiché part avec l'identifiant : le serveur refuse (409) si le tag de cet identifiant porte
     * un autre nom. Avec `dryRun`, le serveur répond le décompte sans rien supprimer, et aucun état
     * ne change. Après une suppression, recharge l'arbre du "land" courant, puis les contenus
     * taggés affichés : ceux de l'expression ouverte et, si son panneau est ouvert, ceux du "land",
     * sous le filtre de tag en place, comme updateTagContent ; un filtre qui ne désigne plus aucun
     * tag de l'arbre rechargé est d'abord retiré. Sur un refus 404 (tag inconnu) ou 409, du
     * décompte comme de la suppression, l'arbre du "land" courant est rechargé, puis le rejet suit
     * son cours, comme pour setTags. Le rechargement suit tout 409, sans lire le libellé du
     * serveur : celui d'un tag qui porte un autre nom, dont l'arbre affiché est périmé, et celui
     * d'une base sans cascade, qui ne dit rien de l'arbre et où le rechargement ne coûte qu'un GET.
     * @param {number} id - L'ID du tag.
     * @param {{name: string, dryRun: boolean}} [options] - `name` : le nom du tag tel qu'il est
     * affiché ; `dryRun: true` pour le seul décompte.
     * @returns {Promise<{deletedTags: number, deletedTaggedContent: number}>} Résolue avec le
     * décompte du serveur : les tags du sous-arbre, le tag compris, et leurs contenus taggés.
     */
    deleteTag = (id, options = {}) => {
        const refused = error => {
            const status = error && error.response ? error.response.status : null
            if (status !== 404 && status !== 409) {
                return Promise.reject(error)
            }
            const propagate = _ => Promise.reject(error)
            return this.getTags(this.state.currentLand.id).then(propagate, propagate)
        }
        if (options.dryRun === true) {
            return http.post('/api/deleteTag', {id: id, name: options.name, dryRun: true}).then(res => res.data, refused)
        }
        return http.post('/api/deleteTag', {id: id, name: options.name}).then(res => {
            console.log(`Deleted tag #${id}`)
            // L'arbre d'abord : le filtre de tag en place peut désigner un tag que la suppression a
            // emporté (le filtre est un identifiant, en chaîne quand il vient du sélecteur)
            return this.getTags(this.state.currentLand.id).then(_ => {
                let filter = this.state.currentTagFilter
                if (filter !== null && !this.flatTags(this.state.tags, 0).some(tag => String(tag.id) === String(filter))) {
                    filter = null
                    this.setTagFilter(null)
                }
                const params = filter !== null ? {tagId: filter} : {}
                const reloads = []
                if (this.state.currentExpression !== null) {
                    reloads.push(this.getTaggedContent({expressionId: this.state.currentExpression.id, ...params}))
                }
                if (this.state.allTaggedContent !== null) {
                    reloads.push(this.getAllTaggedContent({landId: this.state.currentLand.id, ...params}))
                }
                return Promise.all(reloads)
            }).then(_ => res.data)
        }, refused)
    }

    /**
     * Récupère le contenu taggé pour des paramètres donnés (ex: par expressionId ou tagId).
     * Met à jour l'état `taggedContent`.
     * @param {object} params - Objet de paramètres pour la requête API (ex: {expressionId: 1}).
     */
    getTaggedContent = params => {
        if (params === null) {
            this.setState({taggedContent: []})
            return Promise.resolve()
        } else {
            const param = qs.stringify(params)
            return http.get(`/api/taggedContent?${param}`).then(res => {
                console.log(`Loaded tagged content for ${param}`)
                this.setState({taggedContent: res.data})
            })
        }
    }

    /**
     * Récupère tout le contenu taggé pour des paramètres donnés (ex: par landId).
     * Utilisé pour des vues agrégées de contenu taggé. Met à jour l'état `allTaggedContent`.
     * @param {object} params - Objet de paramètres pour la requête API (ex: {landId: 1}).
     */
    getAllTaggedContent = params => {
        if (params === null) {
            this.setState({allTaggedContent: null})
            return Promise.resolve()
        } else {
            const param = qs.stringify(params)
            return http.get(`/api/taggedContent?${param}`).then(res => {
                console.log(`Loaded tagged content for ${param}`)
                this.setState({allTaggedContent: res.data, allTaggedContentTS: this.ts()})
            })
        }
    }

    /**
     * Lit des contenus taggés (ex: ceux d'un land, pour les compter) sans les afficher : ni
     * `taggedContent` ni `allTaggedContent` ne changent.
     * @param {object} params - Objet de paramètres pour la requête API (ex: {landId: 1}).
     * @returns {Promise<Array>} Résolue avec la liste des contenus taggés.
     */
    readTaggedContent = params => {
        return http.get(`/api/taggedContent?${qs.stringify(params)}`).then(res => res.data)
    }

    /**
     * Supprime une instance de contenu taggé.
     * Peut recharger soit tout le contenu taggé du "land", soit seulement celui de l'expression courante.
     * En POST, identifiant dans le corps.
     * @param {number} taggedContentId - L'ID du contenu taggé à supprimer.
     * @param {boolean} [reloadAll=false] - Si vrai, recharge tout le contenu taggé du "land".
     */
    deleteTaggedContent = (taggedContentId, reloadAll = false) => {
        return http.post(`/api/deleteTaggedContent`, {id: taggedContentId}).then(_ => {
            if (reloadAll === true) {
                return this.getAllTaggedContent({landId: this.state.currentLand.id})
            } else {
                return this.getTaggedContent({expressionId: this.state.currentExpression.id})
            }
        })
    }

    // Aplatit la structure hiérarchique des tags en une liste simple, ajoutant une propriété de profondeur.
    flatTags = (tags, depth) => {
        let out = []
        tags.forEach(tag => {
            tag.depth = depth
            out.push(tag)
            out = out.concat(this.flatTags(tag.children, depth + 1))
        })
        return out
    }

    // Catégorise le contenu taggé fourni en fonction de la structure de tags actuelle.
    // Retourne une liste de tags, chacun avec une propriété `contents` contenant les éléments taggés associés.
    categorizeTaggedContent = tags => {
        let data = []
        this.flatTags(this.state.tags).forEach(tag => {
            let tagContent = {...tag, contents: []}
            tags.forEach(taggedContent => {
                if (taggedContent.tag_id === tag.id) {
                    tagContent.contents.push(taggedContent)
                }
            })
            if (tagContent.contents.length > 0) {
                data.push(tagContent)
            }
        })
        return data
    }

    /**
     * Crée un nouveau tag sur un segment de texte d'une expression.
     * @param {number} tagId - L'ID du tag à appliquer.
     * @param {number} expressionId - L'ID de l'expression contenant le texte.
     * @param {string} text - Le segment de texte sélectionné.
     * @param {number} start - L'index de début de la sélection.
     * @param {number} end - L'index de fin de la sélection.
     */
    tagContent = (tagId, expressionId, text, start, end) => {
        return http.post('/api/tagContent', {
            tagId: tagId,
            expressionId: expressionId,
            text: text,
            start: start,
            end: end,
        }).then(res => {
            if (res.data && (res.data === true || res.data.id || res.data.message)) {
                console.log(`Saved tagged content`);
                // On force le rafraîchissement en réinitialisant taggedContent à [] avant de recharger
                return new Promise(resolve => {
                    this.setState({taggedContent: []}, () => {
                        resolve(Promise.all([
                            this.getTaggedContent({expressionId: expressionId}),
                            // Forcer le rechargement de l'expression pour que TaggedContent se rafraîchisse
                            this.getExpression(expressionId),
                        ]));
                    });
                });
            }
        })
    }

    /**
     * Change le tag d'un segment de texte déjà taggé. Seul le tag part : le texte est la copie de
     * l'intervalle tagué et ne se modifie pas ; le corriger, c'est supprimer l'extrait et le reposer.
     * @param {number} contentId - L'ID du contenu taggé à mettre à jour.
     * @param {number} tagId - Le nouvel ID de tag (si changé).
     * @param {boolean} [reloadAll=false] - Si vrai, recharge tout le contenu taggé du "land".
     */
    updateTagContent = (contentId, tagId, reloadAll = false) => {
        return http.post('/api/updateTagContent', {
            contentId: contentId,
            tagId: tagId,
        }).then(res => {
            console.log(`Updated tag content #${contentId}`)

            let params = {}
            if (this.state.currentTagFilter !== null) {
                params.tagId = this.state.currentTagFilter
            }

            let reload
            if (reloadAll === true) {
                reload = this.getAllTaggedContent({landId: this.state.currentLand.id, ...params})
            } else {
                reload = this.getTaggedContent({expressionId: this.state.currentExpression.id, ...params})
            }
            return reload.then(_ => res.data)
        })
    }

    // Définit un filtre de tag courant pour afficher uniquement le contenu associé à ce tag.
    setTagFilter = tagId => {
        this.setState({currentTagFilter: tagId})
    }

    // Vérifie si aucun champ input ou textarea n'a le focus.
    notFocused = _ => document.querySelectorAll('input:focus, textarea:focus').length === 0

    // Le land et l'expression affichés à cet instant. Une vue les lit à la réponse d'une écriture
    // qu'elle a demandée : la valeur du contexte qu'elle tient date de la demande, et la vue a pu
    // être démontée depuis.
    shownLandId = _ => this.state.currentLand ? this.state.currentLand.id : null
    shownExpressionId = _ => this.state.currentExpression ? this.state.currentExpression.id : null

    /**
     * Supprime un média (image) associé à l'expression courante.
     * @param {string} image - L'URL du média à supprimer.
     */
    deleteMedia = (image) => {
        // Lu avant la requête : l'expression a pu être fermée quand la réponse arrive
        const expressionId = this.state.currentExpression.id
        return http.post('/api/deleteMedia', {
            expressionId: expressionId,
            url: image,
        }).then(res => {
            console.log(`Deleted expression #${expressionId} media ${image}`)
            return res
        })
    }

    render() {
        const state = {
            ...this.state,
            setDb: this.setDb,
            getLand: this.getLand,
            getExpressions: this.getExpressions,
            getDomain: this.getDomain,
            getExpression: this.getExpression,
            deleteExpression: this.deleteExpression,
            countExpressionDeletion: this.countExpressionDeletion,
            getPrevExpression: this.getPrevExpression,
            getNextExpression: this.getNextExpression,
            setCurrentRelevance: this.setCurrentRelevance,
            setCurrentDepth: this.setCurrentDepth,
            setCurrentPage: this.setCurrentPage,
            getReadable: this.getReadable,
            saveReadable: this.saveReadable,
            setSortColumn: this.setSortColumn,
            getTags: this.getTags,
            setTags: this.setTags,
            updateTag: this.updateTag,
            deleteTag: this.deleteTag,
            getTaggedContent: this.getTaggedContent,
            getAllTaggedContent: this.getAllTaggedContent,
            readTaggedContent: this.readTaggedContent,
            tagContent: this.tagContent,
            updateTagContent: this.updateTagContent,
            flatTags: this.flatTags,
            deleteTaggedContent: this.deleteTaggedContent,
            categorizeTaggedContent: this.categorizeTaggedContent,
            notFocused: this.notFocused,
            shownLandId: this.shownLandId,
            shownExpressionId: this.shownExpressionId,
            setTagFilter: this.setTagFilter,
            deleteMedia: this.deleteMedia,
        }
        return (
            <Context.Provider value={state}>
                {this.props.children}
            </Context.Provider>
        )
    }
}
