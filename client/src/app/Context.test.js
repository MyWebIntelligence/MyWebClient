// Fichier: client/src/app/Context.test.js
// Description: Tests de caractérisation de ConfigContext : pour chaque opération, la requête
// émise et l'état qui en résulte. Le client HTTP partagé (http.js) est simulé ; les réponses
// imitent celles du serveur. Un test qui fige un défaut porte l'identifiant du constat.

import qs from 'qs'
import http, {setDatabase, setFailureHandler} from './http'
import {REQUEST_FUNCTIONS, flushPromises, refuse, renderConfigContext, reply, reported, route, unanswered} from '../testUtils'

vi.mock('./http', () => ({
    default: {get: vi.fn(), post: vi.fn()},
    setDatabase: vi.fn(),
    setFailureHandler: vi.fn(),
}))

const clone = value => JSON.parse(JSON.stringify(value))
const query = url => qs.parse(url.split('?')[1])
const pick = (object, keys) => Object.fromEntries(keys.map(key => [key, object[key]]))
// The URLs of the GET requests sent so far
const gets = () => http.get.mock.calls.map(([url]) => url)

// What the server answers, with the shapes of its routes: the land list carries ids and names
// only, /api/land the count of the expressions that pass the filters and the bounds of the land.
const LANDS = [{id: 1, name: 'first land'}, {id: 2, name: 'second land'}]
const BOUNDS = {minRelevance: 0, maxRelevance: 9, minDepth: 0, maxDepth: 4}
const land = (id, expressionCount) => ({
    id: id, name: `land ${id}`, description: 'synthetic', expressionCount: expressionCount, ...BOUNDS,
})
const EXPRESSIONS = [{id: 7, title: 'seven', domainId: 3, domainName: 'example.org', relevance: 2, tagCount: 1}]
const TREE = [{id: 1, name: 'parent', color: '#000000', children: [{id: 2, name: 'child', color: '#000000', children: []}]}]
const EXPRESSION = {id: 7, landId: 1, title: 'seven', readable: 'old text', images: null}
const TAGGED = [{id: 9, tag_id: 2, expression_id: 7, text: 'excerpt'}]

const engine = (count = 120) => ({
    '/api/lands': () => reply(clone(LANDS)),
    '/api/land': (body, url) => reply(land(Number(query(url).id), count)),
    '/api/expressions': () => reply(clone(EXPRESSIONS)),
    '/api/tags': () => reply(clone(TREE)),
    '/api/expression': (body, url) => reply({...EXPRESSION, id: Number(query(url).id)}),
    '/api/taggedContent': () => reply(clone(TAGGED)),
})

// Renders the provider, connects it to a database whose first land counts `count` expressions,
// lets every load that follows end, then forgets the requests sent so far.
const connect = async (count = 120) => {
    http.post.mockImplementation(route({'/api/connect': () => reply({database: 'mwi.db'})}))
    http.get.mockImplementation(route(engine(count)))
    const {context} = renderConfigContext()
    context().setDb('mwi.db')
    await flushPromises()
    http.get.mockClear()
    http.post.mockClear()
    setDatabase.mockClear()
    return context
}

// Under fake timers, at the end of a test: runs every timer still set, then counts the requests
// they sent and the timers left; a timer of the context would send a request.
const timersLeft = async () => {
    const sent = () => http.get.mock.calls.length + http.post.mock.calls.length
    const before = sent()
    vi.runAllTimers()
    await flushPromises()
    return {requests: sent() - before, timers: vi.getTimerCount()}
}

// Answers the POST requests of the given paths with `true`
const acceptPosts = (...paths) => {
    const handlers = {}
    paths.forEach(path => { handlers[path] = () => reply(true) })
    http.post.mockImplementation(route(handlers))
}

beforeEach(() => {
    vi.resetAllMocks()
    localStorage.clear()
    // Context.jsx logs every load; the test output keeps only the failures
    vi.spyOn(console, 'log').mockImplementation(() => {})
    http.get.mockImplementation(route({}))
    http.post.mockImplementation(route({}))
})

afterEach(() => {
    console.log.mockRestore()
    vi.useRealTimers()
})

// Reads and navigation

test('setDb connects then loads lands and first land', async () => {
    http.post.mockImplementation(route({'/api/connect': () => reply({database: 'mwi.db'})}))
    http.get.mockImplementation(route(engine()))
    const {context} = renderConfigContext()

    context().setDb('/data/mwi.db')

    expect(pick(context(), ['connecting', 'isConnected'])).toEqual({connecting: true, isConnected: false})
    await flushPromises()
    expect(http.post.mock.calls).toEqual([['/api/connect', {db: '/data/mwi.db'}]])
    expect(gets()).toEqual([
        '/api/lands',
        '/api/land?id=1&minRelevance=0&maxDepth=2',
        '/api/expressions?landId=1&minRelevance=0&maxDepth=2&offset=0&limit=50&sortColumn=id&sortOrder=1',
        '/api/tags?landId=1',
    ])
    expect(localStorage.getItem('dbFile')).toBe('/data/mwi.db')
    expect(setDatabase.mock.calls).toEqual([[null], ['mwi.db']])
    expect(pick(context(), [
        'isConnected', 'connecting', 'connectionError', 'lands', 'currentLand', 'resultCount',
        'pageCount', 'currentPage', 'expressions', 'isLoadingExpressions', 'tags',
    ])).toEqual({
        isConnected: true,
        connecting: false,
        connectionError: false,
        lands: LANDS,
        currentLand: land(1, 120),
        resultCount: 120,
        pageCount: 3,
        currentPage: 1,
        expressions: EXPRESSIONS,
        isLoadingExpressions: false,
        tags: TREE,
    })
})

test('setDb flags a connection error when the answer names no database', async () => {
    http.post.mockImplementation(route({'/api/connect': () => reply({})}))
    const {context} = renderConfigContext()

    context().setDb('mwi.db')
    await flushPromises()

    expect(pick(context(), ['isConnected', 'connecting', 'connectionError'])).toEqual({
        isConnected: false,
        connecting: false,
        connectionError: true,
    })
    expect(http.get).not.toHaveBeenCalled()
    expect(setDatabase.mock.calls).toEqual([[null]])
})

test('setDb without path clears db file key', async () => {
    const {context} = renderConfigContext()

    for (const designation of [null, '']) {
        localStorage.setItem('dbFile', '/data/mwi.db')
        context().setDb(designation)
        await flushPromises()

        expect(localStorage.getItem('dbFile')).toBeNull()
        expect(context().isConnected).toBe(false)
    }
    expect(http.post).not.toHaveBeenCalled()
    expect(http.get).not.toHaveBeenCalled()
    expect(setDatabase.mock.calls).toEqual([[null], [null]])
})

test('setDb does not mutate initial state', async () => {
    const {context} = renderConfigContext()

    // A connection the server has not answered yet, then a disconnection
    context().setDb('mwi.db')
    expect(context().connecting).toBe(true)
    await context().setDb(null)

    // Back to the state before any connection
    expect(pick(context(), ['connecting', 'isConnected', 'connectionError'])).toEqual({
        connecting: false,
        isConnected: false,
        connectionError: false,
    })
})

test('setDb handles database without land', async () => {
    http.post.mockImplementation(route({'/api/connect': () => reply({database: 'empty.db'})}))
    http.get.mockImplementation(route({...engine(), '/api/lands': () => reply([])}))
    const {context} = renderConfigContext()

    await context().setDb('empty.db')

    // Connected, with nothing to show: no land is asked for
    expect(gets()).toEqual(['/api/lands'])
    expect(pick(context(), ['isConnected', 'connecting', 'connectionError', 'lands', 'currentLand'])).toEqual({
        isConnected: true,
        connecting: false,
        connectionError: false,
        lands: [],
        currentLand: null,
    })
})

test('getLand handles missing land', async () => {
    const context = await connect()
    // The server answers false for a land that the database no longer has
    http.get.mockImplementation(route({...engine(), '/api/land': () => reply(false)}))

    await context().getLand(2)

    expect(pick(context(), ['currentLand', 'resultCount', 'pageCount'])).toEqual({
        currentLand: null,
        resultCount: 0,
        pageCount: 0,
    })
})

test('getLand requests count with current filters', async () => {
    vi.useFakeTimers()
    const context = await connect()
    context().setCurrentDepth(5)
    vi.advanceTimersByTime(400)
    await flushPromises()
    http.get.mockClear()
    http.get.mockImplementation(route(engine(75)))

    context().getLand(1)
    await flushPromises()

    // The land is the current one: neither the list nor the tags are loaded again
    expect(gets()).toEqual(['/api/land?id=1&minRelevance=0&maxDepth=5'])
    expect(pick(context(), ['currentLand', 'resultCount', 'pageCount', 'currentPage', 'currentDepth'])).toEqual({
        currentLand: land(1, 75),
        resultCount: 75,
        pageCount: 2,
        currentPage: 1,
        currentDepth: 5,
    })
    expect(await timersLeft()).toEqual({requests: 0, timers: 0})
})

test('getLand reads slider bounds from land reply', async () => {
    const context = await connect()
    const bounds = {minRelevance: 2, maxRelevance: 7, minDepth: 1, maxDepth: 3}
    http.get.mockImplementation(route({...engine(), '/api/land': () => reply({...land(2, 30), ...bounds})}))

    await context().getLand(2)

    // The bounds of the land, and the filters back to their defaults
    expect(pick(context(), [
        'minRelevance', 'maxRelevance', 'minDepth', 'maxDepth', 'currentRelevance', 'currentDepth',
    ])).toEqual({...bounds, currentRelevance: 0, currentDepth: 2})
})

test('getLand reads slider bounds again for the same land', async () => {
    const context = await connect()
    // The land already open, asked for again: its reply carries bounds that changed since
    const bounds = {minRelevance: 2, maxRelevance: 7, minDepth: 1, maxDepth: 3}
    http.get.mockImplementation(route({...engine(), '/api/land': () => reply({...land(1, 30), ...bounds})}))

    await context().getLand(1)

    expect(pick(context(), ['minRelevance', 'maxRelevance', 'minDepth', 'maxDepth'])).toEqual(bounds)
})

test('getLand leaves bounds unset when reply has none', async () => {
    const context = await connect()
    // A land that the list loaded at connection does not show, answered by a server that sends
    // no bounds
    http.get.mockImplementation(route({
        ...engine(),
        '/api/land': () => reply({id: 3, name: 'land 3', description: 'synthetic', expressionCount: 10}),
    }))

    await context().getLand(3)

    expect(pick(context(), ['minRelevance', 'maxRelevance', 'minDepth', 'maxDepth', 'resultCount'])).toEqual({
        minRelevance: undefined, maxRelevance: undefined, minDepth: undefined, maxDepth: undefined, resultCount: 10,
    })
    expect(gets().slice(-2)).toEqual([
        '/api/expressions?landId=3&minRelevance=0&maxDepth=2&offset=0&limit=50&sortColumn=id&sortOrder=1',
        '/api/tags?landId=3',
    ])
})

test('getLand on land switch resets filters and loads expressions and tags', async () => {
    vi.useFakeTimers()
    const context = await connect()
    context().setCurrentDepth(4)
    context().setCurrentPage(2)
    vi.advanceTimersByTime(400)
    await flushPromises()
    http.get.mockClear()

    context().getLand(2)
    await flushPromises()

    expect(gets()).toEqual([
        '/api/land?id=2&minRelevance=0&maxDepth=2',
        '/api/expressions?landId=2&minRelevance=0&maxDepth=2&offset=0&limit=50&sortColumn=id&sortOrder=1',
        '/api/tags?landId=2',
    ])
    expect(pick(context(), [
        'currentLand', 'currentRelevance', 'currentDepth', 'currentPage', 'taggedContent', 'allTaggedContent',
    ])).toEqual({
        currentLand: land(2, 120),
        currentRelevance: 0,
        currentDepth: 2,
        currentPage: 1,
        taggedContent: [],
        allTaggedContent: null,
    })
    expect(await timersLeft()).toEqual({requests: 0, timers: 0})
})

test('getExpressions sends filters paging and sort', async () => {
    vi.useFakeTimers()
    const context = await connect()
    context().setCurrentDepth(1)
    // The land reply first, before the sort and the page change
    await flushPromises()
    context().setSortColumn('title')
    context().setCurrentPage(2)
    vi.advanceTimersByTime(400)
    await flushPromises()
    http.get.mockClear()
    http.get.mockImplementation(route({'/api/expressions': () => reply([{id: 8, title: 'eight'}])}))

    context().getExpressions(1)
    await flushPromises()

    expect(gets()).toEqual([
        '/api/expressions?landId=1&minRelevance=0&maxDepth=1&offset=50&limit=50&sortColumn=title&sortOrder=1',
    ])
    expect(pick(context(), ['expressions', 'isLoadingExpressions'])).toEqual({
        expressions: [{id: 8, title: 'eight'}],
        isLoadingExpressions: false,
    })
    expect(await timersLeft()).toEqual({requests: 0, timers: 0})
})

test('getDomain stores domain', async () => {
    const domain = {id: 4, name: 'example.org', expressionCount: 3}
    http.get.mockImplementation(route({'/api/domain': () => reply(domain)}))
    const {context} = renderConfigContext()

    context().getDomain(4)
    await flushPromises()

    expect(gets()).toEqual(['/api/domain?id=4'])
    expect(context().currentDomain).toEqual(domain)
    expect(typeof context().currentDomainTS).toBe('number')

    context().getDomain(null)

    expect(context().currentDomain).toBeNull()
    expect(gets()).toHaveLength(1)
})

test('getExpression stores expression then loads its tagged content', async () => {
    http.get.mockImplementation(route(engine()))
    const {context} = renderConfigContext()

    context().getExpression(7)
    await flushPromises()

    expect(gets()).toEqual(['/api/expression?id=7', '/api/taggedContent?expressionId=7'])
    expect(pick(context(), ['currentExpression', 'taggedContent'])).toEqual({
        currentExpression: EXPRESSION,
        taggedContent: TAGGED,
    })
    expect(typeof context().currentExpressionTS).toBe('number')

    context().getExpression(null)

    expect(pick(context(), ['currentExpression', 'taggedContent'])).toEqual({currentExpression: null, taggedContent: []})
    expect(gets()).toHaveLength(2)
})

test('getPrevExpression opens previous', async () => {
    const context = await connect()
    http.get.mockImplementation(route({...engine(), '/api/prev': () => reply(6)}))

    context().getPrevExpression(7, 1)
    await flushPromises()

    expect(gets()).toEqual([
        '/api/prev?id=7&landId=1&minRelevance=0&maxDepth=2&sortColumn=id&sortOrder=1',
        '/api/expression?id=6',
        '/api/taggedContent?expressionId=6',
    ])
    expect(context().currentExpression.id).toBe(6)

    // At the head of the list the server answers null, which closes the expression
    http.get.mockImplementation(route({...engine(), '/api/prev': () => reply(null)}))
    context().getPrevExpression(6, 1)
    await flushPromises()

    expect(context().currentExpression).toBeNull()
})

test('getNextExpression opens next', async () => {
    const context = await connect()
    http.get.mockImplementation(route({...engine(), '/api/next': () => reply(8)}))

    context().getNextExpression(7, 1)
    await flushPromises()

    expect(gets()).toEqual([
        '/api/next?id=7&landId=1&minRelevance=0&maxDepth=2&sortColumn=id&sortOrder=1',
        '/api/expression?id=8',
        '/api/taggedContent?expressionId=8',
    ])
    expect(context().currentExpression.id).toBe(8)

    http.get.mockImplementation(route({...engine(), '/api/next': () => reply(null)}))
    context().getNextExpression(8, 1)
    await flushPromises()

    expect(context().currentExpression).toBeNull()
})

test('getTags stores tree', async () => {
    http.get.mockImplementation(route(engine()))
    const {context} = renderConfigContext()

    context().getTags(1)
    await flushPromises()

    expect(gets()).toEqual(['/api/tags?landId=1'])
    expect(context().tags).toEqual(TREE)

    context().getTags(null)

    expect(context().tags).toEqual([])
    expect(gets()).toHaveLength(1)
})

test('getTaggedContent stores list', async () => {
    http.get.mockImplementation(route(engine()))
    const {context} = renderConfigContext()

    context().getTaggedContent({expressionId: 7})
    await flushPromises()

    expect(gets()).toEqual(['/api/taggedContent?expressionId=7'])
    expect(context().taggedContent).toEqual(TAGGED)

    context().getTaggedContent(null)

    expect(context().taggedContent).toEqual([])
    expect(gets()).toHaveLength(1)
})

test('getAllTaggedContent stores list with timestamp', async () => {
    http.get.mockImplementation(route(engine()))
    const {context} = renderConfigContext()

    context().getAllTaggedContent({landId: 1, tagId: 3})
    await flushPromises()

    expect(gets()).toEqual(['/api/taggedContent?landId=1&tagId=3'])
    expect(context().allTaggedContent).toEqual(TAGGED)
    expect(typeof context().allTaggedContentTS).toBe('number')

    context().getAllTaggedContent(null)

    expect(context().allTaggedContent).toBeNull()
    expect(gets()).toHaveLength(1)
})

// Writes and filters

test('deleteExpression sends ids and raises loading flag', async () => {
    acceptPosts('/api/deleteExpression')
    const {context} = renderConfigContext()

    context().deleteExpression([3, 4])

    expect(context().isLoadingExpressions).toBe(true)
    await flushPromises()
    expect(http.post.mock.calls).toEqual([['/api/deleteExpression', {id: [3, 4]}]])
    // Only a load of the list lowers the flag; the deletion loads nothing
    expect(context().isLoadingExpressions).toBe(true)
    expect(http.get).not.toHaveBeenCalled()
    // The log names a deletion, not a load
    expect(console.log.mock.calls).toEqual([['Deleted expression(s) #3,4']])
})

test('countExpressionDeletion posts dry run and resolves counts', async () => {
    http.post.mockImplementation(route({'/api/deleteExpression': () => reply({deleted: 2, taggedContentDeleted: 3})}))
    const {context} = renderConfigContext()

    await expect(context().countExpressionDeletion([3, 4])).resolves.toEqual({deleted: 2, taggedContentDeleted: 3})

    expect(http.post.mock.calls).toEqual([['/api/deleteExpression', {id: [3, 4], dryRun: true}]])
    // A count deletes nothing: no loading flag, nothing loaded again
    expect(context().isLoadingExpressions).toBe(false)
    expect(http.get).not.toHaveBeenCalled()
})

test('getReadable replaces readable of current expression', async () => {
    http.get.mockImplementation(route({...engine(), '/api/readable': () => reply('extracted text')}))
    const {context} = renderConfigContext()
    context().getExpression(7)
    await flushPromises()
    const opened = context().currentExpression
    http.get.mockClear()

    context().getReadable(7)
    await flushPromises()

    expect(gets()).toEqual(['/api/readable?id=7'])
    // The expression object is changed in place, under a new timestamp
    expect(context().currentExpression).toBe(opened)
    expect(opened.readable).toBe('extracted text')
})

test('saveReadable posts id and content', async () => {
    acceptPosts('/api/readable')
    const {context} = renderConfigContext()

    context().saveReadable(7, 'edited text')
    await flushPromises()

    expect(http.post.mock.calls).toEqual([['/api/readable', {id: 7, content: 'edited text'}]])
    expect(http.get).not.toHaveBeenCalled()
})

test('setTags posts tree only when changed', async () => {
    const context = await connect()
    context().getExpression(7)
    await flushPromises()
    http.get.mockClear()
    acceptPosts('/api/tags')

    context().setTags(clone(TREE))
    await flushPromises()

    expect(http.post).not.toHaveBeenCalled()
    expect(http.get).not.toHaveBeenCalled()

    const renamed = clone(TREE)
    renamed[0].children[0].name = 'renamed'
    context().setTags(renamed)

    // The tree in place first, then the tree the server answers once saved
    expect(context().tags).toBe(renamed)
    await flushPromises()
    expect(http.post.mock.calls).toEqual([['/api/tags', {landId: 1, tags: renamed}]])
    expect(gets()).toEqual(['/api/tags?landId=1', '/api/taggedContent?expressionId=7'])
    expect(context().tags).toEqual(TREE)
})

test('setTags ignores a change of color alone (defect CLI-052)', async () => {
    const context = await connect()
    acceptPosts('/api/tags')
    const recolored = clone(TREE)
    recolored[0].color = '#ff0000'

    context().setTags(recolored)
    await flushPromises()

    // The new color stays in the local tree and never reaches the server
    expect(http.post).not.toHaveBeenCalled()
    expect(context().tags[0].color).toBe('#ff0000')
})

test('updateTag posts then reloads tags', async () => {
    const context = await connect()
    acceptPosts('/api/updateTag')

    context().updateTag({id: 2, name: 'renamed', color: '#00ff00', children: []})
    await flushPromises()

    expect(http.post.mock.calls).toEqual([['/api/updateTag', {id: 2, name: 'renamed', color: '#00ff00'}]])
    expect(gets()).toEqual(['/api/tags?landId=1'])
})

test('updateTag skips unsaved tag', async () => {
    const context = await connect()
    acceptPosts('/api/updateTag')

    // A tag just added to the tree, which the server has not saved yet: it has no id
    await context().updateTag({name: 'New tag', color: '#ff0000', children: []})
    await context().updateTag({id: null, name: 'New tag', color: '#ff0000', children: []})

    expect(http.post).not.toHaveBeenCalled()
    expect(http.get).not.toHaveBeenCalled()
})

test('deleteTag posts id then reloads tags and tagged content', async () => {
    const context = await connect()
    // An expression open, the panel of the tagged contents of the land open, a tag filter in place,
    // as the selector of TaggedContent sets it: the id in a string
    context().getExpression(7)
    context().getAllTaggedContent({landId: 1})
    context().setTagFilter('1')
    await flushPromises()
    http.get.mockClear()
    // The tree of the server once child is deleted
    let stored = [{...clone(TREE)[0], children: []}]
    http.get.mockImplementation(route({...engine(), '/api/tags': () => reply(clone(stored))}))
    http.post.mockImplementation(route({'/api/deleteTag': () => reply({deletedTags: 1, deletedTaggedContent: 1})}))

    await expect(context().deleteTag(2, {name: 'child'})).resolves.toEqual({deletedTags: 1, deletedTaggedContent: 1})

    // The id and the name shown: the tree is not sent
    expect(http.post.mock.calls).toEqual([['/api/deleteTag', {id: 2, name: 'child'}]])
    // The tree, then each list of tagged contents in view, under the tag filter in place, which
    // still designates a tag of the tree
    expect(gets()).toEqual([
        '/api/tags?landId=1',
        '/api/taggedContent?expressionId=7&tagId=1',
        '/api/taggedContent?landId=1&tagId=1',
    ])
    expect(context().currentTagFilter).toBe('1')

    // The filter on the tag deleted: once the tree is reloaded, the filter goes, and the lists of
    // tagged contents come back without it
    http.get.mockClear()
    http.post.mockClear()
    stored = []
    // The tree in place when each list of tagged contents is asked
    const treeWhenAsked = []
    http.get.mockImplementation(route({
        ...engine(),
        '/api/tags': () => reply(clone(stored)),
        '/api/taggedContent': () => {
            treeWhenAsked.push(clone(context().tags))
            return reply(clone(TAGGED))
        },
    }))

    await context().deleteTag(1, {name: 'parent'})

    expect(http.post.mock.calls).toEqual([['/api/deleteTag', {id: 1, name: 'parent'}]])
    expect(gets()).toEqual([
        '/api/tags?landId=1',
        '/api/taggedContent?expressionId=7',
        '/api/taggedContent?landId=1',
    ])
    // Each list is asked once the tree of the server is in place
    expect(treeWhenAsked).toEqual([[], []])
    expect(context().currentTagFilter).toBeNull()

    // No expression open, the panel closed, no filter: the tree only
    context().getExpression(null)
    context().getAllTaggedContent(null)
    context().setTagFilter(null)
    await flushPromises()
    http.get.mockClear()
    http.post.mockClear()

    await context().deleteTag(2, {name: 'child'})

    expect(http.post.mock.calls).toEqual([['/api/deleteTag', {id: 2, name: 'child'}]])
    expect(gets()).toEqual(['/api/tags?landId=1'])
})

test('deleteTag dry run resolves counts', async () => {
    const context = await connect()
    context().getExpression(7)
    await flushPromises()
    http.get.mockClear()
    http.post.mockImplementation(route({'/api/deleteTag': () => reply({deletedTags: 2, deletedTaggedContent: 1})}))

    await expect(context().deleteTag(1, {name: 'parent', dryRun: true})).resolves.toEqual({deletedTags: 2, deletedTaggedContent: 1})

    expect(http.post.mock.calls).toEqual([['/api/deleteTag', {id: 1, name: 'parent', dryRun: true}]])
    // A count deletes nothing: nothing is loaded again
    expect(http.get).not.toHaveBeenCalled()

    // The tag deleted elsewhere: the count answers 404, the tree of the land comes back, then the
    // count rejects; the test holds the tree back
    http.post.mockImplementation(route({'/api/deleteTag': () => refuse(404, {error: 'Tag with id 1 not found.'})}))
    let release
    http.get.mockImplementation(route({'/api/tags': () => new Promise(resolve => { release = () => resolve({data: []}) })}))
    let rejected = false

    const counting = context().deleteTag(1, {name: 'parent', dryRun: true})
    counting.catch(() => { rejected = true })
    await flushPromises()
    // The tree is asked, and the count waits for it
    expect(gets()).toEqual(['/api/tags?landId=1'])
    expect(rejected).toBe(false)
    release()

    await expect(counting).rejects.toMatchObject({response: {status: 404}})
    expect(context().tags).toEqual([])

    // Any other failure rejects without a reload. A reload, were there one, would answer at once:
    // the count would then fail on the assertion below, and not on the time limit of the test.
    http.get.mockClear()
    http.get.mockImplementation(route({'/api/tags': () => reply([])}))
    http.post.mockImplementation(route({'/api/deleteTag': () => refuse(503, {error: 'Database is busy'})}))

    await expect(context().deleteTag(1, {name: 'parent', dryRun: true})).rejects.toMatchObject({response: {status: 503}})

    expect(http.get).not.toHaveBeenCalled()
})

test('land tagged content is read without opening the panel', async () => {
    const context = await connect()
    http.get.mockImplementation(route(engine()))

    await expect(context().readTaggedContent({landId: 1})).resolves.toEqual(TAGGED)

    expect(gets()).toEqual(['/api/taggedContent?landId=1'])
    // The panel of the tagged contents of the land stays closed
    expect(context().allTaggedContent).toBeNull()
})

test('deleteTaggedContent reloads expression or land list', async () => {
    const context = await connect()
    context().getExpression(7)
    context().setTagFilter(4)
    await flushPromises()
    http.get.mockClear()
    acceptPosts('/api/deleteTaggedContent')

    context().deleteTaggedContent(9)
    await flushPromises()

    expect(http.post.mock.calls).toEqual([['/api/deleteTaggedContent', {id: 9}]])
    expect(gets()).toEqual(['/api/taggedContent?expressionId=7'])

    http.get.mockClear()
    context().deleteTaggedContent(9, true)
    await flushPromises()

    // The contents of the land load again under the tag filter in place, as updateTagContent does
    expect(gets()).toEqual(['/api/taggedContent?landId=1&tagId=4'])
})

test('deleteTaggedContent keeps the tag filter when it reloads the land list', async () => {
    const context = await connect()
    // The contents of the land: the server keeps those of the tag a filter names
    const contents = [...TAGGED, {id: 10, tag_id: 1, expression_id: 7, text: 'other excerpt'}]
    const kept = url => query(url).tagId === undefined ? contents : contents.filter(content => String(content.tag_id) === query(url).tagId)
    http.get.mockImplementation(route({...engine(), '/api/taggedContent': (body, url) => reply(clone(kept(url)))}))
    // The panel of the land, open under the filter of the selector, which gives the id as a string
    context().setTagFilter('2')
    context().getAllTaggedContent({landId: 1, tagId: '2'})
    await flushPromises()
    http.get.mockClear()
    acceptPosts('/api/deleteTaggedContent')

    await context().deleteTaggedContent(9, true)

    // The panel shows again the contents of the filtered tag only
    expect(gets()).toEqual(['/api/taggedContent?landId=1&tagId=2'])
    expect(context().allTaggedContent).toEqual(TAGGED)

    // Without a filter, every content of the land
    context().setTagFilter(null)
    http.get.mockClear()
    await context().deleteTaggedContent(9, true)

    expect(gets()).toEqual(['/api/taggedContent?landId=1'])
    expect(context().allTaggedContent).toEqual(contents)
})

test('tagContent posts then reloads content and expression', async () => {
    const context = await connect()
    context().getExpression(7)
    await flushPromises()
    http.get.mockClear()
    // The server answers a creation with 201 and the id of the new row
    http.post.mockImplementation(route({'/api/tagContent': () => reply({id: 12, message: 'Tagged content created successfully'})}))

    context().tagContent(2, 7, 'some text', 4, 13)
    await flushPromises()

    expect(http.post.mock.calls).toEqual([['/api/tagContent', {tagId: 2, expressionId: 7, text: 'some text', start: 4, end: 13}]])
    // The tagged content, then the expression, which loads its tagged content again
    expect(gets()).toEqual([
        '/api/taggedContent?expressionId=7',
        '/api/expression?id=7',
        '/api/taggedContent?expressionId=7',
    ])
})

test('updateTagContent reloads with current tag filter', async () => {
    const context = await connect()
    context().getExpression(7)
    context().setTagFilter(4)
    await flushPromises()
    http.get.mockClear()
    acceptPosts('/api/updateTagContent')

    context().updateTagContent(11, 2)
    await flushPromises()

    // The tag only: strict, so that a text key, even undefined, fails
    expect(http.post.mock.calls).toStrictEqual([['/api/updateTagContent', {contentId: 11, tagId: 2}]])
    expect(gets()).toEqual(['/api/taggedContent?expressionId=7&tagId=4'])

    http.get.mockClear()
    context().updateTagContent(11, 2, true)
    await flushPromises()

    expect(gets()).toEqual(['/api/taggedContent?landId=1&tagId=4'])
})

test('context exposes no media deletion', async () => {
    http.get.mockImplementation(route(engine()))
    const {context} = renderConfigContext()
    context().getExpression(7)
    await flushPromises()

    // The deletion of a media is withdrawn (CLI-037): no key of the context names a media, and
    // nothing has asked the server for one
    expect(Object.keys(context()).filter(key => /media/i.test(key))).toEqual([])
    expect(http.post.mock.calls.filter(([url]) => url === '/api/deleteMedia')).toEqual([])
})

test('setCurrentRelevance keeps page one after land reply', async () => {
    vi.useFakeTimers()
    const context = await connect(200)
    context().setCurrentPage(3)
    vi.advanceTimersByTime(400)
    await flushPromises()
    http.get.mockClear()

    context().setCurrentRelevance(5)

    expect(context().currentPage).toBe(1)
    await flushPromises()
    // The land reply leaves the page alone
    expect(context().currentPage).toBe(1)
    vi.advanceTimersByTime(400)
    await flushPromises()
    expect(gets()).toEqual([
        '/api/land?id=1&minRelevance=5&maxDepth=2',
        '/api/expressions?landId=1&minRelevance=5&maxDepth=2&offset=0&limit=50&sortColumn=id&sortOrder=1',
    ])
    expect(await timersLeft()).toEqual({requests: 0, timers: 0})
})

test('setCurrentDepth resets page and reloads expressions', async () => {
    vi.useFakeTimers()
    const context = await connect(200)
    context().setCurrentPage(3)
    vi.advanceTimersByTime(400)
    await flushPromises()
    http.get.mockClear()

    context().setCurrentDepth(1)
    await flushPromises()
    vi.advanceTimersByTime(400)
    await flushPromises()

    // The count, then the first page of the list, both under the new depth
    expect(gets()).toEqual([
        '/api/land?id=1&minRelevance=0&maxDepth=1',
        '/api/expressions?landId=1&minRelevance=0&maxDepth=1&offset=0&limit=50&sortColumn=id&sortOrder=1',
    ])
    expect(pick(context(), ['currentDepth', 'currentPage'])).toEqual({currentDepth: 1, currentPage: 1})
    expect(await timersLeft()).toEqual({requests: 0, timers: 0})
})

test('depth zero is sent as zero', async () => {
    vi.useFakeTimers()
    const context = await connect()

    context().setCurrentDepth(0)
    vi.advanceTimersByTime(400)
    await flushPromises()

    expect(gets()).toEqual([
        '/api/land?id=1&minRelevance=0&maxDepth=0',
        '/api/expressions?landId=1&minRelevance=0&maxDepth=0&offset=0&limit=50&sortColumn=id&sortOrder=1',
    ])
    expect(await timersLeft()).toEqual({requests: 0, timers: 0})
})

test('setCurrentPage loads expressions after 400 ms', async () => {
    vi.useFakeTimers()
    const context = await connect(200)

    context().setCurrentPage(2)

    expect(pick(context(), ['isLoadingExpressions', 'currentPage'])).toEqual({isLoadingExpressions: true, currentPage: 2})
    vi.advanceTimersByTime(399)
    await flushPromises()
    expect(http.get).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    await flushPromises()
    expect(gets()).toEqual([
        '/api/expressions?landId=1&minRelevance=0&maxDepth=2&offset=50&limit=50&sortColumn=id&sortOrder=1',
    ])
    expect(context().isLoadingExpressions).toBe(false)
    expect(await timersLeft()).toEqual({requests: 0, timers: 0})
})

test('setSortColumn toggles order on same column', async () => {
    const context = await connect()
    const sort = () => pick(context(), ['sortColumn', 'sortOrder'])

    context().setSortColumn('title')
    await flushPromises()
    expect(sort()).toEqual({sortColumn: 'title', sortOrder: 1})

    context().setSortColumn('title')
    await flushPromises()
    expect(sort()).toEqual({sortColumn: 'title', sortOrder: -1})

    // Another column keeps the order in place
    context().setSortColumn('relevance')
    await flushPromises()
    expect(sort()).toEqual({sortColumn: 'relevance', sortOrder: -1})
    expect(gets().map(url => pick(query(url), ['sortColumn', 'sortOrder']))).toEqual([
        {sortColumn: 'title', sortOrder: '1'},
        {sortColumn: 'title', sortOrder: '-1'},
        {sortColumn: 'relevance', sortOrder: '-1'},
    ])
})

// Promises returned by the operations

test('every http operation returns a promise', async () => {
    const context = await connect()
    context().getExpression(7)
    await flushPromises()
    // From here every request stays pending: only what each operation returns is read
    http.get.mockReset()
    http.post.mockReset()
    http.get.mockImplementation(route({}))
    http.post.mockImplementation(route({}))
    const renamed = clone(TREE)
    renamed[0].name = 'renamed'
    const sending = {
        getLand: () => context().getLand(1),
        getExpressions: () => context().getExpressions(1),
        getDomain: () => context().getDomain(3),
        getExpression: () => context().getExpression(7),
        deleteExpression: () => context().deleteExpression(7),
        countExpressionDeletion: () => context().countExpressionDeletion(7),
        getPrevExpression: () => context().getPrevExpression(7, 1),
        getNextExpression: () => context().getNextExpression(7, 1),
        getReadable: () => context().getReadable(7),
        saveReadable: () => context().saveReadable(7, 'edited text'),
        getTags: () => context().getTags(1),
        setTags: () => context().setTags(renamed),
        updateTag: () => context().updateTag({id: 2, name: 'renamed', color: '#00ff00'}),
        deleteTag: () => context().deleteTag(2, {name: 'child'}),
        getTaggedContent: () => context().getTaggedContent({expressionId: 7}),
        getAllTaggedContent: () => context().getAllTaggedContent({landId: 1}),
        readTaggedContent: () => context().readTaggedContent({landId: 1}),
        deleteTaggedContent: () => context().deleteTaggedContent(9),
        tagContent: () => context().tagContent(2, 7, 'some text', 4, 13),
        updateTagContent: () => context().updateTagContent(11, 2),
        setDb: () => context().setDb('mwi.db'),
    }
    const isPromise = calls => Object.fromEntries(Object.keys(calls).map(name => [name, calls[name]() instanceof Promise]))
    const allTrue = calls => Object.fromEntries(Object.keys(calls).map(name => [name, true]))

    expect(Object.keys(sending).sort()).toEqual([...REQUEST_FUNCTIONS].sort())
    expect(isPromise(sending)).toEqual(allTrue(sending))
    // One request each
    expect(http.get.mock.calls.length + http.post.mock.calls.length).toBe(21)

    // Without a request to send, the promise is already resolved
    http.get.mockClear()
    http.post.mockClear()
    const silent = {
        'getLand(null)': () => context().getLand(null),
        'getDomain(null)': () => context().getDomain(null),
        'getExpression(null)': () => context().getExpression(null),
        'getTags(null)': () => context().getTags(null),
        'getTaggedContent(null)': () => context().getTaggedContent(null),
        'getAllTaggedContent(null)': () => context().getAllTaggedContent(null),
        'setTags(unchanged)': () => context().setTags(context().tags),
        'setDb(null)': () => context().setDb(null),
    }
    const settled = {}
    Object.keys(silent).forEach(name => {
        settled[name] = false
        const returned = silent[name]()
        if (returned instanceof Promise) {
            returned.then(() => { settled[name] = true })
        }
    })
    await flushPromises()

    expect(settled).toEqual(allTrue(silent))
    expect(http.get).not.toHaveBeenCalled()
    expect(http.post).not.toHaveBeenCalled()
})

test('the returned promise settles after the reloads it chains', async () => {
    const context = await connect()
    context().getExpression(7)
    await flushPromises()
    http.post.mockImplementation(route({
        '/api/connect': () => reply({database: 'mwi.db'}),
        '/api/tags': () => reply(true),
        '/api/updateTag': () => reply(true),
        '/api/deleteTag': () => reply({deletedTags: 1, deletedTaggedContent: 0}),
        '/api/deleteTaggedContent': () => reply(true),
        '/api/tagContent': () => reply({id: 12, message: 'Tagged content created successfully'}),
        '/api/updateTagContent': () => reply(true),
    }))
    const renamed = clone(TREE)
    renamed[0].name = 'renamed'
    // Each operation, and the path of a load it chains, whose answers the test holds back: an
    // operation that chains several loads comes once for each
    const operations = {
        getLand: [() => context().getLand(2), '/api/tags'],
        'getLand, list': [() => context().getLand(1), '/api/expressions'],
        getExpression: [() => context().getExpression(7), '/api/taggedContent'],
        getPrevExpression: [() => context().getPrevExpression(7, 1), '/api/taggedContent'],
        getNextExpression: [() => context().getNextExpression(7, 1), '/api/taggedContent'],
        setTags: [() => context().setTags(renamed), '/api/tags'],
        'setTags, tagged content': [() => context().setTags(renamed), '/api/taggedContent'],
        updateTag: [() => context().updateTag({id: 2, name: 'renamed', color: '#00ff00'}), '/api/tags'],
        deleteTag: [() => context().deleteTag(2, {name: 'child'}), '/api/tags'],
        'deleteTag, tagged content': [() => context().deleteTag(2, {name: 'child'}), '/api/taggedContent'],
        deleteTaggedContent: [() => context().deleteTaggedContent(9), '/api/taggedContent'],
        tagContent: [() => context().tagContent(2, 7, 'some text', 4, 13), '/api/taggedContent'],
        'tagContent, expression': [() => context().tagContent(2, 7, 'some text', 4, 13), '/api/expression'],
        updateTagContent: [() => context().updateTagContent(11, 2), '/api/taggedContent'],
        setDb: [() => context().setDb('mwi.db'), '/api/tags'],
    }
    const seen = {}
    for (const name of Object.keys(operations)) {
        const [operation, path] = operations[name]
        const held = []
        const answers = {...engine(), '/api/prev': () => reply(6), '/api/next': () => reply(8)}
        http.get.mockImplementation(route({
            ...answers,
            [path]: (body, url) => new Promise(resolve => held.push(() => resolve(answers[path](body, url)))),
        }))
        let settled = false
        const returned = operation()
        returned.then(() => { settled = true })
        await flushPromises()
        seen[name] = {held: held.length > 0, settledWhileHeld: settled}
        for (let round = 0; round < 3 && !settled; round++) {
            held.splice(0).forEach(release => release())
            await flushPromises()
        }
        seen[name].settledOnceReleased = settled
    }

    const expected = {held: true, settledWhileHeld: false, settledOnceReleased: true}
    expect(seen).toEqual(Object.fromEntries(Object.keys(operations).map(name => [name, expected])))
})

test('deleteExpression resolves after server reply', async () => {
    let answer
    http.post.mockImplementation(route({'/api/deleteExpression': () => new Promise(resolve => { answer = resolve })}))
    const {context} = renderConfigContext()
    let settled = false

    const deleting = context().deleteExpression(7).then(() => { settled = true })
    await flushPromises()

    expect(settled).toBe(false)
    answer({data: true})
    await deleting
    expect(settled).toBe(true)
})

test('saveReadable resolves with server answer', async () => {
    acceptPosts('/api/readable')
    const {context} = renderConfigContext()

    await expect(context().saveReadable(7, 'edited text')).resolves.toBe(true)
})

test('getReadable resolves with the extracted text', async () => {
    http.get.mockImplementation(route({...engine(), '/api/readable': () => reply('extracted text')}))
    const {context} = renderConfigContext()
    context().getExpression(7)
    await flushPromises()

    await expect(context().getReadable(7)).resolves.toBe('extracted text')
})

test('getReadable answered after leaving the expression changes nothing', async () => {
    let answer
    http.get.mockImplementation(route({...engine(), '/api/readable': () => new Promise(resolve => { answer = resolve })}))
    const {context} = renderConfigContext()
    context().getExpression(7)
    await flushPromises()

    // Expression 8 opened before the server answers about expression 7
    const extraction = context().getReadable(7)
    context().getExpression(8)
    await flushPromises()
    answer({data: 'extracted text'})

    await expect(extraction).resolves.toBe('extracted text')
    expect(pick(context().currentExpression, ['id', 'readable'])).toEqual({id: 8, readable: 'old text'})

    // The expression closed before the server answers: nothing to write into
    const late = context().getReadable(8)
    context().getExpression(null)
    answer({data: 'extracted text'})

    await expect(late).resolves.toBe('extracted text')
    expect(context().currentExpression).toBeNull()
})

test('rejected request rejects the returned promise', async () => {
    const context = await connect()
    http.get.mockImplementation(route({
        ...engine(),
        '/api/expressions': () => refuse(500),
        // The expression answers, the load of its tagged content fails
        '/api/taggedContent': () => refuse(503),
    }))
    http.post.mockImplementation(route({'/api/deleteExpression': () => refuse(403)}))

    await expect(context().getExpressions(1)).rejects.toMatchObject({response: {status: 500}})
    await expect(context().deleteExpression(7)).rejects.toMatchObject({response: {status: 403}})
    await expect(context().getExpression(7)).rejects.toMatchObject({response: {status: 503}})
})

// Failed requests, reported in one place

test('failed read sets error and clears loading flags', async () => {
    const context = await connect()
    // A deletion that the server has not answered yet raises the loading flag
    context().deleteExpression(7)
    expect(context().isLoadingExpressions).toBe(true)
    http.get.mockImplementation(route({
        '/api/expressions': () => reported(setFailureHandler, refuse(500, {error: 'Database error in getExpressions', request_id: 'f00d'})),
        '/api/domain': () => reported(setFailureHandler, unanswered()),
        // The page of a proxy, and a body whose error is not a label
        '/api/tags': () => reported(setFailureHandler, refuse(502, '<html><body>Bad gateway</body></html>')),
        '/api/taggedContent': () => reported(setFailureHandler, refuse(500, {error: {code: 'SQLITE_ERROR'}})),
    }))

    // The rejection still reaches the caller
    await expect(context().getExpressions(1)).rejects.toMatchObject({response: {status: 500}})

    // The label of the server and the id of its log line, in a message of the interface
    expect(pick(context(), ['lastError', 'isLoadingExpressions', 'connecting'])).toEqual({
        lastError: {status: 500, message: 'La requête a échoué (statut 500) : Database error in getExpressions', requestId: 'f00d'},
        isLoadingExpressions: false,
        connecting: false,
    })

    // A server that does not answer at all
    await expect(context().getDomain(4)).rejects.toThrow('Network Error')

    expect(context().lastError).toEqual({status: null, message: 'Le serveur ne répond pas : la requête n\'a pas abouti', requestId: null})

    // Neither a raw body nor anything but a label of the server reaches the message
    await expect(context().getTags(1)).rejects.toMatchObject({response: {status: 502}})
    expect(context().lastError).toEqual({status: 502, message: 'La requête a échoué (statut 502)', requestId: null})
    await expect(context().getTaggedContent({landId: 1})).rejects.toMatchObject({response: {status: 500}})
    expect(context().lastError).toEqual({status: 500, message: 'La requête a échoué (statut 500)', requestId: null})
})

test('failed connection load clears connecting flag', async () => {
    http.post.mockImplementation(route({'/api/connect': () => reply({database: 'mwi.db'})}))
    // The connection is accepted, then the land list fails
    http.get.mockImplementation(route({'/api/lands': () => reported(setFailureHandler, refuse(503, {error: 'Database is busy'}))}))
    const {context} = renderConfigContext()

    await expect(context().setDb('mwi.db')).rejects.toMatchObject({response: {status: 503}})

    expect(pick(context(), ['connecting', 'lastError'])).toEqual({
        connecting: false,
        lastError: {status: 503, message: 'La requête a échoué (statut 503) : Database is busy', requestId: null},
    })
})

test('failed write sets error and resyncs local state', async () => {
    const context = await connect()
    http.post.mockImplementation(route({
        '/api/tags': () => reported(setFailureHandler, refuse(503, {error: 'Database error committing tags', request_id: 'beef'})),
    }))
    const added = [...clone(TREE), {name: 'New tag', color: '#007bff', children: []}]

    const saving = context().setTags(added)
    // The tree in place first, as before the answer
    expect(context().tags).toBe(added)
    await expect(saving).rejects.toMatchObject({response: {status: 503}})

    // The tree of the server again, and the error to show
    expect(gets()).toEqual(['/api/tags?landId=1'])
    expect(context().tags).toEqual(TREE)
    expect(context().lastError).toEqual({
        status: 503, message: 'La requête a échoué (statut 503) : Database error committing tags', requestId: 'beef',
    })

    // A deletion refused because the id of the tag shown now names another tag, then because the
    // tag is gone: each time the tree of the server comes back, then the rejection goes on
    const renamed = clone(TREE)
    renamed[0].children[0].name = 'other'
    http.get.mockClear()
    http.get.mockImplementation(route({...engine(), '/api/tags': () => reply(clone(renamed))}))
    const conflict = 'Tag with id 2 is named "other", not "child": reload the tags'
    http.post.mockImplementation(route({'/api/deleteTag': () => reported(setFailureHandler, refuse(409, {error: conflict}))}))

    await expect(context().deleteTag(2, {name: 'child'})).rejects.toMatchObject({response: {status: 409}})

    expect(gets()).toEqual(['/api/tags?landId=1'])
    expect(context().tags).toEqual(renamed)
    expect(context().lastError).toEqual({status: 409, message: `La requête a échoué (statut 409) : ${conflict}`, requestId: null})

    const gone = [{...clone(TREE)[0], children: []}]
    http.get.mockClear()
    http.get.mockImplementation(route({...engine(), '/api/tags': () => reply(clone(gone))}))
    http.post.mockImplementation(route({'/api/deleteTag': () => reported(setFailureHandler, refuse(404, {error: 'Tag with id 2 not found.'}))}))

    await expect(context().deleteTag(2, {name: 'other'})).rejects.toMatchObject({response: {status: 404}})

    expect(gets()).toEqual(['/api/tags?landId=1'])
    expect(context().tags).toEqual(gone)
    expect(context().lastError).toEqual({status: 404, message: 'La requête a échoué (statut 404) : Tag with id 2 not found.', requestId: null})
})

test('the context registers its failure handler while mounted', () => {
    const {context, unmount} = renderConfigContext()
    const registered = setFailureHandler.mock.calls.map(([handler]) => handler)

    unmount()

    expect(registered).toEqual([expect.any(Function)])
    expect(context().lastError).toBeNull()
    // Unmounted, no failure reaches it any more
    expect(setFailureHandler.mock.calls.map(([handler]) => handler)).toEqual([registered[0], null])
})
