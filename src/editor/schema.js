// The document editor's schema (M1). It is the editor's WHOLE vocabulary, and it is the canonical model's vocabulary and nothing more:
//
//   canonical element        editor node
//   heading   {text,level}   heading   (level attr)               inline content
//   paragraph {text}         paragraph                              inline content
//   unclassified {text,raw}  unclassified (raw: only a flag, the raw data stays in the canonical model)
//   field     {key,value}    field = field_key + field_value        two inline texts
//   table     {rows}         table > table_row > table_cell         inline content per cell
//
// Because the schema has no other nodes and no other marks, anything pasted or typed that is not one of these is turned into one of
// these (or dropped) by the editor itself: unsupported content cannot corrupt the structured model, and no HTML is ever kept.
// Inline: text, a line break, and three marks (bold, italic, underline). Block attributes: id (the canonical element id, null for a block
// the editor just created), align and size.
//
// Pure (prosemirror-model only; no DOM), so the conversions in convert.js run and are tested in Node.

import { Schema } from 'prosemirror-model'
import { tableNodes } from 'prosemirror-tables'
import { TEXT_ALIGNMENTS } from '../domain/document/format.js'

// Pasted markup has been rewritten by the paste plugin: the alignment arrives as data-align (never as a style attribute).
const alignOf = (dom) => {
  const value = dom.getAttribute?.('data-align') ?? dom.style?.textAlign
  return value === 'center' || value === 'justify' ? value : null
}

const blockAttrs = () => ({ id: { default: null }, align: { default: null }, size: { default: null } })

// Presentation only: data attributes that the stylesheet turns into alignment and size (no inline styles: the strict CSP forbids them).
function blockDom(node, base = {}) {
  const attrs = { ...base }
  if (node.attrs.id) attrs['data-id'] = node.attrs.id
  if (node.attrs.align) attrs['data-align'] = node.attrs.align
  if (node.attrs.size) attrs['data-size'] = String(node.attrs.size)
  return attrs
}

const fontWeightIsBold = (value) => value === 'bold' || value === 'bolder' || Number(value) >= 600

const parseCell = (dom) => ({ id: null, align: alignOf(dom), colspan: 1, rowspan: 1, colwidth: null }) // spans are never accepted: the canonical table is a plain grid

const tables = tableNodes({
  tableGroup: 'block',
  cellContent: 'inline*',
  cellAttributes: {
    id: { default: null },
    align: { default: null, setDOMAttr: (value, attrs) => value && (attrs['data-align'] = value) },
  },
})

export const schema = new Schema({
  nodes: {
    doc: { content: 'block*' },
    text: { group: 'inline' },
    hard_break: { inline: true, group: 'inline', selectable: false, parseDOM: [{ tag: 'br' }], toDOM: () => ['br'] },

    paragraph: {
      group: 'block',
      content: 'inline*',
      attrs: blockAttrs(),
      parseDOM: [{ tag: 'p', getAttrs: (dom) => ({ align: alignOf(dom) }) }],
      toDOM: (node) => ['p', blockDom(node, { dir: 'auto' }), 0],
    },
    heading: {
      group: 'block',
      content: 'inline*',
      defining: true,
      attrs: { ...blockAttrs(), level: { default: 1 } },
      parseDOM: [1, 2, 3, 4, 5, 6].map((level) => ({ tag: `h${level}`, getAttrs: (dom) => ({ level, align: alignOf(dom) }) })),
      toDOM: (node) => [`h${node.attrs.level}`, blockDom(node, { dir: 'auto' }), 0],
    },
    unclassified: {
      group: 'block',
      content: 'inline*',
      attrs: { ...blockAttrs(), raw: { default: false } },
      parseDOM: [{ tag: 'div[data-type=unclassified]', getAttrs: () => ({ raw: false }) }],
      toDOM: (node) => ['div', blockDom(node, { 'data-type': 'unclassified', 'data-raw': node.attrs.raw ? 'true' : undefined, class: 'doc-unclassified', dir: 'auto' }), 0],
    },

    // A key-value field keeps its semantics inside the document: two texts that cannot be merged, split or reordered by typing.
    field: {
      group: 'block',
      content: 'field_key field_value',
      isolating: true,
      attrs: blockAttrs(),
      parseDOM: [{ tag: 'div[data-type=field]' }],
      toDOM: (node) => ['div', blockDom(node, { 'data-type': 'field', class: 'doc-field' }), 0],
    },
    field_key: {
      content: 'inline*',
      isolating: true,
      selectable: false,
      parseDOM: [{ tag: 'div[data-part=key]' }],
      toDOM: () => ['div', { 'data-part': 'key', class: 'doc-field__key', dir: 'auto' }, 0],
    },
    field_value: {
      content: 'inline*',
      isolating: true,
      selectable: false,
      parseDOM: [{ tag: 'div[data-part=value]' }],
      toDOM: () => ['div', { 'data-part': 'value', class: 'doc-field__value', dir: 'auto' }, 0],
    },

    table: {
      ...tables.table,
      attrs: { id: { default: null } },
      parseDOM: [{ tag: 'table', getAttrs: () => ({ id: null }) }],
      toDOM: (node) => ['table', node.attrs.id ? { class: 'doc-table', 'data-id': node.attrs.id } : { class: 'doc-table' }, ['tbody', 0]],
    },
    table_row: {
      ...tables.table_row,
      attrs: { id: { default: null } },
      parseDOM: [{ tag: 'tr', getAttrs: () => ({ id: null }) }],
      toDOM: (node) => ['tr', node.attrs.id ? { 'data-id': node.attrs.id } : {}, 0],
    },
    table_cell: {
      ...tables.table_cell,
      parseDOM: [
        { tag: 'td', getAttrs: parseCell },
        { tag: 'th', getAttrs: parseCell },
      ],
      toDOM(node) {
        const attrs = { dir: 'auto' }
        if (node.attrs.id) attrs['data-id'] = node.attrs.id
        if (node.attrs.align) attrs['data-align'] = node.attrs.align
        return ['td', attrs, 0]
      },
    },
    // Required by the table commands, never created (the canonical table has no header cells); a pasted <th> becomes a table_cell above.
    table_header: { ...tables.table_header, parseDOM: [] },
  },
  marks: {
    bold: {
      parseDOM: [{ tag: 'strong' }, { tag: 'b', getAttrs: (dom) => dom.style.fontWeight !== 'normal' && null }, { style: 'font-weight', getAttrs: (value) => fontWeightIsBold(value) && null }],
      toDOM: () => ['strong', 0],
    },
    italic: {
      parseDOM: [{ tag: 'i' }, { tag: 'em' }, { style: 'font-style=italic' }],
      toDOM: () => ['em', 0],
    },
    underline: {
      parseDOM: [{ tag: 'u' }, { style: 'text-decoration', getAttrs: (value) => String(value).includes('underline') && null }],
      toDOM: () => ['u', 0],
    },
  },
})

export const NODE = Object.freeze({
  paragraph: schema.nodes.paragraph,
  heading: schema.nodes.heading,
  unclassified: schema.nodes.unclassified,
  field: schema.nodes.field,
  fieldKey: schema.nodes.field_key,
  fieldValue: schema.nodes.field_value,
  table: schema.nodes.table,
  row: schema.nodes.table_row,
  cell: schema.nodes.table_cell,
  hardBreak: schema.nodes.hard_break,
})

// The editor mark of each canonical mark type.
export const MARK = Object.freeze({ bold: schema.marks.bold, italic: schema.marks.italic, underline: schema.marks.underline })

export const isAlign = (value) => TEXT_ALIGNMENTS.includes(value)
