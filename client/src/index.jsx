// Fichier: client/src/index.jsx
// Description: Point d'entrée principal de l'application React.
// Ce fichier est responsable du rendu du composant racine <App /> dans le DOM.

import React from 'react';
import ReactDOM from 'react-dom';
import App from './components/App/App';
import 'bootstrap/dist/css/bootstrap.min.css';

ReactDOM.render(<App />, document.getElementById('root'));
