// Fichier: client/src/components/DatabaseActions/DatabaseActions.test.jsx
// Description: Tests de l'envoi et du téléchargement d'une base, rendus sous un contexte simulé,
// le client HTTP simulé : nom du fichier téléchargé, lu dans l'en-tête Content-Disposition, et
// message d'erreur du serveur affiché quand l'envoi ou le téléchargement échoue.

import React from 'react'
import {act, fireEvent, wait} from '@testing-library/react'
import http from '../../app/http'
import DatabaseActions from './DatabaseActions'
import {flushPromises, renderWithContext} from '../../testUtils'

jest.mock('../../app/http', () => ({
    __esModule: true,
    default: {get: jest.fn(), post: jest.fn()},
    setDatabase: jest.fn(),
}))

// A refusal of the server, as axios rejects it; a download asks for a Blob, and gets its error
// body as a Blob too
const refusal = (status, data) => Object.assign(new Error(`Request failed with status code ${status}`), {
    response: {status: status, data: data},
})
const jsonBlob = body => new Blob([JSON.stringify(body)], {type: 'application/json'})

let downloaded
beforeEach(() => {
    jest.resetAllMocks()
    localStorage.setItem('dbFile', '/data/mwi.db')
    jest.spyOn(window, 'alert').mockImplementation(() => {})
    // jsdom has no object URL, and does not follow a link: the name the link gives is recorded
    downloaded = []
    window.URL.createObjectURL = jest.fn(() => 'blob:mwi')
    window.URL.revokeObjectURL = jest.fn()
    jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () {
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
    jest.spyOn(console, 'warn').mockImplementation(() => {})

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
    jest.spyOn(console, 'warn').mockImplementation(() => {})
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
