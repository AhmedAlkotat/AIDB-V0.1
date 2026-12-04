// The editor's commands (M1): every toolbar control is one of these. A command is (state, dispatch?) => boolean, like ProseMirror's own;
// without `dispatch` it only says whether it could run (that is what disables a toolbar button). Nothing here touches the canonical
// document: the editor commits its document to it afterwards (see DocumentEditor.jsx and convert.js).

import { toggleMark } from 'prosemirror-commands'
import { Selection, TextSelection } from 'prosemirror-state'
import { addColumnAfter, addColumnBefore, addRowAfter, addRowBefore, deleteColumn, deleteRow, isInTable, selectedRect } from 'prosemirror-tables'
import { HEADING_LEVELS } from '../domain/document/schema.js'
import { MARK, NODE } from './schema.js'

// ---- formatting ---------------------------------------------------------------------------------------------------------------

export const toggleBold = toggleMark(MARK.bold)
export const toggleItalic = toggleMark(MARK.italic)
export const toggleUnderline = toggleMark(MARK.underline)
export const toggleMarkOf = (type) => toggleMark(MARK[type])

const OWNER_NAMES = new Set(['paragraph', 'heading', 'unclassified', 'field', 'table_cell'])

// The nodes that carry the alignment / size of what is selected: a text block, a whole field (key and value share one style) or a table cell.
function owners(state) {
  const found = new Map()
  for (const range of state.selection.ranges) {
    state.doc.nodesBetween(range.$from.pos, range.$to.pos, (node, pos) => {
      if (!OWNER_NAMES.has(node.type.name)) return true
      found.set(pos, node)
      return false
    })
  }
  return [...found].map(([pos, node]) => ({ pos, node }))
}

function setAttr(name, value, { skip = () => false } = {}) {
  return (state, dispatch) => {
    const targets = owners(state).filter(({ node }) => !skip(node) && name in node.type.spec.attrs)
    if (targets.length === 0) return false
    if (dispatch) {
      const tr = state.tr
      for (const { pos, node } of targets) if (node.attrs[name] !== value) tr.setNodeAttribute(pos, name, value)
      dispatch(tr.scrollIntoView())
    }
    return true
  }
}

// "start" is the default (right edge in a right-to-left paragraph), so it is stored as no alignment at all.
export const setAlign = (align) => setAttr('align', align === 'start' ? null : align)
export const setFontSize = (size) => setAttr('size', size ?? null, { skip: (node) => node.type === NODE.cell })

// Paragraph <-> heading (and the heading level) for the text blocks in the selection; anything else is left alone.
export function setBlockKind(kind, level = 1) {
  return (state, dispatch) => {
    const targets = owners(state).filter(({ node }) => node.type === NODE.paragraph || node.type === NODE.heading)
    if (targets.length === 0) return false
    if (dispatch) {
      const tr = state.tr
      for (const { pos, node } of targets) {
        const { id, align, size } = node.attrs
        if (kind === 'heading') tr.setNodeMarkup(pos, NODE.heading, { id, align, size, level })
        else tr.setNodeMarkup(pos, NODE.paragraph, { id, align, size })
      }
      dispatch(tr.scrollIntoView())
    }
    return true
  }
}

// ---- reading the selection (what the toolbar shows) ---------------------------------------------------------------------------------

function markIsActive(state, type) {
  const { empty, $from, ranges } = state.selection
  if (empty) return Boolean(type.isInSet(state.storedMarks || $from.marks()))
  return ranges.some((range) => state.doc.rangeHasMark(range.$from.pos, range.$to.pos, type))
}

export function describeSelection(state) {
  const targets = owners(state)
  const first = targets[0]?.node ?? null
  const textTarget = targets.find(({ node }) => node.type !== NODE.cell)?.node ?? null
  const { $from } = state.selection
  let top = null
  if ($from.depth >= 1) top = { node: $from.node(1), pos: $from.before(1), index: $from.index(0) }
  else if (state.selection.node) top = { node: state.selection.node, pos: state.selection.from, index: $from.index(0) }
  const kindOf = (node) => (node.type === NODE.heading ? `heading${node.attrs.level}` : node.type.name)
  return {
    bold: markIsActive(state, MARK.bold),
    italic: markIsActive(state, MARK.italic),
    underline: markIsActive(state, MARK.underline),
    align: first ? first.attrs.align ?? 'start' : null,
    size: textTarget ? textTarget.attrs.size ?? null : null,
    blockKind: first && (first.type === NODE.paragraph || first.type === NODE.heading) ? kindOf(first) : null,
    canFormat: targets.length > 0,
    canSize: targets.some(({ node }) => node.type !== NODE.cell),
    inTable: isInTable(state),
    top: top && { id: top.node.attrs.id ?? null, type: top.node.type.name, index: top.index, pos: top.pos, size: top.node.nodeSize },
    count: state.doc.childCount,
  }
}

// ---- inserting blocks ------------------------------------------------------------------------------------------------------------

// Where a new block goes: after the top-level block that holds the selection, or at the end of the page when there is no selection.
function insertionPoint(state) {
  const { $to } = state.selection
  return $to.depth === 0 ? $to.pos : $to.after(1)
}

function insertBlock(node, caretOffset) {
  return (state, dispatch) => {
    if (dispatch) {
      const at = insertionPoint(state)
      const tr = state.tr.insert(at, node)
      tr.setSelection(TextSelection.near(tr.doc.resolve(at + caretOffset), 1))
      dispatch(tr.scrollIntoView())
    }
    return true
  }
}

export const insertParagraph = () => insertBlock(NODE.paragraph.create(), 1)
export const insertField = () => insertBlock(NODE.field.createAndFill(), 2)
export function insertTable(rows = 3, columns = 3) {
  const row = () => NODE.row.create(null, Array.from({ length: columns }, () => NODE.cell.createAndFill()))
  return insertBlock(NODE.table.create(null, Array.from({ length: rows }, row)), 3)
}

// ---- the block under the caret (the contextual tools) -------------------------------------------------------------------------------

export function deleteTopBlock() {
  return (state, dispatch) => {
    const { top } = describeSelection(state)
    if (!top) return false
    if (dispatch) {
      const tr = state.tr.delete(top.pos, top.pos + top.size)
      const near = Math.min(top.pos, tr.doc.content.size)
      tr.setSelection(Selection.near(tr.doc.resolve(near), -1))
      dispatch(tr.scrollIntoView())
    }
    return true
  }
}

// Moves the top-level block under the caret one place up (-1) or down (1), keeping the caret in it. The block keeps its id.
export function moveTopBlock(direction) {
  return (state, dispatch) => {
    const { top } = describeSelection(state)
    if (!top) return false
    const neighbour = top.index + direction
    if (neighbour < 0 || neighbour >= state.doc.childCount) return false
    if (dispatch) {
      const node = state.doc.child(top.index)
      const other = state.doc.child(neighbour)
      const tr = state.tr
      let start
      if (direction < 0) {
        start = top.pos - other.nodeSize
        tr.delete(top.pos, top.pos + top.size).insert(start, node)
      } else {
        start = top.pos + other.nodeSize
        tr.insert(top.pos + top.size + other.nodeSize, node).delete(top.pos, top.pos + top.size)
      }
      tr.setSelection(Selection.near(tr.doc.resolve(start + 1), 1))
      dispatch(tr.scrollIntoView())
    }
    return true
  }
}

// ---- tables ------------------------------------------------------------------------------------------------------------------------------
// The canonical table is a plain grid: rows and columns are added next to the cell under the caret, and the last row / column cannot go
// (deleteRow / deleteColumn refuse it). Merging cells is simply not offered.

export const rowBefore = addRowBefore
export const rowAfter = addRowAfter
export const columnBefore = addColumnBefore
export const columnAfter = addColumnAfter
export const removeRow = deleteRow
export const removeColumn = deleteColumn

const hasText = (cell) => cell.textContent.trim() !== ''

// What deleting the selected row(s) / column(s) would delete: true when any of those cells holds text (the editor then asks first).
export function rowsHoldText(state) {
  if (!isInTable(state)) return false
  const rect = selectedRect(state)
  for (let row = rect.top; row < rect.bottom; row += 1) {
    for (let column = 0; column < rect.map.width; column += 1) if (hasText(rect.table.child(row).child(column))) return true
  }
  return false
}

export function columnsHoldText(state) {
  if (!isInTable(state)) return false
  const rect = selectedRect(state)
  for (let column = rect.left; column < rect.right; column += 1) {
    for (let row = 0; row < rect.map.height; row += 1) if (hasText(rect.table.child(row).child(column))) return true
  }
  return false
}

// Heading levels the toolbar offers.
export const HEADING_LEVEL_LIST = Object.freeze(Array.from({ length: HEADING_LEVELS.max - HEADING_LEVELS.min + 1 }, (_, index) => HEADING_LEVELS.min + index))
