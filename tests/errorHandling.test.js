// Arabic error handling (Integration readiness): every known error code reads as a meaningful message in BOTH languages on every screen
// that shows one; an unknown code is safe and says nothing the server sent; the kinds the user must tell apart read differently; a
// session that ended on an Admin form is not "an unexpected error"; stopping the wait for a server job is not a failed job.

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { errorTextKey } from '../src/components/common/errorText.js'
import { errorMessage as employeeErrorMessage } from '../src/components/employees/messages.js'
import { systemErrorMessage } from '../src/components/common/systemErrorMessage.js'
import { workflowErrorMessage } from '../src/components/common/workflowErrorMessage.js'
import { ApiError } from '../src/services/apiClient.js'
import { domainCodeOf, SERVER_ERROR_CODES, toEmployeeError, toSystemError } from '../src/services/apiErrors.js'
import { EMPLOYEE_ERROR } from '../src/services/employeeErrors.js'
import { createHttpDocumentWorkflowService } from '../src/services/httpWorkflowServices.js'
import { SYSTEM_ERROR } from '../src/services/systemErrors.js'
import { WORKFLOW_ERROR } from '../src/services/workflowErrors.js'
import { translate } from '../src/i18n/translations.js'
import { createReviewSession } from '../src/state/documentSession/reviewSession.js'
import { createMemoryDocumentStore } from '../src/services/documentStore.js'
import { clientFor, errorResponse, jsonResponse, scripted } from './httpHelpers.js'
import { makeSnapshot, pageOf, settle } from './sessionHelpers.js'

const LANGUAGES = ['ar', 'en']
const tFor = (language) => (key, params) => translate(language, key, params)
// The translate function returns the KEY when a translation is missing; a real message is never equal to its key.
const isRealText = (text, key) => typeof text === 'string' && text.length > 5 && text !== key && !text.includes('{')

describe('every known code has a real message in Arabic and English on every kind of screen', () => {
  const allCodes = [...new Set([...SERVER_ERROR_CODES, ...Object.values(SYSTEM_ERROR), ...Object.values(WORKFLOW_ERROR), ...Object.values(EMPLOYEE_ERROR)])].filter((code) => code !== 'processingWaitTimedOut')

  test('the shared resolver and both message functions give real text for every code, never a raw key', () => {
    for (const language of LANGUAGES) {
      const t = tFor(language)
      for (const code of allCodes) {
        const key = errorTextKey(code)
        assert.ok(isRealText(t(key, { max: '10 MB' }), key), `${language}: ${code} -> ${key}`)
        assert.ok(isRealText(systemErrorMessage(t, code, { max: '10 MB' }), key), `${language}: system ${code}`)
        assert.ok(isRealText(workflowErrorMessage(t, code, { max: '10 MB' }), key), `${language}: workflow ${code}`)
      }
    }
  })

  test('employee (Admin form) messages cover every employee code, including the session ending', () => {
    for (const language of LANGUAGES) {
      const t = tFor(language)
      for (const code of Object.values(EMPLOYEE_ERROR).filter((value) => value !== 'duplicateIdentifier')) {
        const text = employeeErrorMessage(t, { code })
        assert.ok(isRealText(text, `employees.errors.${code}`), `${language}: ${code}`)
      }
    }
    assert.match(employeeErrorMessage(tFor('ar'), { code: 'unauthenticated' }), /انتهت جلستك/)
    assert.match(employeeErrorMessage(tFor('ar'), { code: 'definitelyNew' }), /خطأ غير متوقع/)
  })

  test('the ended session on an Admin form (the finding of Wave 2): sessionExpired and unauthenticated read as "your session ended", never as an unexpected error', () => {
    for (const language of LANGUAGES) {
      const t = tFor(language)
      const ended = t('systemErrors.unauthenticated')
      assert.equal(systemErrorMessage(t, 'sessionExpired'), ended)
      assert.equal(systemErrorMessage(t, 'unauthenticated'), ended)
      assert.equal(workflowErrorMessage(t, 'sessionExpired'), ended)
      assert.notEqual(ended, t('systemErrors.unknown'))
    }
    assert.match(systemErrorMessage(tFor('ar'), 'sessionExpired'), /انتهت جلستك/)
  })

  test('an HTTP 401 with the server\'s sessionExpired envelope becomes the domain code "unauthenticated" for services AND employee forms', () => {
    const unauthorized = new ApiError('UNAUTHORIZED', 'x', { status: 401, details: { error: { code: 'sessionExpired', message: 'internal detail C:\\secret\\path' } } })
    assert.equal(domainCodeOf(unauthorized), SYSTEM_ERROR.unauthenticated)
    assert.equal(toSystemError(unauthorized).code, SYSTEM_ERROR.unauthenticated)
    assert.equal(toEmployeeError(unauthorized).code, EMPLOYEE_ERROR.unauthenticated)
    const bare = new ApiError('UNAUTHORIZED', 'x', { status: 401 })
    assert.equal(toEmployeeError(bare).code, EMPLOYEE_ERROR.unauthenticated)
  })

  test('the kinds the user must tell apart read DIFFERENTLY: network, session over, access denied, revision conflict, lock lost, validation', () => {
    for (const language of LANGUAGES) {
      const t = tFor(language)
      const kinds = ['network', 'unauthenticated', 'forbidden', 'revisionConflict', 'lockLost', 'lockHeld', 'invalidInput', 'notFound']
      const texts = kinds.map((code) => workflowErrorMessage(t, code))
      assert.equal(new Set(texts).size, kinds.length, `${language}: two kinds share one message`)
    }
  })
})

describe('an unknown error is safe: it never shows what the server sent', () => {
  test('an unknown code, or text that looks like a stack trace, a path or a credential, reads as the generic message', () => {
    const hostile = ['definitelyNewServerCode', 'C:\\Users\\admin\\secrets.txt', 'Error: boom\n    at Object.<anonymous> (/srv/app/index.js:10:5)', 'password=hunter2', '', null, undefined, 42, {}, [], '__proto__', 'constructor']
    for (const language of LANGUAGES) {
      const t = tFor(language)
      const generic = t('systemErrors.unknown')
      for (const code of hostile) {
        const text = systemErrorMessage(t, code)
        assert.equal(text, generic, `${language}: ${JSON.stringify(code)}`)
        assert.equal(String(text).includes('secrets'), false)
      }
      assert.equal(workflowErrorMessage(t, 'definitelyNewServerCode'), t('workflow.errors.unknown'))
    }
  })

  test('the server\'s own message, details and request id are kept out of the text of the screen', () => {
    const answer = new ApiError('HTTP_ERROR', 'The server answered with status 400.', { status: 400, details: { error: { code: 'invalidInput', message: 'SQL error near "DROP TABLE" at /var/lib/aidp/db.sql', details: { stack: 'trace' }, requestId: 'req-secret-1' } } })
    const mapped = toSystemError(answer)
    const text = systemErrorMessage(tFor('ar'), mapped.code)
    for (const leaked of ['DROP TABLE', '/var/lib', 'trace', 'req-secret-1']) assert.equal(text.includes(leaked), false)
    assert.equal(mapped.code, SYSTEM_ERROR.invalidInput)
  })

  test('the codes the contract proposes are all known to the message resolver (no code of docs/api/error-codes.md reads as "unexpected" by accident)', () => {
    const generic = new Set(['systemErrors.unknown', 'workflow.errors.unknown'])
    const stillGeneric = SERVER_ERROR_CODES.filter((code) => code !== 'unknown' && generic.has(errorTextKey(code)))
    assert.deepEqual(stillGeneric, [])
  })
})

describe('stopping the WAIT for a server job is not a failed or cancelled job', () => {
  const job = (extra = {}) => ({ id: 'job-1', kind: 'page', documentId: 'd1', pageNumber: 2, attempt: 3, state: 'queued', ...extra })
  const doc = (page) => jsonResponse({ summary: { id: 'd1', name: 'x', state: 'readyForReview', createdAt: 'x', updatedAt: 'x', revision: 5 }, revision: 5, snapshot: { schemaVersion: '0.1', id: 'd1', file: { name: 'x', totalPages: 3 }, selectedPages: [2], pages: [{ id: 'p', pageNumber: 2, review: { status: 'notReviewed' }, elements: [], ...page }] }, candidates: {} })
  const make = (routes, options = {}) => createHttpDocumentWorkflowService({ client: clientFor(scripted(routes)), revisionOf: () => 5, pollMs: 0, sleep: async () => {}, ...options })

  test('the three endings of a wait have three different codes: giving up, a FAILED job (the page\'s own error code), and the caller\'s cancellation', async () => {
    const gaveUp = make({ 'POST /documents/d1/pages/2/reprocess': jsonResponse(job(), { status: 202 }), 'GET /documents/d1/jobs': () => jsonResponse([job()]) }, { maxWaitMs: -1 })
    await assert.rejects(gaveUp.pageProcessing.extractPage({ documentId: 'd1', pageNumber: 2 }), (error) => error.code === WORKFLOW_ERROR.processingWaitTimedOut)

    const failed = make({ 'POST /documents/d1/pages/2/reprocess': jsonResponse(job(), { status: 202 }), 'GET /documents/d1/jobs': jsonResponse([]), 'GET /documents/d1': doc({ processing: { status: 'failed', errorCode: 'OCR_FAILED' } }) })
    await assert.rejects(failed.pageProcessing.extractPage({ documentId: 'd1', pageNumber: 2 }), (error) => error.code === 'OCR_FAILED')

    const controller = new AbortController()
    const cancelled = make(
      { 'POST /documents/d1/pages/2/reprocess': jsonResponse(job(), { status: 202 }), 'GET /documents/d1/jobs': () => jsonResponse([job({ state: 'running' })]) },
      { sleep: (ms, signal) => new Promise((resolve, reject) => signal?.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true })) },
    )
    const waiting = cancelled.pageProcessing.extractPage({ documentId: 'd1', pageNumber: 2, signal: controller.signal })
    await settle()
    controller.abort()
    await assert.rejects(waiting, (error) => error.name === 'AbortError')
  })

  test('a connection failure while waiting is a network error (retryable), not a timeout of the wait', async () => {
    const service = make({ 'POST /documents/d1/pages/2/reprocess': jsonResponse(job(), { status: 202 }), 'GET /documents/d1/jobs': () => errorResponse(500, 'unknown') })
    await assert.rejects(service.pageProcessing.extractPage({ documentId: 'd1', pageNumber: 2 }), (error) => error.code !== WORKFLOW_ERROR.processingWaitTimedOut)
  })

  test('the review session: a wait that timed out leaves the page, its content and the attempt log untouched and says the server job may still finish', async () => {
    const memory = createMemoryDocumentStore()
    const id = memory.create({ name: 'م', snapshot: makeSnapshot(), approval: { status: 'none' }, lastVisitedPage: null, kind: 'upload' })
    const processing = {
      survivesSessionClose: true,
      getActivePages: () => [],
      extractPage: async () => {
        throw Object.assign(new Error('gave up'), { code: WORKFLOW_ERROR.processingWaitTimedOut })
      },
    }
    const session = createReviewSession({ record: memory.get(id), store: memory, processing, role: 'employee', userId: 'u', autoProcess: false, autosaveOptions: { delayMs: 1_000_000, maxWaitMs: 1_000_000, retryDelaysMs: [] } })
    session.open()
    try {
      const before = pageOf(session, 1)
      const result = await session.processPage(1)
      assert.deepEqual(result, { ok: false, code: WORKFLOW_ERROR.processingWaitTimedOut })
      assert.equal(pageOf(session, 1).processing.status, before.processing.status)
      assert.notEqual(pageOf(session, 1).processing.status, 'failed')
      assert.deepEqual(session.getView().attempts[1] ?? [], [], 'no failed attempt was recorded')
      assert.deepEqual(session.getView().notices[1], { code: 'reprocessWaitTimedOut' })
      assert.deepEqual(session.getView().processingPages, [])
      // and a REAL failure is still a failure
      processing.extractPage = async () => {
        throw Object.assign(new Error('x'), { code: 'OCR_FAILED' })
      }
      await session.processPage(1)
      assert.equal(pageOf(session, 1).processing.status, 'failed', 'a real failure of a page without content is still a failed page')
      assert.equal(session.getView().attempts[1]?.at(-1)?.outcome, 'failed')
    } finally {
      await session.close()
    }
  })

  test('the notice has its own Arabic and English text (not the "reprocessing failed" one)', () => {
    for (const language of LANGUAGES) {
      const t = tFor(language)
      assert.notEqual(t('review.processing.waitTimedOutTitle'), t('review.processing.reprocessFailedTitle'))
      assert.ok(isRealText(t('review.processing.waitTimedOutText'), 'review.processing.waitTimedOutText'))
    }
    assert.match(translate('ar', 'review.processing.waitTimedOutText'), /لم تُلغَ المعالجة/)
  })
})

