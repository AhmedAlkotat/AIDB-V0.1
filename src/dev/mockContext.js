// DEVELOPMENT-ONLY context every mock administration service shares: the session storage (who is
// signed in), the mock accounts, the mock system state, the temporary document store, the clock
// and the simulated latency. Tests inject their own pieces.
//
// It also plays the SERVER's authorization: `requireUser()` / `requireAdmin()` read the mock
// session marker (written by mockAuthService) and refuse callers who may not do something, as
// the real backend must (the frontend's role checks are only interface shaping).

import { INSTITUTIONAL_ROLES, USER_ROLES } from '../constants/roles.js'
import { guestOwnerId, GUEST_END_REASON, isGuestSessionActive } from '../domain/guest/guest.js'
import { normalizeSettings } from '../domain/settings/settings.js'
import { EMPLOYEE_STATUS } from '../domain/employee/employee.js'
import { shouldRecord, dropExpiredEntries } from '../domain/audit/audit.js'
import { documentStore } from '../services/documentStore.js'
import { SYSTEM_ERROR, SystemError } from '../services/systemErrors.js'
import { persistDocumentStore } from './mockStorePersistence.js'
import { getMockAccountStore, MOCK_SESSION_KEY } from './mockAccountStore.js'
import { getMockGuestStore } from './mockGuestStore.js'
import { getMockSystemState } from './mockSystemState.js'

const wait = (ms) => (ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve())

export function createMockContext({
  storage = globalThis.sessionStorage,
  latencyMs = 250,
  accountStore = getMockAccountStore(),
  guestStore = getMockGuestStore(),
  system = getMockSystemState(),
  documents = documentStore,
  now = () => new Date(),
} = {}) {
  const guestSettings = () => normalizeSettings(system.read().settings).guest

  // Batch 2: ends a guest session AND deletes everything it owned (documents with their originals, results and versions, notifications),
  // whatever the reason. Work that is still being processed is stopped safely by the queue (the store tells it that the documents are gone,
  // decision 45); the session record is removed so the same identity can never be used again. Only a counted, content-free audit entry stays.
  function cleanupGuestSession(session, reason) {
    const ownerId = guestOwnerId(session.id)
    const removedDocuments = documents.removeOwnedBy(ownerId)
    system.update((draft) => {
      draft.notifications = draft.notifications.filter((notification) => notification.ownerId !== ownerId)
    })
    guestStore.remove(session.id)
    context.recordAudit({ category: 'authentication', action: 'guestSessionEnded', subject: `${reason}:${removedDocuments}` })
    return { removedDocuments }
  }

  // The guest session named by the session marker, or null. An EXPIRED session, or one whose mode the Admin switched off, is cleaned up
  // here, at the first request that meets it (and by the sweep below): the data does not outlive the session.
  function currentGuest(marker) {
    const session = guestStore.find(marker.guestSessionId)
    if (!session) return null
    if (!isGuestSessionActive(session, now())) {
      cleanupGuestSession(session, GUEST_END_REASON.expired)
      return null
    }
    if (!guestSettings().enabled) {
      cleanupGuestSession(session, GUEST_END_REASON.disabledByAdmin)
      return null
    }
    return { id: guestOwnerId(session.id), displayName: 'ضيف تجريبي', role: USER_ROLES.guest, guestSessionId: session.id, expiresAt: session.expiresAt }
  }

  const readMarker = () => {
    try {
      return JSON.parse(storage?.getItem(MOCK_SESSION_KEY) ?? 'null')
    } catch {
      return null
    }
  }

  // The signed-in, active account (or guest session), or null.
  function currentActor() {
    const marker = readMarker()
    if (marker?.guestSessionId) return currentGuest(marker)
    const account = accountStore.findByIdentifier(marker?.identifier)
    return account && account.status === EMPLOYEE_STATUS.active ? { id: account.id, displayName: account.displayName, role: account.role } : null
  }

  const notifyListeners = new Set()

  const context = {
    storage,
    accountStore,
    guestStore,
    cleanupGuestSession,
    guestSettings,
    // True while this browser tab's session is a guest session (even one that has just ended): the services then answer ONLY what the guest owns.
    hasGuestMarker: () => Boolean(readMarker()?.guestSessionId),
    // Every guest session that is over (expired, or guest mode switched off) is ended and its data deleted.
    sweepGuestSessions() {
      for (const session of guestStore.list()) {
        if (!isGuestSessionActive(session, now())) cleanupGuestSession(session, GUEST_END_REASON.expired)
        else if (!guestSettings().enabled) cleanupGuestSession(session, GUEST_END_REASON.disabledByAdmin)
      }
    },
    system,
    documents,
    now,
    latencyMs,
    wait: () => wait(latencyMs),
    currentActor,
    requireUser() {
      const actor = currentActor()
      // A guest session that ended (expired, signed out elsewhere, mode switched off) reads as 'the session is over', never as a plain refusal.
      if (!actor && readMarker()?.guestSessionId) throw new SystemError(SYSTEM_ERROR.unauthenticated)
      if (!actor) throw new SystemError(SYSTEM_ERROR.forbidden)
      return actor
    },
    // Institutional data (templates ...) is for employees and the Admin only: a guest is refused HERE, in the service, not merely hidden.
    requireInstitutionalUser() {
      const actor = currentActor()
      if (!actor || !INSTITUTIONAL_ROLES.includes(actor.role)) throw new SystemError(SYSTEM_ERROR.forbidden)
      return actor
    },
    requireAdmin() {
      const actor = currentActor()
      if (!actor || actor.role !== USER_ROLES.orgAdmin) throw new SystemError(SYSTEM_ERROR.forbidden)
      return actor
    },
    // Runs an operation after the simulated latency, for an authorized caller.
    async run(authorize, operation) {
      await wait(latencyMs)
      return operation(authorize())
    },

    // Appends an audit entry unless its category is switched off, and drops entries older than
    // the retention period. Never stores a password or document content.
    recordAudit({ category, action, actor = null, subject = '', outcome = 'success' }) {
      system.update((draft) => {
        if (!shouldRecord(draft.settings.audit, category)) return
        draft.seq += 1
        draft.audit.push({
          id: `aud-${draft.seq}`,
          at: now().toISOString(),
          category,
          action,
          actorId: actor?.id ?? null,
          actorName: actor?.displayName ?? null,
          subject: String(subject),
          outcome,
        })
        draft.audit = dropExpiredEntries(draft.audit, draft.settings.audit.retentionDays, now())
      })
    },

    // Adds a notification (readBy starts empty) and tells whoever listens (the bell refreshes at once).
    notify(notification) {
      system.update((draft) => {
        draft.seq += 1
        draft.notifications.push({ id: `ntf-${draft.seq}`, createdAt: now().toISOString(), readBy: {}, params: {}, ...notification })
      })
      for (const listener of notifyListeners) listener()
    },
    onNotify(listener) {
      notifyListeners.add(listener)
      return () => notifyListeners.delete(listener)
    },
  }
  return context
}

let shared = null

// The context the whole dev session shares (created on first use).
export function getMockContext() {
  if (!shared) {
    shared = createMockContext()
    // The simulated server keeps its documents for the life of this browser tab, so a reload shows what was saved (src/dev/mockStorePersistence.js).
    persistDocumentStore(shared.documents)
  }
  return shared
}
