// Fichier: client/src/components/DatabaseActions/DatabaseActions.js
// Description: Composant React pour gérer l'upload et le download de bases de données SQLite.
// Permet aux utilisateurs authentifiés d'uploader des fichiers .db/.sqlite vers le serveur
// et de télécharger la base de données actuellement active.

import React, { useState, useContext, useRef } from 'react'
import { Context } from '../../app/Context'
import axios from 'axios'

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

        // Validation simple
        const ext = file.name.substring(file.name.lastIndexOf('.')).toLowerCase()
        if (ext !== '.db' && ext !== '.sqlite') {
            alert('Le fichier doit être une base SQLite (.db ou .sqlite)')
            return
        }

        if (file.size > 1100 * 1024 * 1024) {
            alert(`Fichier trop volumineux : ${(file.size / (1024 * 1024 * 1024)).toFixed(2)} Go (max 1 Go)`)
            return
        }

        setUploading(true)
        setProgress(0)

        const formData = new FormData()
        formData.append('dbFile', file)
        const token = localStorage.getItem('auth_token')

        try {
            const res = await axios.post('/api/db/upload', formData, {
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'Content-Type': 'multipart/form-data'
                },
                onUploadProgress: (e) => {
                    setProgress(Math.round((e.loaded * 100) / e.total))
                }
            })

            if (res.data.success) {
                alert(`Upload réussi : ${res.data.filename}`)
                // Connexion automatique à la nouvelle base
                setTimeout(() => context.setDb(res.data.path), 500)
            }
        } catch (err) {
            const msg = err.response?.data?.error || 'Erreur lors de l\'upload'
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
        const token = localStorage.getItem('auth_token')

        try {
            const res = await axios.get('/api/db/download', {
                params: { path: dbPath },
                headers: { 'Authorization': `Bearer ${token}` },
                responseType: 'blob'
            })

            // Créer lien de téléchargement
            const url = window.URL.createObjectURL(new Blob([res.data]))
            const link = document.createElement('a')
            link.href = url

            // Extraire nom du fichier depuis header
            const contentDisposition = res.headers['content-disposition']
            let filename = 'mwi_download.db'
            if (contentDisposition) {
                const match = contentDisposition.match(/filename="(.+)"/)
                if (match) filename = match[1]
            }

            link.setAttribute('download', filename)
            document.body.appendChild(link)
            link.click()
            link.remove()
            window.URL.revokeObjectURL(url)

            alert(`Téléchargement de ${filename} démarré`)
        } catch (err) {
            const msg = err.response?.data?.error || 'Erreur lors du téléchargement'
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
                accept=".db,.sqlite"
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
