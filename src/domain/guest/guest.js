// Guest demonstration mode (Batch 2, modification 3): pure rules shared by the interface, the development mock and the contract server.
//
// A guest session is a TEMPORARY, ISOLATED demonstration: the visitor may upload demonstration documents, process, review, approve and
// export them, and sees nothing else. It is NOT an institutional account:
//   - the guest's identity is `guest-<sessionId>`; it is never stored as an employee, never listed by the employee directory and can
//     never be promoted, converted or given a password (the only way to create one is the guest entry);
//   - a document belongs to the guest session that uploaded it (`ownerId` = the guest identity). Isolation is enforced where the data is
//     served (the service / the API), by ownership: another guest, an employee or the Admin's documents are simply "not found" for a guest;
//   - every institutional operation (employees, devices, settings, audit log, backups, recycle bin, templates, capture stations) refuses
//     the guest role.
// When the session ends (explicit sign-out, expiry, or the Admin switching guest mode off) EVERYTHING the session created is deleted.
//
// The default values below are PROPOSED (docs/guest-demonstration-mode.md §5) and are decided by the Admin (system settings, section
// `guest`) and enforced by the Backend.

export const GUEST_ID_PREFIX = 'guest-'

// PROPOSED defaults. `enabled: false` is the production default: guest mode exists only after an Admin switches it on.
export const GUEST_DEFAULTS = Object.freeze({ enabled: false, sessionMinutes: 60, maxDocuments: 5 })

export const GUEST_LIMITS = Object.freeze({
  sessionMinutes: Object.freeze({ min: 5, max: 480 }),
  maxDocuments: Object.freeze({ min: 1, max: 20 }),
})

// Why a guest session ended (what the cleanup is audited with).
export const GUEST_END_REASON = Object.freeze({
  signedOut: 'signedOut',
  expired: 'expired',
  disabledByAdmin: 'disabledByAdmin',
})

export const guestOwnerId = (sessionId) => `${GUEST_ID_PREFIX}${sessionId}`
export const isGuestOwnerId = (id) => typeof id === 'string' && id.startsWith(GUEST_ID_PREFIX) && id.length > GUEST_ID_PREFIX.length

// A guest identity may only ever see documents it owns itself (never another guest's, never an institutional one).
export const isOwnGuestDocument = ({ userId, ownerId }) => isGuestOwnerId(userId) && ownerId === userId

export const guestExpiry = (startedAt, sessionMinutes) => new Date(new Date(startedAt).getTime() + sessionMinutes * 60_000).toISOString()

// A session is active until its end time; `endedAt` closes it earlier.
export function isGuestSessionActive(session, now = new Date()) {
  return Boolean(session) && !session.endedAt && new Date(session.expiresAt).getTime() > now.getTime()
}

// Whole minutes left (never negative), for the notice in the interface. The server decides; this is only informational.
export function guestMinutesLeft(expiresAt, now = new Date()) {
  return Math.max(0, Math.ceil((new Date(expiresAt).getTime() - now.getTime()) / 60_000))
}

// Has the guest reached the document limit of the session?
export const hasReachedGuestLimit = (documentCount, maxDocuments) => documentCount >= maxDocuments
