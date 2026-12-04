// Batch 2, modification 2: the SQL export. PostgreSQL itself is not available to the tests, so the generated text is checked with a
// strict tokenizer written here (comments, plain and E'' string literals, statement boundaries) and the decoded literals are compared
// with the source data. The real PostgreSQL import is a manual acceptance test (docs/sql-export.md).

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { buildExportDataset, buildExportFileName, EXPORT_FORMAT_INFO, EXPORT_FORMAT_LIST } from '../src/domain/document/exportScope.js'
import { buildSqlExport, sqlExportId, sqlInteger, sqlString, SQL_EXPORT_SCHEMA } from '../src/domain/document/sqlExport.js'

// ---- a small, strict SQL reader ----------------------------------------------------------------------------------------------------
function readSql(sql) {
  const statements = []
  const comments = []
  let skeleton = ''
  let literals = []
  let index = 0
  const flush = () => {
    const text = skeleton.replace(/\s+/g, ' ').trim()
    if (text) statements.push({ text, literals })
    skeleton = ''
    literals = []
  }
  while (index < sql.length) {
    const char = sql[index]
    if (char === '-' && sql[index + 1] === '-') {
      const end = sql.indexOf('\n', index)
      const stop = end === -1 ? sql.length : end
      comments.push(sql.slice(index, stop))
      index = stop
      continue
    }
    const isE = (char === 'E' || char === 'e') && sql[index + 1] === "'" && !/[A-Za-z0-9_]/.test(sql[index - 1] ?? ' ')
    if (char === "'" || isE) {
      let at = isE ? index + 2 : index + 1
      let value = ''
      for (;;) {
        assert.ok(at < sql.length, 'unterminated string literal')
        const c = sql[at]
        if (c === "'") {
          if (sql[at + 1] === "'") {
            value += "'"
            at += 2
            continue
          }
          at += 1
          break
        }
        if (isE && c === '\\') {
          const next = sql[at + 1]
          const map = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '\\': '\\' }
          if (next === 'x') {
            value += String.fromCharCode(Number.parseInt(sql.slice(at + 2, at + 4), 16))
            at += 4
            continue
          }
          assert.ok(next in map, `unknown escape \\${next}`)
          value += map[next]
          at += 2
          continue
        }
        if (!isE) assert.ok(c !== '\\' && c.charCodeAt(0) >= 0x20, 'a plain literal holds a backslash or control character')
        assert.ok(c.charCodeAt(0) >= 0x20 || (isE && false), 'a raw control character inside a literal')
        value += c
        at += 1
      }
      literals.push(value)
      skeleton += '?'
      index = at
      continue
    }
    if (char === ';') {
      flush()
      index += 1
      continue
    }
    skeleton += char
    index += 1
  }
  flush()
  return { statements, comments }
}

const ALLOWED = [/^SET client_encoding = \?$/, /^BEGIN$/, /^COMMIT$/, /^CREATE SCHEMA IF NOT EXISTS aidp_export$/, /^CREATE TABLE IF NOT EXISTS aidp_export\.[a-z_]+ \(/, /^INSERT INTO aidp_export\.[a-z_]+ \([a-z_, ]+\) VALUES .* ON CONFLICT DO NOTHING$/]

const NASTY = ["O'Brien", 'back\\slash \\n literal', "'; DROP TABLE aidp_export.exports; --", 'line1\nline2\r\nline3\ttab', 'نص عربي: «اختبار» ‏١٢٣ — فاصلة، والـ ’علامات‘', 'emoji 😀 and   sep', 'nul\u0000byte', 'x\u001fy\u007fz', '$$ dollar $tag$ ::jsonb', '--not a comment', '/* nor this */']

const snapshot = (pages, selectedPages = pages.map((page) => page.pageNumber)) => ({
  file: { name: "تقرير 'الربع' الأول.pdf", totalPages: 9 },
  selectedPages,
  pages,
})
const reviewedPage = (pageNumber, elements) => ({ pageNumber, processing: { status: 'succeeded' }, review: { status: 'reviewed' }, elements })
const element = (type, content, order, extra = {}) => ({ id: `el-${order}`, type, order, content, source: { kind: 'ai', details: { secret: 'internal' } }, location: null, metadata: {}, ...extra })

function sampleSnapshot() {
  return snapshot([
    reviewedPage(3, [
      element('heading', { text: 'عنوان: ' + NASTY[0], level: 2 }, 0),
      element('paragraph', { text: NASTY.join('\n') }, 1),
      element('field', { key: 'الاسم', value: NASTY[2] }, 2, { location: { x: 0.1, y: 0.2, width: 0.3, height: 0.05 } }),
      element('table', { rows: [{ id: 'r1', cells: [{ id: 'c1', text: 'م' }, { id: 'c2', text: 'القيمة' }] }, { id: 'r2', cells: [{ id: 'c3', text: "1'000" }, { id: 'c4', text: '' }] }] }, 3),
      element('unclassified', { text: 'غير مصنف', raw: { weird: [1, null, 'a\u0000b'], nested: { 'k\'ey': true } } }, 4),
    ]),
    reviewedPage(1, [element('paragraph', { text: 'الصفحة الأولى' }, 0)]),
    { pageNumber: 2, processing: { status: 'succeeded' }, review: { status: 'notReviewed' }, elements: [element('paragraph', { text: 'NOT APPROVED' }, 0)] },
    reviewedPage(7, [element('paragraph', { text: 'NOT SELECTED' }, 0)]),
  ], [1, 2, 3])
}

describe('SQL export: literals', () => {
  test('strings: quotes doubled, backslashes and control characters escaped, plain literal only when nothing needs escaping', () => {
    assert.equal(sqlString("O'Brien"), "'O''Brien'")
    assert.equal(sqlString('عربي'), "'عربي'")
    assert.equal(sqlString('a\\b'), "E'a\\\\b'")
    assert.equal(sqlString('a\nb'), "E'a\\nb'")
    assert.equal(sqlString('\u001f'), "E'\\x1f'")
    assert.equal(sqlString(''), "''")
  })
  test('NUL (PostgreSQL cannot store it) and lone surrogates are replaced AND counted, never dropped silently', () => {
    const stats = { replacedNul: 0, replacedSurrogates: 0 }
    assert.equal(sqlString('a\u0000b\ud800c', stats), "'a�b�c'")
    assert.deepEqual(stats, { replacedNul: 1, replacedSurrogates: 1 })
  })
  test('integers must be real integers', () => {
    assert.equal(sqlInteger(7), '7')
    for (const bad of [1.5, NaN, '3', null, 2 ** 60]) assert.throws(() => sqlInteger(bad), TypeError)
  })
})

describe('SQL export: the file', () => {
  const dataset = buildExportDataset(sampleSnapshot())
  const sql = buildSqlExport(dataset, { version: 4 })
  const read = readSql(sql)

  test('SQL is a registered export format with the .sql extension and a text MIME type', () => {
    assert.ok(EXPORT_FORMAT_LIST.includes('sql'))
    assert.equal(EXPORT_FORMAT_INFO.sql.extension, 'sql')
    assert.equal(EXPORT_FORMAT_INFO.sql.mimeType, 'application/sql')
    assert.equal(buildExportFileName("تقرير 'الربع'.pdf", 'sql'), "تقرير 'الربع'.sql")
  })

  test('every statement is one of the allowed non-destructive kinds, inside one transaction', () => {
    assert.equal(read.statements[0].text, 'SET client_encoding = ?')
    assert.equal(read.statements[1].text, 'BEGIN')
    assert.equal(read.statements.at(-1).text, 'COMMIT')
    for (const statement of read.statements) assert.ok(ALLOWED.some((pattern) => pattern.test(statement.text)), `not allowed: ${statement.text.slice(0, 80)}`)
    const skeleton = read.statements.map((statement) => statement.text).join(' ').replaceAll('ON CONFLICT DO NOTHING', '')
    assert.doesNotMatch(skeleton, /\b(DROP|DELETE|TRUNCATE|UPDATE|ALTER|GRANT|REVOKE|COPY|CALL|EXECUTE|DO|VACUUM|LOCK|DISABLE)\b/i)
    assert.equal(read.statements.filter((statement) => /^BEGIN/.test(statement.text)).length, 1)
  })

  test('the hostile strings stay inside their literals: the file is still exactly the same statements, and every literal decodes to the original', () => {
    const all = read.statements.flatMap((statement) => statement.literals)
    for (const text of ["عنوان: O'Brien", "'; DROP TABLE aidp_export.exports; --", 'الصفحة الأولى', "1'000", 'الاسم', 'القيمة']) assert.ok(all.includes(text), `missing literal ${text}`)
    const paragraph = NASTY.join('\n').replaceAll('\u0000', '�')
    assert.ok(all.includes(paragraph), 'the paragraph with every special character round-trips (NUL replaced)')
    assert.ok(all.includes(JSON.stringify({ weird: [1, null, 'a�b'], nested: { "k'ey": true } })) || all.some((literal) => literal.includes('"weird":[1,null,"a�b"]')))
  })

  test('only the selected AND approved pages, in the original order, with their original page numbers', () => {
    assert.deepEqual(dataset.selectedPages, [1, 3])
    assert.ok(!sql.includes('NOT APPROVED'))
    assert.ok(!sql.includes('NOT SELECTED'))
    const pages = read.statements.find((statement) => statement.text.startsWith('INSERT INTO aidp_export.pages'))
    const numbers = [...pages.text.matchAll(/\(\?, (\d+), (\d+)\)/g)].map((match) => [Number(match[1]), Number(match[2])])
    assert.deepEqual(numbers, [[1, 1], [3, 2]])
  })

  test('elements keep their reading order, type and full structured content (cells, fields, raw data, location)', () => {
    const elements = read.statements.find((statement) => statement.text.startsWith('INSERT INTO aidp_export.elements'))
    assert.deepEqual([...elements.text.matchAll(/\(\?, (\d+), (\d+), \?, (\d+|NULL), /g)].map((match) => [Number(match[1]), Number(match[2])]), [[1, 0], [3, 0], [3, 1], [3, 2], [3, 3], [3, 4]])
    assert.deepEqual(elements.literals.filter((literal) => ['heading', 'paragraph', 'field', 'table', 'unclassified'].includes(literal)), ['paragraph', 'heading', 'paragraph', 'field', 'table', 'unclassified'])
    const cells = read.statements.find((statement) => statement.text.startsWith('INSERT INTO aidp_export.table_cells'))
    assert.deepEqual([...cells.text.matchAll(/\(\?, 3, 3, (\d+), (\d+), \?\)/g)].map((match) => [Number(match[1]), Number(match[2])]), [[0, 0], [0, 1], [1, 0], [1, 1]])
    const fields = read.statements.find((statement) => statement.text.startsWith('INSERT INTO aidp_export.fields'))
    assert.deepEqual(fields.literals.slice(1), ['الاسم', "'; DROP TABLE aidp_export.exports; --"])
    assert.ok(elements.literals.some((literal) => literal.includes('"x":0.1')), 'the location is kept')
    assert.ok(elements.literals.some((literal) => literal.includes('"raw":')), 'the raw data of unclassified content is kept in the JSON content')
  })

  test('nothing internal is exported: no source/provenance, user, token, password, audit or internal ID', () => {
    for (const word of ['secret', 'internal', '"source"', 'ai"', 'password', 'token', 'audit', 'userId', 'ownerId', 'el-0', 'el-1']) assert.ok(!sql.includes(word), `the export contains "${word}"`)
    assert.doesNotMatch(sql, /\bpassword\b|\btoken\b|\baudit\b/i)
  })

  test('comments hold fixed text only (never document content), the schema is marked as proposed, nothing is executed by the builder', () => {
    for (const comment of read.comments) assert.ok(!/تقرير|O'Brien|DROP TABLE/.test(comment), comment)
    assert.ok(read.comments.some((comment) => /PROPOSED/.test(comment)))
    assert.deepEqual(SQL_EXPORT_SCHEMA, { name: 'aidp_export', version: '0.1', status: 'proposed' })
    const exportsRow = read.statements.find((statement) => statement.text.startsWith('INSERT INTO aidp_export.exports'))
    assert.ok(exportsRow.literals.includes('proposed'))
    assert.ok(read.comments.some((comment) => /NOTE: \d+ U\+0000/.test(comment)), 'the NUL replacement is reported, not silent')
  })

  test('deterministic: the same approved content and version give the same file and key; a new version gives a new key', () => {
    assert.equal(buildSqlExport(buildExportDataset(sampleSnapshot()), { version: 4 }), sql)
    assert.equal(sqlExportId(dataset, 4), sqlExportId(buildExportDataset(sampleSnapshot()), 4))
    assert.notEqual(sqlExportId(dataset, 4), sqlExportId(dataset, 5))
  })

  test('the DDL stays within the documented export schema and every table has a primary key', () => {
    const created = read.statements.filter((statement) => statement.text.startsWith('CREATE TABLE'))
    assert.deepEqual(created.map((statement) => /aidp_export\.([a-z_]+)/.exec(statement.text)[1]), ['exports', 'pages', 'elements', 'fields', 'table_cells'])
    for (const statement of created) assert.match(statement.text, /PRIMARY KEY/)
  })

  test('an approved version without any approved selected page cannot produce a file with content (the services refuse before)', () => {
    const empty = buildExportDataset(snapshot([{ pageNumber: 1, processing: { status: 'succeeded' }, review: { status: 'notReviewed' }, elements: [] }]))
    assert.equal(empty.pageCount, 0)
    const text = buildSqlExport(empty, { version: 1 })
    assert.ok(!/INSERT INTO aidp_export\.(pages|elements)/.test(text))
  })
})
