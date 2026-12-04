// The HTTP adapter of the institutional capture station (Decision 53; see captureStationService.js). PROPOSED CONTRACT,
// NOT AGREED (docs/api/openapi.draft.yaml, tag `capture-station`; questions Q-A10 ... Q-A13 and Q-B13 in docs/api/questions.md).
//
// Session model implemented (a PROPOSAL the Backend has not confirmed), deliberately SEPARATE from the desktop session:
//   - the device credential is an HttpOnly cookie the server sets when the one-time enrollment code is accepted
//     (proposed: `aidp_device`, Secure, SameSite=Strict, Path=/api/v1/capture-station). JavaScript never sees it;
//   - signing in returns a CAPTURE-SCOPED access token, kept in THIS adapter's memory only (never in localStorage,
//     sessionStorage, a cookie written by the page, a log or an error) and sent only to /capture-station/* operations; its
//     refresh token is another HttpOnly cookie scoped to the same path (proposed: `aidp_capture_refresh`);
//   - this adapter has its OWN API client: the desktop client's token, refresh handler and 401 handling are never touched, so a
//     capture session can never become (or be exchanged for) a desktop session in this code. The SERVER must enforce the same:
//     a capture token is refused by every operation outside /capture-station/, and the desktop refresh never accepts the capture
//     cookie.
// What this adapter never does: accept a credential locally, report a submission before the server acknowledged it, choose the
// document owner (the server derives it from the session), or fall back to a simulation.

import { createApiClient, UPLOAD_TIMEOUT_MS } from './apiClient.js'
import { CAPTURE_ERROR, CaptureError, toCaptureError } from './captureErrors.js'
import { isCancellation, isObject } from './httpSupport.js'
import { getApiBaseUrl } from './serviceMode.js'
import { SYSTEM_ERROR } from './systemErrors.js'
import { normalizeEnrollmentCode } from '../domain/captureDevice/captureDevice.js'

const invalid = (what) => new CaptureError(SYSTEM_ERROR.unknown, { message: `The server sent an unexpected ${what}.` })

function toDevice(dto) {
  if (!isObject(dto) || typeof dto.id !== 'string' || dto.id === '' || typeof dto.label !== 'string' || typeof dto.status !== 'string') return null
  return { id: dto.id, label: dto.label, status: dto.status }
}

function toUser(dto) {
  if (!isObject(dto) || typeof dto.id !== 'string' || dto.id === '' || typeof dto.displayName !== 'string') return null
  return { id: dto.id, displayName: dto.displayName } // no role: a capture session has one fixed, restricted permission set
}

function pageForm(image, pageNumber) {
  if (!(image instanceof Blob)) throw new CaptureError(SYSTEM_ERROR.invalidInput, { fields: { image: 'required' } })
  const form = new FormData()
  form.append('image', image, `page-${Number(pageNumber) || 1}.jpg`)
  form.append('pageNumber', String(Number(pageNumber) || 1))
  return form
}

// `fetchImpl` and `baseUrl` exist for tests; `createClient` for tests that need to observe the client itself.
// Batch 1 (PROPOSED): how long one page check may take before the employee is offered a retry. Nothing is retried automatically.
export const ASSIST_TIMEOUT_MS = 20_000
export const POLICY_TIMEOUT_MS = 8_000

export function createHttpCaptureStationService({ baseUrl, fetchImpl, createClient = createApiClient } = {}) {
  let accessToken = null // in memory only
  let knownUserId = null
  let client = null
  let refreshing = null

  const clearToken = () => {
    accessToken = null
  }

  // A session answer is { accessToken, expiresIn, user, device }; nothing is accepted without a token.
  function adopt(body, { expectedUserId = null } = {}) {
    const user = toUser(body?.user)
    const device = toDevice(body?.device)
    if (!isObject(body) || typeof body.accessToken !== 'string' || body.accessToken === '' || !user || !device) throw invalid('session')
    if (expectedUserId !== null && user.id !== expectedUserId) {
      clearToken()
      return null // never continue as somebody else
    }
    accessToken = body.accessToken
    knownUserId = user.id
    return { user, device }
  }

  // One attempt to renew the capture session from its refresh cookie: the session, null when there is none, or a rejection when
  // the server could not be asked (so "unreachable" is never mistaken for "signed out").
  async function exchangeRefreshCookie({ signal, expectedUserId = null } = {}) {
    try {
      const body = await api().post('/capture-station/refresh', undefined, { skipAuth: true, handleUnauthorized: false, signal })
      return adopt(body, { expectedUserId })
    } catch (error) {
      if (isCancellation(error)) throw error
      const mapped = toCaptureError(error)
      if (mapped.code === SYSTEM_ERROR.unauthenticated) {
        clearToken()
        return null
      }
      throw mapped
    }
  }

  function silentRefresh() {
    refreshing ??= exchangeRefreshCookie({ expectedUserId: knownUserId })
      .then((session) => session !== null)
      .catch(() => false)
      .finally(() => {
        refreshing = null
      })
    return refreshing
  }

  function api() {
    client ??= createClient({
      baseUrl: baseUrl ?? getApiBaseUrl(),
      getAccessToken: () => accessToken,
      refreshSession: silentRefresh,
      onUnauthorized: clearToken, // the store learns it from the failed call (CaptureError unauthenticated)
      credentials: 'include',
      ...(fetchImpl ? { fetchImpl } : {}),
    })
    return client
  }

  async function call(operation) {
    try {
      return await operation()
    } catch (error) {
      if (isCancellation(error)) throw error
      throw toCaptureError(error)
    }
  }

  return {
    isMock: false,

    // { status: 'active' | 'revoked' | 'notEnrolled', device }. Uses only the device cookie (no session needed).
    async getDeviceStatus({ signal } = {}) {
      try {
        const body = await api().get('/capture-station/device', { skipAuth: true, handleUnauthorized: false, signal })
        const device = toDevice(body?.device)
        if (!device) throw invalid('device status')
        return { status: device.status === 'active' ? 'active' : 'revoked', device }
      } catch (error) {
        if (isCancellation(error)) throw error
        const mapped = toCaptureError(error)
        if (mapped.code === CAPTURE_ERROR.deviceNotEnrolled) return { status: 'notEnrolled', device: null }
        if (mapped.code === CAPTURE_ERROR.deviceRevoked) return { status: 'revoked', device: null }
        throw mapped
      }
    },

    // The one-time enrollment: the server answers with the device and sets the device cookie.
    async enrollDevice({ code } = {}) {
      clearToken()
      knownUserId = null
      const body = await call(() => api().post('/capture-station/enroll', { enrollmentCode: normalizeEnrollmentCode(code) }, { skipAuth: true, handleUnauthorized: false }))
      const device = toDevice(body?.device)
      if (!device) throw invalid('enrollment answer')
      return { device }
    },

    // The employee's existing AIDP account; the server also checks the device cookie and the assignment.
    async login({ identifier, password } = {}) {
      clearToken()
      try {
        const body = await api().post('/capture-station/login', { identifier, password }, { skipAuth: true, handleUnauthorized: false })
        return adopt(body)
      } catch (error) {
        clearToken()
        if (error instanceof CaptureError) throw error
        const mapped = toCaptureError(error)
        // Without an error envelope a 401 on THIS request means wrong credentials, not "session over".
        throw mapped.code === SYSTEM_ERROR.unauthenticated ? new CaptureError('invalidCredentials') : mapped
      }
    },

    async restoreSession({ signal } = {}) {
      return exchangeRefreshCookie({ signal })
    },

    // Ends locally at once and always; the server is told (it revokes the capture refresh cookie). Needs no valid access token.
    async logout() {
      clearToken()
      knownUserId = null
      try {
        await api().post('/capture-station/logout', undefined, { skipAuth: true, handleUnauthorized: false })
      } catch {
        // nothing more to do: the local session is gone
      }
    },

    async getConfig({ signal } = {}) {
      const body = await call(() => api().get('/capture-station/config', { signal }))
      if (!isObject(body) || !Number.isFinite(body.maxFileSizeMb) || !Number.isInteger(body.maxSelectedPages)) throw invalid('configuration')
      return { maxFileSizeMb: body.maxFileSizeMb, maxSelectedPages: body.maxSelectedPages, uploadsAvailable: body.uploadsAvailable !== false, reason: typeof body.reason === 'string' ? body.reason : null }
    },

    // Batch 1 (PROPOSED, docs/capture-assist-integration-contract.md). The capture policy: { status, evaluatedBy, validForSeconds }.
    // The answer is returned as the server sent it; the policy monitor validates it (anything unexpected is "unknown", i.e. blocked).
    async getCapturePolicy({ signal } = {}) {
      return call(() => api().get('/capture-station/policy', { timeoutMs: POLICY_TIMEOUT_MS, signal }))
    },

    // The corrected page image (a JPEG Blob) is sent for this check ONLY: the server must not store it (privacy). The answers are
    // validated by the caller (captureAssist.js); a failure of any kind is never a rejection of the page.
    async validatePage({ image, pageNumber, signal } = {}) {
      return call(() => api().post('/capture-station/pages/validate', pageForm(image, pageNumber), { timeoutMs: ASSIST_TIMEOUT_MS, signal }))
    },

    async assessPageQuality({ image, pageNumber, signal } = {}) {
      return call(() => api().post('/capture-station/pages/assess-quality', pageForm(image, pageNumber), { timeoutMs: ASSIST_TIMEOUT_MS, signal }))
    },

    // The whole PDF and the selected pages (the same request as a desktop upload) with the submission's idempotency key: a retry
    // of the SAME document sends the SAME key, so the server registers it once. `captureAssessment` is an ADVISORY summary of the page
    // checks (PROPOSED): the server must not use it for authorization or validation.
    async submitDocument({ request, submissionId, captureAssessment = null, signal } = {}) {
      if (!(request?.file instanceof Blob) || !Array.isArray(request?.pageSelection?.pages)) throw new CaptureError(SYSTEM_ERROR.invalidInput, { fields: { file: 'required' } })
      const form = new FormData()
      form.append('file', request.file, request.fileName ?? request.file.name ?? 'scan.pdf')
      form.append('selectedPages', JSON.stringify(request.pageSelection.pages))
      if (captureAssessment) form.append('captureAssessment', JSON.stringify(captureAssessment))
      const body = await call(() => api().post('/capture-station/documents', form, { headers: { 'Idempotency-Key': submissionId }, timeoutMs: UPLOAD_TIMEOUT_MS, signal }))
      if (!isObject(body) || typeof body.documentId !== 'string' || body.documentId === '') throw invalid('submission answer')
      return {
        submissionId: typeof body.submissionId === 'string' ? body.submissionId : submissionId,
        documentId: body.documentId,
        queuePosition: Number.isInteger(body.queuePosition) ? body.queuePosition : null,
        receivedAt: typeof body.receivedAt === 'string' ? body.receivedAt : null,
        duplicate: body.duplicate === true,
        acknowledgedBy: 'server',
      }
    },
  }
}
