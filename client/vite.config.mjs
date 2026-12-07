// Fichier: client/vite.config.mjs
// Description: Configuration de Vite pour l'interface : le build de production, que le serveur sert
// en production, le serveur de développement, qui relaie les appels de l'API au serveur, et les
// tests, que vitest lance.

import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
    plugins: [react()],
    build: {
        // Le dossier que server/src/app.js sert en production ; client/public y est copié tel quel
        outDir: 'build'
    },
    server: {
        // L'adresse d'écoute vient de HOST, la boucle locale par défaut : jamais toutes les
        // interfaces du poste. Le fichier compose de développement pose HOST=0.0.0.0, pour que le
        // port publié joigne le conteneur.
        host: process.env.HOST || '127.0.0.1',
        port: 3000,
        // Un port déjà pris arrête le serveur, au lieu d'en prendre un autre que rien ne publie
        strictPort: true,
        // Les appels de l'interface sous /api vont au serveur, qui écoute sur la boucle locale. La
        // clé commence par ^ : Vite la lit comme une expression régulière, essayée sur le chemin
        // et sa requête. Elle ne prend que le préfixe et ce qui est dessous, comme la garde de
        // server/src/app.js ; un chemin qui ne fait que commencer par ces lettres (/apidocs) reste
        // une page de l'interface, comme en production.
        proxy: {
            '^/api([/?]|$)': 'http://127.0.0.1:5001'
        }
    },
    test: {
        // test, expect et les crochets en globales : @testing-library/react y inscrit son
        // nettoyage après chaque test, et jest-dom étend l'expect global
        globals: true,
        environment: 'jsdom',
        setupFiles: './src/setupTests.js',
        // Les fichiers de test de src seulement, en .js comme en .jsx
        include: ['src/**/*.{test,spec}.{js,jsx}']
    }
})
