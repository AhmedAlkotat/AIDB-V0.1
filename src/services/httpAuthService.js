// The HTTP adapter of the authentication service (see authService.js). PROPOSED CONTRACT, NOT AGREED
// (docs/api/openapi.draft.yaml, tag `auth`; open questions Q-A1 ... Q-A8 in docs/api/questions.md).
//
// Token model implemented (decision D7, the PROPOSAL that the Backend has not confirmed):
//   - the ACCESS token is returned in the JSON body and kept in MEMORY ONLY (apiClient.setAccessToken). It is never
//     written to localStorage, sessionStorage or a cookie by the frontend, and never logged or put in an error;
//   - the REFRESH token is an HttpOnly cookie that the BROWSER holds: JavaScript cannot read it;
//   - a reload starts without a token: restoreSession() exchanges the cookie for a new access token;
//   - one HTTP 401 on any other call triggers ONE silent refresh (the same call) and, if that fails, the session ends
//     (apiClient + authStore; unsaved review work is kept, see state/auth/authStore.js).
//
// What this adapter never does: invent an endpoint, accept a credential locally, sign anybody in without the server's
// answer, or fall back to a simulation. The password only travels in the body of the login request; it is not stored
// and not part of any error.

import { API_ERROR, ApiError, apiClient as defaultClient, clearAccessToken, setAccessToken, setRefreshHandler } from './apiClient.js'
import { readErrorEnvelope, toAuthError } from './apiErrors.js'
import { AUTH_ERROR, AuthError } from './authErrors.js'
import { USER_ROLES } from '../constants/roles.js'

// The server's role names -> the frontend's roles (the ONLY place that maps them, Q-A7). An unknown role is refused: the
// frontend never guesses a privilege.
const ROLE_OF = Object.freeze({ employee: USER_ROLES.employee, admin: USER_ROLES.orgAdmin, guest: USER_ROLES.guest })

function toUser(dto) {
  const role = Object.hasOwn(ROLE_OF, dto?.role) ? ROLE_OF[dto.role] : null
  if (!dto || typeof dto.id !== 'string' || dto.id === '' || typeof dto.displayName !== 'string' || !role) {
    throw new AuthError(AUTH_ERROR.unknown, 'The server sent an invalid user.')
  }
  // A guest (Batch 2) also carries when its temporary session ends: informational for the interface, the server decides.
  if (role === USER_ROLES.guest) return { id: dto.id, displayName: dto.displayName, role, session: { expiresAt: typeof dto.session?.expiresAt === 'string' ? dto.session.expiresAt : null } }
  return { id: dto.id, displayName: dto.displayName, role }
}

// A session answer is { accessToken, expiresIn, user }. Nothing is accepted without a token.
function readSession(body) {
  if (!body || typeof body.accessToken !== 'string' || body.accessToken === '') throw new AuthError(AUTH_ERROR.unknown, 'The server sent no access token.')
  return { token: body.accessToken, user: toUser(body.user) }
}

// The login request is the only one whose 401 means "wrong credentials" and not "session over". Without an error envelope
// the HTTP status decides (401 -> invalidCredentials, 403 -> accountDisabled, as in the contract).
function toLoginError(error) {
  if (error instanceof AuthError) return error
  if (error instanceof ApiError && !readErrorEnvelope(error.details)) {
    if (error.code === API_ERROR.unauthorized) return new AuthError(AUTH_ERROR.invalidCredentials)
    if (error.code === API_ERROR.forbidden) return new AuthError(AUTH_ERROR.accountDisabled)
  }
  // Only the code goes any further: a transport message could echo request data.
  const mapped = toAuthError(error)
  return new AuthError(mapped.code, mapped.code)
}

// The guest entry has its own 403: guest mode is switched off (or not offered by this server).
function toGuestError(error) {
  if (error instanceof AuthError) return error
  if (error instanceof ApiError && error.code === API_ERROR.forbidden) return new AuthError(AUTH_ERROR.guestDisabled)
  const mapped = toAuthError(error)
  return new AuthError(mapped.code, mapped.code)
}

export function createHttpAuthService({ client = defaultClient, registerRefresh = setRefreshHandler, setToken = setAccessToken, clearToken = clearAccessToken } = {}) {
  let refreshing = null
  // The id of the user THIS tab signed in as. A silent refresh that answers with a different user (another tab signed in as
  // somebody else: the refresh cookie is shared by every tab of the browser) is NOT accepted: this tab must never go on as
  // that user (session isolation, Decision 51 / cross-tab).
  let knownUserId = null
  // True from the moment a refresh answered for ANOTHER user until this tab signs in again or ends. While it is true the shared refresh cookie is
  // that other user's session, not this tab's: this tab must NEVER ask the server to log it out (that would revoke somebody else's session, L-1).
  let cookieBelongsToAnotherUser = false

  // One attempt to obtain a new access token from the refresh cookie. Resolves the user, null when there is no valid
  // session, and REJECTS when the server could not be asked (so the caller does not mistake that for "signed out").
  async function exchangeRefreshCookie({ signal, expectedUserId = null } = {}) {
    try {
      const body = await client.post('/auth/refresh', undefined, { skipAuth: true, handleUnauthorized: false, signal })
      const { token, user } = readSession(body)
      if (expectedUserId !== null && user.id !== expectedUserId) {
        clearToken() // somebody else's session: never adopted, and never revoked by this tab
        cookieBelongsToAnotherUser = true
        return null
      }
      setToken(token)
      knownUserId = user.id
      cookieBelongsToAnotherUser = false
      return user
    } catch (error) {
      if (error instanceof ApiError && (error.code === API_ERROR.unauthorized || error.code === API_ERROR.forbidden)) {
        clearToken()
        return null
      }
      throw error
    }
  }

  // The apiClient asks for this when an ordinary call got a 401: true = a new token is in place, retry the call.
  const silentRefresh = () => {
    refreshing ??= exchangeRefreshCookie({ expectedUserId: knownUserId })
      .then((user) => user !== null)
      .catch(() => false)
      .finally(() => {
        refreshing = null
      })
    return refreshing
  }
  registerRefresh(silentRefresh)

  return {
    isMock: false,

    async restoreSession({ signal } = {}) {
      try {
        return await exchangeRefreshCookie({ signal })
      } catch (error) {
        if (error?.name === 'AbortError') throw error
        throw toAuthError(error) // the server could not be asked: the store shows "failed" and offers a retry
      }
    },

    // Batch 2 (PROPOSED, docs/guest-demonstration-mode.md): is the guest entry offered? The login page asks before anybody is signed in. Anything
    // but a clear "enabled: true" (an old server, a network failure) means NOT offered: the interface never shows an entry the server did not confirm.
    async getGuestAvailability({ signal } = {}) {
      try {
        const body = await client.get('/auth/guest/availability', { skipAuth: true, handleUnauthorized: false, signal })
        return { enabled: body?.enabled === true, sessionMinutes: Number.isInteger(body?.sessionMinutes) ? body.sessionMinutes : null }
      } catch (error) {
        if (error?.name === 'AbortError') throw error
        return { enabled: false, sessionMinutes: null }
      }
    },

    // Batch 2: starts a temporary, isolated guest session. No credential, no account; the server answers like a sign-in (access token in the body,
    // refresh cookie) with a user whose role is `guest`. The frontend never invents a guest session.
    async loginAsGuest() {
      clearToken()
      try {
        const body = await client.post('/auth/guest', undefined, { skipAuth: true, handleUnauthorized: false })
        const { token, user } = readSession(body)
        if (user.role !== USER_ROLES.guest) throw new AuthError(AUTH_ERROR.unknown, 'The server did not start a guest session.')
        setToken(token)
        knownUserId = user.id
        cookieBelongsToAnotherUser = false
        return user
      } catch (error) {
        clearToken()
        throw toGuestError(error)
      }
    },

    async login({ identifier, password } = {}) {
      clearToken() // nobody keeps the previous session's token while a new sign-in is under way
      try {
        const body = await client.post('/auth/login', { identifier, password }, { skipAuth: true, handleUnauthorized: false })
        const { token, user } = readSession(body)
        setToken(token)
        knownUserId = user.id
        cookieBelongsToAnotherUser = false // this sign-in made the cookie this tab's own
        return user
      } catch (error) {
        clearToken()
        throw toLoginError(error)
      }
    },

    // The session ends locally at once and always; the server is only TOLD (it revokes the refresh cookie). A failure,
    // including 401 because the access token already expired (M4), changes nothing for the user. The request carries the
    // bearer token when there is one, and the refresh cookie either way, so it does not depend on a still-valid token.
    // Ends THIS tab's authentication locally and tells nobody: the token is forgotten (Decision 51: expired authentication; a
    // logout signalled by another tab). The server is not contacted: the tab that logged out already did that.
    endLocalSession() {
      clearToken()
      knownUserId = null
      cookieBelongsToAnotherUser = false
    },

    async logout() {
      clearToken()
      knownUserId = null
      if (cookieBelongsToAnotherUser) {
        // The cookie in this browser is another user's session (a refresh just answered for them): ending THIS tab must not revoke it.
        // Nothing is sent. Which session a logout revokes is a Backend question (docs/api/questions.md Q-A8).
        cookieBelongsToAnotherUser = false
        return
      }
      try {
        await client.post('/auth/logout', undefined, { skipAuth: true, handleUnauthorized: false })
      } catch {
        // Nothing more to do: the local session is gone.
      }
    },
  }
}
