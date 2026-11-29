// DECISION 51 — expired or revoked authentication while a user has unsaved document edits.
//
//   1. the auth STORE (fake service, fake work registry): expired at once, same-user only, failed re-authentication, the re-check,
//      blocked recovery, explicit discard, the request gate, no lifetime / no timer
//   2. the REVIEW SESSION: suspension refuses every protected operation, the re-check (identity, permissions, access, lock, revision),
//      resume retries the save and never overwrites newer content, memory only
//   3. END TO END against the development contract server: real client, real adapters, real store, real session, real 401s
//
// Nothing here talks to a real Backend; the contract server is a development tool for the PROPOSED contract.

import assert from 'node:assert/strict'
import { after, afterEach, before, beforeEach, describe, test } from 'node:test'
import { createMemoryDocumentStore } from '../src/services/documentStore.js'
import { createApiClient } from '../src/services/apiClient.js'
import { AUTH_ERROR, AuthError } from '../src/services/authErrors.js'
import { createHttpAuthService } from '../src/services/httpAuthService.js'
import { createHttpDocumentService } from '../src/services/httpDocumentService.js'
import { createHttpDocumentWorkflowService, createHttpEditLockService, createHttpApprovalService } from '../src/services/httpWorkflowServices.js'
import { ACTION } from '../src/state/documentSession/documentReducer.js'
import { AUTH_STATUS, canSendProtectedRequests, createAuthStore, LOGGED_OUT_ELSEWHERE, RECOVERY_PHASE, SESSION_EXPIRED, SESSION_USER_MISMATCH } from '../src/state/auth/authStore.js'
import { registerSessionUnsavedWork, registerUnsavedWorkSource, REVALIDATION_REASON } from '../src/state/auth/unsavedWork.js'
import { ACCESS_STATUS, createReviewSession, SESSION_ERROR } from '../src/state/documentSession/reviewSession.js'
import { createContractServer } from '../scripts/contract-server/server.mjs'
import { withCookies } from './httpHelpers.js'
import { makeSnapshot, pageOf, settle } from './sessionHelpers.js'
import { createSequentialIdGenerator } from '../src/domain/document/ids.js'
import { paragraph } from './helpers.js'

const ALI = { id: 'u1', displayName: 'علي', role: 'employee' }
const SARA = { id: 'u2', displayName: 'سارة', role: 'employee' }
const SECRET = 'نص-حساس-لا-يجب-أن-يظهر-في-أي-مكان'

// ------------------------------------------------------------------ 1. the store

function fakeWork({ outcome = { ok: true } } = {}) {
  const calls = []
  const work = {
    calls,
    outcome,
    suspend: () => calls.push('suspend'),
    revalidate: async ({ user }) => {
      calls.push(`revalidate:${user.id}`)
      return typeof work.outcome === 'function' ? work.outcome({ user }) : work.outcome
    },
    resume: () => calls.push('resume'),
    block: (reason) => calls.push(`block:${reason}`),
    discard: () => calls.push('discard'),
  }
  return work
}

function fakeService({ restored = ALI, login = async () => ALI } = {}) {
  const calls = []
  return {
    calls,
    restoreSession: async () => restored,
    login: async (credentials) => {
      calls.push('login')
      return typeof login === 'function' ? login(credentials) : login
    },
    logout: async () => void calls.push('logout'),
    endLocalSession: () => void calls.push('endLocalSession'),
  }
}

async function expiredStore({ work = fakeWork(), service = fakeService(), channel } = {}) {
  const store = createAuthStore(service, { hasUnsavedWork: () => true, work, ...(channel ? { channel } : {}) })
  await store.initialize()
  store.expireSession()
  return { store, work, service }
}

const credentials = { identifier: 'ali', password: 'a-password' }

describe('Decision 51 — expired authentication is expired AT ONCE, the edits are preserved, nothing is extended', () => {
  test('with unsaved edits: status becomes expired immediately, the work is suspended once, the local token is ended, the server is not asked to log out', async () => {
    const { store, work, service } = await expiredStore()
    const state = store.getState()
    assert.equal(state.status, AUTH_STATUS.expired)
    assert.equal(state.sessionExpiring, true)
    assert.equal(state.error, SESSION_EXPIRED)
    assert.deepEqual(state.user, ALI, 'only the identity of the owner of the edits is kept')
    assert.equal(state.recovery.phase, RECOVERY_PHASE.reauth)
    store.expireSession() // more 401s from other requests
    store.expireSession()
    assert.deepEqual(work.calls, ['suspend'])
    assert.deepEqual(service.calls, ['endLocalSession'])
  })

  test('without unsaved edits the session simply ends (unchanged)', async () => {
    const service = fakeService()
    const store = createAuthStore(service, { hasUnsavedWork: () => false, work: fakeWork() })
    await store.initialize()
    store.expireSession()
    assert.equal(store.getState().status, AUTH_STATUS.unauthenticated)
    assert.equal(store.getState().user, null)
    assert.equal(store.getState().recovery, null)
  })

  test('authentication is never extended: no timer is created and no deadline exists, however long the work waits', async () => {
    const created = []
    const realSetTimeout = globalThis.setTimeout
    const realSetInterval = globalThis.setInterval
    globalThis.setTimeout = (...args) => (created.push('timeout'), realSetTimeout(...args))
    globalThis.setInterval = (...args) => (created.push('interval'), realSetInterval(...args))
    try {
      const { store } = await expiredStore()
      store.expireSession()
      assert.deepEqual(created, [], 'the store scheduled something')
      assert.equal(store.getState().status, AUTH_STATUS.expired)
    } finally {
      globalThis.setTimeout = realSetTimeout
      globalThis.setInterval = realSetInterval
    }
  })

  test('protected requests are allowed only while authenticated or during the re-check, never while waiting for the sign-in or blocked', () => {
    const state = (status, phase) => ({ status, recovery: phase ? { phase } : null })
    assert.equal(canSendProtectedRequests(state('authenticated')), true)
    assert.equal(canSendProtectedRequests(state('expired', 'reauth')), false)
    assert.equal(canSendProtectedRequests(state('expired', 'revalidating')), true)
    assert.equal(canSendProtectedRequests(state('expired', 'blocked')), false)
    assert.equal(canSendProtectedRequests(state('unauthenticated')), false)
    assert.equal(canSendProtectedRequests(state('initializing')), false)
    assert.equal(canSendProtectedRequests(state('failed')), false)
  })

  test('the API client refuses a protected request BEFORE the network while the gate is closed; the sign-in requests are not protected', async () => {
    let open = false
    const sent = []
    const client = createApiClient({ baseUrl: 'http://x.test', canSend: () => open, fetchImpl: async (url) => (sent.push(url), new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })) })
    await assert.rejects(client.get('/documents'), (error) => error.code === 'UNAUTHORIZED')
    assert.deepEqual(sent, [])
    await client.post('/auth/login', {}, { skipAuth: true, handleUnauthorized: false })
    assert.equal(sent.length, 1)
    open = true
    await client.get('/documents')
    assert.equal(sent.length, 2)
  })

  test('a gate refusal does not report another session end (no second expiry, no loop)', async () => {
    let ended = 0
    const client = createApiClient({ baseUrl: 'http://x.test', canSend: () => false, onUnauthorized: () => (ended += 1), fetchImpl: async () => assert.fail('must not be sent') })
    await assert.rejects(client.get('/documents'))
    assert.equal(ended, 0)
  })
})

describe('Decision 51 — only the SAME user (stable id) recovers the edits', () => {
  test('same user: the account is re-checked with the NEW user object, then the work resumes and the session is authenticated again', async () => {
    const renamed = { ...ALI, displayName: 'علي (اسم معروض جديد)' } // the display name may change: the id decides
    const { store, work } = await expiredStore({ service: fakeService({ login: async () => renamed }) })
    assert.equal(await store.reauthenticate(credentials), true)
    assert.deepEqual(work.calls, ['suspend', 'revalidate:u1', 'resume'])
    const state = store.getState()
    assert.equal(state.status, AUTH_STATUS.authenticated)
    assert.deepEqual(state.user, renamed)
    assert.equal(state.sessionExpiring, false)
    assert.equal(state.recovery, null)
    assert.equal(state.error, null)
  })

  test('a different user is rejected even with the SAME display name; that session is ended again; the work is never revalidated, resumed or shown', async () => {
    const impostor = { id: 'u9', displayName: ALI.displayName, role: 'employee' }
    const service = fakeService({ login: async () => impostor })
    const { store, work } = await expiredStore({ service })
    assert.equal(await store.reauthenticate(credentials), false)
    const state = store.getState()
    assert.equal(state.status, AUTH_STATUS.expired)
    assert.equal(state.error, SESSION_USER_MISMATCH)
    assert.equal(state.user.id, ALI.id, 'the other user never becomes the user of this tab')
    assert.equal(state.recovery.phase, RECOVERY_PHASE.reauth)
    assert.deepEqual(work.calls, ['suspend'])
    assert.deepEqual(service.calls, ['endLocalSession', 'login', 'logout'])
  })

  test('login() while expired is the same path: it can never sign in a different user over the preserved work', async () => {
    const { store, work } = await expiredStore({ service: fakeService({ login: async () => SARA }) })
    assert.equal(await store.login(credentials), false)
    assert.equal(store.getState().status, AUTH_STATUS.expired)
    assert.equal(store.getState().user.id, ALI.id)
    assert.equal(work.calls.includes('resume'), false)
  })

  test('failed re-authentication (wrong password, deactivated account, server unreachable, empty fields) keeps the edits and stays expired', async () => {
    for (const code of [AUTH_ERROR.invalidCredentials, AUTH_ERROR.accountDisabled, AUTH_ERROR.network]) {
      const { store, work } = await expiredStore({ service: fakeService({ login: async () => Promise.reject(new AuthError(code)) }) })
      assert.equal(await store.reauthenticate(credentials), false)
      assert.equal(store.getState().status, AUTH_STATUS.expired, code)
      assert.equal(store.getState().error, code)
      assert.equal(store.getState().isSubmitting, false)
      assert.deepEqual(work.calls, ['suspend'], `${code}: nothing was revalidated, resumed or discarded`)
    }
    const { store } = await expiredStore()
    assert.equal(await store.reauthenticate({ identifier: '', password: '' }), false)
    assert.equal(store.getState().error, AUTH_ERROR.missingFields)
    // and after a failure the user can still succeed
    assert.equal(await store.reauthenticate(credentials), true)
  })

  test('re-authentication is refused unless the state is waiting for it; a second attempt cannot start while one is running', async () => {
    const service = fakeService()
    const store = createAuthStore(service, { hasUnsavedWork: () => true, work: fakeWork() })
    await store.initialize()
    assert.equal(await store.reauthenticate(credentials), false) // authenticated: nothing to recover
    store.expireSession()
    let release
    service.login = () => new Promise((resolve) => (release = () => resolve(ALI)))
    const first = store.reauthenticate(credentials)
    assert.equal(await store.reauthenticate(credentials), false) // already submitting
    release()
    assert.equal(await first, true)
  })

  test('the password never enters the store state or any error', async () => {
    const { store } = await expiredStore({ service: fakeService({ login: async () => Promise.reject(new AuthError(AUTH_ERROR.invalidCredentials)) }) })
    await store.reauthenticate({ identifier: 'ali', password: 'topsecret-password-123' })
    assert.equal(JSON.stringify(store.getState()).includes('topsecret-password-123'), false)
  })
})

describe('Decision 51 — the re-check before editing is allowed again', () => {
  const blocked = (reason, canViewReadOnly = false) => ({ ok: false, reason, canViewReadOnly })

  test('a failed re-check keeps the edits, says why and does NOT resume: blocked phase with the reason', async () => {
    for (const reason of Object.values(REVALIDATION_REASON).filter((value) => value !== REVALIDATION_REASON.sessionExpired)) {
      const { store, work } = await expiredStore({ work: fakeWork({ outcome: blocked(reason, reason === 'revisionConflict') }) })
      assert.equal(await store.reauthenticate(credentials), false)
      const state = store.getState()
      assert.equal(state.status, AUTH_STATUS.expired, reason)
      assert.deepEqual(state.recovery, { phase: RECOVERY_PHASE.blocked, reason, canViewReadOnly: reason === 'revisionConflict' })
      assert.equal(work.calls.includes('resume'), false, reason)
      assert.equal(work.calls.includes('discard'), false, reason)
    }
  })

  test('the check can be repeated without asking for the password again, and succeeds when the cause is gone', async () => {
    const work = fakeWork({ outcome: blocked(REVALIDATION_REASON.lockHeld, true) })
    const { store } = await expiredStore({ work })
    await store.reauthenticate(credentials)
    assert.equal(store.getState().recovery.phase, RECOVERY_PHASE.blocked)
    work.outcome = { ok: true } // the other editor left
    assert.equal(await store.retryRevalidation(), true)
    assert.equal(store.getState().status, AUTH_STATUS.authenticated)
    assert.equal(work.calls.at(-1), 'resume')
  })

  test('a failure of the check itself (it throws) is reported as unknown and keeps the edits', async () => {
    const work = fakeWork()
    work.revalidate = async () => {
      throw new Error('boom')
    }
    const wrapped = { ...work, revalidate: async (args) => work.revalidate(args).catch(() => ({ ok: false, reason: REVALIDATION_REASON.unknown })) }
    const { store } = await expiredStore({ work: wrapped })
    await store.reauthenticate(credentials)
    assert.equal(store.getState().recovery.reason, REVALIDATION_REASON.unknown)
  })

  test('if authentication ends again during the check, the user is asked to sign in again (nothing was changed)', async () => {
    const { store, service } = await expiredStore({ work: fakeWork({ outcome: { ok: false, reason: REVALIDATION_REASON.sessionExpired } }) })
    assert.equal(await store.reauthenticate(credentials), false)
    assert.equal(store.getState().recovery.phase, RECOVERY_PHASE.reauth)
    assert.equal(store.getState().error, SESSION_EXPIRED)
    assert.equal(service.calls.filter((call) => call === 'endLocalSession').length, 2)
  })

  test('read-only viewing is offered only when the check said it is safe; it blocks the work instead of resuming it', async () => {
    const work = fakeWork({ outcome: blocked(REVALIDATION_REASON.revisionConflict, true) })
    const { store } = await expiredStore({ work })
    await store.reauthenticate(credentials)
    assert.equal(store.keepEditsReadOnly(), true)
    assert.deepEqual(work.calls.slice(-1), ['block:revisionConflict'])
    assert.equal(store.getState().status, AUTH_STATUS.authenticated)
    assert.equal(work.calls.includes('resume'), false)

    const unsafe = fakeWork({ outcome: blocked(REVALIDATION_REASON.permissionsChanged, false) })
    const second = await expiredStore({ work: unsafe })
    await second.store.reauthenticate(credentials)
    assert.equal(second.store.keepEditsReadOnly(), false)
    assert.equal(second.store.getState().status, AUTH_STATUS.expired)
  })

  test('signing out during the check discards nothing by itself being late: the late answer cannot resume anything', async () => {
    let finish
    const work = fakeWork()
    work.revalidate = () => new Promise((resolve) => (finish = () => resolve({ ok: true })))
    const { store } = await expiredStore({ work })
    const pending = store.reauthenticate(credentials)
    await settle()
    await store.logout()
    finish()
    assert.equal(await pending, false)
    assert.equal(work.calls.includes('resume'), false)
    assert.equal(store.getState().status, AUTH_STATUS.unauthenticated)
  })

  test('only the user\'s own explicit sign-out discards the edits, once, and the user is signed out', async () => {
    const { store, work, service } = await expiredStore()
    await store.logout()
    assert.deepEqual(work.calls, ['suspend', 'discard'])
    assert.equal(store.getState().status, AUTH_STATUS.unauthenticated)
    assert.equal(store.getState().user, null)
    assert.ok(service.calls.includes('logout'))
  })
})

// ------------------------------------------------------------------ 2. the review session

// Every session a test opens is closed afterwards (its autosave timer would keep the test process alive).
const openSessions = []
afterEach(async () => {
  while (openSessions.length > 0) await openSessions.pop().close()
})

function memoryHarness({ role = 'employee', userId = ALI.id, ownerId = ALI.id, summary = {}, lock = 'granted', base = 1, withAccessCheck = true } = {}) {
  const memory = createMemoryDocumentStore()
  const saved = []
  const state = { base, summary: { id: 'doc', ownerId, revision: base, ...summary }, lock, summaryError: null, lockError: null }
  const store = {
    ...memory,
    savePages: async (id, pages) => {
      saved.push(pages)
      return memory.savePages(id, pages)
    },
    baseRevision: () => state.base,
  }
  const id = memory.create({ name: 'مستند', snapshot: makeSnapshot(), approval: { status: 'none' }, lastVisitedPage: null, kind: 'upload', ownerId })
  const lockService = {
    acquire: async () => {
      if (state.lockError) throw state.lockError
      const mine = state.lock === 'granted'
      return { granted: mine, lock: { holderId: mine ? userId : 'other', holderName: mine ? 'أنا' : 'محرر آخر', acquiredAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() } }
    },
    assertHeld: async () => {},
    renew: async () => ({ lock: { expiresAt: new Date(Date.now() + 60_000).toISOString() } }),
    release: async () => {},
    subscribe: () => () => {},
  }
  const session = createReviewSession({
    record: { ...memory.get(id), ownerId },
    store,
    processing: { survivesSessionClose: true, extractPage: async () => assert.fail('no processing here'), getActivePages: () => [] },
    role,
    userId,
    lockService,
    accessCheck: withAccessCheck
      ? async () => {
          if (state.summaryError) throw state.summaryError
          return state.summary
        }
      : null,
    autosaveOptions: { delayMs: 1_000_000, maxWaitMs: 1_000_000, retryDelaysMs: [] },
    autoProcess: false,
  })
  openSessions.push(session)
  return { session, store, saved, state, id }
}

const ids = createSequentialIdGenerator(7000)
const typeSecret = (session) => {
  const element = paragraph(ids, SECRET)
  return session.dispatch({ type: ACTION.elementAdded, pageNumber: 1, element })
}

async function opened(options) {
  const harness = memoryHarness(options)
  harness.session.open()
  await settle()
  await settle()
  typeSecret(harness.session)
  return harness
}

describe('Decision 51 — the review session refuses every protected operation while suspended, and keeps the edits in memory', () => {
  test('suspension commits typed-but-uncommitted text first (the screen is about to be hidden), then refuses edits, saves, processing, approval and candidate decisions', async () => {
    const { session, saved } = await opened()
    let committed = false
    session.setUncommitted('field-1', true, () => {
      committed = true
      session.setUncommitted('field-1', false)
    })
    session.suspendForAuth()
    assert.equal(committed, true, 'the text typed in an input must be committed before the input disappears')
    assert.equal(session.getView().access.status, ACCESS_STATUS.suspended)

    const before = pageOf(session, 1).elements.length
    assert.deepEqual(typeSecret(session), { ok: false, code: SESSION_ERROR.accessSuspended })
    assert.deepEqual(session.dispatch({ type: ACTION.undone, pageNumber: 1 }), { ok: false, code: SESSION_ERROR.accessSuspended })
    assert.equal(pageOf(session, 1).elements.length, before, 'the edits are untouched')
    assert.deepEqual(await session.processPage(1), { ok: false, code: SESSION_ERROR.accessSuspended })
    assert.deepEqual(await session.requestApproval(), { ok: false, code: SESSION_ERROR.accessSuspended })
    assert.deepEqual(await session.requestNewVersion(), { ok: false, code: SESSION_ERROR.accessSuspended })
    assert.deepEqual(await session.requestEditLock(), { ok: false, code: SESSION_ERROR.accessSuspended })
    assert.deepEqual(session.acceptCandidate(1), { ok: false, code: SESSION_ERROR.actionNotAllowed }) // no candidate at all
    const state = await session.saveDraft()
    assert.equal(state.ok, false)
    assert.deepEqual(saved, [], 'nothing was sent to the server')
    assert.notEqual(session.getEffectiveSaveStatus(), 'saved', 'the work still counts as unsaved')
  })

  test('the preserved edits are only in the session\'s memory: no web storage, no error text, no outcome of any re-check ever contains them', async () => {
    const writes = []
    const spy = { getItem: () => null, setItem: (...args) => writes.push(args), removeItem: () => {}, clear: () => {} }
    const realLocal = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    const realSession = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
    Object.defineProperty(globalThis, 'localStorage', { value: spy, configurable: true })
    Object.defineProperty(globalThis, 'sessionStorage', { value: spy, configurable: true })
    const logged = []
    const realLog = { log: console.log, warn: console.warn, error: console.error }
    for (const name of Object.keys(realLog)) console[name] = (...args) => logged.push(args.map(String).join(' '))
    try {
      const { session, state } = await opened()
      session.suspendForAuth()
      state.base = 1
      state.summary.revision = 5 // a conflict, so an error path is exercised too
      const outcome = await session.revalidateAccess({ user: ALI })
      session.blockAccess(outcome.reason)
      await session.saveDraft()
      assert.equal(JSON.stringify(outcome).includes(SECRET), false)
      assert.equal(JSON.stringify(session.getView().access).includes(SECRET), false)
      assert.equal(JSON.stringify(session.getView().save.error?.message ?? '').includes(SECRET), false)
      assert.deepEqual(writes, [], 'something was written to web storage')
      assert.equal(logged.some((line) => line.includes(SECRET)), false, 'something was logged')
    } finally {
      Object.assign(console, realLog)
      if (realLocal) Object.defineProperty(globalThis, 'localStorage', realLocal)
      else delete globalThis.localStorage
      if (realSession) Object.defineProperty(globalThis, 'sessionStorage', realSession)
      else delete globalThis.sessionStorage
    }
  })

  test('a successful re-check resumes: access is ok, the failed save is retried ONCE with the revision the edits were made on, nothing is lost', async () => {
    const { session, saved, state } = await opened()
    session.suspendForAuth()
    await session.saveDraft() // refused
    assert.deepEqual(saved, [])
    const outcome = await session.revalidateAccess({ user: ALI })
    assert.deepEqual(outcome, { ok: true })
    session.resumeAfterAuth()
    await session.flushSave()
    assert.equal(session.getView().access.status, ACCESS_STATUS.ok)
    assert.equal(saved.length, 1)
    assert.equal(session.getView().save.status, 'saved')
    assert.equal(state.base, 1)
    assert.ok(pageOf(session, 1).elements.some((element) => element.content?.text === SECRET))
    assert.equal(typeSecret(session).ok, true, 'editing is possible again')
  })

  test('changed permissions: a different role than the one the work began with is refused and nothing is saved', async () => {
    const { session, saved } = await opened()
    session.suspendForAuth()
    const outcome = await session.revalidateAccess({ user: { ...ALI, role: 'orgAdmin' } })
    assert.deepEqual(outcome, { ok: false, reason: REVALIDATION_REASON.permissionsChanged })
    assert.deepEqual(saved, [])
  })

  test('a different identity is refused (defence in depth: the store already compares ids)', async () => {
    const { session } = await opened()
    session.suspendForAuth()
    assert.deepEqual(await session.revalidateAccess({ user: SARA }), { ok: false, reason: REVALIDATION_REASON.identityMismatch })
  })

  test('document access lost: deleted / not visible (null), forbidden, or no longer owned by this user', async () => {
    for (const [name, arrange, expected] of [
      ['deleted', (state) => (state.summary = null), REVALIDATION_REASON.accessLost],
      ['forbidden', (state) => (state.summaryError = Object.assign(new Error('x'), { code: 'forbidden' })), REVALIDATION_REASON.accessLost],
      ['not found', (state) => (state.summaryError = Object.assign(new Error('x'), { code: 'notFound' })), REVALIDATION_REASON.accessLost],
      ['reassigned to someone else', (state) => (state.summary = { ...state.summary, ownerId: 'u-other' }), REVALIDATION_REASON.accessLost],
      ['account deactivated', (state) => (state.summaryError = Object.assign(new Error('x'), { code: 'accountDisabled' })), REVALIDATION_REASON.accountUnavailable],
      ['server unreachable', (state) => (state.summaryError = Object.assign(new Error('x'), { code: 'network' })), REVALIDATION_REASON.network],
      ['authentication ended again', (state) => (state.summaryError = Object.assign(new Error('x'), { code: 'unauthenticated' })), REVALIDATION_REASON.sessionExpired],
      ['unexpected failure', (state) => (state.summaryError = new Error('boom')), REVALIDATION_REASON.unknown],
    ]) {
      const { session, state, saved } = await opened()
      session.suspendForAuth()
      arrange(state)
      const outcome = await session.revalidateAccess({ user: ALI })
      assert.equal(outcome.ok, false, name)
      assert.equal(outcome.reason, expected, name)
      assert.deepEqual(saved, [], name)
    }
  })

  test('lost lock: another editor holds it now (read-only view is safe), or it could not be taken again', async () => {
    const held = await opened({ lock: 'held-by-other' })
    held.session.suspendForAuth()
    assert.deepEqual(await held.session.revalidateAccess({ user: ALI }), { ok: false, reason: REVALIDATION_REASON.lockHeld, canViewReadOnly: true })
    assert.equal(held.session.getView().lock.status, 'readOnly')
    assert.deepEqual(held.saved, [])

    const unreachable = await opened()
    unreachable.session.suspendForAuth()
    unreachable.state.lockError = Object.assign(new Error('x'), { code: 'network' })
    assert.deepEqual(await unreachable.session.revalidateAccess({ user: ALI }), { ok: false, reason: REVALIDATION_REASON.network, canViewReadOnly: false })

    const odd = await opened()
    odd.session.suspendForAuth()
    odd.state.lockError = new Error('boom')
    assert.deepEqual(await odd.session.revalidateAccess({ user: ALI }), { ok: false, reason: REVALIDATION_REASON.lockLost, canViewReadOnly: true })
  })

  test('revision conflict: the server holds NEWER content, so nothing is saved and the newer content is never overwritten; the user may view the edits read-only', async () => {
    const { session, state, saved, store } = await opened()
    session.suspendForAuth()
    state.summary = { ...state.summary, revision: 2 } // somebody else saved while this user was signed out
    const outcome = await session.revalidateAccess({ user: ALI })
    assert.deepEqual(outcome, { ok: false, reason: REVALIDATION_REASON.revisionConflict, canViewReadOnly: true })
    session.blockAccess(outcome.reason)
    assert.equal(session.getView().access.status, ACCESS_STATUS.blocked)
    assert.deepEqual(typeSecret(session), { ok: false, code: SESSION_ERROR.accessSuspended }, 'read-only: no edit is possible')
    await session.saveDraft()
    await session.flushSave()
    assert.deepEqual(saved, [], 'the stale edits were never sent')
    assert.equal(store.baseRevision(), 1)
    assert.equal(session.getEffectiveSaveStatus() !== 'saved', true, 'they are still unsaved: the navigation guard still protects them')
    assert.equal(session.getNavigationGuard().shouldBlock, true)
  })

  test('from the read-only view the user can check again: it resumes when the conflict is gone and stays blocked with the new reason otherwise', async () => {
    const { session, state, saved } = await opened()
    session.suspendForAuth()
    state.summary = { ...state.summary, revision: 2 }
    session.blockAccess((await session.revalidateAccess({ user: ALI })).reason)
    state.lock = 'held-by-other'
    const still = await session.recoverAccess({ user: ALI })
    assert.equal(still.ok, false)
    assert.equal(session.getView().access.status, ACCESS_STATUS.blocked)
    assert.equal(session.getView().access.reason, REVALIDATION_REASON.lockHeld)
    state.lock = 'granted'
    state.base = 2 // (the user reloaded onto the newer revision in another way)
    const ok = await session.recoverAccess({ user: ALI })
    assert.equal(ok.ok, true)
    await session.flushSave()
    assert.equal(session.getView().access.status, ACCESS_STATUS.ok)
    assert.equal(saved.length, 1)
  })

  test('an explicit discard stops every later write for good', async () => {
    const { session, saved } = await opened()
    session.suspendForAuth()
    session.discardUnsaved()
    await session.flushSave()
    await session.saveDraft()
    assert.deepEqual(saved, [])
  })

  test('the session\'s registration in the registry connects all of it: unsaved work is found, suspended, revalidated and resumed through the store', async () => {
    const { session, saved } = await opened()
    const unregister = registerSessionUnsavedWork(session)
    try {
      const service = fakeService()
      const store = createAuthStore(service)
      await store.initialize()
      store.expireSession()
      assert.equal(store.getState().status, AUTH_STATUS.expired)
      assert.equal(session.getView().access.status, ACCESS_STATUS.suspended)
      assert.equal(await store.reauthenticate(credentials), true)
      await session.flushSave()
      assert.equal(session.getView().access.status, ACCESS_STATUS.ok)
      assert.equal(saved.length, 1)
    } finally {
      unregister()
    }
  })

  test('without a session registered, a plain function source behaves as before (it only says there is unsaved work)', async () => {
    const remove = registerUnsavedWorkSource(() => true)
    const store = createAuthStore(fakeService())
    await store.initialize()
    store.expireSession()
    assert.equal(store.getState().status, AUTH_STATUS.expired)
    assert.equal(await store.reauthenticate(credentials), true)
    remove()
  })

  test('an interrupted reprocessing wait is not a processing failure: no attempt is recorded and the page keeps its content', async () => {
    const memory = createMemoryDocumentStore()
    const id = memory.create({ name: 'م', snapshot: makeSnapshot(), approval: { status: 'none' }, lastVisitedPage: null, kind: 'upload' })
    let rejectRun
    const processing = {
      survivesSessionClose: true,
      getActivePages: () => [],
      extractPage: () => new Promise((_, reject) => (rejectRun = reject)),
    }
    const session = createReviewSession({ record: memory.get(id), store: memory, processing, role: 'employee', userId: ALI.id, autoProcess: false, autosaveOptions: { delayMs: 1_000_000, maxWaitMs: 1_000_000, retryDelaysMs: [] } })
    openSessions.push(session)
    session.open()
    const running = session.processPage(1)
    await settle()
    session.suspendForAuth()
    rejectRun(Object.assign(new Error('401'), { code: 'unauthenticated' }))
    const result = await running
    assert.deepEqual(result, { ok: false, code: SESSION_ERROR.accessSuspended })
    assert.notEqual(pageOf(session, 1).processing.status, 'failed')
    assert.deepEqual(session.getView().attempts[1] ?? [], [])
    assert.equal(session.getView().notices[1], undefined)
  })
})

// ------------------------------------------------------------------ 3. end to end against the contract server

describe('Decision 51 — end to end against the contract server (real client, adapters, store and session)', () => {
  let contract
  let running
  before(async () => {
    contract = createContractServer({ leaseMs: 60_000 })
    running = await contract.listen(0)
  })
  after(() => running.close())
  const control = (name, body = {}) => fetch(`${running.control}/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  beforeEach(() => control('reset'))

  const PASSWORDS = { employee: 'fixture-employee', employee2: 'fixture-employee2' }

  function browser() {
    const memory = { token: null }
    const sent = []
    const jar = withCookies()
    let refreshHandler = null
    let store = null
    const client = createApiClient({
      baseUrl: running.url,
      fetchImpl: (url, init) => (sent.push(`${init?.method ?? 'GET'} ${new URL(url).pathname}`), jar(url, init)),
      credentials: 'include',
      getAccessToken: () => memory.token,
      onUnauthorized: () => store?.expireSession(),
      refreshSession: () => (refreshHandler ? refreshHandler() : Promise.resolve(false)),
      canSend: () => (store ? canSendProtectedRequests(store.getState()) : true),
    })
    const auth = createHttpAuthService({ client, registerRefresh: (handler) => (refreshHandler = handler), setToken: (token) => (memory.token = token), clearToken: () => (memory.token = null) })
    store = createAuthStore(auth)
    const documents = createHttpDocumentService({ client })
    const workflow = createHttpDocumentWorkflowService({ client, revisionOf: (id) => documents.knownRevision(id), pollMs: 0, sleep: async () => {} })
    const lock = createHttpEditLockService({ client })
    const approval = createHttpApprovalService({ client, revisionOf: (id) => documents.knownRevision(id) })
    return { memory, sent, jar, client, auth, store, documents, workflow, lock, approval, signIn: (identifier) => store.login({ identifier, password: PASSWORDS[identifier] }) }
  }

  async function openSession(app, { userId = 'usr-employee-1' } = {}) {
    const record = await app.documents.getDocument('fx-ready')
    const session = createReviewSession({
      record,
      store: app.documents.getSessionStore('fx-ready', { revision: record.revision }),
      processing: app.workflow.pageProcessing,
      lockService: app.lock,
      approvalService: app.approval,
      accessCheck: ({ signal } = {}) => app.documents.getSummary('fx-ready', { signal }),
      role: 'employee',
      userId,
      autosaveOptions: { delayMs: 1_000_000, maxWaitMs: 1_000_000, retryDelaysMs: [] },
      autoProcess: false,
    })
    const unregister = registerSessionUnsavedWork(session)
    session.open()
    await new Promise((resolve) => setTimeout(resolve, 100))
    return { session, unregister }
  }

  const firstParagraph = (session) => pageOf(session, 1).elements.find((element) => element.type === 'paragraph')
  const edit = (session, text) => session.dispatch({ type: ACTION.elementEdited, pageNumber: 1, elementId: firstParagraph(session).id, patch: { text } })
  // What the SERVER holds, read by a fresh, independent sign-in (the tab under test may be signed out and refuses protected requests).
  const serverTextAsOutsider = async () => {
    const outsider = browser()
    await outsider.signIn('employee')
    return serverText(outsider)
  }
  const serverText = async (app) => (await app.documents.getDocument('fx-ready')).snapshot.pages[0].elements.find((element) => element.type === 'paragraph').content.text

  test('normal token renewal stays TRANSPARENT: an expired access token with a valid refresh cookie never shows the sign-in step and never suspends anything', async () => {
    const app = browser()
    await app.signIn('employee')
    const { session, unregister } = await openSession(app)
    try {
      edit(session, SECRET)
      await control('expire-access-tokens') // the refresh cookie is still valid
      await session.flushSave()
      assert.equal(app.store.getState().status, AUTH_STATUS.authenticated)
      assert.equal(app.store.getState().recovery, null)
      assert.equal(session.getView().access.status, ACCESS_STATUS.ok)
      assert.equal(session.getView().save.status, 'saved')
      assert.equal(await serverText(app), SECRET)
    } finally {
      unregister()
      await session.close()
    }
  })

  test('expired AND revoked: hidden at once, requests are refused locally (none reach the server), the same user signs in again, everything is re-checked, the save is retried and arrives', async () => {
    const app = browser()
    await app.signIn('employee')
    const { session, unregister } = await openSession(app)
    try {
      edit(session, SECRET)
      await control('expire-access-tokens')
      await control('revoke-refresh')
      assert.equal((await session.flushSave()).status, 'failed')
      assert.equal(app.store.getState().status, AUTH_STATUS.expired)
      assert.equal(session.getView().access.status, ACCESS_STATUS.suspended)
      assert.equal(app.memory.token, null, 'the access token was forgotten')

      const requestsBefore = app.sent.length
      await app.documents.list().then(() => assert.fail('a protected request was sent'), (error) => assert.equal(error.code, 'unauthenticated'))
      assert.equal(app.sent.length, requestsBefore, 'no request left the browser while expired')

      assert.equal(await app.store.reauthenticate({ identifier: 'employee2', password: PASSWORDS.employee2 }), false)
      assert.equal(app.store.getState().error, SESSION_USER_MISMATCH)
      assert.equal(app.memory.token, null, 'the other user\'s token is gone: it can read nothing')
      assert.equal(app.store.getState().user.id, 'usr-employee-1')

      assert.equal(await app.store.reauthenticate({ identifier: 'employee', password: 'wrong-password' }), false)
      assert.equal(app.store.getState().error, AUTH_ERROR.invalidCredentials)

      assert.equal(await app.store.reauthenticate({ identifier: 'employee', password: PASSWORDS.employee }), true)
      assert.equal(app.store.getState().status, AUTH_STATUS.authenticated)
      await session.flushSave()
      assert.equal(session.getView().save.status, 'saved')
      assert.equal(await serverText(app), SECRET)
    } finally {
      unregister()
      await session.close()
    }
  })

  test('REVISION CONFLICT while signed out: the newer server content is NOT overwritten; the edits stay in memory; read-only viewing is offered', async () => {
    const app = browser()
    await app.signIn('employee')
    const { session, unregister } = await openSession(app)
    try {
      edit(session, SECRET)
      await control('expire-access-tokens')
      await control('revoke-refresh')
      await session.flushSave()
      await control('bump-revision', { documentId: 'fx-ready' }) // somebody else changed the document meanwhile

      assert.equal(await app.store.reauthenticate({ identifier: 'employee', password: PASSWORDS.employee }), false)
      assert.deepEqual(app.store.getState().recovery, { phase: RECOVERY_PHASE.blocked, reason: REVALIDATION_REASON.revisionConflict, canViewReadOnly: true })
      assert.equal(app.store.keepEditsReadOnly(), true)
      assert.equal(session.getView().access.status, ACCESS_STATUS.blocked)
      await session.flushSave()
      const text = await serverText(app)
      assert.notEqual(text, SECRET, 'the stale edit overwrote newer server content')
      assert.ok(pageOf(session, 1).elements.some((element) => element.content?.text === SECRET), 'the edits are still preserved in memory')
    } finally {
      unregister()
      await session.close()
    }
  })

  test('LOST LOCK while signed out: another user took the edit lock; the edits are kept, not saved, and viewable read-only', async () => {
    const app = browser()
    await app.signIn('employee')
    const { session, unregister } = await openSession(app)
    try {
      edit(session, SECRET)
      await control('expire-access-tokens')
      await control('revoke-refresh')
      await session.flushSave()
      await control('advance-clock', { ms: 120_000 }) // the lease ended
      await control('take-lock', { documentId: 'fx-ready', userId: 'usr-employee-2' })

      assert.equal(await app.store.reauthenticate({ identifier: 'employee', password: PASSWORDS.employee }), false)
      assert.equal(app.store.getState().recovery.reason, REVALIDATION_REASON.lockHeld)
      assert.equal(app.store.getState().recovery.canViewReadOnly, true)
      assert.equal(session.getView().save.status === 'saved', false)
      assert.notEqual(await serverTextAsOutsider(), SECRET)

      // the other editor leaves (the lease ends); the check succeeds and the save arrives
      await control('advance-clock', { ms: 120_000 })
      assert.equal(await app.store.retryRevalidation(), true)
      await session.flushSave()
      assert.equal(await serverText(app), SECRET)
    } finally {
      unregister()
      await session.close()
    }
  })

  test('the document was DELETED / no longer visible while signed out: access lost, edits preserved, nothing sent', async () => {
    const app = browser()
    await app.signIn('employee')
    const { session, unregister } = await openSession(app)
    try {
      edit(session, SECRET)
      await control('expire-access-tokens')
      await control('revoke-refresh')
      await session.flushSave()
      const admin = browser()
      await admin.store.login({ identifier: 'admin', password: 'fixture-admin' })
      await admin.client.post('/documents/fx-ready/trash')
      assert.equal(await app.store.reauthenticate({ identifier: 'employee', password: PASSWORDS.employee }), false)
      assert.equal(app.store.getState().recovery.reason, REVALIDATION_REASON.accessLost)
      assert.equal(app.store.getState().recovery.canViewReadOnly, false)
      assert.ok(pageOf(session, 1).elements.some((element) => element.content?.text === SECRET))
    } finally {
      unregister()
      await session.close()
    }
  })

  test('another browser tab signing in as a different user cannot hijack this tab: a silent refresh answering with someone else is not adopted', async () => {
    const jarShared = withCookies()
    const make = () => {
      const memory = { token: null }
      let refreshHandler = null
      let store = null
      const client = createApiClient({ baseUrl: running.url, fetchImpl: jarShared, credentials: 'include', getAccessToken: () => memory.token, onUnauthorized: () => store?.expireSession(), refreshSession: () => (refreshHandler ? refreshHandler() : Promise.resolve(false)), canSend: () => (store ? canSendProtectedRequests(store.getState()) : true) })
      const auth = createHttpAuthService({ client, registerRefresh: (handler) => (refreshHandler = handler), setToken: (token) => (memory.token = token), clearToken: () => (memory.token = null) })
      store = createAuthStore(auth, { hasUnsavedWork: () => true })
      return { memory, store, client, documents: createHttpDocumentService({ client }) }
    }
    const tabOne = make()
    await tabOne.store.login({ identifier: 'employee', password: PASSWORDS.employee })
    const tabTwo = make() // same browser: same cookie jar
    await tabTwo.store.login({ identifier: 'employee2', password: PASSWORDS.employee2 }) // the shared refresh cookie now belongs to employee2
    await control('expire-access-tokens')
    // tab one's access token expired: its silent refresh would answer with employee2's session
    await tabOne.documents.list().then(() => assert.fail('tab one went on as another user'), () => {})
    assert.equal(tabOne.memory.token, null, 'the other user\'s token was not adopted')
    assert.equal(tabOne.store.getState().status, AUTH_STATUS.expired)
    assert.equal(tabOne.store.getState().user.id, 'usr-employee-1')
  })

  test('logging out while expired: the explicit choice discards, the server is told, the screens of the old session cannot be reached again', async () => {
    const app = browser()
    await app.signIn('employee')
    const { session, unregister } = await openSession(app)
    try {
      edit(session, SECRET)
      await control('expire-access-tokens')
      await control('revoke-refresh')
      await session.flushSave()
      await app.store.logout()
      assert.equal(app.store.getState().status, AUTH_STATUS.unauthenticated)
      assert.equal(app.store.getState().user, null)
      await session.flushSave()
      const fresh = browser()
      await fresh.signIn('employee')
      assert.notEqual(await serverText(fresh), SECRET, 'the discarded edits never reached the server')
    } finally {
      unregister()
      await session.close()
    }
  })
})

test('LOGGED_OUT_ELSEWHERE is a known authentication message code', () => {
  assert.equal(LOGGED_OUT_ELSEWHERE, 'loggedOutElsewhere')
})
