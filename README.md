# AIDP v0.1

Arabic Intelligent Document Processing graduation project.

React and Vite application written in JavaScript.

**Phase 1 (done):** application shell with sidebar navigation, header, an
initial dashboard (demo statistics only), and placeholder pages for every
section, in Arabic (RTL, default) and English (LTR). OCR, AI processing,
and backend services are future work. Authentication and roles are in place with a
development-only mock (see below).

## Development

Use Node.js 22.13+ (Node.js 24 LTS recommended) and npm. 22.13 is the minimum
required by PDF.js (`pdfjs-dist`).

```sh
npm install
npm run dev
npm run lint
npm run build
npm run preview
```

Open the local URL printed by Vite. Run `build` before using `preview` to check
the production build locally.

## Upload Document page

One document per upload (PDF, JPG, JPEG or PNG). The maximum size defaults to
10 MB and can be changed with `VITE_MAX_UPLOAD_SIZE_MB` (e.g. in `.env.local`);
10 MB is not a final system requirement.

For PDFs the page count is read locally with PDF.js (`pdfjs-dist`, pinned to an
exact version, **legacy build** so it also runs on older browsers). The library
and its worker are bundled by Vite and loaded lazily only when a PDF is
selected; nothing is fetched from a CDN, so it works offline. The user can
process all pages (default) or type page numbers and ranges (`1-3, 5, 8`;
Arabic digits are accepted). Password-protected PDFs are blocked for now.
Images are treated as single-page documents.

`createProcessingRequest()` in `src/services/documentProcessingService.js`
builds the frontend request: the complete, unchanged original file plus the
selected page numbers stored separately (`pageSelection.pages`). The service is
still **not connected** to any backend or AI, so nothing is sent or processed
and no result is ever fabricated. The later integration only needs to replace
the body of `submitDocumentForProcessing`.

## Document review (Task 2)

The **Correction Queue** (`/corrections`) lists the documents waiting for human
review (approved ones move to the **Archive**, `/archive`, read-only; an employee sees their
own documents and an administrator all of them: a simulation, not enforced by any server); opening one goes to its own page (`/corrections/review/:documentId`).
The page shows the original PDF page (zoom, pan, display-only rotation; one
page is rendered at a time, so large PDFs stay light) next to a structured
editor (headings, paragraphs, tables, key/value fields and unclassified
content) with a resizable split, page navigation over the *selected* pages
only, an explicit "تمت مراجعة الصفحة" action, undo/redo, search in the current
page, a read-only JSON preview, autosave, a mock re-extraction with a
comparison step, and an approval checklist.

Architecture (nothing competes with the Phase 1 model):

```text
src/domain/document/   canonical model, validation, operations, JSON, review
                       rules; approval.js, pageStatus.js, search.js,
                       pageNavigation.js, saveStatus.js
src/state/documentSession/
  documentReducer.js   Phase 1 reducer: the ONLY thing that changes the document
  reviewSession.js     framework-independent session: reducer + autosave +
                       mock processing + comparison + approval rules
src/services/          autosaveController, documentStore (temporary, in memory),
                       mockProcessingService, approvalService (not connected),
                       pdfDocumentService (one page at a time)
src/components/review/ the review UI;  src/pages/DocumentReviewPage.jsx
```

What is mock or temporary (and labelled as such in the UI):

- **Extraction results are validated** before they are applied or kept for
  comparison (a list of canonical elements with unique IDs that do not clash
  with the rest of the document); an invalid result marks the page failed (or
  leaves existing content untouched) instead of being applied.
- **No real AI and no backend.** Extraction results are made-up placeholder
  content marked "[تجريبي]"; pages 4, 8, ... fail their first mock attempt so
  the failure/retry flow can be tried.
- **Storage is this browser tab's memory** (`documentStore`): it is *not*
  durable and nothing is sent to a server. Since the manual-UAT fix the development
  simulation also keeps what was saved in the tab's `sessionStorage`
  (`src/dev/mockStorePersistence.js`), so **a browser refresh (F5) shows the saved text,
  tables, fields and formatting instead of the original content**; closing the tab or
  signing out wipes it, and an original file larger than about 1.5 MB is not kept (its
  results are). The real persistence is the Backend's. The
  autosave states ("تغييرات بانتظار الحفظ" / "جارٍ الحفظ" / "تم حفظ جميع
  التعديلات" / "فشل الحفظ") only reflect what that store acknowledged. Autosave
  stores only the pages that changed (`savePages`), never the whole document, so
  an edit stays cheap even in a 1,000-page document. A later phase replaces the
  store behind the same interface.
- **Approval is not connected** (`approvalService`): the checklist is real but
  nothing is ever approved, so no document can become approved from the UI.
  While an approval request is pending the document is frozen, and once a
  service acknowledges an approval it is written to the store (`setApprovalStatus`).
  Approved documents (a demo record) are read-only for everyone; only the admin
  may ask for a new editable version, which also needs the backend.
- Demo documents (`src/data/mock/reviewDemo.mock.js`) are created in the queue,
  with a generated real PDF (`demoPdf.js`). Development builds also show a small
  "demo tools" panel to simulate a failing storage or extraction.
- To try the admin-only action, sign in with the development mock Admin account
  (see "Authentication and roles" below). `VITE_DEMO_ROLE` no longer exists.
- Leaving the page is guarded with `useBlocker`, which needs a data router, so
  `main.jsx` uses `createBrowserRouter` + `RouterProvider` (all routes are still
  declared in `AppRoutes`).
- PDF.js runs fully offline: the character maps, the standard-font substitutes and the JavaScript JBIG2 / JPEG 2000 decoders ship under `public/pdfjs/` (copied from the installed
  `pdfjs-dist` by `npm run assets:pdfjs`; `npm run assets:pdfjs -- --check` verifies them) and are configured in `src/services/pdfjsAssets.js`. Licenses are kept next to them.
  Remaining limits: a PDF font that is neither embedded, standard nor available on the machine falls back to a substitute; JBIG2 decoding shares the JPEG 2000 loading path but has
  not been run with a real JBIG2 file; the unembedded fonts of other scripts need system fonts.

## Authentication and roles (Batch A)

- Exactly two roles: **Employee** and **Admin** (`orgAdmin` in the code). Everything
  except `/login` and `/logout` is behind `RequireAuth`; Admin-only pages are also behind
  `RequireRole` (`src/routes/AppRoutes.jsx`), and the sidebar lists only what the role may
  open (`src/routes/navigation.js`). **These checks only shape the interface**: the backend
  must enforce every permission.
- The authentication service is replaceable (`src/services/authService.js`). Since Batch E Wave 2 the production service is the
  **HTTP adapter** (`src/services/httpAuthService.js`) over the PROPOSED auth endpoints: login, refresh-cookie session restoration,
  logout. It has not been run against the real Backend (none exists yet). There is no bypass and no built-in credential. The
  identifier, the token model and the response schemas are still to be agreed (`docs/api/questions.md`).
- `npm run dev` uses a **development-only mock** (`src/dev/mockAuthService.js`, never part of
  production bundles). The login page offers buttons that fill in its accounts:
  `employee` / `employee-dev`, `admin` / `admin-dev`, and `disabled` / `disabled-dev` (a
  deactivated account). The mock keeps a session marker in `sessionStorage` so a reload keeps
  you signed in.
- Signing out goes through `/logout`, so the review page's unsaved-work guard runs first.
  When the user signs out the in-memory documents are wiped, so nobody sees the previous
  user's documents.
- `src/services/apiClient.js` is the shared HTTP client; every service in `http` mode uses it.
- `/admin/employees` is the Admin-only **employee management** (Batch B): list, search, status
  filter, create with an initial password, edit, set a new password, deactivate/reactivate. Accounts are
  never deleted and passwords are never shown. It talks to a replaceable service
  (`src/services/employeeService.js`, "not connected" in production); in development a mock plays the
  server and shares its account store with the mock sign-in, so what the Admin does decides who
  can sign in. The dashboard is role-based: an employee sees their own documents, the Admin the
  whole institution plus the employee accounts; mock/temporary figures are labelled as demo data.
  Details and open questions: `docs/batch-b-employee-management.md`.
- The login page's development helper has a "reset mock accounts" button, because the mock keeps
  account changes (new employees, changed passwords) in the tab's sessionStorage.

## System administration (Batch C)

Recycle bin, backup and restore, audit log, storage monitoring, notifications and system settings
(Admin pages under `/admin/...`, notifications and preferences for every role). Everything runs on
**development mocks** behind replaceable services (`src/services/*Service.js`, mocks in `src/dev/`);
each page says so, and **no real backup, encryption, restoration, storage measurement or server-side
security exists**. Production builds use "not connected" services. All defaults and allowed ranges
are provisional and live in `src/domain/settings/settings.js`. See
`docs/batch-c-system-administration.md`. Arabic and English are complete for every screen; a test
(`tests/i18nCoverage.test.js`) keeps the two dictionaries identical and every used key defined.

Browser checks that start their own servers (real Chrome/Edge): `npm run check:browser:self-contained` runs
`http-mode.check.mjs` (the whole application in HTTP mode against the development contract server) and `offline.check.mjs` (the
production build with the Internet cut off), `pdf-offline.check.mjs` (real PDFs — Arabic with embedded fonts, standard fonts, a predefined CMap, a JPEG 2000 image — rendered from the
production build with the Internet blocked, plus a negative control) and `cross-tab.check.mjs` (two real tabs: logout propagation, Decision 51, session isolation) and `csp.check.mjs` (the production build under a strict Content-Security-Policy, with a negative control); run `npm run build` first.
Browser checks that use the dev server (real Chrome/Edge, no extra dependency; they include `decision51-mock.check.mjs`, Decision 51 and cross-tab logout in Mock mode): start `npm run dev -- --port 5199`
in one terminal and run `npm run check:browser` in another. They cover the layout (sticky
viewer, split pane around 1024px, RTL/LTR), image rotation, the review interactions and the
navigation guard, sign-in/roles (`auth.check.mjs`) employee management (`employees.check.mjs`) and system administration (`admin.check.mjs`); `auth-production.check.mjs` runs against
`vite preview` and proves the mock sign-in is absent from a production build (see its header). See
`scripts/browser-checks/`. Findings, fixes and the remaining gaps of the
Phase 2 stabilization are in `docs/task-2-phase-2-review.md`.

Backend and AI integration: start from [docs/backend-integration-handover.md](docs/backend-integration-handover.md) and [docs/ai-integration-handover.md](docs/ai-integration-handover.md);
requirement coverage of the 51 decisions is in [docs/requirements-traceability.md](docs/requirements-traceability.md); the consolidated report of the integration-readiness batch
(results, UAT) is [docs/batch-e-integration-readiness.md](docs/batch-e-integration-readiness.md).

Tests: `npm test` runs the Node test runner over `tests/` (domain, session,
autosave and the UI render tests, which load the real `.jsx` components through
Vite's SSR loader; no extra dependency).

## Backend integration foundation (Batch E, Wave 1)

* **Service mode** (`src/services/serviceMode.js`, `.env.example`): `VITE_API_MODE=mock|http`. `npm run dev` defaults to `mock` (the
  in-browser simulations in `src/dev/`), a production build defaults to `http` and **refuses** `mock`; an unknown value stops the
  application with a message (`src/main.jsx`). `http` never falls back to a simulation (every service has an HTTP adapter; the `NOT_CONNECTED_*` placeholders exist only for a screen or
  test that is given no service). `VITE_API_BASE_URL` sets the API address (default `/api/v1`).
* **Asynchronous document service** (`src/services/documentService.js`): the one way screens, hooks and review sessions read and write
  documents. Adapters: the development simulation (`src/dev/mockDocumentService.js`) and the HTTP adapter
  (`src/services/httpDocumentService.js`, revision-based write protection, polling change feed ready for SSE).
* **API client** (`src/services/apiClient.js`): bearer token held **in memory only**, per-request timeouts, FormData and binary
  responses, one silent refresh then one session-end hook; errors are mapped to the domain errors in `src/services/apiErrors.js`.
  **Decision 51** (expired authentication with unsaved work): authentication is expired at once, the document is hidden behind an Arabic re-authentication screen
  (`components/auth/ReauthGate.jsx`), the edits stay in the review session's memory only, only the same user (stable id) can recover them, and account, role, document access,
  revision and edit lock are revalidated before editing or saving resumes (`state/auth/authStore.js`, `unsavedWork.js`, `reviewSession.js`). There is no lifetime and no discard timer.
  **Cross-tab logout** is a same-origin BroadcastChannel signal (`state/auth/authChannel.js`); it does not replace server revocation and does not reach other browsers.
* **Contract draft** (`docs/api/`): `openapi.draft.yaml` (53 operations, PROPOSED, not agreed), `error-codes.md`, `questions.md`.
  The development-only **contract server** (`npm run contract-server`, `scripts/contract-server/`) implements it with fixtures. It is not
  the backend. Details: `docs/batch-e-wave-1.md`.

## Structure

```text
public/                Static files served directly
src/
  assets/              Imported images and other assets
  components/
    common/            Icon, Alert, StatCard, DemoBadge, PlaceholderPage
    layout/            AppLayout, Sidebar, Header, BrandLogo,
                       LanguageSwitcher, UserBadge
    upload/            DocumentDropZone, DocumentPreview, FileInfoPanel,
                       PageSelectionPanel, PdfViewer, ImageViewer
  constants/           User roles (not enforced yet)
  contexts/            Language context and provider
  data/mock/           DEMO DATA ONLY (dashboard stats, demo user)
  hooks/               useLanguage, useTranslation, usePdfPageCount, ...
  i18n/                Arabic/English interface text and translate()
  pages/               Dashboard and placeholder pages
  routes/              Paths, sidebar navigation config, AppRoutes
  services/            documentProcessingService (not connected),
                       pdfMetadataService (local PDF.js page count)
  utils/               documentFile (validation), pageSelection (ranges)
  styles/              global (tokens), layout, components, pages
  App.jsx              Renders the routes
  main.jsx             React entry point: LanguageProvider + BrowserRouter
index.html             Metadata and default language/direction
vite.config.js         Vite React configuration
.oxlintrc.json         JavaScript/React lint configuration
```

## Arabic and English

Arabic is the default (`lang="ar"`, `dir="rtl"`). `LanguageProvider` updates
the document language and direction when language state changes. Future
components inside the provider can use:

```jsx
import { useLanguage } from './hooks/useLanguage.js'

const { language, direction, setLanguage } = useLanguage()
// Call from an event handler:
setLanguage('en') // English, LTR
setLanguage('ar') // Arabic, RTL
```

Only `ar` and `en` are accepted. Language state is stored in memory; reloading
defaults to Arabic. The AR / EN switch is in the header. Interface text lives in
`src/i18n/translations.js`; read it in components with:

```jsx
import { useTranslation } from './hooks/useTranslation.js'

const { t } = useTranslation()
t('nav.dashboard')
```

`useTranslation` reads the existing language context and adds no state of its own.
Use logical CSS properties such as `margin-inline-start`, `padding-inline`, and
`text-align: start` so layouts follow the selected direction.

Dependencies are locked in `package-lock.json`. During initialization npm's
cache was kept inside the project in the gitignored `.npm-cache/` folder.

## Batch E, Wave 2 — HTTP adapters, offline frontend, cache isolation

All 14 services now have an HTTP adapter (`src/services/http*.js`); `VITE_API_MODE=http` never falls back to a simulation. The server-side
archive query, the bundled Cairo font (SIL OFL 1.1, `src/assets/fonts/`, `public/licenses/`), the Vite cache isolation (`vite.cache.js`)
and the status of every deferred finding are in **`docs/batch-e-wave-2.md`**. Nothing was run against the real Backend or the real AI. A later UAT finding (saved edits lost when a Mock session expired and the same user signed in again) is analysed and fixed in §13 of that report. The project owner's final manual UAT (eight scenarios: five in Mock mode, two against the HTTP **contract server**, one offline) all passed and are recorded in §14; the contract server is a test tool, **not** the Backend, and the real Backend and the real AI model are **not integrated or tested**. Hand-over documents: `docs/backend-integration-handover.md` and `docs/ai-integration-handover.md`.
Run the tests from **PowerShell** (`npm test`): Git Bash's lower-case drive letter loads React twice in the SSR tests.

## Final frontend remediation

The twelve findings of the independent closure audit (H-1, M-1 to M-3, L-1 to L-8) are corrected and recorded in **`docs/final-frontend-remediation.md`**: a real service never describes its operations as simulations, a lost connection is never a failed processing attempt, a page save carries only the user's editable content, and every decision of the traceability matrix states separately what is implemented, what was verified against the proposed contract, and what was verified against a real Backend/AI (nothing yet). Nothing was run against the real Backend or the real AI. A later UAT finding (saved edits lost when a Mock session expired and the same user signed in again) is analysed and fixed in §13 of that report.

## Decision 52 — multi-page document capture with the camera (offered by the capture station since Decision 53)

The institutional capture station (below) has a «التقاط مستند» action; the desktop Upload Document page no longer has a camera action (file upload and drag-and-drop are unchanged). It captures several pages with the device camera, corrects them on the device (best-effort automatic
edges with manual corners, perspective, rotation, straightening, lighting), lets the user reorder, retake, edit and delete pages, and builds ONE PDF in the browser (`pdf-lib`, bundled, no CDN).
The PDF becomes the station's document; nothing is sent before «إرسال للمعالجة». The camera needs a secure context: HTTPS with a trusted certificate on the LAN,
or `localhost`. Details, deployment requirements and the manual acceptance checklist: **`docs/decision-52-camera-capture.md`**. Browser check (production build, Chrome's **simulated**
camera): `node scripts/browser-checks/camera-capture.check.mjs` after `npm run build` (also part of `npm run check:browser:self-contained`). No physical camera was tested automatically.

## Decision 53 — institutional mobile capture stations

Institution-owned phones open **/capture-station**, a separate, restricted Arabic RTL web application (it does not load the desktop application and has no desktop screen). The Admin registers a device in «الأجهزة المؤسسية» (/admin/devices) and reads out a temporary, single-use enrollment code; the phone enrolls with it; **any active employee** then signs in with their own account (the optional assignment of a phone to an employee never restricts sign-in), captures and corrects pages (the Decision 52 components), previews the PDF (drawn by the bundled PDF.js on a canvas, so the production CSP object-src 'none' is unchanged), chooses the pages to process with the upload page's rules, and submits explicitly. The server derives the owner from the signed-in employee and queues the document in the existing FIFO queue; sign-out switches employee and clears the temporary document. **Authorization is Mock-only today**: the real enforcement is a Backend task (docs/capture-station-backend-contract.md); the development contract server and the simulation in src/dev/ are not security. Architecture, security model, HTTPS/LAN testing on an Android phone and the manual checklist: **docs/decision-53-capture-stations.md**. Browser check: 
ode scripts/browser-checks/capture-station.check.mjs after 
pm run build (part of 
pm run check:browser:self-contained). Decision 54 (reassigning documents) is not implemented. For manual and browser testing, `npm run contract-server:auto` (or `npm run contract-server -- --auto-process`) turns on a **simulated** FIFO worker (Pending → Processing → Ready for Review with fixture sample text, not an AI result); the contract server also reads every uploaded PDF (real page count, malformed files refused) and sets `Secure` cookies behind a trusted HTTPS proxy. Manual UAT record and the final phone retest: `docs/decision-53-capture-stations.md` §12–§13.

## Batch 1 — capture assistance (page checks and the offline capture policy)

Extends the capture station without changing Decisions 52 and 53. After a page is corrected (the existing preprocessing: corners, rotation, straightening, brightness, contrast, auto-levels, preview, restore the original, page order) it is **checked**: the capture policy must allow capture, the local AI service must not find the image to be a non-document, and its quality and readability are assessed. A confirmed non-document is rejected; an uncertain result or a failure is **never** a rejection (the employee decides, retries or recaptures); a valid document that is hard to read continues to the existing manual review and correction workflow (no new state). Capture, page checks and submission need a fresh, explicit `permitted` policy from the server; the browser cannot tell LAN from Internet, so this is **not** enforced by the frontend. Everything server-side is **simulated** by scripted outcomes (`/__contract/capture-assist`, or `aidp.dev.mockCaptureAssist` in the development mock; every answer says `evaluatedBy: simulation`). Contract for the teammates: `docs/capture-assist-integration-contract.md`; summary and limits: `docs/batch-1-capture-assist.md`; browser check: `node scripts/browser-checks/capture-assist.check.mjs` after `npm run build`.

**Approved follow-up (no decision numbers).** If page validation is unavailable the employee may keep the page *unchecked* after an explicit Arabic warning (flagged for human review, never shown as validated; a confirmed non-document stays blocked; the capture policy is never bypassed). Capture-policy refusals are audited (`capturePolicyRefused`: employee, device, time, reason; no image or document data). The policy applies to institutional mobile capture stations only, not to desktop uploads. Details: `docs/batch-1-capture-assist.md` §7.

## Batch 2 — branding, SQL export, guest demonstration mode, unified review editor

All four are **development-verified only** (mocks and the Contract Server); the real Backend and AI do not exist yet.

- **Branding.** The two approved logos replace the application's identity: favicon, PWA icons and manifest (`public/`), the collapsed sidebar and the capture station use the square icon, the login and the expanded sidebar the horizontal logo (`src/components/layout/BrandLogo.jsx`). `scripts/generate-brand-assets.ps1` regenerates the bundled assets from the source folder; no external asset is loaded at run time. The strict CSP check needs `manifest-src 'self'`.
- **SQL export** (PROPOSED schema `aidp_export`): a fifth format for approved documents; see [docs/sql-export.md](docs/sql-export.md).
- **Guest demonstration mode** (PROPOSED): «تجربة النظام كضيف», isolated and temporary, off by default in production, configured by the Admin; see [docs/guest-demonstration-mode.md](docs/guest-demonstration-mode.md).
- **Unified review editor:** the Texts / Tables / Fields tabs are replaced by one editor («المحرر الموحد») plus the JSON tab; see [docs/unified-editor.md](docs/unified-editor.md). *Final UAT remediation (M1):* the editor is one continuous, Word-like document surface (ProseMirror, bundled locally, Arabic RTL, one sticky toolbar: bold / italic / underline, heading levels, font size, alignment, paragraph / table / field insertion, table rows and columns, undo / redo, clipboard). The canonical structured data stays the source of truth; formatting is an optional, PROPOSED `format` extension (Q-J6). Tests: `tests/documentEditor.test.js`, `scripts/browser-checks/document-editor.check.mjs`.
- **Automatic edit lock (M2):** opening an editable document for review acquires the existing document lock automatically (read-only with a notice or an explicit retry when it cannot); race-safe, stops editing on expiry or loss, never releases another user's lock. Tests: `tests/autoEditLock.test.js`, `scripts/browser-checks/auto-lock.check.mjs`.

Open questions for the Backend and AI teams: Q-J1–Q-J7 in [docs/api/questions.md](docs/api/questions.md).
