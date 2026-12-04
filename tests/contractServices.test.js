// Batch E / Wave 2 (finding M5): the formal contract tests, made strict.
//
//   1. every `x-service` of the draft must RESOLVE, on a real instance of the HTTP adapter, to a function (before: it was only
//      matched by NAME in the source text, so a method that exists in the wrong service or only in a comment passed);
//   2. every error status of every operation must point at a DEFINED error response (the old test's title claimed this, but it
//      only checked that a success response exists);
//   3. every operation of the draft is IMPLEMENTED by exactly one HTTP adapter call (the adapters' own sent requests are
//      matched against the draft's method + path), so the adapters and the contract cannot drift apart silently;
//   4. the HTTP adapter of every service offers the interface of its mock (Mock/HTTP parity), so the two modes are switchable.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, test } from 'node:test'
import { createMockApprovalService } from '../src/dev/mockApprovalService.js'
import { createMockAuditService } from '../src/dev/mockAuditService.js'
import { createMockAuthService } from '../src/dev/mockAuthService.js'
import { createMockBackupService } from '../src/dev/mockBackupService.js'
import { createMockDocumentService } from '../src/dev/mockDocumentService.js'
import { createMockDocumentWorkflowService } from '../src/dev/mockDocumentWorkflowService.js'
import { createMockEditLockService } from '../src/dev/mockEditLockService.js'
import { createMockEmployeeService } from '../src/dev/mockEmployeeService.js'
import { createMockExportService } from '../src/dev/mockExportService.js'
import { createMockNotificationService } from '../src/dev/mockNotificationService.js'
import { createMockRecycleBinService } from '../src/dev/mockRecycleBinService.js'
import { createMockSettingsService } from '../src/dev/mockSettingsService.js'
import { createMockStorageService } from '../src/dev/mockStorageService.js'
import { createMockTemplateService } from '../src/dev/mockTemplateService.js'
import { createHttpAuditLogService, createHttpBackupService, createHttpRecycleBinService, createHttpTemplateService } from '../src/services/httpAdminServices.js'
import { createHttpAuthService } from '../src/services/httpAuthService.js'
import { createHttpDocumentService } from '../src/services/httpDocumentService.js'
import { createHttpEmployeeService } from '../src/services/httpEmployeeService.js'
import { createHttpNotificationService } from '../src/services/httpNotificationService.js'
import { createHttpSettingsService, createHttpStorageService } from '../src/services/httpSettingsService.js'
import { createHttpApprovalService, createHttpDocumentWorkflowService, createHttpEditLockService, createHttpExportService } from '../src/services/httpWorkflowServices.js'
import { createMockCaptureDeviceService } from '../src/dev/mockCaptureDeviceService.js'
import { createMockCaptureStationService } from '../src/dev/mockCaptureStationService.js'
import { createHttpCaptureDeviceService } from '../src/services/httpCaptureDeviceService.js'
import { createHttpCaptureStationService } from '../src/services/httpCaptureStationService.js'
import { ROUTES } from '../scripts/contract-server/server.mjs'
import { BASE, clientFor, jsonResponse, scripted } from './httpHelpers.js'

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8').replaceAll(String.fromCharCode(13, 10), String.fromCharCode(10))
const yaml = read('../docs/api/openapi.draft.yaml')

// operationId -> { method, path, service, statuses: [{ status, line }] }
function readOperations(text) {
  const operations = []
  let path = null
  let current = null
  for (const line of text.split('\n')) {
    const pathMatch = /^ {2}(\/\S*):\s*$/.exec(line)
    if (pathMatch) {
      path = pathMatch[1]
      current = null
      continue
    }
    const method = /^ {4}(get|post|put|patch|delete):\s*$/.exec(line)
    if (path && method) {
      current = { path, method: method[1].toUpperCase(), statuses: [], operationId: null, service: null }
      operations.push(current)
      continue
    }
    if (/^[a-z]/.test(line)) current = null
    if (!current) continue
    const field = /^ {6}(operationId|x-service):\s*(.*)$/.exec(line)
    if (field) current[field[1] === 'operationId' ? 'operationId' : 'service'] = field[2].trim()
    const response = /^ {8}'(\d{3})':\s*(.*)$/.exec(line)
    if (response) current.statuses.push({ status: response[1], rest: response[2] })
  }
  return operations
}
const operations = readOperations(yaml)

// The HTTP adapters of every service, built over a client that is never used (only their SHAPE is inspected).
const idle = clientFor(scripted({}))
const documents = createHttpDocumentService({ client: idle })
const workflow = createHttpDocumentWorkflowService({ client: idle })
const instances = {
  authService: createHttpAuthService({ client: idle, registerRefresh: () => {} }),
  employeeService: createHttpEmployeeService({ client: idle }),
  settingsService: createHttpSettingsService({ client: idle }),
  storageService: createHttpStorageService({ client: idle }),
  notificationService: createHttpNotificationService({ client: idle }),
  recycleBinService: createHttpRecycleBinService({ client: idle }),
  backupService: createHttpBackupService({ client: idle }),
  auditLogService: createHttpAuditLogService({ client: idle }),
  templateService: createHttpTemplateService({ client: idle }),
  documentWorkflowService: workflow,
  documentService: Object.assign(Object.create(documents), documents, { sessionStore: documents.getSessionStore('x', { revision: 1 }) }),
  editLockService: createHttpEditLockService({ client: idle }),
  approvalService: createHttpApprovalService({ client: idle }),
  exportService: createHttpExportService({ client: idle }),
  // Decision 53 (intentional change of this test: 11 operations and 2 tags were added to the draft for the capture stations).
  captureDeviceService: createHttpCaptureDeviceService({ client: idle }),
  captureStationService: createHttpCaptureStationService({ baseUrl: BASE, fetchImpl: scripted({}) }),
}

describe('M5 — every x-service resolves on the real HTTP adapter', () => {
  test('there are 69 operations in 16 tags (53 in 14 before Decision 53, 64 before Batch 1, 67 before Batch 2), and every one names a service method that EXISTS as a function on the adapter', () => {
    assert.equal(operations.length, 69) // intentional change (Batch 1): +getCapturePolicy, +validateCapturePage, +assessCapturePageQuality; (Batch 2): +getGuestAvailability, +startGuestSession
    assert.equal(new Set(operations.map((operation) => operation.operationId)).size, 69)
    assert.equal(/^tags:\n((?: {2}- name: [\w-]+\n)+)/m.exec(yaml)[1].trim().split('\n').length, 16)
    assert.equal(operations.filter((operation) => operation.path.startsWith('/capture-')).length, 14)
    for (const operation of operations) {
      const [serviceName, ...path] = operation.service.split('.')
      let target = instances[serviceName]
      assert.ok(target, `${operation.operationId}: no adapter for ${serviceName}`)
      for (const part of path) {
        target = target?.[part]
        assert.notEqual(target, undefined, `${operation.operationId}: ${operation.service} does not resolve (missing "${part}")`)
      }
      assert.equal(typeof target, 'function', `${operation.operationId}: ${operation.service} is not a function`)
    }
  })

  test('the method names are not just words in the source: a name that exists only in ANOTHER service does not satisfy x-service', () => {
    // `acceptCandidate` is a session-store operation, not a method of the document service itself.
    assert.equal(typeof instances.documentService.acceptCandidate, 'undefined')
    assert.equal(typeof instances.documentService.sessionStore.decideCandidate, 'function')
    assert.equal(typeof instances.employeeService.listBackups, 'undefined')
  })
})

describe('M5 — the error statuses of every operation point at a defined error response', () => {
  const definedResponses = new Set([...yaml.matchAll(/^ {4}(\w+):\s*$/gm)].map((match) => match[1]))
  const responsesSection = /^ {2}responses:\n((?: {4}\S[^\n]*\n(?: {5,}[^\n]*\n)*)+)/m.exec(yaml)[1]
  const definedNames = new Set([...responsesSection.matchAll(/^ {4}(\w+):/gm)].map((match) => match[1]))

  test('every 4xx/5xx status is a $ref to a response defined in components/responses', () => {
    assert.ok(definedNames.size >= 10)
    assert.ok(definedResponses.size > 0)
    let checked = 0
    for (const operation of operations) {
      for (const { status, rest } of operation.statuses) {
        if (!/^[45]/.test(status)) continue
        const reference = /\$ref: '#\/components\/responses\/(\w+)'/.exec(rest)
        assert.ok(reference, `${operation.operationId} ${status}: not a reference to a defined error response (${rest})`)
        assert.ok(definedNames.has(reference[1]), `${operation.operationId} ${status}: ${reference[1]} is not defined`)
        checked += 1
      }
    }
    assert.ok(checked > 80)
  })

  test('every defined error response uses the one error envelope', () => {
    for (const name of definedNames) {
      const block = new RegExp(`^ {4}${name}:\\n((?: {5,}[^\\n]*\\n)+)`, 'm').exec(responsesSection)?.[1] ?? ''
      assert.match(block, /ErrorEnvelope/, `${name} does not use ErrorEnvelope`)
    }
  })
})

describe('the adapters and the contract cannot drift apart: every operation is called by an adapter, with the draft\'s method and path', () => {
  // Every adapter call is answered 200 {} and recorded; the recorded "METHOD /path" set must cover every operation of the draft.
  const sentByAdapters = async () => {
    const sent = new Set()
    const fetchImpl = async (url, init = {}) => {
      const path = new URL(url).pathname.replace('/api/v1', '').replace(/\/(\d+)(?=\/|$)/g, '/{n}')
      sent.add(`${init.method ?? 'GET'} ${path}`)
      return jsonResponse({}, { status: 200 })
    }
    const client = clientFor(fetchImpl)
    const attempt = (call) => Promise.resolve().then(call).catch(() => {}) // the answers are empty: only what is SENT matters here
    const http = {
      auth: createHttpAuthService({ client, registerRefresh: () => {}, setToken: () => {}, clearToken: () => {} }),
      employees: createHttpEmployeeService({ client }),
      settings: createHttpSettingsService({ client }),
      storage: createHttpStorageService({ client }),
      notifications: createHttpNotificationService({ client }),
      bin: createHttpRecycleBinService({ client }),
      backups: createHttpBackupService({ client }),
      audit: createHttpAuditLogService({ client }),
      templates: createHttpTemplateService({ client }),
      documents: createHttpDocumentService({ client }),
      lock: createHttpEditLockService({ client }),
      approval: createHttpApprovalService({ client, revisionOf: () => 1 }),
      exporting: createHttpExportService({ client }),
      workflow: createHttpDocumentWorkflowService({ client, revisionOf: () => 1, pollMs: 0, sleep: async () => {}, maxWaitMs: -1 }),
      devices: createHttpCaptureDeviceService({ client }),
      // The capture station has its OWN client (Decision 53): it is built over the same recording fetch.
      station: createHttpCaptureStationService({ baseUrl: BASE, fetchImpl }),
    }
    const store = http.documents.getSessionStore('d', { revision: 1 })
    const form = { file: new File([new Uint8Array([1])], 'a.pdf'), pageSelection: { pages: [1] } }
    const calls = [
      () => http.auth.login({ identifier: 'a', password: 'b' }), () => http.auth.restoreSession(), () => http.auth.logout(),
      () => http.auth.getGuestAvailability(), () => http.auth.loginAsGuest(), // Batch 2 (guest demonstration mode, PROPOSED)
      () => http.employees.listEmployees(), () => http.employees.createEmployee({}), () => http.employees.updateEmployee('e', {}), () => http.employees.setEmployeePassword('e', 'p'), () => http.employees.deactivateEmployee('e'), () => http.employees.reactivateEmployee('e'),
      () => http.settings.getSettings(), () => http.settings.getLimits(), () => http.settings.previewImpact('uploads', {}), () => http.settings.updateSection('uploads', {}),
      () => http.storage.getStatus(),
      () => http.notifications.list(), () => http.notifications.markRead('n'), () => http.notifications.markAllRead(),
      () => http.bin.listDeleted(), () => http.bin.moveToBin('d'), () => http.bin.restore('d'), () => http.bin.deletePermanently('d'),
      () => http.backups.listBackups(), () => http.backups.createBackup(), () => http.backups.setProtected('b', true), () => http.backups.verifyBackup('b'), () => http.backups.restoreBackup('b', { acknowledged: true }),
      () => http.audit.listEntries(), () => http.templates.list(),
      () => http.workflow.registerDocument(form), () => http.documents.listPage({}), () => http.documents.getDocument('d'), () => http.documents.getSummary('d'), () => http.documents.getMeta('d'), () => http.documents.getOriginalFile('d'),
      () => store.setLastVisitedPage('d', 1), () => store.savePages('d', [{ id: 'p', pageNumber: 1, review: { status: 'notReviewed', confirmedAt: null }, elements: [] }]), // a valid SAVE REQUEST (M-2): an invalid one is refused before it is sent
      () => http.workflow.getUploadAvailability(), () => http.workflow.getQueue(), () => http.workflow.retryDocument('d'), () => http.workflow.pageProcessing.extractPage({ documentId: 'd', pageNumber: 1 }), () => http.workflow.pageProcessing.prepare('d'),
      () => store.decideCandidate({ pageNumber: 1, attempt: 1, decision: 'accepted' }), () => store.decideCandidate({ pageNumber: 1, attempt: 1, decision: 'rejected' }),
      () => http.lock.acquire('d'), () => http.lock.renew('d'), () => http.lock.release('d'),
      () => http.approval.requestDocumentApproval('d'), () => http.approval.requestNewEditableVersion('d'), () => http.documents.getVersion('d', 1), () => http.exporting.exportDocument({ documentId: 'd', format: 'pdf' }),
      () => http.devices.listDevices(), () => http.devices.createEnrollment({ employeeId: 'e', label: 'l' }), () => http.devices.revokeDevice('v'), () => http.devices.replaceDevice('v', {}),
      () => http.station.enrollDevice({ code: 'ABCD-EFGH-JKMN' }), () => http.station.getDeviceStatus(), () => http.station.login({ identifier: 'a', password: 'b' }), () => http.station.restoreSession(), () => http.station.logout(),
      () => http.station.getConfig(), () => http.station.getCapturePolicy(), () => http.station.validatePage({ image: new Blob([new Uint8Array([1])], { type: 'image/jpeg' }), pageNumber: 1 }), () => http.station.assessPageQuality({ image: new Blob([new Uint8Array([1])], { type: 'image/jpeg' }), pageNumber: 1 }),
      () => http.station.submitDocument({ request: { file: form.file, fileName: 'a.pdf', pageSelection: { pages: [1] } }, submissionId: '00000000-0000-4000-8000-000000000000' }),
    ]
    for (const call of calls) await attempt(call)
    // getLock is polled by the lock subscription.
    await new Promise((resolve) => {
      const stop = http.lock.subscribe('d', () => {})
      stop()
      resolve()
    })
    return sent
  }

  test('the requests the adapters send cover every operation of the draft except THREE, each with a stated reason', async () => {
    const sent = await sentByAdapters()
    const wanted = operations.map((operation) => `${operation.method} ${operation.path}`)
    const unmatched = wanted.filter((entry) => {
      const [method, path] = entry.split(' ')
      const pattern = new RegExp(`^${method} ${path.replace(/\{\w+\}/g, '[^/]+')}$`)
      return ![...sent].some((request) => pattern.test(request.replace(/\/{n}/g, '/1')))
    })
    assert.ok(sent.size > 40)
    assert.deepEqual(unmatched.sort(), [
      'GET /auth/session', // not used: the session is restored through the refresh cookie (POST /auth/refresh), which already returns the user
      'GET /documents/{documentId}/lock', // polled by editLockService.subscribe on a timer (tested with a controlled clock in httpAdapters.test.js)
      'GET /documents/{documentId}/versions', // not used: the version list is part of the metadata (GET .../meta), which the screens already read
    ])
  })

  test('the contract server\'s route table and the draft agree (so the adapters are exercised against the same set)', () => {
    const fromDraft = operations.map((operation) => `${operation.operationId} ${operation.method} ${operation.path}`)
    const fromServer = ROUTES.map((route) => `${route.operationId} ${route.method} ${route.template}`)
    assert.deepEqual([...fromServer].sort(), [...fromDraft].sort())
  })
})

describe('Mock/HTTP parity: the HTTP adapter of each service offers the interface of its mock (the two modes are switchable)', () => {
  const developmentOnly = new Set(['dev', 'devAccounts', 'resetDevData', 'engine', 'leaseMs', 'peekSummaries', 'peekSummary', 'peekMeta', 'peekDocument', 'peekPage', 'getSessionStore', 'reset', 'isDurable', 'pageProcessing', 'knownRevision'])
  const methodsOf = (service) => Object.keys(service).filter((name) => typeof service[name] === 'function' && !developmentOnly.has(name)).sort()

  const pairs = {
    auth: [createMockAuthService({ storage: { getItem: () => null, setItem() {}, removeItem() {} }, latencyMs: 0 }), instances.authService],
    employees: [createMockEmployeeService({ storage: { getItem: () => null, setItem() {}, removeItem() {} }, latencyMs: 0 }), instances.employeeService],
    settings: [createMockSettingsService(), instances.settingsService],
    storage: [createMockStorageService(), instances.storageService],
    notifications: [createMockNotificationService(), instances.notificationService],
    recycleBin: [createMockRecycleBinService(), instances.recycleBinService],
    backups: [createMockBackupService(), instances.backupService],
    audit: [createMockAuditService(), instances.auditLogService],
    templates: [createMockTemplateService(), instances.templateService],
    lock: [createMockEditLockService(), instances.editLockService],
    approval: [createMockApprovalService(), instances.approvalService],
    exporting: [createMockExportService(), instances.exportService],
    workflow: [createMockDocumentWorkflowService(), instances.documentWorkflowService],
    documents: [createMockDocumentService({ seed: () => {} }), documents],
    captureDevices: [createMockCaptureDeviceService(), instances.captureDeviceService],
    captureStation: [createMockCaptureStationService({ storage: null, latencyMs: 0 }), instances.captureStationService],
  }

  for (const [name, [mock, http]] of Object.entries(pairs)) {
    test(`${name}: every method of the mock exists on the HTTP adapter, and the HTTP adapter is never marked as a mock`, () => {
      const missing = methodsOf(mock).filter((method) => typeof http[method] !== 'function')
      assert.deepEqual(missing, [], `the HTTP ${name} adapter lacks: ${missing.join(', ')}`)
      assert.equal(http.isMock === true, false)
      assert.equal(http.dev, undefined) // no simulation switch in a real adapter
    })
  }

  test('the page-processing port has the same members in both modes (plus the HTTP-only `prepare`)', () => {
    const mock = createMockDocumentWorkflowService().pageProcessing
    const http = workflow.pageProcessing
    for (const member of ['extractPage', 'detach', 'getActivePages', 'adopt']) assert.equal(typeof http[member], typeof mock[member], member)
    assert.equal(http.survivesSessionClose, true)
    assert.equal(mock.survivesSessionClose, true)
  })
})
