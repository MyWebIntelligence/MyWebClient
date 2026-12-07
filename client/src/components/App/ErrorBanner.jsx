// Fichier: client/src/components/App/ErrorBanner.jsx
// Description: Bandeau de la dernière requête en échec, que le contexte tient dans `lastError` :
// son message et, quand le serveur en a rendu une, la référence de la ligne de son journal. Il se
// ferme par un bouton ; l'échec suivant l'ouvre de nouveau.

import React, {useContext, useState} from 'react'
import {Context} from '../../app/Context'

function ErrorBanner() {
    const context = useContext(Context)
    // L'erreur que l'utilisateur a fermée : une autre, même de même texte, s'affiche
    const [dismissed, setDismissed] = useState(null)
    const error = context.lastError

    if (!error || error === dismissed) {
        return null
    }
    return (
        <div className="alert alert-danger d-flex align-items-center mb-0" role="alert"
             style={{position: 'fixed', top: 8, left: '50%', transform: 'translateX(-50%)', zIndex: 2000, maxWidth: '90%'}}>
            <span className="mr-3">
                {error.message}
                {error.requestId && <> <small>Référence : {error.requestId}</small></>}
            </span>
            <button type="button" className="close ml-auto" aria-label="Fermer" onClick={_ => setDismissed(error)}>
                <span aria-hidden="true">&times;</span>
            </button>
        </div>
    )
}

export default ErrorBanner
