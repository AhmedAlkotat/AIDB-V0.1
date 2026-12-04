// M2 (final UAT remediation): opening an editable document for review takes its edit lock by itself.
//
// Covered here (the real HTTP lock endpoints and the two-browser contention are covered by scripts/browser-checks/auto-lock.check.mjs):
//   - the automatic acquisition on open, one request at a time (also under React StrictMode's open / close / open),
//   - the outcomes: granted (editing on), held by somebody else (read-only), failed (read-only + explicit retry), not allowed (never asks),
//     approved (never asks),
//   - answers that arrive for a session that is already closed are never applied (and a lock they granted is given back),
//   - the lease: when it ends without a renewal editing stops at once; typing renews it; saved work stays,
//   - the per-tab coordinator: acquire / release in order, a session never releases a lock another session of the tab holds now.

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { createDocument } from '../src/domain/document/document.js'
import { serializeDocument } from '../src/domain/document/serialization.js'
import { createSequentialIdGenerator } from '../src/domain/document/ids.js'
import { createMemoryDocumentStore } from '../src/services/documentStore.js'
import { createLockCoordinator } from '../src/services/editLockCoordinator.js'
import { createMockProcessingService } from '../src/services/mockProcessingService.js'
import { ACTION } from '../src/state/documentSession/documentReducer.js'
import { createReviewSession } from '../src/state/documentSession/reviewSession.js'
import { FILE } from './helpers.js'
import { deferred, settle } from './sessionHelpers.js'

const NOW = new Date('2026-11-23T10:00:00.000Z')
const later = (ms) => new Date(NOW.getTime() + ms).toISOString()

// A lock service whose answers the test decides, that counts every call.
function fakeLock({ holderId = 'u', holderName = 'أنا' } = {}) {
  const calls = { acquire: 0, release: 0, renew: 0, assertHeld: 0 }
  const log = []
  const service = {
    calls,
    log,
    leaseMs: 60_000,
    acquireImpl: async () => ({ granted: true, lock: { holderId, holderName, expiresAt: later(service.leaseMs) } }),
    renewImpl: async () => ({ lock: { holderId, holderName, expiresAt: later(service.leaseMs) } }),
    releaseImpl: async () => {},
    listener: null,
    acquire(id) {
      calls.acquire += 1
      log.push(`acquire:${id}`)
      return service.acquireImpl(id)
    },
    renew(id) {
      calls.renew += 1
      return service.renewImpl(id)
    },
    release(id) {
      calls.release += 1
      log.push(`release:${id}`)
      return service.releaseImpl(id)
    },
    assertHeld: async () => {
      calls.assertHeld += 1
    },
    subscribe(id, listener) {
      service.listener = listener
      return () => {
        service.listener = null
      }
    },
  }
  return service
}

function build({ lock = fakeLock(), role = 'employee', userId = 'u', ownerId = 'u', approvalStatus = 'none', clock = { now: NOW } } = {}) {
  const ids = createSequentialIdGenerator(1000)
  const store = createMemoryDocumentStore()
  const snapshot = serializeDocument(createDocument({ file: FILE, totalPages: 1, selectedPages: [1] }), { includeOriginalExtraction: true })
  const id = store.create({ name: 'مستند', snapshot, approval: { status: approvalStatus }, lastVisitedPage: null, kind: 'upload', ownerId })
  const make = (lockService = lock) =>
    createReviewSession({
      record: store.get(id),
      store,
      processing: createMockProcessingService({ delayMs: 0, generateId: ids }),
      role,
      userId,
      lockService,
      generateId: ids,
      now: () => clock.now,
      autoProcess: false,
      autosaveOptions: { delayMs: 0, maxWaitMs: 0, retryDelaysMs: [] },
    })
  return { lock, store, id, make, clock, ids }
}

const lockOf = (session) => session.getView().lock

describe('M2: the lock is taken automatically when the review opens', () => {
  test('opening takes it once: status goes checking -> held, editing is possible, the holder is shown', async () => {
    const { make, lock } = build()
    const session = make()
    session.open()
    assert.equal(lockOf(session).status, 'checking') // nothing may be edited before the answer
    await settle()
    assert.equal(lock.calls.acquire, 1)
    assert.equal(lockOf(session).status, 'held')
    assert.equal(lockOf(session).holderName, 'أنا')
    await session.close()
    assert.equal(lock.calls.release, 1)
  })

  test('nothing is editable while the answer is pending: an edit before the lock is held is refused and changes nothing', async () => {
    const { make, lock } = build()
    const pending = deferred()
    lock.acquireImpl = () => pending.promise
    const session = make()
    session.open()
    const page = () => session.getView().editor.document.pages[0]
    const before = page()
    const outcome = session.dispatch({ type: ACTION.elementAdded, pageNumber: 1, element: { id: 'x', type: 'paragraph', order: 0, content: { text: 'x' }, source: { kind: 'manual', details: {} }, location: null, metadata: {} } })
    assert.notEqual(outcome?.ok, true)
    assert.equal(page(), before)
    pending.resolve({ granted: true, lock: { holderId: 'u', holderName: 'أنا', expiresAt: later(60_000) } })
    await settle()
    assert.equal(lockOf(session).status, 'held')
    await session.close()
  })

  test('a second request while one is on its way is the SAME request (StrictMode, double click): one call to the service', async () => {
    const { make, lock } = build()
    const pending = deferred()
    lock.acquireImpl = () => pending.promise
    const session = make()
    session.open()
    const a = session.requestEditLock()
    const b = session.requestEditLock()
    assert.equal(lock.calls.acquire, 1)
    pending.resolve({ granted: true, lock: { holderId: 'u', holderName: 'أنا', expiresAt: later(60_000) } })
    const [x, y] = await Promise.all([a, b])
    assert.deepEqual([x.ok, y.ok], [true, true])
    assert.equal(lock.calls.acquire, 1)
    await session.close()
  })

  test('already editing: asking again does not ask the service again', async () => {
    const { make, lock } = build()
    const session = make()
    session.open()
    await settle()
    assert.equal((await session.requestEditLock()).ok, true)
    assert.equal(lock.calls.acquire, 1)
    await session.close()
  })

  test('StrictMode: open, close and open again (two sessions of the same document) never leave the new one without the lock', async () => {
    const { make, lock, id } = build()
    const coordinator = createLockCoordinator(lock)
    const first = make(coordinator.forSession())
    first.open()
    const closing = first.close() // the first mount is torn down at once...
    const second = make(coordinator.forSession()) // ...and the second one is mounted
    second.open()
    await closing
    await settle()
    assert.equal(lockOf(second).status, 'held')
    // acquire(first), acquire(second); the first session's release (it was closed before its answer came) is a no-op because the lock
    // belongs to the second session now - it is never sent after the second acquisition
    assert.deepEqual(lock.log, [`acquire:${id}`, `acquire:${id}`])
    await second.close()
    assert.deepEqual(lock.log, [`acquire:${id}`, `acquire:${id}`, `release:${id}`])
  })
})

describe('M2: the other outcomes', () => {
  test('somebody else holds the lock: read-only with their name; nothing was taken so nothing is released', async () => {
    const { make, lock } = build()
    lock.acquireImpl = async () => ({ granted: false, lock: { holderId: 'someone', holderName: 'سارة', expiresAt: later(60_000) } })
    const session = make()
    session.open()
    await settle()
    assert.equal(lockOf(session).status, 'readOnly')
    assert.equal(lockOf(session).holderName, 'سارة')
    const outcome = session.dispatch({ type: ACTION.pageSelected, pageNumber: 1 }) // navigation still works
    assert.notEqual(outcome?.ok, false)
    await session.close()
    assert.equal(lock.calls.release, 0)
  })

  test('the other editor leaves: the document is offered again (available), and taking it works', async () => {
    const { make, lock } = build()
    let held = false
    lock.acquireImpl = async () => (held ? { granted: true, lock: { holderId: 'u', holderName: 'أنا', expiresAt: later(60_000) } } : { granted: false, lock: { holderId: 'someone', holderName: 'سارة', expiresAt: later(60_000) } })
    const session = make()
    session.open()
    await settle()
    assert.equal(lockOf(session).status, 'readOnly')
    lock.listener(null) // the service says the lock is free
    assert.equal(lockOf(session).status, 'available')
    held = true
    assert.equal((await session.requestEditLock()).ok, true)
    assert.equal(lockOf(session).status, 'held')
    await session.close()
  })

  test('the lock service fails (network or server): read-only with status "error", never "your lock ended"; the retry takes it', async () => {
    const { make, lock } = build()
    let fail = true
    lock.acquireImpl = async () => {
      if (fail) throw Object.assign(new Error('network'), { code: 'NETWORK' })
      return { granted: true, lock: { holderId: 'u', holderName: 'أنا', expiresAt: later(60_000) } }
    }
    const session = make()
    session.open()
    await settle()
    assert.equal(lockOf(session).status, 'error')
    assert.equal(lock.calls.acquire, 1) // no automatic retry loop
    // still read-only: an edit is refused
    const refused = session.dispatch({ type: ACTION.elementAdded, pageNumber: 1, element: { id: 'x', type: 'paragraph', order: 0, content: { text: 'x' }, source: { kind: 'manual', details: {} }, location: null, metadata: {} } })
    assert.notEqual(refused?.ok, true)
    fail = false
    assert.equal((await session.requestEditLock()).ok, true)
    assert.equal(lockOf(session).status, 'held')
    assert.equal(lock.calls.acquire, 2)
    await session.close()
  })

  test('a retry that fails again stays read-only with "error" (and can be tried again)', async () => {
    const { make, lock } = build()
    lock.acquireImpl = async () => {
      throw new Error('down')
    }
    const session = make()
    session.open()
    await settle()
    const outcome = await session.requestEditLock()
    assert.equal(outcome.ok, false)
    assert.equal(lockOf(session).status, 'error')
    await session.close()
  })

  test('a user who may not edit this document never asks for the lock (read-only, status "unauthorized")', async () => {
    const { make, lock } = build({ ownerId: 'someone-else' })
    const session = make()
    session.open()
    await settle()
    assert.equal(lockOf(session).status, 'unauthorized')
    assert.equal(lock.calls.acquire, 0)
    assert.equal((await session.requestEditLock()).ok, false)
    assert.equal(lock.calls.acquire, 0)
    await session.close()
    assert.equal(lock.calls.release, 0)
  })

  test('an approved document never asks for the lock (it is protected until a new version is requested)', async () => {
    const { make, lock } = build({ approvalStatus: 'approved' })
    const session = make()
    session.open()
    await settle()
    assert.equal(lock.calls.acquire, 0)
    await session.close()
    assert.equal(lock.calls.release, 0)
  })
})

describe('M2: stale answers are never applied', () => {
  test('an answer that arrives after the session was closed does not enable editing, and a lock it granted is released', async () => {
    const { make, lock } = build()
    const pending = deferred()
    lock.acquireImpl = () => pending.promise
    const session = make()
    session.open()
    await session.close()
    pending.resolve({ granted: true, lock: { holderId: 'u', holderName: 'أنا', expiresAt: later(60_000) } })
    await settle()
    assert.notEqual(lockOf(session).status, 'held')
    assert.equal(lock.calls.release, 1) // the stray grant was given back, not left to block others for a lease
  })

  test('an answer that arrives after the session was closed: "held by someone" / failure are ignored and nothing is released', async () => {
    for (const settleWith of [{ granted: false, lock: { holderId: 'x', holderName: 'x', expiresAt: later(1000) } }, 'fail']) {
      const { make, lock } = build()
      const pending = deferred()
      lock.acquireImpl = () => pending.promise
      const session = make()
      session.open()
      await session.close()
      if (settleWith === 'fail') pending.reject(new Error('late'))
      else pending.resolve(settleWith)
      await settle()
      assert.equal(lock.calls.release, 0)
    }
  })

  test('the answer of document A never touches the session of document B (each session has its own lock state)', async () => {
    const a = build()
    const b = build()
    const pendingA = deferred()
    a.lock.acquireImpl = () => pendingA.promise
    const sessionA = a.make()
    const sessionB = b.make()
    sessionA.open()
    sessionB.open()
    await settle()
    assert.equal(lockOf(sessionB).status, 'held')
    pendingA.resolve({ granted: false, lock: { holderId: 'x', holderName: 'x', expiresAt: later(1000) } })
    await settle()
    assert.equal(lockOf(sessionA).status, 'readOnly')
    assert.equal(lockOf(sessionB).status, 'held')
    await sessionA.close()
    await sessionB.close()
  })
})

describe('M2: the lease', () => {
  test('when the lease ends without a renewal editing stops at once (no poll needed); saved changes stay', async () => {
    const clock = { now: NOW }
    const { make, lock } = build({ clock })
    lock.leaseMs = 40
    const session = make()
    session.open()
    await settle()
    assert.equal(lockOf(session).status, 'held')
    const element = { id: 'kept', type: 'paragraph', order: 0, content: { text: 'نص محفوظ' }, source: { kind: 'manual', details: {} }, location: null, metadata: {} }
    session.dispatch({ type: ACTION.elementAdded, pageNumber: 1, element })
    await settle()
    clock.now = new Date(NOW.getTime() + 100) // time passes
    await new Promise((resolve) => setTimeout(resolve, 80))
    assert.equal(lockOf(session).status, 'lost')
    const page = session.getView().editor.document.pages[0]
    assert.ok(page.elements.some((candidate) => candidate.id === 'kept'), 'what was typed is still there')
    const refused = session.dispatch({ type: ACTION.elementAdded, pageNumber: 1, element: { ...element, id: 'after' } })
    assert.notEqual(refused?.ok, true)
    // asking again takes the lock back
    clock.now = NOW
    lock.leaseMs = 60_000
    assert.equal((await session.requestEditLock()).ok, true)
    assert.equal(lockOf(session).status, 'held')
    await session.close()
  })

  test('the service says the lease ended (subscription): the session is "lost", not read-only for somebody else', async () => {
    const { make, lock } = build()
    const session = make()
    session.open()
    await settle()
    lock.listener(null)
    assert.equal(lockOf(session).status, 'lost')
    await session.close()
  })

  test('another user takes the lock (ownership lost): read-only with their name at once', async () => {
    const { make, lock } = build()
    const session = make()
    session.open()
    await settle()
    lock.listener({ holderId: 'someone', holderName: 'سارة', expiresAt: later(60_000) })
    assert.equal(lockOf(session).status, 'readOnly')
    assert.equal(lockOf(session).holderName, 'سارة')
    await session.close()
    assert.equal(lock.calls.release, 0, 'a lock this session does not hold is never released')
  })

  test('a failed renewal ends editing (lock lost) instead of pretending it still holds the lock', async () => {
    const clock = { now: NOW }
    const { make, lock } = build({ clock })
    const session = make()
    session.open()
    await settle()
    lock.renewImpl = async () => {
      throw Object.assign(new Error('lost'), { code: 'LOCK_LOST' })
    }
    clock.now = new Date(NOW.getTime() + 45_000) // past half of the 60 s lease
    session.dispatch({ type: ACTION.elementAdded, pageNumber: 1, element: { id: 'n', type: 'paragraph', order: 0, content: { text: 'x' }, source: { kind: 'manual', details: {} }, location: null, metadata: {} } })
    await settle()
    await settle()
    assert.equal(lock.calls.renew >= 1, true)
    assert.notEqual(lockOf(session).status, 'held')
    await session.close()
  })
})

describe('Manual UAT (M2): presence keeps the lock alive and takes it again by itself', () => {
  test('reading is presence: past half of the lease an activity renews it (no edit needed), before half it asks nothing', async () => {
    const clock = { now: NOW }
    const { make, lock } = build({ clock })
    const session = make()
    session.open()
    await settle()
    session.noteActivity()
    await settle()
    assert.equal(lock.calls.renew, 0, 'the lease is young: nothing to renew')
    clock.now = new Date(NOW.getTime() + 40_000) // past half of the 60 s lease
    session.noteActivity()
    await settle()
    assert.equal(lock.calls.renew, 1)
    assert.equal(lockOf(session).status, 'held')
    await session.close()
  })

  test('a lock whose lease ended is taken again by the next activity: no «Start editing» click, editing is on again', async () => {
    const { make, lock } = build()
    const session = make()
    session.open()
    await settle()
    lock.listener(null) // the lease ended (idle)
    assert.equal(lockOf(session).status, 'lost')
    session.noteActivity()
    assert.equal(lockOf(session).status, 'checking', 'nothing is editable until the grant')
    await settle()
    assert.equal(lock.calls.acquire, 2)
    assert.equal(lockOf(session).status, 'held')
    await session.close()
  })

  test('the other editor left (available): the next activity takes the lock', async () => {
    const { make, lock } = build()
    const session = make()
    session.open()
    await settle()
    lock.listener({ holderId: 'someone', holderName: 'سارة', expiresAt: later(60_000) })
    assert.equal(lockOf(session).status, 'readOnly')
    session.noteActivity()
    await settle()
    assert.equal(lockOf(session).status, 'readOnly', 'activity never takes the place of somebody who holds the lock')
    assert.equal(lock.calls.acquire, 1)
    lock.listener(null)
    assert.equal(lockOf(session).status, 'available')
    session.noteActivity()
    await settle()
    assert.equal(lockOf(session).status, 'held')
    await session.close()
  })

  test('re-acquisition is throttled and single-flight: a burst of activity makes ONE request, and a refusal is not retried in a loop', async () => {
    const clock = { now: NOW }
    const { make, lock } = build({ clock })
    const session = make()
    session.open()
    await settle()
    lock.listener(null)
    const pending = deferred()
    lock.acquireImpl = () => pending.promise
    for (let index = 0; index < 20; index += 1) session.noteActivity()
    assert.equal(lock.calls.acquire, 2, 'one request for the whole burst')
    pending.resolve({ granted: false, lock: { holderId: 'someone', holderName: 'سارة', expiresAt: later(60_000) } })
    await settle()
    assert.equal(lockOf(session).status, 'readOnly')
    for (let index = 0; index < 20; index += 1) session.noteActivity()
    await settle()
    assert.equal(lock.calls.acquire, 2, 'somebody else holds it: activity asks no more')
    await session.close()
  })

  test('a failed lock service (status error) is never retried by activity: the explicit retry stays', async () => {
    const { make, lock } = build()
    lock.acquireImpl = async () => {
      throw new Error('network')
    }
    const session = make()
    session.open()
    await settle()
    assert.equal(lockOf(session).status, 'error')
    session.noteActivity()
    await settle()
    assert.equal(lock.calls.acquire, 1)
    assert.equal(lockOf(session).status, 'error')
    await session.close()
  })

  test('an approved document, a user who may not edit and a closed session never ask for the lock on activity', async () => {
    const approved = build({ approvalStatus: 'approved' })
    const a = approved.make()
    a.open()
    await settle()
    a.noteActivity()
    assert.equal(approved.lock.calls.acquire, 0)
    await a.close()

    const stranger = build({ userId: 'other', ownerId: 'u' })
    const b = stranger.make()
    b.open()
    await settle()
    b.noteActivity()
    assert.equal(stranger.lock.calls.acquire, 0)
    await b.close()

    const { make, lock } = build()
    const c = make()
    c.open()
    await settle()
    lock.listener(null)
    await c.close()
    const before = lock.calls.acquire
    c.noteActivity()
    await settle()
    assert.equal(lock.calls.acquire, before)
  })
})

describe('M2: the per-tab lock coordinator', () => {
  function service() {
    const log = []
    const gates = []
    return {
      log,
      gates,
      acquire: (id) => {
        log.push(`acquire:${id}`)
        const gate = deferred()
        gates.push(gate)
        return gate.promise
      },
      release: async (id) => void log.push(`release:${id}`),
      renew: async () => ({}),
      assertHeld: async () => {},
      subscribe: () => () => {},
    }
  }
  const granted = { granted: true, lock: {} }

  test('requests for one document go out one after the other', async () => {
    const raw = service()
    const coordinator = createLockCoordinator(raw)
    const first = coordinator.forSession()
    const second = coordinator.forSession()
    const a = first.acquire('d')
    const b = second.acquire('d')
    await settle()
    assert.deepEqual(raw.log, ['acquire:d']) // the second waits for the first
    raw.gates[0].resolve(granted)
    await a
    await settle()
    assert.deepEqual(raw.log, ['acquire:d', 'acquire:d'])
    raw.gates[1].resolve(granted)
    await b
  })

  test('a session releases only the lock it took last: the old session\'s release is a no-op once a newer session of the tab holds the lock', async () => {
    const raw = service()
    const coordinator = createLockCoordinator(raw)
    const oldSession = coordinator.forSession()
    const newSession = coordinator.forSession()
    const a = oldSession.acquire('d')
    await settle()
    raw.gates[0].resolve(granted)
    await a
    const b = newSession.acquire('d')
    await settle()
    raw.gates[1].resolve(granted)
    await b
    await oldSession.release('d') // late release of the session that was left
    assert.deepEqual(raw.log, ['acquire:d', 'acquire:d']) // nothing released: the lock belongs to the new session now
    await newSession.release('d')
    assert.deepEqual(raw.log, ['acquire:d', 'acquire:d', 'release:d'])
  })

  test('a session that never took the lock never releases it; a refused acquisition does not make it the owner', async () => {
    const raw = service()
    const coordinator = createLockCoordinator(raw)
    const session = coordinator.forSession()
    const a = session.acquire('d')
    await settle()
    raw.gates[0].resolve({ granted: false, lock: {} })
    await a
    await session.release('d')
    assert.deepEqual(raw.log, ['acquire:d'])
  })

  test('documents do not wait for each other', async () => {
    const raw = service()
    const coordinator = createLockCoordinator(raw)
    const one = coordinator.forSession().acquire('a')
    const two = coordinator.forSession().acquire('b')
    await settle()
    assert.deepEqual(raw.log, ['acquire:a', 'acquire:b'])
    raw.gates[0].resolve(granted)
    raw.gates[1].resolve(granted)
    await Promise.all([one, two])
  })

  test('a failed request does not block the next one', async () => {
    const raw = service()
    const coordinator = createLockCoordinator(raw)
    const session = coordinator.forSession()
    const a = session.acquire('d')
    await settle()
    raw.gates[0].reject(new Error('network'))
    await assert.rejects(a)
    const b = session.acquire('d')
    await settle()
    raw.gates[1].resolve(granted)
    assert.equal((await b).granted, true)
  })
})
