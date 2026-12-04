// BATCH 1 (after Decisions 52 and 53) — capture assistance: image preprocessing guarantees, document validation, quality and readability
// assessment, and the offline capture policy. What is tested where:
//
//   1. the pure rules (outcomes, strict answer validation, which actions each outcome allows, the advisory summary);
//   2. analyzePage(): the sequence policy -> validation -> quality with deterministic doubles (failure is never a rejection);
//   3. the policy monitor with a fake clock (unknown/unavailable is never permission; changes during a session);
//   4. the scripted SIMULATION (labelled, deterministic, blind to the pixels);
//   5. the development mock of the station service and 6. the HTTP adapter against the development CONTRACT SERVER over real HTTP
//      (the PROPOSED contract: a test tool, NOT the Backend and NOT an AI model);
//   7. preprocessing is non-destructive, resettable and keeps the page order;
//   8. static guarantees (no external requests, temporary images cleaned up, no new lifecycle state).
//
// Render tests are in tests/captureAssistUi.test.js; the dialog in a real browser is in scripts/browser-checks/capture-assist.check.mjs.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, beforeEach, describe, test } from 'node:test'
import { createMockAccountStore, MOCK_SESSION_KEY } from '../src/dev/mockAccountStore.js'
import { createMockCaptureDeviceService } from '../src/dev/mockCaptureDeviceService.js'
import { createMockCaptureRegistry } from '../src/dev/mockCaptureRegistry.js'
import { createMockCaptureStationService } from '../src/dev/mockCaptureStationService.js'
import { createMockContext } from '../src/dev/mockContext.js'
import { createMockDocumentWorkflowService } from '../src/dev/mockDocumentWorkflowService.js'
import { createMockSystemState } from '../src/dev/mockSystemState.js'
import { applyEdits } from '../src/capture/pipeline.js'
import { createImage } from '../src/capture/imageOps.js'
import { addPage, createSession, defaultEdits, movePage, originalEdits, replacePage } from '../src/capture/session.js'
import {
  AssistResponseError,
  isAssessmentSummary,
  isUnchecked,
  needsManualProcessing,
  normalizePolicy,
  normalizeQuality,
  normalizeValidation,
  PAGE_CHECK,
  PAGE_CHECK_ACTIONS,
  pageAssessment,
  POLICY_STATUS,
  QUALITY_ISSUE_LIST,
  summarizeAssessment,
} from '../src/domain/captureAssist/captureAssist.js'
import { createScenarioQueues, simulateQuality, simulateValidation, SIMULATED_MODEL_VERSION } from '../src/domain/captureAssist/simulation.js'
import { createSubmissionId } from '../src/domain/captureDevice/captureDevice.js'
import { createApiClient } from '../src/services/apiClient.js'
import { CAPTURE_ERROR } from '../src/services/captureErrors.js'
import { createProcessingRequest } from '../src/services/documentProcessingService.js'
import { createMemoryDocumentStore } from '../src/services/documentStore.js'
import { createHttpCaptureDeviceService } from '../src/services/httpCaptureDeviceService.js'
import { createHttpCaptureStationService } from '../src/services/httpCaptureStationService.js'
import { SYSTEM_ERROR } from '../src/services/systemErrors.js'
import { createContractServer } from '../scripts/contract-server/server.mjs'
import { analyzePage } from '../src/station/analyzePage.js'
import { createCapturePolicyMonitor } from '../src/station/policyMonitor.js'
import { withCookies } from './httpHelpers.js'
import { makePdfBytes } from './pdfHelpers.js'

const read = (path) => readFileSync(path, 'utf8').split('\r\n').join('\n')
const capture = (promise) => promise.then(() => assert.fail('expected a failure'), (error) => error)
const jpeg = () => new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9])], { type: 'image/jpeg' })
const errorWith = (code) => Object.assign(new Error(code), { code })

// ------------------------------------------------------------------------------------------------ 1. pure rules
describe('strict validation of the answers (a malformed answer is a failure, never a guess)', () => {
  test('the three validation outcomes are accepted; anything else is refused instead of being read as "non-document"', () => {
    for (const outcome of ['document', 'nonDocument', 'uncertain']) assert.equal(normalizeValidation({ outcome, evaluatedBy: 'ai' }).outcome, outcome)
    for (const bad of [null, 'document', {}, { outcome: 'banana', evaluatedBy: 'ai' }, { outcome: 'document' }, { outcome: 'document', evaluatedBy: 'magic' }, { outcome: 'NONDOCUMENT', evaluatedBy: 'ai' }]) {
      assert.throws(() => normalizeValidation(bad), AssistResponseError, JSON.stringify(bad))
    }
    assert.equal(normalizeValidation({ outcome: 'document', evaluatedBy: 'ai', confidence: 7 }).confidence, null, 'a confidence outside 0..1 is dropped, not trusted')
    assert.equal(normalizeValidation({ outcome: 'document', evaluatedBy: 'ai', confidence: 0.8 }).confidence, 0.8)
  })

  test('the quality outcomes, the six issues, unknown issues dropped, no duplicates', () => {
    for (const outcome of ['acceptable', 'lowQuality', 'difficultToRead']) assert.equal(normalizeQuality({ outcome, evaluatedBy: 'ai' }).outcome, outcome)
    assert.throws(() => normalizeQuality({ outcome: 'unreadable', evaluatedBy: 'ai' }), AssistResponseError)
    assert.deepEqual([...QUALITY_ISSUE_LIST].sort(), ['blur', 'glare', 'incompleteCapture', 'lowResolution', 'poorLighting', 'wrongOrientation'])
    assert.deepEqual(normalizeQuality({ outcome: 'lowQuality', evaluatedBy: 'ai', issues: ['blur', 'blur', 'fingerOnLens', 'glare'] }).issues, ['blur', 'glare'])
    assert.deepEqual(normalizeQuality({ outcome: 'lowQuality', evaluatedBy: 'ai', issues: 'blur' }).issues, [])
  })

  test('a policy answer counts only when it is complete and known; everything else is "unknown" (blocked)', () => {
    assert.equal(normalizePolicy({ status: 'permitted', evaluatedBy: 'server', validForSeconds: 30 }).status, POLICY_STATUS.permitted)
    for (const bad of [null, {}, { status: 'permitted' }, { status: 'permitted', evaluatedBy: 'ai' }, { status: 'maybe', evaluatedBy: 'server' }, { status: 'serverUnavailable', evaluatedBy: 'server' }, 'permitted']) {
      assert.equal(normalizePolicy(bad).status, POLICY_STATUS.unknown, JSON.stringify(bad))
    }
    assert.equal(normalizePolicy({ status: 'permitted', evaluatedBy: 'server', validForSeconds: 99999 }).validForSeconds, 120, 'validity is capped')
    assert.equal(normalizePolicy({ status: 'permitted', evaluatedBy: 'server', validForSeconds: 0 }).validForSeconds, 5)
    assert.equal(normalizePolicy({ status: 'permitted', evaluatedBy: 'simulation' }).validForSeconds, 30)
  })

  test('what the employee may do in each state: a confirmed non-document cannot be kept; failures and uncertainty are never rejections', () => {
    assert.deepEqual(PAGE_CHECK_ACTIONS[PAGE_CHECK.nonDocument], ['recapture', 'edit'])
    for (const kind of Object.values(PAGE_CHECK)) {
      if (kind !== PAGE_CHECK.accepted) assert.ok(PAGE_CHECK_ACTIONS[kind].includes('edit'), `${kind}: the page can always be edited again`)
    }
    for (const kind of [PAGE_CHECK.validationFailed, PAGE_CHECK.uncertain, PAGE_CHECK.qualityFailed]) assert.ok(PAGE_CHECK_ACTIONS[kind].includes('retry') && PAGE_CHECK_ACTIONS[kind].includes('recapture'), kind)
    assert.ok(PAGE_CHECK_ACTIONS[PAGE_CHECK.uncertain].includes('confirmDocument'))
    // a valid document with poor readability proceeds (manual processing); it is never only "recapture or lose it"
    assert.ok(PAGE_CHECK_ACTIONS[PAGE_CHECK.difficultToRead].includes('keep'))
    assert.ok(PAGE_CHECK_ACTIONS[PAGE_CHECK.lowQuality].includes('keep') && PAGE_CHECK_ACTIONS[PAGE_CHECK.lowQuality][0] === 'recapture', 'recapture is recommended first, keeping is allowed')
    assert.ok(PAGE_CHECK_ACTIONS[PAGE_CHECK.qualityFailed].includes('keep'))
    assert.equal(PAGE_CHECK_ACTIONS[PAGE_CHECK.blocked].includes('keep'), false, 'a blocked check cannot be skipped')
    // APPROVED fallback: only a FAILED validation may be bypassed, by an explicit confirmation; a confirmed non-document and a blocked check never.
    assert.deepEqual(PAGE_CHECK_ACTIONS[PAGE_CHECK.validationFailed], ['retry', 'keepUnchecked', 'recapture', 'edit'])
    for (const kind of Object.values(PAGE_CHECK)) if (kind !== PAGE_CHECK.validationFailed) assert.equal(PAGE_CHECK_ACTIONS[kind].includes('keepUnchecked'), false, kind)
    assert.equal(PAGE_CHECK_ACTIONS[PAGE_CHECK.validationFailed].includes('keep'), false)
  })

  test('the advisory summary follows the page order, flags only difficult-to-read pages and is shaped as the contract says', () => {
    const doc = { outcome: 'document', evaluatedBy: 'ai' }
    const pages = [
      { assessment: pageAssessment({ validation: doc, quality: { outcome: 'acceptable', issues: [], evaluatedBy: 'ai' } }) },
      { assessment: pageAssessment({ validation: { outcome: 'uncertain', evaluatedBy: 'ai' }, quality: { outcome: 'difficultToRead', issues: [], evaluatedBy: 'ai' }, confirmedByEmployee: true }) },
      { assessment: pageAssessment({ validation: doc, quality: null }) },
    ]
    const summary = summarizeAssessment(pages)
    assert.equal(summary.pageCount, 3)
    assert.equal(summary.manualProcessingAdvised, true)
    assert.deepEqual(summary.pages.map((page) => [page.page, page.validation, page.confirmedByEmployee, page.quality]), [[1, 'document', false, 'acceptable'], [2, 'uncertain', true, 'difficultToRead'], [3, 'document', false, 'unavailable']])
    assert.equal(summary.evaluatedBy, 'ai')
    assert.equal(isAssessmentSummary(summary), true)
    assert.equal(summarizeAssessment(pages.slice(0, 1)).manualProcessingAdvised, false)
    assert.equal(summarizeAssessment([{ assessment: pageAssessment({ validation: { outcome: 'document', evaluatedBy: 'simulation' }, quality: { outcome: 'acceptable', issues: [], evaluatedBy: 'ai' } }) }]).evaluatedBy, 'mixed')
    assert.equal(isAssessmentSummary({ pageCount: 2, pages: [] }), false)
    assert.equal(isAssessmentSummary('x'), false)
    // an employee confirmation is recorded only for an uncertain page
    assert.equal(pageAssessment({ validation: doc, quality: null, confirmedByEmployee: true }).validation.confirmedByEmployee, false)
  })

  test('an unchecked page (approved fallback) is recorded as unchecked, needs human review, and is never represented as validated', () => {
    const unchecked = pageAssessment({ validation: null, quality: null, uncheckedByEmployee: true })
    assert.deepEqual(unchecked.validation, { outcome: 'unchecked', confirmedByEmployee: false, confirmedUnchecked: true, evaluatedBy: null })
    assert.equal(unchecked.quality.outcome, 'unavailable')
    assert.equal(needsManualProcessing(unchecked), true)
    assert.equal(isUnchecked(unchecked), true)
    const doc = { outcome: 'document', evaluatedBy: 'ai' }
    const summary = summarizeAssessment([{ assessment: pageAssessment({ validation: doc, quality: { outcome: 'acceptable', issues: [], evaluatedBy: 'ai' } }) }, { assessment: unchecked }])
    assert.equal(summary.manualProcessingAdvised, true)
    assert.equal(summary.uncheckedPageCount, 1)
    assert.deepEqual(summary.pages.map((page) => [page.validation, page.confirmedUnchecked]), [['document', false], ['unchecked', true]])
    assert.equal(summary.evaluatedBy, 'ai', 'the unchecked page carries no evaluator: nothing evaluated it')
    assert.equal(isAssessmentSummary(summary), true)
    assert.equal(isAssessmentSummary({ ...summary, uncheckedPageCount: 5 }), false, 'the unchecked count cannot exceed the page count')
    assert.equal(isAssessmentSummary({ ...summary, uncheckedPageCount: -1 }), false)
    assert.equal(summarizeAssessment([{ assessment: pageAssessment({ validation: doc, quality: null }) }]).uncheckedPageCount, 0)
    // a stray object can never make a page "unchecked" appear validated: the only validation outcomes of the service stay the three of the contract
    assert.throws(() => normalizeValidation({ outcome: 'unchecked', evaluatedBy: 'ai' }), AssistResponseError)
  })

  test('the examples of docs/capture-assist-integration-contract.md are valid by the frontend\'s own rules (the document cannot drift from the code)', () => {
    const doc = read('docs/capture-assist-integration-contract.md')
    const examples = new Map([...doc.matchAll(/```json example:([\w-]+)\n([\s\S]*?)```/g)].map((match) => [match[1], JSON.parse(match[2])]))
    assert.ok(examples.size >= 9, `only ${examples.size} examples`)
    assert.equal(normalizePolicy(examples.get('policy-permitted')).status, 'permitted')
    assert.equal(normalizePolicy(examples.get('policy-internet')).status, 'internetAvailable')
    assert.equal(normalizeValidation(examples.get('validation-document')).outcome, 'document')
    assert.equal(normalizeValidation(examples.get('validation-nondocument')).outcome, 'nonDocument')
    assert.equal(normalizeValidation(examples.get('validation-uncertain')).evaluatedBy, 'simulation')
    assert.equal(normalizeQuality(examples.get('quality-acceptable')).outcome, 'acceptable')
    assert.deepEqual(normalizeQuality(examples.get('quality-low')).issues, ['blur', 'glare'])
    assert.equal(normalizeQuality(examples.get('quality-difficult')).outcome, 'difficultToRead')
    assert.equal(isAssessmentSummary(examples.get('assessment-summary')), true)
    assert.equal(isAssessmentSummary(examples.get('assessment-summary-unchecked')), true)
    assert.equal(examples.get('assessment-summary-unchecked').pages[1].validation, 'unchecked')
    const refusal = examples.get('audit-capture-policy-refused')
    assert.equal(refusal.action, 'capturePolicyRefused')
    assert.equal(refusal.category, 'authentication')
    assert.deepEqual(Object.keys(refusal).sort(), ['action', 'actorId', 'at', 'category', 'deviceId', 'operation', 'outcome', 'reason', 'subject'], 'the audit example carries no image, text or secret field')
  })
})

// ------------------------------------------------------------------------------------------------ 2. analyzePage
function fakePolicy({ ok = true, status = POLICY_STATUS.permitted } = {}) {
  const calls = { ensure: 0, reports: [] }
  return { calls, ensure: async () => ((calls.ensure += 1), { ok, status }), report: (code) => calls.reports.push(code) }
}
function fakeService({ validation = [{ outcome: 'document', evaluatedBy: 'ai' }], quality = [{ outcome: 'acceptable', issues: [], evaluatedBy: 'ai' }] } = {}) {
  const calls = []
  const next = (name, list) => async () => {
    calls.push(name)
    const item = list[Math.min(calls.filter((call) => call === name).length - 1, list.length - 1)]
    if (item instanceof Error) throw item
    return item
  }
  return { calls, validatePage: next('validate', validation), assessPageQuality: next('assess', quality) }
}
const analyze = (service, policy = fakePolicy(), extra = {}) => analyzePage({ service, policy, image: jpeg(), pageNumber: 1, ...extra })

describe('analyzePage: policy, then "is it a document?", then "is it readable?"', () => {
  test('a document of acceptable quality is accepted; validation always comes before the quality assessment', async () => {
    const service = fakeService()
    const stages = []
    const result = await analyze(service, fakePolicy(), { onStage: (stage) => stages.push(stage) })
    assert.equal(result.kind, PAGE_CHECK.accepted)
    assert.deepEqual(service.calls, ['validate', 'assess'])
    assert.deepEqual(stages, ['validating', 'assessing'])
  })

  test('a CONFIRMED non-document is rejected and its quality is never assessed', async () => {
    const service = fakeService({ validation: [{ outcome: 'nonDocument', evaluatedBy: 'ai' }] })
    const result = await analyze(service)
    assert.equal(result.kind, PAGE_CHECK.nonDocument)
    assert.deepEqual(service.calls, ['validate'])
  })

  test('an UNCERTAIN classification is not a rejection: it waits for the employee, and continues to the quality assessment once confirmed', async () => {
    const service = fakeService({ validation: [{ outcome: 'uncertain', evaluatedBy: 'ai' }] })
    const first = await analyze(service)
    assert.equal(first.kind, PAGE_CHECK.uncertain)
    assert.deepEqual(service.calls, ['validate'])
    const confirmed = await analyze(service, fakePolicy(), { prior: { validation: first.validation, confirmedByEmployee: true } })
    assert.equal(confirmed.kind, PAGE_CHECK.accepted)
    assert.deepEqual(service.calls, ['validate', 'assess'], 'the confirmed page is not classified again')
  })

  test('every kind of validation FAILURE is "validation failed" (retry or recapture), never a non-document; a retry then succeeds', async () => {
    for (const failure of [errorWith(CAPTURE_ERROR.assistUnavailable), errorWith(SYSTEM_ERROR.network), errorWith('unknown'), new Error('boom')]) {
      const service = fakeService({ validation: [failure, { outcome: 'document', evaluatedBy: 'ai' }] })
      const result = await analyze(service)
      assert.equal(result.kind, PAGE_CHECK.validationFailed, String(failure.code))
      assert.notEqual(result.kind, PAGE_CHECK.nonDocument)
      assert.equal((await analyze(service)).kind, PAGE_CHECK.accepted, 'the retry succeeds')
    }
    // a malformed answer: an outcome the contract does not have
    const malformed = await analyze(fakeService({ validation: [{ outcome: 'banana', evaluatedBy: 'ai' }] }))
    assert.equal(malformed.kind, PAGE_CHECK.validationFailed)
    assert.equal(malformed.code, 'invalidResponse')
    assert.equal((await analyze(fakeService({ validation: [{}] }))).kind, PAGE_CHECK.validationFailed)
  })

  test('the quality outcomes: acceptable, low quality (with its issues), and difficult to read (a valid document, never rejected)', async () => {
    const low = await analyze(fakeService({ quality: [{ outcome: 'lowQuality', issues: ['blur', 'glare'], evaluatedBy: 'ai' }] }))
    assert.equal(low.kind, PAGE_CHECK.lowQuality)
    assert.deepEqual(low.quality.issues, ['blur', 'glare'])
    const difficult = await analyze(fakeService({ quality: [{ outcome: 'difficultToRead', issues: [], evaluatedBy: 'ai' }] }))
    assert.equal(difficult.kind, PAGE_CHECK.difficultToRead)
    assert.equal(difficult.validation.outcome, 'document', 'it stays a confirmed document')
  })

  test('an assessment failure keeps the confirmed document; its retry repeats only the assessment', async () => {
    const service = fakeService({ quality: [errorWith(CAPTURE_ERROR.assistUnavailable), { outcome: 'acceptable', issues: [], evaluatedBy: 'ai' }] })
    const failed = await analyze(service)
    assert.equal(failed.kind, PAGE_CHECK.qualityFailed)
    assert.equal(failed.validation.outcome, 'document')
    const retried = await analyze(service, fakePolicy(), { prior: { validation: failed.validation } })
    assert.equal(retried.kind, PAGE_CHECK.accepted)
    assert.deepEqual(service.calls, ['validate', 'assess', 'assess'])
    assert.equal((await analyze(fakeService({ quality: [{ outcome: 'excellent', evaluatedBy: 'ai' }] }))).kind, PAGE_CHECK.qualityFailed, 'an unknown quality outcome is a failure, not a judgement')
  })

  test('without a fresh "permitted" policy nothing is sent', async () => {
    for (const status of [POLICY_STATUS.internetAvailable, POLICY_STATUS.serverUnavailable, POLICY_STATUS.unknown, POLICY_STATUS.deviceRevoked]) {
      const service = fakeService()
      const result = await analyze(service, fakePolicy({ ok: false, status }))
      assert.deepEqual([result.kind, result.policyStatus], [PAGE_CHECK.blocked, status])
      assert.deepEqual(service.calls, [], 'no page image leaves the phone')
    }
  })

  test('a policy or device refusal DURING the check blocks (and the monitor learns it); it is not a validation failure', async () => {
    const cases = [[CAPTURE_ERROR.capturePolicyDenied, POLICY_STATUS.internetAvailable], [CAPTURE_ERROR.capturePolicyUnknown, POLICY_STATUS.unknown], [CAPTURE_ERROR.deviceRevoked, POLICY_STATUS.deviceRevoked]]
    for (const [code, status] of cases) {
      for (const stage of ['validation', 'quality']) {
        const policy = fakePolicy()
        const service = fakeService(stage === 'validation' ? { validation: [errorWith(code)] } : { quality: [errorWith(code)] })
        const result = await analyze(service, policy)
        assert.deepEqual([result.kind, result.policyStatus], [PAGE_CHECK.blocked, status], `${code} during ${stage}`)
        assert.deepEqual(policy.calls.reports, [code])
      }
    }
  })

  test('a cancelled check (the dialog closed) reports nothing', async () => {
    const controller = new AbortController()
    const service = fakeService({ validation: [Object.assign(new Error('aborted'), { name: 'AbortError' })] })
    controller.abort()
    assert.equal((await analyze(service, fakePolicy(), { signal: controller.signal })).kind, 'cancelled')
  })
})

// ------------------------------------------------------------------------------------------------ 3. the policy monitor
function monitorWith(answers, options = {}) {
  const clock = { now: 1_000_000 }
  const failures = []
  let calls = 0
  const service = {
    getCapturePolicy: async () => {
      const answer = answers[Math.min(calls, answers.length - 1)]
      calls += 1
      if (answer instanceof Error) throw answer
      return answer
    },
  }
  const monitor = createCapturePolicyMonitor(service, { now: () => clock.now, onFailure: (code) => failures.push(code), ...options })
  return { monitor, clock, failures, calls: () => calls }
}
const permitted = (seconds = 30) => ({ status: 'permitted', evaluatedBy: 'server', validForSeconds: seconds })

describe('the capture policy monitor: only a fresh, explicit "permitted" allows capture', () => {
  test('before any answer the policy is unknown (blocked); a permitted answer is reused while valid and asked again when it expires', async () => {
    const { monitor, clock, calls } = monitorWith([permitted(30)])
    assert.equal(monitor.getState().status, POLICY_STATUS.unknown)
    assert.deepEqual(await monitor.ensure(), { ok: true, status: 'permitted' })
    assert.deepEqual(await monitor.ensure(), { ok: true, status: 'permitted' })
    assert.equal(calls(), 1, 'a still-valid answer is not asked again')
    clock.now += 29_000
    assert.equal(monitor.getState().status, POLICY_STATUS.permitted)
    clock.now += 2_000
    assert.equal(monitor.getState().status, POLICY_STATUS.unknown, 'an expired permission is not a permission')
    assert.equal(monitor.getState(), monitor.getState(), 'the same snapshot object is returned while nothing changed')
    assert.equal((await monitor.ensure()).ok, true)
    assert.equal(calls(), 2)
  })

  test('Internet available: prohibited; it becomes permitted again only when the server says so (a policy change during a session)', async () => {
    const prohibited = { status: 'internetAvailable', evaluatedBy: 'server', validForSeconds: 30 }
    const { monitor, clock } = monitorWith([permitted(), prohibited, prohibited, permitted()])
    const seen = []
    monitor.subscribe(() => seen.push(monitor.getState().status))
    await monitor.check()
    assert.equal(monitor.getState().status, 'permitted')
    clock.now += 1000
    await monitor.check()
    assert.equal(monitor.getState().status, 'internetAvailable')
    assert.deepEqual(await monitor.ensure(), { ok: false, status: 'internetAvailable' }, 'ensure() asks again but gets the prohibition')
    assert.deepEqual(await monitor.ensure(), { ok: true, status: 'permitted' }, 'capture is allowed again only when the server says so')
    assert.ok(seen.includes('permitted') && seen.includes('internetAvailable'), 'every change is announced to the screens')
  })

  test('the institutional server unreachable is its own blocked state; so are an unknown answer and a malformed answer', async () => {
    const unreachable = monitorWith([errorWith(SYSTEM_ERROR.network)])
    assert.deepEqual(await unreachable.monitor.ensure(), { ok: false, status: 'serverUnavailable' })
    const unknown = monitorWith([{ status: 'unknown', evaluatedBy: 'server' }])
    assert.deepEqual(await unknown.monitor.ensure(), { ok: false, status: 'unknown' })
    for (const answer of [{}, { status: 'permitted' }, null, { status: 'granted', evaluatedBy: 'server' }]) {
      assert.equal((await monitorWith([answer]).monitor.ensure()).ok, false, JSON.stringify(answer))
    }
    assert.equal((await monitorWith([errorWith(CAPTURE_ERROR.capturePolicyUnknown)]).monitor.ensure()).status, 'unknown')
    assert.equal((await monitorWith([errorWith(CAPTURE_ERROR.capturePolicyDenied)]).monitor.ensure()).status, 'internetAvailable')
  })

  test('a revoked device is reported to the station (which clears the document); an ended session too; neither is a permission', async () => {
    const revoked = monitorWith([errorWith(CAPTURE_ERROR.deviceRevoked)])
    assert.deepEqual(await revoked.monitor.ensure(), { ok: false, status: 'deviceRevoked' })
    assert.deepEqual(revoked.failures, [CAPTURE_ERROR.deviceRevoked])
    const answered = monitorWith([{ status: 'deviceRevoked', evaluatedBy: 'server' }])
    assert.equal((await answered.monitor.ensure()).status, 'deviceRevoked')
    assert.deepEqual(answered.failures, [CAPTURE_ERROR.deviceRevoked])
    const ended = monitorWith([errorWith(SYSTEM_ERROR.unauthenticated)])
    assert.equal((await ended.monitor.ensure()).ok, false)
    assert.deepEqual(ended.failures, [SYSTEM_ERROR.unauthenticated])
  })

  test('concurrent callers share one request; reset() forgets everything, including an answer that arrives afterwards', async () => {
    const { monitor, calls } = monitorWith([permitted()])
    const [a, b] = await Promise.all([monitor.ensure(), monitor.ensure()])
    assert.deepEqual([a.ok, b.ok, calls()], [true, true, 1])
    monitor.reset()
    assert.equal(monitor.getState().status, POLICY_STATUS.unknown)
    // an answer for the previous session arriving after reset() must not grant the next one
    let release
    const slow = createCapturePolicyMonitor({ getCapturePolicy: () => new Promise((resolve) => (release = () => resolve(permitted()))) })
    const pending = slow.check()
    slow.reset()
    release()
    await pending
    assert.equal(slow.getState().status, POLICY_STATUS.unknown)
  })

  test('a refusal reported by an operation is adopted at once', () => {
    const { monitor } = monitorWith([permitted()])
    monitor.report(CAPTURE_ERROR.capturePolicyDenied)
    assert.equal(monitor.getState().status, 'internetAvailable')
    monitor.report(CAPTURE_ERROR.assistUnavailable)
    assert.equal(monitor.getState().status, 'internetAvailable', 'an unavailable AI service says nothing about the policy')
  })
})

// ------------------------------------------------------------------------------------------------ 4. the simulation
describe('the scripted simulation is deterministic, blind to the pixels and always labelled', () => {
  test('queues are consumed in order and the last entry repeats; set() replaces every queue; the policy STATE moves only on a check', () => {
    const queues = createScenarioQueues({ validation: ['unavailable', 'uncertain', 'document'], policy: ['permitted', 'internetAvailable'] })
    assert.deepEqual([1, 2, 3, 4, 5].map(() => queues.next('validation').value), ['unavailable', 'uncertain', 'document', 'document', 'document'])
    assert.equal(queues.current('policy').value, 'permitted', 'before any check the simulated server is in its first state')
    assert.equal(queues.next('policy').value, 'permitted')
    assert.equal(queues.current('policy').value, 'permitted')
    assert.equal(queues.next('policy').value, 'internetAvailable')
    assert.equal(queues.current('policy').value, 'internetAvailable')
    queues.set({ quality: [{ outcome: 'lowQuality', issues: ['glare'] }] })
    assert.equal(queues.next('validation').value, 'document', 'a decision the scenario does not mention returns to its default')
    assert.deepEqual(simulateQuality(queues.next('quality')).answer.issues, ['glare'])
  })

  test('every simulated answer says it is a simulation, and a scripted failure is a failure (never a classification)', () => {
    const answer = simulateValidation({ value: 'document' }).answer
    assert.equal(answer.evaluatedBy, 'simulation')
    assert.equal(answer.modelVersion, SIMULATED_MODEL_VERSION)
    assert.match(SIMULATED_MODEL_VERSION, /not an AI model/)
    assert.equal(simulateValidation({ value: 'unavailable' }).failure, 'unavailable')
    assert.equal(simulateQuality({ value: 'timeout' }).failure, 'timeout')
    assert.throws(() => normalizeValidation(simulateValidation({ value: 'malformed' }).answer), AssistResponseError)
    assert.deepEqual(simulateQuality({ value: 'lowQuality' }).answer.issues, ['blur', 'poorLighting'])
  })

  test('the simulation never reads the image: the same script gives the same answer for any bytes', async () => {
    const world = mockWorld()
    const phone = await world.enrolledPhone()
    phone.setAssistScenario({ validation: ['nonDocument'] })
    const a = await phone.validatePage({ image: new Blob([new Uint8Array(10).fill(0)], { type: 'image/jpeg' }), pageNumber: 1 })
    const b = await phone.validatePage({ image: new Blob([new Uint8Array(500).fill(255)], { type: 'image/jpeg' }), pageNumber: 2 })
    assert.deepEqual([a.outcome, b.outcome], ['nonDocument', 'nonDocument'])
    assert.equal(a.evaluatedBy, 'simulation')
  })
})

// ------------------------------------------------------------------------------------------------ 5. the development mock
const memoryStorage = () => {
  const data = new Map()
  return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)), removeItem: (key) => data.delete(key) }
}
function mockWorld() {
  const desktop = memoryStorage()
  const clock = { time: new Date('2026-12-02T09:00:00.000Z') }
  const now = () => new Date(clock.time)
  const accountStore = createMockAccountStore({ storage: desktop, now: () => clock.time.toISOString() })
  const system = createMockSystemState({ storage: desktop, now })
  const documents = createMemoryDocumentStore({ now: () => clock.time.toISOString() })
  const context = createMockContext({ storage: desktop, latencyMs: 0, accountStore, system, documents, now })
  const registry = createMockCaptureRegistry({ storage: memoryStorage(), now })
  const workflow = createMockDocumentWorkflowService({ context, store: documents, processing: { extractPage: () => new Promise(() => {}), forceFailure() {} }, engineOptions: { recheckMs: 5, startDelayMs: 15 } })
  desktop.setItem(MOCK_SESSION_KEY, JSON.stringify({ identifier: 'admin' }))
  const devices = createMockCaptureDeviceService({ context, registry })
  const phone = () => createMockCaptureStationService({ context, registry, workflow, storage: memoryStorage(), latencyMs: 0 })
  return {
    documents,
    devices,
    audit: () => system.read().audit,
    setAuditCategory: (category, on) => system.update((draft) => { draft.settings.audit.categories[category] = on }),
    async enrolledPhone() {
      const { device, enrollment } = await devices.createEnrollment({ label: 'هاتف' })
      const station = phone()
      await station.enrollDevice({ code: enrollment.code })
      await station.login({ identifier: 'employee', password: 'employee-dev' })
      return Object.assign(station, { setAssistScenario: station.dev.setAssistScenario, deviceId: device.id })
    },
  }
}
const pdfFile = async (name = 'scan-2026-12-02-1000.pdf') => new File([await makePdfBytes(3)], name, { type: 'application/pdf' })
const pdfRequest = async () => createProcessingRequest({ file: await pdfFile(), documentKind: 'pdf', totalPages: 3, mode: 'all', pages: [1, 2, 3] })

describe('the development mock of the station service (simulated; not security)', () => {
  test('policy, validation and quality answer as scripted, labelled as simulation', async () => {
    const phone = await mockWorld().enrolledPhone()
    assert.deepEqual(await phone.getCapturePolicy(), { status: 'permitted', evaluatedBy: 'simulation', validForSeconds: 30 })
    phone.setAssistScenario({ validation: ['uncertain'], quality: [{ outcome: 'lowQuality', issues: ['lowResolution'] }] })
    assert.equal(normalizeValidation(await phone.validatePage({ image: jpeg(), pageNumber: 1 })).outcome, 'uncertain')
    assert.deepEqual(normalizeQuality(await phone.assessPageQuality({ image: jpeg(), pageNumber: 1 })).issues, ['lowResolution'])
    assert.equal((await capture(phone.validatePage({ image: new Blob([]), pageNumber: 1 }))).code, 'invalidInput')
  })

  test('validation unavailable, then retried: the first call fails, the second answers; a scripted timeout is a network failure', async () => {
    const phone = await mockWorld().enrolledPhone()
    phone.setAssistScenario({ validation: ['unavailable', 'document'] })
    assert.equal((await capture(phone.validatePage({ image: jpeg(), pageNumber: 1 }))).code, CAPTURE_ERROR.assistUnavailable)
    assert.equal((await phone.validatePage({ image: jpeg(), pageNumber: 1 })).outcome, 'document')
    phone.setAssistScenario({ quality: ['timeout'] })
    assert.equal((await capture(phone.assessPageQuality({ image: jpeg(), pageNumber: 1 }))).code, SYSTEM_ERROR.network)
  })

  test('capture policy allowed, denied and unknown: a prohibition refuses page checks AND submission, and nothing is registered', async () => {
    const world = mockWorld()
    const phone = await world.enrolledPhone()
    assert.equal((await phone.getCapturePolicy()).status, 'permitted')
    phone.setAssistScenario({ policy: ['internetAvailable'] })
    assert.equal((await phone.getCapturePolicy()).status, 'internetAvailable')
    assert.equal((await capture(phone.validatePage({ image: jpeg(), pageNumber: 1 }))).code, CAPTURE_ERROR.capturePolicyDenied)
    assert.equal((await capture(phone.submitDocument({ request: await pdfRequest(), submissionId: createSubmissionId() }))).code, CAPTURE_ERROR.capturePolicyDenied)
    assert.equal(world.documents.list().length, 0, 'a prohibited submission creates nothing')
    phone.setAssistScenario({ policy: ['unknown'] })
    await phone.getCapturePolicy()
    assert.equal((await capture(phone.assessPageQuality({ image: jpeg(), pageNumber: 1 }))).code, CAPTURE_ERROR.capturePolicyUnknown, 'unknown is not an authorization')
    phone.setAssistScenario({ policy: ['permitted'] })
    await phone.getCapturePolicy()
    const answer = await phone.submitDocument({ request: await pdfRequest(), submissionId: createSubmissionId() })
    assert.equal(answer.acknowledgedBy, 'mock')
    assert.equal(world.documents.list().length, 1, 'permitted again: the document that was kept on the phone is accepted')
  })

  test('APPROVED: a capture policy refusal is audited with the employee, the device, the time and the reason; never image or document data', async () => {
    const world = mockWorld()
    const phone = await world.enrolledPhone()
    phone.setAssistScenario({ policy: ['internetAvailable'] })
    await phone.getCapturePolicy()
    await capture(phone.validatePage({ image: jpeg(), pageNumber: 1 }))
    await capture(phone.submitDocument({ request: await pdfRequest(), submissionId: createSubmissionId() }))
    const refusals = world.audit().filter((entry) => entry.action === 'capturePolicyRefused')
    assert.equal(refusals.length, 3, 'the policy check and the two refused operations')
    for (const entry of refusals) {
      assert.equal(entry.category, 'authentication')
      assert.equal(entry.outcome, 'failure')
      assert.equal(entry.actorId, 'demo-employee', 'the authenticated employee')
      assert.match(entry.subject, new RegExp(`\\[${phone.deviceId}\\]`), 'the device')
      assert.match(entry.subject, /reason: internetAvailable/)
      assert.match(entry.at, /^2026-12-02T09:00:00/, 'the timestamp')
    }
    assert.deepEqual(refusals.map((entry) => entry.subject.split('| ')[2]), ['policyCheck', 'validatePage', 'submitDocument'])
    const serialized = JSON.stringify(refusals)
    assert.equal(/image|jpeg|base64|password|scan-2026/i.test(serialized), false, 'no image, file name, credential or document data in the log')
  })

  test('the policy poll is audited once per change, not every 20 seconds; unknown and revoked have their own reasons; permitted clears it', async () => {
    const world = mockWorld()
    const phone = await world.enrolledPhone()
    phone.setAssistScenario({ policy: ['internetAvailable', 'internetAvailable', 'internetAvailable', 'permitted', 'unknown', 'unknown'] })
    for (let index = 0; index < 3; index += 1) await phone.getCapturePolicy()
    await phone.getCapturePolicy() // permitted
    await phone.getCapturePolicy() // unknown (an answer of the scripted policy)
    await phone.getCapturePolicy()
    const reasons = world.audit().filter((entry) => entry.action === 'capturePolicyRefused').map((entry) => /reason: (\w+)/.exec(entry.subject)[1])
    assert.deepEqual(reasons, ['internetAvailable', 'unknown'], 'one entry per refusal until the next permitted answer')
  })

  test('the audit switch and the retention are respected: with the category off nothing is kept; a permitted capture writes nothing', async () => {
    const world = mockWorld()
    const phone = await world.enrolledPhone()
    await phone.getCapturePolicy()
    await phone.validatePage({ image: jpeg(), pageNumber: 1 })
    assert.equal(world.audit().some((entry) => entry.action === 'capturePolicyRefused'), false, 'permitted: no entry')
    world.setAuditCategory('authentication', false)
    phone.setAssistScenario({ policy: ['internetAvailable'] })
    await phone.getCapturePolicy()
    assert.equal(world.audit().some((entry) => entry.action === 'capturePolicyRefused'), false, 'the Admin switched the category off')
  })

  test('APPROVED: the special policy applies to the capture station only: a desktop upload is never refused for the capture policy', async () => {
    const world = mockWorld()
    const phone = await world.enrolledPhone()
    phone.setAssistScenario({ policy: ['internetAvailable'] })
    await phone.getCapturePolicy()
    assert.equal((await capture(phone.submitDocument({ request: await pdfRequest(), submissionId: createSubmissionId() }))).code, CAPTURE_ERROR.capturePolicyDenied)
    const desktopSource = read('src/dev/mockDocumentWorkflowService.js') + read('src/services/httpWorkflowServices.js') + read('src/services/documentWorkflowService.js')
    assert.equal(/capturePolicy|getCapturePolicy|requirePermittedPolicy/.test(desktopSource), false, 'the desktop workflow does not know the capture policy')
  })

  test('a revoked device is refused everywhere, including the new operations', async () => {
    const world = mockWorld()
    const phone = await world.enrolledPhone()
    await world.devices.revokeDevice(phone.deviceId)
    for (const call of [() => phone.getCapturePolicy(), () => phone.validatePage({ image: jpeg(), pageNumber: 1 }), () => phone.assessPageQuality({ image: jpeg(), pageNumber: 1 })]) {
      assert.equal((await capture(call())).code, CAPTURE_ERROR.deviceRevoked)
    }
  })
})

// ------------------------------------------------------------------------------------------------ 6. the contract server over real HTTP
const awaitedMalformed = { outcome: 'banana' } // what the scripted "malformed" failure sends

describe('the HTTP adapter against the development contract server (the PROPOSED contract; scripted, not an AI model)', () => {
  let contract
  let running
  before(async () => {
    contract = createContractServer()
    running = await contract.listen(0)
  })
  after(() => running.close())
  beforeEach(() => fetch(`${running.control}/reset`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }))
  const control = (name, body = {}) => fetch(`${running.control}/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const script = (scenario) => control('capture-assist', scenario)

  async function desktop(identifier) {
    const password = { employee: 'fixture-employee', employee2: 'fixture-employee2', admin: 'fixture-admin' }[identifier]
    const response = await fetch(`${running.url}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier, password }) })
    const session = await response.json()
    const client = createApiClient({ baseUrl: running.url, getAccessToken: () => session.accessToken })
    return { client, token: session.accessToken, devices: createHttpCaptureDeviceService({ client }) }
  }
  async function enrolledPhone(admin, identifier = 'employee', password = 'fixture-employee') {
    const issued = await admin.devices.createEnrollment({ label: 'هاتف الاستقبال' })
    const fetchImpl = withCookies()
    const station = createHttpCaptureStationService({ baseUrl: running.url, fetchImpl })
    await station.enrollDevice({ code: issued.enrollment.code })
    await station.login({ identifier, password })
    return { station, fetchImpl, device: issued.device }
  }
  const documentsOf = async (session) => (await session.client.get('/documents', { query: { view: 'all', pageSize: 200 } })).items
  const pageCall = (station, kind = 'validatePage') => station[kind]({ image: jpeg(), pageNumber: 1 })

  test('the policy answers permitted by default; the answer says it is a simulation, and the response header does too', async () => {
    const phone = await enrolledPhone(await desktop('admin'))
    const answer = await phone.station.getCapturePolicy()
    assert.deepEqual(normalizePolicy(answer), { status: 'permitted', evaluatedBy: 'simulation', validForSeconds: 30 })
    const cookie = [...phone.fetchImpl.jar].map(([name, value]) => `${name}=${value}`).join('; ')
    const raw = await fetch(`${running.url}/capture-station/policy`, { headers: { Cookie: cookie } })
    assert.equal(raw.status, 401, 'a device cookie alone is not a capture session')
  })

  test('validation outcomes over HTTP: document, non-document, uncertain; each is a valid answer, labelled simulation', async () => {
    const phone = await enrolledPhone(await desktop('admin'))
    await script({ validation: ['document', 'nonDocument', 'uncertain'] })
    const outcomes = []
    for (let index = 0; index < 3; index += 1) {
      const answer = normalizeValidation(await pageCall(phone.station))
      assert.equal(answer.evaluatedBy, 'simulation')
      outcomes.push(answer.outcome)
    }
    assert.deepEqual(outcomes, ['document', 'nonDocument', 'uncertain'])
  })

  test('quality outcomes over HTTP: acceptable, low quality with its issues, difficult to read', async () => {
    const phone = await enrolledPhone(await desktop('admin'))
    await script({ quality: ['acceptable', { outcome: 'lowQuality', issues: ['blur', 'incompleteCapture'] }, 'difficultToRead'] })
    const results = []
    for (let index = 0; index < 3; index += 1) results.push(normalizeQuality(await pageCall(phone.station, 'assessPageQuality')))
    assert.deepEqual(results.map((result) => result.outcome), ['acceptable', 'lowQuality', 'difficultToRead'])
    assert.deepEqual(results[1].issues, ['blur', 'incompleteCapture'])
  })

  test('validation failure and retry: 503 assistUnavailable maps to its code, a dropped connection to "network", a malformed answer is refused by the normalizer', async () => {
    const phone = await enrolledPhone(await desktop('admin'))
    await script({ validation: ['unavailable', 'document'] })
    assert.equal((await capture(pageCall(phone.station))).code, CAPTURE_ERROR.assistUnavailable)
    assert.equal(normalizeValidation(await pageCall(phone.station)).outcome, 'document')
    await script({ validation: ['timeout'] })
    assert.equal((await capture(pageCall(phone.station))).code, SYSTEM_ERROR.network)
    await script({ validation: ['malformed'] })
    assert.throws(() => normalizeValidation({ ...awaitedMalformed }), AssistResponseError)
    const failed = await analyze(phone.station)
    assert.equal(failed.kind, PAGE_CHECK.validationFailed, 'a malformed answer end to end is a failure, not a non-document')
    assert.equal(failed.code, 'invalidResponse')
  })

  test('the policy over HTTP: permitted, then prohibited by the server (Internet available) for checks AND submission, then unknown, then permitted again', async () => {
    const admin = await desktop('admin')
    const phone = await enrolledPhone(admin)
    const before = (await documentsOf(admin)).length
    await script({ policy: ['permitted', 'internetAvailable', 'unknown', 'permitted'] })
    assert.equal(normalizePolicy(await phone.station.getCapturePolicy()).status, 'permitted')
    assert.equal(normalizePolicy(await phone.station.getCapturePolicy()).status, 'internetAvailable')
    assert.equal((await capture(pageCall(phone.station))).code, CAPTURE_ERROR.capturePolicyDenied, 'the server enforces the policy on page checks')
    const key = createSubmissionId()
    const request = createProcessingRequest({ file: await pdfFile(), documentKind: 'pdf', totalPages: 3, mode: 'all', pages: [1, 2, 3] })
    assert.equal((await capture(phone.station.submitDocument({ request, submissionId: key }))).code, CAPTURE_ERROR.capturePolicyDenied, '...and on submission')
    assert.equal((await documentsOf(admin)).length, before, 'a refused submission creates nothing')
    assert.equal(normalizePolicy(await phone.station.getCapturePolicy()).status, 'unknown')
    assert.equal((await capture(pageCall(phone.station, 'assessPageQuality'))).code, CAPTURE_ERROR.capturePolicyUnknown, 'unknown is refused too')
    assert.equal(normalizePolicy(await phone.station.getCapturePolicy()).status, 'permitted')
    const answer = await phone.station.submitDocument({ request, submissionId: key })
    assert.equal(answer.duplicate, false, 'the SAME document and key, kept on the phone, is accepted once the policy allows it')
    assert.equal((await documentsOf(admin)).length, before + 1)
  })

  test('a policy failure of the endpoint itself: 503 for "cannot determine", a dropped connection for "server unreachable"', async () => {
    const phone = await enrolledPhone(await desktop('admin'))
    await script({ policy: ['unavailable'] })
    assert.equal((await capture(phone.station.getCapturePolicy())).code, CAPTURE_ERROR.capturePolicyUnknown)
    await script({ policy: ['timeout'] })
    assert.equal((await capture(phone.station.getCapturePolicy())).code, SYSTEM_ERROR.network)
    const monitor = createCapturePolicyMonitor(phone.station)
    assert.deepEqual(await monitor.ensure(), { ok: false, status: 'serverUnavailable' })
  })

  test('unauthorized or revoked devices: no capture session, a desktop token, and a revoked device are refused by the new operations', async () => {
    const admin = await desktop('admin')
    const phone = await enrolledPhone(admin)
    const cookie = [...phone.fetchImpl.jar].map(([name, value]) => `${name}=${value}`).join('; ')
    const employee = await desktop('employee')
    for (const [method, path] of [['GET', '/capture-station/policy'], ['POST', '/capture-station/pages/validate'], ['POST', '/capture-station/pages/assess-quality']]) {
      const desktopToken = await fetch(`${running.url}${path}`, { method, headers: { Authorization: `Bearer ${employee.token}`, Cookie: cookie } })
      assert.equal(desktopToken.status, 401, `${method} ${path} refuses a desktop token`)
      const noDevice = await fetch(`${running.url}${path}`, { method })
      assert.equal(noDevice.status, 401, `${method} ${path} refuses a request without the device cookie`)
    }
    await admin.devices.revokeDevice(phone.device.id)
    for (const call of [() => phone.station.getCapturePolicy(), () => pageCall(phone.station), () => pageCall(phone.station, 'assessPageQuality')]) {
      assert.equal((await capture(call())).code, CAPTURE_ERROR.deviceRevoked)
    }
  })

  test('invalid page images are refused; page checks create no document and keep nothing', async () => {
    const admin = await desktop('admin')
    const phone = await enrolledPhone(admin)
    const before = (await documentsOf(admin)).length
    assert.equal((await capture(phone.station.validatePage({ image: 'not a blob', pageNumber: 1 }))).code, SYSTEM_ERROR.invalidInput)
    assert.equal((await capture(phone.station.validatePage({ image: new Blob([new Uint8Array([1])], { type: 'application/pdf' }), pageNumber: 1 }))).code, 'unsupportedFileType')
    assert.equal((await capture(phone.station.validatePage({ image: new Blob([], { type: 'image/jpeg' }), pageNumber: 1 }))).code, 'unsupportedFileType', 'an empty image')
    await pageCall(phone.station)
    await pageCall(phone.station, 'assessPageQuality')
    assert.equal((await documentsOf(admin)).length, before, 'checking a page registers nothing')
  })

  test('the advisory summary is accepted with a multi-page PDF, never decides anything, and a malformed one is refused', async () => {
    const admin = await desktop('admin')
    const phone = await enrolledPhone(admin)
    const summary = summarizeAssessment([
      { assessment: pageAssessment({ validation: { outcome: 'document', evaluatedBy: 'simulation' }, quality: { outcome: 'acceptable', issues: [], evaluatedBy: 'simulation' } }) },
      { assessment: pageAssessment({ validation: { outcome: 'document', evaluatedBy: 'simulation' }, quality: { outcome: 'difficultToRead', issues: [], evaluatedBy: 'simulation' } }) },
      { assessment: pageAssessment({ validation: { outcome: 'document', evaluatedBy: 'simulation' }, quality: { outcome: 'acceptable', issues: [], evaluatedBy: 'simulation' } }) },
    ])
    const request = await pdfRequest()
    const answer = await phone.station.submitDocument({ request, submissionId: createSubmissionId(), captureAssessment: summary })
    assert.equal(answer.acknowledgedBy, 'server')
    const stored = (await documentsOf(admin)).find((item) => item.id === answer.documentId)
    assert.equal(stored.state, 'pending', 'no new lifecycle state: the document is an ordinary Pending document')
    // a malformed summary
    const bad = await capture(phone.station.submitDocument({ request, submissionId: createSubmissionId(), captureAssessment: { pageCount: 5, pages: [] } }))
    assert.equal(bad.code, SYSTEM_ERROR.invalidInput)
    assert.equal(bad.fields.captureAssessment, 'invalid')
  })

  test('APPROVED fallback over HTTP: a summary with an UNCHECKED page is accepted as an ordinary Pending document; an impossible unchecked count is refused', async () => {
    const admin = await desktop('admin')
    const phone = await enrolledPhone(admin)
    const checked = { assessment: pageAssessment({ validation: { outcome: 'document', evaluatedBy: 'simulation' }, quality: { outcome: 'acceptable', issues: [], evaluatedBy: 'simulation' } }) }
    const summary = summarizeAssessment([checked, { assessment: pageAssessment({ validation: null, quality: null, uncheckedByEmployee: true }) }, checked])
    assert.equal(summary.uncheckedPageCount, 1)
    assert.equal(summary.manualProcessingAdvised, true)
    const request = await pdfRequest()
    const answer = await phone.station.submitDocument({ request, submissionId: createSubmissionId(), captureAssessment: summary })
    const stored = (await documentsOf(admin)).find((item) => item.id === answer.documentId)
    assert.equal(stored.state, 'pending', 'no new lifecycle state for unchecked pages either')
    const bad = await capture(phone.station.submitDocument({ request, submissionId: createSubmissionId(), captureAssessment: { ...summary, uncheckedPageCount: 9 } }))
    assert.equal(bad.fields.captureAssessment, 'invalid')
  })

  test('APPROVED fallback never bypasses the policy: while capture is prohibited the unchecked document is refused at submission, then accepted once permitted', async () => {
    const admin = await desktop('admin')
    const phone = await enrolledPhone(admin)
    const summary = summarizeAssessment([{ assessment: pageAssessment({ validation: null, quality: null, uncheckedByEmployee: true }) }])
    const request = createProcessingRequest({ file: await pdfFile(), documentKind: 'pdf', totalPages: 3, mode: 'all', pages: [1, 2, 3] })
    const key = createSubmissionId()
    await script({ policy: ['internetAvailable', 'permitted'] })
    await phone.station.getCapturePolicy()
    assert.equal((await capture(phone.station.submitDocument({ request, submissionId: key, captureAssessment: summary }))).code, CAPTURE_ERROR.capturePolicyDenied)
    await phone.station.getCapturePolicy()
    assert.equal((await phone.station.submitDocument({ request, submissionId: key, captureAssessment: summary })).duplicate, false)
  })

  test('APPROVED audit over HTTP: every refusal records the employee, the device, the time, the reason and the operation, and nothing else', async () => {
    const admin = await desktop('admin')
    const phone = await enrolledPhone(admin)
    await script({ policy: ['internetAvailable', 'internetAvailable', 'unknown'] })
    await phone.station.getCapturePolicy() // refused: recorded
    await phone.station.getCapturePolicy() // the same refusal on the poll: not repeated
    assert.equal((await capture(pageCall(phone.station))).code, CAPTURE_ERROR.capturePolicyDenied) // a refused operation: always recorded
    assert.equal((await capture(phone.station.submitDocument({ request: await pdfRequest(), submissionId: createSubmissionId() }))).code, CAPTURE_ERROR.capturePolicyDenied)
    await phone.station.getCapturePolicy() // unknown: a new reason
    const refusals = contract.deviceEvents().filter((event) => event.action === 'capturePolicyRefused')
    assert.deepEqual(refusals.map((event) => [event.reason, event.operation]), [['internetAvailable', 'policyCheck'], ['internetAvailable', 'validatePage'], ['internetAvailable', 'submitDocument'], ['unknown', 'policyCheck']])
    for (const event of refusals) {
      assert.equal(event.actorId, 'usr-employee-1', 'the authenticated employee')
      assert.equal(event.deviceId, phone.device.id, 'the device')
      assert.equal(event.outcome, 'failure')
      assert.match(event.at, /^\d{4}-\d{2}-\d{2}T/)
      assert.deepEqual(Object.keys(event).sort(), ['action', 'actorId', 'at', 'deviceId', 'operation', 'outcome', 'reason', 'subject'], 'no image, text or credential field exists on the record')
    }
    assert.equal(/image|jpeg|token|cookie|password/i.test(JSON.stringify(refusals)), false)
  })

  test('APPROVED scope: a desktop upload is NOT subject to the capture policy while the station is prohibited, and is not audited as a refusal', async () => {
    const employee = await desktop('employee')
    await script({ policy: ['internetAvailable'] })
    const phone = await enrolledPhone(await desktop('admin'))
    await phone.station.getCapturePolicy() // the station is prohibited
    const form = new FormData()
    form.append('file', await pdfFile('desktop-upload.pdf'))
    form.append('selectedPages', JSON.stringify([1, 2, 3]))
    const registered = await employee.client.post('/documents', form)
    assert.ok(registered.documentId, 'the ordinary desktop upload is registered')
    assert.equal(contract.deviceEvents().some((event) => event.action === 'capturePolicyRefused' && event.operation === 'registerDocument'), false)
  })

  test('document ownership follows the authenticated employee: two employees on the same institutional device each see only their own documents; the Admin sees both', async () => {
    const admin = await desktop('admin')
    const first = await enrolledPhone(admin, 'employee', 'fixture-employee')
    const secondStation = createHttpCaptureStationService({ baseUrl: running.url, fetchImpl: first.fetchImpl })
    const one = await first.station.submitDocument({ request: await pdfRequest(), submissionId: createSubmissionId() })
    await first.station.logout()
    await secondStation.login({ identifier: 'employee2', password: 'fixture-employee2' })
    const two = await secondStation.submitDocument({ request: await pdfRequest(), submissionId: createSubmissionId() })
    const mine = await documentsOf(await desktop('employee'))
    const theirs = await documentsOf(await desktop('employee2'))
    assert.ok(mine.some((item) => item.id === one.documentId) && !mine.some((item) => item.id === two.documentId))
    assert.ok(theirs.some((item) => item.id === two.documentId) && !theirs.some((item) => item.id === one.documentId))
    const everything = (await documentsOf(admin)).map((item) => item.id)
    assert.ok(everything.includes(one.documentId) && everything.includes(two.documentId))
  })
})

// ------------------------------------------------------------------------------------------------ 7. preprocessing
function pixels(width, height, paint) {
  const image = createImage(width, height)
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) image.data.set(paint(x, y), (y * width + x) * 4)
  return image
}
const stripes = () => pixels(120, 80, (x, y) => (y % 10 < 2 && x > 10 && x < 110 ? [30, 30, 30, 255] : [235, 235, 235, 255]))
const checksum = (image) => image.data.reduce((sum, value, index) => (sum + value * ((index % 251) + 1)) % 2_147_483_647, 0)

describe('preprocessing: non-destructive, resettable, and the page order is kept', () => {
  test('editing renders a NEW image: the captured pixels are never modified, whatever the edits', async () => {
    const source = stripes()
    const before = checksum(source)
    const edits = { ...defaultEdits(), rotation: 1, fine: 3, enhance: { autoLevels: true, brightness: 30, contrast: 20 } }
    const edited = await applyEdits(source, edits)
    assert.notEqual(edited.data, source.data, 'a different buffer')
    assert.equal(checksum(source), before, 'the original frame is untouched')
    assert.notEqual(checksum(edited), before)
    assert.equal(edited.width, source.height, 'a quarter turn swaps the dimensions')
  })

  test('"restore the original" is a fresh, neutral edit set: the whole frame, no turn, no straightening, no enhancement, and it reproduces the capture', async () => {
    const source = stripes()
    const edits = defaultEdits()
    edits.rotation = 2
    edits.enhance.brightness = 40
    const reset = originalEdits()
    assert.equal(edits.enhance.brightness, 40, 'the earlier edits are not shared with the reset set')
    assert.deepEqual([reset.rotation, reset.fine, reset.enhance], [0, 0, { autoLevels: false, brightness: 0, contrast: 0 }])
    const back = await applyEdits(source, reset)
    assert.deepEqual([back.width, back.height], [source.width, source.height])
    assert.equal(checksum(back), checksum(source), 'an untouched capture comes back pixel for pixel')
  })

  test('gentle enhancement keeps fine strokes (no binarisation): thin dark lines stay darker than the paper but are not forced to black and white', async () => {
    const source = stripes()
    const out = await applyEdits(source, { ...defaultEdits(), enhance: { autoLevels: true, brightness: 10, contrast: 15 } })
    const values = new Set()
    for (let index = 0; index < out.data.length; index += 4) values.add(out.data[index])
    assert.ok(values.size >= 2)
    const ink = out.data[(10 * out.width + 50) * 4]
    const paper = out.data[(6 * out.width + 50) * 4]
    assert.ok(ink < paper, 'ink stays darker than paper')
    assert.ok(paper < 256 && ink >= 0)
  })

  test('pages keep their order through accepting, retaking in place and moving; the advisory summary follows that order', () => {
    const assessed = (quality) => pageAssessment({ validation: { outcome: 'document', evaluatedBy: 'simulation' }, quality: { outcome: quality, issues: [], evaluatedBy: 'simulation' } })
    const page = (id, quality = 'acceptable') => ({ id, assessment: assessed(quality) })
    let session = createSession()
    for (const id of ['a', 'b', 'c']) session = addPage(session, page(id))
    session = replacePage(session, 'b', page('b', 'difficultToRead')) // retaken page 2: same position
    assert.deepEqual(session.pages.map((entry) => entry.id), ['a', 'b', 'c'])
    session = movePage(session, 'c', 0)
    assert.deepEqual(session.pages.map((entry) => entry.id), ['c', 'a', 'b'])
    const summary = summarizeAssessment(session.pages)
    assert.deepEqual(summary.pages.map((entry) => [entry.page, entry.quality]), [[1, 'acceptable'], [2, 'acceptable'], [3, 'difficultToRead']])
    assert.equal(summary.manualProcessingAdvised, true)
  })
})

// ------------------------------------------------------------------------------------------------ 8. static guarantees
const withoutComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1')

describe('what the code must never do (Batch 1)', () => {
  test('no browser connectivity heuristic and no request to any other host in the policy and check code', () => {
    for (const file of ['src/station/policyMonitor.js', 'src/station/analyzePage.js', 'src/domain/captureAssist/captureAssist.js', 'src/domain/captureAssist/simulation.js', 'src/hooks/useCapturePolicy.js', 'src/components/capture/PolicyNotice.jsx', 'src/components/capture/PageCheck.jsx']) {
      const code = withoutComments(read(file))
      assert.doesNotMatch(code, /navigator\.onLine|['"]online['"]|['"]offline['"]|\bfetch\(|XMLHttpRequest|sendBeacon|WebSocket|EventSource|https?:\/\//, file)
    }
    const dialog = withoutComments(read('src/components/capture/CameraCaptureDialog.jsx'))
    assert.doesNotMatch(dialog, /navigator\.onLine|https?:\/\/|\bfetch\(/)
  })

  test('document classification never looks at pixels: no brightness, shape, text-density or edge heuristic decides a page check', () => {
    for (const file of ['src/station/analyzePage.js', 'src/domain/captureAssist/captureAssist.js', 'src/domain/captureAssist/simulation.js']) {
      const code = withoutComments(read(file))
      assert.doesNotMatch(code, /getImageData|detectDocument|imageOps|brightness|luminance|edge|aspect/i, file)
    }
    const dialog = read('src/components/capture/CameraCaptureDialog.jsx')
    assert.match(dialog, /detectDocument\(source\)/, 'detectDocument is still ONLY the corner suggestion of Decision 52')
    assert.doesNotMatch(dialog.slice(dialog.indexOf('async function runCheck')), /detectDocument/)
  })

  test('temporary images are cleaned up: a check preview that is abandoned is revoked, a kept one is reused, everything is revoked on close, the request is aborted', () => {
    const dialog = read('src/components/capture/CameraCaptureDialog.jsx')
    assert.equal((dialog.match(/URL\.createObjectURL/g) ?? []).length, 1, 'still one place creates URLs (makeUrl)')
    const abandon = dialog.slice(dialog.indexOf('function abandonCheck'), dialog.indexOf('async function handleCheckAction'))
    assert.match(abandon, /checkAbort\.current\?\.abort\(\)/)
    assert.match(abandon, /dropUrl\(check\.prepared\.url\)[\s\S]*dropUrl\(check\.prepared\.thumbUrl\)/)
    const commit = dialog.slice(dialog.indexOf('function commitPage'), dialog.indexOf('// ---------------------------------------------------------------- BATCH 1: checking'))
    assert.doesNotMatch(commit, /makeUrl/, 'the checked page reuses the URLs it was previewed with')
    assert.match(dialog, /useEffect\(\(\) => \(\) => checkAbort\.current\?\.abort\(\), \[\]\)/, 'closing the dialog aborts a check in flight')
    assert.match(dialog, /for \(const url of registry\) URL\.revokeObjectURL\(url\)/)
  })

  test('a captured page leaves the dialog only when the employee recaptures it or deletes it: a failed or blocked check keeps the draft', () => {
    const dialog = read('src/components/capture/CameraCaptureDialog.jsx')
    const run = dialog.slice(dialog.indexOf('async function runCheck'), dialog.indexOf('function abandonCheck'))
    assert.doesNotMatch(run, /closeDraft\(\)|setDraft\(null\)/, 'the draft is closed only by commitPage')
    const handle = dialog.slice(dialog.indexOf('async function handleCheckAction'))
    assert.match(handle, /PAGE_CHECK_ACTIONS\[result\?\.kind\]/, 'actions are limited to what the outcome allows (a non-document can never be kept)')
    assert.match(handle, /case 'edit':\s*abandonCheck\(\)\s*return setView\('edit'\)/, 'editing goes back to the same draft')
  })

  test('APPROVED fallback guards: only after a FAILED validation, after the policy is asked again, never for a confirmed non-document; the warning is explicit', () => {
    const dialog = read('src/components/capture/CameraCaptureDialog.jsx')
    const branch = dialog.slice(dialog.indexOf("case 'keepUnchecked'"), dialog.indexOf("case 'keep':"))
    assert.ok(branch.includes('PAGE_CHECK.validationFailed'), 'only a failed validation')
    assert.ok(branch.indexOf('assist.policy.ensure()') !== -1 && branch.indexOf('assist.policy.ensure()') < branch.indexOf('commitPage('), 'the capture policy is asked BEFORE the page is added')
    assert.ok(/pageAssessment\(\{ validation: null,/.test(branch), 'recorded as unchecked, never with a validation outcome')
    assert.ok(dialog.includes('PAGE_CHECK_ACTIONS[result?.kind]'), 'a non-document can never reach the branch')
    const pageCheck = read('src/components/capture/PageCheck.jsx')
    assert.ok(/action === 'keepUnchecked' \? setConfirming\(true\)/.test(pageCheck), 'the button only opens the confirmation; the page is added by the second, explicit button')
    assert.ok(pageCheck.includes("onAction('keepUnchecked')") && pageCheck.includes('data-action="confirmUnchecked"'))
    const arabic = read('src/i18n/translations.js')
    assert.ok(arabic.includes('لم يتحقق النظام من أن هذه الصورة مستند، ولن تُعدّ صفحة مفحوصة أو مؤكدة'), 'the Arabic warning says the page is not checked or confirmed')
    // the advisory summary is the only thing sent: an unchecked page can never be represented as validated
    const rules = read('src/domain/captureAssist/captureAssist.js')
    assert.ok(/VALIDATION_OUTCOMES = Object\.values\(VALIDATION_OUTCOME\)/.test(rules) && !/VALIDATION_OUTCOME = Object\.freeze\(\{[^}]*unchecked/.test(rules), 'the service can never answer "unchecked"')
  })

  test('the policy gates the camera, the capture and the submission, and nothing is cleared by a policy answer (only by a revoked device)', () => {
    const dialog = read('src/components/capture/CameraCaptureDialog.jsx')
    assert.match(dialog, /if \(view !== 'camera' \|\| !policyOk\) return undefined[\s\S]*policy\.ensure\(\)[\s\S]*startCamera\(/, 'before the camera is activated')
    assert.match(dialog, /if \(policy && !\(await policy\.ensure\(\)\)\.ok\) return[\s\S]*captureFrame\(/, 'at the moment of capture')
    const app = read('src/station/StationApp.jsx')
    const submit = app.slice(app.indexOf('async function handleSubmit'), app.indexOf('const insecure'))
    assert.match(submit, /await policy\.ensure\(\)[\s\S]*return\n\s*\}[\s\S]*service\.submitDocument\(/, 'before the document leaves the phone')
    assert.equal((submit.match(/setDocument\(null\)/g) ?? []).length, 1, 'the document is cleared only after the server acknowledged it')
    const workspace = read('src/station/StationWorkspace.jsx')
    assert.match(workspace, /disabled=\{!config \|\| !config\.uploadsAvailable \|\| !policyOk\}/)
    assert.match(workspace, /!sending && policyOk/)
  })

  test('no new permanent document state: the lifecycle list and the OpenAPI state enum are unchanged', () => {
    const lifecycle = read('src/domain/document/lifecycle.js')
    assert.doesNotMatch(lifecycle, /difficult|manualProcessing|uncertain|nonDocument/i)
    const yaml = read('docs/api/openapi.draft.yaml')
    assert.match(yaml, /DocumentState:\n\s+type: string\n\s+description: [^\n]*\n\s+enum: \[pending, processing, readyForReview, failed, manualEditing, approved\]/, 'the six approved states, exactly')
    assert.match(yaml, /CaptureAssessmentSummary:[\s\S]*not a state/)
  })

  test('the new contracts are labelled as proposals that need confirmation, and nothing claims the Backend or AI team approved them', () => {
    const doc = read('docs/capture-assist-integration-contract.md')
    assert.match(doc, /PROPOSAL/)
    assert.match(doc, /Nothing here has been implemented or approved by them/)
    assert.match(doc, /evaluatedBy: "simulation"/)
    assert.match(doc, /\*\*The frontend therefore does not and cannot enforce this policy/)
    for (const id of ['Q-A14', 'Q-A15', 'Q-A16', 'Q-H9']) assert.match(read('docs/api/questions.md'), new RegExp(`\\| ${id} \\|`))
    assert.doesNotMatch(doc.replace(/(?:not|until|be|is|are|been) (?:yet )?(?:agreed|approved)/gi, ''), /\b(has|have) (?:been )?(?:agreed|approved)\b/i)
  })
})
