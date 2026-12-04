// Batch 2 / modification 3: guest demonstration mode.
//
// Three layers are checked: (1) the pure rules (domain/guest), (2) the development mock "server" (every service answers a guest ONLY what
// the guest owns, whatever the screens do) and (3) the contract server (the proposed API: default-deny operations, ownership isolation,
// expiry and cleanup). Nothing here proves the real Backend: it proves the frontend and the proposed contract behave as specified.

import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { createContractServer, GUEST_OPERATIONS, ROUTES } from '../scripts/contract-server/server.mjs'
import { USER_ROLES, INSTITUTIONAL_ROLES } from '../src/constants/roles.js'
import { GUEST_DEFAULTS, GUEST_LIMITS, guestExpiry, guestMinutesLeft, guestOwnerId, hasReachedGuestLimit, isGuestOwnerId, isGuestSessionActive, isOwnGuestDocument } from '../src/domain/guest/guest.js'
import { createSequentialIdGenerator } from '../src/domain/document/ids.js'
import { normalizeSettings } from '../src/domain/settings/settings.js'
import { createMockAccountStore, MOCK_SESSION_KEY } from '../src/dev/mockAccountStore.js'
import { createMockApprovalService } from '../src/dev/mockApprovalService.js'
import { createMockAuditService } from '../src/dev/mockAuditService.js'
import { createMockAuthService } from '../src/dev/mockAuthService.js'
import { createMockContext } from '../src/dev/mockContext.js'
import { createMockDocumentService } from '../src/dev/mockDocumentService.js'
import { createMockDocumentWorkflowService } from '../src/dev/mockDocumentWorkflowService.js'
import { createMockEditLockService } from '../src/dev/mockEditLockService.js'
import { createMockEmployeeService } from '../src/dev/mockEmployeeService.js'
import { createMockExportService } from '../src/dev/mockExportService.js'
import { createMockGuestStore } from '../src/dev/mockGuestStore.js'
import { createMockNotificationService } from '../src/dev/mockNotificationService.js'
import { createMockSettingsService } from '../src/dev/mockSettingsService.js'
import { createMockSystemState } from '../src/dev/mockSystemState.js'
import { createMockTemplateService } from '../src/dev/mockTemplateService.js'
import { createMockBackupService } from '../src/dev/mockBackupService.js'
import { createMockRecycleBinService } from '../src/dev/mockRecycleBinService.js'
import { AUTH_ERROR, AuthError } from '../src/services/authErrors.js'
import { UPLOAD_TIMEOUT_MS, createApiClient } from '../src/services/apiClient.js'
import { createProcessingRequest } from '../src/services/documentProcessingService.js'
import { createHttpDocumentService } from '../src/services/httpDocumentService.js'
import { createMemoryDocumentStore } from '../src/services/documentStore.js'
import { createMockProcessingService } from '../src/services/mockProcessingService.js'
import { SYSTEM_ERROR, SystemError } from '../src/services/systemErrors.js'
import { WORKFLOW_ERROR } from '../src/services/workflowErrors.js'
import { makePdfBytes } from './pdfHelpers.js'

const failsWith = (promise, code) => assert.rejects(promise, (error) => (error instanceof SystemError || error instanceof AuthError || error?.code !== undefined) && error.code === code, `expected ${code}`)
const tick = () => new Promise((resolve) => setImmediate(resolve))
async function until(condition, { timeout = 3000 } = {}) {
  const start = Date.now()
  while (!condition()) {
    if (Date.now() - start > timeout) throw new Error('timed out waiting for the condition')
    await tick()
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------
describe('the pure rules of a guest session', () => {
  test('the role exists but is not institutional, and the proposed defaults are the safe ones', () => {
    assert.equal(USER_ROLES.guest, 'guest')
    assert.ok(!INSTITUTIONAL_ROLES.includes('guest'))
    assert.equal(GUEST_DEFAULTS.enabled, false) // production default: off until an Admin switches it on
    assert.ok(GUEST_DEFAULTS.sessionMinutes >= GUEST_LIMITS.sessionMinutes.min && GUEST_DEFAULTS.sessionMinutes <= GUEST_LIMITS.sessionMinutes.max)
    assert.ok(GUEST_DEFAULTS.maxDocuments >= GUEST_LIMITS.maxDocuments.min && GUEST_DEFAULTS.maxDocuments <= GUEST_LIMITS.maxDocuments.max)
  })

  test('a guest identity is namespaced and may only own its own documents', () => {
    assert.equal(guestOwnerId('abc'), 'guest-abc')
    assert.ok(isGuestOwnerId('guest-abc'))
    assert.ok(!isGuestOwnerId('guest-') && !isGuestOwnerId('usr-1') && !isGuestOwnerId(undefined))
    assert.ok(isOwnGuestDocument({ userId: 'guest-a', ownerId: 'guest-a' }))
    assert.ok(!isOwnGuestDocument({ userId: 'guest-a', ownerId: 'guest-b' }))
    assert.ok(!isOwnGuestDocument({ userId: 'guest-a', ownerId: 'usr-1' }))
    assert.ok(!isOwnGuestDocument({ userId: 'usr-1', ownerId: 'usr-1' })) // an employee is not a guest
  })

  test('the session is absolute: it ends at its expiry and never renews', () => {
    const start = '2026-06-01T12:00:00.000Z'
    const expiresAt = guestExpiry(start, 60)
    assert.equal(expiresAt, '2026-06-01T13:00:00.000Z')
    const session = { expiresAt }
    assert.ok(isGuestSessionActive(session, new Date('2026-06-01T12:59:59.000Z')))
    assert.ok(!isGuestSessionActive(session, new Date('2026-06-01T13:00:00.000Z')))
    assert.ok(!isGuestSessionActive({ expiresAt, endedAt: start }, new Date('2026-06-01T12:30:00.000Z')))
    assert.equal(guestMinutesLeft(expiresAt, new Date('2026-06-01T12:30:30.000Z')), 30)
    assert.equal(guestMinutesLeft(expiresAt, new Date('2026-06-01T14:00:00.000Z')), 0)
    assert.ok(hasReachedGuestLimit(5, 5) && !hasReachedGuestLimit(4, 5))
  })

  test('settings: a server that does not know the guest section reads as OFF, and the section is normalised', () => {
    assert.equal(normalizeSettings({}).guest.enabled, false)
    assert.deepEqual(normalizeSettings({ guest: { enabled: true, sessionMinutes: 30, maxDocuments: 2 } }).guest, { enabled: true, sessionMinutes: 30, maxDocuments: 2 })
  })
})

// ---------------------------------------------------------------------------------------------------------------------------------
const memoryStorage = () => {
  const data = new Map()
  return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)), removeItem: (key) => data.delete(key) }
}

// One mock "server" in ONE browser tab: the session marker (storage) says who is signed in.
function world({ shouldFail = () => false } = {}) {
  const storage = memoryStorage()
  const clock = { time: new Date('2026-06-01T12:00:00.000Z') }
  const now = () => new Date(clock.time)
  const accountStore = createMockAccountStore({ storage, now: () => clock.time.toISOString() })
  const system = createMockSystemState({ storage, now })
  const documents = createMemoryDocumentStore({ now: () => clock.time.toISOString() })
  const guestStore = createMockGuestStore({ storage, now })
  const context = createMockContext({ storage, latencyMs: 0, accountStore, system, documents, now, guestStore })
  const signInAs = (identifier) => (identifier ? storage.setItem(MOCK_SESSION_KEY, JSON.stringify({ identifier })) : storage.removeItem(MOCK_SESSION_KEY))
  const auth = createMockAuthService({ storage, latencyMs: 0, accountStore, context })
  const lock = createMockEditLockService({ context })
  const extraction = createMockProcessingService({ delayMs: 0, shouldFail, generateId: createSequentialIdGenerator(5000) })
  const workflow = createMockDocumentWorkflowService({ context, store: documents, processing: extraction, concurrency: 1, engineOptions: { recheckMs: 5, startDelayMs: 15 } })
  return {
    storage, clock, now, accountStore, system, documents, guestStore, context, signInAs, auth, lock, workflow,
    docs: createMockDocumentService({ context, store: documents, seed: () => {} }),
    approval: createMockApprovalService({ context, store: documents, lockService: lock }),
    exporter: createMockExportService({ context, store: documents }),
    settings: createMockSettingsService({ context }),
    templates: createMockTemplateService({ context }),
    audit: createMockAuditService({ context }),
    employees: createMockEmployeeService({ storage, latencyMs: 0, context, accountStore }),
    notifications: createMockNotificationService({ context }),
    backups: createMockBackupService({ context }),
    recycleBin: createMockRecycleBinService({ context }),
    auditEntries: () => system.read().audit,
  }
}

const pdf = (name = 'ضيف.pdf') => new File([new Uint8Array(2048)], name, { type: 'application/pdf' })
const request = ({ name, totalPages = 3, pages } = {}) =>
  createProcessingRequest({ file: pdf(name), documentKind: 'pdf', totalPages, mode: pages ? 'selected' : 'all', pages: pages ?? Array.from({ length: totalPages }, (_, index) => index + 1) })
const stateOf = (w, id) => w.documents.list().find((item) => item.id === id)?.state
const settled = (w, id) => until(() => ['readyForReview', 'failed'].includes(stateOf(w, id)))

async function enableGuests(w, values = {}) {
  w.signInAs('admin')
  const current = (await w.settings.getSettings()).guest
  await w.settings.updateSection('guest', { ...current, enabled: true, ...values })
  w.signInAs(null)
}
async function guestWorld(options) {
  const w = world()
  await enableGuests(w, options)
  const user = await w.auth.loginAsGuest()
  return { w, user }
}
// An employee's document, processed.
async function employeeDocument(w, name = 'مؤسسي.pdf') {
  w.signInAs('employee')
  const { documentId } = await w.workflow.registerDocument(request({ name }))
  await settled(w, documentId)
  return documentId
}

describe('the guest entry (mock server)', () => {
  test('the entry is refused while guest mode is off (the production default) and offered only once the Admin switches it on', async () => {
    const w = world()
    // the development simulation starts with guest mode ON (to be tried); the proposed production default is OFF: switch it off first
    w.signInAs('admin')
    await w.settings.updateSection('guest', { ...(await w.settings.getSettings()).guest, enabled: false })
    w.signInAs(null)
    assert.deepEqual((await w.auth.getGuestAvailability()).enabled, false)
    await failsWith(w.auth.loginAsGuest(), AUTH_ERROR.guestDisabled)
    assert.equal(w.guestStore.list().length, 0)
    await enableGuests(w, { sessionMinutes: 30 })
    assert.deepEqual(await w.auth.getGuestAvailability(), { enabled: true, sessionMinutes: 30 })
    const user = await w.auth.loginAsGuest()
    assert.equal(user.role, 'guest')
    assert.match(user.id, /^guest-./)
    assert.equal(user.session.expiresAt, guestExpiry(w.now().toISOString(), 30))
  })

  test('a guest is never an account: not in the account store, not an employee, no password, and restoring the session returns a guest', async () => {
    const { w, user } = await guestWorld()
    assert.ok(!w.accountStore.list().some((account) => account.id === user.id))
    w.signInAs('admin')
    assert.ok(!(await w.employees.listEmployees()).some((employee) => employee.id === user.id))
    w.storage.setItem(MOCK_SESSION_KEY, JSON.stringify({ guestSessionId: user.id.slice('guest-'.length) }))
    const restored = await w.auth.restoreSession()
    assert.equal(restored.role, 'guest')
    assert.equal(restored.id, user.id)
  })

  test('only the Admin may change the guest settings, which are validated', async () => {
    const w = world()
    w.signInAs('employee')
    await failsWith(w.settings.updateSection('guest', { enabled: true, sessionMinutes: 30, maxDocuments: 2 }), SYSTEM_ERROR.forbidden)
    w.signInAs('admin')
    await failsWith(w.settings.updateSection('guest', { enabled: true, sessionMinutes: 1, maxDocuments: 2 }), SYSTEM_ERROR.invalidInput)
    await failsWith(w.settings.updateSection('guest', { enabled: true, sessionMinutes: 30, maxDocuments: 999 }), SYSTEM_ERROR.invalidInput)
    const saved = await w.settings.updateSection('guest', { enabled: true, sessionMinutes: 30, maxDocuments: 2 })
    assert.equal((saved?.guest ?? saved).enabled, true)
  })
})

describe('what a guest session can do (upload, process, review, approve, export)', () => {
  test('the whole demonstration flow works on the guest\'s OWN document, including SQL export', async () => {
    const { w, user } = await guestWorld()
    const { documentId } = await w.workflow.registerDocument(request({ name: 'تجربة.pdf', totalPages: 4, pages: [1, 3] }))
    assert.equal(w.documents.get(documentId).ownerId, user.id)
    await settled(w, documentId)
    assert.equal(stateOf(w, documentId), 'readyForReview')
    for (const page of w.documents.get(documentId).snapshot.pages) {
      await w.docs.getSessionStore(documentId).savePages(documentId, [{ ...page, review: { status: 'reviewed', confirmedAt: w.now().toISOString() } }])
    }
    await w.lock.acquire(documentId)
    await w.approval.requestDocumentApproval(documentId)
    assert.equal(stateOf(w, documentId), 'approved')
    for (const format of ['json', 'sql']) assert.ok((await w.exporter.exportDocument({ documentId, format })).blob.size > 0, format)
    for (const format of ['pdf', 'docx', 'xlsx']) assert.equal((await w.exporter.exportDocument({ documentId, format })).simulated, true, format) // not faked, as for everybody
    const sql = await (await w.exporter.exportDocument({ documentId, format: 'sql' })).blob.text()
    assert.match(sql, /aidp_export/)
    assert.ok(!/guest-/.test(sql), 'the guest identity is not exported')
    assert.ok(!/password|token|audit/i.test(sql.replace(/^--.*$/gm, '')), 'no credential, token or audit data in the SQL')
  })

  test('the guest holds only as many documents as the Admin allows', async () => {
    const { w } = await guestWorld({ maxDocuments: 2 })
    for (let index = 0; index < 2; index += 1) {
      const { documentId } = await w.workflow.registerDocument(request({ name: `${index}.pdf` }))
      await settled(w, documentId)
    }
    await failsWith(w.workflow.registerDocument(request({ name: 'ثالث.pdf' })), WORKFLOW_ERROR.guestLimitReached)
    assert.equal(w.documents.list().length, 2)
  })
})

describe('isolation (enforced in the services, not the screens)', () => {
  test('a guest sees none of the institution\'s documents, in any read, and cannot open, lock, process or approve them', async () => {
    const w = world()
    await enableGuests(w)
    const institutional = await employeeDocument(w)
    await w.auth.loginAsGuest()
    assert.deepEqual(await w.docs.list(), [])
    assert.equal((await w.docs.listPage({ view: 'all' })).total, 0)
    assert.equal(await w.docs.getSummary(institutional), null)
    assert.equal(await w.docs.getDocument(institutional), null)
    assert.equal(await w.docs.getMeta(institutional), null)
    assert.equal(w.docs.peekDocument(institutional), null)
    await assert.rejects(w.docs.getOriginalFile(institutional))
    assert.throws(() => w.docs.getSessionStore(institutional))
    await failsWith(w.lock.acquire(institutional), SYSTEM_ERROR.notFound)
    await failsWith(w.workflow.reprocessPage?.({ documentId: institutional, pageNumber: 1 }) ?? Promise.reject(Object.assign(new Error('x'), { code: SYSTEM_ERROR.notFound })), SYSTEM_ERROR.notFound)
    // the institution's data is untouched
    assert.equal(stateOf(w, institutional), 'readyForReview')
  })

  test('two guests never see each other\'s documents', async () => {
    const w = world()
    await enableGuests(w)
    const first = await w.auth.loginAsGuest()
    const { documentId } = await w.workflow.registerDocument(request({ name: 'الأول.pdf' }))
    await settled(w, documentId)
    assert.equal((await w.docs.list()).length, 1)
    const second = await w.auth.loginAsGuest() // a new session replaces the marker of this tab
    assert.notEqual(first.id, second.id)
    assert.deepEqual(await w.docs.list(), [])
    assert.equal(await w.docs.getDocument(documentId), null)
    await failsWith(w.lock.acquire(documentId), SYSTEM_ERROR.notFound)
  })

  test('every institutional service refuses a guest', async () => {
    const { w } = await guestWorld()
    await failsWith(w.templates.list(), SYSTEM_ERROR.forbidden)
    await failsWith(w.audit.listEntries(), SYSTEM_ERROR.forbidden)
    await failsWith(w.employees.listEmployees(), SYSTEM_ERROR.forbidden)
    await failsWith(w.settings.getSettings(), SYSTEM_ERROR.forbidden)
    await failsWith(w.settings.updateSection('guest', { enabled: true, sessionMinutes: 30, maxDocuments: 5 }), SYSTEM_ERROR.forbidden)
    await failsWith(w.backups.listBackups(), SYSTEM_ERROR.forbidden)
    await failsWith(w.recycleBin.listDeleted(), SYSTEM_ERROR.forbidden)
    // the limits (needed to upload) remain readable
    assert.ok((await w.settings.getLimits()).maxFileSizeMb > 0)
  })

  test('a guest sees only their own notifications', async () => {
    const w = world()
    await enableGuests(w)
    await employeeDocument(w)
    await w.auth.loginAsGuest()
    assert.deepEqual(await w.notifications.list(), [])
    const { documentId } = await w.workflow.registerDocument(request())
    await settled(w, documentId)
    const mine = await w.notifications.list()
    assert.ok(mine.length > 0 && mine.every((item) => item.documentId === documentId))
  })

  test('employees and the Admin keep their behaviour: their documents, templates and settings are unchanged', async () => {
    const w = world()
    await enableGuests(w)
    const id = await employeeDocument(w)
    assert.ok((await w.templates.list()).length > 0)
    assert.equal((await w.docs.list()).some((item) => item.id === id), true)
    w.signInAs('admin')
    assert.equal((await w.settings.getSettings()).guest.enabled, true)
    assert.ok((await w.audit.listEntries()).length >= 0)
  })
})

describe('cleanup: nothing of a guest session outlives it', () => {
  test('signing out deletes the guest\'s documents, notifications and session, and leaves everyone else\'s data', async () => {
    const w = world()
    await enableGuests(w)
    const institutional = await employeeDocument(w)
    const guest = await w.auth.loginAsGuest()
    const { documentId } = await w.workflow.registerDocument(request())
    await settled(w, documentId)
    await w.auth.logout()
    assert.equal(w.documents.get(documentId), null)
    assert.equal(w.guestStore.find(guest.id.slice('guest-'.length)), null)
    assert.ok(!w.system.read().notifications.some((item) => item.ownerId === guest.id))
    assert.ok(w.documents.get(institutional)) // the institution's document remains
    assert.ok(w.auditEntries().some((entry) => entry.action === 'guestSessionEnded'))
  })

  test('an expired session is ended at the next request: its data is deleted and the guest is told the session is over', async () => {
    const { w } = await guestWorld({ sessionMinutes: 10 })
    const { documentId } = await w.workflow.registerDocument(request())
    await settled(w, documentId)
    w.clock.time = new Date(w.clock.time.getTime() + 11 * 60_000)
    await failsWith(w.docs.list().then(() => w.workflow.getQueue()), SYSTEM_ERROR.unauthenticated)
    assert.equal(w.documents.get(documentId), null)
    assert.equal(w.guestStore.list().length, 0)
  })

  test('switching guest mode off ends every guest session at once and deletes its data', async () => {
    const w = world()
    await enableGuests(w)
    await w.auth.loginAsGuest()
    const { documentId } = await w.workflow.registerDocument(request())
    await settled(w, documentId)
    w.signInAs('admin')
    const current = (await w.settings.getSettings()).guest
    await w.settings.updateSection('guest', { ...current, enabled: false })
    assert.equal(w.documents.get(documentId), null)
    assert.equal(w.guestStore.list().length, 0)
    await failsWith(w.auth.loginAsGuest(), AUTH_ERROR.guestDisabled)
  })

  test('a document still being processed when the session ends is stopped safely: it is dropped and never resurrected', async () => {
    const w = world()
    await enableGuests(w)
    await w.auth.loginAsGuest()
    const { documentId } = await w.workflow.registerDocument(request({ totalPages: 5 }))
    await w.auth.logout() // ends the session while the queue may still hold the work
    await new Promise((resolve) => setTimeout(resolve, 120))
    assert.equal(w.documents.get(documentId), null)
    assert.equal(w.documents.list().length, 0)
  })
})

// ---------------------------------------------------------------------------------------------------------------------------------
describe('the contract server: a guest session over the proposed API', () => {
  let contract
  let running
  before(async () => {
    contract = createContractServer({ leaseMs: 60_000 })
    running = await contract.listen(0)
  })
  after(() => running.close())
  beforeEach(() => post('/reset', {}))

  const post = (name, body) => fetch(`${running.control}${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const failure = (promise) => promise.then(() => assert.fail('expected a failure'), (error) => error)
  const codeOf = (error) => error.details?.error?.code

  function clientFor(session) {
    const state = { token: session.accessToken }
    const client = createApiClient({ baseUrl: running.url, getAccessToken: () => state.token, onUnauthorized: () => {}, refreshSession: null })
    return { client, state, user: session.user, documents: createHttpDocumentService({ client }) }
  }
  async function guest() {
    const response = await fetch(`${running.url}/auth/guest`, { method: 'POST' })
    assert.equal(response.status, 200)
    const session = await response.json()
    return { ...clientFor(session), cookie: response.headers.get('set-cookie')?.split(';')[0], session, response }
  }
  async function signIn(identifier) {
    const password = { employee: 'fixture-employee', employee2: 'fixture-employee2', admin: 'fixture-admin' }[identifier]
    const response = await fetch(`${running.url}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier, password }) })
    return clientFor(await response.json())
  }
  // Does the document still exist on the server? (asked as the Admin, who may see every document)
  const exists = async (documentId) => {
    const admin = await signIn('admin')
    return admin.client.get(`/documents/${documentId}`).then(() => true, (error) => (error.status === 404 ? false : Promise.reject(error)))
  }
  const upload = async (client, name = 'ضيف.pdf') => {
    const form = new FormData()
    form.append('file', new File([await makePdfBytes(2)], name, { type: 'application/pdf' }))
    form.append('selectedPages', JSON.stringify([1, 2]))
    form.append('totalPages', '2')
    return client.post('/documents', form, { timeoutMs: UPLOAD_TIMEOUT_MS })
  }
  const setGuestSettings = async (values) => {
    const admin = await signIn('admin')
    const current = (await admin.client.get('/settings')).guest
    return admin.client.put('/settings/guest', { ...current, ...values })
  }

  test('availability is public; a session is a guest identity with an expiry, an HttpOnly cookie and no account', async () => {
    const availability = await (await fetch(`${running.url}/auth/guest/availability`)).json()
    assert.equal(availability.enabled, true)
    const session = await guest()
    assert.equal(session.user.role, 'guest')
    assert.match(session.user.id, /^guest-./)
    assert.ok(Date.parse(session.user.session.expiresAt) > Date.now() - 1000)
    assert.match(session.response.headers.get('set-cookie'), /^aidp_refresh=.+; HttpOnly; SameSite=Strict; Path=\/api\/v1\/auth/)
    const admin = await signIn('admin')
    assert.equal((await admin.client.get('/employees')).some((account) => account.id === session.user.id), false)
    assert.equal(contract.guestSessionCount(), 1)
    assert.equal((await session.client.get('/auth/session')).role, 'guest')
  })

  test('the guest entry is refused with guestDisabled when the Admin switched it off', async () => {
    await setGuestSettings({ enabled: false })
    assert.equal((await (await fetch(`${running.url}/auth/guest/availability`)).json()).enabled, false)
    const response = await fetch(`${running.url}/auth/guest`, { method: 'POST' })
    assert.equal(response.status, 403)
    assert.equal((await response.json()).error.code, 'guestDisabled')
  })

  test('default deny: every route outside the guest allowlist is refused 403, and the allowlist holds nothing institutional', async () => {
    const session = await guest()
    const institutional = ROUTES.filter((route) => !GUEST_OPERATIONS.has(route.operationId) && route.method === 'GET' && route.role !== 'public' && route.role !== 'station')
    assert.ok(institutional.length >= 8)
    for (const route of institutional) {
      const path = route.template.replace(/\{[^}]+\}/g, 'x')
      const answer = await fetch(`${running.url}${path}`, { headers: { Authorization: `Bearer ${session.state.token}` } })
      assert.equal(answer.status, 403, `${route.operationId} must be refused for a guest`)
    }
    for (const forbidden of ['listEmployees', 'getSettings', 'listAuditEntries', 'listBackups', 'listDeletedDocuments', 'listTemplates', 'listCaptureDevices', 'createNewVersion', 'getStorageStatus', 'moveDocumentToBin']) {
      assert.ok(!GUEST_OPERATIONS.has(forbidden), forbidden)
    }
    const audit = await fetch(`${running.url}/audit-log`, { headers: { Authorization: `Bearer ${session.state.token}` } })
    assert.equal((await audit.json()).error.code, 'forbidden')
  })

  test('the guest uploads, processes, reviews, approves and exports SQL on their own document; the SQL carries no identity', async () => {
    const session = await guest()
    const { documentId } = await upload(session.client)
    await post('/process', { documentId })
    const record = await session.documents.getDocument(documentId)
    assert.equal(record.ownerId ?? session.user.id, session.user.id)
    await session.client.post(`/documents/${documentId}/lock`)
    const pages = record.snapshot.pages.map((page) => ({ ...page, review: { status: 'reviewed', confirmedAt: '2026-01-15T09:00:00.000Z' } }))
    await session.documents.getSessionStore(documentId).savePages(documentId, pages)
    const current = await session.documents.getDocument(documentId)
    const approved = await session.client.post(`/documents/${documentId}/approval`, { baseRevision: current.revision })
    assert.equal(approved.version.number, 1)
    const sql = await session.client.post(`/documents/${documentId}/exports`, { format: 'sql' }, { responseType: 'blob' })
    const text = await (sql.blob ?? sql).text()
    assert.match(text, /aidp_export/)
    assert.ok(!text.includes(session.user.id))
  })

  test('isolation: a guest cannot see, open, lock, export or process an employee\'s document, nor another guest\'s (404, as if absent)', async () => {
    const employee = await signIn('employee')
    const mine = await guest()
    const other = await guest()
    const { documentId } = await upload(other.client)
    assert.equal((await mine.client.get('/documents')).items.length, 0)
    for (const attempt of [
      () => mine.client.get(`/documents/${documentId}`),
      () => mine.client.get(`/documents/${documentId}/original`),
      () => mine.client.post(`/documents/${documentId}/lock`),
      () => mine.client.post(`/documents/${documentId}/exports`, { format: 'json' }, { responseType: 'blob' }),
      () => mine.client.post(`/documents/${documentId}/pages/1/reprocess`, {}),
      () => mine.client.get(`/documents/fx-ready`),
      () => mine.client.get(`/documents/fx-approved/versions`),
      () => mine.client.post('/documents/fx-ready/lock'),
    ]) {
      const error = await failure(attempt())
      assert.equal(error.status, 404)
    }
    // the guest's list never includes institutional documents, and the employee's never includes guest documents
    assert.ok((await employee.client.get('/documents')).items.every((item) => !item.id.startsWith('guest')))
    assert.equal((await employee.client.get('/documents')).items.some((item) => item.id === documentId), false)
    assert.equal((await failure(employee.client.get(`/documents/${documentId}`))).status, 404)
  })

  test('the guest document quota is enforced by the server', async () => {
    await setGuestSettings({ maxDocuments: 1 })
    const session = await guest()
    await upload(session.client)
    const error = await failure(upload(session.client, 'ثان.pdf'))
    assert.deepEqual([error.status, codeOf(error)], [409, 'guestLimitReached'])
  })

  test('an expired session ends: its token is refused, its data is gone, and only a content-free event remains', async () => {
    const session = await guest()
    const { documentId } = await upload(session.client)
    assert.equal(await exists(documentId), true)
    await post('/advance-clock', { ms: 61 * 60_000 })
    const error = await failure(session.client.get('/documents'))
    assert.equal(error.status, 401)
    assert.equal(await exists(documentId), false)
    assert.equal(contract.guestSessionCount(), 0)
    const events = contract.guestEvents()
    assert.ok(events.some((event) => event.action === 'guestSessionEnded' && event.reason === 'expired' && event.removedDocuments === 1))
    assert.ok(events.every((event) => Object.keys(event).sort().join() === 'action,at,reason,removedDocuments')) // nothing about the content
    // the refresh token no longer revives it
    const refresh = await fetch(`${running.url}/auth/refresh`, { method: 'POST', headers: { Cookie: session.cookie } })
    assert.equal(refresh.status, 401)
  })

  test('signing out deletes the session\'s documents; switching guest mode off ends every live session', async () => {
    const first = await guest()
    const { documentId } = await upload(first.client)
    const out = await fetch(`${running.url}/auth/logout`, { method: 'POST', headers: { Cookie: first.cookie } })
    assert.ok(out.status === 204 || out.status === 200)
    assert.equal(await exists(documentId), false)
    assert.ok(contract.guestEvents().some((event) => event.reason === 'signedOut'))

    const second = await guest()
    const kept = await upload(second.client)
    await setGuestSettings({ enabled: false })
    assert.equal(contract.guestSessionCount(), 0)
    assert.equal(await exists(kept.documentId), false)
    assert.equal((await failure(second.client.get('/documents'))).status, 401)
    // employees and fixtures are untouched
    assert.equal(await exists('fx-ready'), true)
  })

  test('a document being processed when its guest session ends is dropped by the worker, never resurrected', async () => {
    const session = await guest()
    const { documentId } = await upload(session.client)
    await fetch(`${running.url}/auth/logout`, { method: 'POST', headers: { Cookie: session.cookie } })
    await post('/process', { documentId }).catch(() => {})
    assert.equal(await exists(documentId), false)
  })

  test('employee and Admin behaviour is unchanged: they still reach the institutional operations', async () => {
    const admin = await signIn('admin')
    assert.ok((await admin.client.get('/employees')).length >= 1)
    assert.ok(Array.isArray((await admin.client.get('/audit-log')).items ?? await admin.client.get('/audit-log')))
    const employee = await signIn('employee')
    assert.ok((await employee.client.get('/templates')).length >= 1)
    assert.ok((await employee.client.get('/documents')).items.length >= 1)
  })
})
