# Guest demonstration mode (Batch 2, modification 3)

> **Status: PROPOSED.** Implemented and tested in the frontend, the development mocks and the **Contract Server**. The real Backend does not
> exist yet: §7 lists what it must do. Every default in §5 is a proposal that needs agreement with the Backend team. The guest is clearly a
> **demonstration**, never a production account.

## 1. What it is

A visitor can click **«تجربة النظام كضيف»** ("Try the system as a guest") on the login page and work with **demonstration documents** in a
**temporary, isolated session**: upload, process, review and correct, approve their own document, and export it (JSON, SQL and, as for
everybody, the formats the Backend will build). When the session ends, everything it created is deleted.

The entry exists **only when the Admin has switched guest mode on** (System settings → «وضع التجربة (ضيف)»). The proposed production
default is **off**; the development simulation and the Contract Server start with it **on** so it can be tried.

## 2. A guest is not an account

- The guest identity is `guest-<unguessable session id>` with the role `guest`. It is **never** stored as an employee, never listed in the
  employee directory, has no password, and can **never** be promoted or converted into an account. The only way to get one is the guest entry.
- The interface says so all the time: a persistent notice («وضع التجربة (ضيف)… جلسة تجريبية مؤقتة ومعزولة وليست حسابًا مؤسسيًا») with the
  minutes left, a «ضيف (تجربة)» role label, and no institutional navigation.

## 3. What a guest can and cannot do

| Can (own documents only) | Cannot (refused by the service / API, not merely hidden) |
|---|---|
| Upload demonstration documents (the Admin's file and page limits apply; a per-session document quota applies) | See, open, lock, process, approve or export an institutional, employee or other guest's document (answered *not found*) |
| Process, review, correct, reprocess pages, accept/reject candidates | Admin settings, user (employee) management, audit log, backup/restore, recycle bin, storage status |
| Take the edit lock of their own document, approve it, view its versions | Templates and the personal settings (institutional), capture-device management, capture stations |
| Export it (JSON, SQL, and the other formats as for everybody) | Create a new editable version (Admin only), move a document to the recycle bin |
| Read the upload limits and their own notifications | Anything not on the allowlist (below) |

## 4. How isolation is enforced

At the **service / API authorization boundary**, never only in the screens:

- **Ownership.** A document belongs to the guest identity that uploaded it (`ownerId = guest-…`). Every read and write of a guest is scoped to
  the documents they own; anything else is *not found* (not *forbidden*, so existence is not revealed). This covers lists, details, the
  original file, last-visited page, saves, queue, retry, reprocessing, candidates, locks, approval, versions, exports and notifications.
- **Default deny.** The Contract Server keeps an explicit allowlist (`GUEST_OPERATIONS` in `scripts/contract-server/server.mjs`); a guest token is refused
  (`403 forbidden`) on every other operation, whatever the role of the route says. Nothing institutional is on the list. The development mock
  applies the same rules per service (`requireInstitutionalUser`, guest scoping in the document, workflow, lock and notification services).
- **Capture devices.** The guest mode does **not** touch the capture-station authorization or its offline-capture policy (decision 53, Batch 1):
  guests never get a device, a station session or a capture token.
- **Employees and the Admin are unchanged**: their behaviour, scoping and permissions are as before (`tests/guestMode.test.js` re-checks it).

## 5. Proposed policies (defaults need Backend agreement)

| Policy | Proposal | Where it is set |
|---|---|---|
| Enabled | **off** in production (on in the simulation) | Admin, section `guest`, `enabled` |
| Session length | **60 minutes**, absolute from the start, **not renewed**, range 5–480 | `sessionMinutes` |
| Documents per session | **5**, range 1–20; an upload beyond it is `409 guestLimitReached` | `maxDocuments` |
| Access token | never outlives the session (expires at the session end) | server |
| Session start | public, **rate limited**, and a cap on live guest sessions | Backend |
| Cleanup triggers | **sign-out**, **expiry**, and the Admin **switching guest mode off** (ends every live session at once) | server |
| What cleanup deletes | the session's documents (originals, results, versions), locks, queued jobs, notifications, tokens | server |
| What remains | a **content-free** event only: *started* / *ended* with the reason and the number of documents deleted (no name, text or identity) | audit |
| Work still in progress | processing is stopped safely: the worker re-checks that the record still exists after every page and drops it otherwise; nothing is resurrected | worker |
| Storage | guest documents count toward the storage quota while they exist | Backend |
| Disk/backup | guest data is **excluded from backups** | Backend |

## 6. What is implemented here

| Layer | Where |
|---|---|
| Rules (identity, expiry, limits) | `src/domain/guest/guest.js`, `src/constants/roles.js` |
| Settings section `guest` | `src/domain/settings/settings.js`, Admin page `SystemSettingsPage`, `mockSettingsService`, `httpSettingsService`; optional in server answers (absent = off) |
| Session | `authService.getGuestAvailability()` / `loginAsGuest()`: `mockAuthService`, `httpAuthService`, `AuthProvider`; login page entry; `GuestNotice` |
| Mock isolation and cleanup | `src/dev/mockGuestStore.js`, `mockContext.js`, document / workflow / lock / notification / template mock services |
| Contract Server | `GET /auth/guest/availability`, `POST /auth/guest`, allowlist, ownership, quota, expiry sweep, cleanup, `guestEvents()` |
| Contract | `docs/api/openapi.draft.yaml` (operations, `Role` gains `guest`, `guest` settings section, `guestDisabled`, `guestLimitReached`), `docs/api/error-codes.md` |
| Tests | `tests/guestMode.test.js` (domain, mock, Contract Server) plus the extended role, settings, contract and i18n tests |

## 7. What the real Backend must do

1. `GET /auth/guest/availability` (public) and `POST /auth/guest` (public, rate limited) exactly as in the draft; the refresh token is an HttpOnly
   cookie; the access token never outlives the session. `403 guestDisabled` when off.
2. A guest principal that is **not** a row of the employee/account table, cannot sign in with a password, and is never exposed by the employee APIs.
3. **Ownership-based authorization on every document operation**, deny by default for every other operation; answer *not found* for what is not theirs.
4. Absolute session expiry, cleanup on sign-out / expiry / switch-off, **including data in object storage, queues, caches and search indexes**;
   an expiry job must also sweep sessions that never signed out.
5. Safe handling of processing in progress at cleanup (cancel the AI job or discard its result); the AI service must receive no guest identity
   and no more than the page it processes.
6. Quota and rate limits (documents, size, live sessions, requests) so the public entry cannot be used to exhaust storage or the AI queue.
7. Content-free audit of session start/end; exclude guest data from backups and from institutional statistics.
8. Never allow a guest to reach the capture-station or institutional-device operations.

## 8. Open questions for the Backend team

- Should guests share the institutional AI queue (FIFO) or a separate, lower-priority lane? (Frontend assumes the same queue, no priority.)
- Should guest mode be reachable from the internet at all, or only from the institution's network? (Deployment decision; the public entry is the risk.)
- Final defaults (§5): session length, document quota, rate limits.
