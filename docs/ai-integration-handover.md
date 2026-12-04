# AIDP — AI integration handover (authoritative)

Written for: **the AI developer** (and the Backend developer, who is the AI's only client). It replaces the AI parts of `docs/batch-e-handover.md` §8–§10, which stay as history.
It describes what the **frontend consumes** and therefore what a page result must look like once the Backend has stored it. It does **not** implement the model, does **not** invent
capabilities the model may not have, and does **not** design the Backend↔AI transport. Companion documents: [backend-integration-handover.md](backend-integration-handover.md)
(the same boundary seen from the Backend: §8–§10), [api/questions.md](api/questions.md) (every open question; the AI ones are Q-B3, B4, B6, B8, B9, G2, G3, H1–H8) and
[requirements-traceability.md](requirements-traceability.md).

**Honest status.** The frontend has **never** been run with a real model. All extraction in development is a **simulation** (`src/dev`, `src/services/mockProcessingService.js`: made-up text for
screens and tests). Everything here is a **proposal** until the AI and Backend developers agree; behaviour that comes from an approved decision is marked **[approved]**.

## 1. Architecture boundary (approved: 21)

```
Browser  ──►  Backend  ──►  one primary AI model, local and offline
```

* The final system uses **a single primary model, running locally/offline** [approved 21]. No cloud, no Internet.
* **The frontend never talks to the AI.** Production traffic is frontend → Backend → AI; there is no frontend-to-AI endpoint and none may be added. The Backend stores page results and the
  frontend reads them from the Backend. How the Backend calls the model (in-process, local service, worker fed by the queue) and what it passes (rasterised page image? at what resolution?)
  is **Q-H1**, to be agreed between you two; the frontend does not depend on it.
* The AI processes **only the pages the user selected** [approved 37]; unselected pages are never failures.

## 2. What the system must be able to read (scope) [approved]

Arabic-only documents (the product's language scope): **printed Arabic OCR**; **handwritten Arabic recognition, including long paragraphs**; **tables with their row/column relationships**;
**fields with their value relationships** (key → value); **document understanding** (reading order, headings, which text is a field vs a paragraph); **structured JSON output**;
**previously unseen layouts** (a template is optional and never required, decision clarification 3). The project promises **no perfect accuracy** — human review and explicit approval exist
for that reason (4, 5, 6). Nothing in the frontend assumes or displays an accuracy score.

## 3. The canonical page result the frontend can store and show (proposed boundary, exact shape approved by the frontend's validator)

The frontend validates every result with its own validator (`src/domain/document/validation.js`, `extractionResult.js`) and **rejects an invalid result as a whole** — nothing is repaired, no
partial application. A page result is a list of **canonical elements** for one page:

| Field | Rule |
|---|---|
| `id` | opaque non-empty string, **unique within the whole document** (including table rows and cells); never derived from position. **Proposed: the Backend assigns ids when it stores the result** (Q-B3); the AI need not produce stable ids |
| `type` | one of `heading`, `paragraph`, `table`, `field`, `unclassified` |
| `order` | the element's index in the page's reading order (0-based). The frontend **normalises** `order` to the array position, so the **array order is the reading order** |
| `content` | by type — heading `{text, level 1–6}`, paragraph `{text}`, field `{key, value}`, table `{rows:[{id, cells:[{id, text}]}]}`, unclassified `{text, raw}` (`raw` = any JSON or `null`) |
| `source` | `{kind: 'ai' \| 'manual', details: {}}` — the AI's elements are `kind: 'ai'`. **The UI never shows the source** [approved 49]; it is tracked internally |
| `location` | `null`, or `{x, y, width, height}`, each a number from 0 to 1 **relative to the unrotated original page** [approved 50]; **optional — review works without it** |
| `metadata` | extensible JSON object (nothing in it is interpreted; Q-H5 for confidence/quality hints) |

* **Tables** must be **rectangular**: every row has the same number of cells, at least one row and one cell, **no row/column spans** (Q-H3: how merged cells and nested tables are represented).
  Cell text is a string (empty string for an empty cell).
* **Reading order** is the array order. Proposed: right-to-left, top-to-bottom document order (Q-H4).
* **Never put anything but JSON-compatible values in `raw`/`metadata`.**
* A page's stored record also keeps **`originalExtraction`** — the AI's elements *as extracted*, kept apart from the corrected working `elements` [approved 49]; the first successful extraction is copied
  into both. The preserved original has its **own id scope** (it intentionally shares ids with the working copy).

### 3.0 Who owns what (final remediation, M-2; PROVISIONAL, **Q-I1**, **Q-I2**)

The workflow the project owner approved is unchanged and has no extra step for the user: the AI extracts, the information is shown, the user reviews, edits, deletes or adds what is needed, approves, and the approved corrected information is the final result for export. Internally four things are kept apart:

| Data | Owner | Can an ordinary save change it? |
|---|---|---|
| **Original AI extraction** (`originalExtraction`) | server (written when a result is stored) | **No** - the frontend never sends it; the Backend must reject or ignore it (Q-I1) |
| **Editable working result** (`elements`) | the user, through saves | Yes - this is what an ordinary correction changes |
| **Approved result** (the version created by approval) | server, from the working result at approval | No |
| **Processing state and attempt history** | server | **No** |

The AI never writes any of these directly. **Q-I2 (joint, Blocking):** after a candidate is accepted, does `originalExtraction` stay the first extraction or become the latest accepted AI result (the frontend's editor and the contract server do the latter today), and where does the replaced one go (decision 40 keeps every accepted result in full)? The user never sees any of this (decision 49).

### 3.1 Coordinates [approved 50, proposed details Q-H2]

`location` is optional and relative (0..1, origin top-left, `width`/`height` as fractions of the page). The frontend rotates the box itself for its **display-only** rotation. If a PDF page has a
`/Rotate` entry or an image carries EXIF orientation, the **proposed** reference is "the page as the viewer draws it at rotation 0" (Q-H2). Coordinates the model cannot provide are simply `null`.

## 4. Per-page outcomes and failure codes (Q-G3)

The frontend knows a page as `notProcessed`, `processing`, `succeeded` or `failed` (+ `errorCode`) and derives the document state (a document is **Failed only when no usable result exists**,
12). Proposed mapping of what the AI reports to the Backend:

| AI outcome | What it means | Stored page state | Notes |
|---|---|---|---|
| **success** | one or more elements with content | `succeeded`, elements + `originalExtraction` | normal |
| **partial** | some regions read, others not | `succeeded` with the elements that exist | partial usable results are allowed [approved 12]; unread areas are simply absent (the reviewer adds them manually) |
| **empty** | a legitimately blank page, no text found | `succeeded` with `elements: []` (**proposed**; Q-H8) | not a failure; the reviewer may enter content manually |
| **failed** | no usable result | `failed` + a **stable machine `errorCode`** | the frontend shows a generic Arabic message per code; retry/reprocess needs no re-upload |

Failure codes the frontend already knows and shows in Arabic: `PROCESSING_FAILED`, `MOCK_OCR_FAILED` (simulation only), `CANCELLED`, `PROCESSING_INTERRUPTED` (a stop/restart, set by the system),
`INVALID_EXTRACTION_RESULT` (set by the **frontend** when a result violates §3). **Any other code reads as a generic failure** — so the catalogue below is a **proposal** for the AI/Backend to agree
(Q-G3); each added code needs one Arabic and one English sentence on the frontend:

* proposed: `UNREADABLE_PAGE` (image too poor), `MODEL_UNAVAILABLE`, `MODEL_TIMEOUT`, `PAGE_RENDER_FAILED`, `UNSUPPORTED_CONTENT`.
  The Backend decides retryability. **A failed page never affects other pages** [approved 38].

**Time.** The frontend polls the job every 2 s and **stops waiting after 15 minutes** (`processingWaitTimedOut`). That ends only the *wait*: it neither cancels nor fails the server job, which may still
finish. Please state the longest expected time per page/document (Q-H6) so the limit is justified.

## 5. Reprocessing: the candidate protocol [approved 38, 40]

Reprocessing is **per page** and never changes other pages. The result is a **candidate**:

1. The user asks to reprocess page *n* (the request carries the revision the user's content is based on).
2. The Backend queues a job and the AI produces a new page result.
3. The result is stored as an **undecided candidate** for page *n* with an **attempt number** (per document). **Existing results and manual corrections stay untouched** until the user decides; the frontend
   shows the current and the candidate side by side and **warns before replacing manual corrections**.
4. **Accept** → the candidate **replaces** that page (a revision change); **its full content is kept** in the accepted-result history, as are all earlier accepted results [approved 40]. **Reject** → the
   candidate's content is **never persisted** (only the fact of the attempt, its date, status and failure reason).
5. The frontend rejects a candidate whose ids collide with ids already in the document: **the candidate's ids must be new** (the Backend should generate them).

The Backend stores the candidate (so a reload does not lose it) and the attempt log; the AI is not involved in the decision.

## 6. Document classes and templates [approved clarifications 1 and 3]

* **Class** by *functional nature*: `invoice`, `certificate`, `contract`, `administrativeRequest`, or none (`null`/unclassified). **A file extension is never a class.** Processing and review **never
  require** a successful classification. Whether the class set is a closed enumeration or free text, and who owns the catalogue: **Q-B8**.
* **Template / recognised layout** is optional; templates are **read-only** in the UI (`GET /templates` → `{id, name, documentType}`) and creating/editing them is **deferred until the AI developer is
  consulted** (Q-B9). A document with an unknown layout is processed normally ("new layout, processed without a template").
* Which of class/template the model reports, at document level, and when: **Q-H7**.

## 7. Representative examples — EXAMPLES ONLY (not real model output, not a promise of any accuracy)

Each fenced block labelled `example:` is parsed and checked against the frontend's validator by `tests/aiHandoverExamples.test.js`, so they cannot drift from the real rules. The text is invented.

**Example 1 — a printed page: a heading, a paragraph, a table, a field** (`location` present on two elements, `null` on the others — both are valid):

```json example:page-result
[
  { "id": "el-1", "type": "heading", "order": 0, "content": { "text": "الجمهورية العربية — وزارة التعليم العالي", "level": 1 },
    "source": { "kind": "ai", "details": {} }, "location": { "x": 0.2, "y": 0.04, "width": 0.6, "height": 0.05 }, "metadata": {} },
  { "id": "el-2", "type": "paragraph", "order": 1, "content": { "text": "نشهد نحن الموقعين أدناه بأن الطالب قد أتمّ دراسته في كلية الهندسة بتاريخ ٢٠٢٦/٠٥/١٢." },
    "source": { "kind": "ai", "details": {} }, "location": null, "metadata": {} },
  { "id": "el-3", "type": "table", "order": 2,
    "content": { "rows": [
      { "id": "row-1", "cells": [ { "id": "cell-1", "text": "الاسم" }, { "id": "cell-2", "text": "المادة" }, { "id": "cell-3", "text": "الدرجة" } ] },
      { "id": "row-2", "cells": [ { "id": "cell-4", "text": "فاطمة علي" }, { "id": "cell-5", "text": "الرياضيات" }, { "id": "cell-6", "text": "٩٢" } ] } ] },
    "source": { "kind": "ai", "details": {} }, "location": { "x": 0.1, "y": 0.4, "width": 0.8, "height": 0.2 }, "metadata": {} },
  { "id": "el-4", "type": "field", "order": 3, "content": { "key": "رقم الوثيقة", "value": "٢٠٢٦-١٤٧" },
    "source": { "kind": "ai", "details": {} }, "location": null, "metadata": {} }
]
```

**Example 2 — a handwritten long paragraph** (one `paragraph`; no length limit on the frontend, Q-H4) and a region the model could not classify (`unclassified`, with `raw` preserved):

```json example:page-result
[
  { "id": "el-10", "type": "paragraph", "order": 0,
    "content": { "text": "أنا الموقّع أدناه أقرّ بأنني استلمت المبلغ المذكور كاملًا، وأتعهّد بتسليم المستندات المطلوبة في الموعد المحدد دون أي تأخير، والله على ما أقول شهيد." },
    "source": { "kind": "ai", "details": { "handwritten": true } }, "location": null, "metadata": {} },
  { "id": "el-11", "type": "unclassified", "order": 1, "content": { "text": "", "raw": { "note": "stamp-or-signature-region" } },
    "source": { "kind": "ai", "details": {} }, "location": { "x": 0.6, "y": 0.8, "width": 0.25, "height": 0.1 }, "metadata": {} }
]
```

**Example 3 — an empty (blank) page** (proposed: a successful page with no elements, Q-H8):

```json example:page-result
[]
```

**Example 4 — a reprocessing candidate for page 2**, with attempt number and **new** ids (the Backend would store this as the undecided candidate):

```json example:candidate
{ "attempt": 3, "receivedAt": "2026-11-28T10:00:00Z",
  "elements": [
    { "id": "el-901", "type": "paragraph", "order": 0, "content": { "text": "نتيجة إعادة المعالجة لهذه الصفحة." },
      "source": { "kind": "ai", "details": {} }, "location": null, "metadata": {} } ] }
```

**Example 5 — what the Backend returns for a failed page** (the page record, not an element list; the code is the AI's machine code):

```json example:failed-page
{ "id": "page-4", "pageNumber": 4, "processing": { "status": "failed", "errorCode": "UNREADABLE_PAGE" }, "review": { "status": "notReviewed", "confirmedAt": null }, "elements": [], "originalExtraction": null }
```

## 8. Invalid results the frontend rejects (so the Backend/AI can avoid them)

Not a list, an element with an unknown `type` or key (so confidence goes in `metadata`), a heading level outside 1–6, a table with a ragged row or no row, a duplicate id anywhere in the document, a
`location` value outside 0..1, non-JSON `raw`/`metadata`. The rejection code is `INVALID_EXTRACTION_RESULT`; the user sees "the reprocessing result was invalid and the current content did not change".

## 9. Preservation rules [approved 40, 49]

The corrected content and the original extraction are stored **separately** and both are returned; every accepted result is kept in full; a rejected result's content is never kept; approved versions and the
attempt log are independent of the audit log (31, 33). The AI never writes to approved or corrected content directly.

## 10. Unresolved AI contract questions (full text in `api/questions.md`)

| ID | Question | Priority |
|---|---|---|
| Q-H1 | How the Backend calls the single local model and what it passes (image resolution?) | **Blocking** |
| Q-B3 | Result schema and who assigns ids; confidence scores | **Blocking** |
| Q-G3 | Explicit per-page job outcome, one-page result endpoint, failure-code catalogue | **Blocking** |
| Q-H3 | Merged cells, nested and borderless tables in a rectangular grid | **Blocking** for tables |
| Q-B6 | Candidate storage (assumed server-side) and its lifetime | **Blocking** |
| Q-H2 | Coordinate reference when a page is rotated | Non-blocking |
| Q-H4 | Reading order, granularity, length of handwritten paragraphs | Non-blocking |
| Q-H5 | Confidence/quality hints location (`metadata`) | Non-blocking |
| Q-H6 | Longest expected time per page/document | Non-blocking |
| Q-H7 | Which of class/template the model sets, and when | Non-blocking |
| Q-H8 | An empty page: success with no elements (proposed) or a failure? | Non-blocking |
| Q-B8, Q-B9 | Class catalogue ownership; template shape and later CRUD | Non-blocking |
| Q-B4, Q-G2 | `originalExtraction` ownership; per-document attempt numbering | Non-blocking |

## 11. Acceptance criteria (exact) — against the real model, through the real Backend

| ID | Criterion |
|---|---|
| AI-AC-1 | A printed Arabic page produces a result that passes `validateElements` and `checkExtractionResult` with **no repair**; the frontend shows it in the Texts/Tables/Fields/JSON tabs |
| AI-AC-2 | A handwritten page, including a **long paragraph**, produces `paragraph` elements; nothing is silently truncated |
| AI-AC-3 | A table keeps its **row/column relationships** in a rectangular grid; empty cells are empty strings; the number of rows and columns equals the page's |
| AI-AC-4 | Key/value pairs become `field` elements with the right key↔value association; headings become `heading` with a sensible level |
| AI-AC-5 | A layout the model has never seen is processed with no template and no class; processing and review do not require either |
| AI-AC-6 | Each selected page has its **own** outcome (success / partial / empty / failed + code); one failing page does not fail or alter another; unselected pages are never touched |
| AI-AC-7 | The result is stored by the Backend as `elements` **and** `originalExtraction`; editing `elements` never changes `originalExtraction` |
| AI-AC-8 | Reprocessing one page produces a **candidate with new ids and an attempt number**, changes nothing until accepted, and rejecting it persists none of its content |
| AI-AC-9 | A result whose ids collide with the document, or that violates §8, is rejected by the frontend with `INVALID_EXTRACTION_RESULT` and changes nothing |
| AI-AC-10 | Coordinates, when present, are inside 0..1 and sit on the right region at rotation 0, 90, 180, 270 of the display; when absent the review is unaffected |
| AI-AC-11 | A page that cannot be read ends `failed` with a machine code from the agreed catalogue; the UI shows the Arabic text for it; a retry needs no re-upload |
| AI-AC-12 | The model runs fully offline: no network access is attempted; the longest page time is documented (Q-H6) |

**Integration tests** (to run once a model exists): (1) one document per kind above through the whole path upload → queue → result → review → approval → export (JSON first); (2) reprocess a page with manual
corrections and accept/reject; (3) kill the AI mid-job and restart (recovery, no duplicate, no loss); (4) the Arabic samples in `scripts/browser-checks/make-arabic-pdfs.mjs` and `AIDP_Arabic_Test_Document.pdf` as
printed baselines; (5) a corpus of handwritten pages the AI developer supplies. **Accuracy is measured by the project, not asserted by the frontend.**

## 12. What the AI developer owns / does not own

Owns: the model, its input preparation contract with the Backend, the page-result semantics and failure codes above, document-class/template recognition (and, later, templates), timing. Does **not** own: persistence,
ids (proposed: Backend), permissions, the queue, locks, approval, export, anything the frontend shows. **No frontend change is needed for a new model as long as §3 holds.**

## 13. Batch 1 — page validation and quality assessment before submission (PROPOSAL; Q-H9)

Before a captured document is submitted, the capture station asks (through the Backend; the frontend never calls the AI) two questions about each corrected page: *is it a document?* (`document | nonDocument | uncertain`) and *is it readable?* (`acceptable | lowQuality | difficultToRead` + issues `blur, poorLighting, glare, wrongOrientation, incompleteCapture, lowResolution`). Rules the frontend relies on: answer `nonDocument` **only when confident** (it is the only outcome that rejects an image); use `uncertain` for everything doubtful; `difficultToRead` is a **valid** document (handwriting, faded text) and is never rejected; each call finishes within 20 s; the same single model may answer both. The frontend currently uses a **scripted simulation** (`evaluatedBy: "simulation"`) that never looks at the pixels. Details and examples: `docs/capture-assist-integration-contract.md` §3.

**Follow-up (approved by the project owner).** When your service is unavailable or too slow, the employee may keep the page *unchecked* after an explicit warning; such a page is flagged for human review and is never represented as validated. This changes nothing for you except that a failure of your service is **not** the end of the page: keep failures distinguishable (`503 assistUnavailable`, a timeout) from your three real outcomes, and never answer `unchecked` yourself (the frontend refuses it as malformed). Temporary assessment images must not be permanently stored or logged.

## 14. Batch 2 — reading order of a page (PROPOSAL; Q-J4)

The review editor now shows a page as one document in reading order. **Return the blocks of a page in reading order**, and state it with an integer `order` (distinct per page) when you can: the frontend honours a complete, distinct `order` and otherwise keeps the order received (`src/domain/document/readingOrder.js`). It never guesses an order from coordinates. Lists, captions and relationships between blocks are **not** part of the canonical model today (a paragraph starting with a list marker is merely *shown* as a list item); if you can return them, see [unified-editor.md](unified-editor.md) §4 for the proposal, and answer Q-J4 before any of it is built. Guest demonstration sessions send the same page-processing requests as any other; your service must receive no guest identity.

## 15. Batch 2 final UAT remediation — the editor and `format` (PROPOSAL; Q-J6)

The review editor became a continuous document surface in which the user may format text (bold, italic, underline, alignment, size). That is stored as an optional `format` beside the text and is **never produced, requested or expected from the AI**: return text, types, optional `order` and optional `location` exactly as before. The editor does not infer formatting from your result, does not use coordinates to guess relationships, and invents no relation, list or coordinate. A result without `format` is the normal case; extracted text is never altered by formatting. See [unified-editor.md](unified-editor.md) §8.
