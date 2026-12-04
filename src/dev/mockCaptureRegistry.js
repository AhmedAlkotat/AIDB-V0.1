// DEVELOPMENT-ONLY simulation of what the SERVER keeps for Decision 53 (institutional capture stations): the device records,
// the one-time enrollment codes, the device credentials, the restricted capture sessions and the submission keys.
//
// Like the rest of src/dev/ it is reachable only through `import.meta.env.DEV` branches and is not part of production bundles.
// NOTHING here is secure and none of it is the proposed production design:
//   - it lives in this browser TAB's sessionStorage (one tab = one simulated server AND one simulated phone), so a reload keeps it
//     during development and closing the tab forgets it;
//   - codes and credentials are kept in plain text (a real server stores only hashes and gives the device credential to the
//     browser as an HttpOnly cookie the page cannot read, see docs/decision-53-capture-stations.md);
//   - the "device credential" the simulated station holds is an ordinary sessionStorage value (see mockCaptureStationService.js).
// Mock authorization is NOT production security.

import { DEVICE_STATUS, ENROLLMENT_CODE_TTL_MINUTES, generateEnrollmentCode } from '../domain/captureDevice/captureDevice.js'

export const MOCK_CAPTURE_REGISTRY_KEY = 'aidp.dev.mockCaptureRegistry'

const emptyState = () => ({ seq: 0, devices: [], codes: {}, credentials: {}, sessions: {}, submissions: {} })

const randomToken = (prefix) => {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(24))
  return `${prefix}-${[...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`
}

// `storage`: sessionStorage by default (none in tests). `now` and `newCode` are injectable for tests.
export function createMockCaptureRegistry({ storage = globalThis.sessionStorage, now = () => new Date(), newCode = () => generateEnrollmentCode(), ttlMinutes = ENROLLMENT_CODE_TTL_MINUTES } = {}) {
  let state = null

  function load() {
    if (state) return state
    try {
      const parsed = JSON.parse(storage?.getItem(MOCK_CAPTURE_REGISTRY_KEY) ?? 'null')
      if (parsed && Array.isArray(parsed.devices)) state = { ...emptyState(), ...parsed }
    } catch {
      // unreadable: start empty
    }
    state ??= emptyState()
    return state
  }

  function save() {
    try {
      storage?.setItem(MOCK_CAPTURE_REGISTRY_KEY, JSON.stringify(state))
    } catch {
      // storage unavailable: the simulation lives in memory only
    }
  }

  const iso = () => now().toISOString()
  const find = (deviceId) => load().devices.find((device) => device.id === deviceId) ?? null

  // An unused code that has passed its expiry stops working; the record shows it as expired.
  function refreshExpiry() {
    const at = now().getTime()
    for (const device of load().devices) {
      if (device.status === DEVICE_STATUS.pending && new Date(device.enrollmentExpiresAt).getTime() <= at) {
        device.status = DEVICE_STATUS.enrollmentExpired
        for (const [code, id] of Object.entries(state.codes)) if (id === device.id) delete state.codes[code]
      }
    }
  }

  // Every session and unused code of a device stops working at once. The credential stays KNOWN (so the station can be told
  // "revoked" rather than "not enrolled"), but it authorizes nothing: every operation checks the device's status.
  function cutOff(device) {
    for (const [code, id] of Object.entries(state.codes)) if (id === device.id) delete state.codes[code]
    for (const [token, session] of Object.entries(state.sessions)) if (session.deviceId === device.id) delete state.sessions[token]
  }

  function issueCode(device) {
    const code = newCode()
    const expiresAt = new Date(now().getTime() + ttlMinutes * 60_000).toISOString()
    state.codes[code] = device.id
    device.enrollmentExpiresAt = expiresAt
    return { code, expiresAt }
  }

  // The Admin's view of a record: never a code or a credential.
  const publicDevice = (device) => ({
    id: device.id,
    label: device.label,
    assignedEmployeeId: device.assignedEmployeeId,
    status: device.status,
    createdAt: device.createdAt,
    enrollmentExpiresAt: device.status === DEVICE_STATUS.pending || device.status === DEVICE_STATUS.enrollmentExpired ? device.enrollmentExpiresAt : null,
    enrolledAt: device.enrolledAt,
    revokedAt: device.revokedAt,
    lastUsedAt: device.lastUsedAt,
    replacesDeviceId: device.replacesDeviceId,
  })

  return {
    reset() {
      state = emptyState()
      save()
    },

    list() {
      refreshExpiry()
      save()
      return state.devices.map(publicDevice)
    },

    get(deviceId) {
      refreshExpiry()
      const device = find(deviceId)
      return device ? publicDevice(device) : null
    },

    // Devices are authorized for the INSTITUTION (Decision 53 as amended): `assignedEmployeeId` is optional administrative metadata
    // ("usually used by") and never restricts who may sign in.
    createEnrollment({ assignedEmployeeId = null, label, replacesDeviceId = null }) {
      load()
      state.seq += 1
      const device = { id: `dev-${state.seq}`, label, assignedEmployeeId, status: DEVICE_STATUS.pending, createdAt: iso(), enrollmentExpiresAt: null, enrolledAt: null, revokedAt: null, lastUsedAt: null, replacesDeviceId }
      state.devices.push(device)
      const enrollment = issueCode(device)
      save()
      return { device: publicDevice(device), enrollment }
    },

    revoke(deviceId) {
      refreshExpiry()
      const device = find(deviceId)
      if (!device) return null
      cutOff(device)
      device.status = DEVICE_STATUS.revoked
      device.revokedAt ??= iso()
      save()
      return publicDevice(device)
    },

    // The code is single-use: it is deleted the moment it succeeds. Unknown, used and expired codes are refused alike.
    enroll(rawCode) {
      refreshExpiry()
      const deviceId = state.codes[rawCode]
      const device = deviceId ? find(deviceId) : null
      if (!device || device.status !== DEVICE_STATUS.pending) {
        save()
        return null
      }
      delete state.codes[rawCode]
      const credential = randomToken('mockdev')
      state.credentials[credential] = device.id
      device.status = DEVICE_STATUS.active
      device.enrolledAt = iso()
      save()
      return { credential, device: publicDevice(device) }
    },

    // The device a credential belongs to (whatever its status), or null for an unknown credential.
    deviceForCredential(credential) {
      refreshExpiry()
      const deviceId = credential ? state.credentials[credential] : null
      return deviceId ? publicDevice(find(deviceId)) : null
    },

    touch(deviceId) {
      const device = find(deviceId)
      if (device) device.lastUsedAt = iso()
      save()
    },

    openSession({ deviceId, userId }) {
      load()
      const token = randomToken('mockcap')
      state.sessions[token] = { deviceId, userId, issuedAt: iso() }
      save()
      return token
    },
    sessionFor(token) {
      return token ? (load().sessions[token] ?? null) : null
    },
    closeSession(token) {
      if (token && load().sessions[token]) {
        delete state.sessions[token]
        save()
      }
    },
    closeSessionsOfUser(userId) {
      for (const [token, session] of Object.entries(load().sessions)) if (session.userId === userId) delete state.sessions[token]
      save()
    },

    findSubmission(userId, key) {
      return load().submissions[`${userId}:${key}`] ?? null
    },
    saveSubmission(userId, key, record) {
      load().submissions[`${userId}:${key}`] = record
      save()
    },
  }
}

let shared = null

// The registry the whole development session shares (created on first use).
export function getMockCaptureRegistry() {
  shared ??= createMockCaptureRegistry()
  return shared
}
