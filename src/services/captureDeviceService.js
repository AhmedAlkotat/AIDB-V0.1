// The Admin's institutional device management (Decision 53). It is REPLACEABLE: the screens only know this interface.
//
//   isMock
//   listDevices()                             -> Promise<CaptureDevice[]>
//   createEnrollment({ label, assignedEmployeeId? }) -> Promise<{ device, enrollment: { code, expiresAt } }>
//   revokeDevice(deviceId)                    -> Promise<CaptureDevice>
//   replaceDevice(deviceId, { label })        -> Promise<{ revokedDevice, device, enrollment }>
//
// Devices are authorized for the INSTITUTION (Decision 53 as amended): any active employee signs in on any approved device;
// `assignedEmployeeId` is optional administrative metadata and never restricts authentication.
// A `CaptureDevice` is { id, label, assignedEmployeeId, assignedEmployeeName, status, createdAt, enrollmentExpiresAt, enrolledAt,
// revokedAt, lastUsedAt, replacesDeviceId } with `status` from DEVICE_STATUS (domain/captureDevice/captureDevice.js). The
// enrollment `code` is a temporary, single-use credential: the server returns it ONCE, when it is created; it is never listed,
// stored or shown again by the frontend. No reusable device credential is ever returned to the Admin.
// Every method rejects with a SystemError (systemErrors.js).
//
// In 'http' mode the service is the HTTP adapter (httpCaptureDeviceService.js) over the PROPOSED endpoints of
// docs/api/openapi.draft.yaml (not agreed with the Backend). Development builds use the mock in src/dev/ (reachable only through
// the `import.meta.env.DEV` branch below). Frontend role checks only shape the interface; the backend must enforce every rule.

import { createMockCaptureDeviceService } from '../dev/mockCaptureDeviceService.js'
import { createHttpCaptureDeviceService } from './httpCaptureDeviceService.js'
import { getServiceMode, SERVICE_MODE } from './serviceMode.js'

export function createCaptureDeviceService() {
  if (getServiceMode() === SERVICE_MODE.mock && import.meta.env?.DEV) return createMockCaptureDeviceService()
  return createHttpCaptureDeviceService()
}

export const captureDeviceService = createCaptureDeviceService()
