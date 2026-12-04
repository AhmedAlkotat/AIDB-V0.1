// M1 (final UAT remediation): the Word-like document editor — everything about it that does not need a browser.
//
// The editor is a view of the canonical page: what it may write back is decided by the model (format.js, the validation, the reducer's
// `pageContentEdited`) and by the conversion between the editor's document and the canonical elements (src/editor/convert.js). The real
// typing, pasting, toolbar and layout are exercised in a real browser (scripts/browser-checks/document-editor.check.mjs).

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { EditorState, TextSelection } from 'prosemirror-state'
import { CellSelection } from 'prosemirror-tables'
import { Fragment, Slice } from 'prosemirror-model'
import { ELEMENT_TYPES } from '../src/domain/document/schema.js'
import { buildExportDataset, buildJsonExport, buildSqlExport } from '../src/domain/document/exportScope.js'
import { cleanFormat, findFormatProblems, normalizeMarks } from '../src/domain/document/format.js'
import { createSequentialIdGenerator } from '../src/domain/document/ids.js'
import { editElement, setTableCell } from '../src/domain/document/elementOperations.js'
import { createElement, normalizeOrder } from '../src/domain/document/elements.js'
import { parseDocumentJson, serializeDocument, stringifyDocument } from '../src/domain/document/serialization.js'
import { validateElement } from '../src/domain/document/validation.js'
import { deepClone, deepEqual } from '../src/domain/document/utils.js'
import {
  columnAfter, columnBefore, deleteTopBlock, describeSelection, insertField, insertParagraph, insertTable, moveTopBlock, removeColumn, removeRow, rowAfter, rowBefore,
  setAlign, setBlockKind, setFontSize, toggleBold, toggleItalic, toggleUnderline,
} from '../src/editor/commands.js'
import { elementsToDoc, readBlocks, reconcileElements, uniqueIds } from '../src/editor/convert.js'
import { cleanPastedText, cleanSlice, createPlugins, MAX_TABLE_COLUMNS_STYLED, tableColumnsPlugin } from '../src/editor/plugins.js'
import { NODE, schema } from '../src/editor/schema.js'
import { ACTION } from '../src/state/documentSession/documentReducer.js'
import { makeEditor } from './helpers.js'

const ids = () => createSequentialIdGenerator(5000)
const mark = (type, start, end) => ({ type, start, end })

function sample(g = ids()) {
  const located = { x: 0.1, y: 0.2, width: 0.5, height: 0.1 }
  return normalizeOrder([
    createElement('heading', { id: 'h1', content: { text: 'عنوان الصفحة', level: 2 }, source: { kind: 'ai', details: { model: 'x' } }, location: located, metadata: { confidence: 0.9 } }, { generateId: g }),
    createElement('paragraph', { id: 'p1', content: { text: 'فقرة أولى\nسطر ثان' } }, { generateId: g }),
    createElement('field', { id: 'f1', content: { key: 'رقم المعاملة', value: 'TX-11' } }, { generateId: g }),
    createElement('table', { id: 't1', content: { rows: [['أ', 'ب'], ['ج', 'د']] } }, { generateId: g }),
    createElement('unclassified', { id: 'u1', content: { text: 'ختم', raw: { kind: 'stamp', points: [1, 2] } }, location: located }, { generateId: g }),
  ])
}

// A state on the editor's schema with the editor's plugins; commands run against it without a browser.
function stateOf(elements, g = ids()) {
  return EditorState.create({ schema, doc: elementsToDoc(elements), plugins: createPlugins({ generateId: g, undo: () => {}, redo: () => {} }) })
}
function run(state, command) {
  let next = state
  const applicable = command(state, (transaction) => (next = state.apply(transaction)))
  return { state: next, applicable }
}
// The position inside the text block of the i-th element (or of the cell `cell`), `offset` characters in.
function caretIn(state, index, { cell = 0, part = 0, offset = 0 } = {}) {
  let pos = 0
  for (let i = 0; i < index; i += 1) pos += state.doc.child(i).nodeSize
  const node = state.doc.child(index)
  let inner = pos + 1
  if (node.type === NODE.field) {
    for (let i = 0; i < part; i += 1) inner += node.child(i).nodeSize
    inner += 1
  } else if (node.type === NODE.table) {
    let count = 0
    node.descendants((child, childPos) => {
      if (child.type === NODE.cell) {
        if (count === cell) inner = pos + 1 + childPos + 1
        count += 1
        return false
      }
      return true
    })
  }
  return inner + offset
}
const select = (state, anchor, head = anchor) => state.apply(state.tr.setSelection(TextSelection.create(state.doc, anchor, head)))
const toElements = (state, previous, g = ids()) => reconcileElements(previous, state.doc, { generateId: g })

describe('optional text formatting (format.js): a proposed, backward-compatible extension', () => {
  test('marks are normalised: sorted, clamped to the text, merged when they touch or overlap, and empty ones dropped', () => {
    assert.deepEqual(
      normalizeMarks([mark('italic', 5, 9), mark('bold', 4, 6), mark('bold', 0, 2), mark('bold', 2, 5), mark('underline', 3, 3), mark('bold', 99, 120), mark('nope', 0, 1), { type: 'bold', start: 'a', end: 2 }], 8),
      [mark('bold', 0, 6), mark('italic', 5, 8)],
    )
  })

  test('an empty format is never stored: nothing formatted means NO format key (a document without it is byte-for-byte as before)', () => {
    assert.equal(cleanFormat('text', { align: null, size: null, marks: [] }, { text: 5 }), undefined)
    assert.equal(cleanFormat('text', {}, { text: 5 }), undefined)
    assert.deepEqual(cleanFormat('text', { align: 'center', marks: [mark('bold', 0, 3)] }, { text: 5 }), { align: 'center', marks: [mark('bold', 0, 3)] })
    assert.equal(cleanFormat('cell', { size: 12 }, { text: 5 }), undefined) // a cell has no size
  })

  test('validation: a valid format passes; unknown keys, bad values and marks outside the text are reported (never repaired)', () => {
    const good = createElement('paragraph', { id: 'a', content: { text: 'مرحبا', format: { align: 'justify', size: 14, marks: [mark('bold', 0, 5)] } } })
    assert.equal(validateElement(good).valid, true)
    const bad = (format) => validateElement({ ...good, content: { text: 'مرحبا', format } })
    for (const format of [{ colour: 'red' }, { align: 'left' }, { size: 3 }, { size: 12.5 }, { marks: [mark('bold', 0, 6)] }, { marks: [mark('strike', 0, 2)] }, { marks: [mark('bold', 3, 3)] }, { marks: 'x' }, { marks: [{ type: 'bold', start: 0, end: 2, extra: 1 }] }, 'bold']) {
      assert.equal(bad(format).valid, false, JSON.stringify(format))
    }
    assert.equal(findFormatProblems({ keyMarks: [mark('bold', 0, 99)] }, 'field', { key: 3, value: 3 }).length, 1)
  })

  test('every older document stays valid: content without a format validates exactly as before, and a required key is still required', () => {
    for (const element of sample()) assert.equal(validateElement(element).valid, true, element.type)
    assert.equal(validateElement({ ...sample()[1], content: {} }).valid, false) // `text` is still required
    const withCellFormat = createElement('table', { id: 'tt', content: { rows: [[{ text: 'سلام', format: { align: 'center', marks: [mark('italic', 0, 4)] } }, 'ب']] } })
    assert.equal(validateElement(withCellFormat).valid, true)
    assert.deepEqual(withCellFormat.content.rows[0].cells[0].format, { align: 'center', marks: [mark('italic', 0, 4)] })
    const brokenCell = deepClone(withCellFormat)
    brokenCell.content.rows[0].cells[0].format.marks[0].end = 9
    assert.equal(validateElement(brokenCell).valid, false)
  })

  test('formatting survives JSON: serialise, parse back through full validation, identical (stable ids, order and metadata too)', () => {
    const editor = makeEditor()
    const g = editor.generateId
    const formatted = createElement('paragraph', { content: { text: 'نص غامق ومائل', format: { size: 18, align: 'center', marks: [mark('bold', 0, 3), mark('italic', 4, 8)] } } }, { generateId: g })
    const f = createElement('field', { content: { key: 'الاسم', value: 'أحمد', format: { valueMarks: [mark('underline', 0, 4)] } } }, { generateId: g })
    editor.dispatch({ type: ACTION.elementAdded, pageNumber: 1, element: formatted })
    editor.dispatch({ type: ACTION.elementAdded, pageNumber: 1, element: f })
    const json = stringifyDocument(editor.state.document)
    const parsed = parseDocumentJson(json)
    assert.equal(parsed.ok, true, JSON.stringify(parsed.errors))
    assert.equal(stringifyDocument(parsed.document), json)
    assert.deepEqual(parsed.document.pages[0].elements[0].content.format, formatted.content.format)
    assert.deepEqual(serializeDocument(parsed.document).pages[0].elements.map((element) => element.id), [formatted.id, f.id])
  })

  test('a plain text patch keeps the marks valid for the new text (they are clamped, never left past its end); a format patch is checked', () => {
    const elements = normalizeOrder([createElement('paragraph', { id: 'p', content: { text: 'abcdef', format: { align: 'end', marks: [mark('bold', 1, 6)] } } })])
    const shorter = editElement(elements, 'p', { text: 'abc' })
    assert.deepEqual(shorter[0].content.format, { align: 'end', marks: [mark('bold', 1, 3)] })
    assert.equal(editElement(elements, 'p', { text: '' })[0].content.format.marks, undefined)
    assert.equal(editElement(elements, 'p', { format: undefined })[0].content.format, undefined)
    assert.throws(() => editElement(elements, 'p', { format: { marks: [mark('bold', 0, 40)] } }), (error) => error.code === 'INVALID_CONTENT')
    const grid = normalizeOrder([createElement('table', { id: 't', content: { rows: [[{ text: 'abcd', format: { marks: [mark('bold', 0, 4)] } }]] } })])
    const edited = setTableCell(grid, 't', { row: 0, column: 0, text: 'ab' })
    assert.deepEqual(edited[0].content.rows[0].cells[0].format, { marks: [mark('bold', 0, 2)] })
  })
})

describe('canonical -> editor -> canonical is lossless', () => {
  test('an untouched page comes back as the SAME array and the same element objects (so "nothing changed" is detectable)', () => {
    const elements = sample()
    assert.equal(reconcileElements(elements, elementsToDoc(elements)), elements)
  })

  test('formatted content round-trips exactly, line breaks and marks across them included', () => {
    const g = ids()
    const elements = normalizeOrder([
      createElement('paragraph', { id: 'p', content: { text: 'سطر أول\nسطر ثان', format: { size: 20, align: 'center', marks: [mark('bold', 2, 11), mark('underline', 0, 4)] } } }, { generateId: g }),
      createElement('heading', { id: 'h', content: { text: 'عنوان', level: 3, format: { marks: [mark('italic', 0, 5)] } } }, { generateId: g }),
      createElement('field', { id: 'f', content: { key: 'ك', value: 'قيمة\nثانية', format: { align: 'end', keyMarks: [mark('bold', 0, 1)], valueMarks: [mark('italic', 3, 7)] } } }, { generateId: g }),
      createElement('table', { id: 't', content: { rows: [[{ text: 'خلية', format: { align: 'center', marks: [mark('bold', 0, 2)] } }, 'ب'], ['ج', { text: 'x\ny', format: { marks: [mark('underline', 0, 3)] } }]] } }, { generateId: g }),
    ])
    const back = reconcileElements(elements, elementsToDoc(elements))
    assert.equal(back, elements)
    // and rebuilt from nothing but the JSON (no object identity to lean on)
    const fresh = JSON.parse(JSON.stringify(elements))
    assert.equal(deepEqual(reconcileElements(fresh, elementsToDoc(fresh)), fresh), true)
  })

  test('the text of every element is exactly the extracted text (formatting never alters words, spaces, digits or diacritics)', () => {
    const text = '  الْعَرَبِيَّةُ ٢٠٢٦  two  spaces‏ RTL‎ mark  '
    const elements = normalizeOrder([createElement('paragraph', { id: 'p', content: { text } })])
    let state = stateOf(elements)
    state = select(state, 1, state.doc.child(0).content.size + 1)
    for (const command of [toggleBold, toggleItalic, toggleUnderline, setAlign('center'), setFontSize(24)]) state = run(state, command).state
    const next = toElements(state, elements)
    assert.equal(next[0].content.text, text)
    // (like every word processor, a mark added over a selection skips the spaces at its edges; the text itself is untouched)
    const start = text.length - text.trimStart().length
    const end = text.trimEnd().length
    assert.deepEqual(next[0].content.format, { align: 'center', size: 24, marks: [mark('bold', start, end), mark('italic', start, end), mark('underline', start, end)] })
    // and removing it all brings back the original element exactly (no leftover empty format)
    for (const command of [toggleBold, toggleItalic, toggleUnderline, setAlign('start'), setFontSize(null)]) state = run(state, command).state
    assert.equal(toElements(state, elements), elements)
  })

  test('what is typed changes only the text: id, order, source, coordinates, metadata and the unclassified raw data stay', () => {
    const elements = sample()
    let state = stateOf(elements)
    state = run(select(state, caretIn(state, 0, { offset: 5 })), (s, d) => d(s.tr.insertText('XYZ'))).state
    state = run(select(state, caretIn(state, 4, { offset: 1 })), (s, d) => d(s.tr.insertText('!'))).state
    const next = toElements(state, elements)
    assert.equal(next[0].content.text, 'عنوانXYZ الصفحة')
    assert.equal(next[4].content.text, 'خ!تم')
    for (const index of [0, 4]) {
      assert.equal(next[index].id, elements[index].id)
      assert.equal(next[index].order, index)
      assert.deepEqual(next[index].source, elements[index].source)
      assert.deepEqual(next[index].location, elements[index].location)
      assert.deepEqual(next[index].metadata, elements[index].metadata)
    }
    assert.deepEqual(next[4].content.raw, { kind: 'stamp', points: [1, 2] })
    assert.equal(next[1], elements[1]) // untouched elements are the very same objects
    assert.equal(next[3], elements[3])
  })

  test('a new block is a manual element with a fresh id; a split paragraph keeps the id on its first half; a pasted copy never takes the id of the original', () => {
    const elements = sample()
    let state = stateOf(elements)
    state = run(select(state, caretIn(state, 1, { offset: 4 })), (s, d) => d(s.tr.split(s.selection.from))).state
    assert.equal(state.doc.childCount, 6)
    const ids1 = [...Array(state.doc.childCount).keys()].map((i) => state.doc.child(i).attrs.id)
    assert.equal(new Set(ids1).size, 6) // the id plugin reissued the duplicate at once
    assert.equal(ids1[1], 'p1')
    const next = toElements(state, elements)
    assert.deepEqual(next.map((element) => element.order), [0, 1, 2, 3, 4, 5])
    assert.equal(next[1].id, 'p1')
    assert.equal(next[1].content.text, 'فقرة')
    assert.equal(next[2].content.text, ' أولى\nسطر ثان')
    assert.equal(next[2].source.kind, 'manual')
    assert.equal(next[2].location, null)
    // a pasted slice has its ids stripped (cleanSlice), so a copy can never steal the original's id
    const copy = cleanSlice(new Slice(Fragment.from(state.doc.child(0)), 0, 0))
    assert.equal(copy.content.child(0).attrs.id, null)
  })

  test('duplicate ids anywhere (rows, cells included) are reissued; the first holder keeps its id', () => {
    const blocks = uniqueIds([{ type: 'paragraph', id: 'x' }, { type: 'paragraph', id: 'x' }, { type: 'table', id: 'x', rows: [{ id: 'r', cells: [{ id: 'c' }, { id: 'c' }] }, { id: 'r', cells: [{ id: null }] }] }], ids())
    const all = [blocks[0].id, blocks[1].id, blocks[2].id, ...blocks[2].rows.flatMap((row) => [row.id, ...row.cells.map((cell) => cell.id)])]
    assert.equal(new Set(all).size, all.length)
    assert.equal(blocks[0].id, 'x')
  })

  test('deleting a block removes exactly that element; the others keep their ids and the order is renumbered', () => {
    const elements = sample()
    let state = stateOf(elements)
    state = run(select(state, caretIn(state, 2)), deleteTopBlock()).state
    const next = toElements(state, elements)
    assert.deepEqual(next.map((element) => element.id), ['h1', 'p1', 't1', 'u1'])
    assert.deepEqual(next.map((element) => element.order), [0, 1, 2, 3])
  })

  test('moving a block keeps its id and everything it carries (the AI coordinates move with it, are not recomputed)', () => {
    const elements = sample()
    let state = stateOf(elements)
    state = run(select(state, caretIn(state, 0)), moveTopBlock(1)).state
    const next = toElements(state, elements)
    assert.deepEqual(next.map((element) => element.id), ['p1', 'h1', 'f1', 't1', 'u1'])
    assert.deepEqual(next[1].location, elements[0].location)
    assert.deepEqual(next[1].source, elements[0].source)
    assert.equal(run(select(state, caretIn(state, 0)), moveTopBlock(-1)).applicable, false)
  })

  test('paragraph <-> heading uses the model\'s own conversion (the level is remembered), keeps the id and the formatting, and nothing else can be converted by the editor', () => {
    const elements = sample()
    let state = stateOf(elements)
    state = run(select(state, caretIn(state, 1)), setBlockKind('heading', 4)).state
    let next = toElements(state, elements)
    assert.equal(next[1].type, 'heading')
    assert.equal(next[1].content.level, 4)
    assert.equal(next[1].id, 'p1')
    assert.equal(next[1].content.text, elements[1].content.text)
    state = run(select(state, caretIn(state, 1)), setBlockKind('paragraph')).state
    next = toElements(state, elements)
    assert.equal(next[1].type, 'paragraph')
    assert.equal(next[1].content.text, elements[1].content.text)
    // a field, a table and unclassified content are not text blocks: the style command refuses them
    assert.equal(run(select(state, caretIn(state, 2)), setBlockKind('heading', 1)).applicable, false)
    assert.equal(run(select(state, caretIn(state, 3)), setBlockKind('heading', 1)).applicable, false)
    assert.equal(run(select(state, caretIn(state, 4)), setBlockKind('heading', 1)).applicable, false)
  })
})

describe('tables and fields inside the document', () => {
  test('a key-value field keeps its key and value apart; formatting the field marks key and value separately', () => {
    const elements = sample()
    let state = stateOf(elements)
    state = select(state, caretIn(state, 2, { part: 0 }), caretIn(state, 2, { part: 0, offset: 5 }))
    state = run(state, toggleBold).state
    state = select(state, caretIn(state, 2, { part: 1 }), caretIn(state, 2, { part: 1, offset: 2 }))
    state = run(state, toggleItalic).state
    state = run(state, setAlign('center')).state
    const next = toElements(state, elements)
    assert.equal(next[2].content.key, 'رقم المعاملة')
    assert.equal(next[2].content.value, 'TX-11')
    assert.deepEqual(next[2].content.format, { align: 'center', keyMarks: [mark('bold', 0, 5)], valueMarks: [mark('italic', 0, 2)] })
  })

  test('inserting a field adds an empty key + value after the block under the caret, as a manual element', () => {
    const elements = sample()
    let state = stateOf(elements)
    state = run(select(state, caretIn(state, 1)), insertField()).state
    const next = toElements(state, elements)
    assert.equal(next.length, 6)
    assert.equal(next[2].type, 'field')
    assert.deepEqual([next[2].content.key, next[2].content.value], ['', ''])
    assert.equal(next[2].source.kind, 'manual')
    assert.equal(next[1], elements[1])
  })

  test('inserting a paragraph / a table goes after the block under the caret (at the end when nothing is selected)', () => {
    const elements = sample()
    let state = stateOf(elements)
    state = run(select(state, caretIn(state, 0)), insertParagraph()).state
    state = run(state, insertTable(2, 3)).state
    const next = toElements(state, elements)
    assert.deepEqual(next.map((element) => element.type), ['heading', 'paragraph', 'table', 'paragraph', 'field', 'table', 'unclassified'])
    assert.equal(next[2].content.rows.length, 2)
    assert.equal(next[2].content.rows[0].cells.length, 3)
    assert.ok(next[2].content.rows.every((row) => row.cells.every((cell) => cell.text === '')))
  })

  test('rows and columns are added and removed next to the caret; ids of the others are stable; the last row / column cannot go', () => {
    const elements = sample()
    let state = stateOf(elements)
    const rowIds = elements[3].content.rows.map((row) => row.id)
    const cellIds = elements[3].content.rows.flatMap((row) => row.cells.map((cell) => cell.id))
    state = select(state, caretIn(state, 3, { cell: 0 }))
    state = run(state, rowAfter).state
    state = run(state, columnAfter).state
    let next = toElements(state, elements)
    const grid = next[3].content.rows
    assert.deepEqual([grid.length, grid[0].cells.length], [3, 3])
    assert.ok(grid.every((row) => row.cells.length === 3))
    assert.deepEqual([grid[0].id, grid[2].id], [rowIds[0], rowIds[1]]) // the new row is second
    for (const id of cellIds) assert.ok(grid.some((row) => row.cells.some((cell) => cell.id === id)), id)
    const everyId = grid.flatMap((row) => [row.id, ...row.cells.map((cell) => cell.id)])
    assert.equal(new Set(everyId).size, everyId.length)
    // before variants, and deletion
    state = run(state, rowBefore).state
    state = run(state, columnBefore).state
    assert.deepEqual([toElements(state, elements)[3].content.rows.length, toElements(state, elements)[3].content.rows[0].cells.length], [4, 4])
    state = run(state, removeRow).state
    state = run(state, removeColumn).state
    next = toElements(state, elements)
    assert.deepEqual([next[3].content.rows.length, next[3].content.rows[0].cells.length], [3, 3])
    assert.equal(validateElement(next[3], { index: 3 }).valid, true)
    // a 1x1 table cannot lose its last row or column
    const single = normalizeOrder([createElement('table', { id: 's', content: { rows: [['x']] } })])
    const one = select(stateOf(single), caretIn(stateOf(single), 0))
    assert.equal(run(one, removeRow).applicable, false)
    assert.equal(run(one, removeColumn).applicable, false)
  })

  test('selecting several cells formats them all; alignment is per cell, size is not offered in a cell', () => {
    const elements = sample()
    let state = stateOf(elements)
    const first = caretIn(state, 3, { cell: 0 }) - 1
    const last = caretIn(state, 3, { cell: 3 }) - 1
    state = state.apply(state.tr.setSelection(CellSelection.create(state.doc, first, last)))
    state = run(state, toggleBold).state
    state = run(state, setAlign('center')).state
    assert.equal(run(state, setFontSize(24)).applicable, false)
    const next = toElements(state, elements)
    // empty-text cells carry no marks, but the cells' text is unchanged and their alignment is stored
    assert.ok(next[3].content.rows.every((row) => row.cells.every((cell) => cell.format?.align === 'center')))
    assert.deepEqual(next[3].content.rows.map((row) => row.cells.map((cell) => cell.text)), [['أ', 'ب'], ['ج', 'د']])
    assert.ok(next[3].content.rows.every((row) => row.cells.every((cell) => cell.format.marks.length === 1)))
  })

  test('every table carries its CURRENT column count as a decoration (so a wide table can scroll instead of squeezing its text)', () => {
    const elements = sample()
    let state = stateOf(elements)
    const cols = (current) => {
      const set = tableColumnsPlugin().props.decorations(current)
      return set.find().map((decoration) => decoration.type.attrs['data-cols'])
    }
    assert.deepEqual(cols(state), ['2'])
    state = select(state, caretIn(state, 3, { cell: 0 }))
    state = run(state, columnAfter).state
    state = run(state, columnAfter).state
    assert.deepEqual(cols(state), ['4'])
    assert.equal(tableColumnsPlugin().props.decorations(stateOf(normalizeOrder([createElement('paragraph', { id: 'p', content: { text: 'x' } })]))), null)
  })

  test('the toolbar reads the selection: marks, alignment, size, block kind, table context', () => {
    const elements = normalizeOrder([
      createElement('heading', { id: 'h', content: { text: 'عنوان', level: 3, format: { align: 'center', size: 24, marks: [mark('bold', 0, 5)] } } }),
      createElement('table', { id: 't', content: { rows: [['a']] } }),
    ])
    let state = stateOf(elements)
    state = select(state, caretIn(state, 0, { offset: 2 }))
    let info = describeSelection(state)
    assert.deepEqual([info.bold, info.italic, info.underline, info.align, info.size, info.blockKind, info.inTable], [true, false, false, 'center', 24, 'heading3', false])
    assert.deepEqual([info.top.id, info.top.index, info.count], ['h', 0, 2])
    state = select(state, caretIn(state, 1))
    info = describeSelection(state)
    assert.deepEqual([info.inTable, info.blockKind, info.canSize, info.canFormat], [true, null, false, true])
  })
})

describe('safe paste and the schema', () => {
  test('control characters are removed from pasted text; Arabic, digits, RTL marks and joiners are kept', () => {
    assert.equal(cleanPastedText('a\u0000b\u0007c\u001bd\u007fe'), 'abcde')
    const keep = 'نص‏ ‍‌ ٢٠٢٦\tx\ny'
    assert.equal(cleanPastedText(keep), keep)
  })

  test('a pasted slice loses every id (and the raw flag), keeps the text and the marks, and drops text that was only control characters', () => {
    const para = NODE.paragraph.create({ id: 'keep-me', align: 'center' }, [schema.text('نص\u0000 غامق', [schema.marks.bold.create()])])
    const raw = NODE.unclassified.create({ id: 'u', raw: true }, schema.text('ختم'))
    const empty = NODE.paragraph.create({ id: 'e' }, schema.text('\u0001\u0002'))
    const slice = cleanSlice(new Slice(Fragment.fromArray([para, raw, empty]), 0, 0))
    const [a, b, c] = [slice.content.child(0), slice.content.child(1), slice.content.child(2)]
    assert.equal(a.attrs.id, null)
    assert.equal(a.attrs.align, 'center')
    assert.equal(a.textContent, 'نص غامق')
    assert.equal(a.firstChild.marks[0].type, schema.marks.bold)
    assert.deepEqual([b.attrs.id, b.attrs.raw], [null, false])
    assert.equal(c.content.size, 0)
  })

  test('the vocabulary is closed: no link, image, script, style, list, quote or code node or mark exists to be pasted into the document', () => {
    assert.deepEqual(Object.keys(schema.nodes).sort(), ['doc', 'field', 'field_key', 'field_value', 'hard_break', 'heading', 'paragraph', 'table', 'table_cell', 'table_header', 'table_row', 'text', 'unclassified'])
    assert.deepEqual(Object.keys(schema.marks).sort(), ['bold', 'italic', 'underline'])
  })

  test('pasted table cells can never carry a span (the canonical table is a plain grid): the parse rule forces spans to 1', () => {
    const rule = schema.nodes.table_cell.spec.parseDOM
    const fake = { style: {} }
    for (const entry of rule) assert.deepEqual([entry.getAttrs(fake).colspan, entry.getAttrs(fake).rowspan, entry.getAttrs(fake).id], [1, 1, null])
    assert.deepEqual(schema.nodes.table_header.spec.parseDOM, [])
  })

  test('the editor document an AI result becomes is always a valid canonical page again (every element passes validation)', () => {
    const elements = sample()
    const blocks = readBlocks(elementsToDoc(elements))
    assert.deepEqual(blocks.map((block) => block.type), ['heading', 'paragraph', 'field', 'table', 'unclassified'])
    for (const element of reconcileElements([], elementsToDoc(elements))) assert.equal(validateElement(element).valid, true)
    assert.deepEqual(Object.values(ELEMENT_TYPES).sort(), ['field', 'heading', 'paragraph', 'table', 'unclassified'])
  })
})

describe('the reducer accepts the editor\'s page as ONE undoable edit, and guards what an editor must not touch', () => {
  function page() {
    const editor = makeEditor()
    const elements = sample(editor.generateId)
    for (const element of elements) editor.dispatch({ type: ACTION.elementAdded, pageNumber: 1, element: { ...element, id: `${element.id}` } })
    return { editor, current: () => editor.page(1).elements }
  }

  test('an edit is applied, invalidates the page review, and undo / redo restore it exactly', () => {
    const { editor, current } = page()
    const before = current()
    const next = before.map((element, index) => (index === 1 ? { ...element, content: { ...element.content, text: 'نص جديد', format: { marks: [mark('bold', 0, 3)] } } } : element))
    editor.dispatch({ type: ACTION.pageContentEdited, pageNumber: 1, elements: next })
    assert.equal(editor.state.lastError, null)
    assert.equal(current()[1].content.text, 'نص جديد')
    editor.dispatch({ type: ACTION.undone, pageNumber: 1 })
    assert.deepEqual(current(), before)
    editor.dispatch({ type: ACTION.redone, pageNumber: 1 })
    assert.equal(current()[1].content.format.marks[0].type, 'bold')
  })

  test('an edit that changes nothing is not an edit: same state, no history entry', () => {
    const { editor, current } = page()
    const state = editor.state
    editor.dispatch({ type: ACTION.pageContentEdited, pageNumber: 1, elements: current() })
    editor.dispatch({ type: ACTION.pageContentEdited, pageNumber: 1, elements: deepClone(current()) })
    assert.equal(editor.state.document, state.document)
    assert.equal(editor.state.histories[1].undo.length, state.histories[1].undo.length)
  })

  test('refused: changing the coordinates, the source, the metadata or the raw data of an element that is still there', () => {
    const { editor, current } = page()
    const tamper = (index, patch) => current().map((element, i) => (i === index ? { ...element, ...patch } : element))
    const base = editor.state.document
    for (const proposed of [
      tamper(0, { location: { x: 0.9, y: 0.9, width: 0.1, height: 0.1 } }),
      tamper(0, { location: null }),
      tamper(0, { source: { kind: 'manual', details: {} } }),
      tamper(0, { metadata: { confidence: 0.1 } }),
      current().map((element, i) => (i === 4 ? { ...element, content: { ...element.content, raw: null } } : element)),
    ]) {
      editor.dispatch({ type: ACTION.pageContentEdited, pageNumber: 1, elements: proposed })
      assert.equal(editor.state.lastError?.code, 'INVALID_ELEMENT')
      assert.equal(editor.state.document, base)
    }
  })

  test('refused: an invalid element (a mark past the text, an unknown key), a duplicated id, or something that is not an element list', () => {
    const { editor, current } = page()
    const base = editor.state.document
    const withContent = (patch) => current().map((element, i) => (i === 1 ? { ...element, content: { ...element.content, ...patch } } : element))
    editor.dispatch({ type: ACTION.pageContentEdited, pageNumber: 1, elements: withContent({ format: { marks: [mark('bold', 0, 999)] } }) })
    assert.equal(editor.state.lastError.code, 'INVALID_ELEMENT')
    editor.dispatch({ type: ACTION.pageContentEdited, pageNumber: 1, elements: withContent({ html: '<script>' }) })
    assert.equal(editor.state.lastError.code, 'INVALID_ELEMENT')
    editor.dispatch({ type: ACTION.pageContentEdited, pageNumber: 1, elements: [current()[0], { ...current()[1], id: current()[0].id }] })
    assert.equal(editor.state.lastError.code, 'DUPLICATE_ID')
    editor.dispatch({ type: ACTION.pageContentEdited, pageNumber: 1, elements: 'x' })
    assert.equal(editor.state.lastError.code, 'INVALID_ELEMENT')
    assert.equal(editor.state.document, base)
  })

  test('elements may be added, removed and reordered; the order is renumbered and ids elsewhere on the document are protected', () => {
    const { editor, current } = page()
    const added = createElement('paragraph', { id: 'new-one', content: { text: 'جديد' } })
    const reordered = [current()[2], added, ...current().filter((element, i) => i !== 2 && i !== 4)]
    editor.dispatch({ type: ACTION.pageContentEdited, pageNumber: 1, elements: reordered })
    assert.equal(editor.state.lastError, null)
    assert.deepEqual(current().map((element) => element.id), [reordered[0].id, 'new-one', ...reordered.slice(2).map((element) => element.id)])
    assert.deepEqual(current().map((element) => element.order), [0, 1, 2, 3, 4])
    // an id used on ANOTHER page is refused
    const other = editor.page(3).elements
    assert.equal(other.length, 0)
    editor.dispatch({ type: ACTION.pageContentEdited, pageNumber: 3, elements: [createElement('paragraph', { id: 'new-one', content: { text: 'x' } })] })
    assert.equal(editor.state.lastError.code, 'DUPLICATE_ID')
  })
})

describe('exports stay compatible with formatted content', () => {
  const formattedPage = () => ({
    pageNumber: 1,
    processing: { status: 'succeeded' },
    review: { status: 'reviewed' },
    elements: [
      { id: 'a', type: 'paragraph', order: 0, content: { text: 'نص غامق', format: { align: 'center', size: 18, marks: [mark('bold', 0, 3)] } }, source: { kind: 'ai', details: {} }, location: null, metadata: {} },
      { id: 'b', type: 'field', order: 1, content: { key: 'الاسم', value: 'أحمد', format: { valueMarks: [mark('italic', 0, 2)] } }, source: { kind: 'manual', details: {} }, location: null, metadata: {} },
      { id: 'c', type: 'table', order: 2, content: { rows: [{ id: 'r', cells: [{ id: 'c1', text: 'خلية', format: { align: 'end' } }] }] }, source: { kind: 'manual', details: {} }, location: null, metadata: {} },
    ],
  })
  const snapshot = () => ({ file: { name: 'x.pdf', totalPages: 1 }, selectedPages: [1], pages: [formattedPage()] })

  test('JSON export: the plain text is unchanged and the optional format travels inside content (the internal source never does)', () => {
    const dataset = buildExportDataset(snapshot())
    const parsed = JSON.parse(buildJsonExport(dataset, { version: 2 }))
    const [paragraph, field, table] = parsed.pages[0].elements
    assert.equal(paragraph.content.text, 'نص غامق')
    assert.deepEqual(paragraph.content.format, { align: 'center', size: 18, marks: [mark('bold', 0, 3)] })
    assert.equal(field.content.value, 'أحمد')
    assert.equal(table.content.rows[0].cells[0].text, 'خلية')
    assert.deepEqual(field.content.format, { valueMarks: [mark('italic', 0, 2)] })
    assert.deepEqual(table.content.rows[0].cells[0].format, { align: 'end' })
    assert.equal(JSON.stringify(parsed).includes('"source"'), false)
  })

  test('SQL export: builds, deterministic, plain text in the text columns and the complete content (format included) in the JSONB column', () => {
    const dataset = buildExportDataset(snapshot())
    const sql = buildSqlExport(dataset, { version: 2 })
    assert.equal(buildSqlExport(dataset, { version: 2 }), sql)
    assert.ok(sql.includes('نص غامق'))
    assert.ok(sql.includes('"marks"'), 'the canonical content is kept whole')
  })

  test('a page without any format exports exactly as before (no format key appears anywhere)', () => {
    const plain = snapshot()
    for (const element of plain.pages[0].elements) delete element.content.format
    plain.pages[0].elements[2].content.rows[0].cells[0] = { id: 'c1', text: 'خلية' }
    assert.equal(buildJsonExport(buildExportDataset(plain)).includes('format'), false)
    assert.equal(buildSqlExport(buildExportDataset(plain), { version: 1 }).includes('"format"'), false)
  })
})

describe('wide tables (more than 40 columns) keep a readable minimum column width and scroll sideways', () => {
  test('editor.css has a minimum-width rule for every column count the plugin can report, and the plugin clamps to that range', async () => {
    const { readFileSync } = await import('node:fs')
    const css = readFileSync('src/styles/editor.css', 'utf8')
    for (const cols of [1, 40, 41, 64, 120, MAX_TABLE_COLUMNS_STYLED]) {
      assert.ok(css.includes(`.doc-table[data-cols='${cols}'] > tbody { min-inline-size: calc(${cols} * var(--doc-cell-min)); }`), `columns ${cols}`)
    }
    const row = () => Array.from({ length: 250 }, () => '')
    const state = stateOf(normalizeOrder([createElement('table', { id: 'wide', content: { rows: [row(), row()] } })]))
    const set = tableColumnsPlugin().props.decorations(state)
    assert.deepEqual(set.find().map((decoration) => decoration.type.attrs['data-cols']), [String(MAX_TABLE_COLUMNS_STYLED)])
  })
})
