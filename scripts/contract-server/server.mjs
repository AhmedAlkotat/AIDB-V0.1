// AIDP contract server — a DEVELOPMENT AND TESTING tool. It is NOT the backend and NOT part of the application.
//
// It speaks the PROPOSED contract of docs/api/openapi.draft.yaml with deterministic fixtures (fixtures.mjs), so the
// frontend's HTTP adapters (asynchronous document service, API client, error mapping, token handling) can be exercised
// before the real FastAPI backend exists. Passing against it proves only that the frontend matches the DRAFT; it says
// nothing about the real backend, whose contract is not agreed (docs/api/questions.md).
//
//   node scripts/contract-server/server.mjs [--port 5301] [--auto-process [--auto-process-delay-ms 4000] [--auto-process-page-ms 3000]]
//   point the frontend at it:  VITE_API_MODE=http VITE_API_BASE_URL=http://127.0.0.1:5301/api/v1
//
// Listens on 127.0.0.1 only. State is in memory (a restart loses every document, device and session) and starts identical every time.
// Operations the server does not implement answer 501 with the standard error envelope (they are listed in ROUTES with
// `implemented: false`, so the table always covers the whole contract).
//
// What it checks on an upload (the real Backend must do the same, and more): the type, the size, the selected pages, the free space and,
// for a PDF, that it is a readable, unencrypted PDF whose REAL page count covers every selected page (the page count is read from the
// file, never trusted from the client).
//
// Cookies: `Secure` is added to the authentication and device cookies when the request reached this server through a TRUSTED PROXY that
// says it spoke HTTPS (X-Forwarded-Proto: https from a peer in `trustedProxies`, by default the loopback addresses this server is bound
// to, i.e. the local reverse proxy). Anybody else's header is ignored. Plain local HTTP keeps working (no Secure there).
//
// Simulation controls (NOT part of the contract) live under /__contract/ : reset, expire-access-tokens, revoke-refresh,
// fail-next, advance-clock, bump-revision, process, set-storage-full, take-lock, clear-lock, delay-next, reset-counters, capture-assist (Batch 1: scripted policy / page-check outcomes).
//
// `--auto-process` (off by default) is a SIMULATED processing worker for manual and browser testing: one worker, FIFO by `queuedAt`, each
// document waits `delay` in Pending, then every selected page takes `page` ms and receives the FIXTURE extraction (deterministic sample text,
// NOT the output of an AI model), after which the document is Ready for Review and the owner is notified. Responses then carry
// `X-AIDP-Simulation` and the document summary `processingSimulated: true`. The real queue, workers, persistence and AI are Backend/AI work.

import { createHash, randomBytes } from 'node:crypto'
import http from 'node:http'
import { pathToFileURL } from 'node:url'
import { PDFDocument } from 'pdf-lib'
import { DEVICE_STATUS, generateEnrollmentCode, isSubmissionId, normalizeEnrollmentCode, submissionFingerprint, validateDeviceLabel, ENROLLMENT_CODE_TTL_MINUTES } from '../../src/domain/captureDevice/captureDevice.js'
import { isAssessmentSummary, POLICY_STATUS } from '../../src/domain/captureAssist/captureAssist.js'
import { createScenarioQueues, simulatePolicy, simulateQuality, simulateValidation, SIMULATED_FAILURE } from '../../src/domain/captureAssist/simulation.js'
import { createDocument } from '../../src/domain/document/document.js'
import { getDocumentState } from '../../src/domain/document/lifecycle.js'
import { buildExportDataset, buildExportFileName, buildJsonExport, buildSqlExport, EXPORT_FORMAT_INFO } from '../../src/domain/document/exportScope.js'
import { createSequentialIdGenerator } from '../../src/domain/document/ids.js'
import { serializeDocument } from '../../src/domain/document/serialization.js'
import { appendApprovedVersion, getVersion, latestVersion, summarizeVersions } from '../../src/domain/document/versions.js'
import { ACCOUNTS, buildSnapshot, DEFAULT_SETTINGS, FIXTURE_PDF, fixtureElements, seedDocuments, TEMPLATES } from './fixtures.mjs'

export const API_PREFIX = '/api/v1'

// Batch 2: the operations a GUEST session may call, and nothing else (default deny: a route that is not listed is refused for a guest, whatever
// its role says). Everything institutional (templates, employees, devices, settings, audit, backups, recycle bin, storage, versions creation)
// is absent on purpose. The documents behind the listed operations are further limited to the guest's OWN session by ownership.
export const GUEST_OPERATIONS = Object.freeze(new Set([
  'getSession', 'getLimits', 'listNotifications', 'markNotificationRead', 'markAllNotificationsRead',
  'registerDocument', 'listDocuments', 'getDocument', 'getDocumentStatus', 'getDocumentMeta', 'getDocumentOriginal', 'setLastVisitedPage', 'saveDocumentPages',
  'getUploadAvailability', 'getQueue', 'retryDocument', 'reprocessPage', 'listPageJobs', 'acceptCandidate', 'rejectCandidate',
  'getLock', 'acquireLock', 'renewLock', 'releaseLock', 'approveDocument', 'listVersions', 'getVersion', 'exportDocument',
]))
const ACCESS_TOKEN_SECONDS = 900
const MB = 1024 * 1024
const ALLOWED_MIME = ['application/pdf', 'image/jpeg', 'image/png']
// The local reverse proxy connects from the loopback address (this server only listens there).
export const LOOPBACK_PEERS = Object.freeze(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
// Defaults of the opt-in simulated worker (milliseconds).
export const AUTO_PROCESS_DEFAULTS = Object.freeze({ pollMs: 500, startDelayMs: 4000, perPageMs: 3000 })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// The page count of a PDF READ FROM THE FILE, or null when it is not a readable, unencrypted PDF.
export async function readPdfPageCount(bytes) {
  const header = Buffer.from(bytes.subarray(0, 5)).toString('latin1')
  if (header !== '%PDF-') return null
  try {
    const document = await PDFDocument.load(bytes, { updateMetadata: false })
    const count = document.getPageCount()
    return count >= 1 ? count : null
  } catch {
    return null // malformed, truncated or encrypted
  }
}

class HttpError extends Error {
  constructor(status, code, message = code, { fields, details } = {}) {
    super(message)
    this.status = status
    this.code = code
    this.fields = fields
    this.details = details
  }
}
const fail = (status, code, message, extra) => {
  throw new HttpError(status, code, message, extra)
}

// ---- the route table: EVERY operation of the draft contract appears here --------------------------------------------
// [operationId, method, path template, implemented, role: 'public' | 'user' | 'admin']
export const ROUTES = [
  ['login', 'POST', '/auth/login', true, 'public'],
  ['refreshSession', 'POST', '/auth/refresh', true, 'public'],
  // Batch 2 (guest demonstration mode), PROPOSED: a temporary, isolated session without credentials. Both are public (nobody is signed in yet).
  ['getGuestAvailability', 'GET', '/auth/guest/availability', true, 'public'],
  ['startGuestSession', 'POST', '/auth/guest', true, 'public'],
  ['logout', 'POST', '/auth/logout', true, 'public'], // the refresh cookie is enough: an expired access token must not block signing out (M4)
  ['getSession', 'GET', '/auth/session', true, 'user'],
  ['listEmployees', 'GET', '/employees', true, 'admin'],
  ['createEmployee', 'POST', '/employees', true, 'admin'],
  ['updateEmployee', 'PATCH', '/employees/{employeeId}', true, 'admin'],
  ['setEmployeePassword', 'PUT', '/employees/{employeeId}/password', true, 'admin'],
  ['deactivateEmployee', 'POST', '/employees/{employeeId}/deactivate', true, 'admin'],
  ['reactivateEmployee', 'POST', '/employees/{employeeId}/reactivate', true, 'admin'],
  ['getSettings', 'GET', '/settings', true, 'admin'],
  ['getLimits', 'GET', '/settings/limits', true, 'user'],
  ['previewSettingsImpact', 'POST', '/settings/{section}/preview', true, 'admin'],
  ['updateSettingsSection', 'PUT', '/settings/{section}', true, 'admin'],
  ['getStorageStatus', 'GET', '/storage/status', true, 'admin'],
  ['listNotifications', 'GET', '/notifications', true, 'user'],
  ['markNotificationRead', 'POST', '/notifications/{notificationId}/read', true, 'user'],
  ['markAllNotificationsRead', 'POST', '/notifications/read-all', true, 'user'],
  ['listDeletedDocuments', 'GET', '/recycle-bin', true, 'admin'],
  ['moveDocumentToBin', 'POST', '/documents/{documentId}/trash', true, 'admin'],
  ['restoreDocument', 'POST', '/recycle-bin/{documentId}/restore', true, 'admin'],
  ['purgeDocument', 'DELETE', '/recycle-bin/{documentId}', true, 'admin'],
  ['listBackups', 'GET', '/backups', false, 'admin'],
  ['createBackup', 'POST', '/backups', false, 'admin'],
  ['setBackupProtected', 'PUT', '/backups/{backupId}/protection', false, 'admin'],
  ['verifyBackup', 'POST', '/backups/{backupId}/verify', false, 'admin'],
  ['restoreBackup', 'POST', '/backups/{backupId}/restore', false, 'admin'],
  ['listAuditEntries', 'GET', '/audit-log', true, 'admin'],
  ['listTemplates', 'GET', '/templates', true, 'user'],
  ['registerDocument', 'POST', '/documents', true, 'user'],
  ['listDocuments', 'GET', '/documents', true, 'user'],
  ['getDocument', 'GET', '/documents/{documentId}', true, 'user'],
  ['getDocumentStatus', 'GET', '/documents/{documentId}/status', true, 'user'],
  ['getDocumentMeta', 'GET', '/documents/{documentId}/meta', true, 'user'],
  ['getDocumentOriginal', 'GET', '/documents/{documentId}/original', true, 'user'],
  ['setLastVisitedPage', 'PUT', '/documents/{documentId}/last-visited-page', true, 'user'],
  ['saveDocumentPages', 'PATCH', '/documents/{documentId}/pages', true, 'user'],
  ['getUploadAvailability', 'GET', '/uploads/availability', true, 'user'],
  ['getQueue', 'GET', '/queue', true, 'user'],
  ['retryDocument', 'POST', '/documents/{documentId}/retry', true, 'user'],
  ['reprocessPage', 'POST', '/documents/{documentId}/pages/{pageNumber}/reprocess', true, 'user'],
  ['listPageJobs', 'GET', '/documents/{documentId}/jobs', true, 'user'],
  ['acceptCandidate', 'POST', '/documents/{documentId}/pages/{pageNumber}/candidate/accept', true, 'user'],
  ['rejectCandidate', 'POST', '/documents/{documentId}/pages/{pageNumber}/candidate/reject', true, 'user'],
  ['getLock', 'GET', '/documents/{documentId}/lock', true, 'user'],
  ['acquireLock', 'POST', '/documents/{documentId}/lock', true, 'user'],
  ['renewLock', 'PUT', '/documents/{documentId}/lock', true, 'user'],
  ['releaseLock', 'DELETE', '/documents/{documentId}/lock', true, 'user'],
  ['approveDocument', 'POST', '/documents/{documentId}/approval', true, 'user'],
  ['listVersions', 'GET', '/documents/{documentId}/versions', true, 'user'],
  ['createNewVersion', 'POST', '/documents/{documentId}/versions', true, 'admin'],
  ['getVersion', 'GET', '/documents/{documentId}/versions/{versionNumber}', true, 'user'],
  ['exportDocument', 'POST', '/documents/{documentId}/exports', true, 'user'],
  // Decision 53 (institutional capture stations), PROPOSED. 'station' routes check the device cookie and the CAPTURE session
  // themselves: an ordinary (desktop) access token is never accepted there, and a capture token is never accepted anywhere else.
  ['listCaptureDevices', 'GET', '/capture-devices', true, 'admin'],
  ['createCaptureDeviceEnrollment', 'POST', '/capture-devices', true, 'admin'],
  ['revokeCaptureDevice', 'POST', '/capture-devices/{deviceId}/revoke', true, 'admin'],
  ['replaceCaptureDevice', 'POST', '/capture-devices/{deviceId}/replace', true, 'admin'],
  ['enrollCaptureDevice', 'POST', '/capture-station/enroll', true, 'station'],
  ['getCaptureDevice', 'GET', '/capture-station/device', true, 'station'],
  ['captureLogin', 'POST', '/capture-station/login', true, 'station'],
  ['refreshCaptureSession', 'POST', '/capture-station/refresh', true, 'station'],
  ['captureLogout', 'POST', '/capture-station/logout', true, 'station'],
  ['getCaptureConfig', 'GET', '/capture-station/config', true, 'station'],
  ['submitCaptureDocument', 'POST', '/capture-station/documents', true, 'station'],
  // Batch 1 (capture policy and page checks), PROPOSED and SIMULATED here: scripted outcomes, never a real classification.
  ['getCapturePolicy', 'GET', '/capture-station/policy', true, 'station'],
  ['validateCapturePage', 'POST', '/capture-station/pages/validate', true, 'station'],
  ['assessCapturePageQuality', 'POST', '/capture-station/pages/assess-quality', true, 'station'],
].map(([operationId, method, template, implemented, role]) => ({
  operationId,
  method,
  template,
  implemented,
  role,
  names: [...template.matchAll(/\{(\w+)\}/g)].map((match) => match[1]),
  pattern: new RegExp(`^${template.replace(/\{\w+\}/g, '([^/]+)')}$`),
}))

// ---- multipart bodies (registerDocument) ------------------------------------------------------------------------------
export function parseMultipart(buffer, contentType) {
  const boundary = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType ?? '')
  if (!boundary) return null
  const delimiter = Buffer.from(`--${boundary[1] ?? boundary[2]}`)
  const fields = {}
  const files = {}
  let position = buffer.indexOf(delimiter)
  while (position !== -1) {
    const start = position + delimiter.length
    if (buffer.subarray(start, start + 2).toString() === '--') break
    const next = buffer.indexOf(delimiter, start)
    if (next === -1) break
    const part = buffer.subarray(start + 2, next - 2) // drop the CRLF after the delimiter and before the next
    const split = part.indexOf('\r\n\r\n')
    if (split !== -1) {
      const head = part.subarray(0, split).toString('utf8')
      const body = part.subarray(split + 4)
      const name = /name="([^"]*)"/i.exec(head)?.[1]
      const fileName = /filename="([^"]*)"/i.exec(head)?.[1]
      const type = /content-type:\s*([^\r\n]+)/i.exec(head)?.[1]?.trim()
      if (name !== undefined) {
        if (fileName !== undefined) files[name] = { fileName, contentType: type ?? 'application/octet-stream', bytes: Buffer.from(body) }
        else fields[name] = body.toString('utf8')
      }
    }
    position = next
  }
  return { fields, files }
}

const rfc5987 = (name) => `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(name)}`

// ---- the server -------------------------------------------------------------------------------------------------------
// Options: `leaseMs` (edit-lock lease); `autoProcess` (null = off, the default; `true` or { pollMs, startDelayMs, perPageMs } turns the SIMULATED
// worker on); `trustedProxies` (the peer addresses whose X-Forwarded-Proto is believed; default: loopback).
export function createContractServer({ leaseMs = 60_000, autoProcess: autoProcessOption = null, trustedProxies = LOOPBACK_PEERS } = {}) {
  let state
  let clockOffsetMs = 0
  const now = () => new Date(Date.now() + clockOffsetMs)
  const iso = () => now().toISOString()
  const autoProcess = autoProcessOption ? { ...AUTO_PROCESS_DEFAULTS, ...(autoProcessOption === true ? {} : autoProcessOption) } : null
  // The simulated worker (see the header). `workerGeneration` makes a reset or a close discard any work still in flight.
  let workerTimer = null
  let workerBusy = false
  let workerGeneration = 0

  function stopWorker() {
    clearInterval(workerTimer)
    workerTimer = null
    workerBusy = false
    workerGeneration += 1
  }

  function reset() {
    stopWorker()
    clockOffsetMs = 0
    state = {
      seq: 0,
      accounts: ACCOUNTS.map((account) => ({ ...account })),
      accessTokens: new Map(), // token -> { userId, expiresAt }
      refreshTokens: new Map(), // token -> userId
      documents: new Map(),
      locks: new Map(),
      jobs: [],
      settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
      notifications: [],
      readBy: new Map(), // notificationId -> Set(userId)
      storageFull: false,
      failNext: null,
      delayNext: null,
      operationCounts: {},
      // Decision 53. Codes are kept only as SHA-256 hashes (what the real Backend should do too); the device credential and the
      // capture refresh token travel only as HttpOnly cookies; the capture access tokens live in their OWN map, so actorOf()
      // (every desktop operation) can never accept one.
      devices: [],
      enrollmentCodes: new Map(), // sha256(code) -> deviceId
      deviceCredentials: new Map(), // credential -> deviceId
      captureTokens: new Map(), // token -> { userId, deviceId, expiresAt }
      captureRefresh: new Map(), // token -> { userId, deviceId }
      submissions: new Map(), // `${userId}:${key}` -> { fingerprint, answer }
      assist: createScenarioQueues(), // Batch 1: the scripted policy / validation / quality outcomes (the /__contract/capture-assist control)
      policyRefusals: new Map(), // `${deviceId}:${employeeId}` -> the last refusal reason already audited by the policy poll
      deviceEvents: [], // enrollment / revocation / sign-in records (the audit log of the real Backend; not served here)
      // Batch 2: guest sessions are NOT accounts (never in `accounts`, never listed as employees). id -> { id, createdAt, expiresAt }.
      guestSessions: new Map(),
      guestEvents: [], // content-free audit of guest sessions: started / ended (reason, number of documents deleted)
    }
    for (const seed of seedDocuments()) addSeedDocument(seed)
    if (autoProcess) {
      workerTimer = setInterval(() => void workerTick(), autoProcess.pollMs)
      workerTimer.unref?.()
    }
  }

  const nextId = (prefix) => `${prefix}-${++state.seq}`

  function addSeedDocument(seed) {
    const snapshot = buildSnapshot({ id: seed.id, name: seed.name, totalPages: seed.totalPages, selectedPages: seed.selectedPages, ...seed.snapshotOptions })
    const record = {
      id: seed.id, name: seed.name, ownerId: seed.ownerId, createdAt: seed.createdAt, updatedAt: seed.createdAt, revision: 1, approvalStatus: 'none',
      lastVisitedPage: null, workflow: seed.workflow, documentType: seed.documentType, template: null, snapshot, versions: [], attempts: [], candidates: {},
      file: { bytes: FIXTURE_PDF, mimeType: 'application/pdf' }, deletedAt: null, deletedBy: null,
    }
    if (seed.approved) {
      record.versions = appendApprovedVersion([], { snapshot, approvedAt: '2026-01-06T08:00:00.000Z', approvedBy: 'usr-admin', approvedByName: 'المدير (عقد)' })
      record.approvalStatus = 'approved'
    }
    if (seed.workflow.phase !== 'pending') record.attempts = [{ id: `att-${seed.id}-1`, scope: 'document', pageNumber: null, attempt: 1, trigger: 'upload', status: 'succeeded', startedAt: seed.workflow.startedAt, finishedAt: seed.workflow.finishedAt, errorCode: null, actorId: null }]
    state.documents.set(record.id, record)
  }

  // ---- views of a record ----
  const stateOf = (record) => getDocumentState({ approvalStatus: record.approvalStatus, workflow: record.workflow, pages: record.snapshot.pages })
  function queuePosition(record) {
    if (record.workflow.phase !== 'pending') return null
    const waiting = [...state.documents.values()].filter((doc) => !doc.deletedAt && doc.workflow.phase === 'pending').sort((a, b) => a.workflow.queuedAt.localeCompare(b.workflow.queuedAt))
    return waiting.findIndex((doc) => doc.id === record.id) + 1
  }
  function summaryOf(record) {
    const pages = record.snapshot.pages
    const approved = latestVersion(record.versions)
    return {
      id: record.id, name: record.name, ownerId: record.ownerId, state: stateOf(record), workflowPhase: record.workflow.phase, failureCode: record.workflow.errorCode,
      queuedAt: record.workflow.queuedAt, startedAt: record.workflow.startedAt, finishedAt: record.workflow.finishedAt, queuePosition: queuePosition(record),
      documentType: record.documentType, template: record.template, fileKind: record.file.mimeType === 'application/pdf' ? 'pdf' : 'image',
      approvalStatus: record.approvalStatus, versionCount: record.versions.length, latestVersion: approved?.number ?? null, approvedAt: approved?.approvedAt ?? null, approvedByName: approved?.approvedByName ?? null,
      createdAt: record.createdAt, updatedAt: record.updatedAt, revision: record.revision, totalPages: record.snapshot.file.totalPages, selectedCount: pages.length,
      processingCount: pages.filter((page) => page.processing.status === 'processing').length, processedCount: pages.filter((page) => page.processing.status === 'succeeded').length,
      failedPageCount: pages.filter((page) => page.processing.status === 'failed').length, reviewedCount: pages.filter((page) => page.review.status === 'reviewed').length,
      lastVisitedPage: record.lastVisitedPage, firstSelectedPage: record.snapshot.selectedPages[0] ?? null,
      // Only present after the opt-in SIMULATED worker processed the document: its content is fixture sample text, not an AI result.
      ...(record.simulatedProcessing ? { processingSimulated: true } : {}),
    }
  }
  const touch = (record) => {
    record.revision += 1
    record.updatedAt = iso()
  }

  // ---- authentication ----
  function issueSession(account) {
    const accessToken = `at-${account.id}-${++state.seq}`
    // A guest's token never outlives the guest session.
    const expiresAt = Math.min(now().getTime() + ACCESS_TOKEN_SECONDS * 1000, account.session ? Date.parse(account.session.expiresAt) : Infinity)
    state.accessTokens.set(accessToken, { userId: account.id, expiresAt })
    return { accessToken, expiresIn: Math.max(0, Math.floor((expiresAt - now().getTime()) / 1000)), user: publicUser(account) }
  }
  const publicUser = (account) =>
    account.role === 'guest'
      ? { id: account.id, displayName: account.displayName, role: account.role, session: { expiresAt: account.session.expiresAt } }
      : { id: account.id, displayName: account.displayName, role: account.role }

  // ---- Batch 2: guest demonstration sessions (PROPOSED, docs/guest-demonstration-mode.md) ----
  const guestActorOf = (session) => ({ id: `guest-${session.id}`, displayName: 'ضيف تجريبي', role: 'guest', status: 'active', session })
  // The account OR guest session behind a user id. A guest identity resolves only while its session is alive.
  function principalOf(userId) {
    if (typeof userId === 'string' && userId.startsWith('guest-')) {
      const session = state.guestSessions.get(userId.slice('guest-'.length))
      return session ? guestActorOf(session) : undefined
    }
    return state.accounts.find((candidate) => candidate.id === userId)
  }
  // Ends a guest session AND deletes everything it owned, whatever the reason: documents (originals, results, versions), their locks and
  // jobs, notifications, and every token. Work still being processed stops safely: the simulated worker re-checks that the record is still
  // stored after every page and drops it otherwise. Only a content-free, counted event remains.
  function cleanupGuest(session, reason) {
    const ownerId = guestActorOf(session).id
    const doomed = [...state.documents.values()].filter((record) => record.ownerId === ownerId).map((record) => record.id)
    for (const id of doomed) {
      state.documents.delete(id)
      state.locks.delete(id)
    }
    state.jobs = state.jobs.filter((job) => !doomed.includes(job.documentId))
    state.notifications = state.notifications.filter((item) => item.ownerId !== ownerId)
    for (const [token, entry] of state.accessTokens) if (entry.userId === ownerId) state.accessTokens.delete(token)
    for (const [token, userId] of state.refreshTokens) if (userId === ownerId) state.refreshTokens.delete(token)
    state.guestSessions.delete(session.id)
    state.guestEvents.push({ at: iso(), action: 'guestSessionEnded', reason, removedDocuments: doomed.length })
  }
  // Expired sessions, and every session when the Admin switched guest mode off, end here (run before every API request).
  function sweepGuests() {
    for (const session of [...state.guestSessions.values()]) {
      if (Date.parse(session.expiresAt) <= now().getTime()) cleanupGuest(session, 'expired')
      else if (!state.settings.guest?.enabled) cleanupGuest(session, 'disabledByAdmin')
    }
  }
  function actorOf(request) {
    const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1]
    const entry = token ? state.accessTokens.get(token) : null
    if (!entry || entry.expiresAt <= now().getTime()) fail(401, 'unauthenticated', 'No valid access token.')
    const account = principalOf(entry.userId)
    if (!account || account.status !== 'active') fail(401, 'sessionExpired', 'The account is no longer active.')
    return account
  }
  const cookieOf = (request, name) => new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(request.headers.cookie ?? '')?.[1] ?? null
  // `Secure` is added only when a TRUSTED PROXY (a peer in `trustedProxies`) says the browser spoke HTTPS. A header from any other peer is
  // ignored, and a spoofed 'https' could only ever make a cookie stricter. Plain local HTTP (no proxy) gets no Secure, so development keeps working.
  const viaTrustedHttps = (request) => trustedProxies.includes(request.socket?.remoteAddress ?? '') && request.headers['x-forwarded-proto'] === 'https'
  const withSecure = (request, cookie) => (viaTrustedHttps(request) ? `${cookie}; Secure` : cookie)

  // ---- Decision 53: devices and restricted capture sessions ----
  // The cookies of a real deployment carry `Secure` as well; this HTTP-only test tool cannot set it (browsers drop Secure cookies
  // on plain http except on localhost).
  const STATION_PATH = `${API_PREFIX}/capture-station`
  const DEVICE_COOKIE_SECONDS = 180 * 24 * 60 * 60
  const hashCode = (code) => createHash('sha256').update(code).digest('hex')
  const newSecret = (prefix) => `${prefix}-${randomBytes(24).toString('hex')}`
  // Every event names the authenticated employee (actorId) AND the institutional device (deviceId) when there is one.
  const recordDeviceEvent = (action, { actorId = null, deviceId = null, subject = '', outcome = 'success', ...extra } = {}) => state.deviceEvents.push({ at: iso(), action, actorId, deviceId, subject, outcome, ...extra })
  // Approved (after Batch 1): a capture-policy refusal is audited with the employee, the device, the time and the REASON; never image
  // bytes, extracted text, a credential or a token. `authentication` > `capturePolicyRefused`; the real Backend applies the audit switches and retention.
  const recordPolicyRefusal = (account, device, reason, operation) => recordDeviceEvent('capturePolicyRefused', { actorId: account.id, deviceId: device.id, subject: device.label, outcome: 'failure', reason, operation })

  function refreshDeviceExpiry() {
    for (const device of state.devices) {
      if (device.status === DEVICE_STATUS.pending && new Date(device.enrollmentExpiresAt).getTime() <= now().getTime()) {
        device.status = DEVICE_STATUS.enrollmentExpired
        for (const [hash, id] of state.enrollmentCodes) if (id === device.id) state.enrollmentCodes.delete(hash)
      }
    }
  }
  const deviceById = (id) => {
    refreshDeviceExpiry()
    return state.devices.find((device) => device.id === id) ?? fail(404, 'notFound', 'No such device.')
  }
  const adminDeviceOf = (device) => ({
    id: device.id, label: device.label, assignedEmployeeId: device.assignedEmployeeId, assignedEmployeeName: device.assignedEmployeeId ? (state.accounts.find((account) => account.id === device.assignedEmployeeId)?.displayName ?? null) : null,
    status: device.status, createdAt: device.createdAt, enrollmentExpiresAt: [DEVICE_STATUS.pending, DEVICE_STATUS.enrollmentExpired].includes(device.status) ? device.enrollmentExpiresAt : null,
    enrolledAt: device.enrolledAt, revokedAt: device.revokedAt, lastUsedAt: device.lastUsedAt, replacesDeviceId: device.replacesDeviceId,
  })
  const stationDeviceOf = (device) => ({ id: device.id, label: device.label, status: device.status === DEVICE_STATUS.active ? 'active' : 'revoked' })

  // Devices are authorized for the INSTITUTION (Decision 53 as amended). The optional assignment is metadata only: when given it must
  // name an active employee, and it never restricts who signs in.
  function optionalAssignment(assignedEmployeeId) {
    if (assignedEmployeeId === undefined || assignedEmployeeId === null || assignedEmployeeId === '') return null
    const account = state.accounts.find((candidate) => candidate.id === assignedEmployeeId && candidate.role === 'employee') ?? fail(400, 'invalidInput', 'No such employee.', { fields: { assignedEmployeeId: 'notFound' } })
    if (account.status !== 'active') fail(400, 'invalidInput', 'The employee account is deactivated.', { fields: { assignedEmployeeId: 'inactive' } })
    return account.id
  }
  function checkedLabel(label) {
    const result = validateDeviceLabel(label)
    return result.ok ? result.value : fail(400, 'invalidInput', 'Invalid device label.', { fields: { label: result.error } })
  }
  function issueEnrollment({ assignedEmployeeId = null, label, replacesDeviceId = null }) {
    const device = { id: nextId('dev'), label, assignedEmployeeId, status: DEVICE_STATUS.pending, createdAt: iso(), enrollmentExpiresAt: new Date(now().getTime() + ENROLLMENT_CODE_TTL_MINUTES * 60_000).toISOString(), enrolledAt: null, revokedAt: null, lastUsedAt: null, replacesDeviceId }
    const code = generateEnrollmentCode()
    state.devices.push(device)
    state.enrollmentCodes.set(hashCode(code), device.id)
    return { device: adminDeviceOf(device), enrollment: { code, expiresAt: device.enrollmentExpiresAt } }
  }
  // Revocation ends EVERYTHING the device holds at once: unused codes, capture access tokens and capture refresh tokens.
  function revokeDeviceRecord(device) {
    for (const [hash, id] of state.enrollmentCodes) if (id === device.id) state.enrollmentCodes.delete(hash)
    for (const [token, entry] of state.captureTokens) if (entry.deviceId === device.id) state.captureTokens.delete(token)
    for (const [token, entry] of state.captureRefresh) if (entry.deviceId === device.id) state.captureRefresh.delete(token)
    device.status = DEVICE_STATUS.revoked
    device.revokedAt ??= iso()
  }
  // Requirement 1 of every capture operation: the device cookie names an ACTIVE device.
  function requireActiveDevice(request) {
    refreshDeviceExpiry()
    const id = state.deviceCredentials.get(cookieOf(request, 'aidp_device') ?? '')
    const device = id ? state.devices.find((candidate) => candidate.id === id) : null
    if (!device) fail(401, 'deviceNotEnrolled', 'This device is not enrolled.')
    if (device.status !== DEVICE_STATUS.active) fail(403, 'deviceRevoked', 'This device is no longer authorized.')
    return device
  }
  // Requirement 2: a CAPTURE access token, issued for THIS device, for an ACTIVE employee (any employee: no device assignment check).
  function captureActorOf(request, device) {
    const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1]
    const entry = token ? state.captureTokens.get(token) : null
    if (!entry || entry.expiresAt <= now().getTime() || entry.deviceId !== device.id) fail(401, 'unauthenticated', 'No valid capture session.')
    const account = state.accounts.find((candidate) => candidate.id === entry.userId)
    if (!account || account.status !== 'active') fail(401, 'sessionExpired', 'The account is no longer active.')
    return account
  }
  function issueCaptureSession(account, device, request, response) {
    const accessToken = `cap-${account.id}-${++state.seq}`
    const refresh = newSecret('crt')
    state.captureTokens.set(accessToken, { userId: account.id, deviceId: device.id, expiresAt: now().getTime() + ACCESS_TOKEN_SECONDS * 1000 })
    state.captureRefresh.set(refresh, { userId: account.id, deviceId: device.id })
    response.setHeader('Set-Cookie', withSecure(request, `aidp_capture_refresh=${refresh}; HttpOnly; SameSite=Strict; Path=${STATION_PATH}`))
    device.lastUsedAt = iso()
    return { accessToken, expiresIn: ACCESS_TOKEN_SECONDS, user: { id: account.id, displayName: account.displayName }, device: stationDeviceOf(device) }
  }

  // ---- Batch 1: the capture policy and the page checks (SIMULATED; the real decisions are the Backend's and the AI service's) ----
  const SIMULATION_HEADER = 'capture-assist: scripted outcomes (deterministic), not an AI model and not a real network policy'
  const MAX_PAGE_IMAGE_BYTES = 20 * MB
  // Every capture operation that handles page images or a document refuses while the policy is not `permitted` (the real Backend must too).
  function requireCapturePolicy(account, device, operation) {
    const current = state.assist.current('policy').value
    if (current === POLICY_STATUS.permitted) return
    if (current === POLICY_STATUS.internetAvailable) {
      recordPolicyRefusal(account, device, POLICY_STATUS.internetAvailable, operation)
      fail(403, 'capturePolicyDenied', 'Capture is prohibited while Internet access is available.')
    }
    if (current === POLICY_STATUS.deviceRevoked) {
      recordPolicyRefusal(account, device, POLICY_STATUS.deviceRevoked, operation)
      fail(403, 'deviceRevoked', 'This device is no longer authorized.')
    }
    recordPolicyRefusal(account, device, POLICY_STATUS.unknown, operation)
    fail(503, 'capturePolicyUnknown', 'The capture policy could not be determined.')
  }
  // One page image, read and discarded: nothing is stored (the page is never kept by the server for these checks).
  function readPageImage(request, rawBody) {
    const parsed = parseMultipart(rawBody, request.headers['content-type'])
    const image = parsed?.files.image
    if (!image) fail(400, 'invalidInput', 'The "image" part is required.', { fields: { image: 'required' } })
    if (!['image/jpeg', 'image/png'].includes(image.contentType) || image.bytes.length === 0) fail(415, 'unsupportedFileType', 'A JPEG or PNG page image is required.')
    if (image.bytes.length > MAX_PAGE_IMAGE_BYTES) fail(413, 'fileTooLarge', 'The page image is too large.')
    const pageNumber = Number(parsed.fields.pageNumber)
    if (!Number.isInteger(pageNumber) || pageNumber < 1) fail(400, 'invalidInput', 'pageNumber must be a positive integer.', { fields: { pageNumber: 'invalid' } })
  }
  // A scripted failure instead of an answer: 503 `assistUnavailable`, a dropped connection (what a timeout looks like), or a malformed answer.
  function scriptedFailure(outcome, request) {
    if (outcome.failure === SIMULATED_FAILURE.timeout) {
      request.socket.destroy()
      return { status: 504 }
    }
    return fail(503, 'assistUnavailable', 'The validation service is unavailable.')
  }

  // ---- one registration path for every upload (desktop and capture station): the owner is the AUTHENTICATED caller ----
  // Step 1 (synchronous): everything that does not need to read the file. The order of the refusals is part of the contract.
  function validateUpload(parsed) {
    const file = parsed?.files.file
    if (!file) fail(400, 'invalidInput', 'The "file" part is required.', { fields: { file: 'required' } })
    if (!ALLOWED_MIME.includes(file.contentType)) fail(415, 'unsupportedFileType', 'Only PDF, JPG, JPEG and PNG are accepted.')
    const limits = state.settings.uploads
    if (file.bytes.length > limits.maxFileSizeMb * MB) fail(413, 'fileTooLarge', 'The file is too large.', { details: { maxFileSizeMb: limits.maxFileSizeMb } })
    let selectedPages
    try {
      selectedPages = JSON.parse(parsed.fields.selectedPages ?? 'null')
    } catch {
      selectedPages = null
    }
    const valid = Array.isArray(selectedPages) && selectedPages.length > 0 && selectedPages.every((page, index) => Number.isInteger(page) && page >= 1 && (index === 0 || page > selectedPages[index - 1]))
    if (!valid) fail(400, 'invalidInput', 'selectedPages must be a sorted list of page numbers.', { fields: { selectedPages: 'invalid' } })
    if (selectedPages.length > limits.maxSelectedPages) fail(422, 'tooManyPages', 'Too many selected pages.', { details: { maxSelectedPages: limits.maxSelectedPages } })
    if (state.storageFull) fail(507, 'storageFull', 'Storage is full.')
    return { file, selectedPages, isImage: file.contentType !== 'application/pdf' }
  }

  // Step 2 (synchronous, so a retry racing this one cannot interleave): the record. For a PDF `pdfPages` is the page count READ FROM THE FILE
  // (null = not a readable PDF); the client's own idea of the page count is never used. The selection must lie inside the real document.
  function createUploadRecord(owner, { file, selectedPages, isImage }, pdfPages) {
    let totalPages = 1
    if (isImage) {
      if (selectedPages.length !== 1 || selectedPages[0] !== 1) fail(400, 'invalidInput', 'An image has exactly one page.', { fields: { selectedPages: 'invalid' } })
    } else {
      if (pdfPages === null) fail(400, 'invalidInput', 'The file is not a readable, unencrypted PDF.', { fields: { file: 'invalidPdf' } })
      if (selectedPages.at(-1) > pdfPages) fail(400, 'invalidInput', 'A selected page is beyond the last page of the PDF.', { fields: { selectedPages: 'outOfRange' }, details: { pageCount: pdfPages } })
      totalPages = pdfPages
    }
    const id = nextId('doc')
    const generateId = createSequentialIdGenerator()
    const document = createDocument({ id, file: { name: file.fileName, size: file.bytes.length, mimeType: file.contentType, lastModified: now().getTime() }, totalPages, selectedPages }, { generateId })
    const at = iso()
    const record = {
      id, name: file.fileName, ownerId: owner.id, createdAt: at, updatedAt: at, revision: 1, approvalStatus: 'none', lastVisitedPage: null,
      workflow: { phase: 'pending', queuedAt: at, startedAt: null, finishedAt: null, errorCode: null }, documentType: null, template: null,
      snapshot: serializeDocument(document, { includeOriginalExtraction: true }), versions: [], attempts: [], candidates: {}, file: { bytes: file.bytes, mimeType: file.contentType }, deletedAt: null, deletedBy: null,
    }
    state.documents.set(id, record)
    return record
  }

  async function registerUpload(owner, parsed) {
    const upload = validateUpload(parsed)
    return createUploadRecord(owner, upload, upload.isImage ? null : await readPdfPageCount(upload.file.bytes))
  }

  // ---- documents: visibility and rules ----
  const isAdmin = (actor) => actor.role === 'admin'
  function visibleRecord(actor, documentId, { includeDeleted = false } = {}) {
    const record = state.documents.get(documentId)
    if (!record || (record.deletedAt && !includeDeleted) || (!isAdmin(actor) && record.ownerId !== actor.id)) fail(404, 'notFound', 'No such document.')
    return record
  }
  function activeLock(documentId) {
    const lock = state.locks.get(documentId)
    return lock && new Date(lock.expiresAt).getTime() > now().getTime() ? lock : null
  }
  function assertLockHeld(actor, documentId) {
    const lock = activeLock(documentId)
    if (lock && lock.holderId !== actor.id) fail(409, 'lockHeld', 'Someone else is editing.', { details: { lock } })
    if (!lock) fail(409, 'lockLost', 'The edit lock is not held.')
  }
  function assertRevision(record, baseRevision) {
    if (!Number.isInteger(baseRevision)) fail(400, 'invalidInput', 'baseRevision is required.', { fields: { baseRevision: 'required' } })
    if (baseRevision !== record.revision) fail(409, 'revisionConflict', 'The document changed since it was loaded.', { details: { currentRevision: record.revision } })
  }
  function assertEditable(record) {
    if (record.approvalStatus === 'approved') fail(409, 'invalidState', 'An approved document is read-only.', { details: { state: 'approved' } })
    if (['pending', 'processing'].includes(stateOf(record))) fail(409, 'invalidState', 'The document is still being processed.', { details: { state: stateOf(record) } })
  }
  const requireJson = (body) => (body && typeof body === 'object' && !Array.isArray(body) ? body : fail(400, 'invalidInput', 'A JSON object is required.'))
  const pageOf = (record, pageNumber) => record.snapshot.pages.find((page) => page.pageNumber === Number(pageNumber)) ?? fail(404, 'notFound', 'No such page.')

  // ---- handlers (operationId -> function(context)) ----
  const handlers = {
    login({ request, body, response }) {
      const { identifier, password } = requireJson(body)
      if (!String(identifier ?? '').trim() || !String(password ?? '')) fail(400, 'missingFields', 'Identifier and password are required.', { fields: { identifier: 'required', password: 'required' } })
      const account = state.accounts.find((candidate) => candidate.identifier === String(identifier).trim())
      if (!account || account.password !== password) fail(401, 'invalidCredentials', 'Wrong identifier or password.')
      if (account.status !== 'active') fail(403, 'accountDisabled', 'The account is deactivated.')
      const refresh = `rt-${account.id}-${++state.seq}`
      state.refreshTokens.set(refresh, account.id)
      response.setHeader('Set-Cookie', withSecure(request, `aidp_refresh=${refresh}; HttpOnly; SameSite=Strict; Path=${API_PREFIX}/auth`))
      return { status: 200, body: issueSession(account) }
    },
    refreshSession({ request, response }) {
      const refresh = cookieOf(request, 'aidp_refresh')
      const account = refresh ? principalOf(state.refreshTokens.get(refresh)) : null
      if (!account) fail(401, 'unauthenticated', 'No valid refresh token.')
      if (account.status !== 'active') fail(401, 'sessionExpired', 'The account is no longer active.')
      response.setHeader('Set-Cookie', withSecure(request, `aidp_refresh=${refresh}; HttpOnly; SameSite=Strict; Path=${API_PREFIX}/auth`))
      return { status: 200, body: issueSession(account) }
    },
    logout({ request, response }) {
      // Signing out of a GUEST session deletes everything the session owned.
      const refreshing = cookieOf(request, 'aidp_refresh')
      const principal = refreshing ? principalOf(state.refreshTokens.get(refreshing)) : null
      if (principal?.role === 'guest') cleanupGuest(principal.session, 'signedOut')
      state.refreshTokens.delete(refreshing)
      response.setHeader('Set-Cookie', withSecure(request, `aidp_refresh=; HttpOnly; SameSite=Strict; Path=${API_PREFIX}/auth; Max-Age=0`))
      return { status: 204 }
    },
    getSession: ({ actor }) => ({ status: 200, body: publicUser(actor) }),
    getGuestAvailability: () => ({ status: 200, body: { enabled: state.settings.guest.enabled === true, sessionMinutes: state.settings.guest.sessionMinutes } }),
    startGuestSession({ request, response }) {
      const { enabled, sessionMinutes } = state.settings.guest
      if (!enabled) fail(403, 'guestDisabled', 'Guest demonstration mode is switched off.')
      const createdAt = iso()
      const session = { id: `g${++state.seq}${randomBytes(6).toString('hex')}`, createdAt, expiresAt: new Date(now().getTime() + sessionMinutes * 60_000).toISOString() }
      state.guestSessions.set(session.id, session)
      const actor = guestActorOf(session)
      const refresh = `rt-${actor.id}-${++state.seq}`
      state.refreshTokens.set(refresh, actor.id)
      state.guestEvents.push({ at: createdAt, action: 'guestSessionStarted', reason: null, removedDocuments: 0 })
      response.setHeader('Set-Cookie', withSecure(request, `aidp_refresh=${refresh}; HttpOnly; SameSite=Strict; Path=${API_PREFIX}/auth`))
      return { status: 200, body: issueSession(actor) }
    },

    // employees (Admin)
    listEmployees: () => ({ status: 200, body: state.accounts.filter((account) => account.role === 'employee').map(employeeOf) }),
    createEmployee({ body }) {
      const { displayName, identifier, password } = requireJson(body)
      const fields = {}
      if (!String(displayName ?? '').trim()) fields.displayName = 'required'
      if (!/^[A-Za-z0-9._@-]{3,64}$/.test(String(identifier ?? ''))) fields.identifier = String(identifier ?? '').length < 3 ? 'tooShort' : 'invalidChars'
      if (String(password ?? '').length < 8) fields.password = 'tooShort'
      if (Object.keys(fields).length > 0) fail(400, 'invalidInput', 'Invalid employee.', { fields })
      if (state.accounts.some((account) => account.identifier.toLowerCase() === identifier.toLowerCase())) fail(409, 'duplicateIdentifier', 'The identifier is taken.')
      const account = { id: nextId('usr'), identifier, password, displayName: displayName.trim(), role: 'employee', status: 'active', createdAt: iso(), updatedAt: iso() }
      state.accounts.push(account)
      return { status: 201, body: employeeOf(account) }
    },
    updateEmployee({ params, body }) {
      const account = employeeById(params.employeeId)
      const { displayName, identifier } = requireJson(body)
      if (identifier !== undefined && state.accounts.some((other) => other.id !== account.id && other.identifier.toLowerCase() === String(identifier).toLowerCase())) fail(409, 'duplicateIdentifier', 'The identifier is taken.')
      if (displayName !== undefined) account.displayName = String(displayName).trim()
      if (identifier !== undefined) account.identifier = String(identifier)
      account.updatedAt = iso()
      return { status: 200, body: employeeOf(account) }
    },
    setEmployeePassword({ params, body }) {
      const account = employeeById(params.employeeId)
      const { password } = requireJson(body)
      if (String(password ?? '').length < 8) fail(400, 'invalidInput', 'Password too short.', { fields: { password: 'tooShort' } })
      account.password = password
      return { status: 204 }
    },
    deactivateEmployee({ params }) {
      const account = employeeById(params.employeeId)
      account.status = 'deactivated'
      // Decision 16: every session of the account ends at once (Decision 53: its capture sessions too).
      for (const [token, entry] of state.accessTokens) if (entry.userId === account.id) state.accessTokens.delete(token)
      for (const [token, userId] of state.refreshTokens) if (userId === account.id) state.refreshTokens.delete(token)
      for (const [token, entry] of state.captureTokens) if (entry.userId === account.id) state.captureTokens.delete(token)
      for (const [token, entry] of state.captureRefresh) if (entry.userId === account.id) state.captureRefresh.delete(token)
      return { status: 200, body: employeeOf(account) }
    },
    reactivateEmployee({ params }) {
      const account = employeeById(params.employeeId)
      account.status = 'active'
      return { status: 200, body: employeeOf(account) }
    },

    // settings
    getSettings: () => ({ status: 200, body: state.settings }),
    getLimits: () => ({ status: 200, body: state.settings.uploads }),
    previewSettingsImpact: () => ({ status: 200, body: { recycleBinExpiring: 0, auditEntriesExpiring: 0 } }),
    updateSettingsSection({ params, body }) {
      if (!(params.section in state.settings)) fail(400, 'invalidInput', 'Unknown section.', { fields: { section: 'unknown' } })
      const values = requireJson(body)
      if (params.section === 'uploads') {
        const fields = {}
        if (!Number.isInteger(values.maxFileSizeMb) || values.maxFileSizeMb < 1 || values.maxFileSizeMb > 1024) fields.maxFileSizeMb = 'outOfRange'
        if (!Number.isInteger(values.maxSelectedPages) || values.maxSelectedPages < 1 || values.maxSelectedPages > 10000) fields.maxSelectedPages = 'outOfRange'
        if (Object.keys(fields).length > 0) fail(400, 'invalidInput', 'Invalid limits.', { fields })
      }
      if (params.section === 'guest') {
        const fields = {}
        if (typeof values.enabled !== 'boolean') fields.enabled = 'required'
        if (!Number.isInteger(values.sessionMinutes) || values.sessionMinutes < 5 || values.sessionMinutes > 480) fields.sessionMinutes = 'outOfRange'
        if (!Number.isInteger(values.maxDocuments) || values.maxDocuments < 1 || values.maxDocuments > 20) fields.maxDocuments = 'outOfRange'
        if (Object.keys(fields).length > 0) fail(400, 'invalidInput', 'Invalid guest settings.', { fields })
      }
      state.settings[params.section] = { ...state.settings[params.section], ...values }
      // Switching guest mode OFF ends every guest session now and deletes its data.
      if (params.section === 'guest') sweepGuests()
      return { status: 200, body: state.settings }
    },
    getStorageStatus: () => ({ status: 200, body: { totalBytes: 100 * MB, usedBytes: state.storageFull ? 100 * MB : 12 * MB, breakdown: { originals: 8 * MB, results: 4 * MB }, thresholds: state.settings.storage } }),

    // notifications
    listNotifications: ({ actor }) => ({
      status: 200,
      body: state.notifications.filter((item) => isAdmin(actor) || item.ownerId === actor.id).map(({ ownerId: _ownerId, ...item }) => ({ ...item, read: state.readBy.get(item.id)?.has(actor.id) === true })),
    }),
    markNotificationRead({ actor, params }) {
      if (!state.notifications.some((item) => item.id === params.notificationId && (isAdmin(actor) || item.ownerId === actor.id))) fail(404, 'notFound', 'No such notification.')
      readSet(params.notificationId).add(actor.id)
      return { status: 204 }
    },
    markAllNotificationsRead({ actor }) {
      for (const item of state.notifications) if (isAdmin(actor) || item.ownerId === actor.id) readSet(item.id).add(actor.id)
      return { status: 204 }
    },

    // recycle bin
    listDeletedDocuments: () => ({ status: 200, body: [...state.documents.values()].filter((record) => record.deletedAt).map((record) => ({ ...summaryOf(record), deletedAt: record.deletedAt, deletedBy: record.deletedBy })) }),
    moveDocumentToBin({ actor, params }) {
      const record = visibleRecord(actor, params.documentId)
      const cancelledProcessing = ['pending', 'processing'].includes(stateOf(record))
      record.deletedAt = iso()
      record.deletedBy = actor.id
      state.jobs = state.jobs.filter((job) => job.documentId !== record.id)
      return { status: 200, body: { cancelledProcessing } }
    },
    restoreDocument({ actor, params }) {
      const record = visibleRecord(actor, params.documentId, { includeDeleted: true })
      if (!record.deletedAt) fail(404, 'notFound', 'Not in the recycle bin.')
      record.deletedAt = null
      record.deletedBy = null
      return { status: 204 }
    },
    purgeDocument({ actor, params }) {
      const record = visibleRecord(actor, params.documentId, { includeDeleted: true })
      if (!record.deletedAt) fail(404, 'notFound', 'Not in the recycle bin.')
      state.documents.delete(record.id)
      return { status: 204 }
    },

    listAuditEntries: ({ query }) => ({ status: 200, body: { items: [], total: 0, page: Number(query.get('page') ?? 1), pageSize: Number(query.get('pageSize') ?? 50) } }),
    listTemplates: () => ({ status: 200, body: TEMPLATES }),

    // documents
    async registerDocument({ actor, rawBody, request }) {
      // Batch 2: a guest session holds only as many documents as the Admin allows.
      if (actor.role === 'guest' && [...state.documents.values()].filter((record) => record.ownerId === actor.id).length >= state.settings.guest.maxDocuments) fail(409, 'guestLimitReached', 'The guest session reached its document limit.')
      const record = await registerUpload(actor, parseMultipart(rawBody, request.headers['content-type']))
      return { status: 202, body: { documentId: record.id, queuePosition: queuePosition(record), revision: record.revision } }
    },
    listDocuments({ actor, query }) {
      const view = query.get('view') ?? 'all'
      const q = (query.get('q') ?? '').trim().toLowerCase()
      const type = query.get('type')
      const wanted = query.get('state')
      const from = query.get('uploadedFrom')
      const to = query.get('uploadedTo')
      const pageSize = Math.min(200, Math.max(1, Number(query.get('pageSize') ?? 50)))
      const page = Math.max(1, Number(query.get('page') ?? 1))
      if (!['all', 'archive', 'queue'].includes(view)) fail(400, 'invalidInput', 'Unknown view.', { fields: { view: 'invalid' } })
      let items = [...state.documents.values()].filter((record) => !record.deletedAt && (isAdmin(actor) || record.ownerId === actor.id)).map(summaryOf)
      items = items.filter((item) => {
        if (view === 'archive' && item.state === 'pending') return false
        if (view === 'queue' && item.state === 'approved') return false
        if (q && !item.name.toLowerCase().includes(q)) return false
        if (type && (item.documentType ?? 'unclassified') !== type) return false
        if (wanted && item.state !== wanted) return false
        if (from && item.createdAt.slice(0, 10) < from) return false
        if (to && item.createdAt.slice(0, 10) > to) return false
        return true
      })
      const sort = query.get('sort') ?? 'uploadedAt_desc'
      items.sort((a, b) => (sort === 'name_asc' ? a.name.localeCompare(b.name) : sort === 'uploadedAt_asc' ? a.createdAt.localeCompare(b.createdAt) : b.createdAt.localeCompare(a.createdAt)))
      return { status: 200, body: { items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length, page, pageSize } }
    },
    getDocument({ actor, params }) {
      const record = visibleRecord(actor, params.documentId)
      return { status: 200, body: { summary: summaryOf(record), revision: record.revision, snapshot: record.snapshot, candidates: record.candidates } }
    },
    getDocumentStatus: ({ actor, params }) => ({ status: 200, body: summaryOf(visibleRecord(actor, params.documentId)) }),
    getDocumentMeta({ actor, params }) {
      const record = visibleRecord(actor, params.documentId)
      const counts = {}
      for (const attempt of record.attempts) if (attempt.status === 'accepted') counts[attempt.pageNumber] = (counts[attempt.pageNumber] ?? 0) + 1
      return { status: 200, body: { revision: record.revision, attempts: record.attempts, versions: summarizeVersions(record.versions), acceptedResultCounts: counts, documentType: record.documentType, template: record.template } }
    },
    getDocumentOriginal({ actor, params, response }) {
      const record = visibleRecord(actor, params.documentId)
      response.setHeader('Content-Disposition', rfc5987(record.name))
      return { status: 200, raw: record.file.bytes, contentType: record.file.mimeType }
    },
    setLastVisitedPage({ actor, params, body }) {
      const record = visibleRecord(actor, params.documentId)
      const { pageNumber } = requireJson(body)
      if (!record.snapshot.selectedPages.includes(pageNumber)) fail(400, 'invalidInput', 'Not a selected page.', { fields: { pageNumber: 'invalid' } })
      record.lastVisitedPage = pageNumber
      return { status: 204 }
    },
    saveDocumentPages({ actor, params, body }) {
      const record = visibleRecord(actor, params.documentId)
      const { baseRevision, pages } = requireJson(body)
      assertEditable(record)
      assertLockHeld(actor, record.id) // decision 47: the server checks the lock on every save
      assertRevision(record, baseRevision)
      if (!Array.isArray(pages) || pages.length === 0) fail(400, 'invalidInput', 'pages must be a non-empty list.', { fields: { pages: 'required' } })
      // All-or-nothing, and only the named pages: page isolation (decision 38).
      const stored = new Map(record.snapshot.pages.map((page) => [page.pageNumber, page]))
      for (const page of pages) if (!stored.has(page?.pageNumber) || stored.get(page.pageNumber).id !== page.id) fail(400, 'invalidInput', `Page ${page?.pageNumber} does not match the stored document.`, { fields: { pages: 'mismatch' } })
      // PROPOSED rule (M-2, docs/api/questions.md Q-I1): a page in a save request holds ONLY `id`, `pageNumber`, `review` and `elements`. The
      // server-owned fields (`processing`, `originalExtraction`) are refused, never written: this development server REJECTS them so a client that
      // sends them is caught at once. The real Backend must reject or ignore them as well (the choice is for the Backend developer); this
      // behaviour of a TEST TOOL proves nothing about the real Backend's security.
      for (const page of pages) {
        const extra = Object.keys(page).filter((key) => !['id', 'pageNumber', 'review', 'elements'].includes(key))
        if (extra.length > 0) fail(400, 'invalidInput', `A save request may not carry: ${extra.join(', ')}.`, { fields: { pages: extra.some((key) => ['processing', 'originalExtraction'].includes(key)) ? 'serverOwnedField' : 'unknownField' } })
      }
      // Only the editable part is applied; the stored processing state and preserved original extraction stay exactly as they were.
      record.snapshot.pages = record.snapshot.pages.map((page) => {
        const incoming = pages.find((candidate) => candidate.pageNumber === page.pageNumber)
        return incoming ? { ...page, review: incoming.review ?? page.review, elements: incoming.elements ?? page.elements } : page
      })
      touch(record)
      return { status: 200, body: { revision: record.revision, updatedAt: record.updatedAt } }
    },

    getUploadAvailability: () => ({ status: 200, body: state.storageFull ? { available: false, reason: 'storageFull' } : { available: true, reason: null } }),
    getQueue({ actor }) {
      // Waiting documents are `queued`; the one the (opt-in, simulated) worker is extracting is `running`. Without the worker no document is ever `processing`.
      const jobs = [...state.documents.values()]
        .filter((record) => !record.deletedAt && ['pending', 'processing'].includes(record.workflow.phase) && (isAdmin(actor) || record.ownerId === actor.id))
        .map((record) => ({ id: `job-${record.id}`, kind: 'document', documentId: record.id, pageNumber: null, attempt: 1, state: record.workflow.phase === 'processing' ? 'running' : 'queued', position: queuePosition(record) }))
      return { status: 200, body: { blocked: state.storageFull ? 'storageFull' : null, jobs: [...jobs, ...state.jobs.filter((job) => isAdmin(actor) || state.documents.get(job.documentId)?.ownerId === actor.id)] } }
    },
    retryDocument({ actor, params }) {
      const record = visibleRecord(actor, params.documentId)
      if (!['failed', 'manualEditing'].includes(stateOf(record))) fail(409, 'invalidState', 'Only a failed document can be retried.', { details: { state: stateOf(record) } })
      if (state.storageFull) fail(507, 'storageFull', 'Storage is full.')
      record.workflow = { phase: 'pending', queuedAt: iso(), startedAt: null, finishedAt: null, errorCode: null }
      touch(record)
      return { status: 202, body: { id: `job-${record.id}`, kind: 'document', documentId: record.id, pageNumber: null, attempt: record.attempts.length + 1, state: 'queued', position: queuePosition(record) } }
    },
    reprocessPage({ actor, params, body }) {
      const record = visibleRecord(actor, params.documentId)
      const { baseRevision } = requireJson(body)
      assertEditable(record)
      assertLockHeld(actor, record.id)
      assertRevision(record, baseRevision)
      pageOf(record, params.pageNumber)
      const attempt = record.attempts.filter((entry) => entry.pageNumber === Number(params.pageNumber) || entry.scope === 'document').length + 1
      const job = { id: nextId('job'), kind: 'page', documentId: record.id, pageNumber: Number(params.pageNumber), attempt, state: 'queued', position: state.jobs.length + 1 }
      state.jobs.push(job)
      return { status: 202, body: job }
    },
    listPageJobs: ({ actor, params }) => ({ status: 200, body: state.jobs.filter((job) => job.documentId === visibleRecord(actor, params.documentId).id) }),
    acceptCandidate({ actor, params, body }) {
      const record = visibleRecord(actor, params.documentId)
      const { attempt, baseRevision } = requireJson(body)
      assertEditable(record)
      assertLockHeld(actor, record.id)
      assertRevision(record, baseRevision)
      const page = pageOf(record, params.pageNumber)
      const candidate = record.candidates[page.pageNumber]
      if (!candidate || candidate.attempt !== attempt) fail(404, 'notFound', 'No such candidate.')
      page.elements = candidate.elements
      page.originalExtraction = { elements: JSON.parse(JSON.stringify(candidate.elements)) }
      page.review = { status: 'notReviewed', confirmedAt: null }
      delete record.candidates[page.pageNumber]
      record.attempts.push({ id: nextId('att'), scope: 'page', pageNumber: page.pageNumber, attempt, trigger: 'reprocess', status: 'accepted', startedAt: candidate.receivedAt, finishedAt: iso(), errorCode: null, actorId: actor.id })
      touch(record)
      return { status: 200, body: { revision: record.revision, page } }
    },
    rejectCandidate({ actor, params, body }) {
      const record = visibleRecord(actor, params.documentId)
      const { attempt } = requireJson(body)
      assertLockHeld(actor, record.id)
      const page = pageOf(record, params.pageNumber)
      const candidate = record.candidates[page.pageNumber]
      if (!candidate || candidate.attempt !== attempt) fail(404, 'notFound', 'No such candidate.')
      delete record.candidates[page.pageNumber] // the CONTENT is discarded (decision 40); only metadata stays
      record.attempts.push({ id: nextId('att'), scope: 'page', pageNumber: page.pageNumber, attempt, trigger: 'reprocess', status: 'rejected', startedAt: candidate.receivedAt, finishedAt: iso(), errorCode: null, actorId: actor.id })
      return { status: 204 }
    },

    getLock: ({ actor, params }) => ({ status: 200, body: activeLock(visibleRecord(actor, params.documentId).id) }),
    acquireLock({ actor, params }) {
      const record = visibleRecord(actor, params.documentId)
      const current = activeLock(record.id)
      if (current && current.holderId !== actor.id) return { status: 200, body: { granted: false, lock: current } }
      const lock = { holderId: actor.id, holderName: actor.displayName, acquiredAt: current?.acquiredAt ?? iso(), expiresAt: new Date(now().getTime() + leaseMs).toISOString() }
      state.locks.set(record.id, lock)
      return { status: 200, body: { granted: true, lock } }
    },
    renewLock({ actor, params }) {
      const record = visibleRecord(actor, params.documentId)
      assertLockHeld(actor, record.id)
      const lock = { ...activeLock(record.id), expiresAt: new Date(now().getTime() + leaseMs).toISOString() }
      state.locks.set(record.id, lock)
      return { status: 200, body: { lock } }
    },
    releaseLock({ actor, params }) {
      const record = visibleRecord(actor, params.documentId)
      const current = activeLock(record.id)
      if (current && current.holderId === actor.id) state.locks.delete(record.id)
      return { status: 204 }
    },

    approveDocument({ actor, params, body }) {
      const record = visibleRecord(actor, params.documentId)
      const { baseRevision } = requireJson(body)
      if (!isAdmin(actor) && record.ownerId !== actor.id) fail(403, 'forbidden', 'Only the owner or the Admin may approve.') // decision 39
      if (record.approvalStatus === 'approved') fail(409, 'invalidState', 'Already approved.', { details: { state: 'approved' } })
      assertLockHeld(actor, record.id)
      assertRevision(record, baseRevision) // a stale approval is refused
      const pages = record.snapshot.pages
      const reasons = []
      if (pages.some((page) => page.review.status !== 'reviewed')) reasons.push('pagesNotReviewed')
      if (pages.some((page) => page.processing.status === 'processing') || ['pending', 'processing'].includes(stateOf(record))) reasons.push('processing')
      if (reasons.length > 0) fail(409, 'notEligible', 'Approval prerequisites are not met.', { details: { reasons } })
      record.versions = appendApprovedVersion(record.versions, { snapshot: record.snapshot, approvedAt: iso(), approvedBy: actor.id, approvedByName: actor.displayName })
      record.approvalStatus = 'approved'
      record.candidates = {}
      state.locks.delete(record.id)
      touch(record)
      return { status: 200, body: { revision: record.revision, version: summarizeVersions(record.versions)[0] } }
    },
    listVersions: ({ actor, params }) => ({ status: 200, body: summarizeVersions(visibleRecord(actor, params.documentId).versions) }),
    createNewVersion({ actor, params }) {
      const record = visibleRecord(actor, params.documentId)
      if (record.approvalStatus !== 'approved') fail(409, 'invalidState', 'Only an approved document gets a new version.', { details: { state: stateOf(record) } })
      record.approvalStatus = 'none' // the previous approved version stays in record.versions (decision 14)
      touch(record)
      return { status: 200, body: { revision: record.revision, updatedAt: record.updatedAt } }
    },
    getVersion({ actor, params }) {
      const record = visibleRecord(actor, params.documentId)
      const version = getVersion(record.versions, Number(params.versionNumber)) ?? fail(404, 'noSuchVersion', 'No such version.')
      const summary = summarizeVersions(record.versions).find((entry) => entry.number === version.number)
      return { status: 200, body: { ...summary, snapshot: version.snapshot } }
    },
    exportDocument({ actor, params, body, response }) {
      const record = visibleRecord(actor, params.documentId)
      const { format } = requireJson(body)
      if (!EXPORT_FORMAT_INFO[format]) fail(400, 'invalidInput', 'Unknown format.', { fields: { format: 'unknownFormat' } })
      const version = latestVersion(record.versions) ?? fail(409, 'invalidState', 'Nothing approved to export.', { details: { state: stateOf(record) } })
      const dataset = buildExportDataset(version.snapshot) // selected AND approved pages only, original order, source pages kept
      if (dataset.pageCount === 0) fail(409, 'invalidState', 'No approved page to export.')
      response.setHeader('Content-Disposition', rfc5987(buildExportFileName(record.name, format)))
      response.setHeader('X-AIDP-Page-Count', String(dataset.pageCount))
      response.setHeader('X-AIDP-Source-Pages', dataset.selectedPages.join(','))
      response.setHeader('X-AIDP-Version', String(version.number))
      if (format === 'json') return { status: 200, raw: Buffer.from(buildJsonExport(dataset, { version: version.number })), contentType: EXPORT_FORMAT_INFO.json.mimeType }
      // SQL (Batch 2): the PROPOSED portable export schema, built by the same pure function the development mock uses. The real Backend
      // implements the schema of docs/sql-export.md itself; this is only a reference output to test against.
      if (format === 'sql') return { status: 200, raw: Buffer.from(buildSqlExport(dataset, { version: version.number }), 'utf8'), contentType: `${EXPORT_FORMAT_INFO.sql.mimeType}; charset=utf-8` }
      // The contract server does NOT generate DOCX/XLSX/PDF (the real backend does, decision D3): a fixed stand-in so a
      // download can be tested. It is NOT a valid document.
      response.setHeader('X-AIDP-Fixture', 'true')
      return { status: 200, raw: Buffer.from(`FIXTURE-${format.toUpperCase()}-NOT-A-REAL-FILE`), contentType: EXPORT_FORMAT_INFO[format].mimeType }
    },

    // ---- Decision 53: the Admin's device management ----
    listCaptureDevices() {
      refreshDeviceExpiry()
      return { status: 200, body: [...state.devices].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)).map(adminDeviceOf) }
    },
    createCaptureDeviceEnrollment({ actor, body }) {
      const { assignedEmployeeId, label } = requireJson(body)
      const value = checkedLabel(label)
      const assigned = optionalAssignment(assignedEmployeeId)
      refreshDeviceExpiry()
      const issued = issueEnrollment({ assignedEmployeeId: assigned, label: value })
      recordDeviceEvent('deviceEnrollmentCreated', { actorId: actor.id, deviceId: issued.device.id, subject: value })
      return { status: 201, body: issued }
    },
    revokeCaptureDevice({ actor, params }) {
      const device = deviceById(params.deviceId)
      if (device.status !== DEVICE_STATUS.revoked) {
        revokeDeviceRecord(device)
        recordDeviceEvent('deviceRevoked', { actorId: actor.id, deviceId: device.id, subject: device.label })
      }
      return { status: 200, body: adminDeviceOf(device) }
    },
    replaceCaptureDevice({ actor, params, body }) {
      const old = deviceById(params.deviceId)
      if (old.status === DEVICE_STATUS.pending) fail(400, 'invalidInput', 'A device that was never enrolled is revoked, not replaced.', { fields: { deviceId: 'notEnrolled' } })
      const { label } = body && typeof body === 'object' ? body : {}
      const value = checkedLabel(label ?? old.label)
      revokeDeviceRecord(old) // the lost or damaged phone stops working NOW, before the new one is enrolled
      const issued = issueEnrollment({ assignedEmployeeId: old.assignedEmployeeId, label: value, replacesDeviceId: old.id })
      recordDeviceEvent('deviceReplaced', { actorId: actor.id, deviceId: issued.device.id, subject: `${old.label} -> ${value}` })
      return { status: 201, body: { revokedDevice: adminDeviceOf(old), ...issued } }
    },

    // ---- Decision 53: the capture station (device cookie + restricted capture session) ----
    enrollCaptureDevice({ request, body, response }) {
      const { enrollmentCode } = requireJson(body)
      refreshDeviceExpiry()
      const hash = hashCode(normalizeEnrollmentCode(enrollmentCode))
      const id = state.enrollmentCodes.get(hash)
      const device = id ? state.devices.find((candidate) => candidate.id === id) : null
      // Unknown, already used, expired or withdrawn: one answer for all (nothing is revealed about which).
      if (!device || device.status !== DEVICE_STATUS.pending) {
        recordDeviceEvent('deviceEnrollmentRejected', { outcome: 'failure' })
        fail(400, 'enrollmentCodeInvalid', 'The enrollment code is not valid.')
      }
      state.enrollmentCodes.delete(hash) // single use
      const credential = newSecret('dvc')
      state.deviceCredentials.set(credential, device.id)
      device.status = DEVICE_STATUS.active
      device.enrolledAt = iso()
      recordDeviceEvent('deviceEnrolled', { deviceId: device.id, subject: device.label })
      response.setHeader('Set-Cookie', [
        withSecure(request, `aidp_device=${credential}; HttpOnly; SameSite=Strict; Path=${STATION_PATH}; Max-Age=${DEVICE_COOKIE_SECONDS}`),
        withSecure(request, `aidp_capture_refresh=; HttpOnly; SameSite=Strict; Path=${STATION_PATH}; Max-Age=0`),
      ])
      return { status: 200, body: { device: stationDeviceOf(device) } }
    },
    getCaptureDevice({ request }) {
      refreshDeviceExpiry()
      const id = state.deviceCredentials.get(cookieOf(request, 'aidp_device') ?? '')
      const device = id ? state.devices.find((candidate) => candidate.id === id) : null
      if (!device) fail(401, 'deviceNotEnrolled', 'This device is not enrolled.')
      return { status: 200, body: { device: stationDeviceOf(device) } }
    },
    captureLogin({ request, response, body }) {
      const device = requireActiveDevice(request)
      const { identifier, password } = requireJson(body)
      if (!String(identifier ?? '').trim() || !String(password ?? '')) fail(400, 'missingFields', 'Identifier and password are required.', { fields: { identifier: 'required', password: 'required' } })
      const account = state.accounts.find((candidate) => candidate.identifier === String(identifier).trim())
      if (!account || account.password !== password) {
        recordDeviceEvent('captureLoginFailed', { deviceId: device.id, subject: String(identifier).trim().slice(0, 64), outcome: 'failure' })
        fail(401, 'invalidCredentials', 'Wrong identifier or password.')
      }
      if (account.status !== 'active') {
        recordDeviceEvent('captureLoginFailed', { actorId: account.id, deviceId: device.id, subject: device.label, outcome: 'failure' })
        fail(403, 'accountDisabled', 'The account is deactivated.')
      }
      // ANY active employee may sign in on ANY approved device (Decision 53 as amended): no device assignment is checked. Capture
      // sessions are for employee accounts (the Admin works in the desktop application; PROPOSED, Q-A11).
      if (account.role !== 'employee') {
        recordDeviceEvent('captureLoginFailed', { actorId: account.id, deviceId: device.id, subject: device.label, outcome: 'failure' })
        fail(403, 'forbidden', 'Capture sessions are for employee accounts.')
      }
      // Account switching: the capture session this browser held before (a previous employee) ends now.
      const previous = cookieOf(request, 'aidp_capture_refresh')
      if (previous) state.captureRefresh.delete(previous)
      recordDeviceEvent('captureLoginSucceeded', { actorId: account.id, deviceId: device.id, subject: device.label })
      return { status: 200, body: issueCaptureSession(account, device, request, response) }
    },
    refreshCaptureSession({ request, response }) {
      const device = requireActiveDevice(request)
      const refresh = cookieOf(request, 'aidp_capture_refresh')
      const entry = refresh ? state.captureRefresh.get(refresh) : null
      if (!entry || entry.deviceId !== device.id) fail(401, 'unauthenticated', 'No valid capture session.')
      const account = state.accounts.find((candidate) => candidate.id === entry.userId)
      if (!account || account.status !== 'active') fail(401, 'sessionExpired', 'The account is no longer active.')
      state.captureRefresh.delete(refresh) // rotated
      return { status: 200, body: issueCaptureSession(account, device, request, response) }
    },
    captureLogout({ request, response }) {
      const refresh = cookieOf(request, 'aidp_capture_refresh')
      const entry = refresh ? state.captureRefresh.get(refresh) : null
      state.captureRefresh.delete(refresh)
      const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1]
      if (token) state.captureTokens.delete(token)
      // Every capture access token of that employee on that device ends too (secure sign-out before an account switch).
      if (entry) for (const [key, value] of state.captureTokens) if (value.userId === entry.userId && value.deviceId === entry.deviceId) state.captureTokens.delete(key)
      if (entry) recordDeviceEvent('captureSignedOut', { actorId: entry.userId, deviceId: entry.deviceId })
      response.setHeader('Set-Cookie', withSecure(request, `aidp_capture_refresh=; HttpOnly; SameSite=Strict; Path=${STATION_PATH}; Max-Age=0`))
      return { status: 204 }
    },
    getCaptureConfig({ request }) {
      captureActorOf(request, requireActiveDevice(request))
      const { maxFileSizeMb, maxSelectedPages } = state.settings.uploads
      return { status: 200, body: { maxFileSizeMb, maxSelectedPages, uploadsAvailable: !state.storageFull, reason: state.storageFull ? 'storageFull' : null } }
    },
    getCapturePolicy({ request, response }) {
      const device = requireActiveDevice(request)
      const account = captureActorOf(request, device)
      response.setHeader('X-AIDP-Simulation', SIMULATION_HEADER)
      const outcome = simulatePolicy(state.assist.next('policy'))
      if (outcome.failure === SIMULATED_FAILURE.timeout) return scriptedFailure(outcome, request) // nothing was determined: nothing to record
      // The 20 s poll would repeat the same refusal: it is recorded once per employee+device+reason until a `permitted` answer clears it.
      const mark = `${device.id}:${account.id}`
      const refusal = outcome.failure ? POLICY_STATUS.unknown : outcome.answer.status
      if (refusal === POLICY_STATUS.permitted) state.policyRefusals.delete(mark)
      else if (state.policyRefusals.get(mark) !== refusal) {
        state.policyRefusals.set(mark, refusal)
        recordPolicyRefusal(account, device, refusal, 'policyCheck')
      }
      if (outcome.failure) fail(503, 'capturePolicyUnknown', 'The capture policy could not be determined.')
      if (outcome.answer.status === POLICY_STATUS.deviceRevoked) fail(403, 'deviceRevoked', 'This device is no longer authorized.')
      return { status: 200, body: outcome.answer }
    },
    validateCapturePage({ request, response, rawBody }) {
      const device = requireActiveDevice(request)
      requireCapturePolicy(captureActorOf(request, device), device, 'validatePage')
      readPageImage(request, rawBody)
      response.setHeader('X-AIDP-Simulation', SIMULATION_HEADER)
      const outcome = simulateValidation(state.assist.next('validation'))
      return outcome.failure ? scriptedFailure(outcome, request) : { status: 200, body: outcome.answer }
    },
    assessCapturePageQuality({ request, response, rawBody }) {
      const device = requireActiveDevice(request)
      requireCapturePolicy(captureActorOf(request, device), device, 'assessPageQuality')
      readPageImage(request, rawBody)
      response.setHeader('X-AIDP-Simulation', SIMULATION_HEADER)
      const outcome = simulateQuality(state.assist.next('quality'))
      return outcome.failure ? scriptedFailure(outcome, request) : { status: 200, body: outcome.answer }
    },
    async submitCaptureDocument({ request, rawBody }) {
      const device = requireActiveDevice(request)
      const account = captureActorOf(request, device)
      requireCapturePolicy(account, device, 'submitDocument')
      const key = request.headers['idempotency-key']
      if (!isSubmissionId(key)) fail(400, 'invalidInput', 'A UUID Idempotency-Key header is required.', { fields: { submissionId: 'invalid' } })
      const parsed = parseMultipart(rawBody, request.headers['content-type'])
      const file = parsed?.files.file
      if (!file) fail(400, 'invalidInput', 'The "file" part is required.', { fields: { file: 'required' } })
      if (file.contentType !== 'application/pdf') fail(415, 'unsupportedFileType', 'The capture station sends PDF documents only.')
      let selectedPages = null
      try {
        selectedPages = JSON.parse(parsed.fields.selectedPages ?? 'null')
      } catch {
        // validated by registerUpload
      }
      // Batch 1: an ADVISORY summary of the page checks (hints for the queue and the reviewer; never trusted, never a state).
      let captureAssessment = null
      if (parsed.fields.captureAssessment !== undefined) {
        try {
          captureAssessment = JSON.parse(parsed.fields.captureAssessment)
        } catch {
          captureAssessment = null
        }
        if (!isAssessmentSummary(captureAssessment)) fail(400, 'invalidInput', 'captureAssessment is not a valid summary.', { fields: { captureAssessment: 'invalid' } })
      }
      const fingerprint = submissionFingerprint({ fileName: file.fileName, fileSize: file.bytes.length, mimeType: file.contentType, selectedPages })
      const known = () => {
        const previous = state.submissions.get(`${account.id}:${key}`)
        if (!previous) return null
        if (previous.fingerprint !== fingerprint) fail(409, 'idempotencyConflict', 'This submission key was used for another document.')
        return { status: 202, body: { ...previous.answer, duplicate: true } }
      }
      const repeated = known()
      if (repeated) return repeated
      const upload = validateUpload(parsed)
      const pdfPages = await readPdfPageCount(upload.file.bytes) // the only asynchronous step: the key is looked at again right after it
      const raced = known() // a retry of the SAME document may have been registered while this one was being read
      if (raced) return raced
      // The owner is the employee of the capture session: nothing in the request can choose it.
      const record = createUploadRecord(account, upload, pdfPages)
      if (captureAssessment) record.captureAssessment = { pageCount: captureAssessment.pageCount, manualProcessingAdvised: captureAssessment.manualProcessingAdvised === true, uncheckedPageCount: captureAssessment.uncheckedPageCount ?? 0 }
      device.lastUsedAt = iso()
      recordDeviceEvent('documentUploaded', { actorId: account.id, deviceId: device.id, subject: file.fileName })
      const answer = { submissionId: key, documentId: record.id, queuePosition: queuePosition(record), receivedAt: record.createdAt, duplicate: false }
      state.submissions.set(`${account.id}:${key}`, { fingerprint, answer })
      return { status: 202, body: answer }
    },
  }

  const employeeOf = (account) => ({ id: account.id, displayName: account.displayName, identifier: account.identifier, status: account.status, createdAt: account.createdAt ?? '2026-01-01T00:00:00.000Z', updatedAt: account.updatedAt ?? '2026-01-01T00:00:00.000Z' })
  const employeeById = (id) => state.accounts.find((account) => account.id === id && account.role === 'employee') ?? fail(404, 'notFound', 'No such employee.')
  const readSet = (id) => state.readBy.get(id) ?? state.readBy.set(id, new Set()).get(id)

  // ---- simulated processing: the pieces shared by the `process` control and the opt-in worker ----
  // The page gets the deterministic FIXTURE extraction (sample text, NOT the output of an AI model).
  function applyFixtureExtraction(page, generateId) {
    const elements = fixtureElements(page.pageNumber, generateId)
    page.processing = { status: 'succeeded', errorCode: null }
    page.originalExtraction = { elements: JSON.parse(JSON.stringify(elements)) }
    page.elements = elements
  }
  // The document-level end of a successful run: Ready for Review, the attempt, the notification for the owner.
  function completeProcessing(record) {
    record.workflow = { ...record.workflow, phase: 'completed', startedAt: record.workflow.startedAt ?? iso(), finishedAt: iso() }
    record.attempts.push({ id: nextId('att'), scope: 'document', pageNumber: null, attempt: record.attempts.length + 1, trigger: 'upload', status: 'succeeded', startedAt: record.workflow.startedAt, finishedAt: record.workflow.finishedAt, errorCode: null, actorId: null })
    state.notifications.push({ id: nextId('ntf'), type: 'processingCompleted', createdAt: iso(), ownerId: record.ownerId, documentId: record.id, documentName: record.name, params: {} })
    touch(record)
  }

  // ONE worker (never two at once), FIFO by `queuedAt`: it only ever looks at the OLDEST waiting document, which must have waited `startDelayMs`
  // (so Pending is visible) and it pauses while storage is full (decision 35). Pending -> Processing -> (page by page) -> Ready for Review.
  async function workerTick() {
    if (workerBusy || state.storageFull) return
    const generation = workerGeneration
    const next = [...state.documents.values()]
      .filter((doc) => !doc.deletedAt && doc.workflow.phase === 'pending')
      .sort((a, b) => a.workflow.queuedAt.localeCompare(b.workflow.queuedAt))[0]
    if (!next || now().getTime() - Date.parse(next.workflow.queuedAt) < autoProcess.startDelayMs) return
    workerBusy = true
    const record = next
    const superseded = () => generation !== workerGeneration || state.documents.get(record.id) !== record
    try {
      record.workflow = { ...record.workflow, phase: 'processing', startedAt: iso(), finishedAt: null }
      const generateId = createSequentialIdGenerator(1000)
      for (const page of record.snapshot.pages) {
        page.processing = { status: 'processing', errorCode: null }
        await sleep(autoProcess.perPageMs)
        if (superseded()) return
        if (record.deletedAt) break // moved to the recycle bin meanwhile: the work is cancelled (decision 45)
        applyFixtureExtraction(page, generateId)
      }
      if (superseded()) return
      if (record.deletedAt) {
        // Cancelled: back to waiting (with its original place in the queue) in case the Admin restores it; nothing was lost.
        record.workflow = { ...record.workflow, phase: 'pending', startedAt: null }
        for (const page of record.snapshot.pages) if (page.processing.status !== 'succeeded') page.processing = { status: 'notProcessed', errorCode: null }
        return
      }
      record.simulatedProcessing = true
      completeProcessing(record)
    } finally {
      if (generation === workerGeneration) workerBusy = false
    }
  }

  // ---- simulation controls (NOT part of the contract) ----
  const controls = {
    reset: () => reset(),
    'expire-access-tokens': () => state.accessTokens.clear(),
    'revoke-refresh': () => state.refreshTokens.clear(),
    // `operation` (optional, an operationId such as "acquireLock") limits the failure to that operation; without it the next request of any kind fails.
    'fail-next': ({ body }) => void (state.failNext = { status: body.status ?? 500, code: body.code ?? 'unknown', times: body.times ?? 1, operation: body.operation ?? null }),
    // M2: slows an operation down (`ms`, for `times` calls of `operation`) so a script can make answers arrive late / out of order.
    'delay-next': ({ body }) => void (state.delayNext = { operation: body.operation, ms: Number(body.ms) || 0, times: body.times ?? 1 }),
    // M2: the lock of a document ends without the holder asking (what the lease running out looks like to everybody else).
    'clear-lock': ({ body }) => void state.locks.delete(body.documentId),
    // M2: how often each lock operation was called since the last reset (a script checks that opening takes the lock ONCE).
    'reset-counters': () => void (state.operationCounts = {}),
    'advance-clock': ({ body }) => void (clockOffsetMs += Number(body.ms) || 0),
    'set-storage-full': ({ body }) => void (state.storageFull = body.full !== false),
    // Batch 1: scripts the simulated policy / validation / quality outcomes (queues; the last entry repeats), e.g.
    // { "validation": ["unavailable", "document"], "quality": [{ "outcome": "lowQuality", "issues": ["glare"] }], "policy": ["permitted", "internetAvailable"] }
    'capture-assist': ({ body }) => state.assist.set(body),
    'bump-revision': ({ body }) => touch(state.documents.get(body.documentId) ?? fail(404, 'notFound', 'No such document.')),
    'take-lock': ({ body }) => {
      const account = state.accounts.find((candidate) => candidate.id === body.userId) ?? fail(404, 'notFound', 'No such user.')
      state.locks.set(body.documentId, { holderId: account.id, holderName: account.displayName, acquiredAt: iso(), expiresAt: new Date(now().getTime() + leaseMs).toISOString() })
    },
    // Finishes the processing of a pending document (what the AI queue would do): every selected page gets its extraction.
    process({ body }) {
      const record = state.documents.get(body.documentId) ?? fail(404, 'notFound', 'No such document.')
      const generateId = createSequentialIdGenerator(1000)
      for (const page of record.snapshot.pages) applyFixtureExtraction(page, generateId)
      completeProcessing(record)
    },
    // A reprocessing result arrives for a queued page job: it becomes a CANDIDATE (decision 40), never a silent replacement.
    'complete-job'({ body }) {
      const job = state.jobs.find((candidate) => candidate.id === body.jobId) ?? fail(404, 'notFound', 'No such job.')
      const record = state.documents.get(job.documentId)
      record.candidates[job.pageNumber] = { attempt: job.attempt, receivedAt: iso(), elements: fixtureElements(job.pageNumber, createSequentialIdGenerator(10_000 + ++state.seq * 100)) } // ids are unique inside the document (Q-B3), whatever page and attempt
      state.jobs = state.jobs.filter((candidate) => candidate.id !== job.id)
      // A candidate is NOT page content: its arrival does not change the revision a session saves on (proposal for Q-B2, see
      // docs/api/questions.md). Accepting it does (acceptCandidate).
    },
  }

  // ---- HTTP plumbing ----
  function cors(request, response) {
    // The simulation controls are never offered to a web page: no CORS headers on them (see the Origin check in handle()).
    if (request.url?.startsWith('/__contract/')) return
    const origin = request.headers.origin
    if (origin) {
      response.setHeader('Access-Control-Allow-Origin', origin)
      response.setHeader('Access-Control-Allow-Credentials', 'true')
      response.setHeader('Vary', 'Origin')
      response.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Idempotency-Key')
      response.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
      response.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-AIDP-Page-Count, X-AIDP-Source-Pages, X-AIDP-Version')
    }
  }

  function send(response, status, body, extraHeaders = {}) {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body))
    response.writeHead(status, { ...(payload ? { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': payload.length } : {}), ...extraHeaders })
    response.end(payload)
  }

  const errorBody = (error) => ({ error: { code: error.code, message: error.message, ...(error.fields ? { fields: error.fields } : {}), ...(error.details ? { details: error.details } : {}), requestId: `req-${state.seq}` } })

  async function handle(request, response) {
    cors(request, response)
    if (autoProcess) response.setHeader('X-AIDP-Simulation', 'auto-process: simulated extraction (fixture text), not an AI model')
    const url = new URL(request.url, 'http://contract.local')
    if (request.method === 'OPTIONS') return void (response.writeHead(204), response.end())
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const rawBody = Buffer.concat(chunks)
    const isJson = (request.headers['content-type'] ?? '').includes('json')
    let body = null
    if (isJson && rawBody.length > 0) {
      try {
        body = JSON.parse(rawBody.toString('utf8'))
      } catch {
        return send(response, 400, errorBody(new HttpError(400, 'invalidInput', 'The body is not valid JSON.')))
      }
    }

    try {
      if (url.pathname.startsWith('/__contract/')) {
        // L5: the controls reset data and expire sessions. A browser always sends `Origin` on a cross-origin POST, so a page the
        // developer happens to visit can never drive them; tests and scripts (no Origin) can.
        if (request.headers.origin) fail(403, 'forbidden', 'The simulation controls are not available to web pages.')
        const name = url.pathname.slice('/__contract/'.length)
        if (!Object.hasOwn(controls, name)) fail(404, 'notFound', 'No such control.')
        const counted = { ...state.operationCounts } // as they were BEFORE this control (reset-counters answers with the counts it just cleared)
        await controls[name]({ body: body ?? {} })
        return send(response, 200, { ok: true, operationCounts: counted })
      }
      if (!url.pathname.startsWith(`${API_PREFIX}/`)) fail(404, 'notFound', 'Not an API path.')
      const path = url.pathname.slice(API_PREFIX.length)
      sweepGuests() // an expired guest session (or all of them, once guest mode is off) is ended and its data deleted before anything is answered
      const route = ROUTES.find((candidate) => candidate.method === request.method && candidate.pattern.test(path))
      if (!route) {
        const other = ROUTES.some((candidate) => candidate.pattern.test(path))
        fail(other ? 405 : 404, other ? 'invalidInput' : 'notFound', other ? 'Method not allowed.' : 'No such operation.')
      }
      state.operationCounts[route.operationId] = (state.operationCounts[route.operationId] ?? 0) + 1
      if (state.delayNext && state.delayNext.operation === route.operationId) {
        const { ms } = state.delayNext
        if (--state.delayNext.times <= 0) state.delayNext = null
        await new Promise((resolve) => setTimeout(resolve, ms))
      }
      if (state.failNext && route.role !== 'public' && (!state.failNext.operation || state.failNext.operation === route.operationId)) {
        const { status, code } = state.failNext
        if (--state.failNext.times <= 0) state.failNext = null
        fail(status, code, 'A simulated failure.')
      }
      const actor = route.role === 'public' || route.role === 'station' ? null : actorOf(request)
      if (route.role === 'admin' && !isAdmin(actor)) fail(403, 'forbidden', 'Admin only.')
      // Batch 2: default deny for a guest session: only the listed operations, and only on its own documents.
      if (actor?.role === 'guest' && !GUEST_OPERATIONS.has(route.operationId)) fail(403, 'forbidden', 'This operation is not available in a guest session.')
      if (!route.implemented) fail(501, 'unknown', `${route.operationId} is not implemented by the contract server.`)
      const match = route.pattern.exec(path)
      const params = Object.fromEntries(route.names.map((name, index) => [name, decodeURIComponent(match[index + 1])]))
      const result = await handlers[route.operationId]({ request, response, actor, params, query: url.searchParams, body, rawBody })
      if (result.raw) {
        response.writeHead(result.status, { 'Content-Type': result.contentType, 'Content-Length': result.raw.length })
        return void response.end(result.raw)
      }
      return send(response, result.status, result.body)
    } catch (error) {
      if (error instanceof HttpError) return send(response, error.status, errorBody(error))
      console.error(error)
      return send(response, 500, errorBody(new HttpError(500, 'unknown', 'The contract server failed.')))
    }
  }

  reset()
  const server = http.createServer((request, response) => {
    handle(request, response).catch((error) => {
      console.error(error)
      if (!response.headersSent) send(response, 500, errorBody(new HttpError(500, 'unknown', 'The contract server failed.')))
    })
  })

  return {
    server,
    reset,
    handlers,
    // Decision 53: the recorded enrollment / revocation / sign-in events (what the real Backend writes to its audit log).
    deviceEvents: () => state.deviceEvents.map((event) => ({ ...event })),
    // Batch 2: the content-free events of guest sessions, and how many sessions are alive.
    guestEvents: () => state.guestEvents.map((event) => ({ ...event })),
    guestSessionCount: () => state.guestSessions.size,
    // Starts listening on 127.0.0.1 (port 0 = any free port). Resolves { port, url, close }.
    listen: (port = 0) =>
      new Promise((resolve) => {
        server.listen(port, '127.0.0.1', () => {
          const address = server.address()
          resolve({
            port: address.port,
            url: `http://127.0.0.1:${address.port}${API_PREFIX}`,
            control: `http://127.0.0.1:${address.port}/__contract`,
            close: () => {
              stopWorker()
              return new Promise((done) => server.close(done))
            },
          })
        })
      }),
  }
}

// ---- command line ------------------------------------------------------------------------------------------------------
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const option = (name) => {
    const at = process.argv.indexOf(name)
    return at === -1 ? undefined : Number(process.argv[at + 1])
  }
  const port = option('--port') ?? 5301
  const auto = process.argv.includes('--auto-process')
  const contract = createContractServer({
    ...(option('--lease-ms') === undefined ? {} : { leaseMs: option('--lease-ms') }), // M2: a short lease lets a script watch it run out
    autoProcess: auto ? { ...(option('--auto-process-delay-ms') === undefined ? {} : { startDelayMs: option('--auto-process-delay-ms') }), ...(option('--auto-process-page-ms') === undefined ? {} : { perPageMs: option('--auto-process-page-ms') }) } : null,
  })
  contract.listen(port).then(({ url }) => {
    console.log(`AIDP contract server (development/testing only, NOT the backend) listening on ${url}`)
    console.log('Fixture accounts: employee / employee2 / admin (see scripts/contract-server/fixtures.mjs). Controls: /__contract/*')
    console.log('State is in memory: a restart loses every document, device enrollment and session.')
    if (auto) console.log(`--auto-process is ON: a SIMULATED single FIFO worker moves Pending -> Processing -> Ready for Review (waits ${option('--auto-process-delay-ms') ?? AUTO_PROCESS_DEFAULTS.startDelayMs} ms, then ${option('--auto-process-page-ms') ?? AUTO_PROCESS_DEFAULTS.perPageMs} ms per page). The extracted content is fixture sample text, NOT an AI result.`)
    else console.log('--auto-process is OFF (default): documents stay Pending until /__contract/process is called by a script.')
  })
}
