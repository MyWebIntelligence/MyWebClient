// Fichier: client/src/components/DatabaseActions/DatabaseActions.test.jsx
// Description: Tests de l'envoi et du téléchargement d'une base, rendus sous un contexte simulé,
// le client HTTP simulé : nom du fichier téléchargé, lu dans l'en-tête Content-Disposition,
// message d'erreur du serveur affiché quand l'envoi ou le téléchargement échoue, connexion à la
// base envoyée par son nom, refus d'un fichier qui n'est pas en .db ou qui dépasse le seuil de
// taille avant tout envoi.

import React from 'react'
import {act, fireEvent, wait} from '@testing-library/react'
import http from '../../app/http'
import DatabaseActions from './DatabaseActions'
import {flushPromises, renderWithContext} from '../../testUtils'

vi.mock('../../app/http', () => ({
    default: {get: vi.fn(), post: vi.fn()},
    setDatabase: vi.fn(),
}))

// A refusal of the server, as axios rejects it; a download asks for a Blob, and gets its error
// body as a Blob too
const refusal = (status, data) => Object.assign(new Error(`Request failed with status code ${status}`), {
    response: {status: status, data: data},
})
const jsonBlob = body => new Blob([JSON.stringify(body)], {type: 'application/json'})

let downloaded
beforeEach(() => {
    vi.resetAllMocks()
    localStorage.setItem('dbFile', '/data/mwi.db')
    vi.spyOn(window, 'alert').mockImplementation(() => {})
    // jsdom has no object URL, and does not follow a link: the name the link gives is recorded
    downloaded = []
    window.URL.createObjectURL = vi.fn(() => 'blob:mwi')
    window.URL.revokeObjectURL = vi.fn()
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () {
        downloaded.push(this.getAttribute('download'))
    })
})

afterEach(() => {
    localStorage.clear()
    window.alert.mockRestore()
    HTMLAnchorElement.prototype.click.mockRestore()
    delete window.URL.createObjectURL
    delete window.URL.revokeObjectURL
    if (console.warn.mockRestore) {
        console.warn.mockRestore()
    }
    vi.useRealTimers()
})

const alerts = () => window.alert.mock.calls.map(([message]) => message)

// Clicks the download button, the server answering with this Content-Disposition header
const download = async disposition => {
    http.get.mockImplementation(() => Promise.resolve({
        data: new Blob(['SQLite format 3']),
        headers: {'content-disposition': disposition},
    }))
    const {container} = renderWithContext(<DatabaseActions/>, {isConnected: true})
    await act(async () => {
        fireEvent.click(container.querySelector('.btn-outline-success'))
        await flushPromises()
    })
}

test('download takes the exact accented name of filename*', async () => {
    // The header as the server writes it: an ASCII fallback, then the exact name in UTF-8
    await download("attachment; filename=\"ete_2026-11-27T10-00-00.db\"; filename*=UTF-8''%C3%A9t%C3%A9_2026-11-27T10-00-00.db")

    expect(http.get.mock.calls).toEqual([['/api/db/download', {params: {path: '/data/mwi.db'}, responseType: 'blob'}]])
    expect(downloaded).toEqual(['été_2026-11-27T10-00-00.db'])
    expect(alerts()).toEqual(['Téléchargement de été_2026-11-27T10-00-00.db démarré'])
})

test('download takes the exact name in ideographs of filename*', async () => {
    await download("attachment; filename=\"__.db\"; filename*=UTF-8''%E5%9C%9F%E5%9C%B0.db")

    expect(downloaded).toEqual(['土地.db'])
})

test('download falls back on filename without filename*', async () => {
    await download('attachment; filename="mwi_2026-11-27T10-00-00.db"')

    expect(downloaded).toEqual(['mwi_2026-11-27T10-00-00.db'])
})

test('download falls back on an unquoted filename', async () => {
    await download('attachment; filename=mwi_2026-11-27T10-00-00.db')

    expect(downloaded).toEqual(['mwi_2026-11-27T10-00-00.db'])
})

test('download falls back on the default name for an empty filename', async () => {
    await download('attachment; filename=""')

    expect(downloaded).toEqual(['mwi_download.db'])
})

test('download falls back on filename when filename* does not decode', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    // %E5%9C is the start of a character, cut short
    await download("attachment; filename=\"__.db\"; filename*=UTF-8''%E5%9C.db")

    expect(downloaded).toEqual(['__.db'])
    expect(console.warn.mock.calls.map(([message]) => message)).toEqual(['Undecodable filename* in Content-Disposition'])
})

test('failed download shows the error message of the server', async () => {
    const errors = {
        422: "Le fichier n'est pas une base SQLite lisible",
        503: 'Trop de téléchargements en cours, réessayer dans un instant',
        507: 'Espace disque insuffisant pour préparer le téléchargement',
    }
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const {container} = renderWithContext(<DatabaseActions/>, {isConnected: true})
    // The error body, a Blob, is read by a FileReader, which answers two turns of the event loop
    // later in jsdom: each click waits for its message, the button being disabled until then
    const failWith = async (status, body) => {
        const count = window.alert.mock.calls.length
        http.get.mockImplementationOnce(() => Promise.reject(refusal(status, body)))
        fireEvent.click(container.querySelector('.btn-outline-success'))
        await wait(() => expect(window.alert).toHaveBeenCalledTimes(count + 1))
    }

    for (const [status, error] of Object.entries(errors)) {
        await failWith(Number(status), jsonBlob({error: error}))
    }
    // A body that is not JSON keeps the general message
    await failWith(502, new Blob(['<html>Bad gateway</html>']))

    expect(alerts()).toEqual([...Object.values(errors).map(error => `Erreur : ${error}`), 'Erreur : Erreur lors du téléchargement'])
    expect(downloaded).toEqual([])
    // The unreadable body is logged
    expect(console.warn.mock.calls.map(([message]) => message)).toEqual(['Unreadable error body of a failed transfer'])
})

test('failed upload shows the error message of the server', async () => {
    const {container} = renderWithContext(<DatabaseActions/>, {isConnected: true})
    const input = container.querySelector('input[type="file"]')
    const send = async () => {
        await act(async () => {
            fireEvent.change(input, {target: {files: [new File(['SQLite format 3'], 'mwi.db')]}})
            await flushPromises()
        })
    }

    http.post.mockImplementationOnce(() => Promise.reject(refusal(413, {error: 'Fichier trop volumineux'})))
    await send()
    http.post.mockImplementationOnce(() => Promise.reject(refusal(400, {error: 'Nom de fichier invalide'})))
    await send()

    expect(http.post.mock.calls.map(([url]) => url)).toEqual(['/api/db/upload', '/api/db/upload'])
    expect(alerts()).toEqual(['Erreur : Fichier trop volumineux', 'Erreur : Nom de fichier invalide'])
})

// Chooses a file in the hidden input of the upload button
const choose = async (container, file) => {
    await act(async () => {
        fireEvent.change(container.querySelector('input[type="file"]'), {target: {files: [file]}})
        await flushPromises()
    })
}

test('connects to the uploaded file by name', async () => {
    vi.useFakeTimers()
    // The answer of the server: the name it gave the file, a timestamp suffix when the name was
    // taken, and no path
    http.post.mockImplementation(() => Promise.resolve({
        data: {success: true, filename: 'mwi_1765000000000.db', size: 15},
    }))
    const {container, context} = renderWithContext(<DatabaseActions/>, {isConnected: true})

    await choose(container, new File(['SQLite format 3'], 'mwi.db'))
    expect(alerts()).toEqual(['Upload réussi : mwi_1765000000000.db'])
    expect(context().setDb).not.toHaveBeenCalled()
    await act(async () => {
        vi.advanceTimersByTime(500)
        await flushPromises()
    })

    expect(context().setDb.mock.calls).toEqual([['mwi_1765000000000.db']])
    expect(vi.getTimerCount()).toBe(0)
})

test('refuses a sqlite file before upload', async () => {
    const {container} = renderWithContext(<DatabaseActions/>, {isConnected: true})

    await choose(container, new File(['SQLite format 3'], 'corpus.sqlite'))

    expect(http.post).not.toHaveBeenCalled()
    expect(alerts()).toEqual(['Le fichier doit être une base SQLite (.db)'])
    // The file picker offers .db files only: such a file is chosen only through "all files"
    expect(container.querySelector('input[type="file"]').getAttribute('accept')).toBe('.db')
})

test('refuses a file over the size limit and names that limit', async () => {
    vi.useFakeTimers()
    const limit = 1100 * 1024 * 1024
    http.post.mockImplementation(() => Promise.resolve({
        data: {success: true, filename: 'limite.db', size: limit},
    }))
    // A .db file of the given size, without allocating it: the size is set on the File itself
    const sized = (name, size) => Object.defineProperty(new File(['SQLite format 3'], name), 'size', {value: size})
    const {container} = renderWithContext(<DatabaseActions/>, {isConnected: true})

    // 1100 MB and one byte: refused before any upload, the message naming the limit in MB
    await choose(container, sized('trop.db', limit + 1))
    expect(http.post).not.toHaveBeenCalled()
    expect(alerts()).toEqual(['Fichier trop volumineux : 1101 Mo (max 1100 Mo)'])

    // 1100 MB exactly: sent
    const atLimit = sized('limite.db', limit)
    await choose(container, atLimit)
    expect(http.post.mock.calls.map(([url]) => url)).toEqual(['/api/db/upload'])
    expect(http.post.mock.calls[0][1].get('dbFile')).toBe(atLimit)
    expect(alerts()).toEqual(['Fichier trop volumineux : 1101 Mo (max 1100 Mo)', 'Upload réussi : limite.db'])
})
