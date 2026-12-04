// DEVELOPMENT / TEST simulation of the capture policy, the page validation and the quality assessment (Batch 1). Shared by the
// in-browser mock (src/dev/mockCaptureStationService.js) and the contract server (scripts/contract-server/server.mjs) so both behave
// identically. It is DETERMINISTIC, scripted and not intelligent: it never looks at the pixels. Every answer it produces is labelled
// `evaluatedBy: 'simulation'` and must never be presented as a real AI classification.
//
// A scenario is a QUEUE per decision, consumed one entry per call; the LAST entry repeats. So
//   { validation: ['unavailable', 'document'] }   the first validation fails, every later one confirms a document (a retry test)
//   { quality: [{ outcome: 'lowQuality', issues: ['glare'] }, 'acceptable'] }
//   { policy: ['permitted', 'internetAvailable'] } capture becomes prohibited after the first check
// Entries are strings or objects with the same fields as the contract's answers.

import { EVALUATED_BY, POLICY_STATUS, QUALITY_ISSUE, QUALITY_OUTCOME, VALIDATION_OUTCOME } from './captureAssist.js'

export const SIMULATED_MODEL_VERSION = 'simulation-v0 (scripted, not an AI model)'

// Failures the simulation can raise instead of an answer (what a down or slow service looks like).
export const SIMULATED_FAILURE = Object.freeze({
  unavailable: 'unavailable', // 503 assistUnavailable
  timeout: 'timeout', // the call never answers within the client's time limit (the mock rejects with `network`, as the client's timeout does)
  malformed: 'malformed', // an answer outside the contract (must be treated as a failure, never as "non-document")
})

export const DEFAULT_SCENARIO = Object.freeze({
  policy: [POLICY_STATUS.permitted],
  validation: [VALIDATION_OUTCOME.document],
  quality: [QUALITY_OUTCOME.acceptable],
})

const DEFAULT_LOW_QUALITY_ISSUES = [QUALITY_ISSUE.blur, QUALITY_ISSUE.poorLighting]

const toEntry = (entry) => (typeof entry === 'string' ? { value: entry } : { ...entry, value: entry.value ?? entry.outcome ?? entry.status })

// `set(scenario)` replaces EVERY queue: a decision the scenario does not mention goes back to its default.
export function createScenarioQueues(scenario = {}) {
  const queues = {}
  const set = (next = {}) => {
    for (const key of Object.keys(DEFAULT_SCENARIO)) {
      const entries = next[key] === undefined ? [] : [].concat(next[key])
      queues[key] = { entries: entries.length > 0 ? entries : [...DEFAULT_SCENARIO[key]], index: 0 }
    }
  }
  set(scenario)
  return {
    set,
    // The next entry of a queue as an object with `value` (the outcome or status, or a failure name).
    next(key) {
      const queue = queues[key]
      const entry = queue.entries[Math.min(queue.index, queue.entries.length - 1)]
      queue.index += 1
      return toEntry(entry)
    },
    // The entry most recently consumed (the first one before any): the STATE the simulated server is in. Operations enforce this
    // without consuming it, so only a policy CHECK (a poll) moves the simulated network from one state to the next.
    current(key) {
      const queue = queues[key]
      return toEntry(queue.entries[Math.min(Math.max(queue.index - 1, 0), queue.entries.length - 1)])
    },
  }
}

const simulated = { evaluatedBy: EVALUATED_BY.simulation, modelVersion: SIMULATED_MODEL_VERSION }

// The POLICY answer of a scripted entry, or a failure marker { failure }.
export function simulatePolicy(entry, validForSeconds = 30) {
  if (entry.value === SIMULATED_FAILURE.unavailable) return { failure: SIMULATED_FAILURE.unavailable }
  if (entry.value === SIMULATED_FAILURE.timeout) return { failure: SIMULATED_FAILURE.timeout }
  if (entry.value === SIMULATED_FAILURE.malformed) return { answer: { status: 'maybe' } }
  return { answer: { status: entry.value, evaluatedBy: EVALUATED_BY.simulation, validForSeconds } }
}

export function simulateValidation(entry) {
  if (Object.values(SIMULATED_FAILURE).includes(entry.value)) return entry.value === SIMULATED_FAILURE.malformed ? { answer: { outcome: 'banana' } } : { failure: entry.value }
  return { answer: { outcome: entry.value, confidence: entry.confidence ?? (entry.value === VALIDATION_OUTCOME.uncertain ? 0.5 : 0.95), ...simulated } }
}

export function simulateQuality(entry) {
  if (Object.values(SIMULATED_FAILURE).includes(entry.value)) return entry.value === SIMULATED_FAILURE.malformed ? { answer: { outcome: 'banana' } } : { failure: entry.value }
  const issues = entry.issues ?? (entry.value === QUALITY_OUTCOME.lowQuality ? DEFAULT_LOW_QUALITY_ISSUES : [])
  return { answer: { outcome: entry.value, issues, ...simulated } }
}
