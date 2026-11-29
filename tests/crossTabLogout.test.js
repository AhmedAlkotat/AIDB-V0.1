// Cross-tab logout (Q-A5 / Q-G11). Tabs of the same app and browser origin learn that the user signed out in another tab.
//
// What is proved here: the signal carries nothing but a constant message; a tab never broadcasts or asks the server again because of a
// message it RECEIVED (no loop, no duplicate logout request); listeners are removed; an unsupported browser is safe; Decision 51
// still applies to a tab that has unsaved edits (hidden, preserved in memory, same user only); Mock and HTTP behave the same.
//
// What is NOT claimed: that a logout reaches another browser, profile or device (BroadcastChannel cannot), or that this signal
// replaces the Backend revoking the session. The tab that logs out still asks the server.

import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { createMockAccountStore } from '../src/dev/mockAccountStore.js'
import { createMockAuthService } from '../src/dev/mockAuthService.js'
import { createApiClient } from '../src/services/apiClient.js'
import { createHttpAuthService } from '../src/services/httpAuthService.js'
import { createAuthChannel, NO_CHANNEL } from '../src/state/auth/authChannel.js'
import { AUTH_STATUS, canSendProtectedRequests, createAuthStore, LOGGED_OUT_ELSEWHERE, RECOVERY_PHASE } from '../src/state/auth/authStore.js'
import { createContractServer } from '../scripts/contract-server/server.mjs'
import { withCookies } from './httpHelpers.js'
import { settle } from './sessionHelpers.js'

const ALI = { id: 'u1', displayName: 'علي', role: 'employee' }

// A fake BroadcastChannel "browser": channels with the same name receive each other's messages (never their own object's).
function createHub() {
  const open = new Set()
  const posted = []
  class FakeBroadcastChannel {
    constructor(name) {
      this.name = name
      this.closed = false
      this.onmessage = null
      open.add(this)
    }

    postMessage(data) {
      if (this.closed) throw new Error('closed')
      posted.push(JSON.parse(JSON.stringify(data)))
      for (const other of open) {
        if (other !== this && other.name === this.name && typeof other.onmessage === 'function') other.onmessage({ data: JSON.parse(JSON.stringify(data)) })
      }
    }

    close() {
      this.closed = true
      open.delete(this)
    }
  }
  return { FakeBroadcastChannel, open, posted }
}

// ------------------------------------------------------------------ the channel

describe('the cross-tab channel carries one constant message and nothing else', () => {
  test('a logout reaches the OTHER tab only; the message holds no user, token, credential, document content or error text', () => {
    const hub = createHub()
    const one = createAuthChannel({ BroadcastChannelImpl: hub.FakeBroadcastChannel, tabId: 'tab-1' })
    const two = createAuthChannel({ BroadcastChannelImpl: hub.FakeBroadcastChannel, tabId: 'tab-2' })
    const heard = { one: 0, two: 0 }
    const stopOne = one.subscribe(() => (heard.one += 1))
    const stopTwo = two.subscribe(() => (heard.two += 1))
    one.announceLogout()
    assert.deepEqual(heard, { one: 0, two: 1 }, 'a tab never hears itself')
    assert.deepEqual(hub.posted, [{ app: 'aidp', v: 1, type: 'logout', tabId: 'tab-1' }])
    const keys = Object.keys(hub.posted[0]).sort()
    assert.deepEqual(keys, ['app', 'tabId', 'type', 'v'])
    stopOne()
    stopTwo()
  })

  test('foreign, malformed or unknown messages are ignored (a message is never trusted)', () => {
    const hub = createHub()
    const channel = createAuthChannel({ BroadcastChannelImpl: hub.FakeBroadcastChannel, tabId: 'me' })
    let heard = 0
    const stop = channel.subscribe(() => (heard += 1))
    const raw = [...hub.open][0]
    for (const data of [null, undefined, 'logout', 42, [], {}, { type: 'logout' }, { app: 'other', v: 1, type: 'logout', tabId: 'x' }, { app: 'aidp', v: 2, type: 'logout', tabId: 'x' }, { app: 'aidp', v: 1, type: 'login', tabId: 'x' }, { app: 'aidp', v: 1, type: 'logout', tabId: 'me' }]) {
      raw.onmessage({ data })
    }
    raw.onmessage(undefined)
    assert.equal(heard, 0)
    raw.onmessage({ data: { app: 'aidp', v: 1, type: 'logout', tabId: 'someone-else' } })
    assert.equal(heard, 1)
    stop()
  })

  test('listeners are cleaned up: the channel is closed when nobody listens, a second subscriber keeps it open, and announcing without listeners leaves nothing open', () => {
    const hub = createHub()
    const channel = createAuthChannel({ BroadcastChannelImpl: hub.FakeBroadcastChannel })
    const a = channel.subscribe(() => {})
    const b = channel.subscribe(() => {})
    assert.equal(hub.open.size, 1)
    a()
    assert.equal(hub.open.size, 1)
    b()
    assert.equal(hub.open.size, 0, 'a channel was leaked')
    channel.announceLogout()
    assert.equal(hub.open.size, 0, 'announcing leaked a channel')
    assert.equal(hub.posted.length, 1)
    const again = channel.subscribe(() => {}) // StrictMode style: subscribe, unsubscribe, subscribe again
    again()
    const third = channel.subscribe(() => {})
    third()
    assert.equal(hub.open.size, 0)
  })

  test('one failing listener does not stop the others', () => {
    const hub = createHub()
    const one = createAuthChannel({ BroadcastChannelImpl: hub.FakeBroadcastChannel, tabId: 'a' })
    const two = createAuthChannel({ BroadcastChannelImpl: hub.FakeBroadcastChannel, tabId: 'b' })
    let reached = false
    const stopA = two.subscribe(() => {
      throw new Error('bad listener')
    })
    const stopB = two.subscribe(() => (reached = true))
    one.announceLogout()
    assert.equal(reached, true)
    stopA()
    stopB()
  })

  test('unsupported capability is safe: no BroadcastChannel, or one that throws, gives a no-op channel and nothing breaks', () => {
    assert.equal(createAuthChannel({ BroadcastChannelImpl: null }), NO_CHANNEL) // (what a browser without the API gives: globalThis.BroadcastChannel is not a function)
    assert.equal(NO_CHANNEL.isSupported, false)
    const stop = NO_CHANNEL.subscribe(() => assert.fail('must never be called'))
    NO_CHANNEL.announceLogout()
    stop()
    const throwing = createAuthChannel({
      BroadcastChannelImpl: class {
        constructor() {
          throw new Error('SecurityError')
        }
      },
    })
    const unsubscribe = throwing.subscribe(() => {})
    throwing.announceLogout()
    unsubscribe()
    const postFails = createAuthChannel({
      BroadcastChannelImpl: class {
        postMessage() {
          throw new Error('DataCloneError')
        }

        close() {}
      },
    })
    postFails.announceLogout() // must not throw
  })
})

// ------------------------------------------------------------------ the store

function fakeService({ restored = ALI } = {}) {
  const calls = []
  return { calls, restoreSession: async () => restored, login: async () => ALI, logout: async () => void calls.push('logout'), endLocalSession: () => void calls.push('endLocalSession') }
}

function fakeChannel() {
  let handler = null
  let announced = 0
  return {
    isSupported: true,
    announceLogout: () => (announced += 1),
    subscribe: (callback) => {
      handler = callback
      return () => (handler = null)
    },
    receive: () => handler?.(),
    announced: () => announced,
    listening: () => handler !== null,
  }
}

describe('the store reacts to a logout in another tab', () => {
  test('explicit logout announces ONCE and asks the server once; a repeated logout does nothing more', async () => {
    const channel = fakeChannel()
    const service = fakeService()
    const store = createAuthStore(service, { channel })
    await store.initialize()
    await store.logout()
    await store.logout()
    assert.equal(channel.announced(), 1)
    assert.deepEqual(service.calls, ['logout'])
  })

  test('a received logout ends the local authentication: no server call, no new broadcast (no loop, no duplicate request), protected requests are refused', async () => {
    const channel = fakeChannel()
    const service = fakeService()
    const store = createAuthStore(service, { channel, hasUnsavedWork: () => false })
    await store.initialize()
    const stop = store.connect()
    channel.receive()
    channel.receive() // a repeated message changes nothing
    assert.equal(store.getState().status, AUTH_STATUS.unauthenticated)
    assert.equal(store.getState().user, null)
    assert.equal(store.getState().error, LOGGED_OUT_ELSEWHERE)
    assert.equal(canSendProtectedRequests(store.getState()), false)
    assert.deepEqual(service.calls, ['endLocalSession'], 'the receiving tab must not ask the server to log out again')
    assert.equal(channel.announced(), 0, 'the receiving tab must not broadcast again')
    stop()
    assert.equal(channel.listening(), false, 'the listener was not removed')
  })

  test('a tab that is not signed in ignores the message', async () => {
    const channel = fakeChannel()
    const service = fakeService({ restored: null })
    const store = createAuthStore(service, { channel })
    await store.initialize()
    store.connect()
    channel.receive()
    assert.equal(store.getState().status, AUTH_STATUS.unauthenticated)
    assert.equal(store.getState().error, null)
    assert.deepEqual(service.calls, [])
  })

  test('a logout that arrives while this tab is still checking its session wins over a late "signed in" answer', async () => {
    const channel = fakeChannel()
    let answer
    const service = { ...fakeService(), restoreSession: () => new Promise((resolve) => (answer = () => resolve(ALI))) }
    const store = createAuthStore(service, { channel })
    const checking = store.initialize()
    store.connect()
    channel.receive()
    answer()
    await checking
    assert.equal(store.getState().status, AUTH_STATUS.unauthenticated)
    assert.equal(store.getState().user, null)
  })

  test('Decision 51 applies: with unsaved edits the tab is EXPIRED (content hidden, edits preserved, same user only), not signed out silently', async () => {
    const channel = fakeChannel()
    const service = fakeService()
    const calls = []
    const work = { suspend: () => calls.push('suspend'), revalidate: async () => ({ ok: true }), resume: () => calls.push('resume'), block: () => {}, discard: () => calls.push('discard') }
    const store = createAuthStore(service, { channel, hasUnsavedWork: () => true, work })
    await store.initialize()
    store.connect()
    channel.receive()
    const state = store.getState()
    assert.equal(state.status, AUTH_STATUS.expired)
    assert.equal(state.error, LOGGED_OUT_ELSEWHERE)
    assert.equal(state.recovery.phase, RECOVERY_PHASE.reauth)
    assert.deepEqual(state.user, ALI)
    assert.deepEqual(calls, ['suspend'], 'nothing was discarded')
    assert.equal(canSendProtectedRequests(state), false)
    assert.deepEqual(service.calls, ['endLocalSession'])
    // a second message while expired only returns it to the sign-in step
    channel.receive()
    assert.equal(store.getState().recovery.phase, RECOVERY_PHASE.reauth)
    assert.deepEqual(calls, ['suspend'])
    // the same user can recover; the explicit sign-out afterwards broadcasts exactly once
    assert.equal(await store.reauthenticate({ identifier: 'ali', password: 'x' }), true)
    assert.equal(store.getState().status, AUTH_STATUS.authenticated)
    assert.equal(channel.announced(), 0)
  })

  test('a logout signalled while this tab re-checks its recovered session sends it back to the sign-in step and the late check cannot resume anything', async () => {
    const channel = fakeChannel()
    let finish
    const calls = []
    const work = { suspend: () => calls.push('suspend'), revalidate: () => new Promise((resolve) => (finish = () => resolve({ ok: true }))), resume: () => calls.push('resume'), block: () => {}, discard: () => {} }
    const store = createAuthStore(fakeService(), { channel, hasUnsavedWork: () => true, work })
    await store.initialize()
    store.connect()
    store.expireSession()
    const recovering = store.reauthenticate({ identifier: 'ali', password: 'x' })
    await settle()
    channel.receive()
    finish()
    assert.equal(await recovering, false)
    assert.equal(store.getState().recovery.phase, RECOVERY_PHASE.reauth)
    assert.equal(calls.includes('resume'), false)
  })

  test('explicit sign-out from the expired state is the user\'s choice to give the edits up, and it IS announced (once)', async () => {
    const channel = fakeChannel()
    const calls = []
    const work = { suspend: () => {}, revalidate: async () => ({ ok: true }), resume: () => {}, block: () => {}, discard: () => calls.push('discard') }
    const store = createAuthStore(fakeService(), { channel, hasUnsavedWork: () => true, work })
    await store.initialize()
    store.expireSession()
    await store.logout()
    assert.deepEqual(calls, ['discard'])
    assert.equal(channel.announced(), 1)
  })

  test('a 401 (expiry) is not broadcast: only the user\'s explicit logout is', async () => {
    const channel = fakeChannel()
    const store = createAuthStore(fakeService(), { channel, hasUnsavedWork: () => false })
    await store.initialize()
    store.expireSession()
    assert.equal(channel.announced(), 0)
  })

  test('a browser without BroadcastChannel keeps working per tab (no channel given)', async () => {
    const store = createAuthStore(fakeService(), { channel: NO_CHANNEL })
    await store.initialize()
    const stop = store.connect()
    await store.logout()
    stop()
    assert.equal(store.getState().status, AUTH_STATUS.unauthenticated)
  })
})

// ------------------------------------------------------------------ two tabs, real stores, real channel logic

describe('two tabs of one browser (real stores over a shared channel): logout propagation and session isolation', () => {
  function makeTab(hub, service, name, options = {}) {
    const channel = createAuthChannel({ BroadcastChannelImpl: hub.FakeBroadcastChannel, tabId: name })
    const store = createAuthStore(service, { channel, ...options })
    const stop = store.connect()
    return { store, stop, name }
  }

  test('Mock mode: logging out in one tab ends the other; the first tab\'s own session is not touched twice', async () => {
    const hub = createHub()
    const accountStore = createMockAccountStore()
    const sessionStorageOne = new Map()
    const storage = (map) => ({ getItem: (key) => map.get(key) ?? null, setItem: (key, value) => map.set(key, value), removeItem: (key) => map.delete(key) })
    const serviceOne = createMockAuthService({ storage: storage(sessionStorageOne), latencyMs: 0, accountStore })
    const serviceTwo = createMockAuthService({ storage: storage(new Map()), latencyMs: 0, accountStore })
    const one = makeTab(hub, serviceOne, 'one')
    const two = makeTab(hub, serviceTwo, 'two')
    const account = serviceOne.devAccounts[0]
    assert.equal(await one.store.login({ identifier: account.identifier, password: account.password }), true)
    assert.equal(await two.store.login({ identifier: account.identifier, password: account.password }), true)
    await one.store.logout()
    assert.equal(one.store.getState().status, AUTH_STATUS.unauthenticated)
    assert.equal(two.store.getState().status, AUTH_STATUS.unauthenticated)
    assert.equal(two.store.getState().error, LOGGED_OUT_ELSEWHERE)
    assert.equal(hub.posted.length, 1, 'exactly one message for one logout')
    one.stop()
    two.stop()
    assert.equal(hub.open.size, 0)
  })

  test('three tabs: all others end, only ONE server logout request is made, and no message is echoed', async () => {
    const hub = createHub()
    let serverLogouts = 0
    const service = () => ({ restoreSession: async () => ALI, login: async () => ALI, logout: async () => void (serverLogouts += 1), endLocalSession: () => {} })
    const tabs = ['a', 'b', 'c'].map((name) => makeTab(hub, service(), name, { hasUnsavedWork: () => false }))
    await Promise.all(tabs.map((tab) => tab.store.initialize()))
    await tabs[1].store.logout()
    assert.deepEqual(tabs.map((tab) => tab.store.getState().status), [AUTH_STATUS.unauthenticated, AUTH_STATUS.unauthenticated, AUTH_STATUS.unauthenticated])
    assert.equal(serverLogouts, 1)
    assert.equal(hub.posted.length, 1)
    tabs.forEach((tab) => tab.stop())
  })

  test('a tab with unsaved edits keeps them (hidden) while the other tab\'s logout is applied; a different user in the first tab cannot take them over', async () => {
    const hub = createHub()
    const edits = []
    const work = { suspend: () => edits.push('suspended'), revalidate: async () => ({ ok: true }), resume: () => edits.push('resumed'), block: () => {}, discard: () => edits.push('discarded') }
    const sara = { id: 'u2', displayName: 'سارة', role: 'employee' }
    let loginAs = ALI
    const tabA = makeTab(hub, { ...fakeService(), login: async () => loginAs }, 'a', { hasUnsavedWork: () => true, work })
    const tabB = makeTab(hub, fakeService(), 'b', { hasUnsavedWork: () => false })
    await tabA.store.initialize()
    await tabB.store.initialize()
    await tabB.store.logout()
    assert.equal(tabA.store.getState().status, AUTH_STATUS.expired)
    assert.deepEqual(edits, ['suspended'])
    loginAs = sara
    assert.equal(await tabA.store.reauthenticate({ identifier: 'sara', password: 'x' }), false)
    assert.equal(tabA.store.getState().user.id, ALI.id)
    assert.deepEqual(edits, ['suspended'], 'the other user never touched the preserved edits')
    loginAs = ALI
    assert.equal(await tabA.store.reauthenticate({ identifier: 'ali', password: 'x' }), true)
    assert.deepEqual(edits, ['suspended', 'resumed'])
    tabA.stop()
    tabB.stop()
  })
})

// ------------------------------------------------------------------ HTTP mode: the real adapter, the real contract server

describe('HTTP mode (contract server): logout in one tab, the shared refresh cookie, and session isolation', () => {
  let contract
  let running
  before(async () => {
    contract = createContractServer({ leaseMs: 60_000 })
    running = await contract.listen(0)
  })
  after(() => running.close())

  // Two tabs = two in-memory tokens and two stores, ONE cookie jar (the browser's HttpOnly refresh cookie).
  function twoTabs(hub, { unsaved = () => false, work } = {}) {
    const jar = withCookies()
    const make = (name, hasUnsavedWork) => {
      const memory = { token: null }
      let refreshHandler = null
      let store = null
      const sent = []
      const client = createApiClient({
        baseUrl: running.url,
        fetchImpl: (url, init) => (sent.push(`${init?.method ?? 'GET'} ${new URL(url).pathname}`), jar(url, init)),
        credentials: 'include',
        getAccessToken: () => memory.token,
        onUnauthorized: () => store?.expireSession(),
        refreshSession: () => (refreshHandler ? refreshHandler() : Promise.resolve(false)),
        canSend: () => canSendProtectedRequests(store.getState()),
      })
      const auth = createHttpAuthService({ client, registerRefresh: (handler) => (refreshHandler = handler), setToken: (token) => (memory.token = token), clearToken: () => (memory.token = null) })
      const channel = createAuthChannel({ BroadcastChannelImpl: hub.FakeBroadcastChannel, tabId: name })
      store = createAuthStore(auth, { channel, hasUnsavedWork, ...(work ? { work } : {}) })
      return { memory, store, client, sent, stop: store.connect() }
    }
    return { jar, one: make('one', unsaved), two: make('two', () => false) }
  }

  test('logout in tab one: the server revokes the refresh cookie ONCE; tab two ends locally with NO request of its own and can no longer call protected endpoints', async () => {
    const hub = createHub()
    const { one, two } = twoTabs(hub)
    await one.store.login({ identifier: 'employee', password: 'fixture-employee' })
    await two.store.initialize() // restores through the shared cookie
    assert.equal(two.store.getState().status, AUTH_STATUS.authenticated)
    const before = two.sent.length
    await one.store.logout()
    assert.equal(two.store.getState().status, AUTH_STATUS.unauthenticated)
    assert.equal(two.store.getState().error, LOGGED_OUT_ELSEWHERE)
    assert.equal(two.memory.token, null, 'the token was forgotten')
    assert.equal(two.sent.length, before, 'the receiving tab made no request (no duplicate logout)')
    assert.equal(one.sent.filter((entry) => entry === 'POST /api/v1/auth/logout').length, 1)
    await two.client.get('/documents').then(() => assert.fail('a protected call went through'), (error) => assert.equal(error.code, 'UNAUTHORIZED'))
    assert.equal(two.sent.length, before)
    // the revocation is the SERVER's: even the old cookie cannot restore a session now
    const reopened = twoTabs(createHub()).one
    await reopened.store.initialize()
    assert.equal(reopened.store.getState().status, AUTH_STATUS.unauthenticated)
    one.stop()
    two.stop()
  })

  test('a tab with unsaved edits survives the other tab\'s logout as an EXPIRED tab (Decision 51), and the same user can sign in again', async () => {
    const hub = createHub()
    const events = []
    const work = { suspend: () => events.push('suspend'), revalidate: async () => ({ ok: true }), resume: () => events.push('resume'), block: () => {}, discard: () => events.push('discard') }
    const jar = twoTabs(hub, { work })
    // tab two is the one with unsaved work in this scenario
    const { one } = jar
    const second = (() => {
      const memory = { token: null }
      let refreshHandler = null
      let store = null
      const client = createApiClient({ baseUrl: running.url, fetchImpl: jar.jar, credentials: 'include', getAccessToken: () => memory.token, onUnauthorized: () => store?.expireSession(), refreshSession: () => (refreshHandler ? refreshHandler() : Promise.resolve(false)), canSend: () => canSendProtectedRequests(store.getState()) })
      const auth = createHttpAuthService({ client, registerRefresh: (handler) => (refreshHandler = handler), setToken: (token) => (memory.token = token), clearToken: () => (memory.token = null) })
      store = createAuthStore(auth, { channel: createAuthChannel({ BroadcastChannelImpl: hub.FakeBroadcastChannel, tabId: 'two-unsaved' }), hasUnsavedWork: () => true, work })
      return { memory, store, stop: store.connect() }
    })()
    await one.store.login({ identifier: 'employee', password: 'fixture-employee' })
    await second.store.initialize()
    await one.store.logout()
    assert.equal(second.store.getState().status, AUTH_STATUS.expired)
    assert.equal(second.memory.token, null)
    assert.deepEqual(events, ['suspend'])
    assert.equal(await second.store.reauthenticate({ identifier: 'employee', password: 'fixture-employee' }), true)
    assert.deepEqual(events, ['suspend', 'resume'])
    one.stop()
    one.sent.length = 0
    second.stop()
  })
})
