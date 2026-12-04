// The authentication service the app talks to. It is REPLACEABLE: the rest of the
// frontend only knows this interface, never how the session is really obtained.
//
//   restoreSession() -> Promise<user | null>   the user of an existing session, or null
//   login({ identifier, password }) -> Promise<user>   rejects with AuthError
//   logout() -> Promise<void>
//   getGuestAvailability() -> Promise<{ enabled, sessionMinutes }>   Batch 2: is the guest demonstration entry offered? (public)
//   loginAsGuest() -> Promise<user>            Batch 2: a TEMPORARY, ISOLATED guest session (role `guest`, never an account); rejects with AuthError
//   devAccounts      (development mock only) accounts the login page may offer to fill in
//
// A `user` is { id, displayName, role } with `role` one of USER_ROLES (constants/roles.js); a guest also has `session: { expiresAt }`.
//
// In 'http' mode (the production default) the service is the HTTP adapter (httpAuthService.js): it talks to the
// PROPOSED auth endpoints (docs/api/openapi.draft.yaml; the identifier, the token model and the refresh behaviour are
// NOT agreed with the Backend yet, docs/api/questions.md Q-A1 ... Q-A8). It never signs anybody in without the server's
// answer, there is no bypass and no built-in credential, and it never falls back to the mock.
//
// Development builds (`npm run dev`, VITE_API_MODE=mock) use a mock service instead (src/dev/). The mock is only
// reachable through the `import.meta.env.DEV` branch of createAuthService, which the bundler removes from production
// builds.

import { createMockAuthService } from '../dev/mockAuthService.js'
import { createHttpAuthService } from './httpAuthService.js'
import { getServiceMode, SERVICE_MODE } from './serviceMode.js'
import { AUTH_ERROR, AuthError } from './authErrors.js'

export { AUTH_ERROR, AuthError }

// The service used by the app: the mock in development, the HTTP adapter otherwise.
export function createAuthService() {
  if (getServiceMode() === SERVICE_MODE.mock && import.meta.env?.DEV) return createMockAuthService()
  return createHttpAuthService()
}
