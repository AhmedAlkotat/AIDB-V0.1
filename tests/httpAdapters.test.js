// Batch E / Wave 2: the HTTP adapters of the services (everything except the authentication, which has its own file, and the
// document service, tested in documentService.test.js). Every adapter is driven through the REAL API client over a scripted
// fetch, so the tests assert what is really SENT (method, path, query, body), how the answer is mapped, and how every kind of
// failure ends: refused by the server (401 / 403 / 404 / 409 / 400 / 5xx), the network, a malformed body, a cancellation.
//
// These prove the adapters match the PROPOSED contract (docs/api/openapi.draft.yaml). They say nothing about the real Backend.

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { ApiError } from '../src/services/apiClient.js'
import { EMPLOYEE_ERROR, EmployeeError } from '../src/services/employeeErrors.js'
import { createHttpAuditLogService, createHttpBackupService, createHttpRecycleBinService, createHttpTemplateService, toBackup } from '../src/services/httpAdminServices.js'
import { createHttpEmployeeService } from '../src/services/httpEmployeeService.js'
import { createHttpNotificationService } from '../src/services/httpNotificationService.js'
import { createHttpSettingsService, createHttpStorageService } from '../src/services/httpSettingsService.js'
import { createHttpApprovalService, createHttpDocumentWorkflowService, createHttpEditLockService, createHttpExportService } from '../src/services/httpWorkflowServices.js'
import { SYSTEM_ERROR, SystemError } from '../src/services/systemErrors.js'
import { WORKFLOW_ERROR } from '../src/services/workflowErrors.js'
import { binaryResponse, clientFor, deferredPromise, errorResponse, jsonResponse, noContent, scripted } from './httpHelpers.js'

const rejectsWith = (promise, code, ErrorClass = SystemError) => assert.rejects(promise, (error) => error instanceof ErrorClass && error.code === code)

// ------------------------------------------------------------------------------------------------------------------
describe('employees (Admin): request mapping, answers and refusals', () => {
  const dto = (id, extra = {}) => ({ id, displayName: `موظف ${id}`, identifier: `user.${id}`, status: 'active', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z', ...extra })
  const make = (routes) => {
    const fetchImpl = scripted(routes)
    return { fetchImpl, service: createHttpEmployeeService({ client: clientFor(fetchImpl, { getAccessToken: () => 'tok-1' }) }) }
  }

  test('every operation is sent to the documented endpoint with the documented body, and carries the bearer token', async () => {
    const { fetchImpl, service } = make({
      'GET /employees': jsonResponse([dto('a'), dto('b', { status: 'deactivated' })]),
      'POST /employees': jsonResponse(dto('c'), { status: 201 }),
      'PATCH /employees/a': jsonResponse(dto('a', { displayName: 'جديد' })),
      'PUT /employees/a/password': noContent(),
      'POST /employees/a/deactivate': jsonResponse(dto('a', { status: 'deactivated' })),
      'POST /employees/a/reactivate': jsonResponse(dto('a')),
    })
    assert.deepEqual((await service.listEmployees()).map((employee) => [employee.id, employee.status]), [['a', 'active'], ['b', 'deactivated']])
    assert.equal((await service.createEmployee({ displayName: 'ن', identifier: 'new.one', password: 'Strong-pass-1' })).id, 'c')
    assert.equal((await service.updateEmployee('a', { displayName: 'جديد', identifier: 'user.a' })).displayName, 'جديد')
    assert.equal(await service.setEmployeePassword('a', 'Another-pass-2'), undefined)
    assert.equal((await service.deactivateEmployee('a')).status, 'deactivated')
    assert.equal((await service.reactivateEmployee('a')).status, 'active')

    const sent = Object.fromEntries(fetchImpl.requests.map((request) => [request.key, request.body]))
    assert.deepEqual(sent['POST /employees'], { displayName: 'ن', identifier: 'new.one', password: 'Strong-pass-1' })
    assert.deepEqual(sent['PATCH /employees/a'], { displayName: 'جديد', identifier: 'user.a' })
    assert.deepEqual(sent['PUT /employees/a/password'], { password: 'Another-pass-2' })
    assert.ok(fetchImpl.requests.every((request) => request.headers.authorization === 'Bearer tok-1'))
  })

  test('an employee is never returned with a password, and a malformed account or list is an error, not a guess', async () => {
    const { service } = make({ 'GET /employees': jsonResponse([{ ...dto('a'), password: 'leak' }]) })
    assert.equal(Object.hasOwn((await service.listEmployees())[0], 'password'), false)
    const bad = make({ 'GET /employees': jsonResponse([{ id: 'x' }]) }).service
    await rejectsWith(bad.listEmployees(), EMPLOYEE_ERROR.unknown, EmployeeError)
    const notAList = make({ 'GET /employees': jsonResponse({ items: [] }) }).service
    await rejectsWith(notAList.listEmployees(), EMPLOYEE_ERROR.unknown, EmployeeError)
  })

  test('the server\'s validation fields and codes reach the form: invalid input, duplicate identifier, forbidden, not found', async () => {
    const { service } = make({
      'POST /employees': [errorResponse(400, 'invalidInput', { fields: { identifier: 'tooShort', password: 'tooShort' } }), errorResponse(409, 'duplicateIdentifier')],
      'GET /employees': errorResponse(403, 'forbidden'),
      'POST /employees/zz/deactivate': errorResponse(404, 'notFound'),
    })
    await assert.rejects(service.createEmployee({}), (error) => error instanceof EmployeeError && error.code === EMPLOYEE_ERROR.invalidInput && error.fields.identifier === 'tooShort' && error.fields.password === 'tooShort')
    await rejectsWith(service.createEmployee({}), EMPLOYEE_ERROR.duplicateIdentifier, EmployeeError)
    await rejectsWith(service.listEmployees(), EMPLOYEE_ERROR.forbidden, EmployeeError)
    await rejectsWith(service.deactivateEmployee('zz'), EMPLOYEE_ERROR.notFound, EmployeeError)
  })

  test('an id with unusual characters can never change the path it is put into', async () => {
    const { fetchImpl, service } = make({ 'POST /employees/a%2Fb%3Fc/deactivate': jsonResponse(dto('a/b?c', { status: 'deactivated' })) })
    await service.deactivateEmployee('a/b?c')
    assert.equal(fetchImpl.last().path, '/employees/a%2Fb%3Fc/deactivate')
  })

  test('there is no way to delete an account', () => {
    assert.deepEqual(Object.keys(make({}).service).filter((name) => /delete|remove|destroy|purge/i.test(name)), [])
  })
})

// ------------------------------------------------------------------------------------------------------------------
describe('settings and storage', () => {
  const settings = () => ({
    uploads: { maxFileSizeMb: 12, maxSelectedPages: 80 },
    recycleBin: { autoDelete: true, retentionDays: 20 },
    audit: { categories: { approval: true, uploads: false }, retentionDays: 60 },
    backups: { scheduleEnabled: true, frequency: 'daily', time: '03:00', weekday: 5, retentionMode: 'count', retentionCount: 5, retentionDays: 30, localPath: '', externalPath: '' },
    storage: { warningPercent: 70, criticalPercent: 85 },
  })
  const make = (routes) => {
    const fetchImpl = scripted(routes)
    return { fetchImpl, settingsService: createHttpSettingsService({ client: clientFor(fetchImpl) }), storageService: createHttpStorageService({ client: clientFor(fetchImpl) }) }
  }

  test('settings are read, previewed and written per section; numbers typed as text are sent as numbers', async () => {
    const { fetchImpl, settingsService } = make({
      'GET /settings': jsonResponse(settings()),
      'GET /settings/limits': jsonResponse({ maxFileSizeMb: 12, maxSelectedPages: 80 }),
      'POST /settings/uploads/preview': jsonResponse({ recycleBinExpiring: 2, auditEntriesExpiring: 0 }),
      'PUT /settings/uploads': jsonResponse(settings()),
    })
    assert.equal((await settingsService.getSettings()).uploads.maxFileSizeMb, 12)
    assert.deepEqual(await settingsService.getLimits(), { maxFileSizeMb: 12, maxSelectedPages: 80 })
    const impact = await settingsService.previewImpact('uploads', { maxFileSizeMb: '9', maxSelectedPages: '50' })
    assert.equal(impact.recycleBinExpiring, 2)
    await settingsService.updateSection('uploads', { maxFileSizeMb: '9', maxSelectedPages: '50' })
    assert.deepEqual(fetchImpl.requests.find((request) => request.key === 'PUT /settings/uploads').body, { maxFileSizeMb: 9, maxSelectedPages: 50 })
  })

  test('an unknown section is refused BEFORE any request; a settings answer without a section is an error (no invented defaults)', async () => {
    const { fetchImpl, settingsService } = make({ 'GET /settings': jsonResponse({ uploads: { maxFileSizeMb: 1, maxSelectedPages: 1 } }) })
    await rejectsWith(settingsService.updateSection('../admin', {}), SYSTEM_ERROR.invalidInput)
    assert.equal(fetchImpl.requests.length, 0)
    await rejectsWith(settingsService.getSettings(), SYSTEM_ERROR.unknown)
  })

  test('the server\'s field errors reach the form; a non-Admin is forbidden; a malformed limits answer is an error', async () => {
    const { settingsService } = make({
      'PUT /settings/storage': errorResponse(400, 'invalidInput', { fields: { criticalPercent: 'mustDiffer' } }),
      'GET /settings': errorResponse(403, 'forbidden'),
      'GET /settings/limits': jsonResponse({ maxFileSizeMb: 'ten' }),
    })
    await assert.rejects(settingsService.updateSection('storage', { warningPercent: 80, criticalPercent: 80 }), (error) => error.code === SYSTEM_ERROR.invalidInput && error.fields.criticalPercent === 'mustDiffer')
    await rejectsWith(settingsService.getSettings(), SYSTEM_ERROR.forbidden)
    await rejectsWith(settingsService.getLimits(), SYSTEM_ERROR.unknown)
  })

  test('storage: the percentage and the level are derived from the server\'s figures and ITS thresholds', async () => {
    const answer = (usedBytes) => jsonResponse({ totalBytes: 1000, usedBytes, breakdown: { originals: 1 }, thresholds: { warningPercent: 70, criticalPercent: 85 } })
    const { storageService } = make({ 'GET /storage/status': [answer(500), answer(750), answer(900), answer(1000)] })
    const levels = []
    for (let index = 0; index < 4; index += 1) {
      const status = await storageService.getStatus()
      levels.push([status.usedPercent, status.level])
    }
    assert.deepEqual(levels, [[50, 'ok'], [75, 'warning'], [90, 'critical'], [100, 'full']])
    const broken = make({ 'GET /storage/status': jsonResponse({ totalBytes: 'x' }) }).storageService
    await rejectsWith(broken.getStatus(), SYSTEM_ERROR.unknown)
  })
})

// ------------------------------------------------------------------------------------------------------------------
describe('notifications', () => {
  const make = (routes) => {
    const fetchImpl = scripted(routes)
    return { fetchImpl, service: createHttpNotificationService({ client: clientFor(fetchImpl) }) }
  }

  test('the list is mapped to the shell\'s view (read -> unread); a notification the screens cannot describe is dropped', async () => {
    const { service } = make({
      'GET /notifications': jsonResponse([
        { id: 'n1', type: 'processingCompleted', createdAt: '2026-01-02T00:00:00Z', documentId: 'd1', documentName: 'تقرير', read: false },
        { id: 'n2', type: 'storageWarning', createdAt: '2026-01-01T00:00:00Z', read: true, params: { percent: 81 } },
        { id: 'n3', type: 'somethingNew', createdAt: '2026-01-01T00:00:00Z', read: false },
        { type: 'processingFailed' },
      ]),
    })
    const items = await service.list()
    assert.deepEqual(items.map((item) => [item.id, item.unread]), [['n1', true], ['n2', false]])
    assert.deepEqual(items[0], { id: 'n1', type: 'processingCompleted', createdAt: '2026-01-02T00:00:00Z', documentId: 'd1', documentName: 'تقرير', params: {}, unread: true })
    assert.deepEqual(items[1].params, { percent: 81 })
  })

  test('mark read / mark all read use the documented endpoints and tell the subscribers; a 404 is reported', async () => {
    const { fetchImpl, service } = make({ 'POST /notifications/n1/read': noContent(), 'POST /notifications/read-all': noContent(), 'POST /notifications/gone/read': errorResponse(404, 'notFound') })
    let signals = 0
    const stop = service.subscribe(() => (signals += 1))
    await service.markRead('n1')
    await service.markAllRead()
    assert.equal(signals, 2)
    stop()
    await service.markRead('n1')
    assert.equal(signals, 2)
    await rejectsWith(service.markRead('gone'), SYSTEM_ERROR.notFound)
    assert.equal(fetchImpl.count('POST /notifications/read-all'), 1)
  })

  test('a malformed list is an error, never an empty bell', async () => {
    await rejectsWith(make({ 'GET /notifications': jsonResponse({ nope: true }) }).service.list(), SYSTEM_ERROR.unknown)
  })
})

// ------------------------------------------------------------------------------------------------------------------
describe('recycle bin', () => {
  const deleted = (id, extra = {}) => ({ id, name: `${id}.pdf`, ownerId: 'u1', state: 'readyForReview', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', revision: 3, totalPages: 2, selectedCount: 2, reviewedCount: 0, deletedAt: '2026-01-10T00:00:00.000Z', deletedBy: 'usr-admin', ...extra })
  const now = () => new Date('2026-01-15T00:00:00.000Z')

  test('the server\'s purgeAt is used as it is (a date, or null = never deleted automatically)', async () => {
    const fetchImpl = scripted({ 'GET /recycle-bin': jsonResponse([deleted('a', { purgeAt: '2026-01-20T00:00:00.000Z' }), deleted('b', { purgeAt: null })]) })
    const service = createHttpRecycleBinService({ client: clientFor(fetchImpl), now })
    const [a, b] = await service.listDeleted()
    assert.deepEqual([a.purgeAt, a.daysRemaining, b.purgeAt, b.daysRemaining], ['2026-01-20T00:00:00.000Z', 5, null, null])
    assert.equal(fetchImpl.count('GET /settings'), 0) // nothing to derive
  })

  test('without a purgeAt from the server it is derived from the Admin\'s retention settings; if they cannot be read the list still shows', async () => {
    const withSettings = scripted({ 'GET /recycle-bin': jsonResponse([deleted('a')]), 'GET /settings': jsonResponse({ recycleBin: { autoDelete: true, retentionDays: 30 } }) })
    const [item] = await createHttpRecycleBinService({ client: clientFor(withSettings), now }).listDeleted()
    assert.equal(item.purgeAt, '2026-02-09T00:00:00.000Z')
    assert.equal(item.daysRemaining, 25)
    assert.equal(item.deletedBy, 'usr-admin')
    assert.equal(item.name, 'a.pdf')

    const off = scripted({ 'GET /recycle-bin': jsonResponse([deleted('a')]), 'GET /settings': jsonResponse({ recycleBin: { autoDelete: false, retentionDays: 30 } }) })
    assert.equal((await createHttpRecycleBinService({ client: clientFor(off), now }).listDeleted())[0].daysRemaining, null)

    const unreadable = scripted({ 'GET /recycle-bin': jsonResponse([deleted('a')]), 'GET /settings': errorResponse(500, 'unknown') })
    const [kept] = await createHttpRecycleBinService({ client: clientFor(unreadable), now }).listDeleted()
    assert.equal(kept.purgeAt, null)
  })

  test('move to the bin reports whether processing was cancelled; restore and delete for good use the documented endpoints; refusals are reported', async () => {
    const fetchImpl = scripted({
      'POST /documents/d1/trash': jsonResponse({ cancelledProcessing: true }),
      'POST /recycle-bin/d1/restore': noContent(),
      'DELETE /recycle-bin/d1': noContent(),
      'POST /documents/d2/trash': errorResponse(403, 'forbidden'),
      'DELETE /recycle-bin/d3': errorResponse(404, 'notFound'),
    })
    const service = createHttpRecycleBinService({ client: clientFor(fetchImpl), now })
    assert.deepEqual(await service.moveToBin('d1'), { cancelledProcessing: true })
    assert.equal(await service.restore('d1'), undefined)
    assert.equal(await service.deletePermanently('d1'), undefined)
    await rejectsWith(service.moveToBin('d2'), SYSTEM_ERROR.forbidden)
    await rejectsWith(service.deletePermanently('d3'), SYSTEM_ERROR.notFound)
  })

  test('a move-to-bin answer that does not say whether processing was cancelled is an error (nothing is assumed)', async () => {
    const service = createHttpRecycleBinService({ client: clientFor(scripted({ 'POST /documents/d1/trash': jsonResponse({}) })), now })
    await rejectsWith(service.moveToBin('d1'), SYSTEM_ERROR.unknown)
  })
})

// ------------------------------------------------------------------------------------------------------------------
describe('backups', () => {
  const backup = (id, extra = {}) => ({ id, type: 'manual', status: 'completed', createdAt: `2026-01-0${id.slice(-1)}T02:00:00Z`, protected: false, sizeBytes: 1024, location: 'local', encrypted: true, ...extra })
  const make = (routes) => {
    const fetchImpl = scripted(routes)
    return { fetchImpl, service: createHttpBackupService({ client: clientFor(fetchImpl) }) }
  }

  test('the list is newest first and the contract\'s single `location` becomes the screens\' `locations` (CONTRACT DISCREPANCY, Q-E5)', async () => {
    const { service } = make({ 'GET /backups': jsonResponse([backup('b1'), backup('b3', { locations: ['local', 'external'] }), backup('b2', { location: null })]) })
    const list = await service.listBackups()
    assert.deepEqual(list.map((item) => item.id), ['b3', 'b2', 'b1'])
    assert.deepEqual(list.map((item) => item.locations), [['local', 'external'], [], ['local']])
    assert.equal(list[0].verifiedAt, null) // never invented
  })

  test('malformed records are dropped from the list and refused when they are an answer', async () => {
    assert.equal(toBackup({ id: 'x', type: 'weird', status: 'completed', createdAt: 'x' }), null)
    const { service } = make({ 'GET /backups': jsonResponse([backup('b1'), { id: 'bad' }]), 'POST /backups': jsonResponse({ id: 'bad' }, { status: 201 }) })
    assert.equal((await service.listBackups()).length, 1)
    await rejectsWith(service.createBackup(), SYSTEM_ERROR.unknown)
  })

  test('create, protect, verify and restore use the documented endpoints and bodies', async () => {
    const { fetchImpl, service } = make({
      'POST /backups': jsonResponse(backup('b1'), { status: 201 }),
      'PUT /backups/b1/protection': jsonResponse(backup('b1', { protected: true })),
      'POST /backups/b1/verify': jsonResponse({ ok: true, checks: [{ name: 'integrity', ok: true }, { name: 'decryption', ok: false }] }),
      'POST /backups/b1/restore': jsonResponse({ ok: true, steps: [{ step: 'verify', status: 'done' }, { step: 'protectiveBackup', status: 'done' }, { step: 'restore', status: 'done' }] }),
    })
    assert.equal((await service.createBackup()).id, 'b1')
    assert.equal((await service.setProtected('b1', true)).protected, true)
    assert.deepEqual(await service.verifyBackup('b1'), { ok: true, checks: { integrity: true, decryption: false } })
    const seen = []
    const result = await service.restoreBackup('b1', { acknowledged: true, onStep: (step) => seen.push(step) })
    assert.equal(result.ok, true)
    assert.deepEqual(seen, result.steps)
    assert.deepEqual(seen.map((step) => step.step), ['verify', 'protectiveBackup', 'restore'])
    assert.deepEqual(fetchImpl.requests.find((request) => request.key === 'PUT /backups/b1/protection').body, { protected: true })
    assert.deepEqual(fetchImpl.requests.find((request) => request.key === 'POST /backups/b1/restore').body, { acknowledged: true })
  })

  test('a restore is never sent as acknowledged unless the Admin confirmed; a cancelled restore reports its failed step; a blocked system is `blocked`', async () => {
    const { fetchImpl, service } = make({
      'POST /backups/b1/restore': [
        errorResponse(400, 'invalidInput', { fields: { acknowledged: 'required' } }),
        jsonResponse({ ok: false, steps: [{ step: 'verify', status: 'done' }, { step: 'protectiveBackup', status: 'failed' }, { step: 'restore', status: 'skipped' }] }),
        errorResponse(423, 'blocked'),
      ],
    })
    await assert.rejects(service.restoreBackup('b1'), (error) => error.code === SYSTEM_ERROR.invalidInput && error.fields.acknowledged === 'required')
    assert.deepEqual(fetchImpl.last().body, { acknowledged: false })
    const cancelled = await service.restoreBackup('b1', { acknowledged: true })
    assert.equal(cancelled.ok, false)
    assert.deepEqual(cancelled.steps.map((step) => step.status), ['done', 'failed', 'skipped'])
    await rejectsWith(service.restoreBackup('b1', { acknowledged: true }), SYSTEM_ERROR.blocked)
  })
})

// ------------------------------------------------------------------------------------------------------------------
describe('audit log (view only, decision 32: there is no export)', () => {
  const entry = (n) => ({ id: `e${n}`, at: `2026-01-${10 + n}T00:00:00Z`, category: 'approval', action: 'approved', actorId: 'u', actorName: 'س', subject: 'مستند', outcome: 'success' })

  test('listEntries reads every page of the server\'s answer; an entry in an unknown category is dropped, never mislabelled', async () => {
    const pages = {
      1: { items: [entry(1), { ...entry(2), category: 'mystery' }], total: 3, page: 1, pageSize: 2 },
      2: { items: [entry(3)], total: 3, page: 2, pageSize: 2 },
    }
    const fetchImpl = scripted({ 'GET /audit-log': (request) => jsonResponse(pages[request.query.page]) })
    const service = createHttpAuditLogService({ client: clientFor(fetchImpl) })
    assert.deepEqual((await service.listEntries()).map((item) => item.id), ['e1', 'e3'])
    assert.equal(fetchImpl.count('GET /audit-log'), 2) // both pages were read
  })

  test('the server-side query sends the documented parameters (empty ones are left out)', async () => {
    const fetchImpl = scripted({ 'GET /audit-log': jsonResponse({ items: [], total: 0, page: 2, pageSize: 20 }) })
    const service = createHttpAuditLogService({ client: clientFor(fetchImpl) })
    const page = await service.listPage({ category: 'approval', outcome: 'failure', from: '2026-01-01', to: '', query: 'سارة', page: 2, pageSize: 20 })
    assert.deepEqual(page, { items: [], total: 0, page: 2, pageSize: 20 })
    assert.deepEqual(fetchImpl.last().query, { category: 'approval', outcome: 'failure', from: '2026-01-01', q: 'سارة', page: '2', pageSize: '20' })
  })

  test('there is no export or download operation, a non-Admin is refused, a malformed page is an error', async () => {
    const service = createHttpAuditLogService({ client: clientFor(scripted({ 'GET /audit-log': errorResponse(403, 'forbidden') })) })
    assert.deepEqual(Object.keys(service).filter((name) => /export|download|csv|excel|pdf/i.test(name)), [])
    await rejectsWith(service.listEntries(), SYSTEM_ERROR.forbidden)
    await rejectsWith(createHttpAuditLogService({ client: clientFor(scripted({ 'GET /audit-log': jsonResponse([]) })) }).listEntries(), SYSTEM_ERROR.unknown)
  })
})

describe('templates (read only)', () => {
  test('the catalogue is listed as {id, name, documentType} and nothing else; there is no create / update / delete / train', async () => {
    const service = createHttpTemplateService({ client: clientFor(scripted({ 'GET /templates': jsonResponse([{ id: 't1', name: 'فاتورة', documentType: 'invoice', secret: 1 }, { id: 't2', name: 'خطاب' }, { name: 'no id' }]) })) })
    assert.deepEqual(await service.list(), [{ id: 't1', name: 'فاتورة', documentType: 'invoice' }, { id: 't2', name: 'خطاب', documentType: null }])
    assert.deepEqual(Object.keys(service).sort(), ['isMock', 'list'])
  })
})

// ------------------------------------------------------------------------------------------------------------------
describe('edit lock', () => {
  const lock = (holderId, extra = {}) => ({ holderId, holderName: `اسم ${holderId}`, acquiredAt: '2026-01-01T00:00:00Z', expiresAt: '2026-01-01T00:01:00Z', ...extra })
  const make = (routes, options = {}) => {
    const fetchImpl = scripted(routes)
    return { fetchImpl, service: createHttpEditLockService({ client: clientFor(fetchImpl), ...options }) }
  }

  test('acquire: granted or not is the server\'s answer (someone else\'s lock is NOT an exception); the lease is the server\'s', async () => {
    const { service } = make({ 'POST /documents/d1/lock': [jsonResponse({ granted: true, lock: lock('me') }), jsonResponse({ granted: false, lock: lock('other') })] })
    assert.deepEqual(await service.acquire('d1'), { granted: true, lock: lock('me') })
    const refused = await service.acquire('d1')
    assert.equal(refused.granted, false)
    assert.equal(refused.lock.holderName, 'اسم other')
  })

  test('renew, release and assertHeld use the documented endpoint; a lost or foreign lock is lockLost / lockHeld', async () => {
    const { fetchImpl, service } = make({
      'PUT /documents/d1/lock': [jsonResponse({ lock: lock('me') }), errorResponse(409, 'lockLost'), errorResponse(409, 'lockHeld', { details: { lock: lock('other') } }), jsonResponse({ lock: lock('me') })],
      'DELETE /documents/d1/lock': noContent(),
    })
    assert.equal((await service.renew('d1')).lock.holderId, 'me')
    await rejectsWith(service.renew('d1'), WORKFLOW_ERROR.lockLost)
    await rejectsWith(service.assertHeld('d1'), WORKFLOW_ERROR.lockHeld)
    assert.equal(await service.assertHeld('d1'), undefined) // the server confirmed the caller holds it
    assert.equal(await service.release('d1'), undefined)
    assert.equal(fetchImpl.count('PUT /documents/d1/lock'), 4)
  })

  test('a malformed lock answer is an error (a lock that cannot be read is never treated as "free")', async () => {
    const { service } = make({ 'POST /documents/d1/lock': jsonResponse({ granted: true, lock: { holderId: 'me' } }) })
    await rejectsWith(service.acquire('d1'), SYSTEM_ERROR.unknown)
  })

  test('subscribe polls the lock and tells the listener when the holder changes or the lock disappears (not on every poll)', async () => {
    let tick
    const cleared = []
    const states = [lock('other'), lock('other', { expiresAt: '2026-01-01T00:02:00Z' }), null, lock('me')]
    const { service } = make(
      { 'GET /documents/d1/lock': () => jsonResponse(states.shift() ?? null) },
      { setIntervalImpl: (callback) => ((tick = callback), 7), clearIntervalImpl: (timer) => cleared.push(timer), isActive: () => true },
    )
    const seen = []
    const stop = service.subscribe('d1', (value) => seen.push(value?.holderId ?? null))
    for (let index = 0; index < 4; index += 1) {
      await tick()
    }
    assert.deepEqual(seen, ['other', null, 'me']) // the renewed lease of the same holder is not a change
    stop()
    assert.deepEqual(cleared, [7])
  })

  test('M2: a poll answer that overlapped an acquire / renew / release of this service is dropped (an older "nobody holds it" never ends a lock just granted)', async () => {
    let tick
    let releasePoll
    const pending = new Promise((resolve) => (releasePoll = resolve))
    const { service } = make(
      { 'GET /documents/d1/lock': () => pending.then(() => jsonResponse(null)), 'POST /documents/d1/lock': jsonResponse({ granted: true, lock: lock('me') }) },
      { setIntervalImpl: (callback) => ((tick = callback), 1), clearIntervalImpl: () => {}, isActive: () => true },
    )
    const seen = []
    service.subscribe('d1', (value) => seen.push(value?.holderId ?? null))
    const polling = tick() // the poll is on its way ...
    assert.equal((await service.acquire('d1')).granted, true) // ... the lock is granted meanwhile ...
    releasePoll() // ... and the OLDER answer ("nobody") arrives afterwards
    await polling
    assert.deepEqual(seen, [], 'the stale answer was not reported')
  })

  test('a failed poll changes nothing (the last known state stays; the server checks every write anyway); a hidden tab does not poll', async () => {
    let tick
    let active = false
    const { fetchImpl, service } = make({ 'GET /documents/d1/lock': [errorResponse(500, 'unknown'), jsonResponse(lock('other'))] }, { setIntervalImpl: (callback) => ((tick = callback), 1), clearIntervalImpl: () => {}, isActive: () => active })
    const seen = []
    service.subscribe('d1', (value) => seen.push(value?.holderId ?? null))
    await tick()
    assert.equal(fetchImpl.requests.length, 0)
    active = true
    await tick()
    assert.deepEqual(seen, [])
    await tick()
    assert.deepEqual(seen, ['other'])
  })
})

// ------------------------------------------------------------------------------------------------------------------
describe('approval', () => {
  const make = (routes, revision = 7) => {
    const fetchImpl = scripted(routes)
    return { fetchImpl, service: createHttpApprovalService({ client: clientFor(fetchImpl), revisionOf: () => revision }) }
  }

  test('an approval is based on the revision of the content the session holds, and success is only what the server acknowledged', async () => {
    const { fetchImpl, service } = make({ 'POST /documents/d1/approval': jsonResponse({ revision: 9, version: { number: 1 } }) })
    assert.equal(await service.requestDocumentApproval('d1'), undefined)
    assert.deepEqual(fetchImpl.last().body, { baseRevision: 7 })
  })

  test('without a known revision NOTHING is sent (a revision is never guessed)', async () => {
    const { fetchImpl, service } = make({}, null)
    await rejectsWith(service.requestDocumentApproval('d1'), WORKFLOW_ERROR.invalidState)
    assert.equal(fetchImpl.requests.length, 0)
  })

  test('every refusal is reported and nothing is simulated: stale revision, not eligible, lock, forbidden, already approved', async () => {
    const { service } = make({
      'POST /documents/d1/approval': [
        errorResponse(409, 'revisionConflict', { details: { currentRevision: 8 } }),
        errorResponse(409, 'notEligible', { details: { reasons: ['pagesNotReviewed'] } }),
        errorResponse(409, 'lockLost'),
        errorResponse(403, 'forbidden'),
        errorResponse(409, 'invalidState'),
        jsonResponse({ nope: true }),
      ],
    })
    await assert.rejects(service.requestDocumentApproval('d1'), (error) => error.code === WORKFLOW_ERROR.revisionConflict && error.details.currentRevision === 8)
    await assert.rejects(service.requestDocumentApproval('d1'), (error) => error.code === WORKFLOW_ERROR.notEligible && error.details.reasons[0] === 'pagesNotReviewed')
    await rejectsWith(service.requestDocumentApproval('d1'), WORKFLOW_ERROR.lockLost)
    await rejectsWith(service.requestDocumentApproval('d1'), SYSTEM_ERROR.forbidden)
    await rejectsWith(service.requestDocumentApproval('d1'), WORKFLOW_ERROR.invalidState)
    await rejectsWith(service.requestDocumentApproval('d1'), SYSTEM_ERROR.unknown) // an answer without a revision is not an approval
  })

  test('a new editable version is the Admin\'s action: the server refuses everybody else', async () => {
    const { service } = make({ 'POST /documents/d1/versions': [jsonResponse({ revision: 10 }), errorResponse(403, 'forbidden'), errorResponse(409, 'invalidState')] })
    assert.equal(await service.requestNewEditableVersion('d1'), undefined)
    await rejectsWith(service.requestNewEditableVersion('d1'), SYSTEM_ERROR.forbidden)
    await rejectsWith(service.requestNewEditableVersion('d1'), WORKFLOW_ERROR.invalidState)
  })
})

// ------------------------------------------------------------------------------------------------------------------
describe('export (generated by the Backend; the frontend never builds a file)', () => {
  const make = (routes) => {
    const fetchImpl = scripted(routes)
    return { fetchImpl, service: createHttpExportService({ client: clientFor(fetchImpl) }) }
  }
  const docxType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

  test('the file, its Arabic name (RFC 5987) and what the server says it contains are reported; success is never simulated', async () => {
    const { fetchImpl, service } = make({
      'POST /documents/d1/exports': binaryResponse(new Uint8Array([80, 75, 3, 4]), {
        type: docxType,
        headers: { 'Content-Disposition': "attachment; filename*=UTF-8''%D8%AA%D9%82%D8%B1%D9%8A%D8%B1.docx", 'X-AIDP-Page-Count': '2', 'X-AIDP-Source-Pages': '1,3', 'X-AIDP-Version': '4' },
      }),
    })
    const result = await service.exportDocument({ documentId: 'd1', format: 'docx' })
    assert.deepEqual(fetchImpl.last().body, { format: 'docx' })
    assert.equal(result.fileName, 'تقرير.docx')
    assert.deepEqual([result.pageCount, result.sourcePages, result.version, result.simulated], [2, [1, 3], 4, false])
    assert.equal(result.blob.size, 4)
  })

  test('without the optional headers the file is still reported (name from the document id, page count from the pages when sent, otherwise unknown)', async () => {
    const { service } = make({ 'POST /documents/d1/exports': binaryResponse(new Uint8Array([1, 2, 3]), { type: 'application/pdf' }) })
    const result = await service.exportDocument({ documentId: 'd1', format: 'pdf' })
    assert.deepEqual([result.fileName, result.pageCount, result.version, result.sourcePages], ['d1.pdf', null, null, []])
  })

  test('an empty body, or a JSON/HTML error page served for a binary format, is a failure and never a "downloaded" file', async () => {
    const { service } = make({
      'POST /documents/d1/exports': [binaryResponse(new Uint8Array(0), { type: 'application/pdf' }), binaryResponse('{"error":1}', { type: 'application/json' }), binaryResponse('<html></html>', { type: 'text/html' })],
    })
    for (let index = 0; index < 3; index += 1) await rejectsWith(service.exportDocument({ documentId: 'd1', format: 'pdf' }), SYSTEM_ERROR.unknown)
  })

  test('JSON is a real JSON export; an unknown format is refused before any request (only DOCX, XLSX, PDF and JSON exist)', async () => {
    const { fetchImpl, service } = make({ 'POST /documents/d1/exports': binaryResponse('{"pages":[]}', { type: 'application/json', headers: { 'X-AIDP-Source-Pages': '2' } }) })
    const result = await service.exportDocument({ documentId: 'd1', format: 'json' })
    assert.equal(await result.blob.text(), '{"pages":[]}')
    assert.equal(result.pageCount, 1)
    for (const format of ['png', 'jpg', 'txt', undefined]) await rejectsWith(service.exportDocument({ documentId: 'd1', format }), SYSTEM_ERROR.invalidInput)
    assert.equal(fetchImpl.requests.length, 1)
  })

  test('server refusals: nothing approved (invalidState), forbidden, not found, a server error', async () => {
    const { service } = make({ 'POST /documents/d1/exports': [errorResponse(409, 'invalidState'), errorResponse(403, 'forbidden'), errorResponse(404, 'notFound'), errorResponse(500, 'unknown')] })
    await rejectsWith(service.exportDocument({ documentId: 'd1', format: 'pdf' }), WORKFLOW_ERROR.invalidState)
    await rejectsWith(service.exportDocument({ documentId: 'd1', format: 'pdf' }), SYSTEM_ERROR.forbidden)
    await rejectsWith(service.exportDocument({ documentId: 'd1', format: 'pdf' }), SYSTEM_ERROR.notFound)
    await rejectsWith(service.exportDocument({ documentId: 'd1', format: 'pdf' }), SYSTEM_ERROR.unknown)
  })

  test('the complete original is downloaded separately, with its name; an empty answer is an error', async () => {
    const { service } = make({
      'GET /documents/d1/original': binaryResponse(new Uint8Array([37, 80, 68, 70]), { type: 'application/pdf', headers: { 'Content-Disposition': 'attachment; filename="scan.pdf"' } }),
      'GET /documents/d2/original': binaryResponse(new Uint8Array(0), { type: 'application/pdf' }),
    })
    const original = await service.getOriginal('d1')
    assert.equal(original.fileName, 'scan.pdf')
    assert.equal(original.blob.size, 4)
    await rejectsWith(service.getOriginal('d2'), SYSTEM_ERROR.unknown)
  })
})

// ------------------------------------------------------------------------------------------------------------------
describe('upload registration, queue and page processing', () => {
  const job = (extra = {}) => ({ id: 'job-1', kind: 'page', documentId: 'd1', pageNumber: 2, attempt: 3, state: 'queued', ...extra })
  const make = (routes, options = {}) => {
    const fetchImpl = scripted(routes)
    return { fetchImpl, service: createHttpDocumentWorkflowService({ client: clientFor(fetchImpl), revisionOf: () => 5, pollMs: 0, sleep: async () => {}, ...options }) }
  }
  const pdf = (name = 'ملف.pdf') => new File([new Uint8Array([37, 80, 68, 70])], name, { type: 'application/pdf' })

  test('registration sends the WHOLE original and the selected pages as a multipart form, only when called (decision 41)', async () => {
    const { fetchImpl, service } = make({ 'POST /documents': jsonResponse({ documentId: 'doc-9', queuePosition: 2, revision: 1 }, { status: 202 }) })
    const result = await service.registerDocument({ file: pdf(), fileName: 'ملف.pdf', pageSelection: { mode: 'selected', pages: [1, 3] } })
    assert.deepEqual(result, { documentId: 'doc-9', queuePosition: 2 })
    const form = fetchImpl.last().rawBody
    assert.ok(form instanceof FormData)
    assert.equal(form.get('selectedPages'), '[1,3]')
    assert.equal(form.get('file').name, 'ملف.pdf')
    assert.equal(form.get('file').size, 4)
    assert.equal(fetchImpl.last().headers['content-type'], undefined) // the browser sets the multipart boundary
  })

  test('the server\'s refusals map to the codes the upload page shows: too large, too many pages, type, storage full, not enough room', async () => {
    const { service } = make({ 'POST /documents': [errorResponse(413, 'fileTooLarge'), errorResponse(422, 'tooManyPages'), errorResponse(415, 'unsupportedFileType'), errorResponse(507, 'storageFull'), errorResponse(507, 'insufficientStorage')] })
    const request = { file: pdf(), fileName: 'a.pdf', pageSelection: { pages: [1] } }
    for (const code of ['fileTooLarge', 'tooManyPages', 'unsupportedFileType', 'storageFull', 'insufficientStorage']) await rejectsWith(service.registerDocument(request), code)
  })

  test('a request without a file or pages is refused before anything is sent, and an answer without a document id is an error', async () => {
    const { fetchImpl, service } = make({ 'POST /documents': jsonResponse({ queuePosition: 1 }, { status: 202 }) })
    await rejectsWith(service.registerDocument({ pageSelection: { pages: [1] } }), SYSTEM_ERROR.invalidInput)
    await rejectsWith(service.registerDocument({ file: pdf() }), SYSTEM_ERROR.invalidInput)
    assert.equal(fetchImpl.requests.length, 0)
    await rejectsWith(service.registerDocument({ file: pdf(), pageSelection: { pages: [1] } }), SYSTEM_ERROR.unknown)
  })

  test('upload availability: available, or the reason (storage full)', async () => {
    const { service } = make({ 'GET /uploads/availability': [jsonResponse({ available: true }), jsonResponse({ available: false, reason: 'insufficientStorage' }), jsonResponse({ available: false })] })
    assert.deepEqual(await service.getUploadAvailability(), { available: true, reason: null })
    assert.deepEqual(await service.getUploadAvailability(), { available: false, reason: 'insufficientStorage' })
    assert.deepEqual(await service.getUploadAvailability(), { available: false, reason: 'storageFull' })
  })

  test('retry needs no new upload; the queue gives FIFO places among the waiting jobs and says when it is paused', async () => {
    const { fetchImpl, service } = make({
      'POST /documents/d1/retry': jsonResponse(job({ kind: 'document', pageNumber: null }), { status: 202 }),
      'GET /queue': jsonResponse({ blocked: 'storageFull', jobs: [job({ id: 'j1', state: 'running' }), job({ id: 'j2' }), job({ id: 'j3', position: 9 }), job({ id: 'j4' }), { id: 'broken' }] }),
    })
    assert.equal(await service.retryDocument('d1'), undefined)
    assert.equal(fetchImpl.last().rawBody, null)
    const queue = await service.getQueue()
    assert.equal(queue.blocked, 'storageFull')
    assert.deepEqual(queue.jobs.map((entry) => [entry.id, entry.position]), [['j1', null], ['j2', 1], ['j3', 9], ['j4', 2]])
  })

  test('retry of a document that cannot be retried is refused with invalidState (nothing is queued); storage full is reported', async () => {
    const { service } = make({ 'POST /documents/d1/retry': [errorResponse(409, 'invalidState'), errorResponse(507, 'storageFull')] })
    await rejectsWith(service.retryDocument('d1'), WORKFLOW_ERROR.invalidState)
    await rejectsWith(service.retryDocument('d1'), WORKFLOW_ERROR.storageFull)
  })

  test('REPROCESS: the request names the revision of the loaded content; the result is the server\'s CANDIDATE for that attempt; nothing local is replaced', async () => {
    const candidate = { attempt: 3, receivedAt: '2026-01-01T00:00:00Z', elements: [{ id: 'e1', type: 'paragraph', order: 0, content: { text: 'نتيجة' }, source: { kind: 'ai' } }] }
    const { fetchImpl, service } = make({
      'POST /documents/d1/pages/2/reprocess': jsonResponse(job(), { status: 202 }),
      'GET /documents/d1/jobs': [jsonResponse([job({ state: 'running' })]), jsonResponse([])],
      'GET /documents/d1': jsonResponse({ summary: { id: 'd1', name: 'x.pdf', state: 'readyForReview', createdAt: 'x', updatedAt: 'x', revision: 5 }, revision: 5, snapshot: { schemaVersion: '0.1', id: 'd1', file: { name: 'x.pdf', totalPages: 3 }, selectedPages: [2], pages: [{ id: 'p', pageNumber: 2, processing: { status: 'succeeded' }, review: { status: 'notReviewed' }, elements: [] }] }, candidates: { 2: candidate } }),
    })
    const outcome = await service.pageProcessing.extractPage({ documentId: 'd1', pageNumber: 2, attempt: 3 })
    assert.deepEqual(outcome, { elements: candidate.elements, attempt: 3 })
    assert.deepEqual(fetchImpl.requests.find((request) => request.key === 'POST /documents/d1/pages/2/reprocess').body, { baseRevision: 5 })
    assert.equal(fetchImpl.count('GET /documents/d1/jobs'), 2) // it waited while the job ran
    assert.equal(service.pageProcessing.getActivePages('d1').length, 0) // and forgot the job when it ended
  })

  test('a reprocessing that FAILED on the server rejects with the page\'s error code (the session keeps the accepted result)', async () => {
    const { service } = make({
      'POST /documents/d1/pages/2/reprocess': jsonResponse(job(), { status: 202 }),
      'GET /documents/d1/jobs': jsonResponse([]),
      'GET /documents/d1': jsonResponse({ summary: { id: 'd1', name: 'x', state: 'readyForReview', createdAt: 'x', updatedAt: 'x', revision: 5 }, revision: 5, snapshot: { schemaVersion: '0.1', id: 'd1', file: { name: 'x', totalPages: 3 }, selectedPages: [2], pages: [{ id: 'p', pageNumber: 2, processing: { status: 'failed', errorCode: 'OCR_FAILED' }, review: { status: 'notReviewed' }, elements: [] }] }, candidates: {} }),
    })
    await assert.rejects(service.pageProcessing.extractPage({ documentId: 'd1', pageNumber: 2 }), (error) => error.code === 'OCR_FAILED')
  })

  test('reprocessing is refused when no revision is known, when the server refuses (lock, stale revision) and when the job answer is malformed', async () => {
    const noRevision = make({}, { revisionOf: () => undefined })
    await rejectsWith(noRevision.service.pageProcessing.extractPage({ documentId: 'd1', pageNumber: 1 }), WORKFLOW_ERROR.invalidState)
    assert.equal(noRevision.fetchImpl.requests.length, 0)
    const { service } = make({ 'POST /documents/d1/pages/1/reprocess': [errorResponse(409, 'lockLost'), errorResponse(409, 'revisionConflict'), jsonResponse({ nope: 1 }, { status: 202 })] })
    await rejectsWith(service.pageProcessing.extractPage({ documentId: 'd1', pageNumber: 1 }), WORKFLOW_ERROR.lockLost)
    await rejectsWith(service.pageProcessing.extractPage({ documentId: 'd1', pageNumber: 1 }), WORKFLOW_ERROR.revisionConflict)
    await rejectsWith(service.pageProcessing.extractPage({ documentId: 'd1', pageNumber: 1 }), SYSTEM_ERROR.unknown)
  })

  test('leaving the screen only stops WAITING (the job belongs to the server\'s queue and goes on, decision 2)', async () => {
    const controller = new AbortController()
    const { fetchImpl, service } = make(
      { 'POST /documents/d1/pages/2/reprocess': jsonResponse(job(), { status: 202 }), 'GET /documents/d1/jobs': () => jsonResponse([job({ state: 'running' })]) },
      { sleep: (ms, signal) => new Promise((resolve, reject) => signal?.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true })) },
    )
    const waiting = service.pageProcessing.extractPage({ documentId: 'd1', pageNumber: 2, signal: controller.signal })
    await new Promise((resolve) => setTimeout(resolve, 20))
    controller.abort()
    await assert.rejects(waiting, (error) => error.name === 'AbortError')
    assert.equal(fetchImpl.requests.some((request) => request.method === 'DELETE'), false) // nothing cancelled on the server
    assert.equal(service.pageProcessing.survivesSessionClose, true)
  })

  test('a wait that never ends STOPS WAITING after the maximum wait with its own code: it is neither a network failure, nor a cancellation, nor a failed server job', async () => {
    const { fetchImpl, service } = make({ 'POST /documents/d1/pages/2/reprocess': jsonResponse(job(), { status: 202 }), 'GET /documents/d1/jobs': () => jsonResponse([job()]) }, { maxWaitMs: -1 })
    await rejectsWith(service.pageProcessing.extractPage({ documentId: 'd1', pageNumber: 2 }), WORKFLOW_ERROR.processingWaitTimedOut)
    assert.equal(fetchImpl.requests.some((request) => request.method === 'DELETE'), false) // the server's job is not cancelled by giving up the wait
  })

  test('a reopened session learns which pages the server is still processing BEFORE it is built, and waits for them (adopt)', async () => {
    const gate = deferredPromise()
    const { service } = make({
      'GET /documents/d1/jobs': [jsonResponse([job({ pageNumber: 2, attempt: 4, state: 'running' })]), () => gate.promise.then(() => jsonResponse([]))],
      'GET /documents/d1': jsonResponse({ summary: { id: 'd1', name: 'x', state: 'processing', createdAt: 'x', updatedAt: 'x', revision: 5 }, revision: 5, snapshot: { schemaVersion: '0.1', id: 'd1', file: { name: 'x', totalPages: 3 }, selectedPages: [2], pages: [{ id: 'p', pageNumber: 2, processing: { status: 'succeeded' }, review: { status: 'notReviewed' }, elements: [{ id: 'e', type: 'paragraph', order: 0, content: { text: 'ن' }, source: { kind: 'ai' } }] }] }, candidates: {} }),
    })
    assert.deepEqual(service.pageProcessing.getActivePages('d1'), []) // nothing known yet: a synchronous answer cannot call the server
    await service.pageProcessing.prepare('d1')
    assert.deepEqual(service.pageProcessing.getActivePages('d1'), [{ pageNumber: 2, attempt: 4 }])
    const waiting = service.pageProcessing.adopt({ documentId: 'd1', pageNumber: 2 })
    assert.equal(waiting, service.pageProcessing.adopt({ documentId: 'd1', pageNumber: 2 })) // one wait per page
    gate.resolve()
    const outcome = await waiting
    assert.equal(outcome.elements[0].id, 'e')
  })

  test('the queue and registration signals reach the subscribers', async () => {
    const { service } = make({ 'POST /documents': jsonResponse({ documentId: 'd', queuePosition: 1, revision: 1 }, { status: 202 }) })
    let signals = 0
    const stop = service.subscribe(() => (signals += 1))
    await service.registerDocument({ file: pdf(), pageSelection: { pages: [1] } })
    assert.equal(signals, 1)
    stop()
  })
})

// ------------------------------------------------------------------------------------------------------------------
describe('every adapter: the same failures end the same way (no status code, no simulation, no silent fallback)', () => {
  // One representative call per service. The request each one makes is answered with the failure under test.
  const calls = {
    employees: (client) => createHttpEmployeeService({ client }).listEmployees(),
    settings: (client) => createHttpSettingsService({ client }).getSettings(),
    storage: (client) => createHttpStorageService({ client }).getStatus(),
    notifications: (client) => createHttpNotificationService({ client }).list(),
    recycleBin: (client) => createHttpRecycleBinService({ client }).listDeleted(),
    backups: (client) => createHttpBackupService({ client }).listBackups(),
    audit: (client) => createHttpAuditLogService({ client }).listEntries(),
    templates: (client) => createHttpTemplateService({ client }).list(),
    lock: (client) => createHttpEditLockService({ client }).acquire('d1'),
    approval: (client) => createHttpApprovalService({ client, revisionOf: () => 1 }).requestDocumentApproval('d1'),
    export: (client) => createHttpExportService({ client }).exportDocument({ documentId: 'd1', format: 'pdf' }),
    workflow: (client) => createHttpDocumentWorkflowService({ client }).getQueue(),
  }
  const codeOf = (error) => error.code

  for (const [name, call] of Object.entries(calls)) {
    test(`${name}: 403 -> forbidden, 404 -> notFound, 5xx -> unknown, no connection -> network; a 401 ends the session through the shared hook`, async () => {
      const outcome = async (respond, hooks = {}) => {
        const fetchImpl = async () => respond()
        return call(clientFor(fetchImpl, hooks)).then(
          () => 'succeeded',
          (error) => error,
        )
      }
      const forbidden = await outcome(() => errorResponse(403, 'forbidden'))
      const notFound = await outcome(() => errorResponse(404, 'notFound'))
      const broken = await outcome(() => errorResponse(500, 'unknown'))
      const offline = await outcome(() => Promise.reject(new TypeError('fetch failed')))
      assert.deepEqual([codeOf(forbidden), codeOf(notFound), codeOf(broken), codeOf(offline)], [SYSTEM_ERROR.forbidden, SYSTEM_ERROR.notFound, SYSTEM_ERROR.unknown, SYSTEM_ERROR.network])
      for (const error of [forbidden, notFound, broken, offline]) assert.equal(error instanceof ApiError, false, 'an HTTP detail leaked out of the service')

      let ended = 0
      const unauthorized = await outcome(() => errorResponse(401, 'sessionExpired'), { onUnauthorized: () => (ended += 1) })
      assert.equal(ended, 1)
      assert.equal(unauthorized instanceof ApiError, false)
    })
  }

  test('a hanging request ends with a timeout reported as `network` (the screen shows an error, not a spinner forever)', async () => {
    const client = clientFor((url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true })), { timeoutMs: 20 })
    await rejectsWith(createHttpSettingsService({ client }).getSettings(), SYSTEM_ERROR.network)
  })

  test('a body that is not JSON where JSON is promised is an error, not an empty success', async () => {
    const client = clientFor(async () => new Response('<html>proxy error</html>', { status: 200, headers: { 'Content-Type': 'application/json' } }))
    const error = await createHttpTemplateService({ client }).list().then(() => null, (failure) => failure)
    assert.ok(error)
    assert.notEqual(error.code, undefined)
  })

  test('cancelling a call is not a failure of the service: the AbortError is passed through untouched', async () => {
    const controller = new AbortController()
    const client = clientFor((url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason ?? Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true })))
    const pending = createHttpTemplateService({ client }).list({ signal: controller.signal })
    controller.abort()
    await assert.rejects(pending, (error) => error.name === 'AbortError')
  })
})
