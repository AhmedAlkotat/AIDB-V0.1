// Final remediation, behaviour part. Every test here belongs to one finding of the Independent Final Frontend Closure Audit:
//
//   M-1  transient network failures while following a reprocessing job are not processing failures
//   M-2  an ordinary page save carries only the user's editable content (never the server-owned processing state, original extraction or attempts)
//   L-1  a refresh that answers for ANOTHER user never makes this tab revoke that user's session
//   L-2  obsolete polling is cancelled when its session ends (and a cancelled wait never cancels the server's job)
//   L-3  approval and reprocessing are based on the ACTIVE review session's own revision
//   L-4  a lock taken by a failed re-check is released (and only then)
//   L-6/7/8  documentation, PDF.js evaluation, chunking and the browser-check race
//
// IMPORTANT: everything HTTP here is verified against the PROPOSED contract, the scripted fetch of httpHelpers, or the development CONTRACT
// SERVER (a test tool). Nothing was run against the real Backend or the real AI, and the contract server's behaviour is NOT evidence of how the
// real Backend enforces anything.

import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { after, before, beforeEach, describe, test } from 'node:test'
import { toSavePageRequest, SAVE_PAGE_FIELDS, SERVER_OWNED_PAGE_FIELDS, validateSavePageRequest } from '../src/domain/document/saveRequest.js'
import { parseDocumentJson, serializeEditablePage, serializePage } from '../src/domain/document/serialization.js'
import { createApiClient } from '../src/services/apiClient.js'
import { createMemoryDocumentStore } from '../src/services/documentStore.js'
import { createHttpAuthService } from '../src/services/httpAuthService.js'
import { createHttpDocumentService } from '../src/services/httpDocumentService.js'
import { createHttpApprovalService, createHttpDocumentWorkflowService, createHttpEditLockService } from '../src/services/httpWorkflowServices.js'
import { WORKFLOW_ERROR } from '../src/services/workflowErrors.js'
import { AUTH_STATUS, createAuthStore } from '../src/state/auth/authStore.js'
import { ACTION } from '../src/state/documentSession/documentReducer.js'
import { createReviewSession } from '../src/state/documentSession/reviewSession.js'
import { createContractServer } from '../scripts/contract-server/server.mjs'
import { clientFor, errorResponse, jsonResponse, scripted, withCookies } from './httpHelpers.js'
import { makeSnapshot, pageOf, settle } from './sessionHelpers.js'
import { buildSnapshot } from '../scripts/contract-server/fixtures.mjs'

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8').replaceAll(String.fromCharCode(13, 10), String.fromCharCode(10))
const failure = (promise) => promise.then(() => assert.fail('expected a failure'), (error) => error)
const drop = () => {
  throw new TypeError('fetch failed') // the connection dropped: no answer at all
}
const nap = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const paragraphOf = (page) => page.elements.find((element) => element.type === 'paragraph')
// A processed document: every page has content, a preserved original extraction and a succeeded processing state (what the server returns).
const processed = (options = {}) => buildSnapshot({ id: 'doc-1', name: 'x.pdf', totalPages: 3, selectedPages: [1, 2, 3], ...options })

// ====================================================================================================================================
// M-1
// ====================================================================================================================================
describe('M-1: following a reprocessing job survives short network failures and never turns them into a processing failure', () => {
  const job = (extra = {}) => ({ id: 'job-1', kind: 'page', documentId: 'd1', pageNumber: 2, attempt: 3, state: 'queued', ...extra })
  const doc = (page = {}) =>
    jsonResponse({
      summary: { id: 'd1', name: 'x', state: 'readyForReview', createdAt: 'x', updatedAt: 'x', revision: 5 },
      revision: 5,
      snapshot: { schemaVersion: '0.1', id: 'd1', file: { name: 'x', totalPages: 3 }, selectedPages: [2], pages: [{ id: 'p', pageNumber: 2, review: { status: 'notReviewed' }, elements: [], ...page }] },
      candidates: {},
    })
  const candidateDoc = () =>
    jsonResponse({
      summary: { id: 'd1', name: 'x', state: 'readyForReview', createdAt: 'x', updatedAt: 'x', revision: 5 },
      revision: 5,
      snapshot: { schemaVersion: '0.1', id: 'd1', file: { name: 'x', totalPages: 3 }, selectedPages: [2], pages: [{ id: 'p', pageNumber: 2, review: { status: 'notReviewed' }, elements: [], processing: { status: 'succeeded', errorCode: null } }] },
      candidates: { 2: { attempt: 3, receivedAt: '2026-11-28T10:00:00Z', elements: [{ id: 'new-1', type: 'paragraph', order: 0, content: { text: 'نتيجة' }, source: { kind: 'ai', details: {} }, location: null, metadata: {} }] } },
    })
  const make = (routes, { sleeps = [], ...options } = {}) => {
    const fetchImpl = scripted(routes)
    const service = createHttpDocumentWorkflowService({ client: clientFor(fetchImpl), revisionOf: () => 5, pollMs: 7, retryDelaysMs: [11, 22, 44], sleep: async (ms) => void sleeps.push(ms), ...options })
    return { service, fetchImpl, sleeps }
  }
  const count = (fetchImpl, key) => fetchImpl.requests.filter((request) => request.key === key).length

  test('temporary disconnection and recovery: the polling is retried with growing delays and the result is delivered', async () => {
    const sleeps = []
    const { service, fetchImpl } = make(
      { 'POST /documents/d1/pages/2/reprocess': jsonResponse(job(), { status: 202 }), 'GET /documents/d1/jobs': [drop, drop, jsonResponse([])], 'GET /documents/d1': candidateDoc() },
      { sleeps },
    )
    const result = await service.pageProcessing.extractPage({ documentId: 'd1', pageNumber: 2 })
    assert.equal(result.attempt, 3)
    assert.equal(result.elements[0].content.text, 'نتيجة')
    assert.deepEqual(sleeps.filter((ms) => ms !== 7), [11, 22], 'the delays grow')
    assert.equal(count(fetchImpl, 'GET /documents/d1/jobs'), 3)
    assert.equal(count(fetchImpl, 'POST /documents/d1/pages/2/reprocess'), 1, 'the retries never create another job')
  })

  test('a server answering 503 while the job is followed is also retried (the server may be restarting, decision 24); reading the result too', async () => {
    const { service, fetchImpl } = make({
      'POST /documents/d1/pages/2/reprocess': jsonResponse(job(), { status: 202 }),
      'GET /documents/d1/jobs': [errorResponse(503, 'unknown'), jsonResponse([])],
      'GET /documents/d1': [errorResponse(502, 'unknown'), candidateDoc()],
    })
    const result = await service.pageProcessing.extractPage({ documentId: 'd1', pageNumber: 2 })
    assert.equal(result.attempt, 3)
    assert.equal(count(fetchImpl, 'GET /documents/d1/jobs'), 2)
    assert.equal(count(fetchImpl, 'GET /documents/d1'), 2)
  })

  test('the retries are BOUNDED: when they run out the code is processingStatusUnavailable - not network, not a failed job, not the 15-minute timeout', async () => {
    const sleeps = []
    const { service, fetchImpl } = make({ 'POST /documents/d1/pages/2/reprocess': jsonResponse(job(), { status: 202 }), 'GET /documents/d1/jobs': drop }, { sleeps })
    const error = await failure(service.pageProcessing.extractPage({ documentId: 'd1', pageNumber: 2 }))
    assert.equal(error.code, WORKFLOW_ERROR.processingStatusUnavailable)
    assert.notEqual(error.code, 'network')
    assert.notEqual(error.code, WORKFLOW_ERROR.processingWaitTimedOut)
    assert.notEqual(error.code, 'PROCESSING_FAILED')
    assert.equal(count(fetchImpl, 'GET /documents/d1/jobs'), 4, 'one try plus exactly three retries')
    assert.deepEqual(sleeps.filter((ms) => ms !== 7), [11, 22, 44])
    assert.equal(count(fetchImpl, 'POST /documents/d1/pages/2/reprocess'), 1)
  })

  test('a CONFIRMED processing failure is a failure at once: its own code, no retry', async () => {
    const { service, fetchImpl } = make({
      'POST /documents/d1/pages/2/reprocess': jsonResponse(job(), { status: 202 }),
      'GET /documents/d1/jobs': jsonResponse([]),
      'GET /documents/d1': doc({ processing: { status: 'failed', errorCode: 'OCR_FAILED' } }),
    })
    const error = await failure(service.pageProcessing.extractPage({ documentId: 'd1', pageNumber: 2 }))
    assert.equal(error.code, 'OCR_FAILED')
    assert.equal(count(fetchImpl, 'GET /documents/d1'), 1, 'a confirmed answer is never retried')
  })

  test('answers that are not transport failures (401, 403, 404, 409) are never retried', async () => {
    for (const [status, code, expected] of [[401, 'unauthenticated', 'unauthenticated'], [403, 'forbidden', 'forbidden'], [404, 'notFound', 'notFound'], [409, 'revisionConflict', 'revisionConflict']]) {
      const { service, fetchImpl } = make({ 'POST /documents/d1/pages/2/reprocess': jsonResponse(job(), { status: 202 }), 'GET /documents/d1/jobs': errorResponse(status, code) })
      const error = await failure(service.pageProcessing.extractPage({ documentId: 'd1', pageNumber: 2 }))
      assert.equal(error.code, expected)
      assert.equal(count(fetchImpl, 'GET /documents/d1/jobs'), 1, `HTTP ${status} was retried`)
    }
  })

  test('cancelling while the backoff is waiting stops everything at once (no further request) and is the caller\'s cancellation, not a failure', async () => {
    const controller = new AbortController()
    const fetchImpl = scripted({ 'POST /documents/d1/pages/2/reprocess': jsonResponse(job(), { status: 202 }), 'GET /documents/d1/jobs': drop })
    const service = createHttpDocumentWorkflowService({
      client: clientFor(fetchImpl),
      revisionOf: () => 5,
      retryDelaysMs: [60_000],
      sleep: (ms, signal) => new Promise((resolve, reject) => signal?.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true })),
    })
    const running = service.pageProcessing.extractPage({ documentId: 'd1', pageNumber: 2, signal: controller.signal })
    await settle()
    await settle()
    const before = fetchImpl.requests.length
    controller.abort()
    const error = await failure(running)
    assert.equal(error.name, 'AbortError')
    await nap(20)
    assert.equal(fetchImpl.requests.length, before)
  })

  test('the 15-minute wait limit is still its own ending (a hanging job is not a connection failure)', async () => {
    const { service } = make({ 'POST /documents/d1/pages/2/reprocess': jsonResponse(job(), { status: 202 }), 'GET /documents/d1/jobs': () => jsonResponse([job()]) }, { maxWaitMs: -1 })
    assert.equal((await failure(service.pageProcessing.extractPage({ documentId: 'd1', pageNumber: 2 }))).code, WORKFLOW_ERROR.processingWaitTimedOut)
  })

  test('DUPLICATE JOBS: a request that got no answer is followed up by LOOKING for the job before another one is sent', async () => {
    const sendOnce = [drop, jsonResponse(job(), { status: 202 })]
    const { service, fetchImpl } = make({
      'POST /documents/d1/pages/2/reprocess': sendOnce,
      'GET /documents/d1/jobs': [jsonResponse([job({ state: 'running' })]), jsonResponse([])],
      'GET /documents/d1': candidateDoc(),
    })
    const first = await failure(service.pageProcessing.extractPage({ documentId: 'd1', pageNumber: 2 }))
    assert.equal(first.code, WORKFLOW_ERROR.processingStatusUnavailable, 'not knowing whether the job started is not a failure either')
    assert.equal(count(fetchImpl, 'POST /documents/d1/pages/2/reprocess'), 1)
    const second = await service.pageProcessing.extractPage({ documentId: 'd1', pageNumber: 2 })
    assert.equal(second.attempt, 3)
    assert.equal(count(fetchImpl, 'POST /documents/d1/pages/2/reprocess'), 1, 'the job the first request may have created was FOLLOWED, not duplicated')
  })

  test('when the queue shows no such job the user\'s second request IS sent (the first one never arrived)', async () => {
    const { service, fetchImpl } = make({
      'POST /documents/d1/pages/2/reprocess': [drop, jsonResponse(job(), { status: 202 })],
      'GET /documents/d1/jobs': jsonResponse([]),
      'GET /documents/d1': candidateDoc(),
    })
    await failure(service.pageProcessing.extractPage({ documentId: 'd1', pageNumber: 2 }))
    await service.pageProcessing.extractPage({ documentId: 'd1', pageNumber: 2 })
    assert.equal(count(fetchImpl, 'POST /documents/d1/pages/2/reprocess'), 2)
  })

  test('if the queue cannot be asked, NOTHING is sent: a duplicate is worse than a delay', async () => {
    const { service, fetchImpl } = make({ 'POST /documents/d1/pages/2/reprocess': drop, 'GET /documents/d1/jobs': drop })
    await failure(service.pageProcessing.extractPage({ documentId: 'd1', pageNumber: 2 }))
    const error = await failure(service.pageProcessing.extractPage({ documentId: 'd1', pageNumber: 2 }))
    assert.equal(error.code, WORKFLOW_ERROR.processingStatusUnavailable)
    assert.equal(count(fetchImpl, 'POST /documents/d1/pages/2/reprocess'), 1)
  })

  test('a job this adapter is still following is followed again by the next request instead of being created a second time', async () => {
    const { service, fetchImpl } = make(
      { 'POST /documents/d1/pages/2/reprocess': jsonResponse(job(), { status: 202 }), 'GET /documents/d1/jobs': () => jsonResponse([job({ state: 'running' })]) },
      { maxWaitMs: -1 },
    )
    await failure(service.pageProcessing.extractPage({ documentId: 'd1', pageNumber: 2 })) // gave up waiting: the job is still on the server
    await failure(service.pageProcessing.extractPage({ documentId: 'd1', pageNumber: 2 }))
    assert.equal(count(fetchImpl, 'POST /documents/d1/pages/2/reprocess'), 1)
  })

  // ---- the review session (what the user sees and what is stored) -----------------------------------------------------------------
  function sessionWith(extractPage, { snapshot = makeSnapshot(), store = null } = {}) {
    const memory = createMemoryDocumentStore()
    const id = memory.create({ name: 'م', snapshot, approval: { status: 'none' }, lastVisitedPage: null, kind: 'upload' })
    const processing = { survivesSessionClose: true, getActivePages: () => [], extractPage }
    const session = createReviewSession({ record: memory.get(id), store: store ?? memory, processing, role: 'employee', userId: 'u', autoProcess: false, autosaveOptions: { delayMs: 1, maxWaitMs: 5, retryDelaysMs: [] } })
    session.open()
    return { session, memory, id }
  }

  test('SESSION: lost contact leaves the page, its content and the attempt log untouched, saves no failed state, and says the result may still arrive', async () => {
    for (const code of [WORKFLOW_ERROR.processingStatusUnavailable, 'network']) {
      const { session, memory, id } = sessionWith(async () => {
        throw Object.assign(new Error('lost'), { code })
      })
      try {
        const before = pageOf(session, 1)
        const result = await session.processPage(1)
        assert.deepEqual(result, { ok: false, code: WORKFLOW_ERROR.processingStatusUnavailable })
        assert.equal(pageOf(session, 1).processing.status, before.processing.status)
        assert.notEqual(pageOf(session, 1).processing.status, 'failed')
        assert.deepEqual(session.getView().attempts[1] ?? [], [], 'no failed attempt was recorded')
        assert.deepEqual(session.getView().notices[1], { code: 'reprocessConnectionLost' })
        assert.deepEqual(session.getView().processingPages, [])
        await session.flushSave()
        await nap(10)
        assert.notEqual(memory.get(id).snapshot.pages[0].processing.status, 'failed', 'a false failed state was never persisted')
        assert.deepEqual(memory.get(id).attempts, [])
      } finally {
        await session.close()
      }
    }
  })

  test('SESSION: a confirmed processing failure is STILL a failure (control): failed page, failed attempt, persisted', async () => {
    const { session, memory, id } = sessionWith(async () => {
      throw Object.assign(new Error('x'), { code: 'OCR_FAILED' })
    })
    try {
      await session.processPage(1)
      assert.equal(pageOf(session, 1).processing.status, 'failed')
      assert.equal(session.getView().attempts[1].at(-1).outcome, 'failed')
      await nap(10)
      assert.equal(memory.get(id).snapshot.pages[0].processing.status, 'failed')
    } finally {
      await session.close()
    }
  })

  test('SESSION: an ended session while waiting is neither a failed attempt nor a failed page (Decision 51 keeps it interrupted)', async () => {
    const { session } = sessionWith(async () => {
      throw Object.assign(new Error('401'), { code: 'unauthenticated' })
    })
    try {
      const result = await session.processPage(1)
      assert.equal(result.ok, false)
      assert.notEqual(pageOf(session, 1).processing.status, 'failed')
      assert.deepEqual(session.getView().attempts[1] ?? [], [])
    } finally {
      await session.close()
    }
  })
})

describe('M-1 end to end: the real session, adapters and API client against the development contract server, with the connection cut by the test', () => {
  let contract
  let running
  before(async () => {
    contract = createContractServer({ leaseMs: 60_000 })
    running = await contract.listen(0)
  })
  after(() => running.close())
  beforeEach(() => fetch(`${running.control}/reset`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }))

  const control = (name, body = {}) => fetch(`${running.control}/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

  async function app() {
    const jar = withCookies()
    const login = createApiClient({ baseUrl: running.url, fetchImpl: jar, credentials: 'include' })
    const { accessToken } = await login.post('/auth/login', { identifier: 'employee', password: 'fixture-employee' }, { skipAuth: true })
    const plain = createApiClient({ baseUrl: running.url, fetchImpl: jar, credentials: 'include', getAccessToken: () => accessToken }) // never cut
    const log = []
    const flaky = { drops: 0 }
    const cut = async (url, init = {}) => {
      const key = `${init.method ?? 'GET'} ${new URL(url).pathname.replace('/api/v1', '')}`
      log.push(key)
      if (flaky.drops > 0 && key === 'GET /documents/fx-ready/jobs') {
        flaky.drops -= 1
        throw new TypeError('fetch failed') // the connection dropped
      }
      return jar(url, init)
    }
    const client = createApiClient({ baseUrl: running.url, fetchImpl: cut, credentials: 'include', getAccessToken: () => accessToken })
    const documents = createHttpDocumentService({ client })
    const workflow = createHttpDocumentWorkflowService({ client, pollMs: 3, retryDelaysMs: [1, 1, 1] }) // the application's wiring: no service-wide revision
    const lock = createHttpEditLockService({ client })
    const record = await documents.getDocument('fx-ready')
    const session = createReviewSession({ record, store: documents.getSessionStore('fx-ready', { revision: record.revision }), processing: workflow.pageProcessing, role: 'employee', userId: 'usr-employee-1', lockService: lock, autoProcess: false, autosaveOptions: { delayMs: 1_000_000, maxWaitMs: 1_000_000, retryDelaysMs: [] } })
    session.open()
    for (let wait = 0; wait < 100 && session.getView().lock?.status !== 'held'; wait += 1) await nap(10)
    assert.equal(session.getView().lock.status, 'held')
    return { session, plain, flaky, log, workflow }
  }
  async function waitForJob(plain) {
    for (let wait = 0; wait < 200; wait += 1) {
      const jobs = await plain.get('/documents/fx-ready/jobs')
      if (jobs.length > 0) return jobs[0]
      await nap(10)
    }
    assert.fail('the server never got the job')
  }
  const reprocessRequests = (log) => log.filter((key) => key === 'POST /documents/fx-ready/pages/2/reprocess').length

  test('two dropped polls, then the connection is back: the candidate arrives, nothing is failed, exactly one job was ever created', async () => {
    const { session, plain, flaky, log } = await app()
    try {
      const before = (await plain.get('/documents/fx-ready')).snapshot.pages[1].processing
      flaky.drops = 2
      const running = session.processPage(2)
      const queued = await waitForJob(plain)
      await control('complete-job', { jobId: queued.id })
      const result = await running
      assert.equal(result.ok, true, JSON.stringify(result))
      assert.ok(session.getView().candidates[2], 'the new result waits for the user\'s decision')
      assert.equal(session.getView().attempts[2].at(-1).outcome, 'awaitingDecision')
      assert.deepEqual((await plain.get('/documents/fx-ready')).snapshot.pages[1].processing, before, 'the server never saw a failed state')
      assert.equal(reprocessRequests(log), 1)
      assert.equal((await plain.get('/documents/fx-ready/jobs')).length, 0)
    } finally {
      await session.close()
    }
  })

  test('the connection stays down: the user is told the result may still arrive (no failed page, no failed attempt, nothing persisted); the next request follows the SAME job', async () => {
    const { session, plain, flaky, log } = await app()
    try {
      const before = (await plain.get('/documents/fx-ready')).snapshot.pages[1]
      flaky.drops = Infinity
      const lost = await session.processPage(2)
      assert.deepEqual(lost, { ok: false, code: WORKFLOW_ERROR.processingStatusUnavailable })
      assert.deepEqual(session.getView().notices[2], { code: 'reprocessConnectionLost' })
      assert.deepEqual(session.getView().attempts[2] ?? [], [])
      assert.equal(pageOf(session, 2).processing.status, before.processing.status)
      const meta = await plain.get('/documents/fx-ready/meta')
      assert.equal(meta.attempts.some((attempt) => attempt.status === 'failed'), false)
      assert.deepEqual((await plain.get('/documents/fx-ready')).snapshot.pages[1].processing, before.processing)
      assert.equal((await plain.get('/documents/fx-ready/jobs')).length, 1, 'the server job was NOT cancelled by the lost contact')

      flaky.drops = 0 // the connection is back; the user asks again
      const again = session.processPage(2)
      await nap(20)
      const job = await waitForJob(plain)
      await control('complete-job', { jobId: job.id })
      assert.equal((await again).ok, true)
      assert.equal(reprocessRequests(log), 1, 'no duplicate job: the existing one was followed')
      assert.ok(session.getView().candidates[2])
    } finally {
      await session.close()
    }
  })
})

// ====================================================================================================================================
// M-2
// ====================================================================================================================================
describe('M-2: an ordinary save carries only the user\'s editable content', () => {
  const originalOf = (page) => page.originalExtraction
  function pageWithServerState() {
    const snapshot = processed()
    return { snapshot, page: snapshot.pages[0] }
  }

  test('the editable save request is exactly id, pageNumber, review and elements; the full page response keeps the server-owned fields', () => {
    const parsed = parseDocumentJson(JSON.stringify(processed()))
    assert.ok(parsed.ok)
    const editor = parsed.document.pages[0]
    assert.deepEqual(Object.keys(serializeEditablePage(editor)).sort(), [...SAVE_PAGE_FIELDS].sort())
    for (const field of SERVER_OWNED_PAGE_FIELDS) assert.equal(Object.hasOwn(serializeEditablePage(editor), field), false, field)
    assert.equal(Object.hasOwn(serializePage(editor, true), 'originalExtraction'), true, 'the response shape is unchanged')
    assert.equal(Object.hasOwn(serializePage(editor, true), 'processing'), true)
    const copy = serializeEditablePage(editor)
    copy.elements[0].content.text = 'changed'
    assert.notEqual(editor.elements[0].content.text, 'changed', 'a deep copy')
  })

  test('toSavePageRequest picks the allowed fields by name: whatever else a page object carries never reaches the wire', () => {
    const { page } = pageWithServerState()
    const hostile = { ...page, attempts: [{ id: 'a' }], resultHistory: { 1: [] }, candidates: { 1: {} }, extra: 'x' }
    const request = toSavePageRequest(hostile)
    assert.deepEqual(Object.keys(request).sort(), [...SAVE_PAGE_FIELDS].sort())
    assert.equal(validateSavePageRequest(request).valid, true)
  })

  test('the validator names a server-owned field, an unknown field and invalid content, and refuses them', () => {
    const { page } = pageWithServerState()
    const ok = toSavePageRequest(page)
    assert.deepEqual(validateSavePageRequest({ ...ok, processing: { status: 'failed' } }).errors, [{ path: 'processing', code: 'serverOwnedField' }])
    assert.deepEqual(validateSavePageRequest({ ...ok, originalExtraction: null }).errors, [{ path: 'originalExtraction', code: 'serverOwnedField' }])
    assert.deepEqual(validateSavePageRequest({ ...ok, surprise: 1 }).errors, [{ path: 'surprise', code: 'unknownField' }])
    assert.equal(validateSavePageRequest({ ...ok, elements: [{ id: 'x', type: 'nope' }] }).valid, false)
    assert.equal(validateSavePageRequest({ ...ok, review: { status: 'approved' } }).valid, false)
    assert.equal(validateSavePageRequest(null).valid, false)
  })

  test('the HTTP session store sends a BY-NAME body: processing, originalExtraction and any extra data are dropped, and an invalid request is refused before it is sent', async () => {
    const fetchImpl = scripted({ 'PATCH /documents/d1/pages': jsonResponse({ revision: 4 }) })
    const documents = createHttpDocumentService({ client: clientFor(fetchImpl) })
    const store = documents.getSessionStore('d1', { revision: 3 })
    const { page } = pageWithServerState()
    const forged = { ...page, processing: { status: 'failed', errorCode: 'FORGED' }, originalExtraction: { elements: [] }, attempts: [1], extra: true }
    await store.savePages('d1', [forged])
    const sent = fetchImpl.last().body
    assert.deepEqual(Object.keys(sent).sort(), ['baseRevision', 'pages'])
    assert.equal(sent.baseRevision, 3)
    for (const sentPage of sent.pages) assert.deepEqual(Object.keys(sentPage).sort(), [...SAVE_PAGE_FIELDS].sort())
    assert.equal(JSON.stringify(sent).includes('FORGED'), false)
    assert.equal(JSON.stringify(sent).includes('originalExtraction'), false)
    // the whole-document path of older stores is the same
    await store.saveDraft('d1', { pages: [forged] })
    assert.equal(JSON.stringify(fetchImpl.last().body).includes('processing'), false)
    // an invalid request never leaves the browser
    const before = fetchImpl.requests.length
    const error = await failure(store.savePages('d1', [{ id: 'p' }]))
    assert.equal(error.code, 'invalidInput')
    assert.equal(fetchImpl.requests.length, before)
  })

  test('the review session: editing, deleting and adding save only editable content; a processing-only change sends NO save at all', async () => {
    const saved = []
    const memory = createMemoryDocumentStore()
    const id = memory.create({ name: 'م', snapshot: pageWithServerState().snapshot, approval: { status: 'none' }, lastVisitedPage: null, kind: 'upload' })
    const spy = { ...memory, savePages: async (docId, pages) => (saved.push(pages), memory.savePages(docId, pages)) }
    const session = createReviewSession({ record: memory.get(id), store: spy, processing: { survivesSessionClose: true, getActivePages: () => [], extractPage: async () => ({ elements: [] }) }, role: 'employee', userId: 'u', autoProcess: false, autosaveOptions: { delayMs: 1, maxWaitMs: 5, retryDelaysMs: [] } })
    session.open()
    try {
      const element = paragraphOf(pageOf(session, 1))
      assert.equal(session.dispatch({ type: ACTION.elementEdited, pageNumber: 1, elementId: element.id, patch: { text: 'تصحيح المستخدم' } }).ok, true)
      assert.equal(session.dispatch({ type: ACTION.elementRemoved, pageNumber: 1, elementId: pageOf(session, 1).elements.at(-1).id }).ok, true)
      await session.flushSave()
      assert.ok(saved.length >= 1)
      for (const request of saved.flat()) {
        assert.deepEqual(Object.keys(request).sort(), [...SAVE_PAGE_FIELDS].sort())
      }
      // the preserved original and the processing state are still exactly what the server holds
      const stored = memory.get(id).snapshot.pages[0]
      assert.equal(stored.elements.some((candidate) => candidate.content?.text === 'تصحيح المستخدم'), true, 'the correction was saved')
      assert.deepEqual(stored.originalExtraction, originalOf(pageWithServerState().snapshot.pages[0]), 'the preserved original extraction is untouched by the correction')
      assert.deepEqual(stored.processing, { status: 'succeeded', errorCode: null })
      // a change of processing state alone is not an edit: no save is made for it
      saved.length = 0
      session.dispatch({ type: ACTION.pageSelected, pageNumber: 2 })
      assert.equal(saved.length, 0)
    } finally {
      await session.close()
    }
  })

  test('the in-memory store (the simulated server): an ordinary save IGNORES forged processing and originalExtraction; only the server door writes them', async () => {
    const memory = createMemoryDocumentStore()
    const { snapshot, page } = pageWithServerState()
    const id = memory.create({ name: 'م', snapshot, approval: { status: 'none' }, lastVisitedPage: null, kind: 'upload' })
    const forged = { ...page, elements: page.elements.slice(0, 1), review: { status: 'reviewed', confirmedAt: '2026-01-01T00:00:00.000Z' }, processing: { status: 'failed', errorCode: 'FORGED' }, originalExtraction: { elements: [] } }
    await memory.savePages(id, [forged])
    const stored = memory.get(id).snapshot.pages[0]
    assert.equal(stored.elements.length, 1, 'the editable content was saved')
    assert.equal(stored.review.status, 'reviewed')
    assert.deepEqual(stored.processing, { status: 'succeeded', errorCode: null })
    assert.equal(stored.originalExtraction.elements.length, page.elements.length)
    await memory.saveDraft(id, { ...memory.get(id).snapshot, pages: memory.get(id).snapshot.pages.map((entry) => ({ ...entry, processing: { status: 'failed', errorCode: 'FORGED' }, originalExtraction: null })) })
    assert.equal(memory.get(id).snapshot.pages[0].processing.status, 'succeeded', 'the whole-document door keeps the server state too')
    // the server door is how the simulated queue (and the session's report of a processing result) write it
    await memory.writeServerPages(id, [{ ...memory.get(id).snapshot.pages[0], processing: { status: 'failed', errorCode: 'REAL' } }])
    assert.equal(memory.get(id).snapshot.pages[0].processing.errorCode, 'REAL')
  })

  test('accepting a reprocessing candidate goes through the WORKFLOW call (accept + attempt + revision), not through a page save of server-owned data', async () => {
    const fetchImpl = scripted({ 'POST /documents/d1/pages/2/candidate/accept': jsonResponse({ revision: 5 }), 'PATCH /documents/d1/pages': jsonResponse({ revision: 6 }) })
    const store = createHttpDocumentService({ client: clientFor(fetchImpl) }).getSessionStore('d1', { revision: 4 })
    await store.decideCandidate({ pageNumber: 2, attempt: 7, decision: 'accepted' })
    assert.deepEqual(fetchImpl.last().body, { attempt: 7, baseRevision: 4 })
    assert.equal(store.baseRevision(), 5)
    await store.savePages('d1', [toSavePageRequest(pageWithServerState().page)])
    assert.equal(fetchImpl.last().body.baseRevision, 5)
    assert.equal(JSON.stringify(fetchImpl.last().body).includes('originalExtraction'), false)
  })

  describe('against the development contract server (a TEST TOOL: its refusal is not evidence of how the real Backend will enforce this)', () => {
    let contract
    let running
    before(async () => {
      contract = createContractServer({ leaseMs: 60_000 })
      running = await contract.listen(0)
    })
    after(() => running.close())
    beforeEach(() => fetch(`${running.control}/reset`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }))

    async function employee() {
      const jar = withCookies()
      const first = createApiClient({ baseUrl: running.url, fetchImpl: jar, credentials: 'include' })
      const { accessToken } = await first.post('/auth/login', { identifier: 'employee', password: 'fixture-employee' }, { skipAuth: true })
      const requests = []
      const recording = async (url, init = {}) => {
        requests.push({ url: String(url), method: init.method ?? 'GET', body: typeof init.body === 'string' ? JSON.parse(init.body) : null })
        return jar(url, init)
      }
      const client = createApiClient({ baseUrl: running.url, fetchImpl: recording, credentials: 'include', getAccessToken: () => accessToken })
      await client.post('/documents/fx-ready/lock')
      return { client, requests, documents: createHttpDocumentService({ client }) }
    }

    test('a hostile save carrying processing or originalExtraction is refused (400 serverOwnedField) and the stored document is unchanged', async () => {
      const { client } = await employee()
      const before = await client.get('/documents/fx-ready')
      const page = before.snapshot.pages[0]
      for (const forged of [{ processing: { status: 'failed', errorCode: 'FORGED' } }, { originalExtraction: { elements: [] } }]) {
        const error = await failure(client.patch('/documents/fx-ready/pages', { baseRevision: before.revision, pages: [{ id: page.id, pageNumber: page.pageNumber, review: page.review, elements: page.elements, ...forged }] }))
        assert.equal(error.status, 400)
        assert.equal(error.details.error.fields.pages, 'serverOwnedField')
      }
      const unknown = await failure(client.patch('/documents/fx-ready/pages', { baseRevision: before.revision, pages: [{ id: page.id, pageNumber: page.pageNumber, review: page.review, elements: page.elements, surprise: 1 }] }))
      assert.equal(unknown.details.error.fields.pages, 'unknownField')
      const after = await client.get('/documents/fx-ready')
      assert.deepEqual(after.snapshot, before.snapshot)
      assert.equal(after.revision, before.revision)
    })

    test('an ordinary correction through the real session changes the working content ONLY: the preserved original extraction and the processing state are untouched, and the wire never carried them', async () => {
      const { client, requests, documents } = await employee()
      const record = await documents.getDocument('fx-ready')
      const original = JSON.stringify(record.snapshot.pages.map((page) => [page.processing, page.originalExtraction]))
      const session = createReviewSession({ record, store: documents.getSessionStore('fx-ready', { revision: record.revision }), processing: { survivesSessionClose: true, getActivePages: () => [], extractPage: async () => ({ elements: [] }) }, role: 'employee', userId: 'usr-employee-1', autoProcess: false, autosaveOptions: { delayMs: 1_000_000, maxWaitMs: 1_000_000, retryDelaysMs: [] } })
      try {
        const element = paragraphOf(session.getView().editor.document.pages[0])
        session.dispatch({ type: ACTION.elementEdited, pageNumber: 1, elementId: element.id, patch: { text: 'تصحيح المستخدم المعتمد' } })
        const saved = await session.flushSave()
        assert.equal(saved.status, 'saved')
        const after = await client.get('/documents/fx-ready')
        assert.equal(paragraphOf(after.snapshot.pages[0]).content.text, 'تصحيح المستخدم المعتمد', 'the corrected content is the working content')
        assert.equal(JSON.stringify(after.snapshot.pages.map((page) => [page.processing, page.originalExtraction])), original, 'original extraction and processing state are exactly as before')
        assert.notEqual(paragraphOf(after.snapshot.pages[0].originalExtraction.elements.length ? { elements: after.snapshot.pages[0].originalExtraction.elements } : { elements: [] })?.content.text, 'تصحيح المستخدم المعتمد', 'the correction never reached the preserved original')
        const patches = requests.filter((request) => request.method === 'PATCH')
        assert.equal(patches.length, 1)
        for (const page of patches[0].body.pages) assert.deepEqual(Object.keys(page).sort(), [...SAVE_PAGE_FIELDS].sort())
      } finally {
        await session.close()
      }
    })
  })
})

// ====================================================================================================================================
// L-1
// ====================================================================================================================================
describe('L-1: a tab never revokes another user\'s session', () => {
  function tab({ hasUnsavedWork = () => false } = {}) {
    const calls = []
    let token = null
    let refresh = null
    let refreshAnswers = { id: 'A', displayName: 'a', role: 'employee' }
    const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
    const fetchImpl = async (url, init) => {
      const path = new URL(url, 'http://x').pathname
      calls.push(`${init.method} ${path}`)
      if (path.endsWith('/auth/login')) return json(200, { accessToken: 'tok-A', user: { id: 'A', displayName: 'a', role: 'employee' } })
      if (path.endsWith('/auth/refresh')) return json(200, { accessToken: 'tok-refreshed', user: refreshAnswers })
      if (path.endsWith('/auth/logout')) return new Response(null, { status: 204 })
      return json(401, { error: { code: 'sessionExpired' } })
    }
    let store = null
    const client = createApiClient({ baseUrl: '/api/v1', fetchImpl, getAccessToken: () => token, refreshSession: () => refresh(), onUnauthorized: () => store.expireSession(), canSend: () => true })
    const service = createHttpAuthService({ client, registerRefresh: (handler) => (refresh = handler), setToken: (value) => (token = value), clearToken: () => (token = null) })
    store = createAuthStore(service, { hasUnsavedWork })
    return { calls, store, client, getToken: () => token, answerWith: (user) => (refreshAnswers = user) }
  }

  test('a refresh that answers for ANOTHER user is not adopted, ends this tab, and sends NO logout (it would revoke that other user\'s session)', async () => {
    const app = tab()
    await app.store.login({ identifier: 'a', password: 'p' })
    app.answerWith({ id: 'B', displayName: 'b', role: 'employee' })
    await app.client.get('/notifications').catch(() => {})
    await settle()
    assert.equal(app.store.getState().status, AUTH_STATUS.unauthenticated)
    assert.equal(app.getToken(), null, 'the other user\'s token was never adopted')
    assert.equal(app.calls.filter((call) => call.endsWith('/auth/logout')).length, 0, `calls: ${app.calls.join(' -> ')}`)
  })

  test('with unsaved edits the same refusal keeps Decision 51 (hidden, preserved, same user) and still sends no logout', async () => {
    const app = tab({ hasUnsavedWork: () => true })
    await app.store.login({ identifier: 'a', password: 'p' })
    app.answerWith({ id: 'B', displayName: 'b', role: 'employee' })
    await app.client.get('/notifications').catch(() => {})
    await settle()
    assert.equal(app.store.getState().status, AUTH_STATUS.expired)
    assert.equal(app.store.getState().user.id, 'A', 'only the owner of the edits may recover them')
    assert.equal(app.getToken(), null)
    assert.equal(app.calls.filter((call) => call.endsWith('/auth/logout')).length, 0)
  })

  test('a NORMAL session end still asks the server to log out (control), and signing in again makes the cookie this tab\'s own', async () => {
    const app = tab()
    await app.store.login({ identifier: 'a', password: 'p' })
    await app.client.get('/notifications').catch(() => {}) // refresh answers for the SAME user, the retry still gets 401: the session is over
    await settle()
    assert.equal(app.store.getState().status, AUTH_STATUS.unauthenticated)
    assert.equal(app.calls.filter((call) => call.endsWith('/auth/logout')).length, 1)

    const second = tab()
    await second.store.login({ identifier: 'a', password: 'p' })
    second.answerWith({ id: 'B', displayName: 'b', role: 'employee' })
    await second.client.get('/notifications').catch(() => {})
    await settle()
    await second.store.login({ identifier: 'a', password: 'p' }) // signs in again: THIS tab owns the cookie now
    await second.store.logout()
    assert.equal(second.calls.filter((call) => call.endsWith('/auth/logout')).length, 1, 'an explicit logout of this tab\'s own session is sent')
  })
})

// ====================================================================================================================================
// L-2
// ====================================================================================================================================
describe('L-2: obsolete polling is cancelled with its session, and never cancels the server\'s job', () => {
  const job = { id: 'job-1', kind: 'page', documentId: 'd1', pageNumber: 2, attempt: 1, state: 'running' }
  const setup = () => {
    const fetchImpl = scripted({ 'GET /documents/d1/jobs': () => jsonResponse([job]) })
    const service = createHttpDocumentWorkflowService({ client: clientFor(fetchImpl), pollMs: 2 })
    return { service, fetchImpl }
  }
  const jobReads = (fetchImpl) => fetchImpl.requests.filter((request) => request.key === 'GET /documents/d1/jobs').length

  test('detach() stops the polling of an adopted wait at once; the promise ends as a cancellation, and no cancel/delete request is ever sent', async () => {
    const { service, fetchImpl } = setup()
    await service.pageProcessing.prepare('d1')
    const waiting = service.pageProcessing.adopt({ documentId: 'd1', pageNumber: 2 })
    const outcome = failure(waiting)
    await nap(30)
    assert.ok(jobReads(fetchImpl) > 2, 'it was polling')
    service.pageProcessing.detach({ documentId: 'd1', pageNumber: 2 })
    assert.equal((await outcome).name, 'AbortError')
    const after = jobReads(fetchImpl)
    await nap(40)
    assert.equal(jobReads(fetchImpl), after, 'no further request after the session ended')
    assert.deepEqual(fetchImpl.requests.filter((request) => !['GET'].includes(request.method)), [], 'nothing that could cancel the job was sent')
    assert.deepEqual(service.pageProcessing.getActivePages('d1'), [{ pageNumber: 2, attempt: 1 }], 'the job is still known: a reopened session follows it again')
  })

  test('after a detach a re-opened session gets a FRESH wait (not the aborted one)', async () => {
    const { service } = setup()
    await service.pageProcessing.prepare('d1')
    const first = service.pageProcessing.adopt({ documentId: 'd1', pageNumber: 2 })
    first.catch(() => {})
    service.pageProcessing.detach({ documentId: 'd1', pageNumber: 2 })
    const second = service.pageProcessing.adopt({ documentId: 'd1', pageNumber: 2 })
    second.catch(() => {})
    assert.notEqual(first, second)
    service.pageProcessing.reset()
    assert.equal((await failure(second)).name, 'AbortError')
  })

  test('reset() (the user signed out or changed) stops every wait and forgets every remembered job', async () => {
    const { service, fetchImpl } = setup()
    await service.pageProcessing.prepare('d1')
    const waiting = service.pageProcessing.adopt({ documentId: 'd1', pageNumber: 2 })
    const outcome = failure(waiting)
    await nap(15)
    service.pageProcessing.reset()
    assert.equal((await outcome).name, 'AbortError')
    const after = jobReads(fetchImpl)
    await nap(30)
    assert.equal(jobReads(fetchImpl), after)
    assert.deepEqual(service.pageProcessing.getActivePages('d1'), [])
  })

  test('the application ends the polling when the session ends (bootstrap wires reset next to the document reset)', () => {
    const bootstrap = read('../src/bootstrap.jsx')
    assert.match(bootstrap, /documentWorkflowService\.pageProcessing\.reset\?\.\(\)/)
    assert.match(bootstrap, /onSessionEnded=\{endSessionData\}/)
  })
})

// ====================================================================================================================================
// L-3
// ====================================================================================================================================
describe('L-3: approval and reprocessing use the active review session\'s own revision', () => {
  test('the revision the session passes wins over any service-wide value', async () => {
    const fetchImpl = scripted({ 'POST /documents/d1/approval': jsonResponse({ revision: 10 }) })
    const approval = createHttpApprovalService({ client: clientFor(fetchImpl), revisionOf: () => 1 })
    await approval.requestDocumentApproval('d1', { baseRevision: 9 })
    assert.deepEqual(fetchImpl.last().body, { baseRevision: 9 })
    const reprocess = scripted({ 'POST /documents/d1/pages/2/reprocess': jsonResponse({ id: 'j', kind: 'page', documentId: 'd1', pageNumber: 2, attempt: 1, state: 'queued' }, { status: 202 }), 'GET /documents/d1/jobs': jsonResponse([]), 'GET /documents/d1': jsonResponse({ summary: { id: 'd1', name: 'x', state: 'readyForReview', createdAt: 'x', updatedAt: 'x', revision: 9 }, revision: 9, snapshot: { schemaVersion: '0.1', id: 'd1', file: { name: 'x', totalPages: 3 }, selectedPages: [2], pages: [{ id: 'p', pageNumber: 2, review: { status: 'notReviewed' }, elements: [], processing: { status: 'succeeded', errorCode: null } }] }, candidates: { 2: { attempt: 1, receivedAt: 'x', elements: [] } } }) })
    const workflow = createHttpDocumentWorkflowService({ client: clientFor(reprocess), revisionOf: () => 1, pollMs: 0, sleep: async () => {} })
    await workflow.pageProcessing.extractPage({ documentId: 'd1', pageNumber: 2, baseRevision: 9 })
    assert.deepEqual(reprocess.requests.find((request) => request.method === 'POST').body, { baseRevision: 9 })
  })

  test('the application wires NO service-wide revision: without the session\'s revision nothing is sent', async () => {
    const fetchImpl = scripted({})
    const approval = createHttpApprovalService({ client: clientFor(fetchImpl) })
    assert.equal((await failure(approval.requestDocumentApproval('d1'))).code, WORKFLOW_ERROR.invalidState)
    const workflow = createHttpDocumentWorkflowService({ client: clientFor(fetchImpl) })
    assert.equal((await failure(workflow.pageProcessing.extractPage({ documentId: 'd1', pageNumber: 2 }))).code, WORKFLOW_ERROR.invalidState)
    assert.equal(fetchImpl.requests.length, 0)
    for (const file of ['../src/services/approvalService.js', '../src/services/documentWorkflowService.js']) {
      assert.doesNotMatch(read(file), /revisionOf:|knownRevision/, file)
    }
  })

  test('the session passes ITS store\'s validated base to the approval service and to the page-processing port', async () => {
    const memory = createMemoryDocumentStore()
    const id = memory.create({ name: 'م', snapshot: processed({ reviewed: true }), approval: { status: 'none' }, lastVisitedPage: null, kind: 'upload', ownerId: 'u' })
    const received = {}
    const store = { ...memory, baseRevision: () => 42 }
    const session = createReviewSession({
      record: memory.get(id),
      store,
      processing: { survivesSessionClose: true, getActivePages: () => [], extractPage: async (request) => ((received.processing = request), { elements: [] }) },
      approvalService: { requestDocumentApproval: async (documentId, options) => void (received.approval = [documentId, options]), requestNewEditableVersion: async () => {} },
      role: 'employee',
      userId: 'u',
      autoProcess: false,
      autosaveOptions: { delayMs: 1, maxWaitMs: 5, retryDelaysMs: [] },
    })
    session.open()
    try {
      await session.processPage(1)
      assert.equal(received.processing.baseRevision, 42)
      for (const page of session.getView().editor.document.pages) session.confirmPageReview(page.pageNumber)
      await session.flushSave()
      const outcome = await session.requestApproval()
      assert.equal(outcome.ok, true, JSON.stringify(outcome))
      assert.deepEqual(received.approval, [id, { baseRevision: 42 }])
    } finally {
      await session.close()
    }
  })
})

// ====================================================================================================================================
// L-4
// ====================================================================================================================================
describe('L-4: a lock taken by a failed re-check is released - and only then', () => {
  const USER = { id: 'u', role: 'employee' }
  function lockSession({ acquire, summary }) {
    const memory = createMemoryDocumentStore()
    const id = memory.create({ name: 'م', snapshot: processed(), approval: { status: 'none' }, lastVisitedPage: null, kind: 'upload', ownerId: 'u' })
    const calls = { release: 0, acquire: 0 }
    const lockService = {
      acquire: async () => (calls.acquire += 1, acquire()),
      renew: async () => ({ lock: { holderId: 'u', holderName: 'x', expiresAt: new Date(Date.now() + 60_000).toISOString() } }),
      release: async () => void (calls.release += 1),
      assertHeld: async () => {},
      subscribe: () => () => {},
    }
    const store = { ...memory, baseRevision: () => 1 }
    const session = createReviewSession({ record: memory.get(id), store, processing: { survivesSessionClose: true, getActivePages: () => [] }, role: 'employee', userId: 'u', lockService, accessCheck: async () => summary(), autoProcess: false, autosaveOptions: { delayMs: 1_000_000, maxWaitMs: 1_000_000, retryDelaysMs: [] } })
    session.open()
    return { session, calls, id, memory }
  }
  const granted = async () => ({ granted: true, lock: { holderId: 'u', holderName: 'x', expiresAt: new Date(Date.now() + 60_000).toISOString() } })

  test('a revision conflict after the lock was taken releases it, keeps the preserved edits and offers the read-only view', async () => {
    const { session, calls } = lockSession({ acquire: granted, summary: () => ({ ownerId: 'u', revision: 5 }) })
    try {
      await settle()
      const element = paragraphOf(pageOf(session, 1))
      session.dispatch({ type: ACTION.elementEdited, pageNumber: 1, elementId: element.id, patch: { text: 'تعديل غير محفوظ' } })
      session.suspendForAuth()
      const outcome = await session.revalidateAccess({ user: USER })
      assert.deepEqual([outcome.ok, outcome.reason, outcome.canViewReadOnly], [false, 'revisionConflict', true])
      assert.equal(calls.release, 1, 'the lock this check took was released')
      assert.equal(session.getView().lock.status, 'available')
      assert.equal(paragraphOf(pageOf(session, 1)).content.text, 'تعديل غير محفوظ', 'the preserved edit is still there')
      assert.equal(session.getView().hasEdits, true)
    } finally {
      await session.close()
    }
  })

  test('the lock is NOT released when it was never taken: another editor holds it, or the lock service could not be reached', async () => {
    const other = lockSession({ acquire: async () => ({ granted: false, lock: { holderId: 'someone-else', holderName: 'y', expiresAt: new Date(Date.now() + 60_000).toISOString() } }), summary: () => ({ ownerId: 'u', revision: 1 }) })
    try {
      await settle()
      other.session.suspendForAuth()
      const outcome = await other.session.revalidateAccess({ user: USER })
      assert.equal(outcome.reason, 'lockHeld')
      assert.equal(other.calls.release, 0, 'another user\'s lock is never released')
    } finally {
      await other.session.close()
    }
    const down = lockSession({ acquire: async () => { throw Object.assign(new Error('x'), { code: 'network' }) }, summary: () => ({ ownerId: 'u', revision: 1 }) })
    try {
      await settle()
      down.session.suspendForAuth()
      assert.equal((await down.session.revalidateAccess({ user: USER })).reason, 'network')
      assert.equal(down.calls.release, 0)
    } finally {
      await down.session.close()
    }
  })

  test('a failed check does not release anything when access itself is lost (the document is gone): nothing was taken', async () => {
    const { session, calls } = lockSession({ acquire: granted, summary: () => null })
    try {
      await settle()
      session.suspendForAuth()
      assert.equal((await session.revalidateAccess({ user: USER })).reason, 'accessLost')
      assert.equal(calls.release, 0)
    } finally {
      await session.close()
    }
  })

  test('failed recovery then a later successful one: the lock is taken again and editing resumes', async () => {
    let revision = 5
    const { session, calls } = lockSession({ acquire: granted, summary: () => ({ ownerId: 'u', revision }) })
    try {
      await settle()
      session.suspendForAuth()
      const first = await session.revalidateAccess({ user: USER })
      assert.equal(first.ok, false)
      session.blockAccess(first.reason)
      assert.equal(calls.release, 1)
      revision = 1 // the newer revision went away (e.g. the conflicting writer was restored): the check can now succeed
      const second = await session.recoverAccess({ user: USER })
      assert.equal(second.ok, true)
      assert.equal(session.getView().access.status, 'ok')
      assert.equal(session.getView().lock.status, 'held')
    } finally {
      await session.close()
    }
  })

  test('against the contract server\'s lock semantics the release is the holder\'s own: only DELETE /lock from the holder is ever sent', async () => {
    const fetchImpl = scripted({ 'DELETE /documents/d1/lock': () => new Response(null, { status: 204 }) })
    const lock = createHttpEditLockService({ client: clientFor(fetchImpl) })
    await lock.release('d1')
    assert.deepEqual(fetchImpl.requests.map((request) => request.key), ['DELETE /documents/d1/lock'])
  })
})

// ====================================================================================================================================
// L-6 / L-7 / L-8
// ====================================================================================================================================
describe('L-6: documentation that used to be stale now matches Decision 51 and the current error handling', () => {
  test('error-codes.md says the document is HIDDEN under Decision 51, counts 51 decisions and no longer marks handled codes as new', () => {
    const text = read('../docs/api/error-codes.md')
    assert.doesNotMatch(text, /keeps unsaved review work on screen/)
    assert.doesNotMatch(text, /\(the 50 decisions\)/)
    assert.doesNotMatch(text, /\*\*new\*\*/)
    assert.match(text, /Decision 51 applies/)
    assert.match(text, /the 51 approved decisions/)
    assert.match(text, /processingStatusUnavailable/)
    assert.match(text, /PageSaveRequest/)
  })

  test('the PDF.js asset module does not promise sub-path hosting', () => {
    const text = read('../src/services/pdfjsAssets.js')
    assert.doesNotMatch(text, /keeps working when the application is deployed under a\s+\/\/\s*sub-path/)
    assert.match(text, /does NOT make sub-path hosting supported/)
  })
})

describe('L-7: nothing in an untrusted PDF is evaluated as code', () => {
  test('both PDF.js entry points switch evaluation off, scripting and XFA stay off, WebAssembly stays out', () => {
    for (const file of ['../src/services/pdfDocumentService.js', '../src/services/pdfMetadataService.js']) {
      const text = read(file)
      assert.match(text, /isEvalSupported: false/, file)
      assert.match(text, /enableXfa: false/, file)
      assert.match(text, /useWasm: false/, file)
      assert.doesNotMatch(text, /enableScripting: true|isEvalSupported: true/, file)
    }
  })

  test('the installed PDF.js (6.5.x) and the decoders shipped with the application contain no dynamic code evaluation (so the option above is a guard, not the only defence)', () => {
    const files = ['node_modules/pdfjs-dist/build/pdf.worker.min.mjs', 'node_modules/pdfjs-dist/build/pdf.min.mjs', 'public/pdfjs/wasm/jbig2_nowasm_fallback.js', 'public/pdfjs/wasm/openjpeg_nowasm_fallback.js']
    for (const file of files) {
      const text = read(`../${file}`)
      assert.equal(/[^A-Za-z0-9_.$]eval\s*\(/.test(text), false, `${file} calls eval`)
      assert.equal(/new\s+Function\s*\(/.test(text), false, `${file} calls new Function`)
    }
  })
})

describe('L-8: the chunk warning is addressed by a real split, not by raising the limit; the flaky browser check waits for the rendered state', () => {
  test('vite.config.js splits the framework into its own chunk and does not raise chunkSizeWarningLimit', () => {
    const text = read('../vite.config.js')
    assert.match(text, /codeSplitting/)
    assert.match(text, /name: 'framework'/)
    assert.doesNotMatch(text, /chunkSizeWarningLimit/)
  })

  test('the built application (when dist/ exists) has a framework chunk, and only the lazily loaded PDF library stays above 500 kB', () => {
    const dist = new URL('../dist/assets/', import.meta.url)
    if (!existsSync(dist)) return
    const names = readdirSync(dist).filter((name) => name.endsWith('.js') || name.endsWith('.mjs'))
    assert.ok(names.some((name) => /^framework-.*.js$/.test(name)), 'a separate framework chunk was built')
    for (const name of names) {
      if (/^pdf(.worker)?[.-]/.test(name)) continue // the PDF library: third-party, loaded only when a PDF is opened
      assert.ok(statSync(new URL(name, dist)).size < 500_000, `${name} is ${statSync(new URL(name, dist)).size} bytes`)
    }
  })

  test('admin.check.mjs waits for the notifications page to be RENDERED (title and the bell panel gone), not only for the URL', () => {
    const text = read('../scripts/browser-checks/admin.check.mjs')
    assert.match(text, /location\.pathname === '\/notifications' && document\.querySelector\('\.page-intro__title'\)\?\.textContent === 'الإشعارات' && !document\.querySelector\('#notification-panel'\)/)
    assert.match(text, /check\('"view all" opens the notifications page', \(await text\(page, '\.page-intro__title'\)\) === 'الإشعارات' && !\(await exists\(page, '#notification-panel'\)\)\)/, 'the assertion itself was not weakened')
  })
})
