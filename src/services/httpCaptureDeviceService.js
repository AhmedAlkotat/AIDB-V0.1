// The HTTP adapter of the Admin's institutional device management (Decision 53; see captureDeviceService.js).
// PROPOSED CONTRACT, NOT AGREED (docs/api/openapi.draft.yaml, tag `capture-devices`; questions Q-A10 ... Q-A13 in
// docs/api/questions.md). It uses the ordinary desktop session of the signed-in Admin.
//
// The SERVER enforces that only the Admin calls these operations, that an enrollment code is random, single-use and short-lived,
// that it is stored only as a hash, and that revocation ends every credential and capture session of the device at once. This
// adapter only translates; nothing is simulated and a malformed answer is an error.

import { apiClient as defaultClient } from './apiClient.js'
import { toSystemError } from './apiErrors.js'
import { createCaller, expectBody, idSegment, isObject } from './httpSupport.js'
import { DEVICE_STATUS_LIST } from '../domain/captureDevice/captureDevice.js'

const optionalString = (value) => (typeof value === 'string' && value !== '' ? value : null)

// A device record as the screens use it, or null when the server sent something else.
export function toCaptureDevice(dto) {
  if (!isObject(dto) || typeof dto.id !== 'string' || dto.id === '' || !DEVICE_STATUS_LIST.includes(dto.status) || typeof dto.label !== 'string') return null
  return {
    id: dto.id,
    label: dto.label,
    assignedEmployeeId: optionalString(dto.assignedEmployeeId), // optional metadata only: never restricts who signs in
    assignedEmployeeName: optionalString(dto.assignedEmployeeName),
    status: dto.status,
    createdAt: optionalString(dto.createdAt),
    enrollmentExpiresAt: optionalString(dto.enrollmentExpiresAt),
    enrolledAt: optionalString(dto.enrolledAt),
    revokedAt: optionalString(dto.revokedAt),
    lastUsedAt: optionalString(dto.lastUsedAt),
    replacesDeviceId: optionalString(dto.replacesDeviceId),
  }
}

// { code, expiresAt } — shown to the Admin ONCE; never stored by the frontend.
function toEnrollment(dto) {
  if (!isObject(dto) || typeof dto.code !== 'string' || dto.code === '' || typeof dto.expiresAt !== 'string') return null
  return { code: dto.code, expiresAt: dto.expiresAt }
}

function readIssued(body, what) {
  expectBody(body, (value) => isObject(value) && toCaptureDevice(value.device) && toEnrollment(value.enrollment), what)
  return { device: toCaptureDevice(body.device), enrollment: toEnrollment(body.enrollment) }
}

export function createHttpCaptureDeviceService({ client = defaultClient } = {}) {
  const call = createCaller(toSystemError)

  return {
    isMock: false,

    listDevices: async ({ signal } = {}) => {
      const body = await call(() => client.get('/capture-devices', { signal }))
      expectBody(body, Array.isArray, 'device list')
      return body.map(toCaptureDevice).filter(Boolean)
    },

    createEnrollment: async ({ label, assignedEmployeeId = null } = {}) => {
      const body = await call(() => client.post('/capture-devices', { label, assignedEmployeeId }))
      return readIssued(body, 'enrollment answer')
    },

    revokeDevice: async (deviceId) => {
      const body = await call(() => client.post(`/capture-devices/${idSegment(deviceId)}/revoke`))
      const device = toCaptureDevice(body)
      expectBody(device, Boolean, 'revocation answer')
      return device
    },

    replaceDevice: async (deviceId, { label } = {}) => {
      const body = await call(() => client.post(`/capture-devices/${idSegment(deviceId)}/replace`, label === undefined ? {} : { label }))
      const issued = readIssued(body, 'replacement answer')
      const revokedDevice = toCaptureDevice(body.revokedDevice)
      expectBody(revokedDevice, Boolean, 'replacement answer')
      return { revokedDevice, ...issued }
    },
  }
}
