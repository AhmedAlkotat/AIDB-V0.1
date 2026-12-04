// Decision 53 — the state of the institutional capture station: device, restricted capture session, configuration and connection.
// Plain JavaScript (no React) so the rules can be tested; the screen subscribes with useSyncExternalStore.
//
// The station is a SEPARATE application entry (src/station/), with this store instead of the desktop AuthProvider: it never
// restores, extends or uses a desktop session, and the desktop never sees the capture session. Hiding screens is not security:
// the SERVER enforces the device and the session on every operation (docs/decision-53-capture-stations.md).
//
// Phases:
//   checking      reading the device status (and an existing capture session)
//   unreachable   the local server could not be asked (retry; NEVER treated as "not enrolled" or "signed out")
//   notEnrolled   this browser holds no valid device credential: enter the Admin's one-time enrollment code
//   revoked       the device was revoked or replaced: nothing is accepted from it (a new enrollment code can be entered)
//   signedOut     the device is approved (it belongs to the institution): any active employee signs in with their own account
//   ready         signed in: capture and submit

import { DEVICE_ENDING_CODES } from '../../services/captureErrors.js'
import { SYSTEM_ERROR } from '../../services/systemErrors.js'

export const STATION_PHASE = Object.freeze({
  checking: 'checking',
  unreachable: 'unreachable',
  notEnrolled: 'notEnrolled',
  revoked: 'revoked',
  signedOut: 'signedOut',
  ready: 'ready',
})

export const CONNECTION = Object.freeze({ unknown: 'unknown', online: 'online', offline: 'offline' })

// Why the employee is (again) at the sign-in step; shown as a notice.
export const SIGN_IN_REASON = Object.freeze({ signedOut: 'signedOut', sessionExpired: 'sessionExpired' })

const initialState = Object.freeze({
  phase: STATION_PHASE.checking,
  device: null, // { id, label, status }
  user: null, // { id, displayName } while signed in
  config: null, // { maxFileSizeMb, maxSelectedPages, uploadsAvailable, reason }
  configStatus: 'idle', // idle | loading | ready | error
  connection: CONNECTION.unknown,
  busy: false, // an enrollment or sign-in is under way
  error: null, // the code of the last failed enrollment / sign-in / status check
  signInReason: null,
  // The employee whose session ended while the station held their document (only they may continue with it).
  heldForUserId: null,
})

const isNetwork = (code) => code === SYSTEM_ERROR.network

export function createStationStore(service, { onDeviceEnded = () => {} } = {}) {
  let state = initialState
  const listeners = new Set()
  const set = (patch) => {
    state = { ...state, ...patch }
    for (const listener of listeners) listener()
  }

  // The device can no longer be used: the session ends and the document the station holds must be cleared (onDeviceEnded).
  function endDevice(status) {
    set({ phase: status === 'notEnrolled' ? STATION_PHASE.notEnrolled : STATION_PHASE.revoked, user: null, config: null, configStatus: 'idle', busy: false, heldForUserId: null, signInReason: null, error: null })
    onDeviceEnded()
  }

  // A capture operation failed: decide what the failure means for the station. Returns true when it changed the phase.
  function handleFailure(code) {
    if (DEVICE_ENDING_CODES.includes(code)) {
      endDevice(code === 'deviceNotEnrolled' ? 'notEnrolled' : 'revoked')
      return true
    }
    if (code === SYSTEM_ERROR.unauthenticated) {
      // The capture session ended (expired, revoked, account deactivated). The document stays for the SAME employee.
      set({ phase: STATION_PHASE.signedOut, heldForUserId: state.user?.id ?? state.heldForUserId, user: null, config: null, configStatus: 'idle', signInReason: SIGN_IN_REASON.sessionExpired })
      return true
    }
    if (isNetwork(code)) set({ connection: CONNECTION.offline })
    return false
  }

  async function loadConfig() {
    set({ configStatus: 'loading' })
    try {
      const config = await service.getConfig()
      set({ config, configStatus: 'ready', connection: CONNECTION.online })
    } catch (error) {
      if (!handleFailure(error?.code)) set({ configStatus: 'error' })
    }
  }

  async function initialize() {
    set({ phase: STATION_PHASE.checking, error: null })
    let status
    try {
      status = await service.getDeviceStatus()
    } catch (error) {
      set({ phase: STATION_PHASE.unreachable, error: error?.code ?? SYSTEM_ERROR.unknown, connection: isNetwork(error?.code) ? CONNECTION.offline : CONNECTION.unknown })
      return
    }
    set({ connection: CONNECTION.online, device: status.device })
    if (status.status === 'notEnrolled') return set({ phase: STATION_PHASE.notEnrolled })
    if (status.status === 'revoked') return set({ phase: STATION_PHASE.revoked })
    let session = null
    try {
      session = await service.restoreSession()
    } catch (error) {
      if (handleFailure(error?.code)) return
      set({ phase: STATION_PHASE.unreachable, error: error?.code ?? SYSTEM_ERROR.unknown })
      return
    }
    if (!session) return set({ phase: STATION_PHASE.signedOut })
    set({ phase: STATION_PHASE.ready, user: session.user, device: session.device })
    await loadConfig()
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    initialize,
    loadConfig,
    handleFailure,

    async enroll(code) {
      set({ busy: true, error: null })
      try {
        const { device } = await service.enrollDevice({ code })
        set({ phase: STATION_PHASE.signedOut, device, busy: false, user: null, heldForUserId: null, signInReason: null, connection: CONNECTION.online })
        return true
      } catch (error) {
        set({ busy: false, error: error?.code ?? SYSTEM_ERROR.unknown, ...(isNetwork(error?.code) ? { connection: CONNECTION.offline } : {}) })
        return false
      }
    },

    // Resolves the signed-in user, or null (the error is in the state).
    async login(credentials) {
      set({ busy: true, error: null })
      try {
        const { user, device } = await service.login(credentials)
        set({ phase: STATION_PHASE.ready, user, device, busy: false, signInReason: null, connection: CONNECTION.online })
        // The held document belongs to this employee only (stationDocument.js); the screen applies the rule.
        loadConfig()
        return user
      } catch (error) {
        const code = error?.code ?? SYSTEM_ERROR.unknown
        if (DEVICE_ENDING_CODES.includes(code)) endDevice(code === 'deviceNotEnrolled' ? 'notEnrolled' : 'revoked')
        else set({ busy: false, error: code, ...(isNetwork(code) ? { connection: CONNECTION.offline } : {}) })
        return null
      }
    },

    // An explicit sign-out: the session ends here at once (the server is told; a failure changes nothing for the user).
    async logout() {
      set({ phase: STATION_PHASE.signedOut, user: null, config: null, configStatus: 'idle', heldForUserId: null, signInReason: SIGN_IN_REASON.signedOut, error: null })
      await service.logout()
    },

    // The held document was cleared (submitted, discarded, or another employee signed in): nobody is waiting to continue.
    releaseHold() {
      if (state.heldForUserId !== null) set({ heldForUserId: null })
    },

    // A light, periodic check (device status only, no session needed): keeps the connection indicator honest and notices a
    // revoked device without waiting for the next submission.
    async checkConnection() {
      try {
        const status = await service.getDeviceStatus()
        if (status.status !== 'active' && (state.phase === STATION_PHASE.ready || state.phase === STATION_PHASE.signedOut)) {
          endDevice(status.status)
          return
        }
        set({ connection: CONNECTION.online })
      } catch (error) {
        set({ connection: isNetwork(error?.code) ? CONNECTION.offline : state.connection })
      }
    },

    clearError() {
      if (state.error !== null) set({ error: null })
    },
  }
}
