// Batch 2 / modification 4: the unified (Word-like) review editor.
//
// The unified editor is a VIEW of the canonical page: every edit it makes is one of the existing session actions, so what is checked here
// is (1) the deterministic reading-order rule for an extraction result, (2) the presentation rule for list items, (3) that the editing
// operations of a unified page (insert between blocks, move, edit text / cell / field, add and remove rows and columns, delete, undo and
// redo) keep the canonical structured data intact, and (4) that the JSON of the page always equals what the editor holds. The rendering
// of the toolbar and the tabs is covered in documentUi.test.js; the browser behaviour in scripts/browser-checks.

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { listItemOf, listItemOfElement } from '../src/domain/document/blocks.js'
import { checkExtractionResult } from '../src/domain/document/extractionResult.js'
import { READING_ORDER_BASIS, resolveReadingOrder } from '../src/domain/document/readingOrder.js'
import { serializeDocumentPage, stringifyDocument, parseDocumentJson } from '../src/domain/document/serialization.js'
import { RESULT_TABS, DEFAULT_RESULT_TAB } from '../src/components/review/resultTabs.js'
import { ACTION } from '../src/state/documentSession/documentReducer.js'
import { field, heading, makeEditor, paragraph, table } from './helpers.js'

const texts = (page) => page.elements.map((element) => element.content.text ?? element.content.key ?? `table:${element.content.rows.length}`)
const withOrder = (element, order) => ({ ...element, order })

describe('the tabs of the review', () => {
  test('the unified editor is the default and the only editing tab; the JSON is separate', () => {
    assert.deepEqual(RESULT_TABS.map((tab) => tab.id), ['unified', 'json'])
    assert.equal(DEFAULT_RESULT_TAB, 'unified')
  })
})

describe('reading order of an extraction result', () => {
  const editor = makeEditor()
  const ids = editor.generateId
  const a = paragraph(ids, 'أ')
  const b = heading(ids, 'ب')
  const c = field(ids, 'ج', 'د')

  test('a complete, distinct declared `order` is honoured (stable), and nothing is added or dropped', () => {
    const shuffled = [withOrder(a, 2), withOrder(b, 0), withOrder(c, 1)]
    const result = resolveReadingOrder(shuffled)
    assert.equal(result.basis, READING_ORDER_BASIS.declared)
    assert.deepEqual(result.elements.map((element) => element.id), [b.id, c.id, a.id])
    assert.equal(shuffled[0].order, 2) // the input is not changed
  })

  test('anything else keeps the order the elements were RECEIVED in (no guessing from coordinates)', () => {
    const located = (element, y) => ({ ...element, order: 0, location: { x: 0.1, y, width: 0.5, height: 0.05 } })
    for (const input of [
      [a, b, c], // no usable order
      [withOrder(a, 1), withOrder(b, 1), withOrder(c, 2)], // repeated
      [withOrder(a, 0), b, withOrder(c, 2)], // partial
      [withOrder(a, 0.5), withOrder(b, 1), withOrder(c, 2)], // not an integer
      [located(a, 0.9), located(b, 0.1), located(c, 0.5)], // coordinates present but not used to reorder
    ]) {
      const result = resolveReadingOrder(input)
      assert.equal(result.basis, READING_ORDER_BASIS.received)
      assert.deepEqual(result.elements.map((element) => element.id), input.map((element) => element.id))
    }
    assert.deepEqual(resolveReadingOrder([]).elements, [])
  })

  test('the extraction check applies it: the page gets the declared order, normalised to 0..n-1, with valid, unique ids', () => {
    const owner = makeEditor()
    const document = owner.state.document
    const g = owner.generateId
    const x = withOrder(paragraph(g, 'الثالث'), 30)
    const y = withOrder(heading(g, 'الأول'), 10)
    const z = withOrder(paragraph(g, 'الثاني'), 20)
    const result = checkExtractionResult(document, 1, [x, y, z])
    assert.equal(result.ok, true)
    assert.deepEqual(result.elements.map((element) => element.content.text), ['الأول', 'الثاني', 'الثالث'])
    assert.deepEqual(result.elements.map((element) => element.order), [0, 1, 2])
  })
})

describe('list items are presentation only', () => {
  test('bullets and numbering, Latin and Arabic-Indic, are recognised; ordinary text is not', () => {
    const cases = [
      ['- بند', 'bullet'], ['• بند', 'bullet'], ['* item', 'bullet'], ['– بند', 'bullet'],
      ['1. البند', 'ordered'], ['2) البند', 'ordered'], ['(3) البند', 'ordered'], ['١. البند', 'ordered'], ['أ- البند', 'ordered'], ['a) item', 'ordered'],
    ]
    for (const [text, kind] of cases) assert.equal(listItemOf(text)?.kind, kind, text)
    for (const text of ['فقرة عادية', '2026 هو العام', '-بدون مسافة', '12345. طويل', '', null, undefined, 7]) assert.equal(listItemOf(text), null, String(text))
  })

  test('only a paragraph is presented as a list item, and the element itself is never changed', () => {
    const g = makeEditor().generateId
    const item = paragraph(g, '- بند')
    const before = JSON.stringify(item)
    assert.equal(listItemOfElement(item)?.kind, 'bullet')
    assert.equal(listItemOfElement(heading(g, '- عنوان')), null)
    assert.equal(listItemOfElement(field(g, '1.', 'x')), null)
    assert.equal(JSON.stringify(item), before)
  })
})

describe('editing a unified page keeps the canonical structured data', () => {
  function page() {
    const editor = makeEditor()
    const g = editor.generateId
    const add = (element) => editor.dispatch({ type: ACTION.elementAdded, pageNumber: 1, element })
    const h = heading(g, 'عنوان الصفحة')
    const p = paragraph(g, 'الفقرة الأولى')
    const f = field(g, 'الاسم', 'أحمد')
    const t = table(g, [['أ', 'ب'], ['ج', 'د']])
    for (const element of [h, p, f, t]) add(element)
    return { editor, h, p, f, t }
  }
  const json = (editor) => JSON.stringify(serializeDocumentPage(editor.state.document, 1))

  test('insert a block between two blocks (the toolbar inserts after the selected one), move it, edit it, delete it, undo and redo', () => {
    const { editor, p } = page()
    const inserted = paragraph(editor.generateId, 'فقرة جديدة')
    editor.dispatch({ type: ACTION.elementAdded, pageNumber: 1, element: inserted, index: 2 }) // after the selected paragraph (index 1)
    assert.deepEqual(texts(editor.page(1)), ['عنوان الصفحة', 'الفقرة الأولى', 'فقرة جديدة', 'الاسم', 'table:2'])
    assert.deepEqual(editor.page(1).elements.map((element) => element.order), [0, 1, 2, 3, 4])

    editor.dispatch({ type: ACTION.elementMoved, pageNumber: 1, elementId: inserted.id, toIndex: 0 })
    assert.equal(editor.page(1).elements[0].id, inserted.id)
    editor.dispatch({ type: ACTION.elementEdited, pageNumber: 1, elementId: inserted.id, patch: { text: 'نص معدّل' } })
    assert.equal(editor.page(1).elements[0].content.text, 'نص معدّل')
    editor.dispatch({ type: ACTION.elementRemoved, pageNumber: 1, elementId: p.id })
    assert.equal(editor.page(1).elements.some((element) => element.id === p.id), false)

    const finalJson = json(editor)
    for (let step = 0; step < 4; step += 1) editor.dispatch({ type: ACTION.undone, pageNumber: 1 })
    assert.deepEqual(texts(editor.page(1)), ['عنوان الصفحة', 'الفقرة الأولى', 'الاسم', 'table:2']) // back to before the insertion
    for (let step = 0; step < 4; step += 1) editor.dispatch({ type: ACTION.redone, pageNumber: 1 })
    assert.equal(json(editor), finalJson)
  })

  test('table cells, rows and columns, and field key and value, are edited in place and stay structured (not HTML)', () => {
    const { editor, t, f } = page()
    editor.dispatch({ type: ACTION.tableCellEdited, pageNumber: 1, elementId: t.id, row: 1, column: 1, text: 'قيمة جديدة' })
    editor.dispatch({ type: ACTION.tableRowAdded, pageNumber: 1, elementId: t.id, index: 2 })
    editor.dispatch({ type: ACTION.tableColumnAdded, pageNumber: 1, elementId: t.id, index: 1 })
    editor.dispatch({ type: ACTION.elementEdited, pageNumber: 1, elementId: f.id, patch: { key: 'الاسم الكامل', value: 'أحمد علي' } })
    const rows = editor.page(1).elements.find((element) => element.id === t.id).content.rows
    assert.equal(rows.length, 3)
    assert.ok(rows.every((row) => row.cells.length === 3))
    assert.equal(rows[1].cells[2].text, 'قيمة جديدة')
    assert.deepEqual(editor.page(1).elements.find((element) => element.id === f.id).content, { key: 'الاسم الكامل', value: 'أحمد علي' })
    editor.dispatch({ type: ACTION.tableRowRemoved, pageNumber: 1, elementId: t.id, index: 2 })
    editor.dispatch({ type: ACTION.tableColumnRemoved, pageNumber: 1, elementId: t.id, index: 1 })
    const after = editor.page(1).elements.find((element) => element.id === t.id).content.rows
    assert.deepEqual(after.map((row) => row.cells.map((cell) => cell.text)), [['أ', 'ب'], ['ج', 'قيمة جديدة']])
    assert.ok(!/<(table|tr|td|p|h\d)\b/i.test(json(editor))) // the canonical data holds no markup
  })

  test('the JSON of the page equals what the editor holds, after every kind of edit (so switching tabs cannot lose or change anything)', () => {
    const { editor, p, t } = page()
    const same = () => {
      const fromEditor = serializeDocumentPage(editor.state.document, 1).pages[0] // what the JSON tab shows
      const reparsed = parseDocumentJson(stringifyDocument(editor.state.document))
      assert.equal(reparsed.ok, true)
      assert.deepEqual(reparsed.document.pages.find((entry) => entry.pageNumber === 1).elements, fromEditor.elements) // the JSON round trip is lossless
      assert.equal(fromEditor.elements.length, editor.page(1).elements.length)
    }
    same()
    editor.dispatch({ type: ACTION.elementEdited, pageNumber: 1, elementId: p.id, patch: { text: 'تعديل' } })
    same()
    editor.dispatch({ type: ACTION.tableCellEdited, pageNumber: 1, elementId: t.id, row: 0, column: 0, text: 'خلية' })
    same()
    editor.dispatch({ type: ACTION.elementMoved, pageNumber: 1, elementId: p.id, toIndex: 3 })
    same()
    editor.dispatch({ type: ACTION.undone, pageNumber: 1 })
    same()
  })

  test('the editing history is per page: editing page 1 never touches page 3 (page switching loses nothing)', () => {
    const { editor, p } = page()
    editor.dispatch({ type: ACTION.pageSelected, pageNumber: 3 })
    const g = editor.generateId
    editor.dispatch({ type: ACTION.elementAdded, pageNumber: 3, element: paragraph(g, 'صفحة ثلاثة') })
    editor.dispatch({ type: ACTION.elementEdited, pageNumber: 1, elementId: p.id, patch: { text: 'تعديل صفحة 1' } })
    editor.dispatch({ type: ACTION.undone, pageNumber: 3 })
    assert.equal(editor.page(3).elements.length, 0)
    assert.equal(editor.page(1).elements.find((element) => element.id === p.id).content.text, 'تعديل صفحة 1') // untouched by the undo on page 3
  })
})
