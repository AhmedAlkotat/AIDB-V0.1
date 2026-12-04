// Capture assistance (Batch 1, after Decisions 52 and 53) — the pure rules shared by the capture dialog, the development mock, the
// development contract server and the tests. Nothing here talks to a server. Every contract in this file is a FRONTEND PROPOSAL that
// the Backend and AI teammates have not confirmed (docs/capture-assist-integration-contract.md).
//
// Three server-side decisions are modelled; the frontend only DISPLAYS and ACTS on them, it never makes them:
//   1. capture POLICY      may this device capture now?            (the Backend decides, from the institutional network setup)
//   2. page VALIDATION     is this image a document?               (the local AI service decides)
//   3. page QUALITY        is it readable? what is wrong with it?  (the local AI service decides)
//
// Principles that every function below keeps:
//   - an UNCERTAIN result or a FAILURE is never a rejection: only an explicit `nonDocument` answer rejects an image;
//   - an UNKNOWN or UNAVAILABLE policy is never an authorization: only an explicit, fresh `permitted` allows capture;
//   - a valid document is never refused for being hard to read: it follows the approved manual-processing workflow;
//   - a malformed answer (an outcome this file does not know) is treated as a FAILURE, never guessed at.

// ---- 1. capture policy ---------------------------------------------------------------------------------------------------
export const POLICY_STATUS = Object.freeze({
  permitted: 'permitted', // the server confirmed: authorized device on the institutional LAN without Internet access
  internetAvailable: 'internetAvailable', // the server determined that Internet access is available: capture is prohibited
  serverUnavailable: 'serverUnavailable', // CLIENT-DERIVED: the institutional server could not be reached
  unknown: 'unknown', // the server could not determine the answer, or sent something this code does not understand, or nothing was checked yet
  deviceRevoked: 'deviceRevoked', // the device's authorization was revoked
})
export const POLICY_STATUS_LIST = Object.freeze(Object.values(POLICY_STATUS))
// What the SERVER may report in `GET /capture-station/policy` (serverUnavailable is never sent: it is what the client concludes when no answer arrives).
export const SERVER_POLICY_STATUSES = Object.freeze([POLICY_STATUS.permitted, POLICY_STATUS.internetAvailable, POLICY_STATUS.unknown, POLICY_STATUS.deviceRevoked])

// How long a `permitted` answer may be relied on without asking again (the server proposes `validForSeconds`; these bound it).
export const POLICY_DEFAULT_VALID_SECONDS = 30
export const POLICY_MIN_VALID_SECONDS = 5
export const POLICY_MAX_VALID_SECONDS = 120

// Who produced an answer: the real local AI service (`ai`: validation and quality), the institutional server's own enforcement (`server`:
// the policy), or the development SIMULATION (any of them; never to be shown as a real classification or a real policy).
export const EVALUATED_BY = Object.freeze({ ai: 'ai', server: 'server', simulation: 'simulation' })
const EVALUATORS = Object.freeze([EVALUATED_BY.ai, EVALUATED_BY.simulation])
const POLICY_EVALUATORS = Object.freeze([EVALUATED_BY.server, EVALUATED_BY.simulation])

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

export class AssistResponseError extends Error {
  constructor(what) {
    super(`The server sent an unexpected ${what}.`)
    this.name = 'AssistResponseError'
    this.code = 'invalidResponse'
  }
}

// A malformed policy answer is `unknown` (blocked), never `permitted`.
export function normalizePolicy(dto) {
  if (!isObject(dto) || !SERVER_POLICY_STATUSES.includes(dto.status) || !POLICY_EVALUATORS.includes(dto.evaluatedBy)) {
    return { status: POLICY_STATUS.unknown, evaluatedBy: null, validForSeconds: 0 }
  }
  const asked = Number.isFinite(dto.validForSeconds) ? dto.validForSeconds : POLICY_DEFAULT_VALID_SECONDS
  return { status: dto.status, evaluatedBy: dto.evaluatedBy, validForSeconds: Math.min(POLICY_MAX_VALID_SECONDS, Math.max(POLICY_MIN_VALID_SECONDS, asked)) }
}

export const policyAllows = (status) => status === POLICY_STATUS.permitted

// ---- 2. document validation ----------------------------------------------------------------------------------------------
export const VALIDATION_OUTCOME = Object.freeze({
  document: 'document', // confirmed: the image is a document
  nonDocument: 'nonDocument', // confirmed: the image is NOT a document (the only outcome that rejects)
  uncertain: 'uncertain', // the service could not decide; the employee decides
})
const VALIDATION_OUTCOMES = Object.values(VALIDATION_OUTCOME)

// "Validation unavailable or failed" is not an outcome of the service: it is what the client concludes when no valid answer arrives.
// APPROVED FALLBACK (project owner, after Batch 1): when validation could not complete (unavailable, timed out, malformed answer) the
// employee may explicitly confirm, after a clear warning, and keep the page. It is then recorded as `unchecked` (CLIENT-concluded; never a
// service outcome), it requires human review, and it is NEVER shown or sent as validated. It never applies to a confirmed non-document.
export const VALIDATION_UNCHECKED = 'unchecked'
export function normalizeValidation(dto) {
  if (!isObject(dto) || !VALIDATION_OUTCOMES.includes(dto.outcome) || !EVALUATORS.includes(dto.evaluatedBy)) throw new AssistResponseError('validation answer')
  return {
    outcome: dto.outcome,
    confidence: Number.isFinite(dto.confidence) && dto.confidence >= 0 && dto.confidence <= 1 ? dto.confidence : null,
    evaluatedBy: dto.evaluatedBy,
    modelVersion: typeof dto.modelVersion === 'string' ? dto.modelVersion.slice(0, 80) : null,
  }
}

// ---- 3. quality and readability ------------------------------------------------------------------------------------------
export const QUALITY_OUTCOME = Object.freeze({
  acceptable: 'acceptable',
  lowQuality: 'lowQuality', // a TECHNICAL capture problem (see QUALITY_ISSUE): recapturing is recommended, keeping the page is allowed
  difficultToRead: 'difficultToRead', // a valid document whose CONTENT is hard to read (handwriting, faded text): never rejected
})
const QUALITY_OUTCOMES = Object.values(QUALITY_OUTCOME)

export const QUALITY_ISSUE = Object.freeze({
  blur: 'blur',
  poorLighting: 'poorLighting',
  glare: 'glare',
  wrongOrientation: 'wrongOrientation',
  incompleteCapture: 'incompleteCapture',
  lowResolution: 'lowResolution',
})
export const QUALITY_ISSUE_LIST = Object.freeze(Object.values(QUALITY_ISSUE))

// "Assessment unavailable" is client-concluded (no valid answer); it is recorded on the page as `unavailable`.
export const QUALITY_UNAVAILABLE = 'unavailable'

export function normalizeQuality(dto) {
  if (!isObject(dto) || !QUALITY_OUTCOMES.includes(dto.outcome) || !EVALUATORS.includes(dto.evaluatedBy)) throw new AssistResponseError('quality answer')
  // Unknown issue names are dropped (a newer service may report more); the known ones keep their order, without duplicates.
  const issues = Array.isArray(dto.issues) ? [...new Set(dto.issues.filter((issue) => QUALITY_ISSUE_LIST.includes(issue)))] : []
  return { outcome: dto.outcome, issues, evaluatedBy: dto.evaluatedBy, modelVersion: typeof dto.modelVersion === 'string' ? dto.modelVersion.slice(0, 80) : null }
}

// ---- 4. the result of checking one page ----------------------------------------------------------------------------------
export const PAGE_CHECK = Object.freeze({
  accepted: 'accepted', // a document with acceptable quality: the page is added
  blocked: 'blocked', // the capture policy does not allow the check (and so the capture) now
  validationFailed: 'validationFailed', // no valid answer: retry or recapture (never a rejection)
  nonDocument: 'nonDocument', // confirmed non-document: rejected
  uncertain: 'uncertain', // the employee decides
  qualityFailed: 'qualityFailed', // a confirmed document, assessment unavailable: continue, retry or recapture
  lowQuality: 'lowQuality',
  difficultToRead: 'difficultToRead', // a valid document: continues to manual processing
})

// What may the employee do with a page in each state? (The screen offers exactly these; tests pin them.)
export const PAGE_CHECK_ACTIONS = Object.freeze({
  [PAGE_CHECK.accepted]: Object.freeze([]),
  [PAGE_CHECK.blocked]: Object.freeze(['recheckPolicy', 'edit']),
  [PAGE_CHECK.validationFailed]: Object.freeze(['retry', 'keepUnchecked', 'recapture', 'edit']), // keepUnchecked: explicit, after the warning, flagged for human review
  [PAGE_CHECK.nonDocument]: Object.freeze(['recapture', 'edit']), // never "keep": a confirmed non-document is not added
  [PAGE_CHECK.uncertain]: Object.freeze(['confirmDocument', 'retry', 'recapture', 'edit']),
  [PAGE_CHECK.qualityFailed]: Object.freeze(['keep', 'retry', 'recapture', 'edit']),
  [PAGE_CHECK.lowQuality]: Object.freeze(['recapture', 'keep', 'edit']),
  [PAGE_CHECK.difficultToRead]: Object.freeze(['keep', 'recapture', 'edit']),
})

// The record kept on an accepted page and summarized for the Backend (advisory only; see summarizeAssessment).
// `validation: null` with `uncheckedByEmployee: true` is the approved fallback: the page was NOT validated and the employee knowingly kept it.
export function pageAssessment({ validation, quality, confirmedByEmployee = false, uncheckedByEmployee = false }) {
  if (!validation) {
    return {
      validation: { outcome: VALIDATION_UNCHECKED, confirmedByEmployee: false, confirmedUnchecked: uncheckedByEmployee === true, evaluatedBy: null },
      quality: { outcome: QUALITY_UNAVAILABLE, issues: [], evaluatedBy: null },
    }
  }
  return {
    validation: { outcome: validation.outcome, confirmedByEmployee: validation.outcome === VALIDATION_OUTCOME.uncertain && confirmedByEmployee, evaluatedBy: validation.evaluatedBy },
    quality: quality ? { outcome: quality.outcome, issues: quality.issues, evaluatedBy: quality.evaluatedBy } : { outcome: QUALITY_UNAVAILABLE, issues: [], evaluatedBy: null },
  }
}

export const isUnchecked = (assessment) => assessment?.validation?.outcome === VALIDATION_UNCHECKED
// A page that needs HUMAN REVIEW after processing: a valid document that is hard to read, or a page that was never validated.
export const needsManualProcessing = (assessment) => assessment?.quality?.outcome === QUALITY_OUTCOME.difficultToRead || isUnchecked(assessment)

// The ADVISORY summary sent with the submission (`captureAssessment`, PROPOSED). It is a hint for the AI queue and the reviewer, never
// a state: the document is registered exactly like any other and the Backend must not trust it for authorization or validation.
export function summarizeAssessment(pages) {
  const entries = pages.map((page, index) => ({ page: index + 1, validation: page.assessment?.validation?.outcome ?? null, confirmedByEmployee: page.assessment?.validation?.confirmedByEmployee === true, confirmedUnchecked: page.assessment?.validation?.confirmedUnchecked === true, quality: page.assessment?.quality?.outcome ?? null, issues: page.assessment?.quality?.issues ?? [] }))
  const evaluators = new Set(pages.flatMap((page) => [page.assessment?.validation?.evaluatedBy, page.assessment?.quality?.evaluatedBy]).filter(Boolean))
  return { pageCount: pages.length, manualProcessingAdvised: pages.some((page) => needsManualProcessing(page.assessment)), uncheckedPageCount: pages.filter((page) => isUnchecked(page.assessment)).length, evaluatedBy: evaluators.size === 0 ? null : evaluators.size === 1 ? [...evaluators][0] : 'mixed', pages: entries }
}

// The server accepts the advisory field only in this shape (the contract server and the tests share it).
export function isAssessmentSummary(value) {
  if (!isObject(value) || !Number.isInteger(value.pageCount) || value.pageCount < 0 || !Array.isArray(value.pages) || value.pages.length !== value.pageCount) return false
  if (value.uncheckedPageCount !== undefined && !(Number.isInteger(value.uncheckedPageCount) && value.uncheckedPageCount >= 0 && value.uncheckedPageCount <= value.pageCount)) return false
  return value.pages.every((entry) => isObject(entry) && Number.isInteger(entry.page) && Array.isArray(entry.issues))
}
