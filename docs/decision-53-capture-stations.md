# Decision 53 — Institutional mobile capture stations

Written for: the project owner, the Backend developer and IT staff who deploy the phones. Approved by the project owner (Task 4, Phase 2), **amended**:
devices are authorized at the **organization** level; any active employee may sign in on any approved device; an assignment of a phone to an employee is optional
metadata and never restricts authentication. Decision 54 (assigning or redistributing documents between employees) is **not approved and not implemented**.
The Backend contract is in [capture-station-backend-contract.md](capture-station-backend-contract.md); the earlier camera work is in
[decision-52-camera-capture.md](decision-52-camera-capture.md).

## 1. Status in one table

| Part | Status |
|---|---|
| Station interface, device enrollment screen, employee sign-in, capture (Decision 52 components), PDF preview, page selection, submission, acknowledgement | **Implemented** (frontend) |
| Admin page «الأجهزة المؤسسية» (register, one-time code, revoke, replace) | **Implemented** (frontend) |
| Proposed API (11 operations, `docs/api/openapi.draft.yaml`) and the development contract server that plays it | **Implemented as a test tool — NOT the Backend** |
| Authorization, device credential, restricted session, revocation, ownership, idempotency, FIFO insertion, audit | **Mock-only today. Nothing is production-enforced.** The real Backend must enforce all of it |
| Physical mobile testing over trusted HTTPS on the LAN | **12 of 14 checks passed, reported by the project owner** on a real Android phone (Infinix X692) and a Windows laptop — **user-confirmed manual observations, not automated results**; UAT-13 is partly verified and UAT-14 is pending (§12). Final retest under the hardened headers: §13 |
| Simulated processing (Pending → Processing → Ready for Review) | **Simulation only** (`npm run contract-server:auto`): fixture sample text, **not** an AI result; the real queue, workers and model are Backend/AI work |

Three different things are never to be confused: **frontend route protection** (hides screens), **Mock authorization** (`src/dev/`, a development simulation that
is not security) and **backend enforcement** (the only real security, not built). Hiding a screen is not authorization.

## 2. Architecture

* **Separate entry.** `src/main.jsx` starts `src/station/startStation.jsx` for `/capture-station` **instead of** the desktop `bootstrap.jsx`. The station has no
  `AuthProvider`, loads no desktop screen and cannot restore a desktop session; the desktop never loads the station. Authorization does not depend on screen size, user agent or the
  route name: the **server** checks the device credential and the capture session on every operation.
* **Reuse, no copy.** The camera, boundary detection, corners, perspective correction, rotation, enhancement, multi-page session, reordering, retake and local PDF are the Decision 52
  components (`src/capture/`, `src/components/capture/`), loaded lazily by `StationWorkspace.jsx`. The upload page's page-selection panel, `usePdfPageCount`, `createProcessingRequest`
  and the limit checks (`utils/uploadLimits.js`) are reused as they are.
* **Own service and session.** `captureStationService` (interface) → `httpCaptureStationService` (HTTP, its **own** API client and in-memory token) or, in development only,
  `src/dev/mockCaptureStationService.js`. The station store is `state/station/stationStore.js`; the rules for the held document are `state/station/stationDocument.js`.
* **Desktop changes.** The camera action is removed from the upload page and drop zone (file upload and drag-and-drop unchanged). The Admin pages are now route-level lazy chunks; the
  device page is one of them.

## 3. Authorization model (what the Backend must enforce)

Two independent requirements for every capture operation:

1. **An approved institutional device.** The browser holds a **server-issued** device credential, proposed as an `HttpOnly; Secure; SameSite=Strict` cookie that JavaScript cannot read,
   obtained once with a **temporary, single-use, random enrollment code** the Admin generated (shown once, stored by the server only as a hash, short-lived, attempt-limited).
2. **An authenticated, active employee account** — the existing AIDP account and password (no second password database). **Any** active employee may sign in on **any** approved device.
   The Admin account is refused at the station (proposal, Q-A11). The device's optional assignment (`assignedEmployeeId`) is administrative information only and is **never** compared with the signing-in account.

The session this opens is a **restricted capture session**: a capture-scoped token (in memory only, never in web storage) bound to the device and to the employee who signed in. It may only
read the minimum configuration (`GET /capture-station/config`), submit a new document of its own (`POST /capture-station/documents`) and sign in/out. It is refused by every other operation
(documents, queue, review, approval, export, notifications, employees, settings, administration, deletion) and cannot be exchanged for a desktop session: `/auth/refresh` does not accept the capture
cookie. The contract server and `tests/captureStation.test.js` demonstrate exactly this against the proposed contract; the real Backend must do the same.

**Honest limit.** A browser cookie is **not hardware-backed** device identity: anyone who can copy the browser profile of an enrolled phone holds the credential. Revocation (immediate) is
the remedy for a lost or compromised phone. No MAC address, IP, user agent, localStorage value, fingerprint or client-generated ID is used as proof of device identity.

## 4. Enrollment, revocation, replacement, account switching

* **Enroll.** Admin → «تسجيل جهاز» (name, optional assignment) → code `XXXX-XXXX-XXXX` shown once. On the phone, `/capture-station` asks for it. One use, then it is deleted; unknown, used, expired and withdrawn codes
  all answer `enrollmentCodeInvalid`.
* **Revoke.** Needs an acknowledgement. The device, its unused code, its capture tokens and refresh tokens stop at once; the phone shows «أُلغي اعتماد هذا الجهاز» and clears the document it held.
* **Replace.** A lost or damaged phone: the old device is revoked at once and a new code is issued (the optional assignment is carried over).
* **Switch employee.** «تسجيل الخروج / تبديل الموظف» ends the capture session and clears the previous employee's temporary document (after a confirmation when one is held); the next employee signs in with their own
  account. A new sign-in also ends any capture session the browser still held. Documents are always owned by the **currently authenticated** employee, never by the device or its assignment.
* **Audit** (no new category; the eight of decision 31 stay): `employeeAccounts` — `deviceEnrollmentCreated`, `deviceRevoked`, `deviceReplaced`; `authentication` — `deviceEnrolled`, `deviceEnrollmentRejected`,
  `captureLoginSucceeded`, `captureLoginFailed`, `captureSignedOut`; `uploads` — `documentUploaded`. **Every entry names the authenticated employee and the device** (label and id). No code, credential, token, password or document content is logged.

## 5. Submission and processing

Employee signs in → captures and corrects pages → the browser builds the PDF locally → the station shows a canvas preview and the **same** page selection as the upload page → the employee presses
«إرسال للمعالجة» (nothing leaves the phone before) → the server validates (type, size, selected pages, space), stores **one** original and **one** record owned by the session employee, registers it
**Pending** and queues it in the **existing central FIFO queue** → AI processing continues independently of the phone → the employee is notified in the main application and reviews/corrects there; the Admin
sees the same record through existing permissions (no duplicate). No new state, no separate pipeline.

* **Limits keep their meaning** (decisions 36 and 48): the maximum file size applies to the generated PDF; the maximum selected pages applies only to the pages **selected** for processing, never to the number of pages captured. The server checks both again.
* **Idempotency.** Each prepared document has a random UUID (`Idempotency-Key`). A retry of the **same** document sends the **same** key: the server returns the first answer with `duplicate: true` and creates nothing; the
  same key with a different file is `409 idempotencyConflict`. After a failure **without an answer** (outcome unknown) the page selection is locked so the same document is retried; after a definite refusal it can be changed (new key).
* **Success is reported only after acknowledgement.** The real adapter marks `acknowledgedBy: 'server'`; the development simulation marks `'mock'` and the screen says so. Then the temporary document is cleared and the station is ready for the next one, **without signing in again**.

## 6. Privacy, offline and the held document

Everything runs offline and locally (camera, image processing, PDF); no CDN, cloud, OCR, analytics or telemetry; images are not saved to the gallery (no download or share is offered) and are not written to
web storage or logs; every object URL is revoked; camera tracks stop when capture ends. The document lives in memory only:

| Event | Document |
|---|---|
| Failed submission | kept (retry without recapturing) |
| Capture session expired | kept for the **same** employee only |
| Submitted (acknowledged), discarded, signed out, another employee signs in, device revoked or not enrolled | cleared |
| Reload / tab close | lost (the browser warns first); never persisted to recover it |

## 7. CSP fix (`object-src 'none'` kept)

The upload preview embedded the PDF with `<object data="blob:…">`, which `object-src 'none'` blocks (reported in Task 4). `PdfViewer.jsx` now draws the file with the application's bundled PDF.js
(`services/pdfDocumentService.js`, the review page's renderer) on a canvas: page navigation, zoom, rotate (view only), keyboard paging, the document released when the file changes. The policy is **unchanged**
(`default-src 'none'; … object-src 'none'; …`). Verified in `capture-station.check.mjs` and `camera-capture.check.mjs` on the production build with zero violations. The «open in a new tab» link was removed
(it opened the native viewer through the same blocked mechanism).

## 8. Bundle and lazy loading

Before: bootstrap chunk 496,428 B (3.6 kB under the 500 kB test). After: the application is split — `bootstrap` 205,073 B plus the shared chunks `Alert` 197,715 B and `LanguageProvider` 72,798 B; no
application chunk above 205 kB; the PDF.js chunk (500,134 B, third party, lazy, already exempt) is unchanged. New lazy chunks: `startStation` 25,974 B, `CameraCaptureDialog` 41,718 B, `CaptureDevicesPage` 9,335 B,
pdf-lib `es` 419,657 B (loaded when a PDF is generated). The desktop start-up loads none of the station, camera, pdf-lib or device page (tested). The 500,000-byte limit and `chunkSizeWarningLimit` were not touched.
The only build warning left is the pre-existing PDF.js chunk. A 1.3 kB shared chunk named `mockCaptureRegistry` holds only the pure device rules (no simulation code reaches production; scanned by `auth-production.check.mjs`).

## 9. Physical mobile testing (Android phone on the LAN)

1. Serve the production build and the API behind **one HTTPS origin** (the Backend handover §21), bound to the LAN interface, with a certificate issued by the institution's CA whose subject alternative names contain the exact host name/IP,
   and install that CA as trusted on the phone (Android: Settings → Security → Encryption & credentials → Install a certificate → CA certificate). Never bypass the browser's warning. Allow the HTTPS port in the server firewall for the LAN only; do not expose it to the Internet.
   `Permissions-Policy`, if sent, must include `camera=(self)`. Details: `docs/decision-52-camera-capture.md` §6.
2. Development only (contract server, **not** the Backend): `npm run contract-server` (or `npm run contract-server:auto` for the simulated worker, §12), then `npm run build` and any HTTPS reverse proxy to `dist/` (single origin, `/api` forwarded;
   the proxy must send `X-Forwarded-Proto: https`, which Caddy's `reverse_proxy` does, so the contract server can set `Secure` cookies). `npm run dev -- --host` serves plain HTTP,
   where the browser **hides the camera** (the station warns about it); do not weaken that.
3. Admin on a PC: «الأجهزة المؤسسية» → «تسجيل جهاز» → note the code. On the phone open `https://<host>/capture-station`.

Full manual acceptance checklist (the owner has since performed part of it, §12; the short final retest is §13): enrollment with the code (wrong code refused; reused/expired code refused) · sign-in as two different employees on the same phone and sign-out between them · capture
3 pages with the rear camera, edit, reorder, retake, generate the PDF · the preview shows every page · page selection and the Admin limits · submit with Wi-Fi on → acknowledgement, queue position, the document appears in the employee's own
list and (as Admin) in the archive **once** · submit then drop Wi-Fi → "no confirmation", retry → one document only · revoke from the Admin → the phone stops at its next action · lock screen/rotation/background tab during capture ·
airplane mode with the Wi-Fi to the local server only · the photo gallery contains no captured image · Arabic RTL layout on small and large phones · text of handwritten and printed pages remains readable.

## 10. Operational recommendations for institution-owned phones

Dedicated local institutional Wi-Fi; disable cellular data where required; disable cloud synchronization and photo backup; restrict unnecessary apps; screen lock; trusted HTTPS certificates only; revoke lost or compromised
devices at once; rename and review devices in «الأجهزة المؤسسية». Application-level authorization **cannot** stop operating-system-level leakage (screenshots, a rooted phone, a browser extension).

## 11. Known limitations and risks

* Production enforcement does not exist until the Backend implements and agrees the contract (Q-A10…Q-A13, Q-B13); the contract is a proposal.
* The device credential is a browser cookie, not hardware-backed; the idempotency retention window, code format and lifetimes are Backend decisions.
* The Admin account cannot sign in at a station (proposal).
* A held document is lost on reload; by design nothing is persisted.
* Camera operation and multi-page capture were confirmed on a real phone (UAT-04, UAT-05). Automatic boundary detection on a phone, every manual editing operation, torch, difficult lighting, handwriting readability, offline use of the phone and "no gallery write" are not individually confirmed on a physical device.
* The single-chunk PDF.js build still exceeds 500 kB (third party, lazy, exempt in the existing test).
* The station polls the device status every 30 s while visible; revocation is also noticed at the next action.

## 12. Manual UAT (user-confirmed) and the final remediation batch

**Manual results reported by the project owner** with a real Android phone (Infinix X692) and a Windows laptop on the same local network, against the development contract server through Caddy on `https://10.0.1.61:8443`.
They are **user-confirmed manual observations**, not automated results. The proxy added no security headers at the time (hardened in this batch, below).

| # | Check | Result |
|---|---|---|
| UAT-01 | Local HTTPS connectivity from the phone | PASS |
| UAT-02 | Institutional device enrollment through the Admin interface | PASS |
| UAT-03 | Employee authentication on the enrolled phone | PASS |
| UAT-04 | Real mobile camera operation | PASS |
| UAT-05 | Capturing multiple document images | PASS |
| UAT-06 | Multi-page PDF submission; 2 of 2 selected pages in the metadata | PASS (metadata) |
| UAT-07 | Upload to the local contract server | PASS |
| UAT-08 | Document visible in the employee's desktop interface, first page seen | PASS |
| UAT-09 | Switching to another employee on the same device without re-enrollment | PASS |
| UAT-10 | Document ownership isolation between `employee` and `employee2` | PASS |
| UAT-11 | Admin sees the documents of both employees | PASS |
| UAT-12 | Admin revocation prevents further use of the device | PASS |
| UAT-13 | Visual verification of page 2 of the captured PDF | **PARTLY VERIFIED** — see below; a human look at page 2 is part of the final retest (§13) |
| UAT-14 | Automatic Pending → Processing → later states | **PENDING** — the contract server had no worker; retest with `--auto-process` (§13) |

**UAT-13, evidence gathered by the development team (programmatic, read-only against the running contract server, with the authorized fixture logins):** the stored original of the owner's two-page scan
(`doc-5`, uploaded from the phone) is a valid `%PDF-1.7` of **2 physical pages** (pdf-lib), matching the 2 of 2 in the metadata; each page holds one embedded JPEG that decodes in Chrome and is **not blank**
(page 1: 1440×2088 px, mean luminance 223, spread 43; page 2: 1445×2560 px, mean luminance 151, spread 58). The other phone upload (`doc-10`, employee2) has 1 page, also matching. So the second page physically exists
and carries real image content. What this does **not** show is a human reading page 2 or the order the owner intended; the Pending screen cannot show page 2 (it shows the first selected page only, no page navigation, by design: the
original is shown beside the status until processing finishes). Page navigation is available in the full review after processing, which is what UAT-14 unlocks.

**Why UAT-14 could not pass (finding M1):** the contract server only registers and queues (Pending, FIFO by `queuedAt`); it had no processing worker, and the seeded `fx-pending` fixture (older `queuedAt`) kept position 1.
Nothing was defective; processing is a Backend/AI responsibility.

### Changes of the final remediation batch (development contract server, Caddy, documentation)

* **`--auto-process` (off by default; `npm run contract-server:auto`)** — a **SIMULATED** single worker for manual and browser testing: strictly FIFO by `queuedAt`, one document at a time (never overlapping, each processed once),
  a new document waits 4 s in Pending (`--auto-process-delay-ms`), then every selected page takes 3 s (`--auto-process-page-ms`) and receives the **fixture sample text** (not an AI result); it pauses while storage is full and
  cancels (back to waiting) a document moved to the recycle bin. While it works, the queue lists the running document as `running`, every API response carries `X-AIDP-Simulation`, and the processed document's summary says
  `processingSimulated: true`. The seeded `fx-pending` fixture is processed first (it is older). The default behaviour of the contract server — and of every existing test — is unchanged.
* **Real PDF validation** — an uploaded PDF is read with pdf-lib: unreadable, truncated, empty or encrypted files are `400 invalidInput` (`fields.file = invalidPdf`), a selection beyond the real last page is `400 invalidInput`
  (`fields.selectedPages = outOfRange`, `details.pageCount`), and the recorded page count is the file's own (the frontend never sent it; a client's `totalPages` is ignored). The order of the other refusals (415, 413, selection rules,
  422, 507) is unchanged; images are not parsed; a refused capture-station upload does not use up its idempotency key; two simultaneous submissions with one key create one document. The real Backend must do the same (and count pages itself, Q-G4).
* **`Secure` cookies** — the authentication and device cookies get `Secure` when the request reached the contract server through a **trusted proxy** (a peer in `trustedProxies`, by default the loopback addresses the server is bound to)
  that sent exactly `X-Forwarded-Proto: https`. A header from any other peer is ignored (and could only make a cookie stricter), plain local HTTP is unchanged. HttpOnly and SameSite=Strict were always set.
* **Caddy** (`C:\Users\Ahmad\aidp-https\Caddyfile`, backed up as `Caddyfile.bak-<timestamp>`, validated with `caddy validate`, reloaded gracefully): `Content-Security-Policy` (the strict policy of `csp.check.mjs`, `object-src 'none'`),
  `Permissions-Policy: camera=(self), microphone=(), geolocation=()`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Server` removed. **No HSTS**: browsers ignore HSTS for an IP-address host, so it would have no effect today
  and would lock any future host name to HTTPS; add it when the system is served from a real host name. Certificates, IP address, ports and the firewall were not touched.

### What the production Backend and AI must still provide (none of it exists)

Real processing workers and the durable FIFO queue with recovery after a restart; the AI model and its result schema; persistent storage (database and files) with backups instead of memory; **server-side authorization on every operation**
(device credential, capture scope, ownership, Admin only), stored as hashes; **rate limiting / lockout** on enrollment codes and sign-in; immediate revocation and its audit; reading and validating every upload (type, size, real page count,
malware scanning if required); `Secure; HttpOnly; SameSite=Strict` cookies set by the Backend itself; the idempotency retention window; HTTPS and security headers in the real deployment. See `docs/capture-station-backend-contract.md`.

## 13. Final retest on the phone (short, grouped)

Start-up (PowerShell in the project folder): `npm run build`, then `npm run contract-server:auto` (**a restart of the contract server loses every document, device enrollment and session**: the phone must be enrolled again with a new code).
Caddy keeps running; if it is not running: `caddy run --config C:\Users\Ahmad\aidp-https\Caddyfile --adapter caddyfile`. Open `https://10.0.1.61:8443/` (PC) and `https://10.0.1.61:8443/capture-station` (phone). Accounts: `admin` / `employee` / `employee2` (fixture passwords in `scripts/contract-server/fixtures.mjs`).

| Group | Do this once | Expect |
|---|---|---|
| A. Hardened HTTPS and camera | PC (Admin): «الأجهزة المؤسسية» → register a device (leave "Not assigned"), read the code. Phone: open `/capture-station`, enter the code, sign in as `employee`, press «التقاط مستند» and allow the camera | The camera starts and shows the live image under the new policy (no "blocked" message); the page shows no broken fonts, icons or previews |
| B. Capture, order, correction | Capture 3 pages (portrait page first, then a page turned sideways). Correct a corner, rotate one page, reorder two pages, retake one, delete one (confirm). Create the PDF | Thumbnails follow your order; the final preview shows every page in that order; page numbers in the preview match |
| C. Preview and submit | In the preview go through every page with the arrows; keep «all pages»; press «إرسال للمعالجة» | A success screen with the queue position; the temporary document is gone; nothing was saved to the phone's Photos/Gallery app (open it and check) |
| D. Simulated processing (UAT-14) | PC as `employee`: open «قائمة التصحيح», watch the new document | Pending (waits about 4 s, behind `fx-pending` at first) → Processing (page progress) → Ready for Review, one document only; the notification arrives |
| E. Desktop review of both pages (UAT-13) | Open the document from the queue → review | Page navigation shows **every captured page** and the images are readable; the extracted text is **fixture sample text** (the simulation), not an AI result |
| F. Camera cleanup | After submitting, check the phone: the camera indicator/light is off; with the station open but no capture dialog the camera is not in use | The camera is released on every screen except the live camera view |
| G. Permission denial | On the phone: browser site settings → Camera → Block for this site; reload and open capture. Then allow it again | A clear Arabic message about the refused permission, no crash; capture works again after allowing |
| H. Offline, LAN only | Turn off mobile data / use Wi-Fi with no Internet while the PC and phone keep their LAN link; capture and submit one more page-set | Everything works (no Internet needed) |
| I. Authorization regressions | Sign out on the phone; sign in as `employee2` (no re-enrollment); submit a document; then PC Admin: revoke the device | `employee2`'s document belongs only to `employee2` (`employee` does not see it), the Admin sees both; the phone stops at its next action («أُلغي اعتماد هذا الجهاز») |

## Batch 1 note — the offline capture policy (added after the amendment; no change to this decision's rules)

The station now asks the server whether capture is permitted (`GET /capture-station/policy`) and refuses to open the camera, capture, check a page or submit unless the answer is a fresh, explicit `permitted`; unknown or unreachable is a block, not a permission. The device authorization rules above are untouched (institution-level approval, any active employee, optional assignment is metadata only, revoked devices submit nothing, ownership follows the authenticated employee). The policy itself is decided by the Backend from the institutional network setup; **a browser cannot enforce it** (`docs/capture-assist-integration-contract.md` §6).

Follow-up (project owner, Batch 1 decisions): policy refusals are audited as `capturePolicyRefused` (`authentication`; employee, device, timestamp, reason; never image or document data), and the special policy applies to institutional mobile capture stations only. No rule of this decision changed.
