# AIDP API — error envelope and domain error codes (DRAFT)

Status: **proposal**, part of Batch E / Wave 1, corrected by the final remediation (L-6). Not agreed with the Backend developer. The **frontend
handles every code below** (`src/services/*Errors.js`, `src/services/apiErrors.js`, and the single resolver `src/components/common/errorText.js`, which gives
each a real Arabic and English text on every screen), so keeping the names avoids a mapping layer. A code the frontend does not know reads as the generic
message; the server's `message`, `details` and `requestId` are never shown to the user.

## 1. Envelope (proposed)

Every non-2xx answer carries the same JSON body:

```json
{
  "error": {
    "code": "revisionConflict",
    "message": "The document changed since it was loaded.",
    "fields": { "identifier": "tooShort" },
    "details": { "currentRevision": 7 },
    "requestId": "b6f1…"
  }
}
```

* `code` — one value from the closed list below. The frontend switches on `code` only, never on `message` (the UI shows its own
  Arabic/English text).
* `message` — for developers and logs; may be English only.
* `fields` — validation failures, `field name → validation code` (`required`, `tooShort`, `tooLong`, `invalidChars`, `notInteger`,
  `outOfRange`, `invalidTime`, `mustBeBelowCritical`, `mustDiffer`, `mismatch`; the same codes the frontend validators use).
* `details` — code-specific data (see the table).
* Never put a password, token or document content into any field.

The frontend's mapping (`src/services/apiErrors.js`) when the body is missing or unreadable: `401 → unauthenticated`,
`403 → forbidden`, `404 → notFound`, `5xx → unknown`, network failure → `network`, timeout → `timeout`.

## 2. Codes

| Code | HTTP | Meaning | `details` | Frontend today |
|---|---|---|---|---|
| `unauthenticated` | 401 | No valid access token / refresh cookie | — | `SYSTEM_ERROR.unauthenticated` (ends the session; with unsaved document edits Decision 51 applies) |
| `sessionExpired` | 401 | The session ended (token expiry, revoked, account deactivated, decision 16) | — | maps to `SESSION_EXPIRED` in `authStore` |
| `invalidCredentials` | 401 | Wrong identifier or password (**login only**; must not end an existing session) | — | `AUTH_ERROR.invalidCredentials` |
| `accountDisabled` | 403 | The account is deactivated | — | `AUTH_ERROR.accountDisabled` |
| `missingFields` | 400 | Identifier or password empty | `fields` | `AUTH_ERROR.missingFields` |
| `guestDisabled` | 403 | Batch 2 (PROPOSED): guest demonstration mode is switched off (`POST /auth/guest`) | — | `AUTH_ERROR.guestDisabled` |
| `guestLimitReached` | 409 | Batch 2 (PROPOSED): the guest session already holds the Admin's maximum number of documents | — | `WORKFLOW_ERROR.guestLimitReached` |
| `forbidden` | 403 | The caller's role/ownership does not allow it | — | `SYSTEM_ERROR.forbidden` |
| `notFound` | 404 | Unknown, deleted, or **not visible to the caller** (existence is not revealed) | — | `SYSTEM_ERROR.notFound` |
| `invalidInput` | 400 | Malformed request or a validation rule failed | `fields` | `SYSTEM_ERROR.invalidInput` |
| `blocked` | 423 | Refused because of the system state (a restore is running, writes are blocked) | `reason` | `SYSTEM_ERROR.blocked` |
| `duplicateIdentifier` | 409 | Another account has the identifier | — | `EMPLOYEE_ERROR.duplicateIdentifier` |
| `fileTooLarge` | 413 | Above the Admin's limit (decision 36; the server checks again) | `maxFileSizeMb` | `WORKFLOW_ERROR.fileTooLarge` |
| `unsupportedFileType` | 415 | Not PDF/JPG/JPEG/PNG | — | `WORKFLOW_ERROR.unsupportedFileType` |
| `tooManyPages` | 422 | More selected pages than the Admin's limit (decision 48) | `maxSelectedPages` | `WORKFLOW_ERROR.tooManyPages` |
| `storageFull` | 507 | No free space: uploads and processing are refused (decision 35) | — | `WORKFLOW_ERROR.storageFull` |
| `insufficientStorage` | 507 | Some space, but not enough for this document | — | `WORKFLOW_ERROR.insufficientStorage` |
| `invalidState` | 409 | The document's state does not allow the operation (e.g. approving an approved document) | `state` | `WORKFLOW_ERROR.invalidState` |
| `notEligible` | 409 | Approval prerequisites not met (pages not reviewed, processing, …) | `reasons[]` | `WORKFLOW_ERROR.notEligible` |
| `lockHeld` | 409 | Someone else is editing (decision 47) | `lock` | `WORKFLOW_ERROR.lockHeld` |
| `lockLost` | 409 | The caller's own lock expired or was taken over | — | `WORKFLOW_ERROR.lockLost` |
| `noSuchVersion` | 404 | The approved version does not exist | — | `WORKFLOW_ERROR.noSuchVersion` |
| `revisionConflict` | 409 | `baseRevision` is not the current revision (stale save / stale approval / lost-update protection) | `currentRevision` | `WORKFLOW_ERROR.revisionConflict` (the document changed; unsaved edits are kept, never overwritten) |
| `deviceNotEnrolled` | 401 | Decision 53 (PROPOSED): no valid institutional device credential (cookie) on a capture-station operation | — | `CAPTURE_ERROR.deviceNotEnrolled` (the station shows the enrollment step) |
| `deviceRevoked` | 403 | Decision 53 (PROPOSED): the device was revoked or replaced; nothing is accepted from it | — | `CAPTURE_ERROR.deviceRevoked` (the station ends the session and clears the document it held) |
| `enrollmentCodeInvalid` | 400 | Decision 53 (PROPOSED): the enrollment code is unknown, already used, expired or withdrawn (one code for all, nothing is revealed) | — | `CAPTURE_ERROR.enrollmentCodeInvalid` |
| `idempotencyConflict` | 409 | Decision 53 (PROPOSED): the submission's `Idempotency-Key` was already used for a different file or page selection | — | `CAPTURE_ERROR.idempotencyConflict` |
| `capturePolicyDenied` | 403 | Batch 1 (PROPOSED): capture and submission are prohibited because Internet access is available on the device's network | — | `CAPTURE_ERROR.capturePolicyDenied` (the station blocks capture and submission and keeps every captured page and the document on the phone) |
| `capturePolicyUnknown` | 503 | Batch 1 (PROPOSED): the server could not determine the capture policy. **Not an authorization** | — | `CAPTURE_ERROR.capturePolicyUnknown` (blocked exactly like a prohibition; retry) |
| `assistUnavailable` | 503 | Batch 1 (PROPOSED): the local page-validation / quality service cannot answer now | — | `CAPTURE_ERROR.assistUnavailable` (retry or recapture; **never** treated as "not a document") |
| `unknown` | 500/502/503 | Anything else | — | `SYSTEM_ERROR.unknown` |

Client-side only codes (never sent by the server, produced by `apiClient` or the adapters): `network` (no response), `timeout`,
`notConnected` (the service has no HTTP implementation yet), `invalidResponse` (the body is not what the contract says),
`processingWaitTimedOut` (the frontend stopped WAITING for a page job after 15 minutes) and `processingStatusUnavailable` (the frontend lost contact with
the server while following a page job and its bounded retries ran out). **The last two say nothing about the job:** it is neither failed nor cancelled, it
may still finish, and the frontend records no failed attempt and marks no page failed because of them.

## 3. Behaviour rules the frontend relies on (proposed)

1. **401 on `/auth/login` is `invalidCredentials`, not a session end.** Any other 401 means the session is over; the frontend
   tries ONE refresh (`/auth/refresh`) and, if that fails, ends the session. **With unsaved document edits Decision 51 applies: authentication
   is expired at once, the document is HIDDEN (it is not kept on screen), the edits are kept in the memory of the review session only, and only the
   same user (same `user.id`) may recover them after signing in again** — see `docs/api/questions.md` Q-A3 (resolved) and Q-A9. A refresh that
   answers for ANOTHER user is never adopted and never causes a logout request for that other user's session (L-1; Q-A8).
2. **A refused write changes nothing.** `revisionConflict`, `lockHeld`, `lockLost`, `forbidden`, `blocked` and `storageFull` leave
   the stored data exactly as it was; the frontend keeps the user's unsaved edits and offers a retry. **A page save carries only the user's editable
   content** (`PageSaveRequest`, PROVISIONAL, Q-I1): a `400 invalidInput` with `fields.pages = serverOwnedField` is the proposed answer to a request that
   carries `processing` or `originalExtraction`; the frontend never sends them.
3. **`revisionConflict` carries `details.currentRevision`** so the frontend can reload and offer to re-apply.
4. **Document existence is not revealed**: a document that the caller may not see is `404 notFound` (employees opening another
   employee's document), not `403`. (The frontend handles both.)
5. **Validation is repeated on the server**: file size, selected pages, type, free space (decisions 35, 36, 41, 48).

## 4. Status of this table

| Part | Status |
|---|---|
| Behaviour (which situations must be refused) | **confirmed requirement** (the 51 approved decisions) |
| Code names reused from the frontend | **proposed**, cheap to keep |
| HTTP status numbers | **proposed** |
| `revisionConflict`, `unsupportedFileType`, `unauthenticated` | **proposed** (the frontend already handles them) |
| `serverOwnedField` (a `fields.pages` value) and the client-side codes `processingWaitTimedOut`, `processingStatusUnavailable` | **proposed** (Q-I1) / frontend-only |
