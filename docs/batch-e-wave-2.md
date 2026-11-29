# Batch E — Wave 2 (HTTP adapters, offline frontend, cache isolation, deferred findings)

> **Update (integration-readiness batch, same branch, still uncommitted).** Four items below were closed afterwards and are marked "→ closed": cross-tab logout (§3),
> PDF.js CMaps / standard fonts (§5), `sessionExpired` on Admin forms (§12), and finding M7 (§7), which **Decision 51** resolved. The consolidated report is
> [batch-e-integration-readiness.md](batch-e-integration-readiness.md); the authoritative handovers are [backend-integration-handover.md](backend-integration-handover.md) and
> [ai-integration-handover.md](ai-integration-handover.md). Sections below are kept as the Wave 2 record; where they differ, the integration-readiness documents win.

Branch `batch-e-wave-2` (from `main` @ `1500f46`). Frontend only: **nothing here was run against the real Backend or the real AI**
(neither exists for the frontend team yet). Everything HTTP was verified against the PROPOSED contract
(`docs/api/openapi.draft.yaml`, 53 operations in 14 tags, **not agreed**) and the development contract server, which is a test tool,
not the Backend. Not committed, not pushed.

## 1. Status vocabulary

* **Implemented and verified** — done and covered by automated or browser checks run in this wave.
* **Implemented, awaiting real integration** — done against the proposed contract; needs the real Backend/AI to be confirmed.
* **Blocked by Backend / Blocked by AI** — cannot be finished by the frontend.
* **Not implemented.**

## 2. HTTP adapters (13 were missing, not 12)

The Wave 1 note said "12 remaining adapters" but listed 13 services (authentication + 12). All 13 are now implemented; the document
service already had its adapter. In `http` mode **no service falls back to a simulation** and none simulates a success.

| Service | File | Operations of the draft it calls | Status |
|---|---|---|---|
| authService | `httpAuthService.js` | login, refresh (session restoration + silent renewal), logout | Implemented and verified (contract server, browser); awaiting real integration |
| employeeService | `httpEmployeeService.js` | list, create, update, password, deactivate, reactivate | same |
| settingsService / storageService | `httpSettingsService.js` | get, limits, preview, update / storage status | same |
| notificationService | `httpNotificationService.js` | list, read, read-all | same |
| recycleBinService, backupService, auditLogService, templateService | `httpAdminServices.js` | bin: list, trash, restore, purge · backups: list, create, protect, verify, restore · audit: paged list · templates: list | same. Backups are verified with scripted responses only (the contract server answers 501 for them, and a test pins that) |
| editLockService, approvalService, exportService, documentWorkflowService | `httpWorkflowServices.js` | lock: acquire, renew, release, (check = renew), poll · approve, new version · export, original · register, availability, queue, retry, reprocess, jobs | same |
| documentService (Wave 1) | `httpDocumentService.js` | extended: serialised session writes, candidate decisions (M3), shared in-flight reads (L7), server-side page query | same |

Shared pieces: `httpSupport.js` (cancellation passthrough, error mapping, malformed-answer refusal, shared in-flight reads),
`apiErrors.js` (unchanged mapping). Interfaces are unchanged; every mock method exists on its HTTP adapter (a parity test checks it).
The `NOT_CONNECTED_*` placeholders stay exported as the explicit stand-in for a screen or test with no service.

Behaviours worth knowing:
* A malformed answer (wrong shape, unknown enum) is an **error**, never an empty list or an invented default.
* `registerDocument` sends the **whole original** and the selected pages as multipart (`file`, `selectedPages` = JSON array).
* Reprocess = `POST …/reprocess` with the revision of the loaded content, then polls `…/jobs` every 2 s (max 15 min), then reads the
  candidate. Leaving the screen only stops waiting; the server's job goes on (decision 2). A reopened session first reads the running
  jobs (`pageProcessing.prepare`, called by `useReviewSession`) so it does not mistake them for interrupted pages.
* Export: the frontend only requests and downloads. An empty body, or a JSON/HTML error page served for a binary format, is a failure.
  Only DOCX, XLSX, PDF, JSON exist.
* Lock: the lease is the server's. `assertHeld` is a renewal (Q-G6). `subscribe` polls every 5 s and signals only holder changes.

## 3. Authentication (Task A)

| Item | Result |
|---|---|
| Login / logout | HTTP adapter; the password only travels in the login body and never appears in state, errors or storage (tested) |
| Token | access token **in memory only**; refresh token is the server's HttpOnly cookie (JavaScript cannot read it) — the Wave 1 proposal D7, **not confirmed by the Backend** (Q-A2) |
| Session restoration | `POST /auth/refresh` with the cookie; no cookie / revoked = signed out; **server unreachable = `failed` with retry, never "signed out"** |
| Expired access token | one silent refresh shared by concurrent calls, then the same call again; if that fails the session ends once through the store |
| Unsaved work + 401 (M1) | **Superseded by Decision 51:** the screen is NOT kept any more — authentication is expired at once, the document hidden, the edits preserved in memory only, the same user (by id) signs in, everything is revalidated before saving (tests + two-tab browser check) |
| 403 | not a session end |
| Deactivated account (decision 16) | the next call's 401 + failed refresh ends the session (against the contract server) — **real immediate revocation is the Backend's** |
| Roles | server `employee`/`admin` mapped to `employee`/`orgAdmin` in one place; an unknown role is refused |
| Mock vs HTTP | the same scenario script gives identical observable results through the same store (test) |
| Not done | ~~cross-tab logout~~ → closed (same-origin BroadcastChannel signal; `state/auth/authChannel.js`); proactive token refresh before expiry (reactive refresh is used); no new endpoint was invented |

## 4. Archive filtering on the server (Task C)

`DocumentArchivePage` sends one query (`view=archive`, `q`, `type`, `state`, `uploadedFrom/To`, `sort`, `page`, `pageSize=25`) through
`useArchiveQuery` → `queryResource` (new, `src/state/resource/`). The screen no longer filters anything itself; the development
simulation answers the same query (`listPage` / `peekPage`, now with `name_asc`). Verified: search (debounced 300 ms), every filter,
three sorts, paging (25/page, page controls, clamp when a page disappears), empty result, filter reset, loading, error (the filter
form stays), failed refresh keeps the rows of the same query, **stale responses and races** (`queryResource` tests: out-of-order
answers, aborted requests, error of a later query never shows an earlier query's rows), ownership scoping and soft-deleted documents
excluded (contract server), and the same in a browser against the contract server. Approved permissions are unchanged (the server
decides who sees what). The type filter offers the five approved functional classes plus any class the server returns (Q-G8).

## 5. Offline frontend (Task D)

* Cairo is bundled: three variable WOFF2 subsets (Arabic, Latin, Latin extended, ~81 KB) in `src/assets/fonts/`, declared in
  `src/styles/fonts.css` (`font-family: 'Cairo'`, `unicode-range`), taken **unchanged** from `@fontsource-variable/cairo` 5.3.0
  (copied once, not a dependency). **License: SIL OFL 1.1, © 2009 The Cairo Project Authors**; the text is in `src/assets/fonts/OFL.txt`
  and served at `/licenses/Cairo-OFL-1.1.txt`. Google Fonts links removed from `index.html`. Typography, `lang="ar" dir="rtl"` unchanged.
* Audit of other runtime dependencies: no CDN script/stylesheet, no remote icon (icons are inline SVG), PDF.js and its worker are
  bundled (`?url`). The built files contain only documentation/namespace strings (checked).
* Browser check `offline.check.mjs` (production build, every non-local request failed as "Internet disconnected"): zero external
  attempts, Cairo loaded from the application, sign-in and archive work against the local backend, a stopped backend gives an error and
  no demo data.
* ~~**Not shipped:** PDF.js CMaps and standard-font data.~~ → **closed**: `public/pdfjs/` ships the character maps, the standard-font substitutes and the JavaScript JBIG2 / JPEG 2000
  decoders, configured by `src/services/pdfjsAssets.js`, with licenses; verified rendering real PDFs with the Internet blocked (`scripts/browser-checks/pdf-offline.check.mjs`).
  See the integration-readiness report.

## 6. Vite cache isolation (Task E)

`vite.cache.js` gives every **test process** (`NODE_TEST_CONTEXT`, set by `node --test`) its own cache `node_modules/.vite-test/<pid>`,
removed when it ends; the dev server, `vite build` and `vite preview` keep Vite's default cache; `AIDP_VITE_CACHE_DIR` overrides it.
Tests: the rule, two real Vite servers in parallel processes using different directories and leaving nothing behind, the dev cache
untouched, the build config unchanged. `npm test` no longer needs `start_AIDP.bat` to be stopped. (The first full run after the change
took ~50–75 s against several minutes before.) A dev server may stay running during `npm test`.

## 7. Deferred findings M1–M8, L1–L8

The Wave 1 handover gives each finding **one line** (`docs/batch-e-wave-1.md` §7); the wording below is my reading of those lines.
(`docs/batch-a-authentication.md` and `docs/task-2-phase-2-review.md` have unrelated findings also numbered L1…; those were not reopened.)

| # | Finding (as understood) | Status | What was done / why open |
|---|---|---|---|
| M1 | no end-to-end test of "unsaved work + 401" | **Fixed, verified** | wiring extracted to `registerSessionUnsavedWork` (used by the hook); end-to-end test with a real session + browser check |
| M2 | stale-response ticket not tested in isolation | **Fixed, verified** | isolated tests for `liveResource` and the new `queryResource` |
| M3 | no HTTP path for accepting/rejecting a candidate | **Implemented, awaiting real integration** | `store.decideCandidate` → contract's accept/reject; retried when unreachable, dropped when refused; session now uses the attempt number the service reports (a real bug: it used its own guess). Server-owned history/attempts need Q-G1/Q-G2 |
| M4 | logout required a bearer token already expired | **Fixed in the frontend and the draft** | logout sends the cookie only, never blocks; draft `security: []`; **needs Backend confirmation (Q-A8)** |
| M5 | `x-service` matched by name only; a test title claimed more than it checked | **Fixed, verified** | `contractServices.test.js`: every x-service resolves to a function on the real adapter; every error status is a `$ref` to a defined response; adapters ↔ draft coverage; the old title corrected |
| M6 | HTTP path never ran in a browser | **Fixed, verified** | `http-mode.check.mjs` 40/40 — it found a real bug (below) |
| M7 | a session kept alive by unsaved work has no time limit | **Resolved by Decision 51** (approved by the project owner) | no fixed lifetime and no discard deadline by design; the edits are preserved in memory behind a re-authentication screen and only the user's explicit sign-out (or a reload) discards them. Q-G9 closed |
| M8 | commit hygiene | **Closed (no action)** | was done in the Wave 1 commit |
| L1 | timeout does not cover reading the body | **Fixed, verified** | timer now spans the whole exchange; stalled body / binary / error body tested |
| L2 | sticky check skipped on a short page; auth check flakes | **Fixed** | layout check waits and fails instead of skipping; auth check waits for the render (80/80 and 42/42 in this wave) |
| L3 | `name_asc` missing in the simulation | **Fixed, verified** | implemented + tested |
| L4 | bootstrap load failure leaves a blank page | **Fixed, verified** | `showLoadFailure` (Arabic + English, error name only, reload button) |
| L5 | contract-server controls open to any web page | **Fixed, verified** | controls refuse requests with an `Origin` header and send no CORS headers |
| L6 | contract pagination / wording | **Partly open — Backend** | the draft's lists other than documents/audit are unpaginated (Q-G10); archive size/normalisation Q-G8 |
| L7 | polling amplification | **Fixed, verified** | identical in-flight reads (`list`, `listPage`, `getSummary`) are made once; the archive now reads one page instead of the whole list |
| L8 | bundle-scan name list is hand-kept | **Fixed** | `auth-production.check.mjs` derives the forbidden strings from `src/dev` and `src/data/mock` automatically |

Additional defect found by the new browser check and fixed (with a regression test): **`ResourceState` crashed on every error**
(`systemErrorMessage` was never imported, Batch C), so any failed load on an Admin screen threw `ReferenceError` instead of showing
the message and a retry button.

## 8. Existing tests that had to change (the Wave 1 behaviour they asserted was replaced on purpose)

No test was removed, skipped or weakened to get a pass. Seven existing files changed because Wave 2 intentionally replaces
"`http` mode = not connected":
`auth.test.js`, `employees.test.js`, `serviceMode.test.js`, `documentWorkflow.test.js`, `systemAdmin.test.js` (the factories now return
HTTP adapters; the same intentions are asserted: never a mock, never signs in without the server, "not connected" placeholders still
refuse), `reviewSession.test.js` / `reviewFixes.test.js` (three tests of "approval refused without a backend" now pass
`NOT_CONNECTED_APPROVAL` explicitly), and one title in `contractServer.test.js` was corrected (M5). Browser: `auth-production.check.mjs`
now expects "the server cannot be reached" instead of "not connected". `layout.check.mjs`/`auth.check.mjs` were made stricter (L2).

## 9. How to run

```
npm test                       # from PowerShell (Git Bash's lower-case drive letter loads React twice in the SSR tests)
npm run lint
npm run build
npm run check:browser          # needs `npm run dev -- --port 5199`; UAT/auth/employees/admin/documents/... (mock mode)
npm run check:browser:self-contained     # http-mode, offline, pdf-offline, cross-tab checks (they start their own servers; build first)
# production-build check:  npx vite preview --port 5198 --strictPort  and  BASE_URL=http://localhost:5198 node scripts/browser-checks/auth-production.check.mjs
```

## 10. Manual UAT of the new functionality (Mock mode unless stated)

1. **Fonts and PDFs offline (corrected).** The old instruction ("tick *Offline* in DevTools and hard-reload") was **wrong**: *Offline* blocks the **local** application server too, so a
   hard reload of a page that is not cached cannot load at all, and a reload that succeeds from the HTTP cache proves nothing about the Internet. To test **Internet independence** while
   keeping the local application and Backend: run `npm run build`, then `node scripts/browser-checks/offline.check.mjs` and `node scripts/browser-checks/pdf-offline.check.mjs` (they cut every host
   except this machine, for the page and for the PDF.js worker). To do it by hand: serve the build from this machine, unplug the Internet (or disable the router's WAN) but keep the LAN, open the
   page in a **new profile** (empty cache): it must render in Cairo, open a PDF in the review page and show no request to another host in DevTools → Network. "Local server down" is a **different**
   test: stop the server and reload — the application must say it cannot reach it (never demo data).
2. **Archive (Mock):** `/archive` as employee: type part of a name (list narrows after a short pause), pick a type/state/date range, change
   *Sort*, clear with *Clear search and filters*, search a nonsense name (the "no match" card and reset button).
3. **HTTP mode, whole app:** `npm run contract-server`; in another terminal set `AIDP_DEV_API_PROXY=http://127.0.0.1:5301` and
   `VITE_API_MODE=http` and run `npm run dev`. Sign in as `employee` / `fixture-employee` (or `admin` / `fixture-admin`); open the archive,
   a review page, edit and *Save draft*; open the Admin pages as admin (the backups page shows an error: the contract server has no
   backups). Stop the contract server and reload: an error, never demo data.
4. **Session end with unsaved work (HTTP mode):** type in a review page, then `POST http://127.0.0.1:5301/__contract/expire-access-tokens`
   and `…/revoke-refresh` (PowerShell: `Invoke-RestMethod -Method Post -Uri … -Body '{}' -ContentType application/json`), press *Save draft*:
   **(Updated by Decision 51)** the application is covered by the Arabic re-authentication screen and the document is hidden; another user is refused; the same user's sign-in
   brings the review page back with the typed text, after which the save succeeds. Mock mode: open a review page, tick "fail saves" in the development tools, type, press
   *Simulate an expired session* (Decision 51) in the same tools.
5. **Real Backend/AI:** not possible yet — see §11.

## 11. What still needs the Backend or the AI

* **Backend:** every answer of §2 against the real service; confirmation of the token model (Q-A2, Q-A8), revisions (Q-B2, Q-G1), the
  candidate/attempt/result protocol (Q-B6, Q-B7, Q-G2, Q-G3), lock lease (Q-C1), approval and new-version semantics (Q-C3, Q-C4), export
  generation (Q-D1…D3), backups (Q-E1, Q-E5), purge date (Q-E6), immediate session revocation (decision 16), pagination (Q-G10), final
  default values (Q-E4), UAT-06/07/08 with real services and two real accounts.
* **AI:** the page-result schema and ids (Q-B3), per-page job outcome and failure codes (Q-G3), document class catalogue and
  templates (Q-B8/B9), coordinates (decision 50).
* **Tests that need the real services:** the lock with two real accounts, durable save/approval/versions, real queue and recovery, real
  DOCX/XLSX/PDF export, deactivation revocation, the full browser suite against the real API.

## 12. Remaining frontend-side work

~~PDF.js CMaps/standard fonts; cross-tab logout; the M7 time limit; error codes that fall back to "unknown"~~ → all **closed** in the integration-readiness batch (see
[batch-e-integration-readiness.md](batch-e-integration-readiness.md)). Still true: a backup "verified" badge is blank until the server sends `verifiedAt` (never invented; Q-E5).
**The frontend is integration-ready against the proposed contract, not confirmed against the real services.**
