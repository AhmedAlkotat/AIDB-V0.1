// The SAVE REQUEST of a page (M-2). PROVISIONAL: a frontend proposal that the Backend developer has not agreed (docs/api/questions.md Q-I1).
//
// The simple workflow the project owner approved is: the AI extracts, the extracted information is shown, the user reviews, edits, deletes or
// adds whatever is needed, approves, and the approved corrected information is the final result. Nothing here changes that workflow or adds a
// step for the user. What it changes is what an ordinary save may CARRY to the server. A page the server returns holds three kinds of data:
//
//   editable working content   `elements` (and the user's own review confirmation `review`)   -> the ONLY things a save may carry
//   server-owned state         `processing` (status, error code), `originalExtraction` (the AI output, preserved apart from the
//                              corrected content, decision 49), the attempt log and the accepted-result history (decisions 11, 40)
//                                                                                              -> never carried by a save
//   identity                   `id`, `pageNumber` (which page the content belongs to)
//
// A candidate from a reprocessing is NOT saved through here: the user's decision goes through `POST .../candidate/accept|reject` and the SERVER
// replaces the page content, keeps the accepted result in its history and (re)writes `originalExtraction` / `processing` itself.
//
// This module is the frontend's second line of defence: the session builds the request with serializeEditablePage, and the HTTP adapter builds
// the body with toSavePageRequest, which picks the allowed fields BY NAME, so a page object that happens to carry server-owned data can never put
// it on the wire. It is NOT a security control: the Backend must reject or ignore these fields itself (subject to agreement, Q-I1).

import { validateElements } from './validation.js'

// What a page in a save request may hold, and nothing else.
export const SAVE_PAGE_FIELDS = Object.freeze(['id', 'pageNumber', 'review', 'elements'])

// Page data that only the server may write. Listed so tests, validators and the contract server share one definition.
export const SERVER_OWNED_PAGE_FIELDS = Object.freeze(['processing', 'originalExtraction'])

// Document-level data that only the server owns (never part of any save request).
export const SERVER_OWNED_DOCUMENT_FIELDS = Object.freeze(['attempts', 'resultHistory', 'candidates', 'versions', 'workflow', 'revision', 'approval'])

// The allowed fields of `page`, copied. Anything else (processing, originalExtraction, extra keys) is dropped.
export function toSavePageRequest(page) {
  return {
    id: page?.id,
    pageNumber: page?.pageNumber,
    review: { status: page?.review?.status, confirmedAt: page?.review?.confirmedAt ?? null },
    elements: page?.elements,
  }
}

const REVIEW_STATUSES = ['notReviewed', 'reviewed', 'invalidated']

// { valid: true } or { valid: false, errors: [{ path, code }] } for ONE page of a save request. A request that carries a server-owned field, an
// unknown field, or content that is not valid canonical content is refused before anything is sent.
export function validateSavePageRequest(page) {
  const errors = []
  if (page === null || typeof page !== 'object' || Array.isArray(page)) return { valid: false, errors: [{ path: '', code: 'notAnObject' }] }
  for (const key of Object.keys(page)) {
    if (SERVER_OWNED_PAGE_FIELDS.includes(key)) errors.push({ path: key, code: 'serverOwnedField' })
    else if (!SAVE_PAGE_FIELDS.includes(key)) errors.push({ path: key, code: 'unknownField' })
  }
  if (typeof page.id !== 'string' || page.id === '') errors.push({ path: 'id', code: 'required' })
  if (!Number.isInteger(page.pageNumber) || page.pageNumber < 1) errors.push({ path: 'pageNumber', code: 'invalid' })
  if (page.review === null || typeof page.review !== 'object' || !REVIEW_STATUSES.includes(page.review.status)) errors.push({ path: 'review', code: 'invalid' })
  if (!Array.isArray(page.elements)) errors.push({ path: 'elements', code: 'invalid' })
  else if (!validateElements(page.elements).valid) errors.push({ path: 'elements', code: 'invalidContent' })
  return errors.length === 0 ? { valid: true, errors } : { valid: false, errors }
}
