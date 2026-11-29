# Batch E — Integration readiness and frontend completion (consolidated report)

Written for: **the project owner and the independent Final Frontend Closure audit**. Branch `batch-e-wave-2`, **uncommitted, unpushed** (no commit, push, merge, PR or branch deletion was made).
Frontend only: **nothing here was run against the real Backend or the real AI** (neither exists for the frontend team yet). Everything HTTP was verified against the **proposed**
contract and the development contract server, which is a test tool, not the Backend. No readiness percentage is claimed.

Status vocabulary (as requested): **Implemented and verified** · **Implemented against proposed contracts, awaiting real integration** · **Blocked by Backend** · **Blocked by AI** ·
**Requires joint contract agreement** · **Not implemented**.

Companion documents: [backend-integration-handover.md](backend-integration-handover.md) · [ai-integration-handover.md](ai-integration-handover.md) ·
[requirements-traceability.md](requirements-traceability.md) · [api/questions.md](api/questions.md) · [api/openapi.draft.yaml](api/openapi.draft.yaml) · [batch-e-wave-2.md](batch-e-wave-2.md).

> **Manual UAT (project owner, 2026-11-29).** The final manual scenarios (Mock: saved edits across an expiry, retained-edit isolation, explicit and cross-tab logout, Decision 51 recovery; HTTP **contract server**: employee sign-in and saved edits after a refresh; offline editing with local servers up) all **passed**; see [final-frontend-remediation.md](final-frontend-remediation.md) §14. They do not involve the real Backend or the real AI, which remain unintegrated and untested.
>
> **Post-audit note.** The independent Final Frontend Closure audit found twelve defects in this batch (H-1, M-1 to M-3, L-1 to L-8). They are corrected and recorded in [final-frontend-remediation.md](final-frontend-remediation.md); this report is kept unchanged as history. Where a statement below is superseded: §3/§5 (Decision 51 and the cross-tab logout) now also guarantee that a refused refresh never revokes another user's session and that the sign-in screen is keyboard-usable; §7 gained the "lost contact" notice; §11 and the traceability totals are now **4 / 25 / 17 / 1 / 3 / 0 / 1** (decisions 13, 49 and 51 moved to "awaiting real integration"); §12 item 9 (the flaky admin check) was a timing race in the check itself, not a CPU problem; §13 ("no independently actionable frontend work") is true again only after the remediation; §14 results are superseded by the remediation report (new test, lint, build and browser counts); §18's "strict CSP untested" is now "tested on the exercised paths, see the Backend handover §21".

## 1. Executive summary

| Area | Result | Status |
|---|---|---|
| Decision 51 (expired authentication with unsaved work) | Implemented: expired at once, document hidden, edits in memory only, same user (by id) only, revalidation of account/role/access/revision/lock before editing or saving resumes, no overwrite, no timer, no storage/log/cross-tab exposure; 40 unit/integration tests + 2 real-browser checks (HTTP, Mock) | Implemented and verified (frontend); Backend needs: Q-A9 |
| Finding M7 / Q-G9 | Resolved by Decision 51 (no lifetime, no discard deadline by design) | Resolved |
| Cross-tab logout | Implemented (same-origin `BroadcastChannel`, constant message, no server call from the receiver, loops/duplicates prevented, listeners cleaned, unsupported browsers safe) + a **session-isolation fix** (a shared refresh cookie could have made a tab silently become another user) | Implemented and verified; server revocation scope is the Backend's (Q-A5, Q-A8) |
| Offline PDF.js | CMaps, standard fonts and the JS JBIG2/JPEG 2000 decoders ship under `public/pdfjs/` (2.8 MB, licenses kept); rendered real PDFs in Chrome with every host but this machine unresolvable, with a negative control | Implemented and verified |
| Arabic error handling | One shared resolver; every known code has Arabic + English text on every screen; `sessionExpired` on Admin forms fixed; unknown codes are safe; the reprocessing wait timeout is no longer reported as a failed/network error | Implemented and verified |
| API consistency audit | 14 corrections/findings (§8); outdated questions fixed; duplicates merged; proposed fields written into the draft marked PROPOSED | Done; open items are Backend/AI/joint |
| Backend and AI handovers | Two authoritative documents; the AI examples are machine-checked against the frontend validator | Done |
| Traceability | All 51 decisions mapped to code, tests, Backend/AI responsibility and status; a test keeps the cited files real | Done |
| Independently actionable frontend work remaining | **None** (see §13) | — |

## 2. Baseline and working-tree verification

* Branch `batch-e-wave-2`, HEAD `1500f46` (the merged PR #1), **verified**. The working tree held **78 entries (53 modified, 25 untracked)** — exactly the expected, authorized Wave 2 state; nothing was
  reset, stashed, discarded or overwritten. The only deletion in the tree is `src/components/auth/SessionExpiredBanner.jsx`, replaced by `ReauthGate.jsx` (Decision 51).
* Baseline reproduced before any change: `npm test` **1177/1177**.
* Authoritative requirements located: `AIDP_50_Decisions.pdf` (decisions 1–50; text extracted and read in full) on the Desktop; Decision 51 and its policy from the task brief.
  (Decision numbers 1–50 in the PDF are the project's "Task 3.1" unified restatement; the PDF itself says it is a restatement, not a literal copy.)

## 3. Decision 51 — implementation and tests

**Behaviour** (all in memory; nothing about the edits ever leaves the review session):

| Requirement | Where |
|---|---|
| Expired **immediately**, never extended | `authStore.expireSession` → status `expired`; no timer exists (a test installs spies on `setTimeout/setInterval`) |
| Hide content immediately | `AppLayout` renders `ReauthGate` over a **hidden + inert** shell; the review page renders `null` (no content in the DOM; a browser check searches `innerHTML` for the typed text) |
| Preserve edits in memory only | they stay in the review session; the session commits typed-but-uncommitted text first (the inputs are about to unmount); nothing in `localStorage`/`sessionStorage`/IndexedDB, logs, errors or cross-tab messages (tests + browser scan) |
| Arabic re-authentication screen | `components/auth/ReauthGate.jsx` (phases: sign in → re-checking → blocked), Arabic and English, states the memory-only limit and that reload/closing the tab loses the edits |
| Prevent all protected operations | the API client refuses every protected request **before the network** while the gate is closed (`canSend`); sessions refuse edits, saves, processing, approval, new version, lock, candidate decisions |
| Only the same user | compared by **stable `user.id`** (never display name); another user's session is ended again and is never revalidated or shown; `login()` while expired is the same path |
| Revalidate before resuming | `reviewSession.revalidateAccess`: identity → role/permissions → document visibility (`GET …/status`, does not move the revision) → edit lock (taken first, so nobody writes between checks) → revision |
| Failure states, edits kept | reasons: permissions changed, account unavailable, access lost, **revision conflict**, lock held/lost, network, unknown. The user can check again, **view the edits read-only** (when safe) or sign out and discard (asked twice) |
| Never overwrite newer content | a newer server revision blocks the save (the server also refuses a stale `baseRevision`); tests prove the newer content is unchanged |
| Normal renewal stays transparent | an expired access token with a valid refresh cookie never shows the gate (end-to-end test) |
| Do not extend validity | nothing is sent to the server because work is unsaved |

**Tests added** (`tests/decision51.test.js`, 40): expiry/at-once/idempotent; no-timer; request gate; same-user recovery (display name may change); different-user rejection (even with the same name); failed re-authentication (wrong password, deactivated, unreachable, empty); re-check outcomes for
changed permissions, access lost/deleted/reassigned, account deactivated, network, revision conflict, lock held/lost; blocked → retry → resume; read-only viewing only when safe; late answers after sign-out cannot resume; memory-only (storage/log/error scan); suspended session refusals; interrupted reprocessing is **not** a failed run;
and **end-to-end against the contract server**: renewal transparency, expired+revoked → local refusal → other user refused → same user → save arrives, **revision conflict** (newer content intact), **lost lock** (another editor), **document trashed**, **shared-cookie isolation**, logout discards.
UI tests (`tests/documentServiceUi.test.js`): the gate in every phase and language, and the read-only banner. Updated (superseded Wave 1 intent: "screen stays visible, status stays authenticated"): `liveResource`, `httpIntegration`, `documentServiceUi`, `http-mode.check`.

**Browser:** `cross-tab.check.mjs` and `http-mode.check.mjs` (real 401s, real cookie, two tabs), `decision51-mock.check.mjs` (Mock mode, through the new dev-only "Simulate an expired session" tool).

**Backend needs** (Q-A9, provisional): stable `user.id`; lock lease not extended while signed out and `POST …/lock` idempotent for the holder; `GET …/status` returns `ownerId`/`revision`; actual token lifetimes and revocation (Q-A2, Q-A4).

## 4. M7 / Q-G9

Resolved. `docs/api/questions.md` (Q-G9 and Q-A3), `docs/batch-e-wave-2.md` (§7 row M7 and the update note), `docs/batch-e-wave-1.md` (superseded notes), the draft contract header and the traceability matrix state it accurately: **no fixed authentication lifetime and no arbitrary discard deadline**; actual lifetimes remain a Backend question.

## 5. Cross-tab logout — implementation and tests

`state/auth/authChannel.js` + `authStore.connect/handleRemoteLogout` + `AuthProvider`. The message is `{app:'aidp', v:1, type:'logout', tabId}` — no user, token, credential or content; foreign/malformed messages are ignored. The receiving tab ends its local authentication **without any server call and without re-broadcasting** (no loop, no duplicate logout request — a test counts the server's logout requests across three tabs); with unsaved work Decision 51 applies (hidden, preserved, same user); while still checking its session the late "signed in" answer cannot win; the channel is closed when nobody listens; no
`BroadcastChannel` (or one that throws) gives a no-op channel. Mock and HTTP behave the same (Mock sessions are per-tab, the signal is shared). **Not claimed:** other browsers/devices (impossible by design) or replacing the Backend's revocation.
**Session-isolation fix:** every tab of a browser shares one refresh cookie, so if another tab signed in as someone else, this tab's silent refresh would have adopted that user's session. `httpAuthService` now refuses a refresh that answers with a different `user.id` (token not adopted) and the tab ends instead.
Tests: `tests/crossTabLogout.test.js` (19; channel, store, two-tab simulations with real stores, HTTP mode against the contract server) and `cross-tab.check.mjs` (22 checks in a real two-tab browser). Q-A5 and Q-G11 updated (merged).

## 6. Offline PDF.js — assets and verification

* **Installed version:** `pdfjs-dist` 6.5.438. The app never set `cMapUrl`, `standardFontDataUrl` or `wasmUrl`, so non-embedded standard fonts, predefined CMaps and JBIG2/JPEG 2000 images (typical of **scans**) could not render correctly offline.
* **Shipped under `public/pdfjs/` (copied unchanged by `npm run assets:pdfjs`, verified by `--check` and a test):** 168 `.bcmap` CMaps + license; the 14 Foxit/Liberation standard fonts + their licenses; **only** `jbig2_nowasm_fallback.js` and `openjpeg_nowasm_fallback.js` (+ licenses) — the app opens PDFs with `useWasm: false`, so **no WebAssembly and no `wasm-unsafe-eval` CSP exception**. **Not copied:** `.wasm` binaries, the QuickJS scripting sandbox, ICC profile (only used with WebAssembly colour management), other builds/types. `public/licenses/pdfjs-Apache-2.0.txt` is served; `NOTICE.txt` names the version.
* **Configuration:** `src/services/pdfjsAssets.js` (absolute URLs under Vite's `BASE_URL`); the page-count reader needs none (metadata only). Lint ignores the vendored files.
* **Verification** (`pdf-offline.check.mjs`, real Chrome, **every host except this machine unresolvable for the page and the PDF.js worker**, local app + local backend reachable, the app served by a request-logging server): a hand-written PDF with **non-embedded ZapfDingbats + Symbol** (drawn from the shipped standard fonts, requests answered 200), a **predefined CMap** font (`UniJIS-UCS2-H.bcmap` fetched 200), a **JPEG 2000** image (decoded: left red / right blue; decoder fetched 200), and a **real Arabic PDF with embedded fonts** printed by Chrome (shaped correctly — screenshot inspected; page 2, navigation, rotation still work). No missing-asset warning, no external attempt, no local 4xx. A **negative control** blocks `/pdfjs/` and shows the JPEG 2000 image is then **not** drawn.
* **Remaining limitations (honest):** JBIG2 shares the JPEG 2000 loading path but was **not** run with a real JBIG2 file (no encoder available); fonts that are neither embedded, standard, nor installed fall back to a substitute; the unembedded fonts of other scripts rely on system fonts; a strict CSP was **not** tested; the application is served from the origin root only (the router has no `basename`).

## 7. Arabic error handling

`components/common/errorText.js` is the single mapping used by `systemErrorMessage` and `workflowErrorMessage` (Admin forms, settings, backups, recycle bin, notifications, upload, approval, export, review). Every one of the 22 proposed server codes plus every system/workflow/employee code resolves to a real Arabic and English message (test: no key is shown raw). **Fixed:** `sessionExpired` (and `unauthenticated`) on Admin/employee forms read as "your session ended" — `EmployeeError` gained `unauthenticated`, the server's `sessionExpired` is normalised to it. Unknown codes, hostile strings, stack-trace-looking text, paths and credentials read as the generic message; the server's `message`, `details` and `requestId` are never shown. The user can tell apart **network**, **session over**, **access denied**, **revision conflict**, **lock held/lost** and **validation** (pairwise distinct texts, tested). **The reprocessing polling timeout** is now `processingWaitTimedOut`: neither network nor failure nor cancellation — no failed attempt is recorded, the page keeps its content, and a new Arabic/English notice says the server job was not cancelled and may still finish (adapter + session + UI tests; the Wave 2 test that pinned it as `network` was updated to the same intention: *the wait ends*). Preserved: retry behaviour, the entered form data on a failed submit, the consistent loading/failure/retry states of `ResourceState`. No final server error code was invented. New texts: Decision 51 screens, `loggedOutElsewhere`, interrupted/timed-out reprocessing.

## 8. API consistency findings and corrections

Audited: OpenAPI draft ↔ service interfaces ↔ HTTP adapters ↔ mocks ↔ contract server ↔ canonical models ↔ error mappings ↔ questions ↔ docs (existing tests already pin adapters↔draft coverage, `x-service`, error `$ref`s; an ad-hoc cross-check of DTO fields ↔ schema found none missing).

| # | Finding | Action |
|---|---|---|
| 1 | Q-B11 still said "filters client-side today" (Wave 2 made it server-side) | corrected; Q-G8 merged into it |
| 2 | Q-A5 and Q-G11 were the same question | merged (Q-A5); Backend part = revocation scope |
| 3 | Q-A3 (401 + unsaved work) and Q-G9 (M7) answered by Decision 51 | marked **Resolved**; Backend part split out as **Q-A9** (new) |
| 4 | Q-E5/E6 sat in section G | moved to E; the draft **already had `purgeAt`** (the question said it did not) — text fixed |
| 5 | Backup record: draft has one `location`, no `verifiedAt`; screens need `locations[]` and `verifiedAt` | added to the draft as **PROPOSED** (not agreed); the adapter accepts both; the badge stays blank without `verifiedAt` |
| 6 | `/auth/refresh` did not say `user.id` must be stable; `acquireLock` idempotence and `/status` role in revalidation undocumented | documented in the draft (Decision 51 notes) |
| 7 | Draft header said "50 approved decisions", section F "50" | now 51 |
| 8 | Reprocessing wait timeout surfaced as a `network` failure | distinct code (§7) |
| 9 | `sessionExpired` fell back to "unknown" on Admin forms | fixed (§7) |
| 10 | Questions lacked an owner column; AI questions were scattered | owner column + index by owner; **section H** (Q-H1…H8, all PROPOSED) |
| 11 | Handover "limitations" (no cross-tab, 401 drops work, no CMap) outdated | pointer note in `batch-e-handover.md`; Wave 1/2 notes marked superseded |
| 12 | Contract-server README said only the document service had an adapter | corrected |
| 13 | Manual offline UAT instruction ("DevTools Offline + hard reload") tested the wrong thing | corrected in `batch-e-wave-2.md` §10 (Internet independence ≠ local server down) |
| 14 | `Q-G7` unused operations (`GET /auth/session`, `GET /documents/{id}/versions`) | **kept in the draft**; nothing removed without the Backend developer |

Checked and found consistent: logout without a valid access token (`security: []`); registration/selected pages (`file` + `selectedPages`, `totalPages` optional/informational); revisions and concurrent writes; candidate **arrival vs acceptance** (arrival does not change `revision`, accept does — draft, adapter, contract server, Q-G1 agree); candidate/attempt numbering (per document, Q-G2); queue ordering/positions; document-level locks (renew-as-check, Q-G6); approval/new version; archive query parameters; recycle-bin `purgeAt`; export formats (DOCX/XLSX/PDF/JSON only); document classes and templates (read-only); optional element coordinates (relative to the unrotated page, validated 0..1). Unresolved items were **not** finalised.

## 9. Remaining contract questions (full text and proposals in `api/questions.md`)

* **Backend:** Q-A1, **A2**, **A4**, A5 (revocation part), A6, A7, **A8**, **A9**, **B1**, **B2**, B5, **B7**, B10, B11, B12, **C1**, C2, **C3**, **C4**, **D1**, D2, **D3**, D4, E1–E6, **G1**, G4, G5, G6, G7, G10 (**bold = blocking**).
* **AI** (with the Backend): **Q-B3**, B4, **B6**, B8, B9, G2, **G3**, **H1**, H2, **H3**, H4–H8.
* **Joint:** every H question and Q-G3, Q-B3, Q-B6 are decided by Backend and AI together.

## 10. Handover documents

* Backend: [backend-integration-handover.md](backend-integration-handover.md) (architecture, status, spec location, environment, endpoints by domain, auth/session incl. Decision 51 and cross-tab, roles, lifecycle, queue, revisions/candidates, locks, approval, archive, notifications, backups/bin, storage/settings, export, open questions with priorities, **acceptance criteria AC-1…AC-19**, **real-service tests T-1…T-8**, steps to replace the contract server, approved vs provisional, Backend vs not designed, **deployment: LAN, same origin, secure-cookie transport (TLS on the LAN is a prerequisite — a `Secure` cookie is not stored over plain `http://192.168.x.x`)**).
* AI: [ai-integration-handover.md](ai-integration-handover.md) (Arabic-only, printed/handwritten, tables, fields, understanding, JSON, unseen layouts, page-level results, canonical schema, ids, coordinates, partial/empty/failed outcomes and failure codes, the candidate protocol, original vs corrected, classes/templates, **examples (machine-checked)**, open questions, **acceptance criteria AI-AC-1…12**, integration tests). The frontend never talks to the AI.

## 11. Requirements traceability (all 51)

[requirements-traceability.md](requirements-traceability.md): **Implemented and verified 7** (4, 5, 13, 20, 21, 49, 51) · **Implemented against proposed contracts, awaiting real integration 22** · **Blocked by Backend 17** (8, 16, 22–26, 28–30, 33–35, 44–47) · **Blocked by AI 1** (50, real model coordinates) · **Requires joint contract agreement 3** (11, 38, 40) · **Not implemented 0** · decision 10 superseded by 12. No Backend/AI item is classified complete because a mock exists. `tests/traceability.test.js` fails if a cited file or question does not exist.

## 12. Independently actionable frontend defects found and fixed

1. Shared-refresh-cookie **session isolation** hole across tabs (a tab could silently become another user).
2. `sessionExpired`/`unauthenticated` showed "unexpected error" on Admin forms; other known codes were missing on some screens.
3. The reprocessing **wait timeout** looked like a failed/network job.
4. An interrupted wait caused by an ended session would have been recorded as a **failed attempt** (prevented by design; tested).
5. Typed-but-uncommitted text could be lost when the screen unmounts on session end (committed on suspension).
6. In the read-only recovery view the header *Save draft* button stayed enabled (found by self-review; disabled).
7. The i18n coverage guard caught a JSX-looking comment (fixed); the linter now ignores vendored PDF.js files.
8. Stale/incorrect documentation: Q-B11, duplicates, "50 decisions", the manual offline UAT, the contract-server README.
9. Flake awareness: the layout L1 sticky check and one admin check failed **only** when I ran Node tests concurrently; both pass alone (80/80, 77/77).

## 13. Remaining frontend work

**None that is independently actionable.** What is left needs something outside the frontend: the real Backend (confirmation of every adapter, token model/lifetimes, revocation, real queue/lock/approval/export/backups, HTTPS on the LAN), the real model (result schema, coordinates, failure codes), and the two-account UAT. Explicit non-goals kept as decided: Admin-form entries and the not-yet-uploaded file are not preserved by Decision 51 (it covers unsaved **document** edits; extending it is a product decision), template editing (deferred by decision), DOCX/XLSX/PDF generation (Backend), sub-path hosting.

## 14. Results

Final runs (PowerShell for `npm test`, as documented; each on an otherwise idle machine):

| Check | Result |
|---|---|
| `npm test` | **1297 / 1297 passed** (baseline 1177 + 120 new), 0 failed, 0 skipped (~55 s) |
| `npm run lint` | clean (0 warnings, 0 errors) |
| `npm run build` | succeeds |
| Type checking | **not configured** (the project is plain JavaScript; no `tsc` step exists) |
| `git diff --check` | exit 0 for tracked files; the 243 untracked text files were scanned separately: no trailing whitespace or conflict markers |
| Mock browser suite (`npm run check:browser`, dev server) | **all 12 scripts passed, 0 failures**: layout 80, image rotation 81, review 29, navigation 7, integration 13, UAT 184, auth 42, employees 48, admin 77, documents 106, documents-admin 35, **Decision 51 + cross-tab (Mock) 15** |
| HTTP-mode (`http-mode.check.mjs`) | **41 / 41** (was 40; M1 now asserts the Decision 51 behaviour) |
| Offline (`offline.check.mjs`) | **19 / 19** |
| PDF offline (`pdf-offline.check.mjs`) | **22 / 22** (incl. the negative control) |
| Cross-tab (`cross-tab.check.mjs`) | **22 / 22** (two real tabs) |
| Production bundle (`auth-production.check.mjs`) | **14 / 14** (no development code in the production bundle) |

New test files: `decision51` (40), `crossTabLogout` (19), `errorHandling` (12), `pdfAssets` (12), `aiHandoverExamples` (21), `traceability` (12); extended: `documentServiceUi`, `httpAdapters`, `liveResource`, `httpIntegration`.

## 15. Manual UAT — consolidated and prioritised

Run from PowerShell. Items 1–4 are the ones that matter most before real integration.

**P1 — Decision 51 (HTTP mode, two accounts).**
1. `npm run contract-server`; in another terminal `$env:AIDP_DEV_API_PROXY='http://127.0.0.1:5301'; $env:VITE_API_MODE='http'; npm run dev`. Sign in as `employee` / `fixture-employee`, open `/corrections/review/fx-ready`, type in a paragraph.
2. Make the save fail so the edit stays unsaved, e.g. `Invoke-RestMethod -Method Post -Uri http://127.0.0.1:5301/__contract/fail-next -Body '{"status":500,"times":1000}' -ContentType application/json`; then `…/expire-access-tokens` and `…/revoke-refresh`; press *Save draft*.
3. Expect: the **Arabic sign-in screen** covers everything; the editor and the typed text are **not** in the page (inspect the DOM); the screen says the edits are in this tab's memory only and are lost on reload. Sign in as `employee2` → refused. Wrong password → refused. Clear the failure (`fail-next` with `{"times":0}` then any call) and sign in as `employee` → the review page returns **with your text**; *Save draft* succeeds. Repeat with `…/bump-revision {"documentId":"fx-ready"}` before step 3's sign-in: you must get **"newer version on the server"** with *View my edits read-only* and *Check again*, and nothing is saved over the other writer.
4. **Do not** reload during the gate; confirm a reload loses the edit (as the screen says).

**P1 — Cross-tab logout.** Two tabs of the same browser, signed in. Sign out in tab 1 → tab 2 goes to the login page by itself with "signed out in another tab". Repeat with unsaved edits in tab 2 → the gate appears instead (content hidden, same user recovers). Confirm a **different browser** stays signed in (the signal does not reach it; only server revocation would).

**P1 — Offline.** Serve the production build (`npm run build`, `npx vite preview`), disconnect the machine from the **Internet but keep the local network/loopback** (do **not** use DevTools "Offline", which also cuts the local server), open the app in a **new browser profile** (empty cache): Cairo renders, Network shows no request to another host, open a PDF in the review page (try `AIDP_Arabic_Test_Document.pdf`, the Arabic sample kept outside the repository): text draws with shaped Arabic. Separately: **stop the local server** and reload — the app must say it cannot reach it and show no demo data.

**P2 — Errors.** As the Admin: expire the session while the *add employee* dialog is open → on submit the dialog shows "your session ended" (not "unexpected error"). Stop the contract server and retry any Admin action → the network message with the form data kept.
**P2 — Reprocessing wait.** Start a page reprocess and give up waiting (leave the screen / wait out the limit in a test build) → "we stopped waiting", never "failed".
**P3 — Mock mode (see also the saved-edit UAT in `final-frontend-remediation.md` §13).** `npm run dev`; in a review page tick *fail saves*, type, press *Simulate an expired session* (development tools) → same gate; `admin` / `admin-dev` is refused, `employee` / `employee-dev` recovers.
**Deferred until real services exist:** UAT-06 (review tabs, approval, export), UAT-07 (lock with two real accounts), UAT-08 (delete during processing, Admin new version) and the Backend/AI acceptance lists.

## 16. Files created and modified

See `git status` below; the groups are: **Decision 51** (`state/auth/*`, `reviewSession.js`, `apiClient.js`, `httpAuthService.js`, `ReauthGate`, `AccessRecoveryBanner`, `AppLayout`, `AuthProvider`, `routeAccess`, `DocumentReviewPage`, `useReviewSession`, translations, CSS, MockTools); **cross-tab** (`authChannel.js`); **PDF.js** (`public/pdfjs/**`, `public/licenses/pdfjs-Apache-2.0.txt`, `src/services/pdfjsAssets.js`, `scripts/sync-pdfjs-assets.mjs`, `pdfDocumentService.js`, `.oxlintrc.json`, `package.json`); **errors** (`errorText.js`, `systemErrorMessage.js`, `workflowErrorMessage.js`, `apiErrors.js`, `employeeErrors.js`, `workflowErrors.js`, `httpWorkflowServices.js`); **docs** (`backend-integration-handover.md`, `ai-integration-handover.md`, `requirements-traceability.md`, this report, `api/questions.md`, `api/openapi.draft.yaml`, `api/error-codes.md`, `batch-e-wave-1/2.md`, `batch-e-handover.md`, `batch-a-authentication.md`, `README.md`, `scripts/contract-server/README.md`); **tests and browser checks** (listed in §14, plus `static-server.mjs`, `pdf-fixtures.mjs`, `pdf-offline.check.mjs`, `cross-tab.check.mjs`, `decision51-mock.check.mjs`, `cdp.mjs` (extra Chrome switches), `run-all.mjs`).

## 17. Git status and diff summary

Branch `batch-e-wave-2`, HEAD `1500f46` unchanged, **nothing committed, pushed or merged**. Working tree: **78 modified + 1 deleted (`SessionExpiredBanner.jsx`) + 47 untracked entries** (194 files under `public/`, of which 192 are the PDF.js assets and 2 licenses; the rest are new sources, tests, checks and docs); tracked diff: **79 files, +1591 / -495**. Before this batch: 53 modified + 25 untracked (all Wave 2, preserved).

## 18. Risks, limitations and genuine blockers

* **No real Backend or AI was tested.** Everything depends on proposals (§9). The most consequential: the token model (Q-A2) and **HTTPS on the LAN** for the `Secure` refresh cookie (Backend handover §21).
* **Decision 51 is memory-only by design:** a reload, a crash or a tab close loses the edits (the screen says so); there is deliberately no recovery after that.
* **Cross-tab logout is a convenience**, not security: it does not reach other browsers/devices; the other tabs' access tokens live until they expire unless the Backend revokes them (Q-A4).
* **JBIG2** not run with a real file; strict **CSP** untested; **sub-path hosting** unsupported (origin root only).
* Browser checks use the machine's installed Chrome/Edge and are sensitive to CPU load (see §12 item 9).
* The vendored PDF.js assets (2.8 MB) must be re-synchronised after a `pdfjs-dist` upgrade (`npm run assets:pdfjs`; a test fails if they differ).
* **Nothing blocks the frontend's own scope.**

## 19. Recommended scope for the independent Final Frontend Closure audit

1. Re-run every command of §14 on a clean checkout (PowerShell) and compare the counts.
2. Review Decision 51 against the policy text line by line (`authStore.js`, `unsavedWork.js`, `reviewSession.js` §"expired authentication", `ReauthGate.jsx`, `apiClient.js` gate), then run P1 UAT 1–4 by hand; try to **leak** an edit (DOM, storage, console, network, `BroadcastChannel`) and to **hijack** it with another account.
3. Cross-tab: two real tabs (HTTP) incl. the shared-cookie user-switch case.
4. PDF: open real scanned PDFs (JBIG2/JPX), an Arabic PDF with and without embedded fonts, with the Internet unplugged.
5. Read the Backend and AI handovers as the teammates would; confirm the questions, proposed answers, acceptance criteria and the "approved vs provisional" split are unambiguous.
6. Spot-check the traceability matrix against the PDF decisions; confirm no Backend/AI item is over-claimed.
7. Confirm no secret, token or credential appears in logs, docs, tests or fixtures other than the contract server's clearly-labelled fixture passwords and the Mock dev passwords (development only).
