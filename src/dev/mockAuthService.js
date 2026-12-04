// DEVELOPMENT-ONLY mock authentication, so both roles can be tried before the backend
// exists. It is imported by services/authService.js and used only inside its
// `import.meta.env.DEV` branch, so it is not part of production bundles (checked by
// searching the built files).
//
// Do NOT reuse these accounts or passwords anywhere real. Nothing here is secure: the
// "session" is a marker in sessionStorage so a reload keeps you signed in during
// development. That is NOT the JWT storage strategy, which is still to be agreed.
//
// The accounts live in the shared mock account store (mockAccountStore.js), which the mock
// employee management also writes to: a deactivated account cannot sign in or restore a
// session, a changed password applies to the next sign-in, a new employee can sign in.

import { USER_ROLES } from '../constants/roles.js'
import { EMPLOYEE_STATUS } from '../domain/employee/employee.js'
import { GUEST_END_REASON, guestOwnerId, isGuestSessionActive } from '../domain/guest/guest.js'
import { AUTH_ERROR, AuthError } from '../services/authErrors.js'
import { getMockAccounts, getMockAccountStore, MOCK_SESSION_KEY } from './mockAccountStore.js'
import { getMockContext } from './mockContext.js'

export { getMockAccounts, MOCK_SESSION_KEY }

const wait = (ms) => (ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve())

const toUser = (account) => ({ id: account.id, displayName: account.displayName, role: account.role })
// A guest session is a temporary identity, never an account (see mockGuestStore.js). `session.expiresAt` is informational for the interface.
const toGuestUser = (actor) => ({ id: actor.id, displayName: actor.displayName, role: USER_ROLES.guest, session: { expiresAt: actor.expiresAt } })

// `storage`: where the dev session marker lives (default sessionStorage when it exists).
// `latencyMs`: simulated server delay, so loading states are visible.
// `accountStore`: the shared mock accounts (injectable for tests).
// `context`: the shared mock administration context, used to write the audit log and to reset the
// simulated system data (injectable for tests).
export function createMockAuthService({ storage = globalThis.sessionStorage, latencyMs = 250, accountStore = getMockAccountStore(), context = getMockContext() } = {}) {
  const readMarker = () => {
    try {
      return JSON.parse(storage?.getItem(MOCK_SESSION_KEY) ?? 'null')
    } catch {
      return null
    }
  }

  return {
    // The login page offers to fill these in (the original accounts only; a password the Admin
    // has changed since is no longer valid, see resetDevData). Never includes anything for
    // production.
    devAccounts: Object.freeze(getMockAccounts().filter((account) => !account.disabled).map(({ identifier, password, user }) => ({ identifier, password, role: user.role }))),

    // Development helper: forget every account change and start from the original accounts.
    async resetDevData() {
      accountStore.reset()
      context.system.reset()
      storage?.removeItem(MOCK_SESSION_KEY)
    },

    // Batch 2: is the guest entry offered? (public: the login page asks before anybody is signed in.)
    async getGuestAvailability() {
      await wait(latencyMs)
      context.sweepGuestSessions()
      const { enabled, sessionMinutes } = context.guestSettings()
      return { enabled, sessionMinutes }
    },

    // Batch 2: starts a temporary, isolated demonstration session. Refused while the Admin has guest mode off. No credential is involved and
    // no account is created: the session is only a marker plus a record in the guest store.
    async loginAsGuest() {
      await wait(latencyMs)
      context.sweepGuestSessions()
      const guest = context.guestSettings()
      if (!guest.enabled) throw new AuthError(AUTH_ERROR.guestDisabled)
      const session = context.guestStore.create({ sessionMinutes: guest.sessionMinutes })
      storage?.setItem(MOCK_SESSION_KEY, JSON.stringify({ guestSessionId: session.id }))
      context.recordAudit({ category: 'authentication', action: 'guestSessionStarted', subject: `${guest.sessionMinutes}m` })
      return toGuestUser({ id: guestOwnerId(session.id), displayName: 'ضيف تجريبي', expiresAt: session.expiresAt })
    },

    async restoreSession() {
      await wait(latencyMs)
      const marker = readMarker()
      if (marker?.guestSessionId) {
        const actor = context.currentActor() // ends (and cleans up) a session that expired or whose mode was switched off
        return actor?.role === USER_ROLES.guest ? toGuestUser(actor) : null
      }
      const account = accountStore.findByIdentifier(readMarker()?.identifier)
      if (!account || account.status !== EMPLOYEE_STATUS.active) return null
      return toUser(account)
    },

    async login({ identifier, password } = {}) {
      await wait(latencyMs)
      const account = accountStore.findByIdentifier(identifier)
      // The audit log never holds a password: only the account name that was tried.
      const attempted = String(identifier ?? '').trim().slice(0, 64)
      if (!account || account.password !== password) {
        context.recordAudit({ category: 'authentication', action: 'loginFailed', subject: attempted, outcome: 'failure' })
        throw new AuthError(AUTH_ERROR.invalidCredentials)
      }
      if (account.status !== EMPLOYEE_STATUS.active) {
        context.recordAudit({ category: 'authentication', action: 'loginFailed', actor: toUser(account), subject: account.identifier, outcome: 'failure' })
        throw new AuthError(AUTH_ERROR.accountDisabled)
      }
      context.recordAudit({ category: 'authentication', action: 'loginSucceeded', actor: toUser(account), subject: account.identifier })
      // Only the account name is remembered, never the password.
      storage?.setItem(MOCK_SESSION_KEY, JSON.stringify({ identifier: account.identifier }))
      return toUser(account)
    },

    // Nothing is held in memory by the mock (the dev marker is per tab and is only removed by logout).
    endLocalSession() {},

    async logout() {
      // The session ends at once; only the (simulated) server answer takes time.
      // A GUEST session ending deletes everything it owned (Batch 2): documents, results, notifications.
      const marker = readMarker()
      if (marker?.guestSessionId) {
        const session = context.guestStore.find(marker.guestSessionId)
        if (session) context.cleanupGuestSession(session, isGuestSessionActive(session, context.now()) ? GUEST_END_REASON.signedOut : GUEST_END_REASON.expired)
      }
      storage?.removeItem(MOCK_SESSION_KEY)
      await wait(latencyMs)
    },
  }
}
