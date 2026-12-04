// Errors of the institutional capture station and of the Admin's device management (Decision 53). A separate module so the
// HTTP adapters and the development mocks share them without importing each other.
//
// The screens switch on `code` only. Codes:
//   deviceNotEnrolled       this browser holds no valid device credential: the device must be enrolled first
//   deviceRevoked           the device's authorization was revoked (or the device was replaced): nothing is accepted from it
//   enrollmentCodeInvalid   the enrollment code is unknown, already used, expired or withdrawn (deliberately not told apart)
//   idempotencyConflict     the same submission key arrived with a different file or page selection (a client error)
//   capturePolicyDenied     (Batch 1, PROPOSED) the capture policy forbids capture now: Internet access is available on this network
//   capturePolicyUnknown    (Batch 1, PROPOSED) the server could not determine the policy: NOT an authorization
//   assistUnavailable       (Batch 1, PROPOSED) the local validation / quality service cannot answer now (retry or recapture; never a rejection)
// plus the shared codes the screens already understand: invalidCredentials, accountDisabled, missingFields, unauthenticated,
// forbidden, notFound, invalidInput, network, notConnected, fileTooLarge, tooManyPages, unsupportedFileType, storageFull,
// insufficientStorage, unknown.

import { API_ERROR, ApiError } from './apiClient.js'
import { domainCodeOf, readErrorEnvelope } from './apiErrors.js'
import { SYSTEM_ERROR } from './systemErrors.js'

export const CAPTURE_ERROR = Object.freeze({
  deviceNotEnrolled: 'deviceNotEnrolled',
  deviceRevoked: 'deviceRevoked',
  enrollmentCodeInvalid: 'enrollmentCodeInvalid',
  idempotencyConflict: 'idempotencyConflict',
  capturePolicyDenied: 'capturePolicyDenied',
  capturePolicyUnknown: 'capturePolicyUnknown',
  assistUnavailable: 'assistUnavailable',
})

// The codes that mean "the capture policy does not allow this now" (the station blocks capture and submission, and keeps the pages).
export const POLICY_CODES = Object.freeze([CAPTURE_ERROR.capturePolicyDenied, CAPTURE_ERROR.capturePolicyUnknown])

// The codes after which the device itself may no longer be used (the station drops the session and any document it holds).
export const DEVICE_ENDING_CODES = Object.freeze([CAPTURE_ERROR.deviceNotEnrolled, CAPTURE_ERROR.deviceRevoked])

export class CaptureError extends Error {
  constructor(code, { message = code, fields = {}, details = {} } = {}) {
    super(message)
    this.name = 'CaptureError'
    this.code = code
    this.fields = fields
    this.details = details
  }
}

// Any failure -> CaptureError. Only the code, the field codes and the server's NUMERIC details (limits) go any further: a
// transport message could echo request data, and the server's own `message` is never shown.
export function toCaptureError(error) {
  if (error instanceof CaptureError) return error
  if (!(error instanceof ApiError)) return new CaptureError(typeof error?.code === 'string' ? error.code : SYSTEM_ERROR.unknown)
  const envelope = readErrorEnvelope(error.details)
  let code = domainCodeOf(error)
  // Without an envelope, a 401 on a capture call means the session (or the device credential) is not valid.
  if (!envelope && error.code === API_ERROR.unauthorized) code = SYSTEM_ERROR.unauthenticated
  const details = {}
  for (const [key, value] of Object.entries(envelope?.details ?? {})) if (typeof value === 'number' && Number.isFinite(value)) details[key] = value
  const fields = {}
  for (const [key, value] of Object.entries(envelope?.fields ?? {})) if (typeof value === 'string') fields[key] = value
  return new CaptureError(code, { fields, details })
}
