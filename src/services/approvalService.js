// Approval and new-version creation (decisions 6, 14, 39). Real approval needs a backend that records
// it durably, together with the approved version.
//
//   isMock
//   requestDocumentApproval(documentId, { baseRevision }) -> Promise<void>  approves the document AS STORED, based on the revision of the
//                                            content the calling review session holds (its own validated base, L-3). The server
//                                            checks ownership / role (39), that every selected page is
//                                            reviewed, that nothing is processing, that the caller holds the
//                                            edit lock (47), and keeps the approved version (14).
//   requestNewEditableVersion(documentId) -> Promise<void>  Admin only, from an approved document: the
//                                            previous version stays, the new one needs a new approval (14).
//
// REPLACEABLE. In 'http' mode the service is the HTTP adapter (httpWorkflowServices.js) over the PROPOSED approval
// endpoints (not agreed with the backend): nothing is approved unless the server acknowledged it, and no success is ever
// simulated. Development builds use a simulation (src/dev/mockApprovalService.js) reachable only through the `import.meta.env.DEV`
// branch below. Callers never report success unless the service acknowledged it.

import { createMockApprovalService } from '../dev/mockApprovalService.js'
import { createHttpApprovalService } from './httpWorkflowServices.js'
import { getServiceMode, SERVICE_MODE } from './serviceMode.js'

export const APPROVAL_NOT_CONNECTED = 'APPROVAL_NOT_CONNECTED'

export class ApprovalNotConnectedError extends Error {
  constructor() {
    super('Document approval is not connected to a backend yet.')
    this.name = 'ApprovalNotConnectedError'
    this.code = APPROVAL_NOT_CONNECTED
  }
}

const refuse = () => Promise.reject(new ApprovalNotConnectedError())

export const NOT_CONNECTED_APPROVAL = Object.freeze({ isMock: false, requestDocumentApproval: refuse, requestNewEditableVersion: refuse })

export function createApprovalService() {
  if (getServiceMode() === SERVICE_MODE.mock && import.meta.env?.DEV) return createMockApprovalService()
  // The approval is based on the revision of the content the review session holds (the document service keeps it).
  return createHttpApprovalService() // no service-wide revision: the review session passes its own validated base revision with each request (L-3)
}

export const approvalService = createApprovalService()
