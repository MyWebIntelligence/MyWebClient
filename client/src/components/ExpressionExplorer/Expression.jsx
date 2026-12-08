// Fichier: client/src/components/ExpressionExplorer/Expression.jsx
// Description: Composant React pour afficher et interagir avec une "expression" individuelle.
// Une expression semble être l'unité de contenu principale, avec un titre, une description,
// une URL, un contenu "lisible" (markdown), des médias associés (images), et des tags.
// Ce composant gère l'affichage, l'édition du contenu, la navigation (précédent/suivant),
// la suppression, et le processus de tagging de segments de texte.

import React, {useCallback, useContext, useEffect, useRef, useState} from "react"
import {Context} from '../../app/Context'
import {hasModifier} from '../../app/Util'
import {sanitizeHtml} from '../../app/sanitize'
import {Alert, Badge, Button, ButtonGroup, ButtonToolbar, Carousel, Col, Form, Row} from "react-bootstrap"
import TaggedContent from "../TagExplorer/TaggedContent"
import * as marked from 'marked'
import './MarkdownEditor.css' // Import the new CSS

/**
 * Composant Expression.
 * Affiche les détails d'une expression sélectionnée, permet son édition,
 * la navigation, la suppression et le tagging de son contenu.
 * Utilise le Contexte (ConfigContext) pour accéder aux données de l'expression
 * et pour déclencher des actions (sauvegarde, suppression, navigation, etc.).
 * @param {object} props - Les propriétés du composant (ex: style).
 */
function Expression(props) {
    const context = useContext(Context)
    const textRef = useRef()
    const tagRef = useRef()

    // Le texte affiché, et celui que le serveur tient pour l'expression ouverte : la modification
    // reste à enregistrer tant qu'ils diffèrent
    const [content, setContent] = useState(context.currentExpression.readable)
    const [savedContent, setSavedContent] = useState(context.currentExpression.readable)
    const contentChanged = content !== savedContent
    // L'expression dont la vue tient le texte
    const contentExpressionId = useRef(context.currentExpression.id)
    const [textSelection, setTextSelection] = useState()
    const [selectionStart, setSelectionStart] = useState()
    const [selectionEnd, setSelectionEnd] = useState()
    const [editMode, setEditMode] = useState(false)
    // La réponse du serveur au dernier enregistrement du texte de l'expression ouverte : pertinence
    // à recalculer, extraits que le serveur ne situe plus dans le texte
    const [saveNotice, setSaveNotice] = useState(null)

    // L'avis d'un enregistrement ne vaut que pour l'expression enregistrée : il s'efface quand une
    // autre s'ouvre, et reste quand la même est rechargée
    useEffect(() => {
        setSaveNotice(null)
    }, [context.currentExpression.id])

    // Le texte d'une expression chargée par le serveur : celui d'une autre expression ouverte
    // remplace la modification en cours, que l'utilisateur a choisi de ne pas enregistrer ; la même
    // expression rechargée ne l'écrase pas tant qu'elle reste à enregistrer.
    useEffect(() => {
        if (context.currentExpression.id !== contentExpressionId.current || !contentChanged) {
            contentExpressionId.current = context.currentExpression.id
            setContent(context.currentExpression.readable)
            setSavedContent(context.currentExpression.readable)
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [context.currentExpression])

    useEffect(() => {
        setTextSelection(null)
        setSelectionStart(null)
        setSelectionEnd(null)
    }, [context, context.currentExpressionTS, context.taggedContent])

    /**
     * Enregistre le texte lisible que la vue tient, mode lecture compris. La modification n'est
     * tenue pour enregistrée qu'à la réponse du serveur, et pour le texte envoyé seulement ; un
     * échec est journalisé et la laisse à enregistrer. La réponse est gardée pour l'avis affiché
     * sous la barre d'outils.
     */
    const saveReadable = useCallback(() => { // Enveloppé dans useCallback
        const expressionId = context.currentExpression.id
        const sent = content
        context.saveReadable(expressionId, sent).then(answer => {
            // Rien à changer si l'utilisateur a quitté cette expression entre-temps
            if (context.shownExpressionId() === expressionId) {
                setSavedContent(sent)
                setSaveNotice(answer)
            }
        }, error => console.error(`Failed to save the readable text of expression #${expressionId}`, error))
    }, [context, content])

    /**
     * Demande à l'utilisateur s'il souhaite sauvegarder les modifications avant de quitter la vue de l'expression.
     * Appelle `saveReadable` si l'utilisateur confirme.
     */
    const saveBeforeQuit = useCallback(() => { // Enveloppé dans useCallback
        if (contentChanged && window.confirm("Would you want to save your changes before quit?")) {
            saveReadable()
        }
    }, [contentChanged, saveReadable]) // Ajout de contentChanged et saveReadable comme dépendances

    /**
     * Gère la suppression de l'expression courante.
     * Demande d'abord au serveur ce que la suppression emporterait, et l'écrit dans la
     * confirmation ; un décompte en échec, ou illisible (null), est journalisé et annule le geste,
     * comme un décompte reçu après que l'utilisateur a quitté cette expression. Si l'utilisateur
     * confirme, navigue vers l'expression suivante et appelle la fonction de suppression du
     * contexte. Une fois l'une et l'autre abouties, succès ou échec, recharge le "land" et sa liste
     * s'il est toujours affiché, puis rouvre l'expression alors ouverte, que la réponse du land
     * ferme ; un échec est journalisé.
     */
    const deleteExpression = useCallback(() => { // Enveloppé dans useCallback
        const expressionId = context.currentExpression.id
        const landId = context.currentLand.id
        // Une exception levée dans le rappel du décompte, celle d'un décompte null comprise, suit le
        // chemin d'un décompte en échec, le dernier catch
        context.countExpressionDeletion(expressionId).then(counts => {
            // Ni confirmation ni suppression si l'utilisateur a quitté cette expression entre-temps
            if (context.shownExpressionId() !== expressionId) {
                console.error(`Abandoned deleting expression #${expressionId}: the expression in view changed before its count answered`)
                return
            }
            if (!window.confirm(`Are you sure to delete expression?\nThis deletes ${counts.deleted} expression(s) and ${counts.taggedContentDeleted} tagged content(s).`)) {
                return
            }
            // La suivante est demandée avant la suppression, qui retire la position d'où elle se lit
            const next = context.getNextExpression(expressionId, context.currentExpression.landId)
                .catch(error => console.error(`Failed to open the expression after #${expressionId}`, error))
            const deletion = context.deleteExpression(expressionId)
                .catch(error => console.error(`Failed to delete expression #${expressionId}`, error))
            Promise.all([next, deletion]).then(_ => {
                // Rien à recharger si l'utilisateur a ouvert un autre land entre-temps
                if (context.shownLandId() !== landId) {
                    return
                }
                const open = context.shownExpressionId()
                return Promise.all([context.getLand(landId), context.getExpressions(landId)])
                    .then(_ => open !== null && open !== expressionId ? context.getExpression(open) : undefined)
            }).catch(error => console.error(`Failed to reload land #${landId}`, error))
        }).catch(error => console.error(`Failed to count what deleting expression #${expressionId} removes`, error))
    }, [context]) // Ajout de context comme dépendance

    /**
     * Fait extraire par le serveur la version "lisible" (markdown) de l'expression et, à la
     * réponse, l'affiche à la place du texte en cours ; elle reste à enregistrer si elle diffère du
     * texte enregistré. Une réponse sans texte (null pour une expression sans URL) ne change rien ;
     * un échec est journalisé et laisse le texte en place.
     */
    const getReadable = useCallback(() => { // Enveloppé dans useCallback
        const expressionId = context.currentExpression.id
        context.getReadable(expressionId).then(text => {
            if (context.shownExpressionId() === expressionId && typeof text === 'string') {
                setContent(text)
            }
        }, error => console.error(`Failed to extract the readable text of expression #${expressionId}`, error))
    }, [context]) // Ajout de context comme dépendance


    /**
     * Gère les raccourcis clavier pour la vue Expression.
     * ESC: Ferme l'expression (après confirmation de sauvegarde si modifié).
     * Flèche Gauche: Expression précédente (après confirmation).
     * Flèche Droite: Expression suivante (après confirmation).
     * E: Bascule le mode édition du contenu lisible.
     * D: Supprime l'expression (après confirmation), en mode édition.
     * R: "Readabilize" le contenu (probablement une conversion ou nettoyage), en mode édition.
     * S: Sauvegarde le contenu lisible, en mode édition et s'il est modifié.
     * D, R et S suivent ainsi leurs boutons, désactivés hors de ces cas. Une touche accompagnée de
     * Ctrl, Alt ou Meta est laissée au navigateur.
     * @param {KeyboardEvent} event - L'événement clavier.
     */
    const keyboardControl = useCallback(event => {
        if (context.notFocused() && !hasModifier(event)) {
            switch (event.keyCode) {
                case 27: // ESC Close expression
                    saveBeforeQuit()
                    context.getExpression(null)
                    break
                case 37: // ← Previous expression
                    saveBeforeQuit()
                    context.getPrevExpression(context.currentExpression.id, context.currentExpression.landId)
                    break
                case 39: // → Next expression
                    saveBeforeQuit()
                    context.getNextExpression(context.currentExpression.id, context.currentExpression.landId)
                    break
                case 69: // E Edit readable
                    setEditMode(!editMode)
                    break
                case 68: // D Delete expression
                    if (editMode) {
                        deleteExpression()
                    }
                    break
                case 82: // R Readabilize content
                    if (editMode) {
                        getReadable()
                    }
                    break
                case 83: // S Save expression
                    if (editMode && contentChanged) {
                        saveReadable()
                    }
                    break
                default:
                    break
            }
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [context, editMode, contentChanged, saveBeforeQuit, deleteExpression, getReadable, saveReadable])

    useEffect(() => {
        document.addEventListener("keydown", keyboardControl, false)
        return () => {
            document.removeEventListener("keydown", keyboardControl, false)
        }
    }, [keyboardControl])

    /**
     * Gère les modifications du contenu textuel de l'expression en mode édition.
     * Met à jour l'état local `content`, que `contentChanged` compare au texte enregistré.
     * @param {React.ChangeEvent<HTMLTextAreaElement>} event - L'événement de changement du textarea.
     */
    const onTextChange = event => {
        setContent(event.target.value)
    }

    // Ajout : état pour la position du bloc de tagging
    const [taggingPosition, setTaggingPosition] = useState(null);

    /**
     * Gère la sélection de texte par l'utilisateur, que ce soit en mode édition (textarea)
     * ou en mode lecture (div avec contenu HTML).
     * Met à jour l'état avec le texte sélectionné, ses positions de début/fin,
     * et la position pour afficher le pop-up de tagging.
     * @param {MouseEvent | React.SyntheticEvent} event - L'événement de relâchement du clic souris ou de sélection.
     */
    const selectText = event => {
        let selectedText = '';
        let start = 0;
        let end = 0;
        let pos = null;

        if (editMode && textRef.current && typeof textRef.current.value === 'string') {
            // Sélection dans le textarea (édition)
            selectedText = textRef.current.value.substring(event.currentTarget.selectionStart, event.currentTarget.selectionEnd);
            start = event.currentTarget.selectionStart;
            end = event.currentTarget.selectionEnd;
            if (selectedText.length > 0 && textRef.current) {
                const rect = textRef.current.getBoundingClientRect();
                pos = { top: rect.top + window.scrollY + 40, left: rect.left + window.scrollX + rect.width - 250 };
            }
        } else if (!editMode && window.getSelection) {
            // Sélection dans le markdown (lecture)
            const selection = window.getSelection();
            selectedText = selection.toString();
            if (selectedText.length > 0) {
                const originalContent = content;
                const foundIndex = originalContent.indexOf(selectedText);
                if (foundIndex !== -1) {
                    start = foundIndex;
                    end = foundIndex + selectedText.length;
                } else {
                    start = 0;
                    end = 0;
                }
                if (selection.rangeCount > 0) {
                    const range = selection.getRangeAt(0);
                    let rect = null;
                    if (range.getClientRects && range.getClientRects().length > 0) {
                        rect = range.getClientRects()[0];
                    } else {
                        rect = range.getBoundingClientRect();
                    }
                    pos = { 
                        top: rect.top + window.scrollY - 48,
                        left: rect.left + window.scrollX
                    };
                }
            } else {
                start = 0;
                end = 0;
                pos = null;
            }
        }

        setTextSelection(selectedText);
        setSelectionStart(start);
        setSelectionEnd(end);
        setTaggingPosition(pos);
    }

    /**
     * Recharge les données de l'expression courante depuis le contexte.
     * Abandonne la modification en cours : le texte enregistré revient, puis celui du serveur.
     */
    const reloadExpression = _ => {
        setContent(savedContent)
        context.getExpression(context.currentExpression.id)
    }

    /**
     * Gère la suppression d'un média (image) associé à l'expression.
     * Appelle la fonction de suppression du contexte et, une fois la suppression aboutie, succès
     * ou échec, recharge l'expression si elle est toujours ouverte, sans toucher au texte en cours
     * de modification ; un échec est journalisé.
     * @param {MouseEvent} event - L'événement clic.
     * @param {string} image - L'URL de l'image à supprimer.
     */
    const deleteMedia = (event, image) => {
        const expressionId = context.currentExpression.id
        context.deleteMedia(image)
            .catch(error => console.error(`Failed to delete media ${image}`, error))
            .then(_ => {
                // Rien à recharger si l'utilisateur a quitté cette expression entre-temps
                if (context.shownExpressionId() === expressionId) {
                    context.getExpression(expressionId)
                }
            })
    }

    return <section className={"ExpressionExplorer-details" + (context.currentExpression ? " d-block" : "")} style={props.style}>
        <div style={{ display: 'flex', height: '100%', gap: '16px', boxSizing: 'border-box' }}>
            {/* Colonne centrale : 2/3 de la largeur de la section principale */}
            <div style={{ flex: '0 0 66%', boxSizing: 'border-box', minWidth: 0 }}>
                <Row>
                    <Col>
                        <h6 className="App-objtype">Expression</h6>
                        <div className="my-2">
                            <h5 className="m-0">
                                <span className="App-link"
                                    onClick={_ => context.getDomain(context.currentExpression.domainId)}>{context.currentExpression.domainName}</span>
                            </h5>
                            <h2 className="m-0">{context.currentExpression.title}</h2>
                            <p>
                                <small>
                                    <a href={context.currentExpression.url} target="_blank"
                                    rel="noopener noreferrer">{context.currentExpression.url}</a>
                                    &nbsp;
                                    <i className="fas fa-external-link-alt text-primary"/>
                                </small>
                            </p>
                        </div>
                    </Col>
                    <Col className="d-flex align-items-start justify-content-end" style={{ flex: '0 0 auto' }}>
                        <Button size="sm" className="rounded-pill mx-1"
                                onClick={_ => context.getPrevExpression(context.currentExpression.id, context.currentExpression.landId)}>
                            <i className="fas fa-arrow-left"/>
                        </Button>
                        <Button size="sm" className="rounded-pill mx-1"
                                onClick={_ => context.getNextExpression(context.currentExpression.id, context.currentExpression.landId)}>
                            <i className="fas fa-arrow-right"/>
                        </Button>
                        <Button size="sm" className="rounded-pill mx-1"
                                onClick={_ => context.getExpression(null)}>
                            <i className="fas fa-times"/>
                        </Button>
                    </Col>
                </Row>
                <Row>
                    <Col>
                        <p className="lead my-4">{context.currentExpression.description}</p>
                    </Col>
                </Row>
                <Form.Group controlId={"expressionForm" + context.currentExpression.id}>
                    <div className="ExpressionExplorer-content">
                        {editMode
                            ? <Form.Control as="textarea"
                                            ref={textRef}
                                            value={content}
                                            className="ExpressionExplorer-content-editable"
                                            onChange={onTextChange}
                                            onMouseUp={selectText}/>
                            // Le HTML brut que porte le markdown n'entre dans la page qu'assaini ;
                            // la sélection d'un extrait cherche toujours dans le markdown brut
                            : <div dangerouslySetInnerHTML={{__html: sanitizeHtml(marked.parse(content || ''))}}
                                className="markdown-editor-content"
                                onMouseUp={selectText}
                                ref={textRef}
                            />
                        }
                    </div>
                </Form.Group>
            </div>
            {/* Colonne droite : 1/3 de la largeur de la section principale */}
            <div style={{ flex: '0 0 34%', boxSizing: 'border-box', minWidth: 0, paddingLeft: '8px' }}>
                <h5>Id <Badge pill variant="secondary">{context.currentExpression.id}</Badge></h5>
                <h5>Relevance <Badge pill variant="secondary">{context.currentExpression.relevance}</Badge></h5>
                <h5>Depth <Badge pill variant="secondary">{context.currentExpression.depth}</Badge></h5>

                <hr/>

                <h5>Media</h5>

                {context.currentExpression.images !== null && <div className="panel py-3 bg-light">
                    <Carousel keyboard={false} interval={null}>
                        {context.currentExpression.images.split(',').map((image, index) => <Carousel.Item key={index}>
                            <img src={image} alt=""/>
                            <Carousel.Caption>
                                <i className="fas fa-trash text-danger"
                                    onClick={event => deleteMedia(event, image)}/>
                            </Carousel.Caption>
                        </Carousel.Item>)}
                    </Carousel>
                </div>}
                {context.currentExpression.images === null && <p className="text-muted">No media related to this expression</p>}

                <hr/>

                <div className="my-3">
                    <ButtonToolbar>
                        <ButtonGroup className="mr-2">
                            <Button onClick={_ => setEditMode(!editMode)} variant={editMode ? 'success' : 'primary'}>{editMode ? 'E' : <u>E</u>}dit</Button>
                        </ButtonGroup>
                        <ButtonGroup className="mr-2">
                            <Button onClick={getReadable}
                                    disabled={!editMode}><u>R</u>eadabilize</Button>
                        </ButtonGroup>
                        <ButtonGroup className="mr-2">
                            <Button onClick={saveReadable}
                                    disabled={!(editMode && contentChanged)}><u>S</u>ave</Button>
                            <Button onClick={reloadExpression}
                                    disabled={!(editMode && contentChanged)}>Reload</Button>
                        </ButtonGroup>
                        <ButtonGroup>
                            <Button variant="outline-danger"
                                    onClick={_ => deleteExpression(context.currentExpression.id)}
                                    disabled={!editMode}><u>D</u>elete</Button>
                        </ButtonGroup>
                    </ButtonToolbar>
                </div>
                {/* Avis du dernier enregistrement, quand la réponse du serveur le porte : la
                    pertinence attend land consolidate (moteur), et le nombre d'extraits que le
                    serveur ne situe plus dans le texte, zéro compris */}
                {saveNotice && (saveNotice.relevanceStale || Array.isArray(saveNotice.unmatchedTaggedContent)) &&
                    <Alert variant="warning">
                        {saveNotice.relevanceStale &&
                            <p className="mb-0">Relevance is out of date until <code>land consolidate</code> runs.</p>}
                        {Array.isArray(saveNotice.unmatchedTaggedContent) &&
                            <p className="mb-0">{saveNotice.unmatchedTaggedContent.length} tagged content(s) no longer located in the text.</p>}
                    </Alert>
                }
                {/* Bloc de tagging flottant */}
                {textSelection && taggingPosition &&
                    <div
                        style={{
                            position: 'fixed',
                            top: taggingPosition.top,
                            left: taggingPosition.left,
                            zIndex: 9999,
                            background: '#fff',
                            border: '1px solid #ddd',
                            borderRadius: 8,
                            boxShadow: '0 2px 8px rgba(0,0,0,0.12)',
                            padding: 16,
                            minWidth: 260,
                            maxWidth: 320
                        }}
                    >
                        <h5>Content tagging</h5>
                        {context.tags.length === 0
                            ? <p className="my-3 alert alert-warning">You have to create tags before tagging content.</p>
                            : <div className="alert alert-success">
                                <h6>Select tag</h6>
                                <p className="App-text-excerpt my-2">{textSelection}</p>
                                <Form>
                                    <div className="input-group">
                                        <Form.Control as="select" ref={tagRef}>
                                            {context.flatTags(context.tags, 0).map((tag, i) => <option
                                                key={i}
                                                value={tag.id}>{String.fromCharCode(160).repeat(tag.depth)} {tag.name}</option>)}
                                        </Form.Control>
                                        <div className="input-group-append">
                                            <Button onClick={_ => {
                                                context.tagContent(
                                                    tagRef.current.value,
                                                    context.currentExpression.id,
                                                    textSelection,
                                                    selectionStart,
                                                    selectionEnd);
                                                setTextSelection(null); // Ferme la pop-up de tagging
                                                setTaggingPosition(null); // Réinitialise la position
                                            }}>Save</Button>
                                        </div>
                                    </div>
                                </Form>
                            </div>
                        }
                    </div>
                }
                {/* Bloc TaggedContent permanent à droite */}
                <TaggedContent tags={context.taggedContent}/>
            </div>
        </div>
    </section>
}

export default Expression
