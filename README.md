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
  durable, nothing is sent to a server, and everything is lost on reload. The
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
