// The capture session (Decision 52): the pages captured so far, and the pure operations on them. A session lives
// ONLY in memory (component state): nothing is written to localStorage, IndexedDB or the Cache API, and every
// image is a Blob that is dropped, together with its object URLs, when the session ends.
//
// A page is
//   { id, original: Blob, originalSize: {width, height}, autoDetected: boolean,
//     edits: { corners, rotation, fine, enhance }, result: { blob, width, height, mime } }
// `original` is the frame exactly as captured (kept so the page can be edited again or restored), `result` is
// the corrected image that goes into the PDF.

import { ENHANCE_DEFAULTS } from './imageOps.js'
import { fullFrameCorners } from './geometry.js'

// A memory-protection ceiling for ONE capture session (each page keeps two images in memory). It has nothing
// to do with the Admin's "maximum selected pages" setting (Decision 48), which limits the pages SELECTED for
// processing and is checked later, by the existing upload page, against the generated PDF.
export const MAX_SESSION_PAGES = 60

export const createSession = () => ({ pages: [] })

export const hasPages = (session) => session.pages.length > 0
export const canAddPage = (session) => session.pages.length < MAX_SESSION_PAGES
export const indexOfPage = (session, id) => session.pages.findIndex((page) => page.id === id)
export const getPage = (session, id) => session.pages.find((page) => page.id === id) ?? null

let counter = 0
export const newPageId = () => `page-${Date.now().toString(36)}-${(counter += 1)}`

export function defaultEdits(corners = fullFrameCorners()) {
  return { corners: corners.map((point) => ({ ...point })), rotation: 0, fine: 0, enhance: { ...ENHANCE_DEFAULTS } }
}

// "Restore the original": the whole captured frame, no rotation, no enhancement.
export const originalEdits = () => defaultEdits(fullFrameCorners())

export function addPage(session, page) {
  if (!canAddPage(session)) return session
  return { pages: [...session.pages, page] }
}

export function removePage(session, id) {
  return { pages: session.pages.filter((page) => page.id !== id) }
}

// Replaces a page in place (same position), e.g. after it was edited or retaken.
export function replacePage(session, id, page) {
  return { pages: session.pages.map((existing) => (existing.id === id ? page : existing)) }
}

// Moves a page to `toIndex` (clamped), shifting the others.
export function movePage(session, id, toIndex) {
  const from = indexOfPage(session, id)
  if (from === -1) return session
  const target = Math.max(0, Math.min(session.pages.length - 1, toIndex))
  if (target === from) return session
  const pages = [...session.pages]
  const [page] = pages.splice(from, 1)
  pages.splice(target, 0, page)
  return { pages }
}

export const moveEarlier = (session, id) => movePage(session, id, indexOfPage(session, id) - 1)
export const moveLater = (session, id) => movePage(session, id, indexOfPage(session, id) + 1)

export const pageIds = (session) => session.pages.map((page) => page.id)
