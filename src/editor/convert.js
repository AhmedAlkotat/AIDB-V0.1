// Conversions between the canonical page elements and the editor's document (M1). Both directions are pure (no DOM).
//
//   elementsToDoc(elements)            canonical elements -> editor document (what the editor shows)
//   reconcileElements(prev, doc, ...)  editor document -> canonical elements (what is saved), STARTING FROM the elements it replaces
//
// The canonical elements are the source of truth; the editor document is a working copy of them. Reconciling never rebuilds an element
// from scratch when it can update the one it came from: an element found by its id keeps its identity (the same object when nothing
// changed), `source`, `location`, `metadata` and unclassified `raw` data, and only its text, level and optional `format` are taken from the
// editor. That is what keeps ids, reading order, coordinates and AI provenance stable however much is typed. A block the editor
// created has no id yet (it gets one when it is committed) and becomes a manual element.

import { cleanFormat, TEXT_MARKS } from '../domain/document/format.js'
import { normalizeOrder } from '../domain/document/elements.js'
import { createElement } from '../domain/document/elements.js'
import { planConversion } from '../domain/document/conversion.js'
import { generateId as defaultGenerateId } from '../domain/document/ids.js'
import { deepEqual } from '../domain/document/utils.js'
import { MARK, schema } from './schema.js'

// ---------------------------------------------------------------------------------------------------------------------------------
// canonical -> document

// Splits `text` at line breaks and at every mark boundary and builds the inline nodes. "\n" is a hard break; offsets (the marks') count it
// as one character, exactly like the string does.
function inlineNodes(text, marks = []) {
  if (text === '') return []
  const cuts = new Set([0, text.length])
  for (const mark of marks) {
    cuts.add(mark.start)
    cuts.add(mark.end)
  }
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '\n') {
      cuts.add(index)
      cuts.add(index + 1)
    }
  }
  const points = [...cuts].filter((point) => point >= 0 && point <= text.length).sort((a, b) => a - b)
  const nodes = []
  for (let index = 0; index < points.length - 1; index += 1) {
    const start = points[index]
    const end = points[index + 1]
    const piece = text.slice(start, end)
    // A mark that covers a line break covers the break too (so the editor's reading of the text gives the same ranges back).
    const active = marks.filter((mark) => mark.start <= start && mark.end >= end).map((mark) => MARK[mark.type].create())
    nodes.push(piece === '\n' ? schema.nodes.hard_break.create(null, null, active) : schema.text(piece, active))
  }
  return nodes
}

const blockAttrs = (element, extra = {}) => ({
  id: element.id,
  align: element.content.format?.align ?? null,
  size: element.content.format?.size ?? null,
  ...extra,
})

function cellNode(cell) {
  return schema.nodes.table_cell.create({ id: cell.id, align: cell.format?.align ?? null }, inlineNodes(cell.text, cell.format?.marks))
}

function elementToNode(element) {
  const { content } = element
  switch (element.type) {
    case 'heading':
      return schema.nodes.heading.create(blockAttrs(element, { level: content.level }), inlineNodes(content.text, content.format?.marks))
    case 'paragraph':
      return schema.nodes.paragraph.create(blockAttrs(element), inlineNodes(content.text, content.format?.marks))
    case 'unclassified':
      return schema.nodes.unclassified.create(blockAttrs(element, { raw: content.raw !== null }), inlineNodes(content.text, content.format?.marks))
    case 'field':
      return schema.nodes.field.create(blockAttrs(element), [
        schema.nodes.field_key.create(null, inlineNodes(content.key, content.format?.keyMarks)),
        schema.nodes.field_value.create(null, inlineNodes(content.value, content.format?.valueMarks)),
      ])
    case 'table':
      return schema.nodes.table.create(
        { id: element.id },
        content.rows.map((row) => schema.nodes.table_row.create({ id: row.id }, row.cells.map(cellNode))),
      )
    default:
      throw new Error(`Unsupported element type "${element.type}".`)
  }
}

export function elementsToDoc(elements) {
  return schema.nodes.doc.create(null, elements.map(elementToNode))
}

// ---------------------------------------------------------------------------------------------------------------------------------
// document -> canonical

// The text of an inline container and its marks as ranges over that text (hard break = "\n").
export function readInline(node) {
  let text = ''
  const open = new Map() // mark type -> start offset
  const marks = []
  const close = (type, end) => {
    marks.push({ type, start: open.get(type), end })
    open.delete(type)
  }
  node.forEach((child) => {
    const types = new Set(child.marks.map((mark) => TEXT_MARKS.find((type) => MARK[type] === mark.type)).filter(Boolean))
    for (const type of [...open.keys()]) if (!types.has(type)) close(type, text.length)
    for (const type of types) if (!open.has(type)) open.set(type, text.length)
    text += child.isText ? child.text : '\n'
  })
  for (const type of [...open.keys()]) close(type, text.length)
  return { text, marks }
}

function formatOf(kind, blockAttrs, lengths, marks) {
  return cleanFormat(kind, { align: blockAttrs.align, size: blockAttrs.size, ...marks }, lengths)
}

// Reads the editor's blocks as plain data: [{ node type, id, ... }] — what the reconcile step needs, nothing of ProseMirror.
export function readBlocks(doc) {
  const blocks = []
  doc.forEach((node) => {
    const attrs = node.attrs
    switch (node.type.name) {
      case 'heading':
      case 'paragraph':
      case 'unclassified': {
        const { text, marks } = readInline(node)
        blocks.push({
          type: node.type.name,
          id: attrs.id,
          text,
          level: attrs.level,
          format: formatOf('text', attrs, { text: text.length }, { marks }),
        })
        break
      }
      case 'field': {
        const key = readInline(node.child(0))
        const value = readInline(node.child(1))
        blocks.push({
          type: 'field',
          id: attrs.id,
          key: key.text,
          value: value.text,
          format: formatOf('field', attrs, { key: key.text.length, value: value.text.length }, { keyMarks: key.marks, valueMarks: value.marks }),
        })
        break
      }
      case 'table': {
        const rows = []
        node.forEach((row) => {
          const cells = []
          row.forEach((cell) => {
            const { text, marks } = readInline(cell)
            cells.push({ id: cell.attrs.id, text, format: cleanFormat('cell', { align: cell.attrs.align, marks }, { text: text.length }) })
          })
          rows.push({ id: row.attrs.id, cells })
        })
        blocks.push({ type: 'table', id: attrs.id, rows })
        break
      }
      default:
        break
    }
  })
  return blocks
}

// Gives every block, row and cell an id that is not used twice. `reserved` ids (already taken elsewhere on the page or document) are
// avoided. The first holder of an id keeps it; the others (a split paragraph, a pasted copy, a row added in the editor) get new ones.
export function uniqueIds(blocks, generateId = defaultGenerateId, reserved = new Set()) {
  const seen = new Set(reserved)
  const claim = (id, prefix) => {
    let value = id
    if (typeof value !== 'string' || value === '' || seen.has(value)) value = generateId(prefix)
    while (seen.has(value)) value = generateId(prefix)
    seen.add(value)
    return value
  }
  return blocks.map((block) => {
    const id = claim(block.id, 'el')
    if (block.type !== 'table') return { ...block, id }
    return {
      ...block,
      id,
      rows: block.rows.map((row) => ({ ...row, id: claim(row.id, 'row'), cells: row.cells.map((cell) => ({ ...cell, id: claim(cell.id, 'cell') })) })),
    }
  })
}

const withFormat = (content, format) => {
  const { format: _previous, ...rest } = content
  return format === undefined ? rest : { ...rest, format }
}

function tableRows(block, old) {
  const rows = block.rows.map((row) => ({
    id: row.id,
    cells: row.cells.map((cell) => (cell.format === undefined ? { id: cell.id, text: cell.text } : { id: cell.id, text: cell.text, format: cell.format })),
  }))
  // Keep the old row and cell objects when nothing changed in them (identity is what lets the reducer see "no change").
  if (old) {
    return rows.map((row) => {
      const before = old.content.rows.find((candidate) => candidate.id === row.id)
      if (!before) return row
      const cells = row.cells.map((cell) => {
        const previous = before.cells.find((candidate) => candidate.id === cell.id)
        return previous && deepEqual(previous, cell) ? previous : cell
      })
      return deepEqual(before, { id: row.id, cells }) ? before : { ...row, cells }
    })
  }
  return rows
}

// What the content of one block says, in the canonical shape of `type`.
function contentOf(block, old) {
  switch (block.type) {
    case 'heading':
      return withFormat({ ...(old?.type === 'heading' ? old.content : {}), text: block.text, level: block.level }, block.format)
    case 'paragraph':
      return withFormat({ ...(old?.type === 'paragraph' ? old.content : {}), text: block.text }, block.format)
    case 'unclassified':
      return withFormat({ raw: null, ...(old?.type === 'unclassified' ? old.content : {}), text: block.text }, block.format)
    case 'field':
      return withFormat({ ...(old?.type === 'field' ? old.content : {}), key: block.key, value: block.value }, block.format)
    default:
      return { rows: tableRows(block, old?.type === 'table' ? old : null) }
  }
}

// An element of the type the editor shows, from the one with the same id (or from nothing).
function elementOf(block, old, generateId) {
  if (!old) return createElement(block.type, { id: block.id, content: contentOf(block, null) }, { generateId })
  // The editor can turn a heading into a paragraph and back (the toolbar). The conversion is the model's own (it remembers the heading level
  // in `metadata`, so converting there and back loses nothing); the text and format are then the editor's.
  let base = old
  if (old.type !== block.type) {
    try {
      base = planConversion(old, block.type, { generateId }).preview
    } catch {
      base = { ...old, type: block.type }
    }
  }
  const content = contentOf(block, base)
  const same = base === old && deepEqual(content, old.content)
  return same ? old : { ...base, content }
}

// The page's elements after the editor's edit, built from `previous`. Returns `previous` itself (same array) when nothing changed.
// `reserved` = ids used elsewhere in the document that new ids must avoid.
export function reconcileElements(previous, doc, { generateId = defaultGenerateId, reserved = new Set() } = {}) {
  const byId = new Map(previous.map((element) => [element.id, element]))
  const taken = new Set()
  const blocks = uniqueIds(readBlocks(doc), generateId, reserved).map((block) => {
    // A block whose id was reissued is a new block; a block whose id belongs to a previous element continues it.
    if (!byId.has(block.id) || taken.has(block.id)) return block
    taken.add(block.id)
    return block
  })
  const next = normalizeOrder(blocks.map((block) => elementOf(block, byId.get(block.id), generateId)))
  if (next.length === previous.length && next.every((element, index) => element === previous[index])) return previous
  return next
}
