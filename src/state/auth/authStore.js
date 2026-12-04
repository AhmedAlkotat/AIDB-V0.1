// Centralized authentication state, independent of React (so it can be tested without a
// browser; AuthProvider connects it to the component tree).
//
// status:
//   'initializing'    looking for an existing session (protected pages wait)
//   'authenticated'   `user` is set
//   'expired'         DECISION 51: authentication ended (HTTP 401 the refresh could not fix, or a logout signalled by another
//                     tab) while the user has UNSAVED document edits. The document is hidden, every protected request is
//                     refused, the edits wait in the MEMORY of their review session (nowhere else) and `user` keeps only the
//                     identity of who owns them. `recovery` says where the recovery is (see below).
//   'unauthenticated' no session; `error` may explain why (a failed login, an ended session)
//   'failed'          the existing session could not be checked (e.g. the server is
//                     unreachable): the user may retry; we do not pretend to be signed out
//
// state: { status, user, error, isSubmitting, sessionExpiring, recovery }
//   `error`           a code from AUTH_ERROR, 'sessionExpired' (the server said the session is no longer valid),
//                     'loggedOutElsewhere' (another tab signed out) or 'sessionUserMismatch'.
//   `sessionExpiring` true exactly while status is 'expired' (kept for the screens that only need the flag).
//   `recovery`        null, or while 'expired':  { phase: 'reauth' | 'revalidating' | 'blocked', reason, canViewReadOnly }
//        reauth        waiting for the SAME user (compared by id, never by display name) to sign in again
//        revalidating  signed in again; account, permissions, document access, revision and edit lock are being re-checked
//                      before anything may be edited or saved again
//        blocked       the re-check failed (`reason`, REVALIDATION_REASON): the edits are still preserved in memory; the user can
//                      try again, look at them read-only (`canViewReadOnly`) or sign out and discard them
//
// Authentication validity is never extended because work is unsaved: there is no timer here, no lifetime and no deadline. The
// edits are never discarded except by the user's own explicit sign-out.

import { AUTH_ERROR, AuthError } from '../../services/authErrors.js'
import { NO_CHANNEL } from './authChannel.js'
import {
  blockUnsavedWork,
  discardUnsavedWork,
  hasUnsavedWork as defaultHasUnsavedWork,
  resumeUnsavedWork,
  revalidateUnsavedWork,
  REVALIDATION_REASON,
  suspendUnsavedWork,
} from './unsavedWork.js'

export const SESSION_EXPIRED = 'sessionExpired'
export const SESSION_USER_MISMATCH = 'sessionUserMismatch'
export const LOGGED_OUT_ELSEWHERE = 'loggedOutElsewhere'
// Batch 2: a guest session ended (it expired, or the Admin switched guest mode off). Its data is DELETED, so there is nothing to sign back in to.
export const GUEST_SESSION_ENDED = 'guestSessionEnded'

export const AUTH_STATUS = Object.freeze({
  initializing: 'initializing',
  authenticated: 'authenticated',
  expired: 'expired',
  unauthenticated: 'unauthenticated',
  failed: 'failed',
})

export const RECOVERY_PHASE = Object.freeze({
  reauth: 'reauth',
  revalidating: 'revalidating',
  blocked: 'blocked',
})

const errorCodeOf = (error) => (error instanceof AuthError ? error.code : AUTH_ERROR.unknown)

// True when the previous user's data must be removed: someone WAS signed in and now
// nobody, or somebody else, is. (Restoring a session on startup is not a change.)
export function shouldClearSessionData(previousUser, nextUser) {
  return previousUser !== null && previousUser !== undefined && previousUser.id !== nextUser?.id
}

// Whether protected requests may leave the browser: while authenticated, and during the re-check that follows a successful
// re-authentication (it needs them). Everything else is refused before the network is touched (apiClient `canSend`).
export function canSendProtectedRequests(state) {
  return state.status === AUTH_STATUS.authenticated || (state.status === AUTH_STATUS.expired && state.recovery?.phase === RECOVERY_PHASE.revalidating)
}

// `work` is the registry of unsaved work (unsavedWork.js); a test passes its own. `hasUnsavedWork` is the older way to inject only
// the question. `channel` is the cross-tab signal (authChannel.js); without one every tab is independent.
// `onStateChange(state, previous)` (optional) is called SYNCHRONOUSLY for every change, BEFORE any listener (so before any render) sees it. The application uses it to
// wipe the local document data at the right moments (state/auth/sessionData.js).
export function createAuthStore(service, { hasUnsavedWork = defaultHasUnsavedWork, work = {}, channel = NO_CHANNEL, onStateChange = null } = {}) {
  const registry = {
    suspend: suspendUnsavedWork,
    revalidate: revalidateUnsavedWork,
    resume: resumeUnsavedWork,
    block: blockUnsavedWork,
    discard: discardUnsavedWork,
    ...work,
  }
  let state = { status: AUTH_STATUS.initializing, user: null, error: null, isSubmitting: false, sessionExpiring: false, recovery: null }
  let initialization = null
  // Bumped whenever the session changes, so a slow answer for an older request is ignored.
  let epoch = 0
  // Who signed in again during a recovery (their id equals the id of the user who owns the edits).
  let reauthenticatedUser = null
  const listeners = new Set()

  function setState(patch) {
    const previous = state
    state = { ...state, ...patch }
    onStateChange?.(state, previous)
    for (const listener of listeners) listener()
  }

  // Authentication is over locally: the token is forgotten (no server call: either the server said it, or another tab did the
  // logout). Unsaved edits stay in memory with their review session.
  function endLocalAuthentication() {
    try {
      service.endLocalSession?.()
    } catch {
      // Nothing more can be done: the gate keeps every protected request closed anyway.
    }
  }

  // Authentication expired while edits are unsaved (Decision 51): hide, suspend, refuse, ask for the same user.
  function enterExpired(error) {
    epoch += 1
    reauthenticatedUser = null
    registry.suspend()
    endLocalAuthentication()
    setState({ status: AUTH_STATUS.expired, error, isSubmitting: false, sessionExpiring: true, recovery: { phase: RECOVERY_PHASE.reauth, reason: null, canViewReadOnly: false } })
  }

  function endWithoutWork(error) {
    epoch += 1
    setState({ status: AUTH_STATUS.unauthenticated, user: null, error, isSubmitting: false, sessionExpiring: false, recovery: null })
  }

  // After a successful re-authentication of the SAME user: re-check everything before anything may be edited or saved again.
  async function revalidate(user) {
    const mine = epoch
    reauthenticatedUser = user
    setState({ recovery: { phase: RECOVERY_PHASE.revalidating, reason: null, canViewReadOnly: false }, isSubmitting: false, error: null })
    const outcome = await registry.revalidate({ user })
    if (mine !== epoch) return false // signed out (or expired again) while checking
    if (outcome.ok) {
      registry.resume()
      reauthenticatedUser = null
      setState({ status: AUTH_STATUS.authenticated, user, error: null, isSubmitting: false, sessionExpiring: false, recovery: null })
      return true
    }
    if (outcome.reason === REVALIDATION_REASON.sessionExpired) {
      // Authentication ended again while checking: back to the sign-in step, nothing was changed.
      endLocalAuthentication()
      reauthenticatedUser = null
      setState({ error: SESSION_EXPIRED, recovery: { phase: RECOVERY_PHASE.reauth, reason: null, canViewReadOnly: false } })
      return false
    }
    setState({ error: null, recovery: { phase: RECOVERY_PHASE.blocked, reason: outcome.reason, canViewReadOnly: outcome.canViewReadOnly === true } })
    return false
  }

  const store = {
    getState: () => state,

    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    // Looks for an existing session once; safe to call repeatedly (StrictMode).
    initialize() {
      if (!initialization) {
        const mine = epoch
        initialization = (async () => {
          try {
            const user = await service.restoreSession()
            if (mine !== epoch) return
            setState(user ? { status: AUTH_STATUS.authenticated, user, error: null } : { status: AUTH_STATUS.unauthenticated, user: null })
          } catch {
            if (mine !== epoch) return
            setState({ status: AUTH_STATUS.failed, user: null })
          }
        })()
      }
      return initialization
    },

    // Checks the session again after 'failed'.
    retryInitialize() {
      if (state.status !== AUTH_STATUS.failed) return initialization
      initialization = null
      setState({ status: AUTH_STATUS.initializing, error: null })
      return store.initialize()
    },

    // Listens to the other tabs of this browser (cross-tab logout). Returns the function that stops listening.
    connect() {
      return channel.subscribe(() => store.handleRemoteLogout())
    },

    // Resolves true when signed in. Failures are reported through `state.error`.
    async login({ identifier, password }) {
      // While authentication is expired there is exactly one way back in: the same user (see reauthenticate).
      if (state.status === AUTH_STATUS.expired) return store.reauthenticate({ identifier, password })
      if (state.isSubmitting || state.status === AUTH_STATUS.authenticated) return false
      if (String(identifier ?? '').trim() === '' || String(password ?? '') === '') {
        setState({ error: AUTH_ERROR.missingFields })
        return false
      }
      const mine = ++epoch
      setState({ isSubmitting: true, error: null })
      try {
        const user = await service.login({ identifier: String(identifier).trim(), password })
        if (mine !== epoch) return false
        setState({ status: AUTH_STATUS.authenticated, user, error: null, isSubmitting: false })
        return true
      } catch (error) {
        if (mine !== epoch) return false
        setState({ status: AUTH_STATUS.unauthenticated, user: null, error: errorCodeOf(error), isSubmitting: false })
        return false
      }
    },

    // The user's own explicit sign-out. The user is signed out locally even when the server could not be told. From the 'expired'
    // state this is also the explicit choice to give the preserved edits up. The other tabs of this browser are told once.
    // Batch 2: starts a temporary guest session (no credentials). The same rules as a sign-in: one at a time, nothing while signed in.
    async loginAsGuest() {
      if (state.isSubmitting || state.status === AUTH_STATUS.authenticated || typeof service.loginAsGuest !== 'function') return false
      const mine = ++epoch
      setState({ isSubmitting: true, error: null })
      try {
        const user = await service.loginAsGuest()
        if (mine !== epoch) return false
        setState({ status: AUTH_STATUS.authenticated, user, error: null, isSubmitting: false })
        return true
      } catch (error) {
        if (mine !== epoch) return false
        setState({ status: AUTH_STATUS.unauthenticated, user: null, error: errorCodeOf(error), isSubmitting: false })
        return false
      }
    },

    async logout() {
      if (state.status !== AUTH_STATUS.authenticated && state.status !== AUTH_STATUS.expired) return
      const wasExpired = state.status === AUTH_STATUS.expired
      epoch += 1
      reauthenticatedUser = null
      if (wasExpired) registry.discard()
      setState({ status: AUTH_STATUS.unauthenticated, user: null, error: null, isSubmitting: false, sessionExpiring: false, recovery: null })
      channel.announceLogout()
      try {
        await service.logout()
      } catch {
        // Nothing more to do: the local session is already gone.
      }
    },

    // Another tab of this browser signed out. NOT a logout request: the other tab already asked the server, so this one only ends
    // its own local authentication (no server call, no new broadcast: no loop, no duplicate). With unsaved work the Decision 51
    // behaviour applies and the content stays hidden and preserved; without it the session simply ends.
    handleRemoteLogout() {
      switch (state.status) {
        case AUTH_STATUS.authenticated:
          if (hasUnsavedWork()) enterExpired(LOGGED_OUT_ELSEWHERE)
          else {
            endLocalAuthentication()
            endWithoutWork(LOGGED_OUT_ELSEWHERE)
          }
          return
        case AUTH_STATUS.expired:
          // The credentials obtained so far were revoked by that logout: back to the sign-in step (the edits stay).
          epoch += 1
          reauthenticatedUser = null
          endLocalAuthentication()
          setState({ error: LOGGED_OUT_ELSEWHERE, isSubmitting: false, recovery: { phase: RECOVERY_PHASE.reauth, reason: null, canViewReadOnly: false } })
          return
        case AUTH_STATUS.initializing:
        case AUTH_STATUS.failed:
          // A session check that may still answer "signed in" must not win over a logout that just happened.
          endLocalAuthentication()
          endWithoutWork(null)
          return
        default:
      }
    },

    // The server rejected our credentials (HTTP 401) while signed in.
    expireSession() {
      if (state.status !== AUTH_STATUS.authenticated) return
      // A guest session cannot be signed back into: its data was deleted with it. Nothing is preserved or revalidated; the visitor is told so.
      if (state.user?.role === 'guest') {
        registry.discard()
        epoch += 1
        setState({ status: AUTH_STATUS.unauthenticated, user: null, error: GUEST_SESSION_ENDED, isSubmitting: false, sessionExpiring: false, recovery: null })
        Promise.resolve(service.logout()).catch(() => {})
        return
      }
      // Decision 51: authentication is over NOW. Unsaved edits are preserved in memory behind the sign-in step; nothing is kept
      // visible and nothing is extended because work is unsaved.
      if (hasUnsavedWork()) {
        enterExpired(SESSION_EXPIRED)
        return
      }
      epoch += 1
      setState({ status: AUTH_STATUS.unauthenticated, user: null, error: SESSION_EXPIRED, isSubmitting: false, sessionExpiring: false, recovery: null })
      Promise.resolve(service.logout()).catch(() => {})
    },

    // While authentication is expired: signs in again. Only the SAME user (the same stable id, not a display name) may recover the
    // preserved edits: another user's credentials are refused and that session is ended again, so nobody can see or inherit
    // this user's work. On success the account, permissions, document access, revision and edit lock are re-checked before
    // anything is shown or saved again. Resolves true when the session is fully usable again.
    async reauthenticate({ identifier, password }) {
      if (state.status !== AUTH_STATUS.expired || state.recovery?.phase !== RECOVERY_PHASE.reauth || state.isSubmitting) return false
      if (String(identifier ?? '').trim() === '' || String(password ?? '') === '') {
        setState({ error: AUTH_ERROR.missingFields })
        return false
      }
      const mine = ++epoch
      setState({ isSubmitting: true, error: null })
      let user
      try {
        user = await service.login({ identifier: String(identifier).trim(), password })
      } catch (error) {
        if (mine !== epoch) return false
        setState({ isSubmitting: false, error: errorCodeOf(error) }) // wrong password, disabled account, server unreachable ...
        return false
      }
      if (mine !== epoch) {
        // The user signed out (or another tab did) while the sign-in was under way: that new session must not survive.
        Promise.resolve(service.logout()).catch(() => {})
        return false
      }
      if (user?.id !== state.user?.id) {
        Promise.resolve(service.logout()).catch(() => {})
        setState({ isSubmitting: false, error: SESSION_USER_MISMATCH })
        return false
      }
      return revalidate(user)
    },

    // After a failed re-check ("blocked"): checks again with the credentials the user already gave (e.g. the other editor left,
    // the connection is back). Never asks for the password again.
    async retryRevalidation() {
      if (state.status !== AUTH_STATUS.expired || state.recovery?.phase !== RECOVERY_PHASE.blocked || !reauthenticatedUser) return false
      epoch += 1
      return revalidate(reauthenticatedUser)
    },

    // After a failed re-check the user may look at the preserved edits READ-ONLY (they can be copied or compared; nothing can be edited,
    // saved or approved until a later check succeeds or they discard them). Only offered when `canViewReadOnly`.
    keepEditsReadOnly() {
      if (state.status !== AUTH_STATUS.expired || state.recovery?.phase !== RECOVERY_PHASE.blocked || !state.recovery.canViewReadOnly || !reauthenticatedUser) return false
      const reason = state.recovery.reason
      const user = reauthenticatedUser
      reauthenticatedUser = null
      epoch += 1
      registry.block(reason)
      setState({ status: AUTH_STATUS.authenticated, user, error: null, isSubmitting: false, sessionExpiring: false, recovery: null })
      return true
    },

    clearError() {
      if (state.error !== null) setState({ error: null })
    },
  }
  return store
}
