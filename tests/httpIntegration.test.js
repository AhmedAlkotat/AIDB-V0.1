// Batch E / Wave 2: the HTTP authentication and the HTTP adapters end to end, through the REAL API client, the REAL adapters,
// the REAL auth store and a REAL review session, against the development CONTRACT SERVER (scripts/contract-server).
//
// IMPORTANT: this proves the frontend matches the PROPOSED contract. The contract server is NOT the Backend and nothing
// here has been run against the real Backend or the real AI (neither exists for the frontend team yet).

import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { USER_ROLES } from '../src/constants/roles.js'
import { createMockAuthService } from '../src/dev/mockAuthService.js'
import { createMockAccountStore } from '../src/dev/mockAccountStore.js'
import { createApiClient } from '../src/services/apiClient.js'
import { AUTH_ERROR, AuthError } from '../src/services/authErrors.js'
import { createHttpAuthService } from '../src/services/httpAuthService.js'
import { createHttpDocumentService } from '../src/services/httpDocumentService.js'
import { createHttpAuditLogService, createHttpRecycleBinService, createHttpTemplateService } from '../src/services/httpAdminServices.js'
import { createHttpEmployeeService } from '../src/services/httpEmployeeService.js'
import { createHttpNotificationService } from '../src/services/httpNotificationService.js'
import { createHttpSettingsService, createHttpStorageService } from '../src/services/httpSettingsService.js'
import { createHttpApprovalService, createHttpDocumentWorkflowService, createHttpEditLockService, createHttpExportService } from '../src/services/httpWorkflowServices.js'
import { ACTION } from '../src/state/documentSession/documentReducer.js'
import { AUTH_STATUS, createAuthStore, SESSION_EXPIRED, SESSION_USER_MISMATCH } from '../src/state/auth/authStore.js'
import { registerSessionUnsavedWork } from '../src/state/auth/unsavedWork.js'
import { createReviewSession } from '../src/state/documentSession/reviewSession.js'
import { createContractServer } from '../scripts/contract-server/server.mjs'
import { withCookies } from './httpHelpers.js'
import { makePdfFile } from './pdfHelpers.js'

const PASSWORDS = { employee: 'fixture-employee', employee2: 'fixture-employee2', admin: 'fixture-admin' }
const failure = (promise) => promise.then(() => assert.fail('expected a failure'), (error) => error)
const paragraphOf = (page) => page.elements.find((element) => element.type === 'paragraph')

describe('HTTP mode against the contract server', () => {
  let contract
  let running
  before(async () => {
    contract = createContractServer({ leaseMs: 60_000 })
    running = await contract.listen(0)
  })
  after(() => running.close())

  const control = (name, body = {}) => fetch(`${running.control}/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  beforeEach(() => control('reset'))

  // One "browser": its own cookie jar (the HttpOnly refresh cookie), its own in-memory token, one shared API client and every
  // adapter built on it, wired exactly as the application wires them (the refresh handler registered by the auth service).
  function browser({ webStorage = null } = {}) {
    const memory = { token: null }
    const events = { unauthorized: 0 }
    const jar = withCookies()
    let refreshHandler = null
    const client = createApiClient({
      baseUrl: running.url,
      fetchImpl: jar,
      credentials: 'include',
      getAccessToken: () => memory.token,
      onUnauthorized: () => {
        events.unauthorized += 1
        store?.expireSession()
      },
      refreshSession: () => (refreshHandler ? refreshHandler() : Promise.resolve(false)),
    })
    const auth = createHttpAuthService({
      client,
      registerRefresh: (handler) => (refreshHandler = handler),
      setToken: (token) => {
        memory.token = token
        webStorage?.record('token set')
      },
      clearToken: () => (memory.token = null),
    })
    const store = createAuthStore(auth)
    const documents = createHttpDocumentService({ client })
    const workflow = createHttpDocumentWorkflowService({ client, revisionOf: (id) => documents.knownRevision(id), pollMs: 0, sleep: async () => {} })
    return {
      memory, events, jar, client, auth, store, documents, workflow,
      employees: createHttpEmployeeService({ client }),
      settings: createHttpSettingsService({ client }),
      storage: createHttpStorageService({ client }),
      notifications: createHttpNotificationService({ client }),
      recycleBin: createHttpRecycleBinService({ client }),
      audit: createHttpAuditLogService({ client }),
      templates: createHttpTemplateService({ client }),
      lock: createHttpEditLockService({ client }),
      approval: createHttpApprovalService({ client, revisionOf: (id) => documents.knownRevision(id) }),
      exporting: createHttpExportService({ client }),
      signIn: (identifier) => store.login({ identifier, password: PASSWORDS[identifier] }),
    }
  }

  // ---------------------------------------------------------------- authentication
  describe('authentication', () => {
    test('login: the user is mapped to the frontend roles, the access token lives in memory only, the refresh cookie is the browser\'s', async () => {
      const app = browser()
      assert.equal(await app.signIn('admin'), true)
      assert.deepEqual(app.store.getState().user, { id: 'usr-admin', displayName: 'المدير (عقد)', role: USER_ROLES.orgAdmin })
      assert.equal(app.store.getState().status, AUTH_STATUS.authenticated)
      assert.match(app.memory.token, /^at-/)
      assert.equal(app.jar.jar.has('aidp_refresh'), true)
      const employee = browser()
      await employee.signIn('employee')
      assert.equal(employee.store.getState().user.role, USER_ROLES.employee)
    })

    test('the token and the password are never written to web storage, never put in an error and never returned by the service', async () => {
      const writes = []
      const realLocal = globalThis.localStorage
      const realSession = globalThis.sessionStorage
      const spy = { getItem: () => null, setItem: (...args) => writes.push(args), removeItem: () => {}, clear: () => {}, record: (what) => writes.push(what) }
      Object.defineProperty(globalThis, 'localStorage', { value: spy, configurable: true })
      Object.defineProperty(globalThis, 'sessionStorage', { value: spy, configurable: true })
      try {
        const app = browser()
        await app.signIn('employee')
        const wrong = browser()
        await wrong.store.login({ identifier: 'employee', password: 'definitely-wrong-password' })
        const error = await failure(wrong.auth.login({ identifier: 'employee', password: 'definitely-wrong-password' }))
        assert.equal(JSON.stringify([error.message, error.code, error.stack]).includes('definitely-wrong-password'), false)
        assert.equal(JSON.stringify(wrong.store.getState()).includes('definitely-wrong-password'), false)
        await app.store.logout()
        assert.equal(writes.filter((entry) => Array.isArray(entry)).length, 0, 'something was written to web storage')
        assert.equal(Object.values(app.store.getState()).some((value) => typeof value === 'string' && value.startsWith('at-')), false)
        assert.equal(JSON.stringify(app.store.getState()).includes('at-usr'), false)
      } finally {
        Object.defineProperty(globalThis, 'localStorage', { value: realLocal, configurable: true })
        Object.defineProperty(globalThis, 'sessionStorage', { value: realSession, configurable: true })
      }
    })

    test('failures use the codes the login page shows: wrong password, deactivated account, missing fields; a failed login leaves no token and no user', async () => {
      const app = browser()
      await app.signIn('employee')
      const previous = app.memory.token
      assert.ok(previous)
      await app.store.logout()
      const second = browser()
      assert.equal(await second.store.login({ identifier: 'employee', password: 'nope' }), false)
      assert.equal(second.store.getState().error, AUTH_ERROR.invalidCredentials)
      assert.equal(second.memory.token, null)
      assert.equal(second.store.getState().user, null)
      assert.equal(await second.store.login({ identifier: 'disabled', password: 'fixture-disabled' }), false)
      assert.equal(second.store.getState().error, AUTH_ERROR.accountDisabled)
      assert.equal(await second.store.login({ identifier: '', password: '' }), false)
      assert.equal(second.store.getState().error, AUTH_ERROR.missingFields)
      const direct = await failure(second.auth.login({ identifier: '', password: '' }))
      assert.ok(direct instanceof AuthError)
      assert.equal(direct.code, AUTH_ERROR.missingFields)
    })

    test('session restoration after a reload: the refresh cookie gives the same user and a NEW token; no cookie, or a revoked one, means signed out (not an error)', async () => {
      const first = browser()
      await first.signIn('employee')
      // "Reload": a new store and a new token memory, the same browser cookie jar.
      const reloaded = browser()
      for (const [name, value] of first.jar.jar) reloaded.jar.jar.set(name, value)
      assert.equal(reloaded.memory.token, null)
      await reloaded.store.initialize()
      assert.equal(reloaded.store.getState().status, AUTH_STATUS.authenticated)
      assert.equal(reloaded.store.getState().user.id, 'usr-employee-1')
      assert.match(reloaded.memory.token, /^at-/)

      const stranger = browser()
      await stranger.store.initialize()
      assert.equal(stranger.store.getState().status, AUTH_STATUS.unauthenticated)

      await control('revoke-refresh')
      const revoked = browser()
      for (const [name, value] of first.jar.jar) revoked.jar.jar.set(name, value)
      await revoked.store.initialize()
      assert.equal(revoked.store.getState().status, AUTH_STATUS.unauthenticated)
      assert.equal(revoked.memory.token, null)
    })

    test('when the server cannot be reached the session is "failed" (retry offered), never "signed out", and a retry restores it', async () => {
      const first = browser()
      await first.signIn('employee')
      let reachable = false
      const unreachable = createApiClient({ baseUrl: running.url, credentials: 'include', fetchImpl: async (...args) => (reachable ? first.jar(...args) : Promise.reject(new TypeError('fetch failed'))) })
      const auth = createHttpAuthService({ client: unreachable, registerRefresh: () => {}, setToken: () => {}, clearToken: () => {} })
      const store = createAuthStore(auth)
      await store.initialize()
      assert.equal(store.getState().status, AUTH_STATUS.failed)
      reachable = true
      await store.retryInitialize()
      assert.equal(store.getState().status, AUTH_STATUS.authenticated)
    })

    test('logout clears the token at once, revokes the refresh cookie, and works even when the access token already expired (M4) or the server is down', async () => {
      const app = browser()
      await app.signIn('employee')
      await app.store.logout()
      assert.equal(app.memory.token, null)
      assert.equal(app.jar.jar.has('aidp_refresh'), false) // the server cleared the cookie
      assert.equal(app.store.getState().status, AUTH_STATUS.unauthenticated)

      const expired = browser()
      await expired.signIn('employee')
      const cookie = new Map(expired.jar.jar)
      await control('expire-access-tokens')
      await expired.store.logout() // no valid bearer token: the cookie alone ends the session
      const replay = browser()
      for (const [name, value] of cookie) replay.jar.jar.set(name, value)
      await replay.store.initialize()
      assert.equal(replay.store.getState().status, AUTH_STATUS.unauthenticated, 'the refresh token was NOT revoked by the logout')

      const offline = createHttpAuthService({ client: createApiClient({ baseUrl: running.url, fetchImpl: async () => Promise.reject(new TypeError('down')) }), registerRefresh: () => {}, setToken: () => {}, clearToken: () => {} })
      await assert.doesNotReject(offline.logout())
    })

    test('an expired access token is renewed silently ONCE and the call succeeds; nobody is signed out', async () => {
      const app = browser()
      await app.signIn('employee')
      const before = app.memory.token
      await control('expire-access-tokens')
      const list = await app.documents.list()
      assert.ok(list.length > 0)
      assert.notEqual(app.memory.token, before)
      assert.equal(app.events.unauthorized, 0)
      assert.equal(app.store.getState().status, AUTH_STATUS.authenticated)
    })

    test('when the refresh also fails (revoked, or the account was deactivated: decision 16) the session ends through the store, once', async () => {
      const app = browser()
      await app.signIn('employee')
      await control('expire-access-tokens')
      await control('revoke-refresh')
      const error = await failure(app.documents.list())
      assert.ok(error)
      assert.equal(app.events.unauthorized, 1)
      assert.equal(app.store.getState().status, AUTH_STATUS.unauthenticated)
      assert.equal(app.store.getState().error, SESSION_EXPIRED)
      assert.equal(app.memory.token, null)

      // Deactivation by the Admin takes effect immediately for that account's next call.
      const admin = browser()
      await admin.signIn('admin')
      const worker = browser()
      await worker.signIn('employee')
      await admin.employees.deactivateEmployee('usr-employee-1')
      await failure(worker.documents.list())
      assert.equal(worker.store.getState().status, AUTH_STATUS.unauthenticated)
    })

    test('"forbidden" is not a session end: an employee calling an Admin operation keeps the session; the Admin screens are refused by the server', async () => {
      const app = browser()
      await app.signIn('employee')
      for (const operation of [() => app.employees.listEmployees(), () => app.settings.getSettings(), () => app.storage.getStatus(), () => app.audit.listEntries(), () => app.recycleBin.listDeleted()]) {
        const error = await failure(operation())
        assert.equal(error.code, 'forbidden')
      }
      assert.equal(app.events.unauthorized, 0)
      assert.equal(app.store.getState().status, AUTH_STATUS.authenticated)
    })

    test('M1 — UNSAVED WORK + 401, end to end: the screen and the edit stay, the user signs in again IN PLACE, the save is retried and reaches the server; another user is refused', async () => {
      const app = browser()
      await app.signIn('employee')
      const record = await app.documents.getDocument('fx-ready')
      const session = createReviewSession({
        record,
        store: app.documents.getSessionStore('fx-ready', { revision: record.revision }),
        processing: app.workflow.pageProcessing,
        lockService: app.lock,
        approvalService: app.approval,
        role: 'employee',
        userId: 'usr-employee-1',
        autosaveOptions: { delayMs: 1_000_000, maxWaitMs: 1_000_000, retryDelaysMs: [] },
        autoProcess: false,
      })
      const unregister = registerSessionUnsavedWork(session)
      session.open()
      try {
        await new Promise((resolve) => setTimeout(resolve, 100)) // the lock is requested
        assert.equal(session.getView().lock.status, 'held')
        const element = paragraphOf(session.getView().editor.document.pages[0])
        session.dispatch({ type: ACTION.elementEdited, pageNumber: 1, elementId: element.id, patch: { text: 'عمل غير محفوظ أثناء انتهاء الجلسة' } })
        await control('expire-access-tokens')
        await control('revoke-refresh')

        const saved = await session.flushSave()
        assert.equal(saved.status, 'failed') // the save was refused: nothing was written
        assert.equal(app.store.getState().status, AUTH_STATUS.expired, 'authentication is expired at once (Decision 51); the edits are preserved in memory')
        assert.equal(app.store.getState().sessionExpiring, true)
        assert.equal(app.store.getState().error, SESSION_EXPIRED)
        assert.equal(paragraphOf(session.getView().editor.document.pages[0]).content.text, 'عمل غير محفوظ أثناء انتهاء الجلسة')
        assert.equal(session.getNavigationGuard().shouldBlock, true)

        // Somebody else's credentials cannot be used to save into this user's work.
        assert.equal(await app.store.reauthenticate({ identifier: 'employee2', password: PASSWORDS.employee2 }), false)
        assert.equal(app.store.getState().error, SESSION_USER_MISMATCH)
        assert.equal(app.store.getState().sessionExpiring, true)

        // The same user signs in again, in place; the save is retried and reaches the server.
        assert.equal(await app.store.reauthenticate({ identifier: 'employee', password: PASSWORDS.employee }), true)
        assert.equal(app.store.getState().sessionExpiring, false)
        assert.equal(app.store.getState().status, AUTH_STATUS.authenticated)
        await session.flushSave() // the retry started by the successful re-check; wait for the server's answer
        assert.equal(session.getView().save.status, 'saved')
        const onServer = await app.documents.getDocument('fx-ready')
        assert.equal(paragraphOf(onServer.snapshot.pages[0]).content.text, 'عمل غير محفوظ أثناء انتهاء الجلسة')
      } finally {
        unregister()
        await session.close()
      }
    })

    test('once nothing is unsaved the SAME 401 ends the session at once (the registry is empty again)', async () => {
      const app = browser()
      await app.signIn('employee')
      await control('expire-access-tokens')
      await control('revoke-refresh')
      await failure(app.documents.list())
      assert.equal(app.store.getState().status, AUTH_STATUS.unauthenticated)
      assert.equal(app.store.getState().sessionExpiring, false)
    })
  })

  // ---------------------------------------------------------------- Mock and HTTP behave the same through the same store
  describe('the same sign-in scenario gives the same observable behaviour in Mock and HTTP mode', () => {
    async function scenario(makeStore) {
      const log = []
      const { store, credentials } = await makeStore()
      await store.initialize()
      log.push(['restored', store.getState().status])
      await store.login({ identifier: credentials.employee.identifier, password: 'definitely-wrong' })
      log.push(['wrong password', store.getState().status, store.getState().error])
      assert.equal(await store.login({ identifier: credentials.employee.identifier, password: credentials.employee.password }), true)
      const user = store.getState().user
      log.push(['signed in', store.getState().status, Object.keys(user).sort().join(','), user.role])
      await store.logout()
      log.push(['signed out', store.getState().status, store.getState().user])
      await store.login({ identifier: credentials.admin.identifier, password: credentials.admin.password })
      log.push(['admin', store.getState().user.role])
      return log
    }

    test('restore, wrong password, sign-in, sign-out and the role mapping are identical', async () => {
      const mock = await scenario(async () => {
        const storage = { data: new Map(), getItem(key) { return this.data.get(key) ?? null }, setItem(key, value) { this.data.set(key, value) }, removeItem(key) { this.data.delete(key) } }
        const accountStore = createMockAccountStore({ storage })
        const service = createMockAuthService({ storage, latencyMs: 0, accountStore })
        const accounts = service.devAccounts
        const pick = (role) => accounts.find((account) => account.role === role)
        return { store: createAuthStore(service), credentials: { employee: pick('employee'), admin: pick('orgAdmin') } }
      })
      const http = await scenario(async () => ({ store: browser().store, credentials: { employee: { identifier: 'employee', password: PASSWORDS.employee }, admin: { identifier: 'admin', password: PASSWORDS.admin } } }))
      assert.deepEqual(http, mock)
      assert.deepEqual(http.map((entry) => entry[0]), ['restored', 'wrong password', 'signed in', 'signed out', 'admin'])
    })
  })

  // ---------------------------------------------------------------- the adapters through the real client
  describe('every adapter against the contract server', () => {
    test('Admin: employees (create, update, password, deactivate, reactivate), settings (limits, preview, update), storage, templates, audit', async () => {
      const admin = browser()
      await admin.signIn('admin')
      const created = await admin.employees.createEmployee({ displayName: 'موظفة جديدة', identifier: 'new.employee', password: 'Strong-pass-1' })
      assert.equal(created.status, 'active')
      assert.equal(Object.hasOwn(created, 'password'), false)
      assert.equal((await admin.employees.listEmployees()).some((employee) => employee.id === created.id), true)
      const duplicate = await failure(admin.employees.createEmployee({ displayName: 'x', identifier: 'new.employee', password: 'Strong-pass-1' }))
      assert.equal(duplicate.code, 'duplicateIdentifier')
      const invalid = await failure(admin.employees.createEmployee({ displayName: 'x', identifier: 'a', password: 'short' }))
      assert.equal(invalid.code, 'invalidInput')
      assert.equal(invalid.fields.password, 'tooShort')
      assert.equal((await admin.employees.updateEmployee(created.id, { displayName: 'اسم آخر', identifier: 'new.employee' })).displayName, 'اسم آخر')
      assert.equal(await admin.employees.setEmployeePassword(created.id, 'Another-pass-2'), undefined)
      assert.equal((await admin.employees.deactivateEmployee(created.id)).status, 'deactivated')
      assert.equal((await admin.employees.reactivateEmployee(created.id)).status, 'active')

      assert.deepEqual(await admin.settings.getLimits(), { maxFileSizeMb: 10, maxSelectedPages: 100 })
      assert.equal((await admin.settings.previewImpact('recycleBin', { autoDelete: true, retentionDays: 5 })).recycleBinExpiring, 0)
      const updated = await admin.settings.updateSection('uploads', { maxFileSizeMb: '20', maxSelectedPages: '50' })
      assert.deepEqual(updated.uploads, { maxFileSizeMb: 20, maxSelectedPages: 50 })
      const outOfRange = await failure(admin.settings.updateSection('uploads', { maxFileSizeMb: '99999', maxSelectedPages: '50' }))
      assert.equal(outOfRange.fields.maxFileSizeMb, 'outOfRange')
      const status = await admin.storage.getStatus()
      assert.deepEqual([status.totalBytes > 0, ['ok', 'warning', 'critical', 'full'].includes(status.level)], [true, true])
      assert.deepEqual((await admin.templates.list()).map((template) => template.id), ['tpl-invoice', 'tpl-letter'])
      assert.deepEqual(await admin.audit.listEntries(), [])
    })

    test('the limits are readable by an employee, who cannot read the settings', async () => {
      const employee = browser()
      await employee.signIn('employee')
      assert.equal((await employee.settings.getLimits()).maxSelectedPages, 100)
      assert.equal((await failure(employee.settings.getSettings())).code, 'forbidden')
    })

    test('registration, the queue, availability, retry refusal, notifications and the recycle bin work end to end', async () => {
      const employee = browser()
      await employee.signIn('employee')
      assert.deepEqual(await employee.workflow.getUploadAvailability(), { available: true, reason: null })
      const file = await makePdfFile('فاتورة.pdf', 2) // intentional change: the contract server now reads the real page count of an upload
      const registered = await employee.workflow.registerDocument({ file, fileName: 'فاتورة.pdf', pageSelection: { mode: 'selected', pages: [1, 2] } })
      assert.match(registered.documentId, /^doc-/)
      const queue = await employee.workflow.getQueue()
      assert.equal(Array.isArray(queue.jobs), true)
      const summary = await employee.documents.getSummary(registered.documentId)
      assert.equal(summary.state, 'pending')
      assert.equal(summary.selectedCount, 2)
      await control('process', { documentId: registered.documentId })
      assert.equal((await employee.documents.getSummary(registered.documentId)).state, 'readyForReview')
      assert.equal((await failure(employee.workflow.retryDocument(registered.documentId))).code, 'invalidState')
      assert.equal((await employee.notifications.list()).some((item) => item.documentId === registered.documentId && item.unread), true)
      await employee.notifications.markAllRead()
      assert.equal((await employee.notifications.list()).every((item) => item.unread === false), true)

      const tooMany = await failure(employee.workflow.registerDocument({ file, fileName: 'x.pdf', pageSelection: { pages: Array.from({ length: 101 }, (_, index) => index + 1) } }))
      assert.equal(tooMany.code, 'tooManyPages')
      await control('set-storage-full', { full: true })
      assert.equal((await failure(employee.workflow.registerDocument({ file, fileName: 'x.pdf', pageSelection: { pages: [1] } }))).code, 'storageFull')
      assert.equal((await employee.workflow.getUploadAvailability()).available, false)
      await control('set-storage-full', { full: false })

      const admin = browser()
      await admin.signIn('admin')
      assert.deepEqual(await admin.recycleBin.moveToBin('fx-other'), { cancelledProcessing: false })
      assert.deepEqual((await admin.recycleBin.listDeleted()).map((item) => item.id), ['fx-other'])
      assert.equal((await failure(employee.recycleBin.moveToBin('fx-ready'))).code, 'forbidden')
      await admin.recycleBin.restore('fx-other')
      await admin.recycleBin.moveToBin('fx-other')
      await admin.recycleBin.deletePermanently('fx-other')
      assert.deepEqual(await admin.recycleBin.listDeleted(), [])
    })

    test('edit lock, approval and export: lock → approve (only when the prerequisites are met) → versions → export of the approved pages only', async () => {
      const employee = browser()
      await employee.signIn('employee')
      const other = browser()
      await other.signIn('employee2')

      const granted = await employee.lock.acquire('fx-ready')
      assert.equal(granted.granted, true)
      assert.equal((await employee.lock.renew('fx-ready')).lock.holderId, 'usr-employee-1')
      await employee.lock.assertHeld('fx-ready')
      await control('take-lock', { documentId: 'fx-pending', userId: 'usr-employee-2' })
      const refused = await employee.lock.acquire('fx-pending')
      assert.deepEqual([refused.granted, refused.lock.holderId], [false, 'usr-employee-2'])
      assert.equal((await failure(employee.lock.renew('fx-pending'))).code, 'lockHeld')

      // Not eligible: the pages are not reviewed yet.
      const record = await employee.documents.getDocument('fx-ready')
      const notEligible = await failure(employee.approval.requestDocumentApproval('fx-ready'))
      assert.equal(notEligible.code, 'notEligible')
      assert.deepEqual(notEligible.details.reasons, ['pagesNotReviewed'])

      // Review every page (a save), then approve; the revision the approval is based on follows the session's own writes.
      const store = employee.documents.getSessionStore('fx-ready', { revision: record.revision })
      await store.savePages('fx-ready', record.snapshot.pages.map((page) => ({ ...page, review: { status: 'reviewed', confirmedAt: '2026-01-15T10:00:00.000Z' } })))
      await employee.approval.requestDocumentApproval('fx-ready')
      await store.setApprovalStatus('fx-ready')
      assert.equal((await employee.documents.getSummary('fx-ready')).state, 'approved')
      assert.equal((await failure(employee.approval.requestDocumentApproval('fx-ready'))).code, 'invalidState')

      // An employee never creates a new version; the Admin does, and the previous approved version stays.
      assert.equal((await failure(employee.approval.requestNewEditableVersion('fx-ready'))).code, 'forbidden')
      const exported = await employee.exporting.exportDocument({ documentId: 'fx-ready', format: 'json' })
      assert.equal(exported.simulated, false)
      assert.deepEqual(exported.sourcePages, [1, 2, 3])
      assert.equal(exported.fileName.endsWith('.json'), true)
      const parsed = JSON.parse(await exported.blob.text())
      assert.deepEqual(parsed.pages.map((page) => page.sourcePage), [1, 2, 3])
      const pdf = await employee.exporting.exportDocument({ documentId: 'fx-ready', format: 'pdf' })
      assert.equal(pdf.blob.size > 0, true)
      assert.equal((await failure(employee.exporting.exportDocument({ documentId: 'fx-pending', format: 'pdf' }))).code, 'invalidState') // nothing approved
      assert.equal((await failure(other.exporting.exportDocument({ documentId: 'fx-ready', format: 'pdf' }))).code, 'notFound') // not their document

      const admin = browser()
      await admin.signIn('admin')
      await admin.documents.getDocument('fx-ready')
      assert.equal(await admin.approval.requestNewEditableVersion('fx-ready'), undefined)
      assert.equal((await admin.documents.getMeta('fx-ready')).versions.length, 1)
      const original = await employee.exporting.getOriginal('fx-ready')
      assert.equal(original.fileName, 'تقرير قيد المراجعة.pdf')
      assert.equal(original.blob.size > 0, true)
    })

    test('REPROCESS and M3 — the candidate decision reaches the server: accept replaces the page and is logged; reject discards the content', async () => {
      const employee = browser()
      await employee.signIn('employee')
      const record = await employee.documents.getDocument('fx-ready')
      const session = createReviewSession({
        record,
        store: employee.documents.getSessionStore('fx-ready', { revision: record.revision }),
        processing: employee.workflow.pageProcessing,
        lockService: employee.lock,
        approvalService: employee.approval,
        role: 'employee',
        userId: 'usr-employee-1',
        autosaveOptions: { delayMs: 1_000_000, maxWaitMs: 1_000_000, retryDelaysMs: [] },
        autoProcess: false,
      })
      session.open()
      try {
        await new Promise((resolve) => setTimeout(resolve, 100))
        const run = session.processPage(2)
        // The server's queue finishes the job (the AI), the adapter polls the job list and reads the candidate.
        for (let attempt = 0; attempt < 50; attempt += 1) {
          const jobs = await employee.client.get('/documents/fx-ready/jobs')
          if (jobs.length > 0) {
            await control('complete-job', { jobId: jobs[0].id })
            break
          }
          await new Promise((resolve) => setTimeout(resolve, 20))
        }
        assert.equal((await run).ok, true)
        const candidate = session.getView().candidates[2]
        assert.ok(candidate, 'the result arrives as a candidate, not as a replacement')
        const before = JSON.stringify(session.getView().editor.document.pages[1].elements)

        assert.equal(session.acceptCandidate(2).ok, true)
        assert.notEqual(JSON.stringify(session.getView().editor.document.pages[1].elements), before)
        const accepted = await session.flushSave()
        assert.equal(accepted.status, 'saved', JSON.stringify(session.getView().save))
        const afterAccept = await employee.documents.getDocument('fx-ready')
        assert.deepEqual(afterAccept.candidates, {}, 'the server still holds a decided candidate')
        assert.equal((await employee.documents.getMeta('fx-ready')).acceptedResultCounts[2], 1)

        // Reject on page 3.
        const second = session.processPage(3)
        for (let attempt = 0; attempt < 50; attempt += 1) {
          const jobs = await employee.client.get('/documents/fx-ready/jobs')
          if (jobs.length > 0) {
            await control('complete-job', { jobId: jobs[0].id })
            break
          }
          await new Promise((resolve) => setTimeout(resolve, 20))
        }
        const secondOutcome = await second
        assert.equal(secondOutcome.ok, true, JSON.stringify({ code: secondOutcome.error?.code, details: secondOutcome.error?.details, message: secondOutcome.error?.message }))
        assert.equal(session.discardCandidate(3).ok, true)
        await session.flushSave()
        await new Promise((resolve) => setTimeout(resolve, 50))
        assert.deepEqual((await employee.documents.getDocument('fx-ready')).candidates, {})
        const statuses = (await employee.documents.getMeta('fx-ready')).attempts.filter((attempt) => attempt.trigger === 'reprocess').map((attempt) => attempt.status)
        assert.deepEqual(statuses, ['accepted', 'rejected'])
      } finally {
        await session.close()
      }
    })
  })

  // ---------------------------------------------------------------- server-side archive filtering
  describe('archive: server-side search, filters, sorting and paging (the same query the page sends)', () => {
    const archiveQuery = (extra = {}) => ({ view: 'archive', query: '', type: 'all', state: 'all', from: '', to: '', sort: 'uploadedAt_desc', page: 1, pageSize: 25, ...extra })

    test('the archive is every state except Pending, scoped by ownership (an employee never sees another employee\'s documents)', async () => {
      const employee = browser()
      await employee.signIn('employee')
      const page = await employee.documents.listPage(archiveQuery())
      assert.deepEqual(page.items.map((item) => item.id), ['fx-ready', 'fx-approved']) // newest upload first; fx-pending and fx-other are not here
      assert.equal(page.total, 2)
      const admin = browser()
      await admin.signIn('admin')
      assert.deepEqual((await admin.documents.listPage(archiveQuery())).items.map((item) => item.id), ['fx-other', 'fx-ready', 'fx-approved'])
    })

    test('search by name, class, state and UPLOAD date range; the combination narrows; an unclassified filter finds documents without a class', async () => {
      const admin = browser()
      await admin.signIn('admin')
      const ids = async (extra) => (await admin.documents.listPage(archiveQuery(extra))).items.map((item) => item.id)
      assert.deepEqual(await ids({ query: 'عقد' }), ['fx-approved'])
      assert.deepEqual(await ids({ query: '  عقد  ' }), ['fx-approved']) // trimmed
      assert.deepEqual(await ids({ type: 'invoice' }), ['fx-ready'])
      assert.deepEqual(await ids({ type: 'unclassified' }), ['fx-other'])
      assert.deepEqual(await ids({ state: 'approved' }), ['fx-approved'])
      assert.deepEqual(await ids({ from: '2026-01-10', to: '2026-01-12' }), ['fx-other', 'fx-ready'])
      assert.deepEqual(await ids({ from: '2026-01-11' }), ['fx-other'])
      assert.deepEqual(await ids({ query: 'عقد', type: 'invoice' }), [])
    })

    test('sorting: newest first (default), oldest first, by name', async () => {
      const admin = browser()
      await admin.signIn('admin')
      const sorted = async (sort) => (await admin.documents.listPage(archiveQuery({ sort }))).items.map((item) => item.id)
      assert.deepEqual(await sorted('uploadedAt_desc'), ['fx-other', 'fx-ready', 'fx-approved'])
      assert.deepEqual(await sorted('uploadedAt_asc'), ['fx-approved', 'fx-ready', 'fx-other'])
      const byName = await admin.documents.listPage(archiveQuery({ sort: 'name_asc' }))
      assert.deepEqual(byName.items.map((item) => item.name), [...byName.items.map((item) => item.name)].sort((a, b) => a.localeCompare(b)))
    })

    test('paging: pages are consecutive and disjoint, the total is the number of matches, a page past the end is empty', async () => {
      const admin = browser()
      await admin.signIn('admin')
      const first = await admin.documents.listPage(archiveQuery({ pageSize: 2 }))
      const second = await admin.documents.listPage(archiveQuery({ pageSize: 2, page: 2 }))
      const beyond = await admin.documents.listPage(archiveQuery({ pageSize: 2, page: 3 }))
      assert.deepEqual([first.items.length, second.items.length, beyond.items.length, first.total, second.total, beyond.total], [2, 1, 0, 3, 3, 3])
      assert.deepEqual([...first.items, ...second.items].map((item) => item.id), ['fx-other', 'fx-ready', 'fx-approved'])
      assert.deepEqual([first.page, second.page, first.pageSize], [1, 2, 2])
    })

    test('an empty result is a normal answer; the filter reset returns the full first page; a bad parameter is refused by the server', async () => {
      const admin = browser()
      await admin.signIn('admin')
      const none = await admin.documents.listPage(archiveQuery({ query: 'لا يوجد مستند بهذا الاسم' }))
      assert.deepEqual([none.items, none.total], [[], 0])
      const reset = await admin.documents.listPage(archiveQuery({ query: '', type: 'all', state: 'all', from: '', to: '' }))
      assert.equal(reset.total, 3)
      const bad = await failure(admin.documents.listPage(archiveQuery({ view: 'bogus' })))
      assert.equal(bad.code, 'invalidInput')
    })

    test('a failing page is reported as an error (never an empty archive), and soft-deleted documents never appear (decision 43)', async () => {
      const admin = browser()
      await admin.signIn('admin')
      await admin.recycleBin.moveToBin('fx-ready')
      assert.deepEqual((await admin.documents.listPage(archiveQuery())).items.map((item) => item.id), ['fx-other', 'fx-approved'])
      await control('fail-next', { status: 500, code: 'unknown', times: 1 })
      const error = await failure(admin.documents.listPage(archiveQuery()))
      assert.equal(error.code, 'unknown')
      assert.equal((await admin.documents.listPage(archiveQuery())).total, 2) // the next call is fine
    })
  })
})
