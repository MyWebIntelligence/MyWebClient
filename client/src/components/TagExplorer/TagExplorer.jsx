// Fichier: client/src/components/TagExplorer/TagExplorer.jsx
// Description: Composant React pour afficher et gérer une hiérarchie de tags.
// L'arbre est rendu par TagTree (listes imbriquées, glisser-déposer HTML5) : le tri, l'ajout et
// la modification des tags (nom, couleur) passent chacun par une opération pure de tagTreeOps.js,
// adressée par chemin d'index.
// Interagit avec le Contexte (ConfigContext) pour persister les changements de tags, l'arbre
// entier à chaque fois, sauf la suppression, qui passe par l'identifiant et le nom affiché du tag
// (deleteTag), et pour récupérer les tags associés au "land" courant.

import React, {useContext, useEffect, useState} from 'react'
import {Context} from "../../app/Context"
import TagTree from "./TagTree"
import {addChild, moveNode, renameNode, toggleExpanded} from "./tagTreeOps"
import {removeTag, withColor} from "./tagActions"
import './TagExplorer.css'
import {Button, Modal} from "react-bootstrap"
import {SketchPicker} from 'react-color'

/**
 * Composant TagExplorer.
 * Affiche une arborescence de tags éditable (ajout, suppression, renommage, déplacement,
 * changement de couleur). Permet également de visualiser tout le contenu taggué pour le "land"
 * courant. Le nom tapé ne vit que dans l'état local jusqu'à la perte du focus ; la suppression
 * envoie l'identifiant et le nom affiché du tag après un décompte du serveur ; tout autre geste
 * envoie aussitôt l'arbre au Contexte. Un refus du serveur est journalisé.
 */
function TagExplorer() {

    const context = useContext(Context)
    const defaultColor = '#007bff' // Couleur par défaut pour les nouveaux tags
    const [treeData, setTreeData] = useState(context.tags) // État local pour les données de l'arbre
    const newTag = {name: 'New tag', color: defaultColor, children: []} // Modèle pour un nouveau tag
    const [currentTag, setCurrentTag] = useState(null); // Tag actuellement sélectionné pour le changement de couleur
    // Couleur choisie dans la modale : le tag de l'arbre n'est pas modifié en place
    const [pickedColor, setPickedColor] = useState(defaultColor)
    const [showModal, setShowModal] = useState(false) // État pour afficher/cacher la modale de sélection de couleur

    /**
     * Gère la fermeture de la modale de sélection de couleur.
     */
    const handleClose = _ => setShowModal(false)

    // Envoie l'arbre entier ; un refus est journalisé ici, le bandeau et le rechargement de l'arbre
    // restant ceux de Context.setTags
    const save = tree => context.setTags(tree).catch(error => console.error('Failed to save tags', error))

    // Met à jour l'état local `treeData` lorsque les tags du contexte changent.
    useEffect(() => {
        setTreeData(context.tags)
    }, [context.tags])

    return <div>
        <div className="h5 my-3">Tags</div>

        <div className="panel py-2">
            <div className="pt-2">
                <Button onClick={() => save(addChild(context.tags, [], newTag))} size="sm" className="mr-2">Add
                    new</Button>
                <Button onClick={_ => {
                    context.getAllTaggedContent({landId: context.currentLand.id})
                }} size="sm"
                        className="mr-2">View tagged content</Button>
            </div>

            <hr/>

            <div className="TagExplorer-tagTree">
                <TagTree
                    tree={treeData}
                    onRename={(path, name) => setTreeData(renameNode(treeData, path, name))}
                    onRenameCommit={_ => save(treeData)}
                    onAddChild={path => save(addChild(treeData, path, newTag))}
                    onRemove={(path, tag) => {
                        // La question dit, d'après le décompte du serveur, combien de sous-tags et
                        // de contenus tagués partent avec le tag ; le décompte et la suppression
                        // n'envoient que son identifiant et le nom de la question, jamais l'arbre.
                        // Un tag sans identifiant recharge l'arbre. Si l'onglet désigne une autre
                        // base au retour du décompte, le geste est abandonné et journalisé, sans
                        // question ni suppression : la suppression partirait vers cette base.
                        const database = context.shownDatabase()
                        removeTag(
                            tag,
                            name => context.deleteTag(tag.id, {name: name, dryRun: true}),
                            message => {
                                if (context.shownDatabase() !== database) {
                                    console.error(`Abandoned deleting tag #${tag.id}: the database in view changed before its count answered`)
                                    return false
                                }
                                return window.confirm(message)
                            },
                            name => context.deleteTag(tag.id, {name: name}),
                            () => context.getTags(context.currentLand.id)
                        ).catch(error => console.error(`Failed to delete tag #${tag.id}`, error))
                    }}
                    onPickColor={(path, tag) => {
                        setCurrentTag(tag);
                        setPickedColor(tag.color || defaultColor)
                        setShowModal(true)
                    }}
                    onToggle={path => save(toggleExpanded(treeData, path))}
                    onMove={(from, parentPath, index) => save(moveNode(treeData, from, parentPath, index))}
                />
            </div>
        </div>

        <Modal show={showModal} onHide={handleClose} size="sm">
            <Modal.Header closeButton>
                <Modal.Title>Set tag color</Modal.Title>
            </Modal.Header>

            <Modal.Body>
                <div className="d-flex justify-content-center">
                    {/* La couleur part dans une copie du tag ; updateTag n'envoie rien pour un tag
                        que le serveur n'a pas encore enregistré */}
                    <SketchPicker color={pickedColor}
                                  onChange={color => setPickedColor(color.hex)}
                                  onChangeComplete={color => context.updateTag(withColor(currentTag, color.hex))
                                      .catch(error => console.error(`Failed to update tag #${currentTag.id}`, error))}/>
                </div>
            </Modal.Body>

            <Modal.Footer>
                <Button variant="secondary" onClick={handleClose}>Close</Button>
            </Modal.Footer>
        </Modal>
    </div>
}

export default TagExplorer
