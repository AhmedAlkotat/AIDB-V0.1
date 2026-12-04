import { useSyncExternalStore } from 'react'

// The state of the capture policy monitor (src/capture/policyMonitor.js). Without a monitor the policy is NOT verified: `unknown`.
const UNVERIFIED = Object.freeze({ status: 'unknown', evaluatedBy: null, checkedAt: null, validUntil: 0, checking: false })
const NO_MONITOR = Object.freeze({ subscribe: () => () => {}, getState: () => UNVERIFIED })

export function useCapturePolicy(monitor) {
  const source = monitor ?? NO_MONITOR
  return useSyncExternalStore(source.subscribe, source.getState, source.getState)
}
