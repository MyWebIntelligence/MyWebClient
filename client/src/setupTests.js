// Fichier: client/src/setupTests.js
// Description: Ce fichier est utilisé pour configurer l'environnement de test de vitest
// avant l'exécution des tests. Il importe des matchers personnalisés pour Jest DOM,
// ce qui permet d'utiliser des assertions plus expressives lors des tests de composants React.

// jest-dom adds its matchers to the expect of vitest, for asserting on DOM nodes.
// allows you to do things like:
// expect(element).toHaveTextContent(/react/i)
// learn more: https://github.com/testing-library/jest-dom
import '@testing-library/jest-dom/extend-expect';
import ReactDOM from 'react-dom';
import {act} from 'react-dom/test-utils';
import {fireEvent} from '@testing-library/react/pure';

// React 18 signale par console.error chaque appel de ReactDOM.render, la racine héritée que
// l'application garde (index.jsx) et par laquelle @testing-library/react 9.5 rend chaque test. Ce
// seul message est écarté, et seulement pendant ces appels : tout autre message émis pendant le
// rendu, avertissements de React compris, passe tel quel à la console ou à l'espion d'un test.
const legacyRootNotice = 'Warning: ReactDOM.render is no longer supported in React 18.';
const legacyRender = ReactDOM.render;
ReactDOM.render = function render(...args) {
    const consoleError = console.error;
    console.error = (...messages) => {
        if (typeof messages[0] === 'string' && messages[0].startsWith(legacyRootNotice)) {
            return;
        }
        consoleError.apply(console, messages);
    };
    try {
        return legacyRender.apply(this, args);
    } finally {
        console.error = consoleError;
    }
};

// React 18 émet aussi deux avis une seule fois par fichier de test, au premier appel : celui de
// act de react-dom/test-utils, par lequel @testing-library/react 9.5 enveloppe rendus et
// événements, et celui de unmountComponentAtNode, par lequel il nettoie. Ils partent ici, vers la
// console, avant qu'un test n'espionne console.error : un test qui l'espionne ne les reçoit pas,
// qu'il soit lancé seul ou après d'autres.
act(() => {});
ReactDOM.unmountComponentAtNode(document.createElement('div'));

// Depuis React 17, onBlur vient de l'événement natif focusout, que fireEvent.blur de
// @testing-library/react 9.5 n'envoie pas : il part ici avant blur, comme le fait fireEvent.blur
// dans les versions suivantes de la bibliothèque.
const blur = fireEvent.blur;
fireEvent.blur = (...args) => {
    fireEvent.focusOut(...args);
    return blur(...args);
};

// Node 25 et suivants posent un localStorage global, inutilisable sans --localstorage-file, et
// vitest ne remplace pas une globale que Node définit déjà : les tests liraient celui de Node, qui
// vaut undefined. Celui de la page simulée reprend sa place ; sous Node 20, c'est déjà le sien.
Object.defineProperty(globalThis, 'localStorage', {
    value: globalThis.jsdom.window.localStorage,
    configurable: true,
    writable: true,
});
