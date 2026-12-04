// Optional text formatting of the canonical elements (Batch 2 final remediation, M1: the Word-like editor).
//
// PROPOSED CONTRACT EXTENSION, NOT AGREED WITH THE BACKEND (docs/unified-editor.md §8, docs/api/openapi.draft.yaml `TextFormat`):
// presentation data that the unified editor writes and reads back. It is always OPTIONAL and always BESIDE the text, never instead of it:
//
//   - the canonical text (`text`, `key`, `value`, `cell.text`) stays the plain extracted/corrected string and the ONLY source of truth for
//     its words; formatting can never change it, and a document without any `format` is exactly the document of before this extension;
//   - an element without formatting has NO `format` key (an empty format is never stored), so unformatted content is byte-for-byte what
//     it was and a backend that does not know the extension never sees it;
//   - inline marks are character ranges of that text in UTF-16 code units (the offsets of a JavaScript string; a line break inside the
//     text is the single character "\n" and counts as one);
//   - nothing here is HTML. There is no markup anywhere in the model, so there is nothing to inject.
//
// Shapes (`kind`):
//   text   (heading, paragraph, unclassified)   content.format  = { align?, size?, marks? }                 marks over content.text
//   field                                       content.format  = { align?, size?, keyMarks?, valueMarks? } over content.key / content.value
//   cell   (one table cell)                     cell.format     = { align?, marks? }                        marks over cell.text
// where  align  = 'start' | 'center' | 'end' | 'justify'   (logical: "start" is the right edge in a right-to-left document)
//        size   = an integer font size in points (6..96)
//        marks  = [{ type: 'bold' | 'italic' | 'underline', start, end }]   (0 <= start < end <= the text length)

import { isPlainObject } from './utils.js'

export const TEXT_MARKS = Object.freeze(['bold', 'italic', 'underline'])
export const TEXT_ALIGNMENTS = Object.freeze(['start', 'center', 'end', 'justify'])
export const FONT_SIZE_RANGE = Object.freeze({ min: 6, max: 96 })
// The sizes the toolbar offers (any size in the range is valid data).
export const FONT_SIZES = Object.freeze([10, 12, 14, 16, 18, 20, 24, 28, 32])

export const FORMAT_KIND = Object.freeze({ text: 'text', field: 'field', cell: 'cell' })

const KINDS = {
  text: { blockKeys: ['align', 'size'], marks: { marks: 'text' } },
  field: { blockKeys: ['align', 'size'], marks: { keyMarks: 'key', valueMarks: 'value' } },
  cell: { blockKeys: ['align'], marks: { marks: 'text' } },
}

const kindKeys = (kind) => [...KINDS[kind].blockKeys, ...Object.keys(KINDS[kind].marks)]

// `lengths` maps the text a marks list belongs to ('text' | 'key' | 'value') to its length.
export function textLengths(kind, content) {
  if (kind === FORMAT_KIND.field) return { key: content.key.length, value: content.value.length }
  return { text: content.text.length }
}

// The format kind of an element type (null for a table, whose cells carry their own).
export function formatKindOf(type) {
  switch (type) {
    case 'heading':
    case 'paragraph':
    case 'unclassified':
      return FORMAT_KIND.text
    case 'field':
      return FORMAT_KIND.field
    default:
      return null
  }
}

const markOrder = (type) => TEXT_MARKS.indexOf(type)

// A clean, sorted, merged list of marks inside [0, length]: invalid entries dropped, ranges clamped, overlapping or touching ranges of
// one type merged. Used for what the editor produces and when the text length changes under existing marks.
export function normalizeMarks(marks, length) {
  if (!Array.isArray(marks)) return []
  const byType = new Map()
  for (const mark of marks) {
    if (!isPlainObject(mark) || !TEXT_MARKS.includes(mark.type) || !Number.isInteger(mark.start) || !Number.isInteger(mark.end)) continue
    const start = Math.max(0, mark.start)
    const end = Math.min(length, mark.end)
    if (end <= start) continue
    if (!byType.has(mark.type)) byType.set(mark.type, [])
    byType.get(mark.type).push({ start, end })
  }
  const result = []
  for (const type of [...byType.keys()].sort((a, b) => markOrder(a) - markOrder(b))) {
    const ranges = byType.get(type).sort((a, b) => a.start - b.start || a.end - b.end)
    let current = null
    for (const range of ranges) {
      if (current && range.start <= current.end) current.end = Math.max(current.end, range.end)
      else {
        if (current) result.push({ type, start: current.start, end: current.end })
        current = { ...range }
      }
    }
    if (current) result.push({ type, start: current.start, end: current.end })
  }
  return result
}

// The format with every empty part removed, or `undefined` when nothing is left (the caller then stores NO `format` key at all).
// Marks are normalised against `lengths`. Unknown keys are not kept (this builds what the editor produces; checking foreign data is
// `findFormatProblems`).
export function cleanFormat(kind, format, lengths) {
  if (!isPlainObject(format)) return undefined
  const clean = {}
  if (KINDS[kind].blockKeys.includes('align') && TEXT_ALIGNMENTS.includes(format.align)) clean.align = format.align
  if (KINDS[kind].blockKeys.includes('size') && Number.isInteger(format.size) && format.size >= FONT_SIZE_RANGE.min && format.size <= FONT_SIZE_RANGE.max) {
    clean.size = format.size
  }
  for (const [key, source] of Object.entries(KINDS[kind].marks)) {
    const marks = normalizeMarks(format[key], lengths[source] ?? 0)
    if (marks.length > 0) clean[key] = marks
  }
  return Object.keys(clean).length > 0 ? clean : undefined
}

// Reports what is wrong with a stored format: [{ path, message }] with paths relative to the format. Never repairs.
export function findFormatProblems(format, kind, lengths) {
  const problems = []
  if (!isPlainObject(format)) return [{ path: '', message: 'A format must be an object.' }]
  const allowed = kindKeys(kind)
  for (const key of Object.keys(format)) {
    if (!allowed.includes(key)) problems.push({ path: key, message: `Unknown format key "${key}".` })
  }
  if (Object.hasOwn(format, 'align') && !TEXT_ALIGNMENTS.includes(format.align)) {
    problems.push({ path: 'align', message: `Alignment must be one of: ${TEXT_ALIGNMENTS.join(', ')}.` })
  }
  if (Object.hasOwn(format, 'size') && !(Number.isInteger(format.size) && format.size >= FONT_SIZE_RANGE.min && format.size <= FONT_SIZE_RANGE.max)) {
    problems.push({ path: 'size', message: `Font size must be an integer from ${FONT_SIZE_RANGE.min} to ${FONT_SIZE_RANGE.max}.` })
  }
  for (const [key, source] of Object.entries(KINDS[kind].marks)) {
    if (!Object.hasOwn(format, key)) continue
    const marks = format[key]
    if (!Array.isArray(marks)) {
      problems.push({ path: key, message: 'Marks must be an array.' })
      continue
    }
    marks.forEach((mark, index) => {
      const path = `${key}[${index}]`
      if (!isPlainObject(mark) || Object.keys(mark).some((name) => !['type', 'start', 'end'].includes(name))) {
        problems.push({ path, message: 'A mark is { type, start, end }.' })
        return
      }
      if (!TEXT_MARKS.includes(mark.type)) problems.push({ path: `${path}.type`, message: `Mark type must be one of: ${TEXT_MARKS.join(', ')}.` })
      const length = lengths[source] ?? 0
      if (!(Number.isInteger(mark.start) && Number.isInteger(mark.end) && mark.start >= 0 && mark.end > mark.start && mark.end <= length)) {
        problems.push({ path, message: `A mark is a range 0 <= start < end <= ${length} (the length of the text it formats).` })
      }
    })
  }
  return problems
}

// After the text of an element changed by a path that knows nothing about formatting (a plain text patch), keeps the format valid:
// the marks are clamped to the new length. Returns the new `format` value, or `undefined` to remove the key.
export function clampFormat(kind, format, lengths) {
  if (format === undefined) return undefined
  return cleanFormat(kind, format, lengths)
}
