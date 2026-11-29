# AIDP — Final frontend remediation (consolidated report)

Written for: **the project owner** (closure decision) and, for §7 and §8, the Backend and AI developers. Branch `batch-e-wave-2`, HEAD `1500f46`, **uncommitted, unpushed**:
no commit, push, merge, PR, stash, reset or branch switch was made. Frontend only: **nothing here was run against the real Backend or the real AI** (neither exists
for the frontend team yet). Everything HTTP was verified against the **proposed** contract, scripted responses or the development contract server, which is a test tool
and **not** the Backend. No readiness percentage is claimed.

This report answers the independent Final Frontend Closure audit (verdict **CONDITIONAL PASS**, twelve findings). The audit findings are kept as history: each row
below keeps its original ID and says where it was corrected.

Status vocabulary: **Fixed and verified** · **Frontend portion fixed; real integration pending** · **Deferred with justification** · **Unresolved**.

## 1. The workflow that did not change

The project owner confirmed the intended workflow and it is unchanged: the AI extracts, the information is shown, the user reviews, edits, deletes or adds what is
needed, approves, and the approved corrected information is the final result available for export. No review step, confirmation, provenance label, user-visible
extraction version or editing restriction was added. Internally four things are kept apart: the **original AI extraction**, the **editable working result**, the
**approved result**, and **server-owned processing state and attempt history**.

## 2. Remediation matrix

| ID | Finding | Status | Where |
|---|---|---|---|
| H-1 | Production screens called real operations simulations | **Fixed and verified** (frontend wording); real integration pending for the operations themselves | §3.1 |
| M-1 | A network blip while following a reprocess job became a failed page | **Fixed and verified** against the proposed contract and the contract server; real integration pending | §3.2 |
| M-2 | A page save could carry server-owned data | **Frontend portion fixed; real integration pending** (Backend enforcement is **Q-I1, Blocking**) | §3.3 |
| M-3 | Traceability statuses claimed too early | **Fixed and verified** (documents + a test) | §3.4 |
| L-1 | A tab could revoke another user's session | **Frontend portion fixed; real integration pending** (logout scope **Q-I5**) | §3.5 |
| L-2 | Obsolete polling was never cancelled | **Fixed and verified** | §3.6 |
| L-3 | Service-wide revision used for approval and reprocessing | **Fixed and verified** | §3.7 |
| L-4 | Lock kept after a failed re-check | **Fixed and verified** | §3.8 |
| L-5 | Sign-in screen had no keyboard focus handling | **Fixed and verified** (unit + real browser) | §3.9 |
| L-6 | Stale documentation | **Fixed and verified** (two documents are guarded by tests) | §3.10 |
| L-7 | PDF.js evaluation / strict CSP | **Fixed and verified** for the paths exercised; JBIG2 and the deployment policy **remain untested** | §3.11 |
| L-8 | Flaky admin browser check; chunk warning | Check **fixed and verified** (stable over repeated runs, §5); chunk warning **partly addressed, remainder deferred with justification** | §3.12 |

## 3. Root cause and correction, finding by finding

### 3.1 H-1 — wording that described real operations as simulations

* **Root cause.** About twenty interface texts had been written for the development simulation and were shown **unconditionally**: the restore confirmation ("nothing will
  actually be restored"), the backup create / verify / empty / encryption texts, the approval note and success notice, the "not yours" and "not found" review screens
  ("kept in this browser tab's memory"), the processing buttons ("(demo)"), the candidate comparison, the upload note ("connected in a later phase") and the limits note
  ("not connected"). The HTTP-mode browser check and the tests did not look at wording.
* **Correction.** Each such text now has **accurate wording for the real service under its normal key**, and its simulation wording under the same key with the suffix
  `Mock` (`src/i18n/modeKey.js`, `mockKey(key, isMock)`). The simulation wording is chosen only when `isMock === true`; a service that does not say so is treated as
  real, because claiming "nothing will really happen" about a real operation is the dangerous mistake. Components: `RestoreDialog`, `BackupsPage`, `ApprovalPanel`,
  `ProcessingPanel`, `DocumentReviewPage`, `UploadDocumentPage`. A dead "(demo)" key and two "this phase / this stage" phrases were removed.
* **Destructive restore.** With the real service the confirmation says plainly: this is a real restore; the system's current data is replaced by the backup; everything saved
  after the backup's date is lost unless the protective backup is restored later; writing is blocked while it runs; the explicit acknowledgement is still required. A restore
  is reported complete only after the server's confirmed result ("the server reported that the restore is complete"). Backup created / verified notices appear only after the
  server answered.
* **Not claimed.** The encryption text states the approved *policy* and says encryption and key custody are the server's responsibility; the frontend does not (and cannot)
  verify them.
* **Regression tests** (`tests/remediationUi.test.js`): both languages × both modes for every changed text; `mockKey` strictness; a guard that fails if any translation
  mentioning a simulation, demo or "this stage" sits under a key not on a reviewed simulation-only list (nothing new can slip into a real screen); component renders of the
  restore dialog, approval panel and processing panel in Mock, real and flag-less modes; plus HTTP-mode browser assertions (`http-mode.check.mjs`: the review screen text, the
  approval note, a missing document, the upload note). Two existing tests whose input relied on "no flag means simulation" now state `isMock: true`; their assertions are unchanged.

### 3.2 M-1 — lost contact is not a processing failure

* **Root cause** (reproduced before the fix with a scratch script: the page became `failed / network`, a failed attempt was recorded and autosave saved the false state to the
  server). `waitForPage` let any transport error of the job poll surface as `network`, which the review session treated like a failed extraction.
* **Correction.**
  * *Adapter* (`httpWorkflowServices.js`): a failure to **reach** the server (no answer, or 5xx) is retried with bounded backoff (1, 2, 4, 8, 15 s; restarting with every poll). When
    the retries run out the error is the new code `processingStatusUnavailable` ("we lost contact"), distinct from `network`, from a confirmed job failure and from the 15-minute
    `processingWaitTimedOut`. Confirmed answers (a failed job, 401, 403, 404, 409) are never retried; the caller's cancellation stops the backoff at once.
  * *Duplicate jobs:* a request that got no answer is followed by **asking the queue first**; an existing job is followed instead of a second request being sent, and if the
    queue cannot be asked nothing is sent. A job this adapter is still following is followed again rather than created twice.
  * *Session* (`reviewSession.js`): `processingStatusUnavailable` (and a raw `network` error) restores the page's previous status and content, records **no** attempt, marks no page
    failed, persists nothing, and shows the new notice ("contact with the server was lost; the job was not cancelled and was not reported as failed; it may still finish; your edits
    did not change; a duplicate job is not created"). An ended session (Decision 51) is unchanged: interrupted, not failed.
* **Regression tests** (`tests/remediation.test.js`): temporary disconnection and recovery (growing delays, exactly one job), 5xx on the poll and on the result read, bounded
  exhaustion, confirmed failure not retried, 401/403/404/409 not retried, cancellation during the backoff, the 15-minute limit still distinct, three duplicate-job cases, three session
  cases, and **two end-to-end tests** with the real session, adapters and API client against the contract server while the test cuts the connection (a **mutation check** — retries
  disabled — made the end-to-end test fail, proving it can).

### 3.3 M-2 — server-owned fields and the explicit save request

* **Root cause.** A save serialized the complete `Page` it had received (`serializePage(page, true)`), including `processing` and `originalExtraction`, and the HTTP adapter sent it as is;
  the draft did not mark them server-owned and the contract server stored the page exactly as sent.
* **Correction (frontend-owned portion).**
  * `serializeEditablePage` (`serialization.js`) and `toSavePageRequest` / `validateSavePageRequest` (`src/domain/document/saveRequest.js`): a save carries **`id`, `pageNumber`, `review`,
    `elements`** and nothing else. The HTTP adapter builds the body **by name** and refuses a request that is not valid before it is sent, so whatever a page object carries never
    reaches the wire. A change of processing state alone is no longer an edit and sends no save.
  * Candidates are decided through `POST …/candidate/accept|reject` (the server replaces the page content and keeps the result); the original extraction and the accepted-result history
    are never discarded by the frontend.
  * *Mock implementation:* the in-memory store has a **user door** (`savePages` / `saveDraft`: editable part only, server-owned state kept even if forged) and a **server door**
    (`writeServerPages`, used by the simulated queue and by the session's report of a processing result). *Contract server:* rejects `processing`, `originalExtraction` and unknown
    fields with `400 invalidInput / serverOwnedField` and applies only `elements` and `review`. *OpenAPI draft:* new `PageSaveRequest` (`additionalProperties: false`), `readOnly` on
    `Page.processing` and `Page.originalExtraction`, marked **PROVISIONAL**.
* **Backend responsibility (not decided here).** **Q-I1 (Blocking):** the Backend must reject or ignore writes to server-owned fields and derive state itself; **Q-I2 (Blocking, joint):**
  what `originalExtraction` holds after an acceptance. The contract server's refusal is a test tool and **is not evidence** of real security.
* **Regression tests:** exact key sets; deep copy; hostile objects reduced by name; validator verdicts; the HTTP store's wire body (including the whole-document path and local refusal);
  a review session whose edits, deletions and additions save editable content only and leave the stored original extraction and processing state untouched; the in-memory store's two doors;
  the accept call; and, against the contract server, a hostile save that is refused with nothing changed and an ordinary correction that changes the working content only.

### 3.4 M-3 — requirements traceability

Decisions **13, 49 and 51** moved from "Implemented and verified" to "Implemented against proposed contracts, awaiting real integration" (each depends on open Backend questions: Q-B2/Q-G1/Q-I1,
Q-B4/Q-I1/Q-I2, Q-A2/Q-A4/Q-A9). Totals are now **4 / 25 / 17 / 1 / 3 / 0 / 1** (verified-frontend-only / awaiting integration / Blocked by Backend / Blocked by AI / joint / not implemented /
superseded = 51). Every decision carries three separate **verification levels** (frontend behaviour, proposed contract, real Backend/AI) — across the 51 rows: 23 verified through the contract
server, 10 with scripted responses only, 17 frontend-only, 1 superseded, **0 verified against a real Backend or AI** — and a "Remediation" line wherever H-1/M-1/M-2/L-x touched it. All 51
decisions were re-read against `AIDP_50_Decisions.pdf` and the Decision 51 text; no decision was found violated.

### 3.5 L-1 — cross-account session isolation

* **Root cause.** A refresh that answered for another user was refused (never adopted), but the tab then ended and sent `POST /auth/logout` with the **shared cookie**, which revokes that
  other user's session (reproduced by a scratch script: `refresh → logout`).
* **Correction.** `httpAuthService` remembers that the cookie currently belongs to another user and sends no logout while that is true; the flag clears when this tab signs in again. Decision
  51 is unchanged (hidden content, memory-only edits, same user only). **Still open:** an explicit logout in a tab whose user differs from the cookie's owner reaches the server with the shared
  cookie — **Q-I5** (with Q-A8) asks that logout revoke the session of the presented access token.
* **Tests:** refusal sends no logout (normal and with unsaved edits, where the gate appears and only the owner may recover); a normal session end still logs out; an explicit logout after signing
  in again is sent.

### 3.6 L-2 — obsolete polling

`pageProcessing.detach` now aborts the wait an adopted session started (and forgets it, so a re-opened session gets a fresh one); `pageProcessing.reset()` stops every wait and forgets every
remembered job when the user signs out or changes (`bootstrap.jsx`). Aborting a wait sends nothing: **no request that could cancel the server job exists** (asserted). The job stays known, so a
re-opened session follows it again.

### 3.7 L-3 — revision ownership

The review session passes **its own store's validated base revision** (`store.baseRevision()`) with every approval and reprocess request. The application no longer wires any service-wide
revision (`revisionOf` remains only as an explicit fallback for embedders and tests); without the session's revision nothing is sent. Tests: explicit revision wins; application wiring refuses
without one (and a source scan keeps `knownRevision` out of the two wiring files); the session passes its base to both ports.

### 3.8 L-4 — lock cleanup

A lock taken during a re-check that then **fails** (a newer server revision) is released, and the lock state becomes "available"; the preserved edits stay in memory and visible read-only. It is
released **only when this user was granted it** in that check: another editor's lock, an unreachable lock service, and a lost document never trigger a release. A later check takes the lock again
and editing resumes. Tests: all four cases plus the holder-only release call.

### 3.9 L-5 — keyboard access of the sign-in screen

`ReauthGate` moves focus into the screen when it appears and at every step (account field, then password; heading while the check runs; the "check again" button when it failed), traps Tab and
Shift+Tab inside it, and `AppLayout` returns focus to the page content when it closes. The interface behind stays hidden, inert and `aria-hidden`. Verified in a **real browser**
(`decision51-mock.check.mjs`: focus inside, ten Tab presses never leave and visit at least three controls, Shift+Tab, nothing behind reachable, alert-dialog semantics, focus returns) and by render tests.

### 3.10 L-6 — documentation

`docs/api/error-codes.md` (Decision 51 hides the document instead of keeping it on screen; 51 decisions; no "new" markers for codes the frontend handles; the two client-side codes added),
`src/services/pdfjsAssets.js` (no sub-path promise), and the handovers, register, readiness note and README (§7). Two statements are guarded by tests.

### 3.11 L-7 — PDF.js evaluation and CSP

* The installed PDF.js (6.5.438) **has no `isEvalSupported` option and contains no dynamic code evaluation** (`eval(`, `new Function(`): a test scans the shipped worker, the library and the
  vendored decoders. Both `getDocument` calls nevertheless pass `isEvalSupported: false` (a harmless guard against a downgraded build) beside `enableXfa: false` and `useWasm: false`.
* **Strict CSP evaluated, not loosened:** `scripts/browser-checks/csp.check.mjs` serves the production build with `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:;
  font-src 'self'; connect-src 'self' blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'` (no `unsafe-inline`, `unsafe-eval` or
  `wasm-unsafe-eval`), signs in, opens four screens and renders a real Arabic PDF: **zero violations** from the page and the worker, with a negative control (workers forbidden) that is reported.
* **Not tested, honestly:** JBIG2 with a real file (still no encoder/sample), every screen, every PDF feature, and the institution's real deployment policy (the reverse proxy's, to be validated with this check).

### 3.12 L-8 — flaky check and chunk warning

* **Check.** The admin script asserted the notifications page right after the URL changed, before the router had rendered it (reproduced on an idle machine, §3 of the audit). It now waits for the rendered
  state the assertion checks (page title shown and the bell panel gone); the assertion itself is untouched. Stability: §5.
* **Chunk warning.** The application and the framework were one 786 kB chunk. The framework (React, React DOM, React Router) is now its own chunk (312 kB) and the application chunk is 484 kB
  (`vite.config.js`, `codeSplitting`): a browser that has the framework re-downloads only the application after an update. The limit is **not** raised. **One warning remains**: the PDF.js chunk
  (500.13 kB, 0.13 kB over the limit), a third-party library already loaded lazily only when a PDF is opened; splitting a library's internals or hiding the warning would be risk or cosmetics, so it is
  **deferred as non-blocking** (a test keeps every other chunk under 500 kB).

## 4. Files changed by the remediation

Source: `src/i18n/modeKey.js` (new), `src/i18n/translations.js`, `src/domain/document/saveRequest.js` (new), `serialization.js`, `src/state/documentSession/reviewSession.js`, `src/services/httpWorkflowServices.js`,
`httpDocumentService.js`, `httpAuthService.js`, `documentStore.js`, `workflowErrors.js`, `approvalService.js`, `documentWorkflowService.js`, `pdfDocumentService.js`, `pdfMetadataService.js`, `pdfjsAssets.js`,
`src/dev/mockProcessingQueue.js`, `src/bootstrap.jsx`, `src/components/admin/RestoreDialog.jsx`, `src/pages/BackupsPage.jsx`, `ApprovalPanel.jsx`, `ProcessingPanel.jsx`, `ReauthGate.jsx`, `AppLayout.jsx`,
`DocumentReviewPage.jsx`, `UploadDocumentPage.jsx`, `vite.config.js`, `package.json`. Contract server: `scripts/contract-server/server.mjs`. Browser checks: `csp.check.mjs` (new), `static-server.mjs`,
`admin.check.mjs`, `http-mode.check.mjs`, `decision51-mock.check.mjs`, `run-all.mjs`. Tests: `tests/remediation.test.js` (new), `tests/remediationUi.test.js` (new), small updates to `ui.test.js`,
`systemAdminUi.test.js`, `contractServices.test.js`, `traceability.test.js`. Documents: this report, `docs/api/openapi.draft.yaml`, `questions.md`, `error-codes.md`, `docs/requirements-traceability.md`,
`docs/backend-integration-handover.md`, `docs/ai-integration-handover.md`, `docs/batch-e-integration-readiness.md`, `README.md`.

## 5. Verification

The exact results are in §10. In short: every automated check passes; every browser script passes when run on its own; **the complete Mock browser suite did not pass cleanly in one run** (one script hit a Chrome DevTools timeout) and one admin run failed in an unrelated step — both are reported in §10 as unexplained, non-reproduced flakes, not as passes.

## 6. Requirements traceability totals

Implemented and verified (frontend-only) **4** (4, 5, 20, 21) · Implemented against proposed contracts, awaiting real integration **25** · Blocked by Backend **17** · Blocked by AI **1** (50) ·
Requires joint contract agreement **3** (11, 38, 40) · Not implemented **0** · Superseded **1** (10). Real-integration-verified decisions: **0**.

## 7. Open questions added or changed (owners)

| ID | Owner | Priority | Subject |
|---|---|---|---|
| Q-I1 | Backend | **Blocking** | Server-owned page fields: reject or ignore, and who stamps `review.confirmedAt` |
| Q-I2 | Joint (Backend + AI) | **Blocking** | What `originalExtraction` holds after a candidate is accepted; where earlier accepted results go |
| Q-I3 | Backend | Non-blocking | An idempotent reprocess (or an idempotency key) so a lost answer cannot create a duplicate job |
| Q-I4 | Backend | Non-blocking | Acceptable polling-retry load; `503` / `Retry-After` while restarting |
| Q-I5 | Backend | **Blocking** (with Q-A8) | Which session a logout revokes when a browser's tabs share one cookie |
| Q-A8, Q-B2, Q-B4, Q-G3 | Backend / Joint | unchanged | Texts extended with the remediation facts |

## 8. Remaining Backend, AI and joint blockers

* **Backend (Blocking):** Q-A2, Q-A4, Q-A8, Q-A9, Q-B1, Q-B2, Q-B7, Q-C1, Q-C3, Q-C4, Q-D1, Q-D3, Q-G1, **Q-I1**, **Q-I5**; deployment: HTTPS on the LAN for the `Secure` refresh cookie.
* **AI / joint (Blocking):** Q-B3, Q-B6, Q-G3, Q-H1, Q-H3, **Q-I2**.
* **Real two-account and real-service UAT** (T-1 to T-11, AC-1 to AC-22 in the Backend handover) cannot start until those exist.

## 9. Remaining security and deployment limitations

* Frontend security controls only shape the interface; **every permission, ownership, lock, revision, revocation and the refusal of server-owned writes must be enforced by the Backend**.
* Decision 51 is memory-only by design (a reload or closing the tab loses the edits; the screen says so); cross-tab logout is a convenience and does not reach other browsers or devices.
* A strict CSP was evaluated only on the exercised paths; the deployment's real policy belongs to the reverse proxy. **JBIG2 was never run with a real file.**
* The application is served from the origin root only (no sub-path hosting). Browser checks use the installed Chrome/Edge and are sensitive to machine load.
* One chunk-size warning remains (PDF.js, §3.12).

## 10. Exact verification results

All commands were run sequentially on one machine (Windows, Git Bash, installed Chrome), with nothing else running. Nothing was run against a real Backend or AI.

| Check | Result |
|---|---|
| `npm test` | **1361 tests, 281 suites: 1361 passed, 0 failed, 0 skipped, 0 cancelled, 0 todo** (baseline 1297 + 64 new: 47 in `remediation.test.js`, 17 in `remediationUi.test.js`) |
| `npm run lint` | clean: 0 warnings, 0 errors (one warning in a new test was fixed) |
| `npm run build` | succeeds; framework 312.13 kB, application 484.04 kB, PDF.js 500.13 kB (the one remaining warning, §3.12) |
| `git diff --check` | exit 0; untracked non-vendored files scanned: no trailing whitespace or conflict markers |
| Mock browser suite (`run-all.mjs`, 12 scripts) | **11 scripts passed, 1 failed.** layout 80/80 · image rotation 81/81 · review 29/29 · navigation 7/7 · integration 13/13 · UAT 184/184 · **auth 40 passed, 1 failed** (script aborted with `CDP call timed out: Runtime.evaluate` at the "confirm leave → sign out" step) · employees 48/48 · admin 77/77 · documents 106/106 · documents-admin 35/35 · Decision 51 + cross-tab (Mock) 21/21 (15 before; 6 new keyboard checks) |
| Auth script re-run on its own | **42/42 in 4 of 4 runs** — the timeout was not reproduced; it is reported as an unexplained Chrome/CDP flake, not as a pass |
| Admin script stability (L-8), after the fix | **77/77 in 11 of 12 runs** (the full suite, then 5, then 6 on their own). **One run failed in a different step** (the recycle-bin list, 5 passed / 4 failed, `No element for button[aria-label^="استعادة:"]`) and did **not** reproduce in 6 further runs. The notifications race the fix addresses never recurred. Cause of the single failure is **not established**; the check was deliberately not changed speculatively |
| HTTP mode (`http-mode.check.mjs`) | **45/45** (41 before; 4 new H-1 wording checks) |
| Offline (`offline.check.mjs`) | **19/19** |
| PDF offline (`pdf-offline.check.mjs`) | **22/22** (including the negative control) |
| Cross-tab (`cross-tab.check.mjs`) | **22/22** (two real tabs, incl. shared-cookie user switch) |
| Strict CSP (`csp.check.mjs`, new) | **9/9**, zero violations, negative control reported |
| Production bundle (`auth-production.check.mjs`) | **14/14** |
| Type checking | not configured (plain JavaScript) |

Notes on how the evidence was gathered: HTTP mode, Decision 51 (Mock) and the first CSP run happened before the last documentation and test-only edits; production source did not change after them. The Mock suite was read from its log, not rerun. Mutation checks (temporarily disabling the retries) made the end-to-end M-1 test fail, then the temporary test copy was deleted. Test servers started for the checks were stopped; a stale `vite preview` left over from the audit phase was found on port 5198 and killed; no listener remains.

### Existing tests that were adapted (none removed, none weakened)

Twelve existing tests failed after the intended changes and were adapted to the new contract; each assertion's intent is unchanged or stronger: two Mock-wording tests now state `isMock: true` (`ui.test.js`, `systemAdminUi.test.js`); the adapter probe and the lost-update tests use a valid save-request page (`contractServices.test.js`, `documentService.test.js`); two recovery tests count the store's server door instead of a user save (`reviewFixes.test.js`, `stabilization.test.js`); the PDF options test also expects `isEvalSupported: false` (`pdfAssets.test.js`); the Vite guard now allows exactly the framework split and nothing else (`viteCache.test.js`); the question-id checks cover section I (`traceability.test.js`).

## 11. Final status of each finding

| ID | Final status |
|---|---|
| H-1 | **Fixed and verified** (frontend wording; the real operations still need the real Backend) |
| M-1 | **Fixed and verified** against the proposed contract and the contract server; Q-I3 and Q-I4 for the Backend |
| M-2 | **Frontend portion fixed; real integration pending** — Backend enforcement is Q-I1 (Blocking), original extraction after an acceptance is Q-I2 (Blocking, joint) |
| M-3 | **Fixed and verified** |
| L-1 | **Frontend portion fixed; real integration pending** — logout scope Q-I5 (Blocking with Q-A8) |
| L-2, L-3, L-4, L-5 | **Fixed and verified** |
| L-6 | **Fixed and verified** |
| L-7 | **Fixed and verified** on the exercised paths; **JBIG2 with a real file and the institution's CSP are untested** |
| L-8 | Notifications race **fixed and verified** (see §10); chunk warning **partly addressed**; the PDF.js chunk warning **deferred with justification**; **an unexplained one-off flake in the admin recycle-bin step and one in the auth script remain unresolved** |

## 12. Closure recommendation

The frontend defects of the audit are corrected and covered by tests. I recommend closing the frontend **subject to**: (1) the project owner's manual UAT (the prioritised list is in the final chat report), (2) the Backend and AI answering the Blocking questions above, and (3) a second look at the two unexplained browser-check flakes if they recur on the owner's machine. **Nothing is claimed about the real Backend or AI.** No commit, push, merge, stash or reset was made; the work is waiting for the project owner's approval.

## 13. Post-closure UAT finding — saved edits lost after an expiry in Mock mode (Decision 51 follow-up)

**Observed (manual UAT, reproduced twice, Mock mode).** Demo employee, the 8-page demo document (6 pages selected), text edited without pressing *Save draft*, "Simulate an expired session", same employee signs in again without reloading: the application returns to the same document but every text change is gone; once the autosave indicator had said "saved".

**Root cause (not caused by the remediation: the wipe is in the committed baseline).** The edits had been **autosaved** (800 ms) before the expiry, so nothing was unsaved and Decision 51 correctly had nothing to preserve: `authStore.expireSession()` ended the session normally. `AuthProvider` then wiped the in-memory document store whenever the user went from someone to nobody (`shouldClearSessionData`), **for every kind of session end**, and the Mock document service re-seeded the demo document on the next read. In development that store *is* the server, and a real server never forgets saved data on an expiry. Unsaved edits were never affected (Decision 51 keeps the user, so no wipe ran). HTTP mode was never affected: its `reset()` clears only a revision map and the saved edits live on the server.

**Fix (smallest safe).** One pure rule in `src/state/auth/sessionData.js`, wired through a synchronous `onStateChange` hook of the auth store and one effect in `AuthProvider` (`bootstrap.jsx` passes `keepDataOnExpiry={documentService.isMock}`):

| Event | Local (Mock) document data |
|---|---|
| Session ends by an **expiry** | **kept** (Mock only), remembered for the same user |
| Same user signs in again | nothing wiped: the saved edits are there |
| **Explicit sign-out**, a **logout signalled by another tab**, a discard of preserved edits | **wiped** after the old screens unmounted (they store their pending edits while unmounting), as before |
| A **different user** signs in | **wiped synchronously inside the store, before any listener or render can see that user** |
| Decision 51 (unsaved edits) | unchanged: the user is never ended; same-user recovery, revalidation, revision and lock checks as before |
| HTTP mode | unchanged: an expiry still wipes exactly as before (`keepOnExpiry` is false); real authorization stays the Backend's |

Nothing is written to localStorage, sessionStorage or IndexedDB; a reload still loses Mock data (the screens say so). No product decision changed.

**Why the earlier tests missed it.** Every Decision 51 test (unit and browser) built *unsaved* work on purpose (failing saves / a huge autosave delay), so they exercised only the recovery branch; no test covered "saved edits + expiry + same user"; `shouldClearSessionData` was tested only for single transitions, never for the `user → nobody → same user` sequence an expiry produces; and the HTTP tests pass naturally because the server keeps saved data.

**Regression tests (all four kinds).** *Unit* — `tests/sessionData.test.js` (8): the rule for expiry, different user (synchronous), explicit sign-out (after unmount), logout elsewhere, HTTP wiring, start-up restore, failed attempts. *Integration* — the same file (6) with the real auth store, mock auth, in-memory documents and a review session: saved edit + expiry + same user; unsaved edit + expiry (Decision 51 intact, another user refused, saved after re-authentication); different user (the store is already empty when that user is first visible to a listener); explicit sign-out; cross-tab logout with saved edits (wiped) and with unsaved edits (gate, nothing wiped); HTTP wiring; no web-storage writes. *Guard* — the same file (5): `AuthProvider` no longer wipes on every `user → null`, the flag is `documentService.isMock` and never a constant, the store tells the guard before any listener, the rule contains no storage API. *Browser* — `decision51-mock.check.mjs` (+10 checks): autosaved edit, expiry, same user (edit present, no reload); the Admin after an expiry (edit nowhere); explicit sign-out; logout in another tab. **Mutation checks:** reverting to "wipe on every end", removing the different-user wipe, running the hook after the listeners, and (in a real browser) turning the flag off each made the corresponding tests fail — the browser run reproduced the reported symptom exactly.

**Remaining limitations.** Mock data still lives only in the memory of the tab (a reload loses it); while an expired session is waiting for the same user, the previous user's data is still in memory behind the login screen (it is never rendered, and is wiped before any other user sees anything); an Admin who opens a document does not extract an untouched one (existing behaviour). Nothing here was run against the real Backend.

**Manual UAT (Mock mode, `npm run dev`, do not reload at any step).**
1. Sign in as `employee` / `employee-dev`; open the 8-page demo document (`/corrections/review/demo-review-8-pages`); wait until text appears; type a recognisable phrase in the first text box and click outside it.
2. Wait until the indicator says "all changes saved". Without pressing *Save draft*, press **Simulate an expired session**. Expect the login page ("your session ended"), **not** the re-authentication gate, and the phrase nowhere on screen.
3. Sign in as `employee` again. Expect the same document **with your phrase**.
4. Repeat 1–2, then sign in as `admin` / `admin-dev`. Expect no trace of the phrase anywhere.
5. Repeat 1; click the sidebar **Sign out**, sign in as `employee`, open the demo document from the correction queue. Expect the original text (the sign-out wipes).
6. Open two tabs as `employee`; in tab A type a phrase and wait for "saved"; in tab B click **Sign out**. Tab A returns to the login page ("signed out in another tab"); sign in again in tab A and open the document from the queue: no phrase.
7. Decision 51 itself (unchanged): tick *Simulate a saving failure*, type a phrase, press **Simulate an expired session**. Expect the re-authentication gate, no document content in the page, `admin` refused, `employee` recovers the phrase.

## 14. Confirmed manual UAT results (project owner, 2026-11-29)

The project owner ran the final manual scenarios by hand. They are recorded exactly as reported; **none of them involved the real Backend or the real AI model, which do not exist for the frontend team.**

| # | Environment | Scenario | Result |
|---|---|---|---|
| 1 | **Mock** (development simulation) | Saved document edits survive a simulated session expiry and the same user signing in again | **PASS** |
| 2 | **Mock** | Another account cannot access the previous user's retained edits | **PASS** |
| 3 | **Mock** | Explicit logout clears the temporary document data | **PASS** |
| 4 | **Mock** | Cross-tab logout works and clears the temporary document data | **PASS** |
| 5 | **Mock** | Decision 51: unsaved edits survive session expiry, the protected content is hidden, another account is rejected by the recovery gate, and the original employee recovers the edits | **PASS** |
| 6 | **HTTP contract server** (a development test tool, **not** the Backend) | Employee authentication | **PASS** |
| 7 | **HTTP contract server** | Saved edits persist after a browser refresh | **PASS** |
| 8 | Offline | Internet disconnected while the local servers kept running: document editing and saved-data persistence worked | **PASS** |

**How to read these results.** Rows 1–5 were run against the development **simulation** (Mock mode), where the in-memory document store plays the server; they confirm the Decision 51 follow-up of §13 in the real application. Rows 6–7 were run against the **development contract server**, which implements the *proposed* contract as a test tool; they confirm the frontend against the proposal, not against any real service. Row 8 confirms Internet independence while local servers stay reachable. **Real Backend integration and real AI integration remain unverified** (Backend handover AC-1…AC-22 and T-1…T-11, AI handover AI-AC-1…12 are still to be run once those exist).

**Closure.** With these results the frontend is delivered for integration. The blockers that remain are outside the frontend: the Blocking Backend, AI and joint questions of §8, HTTPS on the LAN, and the real-service tests above.
