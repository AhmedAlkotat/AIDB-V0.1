// Cross-tab logout signal (Q-A5 / Q-G11): tabs of the SAME application on the SAME browser origin learn that the user signed out
// in another tab, so they do not go on showing protected screens until their next request fails.
//
// WHAT IT IS NOT. It is a convenience signal for the interface and nothing more:
//   - it does not replace the Backend's session revocation (the tab that logs out still asks the server to revoke the refresh
//     token; that is what actually ends the session for the other tabs' next refresh, and for every other browser or device);
//   - it does not reach other browsers, other profiles, other devices or other origins (BroadcastChannel is same-origin and
//     same-browser-profile by design). Logging out here does NOT log out anywhere else, and this module makes no such claim.
//
// WHAT IT CARRIES. One constant message `{ app, v, type: 'logout', tabId }`: no user, no token, no credential, no document
// content, no error text. A receiving tab ignores anything else (a malformed or foreign message is never trusted).
//
// LOOPS AND DUPLICATES. Receiving a logout never broadcasts again and never asks the server to log out a second time (the sender
// already did). A tab ignores its own messages. Unsupported environments (no BroadcastChannel, or one that throws) get a safe no-op
// channel: logout then simply works per tab, as before.

const CHANNEL_NAME = 'aidp.auth.v1'
const APP_TAG = 'aidp'
const VERSION = 1

const randomTabId = () => {
  try {
    return globalThis.crypto?.randomUUID?.() ?? `tab-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`
  } catch {
    return `tab-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`
  }
}

export const NO_CHANNEL = Object.freeze({
  isSupported: false,
  announceLogout() {},
  subscribe: () => () => {},
})

// `BroadcastChannelImpl` and `tabId` exist for tests.
export function createAuthChannel({ name = CHANNEL_NAME, BroadcastChannelImpl = globalThis.BroadcastChannel, tabId = randomTabId() } = {}) {
  if (typeof BroadcastChannelImpl !== 'function') return NO_CHANNEL

  const handlers = new Set()
  let channel = null

  function onMessage(event) {
    const data = event?.data
    if (!data || typeof data !== 'object') return
    if (data.app !== APP_TAG || data.v !== VERSION || data.type !== 'logout') return
    if (data.tabId === tabId) return // own message
    for (const handler of [...handlers]) {
      try {
        handler()
      } catch {
        // One failing listener must not stop the others.
      }
    }
  }

  function open() {
    if (channel) return channel
    try {
      channel = new BroadcastChannelImpl(name)
      channel.onmessage = onMessage
    } catch {
      channel = null
    }
    return channel
  }

  function closeIfIdle() {
    if (channel && handlers.size === 0) {
      try {
        channel.onmessage = null
        channel.close()
      } catch {
        // Already closed.
      }
      channel = null
    }
  }

  return {
    isSupported: true,

    // Tells the other tabs that THIS tab signed out. Never throws.
    announceLogout() {
      const target = open()
      if (!target) return
      try {
        target.postMessage({ app: APP_TAG, v: VERSION, type: 'logout', tabId })
      } catch {
        // Nothing to do: logout already worked locally.
      }
      closeIfIdle()
    },

    // Calls `handler()` (no arguments: the message carries nothing) when ANOTHER tab signed out. Returns the unsubscribe function,
    // which also closes the channel when nobody listens any more (no leaked listener).
    subscribe(handler) {
      handlers.add(handler)
      open()
      return () => {
        handlers.delete(handler)
        closeIfIdle()
      }
    },
  }
}
