// Storage monitoring (decisions 34-35). Admin only. The figures are simulated in the frontend.
//   isMock
//   getStatus()  -> Promise<{ totalBytes, usedBytes, breakdown, thresholds }>
//
// REPLACEABLE: screens only know this interface (every method rejects with a SystemError, see
// systemErrors.js). In 'http' mode the service is the HTTP adapter (httpSettingsService.js) over the PROPOSED endpoints of
// docs/api/openapi.draft.yaml (not agreed with the backend); it never invents data and never falls back to a mock.
// Development builds use a mock (src/dev/), reachable only through the `import.meta.env.DEV` branch below, which
// production builds remove. Frontend role checks only shape the interface; the backend must enforce every permission.

import { createMockStorageService } from '../dev/mockStorageService.js'
import { createHttpStorageService } from './httpSettingsService.js'
import { getServiceMode, SERVICE_MODE } from './serviceMode.js'
import { createNotConnectedService, SYSTEM_ERROR, SystemError } from './systemErrors.js'

export { SYSTEM_ERROR, SystemError }

export const NOT_CONNECTED_STORAGE = createNotConnectedService(['getStatus'])

export function createStorageService() {
  if (getServiceMode() === SERVICE_MODE.mock && import.meta.env?.DEV) return createMockStorageService()
  return createHttpStorageService()
}

export const storageService = createStorageService()
