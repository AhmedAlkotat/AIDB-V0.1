// Decision 53 — what happens to the document the capture station holds (the generated PDF and its submission key, in memory
// only) when something happens to the session. Pure rules, so they can be tested and the screen cannot drift from them.
//
// The approved recovery rules applied here (the same idea as Decision 51 on the desktop): a document survives what is not the
// employee's choice and not a security event, so it can be retried without capturing again; it is CLEARED after a successful
// submission, an explicit cancellation or sign-out, and a secure termination (the device revoked or no longer enrolled). Only the
// SAME employee can continue with a held document. Nothing is ever written to storage to make this possible: a reload or a closed
// tab loses the document (the station warns before that).

export const DOCUMENT_EVENT = Object.freeze({
  submitted: 'submitted', // the server (or the labelled simulation) acknowledged it
  cancelled: 'cancelled', // the employee discarded it
  signedOut: 'signedOut', // the employee signed out
  deviceEnded: 'deviceEnded', // the device was revoked or is no longer enrolled
  sessionExpired: 'sessionExpired', // the capture session ended without the employee's action
  signedIn: 'signedIn', // somebody signed in (again)
  submissionFailed: 'submissionFailed', // a submission attempt failed (refused, or its outcome is unknown)
})

// true = keep the held document, false = clear it now.
export function keepDocumentAfter(event, { holderId = null, userId = null } = {}) {
  switch (event) {
    case DOCUMENT_EVENT.sessionExpired:
    case DOCUMENT_EVENT.submissionFailed:
      return true
    case DOCUMENT_EVENT.signedIn:
      return holderId !== null && userId !== null && holderId === userId
    default:
      return false
  }
}

// After a failed submission: may the employee still change the page selection? Not when the outcome is UNKNOWN (no answer: the
// server may have received it); the retry must then send the same document with the same key, so the server can recognise it.
// After a definite refusal (an error answer) nothing was created and the selection may change (with a new key).
export const SUBMISSION_OUTCOME = Object.freeze({ refused: 'refused', unknown: 'unknown' })

export function outcomeOfFailure(code) {
  return code === 'network' || code === 'unknown' ? SUBMISSION_OUTCOME.unknown : SUBMISSION_OUTCOME.refused
}
