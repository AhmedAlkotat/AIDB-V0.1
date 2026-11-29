import { errorTextKey } from './errorText.js'

// The text for a failed load or action (any error code the services produce; an unknown one reads as "unexpected error").
// `t` is the translate function. See errorText.js.
export function systemErrorMessage(t, code, params) {
  return t(errorTextKey(code, 'systemErrors.unknown'), params)
}
