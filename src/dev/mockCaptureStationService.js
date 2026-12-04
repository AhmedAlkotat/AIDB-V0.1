// DEVELOPMENT-ONLY simulation of the institutional capture station's server side (Decision 53; see
// services/captureStationService.js for the interface). It plays BOTH roles a development tab needs:
//   - the browser's side: it keeps the simulated device credential and the simulated capture-session token in this tab's
//     sessionStorage (in production the device credential is an HttpOnly cookie the page cannot read and the access token lives
//     in memory only; see docs/decision-53-capture-stations.md);
//   - the server's side: on EVERY operation it checks the device (enrolled, not revoked) AND the restricted capture session
//     (valid, for ANY active employee: devices belong to the institution), derives the document owner from the session (never from the
//     request), refuses a reused submission key with a different file, and registers through the SAME simulated workflow and
//     FIFO queue as a desktop upload (one record, no copy for the Admin).
// The acknowledgement it returns is marked `acknowledgedBy: 'mock'`: it is NOT a server acknowledgement. Mock authorization is
// NOT production security. Nothing here is part of production bundles.

import { POLICY_STATUS } from '../domain/captureAssist/captureAssist.js'
import { createScenarioQueues, simulatePolicy, simulateQuality, simulateValidation, SIMULATED_FAILURE } from '../domain/captureAssist/simulation.js'
import { createSubmissionId, isSubmissionId, normalizeEnrollmentCode, submissionFingerprint, DEVICE_STATUS } from '../domain/captureDevice/captureDevice.js'
import { EMPLOYEE_STATUS } from '../domain/employee/employee.js'
import { normalizeSettings } from '../domain/settings/settings.js'
import { CAPTURE_ERROR, CaptureError } from '../services/captureErrors.js'
import { SYSTEM_ERROR } from '../services/systemErrors.js'
import { USER_ROLES } from '../constants/roles.js'
import { getMockCaptureRegistry } from './mockCaptureRegistry.js'
import { getMockContext } from './mockContext.js'
import { createMockDocumentWorkflowService } from './mockDocumentWorkflowService.js'

export const MOCK_DEVICE_CREDENTIAL_KEY = 'aidp.dev.mockDeviceCredential'
export const MOCK_CAPTURE_SESSION_KEY = 'aidp.dev.mockCaptureSession'
// Batch 1: the scripted outcomes of the simulated policy / validation / quality (src/domain/captureAssist/simulation.js), read once when the
// service is created (a development tool or a browser check sets it before the page loads).
export const MOCK_CAPTURE_ASSIST_KEY = 'aidp.dev.mockCaptureAssist'

function readScenario(text) {
  try {
    const parsed = text ? JSON.parse(text) : {}
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

const wait = (ms) => (ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve())

export function createMockCaptureStationService({
  context = getMockContext(),
  registry = getMockCaptureRegistry(),
  workflow = null,
  storage = globalThis.sessionStorage,
  latencyMs = context.latencyMs,
} = {}) {
  // The station tab's own simulated workflow (same shared mock context, documents and settings as the desktop simulation).
  let ownWorkflow = workflow
  const server = () => (ownWorkflow ??= createMockDocumentWorkflowService({ context, engineOptions: { startDelayMs: 600 } })).serverSide

  const read = (key) => {
    try {
      return storage?.getItem(key) ?? null
    } catch {
      return null
    }
  }
  const write = (key, value) => {
    try {
      if (value === null) storage?.removeItem(key)
      else storage?.setItem(key, value)
    } catch {
      // storage unavailable: the simulation lives in memory only
    }
  }

  // Batch 1: deterministic SIMULATED answers (never a real classification; every answer says `evaluatedBy: 'simulation'`).
  const scenario = createScenarioQueues(readScenario(read(MOCK_CAPTURE_ASSIST_KEY)))
  function failWith(kind) {
    if (kind === SIMULATED_FAILURE.timeout) throw new CaptureError(SYSTEM_ERROR.network) // what the client's own time limit produces
    throw new CaptureError(CAPTURE_ERROR.assistUnavailable)
  }
  // The simulated server enforces the policy on every page check, as the real one must (a prohibited or unknown policy refuses the call).
  function requirePermittedPolicy(device, account, operation) {
    const entry = scenario.current('policy')
    if (entry.value === POLICY_STATUS.permitted) return
    // Approved: every refusal is audited (who, which device, why, when) — never an image, text, credential or document data.
    if (entry.value === POLICY_STATUS.internetAvailable) {
      auditPolicyRefusal(device, account, POLICY_STATUS.internetAvailable, operation)
      throw new CaptureError(CAPTURE_ERROR.capturePolicyDenied)
    }
    if (entry.value === POLICY_STATUS.deviceRevoked) {
      auditPolicyRefusal(device, account, POLICY_STATUS.deviceRevoked, operation)
      throw new CaptureError(CAPTURE_ERROR.deviceRevoked)
    }
    auditPolicyRefusal(device, account, POLICY_STATUS.unknown, operation)
    throw new CaptureError(CAPTURE_ERROR.capturePolicyUnknown)
  }
  const requireImage = (image) => {
    if (!(image instanceof Blob) || image.size === 0) throw new CaptureError(SYSTEM_ERROR.invalidInput, { fields: { image: 'required' } })
  }

  const accountOf = (userId) => context.accountStore.findById(userId)
  const publicUser = (account) => ({ id: account.id, displayName: account.displayName })
  const publicDevice = (device) => ({ id: device.id, label: device.label, status: device.status })
  // Every capture event names BOTH the authenticated employee (actor) and the institutional device (subject: label and id).
  const deviceSubject = (device) => `${device.label} [${device.id}]`
  const audit = (action, actor, subject, outcome = 'success') => context.recordAudit({ category: 'authentication', action, actor, subject, outcome })
  // A capture-policy refusal (approved): subject = device (label and id), reason and the operation refused. The audit configuration decides
  // whether it is kept (context.recordAudit applies the per-category switch; the retention period applies as to every entry).
  const auditPolicyRefusal = (device, account, reason, operation) => audit('capturePolicyRefused', publicUser(account), `${deviceSubject(device)} | reason: ${reason} | ${operation}`, 'failure')
  // The 20 s policy poll would repeat the same refusal; it is recorded once per employee+device+reason until a `permitted` answer clears it.
  const refusedPolls = new Map()

  // ---- the simulated server's checks ----
  function requireDevice() {
    const device = registry.deviceForCredential(read(MOCK_DEVICE_CREDENTIAL_KEY))
    if (!device) throw new CaptureError(CAPTURE_ERROR.deviceNotEnrolled)
    if (device.status !== DEVICE_STATUS.active) throw new CaptureError(CAPTURE_ERROR.deviceRevoked)
    return device
  }
  function requireSession(device) {
    const session = registry.sessionFor(read(MOCK_CAPTURE_SESSION_KEY))
    if (!session || session.deviceId !== device.id) throw new CaptureError(SYSTEM_ERROR.unauthenticated)
    const account = accountOf(session.userId)
    if (!account || account.status !== EMPLOYEE_STATUS.active) {
      registry.closeSession(read(MOCK_CAPTURE_SESSION_KEY))
      throw new CaptureError(SYSTEM_ERROR.unauthenticated)
    }
    return account
  }
  async function run(operation) {
    await wait(latencyMs)
    return operation()
  }

  return {
    isMock: true,

    // { status: 'active' | 'revoked' | 'notEnrolled', device: { id, label, status } | null }
    getDeviceStatus: () =>
      run(() => {
        const device = registry.deviceForCredential(read(MOCK_DEVICE_CREDENTIAL_KEY))
        if (!device) return { status: 'notEnrolled', device: null }
        return { status: device.status === DEVICE_STATUS.active ? 'active' : 'revoked', device: publicDevice(device) }
      }),

    enrollDevice: ({ code } = {}) =>
      run(() => {
        const result = registry.enroll(normalizeEnrollmentCode(code))
        if (!result) {
          audit('deviceEnrollmentRejected', null, 'enrollment', 'failure') // never the code itself
          throw new CaptureError(CAPTURE_ERROR.enrollmentCodeInvalid)
        }
        write(MOCK_DEVICE_CREDENTIAL_KEY, result.credential)
        write(MOCK_CAPTURE_SESSION_KEY, null)
        audit('deviceEnrolled', null, deviceSubject(result.device))
        return { device: publicDevice(result.device) }
      }),

    login: ({ identifier, password } = {}) =>
      run(() => {
        const device = requireDevice()
        if (!String(identifier ?? '').trim() || !String(password ?? '')) throw new CaptureError('missingFields', { fields: { identifier: 'required', password: 'required' } })
        const account = context.accountStore.findByIdentifier(identifier)
        const attempted = String(identifier ?? '').trim().slice(0, 64)
        if (!account || account.password !== password) {
          audit('captureLoginFailed', null, `${attempted} @ ${deviceSubject(device)}`, 'failure')
          throw new CaptureError('invalidCredentials')
        }
        if (account.status !== EMPLOYEE_STATUS.active) {
          audit('captureLoginFailed', publicUser(account), deviceSubject(device), 'failure')
          throw new CaptureError('accountDisabled')
        }
        // ANY active employee may sign in on ANY approved device (Decision 53 as amended): the device's optional assignment is
        // never checked. Only employee accounts open capture sessions (the Admin works in the desktop application).
        if (account.role !== USER_ROLES.employee) {
          audit('captureLoginFailed', publicUser(account), deviceSubject(device), 'failure')
          throw new CaptureError(SYSTEM_ERROR.forbidden)
        }
        // Account switching: a new sign-in replaces whatever session this browser held (the previous employee's session ends).
        registry.closeSession(read(MOCK_CAPTURE_SESSION_KEY))
        write(MOCK_CAPTURE_SESSION_KEY, registry.openSession({ deviceId: device.id, userId: account.id }))
        registry.touch(device.id)
        audit('captureLoginSucceeded', publicUser(account), deviceSubject(device))
        return { user: publicUser(account), device: publicDevice(device) }
      }),

    // The session of this tab, or null. A revoked device or an ended session is "no session", never a desktop session.
    restoreSession: () =>
      run(() => {
        const device = requireDevice()
        const token = read(MOCK_CAPTURE_SESSION_KEY)
        if (!registry.sessionFor(token)) return null
        try {
          return { user: publicUser(requireSession(device)), device: publicDevice(device) }
        } catch (error) {
          if (error.code === SYSTEM_ERROR.unauthenticated) return null
          throw error
        }
      }),

    // Always ends locally; the simulated server forgets the session.
    async logout() {
      const token = read(MOCK_CAPTURE_SESSION_KEY)
      const session = registry.sessionFor(token)
      const device = session ? registry.get(session.deviceId) : null
      const account = session ? accountOf(session.userId) : null
      registry.closeSession(token)
      write(MOCK_CAPTURE_SESSION_KEY, null)
      if (account && device) audit('captureSignedOut', publicUser(account), deviceSubject(device))
      await wait(latencyMs)
    },

    // The minimum the station needs: the Admin's limits (same semantics as the upload page) and whether uploads are possible.
    getConfig: () =>
      run(() => {
        const device = requireDevice()
        requireSession(device)
        const limits = normalizeSettings(context.system.read().settings).uploads
        const reason = server().storageAnswer(0)
        return { maxFileSizeMb: limits.maxFileSizeMb, maxSelectedPages: limits.maxSelectedPages, uploadsAvailable: reason === null, reason }
      }),

    // ---- Batch 1 (PROPOSED contract: docs/capture-assist-integration-contract.md). ALL OF THIS IS SIMULATED. ----
    // { status, evaluatedBy: 'simulation', validForSeconds } — or a failure, as scripted.
    getCapturePolicy: () =>
      run(() => {
        const device = requireDevice()
        const account = requireSession(device)
        const outcome = simulatePolicy(scenario.next('policy'))
        if (outcome.failure === SIMULATED_FAILURE.timeout) throw new CaptureError(SYSTEM_ERROR.network) // nothing was determined: nothing to record
        const mark = `${device.id}:${account.id}`
        const refusal = outcome.failure ? POLICY_STATUS.unknown : outcome.answer.status
        if (refusal === POLICY_STATUS.permitted) refusedPolls.delete(mark)
        else if (refusedPolls.get(mark) !== refusal) {
          refusedPolls.set(mark, refusal)
          auditPolicyRefusal(device, account, refusal, 'policyCheck')
        }
        if (outcome.failure) throw new CaptureError(CAPTURE_ERROR.capturePolicyUnknown)
        if (outcome.answer.status === POLICY_STATUS.deviceRevoked) throw new CaptureError(CAPTURE_ERROR.deviceRevoked)
        return outcome.answer
      }),

    validatePage: ({ image } = {}) =>
      run(() => {
        const device = requireDevice()
        const account = requireSession(device)
        requireImage(image)
        requirePermittedPolicy(device, account, 'validatePage')
        const outcome = simulateValidation(scenario.next('validation'))
        return outcome.failure ? failWith(outcome.failure) : outcome.answer
      }),

    assessPageQuality: ({ image } = {}) =>
      run(() => {
        const device = requireDevice()
        const account = requireSession(device)
        requireImage(image)
        requirePermittedPolicy(device, account, 'assessPageQuality')
        const outcome = simulateQuality(scenario.next('quality'))
        return outcome.failure ? failWith(outcome.failure) : outcome.answer
      }),

    // `request` is a processing request (services/documentProcessingService.js: the whole PDF, the selected pages separately).
    submitDocument: ({ request, submissionId } = {}) =>
      run(() => {
        const device = requireDevice()
        const account = requireSession(device)
        requirePermittedPolicy(device, account, 'submitDocument')
        if (!isSubmissionId(submissionId)) throw new CaptureError(SYSTEM_ERROR.invalidInput, { fields: { submissionId: 'invalid' } })
        if (request?.mimeType !== 'application/pdf') throw new CaptureError('unsupportedFileType')
        const fingerprint = submissionFingerprint({ fileName: request.fileName, fileSize: request.fileSize, mimeType: request.mimeType, selectedPages: request.pageSelection?.pages })
        const previous = registry.findSubmission(account.id, submissionId)
        if (previous) {
          if (previous.fingerprint !== fingerprint) throw new CaptureError(CAPTURE_ERROR.idempotencyConflict)
          return { ...previous.answer, duplicate: true }
        }
        // The owner is the authenticated employee of THIS session; nothing in the request can choose it.
        const actor = { id: account.id, displayName: account.displayName, role: account.role }
        let registered
        try {
          registered = server().registerFor(actor, request, { auditSubject: `${request.fileName} @ ${deviceSubject(device)}` })
        } catch (error) {
          throw new CaptureError(error?.code ?? SYSTEM_ERROR.unknown)
        }
        const answer = { submissionId, documentId: registered.documentId, queuePosition: registered.queuePosition ?? null, receivedAt: context.now().toISOString(), duplicate: false, acknowledgedBy: 'mock' }
        registry.saveSubmission(account.id, submissionId, { fingerprint, answer })
        registry.touch(device.id)
        return answer
      }),

    // For tests and the labelled development tools only.
    dev: Object.freeze({
      newSubmissionId: () => createSubmissionId(),
      // Scripts the simulated policy / validation / quality outcomes, e.g. { validation: ['unavailable', 'document'] }.
      setAssistScenario: (next) => scenario.set(next),
      forgetDevice: () => {
        write(MOCK_DEVICE_CREDENTIAL_KEY, null)
        write(MOCK_CAPTURE_SESSION_KEY, null)
      },
    }),
  }
}
