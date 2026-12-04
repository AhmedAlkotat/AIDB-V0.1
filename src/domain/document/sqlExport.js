// SQL export of APPROVED results (Batch 2, modification 2): a downloadable .sql file for PostgreSQL, as a pure function.
//
// WHAT IT IS. A portable, documented EXPORT schema (`aidp_export`) that is deliberately INDEPENDENT of the application's internal
// database schema: the importer can load it into any PostgreSQL database and map it to their own tables. The export schema is a
// PROPOSAL (`schema_status = 'proposed'`, docs/sql-export.md) until it is coordinated with the Backend team; nothing here claims
// it was agreed.
//
// WHAT IT CONTAINS (the same scope as every other format, decisions 8 and 46): only the SELECTED and APPROVED pages of an approved
// version, in the original order, with the original page number of every page (`source_page`) kept. Elements keep their reading
// order (`element_order`), their type, their text, tables (every cell with its row and column), fields (key and value), the
// optional location, and the COMPLETE canonical content as JSONB (`elements.content`), so nothing structured is silently discarded
// (e.g. the preserved raw data of unclassified content). The internal AI/manual source of an element is not exported (decision 49).
// It never contains passwords, accounts, tokens, audit data or any other internal system data: it is built from the export dataset
// only (exportScope.buildExportDataset), which has none.
//
// WHAT IT NEVER DOES. AIDP never executes this SQL (it is only built and downloaded). The file is NON-DESTRUCTIVE: no DROP, DELETE,
// TRUNCATE, UPDATE, ALTER, GRANT, COPY or any other statement than CREATE SCHEMA/TABLE IF NOT EXISTS and INSERT ... ON CONFLICT DO
// NOTHING, inside one transaction, so importing the same export twice changes nothing and a failure rolls everything back.
//
// SAFETY OF THE VALUES. Every user-supplied value is a string literal produced by `sqlString` (quotes doubled, backslashes and
// control characters escaped, NUL replaced because PostgreSQL cannot store it, lone surrogates replaced) or an integer checked by
// `sqlInteger`. User data is never placed into an identifier or a comment. Arabic and any other Unicode is written as UTF-8 text.

import { ELEMENT_TYPE_LIST } from './schema.js'

export const SQL_EXPORT_SCHEMA = Object.freeze({ name: 'aidp_export', version: '0.1', status: 'proposed' })

// ---- literals ---------------------------------------------------------------------------------------------------------------------

// PostgreSQL text cannot hold U+0000; a lone UTF-16 surrogate cannot be encoded as UTF-8. Both become U+FFFD (and are counted so
// the file can say that it happened, never silently).
function cleanText(value, stats) {
  let text = String(value)
  if (text.includes('\u0000')) {
    stats.replacedNul += text.split('\u0000').length - 1
    text = text.replaceAll('\u0000', '�')
  }
  const wellFormed = text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, () => {
    stats.replacedSurrogates += 1
    return '�'
  })
  return wellFormed
}

// oxlint-disable-next-line no-control-regex -- control characters are exactly what is escaped here
const CONTROL = /[\\\u0000-\u001f\u007f]/
const ESCAPES = { '\\': '\\\\', '\n': '\\n', '\r': '\\r', '\t': '\\t', '\b': '\\b', '\f': '\\f' }

// A PostgreSQL string literal for any string. Without backslashes or control characters it is a plain 'text'; otherwise an
// escape string E'text' (the form that behaves the same whatever `standard_conforming_strings` is). A quote is always doubled.
export function sqlString(value, stats = { replacedNul: 0, replacedSurrogates: 0 }) {
  const text = cleanText(value, stats)
  if (!CONTROL.test(text)) return `'${text.replaceAll("'", "''")}'`
  // oxlint-disable-next-line no-control-regex -- control characters are exactly what is escaped here
  const body = text.replace(/[\\\u0000-\u001f\u007f']/g, (character) => {
    if (character === "'") return "''"
    return ESCAPES[character] ?? `\\x${character.charCodeAt(0).toString(16).padStart(2, '0')}`
  })
  return `E'${body}'`
}

export function sqlInteger(value) {
  if (!Number.isSafeInteger(value)) throw new TypeError('SQL export: an integer column received a value that is not an integer.')
  return String(value)
}

const nullable = (value, format) => (value === null || value === undefined ? 'NULL' : format(value))

function cleanJson(value, stats) {
  if (typeof value === 'string') return cleanText(value, stats)
  if (Array.isArray(value)) return value.map((item) => cleanJson(item, stats))
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [cleanText(key, stats), cleanJson(item, stats)]))
  }
  return value
}

export function sqlJsonb(value, stats = { replacedNul: 0, replacedSurrogates: 0 }) {
  return `${sqlString(JSON.stringify(cleanJson(value, stats)), stats)}::jsonb`
}

// ---- the export schema (PROPOSED) -------------------------------------------------------------------------------------------------

const S = SQL_EXPORT_SCHEMA.name
const TYPE_LIST = ELEMENT_TYPE_LIST.map((type) => `'${type}'`).join(', ')

export const SQL_EXPORT_DDL = Object.freeze([
  `CREATE SCHEMA IF NOT EXISTS ${S};`,
  `CREATE TABLE IF NOT EXISTS ${S}.exports (
  export_id text PRIMARY KEY,
  schema_version text NOT NULL,
  schema_status text NOT NULL,
  document_name text NOT NULL,
  approved_version integer,
  total_pages integer,
  exported_page_count integer NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now()
);`,
  `CREATE TABLE IF NOT EXISTS ${S}.pages (
  export_id text NOT NULL REFERENCES ${S}.exports (export_id),
  source_page integer NOT NULL CHECK (source_page >= 1),
  page_sequence integer NOT NULL CHECK (page_sequence >= 1),
  PRIMARY KEY (export_id, source_page)
);`,
  `CREATE TABLE IF NOT EXISTS ${S}.elements (
  export_id text NOT NULL,
  source_page integer NOT NULL,
  element_order integer NOT NULL CHECK (element_order >= 0),
  element_type text NOT NULL CHECK (element_type IN (${TYPE_LIST})),
  heading_level smallint CHECK (heading_level BETWEEN 1 AND 6),
  text_content text,
  location jsonb,
  content jsonb NOT NULL,
  PRIMARY KEY (export_id, source_page, element_order),
  FOREIGN KEY (export_id, source_page) REFERENCES ${S}.pages (export_id, source_page)
);`,
  `CREATE TABLE IF NOT EXISTS ${S}.fields (
  export_id text NOT NULL,
  source_page integer NOT NULL,
  element_order integer NOT NULL,
  field_key text NOT NULL,
  field_value text NOT NULL,
  PRIMARY KEY (export_id, source_page, element_order),
  FOREIGN KEY (export_id, source_page, element_order) REFERENCES ${S}.elements (export_id, source_page, element_order)
);`,
  `CREATE TABLE IF NOT EXISTS ${S}.table_cells (
  export_id text NOT NULL,
  source_page integer NOT NULL,
  element_order integer NOT NULL,
  row_index integer NOT NULL CHECK (row_index >= 0),
  column_index integer NOT NULL CHECK (column_index >= 0),
  cell_text text NOT NULL,
  PRIMARY KEY (export_id, source_page, element_order, row_index, column_index),
  FOREIGN KEY (export_id, source_page, element_order) REFERENCES ${S}.elements (export_id, source_page, element_order)
);`,
])

// ---- the export key -----------------------------------------------------------------------------------------------------------------

// A deterministic key of one export: the same approved content gives the same key (importing it twice is a no-op), a new
// approved version gives a new one. Two FNV-1a runs over the content; it reveals nothing about the application's internal IDs.
export function sqlExportId(dataset, version) {
  const text = JSON.stringify([version ?? null, dataset.file?.name ?? '', dataset.selectedPages, dataset.pages])
  let a = 0x811c9dc5
  let b = 0x01000193 ^ text.length
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    a = Math.imul(a ^ code, 0x01000193) >>> 0
    b = Math.imul(b ^ ((code << 5) | (code >>> 11)), 0x85ebca6b) >>> 0
  }
  return `exp-${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}`
}

// ---- the builder ----------------------------------------------------------------------------------------------------------------------

function insert(table, columns, rows) {
  if (rows.length === 0) return null
  return `INSERT INTO ${S}.${table} (${columns.join(', ')}) VALUES\n${rows.map((row) => `  (${row.join(', ')})`).join(',\n')}\nON CONFLICT DO NOTHING;`
}

// `dataset` is exportScope.buildExportDataset(snapshot): { file, selectedPages, pageCount, pages: [{ sourcePage, elements }] }.
// Returns the complete .sql text.
export function buildSqlExport(dataset, { version = null } = {}) {
  const stats = { replacedNul: 0, replacedSurrogates: 0 }
  const str = (value) => sqlString(value, stats)
  const exportId = sqlExportId(dataset, version)
  const id = str(exportId)

  const pageRows = []
  const elementRows = []
  const fieldRows = []
  const cellRows = []

  dataset.pages.forEach((page, sequence) => {
    pageRows.push([id, sqlInteger(page.sourcePage), sqlInteger(sequence + 1)])
    page.elements.forEach((element, position) => {
      // `order` is the reading-order position; the array position is the fallback (the canonical document keeps them equal).
      const order = Number.isSafeInteger(element.order) ? element.order : position
      const where = [id, sqlInteger(page.sourcePage), sqlInteger(order)]
      const { content } = element
      const text = ['heading', 'paragraph', 'unclassified'].includes(element.type) ? content.text : null
      elementRows.push([
        ...where,
        str(element.type),
        element.type === 'heading' ? sqlInteger(content.level) : 'NULL',
        nullable(text, str),
        nullable(element.location, (location) => sqlJsonb(location, stats)),
        sqlJsonb(content, stats),
      ])
      if (element.type === 'field') fieldRows.push([...where, str(content.key), str(content.value)])
      if (element.type === 'table') {
        content.rows.forEach((row, rowIndex) => {
          row.cells.forEach((cell, columnIndex) => cellRows.push([...where, sqlInteger(rowIndex), sqlInteger(columnIndex), str(cell.text)]))
        })
      }
    })
  })

  const exportRow = [id, str(SQL_EXPORT_SCHEMA.version), str(SQL_EXPORT_SCHEMA.status), str(dataset.file?.name ?? ''), nullable(version, sqlInteger), nullable(dataset.file?.totalPages, sqlInteger), sqlInteger(dataset.pageCount)]

  const statements = [
    insert('exports', ['export_id', 'schema_version', 'schema_status', 'document_name', 'approved_version', 'total_pages', 'exported_page_count'], [exportRow]),
    insert('pages', ['export_id', 'source_page', 'page_sequence'], pageRows),
    insert('elements', ['export_id', 'source_page', 'element_order', 'element_type', 'heading_level', 'text_content', 'location', 'content'], elementRows),
    insert('fields', ['export_id', 'source_page', 'element_order', 'field_key', 'field_value'], fieldRows),
    insert('table_cells', ['export_id', 'source_page', 'element_order', 'row_index', 'column_index', 'cell_text'], cellRows),
  ].filter(Boolean)

  // Comments carry fixed text and numbers only (never document content: a newline in a comment would end it).
  const notes = []
  if (stats.replacedNul > 0) notes.push(`-- NOTE: ${stats.replacedNul} U+0000 character(s) in the text cannot be stored by PostgreSQL and were replaced with U+FFFD.`)
  if (stats.replacedSurrogates > 0) notes.push(`-- NOTE: ${stats.replacedSurrogates} invalid UTF-16 character(s) in the text were replaced with U+FFFD.`)

  return [
    '-- AIDP export of APPROVED results (PostgreSQL).',
    `-- Export schema "${SQL_EXPORT_SCHEMA.name}" v${SQL_EXPORT_SCHEMA.version}: PROPOSED, not yet agreed with the Backend team (see docs/sql-export.md).`,
    '-- Only the selected and approved pages, in their original order; source_page is the page number in the original document.',
    '-- Non-destructive: CREATE ... IF NOT EXISTS and INSERT ... ON CONFLICT DO NOTHING only, in one transaction.',
    '-- This file was generated, not executed: review it before running it on any database.',
    ...notes,
    "SET client_encoding = 'UTF8';",
    'BEGIN;',
    ...SQL_EXPORT_DDL,
    ...statements,
    'COMMIT;',
    '',
  ].join('\n')
}
