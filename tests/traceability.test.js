// The requirements traceability matrix (docs/requirements-traceability.md) and the handover documents must stay TRUE: every approved
// decision has a row, every file they cite exists, every question they cite exists in the register, and the Backend/AI handovers agree with
// the question register about who owns what.
//
// Intentional change (Decisions 52 and 53, approved by the project owner for Task 4): the matrix has 53 numbered decisions instead of 51.
// The checks are the same and as strict (exact count and order, every label, cited files, summary total); Decision 53 joins the
// decisions that may never be reported complete because a mock exists.

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (path) => readFileSync(join(root, path), 'utf8').split('\r\n').join('\n')
const trace = read('docs/requirements-traceability.md')
const questions = read('docs/api/questions.md')
const backend = read('docs/backend-integration-handover.md')
const ai = read('docs/ai-integration-handover.md')

const citedPaths = (text) => [...new Set([...text.matchAll(/`((?:src|tests|scripts|docs|public)\/[^`\s]+)`/g)].map((match) => match[1]))]
const questionIds = (text) => [...new Set([...text.matchAll(/\bQ-[A-I]\d+\b/g)].map((match) => match[0]))]

describe('requirements traceability', () => {
  test('all 53 decisions have exactly one entry, in order', () => {
    const numbers = [...trace.matchAll(/^### (\d+)\. /gm)].map((match) => Number(match[1]))
    assert.deepEqual(numbers, Array.from({ length: 53 }, (_, index) => index + 1))
  })

  test('every entry names its status, frontend location, tests, Backend and AI responsibility, completeness and gap', () => {
    const entries = trace.split(/^### \d+\. /m).slice(1)
    assert.equal(entries.length, 53)
    for (const [index, entry] of entries.entries()) {
      for (const label of ['**Status:**', '**Frontend implementation:**', '**Test coverage:**', '**Backend responsibility:**', '**AI responsibility:**', '**Frontend part complete:**', '**Dependency / gap:**']) {
        assert.ok(entry.includes(label), `decision ${index + 1} lacks ${label}`)
      }
    }
  })

  test('every file the matrix cites exists (a decision cannot point at code or a test that is not there)', () => {
    const missing = citedPaths(trace).filter((path) => !existsSync(join(root, path)))
    assert.deepEqual(missing, [])
  })

  test('the status summary adds up to 53 and nothing is classified "Not implemented" without a reason', () => {
    const summary = trace.split('## Summary')[1].split('## The matrix')[0]
    const counts = [...summary.matchAll(/^\| ([^|]+) \| (\d+)/gm)].map((match) => Number(match[2]))
    assert.equal(counts.reduce((sum, value) => sum + value, 0), 53)
    assert.match(summary, /\| Not implemented \| 0 \|/)
  })

  test('a backend or AI responsibility is never reported as complete because a frontend mock exists', () => {
    for (const number of [8, 22, 23, 24, 25, 26, 29, 30, 45, 46, 47, 53]) {
      const entry = trace.split(new RegExp(`^### ${number}\\. `, 'm'))[1].split(/^### /m)[0]
      assert.match(entry, /Blocked by Backend/, `decision ${number}`)
    }
    assert.match(trace.split(/^### 50\. /m)[1].split(/^### /m)[0], /Blocked by AI/)
  })
})

describe('the handovers and the question register agree', () => {
  test('every question ID cited by a handover or the matrix exists in the register', () => {
    const known = new Set(questionIds(questions))
    const unknown = [...new Set([...questionIds(backend), ...questionIds(ai), ...questionIds(trace)])].filter((id) => !known.has(id))
    assert.deepEqual(unknown, [])
  })

  test('every file the handovers cite exists', () => {
    const missing = [...citedPaths(backend), ...citedPaths(ai)].filter((path) => !existsSync(join(root, path)))
    assert.deepEqual(missing, [])
  })

  test('the AI-owned questions of the register all appear in the AI handover, and the Backend handover points to the same ones', () => {
    const aiOwned = ['Q-B3', 'Q-B6', 'Q-G3', 'Q-H1', 'Q-H2', 'Q-H3', 'Q-H4', 'Q-H5', 'Q-H6', 'Q-H7', 'Q-H8', 'Q-B8', 'Q-B9']
    for (const id of aiOwned) assert.ok(ai.includes(id), `${id} missing from the AI handover`)
    for (const id of ['Q-A2', 'Q-A4', 'Q-A8', 'Q-A9', 'Q-B1', 'Q-B2', 'Q-C1', 'Q-C3', 'Q-D1', 'Q-G1']) assert.ok(backend.includes(id), `${id} missing from the Backend handover`)
  })

  test('both handovers say the frontend has never run against the real Backend / model and that the contract is a proposal', () => {
    assert.match(backend, /never\*\* been run against the real Backend/)
    assert.match(ai, /never\*\* been run with a real model/)
    assert.match(backend, /proposed/i)
    assert.match(ai, /There is no frontend-to-AI endpoint and none may be added|never talks to the AI/i)
  })

  test('the register marks Decision 51 as resolving Q-A3 and Q-G9 and merges the duplicates (Q-G8 and Q-G11) instead of leaving them open', () => {
    assert.match(questions, /Q-A3[^\n]*Resolved by Decision 51/)
    assert.match(questions, /Q-G9[^\n]*Resolved by Decision 51/)
    assert.match(questions, /Q-G8 \| — \| Merged into \*\*Q-B11\*\*/)
    assert.match(questions, /Q-G11 \| — \| Merged into \*\*Q-A5\*\*/)
    assert.doesNotMatch(questions, /the frontend filters client-side today/)
  })

  test('the register states that nothing is decided, and every question has an owner and a priority; nothing is claimed as agreed', () => {
    assert.match(questions, /Nothing here is decided/)
    assert.match(questions, /Every "Proposed" answer is a frontend proposal/)
    const rows = questions.split(String.fromCharCode(10)).filter((line) => /^\| Q-[A-I]\d+ /.test(line))
    assert.ok(rows.length >= 50)
    const owners = ['Backend', 'AI', 'Joint', '—']
    for (const row of rows) {
      const cells = row.split('|').map((cell) => cell.trim())
      assert.ok(owners.some((owner) => cells[2].startsWith(owner)), `no owner: ${cells[1]}`)
      assert.ok(cells[cells.length - 2].length > 0, `no priority: ${cells[1]}`)
      // "agreed" may only appear negated ("not agreed", "until agreed", "to be agreed")
      assert.doesNotMatch(row.replace(/(?:not|until|be|is|are|been|are not|if) agreed/gi, ''), /agreed/i, cells[1])
    }
  })

  test('the draft contract carries the Decision 51 notes and the proposed backup fields, marked as proposals', () => {
    const draft = read('docs/api/openapi.draft.yaml')
    assert.match(draft, /Decision 51/)
    assert.match(draft, /PROPOSED \(Q-E5, not agreed\)/)
    assert.match(draft, /STATUS: PROPOSAL/)
  })
})
