// Fichier: client/src/setupTests.js
// Description: Ce fichier est utilisé pour configurer l'environnement de test de vitest
// avant l'exécution des tests. Il importe des matchers personnalisés pour Jest DOM,
// ce qui permet d'utiliser des assertions plus expressives lors des tests de composants React.

// jest-dom adds its matchers to the expect of vitest, for asserting on DOM nodes.
// allows you to do things like:
// expect(element).toHaveTextContent(/react/i)
// learn more: https://github.com/testing-library/jest-dom
import '@testing-library/jest-dom/extend-expect';

// Node 25 et suivants posent un localStorage global, inutilisable sans --localstorage-file, et
// vitest ne remplace pas une globale que Node définit déjà : les tests liraient celui de Node, qui
// vaut undefined. Celui de la page simulée reprend sa place ; sous Node 20, c'est déjà le sien.
Object.defineProperty(globalThis, 'localStorage', {
    value: globalThis.jsdom.window.localStorage,
    configurable: true,
    writable: true,
});
