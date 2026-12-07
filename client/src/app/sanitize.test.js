// Fichier: client/src/app/sanitize.test.js
// Description: Tests de l'assainissement du HTML injecté dans la page. Les fragments sont du HTML
// déjà rendu, tel que marked le produit depuis le texte lisible : ces tests n'importent pas
// marked. Ils tournent sous le jsdom de vitest ; le navigateur, lui, assainit avec son propre DOM.

import {sanitizeHtml} from './sanitize'

// The text a reader sees, once the fragment is in the page
const textOf = html => {
    const holder = document.createElement('div')
    holder.innerHTML = html
    return holder.textContent
}

test('removes script elements', () => {
    expect([
        '<p>Before</p><script>alert(1)</script><p>after</p>',
        '<p>Text<script src="https://example.org/a.js"></script></p>',
        '<p>Text</p><SCRIPT>alert(1)</SCRIPT>',
    ].map(sanitizeHtml)).toEqual([
        '<p>Before</p><p>after</p>',
        '<p>Text</p>',
        '<p>Text</p>',
    ])
})

test('removes event handler attributes', () => {
    expect([
        '<p><img src="https://example.org/a.png" alt="A" onerror="alert(1)"></p>',
        '<p onclick="alert(1)">Click</p>',
        '<a href="https://example.org/" onmouseover="alert(1)" ONFOCUS="alert(2)">link</a>',
        '<details open ontoggle="alert(1)"><summary>More</summary>Hidden</details>',
    ].map(sanitizeHtml)).toEqual([
        '<p><img src="https://example.org/a.png" alt="A"></p>',
        '<p>Click</p>',
        '<a href="https://example.org/">link</a>',
        '<details open=""><summary>More</summary>Hidden</details>',
    ])
})

test('drops javascript: URLs from links and images', () => {
    expect([
        '<a href="javascript:alert(1)">link</a>',
        '<a href="JaVaScRiPt:alert(1)">link</a>',
        '<a href=" javascript:alert(1)">link</a>',
        '<a href="&#106;avascript:alert(1)">link</a>',
        '<a href="java&#x09;script:alert(1)">link</a>',
        '<img src="javascript:alert(1)" alt="A">',
        '<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">link</a>',
    ].map(sanitizeHtml)).toEqual([
        '<a>link</a>',
        '<a>link</a>',
        '<a>link</a>',
        '<a>link</a>',
        '<a>link</a>',
        '<img alt="A">',
        '<a>link</a>',
    ])
})

test('removes the target of a link and an id named after a property of the document or a form', () => {
    // An anchor to such a heading then leads nowhere; other ids stay, as in the fragments below
    expect([
        '<a href="https://example.org/" target="_blank">link</a>',
        '<h1 id="images">Images</h1><h2 id="title">Title</h2><p><a href="#images">anchor</a></p>',
        '<h2 id="method">Method</h2>',
    ].map(sanitizeHtml)).toEqual([
        '<a href="https://example.org/">link</a>',
        '<h1>Images</h1><h2>Title</h2><p><a href="#images">anchor</a></p>',
        '<h2>Method</h2>',
    ])
})

test('removes SVG, MathML, frames, objects and unknown elements, keeping the text of the latter', () => {
    expect([
        '<p>Text</p><svg><circle r="1"></circle></svg>',
        '<p>Text</p><math><mi>x</mi></math>',
        '<p>Video</p><iframe src="https://example.org/embed"></iframe>',
        '<object data="a.swf"><embed src="a.swf"></object><p>end</p>',
        '<my-widget>text</my-widget>',
    ].map(sanitizeHtml)).toEqual([
        '<p>Text</p>',
        '<p>Text</p>',
        '<p>Video</p>',
        '<p>end</p>',
        'text',
    ])
})

test('keeps the text content of rendered readable fragments', () => {
    const fragments = {
        headings: '<h1 id="first-part">First part</h1>\n<h2 id="a-section">A section</h2>\n<p>Body of the section.</p>\n',
        lists: '<ul>\n<li>one</li>\n<li>two <em>stressed</em></li>\n</ul>\n<ol start="3">\n<li>three</li>\n</ol>\n',
        links: '<p>See <a href="https://example.org/page" title="A page">the page</a> and <a href="/relative">this one</a>.</p>\n',
        images: '<p><img src="https://example.org/a.png" alt="A picture"> and <img src="data:image/png;base64,iVBORw0KGgo=" alt="inline"></p>\n',
        table: '<table>\n<thead>\n<tr>\n<th align="left">Name</th>\n<th>Count</th>\n</tr>\n</thead>\n<tbody><tr>\n<td align="left">alpha</td>\n<td>2</td>\n</tr>\n</tbody></table>\n',
        inline: '<p>Some <strong>bold</strong>, <code>a &lt; b</code>, <span class="note">a note</span>, <sup>1</sup> and<br>a new line.</p>\n<blockquote>\n<p>Quoted</p>\n</blockquote>\n<pre><code class="language-js">const a = 1 &lt; 2\n</code></pre>\n',
    }
    const sanitized = Object.fromEntries(Object.entries(fragments).map(([name, html]) => [name, sanitizeHtml(html)]))

    // Nothing to remove: the markup comes out as it went in, and so does the text the reader sees
    expect(sanitized).toEqual(fragments)
    expect(Object.values(sanitized).map(textOf)).toEqual(Object.values(fragments).map(textOf))
})
