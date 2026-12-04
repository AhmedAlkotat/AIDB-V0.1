# AIDP — requirements traceability (all 53 approved decisions)

Written for: the Final Frontend Closure audit, the Backend developer and the AI developer. Decisions 1–50 come from `AIDP_50_Decisions.pdf` (the unified decisions document;
decision 10 is replaced by 12); **Decision 51** (expired authentication with unsaved work) was approved by the project owner for the integration-readiness batch;
**Decision 52** (multi-page document capture with the device camera) and **Decision 53** (institutional mobile capture stations) were approved by the project owner for
Task 4. The proposed **Decision 54** (assigning or redistributing documents between employees) is **not approved** and is not implemented or traced here.
The rows are checked by `tests/traceability.test.js`: exactly 53 numbered entries in order, a summary that adds up to 53, and every file named below must exist.
(Decision 52 was first recorded in an addendum while the test still expected 51 rows; the Decision 53 batch moved it into the numbered matrix and updated the test.)

**Updated by the final remediation** (`docs/final-frontend-remediation.md`): decisions 13, 49 and 51 were reclassified (they depended on Backend questions, so they were not "Implemented and verified"); the frontend-completion claims that the audit found wrong (H-1: production screens that called real operations simulations; M-1: a network blip recorded as a failed page; M-2: saves that could overwrite server-owned data) are corrected, with a "Remediation" line on every affected decision; and every decision now states three separate **verification levels**.

**Reading the status.** A Backend or AI implementation is **never** classified as complete because a frontend mock or the development contract server exists. "Frontend part" is what the frontend
is responsible for; the status says what is true of the whole decision today.

| Status | Meaning |
|---|---|
| **Implemented and verified** | the decision is the frontend's own responsibility, it is complete and verified by automated tests and/or real-browser checks, and **no open Backend/AI question could change the frontend's behaviour for it** (after the final remediation: 4, 5, 20, 21) |
| **Implemented against proposed contracts, awaiting real integration** | the frontend part is complete and verified against the proposed contract and the contract server; confirmation needs the real Backend |
| **Blocked by Backend** | the decision is delivered by the Backend (or cannot be confirmed without it); the frontend shows/requests it |
| **Blocked by AI** | needs the real model |
| **Requires joint contract agreement** | Backend and AI must agree a contract first |
| **Not implemented** | a frontend gap — **none remain** |

## Summary

| Status | Decisions |
|---|---|
| Implemented and verified | 5 — 4, 5, 20, 21, 52 |
| Implemented against proposed contracts, awaiting real integration | 25 — 1, 2, 3, 6, 7, 9, 12, 13, 14, 15, 17, 18, 19, 27, 31, 32, 36, 37, 39, 41, 42, 43, 48, 49, 51 |
| Blocked by Backend | 18 — 8, 16, 22, 23, 24, 25, 26, 28, 29, 30, 33, 34, 35, 44, 45, 46, 47, 53 |
| Blocked by AI | 1 — 50 |
| Requires joint contract agreement | 3 — 11, 38, 40 |
| Not implemented | 0 |
| Superseded (not applied on its own) | 1 — 10 |

**Verification levels (three different things, never mixed).** "Implemented" means the frontend does what the decision asks of it. "Verified against the proposed contract" means it was exercised against the PROPOSED contract through the development contract server or scripted responses, which is a test tool and **not** the Backend. "Real integration" means a real Backend/AI answered: **no decision has been verified at that level** (none exists for the frontend team). Across the 53 rows: 24 verified through the contract server (Decision 53 added), 10 with scripted responses only, 18 frontend-only with no server to talk to (Decision 52 added; it was also accepted by the project owner on a physical laptop camera), 1 superseded; **0** verified against a real Backend or AI.

**Independently actionable frontend gaps: none.** Where a decision is delivered by the Backend (queue, backups, restore, retention, export generation, lock, revocation) the frontend part
is finished and its real behaviour is only provable against the real service (see the Backend handover §19–§20). Ambiguities that were documented instead of decided are listed at the end.

## The matrix

### 1. One document per upload

* **Status:** Implemented against proposed contracts, awaiting real integration
* **Verification levels:** frontend behaviour: implemented · proposed contract: no server interaction to verify (frontend-only behaviour, tested without a server) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/pages/UploadDocumentPage.jsx`, `src/components/upload/DocumentDropZone.jsx`
* **Test coverage:** `tests/documentUi.test.js`, `tests/documentWorkflow.test.js`, `scripts/browser-checks/documents.check.mjs`
* **Backend responsibility:** Register one document per request
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** Real registration endpoint (Q-B1)

### 2. Background processing continues when navigating or closing

* **Status:** Implemented against proposed contracts, awaiting real integration
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the proposed contract with SCRIPTED responses only (no contract-server scenario) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/services/httpWorkflowServices.js`, `src/hooks/useReviewSession.js`, `src/pages/CorrectionQueuePage.jsx`
* **Test coverage:** `tests/httpAdapters.test.js`, `tests/documentWorkflow.test.js`, `scripts/browser-checks/navigation.check.mjs`
* **Backend responsibility:** Durable queue that outlives the browser
* **AI responsibility:** Runs jobs
* **Frontend part complete:** yes
* **Dependency / gap:** Real queue (Q-B10); leaving a screen only stops waiting, never the server job (tested)
* **Remediation (final batch, historical findings H-1/M-1/M-2/L-x of the audit):** M-1/L-2: following a page job survives short network failures (bounded retries); lost contact is not a failure; leaving a screen or signing out stops only the frontend's polling, never the server job.

### 3. Notification on completion with a link, no auto-redirect

* **Status:** Implemented against proposed contracts, awaiting real integration
* **Verification levels:** frontend behaviour: implemented · proposed contract: no server interaction to verify (frontend-only behaviour, tested without a server) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/contexts/NotificationsProvider.jsx`, `src/components/layout/NotificationBell.jsx`, `src/components/notifications/notificationTarget.js`
* **Test coverage:** `tests/documentWorkflow.test.js`, `tests/systemAdminUi.test.js`, `scripts/browser-checks/documents.check.mjs`
* **Backend responsibility:** Raises per-user notifications
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** Server-side notification events (Q-B5)

### 4. Review: original beside results, unified editor + JSON tabs (Batch 2; before it: Texts / Tables / Fields / JSON)

* **Status:** Implemented and verified
* **Verification levels:** frontend behaviour: implemented · proposed contract: no server interaction to verify (frontend-only behaviour, tested without a server) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/pages/DocumentReviewPage.jsx`, `src/components/review/ResultTabs.jsx`, `src/components/review/editor/DocumentEditor.jsx`, `src/components/review/editor/DocumentToolbar.jsx`, `src/editor/schema.js`, `src/editor/convert.js`, `src/components/review/OriginalViewer.jsx`, `src/components/review/JsonPreview.jsx`, `docs/unified-editor.md` (the card editor of the first Batch 2 version, `editor/BlockToolbar.jsx` and `StructuredEditor.jsx`, is no longer rendered; M1 replaced it by one continuous document surface)
* **Test coverage:** `tests/documentUi.test.js`, `tests/unifiedEditor.test.js`, `tests/documentEditor.test.js`, `tests/review.test.js`, `scripts/browser-checks/review.check.mjs`, `scripts/browser-checks/uat.check.mjs`, `scripts/browser-checks/document-editor.check.mjs`
* **Backend responsibility:** —
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** Verified in Mock and HTTP-mode (contract server) browsers

### 5. Correct extracted data before approval

* **Status:** Implemented and verified
* **Verification levels:** frontend behaviour: implemented · proposed contract: no server interaction to verify (frontend-only behaviour, tested without a server) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/components/review/editor/DocumentEditor.jsx`, `src/editor/convert.js`, `src/state/documentSession/documentReducer.js` (`pageContentEdited`), `src/domain/document/elementOperations.js`
* **Test coverage:** `tests/editor.test.js`, `tests/reviewSession.test.js`, `tests/reviewDomain.test.js`
* **Backend responsibility:** Persist corrections
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** Persistence is the Backend's (decision 13)
* **Remediation (final batch, historical findings H-1/M-1/M-2/L-x of the audit):** M-2: a correction is saved as editable content only (`PageSaveRequest`); the preserved original extraction and the processing state cannot be overwritten by it.

### 6. Explicit human approval only, no auto approval

* **Status:** Implemented against proposed contracts, awaiting real integration
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the PROPOSED contract through the development contract server (tests and/or a real browser) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/components/review/ApprovalPanel.jsx`, `src/domain/document/approval.js`, `src/services/approvalService.js`
* **Test coverage:** `tests/documentLifecycle.test.js`, `tests/documentWorkflow.test.js`, `tests/contractServer.test.js`
* **Backend responsibility:** Enforce eligibility and authority
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** Real approval semantics (Q-C3)
* **Remediation (final batch, historical findings H-1/M-1/M-2/L-x of the audit):** H-1: the approval note and success notice no longer call approval a simulation in HTTP mode (they say the server records it); L-3: the approval request carries the review session's own revision.

### 7. Approved document archived automatically with original and approved result

* **Status:** Implemented against proposed contracts, awaiting real integration
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the PROPOSED contract through the development contract server (tests and/or a real browser) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/pages/DocumentArchivePage.jsx`, `src/hooks/useArchiveQuery.js`
* **Test coverage:** `tests/archiveUi.test.js`, `tests/httpIntegration.test.js`, `tests/contractServer.test.js`
* **Backend responsibility:** Archive on approval; store original and result
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** The frontend only lists and opens; the archive itself is the Backend's

### 8. Export approved results to Word, Excel, PDF and JSON

* **Status:** Blocked by Backend
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the PROPOSED contract through the development contract server (tests and/or a real browser) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/components/documents/ExportDialog.jsx`, `src/services/exportService.js`, `src/domain/document/exportScope.js`
* **Test coverage:** `tests/documentUi.test.js`, `tests/contractServer.test.js`, `tests/httpIntegration.test.js`
* **Backend responsibility:** Generate DOCX / XLSX / PDF / JSON (Q-D1–D4)
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** Frontend only requests and downloads (never generates a placeholder); real files need the Backend

### 9. Archive search and filter by type, date, status; view/export approved per permissions

* **Status:** Implemented against proposed contracts, awaiting real integration
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the PROPOSED contract through the development contract server (tests and/or a real browser) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/components/documents/ArchiveFilters.jsx`, `src/hooks/useArchiveQuery.js`, `src/state/resource/queryResource.js`
* **Test coverage:** `tests/archiveUi.test.js`, `tests/httpIntegration.test.js`, `scripts/browser-checks/http-mode.check.mjs`
* **Backend responsibility:** Server-side filter, sort, paging (Q-B11)
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** Page size and Arabic normalisation (Q-B11)

### 10. States (replaced by decision 12)

* **Status:** Superseded (not applied on its own)
* **Verification levels:** frontend behaviour: not applied · proposed contract: not applicable (superseded by 12) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** —
* **Test coverage:** —
* **Backend responsibility:** —
* **AI responsibility:** —
* **Frontend part complete:** n/a
* **Dependency / gap:** Not applied on its own, by the decision text

### 11. Failure: clear error, retry without re-upload, manual entry, attempt log

* **Status:** Requires joint contract agreement
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the PROPOSED contract through the development contract server (tests and/or a real browser) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/components/review/DocumentStateBanner.jsx`, `src/components/review/AttemptHistoryPanel.jsx`, `src/hooks/useDocumentRetry.jsx`
* **Test coverage:** `tests/documentWorkflow.test.js`, `tests/documentLifecycle.test.js`, `tests/contractServer.test.js`
* **Backend responsibility:** Retry job; own the attempt log (Q-B7)
* **AI responsibility:** Failure codes (Q-G3)
* **Frontend part complete:** yes
* **Dependency / gap:** Per-page failure code catalogue (Q-G3)
* **Remediation (final batch, historical findings H-1/M-1/M-2/L-x of the audit):** H-1/M-1: the retry and reprocess labels no longer say "(demo)" in HTTP mode; a lost connection is not recorded as a failed attempt or a failed page.

### 12. Six document states; all but Pending in the archive; recycle bin respected

* **Status:** Implemented against proposed contracts, awaiting real integration
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the PROPOSED contract through the development contract server (tests and/or a real browser) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/domain/document/lifecycle.js`, `src/components/documents/DocumentStateBadge.jsx`, `src/domain/document/access.js`
* **Test coverage:** `tests/documentLifecycle.test.js`, `tests/documentService.test.js`, `tests/contractServer.test.js`
* **Backend responsibility:** Derive and send the state (never set by the client)
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** Server derivation is a proposal until agreed
* **Remediation (final batch, historical findings H-1/M-1/M-2/L-x of the audit):** M-2: the processing state of a page is server-owned; no save carries it.

### 13. Autosave + manual save, save status, unsaved-change warning; saving is not approval

* **Status:** Implemented against proposed contracts, awaiting real integration
* **Verification levels:** frontend behaviour: implemented · proposed contract: no server interaction to verify (frontend-only behaviour, tested without a server) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/services/autosaveController.js`, `src/components/review/SaveStatusIndicator.jsx`, `src/hooks/useNavigationGuard.js`, `src/state/documentSession/reviewSession.js`
* **Test coverage:** `tests/autosave.test.js`, `tests/manualSave.test.js`, `tests/reviewSession.test.js`, `tests/stabilization.test.js`
* **Backend responsibility:** Persist drafts durably
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** Reclassified by the final remediation (it was "Implemented and verified"): the autosave and draft-save requests, the revision protocol (`baseRevision`, Q-B2, Q-G1) and the shape of a save (`PageSaveRequest`, Q-I1) are PROPOSED and can change an adapter once the Backend answers. Durable persistence is the Backend's
* **Remediation (final batch, historical findings H-1/M-1/M-2/L-x of the audit):** M-2: autosave and the Save draft button send the editable content only.

### 14. Approved is never edited by the employee; Admin-only new version needing approval; versions kept

* **Status:** Implemented against proposed contracts, awaiting real integration
* **Verification levels:** frontend behaviour: implemented · proposed contract: no server interaction to verify (frontend-only behaviour, tested without a server) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/components/review/ApprovalPanel.jsx`, `src/components/review/VersionHistoryPanel.jsx`, `src/domain/document/versions.js`, `src/domain/document/permissions.js`
* **Test coverage:** `tests/documentLifecycle.test.js`, `tests/documentWorkflow.test.js`, `scripts/browser-checks/documents-admin.check.mjs`
* **Backend responsibility:** Versions, immutability, authority (Q-C3, Q-C4)
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** Version numbering and same-id assumption (Q-C4)

### 15. Employee sees own documents, Admin all; server enforces

* **Status:** Implemented against proposed contracts, awaiting real integration
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the PROPOSED contract through the development contract server (tests and/or a real browser) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/domain/document/access.js`, `src/domain/document/permissions.js`, `src/routes/routeAccess.js`
* **Test coverage:** `tests/access.test.js`, `tests/documentLifecycle.test.js`, `tests/httpIntegration.test.js`
* **Backend responsibility:** Enforce on every route (a foreign document is 404)
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** Frontend only shapes the UI; enforcement is the Backend's
* **Remediation (final batch, historical findings H-1/M-1/M-2/L-x of the audit):** H-1: the "not yours" and "not found" screens no longer say permissions are simulated or that documents live in the browser tab's memory in HTTP mode.

### 16. Admin deactivates / reactivates accounts without deleting; sessions revoked on deactivation

* **Status:** Blocked by Backend
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the PROPOSED contract through the development contract server (tests and/or a real browser) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/pages/AdminEmployeesPage.jsx`, `src/services/httpEmployeeService.js`, `src/state/auth/authStore.js`
* **Test coverage:** `tests/employees.test.js`, `tests/employeesUi.test.js`, `tests/httpIntegration.test.js`
* **Backend responsibility:** Immediate revocation (Q-A4)
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** The frontend reacts to 401; real immediate revocation is the Backend's
* **Remediation (final batch, historical findings H-1/M-1/M-2/L-x of the audit):** L-1: a tab that refuses a refresh answered for another user no longer sends a logout that would revoke that user's session.

### 17. Only the Admin resets a forgotten password

* **Status:** Implemented against proposed contracts, awaiting real integration
* **Verification levels:** frontend behaviour: implemented · proposed contract: no server interaction to verify (frontend-only behaviour, tested without a server) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/components/employees/EmployeeDialogs.jsx`, `src/services/httpEmployeeService.js`
* **Test coverage:** `tests/employees.test.js`, `tests/employeesUi.test.js`
* **Backend responsibility:** Set password (hashed)
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** —

### 18. Only the Admin creates employee accounts and sets the initial password; no forced change

* **Status:** Implemented against proposed contracts, awaiting real integration
* **Verification levels:** frontend behaviour: implemented · proposed contract: no server interaction to verify (frontend-only behaviour, tested without a server) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/components/employees/EmployeeDialogs.jsx`, `src/services/httpEmployeeService.js`
* **Test coverage:** `tests/employees.test.js`, `tests/employeesUi.test.js`
* **Backend responsibility:** Create account
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** No forced first-login change exists in the frontend (as approved)

### 19. Only the Admin changes passwords; no self-service; secure hashing

* **Status:** Implemented against proposed contracts, awaiting real integration
* **Verification levels:** frontend behaviour: implemented · proposed contract: no server interaction to verify (frontend-only behaviour, tested without a server) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/pages/SettingsPage.jsx`, `src/components/employees/EmployeeDialogs.jsx`
* **Test coverage:** `tests/employees.test.js`, `tests/authUi.test.js`
* **Backend responsibility:** Hash and store
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** Hashing is the Backend's; the frontend has no password-change screen for employees

### 20. One institution per installation, one Admin; no SaaS or Super Admin

* **Status:** Implemented and verified
* **Verification levels:** frontend behaviour: implemented · proposed contract: no server interaction to verify (frontend-only behaviour, tested without a server) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/constants/roles.js`
* **Test coverage:** `tests/auth.test.js`, `tests/access.test.js`
* **Backend responsibility:** One institution
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** Only two roles exist in the frontend

### 21. Local server, database and AI; LAN access; no Internet

* **Status:** Implemented and verified
* **Verification levels:** frontend behaviour: implemented · proposed contract: no server interaction to verify (frontend-only behaviour, tested without a server) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/services/pdfjsAssets.js`, `src/styles/fonts.css`, `scripts/sync-pdfjs-assets.mjs`
* **Test coverage:** `tests/offlineAssets.test.js`, `tests/pdfAssets.test.js`, `scripts/browser-checks/offline.check.mjs`, `scripts/browser-checks/pdf-offline.check.mjs`
* **Backend responsibility:** Runs locally
* **AI responsibility:** Single local offline model
* **Frontend part complete:** yes
* **Dependency / gap:** Frontend offline independence verified; Backend/AI locality is theirs. The deployment needs HTTPS on the LAN for the Secure cookie (Backend handover §21)

### 22. Central durable processing queue, concurrent when resources allow

* **Status:** Blocked by Backend
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the proposed contract with SCRIPTED responses only (no contract-server scenario) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/services/httpWorkflowServices.js`, `src/hooks/useProcessingQueue.js`
* **Test coverage:** `tests/httpAdapters.test.js`, `tests/documentWorkflow.test.js`
* **Backend responsibility:** Durable queue and concurrency
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** Only the Backend can provide it; the frontend reads GET /queue

### 23. FIFO, no role priority

* **Status:** Blocked by Backend
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the proposed contract with SCRIPTED responses only (no contract-server scenario) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/domain/document/queue.js`, `src/pages/CorrectionQueuePage.jsx`
* **Test coverage:** `tests/documentLifecycle.test.js`, `tests/documentWorkflow.test.js`, `tests/httpAdapters.test.js`
* **Backend responsibility:** FIFO ordering (Q-G5)
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** The frontend shows positions; ordering is the Backend's

### 24. Safe recovery of unfinished work after a stop, no loss or duplication

* **Status:** Blocked by Backend
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the proposed contract with SCRIPTED responses only (no contract-server scenario) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/state/documentSession/reviewSession.js`, `src/services/httpWorkflowServices.js`
* **Test coverage:** `tests/reviewSession.test.js`, `tests/httpAdapters.test.js`
* **Backend responsibility:** Recovery
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** The frontend never mistakes still-running pages for interrupted ones and re-adopts them; recovery is the Backend's
* **Remediation (final batch, historical findings H-1/M-1/M-2/L-x of the audit):** M-1: a lost connection while following a job is not mistaken for an interrupted or failed job.

### 25. Scheduled and manual backups by the Admin covering data, assets, results, drafts, approvals, versions

* **Status:** Blocked by Backend
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the proposed contract with SCRIPTED responses only (no contract-server scenario) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/pages/BackupsPage.jsx`, `src/services/httpAdminServices.js`, `src/domain/backup/backup.js`
* **Test coverage:** `tests/systemAdmin.test.js`, `tests/httpAdapters.test.js`
* **Backend responsibility:** Create and schedule backups (Q-E1)
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** Backup operations are verified only with scripted responses (the contract server answers 501)
* **Remediation (final batch, historical findings H-1/M-1/M-2/L-x of the audit):** H-1: the backup create/verify notices and the empty state no longer say "(simulated)" in HTTP mode.

### 26. Local and separate-device backup locations, no cloud, protection and restore test

* **Status:** Blocked by Backend
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the proposed contract with SCRIPTED responses only (no contract-server scenario) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/components/admin/BackupTable.jsx`, `src/services/httpAdminServices.js`
* **Test coverage:** `tests/systemAdmin.test.js`, `tests/httpAdapters.test.js`
* **Backend responsibility:** Locations and verification (Q-E5)
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** Record shape (`locations`, `verifiedAt`) proposed, not agreed
* **Remediation (final batch, historical findings H-1/M-1/M-2/L-x of the audit):** H-1: the encryption/location text states the policy and says that encryption and key custody are the server's, with no "(simulated)" claim.

### 27. Admin sets backup frequency and time

* **Status:** Implemented against proposed contracts, awaiting real integration
* **Verification levels:** frontend behaviour: implemented · proposed contract: no server interaction to verify (frontend-only behaviour, tested without a server) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/pages/SystemSettingsPage.jsx`, `src/components/settings/SettingsSection.jsx`, `src/domain/settings/settings.js`
* **Test coverage:** `tests/systemAdmin.test.js`, `tests/systemAdminUi.test.js`
* **Backend responsibility:** Run the schedule
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** Final default (02:00) is provisional (Q-E4)

### 28. Retention by count or duration; protect selected backups; keep incremental dependencies

* **Status:** Blocked by Backend
* **Verification levels:** frontend behaviour: implemented · proposed contract: no server interaction to verify (frontend-only behaviour, tested without a server) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/components/admin/BackupTable.jsx`, `src/domain/settings/settings.js`
* **Test coverage:** `tests/systemAdmin.test.js`
* **Backend responsibility:** Retention job (Q-E1)
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** Incremental-dependency handling is the Backend's

### 29. Encrypt all backups; key held separately by the institution; restore Admin-only

* **Status:** Blocked by Backend
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the proposed contract with SCRIPTED responses only (no contract-server scenario) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/pages/BackupsPage.jsx`
* **Test coverage:** `tests/httpAdapters.test.js`, `tests/systemAdmin.test.js`
* **Backend responsibility:** Encryption and key custody (Q-E1)
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** The frontend only shows the encrypted flag and never handles a key
* **Remediation (final batch, historical findings H-1/M-1/M-2/L-x of the audit):** H-1: same as 26 (the key is never shown or handled by the frontend).

### 30. Restore: verify, decrypt, protective backup first, warn, explicit confirmation, block writes, cancel if protection fails

* **Status:** Blocked by Backend
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the proposed contract with SCRIPTED responses only (no contract-server scenario) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/components/admin/RestoreDialog.jsx`, `src/domain/backup/backup.js`, `src/services/httpAdminServices.js`
* **Test coverage:** `tests/systemAdmin.test.js`, `tests/httpAdapters.test.js`, `scripts/browser-checks/admin.check.mjs`
* **Backend responsibility:** Perform the restore (Q-E1)
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** UI of every step exists; the real restore is the Backend's
* **Remediation (final batch, historical findings H-1/M-1/M-2/L-x of the audit):** H-1: the restore confirmation states plainly that REAL data will be replaced (data newer than the backup is lost, a protective backup is made first, writing is blocked, a failed protective backup cancels it), and success is shown only after the server's confirmed result.

### 31. Admin enables/disables future logging of eight audit categories; no passwords or sensitive content

* **Status:** Implemented against proposed contracts, awaiting real integration
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the PROPOSED contract through the development contract server (tests and/or a real browser) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/pages/AuditLogPage.jsx`, `src/components/settings/SettingsSection.jsx`, `src/domain/audit/audit.js`
* **Test coverage:** `tests/systemAdmin.test.js`, `tests/systemAdminUi.test.js`, `tests/contractServer.test.js`
* **Backend responsibility:** Record events (Q-E2)
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** Frontend never sends content or passwords to the log

### 32. Only the Admin views, searches and filters the audit log; no Excel/PDF export

* **Status:** Implemented against proposed contracts, awaiting real integration
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the PROPOSED contract through the development contract server (tests and/or a real browser) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/pages/AuditLogPage.jsx`, `src/services/auditLogService.js`
* **Test coverage:** `tests/contractServer.test.js`, `tests/httpAdapters.test.js`, `tests/systemAdminUi.test.js`
* **Backend responsibility:** Audit query (Q-E2)
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** No export operation exists in the draft (a test pins it)

### 33. Audit retention set by the Admin; version and approval history and backups never deleted by it

* **Status:** Blocked by Backend
* **Verification levels:** frontend behaviour: implemented · proposed contract: no server interaction to verify (frontend-only behaviour, tested without a server) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/domain/settings/settings.js`, `src/pages/SystemSettingsPage.jsx`, `src/domain/document/versions.js`
* **Test coverage:** `tests/systemAdmin.test.js`, `tests/systemAdminUi.test.js`
* **Backend responsibility:** Retention job independent of versions
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** Retention execution is the Backend's

### 34. Storage monitoring with configurable alert thresholds (80/90 % are examples)

* **Status:** Blocked by Backend
* **Verification levels:** frontend behaviour: implemented · proposed contract: no server interaction to verify (frontend-only behaviour, tested without a server) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/pages/StoragePage.jsx`, `src/domain/storage/storage.js`, `src/services/httpSettingsService.js`
* **Test coverage:** `tests/systemAdmin.test.js`, `tests/systemAdminUi.test.js`
* **Backend responsibility:** Measure and alert (Q-E3)
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** Real measurement is the Backend's

### 35. On storage shortage block upload/processing that needs space, notify, protect, resume

* **Status:** Blocked by Backend
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the PROPOSED contract through the development contract server (tests and/or a real browser) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/pages/UploadDocumentPage.jsx`, `src/services/httpWorkflowServices.js`
* **Test coverage:** `tests/documentWorkflow.test.js`, `tests/contractServer.test.js`
* **Backend responsibility:** Enforce and pause the queue
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** The frontend shows availability and the reason; enforcement is the Backend's

### 36. Admin sets maximum file size; checked in the interface and on the server (10 MB not final)

* **Status:** Implemented against proposed contracts, awaiting real integration
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the PROPOSED contract through the development contract server (tests and/or a real browser) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/hooks/useUploadLimits.js`, `src/components/upload/DocumentDropZone.jsx`, `src/domain/settings/settings.js`
* **Test coverage:** `tests/documentUi.test.js`, `tests/documentWorkflow.test.js`, `tests/contractServer.test.js`
* **Backend responsibility:** Server-side check (Q-E4)
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** Final value is the Admin's / provisional
* **Remediation (final batch, historical findings H-1/M-1/M-2/L-x of the audit):** H-1: the limits note no longer says the upload screen is "not connected" to the limits.

### 37. Select all or some PDF pages; whole original kept; unselected pages are not failures

* **Status:** Implemented against proposed contracts, awaiting real integration
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the PROPOSED contract through the development contract server (tests and/or a real browser) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/components/upload/PageSelectionPanel.jsx`, `src/utils/pageSelection.js`, `src/pages/UploadDocumentPage.jsx`
* **Test coverage:** `tests/documentUi.test.js`, `tests/contractServer.test.js`
* **Backend responsibility:** Record selection; keep the original
* **AI responsibility:** Process selected pages only
* **Frontend part complete:** yes
* **Dependency / gap:** The frontend sends the whole original plus the selection (multipart)

### 38. Review page by page; edit/manual entry; reprocess one page without touching others; keep previous results; warn before replacing corrections; autosave/manual; approve from the review

* **Status:** Requires joint contract agreement
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the PROPOSED contract through the development contract server (tests and/or a real browser) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/state/documentSession/reviewSession.js`, `src/components/review/ProcessingPanel.jsx`, `src/components/review/AcceptCandidateDialog.jsx`
* **Test coverage:** `tests/reviewSession.test.js`, `tests/documentWorkflow.test.js`, `tests/errorHandling.test.js`, `tests/httpIntegration.test.js`
* **Backend responsibility:** Queue the page job and store the candidate (Q-G1–G3)
* **AI responsibility:** Produce the page result
* **Frontend part complete:** yes
* **Dependency / gap:** Per-page outcome endpoint and failure codes (Q-G3). A wait that gives up is no longer shown as a failure
* **Remediation (final batch, historical findings H-1/M-1/M-2/L-x of the audit):** H-1/M-1/M-2/L-3: "(demo)" labels removed in HTTP mode; lost contact is not a failure; accepted candidates go through the accept call, not a page save of server-owned data; reprocessing uses the session's own revision.

### 39. Employee approves own documents, Admin all; no separate reviewer role; server enforces

* **Status:** Implemented against proposed contracts, awaiting real integration
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the PROPOSED contract through the development contract server (tests and/or a real browser) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/domain/document/approval.js`, `src/domain/document/permissions.js`, `src/components/review/ApprovalPanel.jsx`
* **Test coverage:** `tests/documentLifecycle.test.js`, `tests/documentWorkflow.test.js`, `tests/contractServer.test.js`
* **Backend responsibility:** Enforce (Q-C3)
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** —
* **Remediation (final batch, historical findings H-1/M-1/M-2/L-x of the audit):** H-1/L-3: see 6.

### 40. Keep every accepted result in full, log all attempts, never persist rejected content; independent of the audit log

* **Status:** Requires joint contract agreement
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the PROPOSED contract through the development contract server (tests and/or a real browser) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/domain/document/attempts.js`, `src/components/review/AttemptHistoryPanel.jsx`, `src/state/documentSession/reviewSession.js`
* **Test coverage:** `tests/documentLifecycle.test.js`, `tests/documentWorkflow.test.js`, `tests/contractServer.test.js`
* **Backend responsibility:** Own history and attempts (Q-B6, Q-B7)
* **AI responsibility:** Result content
* **Frontend part complete:** yes
* **Dependency / gap:** The server owns the candidate, the history and the attempt log (not agreed)
* **Remediation (final batch, historical findings H-1/M-1/M-2/L-x of the audit):** M-2: nothing the frontend does discards an original extraction or the accepted-result history; Q-I2 asks the Backend/AI where they live after an acceptance.

### 41. Local selection/preview/replace before processing; real upload only on Start; server validates; closing the browser after upload does not cancel

* **Status:** Implemented against proposed contracts, awaiting real integration
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the proposed contract with SCRIPTED responses only (no contract-server scenario) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/pages/UploadDocumentPage.jsx`, `src/services/httpWorkflowServices.js`, `src/services/reviewDocuments.js`
* **Test coverage:** `tests/documentWorkflow.test.js`, `tests/httpAdapters.test.js`, `tests/documentUi.test.js`
* **Backend responsibility:** Validate, store, register Pending, queue
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** —
* **Remediation (final batch, historical findings H-1/M-1/M-2/L-x of the audit):** H-1: the upload note no longer promises a service "connected in a later phase".

### 42. Only the Admin deletes (approved and unapproved) after explicit confirmation

* **Status:** Implemented against proposed contracts, awaiting real integration
* **Verification levels:** frontend behaviour: implemented · proposed contract: no server interaction to verify (frontend-only behaviour, tested without a server) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/components/documents/MoveToBinDialog.jsx`, `src/hooks/useDocumentDeletion.jsx`
* **Test coverage:** `tests/documentLifecycle.test.js`, `tests/systemAdmin.test.js`, `tests/documentUi.test.js`
* **Backend responsibility:** Enforce Admin-only
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** —

### 43. Soft delete into a recycle bin; Admin-only restore or permanent delete with extra confirmation

* **Status:** Implemented against proposed contracts, awaiting real integration
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the PROPOSED contract through the development contract server (tests and/or a real browser) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/pages/RecycleBinPage.jsx`, `src/domain/recycleBin/recycleBin.js`
* **Test coverage:** `tests/systemAdmin.test.js`, `tests/httpIntegration.test.js`
* **Backend responsibility:** Soft delete and purge
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** Soft-deleted documents are excluded from lists (tested against the contract server)

### 44. Admin sets the bin retention or disables automatic deletion

* **Status:** Blocked by Backend
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the proposed contract with SCRIPTED responses only (no contract-server scenario) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/domain/settings/settings.js`, `src/pages/RecycleBinPage.jsx`
* **Test coverage:** `tests/systemAdmin.test.js`, `tests/httpAdapters.test.js`
* **Backend responsibility:** Purge job; `purgeAt` (Q-E6)
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** The retention job is the Backend's

### 45. Deleting during processing: cancel or wait safely, keep original and completed results

* **Status:** Blocked by Backend
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the PROPOSED contract through the development contract server (tests and/or a real browser) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/components/documents/MoveToBinDialog.jsx`, `src/pages/RecycleBinPage.jsx`
* **Test coverage:** `tests/documentWorkflow.test.js`, `tests/systemAdmin.test.js`, `tests/contractServer.test.js`
* **Backend responsibility:** Cancel or wait (Q-B10)
* **AI responsibility:** Cancellation
* **Frontend part complete:** yes
* **Dependency / gap:** —

### 46. Export selected and approved pages only, original order, source numbers kept; full original separately

* **Status:** Blocked by Backend
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the PROPOSED contract through the development contract server (tests and/or a real browser) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/domain/document/exportScope.js`, `src/components/documents/ExportDialog.jsx`
* **Test coverage:** `tests/documentLifecycle.test.js`, `tests/documentUi.test.js`, `tests/contractServer.test.js`
* **Backend responsibility:** Generate files (Q-D1–D4)
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** Dataset shape is defined in the frontend; real DOCX/XLSX/PDF need the Backend

### 47. Document-level edit lock for one editor; server checks on save, reprocess, approve; lease for technical agreement

* **Status:** Blocked by Backend
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the PROPOSED contract through the development contract server (tests and/or a real browser) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/services/httpWorkflowServices.js`, `src/services/editLockCoordinator.js`, `src/components/review/LockBanner.jsx`, `src/state/documentSession/reviewSession.js`, `src/hooks/useReviewSession.js`
* **Test coverage:** `tests/documentLifecycle.test.js`, `tests/contractServer.test.js`, `tests/decision51.test.js`, `tests/autoEditLock.test.js`, `tests/httpAdapters.test.js`, `tests/mockStorePersistence.test.js`, `scripts/browser-checks/documents.check.mjs`, `scripts/browser-checks/auto-lock.check.mjs`, `scripts/browser-checks/manual-uat.check.mjs`, `scripts/browser-checks/manual-uat-http.check.mjs`
* **Backend responsibility:** Lock, lease, enforcement (Q-C1)
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** No lease value is built into the frontend (it renews at half the server's lease); real two-account UAT-07 still deferred
* **Batch 2 final UAT remediation, M2 (automatic lock):** opening an editable document for review acquires this same lock automatically (granted: editing; other holder: read-only with an Arabic notice; error: read-only with an explicit retry; never editable before success; stop on expiry or loss; single-flight and stale-answer protection; per-tab release coordinator; no reliance on unload events). Pessimistic locking, backend enforcement, lease renewal and expiry are unchanged. Manual-UAT fix: the user's presence (pointer, keyboard, scroll, focus) keeps the lease alive and takes a lock that ended by itself again (`noteActivity`, `src/pages/DocumentReviewPage.jsx`); the development mock now also keeps saved documents across a browser refresh (`src/dev/mockStorePersistence.js`). Proposed server behaviour: Q-J7 (extends Q-C1). Simulated by the contract server and the mocks only.
* **Remediation (final batch, historical findings H-1/M-1/M-2/L-x of the audit):** L-4: a lock taken by a failed re-check is released (only a lock this user was granted); L-5: the sign-in screen is keyboard-usable.

### 48. Admin sets a maximum number of selected pages, independent of file size, checked on both sides

* **Status:** Implemented against proposed contracts, awaiting real integration
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the PROPOSED contract through the development contract server (tests and/or a real browser) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/components/upload/PageSelectionPanel.jsx`, `src/hooks/useUploadLimits.js`, `src/domain/settings/settings.js`
* **Test coverage:** `tests/documentUi.test.js`, `tests/documentWorkflow.test.js`, `tests/contractServer.test.js`
* **Backend responsibility:** Server-side check (Q-E4)
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** Default value after performance tests (open)
* **Remediation (final batch, historical findings H-1/M-1/M-2/L-x of the audit):** H-1: see 36.

### 49. Show data without source marks; edit/add/delete/save/approve; keep original extraction and corrected result apart; track the source internally

* **Status:** Implemented against proposed contracts, awaiting real integration
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the PROPOSED contract through the development contract server (tests and/or a real browser) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/components/review/editor/DocumentEditor.jsx`, `src/domain/document/serialization.js`, `src/domain/document/schema.js`
* **Test coverage:** `tests/ui.test.js`, `tests/documentUi.test.js`, `tests/serialization.test.js`, `tests/contractServer.test.js`
* **Backend responsibility:** Store `originalExtraction` apart (Q-B4)
* **AI responsibility:** Provide the original extraction
* **Frontend part complete:** yes
* **Dependency / gap:** Reclassified by the final remediation (it was "Implemented and verified"): the UI shows no source marks (tested) and a save never carries `originalExtraction` (M-2), but WHERE the original lives, what it holds after a candidate is accepted (Q-I2) and the server's refusal of a write to it (Q-I1) are the Backend's and AI's and are not agreed
* **Remediation (final batch, historical findings H-1/M-1/M-2/L-x of the audit):** M-2: a save never carries `originalExtraction`.

### 50. Optional element coordinates; review works without them

* **Status:** Blocked by AI
* **Verification levels:** frontend behaviour: implemented · proposed contract: no server interaction to verify (frontend-only behaviour, tested without a server) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/domain/document/location.js`, `src/components/review/OriginalViewer.jsx`
* **Test coverage:** `tests/documentLifecycle.test.js`, `tests/documentUi.test.js`, `tests/aiHandoverExamples.test.js`, `scripts/browser-checks/documents.check.mjs`
* **Backend responsibility:** Carry coordinates
* **AI responsibility:** Produce them when available (Q-H2)
* **Frontend part complete:** yes
* **Dependency / gap:** Frontend verified with simulated coordinates; real model coordinates are the AI's

### 51. Expired or revoked authentication with unsaved work: hide, preserve in memory only, same user only, revalidate, never overwrite, no deadline

* **Status:** Implemented against proposed contracts, awaiting real integration
* **Verification levels:** frontend behaviour: implemented · proposed contract: verified against the PROPOSED contract through the development contract server (tests and/or a real browser) · real Backend/AI: **not verified** (none exists for the frontend team)
* **Frontend implementation:** `src/state/auth/authStore.js`, `src/state/auth/unsavedWork.js`, `src/state/documentSession/reviewSession.js`, `src/components/auth/ReauthGate.jsx`, `src/components/review/AccessRecoveryBanner.jsx`, `src/services/apiClient.js`
* **Test coverage:** `tests/decision51.test.js`, `tests/crossTabLogout.test.js`, `tests/documentServiceUi.test.js`, `scripts/browser-checks/cross-tab.check.mjs`, `scripts/browser-checks/http-mode.check.mjs`
* **Backend responsibility:** Stable `user.id`, revocation, lock idempotence (Q-A9)
* **AI responsibility:** —
* **Frontend part complete:** yes
* **Dependency / gap:** Reclassified by the final remediation (it was "Implemented and verified"): the frontend behaviour is verified in a real two-tab browser against the contract server, but it depends on a stable `user.id`, the token model and revocation (Q-A2, Q-A4, Q-A9), the logout scope (Q-A8, Q-I5), lock idempotence and `GET /status` (Q-A9) - all Backend, all proposed
* **Remediation (final batch, historical findings H-1/M-1/M-2/L-x of the audit):** L-1 (no revocation of another user's session), L-4 (lock released after a failed re-check), L-5 (focus moved into the sign-in screen and kept there); post-closure UAT fix: in Mock mode an expiry no longer wipes SAVED edits (they are still there when the same user signs in again; explicit sign-out and a logout in another tab still wipe; a different user is wiped before anything renders) - `state/auth/sessionData.js`, `tests/sessionData.test.js`, `scripts/browser-checks/decision51-mock.check.mjs`, see `docs/final-frontend-remediation.md` §13.

### 52. Multi-page document capture with the device camera; client-side image correction and PDF; the existing processing rules

* **Status:** Implemented and verified
* **Verification levels:** frontend behaviour: implemented · automated tests and a real Chrome with a **simulated** camera (`--use-fake-device-for-media-stream`) · physical camera: **laptop webcam accepted by the project owner** (capture, automatic boundary detection on the tested sample, three-page PDF, offline); **physical phones not verified**; not every manual editing operation was confirmed on a physical device · real Backend: not applicable (no new endpoint of its own) · **physical phone (user-confirmed manual checks, Infinix X692, 2026-12-02): camera operation, multi-page capture, PDF creation and upload passed (UAT-04 to UAT-07)**; the stored PDF of one phone upload was verified to hold 2 physical pages with decodable, non-blank images, and a human look at page 2 is part of the final retest (`docs/decision-53-capture-stations.md` §12–§13)
* **Frontend implementation:** `src/capture/` (camera controller, geometry, perspective correction, detection, enhancement, session, PDF), `src/components/capture/` (the dialog and its views), `src/styles/capture.css`. Since Decision 53 the dialog is offered only by the capture station (`src/station/StationWorkspace.jsx`), not by the desktop upload page. Description, HTTPS requirements and the manual checklist: `docs/decision-52-camera-capture.md`.
* **Test coverage:** `tests/cameraCapture.test.js`, `tests/cameraCaptureUi.test.js`, `scripts/browser-checks/camera-capture.check.mjs` (simulated camera, through the capture station, production build, strict CSP, Internet blocked); `tests/contractServerRemediation.test.js` (real PDF page validation of what the camera produces)
* **Backend responsibility:** none of its own: the PDF reaches the Backend through the capture station's submission (Decision 53). Deployment: HTTPS on the LAN with a trusted certificate (camera = secure context only), `Permissions-Policy: camera=(self)` when the header is set.
* **AI responsibility:** none new. Captured PDFs are image-only (no text layer), like scanned PDFs.
* **Batch 1 extension (no new decision number):** the dialog also CHECKS each saved page (policy, document validation, quality) when the station supplies `assist`; see the Batch 1 addendum below.
* **Frontend part complete:** yes (physical phones still to be accepted, `docs/decision-52-camera-capture.md` §9)
* **Dependency / gap:** boundary detection is best-effort (manual corners are the fallback); on a physical phone, automatic detection quality, every manual editing operation, difficult lighting, handwriting readability and "no gallery write" are not individually confirmed; the limits keep their meaning: the maximum file size (36) applies to the generated PDF, the maximum selected pages (48) only to the pages SELECTED for processing, never to the number of captured pages.

### 53. Institutional mobile capture stations: enrolled institution-owned phones authorized for the institution, any active employee signs in with a restricted capture session, direct submission into the existing FIFO processing

* **Status:** Blocked by Backend
* **Verification levels:** frontend behaviour: implemented (separate station entry, device enrollment, restricted session, account switching, submission with idempotency key, Admin device management; amended: devices are authorized at the organization level, any active employee may sign in on any approved device, the assignment to an employee is optional metadata) · proposed contract: verified against the PROPOSED contract through the development contract server (11 new operations; device credential and capture refresh as HttpOnly cookies; capture tokens refused by every desktop operation; ownership from the session; one record, FIFO queue) in Node tests and in a real browser · Mock: a labelled development simulation (not security) · real Backend: **not verified** (none exists) — **no part of the authorization is production-enforced today** · **physical phone: 12 of 14 manual checks passed (user-confirmed, not automated; Infinix X692 + Windows laptop, local HTTPS, contract server): enrollment, sign-in, any employee on the same device, ownership isolation both ways, Admin visibility, revocation; UAT-13 partly verified, UAT-14 pending (simulated worker added for the retest)**
* **Frontend implementation:** `src/station/` (separate application entry, started by `src/main.jsx` for `/capture-station`), `src/state/station/stationStore.js`, `src/state/station/stationDocument.js`, `src/services/captureStationService.js`, `src/services/httpCaptureStationService.js` (its own API client and in-memory token), `src/services/captureDeviceService.js`, `src/services/httpCaptureDeviceService.js`, `src/services/captureErrors.js`, `src/domain/captureDevice/captureDevice.js`, `src/pages/CaptureDevicesPage.jsx` (Admin), `src/dev/mockCaptureRegistry.js`, `src/dev/mockCaptureStationService.js`, `src/dev/mockCaptureDeviceService.js` (development simulation only). Architecture and security model: `docs/decision-53-capture-stations.md`; Backend contract: `docs/capture-station-backend-contract.md`.
* **Test coverage:** `tests/captureStation.test.js`, `tests/captureStationUi.test.js`, `tests/contractServices.test.js`, `scripts/browser-checks/camera-capture.check.mjs`, `scripts/browser-checks/capture-station.check.mjs`, `tests/contractServerRemediation.test.js`
* **Backend responsibility:** everything that makes it secure — the enrollment codes (random, single-use, short-lived, hashed, rate-limited), the HttpOnly device credential, the restricted capture session (scope `capture`, bound to the device and the employee who signed in, refused outside `/capture-station/*`), NO device-to-employee matching, secure sign-out and account switching, immediate revocation of device credentials and capture sessions, ownership derived from the authenticated employee (never the device or its assignment), the idempotency key, insertion into the existing FIFO queue, audit events naming both the employee and the device (Q-A10, Q-A11, Q-A12, Q-A13, Q-B13)
* **AI responsibility:** — (station documents enter the same queue as uploads)
* **Batch 1 extension (no new decision number):** the capture policy gates camera, capture and submission; three new proposed operations (`getCapturePolicy`, `validateCapturePage`, `assessCapturePageQuality`); see the Batch 1 addendum below.
* **Frontend part complete:** yes, against the proposed contract
* **Dependency / gap:** production enforcement does not exist until the Backend implements and agrees the contract; a browser cookie is **not** hardware-backed device identity; the final physical retest under the hardened proxy headers (`docs/decision-53-capture-stations.md` §13) is pending; rate limiting, durable storage, real workers and server-side enforcement are Backend obligations (`docs/capture-station-backend-contract.md` §6); Decision 54 (document reassignment) is out of scope.

## Manual UAT results (project owner, 2026-11-29)

Run by hand and recorded in `docs/final-frontend-remediation.md` §14. They add evidence at the **Mock** and **HTTP contract server** levels only; **no decision has been verified against a real Backend or AI**, and no status above changed because of them.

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

Decisions they touch: **51** (rows 1, 2, 3, 4, 5), **13** (rows 1, 7: saved edits survive, in Mock and, against the contract server, after a refresh), **16/18/19** are not exercised, **21** (row 8: Internet independence), authentication of the proposed token model (row 6, Q-A2). Rows 6–7 confirm the frontend against the PROPOSED contract; the real behaviour stays Backend-owned.

## Ambiguities documented, not decided

* **Admin-form entries and Decision 51.** Decision 51 is about **unsaved document edits**. Text typed into an Admin dialog (new employee, settings) is not preserved when authentication expires (the dialog is lost with its screen).
  Extending Decision 51 to forms would be a new product decision; it is not made here. A failed submit (network, validation, session ended) keeps the dialog open with the entered data.
* **Upload page and Decision 51.** A file chosen but not yet uploaded lives only in the page; it is not a document edit and is not preserved either.
* **"Immediate" session revocation (16)** needs a Backend mechanism (Q-A4); the frontend cannot make it immediate, only react to the next 401.
* **Empty page result (12, 38):** success with no elements or a failure (Q-H8, proposed: success).
* **Merged table cells (38):** the canonical table is rectangular (Q-H3).
* **Authentication lifetime (51):** deliberately none; actual lifetimes are the Backend's (Q-A2).
* **Server-owned page fields (49, 12, 13; Q-I1).** The frontend no longer sends `processing` or `originalExtraction` in a save. Whether the real Backend rejects or ignores them is its decision; the development contract server's refusal proves nothing about it.
* **Original extraction after an acceptance (40, 49; Q-I2).** First extraction or latest accepted result, and where the replaced one is kept: open, joint Backend/AI.
* **Logout scope (16, 51; Q-A8, Q-I5).** Every tab shares one refresh cookie; which session a logout revokes is the Backend's.
* **Sub-path hosting:** the application is served from the origin root; the router has no base path. Not a decision of the 51; recorded in the Backend handover.
* **Who may use a station (53, amended).** Devices are authorized for the institution: any ACTIVE EMPLOYEE account signs in on any approved device; the optional assignment never restricts it. The Admin account is refused at the station (403 `forbidden`) because the decision is about employees capturing their own documents; this is a proposal (Q-A11), not a decision.
* **A held station document (53, 51).** A captured, unsent document survives an expired capture session for the same employee (the Decision 51 idea) and is cleared after submission, cancellation, sign-out, a different employee's sign-in, or device revocation. It is never written to storage: a reload loses it (the station warns first).

## Batch 1 addendum — capture assistance (image preprocessing, document validation, quality assessment, offline capture policy)

Approved by the project owner as a development batch that **extends Decisions 52 and 53 without changing them and without a decision number of its own** (none is invented here). Details: `docs/batch-1-capture-assist.md`; the contract for the Backend and AI teammates: `docs/capture-assist-integration-contract.md` (**a frontend proposal that neither teammate has confirmed**: Q-A14, Q-A15, Q-A16, Q-H9).

| Requirement of the batch | Frontend (implemented, verified against SIMULATED server outcomes only) | Backend / AI / infrastructure (not started) |
|---|---|---|
| **A. Image preprocessing** (orientation/rotation, crop, brightness, contrast, enhancement, preview, reset, order) | Already provided by Decision 52 and kept: corners/perspective crop, quarter turns, straightening (with a skew estimate), auto-levels, brightness, contrast, live preview, "restore the original", reordering; the original frame is never modified (`src/capture/`, `tests/captureAssist.test.js` §7). No advanced AI preprocessing is faked: it would be a new contract | AI team: decides whether any model-based preprocessing is wanted (new operation) |
| **B. Document vs non-document** | `src/station/analyzePage.js`, `src/domain/captureAssist/captureAssist.js`, `src/components/capture/PageCheck.jsx`: confirmed document / confirmed non-document (the ONLY rejection) / uncertain (employee decides) / unavailable or failed (retry or recapture, never a rejection); no pixel heuristic classifies anything | AI: the classifier (Q-H9); Backend: `POST /capture-station/pages/validate` (Q-A15) |
| **C. Quality and readability** | acceptable / low quality (six issues, recapture recommended, keeping allowed) / difficult to read (valid document, never rejected, flagged, continues to the existing manual review and correction workflow, no new lifecycle state) / assessment failed (continue, retry or recapture) | AI: the assessment (Q-H9); Backend: `POST /capture-station/pages/assess-quality`; optional advisory `captureAssessment` (Q-A16) |
| **D. Offline capture policy** | `src/station/policyMonitor.js`: only a fresh explicit `permitted` allows capture; unknown, unreachable, Internet-available and revoked are blocked; checked before the camera, at capture, before each page check, every 20 s and before submission; a change mid-session releases the camera and blocks without losing pages; no `navigator.onLine`, no external request | **Backend decides** the policy (Q-A14) and enforces it on every capture operation; **network/device infrastructure** makes it true (isolated LAN, managed devices); the frontend cannot enforce it |

**Verification levels.** Automated: `tests/captureAssist.test.js`, `tests/captureAssistUi.test.js` (+ updated `tests/cameraCapture.test.js`, `tests/contractServices.test.js`, `tests/captureStationUi.test.js`); a real Chrome on the production build with SCRIPTED server outcomes: `scripts/browser-checks/capture-assist.check.mjs`, `scripts/browser-checks/camera-capture.check.mjs`. **Not verified:** any real AI classification, any real network policy, a physical phone (deferred by the project owner), the postponed HTTPS/IP connectivity problem. Nothing of this batch is production-ready.

**Approved follow-up decisions (project owner; no decision numbers).** (1) *Validation fallback*: after unavailable / timed-out / invalid validation the employee may explicitly confirm, after a clear Arabic warning, and keep the page; it is flagged `unchecked` and requiring human review, never represented as validated; a confirmed non-document stays blocked; the fallback never bypasses the capture policy, device authorization, authentication or permissions (`src/domain/captureAssist/captureAssist.js` `VALIDATION_UNCHECKED` / `PAGE_CHECK_ACTIONS`, `src/components/capture/PageCheck.jsx`, `CameraCaptureDialog.jsx`; tests in `tests/captureAssist.test.js`, `tests/captureAssistUi.test.js`, `scripts/browser-checks/capture-assist.check.mjs`). (2) *Audit*: `capturePolicyRefused` (category `authentication`) with employee, device, timestamp and reason, never image/text/credential data, respecting the audit switch and retention (`src/domain/audit/audit.js`, `src/dev/mockCaptureStationService.js`, `scripts/contract-server/server.mjs`; Backend: Q-A17). (3) *Scope*: the capture policy applies to institutional mobile capture stations only, never to desktop uploads (tested). (4) *Privacy wording*: approved. Contract and examples: `docs/capture-assist-integration-contract.md` §3.4, §7, §8. Still simulated; the Backend and AI teammates have confirmed nothing.

## Batch 2 addendum — branding, SQL export, guest demonstration mode, unified review editor

Approved by the project owner as one development batch that **extends the approved decisions without changing them and without a decision number of its own** (none is invented here). Everything below is verified only against the development mocks and the Contract Server; **the real Backend and AI do not exist yet**, so nothing here is reported as complete end to end.

| Modification | Frontend (implemented and tested) | Backend / AI / infrastructure (not started) |
|---|---|---|
| **1. Branding** (the two approved logos: favicon, PWA icons, sidebar, login, station) | `scripts/generate-brand-assets.ps1` (reproducible), `src/assets/brand/`, `public/icons/`, `public/manifest.webmanifest`, `src/components/layout/BrandLogo.jsx`; `tests/brandAssets.test.js`; the CSP check now needs `manifest-src 'self'` | The deployment's reverse proxy policy must allow the manifest the same way; its certificates and HTTPS are untouched |
| **2. SQL export** (decisions 8, 46 extended with a fifth format) | `src/domain/document/sqlExport.js`, `exportScope.js`, `ExportDialog`, `mockExportService`; `docs/sql-export.md`; `tests/sqlExport.test.js` | Q-J1: agree or replace the `aidp_export` schema; build the file server-side; run a sample against a real PostgreSQL |
| **3. Guest demonstration mode** | `src/domain/guest/guest.js`, `src/dev/mockGuestStore.js`, `scripts/contract-server/server.mjs` (allowlist, ownership, expiry, cleanup); `docs/guest-demonstration-mode.md`; `tests/guestMode.test.js` | Q-J2, Q-J3, Q-J5: guest principal, ownership authorization, cleanup of storage/queues, rate limits, audit, backups exclusion |
| **4. Unified review editor** (decision 4 replaced: Texts/Tables/Fields tabs become one editor, JSON stays; **final UAT remediation M1:** the cards became one continuous Word-like document surface) | `src/components/review/ResultTabs.jsx`, `editor/DocumentEditor.jsx`, `editor/DocumentToolbar.jsx`, `src/editor/schema.js`, `src/editor/convert.js`, `src/editor/commands.js`, `src/editor/plugins.js`, `src/domain/document/format.js`, `src/domain/document/blocks.js`, `src/domain/document/readingOrder.js`, `src/styles/editor.css`, `docs/unified-editor.md`; `tests/documentEditor.test.js`, `tests/unifiedEditor.test.js`; `scripts/browser-checks/document-editor.check.mjs` | Q-J4: the AI reading-order / list / relations contract (nothing real implements it); **Q-J6:** the PROPOSED optional `format` extension must be stored and returned unchanged (server-side PDF/DOCX/XLSX/SQL may honour it); the AI never produces it |
| **5. Automatic document edit lock** (decision 47 trigger; final UAT remediation M2) | `src/state/documentSession/reviewSession.js`, `src/services/editLockCoordinator.js`, `src/services/httpWorkflowServices.js`, `src/hooks/useReviewSession.js`, `src/components/review/LockBanner.jsx`, `docs/unified-editor.md` §9; `tests/autoEditLock.test.js`; `scripts/browser-checks/auto-lock.check.mjs` | Q-J7 (extends Q-C1): idempotent same-user acquisition, refusal of every write without the lock, lease length and release semantics |

**Not claimed.** No AI inference is claimed anywhere: the mock extraction is labelled as a simulation, the reading order is the model's own (declared or received), lists are presentation only, and no relationship or coordinate is invented. The editor's optional `format` (bold / italic / underline / alignment / size) is a **PROPOSED** extension (Q-J6): the AI never produces it, the Backend has not agreed to store it, and the SQL, PDF, DOCX and XLSX exports use the plain text. The automatic edit lock (row 5) is verified only against the development mocks and the contract server; the real lock enforcement is the Backend's (Q-J7, Q-C1).
