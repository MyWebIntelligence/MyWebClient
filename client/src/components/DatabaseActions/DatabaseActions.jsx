// Fichier: client/src/components/DatabaseActions/DatabaseActions.jsx
// Description: Composant React pour gérer l'upload et le download de bases de données SQLite.
// Permet aux utilisateurs authentifiés d'uploader des fichiers .db vers le serveur
// et de télécharger la base de données actuellement active.

import React, { useState, useContext, useRef } from 'react'
import { Context } from '../../app/Context'
import http from '../../app/http'

// Seuil d'envoi, en Mo : le défaut de MAX_UPLOAD_SIZE_MB du serveur, que l'interface ne lit pas ;
// le contrôle de taille et son message le lisent tous deux
const MAX_UPLOAD_MB = 1100

/**
 * Nom du fichier téléchargé, lu dans l'en-tête Content-Disposition (RFC 6266) : le nom exact,
 * `filename*=UTF-8''…` encodé selon la RFC 5987, sinon le nom de repli `filename`, en ASCII, où
 * le serveur a retiré les accents et remplacé les autres caractères par « _ ».
 * @param {string} [disposition] - La valeur de l'en-tête.
 * @param {string} fallback - Le nom pris sans en-tête lisible, ou pour un nom vide.
 * @returns {string} Le nom du fichier.
 */
const downloadName = (disposition, fallback) => {
    if (!disposition) {
        return fallback
    }
    const exact = /filename\*\s*=\s*UTF-8''([^;\s]+)/i.exec(disposition)
    if (exact) {
        try {
            return decodeURIComponent(exact[1])
        } catch (decodeErr) {
            console.warn('Undecodable filename* in Content-Disposition', disposition)
        }
    }
    const plain = /filename\s*=\s*(?:"([^"]*)"|([^;\s]+))/i.exec(disposition)
    return (plain && (plain[1] || plain[2])) || fallback
}

// Lit un Blob comme du texte : FileReader, que jsdom fournit aussi
const readText = blob => new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(reader.error)
    reader.readAsText(blob)
})

/**
 * Message d'une réponse en échec : le champ `error` de son corps JSON, sinon le message général.
 * Le téléchargement demande un Blob : son corps d'erreur arrive aussi en Blob et se lit d'abord.
 * @param {Error} err - Le rejet d'axios.
 * @param {string} general - Le message pris sans corps JSON lisible.
 * @returns {Promise<string>} Le message à afficher.
 */
const errorMessage = async (err, general) => {
    let data = err.response && err.response.data
    if (data instanceof Blob) {
        try {
            data = JSON.parse(await readText(data))
        } catch (readErr) {
            // Corps qui n'est pas du JSON (page d'un mandataire, par exemple) : message général,
            // et le corps illisible journalisé
            console.warn('Unreadable error body of a failed transfer', readErr)
            data = null
        }
    }
    return (data && typeof data.error === 'string' && data.error) || general
}

function DatabaseActions() {
    const context = useContext(Context)
    const fileInputRef = useRef(null)
    const [uploading, setUploading] = useState(false)
    const [progress, setProgress] = useState(0)
    const [downloading, setDownloading] = useState(false)

    const handleUploadClick = () => fileInputRef.current?.click()

    const handleFileSelect = async (e) => {
        const file = e.target.files[0]
        if (!file) return

        // Validation simple : .db seul, comme le serveur, qui refuse toute autre extension
        const ext = file.name.substring(file.name.lastIndexOf('.')).toLowerCase()
        if (ext !== '.db') {
            alert('Le fichier doit être une base SQLite (.db)')
            return
        }

        // Un fichier du seuil exactement passe ; la taille d'un fichier refusé s'arrondit au Mo
        // supérieur, pour ne jamais s'afficher égale au seuil
        if (file.size > MAX_UPLOAD_MB * 1024 * 1024) {
            alert(`Fichier trop volumineux : ${Math.ceil(file.size / (1024 * 1024))} Mo (max ${MAX_UPLOAD_MB} Mo)`)
            return
        }

        setUploading(true)
        setProgress(0)

        const formData = new FormData()
        formData.append('dbFile', file)

        try {
            const res = await http.post('/api/db/upload', formData, {
                headers: {
                    'Content-Type': 'multipart/form-data'
                },
                onUploadProgress: (e) => {
                    setProgress(Math.round((e.loaded * 100) / e.total))
                }
            })

            if (res.data.success) {
                alert(`Upload réussi : ${res.data.filename}`)
                // Connexion automatique à la nouvelle base, par le nom que le serveur lui a donné
                // (suffixe d'horodatage si le nom était pris) ; la réponse ne porte aucun chemin
                setTimeout(() => context.setDb(res.data.filename), 500)
            }
        } catch (err) {
            const msg = await errorMessage(err, 'Erreur lors de l\'upload')
            alert(`Erreur : ${msg}`)
        } finally {
            setUploading(false)
            setProgress(0)
            fileInputRef.current.value = ''
        }
    }

    const handleDownload = async () => {
        const dbPath = localStorage.getItem('dbFile')

        if (!dbPath || !context.isConnected) {
            alert('Veuillez d\'abord sélectionner une base de données')
            return
        }

        setDownloading(true)

        try {
            const res = await http.get('/api/db/download', {
                params: { path: dbPath },
                responseType: 'blob'
            })

            // Créer lien de téléchargement
            const url = window.URL.createObjectURL(new Blob([res.data]))
            const link = document.createElement('a')
            link.href = url

            // Nom du fichier : le nom exact que l'en-tête porte, accents et idéogrammes compris
            const filename = downloadName(res.headers['content-disposition'], 'mwi_download.db')

            link.setAttribute('download', filename)
            document.body.appendChild(link)
            link.click()
            link.remove()
            window.URL.revokeObjectURL(url)

            alert(`Téléchargement de ${filename} démarré`)
        } catch (err) {
            const msg = await errorMessage(err, 'Erreur lors du téléchargement')
            alert(`Erreur : ${msg}`)
        } finally {
            setDownloading(false)
        }
    }

    return (
        <div style={{ display: 'flex', gap: '8px' }}>
            <input
                type="file"
                ref={fileInputRef}
                style={{ display: 'none' }}
                accept=".db"
                onChange={handleFileSelect}
            />

            <button
                className="btn btn-outline-primary btn-sm"
                onClick={handleUploadClick}
                disabled={uploading}
            >
                <i className="fas fa-upload"></i> Upload
                {uploading && ` ${progress}%`}
            </button>

            <button
                className="btn btn-outline-success btn-sm"
                onClick={handleDownload}
                disabled={downloading || !context.isConnected}
            >
                {downloading ? (
                    <i className="fas fa-spinner fa-spin"></i>
                ) : (
                    <i className="fas fa-download"></i>
                )}
            </button>
        </div>
    )
}

export default DatabaseActions
