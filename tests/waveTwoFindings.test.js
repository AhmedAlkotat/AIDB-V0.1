// Batch E / Wave 2: regression tests of the deferred Wave-1 findings that were fixed (M1 and M4 are covered end to end in
// httpIntegration.test.js; the contract tests M5 are in contractServices.test.js), and of the archive query machinery.

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { archivePageCount, archiveTypeOptions, buildArchiveQuery, DEFAULT_ARCHIVE_SORT, EMPTY_FILTERS, KNOWN_DOCUMENT_TYPES } from '../src/domain/document/archiveFilter.js'
import { createMockDocumentService } from '../src/dev/mockDocumentService.js'
import { createMemoryDocumentStore } from '../src/services/documentStore.js'
import { API_ERROR, ApiError, createApiClient } from '../src/services/apiClient.js'
import { createHttpDocumentService } from '../src/services/httpDocumentService.js'
import { createSharedReads } from '../src/services/httpSupport.js'
import { showLoadFailure } from '../src/startupError.js'
import { createLiveResource } from '../src/state/resource/liveResource.js'
import { createQueryResource } from '../src/state/resource/queryResource.js'
import { createContractServer } from '../scripts/contract-server/server.mjs'
import { deferredPromise, errorResponse, jsonResponse, clientFor, scripted, noContent } from './httpHelpers.js'
import { makeSnapshot } from './sessionHelpers.js'

const tick = () => new Promise((resolve) => setImmediate(resolve))

// ---------------------------------------------------------------------------------------------------------------------
describe('L1 — the timeout covers reading the body, not only waiting for the headers', () => {
  const stalledBody = (signalOf) =>
    async (url, init) => {
      signalOf?.(init.signal)
      // The headers arrive at once; the body never does (until the request is aborted).
      const body = new ReadableStream({
        start(controller) {
          init.signal.addEventListener('abort', () => controller.error(init.signal.reason), { once: true })
        },
      })
      return new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } })
    }

  test('a server that sends the headers and then stalls ends with a timeout error, not a screen that waits forever', async () => {
    const client = createApiClient({ baseUrl: 'http://x/api', fetchImpl: stalledBody(), timeoutMs: 30 })
    const error = await client.get('/documents').then(() => null, (failure) => failure)
    assert.ok(error instanceof ApiError)
    assert.equal(error.code, API_ERROR.timeout)
  })

  test('the same holds for a binary download and for an error body that stalls (the status still decides the error)', async () => {
    const download = createApiClient({ baseUrl: 'http://x/api', fetchImpl: stalledBody(), timeoutMs: 30 })
    assert.equal((await download.get('/f', { responseType: 'blob' }).then(() => null, (failure) => failure)).code, API_ERROR.timeout)

    const failing = createApiClient({
      baseUrl: 'http://x/api',
      timeoutMs: 30,
      fetchImpl: async (url, init) => new Response(new ReadableStream({ start: (controller) => init.signal.addEventListener('abort', () => controller.error(init.signal.reason), { once: true }) }), { status: 500 }),
    })
    const error = await failing.get('/x').then(() => null, (failure) => failure)
    assert.equal(error.code, API_ERROR.server)
    assert.equal(error.status, 500)
  })

  test('the timer is released when the body arrives in time (a finished call never aborts itself later) and a caller\'s cancel while reading is a cancellation, not a timeout', async () => {
    let seen
    const ok = createApiClient({ baseUrl: 'http://x/api', fetchImpl: async (url, init) => ((seen = init.signal), jsonResponse({ ok: true })), timeoutMs: 40 })
    assert.deepEqual(await ok.get('/x'), { ok: true })
    await new Promise((resolve) => setTimeout(resolve, 80))
    assert.equal(seen.aborted, false)

    const controller = new AbortController()
    const slow = createApiClient({ baseUrl: 'http://x/api', fetchImpl: stalledBody(), timeoutMs: 5000 })
    const pending = slow.get('/x', { signal: controller.signal })
    setTimeout(() => controller.abort(), 10)
    await assert.rejects(pending, (error) => error.name === 'AbortError')
  })
})

// ---------------------------------------------------------------------------------------------------------------------
describe('L3 — the development simulation supports every sort the contract names', () => {
  let clock = '2026-01-01T00:00:00.000Z'
  const store = createMemoryDocumentStore({ now: () => clock })
  const make = (id, name, createdAt) => {
    clock = createdAt // the store stamps each document with its clock
    return store.create({ id, name, snapshot: makeSnapshot(), ownerId: 'u1', workflow: { phase: 'completed' } })
  }
  const actor = { id: 'u1', role: 'employee' }
  const service = createMockDocumentService({ context: { currentActor: () => actor, documents: store, hasGuestMarker: () => false }, store, seed: () => {} })

  test('uploadedAt_desc (default), uploadedAt_asc and name_asc', async () => {
    store.reset()
    make('a', 'جيم.pdf', '2026-01-03T00:00:00.000Z')
    make('b', 'ألف.pdf', '2026-01-01T00:00:00.000Z')
    make('c', 'باء.pdf', '2026-01-02T00:00:00.000Z')
    const names = async (sort) => (await service.listPage({ view: 'all', sort })).items.map((item) => item.name)
    assert.deepEqual(await names(undefined), ['جيم.pdf', 'باء.pdf', 'ألف.pdf'])
    assert.deepEqual(await names('uploadedAt_desc'), ['جيم.pdf', 'باء.pdf', 'ألف.pdf'])
    assert.deepEqual(await names('uploadedAt_asc'), ['ألف.pdf', 'باء.pdf', 'جيم.pdf'])
    assert.deepEqual(await names('name_asc'), ['ألف.pdf', 'باء.pdf', 'جيم.pdf'])
  })

  test('paging and the synchronous peek of the first render give the same page; the actor hint scopes the answer', async () => {
    store.reset()
    for (let index = 1; index <= 5; index += 1) make(`d${index}`, `مستند ${index}.pdf`, `2026-01-0${index}T00:00:00.000Z`)
    const query = { view: 'all', sort: 'name_asc', page: 2, pageSize: 2 }
    const page = await service.listPage(query)
    assert.deepEqual(service.peekPage(query), page)
    assert.deepEqual([page.items.length, page.total, page.page, page.pageSize], [2, 5, 2, 2])
    assert.deepEqual((await service.listPage({ view: 'all' }, { actor: { id: 'someone-else', role: 'employee' } })).items, [])
  })
})

// ---------------------------------------------------------------------------------------------------------------------
describe('L4 — a chunk that cannot be loaded is reported on the page, never a blank screen', () => {
  test('showLoadFailure writes Arabic and English text, the error NAME only (no stack, no message), and a reload button', () => {
    const made = []
    const fakeDocument = { createElement: (tag) => { const node = { tag, children: [], style: {}, setAttribute() {}, appendChild(child) { this.children.push(child) }, addEventListener() {} }; made.push(node); return node } }
    const previous = globalThis.document
    globalThis.document = fakeDocument
    let shown
    try {
      showLoadFailure(Object.assign(new TypeError('Failed to fetch dynamically imported module: https://secret.example/x.js'), { stack: 'at secret' }), { replaceChildren: (box) => (shown = box) })
      showLoadFailure(new Error('x'), null) // no root: nothing happens
    } finally {
      globalThis.document = previous
    }
    const text = shown.children.map((child) => child.textContent ?? '').join(' | ')
    assert.match(text, /تعذّر تحميل التطبيق/)
    assert.match(text, /could not be loaded/)
    assert.match(text, /\(TypeError\)/)
    assert.equal(/secret/.test(text), false)
    assert.ok(shown.children.some((child) => child.tag === 'button'))
    assert.ok(shown.children.some((child) => child.dir === 'rtl'))
  })

  test('main.jsx reports a failed application load instead of leaving the page blank', async () => {
    const { readFile } = await import('node:fs/promises')
    const source = await readFile(new URL('../src/main.jsx', import.meta.url), 'utf8')
    assert.match(source, /import\('\.\/bootstrap\.jsx'\)[\s\S]*\.catch\(\(error\) => showLoadFailure\(error\)\)/)
  })
})

// ---------------------------------------------------------------------------------------------------------------------
describe('L5 — the contract server\'s simulation controls are not available to web pages', () => {
  test('a request with an Origin header (a browser) is refused and gets no CORS headers; a script without one works', async () => {
    const running = await createContractServer().listen(0)
    try {
      const fromPage = await fetch(`${running.control}/reset`, { method: 'POST', headers: { Origin: 'http://evil.example', 'Content-Type': 'application/json' }, body: '{}' })
      assert.equal(fromPage.status, 403)
      assert.equal(fromPage.headers.get('access-control-allow-origin'), null)
      const preflight = await fetch(`${running.control}/reset`, { method: 'OPTIONS', headers: { Origin: 'http://evil.example', 'Access-Control-Request-Method': 'POST' } })
      assert.equal(preflight.headers.get('access-control-allow-origin'), null)
      const fromScript = await fetch(`${running.control}/reset`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      assert.equal(fromScript.status, 200)
      // The API itself still serves a page (a real browser calls it).
      const api = await fetch(`${running.url}/auth/refresh`, { method: 'POST', headers: { Origin: 'http://localhost:5199' } })
      assert.equal(api.headers.get('access-control-allow-origin'), 'http://localhost:5199')
    } finally {
      await running.close()
    }
  })
})

// ---------------------------------------------------------------------------------------------------------------------
describe('L7 — identical reads in flight are made once (polling amplification)', () => {
  test('three screens re-reading the list at the same tick send ONE request; a later tick sends another', async () => {
    const gate = deferredPromise()
    const fetchImpl = scripted({ 'GET /documents': () => gate.promise.then(() => jsonResponse({ items: [], total: 0, page: 1, pageSize: 200 })) })
    const documents = createHttpDocumentService({ client: clientFor(fetchImpl), feed: { subscribe: () => () => {}, notify() {} } })
    const reads = [documents.list(), documents.list(), documents.list()]
    await tick()
    gate.resolve()
    await Promise.all(reads)
    assert.equal(fetchImpl.count('GET /documents'), 1)
    await documents.list()
    assert.equal(fetchImpl.count('GET /documents'), 2)
  })

  test('different queries are different reads; the SAME query from the archive page is shared too', async () => {
    const fetchImpl = scripted({ 'GET /documents': jsonResponse({ items: [], total: 0, page: 1, pageSize: 25 }) })
    const documents = createHttpDocumentService({ client: clientFor(fetchImpl), feed: { subscribe: () => () => {}, notify() {} } })
    await Promise.all([documents.listPage({ view: 'archive', page: 1 }), documents.listPage({ view: 'archive', page: 1 }), documents.listPage({ view: 'archive', page: 2 })])
    assert.equal(fetchImpl.count('GET /documents'), 2)
  })

  test('one caller leaving only stops WAITING; the request is cancelled only when NOBODY waits any more; a failure is shared and the next call starts fresh', async () => {
    const shared = createSharedReads()
    let started = 0
    let aborted = 0
    const load = (signal) => {
      started += 1
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => (aborted += 1, reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))), { once: true })
        setTimeout(() => resolve('answer'), 30)
      })
    }
    const first = new AbortController()
    const second = new AbortController()
    const a = shared('k', load, first.signal)
    const b = shared('k', load, second.signal)
    first.abort()
    await assert.rejects(a, (error) => error.name === 'AbortError')
    assert.equal(await b, 'answer')
    assert.deepEqual([started, aborted], [1, 0])

    const alone = new AbortController()
    const c = shared('k2', load, alone.signal)
    alone.abort()
    await assert.rejects(c, (error) => error.name === 'AbortError')
    assert.equal(aborted, 1)

    let calls = 0
    const failing = () => (calls += 1) === 1 ? Promise.reject(new Error('boom')) : Promise.resolve('fine')
    const [x, y] = await Promise.allSettled([shared('f', failing), shared('f', failing)])
    assert.deepEqual([x.status, y.status, calls], ['rejected', 'rejected', 1])
    assert.equal(await shared('f', failing), 'fine')
  })
})

// ---------------------------------------------------------------------------------------------------------------------
describe('M2 — the stale-response ticket, tested in isolation', () => {
  test('liveResource: an older answer that arrives AFTER a newer one is ignored (the newest ticket wins)', async () => {
    const answers = [deferredPromise(), deferredPromise()]
    let call = 0
    const resource = createLiveResource({ load: () => answers[call++].promise })
    const stop = resource.start() // load #1
    resource.reload({ quiet: true }) // load #2
    answers[1].resolve('new')
    await tick()
    answers[0].resolve('old')
    await tick()
    assert.equal(resource.getState().data, 'new')
    assert.equal(resource.getState().status, 'ready')
    stop()
  })

  test('liveResource: an older FAILURE after a newer success changes nothing; a stopped resource ignores whatever still arrives', async () => {
    const answers = [deferredPromise(), deferredPromise()]
    let call = 0
    const resource = createLiveResource({ load: () => answers[call++].promise })
    const stop = resource.start()
    resource.reload({ quiet: true })
    answers[1].resolve('new')
    await tick()
    answers[0].reject(Object.assign(new Error('late'), { code: 'network' }))
    await tick()
    assert.deepEqual([resource.getState().data, resource.getState().refreshError], ['new', null])
    stop()
    resource.getState()
    const late = deferredPromise()
    const second = createLiveResource({ load: () => late.promise })
    const stopSecond = second.start()
    stopSecond()
    late.resolve('too late')
    await tick()
    assert.equal(second.getState().status, 'loading')
  })

  test('the aborted request is told (its signal) so the network can stop', async () => {
    const signals = []
    const resource = createLiveResource({ load: (signal) => (signals.push(signal), new Promise(() => {})) })
    resource.start()
    resource.reload({ quiet: true })
    assert.equal(signals[0].aborted, true)
    assert.equal(signals[1].aborted, false)
  })
})

// ---------------------------------------------------------------------------------------------------------------------
describe('queryResource — a query-shaped resource with race protection (the archive)', () => {
  const make = (load, extra = {}) => createQueryResource({ load, initialQuery: { q: '', page: 1 }, ...extra })

  test('loads the first query; loading -> ready; an EQUAL query does nothing', async () => {
    const calls = []
    const resource = make(async (query) => (calls.push(query), { rows: [query.q] }))
    assert.equal(resource.getState().status, 'loading')
    const stop = resource.start()
    await tick()
    assert.deepEqual([resource.getState().status, resource.getState().data], ['ready', { rows: [''] }])
    resource.setQuery({ q: '', page: 1 })
    await tick()
    assert.equal(calls.length, 1)
    stop()
  })

  test('RACE: answers that arrive out of order never overwrite the newest query\'s answer', async () => {
    const gates = { a: deferredPromise(), ab: deferredPromise(), abc: deferredPromise() }
    const resource = make((query) => gates[query.q || 'a'].promise)
    const stop = resource.start()
    resource.setQuery({ q: 'ab', page: 1 })
    resource.setQuery({ q: 'abc', page: 1 })
    gates.abc.resolve('result for abc')
    await tick()
    gates.ab.resolve('result for ab')
    gates.a.resolve('result for a')
    await tick()
    assert.equal(resource.getState().data, 'result for abc')
    assert.deepEqual(resource.getState().query, { q: 'abc', page: 1 })
    assert.equal(resource.getState().isFetching, false)
    stop()
  })

  test('every superseded request is aborted so the network can stop', async () => {
    const signals = []
    const resource = make((query, signal) => (signals.push(signal), new Promise(() => {})))
    const stop = resource.start()
    resource.setQuery({ q: 'x', page: 1 })
    resource.setQuery({ q: 'xy', page: 1 })
    assert.deepEqual(signals.map((signal) => signal.aborted), [true, true, false])
    stop()
    assert.equal(signals[2].aborted, true)
  })

  test('a failed LATER query never shows the rows of an earlier one as if they answered it; a failed refresh of the SAME query keeps its rows', async () => {
    let fail = false
    const resource = make(async (query) => {
      if (fail) throw Object.assign(new Error('x'), { code: 'network' })
      return { rows: [query.q] }
    })
    const stop = resource.start()
    await tick()
    fail = true
    resource.setQuery({ q: 'other', page: 1 })
    await tick()
    assert.deepEqual([resource.getState().status, resource.getState().data, resource.getState().error], ['error', null, 'network'])
    fail = false
    resource.setQuery({ q: '', page: 1 })
    await tick()
    assert.equal(resource.getState().status, 'ready')
    fail = true
    await resource.reload({ quiet: true })
    assert.deepEqual([resource.getState().status, resource.getState().data, resource.getState().refreshError], ['ready', { rows: [''] }, 'network'])
    stop()
  })

  test('while the next query loads the previous rows stay (isFetching tells the screen to dim them); an empty answer is "ready", not an error', async () => {
    const gate = deferredPromise()
    let first = true
    const resource = make(() => (first ? ((first = false), Promise.resolve({ rows: ['a'] })) : gate.promise))
    const stop = resource.start()
    await tick()
    resource.setQuery({ q: 'z', page: 1 })
    assert.deepEqual([resource.getState().status, resource.getState().isFetching, resource.getState().data], ['ready', true, { rows: ['a'] }])
    gate.resolve({ rows: [] })
    await tick()
    assert.deepEqual([resource.getState().status, resource.getState().isFetching, resource.getState().data], ['ready', false, { rows: [] }])
    stop()
  })

  test('the first render can use a synchronous peek (the simulation); the change signal reloads the SAME query quietly', async () => {
    let listener
    let calls = 0
    const resource = make(async () => ({ n: ++calls }), { peek: () => ({ n: 0 }), subscribe: (callback) => ((listener = callback), () => {}) })
    assert.deepEqual([resource.getState().status, resource.getState().data], ['ready', { n: 0 }])
    const stop = resource.start()
    await tick()
    listener()
    await tick()
    assert.equal(resource.getState().data.n, 2)
    assert.equal(resource.getState().status, 'ready')
    stop()
  })
})

// ---------------------------------------------------------------------------------------------------------------------
describe('the archive query: what the page sends', () => {
  test('buildArchiveQuery: the archive view, trimmed text, a sort that is always one the contract names, a page that is at least 1', () => {
    assert.deepEqual(buildArchiveQuery(), { view: 'archive', query: '', type: 'all', state: 'all', from: '', to: '', sort: DEFAULT_ARCHIVE_SORT, page: 1, pageSize: 25 })
    const query = buildArchiveQuery({ filters: { ...EMPTY_FILTERS, query: '  فاتورة  ', type: 'invoice', from: '2026-01-01' }, sort: 'name_asc', page: 3, pageSize: 10 })
    assert.deepEqual([query.query, query.type, query.from, query.sort, query.page, query.pageSize], ['فاتورة', 'invoice', '2026-01-01', 'name_asc', 3, 10])
    assert.equal(buildArchiveQuery({ sort: 'DROP TABLE' }).sort, DEFAULT_ARCHIVE_SORT)
    assert.equal(buildArchiveQuery({ page: 0 }).page, 1)
    assert.equal(buildArchiveQuery({ page: 2.5 }).page, 1)
  })

  test('the request carries only what the user set (no empty parameters, "all" is not sent)', async () => {
    const fetchImpl = scripted({ 'GET /documents': jsonResponse({ items: [], total: 0, page: 1, pageSize: 25 }) })
    const documents = createHttpDocumentService({ client: clientFor(fetchImpl), feed: { subscribe: () => () => {}, notify() {} } })
    await documents.listPage(buildArchiveQuery())
    assert.deepEqual(fetchImpl.last().query, { view: 'archive', sort: 'uploadedAt_desc', page: '1', pageSize: '25' })
    await documents.listPage(buildArchiveQuery({ filters: { query: 'عقد', type: 'unclassified', state: 'approved', from: '2026-01-01', to: '2026-02-01' }, page: 2 }))
    assert.deepEqual(fetchImpl.last().query, { view: 'archive', q: 'عقد', type: 'unclassified', state: 'approved', uploadedFrom: '2026-01-01', uploadedTo: '2026-02-01', sort: 'uploadedAt_desc', page: '2', pageSize: '25' })
  })

  test('the type options: the known functional classes, any other class the server returned, and "unclassified" last', () => {
    assert.deepEqual(archiveTypeOptions([]), [...KNOWN_DOCUMENT_TYPES, 'unclassified'])
    assert.deepEqual(archiveTypeOptions([{ documentType: 'invoice' }, { documentType: 'newKind' }, { documentType: null }, { documentType: 'newKind' }]), [...KNOWN_DOCUMENT_TYPES, 'newKind', 'unclassified'])
  })

  test('the page count is at least 1 and rounds up', () => {
    assert.deepEqual([0, 1, 25, 26, 100].map((total) => archivePageCount(total)), [1, 1, 1, 2, 4])
    assert.equal(archivePageCount(undefined), 1)
  })

  test('a malformed page answer is an error, never an empty archive', async () => {
    const fetchImpl = scripted({ 'GET /documents': jsonResponse({ nope: true }) })
    const documents = createHttpDocumentService({ client: clientFor(fetchImpl), feed: { subscribe: () => () => {}, notify() {} } })
    await assert.rejects(documents.listPage(buildArchiveQuery()), (error) => error.code === 'unknown')
    assert.equal((await errorResponse(500, 'unknown').json()).error.code, 'unknown')
  })
})

// ---------------------------------------------------------------------------------------------------------------------
describe('M3 — an undelivered candidate decision is retried; a refused one is dropped (the content on screen is never undone)', () => {
  const page = { id: 'p', pageNumber: 2, processing: { status: 'succeeded' }, review: { status: 'notReviewed' }, elements: [] }
  const make = (routes) => {
    const fetchImpl = scripted(routes)
    const documents = createHttpDocumentService({ client: clientFor(fetchImpl), feed: { subscribe: () => () => {}, notify() {} } })
    return { fetchImpl, store: documents.getSessionStore('d1', { revision: 4 }), documents }
  }

  test('accept sends the attempt and the current revision, then the session moves FORWARD to the revision the server answered', async () => {
    const { fetchImpl, store } = make({ 'POST /documents/d1/pages/2/candidate/accept': jsonResponse({ revision: 5, page }), 'PATCH /documents/d1/pages': jsonResponse({ revision: 6 }) })
    await store.decideCandidate({ pageNumber: 2, attempt: 3, decision: 'accepted' })
    assert.deepEqual(fetchImpl.last().body, { attempt: 3, baseRevision: 4 })
    assert.equal(store.baseRevision(), 5)
    await store.savePages('d1', [page])
    assert.equal(fetchImpl.last().body.baseRevision, 5) // the save that follows is based on the accept's revision
    assert.equal(store.undeliveredDecisions(), 0)
  })

  test('reject sends only the attempt', async () => {
    const { fetchImpl, store } = make({ 'POST /documents/d1/pages/2/candidate/reject': noContent() })
    await store.decideCandidate({ pageNumber: 2, attempt: 3, decision: 'rejected' })
    assert.deepEqual(fetchImpl.last().body, { attempt: 3 })
  })

  test('when the server cannot be reached the decision is KEPT and retried before the next write', async () => {
    let reachable = false
    const { fetchImpl, store } = make({
      'POST /documents/d1/pages/2/candidate/reject': () => (reachable ? noContent() : Promise.reject(new TypeError('down'))),
      'PATCH /documents/d1/pages': jsonResponse({ revision: 5 }),
    })
    await store.decideCandidate({ pageNumber: 2, attempt: 3, decision: 'rejected' })
    assert.equal(store.undeliveredDecisions(), 1)
    reachable = true
    await store.savePages('d1', [page])
    assert.equal(store.undeliveredDecisions(), 0)
    assert.equal(fetchImpl.count('POST /documents/d1/pages/2/candidate/reject'), 2) // the retry happened BEFORE the save
    assert.deepEqual(fetchImpl.requests.map((request) => request.method), ['POST', 'POST', 'PATCH'])
  })

  test('a decision the server REFUSES (no such candidate, stale revision) is dropped, not retried for ever', async () => {
    const { fetchImpl, store } = make({ 'POST /documents/d1/pages/2/candidate/accept': [errorResponse(404, 'notFound'), errorResponse(409, 'revisionConflict')] })
    await store.decideCandidate({ pageNumber: 2, attempt: 3, decision: 'accepted' })
    await store.decideCandidate({ pageNumber: 2, attempt: 4, decision: 'accepted' })
    assert.equal(store.undeliveredDecisions(), 0)
    assert.equal(fetchImpl.requests.length, 2)
  })

  test('writes of ONE session are serialised in the order they were made (two saves never conflict with each other)', async () => {
    const gate = deferredPromise()
    const { fetchImpl, store } = make({ 'PATCH /documents/d1/pages': [() => gate.promise.then(() => jsonResponse({ revision: 5 })), jsonResponse({ revision: 6 })] })
    const first = store.savePages('d1', [page])
    const second = store.savePages('d1', [page])
    await tick()
    assert.equal(fetchImpl.requests.length, 1) // the second waits for the first
    gate.resolve()
    await Promise.all([first, second])
    assert.deepEqual(fetchImpl.requests.map((request) => request.body.baseRevision), [4, 5])
  })
})
