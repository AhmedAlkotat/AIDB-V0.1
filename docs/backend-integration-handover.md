# AIDP — Backend integration handover (authoritative)

Written for: **the Backend developer** (and anyone reviewing the Backend boundary). It replaces the Backend parts of
`docs/batch-e-handover.md` §8–§10, which stay as history. It describes what the Backend must provide **for the frontend that exists today**;
it does **not** design the Backend's internals or its database schema. Companion documents: the AI boundary is in
[ai-integration-handover.md](ai-integration-handover.md); the traceability of all 51 decisions is in
[requirements-traceability.md](requirements-traceability.md); every unresolved question is in [api/questions.md](api/questions.md).

**Honest status.** The frontend has **never** been run against the real Backend (it does not exist for the frontend team yet). Everything below
marked "implemented" was verified only against the **proposed** contract and the development **contract server**
(`scripts/contract-server`), which is a test tool, not the Backend. Nothing in this document is an agreement until the Backend developer
accepts it; the status vocabulary is used throughout:

| Status | Meaning |
|---|---|
| **Approved requirement** | one of the 51 approved decisions or the approved clarifications: the *behaviour* is not negotiable; only its HTTP shape is proposed |
| **Provisional assumption** | a technical design the frontend proposes and implemented; needs the Backend's agreement (it is isolated in one adapter, so changing it does not touch screens) |
| **Open question** | cannot be assumed; listed in `api/questions.md` with a proposed answer |

## 1. Project purpose and architecture

AIDP digitises **printed and handwritten Arabic** documents (long paragraphs, tables, fields), understands their context and produces JSON, with
**human review and approval** (decisions 1–50; the system promises no perfect accuracy). One institution per installation, one Admin (20).
Server, database and AI run **locally**; browsers reach them over the **LAN, with no Internet** in the final system (21).

```
Browser (React 19 + Vite SPA, Arabic RTL default / English LTR)
   │   same origin, JSON over HTTPS (see §21)
   ▼
Reverse proxy ──►  Backend (FastAPI + PostgreSQL, proposed stack)  ──►  local AI model (single, offline)
```

Frontend layers: `domain/` (pure rules) → `services/` (replaceable interfaces) → `state/` + `hooks/` → `components/` + `pages/`. Every
backend-backed capability has an **interface**, an **HTTP adapter** (the `http*.js` files in `src/services/`) and a **development simulation** (`src/dev/`,
unreachable from production bundles; checked by a bundle scan). In `http` mode (the production default) **no service falls back to a simulation
and none simulates a success**. Frontend role checks only shape the interface: **the Backend must enforce every rule** (15, 39, 42, 47, …).

## 2. Frontend integration status

| Capability | HTTP adapter | Verified against | Status |
|---|---|---|---|
| Authentication (login, silent refresh, restore, logout), Decision 51, cross-tab logout | `httpAuthService.js`, `apiClient.js`, `state/auth/*` | contract server + real browser (two tabs) | Implemented against the proposed contract, awaiting real integration |
| Employees (Admin) | `httpEmployeeService.js` | contract server | same |
| Settings, limits, storage | `httpSettingsService.js` | contract server | same |
| Notifications | `httpNotificationService.js` | contract server | same |
| Recycle bin, backups, audit log, templates | `httpAdminServices.js` | contract server; **backups only with scripted responses** (the contract server answers 501) | same |
| Documents, review store, archive query | `httpDocumentService.js` | contract server | same |
| Locks, approval, export, registration, queue, retry, reprocess | `httpWorkflowServices.js` | contract server | same |

53 operations in 14 tags are in the draft; the frontend calls every one except `GET /auth/session` and `GET /documents/{id}/versions` (Q-G7; they stay
in the draft until you decide). Counted results of this batch are in `docs/batch-e-integration-readiness.md`.

## 3. API specification location

* **`docs/api/openapi.draft.yaml`** — OpenAPI 3.0.3, the proposed contract (validated by the test suite). Each operation carries `x-status`
  (`confirmed-requirement` / `proposed` / `open-question`), `x-decisions`, `x-service` (the frontend method that implements it) and `x-permission`.
* **`docs/api/error-codes.md`** — the error envelope and the closed list of 22 domain codes (the frontend switches on `code` only; its own Arabic/English text
  is shown, **never** the server's `message`).
* **`docs/api/questions.md`** — every unresolved question with a proposed answer and priority.
* **`scripts/contract-server/`** — a runnable, deterministic implementation of the *proposed* contract for the frontend's tests. Useful to you as an
  executable example of intent; not a reference implementation.

## 4. Environment configuration

Build-time only (`.env.example`; there are **no secrets** in the frontend and none may ever be put there):

| Variable | Meaning |
|---|---|
| `VITE_API_MODE` | `mock` (development only, refused by production builds) or `http`. Production default: `http` |
| `VITE_API_BASE_URL` | `/api/v1` on the same origin (default), another path, or an absolute http(s) URL. **Proposed deployment: same origin** (Q-A6) |
| `AIDP_DEV_API_PROXY` | development only (not a `VITE_` variable): forwards `/api` from the dev/preview server to another server |

The application is served from the **origin root** (the router has no `basename`; sub-path hosting is not supported). Offline-only: Cairo is bundled,
PDF.js and its runtime assets are bundled under `/pdfjs/` (see the readiness report); no CDN is used anywhere (a test and two browser checks prove it).

## 5. Required endpoints, grouped by domain

The complete table (method, path, operationId, status, who may call it, decisions) is in **Appendix A** below and in the OpenAPI file. Groups:
**auth** (4), **employees** (6, Admin), **settings** (5), **notifications** (3), **recycle-bin** (4), **backups** (5), **audit** (1, view only: no export, 32),
**templates** (1, read-only), **documents** (registration, list/query, status, meta, record, original, save pages, last-visited page, versions),
**queue** (queue, availability, retry, jobs), **review** (reprocess, accept/reject candidate), **locks** (acquire, renew, release, read),
**approval** (approve, new version), **export** (1; the complete original is `GET /documents/{id}/original` under documents).

## 6. Authentication and session requirements

Approved: sessions of a deactivated account are **revoked immediately** (16); only the Admin creates accounts and sets/resets passwords (17–19), passwords are
stored with a secure hash (19); no self-service password change.

**Provisional (proposal D7, Q-A2 — the Backend must confirm or replace it):**

* `POST /auth/login {identifier, password}` → `200 {accessToken, expiresIn, user:{id, displayName, role}}` and a refresh token **only** as a cookie:
  `HttpOnly; Secure; SameSite=Strict; Path=/api/v1/auth`. Wrong credentials `401 invalidCredentials` (login only — it must not end an existing session),
  deactivated `403 accountDisabled`.
* The access token lives **in memory only** in the browser (never in `localStorage`, `sessionStorage` or a cookie). A reload starts without it: the frontend calls
  `POST /auth/refresh` (cookie) to restore. No cookie / revoked → `401` = signed out. **Server unreachable = "failed" with retry, never "signed out".**
* An ordinary call that gets **401** triggers **one** silent refresh (shared by concurrent calls) and then the same call once more; if that fails the session ends once.
  A `403` is **not** a session end.
* `POST /auth/logout` must work with **only the refresh cookie** (no bearer; the access token may already be expired — finding M4, Q-A8). Whether it revokes this refresh
  token or every session of the account is Q-A8.
* **`user.id` must be stable per account** across login and refresh (Q-A9a). The frontend compares ids, never display names.
* **Access-token and refresh-token lifetimes, rotation, and the immediate-revocation mechanism (token version / deny-list / very short lifetime) are the Backend's
  decisions** (Q-A2, Q-A4). The frontend has **no** built-in lifetime and **no** timer.

### 6.1 Decision 51 — what the frontend does and what it needs from you

*Approved by the project owner.* When authentication really ends (401 the refresh cannot fix, or a logout in another tab) **while the user has unsaved document edits**: the
document is hidden at once; the edits stay **in the memory of the review session only** (never `localStorage`/`sessionStorage`/IndexedDB, logs, errors or cross-tab
messages); every protected request is refused **locally** (none reaches you); the Arabic sign-in screen appears; only the **same user** (same `user.id`) may recover; after
the same user signs in again the frontend **revalidates** account, permissions (role), document access, revision and lock **before** editing or saving resumes; it never
overwrites newer server content and never discards edits because of a timer. Reload / tab close loses the edits (the screen says so).

What it needs from the Backend (Q-A9, all provisional): stable `user.id`; no lifetime extension for unsaved work (the Backend never learns about it); the lock lease is **not**
extended while the user is signed out; `POST …/lock` is idempotent for the current holder; `GET /documents/{id}/status` returns `ownerId`, `revision`, `approvalStatus`; a
deactivated account fails login with `accountDisabled` and protected calls with 401/403.

### 6.2 Cross-tab logout and session isolation

*Final remediation (L-1):* a tab that refuses a refresh answered for ANOTHER user ends locally and sends **no** logout, so it never revokes that user's session. What the frontend cannot prevent: an explicit logout in a tab whose user differs from the cookie's owner still reaches the server with the shared cookie - **Q-I5** asks that logout revoke the session of the presented access token.

A same-origin `BroadcastChannel` message (`{app:'aidp', v:1, type:'logout', tabId}` — no user, token, credential or content) ends the **other tabs of the same browser**. The
receiving tab makes **no** server call. It does **not** reach other browsers or devices and does **not** replace your revocation: what actually ends sessions elsewhere is the
revoked refresh token (Q-A5/Q-A8). Because every tab of a browser shares one refresh cookie, a tab that is signed in as user A refuses a silent refresh that answers with user B (it
ends instead of silently becoming B).

## 7. Roles and server-side permission enforcement

Two roles (39): `employee`, `admin` (mapped to the frontend's `employee`/`orgAdmin` in one place; an unknown role is refused, never guessed). **The Backend enforces:**
an employee sees/edits/approves **only their own documents**, the Admin sees all (15, 39); approved documents are read-only for everybody and only the Admin creates a new
version (14); **only the Admin** deletes (42), manages the bin (43), accounts (16–19), backups/restore (25–30), audit view (32), settings and limits (36, 48), storage (34);
a document that is not visible to the caller is `404 notFound` (its existence is not revealed).

## 8. Document registration and processing lifecycle

Six states, **derived by the server and never set by the client** (12): `pending`, `processing`, `readyForReview` (complete or partial usable results), `failed` (no usable
result), `manualEditing`, `approved`. The archive shows all except `pending` (12) and excludes soft-deleted documents (43).

* `POST /documents` multipart: `file` (the **whole** original: PDF, JPG, JPEG, PNG) and `selectedPages` (JSON array string, ascending unique, images `[1]`) (37, 41).
  Upload starts only when the user presses *Start processing* (41). The server validates type (`415`), size (`413`), page count (`422`), free space (`507`) **again** (36, 48),
  stores the original, registers **Pending**, queues after successful storage, answers `202 {documentId, queuePosition, revision}`. Closing the browser never cancels work (2, 41).
  The frontend does **not** send `totalPages` (Q-G4): count it yourself.
* Unselected pages are **not** failures (37). A document is **Failed only when no usable result exists** (12); retry needs **no new upload** (11).
* Per-page processing outcomes and failure codes: Q-G3 and the AI handover §7. Per-page reprocessing never affects other pages (38).
* **Camera captures (Decisions 52 and 53, `docs/decision-52-camera-capture.md`, `docs/decision-53-capture-stations.md`):** the desktop upload page no longer has a camera. A document captured on an institutional capture station reaches the Backend through `POST /capture-station/documents` (the same multipart body as this request, plus an `Idempotency-Key`), only after the employee presses *Submit for processing*, with the same `selectedPages` rule; it becomes ONE ordinary Pending document owned by the signed-in employee in the SAME FIFO queue. No new state. The full contract (11 operations, device enrollment, restricted capture session, audit) is **`docs/capture-station-backend-contract.md`**; none of it is enforced by anything but the development contract server today. These PDFs are image-only (no text layer; one JPEG per page, the PDF page
  with the image's proportions) and are typically 0.3–1.5 MB per page.

## 9. Queue and persistence requirements

Approved: one **central, durable** queue (22); **FIFO** by arrival, no role priority (23); concurrent processing when resources allow (22); safe recovery after a stop **without loss
or duplication** (24); pause while storage is full, resume when space returns (35); cancel (or wait safely) when the Admin deletes a queued/running document, keeping the
original and completed results (45). Provisional: `GET /queue` scoped by ownership, `position` optional (the frontend numbers waiting jobs in received order otherwise, Q-G5).

Persist at least (not a schema): originals (whole), canonical page results, **original extraction kept apart from corrected content** (49), drafts, last visited page, attempts
(metadata only), accepted-result history (full content, 40), undecided candidates (temporary), versions with approver and date (14), recycle-bin metadata.

## 10. Revision and candidate protocols (provisional, Q-B2, Q-G1–Q-G3)

* One integer `revision` per document. **Every write sends `baseRevision`** (save pages, accept candidate, approve, new version, reprocess); a stale one is refused
  `409 revisionConflict {currentRevision}`. Writes name the pages they change and are **all-or-nothing**; pages are isolated (38). The frontend serialises one session's writes and moves its
  base **only forward and only from its own acknowledged writes** — a poll or a read never changes it.
* **A reprocessing result arrives as a *candidate*; its arrival does NOT change `revision`** (Q-G1: a candidate is not page content); **accepting it does**.
* Attempts are numbered by the server **per document**; accept/reject name that number (Q-G2). Candidates are stored server-side until decided (40); a rejected candidate's
  content is never persisted (only the fact that it was rejected, in the attempt log).
* The frontend needs a way to read **one page's outcome** and an explicit job outcome (`succeeded`/`failed`/`cancelled` + `errorCode`): Q-G3. It stops **waiting** after 15 minutes
  (`processingWaitTimedOut`) — that is neither a cancellation nor a failure; it never cancels your job by giving up.

### 10.1 The page save request (M-2, PROVISIONAL, **Q-I1 Blocking**)

The approved workflow is simple and unchanged: the AI extracts, the user sees it, reviews, edits, deletes or adds, approves, and the approved corrected information is the final result for export. Internally the frontend distinguishes the AI's **original extraction** (preserved apart), the **editable working result**, the **approved result** and **server-owned state** (processing status, attempt log, accepted-result history).

* `PATCH /documents/{id}/pages` carries `{ baseRevision, pages: [PageSaveRequest] }`, where a `PageSaveRequest` is **`id`, `pageNumber`, `review`, `elements` only** (`openapi.draft.yaml`, `components.schemas.PageSaveRequest`, `additionalProperties: false`). `Page.processing` and `Page.originalExtraction` are `readOnly` response fields.
* **The Backend must reject (`400 invalidInput`, `fields.pages = serverOwnedField`) or ignore** a request that carries `processing`, `originalExtraction`, attempt history or an unknown field, and must derive the document state itself. Which of the two is the Backend developer's decision (Q-I1). The development contract server rejects; that is a test tool and **not evidence** of how the real Backend enforces anything.
* The frontend builds the body by name (`src/domain/document/saveRequest.js`) and never sends the forbidden fields; a candidate decision goes through `POST …/candidate/accept|reject`, after which the **server** replaces the page content and keeps the accepted result. What `originalExtraction` holds after an acceptance, and where earlier accepted results go, is **Q-I2** (joint with the AI).
* *Revision ownership (L-3):* approval and reprocess requests carry the **review session's own** validated base revision; no service-wide value is used.
* *Reprocessing and lost contact (M-1, Q-I3, Q-I4):* while following a job the frontend retries a failed read (no answer, or 5xx) after 1, 2, 4, 8 and 15 s, then reports "lost contact" - never a failed job. A request that got no answer is followed up by asking `GET …/jobs` before another is sent; an idempotent reprocess would make that unnecessary (Q-I3).

## 11. Editing-lock requirements (47)

Document-level lock, **one editor**, everybody else views with a notice. Released at the end of editing or idle **without losing saved work**. **The server checks the lock on save,
reprocess and approve.** Duration/renewal is a technical agreement (Q-C1): the frontend has **no** built-in number — it renews at **half of the lease the server returns**; it
polls the lock every 5 s only to notice holder changes. `assertHeld` is implemented as a **renewal** (`PUT …/lock`), which succeeds only for the holder (Q-G6). The lock lease is
not extended while a user is signed out (Decision 51).

**Automatic acquisition (Batch 2 final UAT remediation, M2; PROPOSAL, Q-J7).** The frontend now calls `POST …/lock` itself when an editable document is opened for review, instead of waiting for a button. What it needs from you (all already implied by 47, now relied on): acquiring a lock the same user already holds (second tab, reload, development double mount) is **idempotent**; a lock held by someone else answers `200 {granted:false, lock}` with the holder's name and `expiresAt`; **every write (`PATCH pages`, reprocess, approve, restore) is refused without a valid lock** whatever the frontend does (the frontend only stops *offering* editing; the enforcement is yours); `DELETE …/lock` by a non-holder never frees someone else's lock. The frontend does not rely on `unload` events to release (the lease is the safety net) and stops editing at `expiresAt`, preserving saved changes. Two tabs of one user share one lock (the lock belongs to the user); concurrent saves must be caught by your revision check. Details: [unified-editor.md](unified-editor.md) §9.

## 12. Approval and versioning (6, 14, 39)

Explicit human approval only; the employee approves own documents, the Admin any; the server checks lock, ownership, all selected pages reviewed, no processing, no unsaved
inconsistency (`baseRevision` current) — `409 notEligible` otherwise. Approved documents are archived with original and approved result (7). The Admin creates a **new version**
(Ready for Review, needs its own approval); previous approved versions and dates are kept, **independent of the audit-log retention** (14, 31, 33). Q-C3/Q-C4: numbering and whether a new version is the same document id (frontend assumption: same id, revision increments, approval status returns to `none`).

## 13. Archive and pagination (9, 12, 15, 42, 43)

One server-side query: `view=archive`, `q`, `type`, `state`, `uploadedFrom`, `uploadedTo` (the **upload date** is the date filter), `sort` (`newest`/`oldest`/`name_asc`),
`page`, `pageSize` (the frontend asks 25; `list()` asks 200). Open: default/maximum size, Arabic normalisation of `q`, `name_asc` collation (Q-B11). Other lists are unpaginated arrays
today (Q-G10).

## 14. Notifications (3)

Per user, read state per user, completion/failure with a link and **no automatic navigation**; employees see their own documents', the Admin also others' and system alerts. The frontend polls
every 30 s (Q-B5).

## 15. Backup, restore and recycle bin (25–30, 42–45)

Scheduled and manual backups by the Admin; local **and** a separate device (no cloud); retention with protection; encryption of **all** backups with a separately held key; restore verifies and
decrypts, makes a **protective backup first**, warns about newer data, needs explicit confirmation, blocks writes during restore, **cancels if the protective backup fails** (30). Recycle bin:
soft delete keeping original, results, drafts, versions; only the Admin sees/restores/purges (extra confirmation); retention configurable or off (44); restore/purge before expiry (44).
Proposed shapes: `Backup.locations[]` and `verifiedAt` (Q-E5), `DeletedDocument.purgeAt` (Q-E6, already in the draft). The contract server cannot play backups, so the five backup operations
are verified only with scripted responses.

## 16. Storage and administrative settings (34–36, 48)

Real measurement, thresholds (80 %/90 % are **examples, not final**), refusal when full without deleting approved documents (35); Admin limits (file size, selected pages, retention, audit
categories, schedule) are **validated by the frontend and again by the Backend** (36, 48). The frontend reads the limits from `GET /settings/limits`; its own defaults exist only for the
simulation. Final values: Q-E4.

## 17. Export (8, 46)

Exactly **DOCX, XLSX, PDF, JSON** (no PNG/JPG). **Latest approved version, selected and approved pages only, original order, source page numbers kept in the data, internal source (AI/manual) not
shown**; the complete original is separately available per permissions. The **frontend generates nothing**: it requests and downloads; an empty body, or a JSON/HTML error page served for a binary
format, is a failure. DOCX/XLSX/PDF layout (RTL, Arabic shaping, tables) is yours (Q-D1–Q-D4); the JSON dataset shape is in `src/domain/document/exportScope.js`. **Formatting (Q-J6):** the JSON export carries every `content.format` / `cell.format` unchanged (complete metadata; heading `level` is in `content.level`); SQL stays plain text plus the JSONB content. A server-built DOCX / XLSX / PDF should honour it: bold / italic / underline from `marks` (UTF-16 ranges), `size` in points, `align` (logical: `start` is the right edge in Arabic), heading level, and per-cell `align` / `marks` in tables, keeping RTL and Arabic shaping. Generating those files is the Backend's job (D3); the frontend builds none.

## 18. Unresolved Backend questions (priorities; full text in `api/questions.md`)

| Priority | Questions |
|---|---|
| **Blocking** | Q-A2 token model and lifetimes · Q-A4 immediate revocation · Q-A8 logout without a valid access token · Q-A9 what Decision 51 needs · Q-B1 upload format/limits · Q-B2 revision model · Q-B6/B7 candidates and attempt log ownership · Q-C1 lock lease · Q-C3/C4 approval and new version · Q-D1/D3 export · Q-G1 candidate vs revision · Q-G3 per-page outcome (with AI) · **Q-I1 server-owned page fields (reject or ignore)** · **Q-I5 which session a logout revokes** · Q-I2 original extraction after an acceptance (joint with AI) |
| Non-blocking | Q-A1, A5 (revocation part), A6, A7, B5, B10, B11, B12, C2, D2, D4, E1–E6, G2, G4–G7, G10, I3, I4 |
| Joint with AI | Q-B3, B4, B6, B8, B9, G2, G3, H1–H8 (see the AI handover) |

**Proposed answers** are written in each row of `api/questions.md` and are marked PROPOSED there; none is final.

## 19. Integration acceptance criteria (exact)

The Backend is "integrated" only when **all** of these pass against the real service (not the contract server). IDs are used in the test report.

| ID | Criterion |
|---|---|
| AC-1 | `login` (both roles) → access token in the body, refresh cookie with `HttpOnly; Secure; SameSite=Strict`, correct `user.{id,role}`; wrong password `401 invalidCredentials` does not end an existing session; deactivated `403 accountDisabled` |
| AC-2 | After a reload `refresh` restores the session; no cookie → signed out; server stopped → the app shows "could not verify the session" with retry, **never** signed out |
| AC-3 | An expired access token with a valid refresh cookie is renewed **silently once** (concurrent calls share it) and the original call succeeds, with no UI interruption |
| AC-4 | `logout` with **only** the cookie (expired access token) succeeds and the cookie can no longer restore a session, in any tab |
| AC-5 | Deactivating an account makes that account's **next** protected call 401/403 and its refresh fail (decision 16); reactivation lets it sign in again |
| AC-6 | `user.id` is identical across `login` and `refresh` for the same account (Decision 51) |
| AC-7 | **Decision 51 end to end** (two real accounts, §20 T-1): expired+revoked session with unsaved edits → sign-in screen; other user refused; same user signs in; lock/revision revalidated; the save arrives; if another writer saved meanwhile (`revision` moved) the stale edits are **not** written |
| AC-8 | Registration: whole original stored, selected pages recorded, `Pending` then queued only after storage; `415/413/422/507` for bad type/size/pages/space; closing the browser does not cancel |
| AC-9 | Ownership: an employee gets `404` for another employee's document on every endpoint; the Admin sees all; soft-deleted documents are absent from lists |
| AC-10 | Save pages with a current `baseRevision` succeeds and returns the new revision; a stale one is `409 revisionConflict {currentRevision}` and changes nothing; a failed save changes nothing |
| AC-11 | Reprocess one page: a job is queued; the result arrives as a **candidate without changing `revision`**; accept replaces only that page and increments `revision`; reject keeps content and persists none of the rejected content; attempt numbers are per document |
| AC-12 | Lock: second account gets `granted:false` with the holder's name; the holder's save/reprocess/approve are accepted; the other's are `lockHeld`; an expired lease gives `lockLost`; release keeps saved work |
| AC-13 | Approval: owner or Admin only, refused with `notEligible` unless every selected page is reviewed and nothing is processing; stale `baseRevision` refused; version created with approver/date; an approved document is read-only for everyone; only the Admin creates a new version, previous versions kept |
| AC-14 | Queue: FIFO order, no role priority; a stop/restart loses and duplicates nothing; storage full pauses and resumes; deleting a processing document cancels or waits safely keeping completed pages |
| AC-15 | Archive query returns the contract's page object for every filter/sort; counts and paging are consistent; the upload date is the date filter |
| AC-16 | Export: four formats only; only selected + approved pages in original order with source page numbers; Arabic names in `Content-Disposition` (RFC 5987); real files open in Word/Excel/a PDF reader |
| AC-17 | Backups: create/protect/verify/restore with the protective-backup-first rule; restore blocks writes; the record shape settles Q-E5; the recycle bin returns `purgeAt` (Q-E6) |
| AC-18 | Audit: eight categories, view/search/filter only (no export), no passwords or content, retention independent of versions |
| AC-19 | Every error body uses the envelope and a code from the closed list; no stack trace, internal path or credential appears in any body |
| AC-20 | **Server-owned fields (Q-I1).** A `PATCH …/pages` carrying `processing`, `originalExtraction`, attempt history or an unknown field is rejected (`400 invalidInput`, `fields.pages = serverOwnedField`) or ignored - as the Backend developer decides - and in both cases the stored processing state, preserved original extraction and attempt log are exactly as before; an ordinary correction changes `elements` and `review` only |
| AC-21 | **No duplicate reprocess job (Q-I3).** Two requests for the same page and base revision while a job is queued or running yield ONE job (the second returns it, or is refused); a request whose answer was lost can be followed by reading `GET …/jobs` |
| AC-22 | **Logout scope (Q-I5, Q-A8).** A logout never revokes a session other than the one the caller presents; with two users sharing a browser, user A's logout does not end user B's session |

## 20. Tests that require the real Backend and two real accounts

| ID | Test | Needs |
|---|---|---|
| T-1 | **Decision 51**: with unsaved edits, make the access token expire and revoke the refresh token (or log out in another tab); sign in as the other account (refused), then as the same account; verify revalidation (account, role, access, lock, revision) and that the edit reaches the server | 2 accounts + the ability to expire/revoke a session |
| T-2 | Same, but another writer saves between the expiry and the re-sign-in: the edits must be shown read-only and **not** overwrite the newer content | 2 accounts |
| T-3 | UAT-06 review tabs, draft saving, approval, export (deferred since Batch D) | real export generation |
| T-4 | UAT-07 editing lock with two real accounts (concurrent editors, takeover, expiry) | 2 accounts |
| T-5 | UAT-08 delete during processing, Admin new version and re-approval | real queue |
| T-6 | Real queue restart/recovery, storage-full pause/resume, deactivation revocation | server control |
| T-7 | Cross-tab logout in a real browser (two tabs) against the real logout, and the shared-cookie isolation case | real cookies over HTTPS |
| T-8 | The full browser suite (`scripts/browser-checks`) re-pointed at the real API (HTTP mode) | all of the above |
| T-9 | **Hostile page save (M-2):** with a valid token and lock send `PATCH …/pages` with `processing` / `originalExtraction` / an unknown key; verify the answer and that nothing stored changed (the development contract server's refusal is not a substitute for this test) | real Backend + lock |
| T-10 | **Connection blip while a page job runs (M-1):** cut or restart the connection to the Backend for a few seconds while a reprocess job is queued; the frontend must end with the candidate (or "lost contact" after about 30 s), the page never marked failed, and exactly one job on the server | real queue |
| T-11 | **Shared-cookie logout (L-1, Q-I5):** two users in one browser; user A logs out; user B's session must survive | 2 accounts, real cookies |

## 21. Replacing the contract server with the real Backend

1. Agree the open **Blocking** questions (§18) and update `docs/api/openapi.draft.yaml` (mark `x-status` as agreed per operation).
2. Serve the built frontend (`npm run build` → `dist/`) and the Backend **behind one origin** (reverse proxy `/api/v1` → Backend); keep `VITE_API_MODE=http`, `VITE_API_BASE_URL=/api/v1`.
3. Run the adapter ↔ draft test (`tests/contractServices.test.js`), then the contract tests against the real service via the same scenarios (`tests/httpIntegration.test.js` shows them), adapting only the adapter that disagrees.
4. Run the acceptance criteria AC-1…AC-19 and the tests T-1…T-8 above. Re-run the offline checks (`npm run check:browser:self-contained` uses the contract server; point `AIDP_DEV_API_PROXY` at the real one).
5. Keep `src/dev/` out of the production bundle (`auth-production.check.mjs` scans for it); remove the demo seeds only after UAT.

**Deployment considerations (do not weaken security to make development easier):**

* **Secure cookie transport.** The refresh cookie is `Secure; HttpOnly; SameSite=Strict`. Browsers store `Secure` cookies only over **HTTPS** (the sole exception is `localhost`).
  A LAN deployment on plain `http://192.168.x.x` would therefore **never keep the session**. The supported fix is **TLS on the LAN** (the reverse proxy terminates HTTPS with a certificate the
  institution's browsers trust, e.g. an internal CA or a self-signed certificate installed on each machine); **do not** drop `Secure` or `HttpOnly`. Whether TLS is acceptable on the LAN is for
  the Backend/IT to decide — it is a genuine deployment prerequisite of the proposed token model (Q-A2/Q-A6).
* **Same origin** removes CORS: do not enable permissive CORS; with `SameSite=Strict` a cross-origin API would not receive the cookie anyway. The cookie `Path` must match the API prefix (`/api/v1/auth`).
* **Proxy limits.** Allow the largest configured upload (Admin limit, Q-B1) and a long request timeout for uploads (the frontend allows 10 minutes); other requests time out at 30 s. Serve
  `index.html` with `Cache-Control: no-store` and hashed `/assets/*` as immutable; fall back to `index.html` for unknown non-file paths (single-page routes); serve `/pdfjs/*` as static files.
* **Content security policy** (evaluated by the frontend team in the final remediation, `scripts/browser-checks/csp.check.mjs`; **not** the institution's policy): the production build, served with `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self' blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'` - **no** `unsafe-inline`, `unsafe-eval` or `wasm-unsafe-eval` - logged in, opened the archive, queue, notifications and settings screens and rendered a real Arabic PDF with **zero violations** from the page and the PDF.js worker; a negative control (a policy forbidding workers) is reported, so the check can fail. **Not covered:** JBIG2 with a real file, every screen, every PDF feature. Validate the final policy of the deployment with this check before enabling it, and do not loosen it to make something pass. PDF.js runs with `useWasm: false` and `isEvalSupported: false` (the installed 6.5.x contains no dynamic code evaluation at all; a test scans for it); it uses a same-origin module worker and `blob:` object URLs for the viewer.
* **Camera access (Decision 52).** Browsers expose the camera only in a secure context: HTTPS with a certificate the client devices trust (on an offline LAN: an internal CA installed
  on every client, server certificate with the exact host name/IP in its SAN), or `localhost`. Over plain `http://<LAN address>` the capture dialog explains this and the user can still upload
  files. If the proxy sends `Permissions-Policy`, it must contain `camera=(self)`. Details: `docs/decision-52-camera-capture.md` §6 and `docs/decision-53-capture-stations.md` §9 (Android phone on the LAN).
* **LAN clocks** must be reasonably synchronised (token expiry, lock leases).
* Logging: never log request bodies of `/auth/*`, uploads or document content (decision 31: no passwords or sensitive content in the audit log).

## 22. What is approved and what is provisional

| Approved requirement (not negotiable) | Provisional assumption (needs your agreement) |
|---|---|
| The 51 decisions incl. server-enforced permissions, FIFO durable queue, backups/restore rules, audit rules, document lock, export scope, six derived states, Decision 51 behaviour | JWT in memory + refresh cookie (D7); the exact endpoints, bodies and codes; `baseRevision` revision model; candidate arrival not changing `revision`; polling intervals (2 s jobs, 5 s lock, 30 s notifications); the 15-minute waiting limit; `Backup.locations`/`verifiedAt`; `purgeAt`; read-renew lock check; all default numeric values (10 MB, 100 pages, 30/90 days, 02:00, 7 backups, 80/90 %) |

## 23. What the Backend owns (not designed here)

Authentication and session storage and revocation; authorisation on every route; persistence and its schema; the durable queue and recovery; calling the local AI model; revision/lock/approval
rules; backup, restore and encryption including key custody; storage measurement; audit and retention jobs; export generation; notifications; validation of every limit. **This document does not
prescribe tables, indexes or internal modules.**

---

## Appendix A — the proposed operations (generated from `openapi.draft.yaml`)

`Status` is the draft's `x-status`: `confirmed-requirement` = behaviour approved, shape proposed; `proposed` = a frontend proposal; `open-question` = depends on an unresolved decision.


**auth**

| Method | Path | operationId | Status | Who | Decisions |
|---|---|---|---|---|---|
| POST | `/auth/login` | login | open-question | public | 16, 18, 19, 20 |
| POST | `/auth/refresh` | refreshSession | open-question | refresh cookie | 15, 16 |
| POST | `/auth/logout` | logout | open-question | refresh cookie (an access token is not required) | 16 |
| GET | `/auth/session` | getSession | proposed | any signed-in user | 15, 16 |

**employees**

| Method | Path | operationId | Status | Who | Decisions |
|---|---|---|---|---|---|
| GET | `/employees` | listEmployees | confirmed-requirement | Admin | 16, 20 |
| POST | `/employees` | createEmployee | confirmed-requirement | Admin | 18, 20 |
| PATCH | `/employees/{employeeId}` | updateEmployee | confirmed-requirement | Admin | 16 |
| PUT | `/employees/{employeeId}/password` | setEmployeePassword | confirmed-requirement | Admin | 17, 19 |
| POST | `/employees/{employeeId}/deactivate` | deactivateEmployee | confirmed-requirement | Admin | 16 |
| POST | `/employees/{employeeId}/reactivate` | reactivateEmployee | confirmed-requirement | Admin | 16 |

**settings**

| Method | Path | operationId | Status | Who | Decisions |
|---|---|---|---|---|---|
| GET | `/settings` | getSettings | confirmed-requirement | Admin | 27, 28, 31, 33, 34, 36, 44, 48 |
| GET | `/settings/limits` | getLimits | confirmed-requirement | any signed-in user | 36, 48 |
| POST | `/settings/{section}/preview` | previewSettingsImpact | proposed | Admin | 33, 44 |
| PUT | `/settings/{section}` | updateSettingsSection | confirmed-requirement | Admin | 27, 28, 31, 33, 34, 36, 44, 48 |
| GET | `/storage/status` | getStorageStatus | confirmed-requirement | Admin | 34, 35 |

**notifications**

| Method | Path | operationId | Status | Who | Decisions |
|---|---|---|---|---|---|
| GET | `/notifications` | listNotifications | confirmed-requirement | any signed-in user | 2, 3, 35 |
| POST | `/notifications/{notificationId}/read` | markNotificationRead | proposed | any signed-in user | 3 |
| POST | `/notifications/read-all` | markAllNotificationsRead | proposed | any signed-in user | 3 |

**recycle-bin**

| Method | Path | operationId | Status | Who | Decisions |
|---|---|---|---|---|---|
| GET | `/recycle-bin` | listDeletedDocuments | confirmed-requirement | Admin | 43, 44 |
| POST | `/documents/{documentId}/trash` | moveDocumentToBin | confirmed-requirement | Admin | 42, 43, 45 |
| POST | `/recycle-bin/{documentId}/restore` | restoreDocument | confirmed-requirement | Admin | 43, 44 |
| DELETE | `/recycle-bin/{documentId}` | purgeDocument | confirmed-requirement | Admin | 43, 44 |

**backups**

| Method | Path | operationId | Status | Who | Decisions |
|---|---|---|---|---|---|
| GET | `/backups` | listBackups | confirmed-requirement | Admin | 25, 26, 28 |
| POST | `/backups` | createBackup | open-question | Admin | 25, 26, 29 |
| PUT | `/backups/{backupId}/protection` | setBackupProtected | confirmed-requirement | Admin | 28 |
| POST | `/backups/{backupId}/verify` | verifyBackup | open-question | Admin | 26, 30 |
| POST | `/backups/{backupId}/restore` | restoreBackup | open-question | Admin | 29, 30 |

**audit**

| Method | Path | operationId | Status | Who | Decisions |
|---|---|---|---|---|---|
| GET | `/audit-log` | listAuditEntries | confirmed-requirement | Admin | 31, 32, 33 |

**templates**

| Method | Path | operationId | Status | Who | Decisions |
|---|---|---|---|---|---|
| GET | `/templates` | listTemplates | open-question | any signed-in user |  |

**documents**

| Method | Path | operationId | Status | Who | Decisions |
|---|---|---|---|---|---|
| POST | `/documents` | registerDocument | confirmed-requirement | any signed-in user (becomes the owner) | 1, 35, 36, 37, 41, 48 |
| GET | `/documents` | listDocuments | proposed | any signed-in user (scoped by ownership) | 9, 12, 15, 43 |
| GET | `/documents/{documentId}` | getDocument | proposed | owner or Admin | 4, 5, 15, 38, 40, 49, 50 |
| GET | `/documents/{documentId}/status` | getDocumentStatus | proposed | owner or Admin | 2, 3, 22, 23 |
| GET | `/documents/{documentId}/meta` | getDocumentMeta | proposed | owner or Admin | 11, 14, 40 |
| GET | `/documents/{documentId}/original` | getDocumentOriginal | confirmed-requirement | owner or Admin | 37, 46 |

**review**

| Method | Path | operationId | Status | Who | Decisions |
|---|---|---|---|---|---|
| PUT | `/documents/{documentId}/last-visited-page` | setLastVisitedPage | proposed | owner or Admin | 38 |
| PATCH | `/documents/{documentId}/pages` | saveDocumentPages | proposed | lock holder | 5, 13, 38, 47, 49 |

**queue**

| Method | Path | operationId | Status | Who | Decisions |
|---|---|---|---|---|---|
| GET | `/uploads/availability` | getUploadAvailability | confirmed-requirement | any signed-in user | 35 |
| GET | `/queue` | getQueue | confirmed-requirement | any signed-in user (scoped by ownership) | 22, 23, 24, 35 |
| POST | `/documents/{documentId}/retry` | retryDocument | confirmed-requirement | owner or Admin | 11, 40 |

**review**

| Method | Path | operationId | Status | Who | Decisions |
|---|---|---|---|---|---|
| POST | `/documents/{documentId}/pages/{pageNumber}/reprocess` | reprocessPage | open-question | lock holder | 22, 38, 40, 47 |
| GET | `/documents/{documentId}/jobs` | listPageJobs | proposed | owner or Admin | 2, 38 |
| POST | `/documents/{documentId}/pages/{pageNumber}/candidate/accept` | acceptCandidate | open-question | lock holder | 38, 40 |
| POST | `/documents/{documentId}/pages/{pageNumber}/candidate/reject` | rejectCandidate | open-question | lock holder | 38, 40 |

**locks**

| Method | Path | operationId | Status | Who | Decisions |
|---|---|---|---|---|---|
| GET | `/documents/{documentId}/lock` | getLock | open-question | owner or Admin | 47 |
| POST | `/documents/{documentId}/lock` | acquireLock | open-question | owner or Admin | 47 |
| PUT | `/documents/{documentId}/lock` | renewLock | open-question | lock holder | 47 |
| DELETE | `/documents/{documentId}/lock` | releaseLock | open-question | lock holder | 47 |

**approval**

| Method | Path | operationId | Status | Who | Decisions |
|---|---|---|---|---|---|
| POST | `/documents/{documentId}/approval` | approveDocument | confirmed-requirement | owner (own documents) or Admin | 6, 14, 38, 39, 47 |
| GET | `/documents/{documentId}/versions` | listVersions | confirmed-requirement | owner or Admin | 14, 33 |
| POST | `/documents/{documentId}/versions` | createNewVersion | confirmed-requirement | Admin | 14 |
| GET | `/documents/{documentId}/versions/{versionNumber}` | getVersion | confirmed-requirement | owner or Admin | 14 |

**export**

| Method | Path | operationId | Status | Who | Decisions |
|---|---|---|---|---|---|
| POST | `/documents/{documentId}/exports` | exportDocument | open-question | owner or Admin | 8, 15, 46, 49 |

## 24. Batch 1 — capture policy and page checks (PROPOSAL; added after Decisions 52 and 53)

Three new operations under `/capture-station` (device cookie + capture session): `GET /policy`, `POST /pages/validate`, `POST /pages/assess-quality`, one new optional multipart field `captureAssessment` on `POST /capture-station/documents`, and three new proposed error codes (`capturePolicyDenied` 403, `capturePolicyUnknown` 503, `assistUnavailable` 503). **You decide the capture policy** (capture is prohibited while Internet access is available) from what you can observe about the network, and you must refuse every capture operation while it is not `permitted`; **you forward page images to the AI service without storing or logging them**. Full text, JSON examples, timeouts and the open questions (Q-A14, Q-A15, Q-A16): `docs/capture-assist-integration-contract.md`. The contract server plays all three with SCRIPTED outcomes (`/__contract/capture-assist`); it is not a design to copy and not evidence of how a real policy or AI behaves.

**Follow-up decisions approved by the project owner (proposals for you to confirm; Q-A17).** (a) *Unchecked pages:* when validation was unavailable, timed out or invalid, the employee may knowingly keep a page; `captureAssessment` then carries `uncheckedPageCount` and per page `validation: "unchecked"` (`confirmedUnchecked: true`). It is a client-concluded hint that means "not validated, human review required": never treat it as validated, never let it relax any authorization, validation or policy check — you must still refuse the submission while the policy is not `permitted`. (b) *Audit:* record every capture-policy refusal in `authentication` as `capturePolicyRefused` (employee, device id and label, time, reason `internetAvailable | unknown | deviceRevoked`, operation) — never image bytes, extracted text, credentials, tokens or file names; apply the audit category switch and retention. (c) *Scope:* the policy applies to the capture-station operations only, not to desktop uploads. (d) *Privacy:* page images sent for checks must not be stored or logged.

## 25. Batch 2 — SQL export, guest sessions, reading order (PROPOSAL)

Full text: [sql-export.md](sql-export.md), [guest-demonstration-mode.md](guest-demonstration-mode.md), [unified-editor.md](unified-editor.md); questions Q-J1–Q-J5 in `api/questions.md`. Two new **public** operations (`GET /auth/guest/availability`, `POST /auth/guest`), one new `Role` value (`guest`, never an account), one new settings section (`guest`, optional: absent = off), two new error codes (`guestDisabled`, `guestLimitReached`), and `sql` as an `exportDocument` format answering `application/sql`. **Guest isolation must be enforced by you**, per request, by ownership with default deny (the Contract Server shows the allowlist: `GUEST_OPERATIONS` in `scripts/contract-server/server.mjs`); the frontend only hides what a guest cannot use. Acceptance: a guest token gets `403`/`404` on every institutional operation and on every document it does not own; sign-out, expiry and switching the mode off delete the session's documents, locks, jobs and notifications (including object storage and caches) and leave only a content-free event; the public entry is rate limited.

## 26. Batch 2 final UAT remediation — editor formatting and automatic lock (PROPOSAL)

1. **Optional `format` on elements (Q-J6).** The review editor is now a continuous Word-like surface (ProseMirror, bundled; no HTML is stored or sent). Bold / italic / underline, alignment and font size are saved as an **optional, never-empty** `content.format` (field: `keyMarks`/`valueMarks`; table cell: `cell.format`), beside the unchanged plain text; marks are UTF-16 ranges. Schema: `TextFormat` and `TextMark` in [api/openapi.draft.yaml](api/openapi.draft.yaml); explanation: [unified-editor.md](unified-editor.md) §8. **Required of you:** store and return it unchanged inside the page content (e.g. JSONB) and do not reject it as an unknown field (this is the `PageSaveRequest` rule of Q-I1 — `format` is part of `elements[].content`, not a server-owned page field). **Optional:** honour it in server-built PDF / DOCX / XLSX / SQL (today those use the plain text). If you strip it the text survives and only the formatting is lost.
2. **Automatic edit lock (Q-J7).** See §11.

Everything here is verified only against the mocks and the contract server.
