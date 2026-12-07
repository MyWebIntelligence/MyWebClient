// Fichier: client/src/components/TagExplorer/TagTree.jsx
// Description: Arbre des tags en listes imbriquées, sans bibliothèque d'arbre : une ligne par tag,
// avec son nom éditable et ses boutons (ajouter un tag dedans, le supprimer, choisir sa couleur),
// et un bouton qui ouvre ou ferme un tag qui a des enfants. Le composant ne garde aucune donnée :
// il rend l'arbre reçu et remonte chaque geste à son parent par une fonction de rappel, avec le
// chemin d'index du tag (voir tagTreeOps.js) ; le parent applique l'opération et rend l'arbre neuf.
// Glisser-déposer HTML5 natif, par la poignée d'une ligne, vers deux cibles explicites : la ligne
// d'un tag, dont le tag déposé devient le dernier enfant, et l'interstice entre deux lignes, dont
// il prend le rang. Aucune géométrie n'est lue ; le chemin du tag saisi vit dans une référence.

import React, {useRef, useState} from 'react'
import PropTypes from 'prop-types'
import {OverlayTrigger, Tooltip} from 'react-bootstrap'
import {isWithin} from './tagTreeOps'
import './TagExplorer.css'

/**
 * Composant TagTree.
 * Un tag ouvert (`expanded`) montre ses enfants. Chaque rappel reçoit le chemin du tag, puis le
 * tag lui-même, sauf onRename, qui reçoit le chemin et le nom tapé, et onMove, qui reçoit le
 * chemin du tag déplacé, celui de son nouveau parent (vide pour le premier niveau) et son rang
 * parmi les enfants de ce parent, compté avant le déplacement.
 */
function TagTree({tree, onRename, onRenameCommit, onAddChild, onRemove, onPickColor, onToggle, onMove}) {
    // Chemin du tag saisi, le temps d'un glisser-déposer ; nul hors d'un glisser parti de l'arbre
    const dragged = useRef(null)
    // Cible survolée, à marquer : `row:0.1` pour une ligne, `gap:0.1` pour l'interstice avant le
    // tag de ce chemin (ou après le dernier enfant)
    const [over, setOver] = useState(null)

    // Un tag ne se dépose ni dans lui-même ni dans l'un de ses descendants
    const accepts = parentPath => dragged.current !== null && !isWithin(parentPath, dragged.current)

    const endDrag = () => {
        dragged.current = null
        setOver(null)
    }

    // Une cible de dépôt : le parent visé et le rang visé parmi ses enfants
    const target = (key, parentPath, index) => ({
        onDragOver: event => {
            if (accepts(parentPath)) {
                // Le dépôt n'est permis que si le survol l'accepte
                event.preventDefault()
                setOver(key)
            }
        },
        onDragLeave: event => {
            if (!event.currentTarget.contains(event.relatedTarget)) {
                setOver(null)
            }
        },
        onDrop: event => {
            // Même refusé, le dépôt annule l'action du navigateur, qui pourrait sinon ouvrir ou
            // insérer ce qui est déposé
            event.preventDefault()
            const from = dragged.current
            const accepted = accepts(parentPath)
            endDrag()
            if (accepted) {
                onMove(from, parentPath, index)
            }
        },
    })

    const gap = (parentPath, index) => {
        const key = `gap:${[...parentPath, index].join('.')}`
        return <div className={`TagTree-gap${over === key ? ' TagTree-gapOver' : ''}`} {...target(key, parentPath, index)}/>
    }

    const list = (nodes, parentPath) => <ul className="TagTree-list">
        {nodes.map((tag, index) => {
            const path = [...parentPath, index]
            const children = Array.isArray(tag.children) ? tag.children : []
            const rowKey = `row:${path.join('.')}`
            return <li key={index}>
                {gap(parentPath, index)}
                <div className={`TagTree-row${over === rowKey ? ' TagTree-rowOver' : ''}`}
                     {...target(rowKey, path, children.length)}>
                    <span className="TagTree-toggleSlot">
                        {children.length > 0 && <button
                            aria-label={tag.expanded ? 'Collapse' : 'Expand'}
                            className={`TagTree-toggle ${tag.expanded ? 'TagTree-collapse' : 'TagTree-expand'}`}
                            onClick={() => onToggle(path, tag)}/>}
                    </span>

                    <span className="TagTree-handle"
                          draggable
                          onDragStart={event => {
                              dragged.current = path
                              event.dataTransfer.effectAllowed = 'move'
                              // Firefox ne commence un glisser qu'avec une donnée posée. Elle n'est
                              // pas du texte : un champ de saisie où le tag serait lâché par erreur
                              // y copierait un texte sans aucun gestionnaire. Le chemin, lui, reste
                              // dans la référence
                              event.dataTransfer.setData('application/x-mwi-tag', path.join('.'))
                              // L'image glissée est la ligne entière, non la seule poignée
                              event.dataTransfer.setDragImage(event.currentTarget.parentNode, 0, 0)
                          }}
                          onDragEnd={endDrag}/>

                    <div className="TagTree-contents">
                        <input className="TagTree-name"
                               value={tag.name}
                               onChange={event => onRename(path, event.target.value)}
                               onBlur={() => onRenameCommit(path, tag)}/>

                        <div className="TagTree-toolbar">
                            <OverlayTrigger placement="right" overlay={
                                <Tooltip id={`addTag${tag.id}`}>{`Add tag in ${tag.name}`}</Tooltip>
                            }>
                                <button className="TagExplorer-nodeControl" onClick={() => onAddChild(path, tag)}>
                                    <i className="fas fa-plus-circle"/>
                                </button>
                            </OverlayTrigger>

                            <OverlayTrigger placement="right" overlay={
                                <Tooltip id={`removeTag${tag.id}`}>{`Remove tag ${tag.name}`}</Tooltip>
                            }>
                                <button className="TagExplorer-nodeControl" onClick={() => onRemove(path, tag)}>
                                    <i className="fas fa-minus-circle"/>
                                </button>
                            </OverlayTrigger>

                            <button className="TagExplorer-nodeControl" onClick={() => onPickColor(path, tag)}>
                                <i className="fas fa-tint" style={{color: tag.color}}/>
                            </button>
                        </div>
                    </div>
                </div>

                {tag.expanded && children.length > 0 && list(children, path)}
            </li>
        })}
        <li>{gap(parentPath, nodes.length)}</li>
    </ul>

    return list(tree, [])
}

TagTree.propTypes = {
    tree: PropTypes.arrayOf(PropTypes.object).isRequired,
    onRename: PropTypes.func.isRequired,
    onRenameCommit: PropTypes.func.isRequired,
    onAddChild: PropTypes.func.isRequired,
    onRemove: PropTypes.func.isRequired,
    onPickColor: PropTypes.func.isRequired,
    onToggle: PropTypes.func.isRequired,
    onMove: PropTypes.func.isRequired,
}

export default TagTree
