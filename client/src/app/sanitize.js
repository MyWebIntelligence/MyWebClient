// Fichier: client/src/app/sanitize.js
// Description: Assainissement du HTML que l'interface injecte dans la page. Le texte lisible d'une
// expression est du markdown rendu par marked, qui laisse passer le HTML brut des pages
// collectées. DOMPurify, avec son profil HTML seul, n'en garde que les éléments et attributs
// inertes : ni script, ni attribut de gestionnaire d'événement (onerror, onclick...), ni URL
// javascript:, ni lien data:, ni SVG, ni MathML. Titres, listes, liens, images, tableaux et mise
// en forme passent tels quels, sauf l'attribut target d'un lien et l'identifiant qui porte le nom
// d'une propriété du document ou d'un formulaire (images, title, method...) ; cadres, objets et
// balises inconnues disparaissent, le texte de ces dernières gardé.

import DOMPurify from 'dompurify'

/**
 * Assainit un fragment HTML avant son injection dans la page.
 * @param {string} html - Le fragment, rendu par marked par exemple.
 * @returns {string} Le même fragment, sans contenu actif.
 */
export const sanitizeHtml = html => DOMPurify.sanitize(html, {USE_PROFILES: {html: true}})
