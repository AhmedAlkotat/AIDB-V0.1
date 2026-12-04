// DECISION 53 — institutional mobile capture stations. What is tested where:
//
//   1. the pure rules (enrollment codes, labels, device status, submission keys, the held-document rules);
//   2. the station store (phases, session expiry, revocation, connection) with a scripted service;
//   3. the DEVELOPMENT SIMULATION (src/dev): labelled Mock behaviour, not security;
//   4. the HTTP adapters against the development CONTRACT SERVER over real HTTP with a cookie jar: the PROPOSED contract, i.e. what
//      the real Backend must enforce (device credential, restricted session, revocation, ownership, idempotency, FIFO). The contract
//      server is a test tool, NOT the Backend: passing here proves the frontend matches the draft, nothing about production security;
//   5. static guarantees of the build (separate entry, lazy loading, bundle budget, no camera on the desktop, no <object> preview).

import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, beforeEach, describe, test } from 'node:test'
import {
  createSubmissionId,
  deviceActions,
  deviceDisplayStatus,
  DEVICE_STATUS,
  ENROLLMENT_CODE_ALPHABET,
  formatEnrollmentCode,
  generateEnrollmentCode,
  isEnrollmentCodeFormat,
  isSubmissionId,
  normalizeEnrollmentCode,
  submissionFingerprint,
  validateDeviceLabel,
} from '../src/domain/captureDevice/captureDevice.js'
import { canView } from '../src/domain/document/permissions.js'
import { createSequentialIdGenerator } from '../src/domain/document/ids.js'
import { createMockAccountStore, MOCK_SESSION_KEY } from '../src/dev/mockAccountStore.js'
import { createMockCaptureDeviceService } from '../src/dev/mockCaptureDeviceService.js'
import { createMockCaptureRegistry } from '../src/dev/mockCaptureRegistry.js'
import { createMockCaptureStationService } from '../src/dev/mockCaptureStationService.js'
import { createMockContext } from '../src/dev/mockContext.js'
import { createMockDocumentWorkflowService } from '../src/dev/mockDocumentWorkflowService.js'
import { createMockSettingsService } from '../src/dev/mockSettingsService.js'
import { createMockSystemState } from '../src/dev/mockSystemState.js'
import { isCaptureStationPath, ROUTES } from '../src/routes/paths.js'
import { createApiClient } from '../src/services/apiClient.js'
import { CAPTURE_ERROR, CaptureError, toCaptureError } from '../src/services/captureErrors.js'
import { createProcessingRequest } from '../src/services/documentProcessingService.js'
import { createMemoryDocumentStore } from '../src/services/documentStore.js'
import { createHttpCaptureDeviceService } from '../src/services/httpCaptureDeviceService.js'
import { createHttpCaptureStationService } from '../src/services/httpCaptureStationService.js'
import { SystemError } from '../src/services/systemErrors.js'
import { DOCUMENT_EVENT, keepDocumentAfter, outcomeOfFailure, SUBMISSION_OUTCOME } from '../src/state/station/stationDocument.js'
import { CONNECTION, createStationStore, SIGN_IN_REASON, STATION_PHASE } from '../src/state/station/stationStore.js'
import { createContractServer } from '../scripts/contract-server/server.mjs'
import { BASE, errorResponse, jsonResponse, scripted, withCookies } from './httpHelpers.js'
import { makePdfBytes } from './pdfHelpers.js'

const read = (path) => readFileSync(path, 'utf8')
const memoryStorage = () => {
  const data = new Map()
  return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)), removeItem: (key) => data.delete(key) }
}
const tick = () => new Promise((resolve) => setImmediate(resolve))
// Intentional change (final remediation batch): the contract server now READS the page count of an uploaded PDF, so the default file is a real
// 3-page PDF (the Mock never parses it, so it serves both). A `size` gives placeholder bytes for the tests that are refused on size first.
const REAL_PDF_3_PAGES = await makePdfBytes(3)
const pdf = (name = 'scan-2026-12-02-1000.pdf', size) => new File([size === undefined ? REAL_PDF_3_PAGES : new Uint8Array(size).fill(37)], name, { type: 'application/pdf' })
const pdfRequest = ({ file = pdf(), totalPages = 3, pages } = {}) =>
  createProcessingRequest({ file, documentKind: 'pdf', totalPages, mode: pages ? 'selected' : 'all', pages: pages ?? Array.from({ length: totalPages }, (_, index) => index + 1) })
const capture = (promise) => promise.then(() => assert.fail('expected a failure'), (error) => error)

// ------------------------------------------------------------------------------------------------ 1. pure rules
describe('enrollment codes, labels and device status (pure rules)', () => {
  test('a generated code has 12 characters of the look-alike-free alphabet and is not repeated', () => {
    const codes = new Set(Array.from({ length: 500 }, () => generateEnrollmentCode()))
    assert.equal(codes.size, 500)
    for (const code of codes) {
      assert.equal(code.length, 12)
      assert.ok(isEnrollmentCodeFormat(code), code)
      assert.doesNotMatch(code, /[01ILO]/)
    }
  })

  test('the generator uses rejection sampling: biased bytes (above the largest multiple of the alphabet size) are never used', () => {
    const size = ENROLLMENT_CODE_ALPHABET.length
    const limit = 256 - (256 % size)
    let call = 0
    // first batch: only bytes that must be rejected; second batch: byte 0 everywhere -> the first character repeated
    const code = generateEnrollmentCode((array) => array.fill(call++ === 0 ? limit : 0))
    assert.equal(code, ENROLLMENT_CODE_ALPHABET[0].repeat(12))
  })

  test('typed codes are normalised (case, spaces, hyphens) but characters outside the alphabet are refused, not changed', () => {
    assert.equal(normalizeEnrollmentCode(' abcd-efgh jkmn '), 'ABCDEFGHJKMN')
    assert.ok(isEnrollmentCodeFormat(normalizeEnrollmentCode('abcd-efgh-jkmn')))
    assert.equal(isEnrollmentCodeFormat('ABCDEFGHJKM0'), false, 'zero is not in the alphabet')
    assert.equal(isEnrollmentCodeFormat('ABCDEFGHJKM'), false, 'too short')
    assert.equal(formatEnrollmentCode('abcdefghjkmn'), 'ABCD-EFGH-JKMN')
  })

  test('device labels are required and at most 60 characters', () => {
    assert.deepEqual(validateDeviceLabel('  هاتف الاستقبال  '), { ok: true, value: 'هاتف الاستقبال' })
    assert.deepEqual(validateDeviceLabel(''), { ok: false, error: 'required' })
    assert.deepEqual(validateDeviceLabel('x'.repeat(61)), { ok: false, error: 'tooLong' })
  })

  test('a pending device whose code passed its expiry is shown as expired; the actions follow the status', () => {
    const now = new Date('2026-12-02T10:00:00Z')
    const pending = { status: DEVICE_STATUS.pending, enrollmentExpiresAt: '2026-12-02T10:15:00Z' }
    assert.equal(deviceDisplayStatus(pending, now), 'pending')
    assert.equal(deviceDisplayStatus(pending, new Date('2026-12-02T10:16:00Z')), 'enrollmentExpired')
    assert.deepEqual(deviceActions(pending, now), { revoke: true, replace: false })
    assert.deepEqual(deviceActions({ status: 'active' }, now), { revoke: true, replace: true })
    assert.deepEqual(deviceActions({ status: 'revoked' }, now), { revoke: false, replace: true })
    assert.equal(deviceDisplayStatus({ status: 'superDevice' }), null, 'an unknown status is never shown as a known one')
  })

  test('submission keys are random v4 UUIDs (also without crypto.randomUUID); the fingerprint binds a key to one file and one selection', () => {
    const fallback = createSubmissionId({ getRandomValues: (array) => globalThis.crypto.getRandomValues(array) })
    assert.ok(isSubmissionId(fallback), fallback)
    assert.ok(isSubmissionId(createSubmissionId()))
    assert.notEqual(createSubmissionId(), createSubmissionId())
    assert.equal(isSubmissionId('not-a-uuid'), false)
    const base = { fileName: 'a.pdf', fileSize: 10, mimeType: 'application/pdf', selectedPages: [1, 2] }
    assert.equal(submissionFingerprint(base), submissionFingerprint({ ...base }))
    assert.notEqual(submissionFingerprint(base), submissionFingerprint({ ...base, selectedPages: [1] }))
    assert.notEqual(submissionFingerprint(base), submissionFingerprint({ ...base, fileSize: 11 }))
  })

  test('the station path is recognised exactly (the desktop never starts for it, nothing else starts the station)', () => {
    assert.equal(ROUTES.captureStation, '/capture-station')
    for (const path of ['/capture-station', '/capture-station/', '/capture-station/x']) assert.equal(isCaptureStationPath(path), true, path)
    for (const path of ['/', '/upload', '/capture-stationx', '/admin/devices']) assert.equal(isCaptureStationPath(path), false, path)
  })
})

describe('the document the station holds (approved recovery rules)', () => {
  test('kept after an expired session or a failed attempt; cleared after submission, cancellation, sign-out and device revocation', () => {
    assert.equal(keepDocumentAfter(DOCUMENT_EVENT.sessionExpired), true)
    assert.equal(keepDocumentAfter(DOCUMENT_EVENT.submissionFailed), true)
    for (const event of [DOCUMENT_EVENT.submitted, DOCUMENT_EVENT.cancelled, DOCUMENT_EVENT.signedOut, DOCUMENT_EVENT.deviceEnded]) assert.equal(keepDocumentAfter(event), false, event)
  })

  test('only the SAME employee continues with a held document', () => {
    assert.equal(keepDocumentAfter(DOCUMENT_EVENT.signedIn, { holderId: 'u1', userId: 'u1' }), true)
    assert.equal(keepDocumentAfter(DOCUMENT_EVENT.signedIn, { holderId: 'u1', userId: 'u2' }), false)
    assert.equal(keepDocumentAfter(DOCUMENT_EVENT.signedIn, { holderId: null, userId: 'u2' }), false)
  })

  test('a failure without an answer has an UNKNOWN outcome (same key, locked selection); an error answer is a definite refusal', () => {
    assert.equal(outcomeOfFailure('network'), SUBMISSION_OUTCOME.unknown)
    assert.equal(outcomeOfFailure('unknown'), SUBMISSION_OUTCOME.unknown)
    for (const code of ['fileTooLarge', 'tooManyPages', 'storageFull', 'unauthenticated', 'deviceRevoked', 'idempotencyConflict']) assert.equal(outcomeOfFailure(code), SUBMISSION_OUTCOME.refused, code)
  })
})

// ------------------------------------------------------------------------------------------------ 2. the station store
function scriptedStationService(overrides = {}) {
  const calls = []
  const record = (name, value) => (...args) => {
    calls.push(name)
    return typeof value === 'function' ? value(...args) : Promise.resolve(value)
  }
  const device = { id: 'dev-1', label: 'هاتف ١', status: 'active' }
  const user = { id: 'usr-employee-1', displayName: 'موظف' }
  return {
    calls,
    service: {
      isMock: false,
      getDeviceStatus: record('getDeviceStatus', overrides.getDeviceStatus ?? { status: 'active', device }),
      restoreSession: record('restoreSession', overrides.restoreSession ?? null),
      enrollDevice: record('enrollDevice', overrides.enrollDevice ?? { device }),
      login: record('login', overrides.login ?? { user, device }),
      logout: record('logout', undefined),
      getConfig: record('getConfig', overrides.getConfig ?? { maxFileSizeMb: 10, maxSelectedPages: 100, uploadsAvailable: true, reason: null }),
    },
  }
}
const reject = (code) => () => Promise.reject(new CaptureError(code))

describe('station store: phases, restricted session, revocation and connection', () => {
  test('a device without a credential goes to enrollment; a revoked one says so; an approved one asks the employee to sign in', async () => {
    for (const [status, phase] of [['notEnrolled', STATION_PHASE.notEnrolled], ['revoked', STATION_PHASE.revoked], ['active', STATION_PHASE.signedOut]]) {
      const { service } = scriptedStationService({ getDeviceStatus: { status, device: status === 'notEnrolled' ? null : { id: 'd', label: 'l', status } } })
      const store = createStationStore(service)
      await store.initialize()
      assert.equal(store.getState().phase, phase, status)
    }
  })

  test('an existing capture session is restored and the configuration loaded; the server unreachable is "unreachable", never "not enrolled"', async () => {
    const { service, calls } = scriptedStationService({ restoreSession: { user: { id: 'u', displayName: 'n' }, device: { id: 'd', label: 'l', status: 'active' } } })
    const store = createStationStore(service)
    await store.initialize()
    assert.equal(store.getState().phase, STATION_PHASE.ready)
    assert.equal(store.getState().config.maxSelectedPages, 100)
    assert.deepEqual(calls, ['getDeviceStatus', 'restoreSession', 'getConfig'])
    const offline = createStationStore(scriptedStationService({ getDeviceStatus: reject('network') }).service)
    await offline.initialize()
    assert.equal(offline.getState().phase, STATION_PHASE.unreachable)
    assert.equal(offline.getState().connection, CONNECTION.offline)
  })

  test('enrollment and sign-in failures stay on their step with the code; a revoked answer at sign-in ends the device', async () => {
    const store = createStationStore(scriptedStationService({ getDeviceStatus: { status: 'notEnrolled', device: null }, enrollDevice: reject(CAPTURE_ERROR.enrollmentCodeInvalid) }).service)
    await store.initialize()
    assert.equal(await store.enroll('ABCDEFGHJKMN'), false)
    assert.equal(store.getState().error, CAPTURE_ERROR.enrollmentCodeInvalid)
    assert.equal(store.getState().phase, STATION_PHASE.notEnrolled)

    let ended = 0
    const refused = createStationStore(scriptedStationService({ login: reject('invalidCredentials') }).service, { onDeviceEnded: () => (ended += 1) })
    await refused.initialize()
    assert.equal(await refused.login({ identifier: 'x', password: 'y' }), null)
    assert.equal(refused.getState().error, 'invalidCredentials')
    assert.equal(refused.getState().phase, STATION_PHASE.signedOut)
    const revoked = createStationStore(scriptedStationService({ login: reject(CAPTURE_ERROR.deviceRevoked) }).service, { onDeviceEnded: () => (ended += 1) })
    await revoked.initialize()
    await revoked.login({ identifier: 'x', password: 'y' })
    assert.equal(revoked.getState().phase, STATION_PHASE.revoked)
    assert.equal(ended, 1, 'the held document is cleared on revocation')
  })

  test('an ended capture session goes back to sign-in and remembers WHOSE document is held; a revoked device clears everything', async () => {
    let ended = 0
    const store = createStationStore(scriptedStationService().service, { onDeviceEnded: () => (ended += 1) })
    await store.initialize()
    await store.login({ identifier: 'employee', password: 'p' })
    assert.equal(store.getState().phase, STATION_PHASE.ready)
    assert.equal(store.handleFailure('unauthenticated'), true)
    assert.equal(store.getState().phase, STATION_PHASE.signedOut)
    assert.equal(store.getState().signInReason, SIGN_IN_REASON.sessionExpired)
    assert.equal(store.getState().heldForUserId, 'usr-employee-1')
    assert.equal(ended, 0)
    assert.equal(store.handleFailure('deviceRevoked'), true)
    assert.equal(store.getState().phase, STATION_PHASE.revoked)
    assert.equal(store.getState().heldForUserId, null)
    assert.equal(ended, 1)
    assert.equal(store.handleFailure('fileTooLarge'), false, 'an ordinary refusal changes no phase')
  })

  test('an explicit sign-out ends the session at once; the periodic check notices a revoked device', async () => {
    const status = { current: { status: 'active', device: { id: 'd', label: 'l', status: 'active' } } }
    const { service, calls } = scriptedStationService({ getDeviceStatus: () => Promise.resolve(status.current) })
    const store = createStationStore(service)
    await store.initialize()
    await store.login({ identifier: 'e', password: 'p' })
    await store.logout()
    assert.equal(store.getState().phase, STATION_PHASE.signedOut)
    assert.equal(store.getState().user, null)
    assert.ok(calls.includes('logout'))
    status.current = { status: 'revoked', device: { id: 'd', label: 'l', status: 'revoked' } }
    await store.checkConnection()
    assert.equal(store.getState().phase, STATION_PHASE.revoked)
  })
})

// ------------------------------------------------------------------------------------------------ 3. the development simulation
// One simulated SERVER (accounts, settings, documents, queue, device registry) and the simulated PHONES (each with its own storage
// for the device credential and capture session). This is Mock behaviour: it shows the rules, it is not security.
function world() {
  const desktop = memoryStorage()
  const clock = { time: new Date('2026-12-02T09:00:00.000Z') }
  const now = () => new Date(clock.time)
  const accountStore = createMockAccountStore({ storage: desktop, now: () => clock.time.toISOString() })
  const system = createMockSystemState({ storage: desktop, now })
  const documents = createMemoryDocumentStore({ now: () => clock.time.toISOString() })
  const context = createMockContext({ storage: desktop, latencyMs: 0, accountStore, system, documents, now })
  const registry = createMockCaptureRegistry({ storage: memoryStorage(), now })
  const processing = { extractPage: () => new Promise(() => {}), forceFailure() {} } // the queue holds the documents (FIFO visible)
  const workflow = createMockDocumentWorkflowService({ context, store: documents, processing, engineOptions: { recheckMs: 5, startDelayMs: 15 } })
  const signInAs = (identifier) => desktop.setItem(MOCK_SESSION_KEY, JSON.stringify({ identifier }))
  const phone = () => createMockCaptureStationService({ context, registry, workflow, storage: memoryStorage(), latencyMs: 0 })
  signInAs('admin')
  return { clock, accountStore, system, documents, context, registry, workflow, signInAs, phone, devices: createMockCaptureDeviceService({ context, registry }), settings: createMockSettingsService({ context }), audit: () => system.read().audit }
}
const EMPLOYEE = 'demo-employee'

describe('Mock (development simulation): enrollment, restricted sessions, revocation, ownership, idempotency', () => {
  test('only the Admin manages devices; the code is returned once and never listed', async () => {
    const w = world()
    const { device, enrollment } = await w.devices.createEnrollment({ assignedEmployeeId: EMPLOYEE, label: 'هاتف الاستقبال' })
    assert.equal(device.status, 'pending')
    assert.ok(isEnrollmentCodeFormat(enrollment.code))
    const listed = await w.devices.listDevices()
    assert.equal(listed.length, 1)
    assert.equal(JSON.stringify(listed).includes(enrollment.code), false, 'the code is never listed again')
    w.signInAs('employee')
    await assert.rejects(w.devices.listDevices(), (error) => error instanceof SystemError && error.code === 'forbidden')
    await assert.rejects(w.devices.createEnrollment({ assignedEmployeeId: EMPLOYEE, label: 'x' }), (error) => error.code === 'forbidden')
  })

  test('the assignment is OPTIONAL metadata: none is fine, several devices may name the same employee; a given one must be an active employee', async () => {
    const w = world()
    const fields = (promise) => promise.then(() => assert.fail('expected a refusal'), (error) => error.fields)
    const unassigned = await w.devices.createEnrollment({ label: 'هاتف الاستقبال' })
    assert.equal(unassigned.device.assignedEmployeeId, null)
    await w.devices.createEnrollment({ assignedEmployeeId: EMPLOYEE, label: 'هاتف' })
    assert.ok((await w.devices.createEnrollment({ assignedEmployeeId: EMPLOYEE, label: 'هاتف ٢' })).device.id, 'no one-device-per-employee rule')
    assert.deepEqual(await fields(w.devices.createEnrollment({ assignedEmployeeId: 'demo-admin', label: 'x' })), { assignedEmployeeId: 'notFound' })
    assert.deepEqual(await fields(w.devices.createEnrollment({ assignedEmployeeId: 'demo-disabled', label: 'x' })), { assignedEmployeeId: 'inactive' })
    assert.deepEqual(await fields(w.devices.createEnrollment({ label: '' })), { label: 'required' })
  })

  test('a code enrolls ONE device ONCE; a reused or expired code is refused alike', async () => {
    const w = world()
    const first = await w.devices.createEnrollment({ assignedEmployeeId: EMPLOYEE, label: 'هاتف' })
    const phone = w.phone()
    assert.deepEqual(await phone.getDeviceStatus(), { status: 'notEnrolled', device: null })
    await phone.enrollDevice({ code: formatEnrollmentCode(first.enrollment.code).toLowerCase() })
    assert.equal((await phone.getDeviceStatus()).status, 'active')
    const reuse = await capture(w.phone().enrollDevice({ code: first.enrollment.code }))
    assert.equal(reuse.code, CAPTURE_ERROR.enrollmentCodeInvalid)

    w.accountStore.add({ id: 'emp-2', identifier: 'second', password: 'second-pass', displayName: 'موظف ٢', role: 'employee', status: 'active', createdAt: '', updatedAt: '' })
    const late = await w.devices.createEnrollment({ assignedEmployeeId: 'emp-2', label: 'هاتف ٢' })
    w.clock.time = new Date(w.clock.time.getTime() + 16 * 60_000)
    assert.equal((await capture(w.phone().enrollDevice({ code: late.enrollment.code }))).code, CAPTURE_ERROR.enrollmentCodeInvalid)
    assert.equal((await w.devices.listDevices()).find((device) => device.id === late.device.id).status, 'enrollmentExpired')
  })

  test('ANY active employee signs in on ANY approved device (the assignment never restricts); wrong, deactivated and Admin accounts are refused', async () => {
    const w = world()
    w.accountStore.add({ id: 'emp-2', identifier: 'second', password: 'second-pass', displayName: 'موظف ٢', role: 'employee', status: 'active', createdAt: '', updatedAt: '' })
    const { enrollment } = await w.devices.createEnrollment({ assignedEmployeeId: EMPLOYEE, label: 'هاتف' }) // "assigned" to employee 1
    const phone = w.phone()
    await phone.enrollDevice({ code: enrollment.code })
    assert.equal((await capture(phone.login({ identifier: 'admin', password: 'admin-dev' }))).code, 'forbidden', 'capture sessions are for employee accounts')
    assert.equal((await capture(phone.login({ identifier: 'employee', password: 'wrong' }))).code, 'invalidCredentials')
    assert.equal((await capture(phone.login({ identifier: 'disabled', password: 'disabled-dev' }))).code, 'accountDisabled')
    const other = await phone.login({ identifier: 'second', password: 'second-pass' })
    assert.equal(other.user.id, 'emp-2', 'an employee who is NOT the assigned one signs in')
    const session = await phone.login({ identifier: 'employee', password: 'employee-dev' })
    assert.deepEqual(Object.keys(session.user).sort(), ['displayName', 'id'], 'no role: the session is restricted')
    assert.equal(session.user.id, EMPLOYEE)
    const success = w.audit().filter((entry) => entry.action === 'captureLoginSucceeded')
    assert.equal(success.length, 2)
    for (const entry of success) assert.match(entry.subject, /هاتف \[dev-\d+\]/, 'every entry names the device (label and id) and the actor is the employee')
    assert.deepEqual(success.map((entry) => entry.actorId), ['emp-2', EMPLOYEE])
    assert.ok(w.audit().some((entry) => entry.action === 'captureLoginFailed' && entry.outcome === 'failure'))
  })

  test('account switching on one device: sign-out ends the session, the next employee owns their own documents, the previous session is gone', async () => {
    const w = world()
    w.accountStore.add({ id: 'emp-2', identifier: 'second', password: 'second-pass', displayName: 'موظف ٢', role: 'employee', status: 'active', createdAt: '', updatedAt: '' })
    const { enrollment } = await w.devices.createEnrollment({ assignedEmployeeId: EMPLOYEE, label: 'هاتف' })
    const phone = w.phone()
    await phone.enrollDevice({ code: enrollment.code })
    await phone.login({ identifier: 'employee', password: 'employee-dev' })
    const first = await phone.submitDocument({ request: pdfRequest({ file: pdf('first.pdf') }), submissionId: createSubmissionId() })
    await phone.logout()
    assert.equal(await phone.restoreSession(), null, 'the previous employee is signed out')
    assert.equal((await capture(phone.getConfig())).code, 'unauthenticated')
    await phone.login({ identifier: 'second', password: 'second-pass' })
    const second = await phone.submitDocument({ request: pdfRequest({ file: pdf('second.pdf') }), submissionId: createSubmissionId() })
    assert.equal(w.documents.get(first.documentId).ownerId, EMPLOYEE)
    assert.equal(w.documents.get(second.documentId).ownerId, 'emp-2', 'ownership follows the AUTHENTICATED employee, never the device assignment')
    const uploads = w.audit().filter((entry) => entry.action === 'documentUploaded' && !entry.id.startsWith('aud-seed'))
    assert.deepEqual(uploads.map((entry) => entry.actorId), [EMPLOYEE, 'emp-2'])
    for (const entry of uploads) assert.match(entry.subject, /@ هاتف \[dev-\d+\]$/, 'the upload names the device')
    assert.ok(w.audit().some((entry) => entry.action === 'captureSignedOut' && entry.actorId === EMPLOYEE))
  })

  test('a submission is owned by the session employee, stored ONCE, queued FIFO, and visible to the Admin without a copy', async () => {
    const w = world()
    const { enrollment } = await w.devices.createEnrollment({ assignedEmployeeId: EMPLOYEE, label: 'هاتف' })
    const phone = w.phone()
    await phone.enrollDevice({ code: enrollment.code })
    await phone.login({ identifier: 'employee', password: 'employee-dev' })
    const key = createSubmissionId()
    const request = { ...pdfRequest(), ownerId: 'demo-admin' } // a client-supplied owner is ignored
    const answer = await phone.submitDocument({ request, submissionId: key })
    assert.equal(answer.acknowledgedBy, 'mock', 'a simulated acknowledgement is labelled as such')
    assert.equal(answer.duplicate, false)
    const stored = w.documents.get(answer.documentId)
    assert.equal(stored.ownerId, EMPLOYEE)
    assert.equal(w.documents.list().length, 1)
    assert.equal(canView({ id: 'demo-admin', role: 'orgAdmin' }, w.documents.list()[0]), true, 'the Admin sees the same record')
    assert.equal(canView({ id: 'someone-else', role: 'employee' }, w.documents.list()[0]), false)
    assert.ok(w.workflow.engine.snapshot().jobs.some((job) => job.documentId === answer.documentId), 'in the central queue')
  })

  test('idempotency: the same key and document returns the first answer (no new record); the same key with another selection is a conflict', async () => {
    const w = world()
    const { enrollment } = await w.devices.createEnrollment({ assignedEmployeeId: EMPLOYEE, label: 'هاتف' })
    const phone = w.phone()
    await phone.enrollDevice({ code: enrollment.code })
    await phone.login({ identifier: 'employee', password: 'employee-dev' })
    const key = createSubmissionId()
    const file = pdf()
    const first = await phone.submitDocument({ request: pdfRequest({ file }), submissionId: key })
    const again = await phone.submitDocument({ request: pdfRequest({ file }), submissionId: key })
    assert.equal(again.duplicate, true)
    assert.equal(again.documentId, first.documentId)
    assert.equal(w.documents.list().length, 1)
    assert.equal((await capture(phone.submitDocument({ request: pdfRequest({ file, pages: [1] }), submissionId: key }))).code, CAPTURE_ERROR.idempotencyConflict)
    assert.equal((await capture(phone.submitDocument({ request: pdfRequest({ file }), submissionId: 'not-a-key' }))).code, 'invalidInput')
  })

  test('the Admin limits keep their meaning: the file size and the number of SELECTED pages (not captured pages)', async () => {
    const w = world()
    await w.settings.updateSection('uploads', { maxFileSizeMb: 1, maxSelectedPages: 2 })
    const { enrollment } = await w.devices.createEnrollment({ assignedEmployeeId: EMPLOYEE, label: 'هاتف' })
    const phone = w.phone()
    await phone.enrollDevice({ code: enrollment.code })
    await phone.login({ identifier: 'employee', password: 'employee-dev' })
    assert.deepEqual(await phone.getConfig(), { maxFileSizeMb: 1, maxSelectedPages: 2, uploadsAvailable: true, reason: null })
    assert.equal((await capture(phone.submitDocument({ request: pdfRequest({ file: pdf('big.pdf', 2 * 1024 * 1024) }), submissionId: createSubmissionId() }))).code, 'fileTooLarge')
    assert.equal((await capture(phone.submitDocument({ request: pdfRequest({ totalPages: 5 }), submissionId: createSubmissionId() }))).code, 'tooManyPages')
    const ok = await phone.submitDocument({ request: pdfRequest({ totalPages: 5, pages: [2, 4] }), submissionId: createSubmissionId() })
    assert.deepEqual(w.documents.get(ok.documentId).snapshot.selectedPages, [2, 4], 'a five-page capture with two selected pages is accepted')
    assert.equal(w.documents.get(ok.documentId).snapshot.file.totalPages, 5)
  })

  test('revocation stops the device AT ONCE (session, submission, sign-in); replacement issues a new code for the same employee', async () => {
    const w = world()
    const { device, enrollment } = await w.devices.createEnrollment({ assignedEmployeeId: EMPLOYEE, label: 'هاتف' })
    const phone = w.phone()
    await phone.enrollDevice({ code: enrollment.code })
    await phone.login({ identifier: 'employee', password: 'employee-dev' })
    await w.devices.revokeDevice(device.id)
    assert.equal((await phone.getDeviceStatus()).status, 'revoked')
    assert.equal((await capture(phone.submitDocument({ request: pdfRequest(), submissionId: createSubmissionId() }))).code, CAPTURE_ERROR.deviceRevoked)
    assert.equal((await capture(phone.login({ identifier: 'employee', password: 'employee-dev' }))).code, CAPTURE_ERROR.deviceRevoked)
    assert.equal(w.documents.list().length, 0)

    const replaced = await w.devices.replaceDevice(device.id, {})
    assert.equal(replaced.revokedDevice.status, 'revoked')
    assert.equal(replaced.device.assignedEmployeeId, EMPLOYEE, 'the optional assignment is carried over')
    assert.equal(replaced.device.replacesDeviceId, device.id)
    const newPhone = w.phone()
    await newPhone.enrollDevice({ code: replaced.enrollment.code })
    await newPhone.login({ identifier: 'employee', password: 'employee-dev' })
    assert.ok((await newPhone.submitDocument({ request: pdfRequest(), submissionId: createSubmissionId() })).documentId)
    const actions = w.audit().map((entry) => entry.action)
    for (const action of ['deviceEnrollmentCreated', 'deviceEnrolled', 'deviceRevoked', 'deviceReplaced']) assert.ok(actions.includes(action), action)
    assert.equal(w.audit().some((entry) => entry.subject.includes(enrollment.code) || entry.subject.includes(replaced.enrollment.code)), false, 'no code in the audit log')
  })

  test('deactivating the employee ends the capture session (decision 16 applies to stations too)', async () => {
    const w = world()
    const { enrollment } = await w.devices.createEnrollment({ assignedEmployeeId: EMPLOYEE, label: 'هاتف' })
    const phone = w.phone()
    await phone.enrollDevice({ code: enrollment.code })
    await phone.login({ identifier: 'employee', password: 'employee-dev' })
    w.accountStore.update(EMPLOYEE, { status: 'deactivated' })
    assert.equal((await capture(phone.getConfig())).code, 'unauthenticated')
    assert.equal(await phone.restoreSession(), null)
  })
})

// ------------------------------------------------------------------------------------------------ 4. the proposed contract
describe('the HTTP adapters against the development contract server (the PROPOSED contract; not the Backend)', () => {
  let contract
  let running
  before(async () => {
    contract = createContractServer()
    running = await contract.listen(0)
  })
  after(() => running.close())
  beforeEach(() => fetch(`${running.control}/reset`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }))
  const control = (name, body = {}) => fetch(`${running.control}/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

  // A desktop session (the Admin, or an employee in the main application).
  async function desktop(identifier) {
    const password = { employee: 'fixture-employee', employee2: 'fixture-employee2', admin: 'fixture-admin' }[identifier]
    const response = await fetch(`${running.url}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier, password }) })
    const session = await response.json()
    const client = createApiClient({ baseUrl: running.url, getAccessToken: () => session.accessToken })
    return { client, token: session.accessToken, cookie: response.headers.get('set-cookie').split(';')[0], devices: createHttpCaptureDeviceService({ client }) }
  }
  // A phone: the station adapter over a cookie jar (what the browser does with the HttpOnly cookies).
  const phone = () => {
    const fetchImpl = withCookies()
    return { fetchImpl, station: createHttpCaptureStationService({ baseUrl: running.url, fetchImpl }) }
  }
  async function enrolledPhone(admin, { assignedEmployeeId = null, identifier = 'employee', password = 'fixture-employee', label = 'هاتف الاستقبال' } = {}) {
    const issued = await admin.devices.createEnrollment({ assignedEmployeeId, label })
    const device = phone()
    await device.station.enrollDevice({ code: issued.enrollment.code })
    const session = await device.station.login({ identifier, password })
    return { ...device, issued, session }
  }
  const documentsOf = async (session) => (await session.client.get('/documents', { query: { view: 'all', pageSize: 200 } })).items

  test('enrollment: the device cookie is HttpOnly and scoped to the station path; the code works once; an expired code is refused', async () => {
    const admin = await desktop('admin')
    const issued = await admin.devices.createEnrollment({ assignedEmployeeId: 'usr-employee-1', label: 'هاتف' })
    const raw = await fetch(`${running.url}/capture-station/enroll`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enrollmentCode: issued.enrollment.code }) })
    const cookies = raw.headers.getSetCookie()
    assert.ok(cookies.some((cookie) => /^aidp_device=/.test(cookie) && /HttpOnly/.test(cookie) && /SameSite=Strict/.test(cookie) && /Path=\/api\/v1\/capture-station/.test(cookie)))
    const again = await capture(phone().station.enrollDevice({ code: issued.enrollment.code }))
    assert.equal(again.code, CAPTURE_ERROR.enrollmentCodeInvalid)
    const late = await admin.devices.createEnrollment({ assignedEmployeeId: 'usr-employee-2', label: 'هاتف ٢' })
    await control('advance-clock', { ms: 16 * 60_000 })
    assert.equal((await capture(phone().station.enrollDevice({ code: late.enrollment.code }))).code, CAPTURE_ERROR.enrollmentCodeInvalid)
    const later = await desktop('admin') // 16 minutes later the Admin's own 15-minute access token has expired too
    assert.equal((await later.devices.listDevices()).find((device) => device.id === late.device.id).status, 'enrollmentExpired')
    assert.equal(JSON.stringify(await later.devices.listDevices()).includes(issued.enrollment.code), false)
  })

  test('only the Admin manages devices (the server refuses an employee), and a station without a device cookie can do nothing', async () => {
    const employee = await desktop('employee')
    assert.equal((await capture(employee.devices.listDevices())).code, 'forbidden')
    assert.equal((await capture(employee.devices.createEnrollment({ assignedEmployeeId: 'usr-employee-1', label: 'x' }))).code, 'forbidden')
    const stranger = phone()
    assert.deepEqual(await stranger.station.getDeviceStatus(), { status: 'notEnrolled', device: null })
    assert.equal((await capture(stranger.station.login({ identifier: 'employee', password: 'fixture-employee' }))).code, CAPTURE_ERROR.deviceNotEnrolled)
  })

  test('ANY active employee signs in on an approved device, whatever its (optional) assignment; the Admin is refused; the user has no role', async () => {
    const admin = await desktop('admin')
    const issued = await admin.devices.createEnrollment({ assignedEmployeeId: 'usr-employee-1', label: 'هاتف' })
    assert.equal(issued.device.assignedEmployeeId, 'usr-employee-1')
    const device = phone()
    await device.station.enrollDevice({ code: issued.enrollment.code })
    assert.equal((await device.station.login({ identifier: 'employee2', password: 'fixture-employee2' })).user.id, 'usr-employee-2', 'not the assigned employee, and accepted')
    assert.equal((await capture(device.station.login({ identifier: 'admin', password: 'fixture-admin' }))).code, 'forbidden')
    assert.equal((await capture(device.station.login({ identifier: 'disabled', password: 'fixture-disabled' }))).code, 'accountDisabled')
    assert.equal((await capture(device.station.login({ identifier: 'employee', password: 'nope' }))).code, 'invalidCredentials')
    const session = await device.station.login({ identifier: 'employee', password: 'fixture-employee' })
    assert.deepEqual(session.user, { id: 'usr-employee-1', displayName: 'موظف تجريبي (عقد)' })
    assert.equal(device.fetchImpl.jar.has('aidp_capture_refresh'), true)
    assert.equal(device.fetchImpl.jar.has('aidp_refresh'), false, 'no desktop refresh cookie is ever issued to the station')
  })

  test('no privilege escalation: a capture token is refused by desktop and Admin operations; the capture cookie never restores a desktop session', async () => {
    const admin = await desktop('admin')
    const device = await enrolledPhone(admin)
    // read the capture access token the way an attacker with the phone's memory could: from a fresh login over raw HTTP
    const cookie = [...device.fetchImpl.jar].map(([name, value]) => `${name}=${value}`).join('; ')
    const login = await fetch(`${running.url}/capture-station/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ identifier: 'employee', password: 'fixture-employee' }) })
    const captureToken = (await login.json()).accessToken
    for (const [method, path] of [['GET', '/documents'], ['GET', '/queue'], ['GET', '/notifications'], ['GET', '/capture-devices'], ['GET', '/employees'], ['GET', '/settings/limits'], ['POST', '/documents/doc-x/exports'], ['GET', '/documents/fx-ready/original']]) {
      const answer = await fetch(`${running.url}${path}`, { method, headers: { Authorization: `Bearer ${captureToken}`, Cookie: cookie } })
      assert.equal(answer.status, 401, `${method} ${path} must refuse a capture token`)
    }
    const refresh = await fetch(`${running.url}/auth/refresh`, { method: 'POST', headers: { Cookie: cookie } })
    assert.equal(refresh.status, 401, 'the desktop refresh does not accept the capture cookie')
    // ...and a DESKTOP token is not a capture session either.
    const employee = await desktop('employee')
    const config = await fetch(`${running.url}/capture-station/config`, { headers: { Authorization: `Bearer ${employee.token}`, Cookie: cookie } })
    assert.equal(config.status, 401)
  })

  test('submission: ONE record owned by the session employee (a client-supplied owner is ignored), queued FIFO, visible to the Admin, nobody else', async () => {
    const admin = await desktop('admin')
    const device = await enrolledPhone(admin)
    const before = (await documentsOf(admin)).length
    const file = pdf()
    const request = pdfRequest({ file })
    const answer = await device.station.submitDocument({ request, submissionId: createSubmissionId() })
    assert.equal(answer.acknowledgedBy, 'server')
    assert.equal(answer.duplicate, false)
    assert.ok(Number.isInteger(answer.queuePosition))
    const owner = await desktop('employee')
    const mine = (await documentsOf(owner)).find((item) => item.id === answer.documentId)
    assert.equal(mine.ownerId, 'usr-employee-1')
    assert.equal(mine.state, 'pending')
    assert.equal(mine.name, file.name)
    const all = await documentsOf(admin)
    assert.equal(all.length, before + 1, 'one record, no copy for the Admin')
    assert.equal(all.filter((item) => item.id === answer.documentId).length, 1)
    assert.equal((await documentsOf(await desktop('employee2'))).some((item) => item.id === answer.documentId), false)
    const queue = await admin.client.get('/queue')
    assert.ok(queue.jobs.some((job) => job.documentId === answer.documentId && job.state === 'queued'))

    // a hostile client adds an owner field: the server still derives the owner from the session
    const cookie = [...device.fetchImpl.jar].map(([name, value]) => `${name}=${value}`).join('; ')
    const session = await (await fetch(`${running.url}/capture-station/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ identifier: 'employee', password: 'fixture-employee' }) })).json()
    const form = new FormData()
    form.append('file', file, file.name)
    form.append('selectedPages', '[1,2,3]')
    form.append('ownerId', 'usr-admin')
    const hostile = await (await fetch(`${running.url}/capture-station/documents`, { method: 'POST', body: form, headers: { Authorization: `Bearer ${session.accessToken}`, Cookie: cookie, 'Idempotency-Key': createSubmissionId() } })).json()
    assert.equal((await documentsOf(owner)).find((item) => item.id === hostile.documentId).ownerId, 'usr-employee-1')
  })

  test('idempotency: a retry with the same key creates nothing new; the same key with another document is a conflict; a key is required', async () => {
    const admin = await desktop('admin')
    const device = await enrolledPhone(admin)
    const key = createSubmissionId()
    const file = pdf()
    const first = await device.station.submitDocument({ request: pdfRequest({ file }), submissionId: key })
    const count = (await documentsOf(admin)).length
    const retry = await device.station.submitDocument({ request: pdfRequest({ file }), submissionId: key })
    assert.equal(retry.duplicate, true)
    assert.equal(retry.documentId, first.documentId)
    assert.equal((await documentsOf(admin)).length, count)
    assert.equal((await capture(device.station.submitDocument({ request: pdfRequest({ file, pages: [2] }), submissionId: key }))).code, CAPTURE_ERROR.idempotencyConflict)
    assert.equal((await capture(device.station.submitDocument({ request: pdfRequest({ file }), submissionId: 'x' }))).code, 'invalidInput')
  })

  test('the station sends PDFs only and the server re-checks the Admin limits (file size; SELECTED pages)', async () => {
    const admin = await desktop('admin')
    await admin.client.put('/settings/uploads', { maxFileSizeMb: 1, maxSelectedPages: 2 })
    const device = await enrolledPhone(admin)
    assert.deepEqual(await device.station.getConfig(), { maxFileSizeMb: 1, maxSelectedPages: 2, uploadsAvailable: true, reason: null })
    assert.equal((await capture(device.station.submitDocument({ request: pdfRequest({ file: pdf('big.pdf', 2 * 1024 * 1024) }), submissionId: createSubmissionId() }))).code, 'fileTooLarge')
    assert.equal((await capture(device.station.submitDocument({ request: pdfRequest({ totalPages: 4 }), submissionId: createSubmissionId() }))).code, 'tooManyPages')
    const image = new File([new Uint8Array(10)], 'photo.jpg', { type: 'image/jpeg' })
    const jpeg = createProcessingRequest({ file: image, documentKind: 'image', totalPages: 1, mode: 'all', pages: [1] })
    assert.equal((await capture(device.station.submitDocument({ request: jpeg, submissionId: createSubmissionId() }))).code, 'unsupportedFileType')
    assert.ok((await device.station.submitDocument({ request: pdfRequest({ totalPages: 4, pages: [1, 3] }), submissionId: createSubmissionId() })).documentId)
  })

  test('revocation ends everything at once: config, submission, refresh and sign-in are refused; the status says "revoked"', async () => {
    const admin = await desktop('admin')
    const device = await enrolledPhone(admin)
    await admin.devices.revokeDevice(device.issued.device.id)
    assert.equal((await device.station.getDeviceStatus()).status, 'revoked')
    for (const call of [() => device.station.getConfig(), () => device.station.submitDocument({ request: pdfRequest(), submissionId: createSubmissionId() }), () => device.station.restoreSession(), () => device.station.login({ identifier: 'employee', password: 'fixture-employee' })]) {
      assert.equal((await capture(call())).code, CAPTURE_ERROR.deviceRevoked)
    }
    const events = contract.deviceEvents().map((event) => event.action)
    for (const action of ['deviceEnrollmentCreated', 'deviceEnrolled', 'captureLoginSucceeded', 'deviceRevoked']) assert.ok(events.includes(action), action)
    assert.equal(JSON.stringify(contract.deviceEvents()).includes(device.issued.enrollment.code), false, 'no code is recorded')
  })

  test('replacement: the old phone stops at once; the new code enrolls the replacement (the optional assignment is carried over)', async () => {
    const admin = await desktop('admin')
    const old = await enrolledPhone(admin, { assignedEmployeeId: 'usr-employee-1' })
    const replaced = await admin.devices.replaceDevice(old.issued.device.id, { label: 'هاتف بديل' })
    assert.equal(replaced.revokedDevice.status, 'revoked')
    assert.equal(replaced.device.label, 'هاتف بديل')
    assert.equal(replaced.device.assignedEmployeeId, 'usr-employee-1')
    assert.equal(replaced.device.replacesDeviceId, old.issued.device.id)
    assert.equal((await capture(old.station.getConfig())).code, CAPTURE_ERROR.deviceRevoked)
    const fresh = phone()
    await fresh.station.enrollDevice({ code: replaced.enrollment.code })
    await fresh.station.login({ identifier: 'employee', password: 'fixture-employee' })
    assert.ok((await fresh.station.submitDocument({ request: pdfRequest(), submissionId: createSubmissionId() })).documentId)
  })

  test('session expiry: an expired capture token is renewed silently once from the capture refresh cookie; after sign-out nothing works', async () => {
    const admin = await desktop('admin')
    const device = await enrolledPhone(admin)
    await control('advance-clock', { ms: 901_000 })
    assert.ok((await device.station.getConfig()).maxSelectedPages > 0, 'renewed silently')
    await device.station.logout()
    assert.equal((await capture(device.station.getConfig())).code, 'unauthenticated')
    assert.equal(await device.station.restoreSession(), null)
  })

  test('account switching on ONE device: the next employee owns their documents; the previous session cannot be revived; events name employee AND device', async () => {
    const admin = await desktop('admin')
    const device = await enrolledPhone(admin, { assignedEmployeeId: 'usr-employee-1' })
    const deviceId = device.issued.device.id
    const firstCookie = device.fetchImpl.jar.get('aidp_capture_refresh')
    const mine = await device.station.submitDocument({ request: pdfRequest({ file: pdf('first.pdf') }), submissionId: createSubmissionId() })
    await device.station.logout()
    await device.station.login({ identifier: 'employee2', password: 'fixture-employee2' })
    const theirs = await device.station.submitDocument({ request: pdfRequest({ file: pdf('second.pdf') }), submissionId: createSubmissionId() })
    const all = await documentsOf(admin)
    assert.equal(all.find((item) => item.id === mine.documentId).ownerId, 'usr-employee-1')
    assert.equal(all.find((item) => item.id === theirs.documentId).ownerId, 'usr-employee-2', 'owner = authenticated employee, never the device assignment')
    const revived = await fetch(`${running.url}/capture-station/refresh`, { method: 'POST', headers: { Cookie: `aidp_device=${device.fetchImpl.jar.get('aidp_device')}; aidp_capture_refresh=${firstCookie}` } })
    assert.equal(revived.status, 401, 'the previous employee\'s capture session ended at sign-out')
    // switching WITHOUT signing out first: the new sign-in also ends the session the browser held
    const switchedFrom = device.fetchImpl.jar.get('aidp_capture_refresh')
    await device.station.login({ identifier: 'employee', password: 'fixture-employee' })
    const stale = await fetch(`${running.url}/capture-station/refresh`, { method: 'POST', headers: { Cookie: `aidp_device=${device.fetchImpl.jar.get('aidp_device')}; aidp_capture_refresh=${switchedFrom}` } })
    assert.equal(stale.status, 401)
    const events = contract.deviceEvents()
    const of = (action) => events.filter((event) => event.action === action)
    assert.deepEqual(of('captureLoginSucceeded').map((event) => [event.actorId, event.deviceId]), [['usr-employee-1', deviceId], ['usr-employee-2', deviceId], ['usr-employee-1', deviceId]])
    assert.deepEqual(of('documentUploaded').map((event) => [event.actorId, event.deviceId]), [['usr-employee-1', deviceId], ['usr-employee-2', deviceId]])
    assert.deepEqual(of('captureSignedOut').map((event) => [event.actorId, event.deviceId]), [['usr-employee-1', deviceId]])
  })

  test('deactivating the employee ends their capture session (decision 16)', async () => {
    const admin = await desktop('admin')
    const device = await enrolledPhone(admin)
    await admin.client.post('/employees/usr-employee-1/deactivate')
    assert.equal((await capture(device.station.getConfig())).code, 'unauthenticated')
  })

  test('concurrent submissions from two employees on two stations: both stored once, owned correctly, queued in arrival order', async () => {
    const admin = await desktop('admin')
    const first = await enrolledPhone(admin)
    const second = await enrolledPhone(admin, { identifier: 'employee2', password: 'fixture-employee2', label: 'هاتف ٢' })
    const answers = await Promise.all([
      first.station.submitDocument({ request: pdfRequest({ file: pdf('a.pdf') }), submissionId: createSubmissionId() }),
      second.station.submitDocument({ request: pdfRequest({ file: pdf('b.pdf') }), submissionId: createSubmissionId() }),
      first.station.submitDocument({ request: pdfRequest({ file: pdf('c.pdf') }), submissionId: createSubmissionId() }),
    ])
    assert.equal(new Set(answers.map((answer) => answer.documentId)).size, 3)
    const all = await documentsOf(admin)
    const owners = Object.fromEntries(all.filter((item) => answers.some((answer) => answer.documentId === item.id)).map((item) => [item.name, item.ownerId]))
    assert.deepEqual(owners, { 'a.pdf': 'usr-employee-1', 'b.pdf': 'usr-employee-2', 'c.pdf': 'usr-employee-1' })
    const positions = (await admin.client.get('/queue')).jobs.filter((job) => answers.some((answer) => answer.documentId === job.documentId)).map((job) => job.position)
    assert.equal(new Set(positions).size, 3, 'every document has its own FIFO place')
  })

  test('a submission whose answer is lost is retried with the SAME key and creates ONE document (interrupted upload)', async () => {
    const admin = await desktop('admin')
    const device = await enrolledPhone(admin)
    const key = createSubmissionId()
    const file = pdf()
    // The first attempt reaches the server, but its answer never reaches the phone (connection dropped).
    let drop = true
    const lossy = createHttpCaptureStationService({
      baseUrl: running.url,
      fetchImpl: async (url, init) => {
        const answer = await device.fetchImpl(url, init)
        if (drop && String(url).endsWith('/capture-station/documents')) {
          drop = false
          throw new TypeError('Failed to fetch')
        }
        return answer
      },
    })
    await lossy.restoreSession()
    const lost = await capture(lossy.submitDocument({ request: pdfRequest({ file }), submissionId: key }))
    assert.equal(lost.code, 'network')
    assert.equal(outcomeOfFailure(lost.code), SUBMISSION_OUTCOME.unknown)
    const retried = await lossy.submitDocument({ request: pdfRequest({ file }), submissionId: key })
    assert.equal(retried.duplicate, true)
    assert.equal((await documentsOf(admin)).filter((item) => item.name === file.name).length, 1)
  })
})

describe('HTTP adapters with scripted answers (shapes, errors, secrets)', () => {
  test('the station adapter keeps the token in memory, sends it only to capture operations, and sends the idempotency key', async () => {
    const fetchImpl = scripted({
      'POST /capture-station/login': jsonResponse({ accessToken: 'cap-1', expiresIn: 900, user: { id: 'u', displayName: 'n', role: 'admin' }, device: { id: 'd', label: 'l', status: 'active' } }),
      'POST /capture-station/documents': jsonResponse({ submissionId: 'k', documentId: 'doc-1', queuePosition: 2, receivedAt: '2026-12-02T10:00:00Z', duplicate: false }, { status: 202 }),
    })
    const station = createHttpCaptureStationService({ baseUrl: BASE, fetchImpl })
    const session = await station.login({ identifier: 'e', password: 'secret-password' })
    assert.deepEqual(session.user, { id: 'u', displayName: 'n' }, 'a role sent by the server is not adopted')
    const key = createSubmissionId()
    await station.submitDocument({ request: pdfRequest(), submissionId: key })
    const sent = fetchImpl.last()
    assert.equal(sent.headers.authorization, 'Bearer cap-1')
    assert.equal(sent.headers['idempotency-key'], key)
    assert.equal(sent.credentials, 'include')
    assert.ok(sent.rawBody instanceof FormData)
    assert.equal(sent.rawBody.get('ownerId'), null, 'the client never sends an owner')
    assert.equal(fetchImpl.requests[0].headers.authorization, undefined, 'no token on the sign-in request')
  })

  test('error answers become CaptureError codes; only numeric details survive; no server message is kept', async () => {
    const error = toCaptureError(Object.assign(new Error('x'), { name: 'ApiError' }))
    assert.equal(error.code, 'unknown')
    const fetchImpl = scripted({ 'POST /capture-station/enroll': errorResponse(400, 'enrollmentCodeInvalid', { details: { secret: 'C:\\srv', attempts: 3 } }) })
    const failure = await capture(createHttpCaptureStationService({ baseUrl: BASE, fetchImpl }).enrollDevice({ code: 'abcd-efgh-jkmn' }))
    assert.equal(failure.code, CAPTURE_ERROR.enrollmentCodeInvalid)
    assert.deepEqual(failure.details, { attempts: 3 })
    assert.equal(fetchImpl.last().body.enrollmentCode, 'ABCDEFGHJKMN', 'the code is sent normalised')
  })

  test('a 401 without an envelope at sign-in means wrong credentials, not "session over"; device-status 401 means "not enrolled"', async () => {
    const fetchImpl = scripted({ 'POST /capture-station/login': new Response(null, { status: 401 }), 'GET /capture-station/device': errorResponse(401, 'deviceNotEnrolled') })
    const station = createHttpCaptureStationService({ baseUrl: BASE, fetchImpl })
    assert.equal((await capture(station.login({ identifier: 'a', password: 'b' }))).code, 'invalidCredentials')
    assert.deepEqual(await station.getDeviceStatus(), { status: 'notEnrolled', device: null })
  })

  test('a malformed answer is an error, never a guessed success (submission and device list)', async () => {
    const station = createHttpCaptureStationService({ baseUrl: BASE, fetchImpl: scripted({ 'POST /capture-station/documents': jsonResponse({ ok: true }, { status: 202 }) }) })
    assert.equal((await capture(station.submitDocument({ request: pdfRequest(), submissionId: createSubmissionId() }))).code, 'unknown')
    const devices = createHttpCaptureDeviceService({ client: createApiClient({ baseUrl: BASE, fetchImpl: scripted({ 'GET /capture-devices': jsonResponse([{ id: 'a', label: 'x', status: 'banana' }, { id: 'b', label: 'y', status: 'active' }]) }) }) })
    assert.deepEqual((await devices.listDevices()).map((device) => device.id), ['b'], 'an unknown status is dropped, never mislabelled')
  })
})

// ------------------------------------------------------------------------------------------------ 5. build, routing, bundle, privacy
describe('separate entry, lazy loading, desktop without a camera, offline and privacy (static guarantees)', () => {
  const walk = (directory) => readdirSync(directory).flatMap((name) => (statSync(join(directory, name)).isDirectory() ? walk(join(directory, name)) : [join(directory, name)]))

  test('main.jsx starts EITHER the station OR the desktop, both lazily; the desktop bootstrap imports nothing of the station or the camera', () => {
    const main = read('src/main.jsx')
    assert.match(main, /isCaptureStationPath\(window\.location\.pathname\) \? import\('\.\/station\/startStation\.jsx'\)/)
    assert.match(main, /import\('\.\/bootstrap\.jsx'\)/)
    const bootstrap = read('src/bootstrap.jsx')
    assert.doesNotMatch(bootstrap, /station|capture/i)
    const station = read('src/station/startStation.jsx').replace(/\/\/[^\n]*/g, '')
    assert.doesNotMatch(station, /AuthProvider|bootstrap|AppRoutes/, 'the station has no desktop session or screens')
  })

  test('the station offers no desktop function (dashboard, archive, review, export, administration, deletion, reassignment)', () => {
    const code = walk('src/station').map((file) => read(file)).join('\n')
    assert.doesNotMatch(code, /ROUTES\.(dashboard|archive|corrections|reviewDocument|admin\w*|upload|templates|notifications|settings)\b/)
    assert.doesNotMatch(code, /documentService|exportService|approvalService|recycleBinService|employeeService|reviewPath|AppLayout|Sidebar/)
    assert.doesNotMatch(code, /assign(ed)?To|reassign|transfer/i, 'Decision 54 is not implemented')
    assert.match(code, /createCaptureStationService/)
  })

  test('the Admin pages, including the device page, are route-level lazy chunks behind the Admin guard', () => {
    const routes = read('src/routes/AppRoutes.jsx')
    for (const page of ['AdminEmployeesPage', 'AuditLogPage', 'BackupsPage', 'CaptureDevicesPage', 'RecycleBinPage', 'StoragePage', 'SystemSettingsPage']) {
      assert.match(routes, new RegExp(`const ${page} = lazy\\(\\(\\) => import\\('\\.\\./pages/${page}\\.jsx'\\)\\)`), page)
      assert.doesNotMatch(routes, new RegExp(`^import ${page} from`, 'm'), page)
    }
    const guarded = routes.slice(routes.indexOf('<RequireRole roles={ADMIN_ROLES} />'), routes.indexOf('</Route>', routes.indexOf('<RequireRole roles={ADMIN_ROLES} />')))
    assert.match(guarded, /ROUTES\.adminDevices/)
    assert.match(read('src/station/StationWorkspace.jsx'), /lazy\(\(\) => import\('\.\.\/components\/capture\/CameraCaptureDialog\.jsx'\)\)/)
  })

  test('the built bundle (when dist/ exists): station and camera are their own chunks, the desktop start-up chunk holds neither, every chunk but PDF.js is under 500 kB', () => {
    const assets = 'dist/assets'
    if (!existsSync(assets)) return
    const names = readdirSync(assets).filter((name) => name.endsWith('.js'))
    const chunk = (pattern) => names.find((name) => pattern.test(name))
    assert.ok(chunk(/^startStation-.*\.js$/), 'the station entry chunk')
    assert.ok(chunk(/^CameraCaptureDialog-.*\.js$/), 'the camera dialog chunk')
    assert.ok(chunk(/^CaptureDevicesPage-.*\.js$/), 'the device page chunk')
    const bootstrap = read(join(assets, chunk(/^bootstrap-.*\.js$/)))
    assert.doesNotMatch(bootstrap, /PDFDocument|getUserMedia|capture-station\/documents/, 'no pdf-lib, camera or station code at desktop start-up')
    for (const name of names) {
      if (/^pdf(.worker)?[.-]/.test(name)) continue
      assert.ok(statSync(join(assets, name)).size < 500_000, `${name}`)
    }
    assert.ok(statSync(join(assets, chunk(/^bootstrap-.*\.js$/))).size < 450_000, 'the start-up chunk has headroom again')
  })

  test('the upload and station PDF preview draws with the bundled PDF.js on a canvas: no <object>, <embed> or <iframe> (CSP object-src \'none\' kept)', () => {
    const viewer = read('src/components/upload/PdfViewer.jsx')
    assert.match(viewer, /openPdfDocument\(file\)/)
    assert.match(viewer, /<canvas/)
    assert.match(viewer, /\.destroy\(\)/, 'the parsed document is released')
    const code = (file) => read(file).replace(/\/\/[^\n]*|\{\/\*[\s\S]*?\*\/\}/g, '')
    for (const file of ['src/components/upload/PdfViewer.jsx', 'src/components/upload/DocumentPreview.jsx']) assert.doesNotMatch(code(file), /<object|<embed|<iframe/, file)
    assert.doesNotMatch(read('src/components/upload/DocumentPreview.jsx'), /target="_blank"/, 'no blob: URL opened in a tab with the native viewer')
    const csp = read('scripts/browser-checks/csp.check.mjs')
    assert.match(csp, /object-src 'none'/, 'the evaluated policy still forbids plugins')
  })

  test('station code: no external URL, no storage of images or tokens, no logging, no gallery writes', () => {
    const files = [...walk('src/station'), 'src/state/station/stationStore.js', 'src/state/station/stationDocument.js', 'src/services/httpCaptureStationService.js', 'src/services/captureStationService.js', 'src/services/httpCaptureDeviceService.js', 'src/pages/CaptureDevicesPage.jsx']
    for (const file of files) {
      const code = read(file).replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '')
      assert.doesNotMatch(code, /https?:\/\//, file)
      assert.doesNotMatch(code, /localStorage|sessionStorage|indexedDB|document\.cookie|caches\./, file)
      assert.doesNotMatch(code, /console\.(log|info|debug|warn|error)/, file)
      assert.doesNotMatch(code, /download=|showSaveFilePicker|navigator\.share/, file)
    }
  })

  test('every development simulation of Decision 53 is reachable only through the DEV branch of its factory', () => {
    for (const [factory, mock] of [['src/services/captureStationService.js', 'createMockCaptureStationService()'], ['src/services/captureDeviceService.js', 'createMockCaptureDeviceService()']]) {
      assert.match(read(factory), new RegExp(`getServiceMode\\(\\) === SERVICE_MODE\\.mock && import\\.meta\\.env\\?\\.DEV\\) return ${mock.replace(/[()]/g, '\\$&')}`))
    }
    assert.ok(createSequentialIdGenerator) // (the module graph above loaded without a browser)
  })
})

// keep the event loop clean for the next file
after(async () => {
  await tick()
})
