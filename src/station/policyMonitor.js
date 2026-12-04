// The frontend side of the OFFLINE CAPTURE POLICY (Batch 1). Business rule: capture is prohibited while Internet access is available and
// permitted for an authorized device on the institutional LAN without Internet access.
//
// WHAT THIS CAN AND CANNOT DO. A browser cannot tell "LAN only" from "Internet reachable": `navigator.onLine` only says a network
// exists, and probing public hosts is forbidden (no request ever leaves the institution). So the DECISION belongs to the institutional
// server (`GET /capture-station/policy`), which knows the network it serves, and the server enforces it again on every capture
// operation. This monitor only asks, remembers the answer for a short time, and refuses to treat anything but a fresh, explicit
// `permitted` as permission. It is NOT security enforcement; production enforcement is network configuration, managed devices and
// Backend authorization (docs/capture-assist-integration-contract.md §6).
//
// Statuses (POLICY_STATUS): permitted | internetAvailable | serverUnavailable | unknown | deviceRevoked. Before the first answer, after an
// answer has expired, after a reset and after a malformed answer the status is `unknown`: blocked.

import { DEVICE_ENDING_CODES, CAPTURE_ERROR, POLICY_CODES } from '../services/captureErrors.js'
import { SYSTEM_ERROR } from '../services/systemErrors.js'
import { normalizePolicy, POLICY_STATUS, policyAllows } from '../domain/captureAssist/captureAssist.js'

export const POLICY_CHECK_INTERVAL_MS = 20_000

const UNVERIFIED = Object.freeze({ status: POLICY_STATUS.unknown, evaluatedBy: null, checkedAt: null, validUntil: 0, checking: false })

// `service.getCapturePolicy()` -> { status, evaluatedBy, validForSeconds } (see the station service interface).
// `onFailure(code)` lets the station react to a failure that is not about the policy itself (an ended session, a revoked device).
export function createCapturePolicyMonitor(service, { now = () => Date.now(), onFailure = () => {} } = {}) {
  let state = UNVERIFIED
  let inFlight = null
  let generation = 0
  const listeners = new Set()
  const set = (patch) => {
    state = { ...state, ...patch }
    for (const listener of listeners) listener()
  }

  // The status that may be relied on RIGHT NOW: a `permitted` answer older than its validity is `unknown`.
  // (The same object is returned for the same state: useSyncExternalStore needs a stable snapshot.)
  let expiredView = null
  const effective = () => {
    if (state.status !== POLICY_STATUS.permitted || now() < state.validUntil) return state
    if (expiredView?.base !== state) expiredView = { base: state, view: { ...state, status: POLICY_STATUS.unknown } }
    return expiredView.view
  }

  function conclude(error) {
    const code = error?.code
    if (DEVICE_ENDING_CODES.includes(code)) {
      set({ status: POLICY_STATUS.deviceRevoked, validUntil: 0, checking: false })
      onFailure(code)
    } else if (code === CAPTURE_ERROR.capturePolicyDenied) set({ status: POLICY_STATUS.internetAvailable, evaluatedBy: state.evaluatedBy, validUntil: 0, checking: false })
    else if (code === SYSTEM_ERROR.network) set({ status: POLICY_STATUS.serverUnavailable, validUntil: 0, checking: false })
    else {
      // An ended session (or anything else): not an authorization. The station decides what an ended session means.
      set({ status: POLICY_STATUS.unknown, validUntil: 0, checking: false })
      if (code === SYSTEM_ERROR.unauthenticated) onFailure(code)
    }
  }

  // Asks the server (one request at a time) and records the answer.
  function check() {
    if (inFlight) return inFlight
    const mine = generation
    set({ checking: true })
    inFlight = (async () => {
      try {
        const answer = normalizePolicy(await service.getCapturePolicy())
        if (mine !== generation) return effective() // reset while asking: the answer belongs to an earlier session
        set({ status: answer.status, evaluatedBy: answer.evaluatedBy, checkedAt: now(), validUntil: answer.status === POLICY_STATUS.permitted ? now() + answer.validForSeconds * 1000 : 0, checking: false })
        if (answer.status === POLICY_STATUS.deviceRevoked) onFailure(CAPTURE_ERROR.deviceRevoked)
      } catch (error) {
        if (mine === generation) conclude(error)
      } finally {
        inFlight = null
      }
      return effective()
    })()
    return inFlight
  }

  return {
    getState: () => effective(),
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    check,
    // Before camera activation, capture, a page check and submission: a still-valid `permitted` answer is used as it is, anything
    // else is asked again. Resolves { ok, status }; `ok` is true ONLY for a fresh `permitted`.
    async ensure() {
      const current = effective()
      if (policyAllows(current.status)) return { ok: true, status: current.status }
      const next = await check()
      return { ok: policyAllows(next.status), status: next.status }
    },
    // An operation was refused by the server for a policy reason (or a device reason): adopt it at once.
    report(code) {
      if (POLICY_CODES.includes(code) || DEVICE_ENDING_CODES.includes(code)) conclude({ code })
    },
    // Back to "not verified" (sign-out, a new session, the station left the ready state).
    reset() {
      generation += 1
      inFlight = null
      state = UNVERIFIED
      for (const listener of listeners) listener()
    },
  }
}
