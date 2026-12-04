# Capture stations — Backend integration contract (Decision 53, amended) — PROPOSAL

Written for: **the Backend developer**. Nothing here is agreed; every item is a frontend proposal that the Backend may change (the adapters are isolated in
`src/services/httpCaptureStationService.js` and `httpCaptureDeviceService.js`). The machine-readable form is `docs/api/openapi.draft.yaml` (tags `capture-devices` and
`capture-station`, 11 operations); the open questions are **Q-A10 … Q-A13 and Q-B13** in `docs/api/questions.md`; the error codes are in `docs/api/error-codes.md`.
`scripts/contract-server/server.mjs` is an executable example of intent and a test tool, **not** a reference implementation and **not evidence of how the real Backend enforces anything**.

**Batch 1 addition (page checks and the offline capture policy: three more operations, one optional field, three error codes):** `docs/capture-assist-integration-contract.md`. Same status: a proposal.

**What already exists and is reused unchanged:** accounts and passwords (decisions 16–19), the Admin role, the Admin limits (`GET /settings/limits`), the validation and storage rules of
`POST /documents`, the single central FIFO queue (22–24), ownership rules (15, 39), notifications (3), the audit log and its eight categories (31). **What is new and needed:** the device registry and
credential, the capture-scoped session, the station submission operation with idempotency, and the audit events below. No new document state, no second pipeline, no second user table.

## 1. Rules the Backend must enforce (acceptance criteria AC-23 … AC-30)

| ID | Rule |
|---|---|
| AC-23 | **Enrollment code.** Created by the Admin only; cryptographically random; returned **once** in the creation answer; stored only as a hash; expires (frontend proposes 15 min, `expiresAt` is returned); **single use** (deleted on success); enrollment attempts are rate-limited; unknown / used / expired / withdrawn → the same `400 enrollmentCodeInvalid` |
| AC-24 | **Device credential.** Issued only on a valid code, as an `HttpOnly; Secure; SameSite=Strict` cookie (proposed `aidp_device`, `Path=/api/v1/capture-station`); never in a response body; the server stores a hash. It authorizes **nothing by itself** |
| AC-25 | **Organization-level authorization (amendment).** After the device is checked (active), ANY **active employee** account may sign in on ANY approved device. The optional `assignedEmployeeId` is metadata and is **never** compared with the account. The Admin account is refused (`403 forbidden`, proposal). A deactivated account is `403 accountDisabled` |
| AC-26 | **Restricted capture session.** Sign-in returns a **capture-scoped** access token (scope `capture`, bound to the device **and** the signing-in employee) and sets a capture refresh cookie (proposed `aidp_capture_refresh`, same path). Every operation outside `/capture-station/*` answers 401/403 to a capture token; `/auth/refresh` never accepts the capture cookie; a desktop token is refused by `/capture-station/*`. Hiding screens is not enough: this must hold for direct API requests |
| AC-27 | **Revocation.** Revoking or replacing a device ends, at once: its unused code, its credential, every capture access token and every capture refresh token issued for it (next call: `403 deviceRevoked`). Deactivating an account (16) also ends its capture sessions. Revocation is idempotent |
| AC-28 | **Ownership.** The document owner is the employee of the capture session. A client-supplied owner field is ignored/rejected. One stored original, one record; the Admin sees it through existing permissions; no copy |
| AC-29 | **Idempotency.** `Idempotency-Key` (UUID, required) per prepared document: same key + same file + same selection (within a retention window, 24 h proposed) → the first answer with `duplicate: true`, nothing created; same key + different content → `409 idempotencyConflict`. The key is scoped to the employee. Success is `202` only after the original is stored and the job is queued (decision 41) |
| AC-30 | **Audit.** Every event below names the **authenticated employee and the device**; no code, credential, token, password or content is ever written |

## 2. Operations (all `/api/v1`)

| Operation | Method / path | Caller | Purpose |
|---|---|---|---|
| `listCaptureDevices` | `GET /capture-devices` | Admin | devices with status and optional assignment; never a code or credential |
| `createCaptureDeviceEnrollment` | `POST /capture-devices` `{ label, assignedEmployeeId? }` | Admin | register a device; `201 { device, enrollment: { code, expiresAt } }` |
| `revokeCaptureDevice` | `POST /capture-devices/{id}/revoke` | Admin | revoke now; `200 device` |
| `replaceCaptureDevice` | `POST /capture-devices/{id}/replace` `{ label? }` | Admin | revoke + new code; `201 { revokedDevice, device, enrollment }` |
| `enrollCaptureDevice` | `POST /capture-station/enroll` `{ enrollmentCode }` | valid code | sets the device cookie; `200 { device }` |
| `getCaptureDevice` | `GET /capture-station/device` | device cookie | `{ device: { id, label, status: active\|revoked } }`; no cookie → `401 deviceNotEnrolled` |
| `captureLogin` | `POST /capture-station/login` `{ identifier, password }` | device cookie + account | `200 { accessToken, expiresIn, user: { id, displayName }, device }` (no role) |
| `refreshCaptureSession` | `POST /capture-station/refresh` | device + capture refresh cookie | new capture token (rotates the refresh); also restores after a reload |
| `captureLogout` | `POST /capture-station/logout` | capture refresh cookie | ends the employee's capture session on that device; no access token needed |
| `getCaptureConfig` | `GET /capture-station/config` | device + capture session | `{ maxFileSizeMb, maxSelectedPages, uploadsAvailable, reason }` — the minimum |
| `submitCaptureDocument` | `POST /capture-station/documents` (multipart, `Idempotency-Key`) | device + capture session | same body as `POST /documents` (PDF only from the station); `202 { submissionId, documentId, queuePosition, receivedAt, duplicate }` |

Statuses and shapes: `docs/api/openapi.draft.yaml`. Capture-device statuses: `pending`, `active`, `revoked`, `enrollmentExpired` (derived by the server). New error codes: `deviceNotEnrolled` (401), `deviceRevoked` (403),
`enrollmentCodeInvalid` (400), `idempotencyConflict` (409); everything else reuses the existing closed list (`invalidCredentials`, `accountDisabled`, `unauthenticated`, `forbidden`, `fileTooLarge`, `tooManyPages`,
`unsupportedFileType`, `storageFull`, …). The frontend shows its own Arabic/English text and never the server's `message`.

## 3. Audit events (existing categories only)

`employeeAccounts`: `deviceEnrollmentCreated`, `deviceRevoked`, `deviceReplaced` (actor = Admin, device named) · `authentication`: `deviceEnrolled` (device), `deviceEnrollmentRejected` (no code), `captureLoginSucceeded`, `captureLoginFailed`,
`captureSignedOut` (actor = employee, device named) · `uploads`: `documentUploaded` (actor = employee, subject = file name **and** device).

## 4. Deployment prerequisites

HTTPS on the LAN with a certificate trusted by the phones (secure cookies and the camera both require it); one origin for the SPA and the API; the cookies' `Path=/api/v1/capture-station`; large uploads allowed and a long
request timeout (the frontend allows 10 minutes); `Permissions-Policy: camera=(self)` if the header is set; synchronized clocks. See the Backend handover §21 and `docs/decision-53-capture-stations.md` §9.

## 5. Tests that need the real Backend and real phones (not done)

| ID | Test |
|---|---|
| T-12 | Every AC-23…AC-30 against the real service (not the contract server), including direct API calls with a capture token to desktop endpoints, a desktop token to station endpoints, the capture cookie to `/auth/refresh`, and a forged owner field |
| T-13 | Two phones, two employees, concurrent submissions: both stored once, owned correctly, FIFO positions distinct; a restart of the Backend loses and duplicates nothing |
| T-14 | Interrupted upload on a real Wi-Fi: the answer is lost, the retry with the same key creates one document |
| T-15 | Revocation while a submission is in flight; deactivation of an employee with an open capture session |
| T-16 | HTTPS on the LAN from a physical Android phone (and iPhone), certificate trust, camera permission, rear camera. *Done for one Android phone against the contract server (12 of 14 manual checks, docs/decision-53-capture-stations.md §12); not against a real Backend* |

## 6. What the development contract server only SIMULATES (the Backend must really provide it)

The contract server (`scripts/contract-server/server.mjs`) is a test tool. Its `--auto-process` worker, in-memory state and header handling are conveniences, not designs.

| Area | Contract server today | The Backend must |
|---|---|---|
| Processing | Opt-in single worker that writes FIXTURE sample text (`--auto-process`, labelled `X-AIDP-Simulation` and `processingSimulated`) | Run the durable FIFO queue with concurrent workers where resources allow, the real model, recovery after a restart without loss or duplication (decisions 22–24), pause while storage is full (35), cancel on delete (45) |
| Upload validation (AC-31) | Reads the PDF with pdf-lib: `invalidPdf`, selection `outOfRange`, real page count recorded | The same, plus antivirus or content scanning if the institution requires it, and a hard limit on pages and decompressed size |
| Persistence | In memory; a restart loses documents, devices, enrollments and sessions | A database and file storage with backups (decisions 25–30), device and session records that survive restarts |
| Cookies | `Secure` only behind a trusted proxy that sends `X-Forwarded-Proto: https`; no `__Host-` prefix | Set `Secure; HttpOnly; SameSite=Strict` itself over TLS, with scoped paths and rotation |
| Authorization | Role checks, device and capture-session checks in one process | Enforce every rule server-side on every operation (AC-23 … AC-30), store codes, credentials and refresh tokens only as hashes |
| Abuse limits | None | Rate limiting and lockout for enrollment codes and sign-in (Q-A10) |
| Idempotency | Keys kept forever in memory | A retention window (24 h proposed) shared by all instances |
| Headers | None (the Caddy proxy in front adds CSP and `Permissions-Policy`) | CSP, `Permissions-Policy: camera=(self)`, `X-Content-Type-Options`, HSTS once served from a host name |

| ID | Criterion |
|---|---|
| AC-31 | **Uploads are read.** A PDF that is unreadable, truncated, empty or encrypted is `400 invalidInput` (`fields.file = invalidPdf`); a selection beyond the real last page is `400 invalidInput` (`fields.selectedPages = outOfRange`, `details.pageCount`); the recorded `totalPages` is the file's own page count, never the client's |