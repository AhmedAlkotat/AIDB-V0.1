// DEVELOPMENT-ONLY store of the mock guest sessions (Batch 2, guest demonstration mode). Like the rest of src/dev/ it is reachable only
// through `import.meta.env.DEV` branches and is not part of production bundles.
//
// Guest sessions are deliberately NOT accounts: they live here, never in the mock account store, so the employee directory can never list
// one, an Admin can never edit one, and none can become an employee. A session is { id, createdAt, expiresAt }; its documents are owned by
// `guestOwnerId(id)` (domain/guest/guest.js). The records live in this tab's sessionStorage only, so closing the tab drops them as well.

import { guestExpiry } from '../domain/guest/guest.js'

export const MOCK_GUESTS_KEY = 'aidp.dev.mockGuestSessions'

let counter = 0
const defaultGenerateId = () => `${Date.now().toString(36)}${(++counter).toString(36)}${Math.random().toString(36).slice(2, 8)}`

export function createMockGuestStore({ storage = globalThis.sessionStorage, now = () => new Date(), generateId = defaultGenerateId } = {}) {
  let sessions = null

  function load() {
    if (sessions) return sessions
    try {
      const parsed = JSON.parse(storage?.getItem(MOCK_GUESTS_KEY) ?? 'null')
      if (Array.isArray(parsed)) sessions = parsed
    } catch {
      // Unreadable: start empty.
    }
    sessions ??= []
    return sessions
  }
  function save() {
    try {
      storage?.setItem(MOCK_GUESTS_KEY, JSON.stringify(sessions))
    } catch {
      // Storage full or unavailable: the sessions simply live in memory.
    }
  }

  return {
    create({ sessionMinutes }) {
      const createdAt = now().toISOString()
      const session = { id: generateId(), createdAt, expiresAt: guestExpiry(createdAt, sessionMinutes) }
      load().push(session)
      save()
      return { ...session }
    },
    find(id) {
      const session = load().find((candidate) => candidate.id === id)
      return session ? { ...session } : null
    },
    list: () => load().map((session) => ({ ...session })),
    remove(id) {
      sessions = load().filter((session) => session.id !== id)
      save()
    },
    reset() {
      sessions = []
      save()
    },
  }
}

let shared = null

export function getMockGuestStore() {
  shared ??= createMockGuestStore()
  return shared
}
