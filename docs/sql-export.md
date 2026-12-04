# SQL export (Batch 2, modification 2)

> **Status: PROPOSED.** The format and the export schema below are a frontend proposal. They are **not agreed with the Backend team**
> and the schema carries `schema_status = 'proposed'` inside every file until they are. Nothing here claims it was agreed.

PostgreSQL `.sql` is a fifth export format next to PDF, DOCX, XLSX and JSON. Like them it is available only for an **approved** document,
only to who may export it, and only for the **selected, approved pages**, in their original order and with their original page numbers.

## 1. What the file is (and is not)

- A **portable, documented export schema** (`aidp_export`, version `0.1`) that is deliberately **independent of the application's internal
  database**. Whoever imports the file maps these tables to their own; the application's own schema is never exposed.
- A UTF-8 text file. Arabic and every other Unicode text are written as they are; `client_encoding` should be `UTF8`.
- **Never executed by AIDP.** The application only builds and downloads it. It is never run against the application's database (or any
  other); the importer runs it, in a database of their choice, on purpose.
- **Non-destructive.** Only `CREATE SCHEMA IF NOT EXISTS`, `CREATE TABLE IF NOT EXISTS` and `INSERT ... ON CONFLICT DO NOTHING`, inside one
  `BEGIN … COMMIT` transaction: a failure rolls everything back, and importing the same export twice changes nothing. There is no `DROP`,
  `DELETE`, `TRUNCATE`, `UPDATE`, `ALTER`, `GRANT`, `COPY` or `DO`.
- **No internal data.** It is built from the same export dataset as the other formats (`src/domain/document/exportScope.js`), which holds
  no password, user account, token, audit entry, session, lock, queue or device data, and not the internal AI/manual source of an element
  (decision 49).

## 2. The export schema `aidp_export` v0.1 (proposed)

| Table | One row per | Key columns |
|---|---|---|
| `aidp_export.exports` | export | `export_id` (deterministic), `schema_version`, `schema_status`, `document_name`, `approved_version`, `total_pages`, `exported_page_count`, `imported_at` |
| `aidp_export.pages` | exported page | `source_page` (the page number in the **original** document), `page_sequence` (1, 2, 3… in the exported order) |
| `aidp_export.elements` | block of a page, in reading order | `element_order`, `element_type` (`heading`, `paragraph`, `table`, `field`, `unclassified`), `heading_level`, `text_content`, `location` (jsonb, optional), `content` (the complete canonical content as jsonb) |
| `aidp_export.fields` | key–value field | `field_key`, `field_value` |
| `aidp_export.table_cells` | table cell | `row_index`, `column_index`, `cell_text` |

Relationships: `pages → exports`, `elements → pages`, `fields` and `table_cells → elements` (foreign keys, composite). `elements.content` keeps
the complete canonical content, so nothing structured is discarded (for example the preserved raw data of unclassified content); `fields`
and `table_cells` are the same data in relational form for querying.

`export_id` is a deterministic key of the approved content and version (it reveals nothing about internal IDs): the same content imported
twice is a no-op; a new approved version gives a new export.

## 3. Safe values

Every user-supplied value is a string literal built by `sqlString` (`src/domain/document/sqlExport.js`): quotes doubled; backslashes and
control characters written as an escape string `E'…'` (which behaves the same whatever `standard_conforming_strings` is); `NUL` (U+0000,
which PostgreSQL cannot store) and lone UTF-16 surrogates (which cannot be encoded as UTF-8) replaced by U+FFFD **and counted in a header
comment, never silently**; integers are checked, not formatted from text. User data never goes into an identifier or a comment.
`tests/sqlExport.test.js` checks the escaping, Unicode, no destructive statements, scope, order and page numbers.
No PostgreSQL server is available in the test environment, so the **syntax is validated by a tokenizer**, not by a real server; a run of the
sample files against PostgreSQL 14+ is a remaining manual acceptance test.

## 4. Where it is enforced

- Frontend: `ExportDialog` offers `sql` with the other formats; `mockExportService` produces it for approved documents with the same permission
  and approval checks as every other format (and for a guest only on their own documents).
- Contract server: `POST /documents/{documentId}/exports` with `{ "format": "sql" }` answers `application/sql`; same checks as the other formats.
- Draft OpenAPI: `format` enum gains `sql`; the `application/sql` response is documented (`docs/api/openapi.draft.yaml`).

## 5. Questions for the Backend team

- Is the `aidp_export` schema acceptable, or should the export follow a schema the institution already uses? (Changing it is a change of
  `SQL_EXPORT_SCHEMA` and `SQL_EXPORT_DDL` only.)
- Should the real Backend build the `.sql` itself (recommended: the same pure function over the same approved dataset) or keep the frontend's file?
- Audit: exporting is recorded like any export (category and wording agreed for the other formats); the file's content is never logged.
