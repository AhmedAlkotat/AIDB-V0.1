// The AI handover (docs/ai-integration-handover.md) shows representative page results. They are EXAMPLES, but they must never contradict the
// frontend's real rules: this test parses every fenced block labelled `example:` and checks it with the frontend's own validator, and pins
// the claims of §8 ("invalid results the frontend rejects") so the document cannot drift from the code.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { checkExtractionResult, INVALID_EXTRACTION_RESULT } from '../src/domain/document/extractionResult.js'
import { parseDocumentJson } from '../src/domain/document/serialization.js'
import { validateDocument, validateElements } from '../src/domain/document/validation.js'
import { makeSnapshot } from './sessionHelpers.js'

// Windows checkouts use CRLF line endings: normalise before matching the fences.
const doc = readFileSync(fileURLToPath(new URL('../docs/ai-integration-handover.md', import.meta.url)), 'utf8').split('\r\n').join('\n')
const examples = [...doc.matchAll(/```json example:([\w-]+)\n([\s\S]*?)```/g)].map((match) => ({ kind: match[1], value: JSON.parse(match[2]) }))
const ofKind = (kind) => examples.filter((example) => example.kind === kind).map((example) => example.value)

const base = () => parseDocumentJson(JSON.stringify(makeSnapshot({ selectedPages: [2, 4], totalPages: 4 }))).document
const el = (extra = {}) => ({ id: 'x-1', type: 'paragraph', order: 0, content: { text: 'نص' }, source: { kind: 'ai', details: {} }, location: null, metadata: {}, ...extra })

describe('the examples of the AI handover are valid by the frontend\'s own rules', () => {
  test('the document actually contains the examples (this test can fail)', () => {
    assert.ok(ofKind('page-result').length >= 3)
    assert.ok(ofKind('candidate').length >= 1)
    assert.ok(ofKind('failed-page').length >= 1)
  })

  test('every page-result example is a valid element list and a valid extraction result for a page of a real document', () => {
    for (const elements of ofKind('page-result')) {
      assert.equal(validateElements(elements).valid, true, JSON.stringify(validateElements(elements).errors))
      const checked = checkExtractionResult(base(), 2, elements)
      assert.equal(checked.ok, true, JSON.stringify(checked))
    }
  })

  test('the printed-page example covers the four element types and both coordinate cases', () => {
    const [printed] = ofKind('page-result')
    assert.deepEqual(printed.map((element) => element.type), ['heading', 'paragraph', 'table', 'field'])
    assert.ok(printed.some((element) => element.location !== null) && printed.some((element) => element.location === null))
    assert.ok(printed.every((element) => element.source.kind === 'ai'))
  })

  test('the candidate example has an attempt number, a date and valid elements whose ids are new to the document', () => {
    for (const candidate of ofKind('candidate')) {
      assert.ok(Number.isInteger(candidate.attempt) && candidate.attempt >= 1)
      assert.ok(!Number.isNaN(Date.parse(candidate.receivedAt)))
      assert.equal(checkExtractionResult(base(), 2, candidate.elements).ok, true)
    }
  })

  test('the failed-page example is a valid page record of a document', () => {
    for (const page of ofKind('failed-page')) {
      const snapshot = makeSnapshot({ selectedPages: [page.pageNumber], totalPages: page.pageNumber })
      snapshot.pages = [page]
      assert.equal(validateDocument(snapshot).valid, true, JSON.stringify(validateDocument(snapshot).errors))
      assert.equal(page.processing.status, 'failed')
      assert.ok(page.processing.errorCode)
    }
  })
})

describe('§8 of the handover: the results the frontend rejects are really rejected, as a whole and unrepaired', () => {
  const rejects = (name, elements) => test(name, () => {
    const result = checkExtractionResult(base(), 2, elements)
    assert.equal(result.ok, false)
    assert.equal(result.code, INVALID_EXTRACTION_RESULT)
  })

  rejects('not a list', { elements: [] })
  rejects('an element that is not an object', ['text'])
  rejects('an unknown element type', [el({ type: 'image' })])
  rejects('an unknown key on an element (confidence belongs in `metadata`, Q-H5)', [el({ confidence: 0.9 })])
  rejects('a heading level outside 1-6', [el({ type: 'heading', content: { text: 'ع', level: 7 } })])
  rejects('a table with a ragged row', [el({ type: 'table', content: { rows: [{ id: 'r1', cells: [{ id: 'c1', text: 'a' }, { id: 'c2', text: 'b' }] }, { id: 'r2', cells: [{ id: 'c3', text: 'c' }] }] } })])
  rejects('a table with no row', [el({ type: 'table', content: { rows: [] } })])
  rejects('a duplicate id inside the result', [el({ id: 'dup' }), el({ id: 'dup', order: 1 })])
  rejects('a duplicate id between an element and a table cell', [el({ id: 'same' }), el({ id: 't', order: 1, type: 'table', content: { rows: [{ id: 'r', cells: [{ id: 'same', text: 'a' }] }] } })])
  rejects('a location value above 1', [el({ location: { x: 0.1, y: 0.1, width: 1.5, height: 0.1 } })])
  rejects('a location with a missing value', [el({ location: { x: 0.1, y: 0.1, width: 0.1 } })])
  rejects('raw data that is not JSON', [el({ type: 'unclassified', content: { text: '', raw: () => 1 } })])
  rejects('metadata that is not a JSON object', [el({ metadata: 'text' })])

  test('an `order` that is not the index is NOT a rejection: the frontend normalises it to the array position (array order is the reading order)', () => {
    const result = checkExtractionResult(base(), 2, [el({ id: 'a', order: 5 }), el({ id: 'b', order: 0 })])
    assert.equal(result.ok, true)
    assert.deepEqual(result.elements.map((element) => element.order), [0, 1])
  })

  test('an id that already exists elsewhere in the document is a conflict (candidate ids must be new)', () => {
    const document = base()
    const used = document.pages[0].elements.at(0)?.id ?? document.pages[0].id
    const result = checkExtractionResult(document, 4, [el({ id: used })])
    assert.equal(result.ok, false)
  })

  test('the rejected result changes nothing: the checker returns a verdict and never modifies its input', () => {
    const input = [el({ order: 5 })]
    const copy = JSON.stringify(input)
    checkExtractionResult(base(), 2, input)
    assert.equal(JSON.stringify(input), copy)
  })
})
