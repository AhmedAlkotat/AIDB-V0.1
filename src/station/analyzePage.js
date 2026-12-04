// Checks ONE preprocessed page (Batch 1): policy -> "is this a document?" -> "is it readable?". Pure orchestration over the station
// service and the policy monitor, so every rule is testable in Node with deterministic doubles.
//
// The sequence mirrors the approved workflow (preprocessing happens BEFORE this; the page passed in is the corrected image):
//   1. the capture policy must be a fresh `permitted` (images are sent to the institutional server only while capture is allowed);
//   2. validation: a confirmed document continues; a confirmed NON-document is rejected; UNCERTAIN waits for the employee; a failure,
//      a timeout or an answer outside the contract is "validation failed" (retry or recapture) and NEVER a rejection;
//   3. quality: acceptable -> accepted; lowQuality -> recapture recommended, keeping allowed; difficultToRead -> a valid document that
//      continues to the manual-processing workflow; a failure -> "quality failed" (the document is already confirmed, so it may continue).
// `prior` lets a retry skip what already succeeded: { validation, confirmedByEmployee }.

import { normalizeQuality, normalizeValidation, PAGE_CHECK, POLICY_STATUS, QUALITY_OUTCOME, VALIDATION_OUTCOME } from '../domain/captureAssist/captureAssist.js'
import { CAPTURE_ERROR, DEVICE_ENDING_CODES, POLICY_CODES } from '../services/captureErrors.js'

// A cancelled request (the dialog closed, or the employee left the check) is not a failure to report.
const isCancellation = (error) => error?.name === 'AbortError' || error?.code === 'cancelled'

export async function analyzePage({ service, policy, image, pageNumber, signal, prior = {}, onStage = () => {} }) {
  const gate = await policy.ensure()
  if (signal?.aborted) return { kind: 'cancelled' }
  if (!gate.ok) return { kind: PAGE_CHECK.blocked, policyStatus: gate.status }

  // Any failure of a call: a policy or device refusal blocks (and is adopted by the monitor); anything else is "failed, retry".
  const refusal = (error) => {
    if (isCancellation(error) || signal?.aborted) return { kind: 'cancelled' }
    const code = typeof error?.code === 'string' ? error.code : 'unknown'
    if (POLICY_CODES.includes(code) || DEVICE_ENDING_CODES.includes(code)) {
      policy.report(code)
      return { kind: PAGE_CHECK.blocked, policyStatus: code === CAPTURE_ERROR.capturePolicyDenied ? POLICY_STATUS.internetAvailable : code === CAPTURE_ERROR.capturePolicyUnknown ? POLICY_STATUS.unknown : POLICY_STATUS.deviceRevoked }
    }
    return null
  }

  let validation = prior.validation ?? null
  if (!validation) {
    onStage('validating')
    try {
      validation = normalizeValidation(await service.validatePage({ image, pageNumber, signal }))
    } catch (error) {
      return refusal(error) ?? { kind: PAGE_CHECK.validationFailed, code: typeof error?.code === 'string' ? error.code : 'unknown' }
    }
  }
  if (validation.outcome === VALIDATION_OUTCOME.nonDocument) return { kind: PAGE_CHECK.nonDocument, validation }
  if (validation.outcome === VALIDATION_OUTCOME.uncertain && !prior.confirmedByEmployee) return { kind: PAGE_CHECK.uncertain, validation }

  let quality
  onStage('assessing')
  try {
    quality = normalizeQuality(await service.assessPageQuality({ image, pageNumber, signal }))
  } catch (error) {
    return refusal(error) ?? { kind: PAGE_CHECK.qualityFailed, validation, code: typeof error?.code === 'string' ? error.code : 'unknown' }
  }
  const kind = { [QUALITY_OUTCOME.acceptable]: PAGE_CHECK.accepted, [QUALITY_OUTCOME.lowQuality]: PAGE_CHECK.lowQuality, [QUALITY_OUTCOME.difficultToRead]: PAGE_CHECK.difficultToRead }[quality.outcome]
  return { kind, validation, quality }
}
