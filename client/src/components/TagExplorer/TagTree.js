// Fichier: client/src/components/TagExplorer/TagTree.js
// Description: Arbre des tags en listes imbriquées, sans bibliothèque d'arbre : une ligne par tag,
// avec son nom éditable et ses boutons (ajouter un tag dedans, le supprimer, choisir sa couleur),
// et un bouton qui ouvre ou ferme un tag qui a des enfants. Le composant ne garde aucune donnée :
// il rend l'arbre reçu et remonte chaque geste à son parent par une fonction de rappel, avec le
// chemin d'index du tag (voir tagTreeOps.js) ; le parent applique l'opération et rend l'arbre neuf.

import React from 'react'
import PropTypes from 'prop-types'
import {OverlayTrigger, Tooltip} from 'react-bootstrap'
import './TagExplorer.css'

/**
 * Composant TagTree.
 * Un tag ouvert (`expanded`) montre ses enfants. Chaque rappel reçoit le chemin du tag, puis le
 * tag lui-même, sauf onRename, qui reçoit le chemin et le nom tapé.
 */
function TagTree({tree, onRename, onRenameCommit, onAddChild, onRemove, onPickColor, onToggle}) {

    const list = (nodes, parentPath) => <ul className="TagTree-list">
        {nodes.map((tag, index) => {
            const path = [...parentPath, index]
            const children = Array.isArray(tag.children) ? tag.children : []
            return <li key={index}>
                <div className="TagTree-row">
                    <span className="TagTree-toggleSlot">
                        {children.length > 0 && <button
                            aria-label={tag.expanded ? 'Collapse' : 'Expand'}
                            className={`TagTree-toggle ${tag.expanded ? 'TagTree-collapse' : 'TagTree-expand'}`}
                            onClick={() => onToggle(path, tag)}/>}
                    </span>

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
    // (chemin du tag, chemin du nouveau parent, rang) : déplace un tag
    onMove: PropTypes.func.isRequired,
}

export default TagTree
