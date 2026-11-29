// Who has work on screen that the server has not stored yet (a review session with unsaved edits).
//
// DECISION 51 (expired authentication with unsaved work). When authentication really ends while such work exists, the auth store
// (state/auth/authStore.js) does NOT keep the screen alive: authentication is expired at once, the document is hidden and the user is
// asked to sign in again. The edits themselves stay where they already are, in the memory of the review session (never in
// localStorage, sessionStorage, IndexedDB, logs, errors or cross-tab messages). This registry is how the auth store talks to those
// sessions WITHOUT ever seeing their content:
//
//   hasUnsavedWork()        -> boolean   is anything unsaved?
//   suspend()                            authentication ended: refuse every protected operation (saves, processing, approval ...)
//   revalidate({ user })    -> Promise<{ ok: true } | { ok: false, reason, canViewReadOnly? }>
//                                        the same user signed in again: re-check account, permissions, document access, revision and
//                                        edit lock BEFORE anything is saved or edited again. A source that cannot be revalidated says
//                                        why (REVALIDATION_REASON) and keeps its edits.
//   resume()                             revalidation succeeded: editing and saving are allowed again (a pending save is retried)
//   block(reason)                        the user chose to look at the preserved edits read-only although they could not be revalidated
//   discard()                            the user explicitly gave the unsaved edits up (sign out)
//
// A plain function `() => boolean` is also accepted as a source (it only answers hasUnsavedWork).

export const REVALIDATION_REASON = Object.freeze({
  identityMismatch: 'identityMismatch', // the signed-in user is not the one who owns the edits
  permissionsChanged: 'permissionsChanged', // the user's role is not the one the work was started with
  accountUnavailable: 'accountUnavailable', // the account may no longer be used (deactivated)
  accessLost: 'accessLost', // the document is gone, deleted or no longer visible to this user
  revisionConflict: 'revisionConflict', // the server holds newer content than the edits were made on: nothing is overwritten
  lockHeld: 'lockHeld', // somebody else holds the document's edit lock now
  lockLost: 'lockLost', // this user's edit lock could not be taken again
  network: 'network', // the server could not be reached to check
  sessionExpired: 'sessionExpired', // authentication ended again while checking
  unknown: 'unknown',
})

const sources = new Set()
// The sources that were suspended and have not been resumed, blocked or discarded since.
const suspended = new Set()

const normalize = (source) => (typeof source === 'function' ? { hasUnsavedWork: source } : source)

// Registers a source (a function, or the object described above). Returns the function that removes it again.
export function registerUnsavedWorkSource(source) {
  const entry = normalize(source)
  sources.add(entry)
  return () => {
    sources.delete(entry)
    suspended.delete(entry)
  }
}

function safely(entry) {
  try {
    return entry.hasUnsavedWork?.() === true
  } catch {
    // A broken source must not hide the others (or end a session by accident): it does not count as unsaved work.
    return false
  }
}

export function hasUnsavedWork() {
  for (const entry of sources) if (safely(entry)) return true
  return false
}

// Authentication ended: every source that holds unsaved work stops writing. Returns how many were suspended.
export function suspendUnsavedWork() {
  let count = 0
  for (const entry of sources) {
    if (!safely(entry)) continue
    try {
      entry.suspend?.()
    } catch {
      // A failing source stays suspended as far as it can: nothing else to do.
    }
    suspended.add(entry)
    count += 1
  }
  return count
}

// Revalidates every suspended source for `user`. The first failure wins (its reason is reported); the sources are checked one
// after the other so two documents never race for the same account check.
export async function revalidateUnsavedWork({ user }) {
  for (const entry of [...suspended]) {
    if (typeof entry.revalidate !== 'function') continue
    let outcome
    try {
      outcome = await entry.revalidate({ user })
    } catch {
      outcome = { ok: false, reason: REVALIDATION_REASON.unknown }
    }
    if (!outcome?.ok) return { ok: false, reason: outcome?.reason ?? REVALIDATION_REASON.unknown, canViewReadOnly: outcome?.canViewReadOnly === true }
  }
  return { ok: true }
}

function forEachSuspended(method, ...args) {
  for (const entry of [...suspended]) {
    try {
      entry[method]?.(...args)
    } catch {
      // Best effort: the source keeps its own safety rules.
    }
  }
}

export function resumeUnsavedWork() {
  forEachSuspended('resume')
  suspended.clear()
}

export function blockUnsavedWork(reason) {
  forEachSuspended('block', reason)
  suspended.clear()
}

export function discardUnsavedWork() {
  forEachSuspended('discard')
  suspended.clear()
}

// Connects a review session to the registry above: while it holds work the server has not acknowledged (unsaved edits, a save
// that failed or is waiting, typed text not committed yet), expired authentication must preserve the screen's work (M1, Decision 51).
// Returns the function that removes it again.
export function registerSessionUnsavedWork(session) {
  return registerUnsavedWorkSource({
    hasUnsavedWork: () => session.getEffectiveSaveStatus() !== 'saved',
    suspend: () => session.suspendForAuth?.(),
    revalidate: ({ user }) => (session.revalidateAccess ? session.revalidateAccess({ user }) : Promise.resolve({ ok: true })),
    resume: () => session.resumeAfterAuth?.(),
    block: (reason) => session.blockAccess?.(reason),
    discard: () => session.discardUnsaved?.(),
  })
}
