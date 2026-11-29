import { errorTextKey } from './errorText.js'

// The text for a failed workflow action (upload registration, retry, approval, lock, export). `code` is a WORKFLOW_ERROR / SYSTEM_ERROR
// code, or a session / approval code; anything unknown reads as "unknown". `t` is the translate function. See errorText.js.
export function workflowErrorMessage(t, code, params) {
  return t(errorTextKey(code, 'workflow.errors.unknown'), params)
}
