// DEMO DATA ONLY: two clearly labelled demonstration documents for the review
// page, created in the TEMPORARY in-memory store (never saved anywhere else):
//
//   1. a document to review: 8-page demo PDF, pages 1, 2, 3, 5, 6 and 8 selected
//      (4 and 7 are not part of the review), nothing extracted yet. Page 8
//      fails its first mock extraction so the failure/retry flow can be tried.
//   2. an APPROVED document (as a mock record) to show that approved documents
//      are read-only. Nothing is approved for real: there is no backend.

import { APPROVAL_STATUS } from '../../domain/document/approval.js'
import { createDocument } from '../../domain/document/document.js'
import { serializeDocument } from '../../domain/document/serialization.js'
import { ACTION, createEditorReducer, createInitialEditorState } from '../../state/documentSession/documentReducer.js'
import { buildMockElements } from '../../services/mockProcessingService.js'
import { createDemoPdfFile } from './demoPdf.js'
import { DEMO_USER } from './demoUser.mock.js'

// A plain object (not frozen): a call such as Object.freeze at the top level is something a bundler must
// keep, which would keep these demonstration ids in a production bundle that never uses them.
export const DEMO_REVIEW_IDS = {
  toReview: 'demo-review-8-pages',
  approved: 'demo-approved-3-pages',
}

function snapshotOf(document) {
  return serializeDocument(document, { includeOriginalExtraction: true })
}

function buildToReview() {
  const file = createDemoPdfFile(8, 'demo-review.pdf', 'AIDP DEMO - TO REVIEW')
  const document = createDocument({
    file: { name: file.name, size: file.size, mimeType: file.type, lastModified: file.lastModified },
    totalPages: 8,
    selectedPages: [1, 2, 3, 5, 6, 8],
  })
  return { file, snapshot: snapshotOf(document) }
}

function buildApproved() {
  const file = createDemoPdfFile(3, 'demo-approved.pdf', 'AIDP DEMO - APPROVED')
  const reducer = createEditorReducer()
  let state = createInitialEditorState(
    createDocument({
      file: { name: file.name, size: file.size, mimeType: file.type, lastModified: file.lastModified },
      totalPages: 3,
    }),
  )
  const at = new Date().toISOString()
  for (const page of state.document.pages) {
    state = reducer(state, { type: ACTION.extractionApplied, pageNumber: page.pageNumber, elements: buildMockElements(page.pageNumber, 1) })
    state = reducer(state, { type: ACTION.pageReviewConfirmed, pageNumber: page.pageNumber, at })
  }
  return { file, snapshot: snapshotOf(state.document) }
}

// Idempotent: creates the demo documents only once per store.
export function seedDemoReviewDocuments(store) {
  // A reload brings the saved records back (src/dev/mockStorePersistence.js); a demonstration document whose original file could not be restored
  // gets its (generated) file again, its saved content untouched.
  if (store.has(DEMO_REVIEW_IDS.toReview) && !store.peek?.(DEMO_REVIEW_IDS.toReview)?.file) store.attachFile?.(DEMO_REVIEW_IDS.toReview, buildToReview().file)
  if (store.has(DEMO_REVIEW_IDS.approved) && !store.peek?.(DEMO_REVIEW_IDS.approved)?.file) store.attachFile?.(DEMO_REVIEW_IDS.approved, buildApproved().file)
  if (!store.has(DEMO_REVIEW_IDS.toReview)) {
    const { file, snapshot } = buildToReview()
    store.create({
      id: DEMO_REVIEW_IDS.toReview,
      name: 'مستند تجريبي للمراجعة (٨ صفحات، ٦ منها مختارة)',
      file,
      snapshot,
      kind: 'demo',
      ownerId: DEMO_USER.id,
      autoProcessOnOpen: true,
    })
  }
  if (!store.has(DEMO_REVIEW_IDS.approved)) {
    const { file, snapshot } = buildApproved()
    store.create({
      id: DEMO_REVIEW_IDS.approved,
      name: 'مستند تجريبي معتمد (٣ صفحات)',
      file,
      snapshot,
      kind: 'demo',
      ownerId: DEMO_USER.id,
      approval: { status: APPROVAL_STATUS.approved },
      // The demonstration approval comes with its approved version (decision 14), so the history and the
      // export can be tried. Nothing is really approved: there is no backend.
      versions: [{ number: 1, approvedAt: new Date().toISOString(), approvedBy: 'demo-admin', approvedByName: 'مدير تجريبي', snapshot }],
    })
  }
}
