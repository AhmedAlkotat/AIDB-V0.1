// Recycle bin (decisions 42-45). Only the Admin may delete, view the bin, restore or delete for good.
//   isMock
//   listDeleted()           -> Promise<DeletedDocument[]>  (summaries + deletedAt, purgeAt)
//   moveToBin(id)           -> Promise<{ cancelledProcessing }>  soft delete; nothing is removed
//   restore(id)             -> Promise<void>
//   deletePermanently(id)   -> Promise<void>
//
// REPLACEABLE: screens only know this interface (every method rejects with a SystemError, see
// systemErrors.js). In 'http' mode the service is the HTTP adapter (httpAdminServices.js) over the PROPOSED endpoints of
// docs/api/openapi.draft.yaml (not agreed with the backend); it never invents data and never falls back to a mock.
// Development builds use a mock (src/dev/), reachable only through the `import.meta.env.DEV` branch below, which
// production builds remove. Frontend role checks only shape the interface; the backend must enforce every permission.

import { createMockRecycleBinService } from '../dev/mockRecycleBinService.js'
import { createHttpRecycleBinService } from './httpAdminServices.js'
import { getServiceMode, SERVICE_MODE } from './serviceMode.js'
import { createNotConnectedService, SYSTEM_ERROR, SystemError } from './systemErrors.js'

export { SYSTEM_ERROR, SystemError }

export const NOT_CONNECTED_RECYCLE_BIN = createNotConnectedService(['listDeleted', 'moveToBin', 'restore', 'deletePermanently'])

export function createRecycleBinService() {
  if (getServiceMode() === SERVICE_MODE.mock && import.meta.env?.DEV) return createMockRecycleBinService()
  return createHttpRecycleBinService()
}

export const recycleBinService = createRecycleBinService()
