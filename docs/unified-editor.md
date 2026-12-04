# The unified review editor (Batch 2, modification 4; continuous document surface and automatic edit lock: Batch 2 final UAT remediation, M1 + M2)

The review page keeps its split view (the original on the right, the results on the left, a resizable divider, page navigation, zoom and
rotation). The three result tabs **Texts / Tables / Fields** were replaced by one **«المحرر الموحد»** (unified editor); the **JSON** stays a
separate, read-only tab.

> **History.** Modification 4 first showed the page as a list of *cards* (one card per block, a header and a text box per paragraph). The
> owner's UAT rejected that look. **M1** replaced it with one continuous, Word-like document surface (§2); **M2** made the document
> edit lock automatic (§9). The data model, the session actions, validation, autosave, review state, approval, versions and every export are the
> same as before; only the editing surface and the (optional, PROPOSED) formatting data are new.

## 1. What the editor shows

One page as **one document in reading order**: headings, paragraphs, list-like paragraphs, tables, key–value fields, and any content the
model could not classify (it stays on the page and in the JSON; nothing is hidden or dropped).

- **Not HTML.** The page stays the canonical structured document (`elements` of type `heading`, `paragraph`, `table`, `field`, `unclassified`,
  `src/domain/document/schema.js`). The editor is a *view with edit operations*; no HTML and no rich-text document is stored or sent.
- **Lists are presentation only.** The canonical model has no list type and none was invented. A paragraph that starts with a list marker
  (`-`, `•`, `1.`, `١)`, `أ-` …) is *shown* as a list item while it stays a plain paragraph in the data (`src/domain/document/blocks.js`).
- **Relationships.** Only the relationships the canonical model has are shown: a field's key with its value, a table's rows/columns/cells,
  and the order of the blocks. No coordinates and no relationships are invented.
- **No provenance.** Whether a block came from the AI or was typed is kept internally and never displayed (decision 49).

## 2. The continuous document surface (M1)

One white page-like surface, Arabic RTL, in which the content is edited **in place**: no cards, no per-element header, no separate text box
per paragraph. Text, tables and key–value fields sit in reading order; a table is embedded in the flow; a field is an inline
`key : value` line (the two parts stay separately editable and keep their meaning). Controls that belong to the selected block (move up/down,
"show on the page" when the model gave coordinates, delete; for a table the row/column commands) appear **only while that block is
selected**, in the toolbar's contextual group.

### The one sticky toolbar

Only functional controls, in one sticky bar (RTL first, then LTR): *undo / redo*; *cut / copy / paste*; *heading level* (paragraph, 1–3);
*font size*; *bold / italic / underline*; *alignment* (start, centre, end, justify — logical, so "start" is the right edge in Arabic);
*insert paragraph / table / field*; and, contextually, *table row/column insert and delete*. A button that cannot act on the current selection
is disabled, never hidden, and nothing moves under the pointer. Cut/copy/paste use the browser's clipboard permission (§11).

### Architecture and dependency decision

| Decision | Choice and why |
|---|---|
| Editor engine | **ProseMirror**, bundled locally (no CDN; the offline-production check proves no external request). It is a mature, MIT-licensed editor core with a strict schema, which is what "canonical data stays the source of truth, no arbitrary HTML" needs; a `contenteditable` + HTML editor (TipTap/Quill/Slate-as-HTML) would have to be constrained back to the canonical vocabulary. |
| Packages (exact-pinned) | `prosemirror-model 1.25.13`, `-state 1.4.4`, `-view 1.44.0`, `-transform 1.12.7`, `-commands 1.7.2`, `-keymap 1.2.3`, `-tables 1.8.5`, `-gapcursor 1.4.1`. Eight small MIT libraries; no UI layer from the vendor, the toolbar is our own. |
| Schema (`src/editor/schema.js`) | Only the canonical vocabulary: `heading(level)`, `paragraph`, `unclassified`, `field(field_key, field_value)`, `table > table_row > table_cell`; marks `bold`, `italic`, `underline`; `hard_break`. Anything else a paste carries is dropped. |
| Working copy | The ProseMirror document is a *working copy* of the page's `elements`. `convert.js` maps elements ⇄ doc; **the canonical elements remain the source of truth** and the session store is the only place edits live. ProseMirror's own history is unused: the session's per-page history is the single undo/redo. |
| Writing back | `reconcileElements(previous, doc)` (`src/editor/convert.js`) matches blocks to the previous elements by their stable id and keeps `id`, `order` semantics, `source`, `location`, `metadata` and `raw` untouched; the same array is returned when nothing changed; new blocks get new ids. It emits one session action, `pageContentEdited` (undoable, validated; it refuses to alter source/location/metadata/raw). |
| Commit model | Typing is debounced (400 ms); toolbar actions commit immediately as their own undo step; blur and unmount flush; a refusal (e.g. the lock is not held) keeps the text *unsaved* and visible, never lost. |
| Old card editor | `StructuredEditor`, `ElementCard`, `ElementBody`, `TableEditor`, `InsertPoint`, `BlockToolbar`, `DraftField` and their CSS were **removed** (no references remained). `EditorToolbar` and `useDraftText` are not rendered any more but are still covered by unit tests, so they stay for now. |

### Paste and typing safety

Pasted HTML is sanitised **before** ProseMirror parses it (`transformPastedHtml`, `src/editor/plugins.js`): it is read in an inert `DOMParser`
document (nothing runs, nothing loads), scripts/styles/inline `style=` attributes/event handlers/links/images are removed, and only the
schema's vocabulary survives. This also keeps the strict CSP (`style-src 'self'`) intact: alignment and size are not inline styles but
`data-` attributes with generated CSS rules, and placeholders use CSS custom properties. Formatting **never changes the extracted text**: a mark is a
range over the unchanged string.

## 3. What every operation is

| Operation | How |
|---|---|
| Edit text, heading (and its level), field key/value, table cell | in place |
| Insert a block | the toolbar buttons insert **after the block holding the caret, or at the end of the page** |
| Delete / move a block | contextual toolbar group of the selected block |
| Table | insert table; insert/delete rows and columns of the selected cell |
| Undo / redo | the toolbar and Ctrl+Z / Ctrl+Y (session history, per page) |
| Search | highlights matches on the current page |

Every change reaches the session as an existing action or `pageContentEdited`, so the reducer's validation, undo history, autosave, manual save,
the review state (editing a reviewed page invalidates its review), the edit lock, approval, version history and every export behave exactly as before.

## 4. Nothing is lost

- Switching to the **JSON tab** and back, **changing page**, navigating away (the navigation guard), or reloading: every edit is already in the
  session store (or flushed to it on blur/unmount); the editor is rebuilt from the elements, so formatting survives **editor reconstruction**.
- **Previously stored documents** (no `format` anywhere) open unchanged and are saved unchanged until the user formats something.
- Reprocessing keeps its failure recovery and its explicit consent to replace edited content.

## 5. Reading order and the PROPOSED AI contract

Today the canonical order of a page is the array order (`element.order === index`). When an extraction result arrives
(`checkExtractionResult`), `resolveReadingOrder` (`src/domain/document/readingOrder.js`) decides it deterministically: a complete, distinct integer
`order` is honoured; anything else keeps the received order. Coordinates are **not** used to guess an order. (Open question Q-J4.)

**Proposed contract for the AI (not agreed, nothing real implements it).** The extraction result lists the blocks of a page in reading order and
may state it with `order`. Possible future additions — `list` blocks, `relations` (only those the model really detected), `location` only when
it really knows — are open questions; the frontend does not claim any of them exists. **The AI never produces `format` (§8).**

## 6. Where it lives

`src/components/review/ResultTabs.jsx`, `resultTabs.js`, `editor/DocumentEditor.jsx`, `editor/DocumentToolbar.jsx`,
`src/editor/schema.js`, `src/editor/convert.js`, `src/editor/commands.js`, `src/editor/plugins.js`, `src/domain/document/format.js`, `blocks.js`, `readingOrder.js`, `extractionResult.js`, styles in
`src/styles/editor.css`, texts under `review.doc.*`, `review.tabs.*`. Tests: `tests/documentEditor.test.js` (35), `tests/unifiedEditor.test.js`,
`tests/documentUi.test.js`, `tests/i18nCoverage.test.js`; browser checks `document-editor` (47 checks), `documents`, `review`, `uat`.

## 7. Verification status

Verified: unit tests, Vite SSR render tests, and a real Chrome/Edge through the development mock and the contract server. **Not verified:** a real
Backend, real AI, a real phone/tablet keyboard (IME) on the editor, Word-document fidelity of the exports (§8).

## 8. PROPOSED optional `format` extension (not agreed with the Backend)

Formatting that the editor writes and reads back. **Optional, backward compatible, never stored when empty**, always *beside* the text.
Full schema: `docs/api/openapi.draft.yaml` (`TextFormat`, `TextMark`), validation: `src/domain/document/format.js`, question **Q-J6**.

```json
{ "id": "…", "type": "paragraph",
  "content": { "text": "نص الفقرة",
               "format": { "align": "center", "size": 18,
                           "marks": [ { "type": "bold", "start": 0, "end": 3 } ] } } }
```

| Where | Shape |
|---|---|
| heading, paragraph, unclassified | `content.format = { align?, size?, marks? }` over `content.text` |
| field | `content.format = { align?, size?, keyMarks?, valueMarks? }` over `content.key` / `content.value` |
| table cell | `cell.format = { align?, marks? }` over `cell.text` |

`align` ∈ `start | center | end | justify` (logical); `size` an integer 6..96 (points); `marks` `[{type: bold|italic|underline, start, end}]`
with UTF-16 offsets, `0 ≤ start < end ≤ length`, normalised (sorted, merged).

- **Persistence strategy.** `format` rides in the same page save (`PATCH …/pages`) as the text, so it persists with save, autosave, reload,
  page navigation, editor reconstruction, version history (a version is a snapshot of the pages) and the JSON tab. Invalid or out-of-range data is refused
  by validation; a document without `format` is byte-identical to before.
- **Backend.** A backend that does not know the field must **store and return it unchanged** (e.g. JSONB) — that alone is enough. If it strips
  unknown fields, the text survives and the formatting is lost (the frontend then shows plain text; nothing breaks). Exports: the JSON
  export and the JSON tab include `format` (they serialise the whole content); the SQL export (`sqlExport.js`) writes the plain text only and is unchanged; PDF/DOCX/XLSX *may* honour marks/align/size once agreed, until then they use the plain text. A Backend that builds the SQL file may keep `format` in a JSONB column (Q-J6).
- **AI.** Never produces `format`; it only returns text, types, optional location and order. The editor does not infer formatting from the AI result.
- **Status:** PROPOSED. Simulated by the in-memory mock store and the contract server (which stores it and returns it).

## 9. Automatic document edit lock (M2)

Opening an editable document for review now **acquires the existing document-level edit lock automatically** (decision 47). The lock, its pessimistic
semantics, the backend enforcement, the lease and its renewal are unchanged; only the *trigger* is new. Code: `src/state/documentSession/reviewSession.js`,
`src/services/editLockCoordinator.js`, `src/hooks/useReviewSession.js`, `src/components/review/LockBanner.jsx`; tests `tests/autoEditLock.test.js` (23);
browser check `scripts/browser-checks/auto-lock.check.mjs` (34, two real browsers: employee and admin).

| Situation | Behaviour |
|---|---|
| Granted | editing enabled; the lease is renewed at half the server's lease |
| Held by someone else | read-only, Arabic notice naming the holder; no retry loop |
| Network / server error | read-only with an explicit **retry**; never editable before success |
| Lease expired / ownership lost | editing stops **immediately** (the editor becomes read-only, pending typing is kept as unsaved, saved changes are preserved); the user can re-acquire on intent |
| Approved document | stays protected; an admin must create a new version first (unchanged) |
| Guest | isolated exactly as before |
| Leaving | the existing safe save-and-release lifecycle; **no sole reliance on `unload` events** (the server lease is the safety net) |

**Race protection.** `acquireLock` is single-flight; stale async answers (after navigation or a newer attempt) are ignored by an attempt counter;
`mayEdit()` is the only gate for edits; a per-tab `editLockCoordinator` serialises acquire/release per document, and a release is performed only by the
session that last acquired (so a React StrictMode double mount, or fast repeated navigation, cannot release a lock another mount just took, and
at most two acquire calls happen in development). A release never targets a lock held by another user. The HTTP lock service additionally drops a lock poll that
overlapped an acquire/renew/release (per-document change counter), a real race found by the browser check.

**Multi-tab.** The lock belongs to the **user**, as in the existing ownership semantics: a second tab of the same user is granted the same lock;
closing one tab releases it for both; the other tab recovers when the user acts in it (on-intent re-acquire) or presses "start editing". Two tabs saving
concurrently are protected by the server's revision check (a conflict, not a silent overwrite).

**Presence (manual-UAT fix).** Real use showed the first version was not enough: the lease only advanced when the user *typed*, so a person who opened a
document and read the original beside it for a lease length (90 s in the development mock) found «Start editing» instead of an editor.
`session.noteActivity()` (called by the review page on pointer, keyboard, wheel, scroll, touch, focus and visibility events, at most once a second)
now (a) **renews** a held lock once half of the lease has passed, so reading counts as working, and (b) when the lease has *ended* (idle) or the
other editor left, **takes the lock again by itself** (single-flight, at least 3 s between automatic attempts). A lock another user holds, a
failure (explicit retry) and an unauthorized user are never retried by activity; nothing is typed before the grant; a truly idle user still loses the
lease (decision 47: idle release) and the server stays the authority. Tests: `tests/autoEditLock.test.js`, `scripts/browser-checks/manual-uat.check.mjs`,
`scripts/browser-checks/manual-uat-http.check.mjs`.

**Manual retry** exists only where automatic acquisition cannot proceed (error, lost-with-no-activity, available-after-release).

## 10. Questions

Q-J4 (reading order, lists, relations), **Q-J6** (the optional `format` extension), **Q-J7** (automatic acquisition: lease sizes, `423` answers for write
calls, behaviour of two tabs of one user) — `docs/api/questions.md` §J. All PROPOSED; nothing here is decided.

## 11. Known limitations

- Tables with more than 40 columns get no minimum-width scroll rule (they still render and edit).
- The cut/copy/paste toolbar buttons need the browser's clipboard permission; keyboard shortcuts always work.
- Toolbar actions are their own undo steps; debounced typing is merged into one step per pause.
- The lease timer uses the client clock against the server's `expiresAt`; the server remains the authority.
- **Development mock only:** the simulated server keeps the saved documents in the tab's `sessionStorage` so that a browser refresh shows what was saved
  (`src/dev/mockStorePersistence.js`; found by manual UAT: the first mock lost everything on F5 and showed the original content again). It is not
  durable (closing the tab or signing out wipes it; a file larger than about 1.5 MB is not kept; a document being processed at the reload shows as
  interrupted). In HTTP mode the save goes to the server's `PATCH …/pages` and was verified to survive a refresh against the contract server only.
- PDF, DOCX, XLSX and SQL exports ignore `format` (plain text) until the Backend agrees; only JSON carries it (§8). DOCX/XLSX/PDF are built by the Backend only (the frontend has no generator); the mapping it should honour is in `backend-integration-handover.md` §17.
- Not verified on a physical phone/tablet or with an IME.
