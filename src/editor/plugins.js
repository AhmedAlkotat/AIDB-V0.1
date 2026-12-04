// The editor's plugins (M1): block ids, safe paste, page search highlighting and the keyboard.

import { baseKeymap, splitBlock } from 'prosemirror-commands'
import { gapCursor } from 'prosemirror-gapcursor'
import { keymap } from 'prosemirror-keymap'
import { Fragment, Slice } from 'prosemirror-model'
import { Plugin, PluginKey, Selection, TextSelection } from 'prosemirror-state'
import { addRowAfter, goToNextCell, isInTable, tableEditing } from 'prosemirror-tables'
import { Decoration, DecorationSet } from 'prosemirror-view'
import { listItemOf } from '../domain/document/blocks.js'
import { generateId as defaultGenerateId } from '../domain/document/ids.js'
import { findTextMatches } from '../domain/document/search.js'
import { toggleBold, toggleItalic, toggleUnderline } from './commands.js'
import { NODE, schema } from './schema.js'

// ---- ids ------------------------------------------------------------------------------------------------------------------------------
// Every block, table row and table cell must carry an id that is used once. A block the editor creates, splits or pastes has none (or a
// copy of another's): this plugin gives it a fresh one right away, so the document always holds ids and the canonical ones stay stable.
// The first holder of an id (in reading order) keeps it.
const ID_NODES = new Set(['paragraph', 'heading', 'unclassified', 'field', 'table', 'table_row', 'table_cell'])
const PREFIX = { table_row: 'row', table_cell: 'cell' }

export function idPlugin(generateId = defaultGenerateId) {
  return new Plugin({
    appendTransaction(transactions, _before, state) {
      if (!transactions.some((transaction) => transaction.docChanged)) return null
      const seen = new Set()
      let tr = null
      state.doc.descendants((node, pos) => {
        if (!ID_NODES.has(node.type.name)) return true
        const { id } = node.attrs
        if (typeof id === 'string' && id !== '' && !seen.has(id)) {
          seen.add(id)
          return true
        }
        let fresh = generateId(PREFIX[node.type.name] ?? 'el')
        while (seen.has(fresh)) fresh = generateId(PREFIX[node.type.name] ?? 'el')
        seen.add(fresh)
        tr ??= state.tr
        tr.setNodeAttribute(pos, 'id', fresh)
        return true
      })
      return tr
    },
  })
}

// ---- safe paste -------------------------------------------------------------------------------------------------------------------------
// What a paste may bring in is decided by the schema (nothing outside it survives: no scripts, styles, images, links, event handlers, no
// foreign tables with merged cells) — this plugin adds what the schema cannot: pasted blocks never keep an id (so a copy can never take the
// id of the original), control characters are removed from the text, and list items become plain paragraphs that keep a visible marker.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g
export const cleanPastedText = (text) => text.replace(CONTROL_CHARACTERS, '')

function cleanNode(node) {
  if (node.isText) {
    const text = cleanPastedText(node.text)
    return text === '' ? null : text === node.text ? node : schema.text(text, node.marks)
  }
  const children = []
  node.content.forEach((child) => {
    const cleaned = cleanNode(child)
    if (cleaned) children.push(cleaned)
  })
  const attrs = { ...node.attrs }
  if ('id' in attrs) attrs.id = null
  if ('raw' in attrs) attrs.raw = false
  return node.type.create(attrs, Fragment.fromArray(children), node.marks)
}

export function cleanSlice(slice) {
  const children = []
  slice.content.forEach((child) => {
    const cleaned = cleanNode(child)
    if (cleaned) children.push(cleaned)
  })
  return new Slice(Fragment.fromArray(children), slice.openStart, slice.openEnd)
}

// Pasted HTML is read in an INERT document (nothing in it loads, runs or is subject to the page's policy) and rewritten before the editor ever
// parses it:
//   - tags that can carry code or load things are removed (script, style, iframe, object, embed, link, meta, base, form controls);
//   - every event handler attribute and every `javascript:` target is removed;
//   - the few STYLES that carry meaning (bold, italic, underline, centred / justified text) become the equivalent markup (<strong>, <em>, <u>,
//     data-align) and the style attribute itself is removed: an inline style attribute is forbidden by the strict Content-Security-Policy
//     (a browser reports a violation as soon as such HTML is parsed in the page), and the editor stores formatting in its own vocabulary anyway;
//   - list items become "• text" / "1. text" paragraphs (the canonical model has no list type).
// What is left is read by the schema, which keeps only its own vocabulary.
const REMOVE_TAGS = 'script, style, iframe, object, embed, link, meta, base, form, input, button, select, textarea, svg, math, template, noscript'

function wrapChildren(element, tag) {
  const wrapper = element.ownerDocument.createElement(tag)
  wrapper.append(...element.childNodes)
  element.append(wrapper)
}

export function transformPastedHtml(html) {
  if (typeof DOMParser === 'undefined' || !html.includes('<')) return html
  const doc = new DOMParser().parseFromString(html, 'text/html')
  for (const element of doc.body.querySelectorAll(REMOVE_TAGS)) element.remove()
  for (const element of doc.body.querySelectorAll('*')) {
    for (const attribute of [...element.attributes]) {
      const name = attribute.name.toLowerCase()
      if (name.startsWith('on') || (/^(href|src|xlink:href|action|formaction)$/.test(name) && /^\s*(javascript|data|vbscript):/i.test(attribute.value))) element.removeAttribute(attribute.name)
    }
    const { style } = element
    if (!element.hasAttribute('style')) continue
    const weight = style.fontWeight
    if (weight === 'bold' || weight === 'bolder' || Number(weight) >= 600) wrapChildren(element, 'strong')
    if (style.fontStyle === 'italic') wrapChildren(element, 'em')
    if (String(style.textDecorationLine || style.textDecoration).includes('underline')) wrapChildren(element, 'u')
    const align = style.textAlign
    if (align === 'center' || align === 'justify') element.setAttribute('data-align', align)
    element.removeAttribute('style')
  }
  for (const item of doc.body.querySelectorAll('li')) {
    const paragraph = doc.createElement('p')
    const ordered = item.parentElement?.tagName === 'OL'
    const marker = ordered ? `${[...item.parentElement.children].indexOf(item) + 1}. ` : '• '
    paragraph.append(marker, ...item.childNodes)
    item.replaceWith(paragraph)
  }
  return doc.body.innerHTML
}

// Plain text: one paragraph per line in the page, one line break per line inside a field or a table cell (where a paragraph cannot go).
function parseClipboardText(text, $context) {
  const lines = cleanPastedText(text).split(/\r\n?|\n/)
  if ($context.parent.inlineContent) {
    const nodes = []
    lines.forEach((line, index) => {
      if (index > 0) nodes.push(NODE.hardBreak.create())
      if (line !== '') nodes.push(schema.text(line))
    })
    return new Slice(Fragment.fromArray(nodes), 0, 0)
  }
  const paragraphs = lines.filter((line) => line.trim() !== '').map((line) => NODE.paragraph.create(null, schema.text(line)))
  return new Slice(Fragment.fromArray(paragraphs), 0, 0)
}

export function pastePlugin() {
  return new Plugin({
    props: {
      transformPastedHTML: transformPastedHtml,
      transformPasted: cleanSlice,
      clipboardTextParser: parseClipboardText,
    },
  })
}

// ---- page search -----------------------------------------------------------------------------------------------------------------------
export const searchKey = new PluginKey('pageSearch')

// Marks the matches of the page search inside the text itself (the same flexible Arabic matching as everywhere: domain/document/search.js).
export function searchPlugin() {
  return new Plugin({
    key: searchKey,
    state: {
      init: () => ({ query: '' }),
      apply(transaction, value) {
        const meta = transaction.getMeta(searchKey)
        return meta === undefined ? value : { query: meta }
      },
    },
    props: {
      decorations(state) {
        const { query } = searchKey.getState(state)
        if (!query || query.trim() === '') return null
        const decorations = []
        state.doc.descendants((node, pos) => {
          if (!node.isTextblock) return true
          // Positions inside a text block are string offsets (a line break is one character), so a match maps straight to a range.
          const text = node.textBetween(0, node.content.size, undefined, '\n')
          for (const { start, end } of findTextMatches(text, query)) decorations.push(Decoration.inline(pos + 1 + start, pos + 1 + end, { class: 'doc-match' }))
          return false
        })
        return DecorationSet.create(state.doc, decorations)
      },
    },
  })
}

// ---- the block in use ----------------------------------------------------------------------------------------------------------
// The top-level block that holds the caret gets a class (the stylesheet marks its start edge while the editor has focus); nothing else
// in the document ever carries a frame.
// Also here: a paragraph whose text starts with a list marker ("- ", "1. ", "أ- " ...) is PRESENTED as a list item (indented; the marker stays in the
// text and is edited like any text). Display only: the canonical model has no list type and none is invented (domain/document/blocks.js).
export function activeBlockPlugin() {
  return new Plugin({
    props: {
      decorations(state) {
        const decorations = []
        state.doc.forEach((node, offset) => {
          if (node.type === NODE.paragraph && listItemOf(node.textContent)) {
            decorations.push(Decoration.node(offset, offset + node.nodeSize, { class: 'doc-list-item' }))
          }
        })
        const { $from } = state.selection
        if ($from.depth >= 1) {
          const pos = $from.before(1)
          decorations.push(Decoration.node(pos, pos + $from.node(1).nodeSize, { class: 'is-active' }))
        }
        return decorations.length > 0 ? DecorationSet.create(state.doc, decorations) : null
      },
    },
  })
}

// The number of columns of each table, as a data attribute (the stylesheet gives a wide table a minimum width per column and lets it scroll
// sideways instead of squeezing its text). A decoration, not part of toDOM: ProseMirror does not redraw a table whose only change is a
// column added to its rows, so an attribute written by toDOM would go stale.
// The stylesheet (editor.css) holds one minimum-width rule per column count up to this number; a wider table keeps this minimum.
export const MAX_TABLE_COLUMNS_STYLED = 200

export function tableColumnsPlugin() {
  return new Plugin({
    props: {
      decorations(state) {
        const decorations = []
        state.doc.forEach((node, offset) => {
          if (node.type === NODE.table) decorations.push(Decoration.node(offset, offset + node.nodeSize, { 'data-cols': String(Math.min(node.firstChild?.childCount ?? 1, MAX_TABLE_COLUMNS_STYLED)) }))
        })
        return decorations.length > 0 ? DecorationSet.create(state.doc, decorations) : null
      },
    },
  })
}

export function countMatches(doc, query) {
  if (!query || query.trim() === '') return 0
  let total = 0
  doc.descendants((node) => {
    if (!node.isTextblock) return true
    total += findTextMatches(node.textBetween(0, node.content.size, undefined, '\n'), query).length
    return false
  })
  return total
}

// ---- keyboard --------------------------------------------------------------------------------------------------------------------------

function insertLineBreak(state, dispatch) {
  if (dispatch) dispatch(state.tr.replaceSelectionWith(NODE.hardBreak.create()).scrollIntoView())
  return true
}

const inside = (state, type) => state.selection.$from.parent.type === type

// Enter: in a table cell a line break (a new cell would break the grid); in a field's key it moves on to the value; in the value it
// continues in a new paragraph after the field (Shift+Enter is a line break inside the value); elsewhere it splits the paragraph.
function enter(state, dispatch) {
  if (inside(state, NODE.cell)) return insertLineBreak(state, dispatch)
  if (inside(state, NODE.fieldKey)) {
    if (dispatch) {
      const { $from } = state.selection
      dispatch(state.tr.setSelection(TextSelection.create(state.doc, $from.after() + 1)).scrollIntoView())
    }
    return true
  }
  if (inside(state, NODE.fieldValue)) {
    if (dispatch) {
      const { $from } = state.selection
      const at = $from.after(-1)
      const tr = state.tr.insert(at, NODE.paragraph.create())
      dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(at + 1), 1)).scrollIntoView())
    }
    return true
  }
  return splitBlock(state, dispatch)
}

// Tab: between table cells (after the last cell a new row is added, like a word processor) and from a field's key to its value.
// Anywhere else it is NOT handled, so Tab still moves keyboard focus on to the next control (the editor never traps it).
function tab(direction) {
  return (state, dispatch, view) => {
    if (isInTable(state)) {
      if (goToNextCell(direction)(state, dispatch)) return true
      if (direction > 0 && addRowAfter(state, dispatch)) {
        goToNextCell(1)(view.state, view.dispatch)
        return true
      }
      return true
    }
    if (direction > 0 && inside(state, NODE.fieldKey)) {
      if (dispatch) dispatch(state.tr.setSelection(TextSelection.create(state.doc, state.selection.$from.after() + 1)))
      return true
    }
    if (direction < 0 && inside(state, NODE.fieldValue)) {
      if (dispatch) dispatch(state.tr.setSelection(Selection.near(state.doc.resolve(state.selection.$from.before()), -1)))
      return true
    }
    return false
  }
}

// `history` = { undo(), redo() }: the page's undo history lives in the review session (one history for the whole page, shared with the
// JSON and the toolbar), so the editor asks the session instead of keeping a second one.
export function keyboardPlugins({ undo, redo }) {
  return [
    keymap({
      'Mod-b': toggleBold,
      'Mod-i': toggleItalic,
      'Mod-u': toggleUnderline,
      Enter: enter,
      'Shift-Enter': insertLineBreak,
      Tab: tab(1),
      'Shift-Tab': tab(-1),
      'Mod-z': () => (undo(), true),
      'Mod-y': () => (redo(), true),
      'Mod-Shift-z': () => (redo(), true),
    }),
    keymap(baseKeymap),
  ]
}

export function createPlugins({ generateId, undo, redo }) {
  return [
    ...keyboardPlugins({ undo, redo }),
    tableEditing(),
    gapCursor(),
    idPlugin(generateId),
    pastePlugin(),
    searchPlugin(),
    activeBlockPlugin(),
    tableColumnsPlugin(),
  ]
}
