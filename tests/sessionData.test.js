// Decision 51 follow-up (manual UAT finding): in Mock mode, edits that had ALREADY been autosaved were lost when the session expired and the same user
// signed in again, because every end of a session wiped the in-memory "server". The fix (state/auth/sessionData.js):
//
//   - an EXPIRY keeps the local data (Mock only) for the same user's next sign-in;
//   - an explicit sign-out and a logout signalled by another tab still wipe, after the screens of the ended session unmounted;
//   - a DIFFERENT user's sign-in wipes synchronously, before any listener (so before any render) can see that user;
//   - Decision 51 (unsaved edits) is untouched; HTTP mode (keepOnExpiry false) wipes on expiry exactly as before.
//
// Four kinds of tests: (1) UNIT: the rule itself; (2) INTEGRATION: the real auth store, mock auth service, in-memory document store and review session;
// (3) GUARD: the wiring cannot silently go back to "wipe on every end of a session"; (4) the real-browser version is in
// scripts/browser-checks/decision51-mock.check.mjs.
//
// IMPORTANT: this is the development simulation. A real server keeps saved data by itself; nothing here was run against the real Backend.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, test } from 'node:test'
import { createMockAuthService } from '../src/dev/mockAuthService.js'
import { createMockDocumentService } from '../src/dev/mockDocumentService.js'
import { getMockContext } from '../src/dev/mockContext.js'
import { createMockProcessingService } from '../src/services/mockProcessingService.js'
import { AUTH_STATUS, createAuthStore, LOGGED_OUT_ELSEWHERE, SESSION_EXPIRED } from '../src/state/auth/authStore.js'
import { createSessionDataGuard } from '../src/state/auth/sessionData.js'
import { registerSessionUnsavedWork } from '../src/state/auth/unsavedWork.js'
import { ACTION } from '../src/state/documentSession/documentReducer.js'
import { createReviewSession } from '../src/state/documentSession/reviewSession.js'
import { settle } from './sessionHelpers.js'

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8').replaceAll(String.fromCharCode(13, 10), String.fromCharCode(10))
const EMPLOYEE = { id: 'u-employee', displayName: 'موظف', role: 'employee' }
const ADMIN = { id: 'u-admin', displayName: 'مدير', role: 'orgAdmin' }
const DEMO = 'demo-review-8-pages'
const EDIT = 'تعديل المستخدم المحفوظ'

// ====================================================================================================================================
// (1) UNIT: the rule
// ====================================================================================================================================
describe('the session-data rule (unit)', () => {
  // The states a session goes through, as the auth store publishes them.
  const signedIn = (user) => ({ status: 'authenticated', user, error: null })
  const signedOut = (error) => ({ status: 'unauthenticated', user: null, error })
  function harness({ keepOnExpiry = true } = {}) {
    const wipes = []
    const guard = createSessionDataGuard({ clear: () => wipes.push('wipe'), keepOnExpiry })
    let current = { status: 'initializing', user: null, error: null }
    const move = (next) => {
      const previous = current
      current = next
      guard.onStateChange(next, previous)
    }
    return { guard, wipes, move }
  }

  test('an EXPIRY keeps the data: nothing is wiped when the session ends, after the screens unmounted, or when the SAME user signs in again', () => {
    const { guard, wipes, move } = harness()
    move(signedIn(EMPLOYEE))
    move(signedOut(SESSION_EXPIRED))
    guard.afterRender()
    assert.deepEqual(wipes, [])
    move({ ...signedOut(null), isSubmitting: true }) // the sign-in is under way: not a session end, not a user
    move(signedOut('invalidCredentials')) // a wrong password
    guard.afterRender()
    move(signedIn(EMPLOYEE))
    guard.afterRender()
    assert.deepEqual(wipes, [])
  })

  test('a DIFFERENT user after an expiry: the data is wiped synchronously, in the step that publishes that user (before any listener or render)', () => {
    const { guard, wipes, move } = harness()
    move(signedIn(EMPLOYEE))
    move(signedOut(SESSION_EXPIRED))
    guard.afterRender()
    assert.equal(wipes.length, 0)
    move(signedIn(ADMIN)) // no afterRender needed: the wipe is already done
    assert.equal(wipes.length, 1)
    guard.afterRender()
    assert.equal(wipes.length, 1, 'not wiped twice')
    // and the Admin's own data is not wiped when the Admin signs in again after an expiry
    move(signedOut(SESSION_EXPIRED))
    move(signedIn(ADMIN))
    assert.equal(wipes.length, 1)
  })

  test('an EXPLICIT sign-out wipes, but only AFTER the screens of that session unmounted (they store their pending edits while unmounting)', () => {
    const { guard, wipes, move } = harness()
    move(signedIn(EMPLOYEE))
    move(signedOut(null))
    assert.equal(wipes.length, 0, 'not yet: the old screens are still mounted')
    guard.afterRender()
    assert.equal(wipes.length, 1)
    guard.afterRender()
    assert.equal(wipes.length, 1)
    // the same user signing in again after an explicit sign-out finds nothing of the earlier session
    move(signedIn(EMPLOYEE))
    assert.equal(wipes.length, 1)
  })

  test('a logout signalled by ANOTHER TAB wipes like an explicit sign-out', () => {
    const { guard, wipes, move } = harness()
    move(signedIn(EMPLOYEE))
    move(signedOut(LOGGED_OUT_ELSEWHERE))
    guard.afterRender()
    assert.equal(wipes.length, 1)
  })

  test('a new user who signs in before the pending wipe ran still gets a wiped store first', () => {
    const { wipes, move } = harness()
    move(signedIn(EMPLOYEE))
    move(signedOut(null))
    move(signedIn(EMPLOYEE)) // same user, but an explicit sign-out happened: the wipe is still owed
    assert.equal(wipes.length, 1)
  })

  test('HTTP mode (keepOnExpiry false) wipes on an expiry exactly as before', () => {
    const { guard, wipes, move } = harness({ keepOnExpiry: false })
    move(signedIn(EMPLOYEE))
    move(signedOut(SESSION_EXPIRED))
    guard.afterRender()
    assert.equal(wipes.length, 1)
  })

  test('restoring a session at start-up is not a change of user, and a failed start-up check wipes nothing', () => {
    const { guard, wipes, move } = harness()
    move({ status: 'failed', user: null, error: null })
    move(signedIn(EMPLOYEE))
    guard.afterRender()
    assert.deepEqual(wipes, [])
  })

  test('the callback can be replaced (the application keeps its latest one) and defaults to doing nothing', () => {
    const calls = []
    const guard = createSessionDataGuard()
    guard.onStateChange(signedOut(null), signedIn(EMPLOYEE))
    guard.afterRender() // no callback yet: nothing happens, nothing throws
    guard.setClear(() => calls.push('app'))
    guard.onStateChange(signedOut(null), signedIn(EMPLOYEE))
    guard.afterRender()
    assert.deepEqual(calls, ['app'])
  })
})

// ====================================================================================================================================
// (2) INTEGRATION: real auth store + mock auth + in-memory documents + review session
// ====================================================================================================================================
describe('the session-data rule with the real auth store, mock services and a review session (integration)', () => {
  const context = getMockContext()
  let unregister = []

  beforeEach(() => {
    context.documents.reset()
  })
  afterEach(() => {
    for (const off of unregister) off()
    unregister = []
    context.documents.reset()
  })

  // One "tab": its own mock session marker, the shared in-memory documents, the guard wired as the application wires it.
  function tab({ keepOnExpiry = true, channel } = {}) {
    const marker = new Map()
    const storage = { getItem: (key) => marker.get(key) ?? null, setItem: (key, value) => marker.set(key, value), removeItem: (key) => marker.delete(key) }
    const guard = createSessionDataGuard({ clear: () => context.documents.reset(), keepOnExpiry })
    const auth = createAuthStore(createMockAuthService({ storage, latencyMs: 0 }), { channel, onStateChange: guard.onStateChange })
    // The stand-in for React: it renders AFTER the store notified, then runs the effects (afterRender). `seen` records what the store held at the moment
    // each state was first visible to a listener, which is when a screen could first have read it.
    const seen = []
    auth.subscribe(() => {
      const state = auth.getState()
      seen.push({ status: state.status, user: state.user?.id ?? null, documents: context.documents.list().length })
      guard.afterRender()
    })
    return { auth, seen, documents: () => createMockDocumentService({ context }), signIn: (identifier, password) => auth.login({ identifier, password }) }
  }
  const signInEmployee = (t) => t.signIn('employee', 'employee-dev')
  const signInAdmin = (t) => t.signIn('admin', 'admin-dev')

  // Opens the demo document as the signed-in employee, lets the (mock) extraction produce text, and edits the first paragraph.
  async function editedSession(t, { autosave }) {
    const service = t.documents()
    const record = service.peekDocument(DEMO)
    const user = t.auth.getState().user
    const session = createReviewSession({
      record,
      store: service.getSessionStore ? service.getSessionStore(record.id, { revision: record.revision }) : context.documents,
      processing: createMockProcessingService({ delayMs: 0 }),
      role: user.role,
      userId: user.id,
      autoProcess: false,
      autosaveOptions: autosave ? { delayMs: 5, maxWaitMs: 50, retryDelaysMs: [] } : { delayMs: 1_000_000, maxWaitMs: 1_000_000, retryDelaysMs: [] },
    })
    session.open()
    unregister.push(registerSessionUnsavedWork(session), () => session.close())
    await session.processPage(1)
    await settle()
    const page = session.getView().editor.document.pages.find((candidate) => candidate.elements.some((element) => element.type === 'paragraph'))
    const element = page.elements.find((candidate) => candidate.type === 'paragraph')
    session.dispatch({ type: ACTION.elementEdited, pageNumber: page.pageNumber, elementId: element.id, patch: { text: EDIT } })
    return { session, pageNumber: page.pageNumber, elementId: element.id }
  }
  const storedText = (t, { pageNumber, elementId }) =>
    t.documents().peekDocument(DEMO).snapshot.pages.find((page) => page.pageNumber === pageNumber).elements.find((element) => element.id === elementId)?.content.text ?? null
  const waitSaved = async (session) => {
    for (let wait = 0; wait < 100 && session.getEffectiveSaveStatus() !== 'saved'; wait += 1) await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(session.getEffectiveSaveStatus(), 'saved')
  }

  test('SAVED edit + expiry + the SAME user signs in again: the saved edit is still there (the reported bug)', async () => {
    const t = tab()
    await signInEmployee(t)
    const target = await editedSession(t, { autosave: true })
    await waitSaved(target.session)
    assert.equal(storedText(t, target), EDIT, 'autosave stored it')

    t.auth.expireSession()
    assert.equal(t.auth.getState().status, AUTH_STATUS.unauthenticated, 'nothing was unsaved, so the session simply ended')
    assert.equal(t.auth.getState().error, SESSION_EXPIRED)
    await signInEmployee(t)
    assert.equal(t.auth.getState().status, AUTH_STATUS.authenticated)
    assert.equal(storedText(t, target), EDIT, 'the saved edit survived the expiry')
  })

  test('UNSAVED edit + expiry + the same user: Decision 51 still preserves it (hidden, memory only, same user) and the store is untouched', async () => {
    const t = tab()
    await signInEmployee(t)
    context.documents.setSimulatedFailure(true) // every save fails: the edit stays unsaved
    const target = await editedSession(t, { autosave: false })
    t.auth.expireSession()
    assert.equal(t.auth.getState().status, AUTH_STATUS.expired)
    assert.equal(t.auth.getState().recovery.phase, 'reauth')

    assert.equal(await t.auth.login({ identifier: 'admin', password: 'admin-dev' }), false, 'another user cannot recover the edits')
    assert.equal(t.auth.getState().status, AUTH_STATUS.expired)

    context.documents.setSimulatedFailure(false)
    assert.equal(await signInEmployee(t), true)
    assert.equal(t.auth.getState().status, AUTH_STATUS.authenticated)
    assert.equal(target.session.getView().access.status, 'ok')
    assert.equal((await target.session.flushSave()).status, 'saved')
    assert.equal(storedText(t, target), EDIT, 'the preserved edit was saved after re-authentication')
  })

  test('DIFFERENT user after an expiry: the previous user\'s data is already gone when the new user is first visible, and the new user sees the pristine document', async () => {
    const t = tab()
    await signInEmployee(t)
    const target = await editedSession(t, { autosave: true })
    await waitSaved(target.session)
    t.auth.expireSession()
    assert.ok(context.documents.list().length > 0, 'kept across the expiry')

    await signInAdmin(t)
    const firstAdminState = t.seen.find((entry) => entry.user === ADMIN_ID(t))
    assert.ok(firstAdminState, 'the Admin became visible')
    assert.equal(firstAdminState.documents, 0, 'the store was already wiped at the moment the Admin was first visible to any listener')
    assert.notEqual(storedText(t, target), EDIT, 'the Admin sees the document as seeded, not the employee\'s edit')
  })
  const ADMIN_ID = (t) => t.seen.map((entry) => entry.user).find((id) => id && id !== t.seen.find((e) => e.user)?.user)

  test('EXPLICIT sign-out wipes, and the same user signing in again does not get the earlier edit back', async () => {
    const t = tab()
    await signInEmployee(t)
    const target = await editedSession(t, { autosave: true })
    await waitSaved(target.session)
    await t.auth.logout()
    assert.equal(context.documents.list().length, 0, 'wiped after the sign-out')
    await signInEmployee(t)
    assert.notEqual(storedText(t, target), EDIT)
  })

  test('a logout signalled by ANOTHER TAB wipes (saved data), and keeps the unsaved edits behind the Decision 51 gate (nothing wiped)', async () => {
    let signal = () => {}
    const channel = { isSupported: true, announceLogout() {}, subscribe: (handler) => ((signal = handler), () => {}) }
    const saved = tab({ channel })
    saved.auth.connect()
    await signInEmployee(saved)
    const target = await editedSession(saved, { autosave: true })
    await waitSaved(target.session)
    signal() // another tab signed out
    assert.equal(saved.auth.getState().status, AUTH_STATUS.unauthenticated)
    assert.equal(saved.auth.getState().error, LOGGED_OUT_ELSEWHERE)
    assert.equal(context.documents.list().length, 0, 'wiped like an explicit sign-out')
    await signInEmployee(saved)
    assert.notEqual(storedText(saved, target), EDIT)

    for (const off of unregister) off()
    unregister = []
    context.documents.reset()
    const unsaved = tab({ channel })
    unsaved.auth.connect()
    await signInEmployee(unsaved)
    context.documents.setSimulatedFailure(true)
    const pending = await editedSession(unsaved, { autosave: false })
    signal()
    assert.equal(unsaved.auth.getState().status, AUTH_STATUS.expired, 'Decision 51: the gate, not a sign-out')
    assert.equal(pending.session.getView().hasEdits, true)
    assert.ok(context.documents.list().length > 0, 'nothing was wiped')
    context.documents.setSimulatedFailure(false)
  })

  test('HTTP wiring (keepOnExpiry false): an expiry wipes exactly as it always did', async () => {
    const t = tab({ keepOnExpiry: false })
    await signInEmployee(t)
    const target = await editedSession(t, { autosave: true })
    await waitSaved(target.session)
    t.auth.expireSession()
    assert.equal(context.documents.list().length, 0)
  })

  test('the data is never written to web storage by any of this (only the dev session marker exists, in the injected storage)', async () => {
    const writes = []
    const spy = { getItem: () => null, setItem: (...args) => writes.push(args), removeItem: () => {}, clear: () => {} }
    const realLocal = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    const realSession = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
    Object.defineProperty(globalThis, 'localStorage', { value: spy, configurable: true })
    Object.defineProperty(globalThis, 'sessionStorage', { value: spy, configurable: true })
    try {
      const t = tab()
      await signInEmployee(t)
      const target = await editedSession(t, { autosave: true })
      await waitSaved(target.session)
      t.auth.expireSession()
      await signInEmployee(t)
      assert.equal(JSON.stringify(writes).includes(EDIT), false)
    } finally {
      for (const [name, descriptor] of [['localStorage', realLocal], ['sessionStorage', realSession]]) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor)
        else delete globalThis[name]
      }
    }
  })
})

// ====================================================================================================================================
// (3) GUARD: the wiring cannot silently go back to "wipe on every end of a session"
// ====================================================================================================================================
describe('guard: the application wiring keeps the rule (source checks)', () => {
  const code = (relative) => read(relative).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/.*$/gm, '')

  test('AuthProvider no longer wipes whenever the user becomes null: it uses the guard (synchronous change hook + after-render wipe)', () => {
    const provider = code('../src/contexts/AuthProvider.jsx')
    assert.doesNotMatch(provider, /shouldClearSessionData/)
    assert.doesNotMatch(provider, /previousUser/)
    assert.match(provider, /createSessionDataGuard\(\{ keepOnExpiry: keepDataOnExpiry \}\)/)
    assert.match(provider, /onStateChange: guard\.onStateChange/)
    assert.match(provider, /guard\.afterRender\(\)/)
    assert.match(provider, /guard\.setClear\(onSessionEnded\)/)
  })

  test('the application keeps data across an expiry ONLY for the simulation: the flag is the document service\'s own isMock, never a constant', () => {
    const bootstrap = code('../src/bootstrap.jsx')
    assert.match(bootstrap, /keepDataOnExpiry=\{documentService\.isMock\}/)
    assert.doesNotMatch(bootstrap, /keepDataOnExpiry=\{true\}|keepDataOnExpiry(?!=)/)
    assert.match(bootstrap, /onSessionEnded=\{endSessionData\}/)
  })

  test('the auth store tells the guard BEFORE it tells any listener (so a different user is never visible while the previous data is held)', () => {
    const store = code('../src/state/auth/authStore.js')
    const hook = store.indexOf('onStateChange?.(state, previous)')
    const listeners = store.indexOf('for (const listener of listeners) listener()')
    assert.ok(hook > 0 && listeners > hook, 'onStateChange runs first')
  })

  test('the rule itself: an expiry is the only end that keeps data, and only when asked to; a different user always wipes; nothing is written to web storage', () => {
    const rule = code('../src/state/auth/sessionData.js')
    assert.match(rule, /keepOnExpiry && state\.error === SESSION_EXPIRED/)
    assert.match(rule, /holder !== null && holder !== user\.id/)
    assert.doesNotMatch(rule, /localStorage|sessionStorage|indexedDB|document\.cookie/)
  })

  test('shouldClearSessionData is kept for the older unit tests but is not what the application uses any more', () => {
    const users = ['../src/contexts/AuthProvider.jsx', '../src/bootstrap.jsx', '../src/components/layout/AppLayout.jsx'].filter((file) => /shouldClearSessionData/.test(code(file)))
    assert.deepEqual(users, [])
  })
})
