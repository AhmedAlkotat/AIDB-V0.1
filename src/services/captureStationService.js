// The service the institutional capture station talks to (Decision 53). It is REPLACEABLE: the station screens only know this
// interface.
//
//   isMock
//   getDeviceStatus()               -> Promise<{ status: 'active' | 'revoked' | 'notEnrolled', device: { id, label, status } | null }>
//   enrollDevice({ code })          -> Promise<{ device }>          one-time enrollment with the Admin's code
//   login({ identifier, password }) -> Promise<{ user, device }>    the employee's existing AIDP account; RESTRICTED capture session
//   restoreSession()                -> Promise<{ user, device } | null>
//   logout()                        -> Promise<void>                always ends locally
//   getConfig()                     -> Promise<{ maxFileSizeMb, maxSelectedPages, uploadsAvailable, reason }>
//   submitDocument({ request, submissionId, captureAssessment? }) -> Promise<{ submissionId, documentId, queuePosition, receivedAt,
//                                                          duplicate, acknowledgedBy: 'server' | 'mock' }>
//
// Batch 1 (PROPOSED, docs/capture-assist-integration-contract.md; answers are validated by src/domain/captureAssist/captureAssist.js):
//   getCapturePolicy()              -> Promise<{ status: 'permitted' | 'internetAvailable' | 'unknown' | 'deviceRevoked', evaluatedBy, validForSeconds }>
//   validatePage({ image, pageNumber, signal })     -> Promise<{ outcome: 'document' | 'nonDocument' | 'uncertain', confidence, evaluatedBy, modelVersion }>
//   assessPageQuality({ image, pageNumber, signal }) -> Promise<{ outcome: 'acceptable' | 'lowQuality' | 'difficultToRead', issues[], evaluatedBy, modelVersion }>
// `image` is the corrected page (a JPEG Blob). `evaluatedBy` is 'ai' (the real local service) or 'simulation' (scripted: development only).
//
// A `user` is { id, displayName } (no role: a capture session has one fixed permission set). Every method rejects with a
// CaptureError (captureErrors.js).
//
// In 'http' mode (the production default) the service is the HTTP adapter (httpCaptureStationService.js) over the PROPOSED
// capture-station endpoints (docs/api/openapi.draft.yaml; not agreed with the Backend). Development builds use the simulation in
// src/dev/ (reachable only through the `import.meta.env.DEV` branch below, which production builds remove). The simulation's
// authorization is NOT production security and its acknowledgements are marked `acknowledgedBy: 'mock'`.

import { createMockCaptureStationService } from '../dev/mockCaptureStationService.js'
import { createHttpCaptureStationService } from './httpCaptureStationService.js'
import { getServiceMode, SERVICE_MODE } from './serviceMode.js'
import { CAPTURE_ERROR, CaptureError } from './captureErrors.js'

export { CAPTURE_ERROR, CaptureError }

export function createCaptureStationService() {
  if (getServiceMode() === SERVICE_MODE.mock && import.meta.env?.DEV) return createMockCaptureStationService()
  return createHttpCaptureStationService()
}
