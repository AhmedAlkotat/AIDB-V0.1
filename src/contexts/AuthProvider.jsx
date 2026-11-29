import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { setRequestGate, setUnauthorizedHandler } from '../services/apiClient.js'
import { createAuthService } from '../services/authService.js'
import { createAuthChannel } from '../state/auth/authChannel.js'
import { canSendProtectedRequests, createAuthStore } from '../state/auth/authStore.js'
import { createSessionDataGuard } from '../state/auth/sessionData.js'
import { AuthContext } from './authContext.js'

// Holds the authentication state for the whole app. It must sit inside LanguageProvider
// and outside the router.
//
// - `service` (optional) replaces the authentication service, e.g. in tests.
// - `channel` (optional) replaces the cross-tab logout signal (state/auth/authChannel.js), e.g. in tests.
// - `onSessionEnded` wipes the local (in-memory) document data, so one user's data never reaches another user. It runs when a session ends by an
//   explicit sign-out or a logout in another tab, and when a DIFFERENT user is about to be signed in - synchronously, before anything renders for
//   them (state/auth/sessionData.js). With `keepDataOnExpiry` (the development simulation, whose documents ARE the in-memory store) an EXPIRY does
//   not wipe: saved data is still there when the same user signs in again. Without it (every real HTTP build) an expiry wipes as it always did.
export function AuthProvider({ children, service, channel, onSessionEnded, keepDataOnExpiry = false }) {
  const [{ store, guard, devAccounts, devReset }] = useState(() => {
    const authService = service ?? createAuthService()
    const guard = createSessionDataGuard({ keepOnExpiry: keepDataOnExpiry })
    return {
      guard,
      store: createAuthStore(authService, { channel: channel ?? createAuthChannel(), onStateChange: guard.onStateChange }),
      devAccounts: authService.devAccounts ?? null,
      devReset: authService.resetDevData?.bind(authService) ?? null,
    }
  })
  const state = useSyncExternalStore(store.subscribe, store.getState)

  useEffect(() => {
    store.initialize()
  }, [store])

  // A logout in another tab of this browser ends this tab's authentication too (no server call, no new broadcast).
  useEffect(() => store.connect(), [store])

  // Decision 51: while authentication is expired no protected request leaves the browser (the client refuses it before the network).
  useEffect(() => setRequestGate(() => canSendProtectedRequests(store.getState())), [store])

  // A 401 from any API call means the session is over.
  useEffect(() => setUnauthorizedHandler(() => store.expireSession()), [store])

  useEffect(() => {
    guard.setClear(onSessionEnded)
  }, [guard, onSessionEnded])
  // A session that ended in a way that must wipe the local data is wiped HERE, after the screens of that session unmounted (they store their pending
  // edits while unmounting). The wipe for a DIFFERENT user happens earlier and synchronously, inside the store.
  useEffect(() => {
    guard.afterRender()
  }, [guard, state.user, state.status, state.error])

  const value = useMemo(
    () => ({
      ...state,
      login: store.login,
      logout: store.logout,
      reauthenticate: store.reauthenticate,
      // Exactly what an HTTP 401 does. Used only by the development simulation tools (components/review/MockTools.jsx), which have no server to
      // reject the session.
      expireSession: store.expireSession,
      retryRevalidation: store.retryRevalidation,
      keepEditsReadOnly: store.keepEditsReadOnly,
      clearError: store.clearError,
      retryInitialize: store.retryInitialize,
      devAccounts,
      devReset,
    }),
    [state, store, devAccounts, devReset],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
