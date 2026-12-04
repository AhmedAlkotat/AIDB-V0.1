// ONE place that turns an error CODE into the translation key of its message, for every screen (Admin forms, settings, backups,
// recycle bin, notifications, upload, approval, export, the review page). Before it, each screen listed its own subset of codes and any
// code outside the subset read as "unexpected error", e.g. an expired session on an Admin form.
//
// The codes are the domain codes the services produce (services/apiErrors.js; the proposed server codes are in docs/api/error-codes.md).
// A code that is not known here ALWAYS reads as the generic message: nothing the server sent (message, details, request id, stack) is
// ever shown, so no internal path, credential or raw response can reach the screen.
//
// Kinds the user can tell apart:
//   network            the server could not be reached (retry)            systemErrors.network
//   session over       unauthenticated / sessionExpired (sign in again)    systemErrors.unauthenticated
//   access denied      forbidden                                           systemErrors.forbidden
//   gone               notFound                                            systemErrors.notFound
//   validation         invalidInput (and a field's own message)            systemErrors.invalidInput
//   revision conflict  revisionConflict (the document changed)             workflow.errors.revisionConflict
//   lock               lockHeld / lockLost                                  workflow.errors.lockHeld / lockLost
//   state / storage    blocked, invalidState, notEligible, storage*, size  see below

const SYSTEM = ['forbidden', 'notFound', 'invalidInput', 'blocked', 'notConnected', 'unauthenticated', 'network']
const WORKFLOW = ['storageFull', 'insufficientStorage', 'fileTooLarge', 'tooManyPages', 'invalidState', 'notEligible', 'lockHeld', 'lockLost', 'noSuchVersion', 'revisionConflict', 'unsupportedFileType', 'guestLimitReached']
const AUTH = ['invalidCredentials', 'accountDisabled', 'missingFields', 'guestDisabled']
// Decision 53: the capture-device codes (Admin device management and the capture station).
const CAPTURE = ['deviceNotEnrolled', 'deviceRevoked', 'enrollmentCodeInvalid', 'idempotencyConflict', 'capturePolicyDenied', 'capturePolicyUnknown', 'assistUnavailable']

// The key for `code`, or the generic one. `genericKey` is the screen's fallback (both generic texts say the same thing).
export function errorTextKey(code, genericKey = 'systemErrors.unknown') {
  if (code === 'sessionExpired') return 'systemErrors.unauthenticated' // the server's code for an ended session reads like unauthenticated
  if (WORKFLOW.includes(code)) return `workflow.errors.${code}`
  if (SYSTEM.includes(code)) return `systemErrors.${code}`
  if (AUTH.includes(code)) return `auth.errors.${code}`
  if (code === 'duplicateIdentifier') return 'employees.errors.duplicateIdentifier'
  if (CAPTURE.includes(code)) return `captureErrors.${code}`
  return genericKey
}
