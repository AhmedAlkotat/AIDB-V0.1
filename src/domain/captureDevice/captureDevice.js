// Decision 53 — institutional mobile capture stations: the pure rules shared by the screens, the development mocks and the
// development contract server. Nothing here talks to a server or holds a secret.
//
// Authorization model (both requirements must hold for EVERY capture operation; the SERVER enforces it, these rules only
// describe it):
//   1. an approved institutional device: the browser holds a SERVER-ISSUED device credential (proposed: an HttpOnly, Secure,
//      SameSite=Strict cookie the page cannot read), obtained once with a temporary, single-use enrollment code that the Admin
//      generated for that device;
//   2. an authenticated employee account (the existing AIDP account and password, no second password database) that the Admin
//      ASSIGNED to that device. The session it opens is a RESTRICTED capture session: it may submit a new document of its own and
//      nothing else.
//
// A device identity proven by a browser cookie is NOT hardware-backed: anybody who copies the browser profile of an enrolled
// phone holds the credential. Revocation (Admin) is the remedy for a lost or compromised device.

export const DEVICE_STATUS = Object.freeze({
  pending: 'pending', // created by the Admin, waiting for its one-time enrollment code to be used
  active: 'active', // enrolled: the device credential is valid
  revoked: 'revoked', // revoked by the Admin (or replaced): every capture operation from it is refused
  enrollmentExpired: 'enrollmentExpired', // the enrollment code was never used and has expired
})
export const DEVICE_STATUS_LIST = Object.freeze(Object.values(DEVICE_STATUS))

// Device labels are administrative names ("Reception phone 2"), shown to the Admin and on the station.
export const DEVICE_LABEL_MAX_LENGTH = 60

// The enrollment code the Admin reads out or types on the phone: 12 characters of an alphabet without look-alikes
// (no 0/O, 1/I/L), shown as XXXX-XXXX-XXXX. 31^12 ≈ 2^59 possibilities; the code is single-use and short-lived, and the server
// must limit attempts (Q-A10). PROPOSED values: the Backend may choose another format.
export const ENROLLMENT_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
export const ENROLLMENT_CODE_LENGTH = 12
// PROPOSED lifetime of an unused enrollment code (the server decides and returns `expiresAt`; the frontend has no timer of its own).
export const ENROLLMENT_CODE_TTL_MINUTES = 15

// The idempotency key of one capture submission is a random UUID (the same key is sent again on every retry of the SAME
// document, so the server creates one document only).
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

// What the user typed -> the bare code: upper case, separators and spaces removed. Characters outside the alphabet are KEPT
// (so the format check below can refuse them instead of silently changing what was typed).
export function normalizeEnrollmentCode(input) {
  return String(input ?? '')
    .toUpperCase()
    .replace(/[\s\-_.]/g, '')
}

export function isEnrollmentCodeFormat(code) {
  return typeof code === 'string' && code.length === ENROLLMENT_CODE_LENGTH && [...code].every((char) => ENROLLMENT_CODE_ALPHABET.includes(char))
}

// 'ABCDEFGHJKMN' -> 'ABCD-EFGH-JKMN' (display only).
export function formatEnrollmentCode(code) {
  const bare = normalizeEnrollmentCode(code)
  return bare.match(/.{1,4}/g)?.join('-') ?? ''
}

// A new code from a cryptographic random source (rejection sampling: every character equally likely). `getRandomValues` is
// injectable for tests; the default is the platform's crypto (browser and Node both have it).
export function generateEnrollmentCode(getRandomValues = (array) => globalThis.crypto.getRandomValues(array)) {
  const size = ENROLLMENT_CODE_ALPHABET.length
  const limit = 256 - (256 % size) // bytes at or above it would favour the first characters
  let code = ''
  while (code.length < ENROLLMENT_CODE_LENGTH) {
    const bytes = getRandomValues(new Uint8Array(ENROLLMENT_CODE_LENGTH * 2))
    for (const byte of bytes) {
      if (byte < limit && code.length < ENROLLMENT_CODE_LENGTH) code += ENROLLMENT_CODE_ALPHABET[byte % size]
    }
  }
  return code
}

// { ok: true, value } or { ok: false, error: 'required' | 'tooLong' }.
export function validateDeviceLabel(label) {
  const value = String(label ?? '').trim()
  if (value === '') return { ok: false, error: 'required' }
  if ([...value].length > DEVICE_LABEL_MAX_LENGTH) return { ok: false, error: 'tooLong' }
  return { ok: true, value }
}

// The status to show for a device record. The SERVER decides it; a pending record whose code has passed its expiry is shown
// as expired even before the server's next answer (display only, never an authorization decision).
export function deviceDisplayStatus(device, now = new Date()) {
  if (!device || !DEVICE_STATUS_LIST.includes(device.status)) return null
  if (device.status === DEVICE_STATUS.pending && device.enrollmentExpiresAt && new Date(device.enrollmentExpiresAt).getTime() <= new Date(now).getTime()) {
    return DEVICE_STATUS.enrollmentExpired
  }
  return device.status
}

// Which administrative actions a device offers (interface shaping only; the server enforces the same rules).
//   revoke:  a pending or active device (an expired, unused enrollment can also be withdrawn)
//   replace: a device that is or was in use, or whose code expired: the old credential is revoked at once and a new
//            enrollment code is issued for the SAME employee (lost or damaged phone)
export function deviceActions(device, now = new Date()) {
  const status = deviceDisplayStatus(device, now)
  return {
    revoke: status === DEVICE_STATUS.pending || status === DEVICE_STATUS.active || status === DEVICE_STATUS.enrollmentExpired,
    replace: status === DEVICE_STATUS.active || status === DEVICE_STATUS.revoked || status === DEVICE_STATUS.enrollmentExpired,
  }
}

export const isSubmissionId = (value) => typeof value === 'string' && UUID_PATTERN.test(value)

// A new idempotency key for one prepared document. `crypto.randomUUID` exists in every secure context (the station needs one
// for the camera anyway); the fallback builds a version-4 UUID from getRandomValues.
export function createSubmissionId(cryptoImpl = globalThis.crypto) {
  if (typeof cryptoImpl?.randomUUID === 'function') return cryptoImpl.randomUUID()
  const bytes = cryptoImpl.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

// What makes two submissions "the same document" for the idempotency check: the key belongs to ONE prepared file and ONE page
// selection. A retry with the same key and a different file or selection is a client error (idempotencyConflict), never a
// second document and never a silent replacement.
export function submissionFingerprint({ fileName, fileSize, mimeType, selectedPages }) {
  return JSON.stringify([String(fileName ?? ''), Number(fileSize) || 0, String(mimeType ?? ''), Array.isArray(selectedPages) ? selectedPages : []])
}
