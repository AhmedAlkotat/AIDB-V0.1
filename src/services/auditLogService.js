// Audit log (decisions 31-33). Admin only: view, search and filter; NO export exists.
//   isMock
//   listEntries()  -> Promise<AuditEntry[]>   { id, at, category, action, actorId, actorName, subject, outcome }
//
// REPLACEABLE: screens only know this interface (every method rejects with a SystemError, see
// systemErrors.js). In 'http' mode the service is the HTTP adapter (httpAdminServices.js) over the PROPOSED endpoints of
// docs/api/openapi.draft.yaml (not agreed with the backend); it never invents data and never falls back to a mock.
// Development builds use a mock (src/dev/), reachable only through the `import.meta.env.DEV` branch below, which
// production builds remove. Frontend role checks only shape the interface; the backend must enforce every permission.

import { createMockAuditService } from '../dev/mockAuditService.js'
import { createHttpAuditLogService } from './httpAdminServices.js'
import { getServiceMode, SERVICE_MODE } from './serviceMode.js'
import { createNotConnectedService, SYSTEM_ERROR, SystemError } from './systemErrors.js'

export { SYSTEM_ERROR, SystemError }

export const NOT_CONNECTED_AUDIT = createNotConnectedService(['listEntries'])

export function createAuditLogService() {
  if (getServiceMode() === SERVICE_MODE.mock && import.meta.env?.DEV) return createMockAuditService()
  return createHttpAuditLogService()
}

export const auditLogService = createAuditLogService()
