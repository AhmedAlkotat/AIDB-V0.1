// The HTTP adapters of the document-workflow services: the edit lock, approval, export, and upload registration with the
// queue and page processing (see editLockService.js, approvalService.js, exportService.js, documentWorkflowService.js).
// PROPOSED CONTRACT, NOT AGREED (docs/api/openapi.draft.yaml, tags `locks`, `approval`, `export`, `queue`, `review`;
// open questions Q-B1, Q-B2, Q-B6, Q-C1 ... Q-C4, Q-D1 ... Q-D4 in docs/api/questions.md).
//
// The BACKEND is authoritative for every rule here (the lock lease, approval prerequisites, versions, the queue, export
// generation). These adapters only translate and never simulate a success: when the server cannot be reached, refuses, or
// answers with something that is not the contract's shape, the call fails and the screen says so.

import { apiClient as defaultClient, UPLOAD_TIMEOUT_MS } from './apiClient.js'
import { toSystemError } from './apiErrors.js'
import { createCaller, expectBody, idSegment, isObject } from './httpSupport.js'
import { EXPORT_FORMAT_INFO, EXPORT_FORMAT_LIST } from '../domain/document/exportScope.js'
import { toRecord } from './documentDto.js'
import { SYSTEM_ERROR, SystemError } from './systemErrors.js'
import { WORKFLOW_ERROR } from './workflowErrors.js'

const lockPath = (documentId) => `/documents/${idSegment(documentId)}/lock`

// ---------------------------------------------------------------- the edit lock (decision 47)

// Lock DTO -> { holderId, holderName, acquiredAt, expiresAt }; malformed -> an error (a lock the screen cannot reason
// about must never be treated as "free").
function toLock(dto) {
  if (!isObject(dto) || typeof dto.holderId !== 'string' || typeof dto.expiresAt !== 'string' || Number.isNaN(new Date(dto.expiresAt).getTime())) {
    throw new SystemError(SYSTEM_ERROR.unknown, { message: 'The server sent an invalid lock.' })
  }
  return { holderId: dto.holderId, holderName: typeof dto.holderName === 'string' ? dto.holderName : '', acquiredAt: dto.acquiredAt ?? null, expiresAt: dto.expiresAt }
}

export const LOCK_POLL_INTERVAL_MS = 5000

// The lease is chosen BY THE SERVER (Q-C1): nothing here knows a duration. `assertHeld` has no endpoint of its own in the draft;
// it is implemented as a renewal, which succeeds only for the holder (anything else is `lockLost` / `lockHeld`) and so is the
// server's own check; it extends the lease, which is what an active editor wants. `subscribe` polls the lock (Q-C2: polling
// proposed) and tells the listener ONLY when the holder changes or the lock disappears.
export function createHttpEditLockService({ client = defaultClient, intervalMs = LOCK_POLL_INTERVAL_MS, isActive = () => globalThis.document?.visibilityState !== 'hidden', setIntervalImpl = (...args) => globalThis.setInterval(...args), clearIntervalImpl = (...args) => globalThis.clearInterval(...args) } = {}) {
  const call = createCaller(toSystemError)
  const readLock = async (documentId, signal) => {
    const body = await call(() => client.get(lockPath(documentId), { signal }))
    return body === null || body === undefined ? null : toLock(body)
  }

  // M2: a poll answer can be OLDER than a change this service made itself. Example: the poll asks "who holds it?" (nobody), then the user's
  // "start editing" is granted, then the poll's answer ("nobody") arrives and would say the lock ended. Every call that changes the lock
  // (acquire, renew, release, the check that renews) bumps a per-document counter before it is sent and after it is answered; a poll whose
  // request overlapped such a call is dropped (the next poll, 5 s later, tells the truth).
  const changes = new Map()
  const bump = (documentId) => changes.set(documentId, (changes.get(documentId) ?? 0) + 1)
  const changing = async (documentId, task) => {
    bump(documentId)
    try {
      return await task()
    } finally {
      bump(documentId)
    }
  }

  return {
    isMock: false,

    acquire: (documentId) =>
      changing(documentId, async () => {
        const body = await call(() => client.post(lockPath(documentId)))
        expectBody(body, (value) => isObject(value) && typeof value.granted === 'boolean', 'lock answer')
        return { granted: body.granted, lock: toLock(body.lock) }
      }),

    renew: (documentId) =>
      changing(documentId, async () => {
        const body = await call(() => client.put(lockPath(documentId)))
        expectBody(body, isObject, 'lock answer')
        return { lock: toLock(body.lock) }
      }),

    release: (documentId) =>
      changing(documentId, async () => {
        await call(() => client.delete(lockPath(documentId)))
      }),

    assertHeld: (documentId) =>
      changing(documentId, async () => {
        const body = await call(() => client.put(lockPath(documentId)))
        expectBody(body, (value) => isObject(value) && isObject(value.lock), 'lock answer')
      }),

    subscribe(documentId, listener) {
      let last // undefined = nothing seen yet
      let busy = false
      const keyOf = (lock) => (lock ? lock.holderId : null)
      const timer = setIntervalImpl(async () => {
        if (busy || !isActive()) return
        busy = true
        try {
          const generation = changes.get(documentId) ?? 0
          const lock = await readLock(documentId)
          if ((changes.get(documentId) ?? 0) !== generation) return // overlapped a change made by this service: the answer may be older than it
          const key = keyOf(lock)
          if (last === undefined || key !== last) {
            last = key
            listener(lock)
          }
        } catch {
          // A failed poll says nothing about the lock: keep the last known state (the server checks every write anyway).
        } finally {
          busy = false
        }
      }, intervalMs)
      timer?.unref?.()
      return () => clearIntervalImpl(timer)
    },
  }
}

// ---------------------------------------------------------------- approval and versions (decisions 6, 14, 39)

// An approval is based on the revision of the content the ACTIVE REVIEW SESSION loaded or last wrote: the session passes it with the request
// (`{ baseRevision }`, its own store's validated base, L-3), so a stale approval is refused by the server (`revisionConflict`). `revisionOf(documentId)`
// is an OPTIONAL fallback for embedders and tests only: the application does NOT wire it, so no service-wide revision (which another load or
// screen may have moved) can ever be used. Without a revision nothing is sent (a revision is never guessed).
export function createHttpApprovalService({ client = defaultClient, revisionOf = () => undefined } = {}) {
  const call = createCaller(toSystemError)
  return {
    isMock: false,

    requestDocumentApproval: async (documentId, { baseRevision: sessionRevision } = {}) => {
      const baseRevision = Number.isInteger(sessionRevision) ? sessionRevision : revisionOf(documentId)
      if (!Number.isInteger(baseRevision)) throw new SystemError(WORKFLOW_ERROR.invalidState, { message: 'The document must be loaded before it is approved.' })
      const body = await call(() => client.post(`/documents/${idSegment(documentId)}/approval`, { baseRevision }))
      expectBody(body, (value) => isObject(value) && Number.isInteger(value.revision), 'approval answer')
    },

    // Admin only (the server decides). The previous approved version stays; the new one needs its own approval.
    requestNewEditableVersion: async (documentId) => {
      const body = await call(() => client.post(`/documents/${idSegment(documentId)}/versions`))
      expectBody(body, (value) => isObject(value) && Number.isInteger(value.revision), 'new-version answer')
    },
  }
}

// ---------------------------------------------------------------- export (decisions 8, 46; generated by the BACKEND, D3)

const sourcePagesOf = (header) =>
  String(header ?? '')
    .split(',')
    .map((part) => Number(part.trim()))
    .filter((page) => Number.isInteger(page) && page >= 1)

// The frontend never builds DOCX, XLSX or PDF: it requests, downloads and reports. A body that is not what was asked for
// (empty, or a JSON/HTML error page for a binary format) is an error, never a "successful" download.
export function createHttpExportService({ client = defaultClient } = {}) {
  const call = createCaller(toSystemError)
  return {
    isMock: false,

    exportDocument: async ({ documentId, format }, { signal } = {}) => {
      if (!EXPORT_FORMAT_LIST.includes(format)) throw new SystemError(SYSTEM_ERROR.invalidInput, { fields: { format: 'unknownFormat' } })
      const result = await call(() => client.post(`/documents/${idSegment(documentId)}/exports`, { format }, { responseType: 'blob', signal, timeoutMs: UPLOAD_TIMEOUT_MS }))
      const { blob, contentType, fileName, headers } = result ?? {}
      const lenient = /json|html/i.test(contentType ?? '') && format !== 'json'
      if (!(blob instanceof Blob) || blob.size === 0 || lenient) throw new SystemError(SYSTEM_ERROR.unknown, { message: 'The server did not send a file.' })
      const pageCount = Number(headers?.get?.('x-aidp-page-count'))
      const version = Number(headers?.get?.('x-aidp-version'))
      const sourcePages = sourcePagesOf(headers?.get?.('x-aidp-source-pages'))
      return {
        format,
        fileName: fileName ?? `${documentId}.${EXPORT_FORMAT_INFO[format].extension}`,
        pageCount: Number.isInteger(pageCount) && headers?.get?.('x-aidp-page-count') ? pageCount : sourcePages.length > 0 ? sourcePages.length : null,
        sourcePages,
        version: Number.isInteger(version) && headers?.get?.('x-aidp-version') ? version : null,
        simulated: false,
        blob,
      }
    },

    // The COMPLETE original document, separately from any export.
    getOriginal: async (documentId, { signal } = {}) => {
      const result = await call(() => client.get(`/documents/${idSegment(documentId)}/original`, { responseType: 'blob', signal }))
      expectBody(result?.blob, (blob) => blob instanceof Blob && blob.size > 0, 'original file')
      return { fileName: result.fileName ?? String(documentId), blob: result.blob }
    },
  }
}

// ---------------------------------------------------------------- upload registration, the queue, page processing

const JOB_POLL_MS = 2000
const JOB_MAX_WAIT_MS = 15 * 60 * 1000
// Bounded retries of ONE read while following a job (M-1): the delays before retry 1, 2, ... When the last retry fails too the wait ends with
// processingStatusUnavailable (about 30 s in all), which says nothing about the job. The counter starts again with every poll.
const TRANSIENT_RETRY_DELAYS_MS = Object.freeze([1000, 2000, 4000, 8000, 15000])

// A failure to REACH the server (no answer, a timeout) or a server that answered 5xx: it says nothing about whether the page was processed.
// A confirmed answer (the job FAILED, 401, 403, 404, 409, an invalid body) is never transient.
const isTransientFailure = (error) => error?.code === SYSTEM_ERROR.network || (Number.isInteger(error?.status) && error.status >= 500)

function toJob(dto) {
  if (!isObject(dto) || typeof dto.id !== 'string' || typeof dto.documentId !== 'string' || (dto.kind !== 'document' && dto.kind !== 'page')) return null
  return { id: dto.id, kind: dto.kind, documentId: dto.documentId, pageNumber: Number.isInteger(dto.pageNumber) ? dto.pageNumber : null, attempt: Number.isInteger(dto.attempt) ? dto.attempt : null, position: Number.isInteger(dto.position) ? dto.position : null, state: dto.state === 'running' ? 'running' : 'queued' }
}

const wait = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })

// `revisionOf(documentId)`: the revision of the content the session holds (reprocessing is based on it, Q-B2).
// `pollMs` / `maxWaitMs` / `sleep`: tuning and tests.
export function createHttpDocumentWorkflowService({ client = defaultClient, revisionOf = () => undefined, pollMs = JOB_POLL_MS, maxWaitMs = JOB_MAX_WAIT_MS, sleep = wait, feed = null, retryDelaysMs = TRANSIENT_RETRY_DELAYS_MS } = {}) {
  const call = createCaller(toSystemError)
  const activeJobs = new Map() // documentId -> [{ pageNumber, attempt }] as last read by prepare()/the waits
  const waiting = new Map() // `${documentId}:${pageNumber}` -> { promise, controller } of the extraction a reopened session adopts
  // Pages whose reprocess request failed WITHOUT an answer (the job may or may not exist on the server). The next request for the page looks
  // for an existing job first, so a retry never creates a duplicate job.
  const uncertainStarts = new Set()
  const keyOf = (documentId, pageNumber) => `${documentId}:${pageNumber}`
  const listeners = new Set()
  const notify = () => {
    for (const listener of [...listeners]) listener()
  }
  if (feed) feed.subscribe(notify)

  async function readJobs(documentId, signal) {
    const body = await call(() => client.get(`/documents/${idSegment(documentId)}/jobs`, { signal }))
    expectBody(body, Array.isArray, 'job list')
    return body.map(toJob).filter(Boolean)
  }

  // Reads ONLY the candidate / page result of a page. It deliberately does NOT go through the document service, because a
  // load there would move the revision a review session saves on (H1: only the session's own writes move it).
  async function readOutcome(documentId, pageNumber, attempt, signal) {
    const body = await call(() => client.get(`/documents/${idSegment(documentId)}`, { signal }))
    const record = toRecord(body)
    if (!record) throw new SystemError(SYSTEM_ERROR.unknown, { message: 'The server sent an invalid document.' })
    const candidate = record.candidates?.[pageNumber]
    if (candidate && (attempt === null || candidate.attempt === attempt)) return { elements: candidate.elements, attempt: candidate.attempt }
    const page = record.snapshot.pages.find((entry) => entry.pageNumber === pageNumber)
    if (page?.processing?.status === 'failed') throw Object.assign(new SystemError(SYSTEM_ERROR.unknown, { message: 'The page could not be processed.' }), { code: page.processing.errorCode ?? 'PROCESSING_FAILED' })
    // A page that had no content is filled by the server directly (no candidate to compare): that is its result.
    if (page?.processing?.status === 'succeeded') return { elements: page.elements, attempt: attempt ?? 1 }
    throw Object.assign(new SystemError(SYSTEM_ERROR.unknown, { message: 'The server reported no result for the page.' }), { code: 'PROCESSING_FAILED' })
  }

  // Runs ONE read with bounded retries and growing delays (M-1). Only a failure to reach the server (or a 5xx) is retried; a confirmed answer
  // (the job failed, 401, 403, 404, 409, an invalid body) and the caller's own cancellation are never retried. When the retries run out the
  // result is processingStatusUnavailable: "we lost contact", which says nothing about the job (it is neither failed nor cancelled).
  async function withTransientRetries(operation, signal) {
    for (let retry = 0; ; retry += 1) {
      try {
        return await operation()
      } catch (error) {
        if (error?.name === 'AbortError' || !isTransientFailure(error)) throw error
        if (retry >= retryDelaysMs.length) throw new SystemError(WORKFLOW_ERROR.processingStatusUnavailable, { message: 'Lost contact with the server while following the page job; the job was not cancelled.' })
        await sleep(retryDelaysMs[retry], signal)
      }
    }
  }

  // Waits until the server's job for this page has left the queue, then reads its outcome. Cancellation (the screen was
  // left) only stops WAITING: the job belongs to the server's queue and goes on (decision 2).
  async function waitForPage(documentId, pageNumber, attempt, signal) {
    const startedAt = Date.now()
    for (;;) {
      // Stopping the WAIT says nothing about the server's job (it is neither cancelled nor failed): a distinct code, never `network`.
      if (Date.now() - startedAt > maxWaitMs) throw new SystemError(WORKFLOW_ERROR.processingWaitTimedOut, { message: 'Stopped waiting for the page result; the server job was not cancelled.' })
      const jobs = await withTransientRetries(() => readJobs(documentId, signal), signal)
      const mine = jobs.filter((job) => job.kind === 'page' && job.pageNumber === pageNumber)
      activeJobs.set(documentId, jobs.filter((job) => job.kind === 'page').map((job) => ({ pageNumber: job.pageNumber, attempt: job.attempt })))
      if (mine.length === 0) break
      await sleep(pollMs, signal)
    }
    activeJobs.set(documentId, (activeJobs.get(documentId) ?? []).filter((job) => job.pageNumber !== pageNumber))
    return withTransientRetries(() => readOutcome(documentId, pageNumber, attempt, signal), signal)
  }

  const pageProcessing = {
    isMock: false,
    // The server's queue keeps working when this screen is closed (decision 2).
    survivesSessionClose: true,

    // The page result arrives as a CANDIDATE (or, for an empty page, as the page content). Existing content is never touched
    // by this call (decision 38).
    // `baseRevision` is the revision of the content of the session that asks (its own store's validated base, L-3); `revisionOf` is only an
    // optional fallback of embedders and tests (the application does not wire it).
    extractPage: async ({ documentId, pageNumber, attempt = null, signal, baseRevision: sessionRevision }) => {
      const baseRevision = Number.isInteger(sessionRevision) ? sessionRevision : revisionOf(documentId)
      if (!Number.isInteger(baseRevision)) throw new SystemError(WORKFLOW_ERROR.invalidState, { message: 'The document must be loaded before a page is reprocessed.' })
      const key = keyOf(documentId, pageNumber)
      // DUPLICATE GUARD (M-1). When a job for this page may already exist (a request that got no answer, or a job this adapter is still
      // following), the server's queue is asked FIRST and an existing job is followed instead of creating a second one. If it cannot be
      // asked, nothing is sent: a duplicate is worse than a delay.
      let job = null
      if (uncertainStarts.has(key) || (activeJobs.get(documentId) ?? []).some((entry) => entry.pageNumber === pageNumber)) {
        const jobs = await withTransientRetries(() => readJobs(documentId, signal), signal)
        job = jobs.find((entry) => entry.kind === 'page' && entry.pageNumber === pageNumber) ?? null
        uncertainStarts.delete(key)
      }
      if (!job) {
        let answer
        try {
          answer = await call(() => client.post(`/documents/${idSegment(documentId)}/pages/${pageNumber}/reprocess`, { baseRevision }, { signal }))
        } catch (error) {
          // No answer: the job may or may not exist. That is not a processing failure, and the next request looks for the job first.
          if (isTransientFailure(error)) {
            uncertainStarts.add(key)
            throw new SystemError(WORKFLOW_ERROR.processingStatusUnavailable, { message: 'The reprocess request got no answer; it is not known whether the job started.' })
          }
          throw error
        }
        job = toJob(answer)
      }
      if (!job) throw new SystemError(SYSTEM_ERROR.unknown, { message: 'The server sent an invalid job.' })
      activeJobs.set(documentId, [...(activeJobs.get(documentId) ?? []).filter((entry) => entry.pageNumber !== pageNumber), { pageNumber, attempt: job.attempt }])
      notify()
      const outcome = await waitForPage(documentId, pageNumber, job.attempt ?? attempt, signal)
      notify()
      return outcome
    },

    // The session was closed: the server's job simply goes on, but THIS adapter stops following it for that session (L-2): the wait it started
    // for an adopted page is aborted at once, so no obsolete polling continues. Cancelling the wait never cancels the job.
    detach({ documentId, pageNumber } = {}) {
      const key = keyOf(documentId, pageNumber)
      const entry = waiting.get(key)
      if (!entry) return
      waiting.delete(key)
      entry.controller.abort()
    },

    // The signed-in user changed or signed out: every wait is stopped and everything this adapter remembers about jobs is forgotten (L-2).
    reset() {
      for (const entry of waiting.values()) entry.controller.abort()
      waiting.clear()
      activeJobs.clear()
      uncertainStarts.clear()
    },

    // Reads the pages the server is still processing for a document (an asynchronous read) so that the SYNCHRONOUS
    // `getActivePages` below can answer when a review session is built. useReviewSession calls it before creating the session.
    prepare: async (documentId, { signal } = {}) => {
      const jobs = await readJobs(documentId, signal)
      activeJobs.set(documentId, jobs.filter((job) => job.kind === 'page').map((job) => ({ pageNumber: job.pageNumber, attempt: job.attempt })))
    },

    getActivePages: (documentId) => [...(activeJobs.get(documentId) ?? [])],

    // A reopened session waits for a page the server is still working on (decision 2).
    adopt: ({ documentId, pageNumber }) => {
      const key = keyOf(documentId, pageNumber)
      let entry = waiting.get(key)
      if (!entry) {
        const job = (activeJobs.get(documentId) ?? []).find((candidate) => candidate.pageNumber === pageNumber)
        const controller = new AbortController() // aborted by detach() / reset(): the polling ends with the session that wanted it
        const promise = waitForPage(documentId, pageNumber, job?.attempt ?? null, controller.signal)
        entry = { promise, controller }
        waiting.set(key, entry)
        promise
          .catch(() => {}) // the session handles the failure; this only prevents an unhandled rejection of the shared promise
          .finally(() => {
            if (waiting.get(key) === entry) waiting.delete(key)
          })
      }
      return entry.promise
    },
  }

  return {
    isMock: false,

    getUploadAvailability: async ({ signal } = {}) => {
      const body = await call(() => client.get('/uploads/availability', { signal }))
      expectBody(body, (value) => isObject(value) && typeof value.available === 'boolean', 'availability answer')
      return { available: body.available, reason: body.available ? null : (body.reason ?? WORKFLOW_ERROR.storageFull) }
    },

    // Called ONLY when the user presses "Start processing" (decision 41). The WHOLE original goes up with the selected page
    // numbers; the server validates type, size, pages and space again, stores the original, registers Pending and queues it.
    registerDocument: async (request, { signal } = {}) => {
      if (!(request?.file instanceof Blob) || !Array.isArray(request?.pageSelection?.pages)) throw new SystemError(SYSTEM_ERROR.invalidInput, { fields: { file: 'required' } })
      const form = new FormData()
      form.append('file', request.file, request.fileName ?? request.file.name ?? 'document')
      form.append('selectedPages', JSON.stringify(request.pageSelection.pages))
      const body = await call(() => client.post('/documents', form, { timeoutMs: UPLOAD_TIMEOUT_MS, signal }))
      expectBody(body, (value) => isObject(value) && typeof value.documentId === 'string' && value.documentId !== '', 'registration answer')
      notify()
      return { documentId: body.documentId, queuePosition: Number.isInteger(body.queuePosition) ? body.queuePosition : 0 }
    },

    // A retry WITHOUT a new upload (decision 11).
    retryDocument: async (documentId) => {
      const job = await call(() => client.post(`/documents/${idSegment(documentId)}/retry`))
      expectBody(job, isObject, 'retry answer')
      notify()
    },

    // The caller's own jobs (the server scopes them); FIFO position = place among the waiting document jobs.
    getQueue: async ({ signal } = {}) => {
      const body = await call(() => client.get('/queue', { signal }))
      expectBody(body, (value) => isObject(value) && Array.isArray(value.jobs), 'queue answer')
      const jobs = body.jobs.map(toJob).filter(Boolean)
      // The server's own `position` when it sends one; otherwise the FIFO place among the waiting jobs, in the order received.
      let place = 0
      return { blocked: body.blocked ?? null, jobs: jobs.map((job) => (job.state === 'queued' ? { ...job, position: job.position ?? ++place } : { ...job, position: null })) }
    },

    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    pageProcessing,
  }
}
