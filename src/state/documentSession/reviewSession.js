// Review session: everything the review page needs, without React.
//
// It COMPOSES the Phase 1 pieces instead of replacing them:
//   - the canonical document and every edit go through the Phase 1 reducer
//     (createEditorReducer / ACTION); the session never mutates the document;
//   - the autosave controller hands the serialized pages that CHANGED to the
//     configured store (never the whole document) and reports only what the
//     store acknowledged;
//   - the (mock) processing service feeds Phase 1's `extractionApplied`;
//   - approval rules are the pure functions of domain/document/approval.js.
//
// The session adds only UI-level state that is NOT part of the canonical model:
// save status, which pages are processing, pending re-extraction candidates
// (the "compare before replacing" step), the attempt history, the edit lock and the
// document's approval status. That state lives in memory with the session.
//
// Batch D: the session no longer OWNS processing. Page (re)processing goes to the central
// queue through the `processing` port; when the port `survivesSessionClose` (the queue
// simulation does), leaving the screen does NOT cancel the work (decision 2): the session
// hands the running pages over (`detach`) and the queue finishes them into the store; a
// reopened session takes them back (`adopt`). Ports without that flag (the plain mock used by
// older tests) are cancelled on close as before.

import { canViewDocument } from '../../domain/document/access.js'
import { canEditDocument, canCreateNewVersion, getApprovalEligibility, isDocumentApproved, APPROVAL_STATUS } from '../../domain/document/approval.js'
import { addAcceptedResult, appendAttempt, ATTEMPT_SCOPE, ATTEMPT_STATUS, ATTEMPT_TRIGGER, nextAttemptNumber, updateAttempt } from '../../domain/document/attempts.js'
import { findPage } from '../../domain/document/document.js'
import { hasMeaningfulContent } from '../../domain/document/elements.js'
import { checkExtractionResult, INVALID_EXTRACTION_RESULT } from '../../domain/document/extractionResult.js'
import { generateId as defaultGenerateId } from '../../domain/document/ids.js'
import { PROCESSING_STATUS } from '../../domain/document/schema.js'
import { SAVE_STATUS } from '../../domain/document/saveStatus.js'
import { parseDocumentJson, serializeDocument, serializeEditablePage, serializePage } from '../../domain/document/serialization.js'
import { validateElements } from '../../domain/document/validation.js'
import { createAutosaveController } from '../../services/autosaveController.js'
import { approvalService as defaultApprovalService, ApprovalNotConnectedError } from '../../services/approvalService.js'
import { WORKFLOW_ERROR } from '../../services/workflowErrors.js'
import { REVALIDATION_REASON } from '../auth/unsavedWork.js'
import { ACTION, createEditorReducer, createInitialEditorState } from './documentReducer.js'

// Reasons shown when leaving the page would lose or interrupt work.
export const LEAVE_REASON = Object.freeze({
  unsavedChanges: 'unsavedChanges',
  processingActive: 'processingActive',
  pendingComparison: 'pendingComparison',
  temporaryStorage: 'temporaryStorage',
})

export const SESSION_ERROR = Object.freeze({
  documentApproved: 'DOCUMENT_APPROVED',
  pageProcessing: 'PAGE_PROCESSING',
  actionNotAllowed: 'ACTION_NOT_ALLOWED',
  notEligible: 'NOT_ELIGIBLE',
  noPermission: 'NO_PERMISSION',
  approvalPending: 'APPROVAL_PENDING',
  // Another user holds the document's edit lock, or this user's lock ended (decision 47).
  lockNotHeld: 'LOCK_NOT_HELD',
  // Text typed but not committed was saved to the page while the user was deciding:
  // the content they compared is not the current content any more.
  pendingEditsCommitted: 'PENDING_EDITS_COMMITTED',
  // Authentication ended (or the preserved edits could not be revalidated yet): nothing protected may be done (Decision 51).
  accessSuspended: 'ACCESS_SUSPENDED',
})

// The access state of a session (Decision 51). `ok`: normal. `suspended`: authentication ended, the edits are preserved in memory
// and every protected operation is refused. `blocked`: the user signed in again but the preserved edits could not be revalidated
// (`reason`, REVALIDATION_REASON); they are shown read-only and nothing is saved, processed or approved until a check succeeds.
export const ACCESS_STATUS = Object.freeze({ ok: 'ok', suspended: 'suspended', blocked: 'blocked' })

// The refusal of a write while the session is suspended or blocked. It carries a code only: never content.
class AccessSuspendedError extends Error {
  constructor() {
    super('Authentication is required before this can be saved.')
    this.name = 'AccessSuspendedError'
    this.code = 'unauthenticated'
  }
}

// How a failed check on the server maps to a REVALIDATION_REASON (codes only, never the server's text).
function revalidationReasonOf(error) {
  switch (error?.code) {
    case 'unauthenticated':
    case 'sessionExpired':
      return REVALIDATION_REASON.sessionExpired
    case 'forbidden':
    case 'notFound':
      return REVALIDATION_REASON.accessLost
    case 'accountDisabled':
      return REVALIDATION_REASON.accountUnavailable
    case 'network':
      return REVALIDATION_REASON.network
    default:
      return REVALIDATION_REASON.unknown
  }
}

export class SessionLoadError extends Error {
  constructor(errors) {
    super('The saved document could not be loaded.')
    this.name = 'SessionLoadError'
    this.errors = errors
  }
}

const CONTENT_ACTIONS = new Set([
  ACTION.elementAdded,
  ACTION.elementEdited,
  ACTION.elementRemoved,
  ACTION.elementMoved,
  ACTION.elementTypeChanged,
  ACTION.tableCellEdited,
  ACTION.tableRowAdded,
  ACTION.tableRowRemoved,
  ACTION.tableColumnAdded,
  ACTION.tableColumnRemoved,
  ACTION.pageContentEdited, // M1: the document editor's whole-page edit (documentReducer.js replacePageContent)
])
const HISTORY_ACTIONS = new Set([ACTION.undone, ACTION.redone])
// Actions the UI may dispatch. Processing actions go through the session's own
// methods so the processing state, candidates and autosave stay consistent.
const PUBLIC_ACTIONS = new Set([...CONTENT_ACTIONS, ...HISTORY_ACTIONS, ACTION.pageSelected, ACTION.pageReviewConfirmed, ACTION.errorDismissed])

export function createReviewSession({
  record,
  store,
  processing,
  role,
  generateId = defaultGenerateId,
  now = () => new Date(),
  autosaveOptions,
  approvalService = defaultApprovalService,
  autoProcess = true,
  userId, // the signed-in user's id; with the record's owner it decides who may approve (decision 39)
  lockService = null, // the document edit lock (decision 47); without one the session may always edit
  // Reads the document's CURRENT summary from the server (`{ ownerId, revision, ... }` or null) for the re-check that follows an
  // expired authentication (Decision 51). It must NOT move the revision this session saves on. Without one the access and
  // revision checks are skipped (older callers).
  accessCheck = null,
}) {
  // ---- load the stored document (validated; nothing is repaired) -----------
  const parsed = parseDocumentJson(JSON.stringify(record.snapshot))
  if (!parsed.ok) throw new SessionLoadError(parsed.errors)

  const reducer = createEditorReducer({ generateId })
  let editor = createInitialEditorState(parsed.document)
  // The page objects the store is known to hold. A page whose object differs from
  // this one has changed since it was last stored, and only those pages are saved.
  const persistedPages = new Map(parsed.document.pages.map((page) => [page.pageNumber, page]))

  // A page left "processing" by a previous session can no longer finish. This
  // session never writes that transient status to the store (see persist()), so
  // it only comes from other writers. A page that already holds a successful
  // extraction is restored as succeeded (its content, corrections and review are
  // untouched); a page without one is marked failed so it can be retried.
  // Pages the queue is still working on are NOT interrupted: the session takes them back in open().
  const stillRunning = new Set((processing.getActivePages?.(record.id) ?? []).map((job) => job.pageNumber))
  let recovered = false
  for (const page of editor.document.pages) {
    if (page.processing.status === PROCESSING_STATUS.processing && !stillRunning.has(page.pageNumber)) {
      const hadExtraction = page.originalExtraction !== null && page.originalExtraction !== undefined
      editor = reducer(editor, {
        type: ACTION.pageProcessingStatusSet,
        pageNumber: page.pageNumber,
        status: hadExtraction ? PROCESSING_STATUS.succeeded : PROCESSING_STATUS.failed,
        errorCode: hadExtraction ? null : 'PROCESSING_INTERRUPTED',
      })
      recovered = true
    }
  }
  const remembered = record.lastVisitedPage
  if (remembered !== null && remembered !== undefined && editor.document.selectedPages.includes(remembered)) {
    editor = reducer(editor, { type: ACTION.pageSelected, pageNumber: remembered })
  }

  // ---- state ---------------------------------------------------------------
  const listeners = new Set()
  const controllers = new Map() // pageNumber -> AbortController of the running extraction
  const statusBeforeProcessing = new Map() // pageNumber -> { status, errorCode } to restore if the run is cancelled
  const pendingFlushers = new Map() // key -> function that commits that input's typed text (see setUncommitted)
  const attemptCounts = {}
  const attemptEntryIds = new Map() // 'page:attempt' -> id of the stored attempt entry (so a decision updates it)
  const uncommitted = new Set() // keys of inputs whose typed text was not committed to the document yet
  let closed = false
  let recoveryPending = recovered // the recovered state still has to be stored (done in open(), never at creation)

  // A result that arrived while no session was open waits in the record for the user's decision
  // (decision 40: only an undecided result; a rejected one is never kept). It is shown again here.
  const initialCandidates = {}
  for (const [key, candidate] of Object.entries(record.candidates ?? {})) {
    const pageNumber = Number(key)
    const checked = checkExtractionResult(editor.document, pageNumber, candidate?.elements)
    if (!checked.ok) continue
    initialCandidates[pageNumber] = { attempt: candidate.attempt, elements: checked.elements, receivedAt: candidate.receivedAt }
    const waiting = (record.attempts ?? []).find((entry) => entry.pageNumber === pageNumber && entry.attempt === candidate.attempt && entry.status === ATTEMPT_STATUS.awaitingDecision)
    if (waiting) attemptEntryIds.set(`${pageNumber}:${candidate.attempt}`, waiting.id)
  }

  const ownsDocument = userId === undefined ? true : record.ownerId === userId
  let view = {
    editor,
    save: { status: SAVE_STATUS.saved, error: null },
    processingPages: [], // page numbers with a running extraction
    candidates: initialCandidates, // pageNumber -> { attempt, elements, receivedAt }
    attempts: {}, // pageNumber -> [{ attempt, outcome, at }]
    notices: {}, // pageNumber -> { code, errorCode? } last processing notice
    approvalStatus: record.approval?.status ?? APPROVAL_STATUS.none,
    approvalPending: false, // an approval request is in flight: the document must not change
    // The edit lock (decision 47): null without a lock service; otherwise
    //   { status: 'checking' | 'held' | 'readOnly' | 'lost' | 'available', holderName, expiresAt }
    lock: lockService ? { status: 'checking', holderName: null, expiresAt: null } : null,
    lastSavedAt: null, // when the storage last acknowledged a save of this session's edits
    role,
    // Decision 51: see ACCESS_STATUS.
    access: { status: ACCESS_STATUS.ok, reason: null },
    hasEdits: false,
    uncommittedCount: 0,
    isTemporaryStorage: !store.isDurable,
  }

  function setView(patch) {
    view = { ...view, ...patch }
    for (const listener of listeners) listener()
  }

  // ---- autosave --------------------------------------------------------------
  // Stores only the pages that changed since they were last stored. A page is
  // marked as stored only after the store acknowledged it, so a failed or still
  // running save never hides a change: the next save sends it again. A store
  // without savePages gets the whole document (older stores keep working).
  //
  // "processing" is a transient state of THIS session (the run cannot continue
  // after a reload), so it is never written: while a run is active the page is
  // stored with the status it had before the run. Otherwise a page that was
  // already extracted would come back as failed if the tab died mid-run.
  function storable(page) {
    const before = statusBeforeProcessing.get(page.pageNumber)
    if (page.processing.status !== PROCESSING_STATUS.processing || !before) return page
    return { ...page, processing: { status: before.status, errorCode: before.errorCode } }
  }

  // A page needs saving only when its EDITABLE content changed (its elements or the user's own review confirmation). A change of the page's
  // processing state or preserved original extraction is the SERVER's data (M-2): it is never part of a save, so it never makes a page "changed".
  const editableChanged = (page) => {
    const stored = persistedPages.get(page.pageNumber)
    return stored === undefined || stored.elements !== page.elements || stored.review !== page.review
  }

  async function persist() {
    const { document } = view.editor
    const changed = document.pages.filter(editableChanged)
    if (changed.length === 0) {
      for (const page of document.pages) persistedPages.set(page.pageNumber, page) // only server-owned data differed: nothing to send
      return
    }
    // Authentication ended or the edits could not be revalidated: nothing is sent (the edits stay in memory).
    if (view.access.status !== ACCESS_STATUS.ok) throw new AccessSuspendedError()
    await assertLock() // the server checks the lock on every save (decision 47)
    if (typeof store.savePages === 'function') {
      for (const page of changed) {
        const check = validateElements(page.elements)
        if (!check.valid) throw new Error(`Page ${page.pageNumber} is not valid and was not saved.`)
      }
      // The request carries ONLY the editable part of the changed pages (serializeEditablePage): never the processing state, the preserved
      // original extraction or any attempt history. Those are the server's (M-2).
      await store.savePages(record.id, changed.map(serializeEditablePage))
      for (const page of changed) persistedPages.set(page.pageNumber, page)
    } else {
      // An older store that takes the whole document: the same rule, what it receives holds editable content only.
      await store.saveDraft(record.id, serializeDocument({ ...document, pages: document.pages.map(storable) }))
      for (const page of document.pages) persistedPages.set(page.pageNumber, page)
    }
  }

  const autosave = createAutosaveController({ ...autosaveOptions, save: persist })
  autosave.subscribe((save) => {
    const justSaved = save.status === SAVE_STATUS.saved && view.hasEdits && view.save.status !== SAVE_STATUS.saved
    setView({ save: { status: save.status, error: save.error }, ...(justSaved ? { lastSavedAt: now().toISOString() } : {}) })
  })

  // SERVER-OWNED page state (M-2): the processing status and the preserved original extraction are never sent in a save. A store that PLAYS the
  // server (the in-memory development store: it has `writeServerPages`) is told here, through its own server-side door, what the session
  // derived from a processing result. The real server owns this state itself, so the HTTP store has no such door and nothing is sent.
  function reportServerPageState(pageNumber) {
    if (typeof store.writeServerPages !== 'function' || typeof store.peek !== 'function') return
    const page = getPage(pageNumber)
    const stored = store.peek(record.id)?.snapshot.pages.find((candidate) => candidate.pageNumber === pageNumber)
    if (!page || !stored) return
    const full = serializePage(storable(page), true)
    if (JSON.stringify(stored.processing) === JSON.stringify(full.processing) && JSON.stringify(stored.originalExtraction ?? null) === JSON.stringify(full.originalExtraction ?? null)) return
    Promise.resolve(store.writeServerPages(record.id, [{ ...stored, processing: full.processing, originalExtraction: full.originalExtraction }])).catch(() => {})
  }

  function applyToEditor(action) {
    const before = view.editor
    const after = reducer(before, action)
    if (after === before) return after
    const documentChanged = after.document !== before.document
    // Flag the change as unsaved BEFORE publishing the new document, so nobody
    // can ever observe changed content together with a "saved" status.
    if (documentChanged) autosave.markDirty()
    setView({ editor: after, hasEdits: view.hasEdits || documentChanged })
    if (documentChanged && (action.type === ACTION.pageProcessingStatusSet || action.type === ACTION.extractionApplied)) reportServerPageState(action.pageNumber)
    return after
  }

  const getPage = (pageNumber) => findPage(view.editor.document, pageNumber)
  const isApproved = () => isDocumentApproved(view.approvalStatus)

  // The revision of the content THIS session loaded or last wrote (its own store's validated base, L-3). Approval and reprocessing requests are
  // based on it and on nothing else: a service-wide value could have been moved by another load or screen. undefined for a store without one.
  const sessionBaseRevision = () => (typeof store.baseRevision === 'function' ? store.baseRevision() : undefined)

  // ---- the edit lock (decision 47) -----------------------------------------------------------
  // One editor at a time. Without a lock service the session may always edit (older callers).
  let leaseMs = null // the lease the service gave at the last (re)acquire: renewal starts at half of it
  let renewing = false
  const lockStatus = () => (lockService ? view.lock.status : 'held')
  const accessIsOk = () => view.access.status === ACCESS_STATUS.ok
  const canEditNow = () => lockStatus() === 'held' && accessIsOk()

  // M2: may THIS user edit this document at all? (View permission and "not approved"; the server decides again on every call.) Sessions of older
  // callers that know neither role nor user keep the old behaviour (always eligible).
  const mayEdit = () => userId === undefined || role === undefined || canViewDocument({ role, userId, ownerId: record.ownerId })

  let leaseTimer = null
  const stopLeaseTimer = () => {
    clearTimeout(leaseTimer)
    leaseTimer = null
  }

  function setLock(patch) {
    if (!lockService) return
    setView({ lock: { ...view.lock, ...patch } })
    if (patch.status && patch.status !== 'held') stopLeaseTimer()
  }

  // The service said this user no longer holds the lock: editing stops, what was saved stays.
  function applyLockLoss(error) {
    const heldByOther = error?.code === WORKFLOW_ERROR.lockHeld
    setLock({ status: heldByOther ? 'readOnly' : 'lost', expiresAt: null })
  }

  // M2: the lease ends at `expiresAt` and the editor must stop THEN, not at the next poll of the server: when the time comes without a renewal
  // the lock counts as lost (the service has already ended it) and editing stops at once. Typing renews it before that (renewLockIfNeeded).
  function armLeaseTimer() {
    stopLeaseTimer()
    if (!lockService || closed || lockStatus() !== 'held' || !view.lock.expiresAt) return
    const wait = new Date(view.lock.expiresAt).getTime() - now().getTime()
    leaseTimer = setTimeout(() => {
      leaseTimer = null
      if (closed || lockStatus() !== 'held') return
      if (new Date(view.lock.expiresAt).getTime() > now().getTime()) armLeaseTimer() // renewed meanwhile
      else applyLockLoss({ code: WORKFLOW_ERROR.lockLost })
    }, Math.max(0, wait) + 5)
    leaseTimer.unref?.() // a pending lease never keeps a process (a test run) alive
  }

  async function assertLock() {
    if (!lockService || isApproved()) return
    try {
      await lockService.assertHeld(record.id)
    } catch (error) {
      if (error?.code === WORKFLOW_ERROR.lockHeld || error?.code === WORKFLOW_ERROR.lockLost) applyLockLoss(error)
      throw error
    }
  }

  // Takes the document's lock (M2: this is what opening the review does by itself, and what "Start editing" / the retry button repeat).
  //   - ONE request at a time: asking again while one is on its way returns that same request (React may mount a screen twice, a user may
  //     click twice) — no duplicate calls, no two answers racing each other;
  //   - an answer that arrives after the session was closed, or after the document was approved, is never applied: a lock it granted is
  //     given back (only a lock THIS user was granted: the service never lets anyone release another user's lock);
  //   - granted: editing is enabled (and the lease timer armed); somebody else holds it: read-only with their name ("readOnly");
  //     the service could not be reached or failed: read-only with an explicit retry ("error", never presented as "your lock ended");
  //   - not allowed to edit at all ("unauthorized"), and an approved document, never ask for a lock.
  let acquiring = null
  function acquireLock() {
    if (!lockService || isApproved()) return Promise.resolve({ ok: true })
    if (!mayEdit()) {
      setLock({ status: 'unauthorized', holderName: null, expiresAt: null })
      return Promise.resolve({ ok: false, code: SESSION_ERROR.noPermission })
    }
    if (acquiring) return acquiring
    const attempt = async () => {
      try {
        const outcome = await lockService.acquire(record.id)
        if (closed || isApproved()) {
          if (outcome.granted) lockService.release(record.id).catch(() => {})
          return { ok: false, stale: true }
        }
        if (outcome.granted) {
          leaseMs = Math.max(1, new Date(outcome.lock.expiresAt).getTime() - now().getTime())
          setLock({ status: 'held', holderName: outcome.lock.holderName, expiresAt: outcome.lock.expiresAt })
          armLeaseTimer()
          return { ok: true }
        }
        setLock({ status: 'readOnly', holderName: outcome.lock.holderName, expiresAt: outcome.lock.expiresAt })
        return { ok: false, code: SESSION_ERROR.lockNotHeld }
      } catch (error) {
        if (closed) return { ok: false, stale: true }
        // The lock service could not be reached (or failed): nothing may be edited without the lock, and the user can try again.
        setLock({ status: 'error', holderName: null, expiresAt: null })
        return { ok: false, code: SESSION_ERROR.lockNotHeld, error }
      }
    }
    acquiring = attempt().finally(() => {
      acquiring = null
    })
    return acquiring
  }

  // Edits keep the lock alive; it is renewed when half of the lease is gone (the lease itself is the service's).
  async function renewLockIfNeeded() {
    if (!lockService || renewing || lockStatus() !== 'held' || leaseMs === null || !accessIsOk()) return
    const remaining = new Date(view.lock.expiresAt).getTime() - now().getTime()
    if (remaining > leaseMs / 2) return
    renewing = true
    try {
      const { lock } = await lockService.renew(record.id)
      setLock({ expiresAt: lock.expiresAt })
      armLeaseTimer()
    } catch (error) {
      applyLockLoss(error)
    } finally {
      renewing = false
    }
  }

  // The least time between two automatic re-acquisitions after a lost lock (a fault such as a clock far off can never make a request loop).
  const AUTO_REACQUIRE_MIN_GAP_MS = 3000
  let lastAutoAcquireAt = -Infinity

  let unsubscribeLock = null
  function watchLock() {
    if (!lockService || unsubscribeLock) return
    unsubscribeLock = lockService.subscribe(record.id, (lock) => {
      if (closed) return
      const mine = lock && (userId === undefined || lock.holderId === userId)
      if (lock && !mine) setLock({ status: 'readOnly', holderName: lock.holderName, expiresAt: lock.expiresAt })
      else if (!lock && lockStatus() === 'held') setLock({ status: 'lost', holderName: null, expiresAt: null }) // the lease ended
      else if (!lock && lockStatus() === 'readOnly') setLock({ status: 'available', holderName: null, expiresAt: null }) // the other editor left
    })
  }

  // ---- attempts and accepted results (decisions 11 and 40) ----------------------------------------
  // Attempt entries carry metadata only (never content) and are kept in the store, independent of the
  // audit log. A decision on a waiting candidate updates the same entry.
  const STATUS_OF_OUTCOME = {
    failed: ATTEMPT_STATUS.failed,
    awaitingDecision: ATTEMPT_STATUS.awaitingDecision,
    applied: ATTEMPT_STATUS.succeeded,
    accepted: ATTEMPT_STATUS.accepted,
    discarded: ATTEMPT_STATUS.rejected,
  }

  function storedAttempts() {
    return (typeof store.peek === 'function' ? store.peek(record.id)?.attempts : null) ?? []
  }

  function persistAttempt(pageNumber, attempt, outcome, extra = {}) {
    if (typeof store.updateMeta !== 'function') return
    const status = STATUS_OF_OUTCOME[outcome]
    const key = `${pageNumber}:${attempt}`
    const attempts = storedAttempts()
    const existingId = attemptEntryIds.get(key)
    const finishedAt = now().toISOString()
    try {
      if (existingId && attempts.some((entry) => entry.id === existingId)) {
        store.updateMeta(record.id, { attempts: updateAttempt(attempts, existingId, { status, finishedAt, ...extra }) })
      } else {
        const id = generateId('att')
        attemptEntryIds.set(key, id)
        store.updateMeta(record.id, {
          attempts: appendAttempt(attempts, { id, scope: ATTEMPT_SCOPE.page, pageNumber, attempt, trigger: ATTEMPT_TRIGGER.reprocess, status, startedAt: extra.startedAt ?? finishedAt, finishedAt, errorCode: extra.errorCode ?? null, actorId: userId ?? null }),
        })
      }
    } catch {
      // Bookkeeping only: it never blocks the user's work.
    }
  }

  function persistAcceptedResult(pageNumber, attempt, elements) {
    if (typeof store.updateMeta !== 'function' || typeof store.peek !== 'function') return
    try {
      store.updateMeta(record.id, { resultHistory: addAcceptedResult(store.peek(record.id).resultHistory, pageNumber, { attempt, acceptedAt: now().toISOString(), elements }) })
    } catch {
      // Bookkeeping only.
    }
  }

  // A server that OWNS the candidate, the accepted-result history and the attempt log (the HTTP document service) has to be told
  // what the user decided (decision 40). It never blocks or fails the user's action: the content on screen is already decided
  // and is saved by the normal save; an undelivered decision is retried by the store. The development store keeps this
  // bookkeeping itself (updateMeta above) and has no such method.
  function reportCandidateDecision(pageNumber, attempt, decision) {
    if (typeof store.decideCandidate !== 'function') return
    try {
      Promise.resolve(store.decideCandidate({ pageNumber, attempt, decision })).catch(() => {})
    } catch {
      // Bookkeeping only.
    }
  }

  function clearStoredCandidate(pageNumber) {
    if (typeof store.updateMeta !== 'function' || typeof store.peek !== 'function') return
    const stored = store.peek(record.id)?.candidates ?? {}
    if (!(pageNumber in stored)) return
    const { [pageNumber]: _removed, ...rest } = stored
    store.updateMeta(record.id, { candidates: rest })
  }

  // A result that waits for the user's decision is kept in the record too, so leaving the screen (or the page
  // closing) at that moment never loses it. It is removed as soon as the user decides (removeCandidate) and
  // only an UNDECIDED result is ever kept here: a rejected one is dropped for good (decision 40).
  function persistCandidate(pageNumber, candidate) {
    if (typeof store.updateMeta !== 'function' || typeof store.peek !== 'function') return
    try {
      store.updateMeta(record.id, { candidates: { ...(store.peek(record.id)?.candidates ?? {}), [pageNumber]: candidate } })
    } catch {
      // Bookkeeping only.
    }
  }

  const startedAtOf = new Map() // pageNumber -> when the running attempt started
  const interruptedPages = new Set() // pages whose wait ended because authentication ended (Decision 51)

  function recordAttempt(pageNumber, attempt, outcome, extra) {
    const list = view.attempts[pageNumber] ?? []
    setView({ attempts: { ...view.attempts, [pageNumber]: [...list, { attempt, outcome, at: now().toISOString() }] } })
    persistAttempt(pageNumber, attempt, outcome, { startedAt: startedAtOf.get(pageNumber), ...extra })
  }

  function setNotice(pageNumber, notice) {
    const next = { ...view.notices }
    if (notice) next[pageNumber] = notice
    else delete next[pageNumber]
    setView({ notices: next })
  }

  // Text that was typed but not committed yet (inputs commit after a short pause
  // or on blur). Actions that depend on the page content commit it first, so they
  // never act on stale content and the typed text is never lost. Returns how many
  // inputs had pending text.
  function commitPendingEdits() {
    const flushers = [...pendingFlushers.values()]
    for (const flush of flushers) flush()
    return flushers.length
  }

  // The next attempt number of a page: after every attempt this session ran AND every one already stored.
  function nextAttempt(pageNumber) {
    return Math.max(attemptCounts[pageNumber] ?? 0, nextAttemptNumber(storedAttempts(), pageNumber) - 1) + 1
  }

  // The status a page has in the store (a page the queue is processing shows "processing" there,
  // which says nothing about what it was before).
  function statusOnDisk(pageNumber) {
    const stored = typeof store.peek === 'function' ? store.peek(record.id)?.snapshot.pages.find((page) => page.pageNumber === pageNumber) : null
    const status = stored?.processing.status
    return status && status !== PROCESSING_STATUS.processing ? stored.processing : { status: PROCESSING_STATUS.notProcessed, errorCode: null }
  }

  // ---- processing (through the queue port) -------------------------------------------------------
  async function processPage(pageNumber) {
    if (!getPage(pageNumber) || controllers.has(pageNumber) || isApproved() || view.approvalPending || closed) return { ok: false }
    if (!accessIsOk()) return { ok: false, code: SESSION_ERROR.accessSuspended }
    if (!canEditNow()) return { ok: false, code: SESSION_ERROR.lockNotHeld }
    commitPendingEdits()
    if (lockService) {
      try {
        await assertLock() // the server checks the lock on every re-processing (decision 47)
      } catch {
        return { ok: false, code: SESSION_ERROR.lockNotHeld }
      }
      if (controllers.has(pageNumber) || closed) return { ok: false }
    }
    const attempt = nextAttempt(pageNumber)
    return runExtraction(pageNumber, attempt, (signal) => processing.extractPage({ documentId: record.id, pageNumber, attempt, signal, baseRevision: sessionBaseRevision() }))
  }

  // Waits for a page the queue was already working on when this session opened.
  function adoptRun(pageNumber, attempt, promise) {
    return runExtraction(pageNumber, attempt, () => promise)
  }

  async function runExtraction(pageNumber, attempt, start) {
    const page = getPage(pageNumber)
    const wasRunning = page.processing.status === PROCESSING_STATUS.processing
    const previous = wasRunning ? statusOnDisk(pageNumber) : page.processing
    const previousStatus = previous.status
    const previousErrorCode = previous.errorCode
    const controller = new AbortController()
    controllers.set(pageNumber, controller)
    statusBeforeProcessing.set(pageNumber, { status: previousStatus, errorCode: previousErrorCode })
    startedAtOf.set(pageNumber, now().toISOString())
    setNotice(pageNumber, null)
    applyToEditor({ type: ACTION.pageProcessingStatusSet, pageNumber, status: PROCESSING_STATUS.processing })
    setView({ processingPages: [...controllers.keys()] })

    let outcome
    try {
      outcome = { result: await start(controller.signal) }
    } catch (error) {
      outcome = { error }
    }
    // A run that was cancelled (the session was closed, perhaps re-opened since)
    // must not touch the bookkeeping of a newer run of the same page.
    const isCurrentRun = controllers.get(pageNumber) === controller
    if (isCurrentRun) {
      controllers.delete(pageNumber)
      statusBeforeProcessing.delete(pageNumber)
    }
    if (closed || controller.signal.aborted || !isCurrentRun) return { ok: false }
    // Authentication ended while the page was being waited for (Decision 51): that is NOT a processing failure. The server's job is
    // untouched; this session stops waiting, keeps the content and status it had and looks for the job again once access is
    // restored (see resumeAfterAuth). No attempt is recorded and the page is not marked failed.
    if (outcome.error?.code === 'unauthenticated' || !accessIsOk()) {
      interruptedPages.add(pageNumber)
      applyToEditor({ type: ACTION.pageProcessingStatusSet, pageNumber, status: previousStatus, errorCode: previousErrorCode })
      setView({ processingPages: [...controllers.keys()] })
      return { ok: false, code: SESSION_ERROR.accessSuspended }
    }
    // The wait ENDED (the frontend's limit), which says nothing about the server's job: it is not cancelled and not failed. No failed
    // attempt, no failed page: the content and status stay as they were and the user is told that the result may still arrive.
    if (outcome.error?.code === WORKFLOW_ERROR.processingWaitTimedOut) {
      applyToEditor({ type: ACTION.pageProcessingStatusSet, pageNumber, status: previousStatus, errorCode: previousErrorCode })
      setView({ processingPages: [...controllers.keys()] })
      setNotice(pageNumber, { code: 'reprocessWaitTimedOut' })
      return { ok: false, code: WORKFLOW_ERROR.processingWaitTimedOut }
    }
    // LOST CONTACT with the server while following the job (M-1): the bounded retries ran out, or the request itself got no answer. That says
    // nothing about the job: no failed attempt is recorded, the page is NOT marked failed (so no false failed state is ever saved), its content and
    // status stay as they were and the user is told that the result may still arrive. The server's job is untouched, and the next request for
    // the page looks for it first, so no duplicate job is created.
    if (outcome.error?.code === WORKFLOW_ERROR.processingStatusUnavailable || outcome.error?.code === 'network') {
      applyToEditor({ type: ACTION.pageProcessingStatusSet, pageNumber, status: previousStatus, errorCode: previousErrorCode })
      setView({ processingPages: [...controllers.keys()] })
      setNotice(pageNumber, { code: 'reprocessConnectionLost' })
      return { ok: false, code: WORKFLOW_ERROR.processingStatusUnavailable }
    }
    // Only a run that really finished uses up its attempt number.
    attemptCounts[pageNumber] = attempt
    setView({ processingPages: [...controllers.keys()] })

    const hasContent = hasMeaningfulContent(getPage(pageNumber).elements)

    // A result is only used if the service succeeded AND the result is valid (a
    // list of canonical elements with unique IDs that do not clash with the rest
    // of the document). Nothing is repaired and nothing invalid is ever applied
    // to the page or kept as a candidate.
    let failure = outcome.error ? { errorCode: outcome.error.code ?? 'PROCESSING_FAILED', error: outcome.error } : null
    let elements = null
    if (!failure) {
      const checked = checkExtractionResult(view.editor.document, pageNumber, outcome.result?.elements)
      if (checked.ok) elements = checked.elements
      else failure = { errorCode: INVALID_EXTRACTION_RESULT, error: Object.assign(new Error('The extraction result is not valid.'), checked) }
    }
    if (!failure && !hasContent) {
      // Nothing to protect on the page: apply the result (Phase 1 re-validates it).
      const after = applyToEditor({ type: ACTION.extractionApplied, pageNumber, elements })
      if (after.lastError) {
        failure = { errorCode: INVALID_EXTRACTION_RESULT, error: Object.assign(new Error(after.lastError.message), after.lastError) }
      }
    }

    if (failure) {
      // Existing content and corrections are untouched (the current result is always kept when a
      // re-processing fails, decision 38). Without content the page is marked failed (never left
      // "processing"); with content its previous status is restored and the user is told.
      if (hasContent) {
        applyToEditor({ type: ACTION.pageProcessingStatusSet, pageNumber, status: previousStatus, errorCode: previousErrorCode })
        setNotice(pageNumber, { code: 'reprocessFailed', errorCode: failure.errorCode })
      } else {
        applyToEditor({ type: ACTION.pageProcessingStatusSet, pageNumber, status: PROCESSING_STATUS.failed, errorCode: failure.errorCode })
      }
      recordAttempt(pageNumber, attempt, 'failed', { errorCode: failure.errorCode })
      return { ok: false, error: failure.error }
    }

    if (hasContent) {
      // Never replace existing content automatically: keep the (validated) candidate for comparison.
      applyToEditor({ type: ACTION.pageProcessingStatusSet, pageNumber, status: previousStatus, errorCode: previousErrorCode })
      // The attempt number is the one the SERVICE reports for this result when it reports one (a server numbers the attempts
      // itself: accepting or rejecting the candidate must name ITS number, not the session's guess).
      const reportedAttempt = Number.isInteger(outcome.result?.attempt) ? outcome.result.attempt : attempt
      const candidate = { attempt: reportedAttempt, elements, receivedAt: now().toISOString() }
      setView({ candidates: { ...view.candidates, [pageNumber]: candidate } })
      persistCandidate(pageNumber, candidate)
      recordAttempt(pageNumber, attempt, 'awaitingDecision')
    } else {
      recordAttempt(pageNumber, attempt, 'applied')
      persistAcceptedResult(pageNumber, attempt, elements)
    }
    return { ok: true }
  }

  function removeCandidate(pageNumber) {
    const next = { ...view.candidates }
    delete next[pageNumber]
    setView({ candidates: next })
    clearStoredCandidate(pageNumber) // never left behind in the record once decided
  }

  function maybeAutoProcess(pageNumber) {
    const page = getPage(pageNumber)
    if (!autoProcess || !page || isApproved() || closed) return
    if (page.processing.status === PROCESSING_STATUS.notProcessed && !hasMeaningfulContent(page.elements)) {
      processPage(pageNumber)
    }
  }

  // ---- the public API ----------------------------------------------------------
  const session = {
    getView: () => view,

    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    // Phase 1 editing, history, review and navigation actions. Never mutates the
    // document directly. Returns { ok: true } or { ok: false, code, details? }.
    dispatch(action) {
      if (!action || !PUBLIC_ACTIONS.has(action.type)) return { ok: false, code: SESSION_ERROR.actionNotAllowed }
      const changesContent = CONTENT_ACTIONS.has(action.type) || HISTORY_ACTIONS.has(action.type) || action.type === ACTION.pageReviewConfirmed
      if (changesContent) {
        if (!accessIsOk()) return { ok: false, code: SESSION_ERROR.accessSuspended }
        if (!canEditDocument({ approvalStatus: view.approvalStatus })) return { ok: false, code: SESSION_ERROR.documentApproved }
        // While an approval request is in flight the document must not change, or the
        // approval could cover content nobody reviewed.
        if (view.approvalPending) return { ok: false, code: SESSION_ERROR.approvalPending }
        // Only the editor who holds the document's lock may change it (decision 47).
        if (!canEditNow()) return { ok: false, code: SESSION_ERROR.lockNotHeld }
        const target = action.pageNumber ?? view.editor.lastVisitedPage
        if (getPage(target)?.processing.status === PROCESSING_STATUS.processing) return { ok: false, code: SESSION_ERROR.pageProcessing }
      }
      const after = applyToEditor(action)
      if (after.lastError) return { ok: false, code: after.lastError.code, details: after.lastError.details }
      if (changesContent) renewLockIfNeeded()
      return { ok: true }
    },

    goToPage(pageNumber) {
      const result = session.dispatch({ type: ACTION.pageSelected, pageNumber })
      if (result.ok) {
        store.setLastVisitedPage(record.id, pageNumber)
        maybeAutoProcess(pageNumber)
      }
      return result
    },

    // Explicit human confirmation ("تمت مراجعة الصفحة"). Phase 1 decides if it is allowed.
    // Text still being typed is committed first, so the confirmation covers exactly
    // what the reviewer sees (never an older committed version of it).
    confirmPageReview(pageNumber = view.editor.lastVisitedPage) {
      commitPendingEdits()
      return session.dispatch({ type: ACTION.pageReviewConfirmed, pageNumber, at: now().toISOString() })
    },

    // Starts (or retries / repeats) the mock extraction of a page.
    processPage,

    // Replaces the page content with the pending candidate. Phase 1 clears that
    // page's undo/redo history and invalidates its review if the content changed.
    acceptCandidate(pageNumber) {
      const candidate = view.candidates[pageNumber]
      if (!candidate || isApproved()) return { ok: false, code: SESSION_ERROR.actionNotAllowed }
      if (!accessIsOk()) return { ok: false, code: SESSION_ERROR.accessSuspended }
      if (view.approvalPending) return { ok: false, code: SESSION_ERROR.approvalPending }
      // A run that is still going would overwrite the result of this acceptance
      // (it restores the status it started from) and replace this candidate.
      if (controllers.has(pageNumber) || getPage(pageNumber)?.processing.status === PROCESSING_STATUS.processing) {
        return { ok: false, code: SESSION_ERROR.pageProcessing }
      }
      // Typed-but-uncommitted text is committed BEFORE anything is replaced, so it can
      // never be lost to a failed edit of an element that no longer exists. If it
      // changed the page, the comparison the user decided on is out of date: nothing
      // is replaced and they must look at it again.
      const contentBefore = getPage(pageNumber).elements
      commitPendingEdits()
      if (getPage(pageNumber).elements !== contentBefore) return { ok: false, code: SESSION_ERROR.pendingEditsCommitted }
      if (!canEditNow()) return { ok: false, code: SESSION_ERROR.lockNotHeld }
      const after = applyToEditor({ type: ACTION.extractionApplied, pageNumber, elements: candidate.elements })
      if (after.lastError) return { ok: false, code: after.lastError.code, details: after.lastError.details }
      removeCandidate(pageNumber)
      recordAttempt(pageNumber, candidate.attempt, 'accepted')
      // The accepted result is kept in full, the earlier ones too (decision 40).
      persistAcceptedResult(pageNumber, candidate.attempt, candidate.elements)
      reportCandidateDecision(pageNumber, candidate.attempt, 'accepted')
      return { ok: true }
    },

    // Keeps the current content; the candidate is dropped.
    discardCandidate(pageNumber) {
      const candidate = view.candidates[pageNumber]
      if (!candidate) return { ok: false, code: SESSION_ERROR.actionNotAllowed }
      if (!accessIsOk()) return { ok: false, code: SESSION_ERROR.accessSuspended }
      // A rejected result is dropped for good: only the fact that it was rejected stays (decision 40).
      removeCandidate(pageNumber)
      recordAttempt(pageNumber, candidate.attempt, 'discarded')
      reportCandidateDecision(pageNumber, candidate.attempt, 'rejected')
      return { ok: true }
    },

    dismissNotice: (pageNumber) => setNotice(pageNumber, null),

    // ---- saving ------------------------------------------------------------------
    flushSave: () => autosave.flush(),
    retrySave: () => autosave.retry(),

    // The explicit "Save draft" button (decision 13): commits typed text, then saves everything now.
    // SAVING IS NOT APPROVAL: nothing about the approval status changes. Resolves with the save state.
    async saveDraft() {
      commitPendingEdits()
      const state = await autosave.flush()
      return { ok: state.status === SAVE_STATUS.saved, status: state.status }
    },

    // Inputs report text that was typed but not committed to the document yet.
    // Until it is committed the work counts as unsaved.
    // `commit` (optional) commits that input's text; it is what commitPendingEdits calls.
    setUncommitted(key, isPending, commit) {
      if (isPending && typeof commit === 'function') pendingFlushers.set(key, commit)
      else if (!isPending) pendingFlushers.delete(key)
      const had = uncommitted.has(key)
      if (isPending === had) return
      if (isPending) uncommitted.add(key)
      else uncommitted.delete(key)
      setView({ uncommittedCount: uncommitted.size })
    },

    // The status to show and to rely on: "saved" only when the storage
    // acknowledged everything AND no typed text is still waiting to be committed.
    getEffectiveSaveStatus() {
      return view.save.status === SAVE_STATUS.saved && view.uncommittedCount > 0 ? SAVE_STATUS.unsaved : view.save.status
    },

    // ---- leaving the page --------------------------------------------------------
    // In-app navigation is blocked while work could be lost or interrupted.
    getNavigationGuard() {
      const reasons = []
      if (session.getEffectiveSaveStatus() !== SAVE_STATUS.saved) reasons.push(LEAVE_REASON.unsavedChanges)
      // Processing the queue owns goes on after leaving (decision 2): it is no reason to stay.
      if (view.processingPages.length > 0 && !processing.survivesSessionClose) reasons.push(LEAVE_REASON.processingActive)
      if (Object.keys(view.candidates).length > 0) reasons.push(LEAVE_REASON.pendingComparison)
      return { shouldBlock: reasons.length > 0, reasons }
    },

    // Closing or reloading the tab. With a temporary (non-durable) store any edit
    // is lost, even when the store acknowledged it, so the browser warns too.
    getUnloadWarning() {
      const { reasons } = session.getNavigationGuard()
      const all = [...reasons]
      if (view.isTemporaryStorage && view.hasEdits) all.push(LEAVE_REASON.temporaryStorage)
      return { shouldWarn: all.length > 0, reasons: all }
    },

    // ---- approval ----------------------------------------------------------------
    getApprovalEligibility() {
      return getApprovalEligibility({
        document: view.editor.document,
        saveStatus: session.getEffectiveSaveStatus(),
        activeProcessingCount: view.processingPages.length,
        role: view.role,
        approvalStatus: view.approvalStatus,
        isOwner: ownsDocument,
        holdsLock: canEditNow() || isApproved(),
      })
    },

    canCreateNewVersion: () => canCreateNewVersion({ role: view.role, approvalStatus: view.approvalStatus }),

    // Never reports success unless the approval service acknowledged it.
    //
    // While the request is in flight the document is frozen (edits are refused),
    // so what gets approved is exactly what was checked. A failed request changes
    // nothing. After the service acknowledged the approval it is also written to
    // the store, so reopening the document finds it approved (`persisted` says
    // whether that write succeeded; the service's acknowledgement is what counts).
    async requestApproval() {
      if (!accessIsOk()) return { ok: false, code: SESSION_ERROR.accessSuspended }
      if (view.approvalPending) return { ok: false, code: SESSION_ERROR.approvalPending }
      const eligibility = session.getApprovalEligibility()
      if (!eligibility.eligible) return { ok: false, code: SESSION_ERROR.notEligible, blockers: eligibility.blockers }

      setView({ approvalPending: true })
      try {
        await approvalService.requestDocumentApproval(record.id, { baseRevision: sessionBaseRevision() })
      } catch (error) {
        setView({ approvalPending: false })
        if (error?.code === WORKFLOW_ERROR.lockHeld || error?.code === WORKFLOW_ERROR.lockLost) applyLockLoss(error)
        return { ok: false, code: error instanceof ApprovalNotConnectedError || typeof error?.code === 'string' ? error.code : 'APPROVAL_FAILED' }
      }

      let persisted = false
      try {
        if (typeof store.setApprovalStatus === 'function') {
          await store.setApprovalStatus(record.id, APPROVAL_STATUS.approved)
          persisted = true
        }
      } catch {
        persisted = false
      }
      setView({ approvalStatus: APPROVAL_STATUS.approved, approvalPending: false })
      // Editing is over: the document's lock is released (saved work is untouched).
      if (lockService) {
        lockService.release(record.id).catch(() => {})
        setLock({ status: 'available', holderName: null, expiresAt: null })
      }
      return { ok: true, persisted }
    },

    async requestNewVersion() {
      if (!accessIsOk()) return { ok: false, code: SESSION_ERROR.accessSuspended }
      if (!session.canCreateNewVersion()) return { ok: false, code: SESSION_ERROR.noPermission }
      try {
        await approvalService.requestNewEditableVersion(record.id)
      } catch (error) {
        return { ok: false, code: error instanceof ApprovalNotConnectedError || typeof error?.code === 'string' ? error.code : 'VERSION_FAILED' }
      }
      // The approved version stays in the history; the document is now an editable NEW version that needs
      // its own approval (decision 14). Editing it needs the lock like any other editing.
      try {
        if (typeof store.setApprovalStatus === 'function') await store.setApprovalStatus(record.id, APPROVAL_STATUS.none)
      } catch {
        // The service already acknowledged the new version; the store write is only the local copy.
      }
      setView({ approvalStatus: APPROVAL_STATUS.none })
      if (lockService) {
        setLock({ status: 'checking' })
        await acquireLock()
      }
      return { ok: true }
    },

    // Manual-UAT fix (M2): the user is PRESENT in the review (pointer, keyboard, scroll, the tab coming back to the front). While the lock is
    // held that keeps the lease alive: reading the original or looking around is "working on the document", not idleness, so the lease no longer
    // ends under a user who has only been reading for a while (the server still ends it for a truly idle user). When the lease HAS ended (idle, or
    // the other editor left) the lock is taken again by itself, throttled and single-flight, so the user is not left with a «Start editing» button
    // to find. Somebody else's lock, an error (explicit retry) and an unauthorized user are never retried here; nothing is typed before the grant.
    noteActivity() {
      if (closed || !lockService || isApproved() || !accessIsOk()) return
      const status = lockStatus()
      if (status === 'held') {
        renewLockIfNeeded()
        return
      }
      if (status !== 'lost' && status !== 'available') return
      const at = now().getTime()
      if (at - lastAutoAcquireAt < AUTO_REACQUIRE_MIN_GAP_MS) return
      lastAutoAcquireAt = at
      session.requestEditLock()
    },

    // "Start editing" after another editor left or this user's lock ended: takes the lock again and
    // retries a save that was refused because of it. Saved work is untouched.
    async requestEditLock() {
      if (!accessIsOk()) return { ok: false, code: SESSION_ERROR.accessSuspended }
      if (canEditNow()) return { ok: true }
      // Show that it is being taken (the document stays read-only until the answer is in).
      if (lockService && lockStatus() !== 'checking' && !isApproved() && mayEdit()) setLock({ status: 'checking' })
      const outcome = await acquireLock()
      if (outcome.ok) autosave.retry()
      return outcome
    },

    // ---- expired authentication (Decision 51) ---------------------------------------------------------
    // The auth layer calls these through the unsaved-work registry (state/auth/unsavedWork.js). The edits stay in THIS session's memory
    // and nowhere else; none of these methods exposes, stores or logs content.

    // Authentication ended: text typed but not yet committed is committed to the document first (the screen is about to be hidden
    // and unmounted), then every protected operation is refused until access is restored.
    suspendForAuth() {
      if (closed || !accessIsOk()) return
      commitPendingEdits()
      setView({ access: { status: ACCESS_STATUS.suspended, reason: null } })
    },

    // The same user signed in again. Re-checks, in this order: identity, permissions (role), the document's visibility, the edit
    // lock (taken FIRST, so nobody can write between the checks below and the next save), and the revision. It changes nothing
    // about the edits and never saves. Resolves { ok: true } or { ok: false, reason, canViewReadOnly }.
    async revalidateAccess({ user }) {
      const fail = (reason, extra = {}) => ({ ok: false, reason, ...extra })
      if (userId !== undefined && user?.id !== userId) return fail(REVALIDATION_REASON.identityMismatch)
      if (user?.role !== view.role) return fail(REVALIDATION_REASON.permissionsChanged)
      let summary = null
      if (accessCheck) {
        try {
          summary = await accessCheck({ user })
        } catch (error) {
          return fail(revalidationReasonOf(error))
        }
        if (!summary || !canViewDocument({ role: user.role, userId: user.id, ownerId: summary.ownerId })) return fail(REVALIDATION_REASON.accessLost)
      }
      let lockTakenHere = false
      if (lockService && !isApproved()) {
        const outcome = await acquireLock()
        if (outcome.ok) lockTakenHere = true
        if (!outcome.ok) {
          if (outcome.error) {
            const reason = revalidationReasonOf(outcome.error)
            return fail(reason === REVALIDATION_REASON.unknown ? REVALIDATION_REASON.lockLost : reason, { canViewReadOnly: reason === REVALIDATION_REASON.unknown })
          }
          return fail(view.lock.status === 'readOnly' ? REVALIDATION_REASON.lockHeld : REVALIDATION_REASON.lockLost, { canViewReadOnly: true })
        }
      }
      // The server holds newer content than these edits were made on: saving would overwrite it. Nothing is saved; the server also
      // refuses such a write (revisionConflict), this just says so BEFORE the user is let back in.
      const base = typeof store.baseRevision === 'function' ? store.baseRevision() : null
      if (summary && Number.isInteger(base) && Number.isInteger(summary.revision) && summary.revision > base) {
        // The check FAILED after this session took the document's lock (L-4): nothing may be edited or saved, so holding the lock would only block
        // the other editor until the lease runs out. It is released (the call is made only because THIS user was granted it; the server never lets
        // anybody release another user's lock). The preserved edits stay in memory and visible read-only; a later check takes the lock again.
        if (lockTakenHere) {
          lockService.release(record.id).catch(() => {})
          setLock({ status: 'available', holderName: null, expiresAt: null })
        }
        return fail(REVALIDATION_REASON.revisionConflict, { canViewReadOnly: true })
      }
      return { ok: true }
    },

    // Everything was revalidated: editing is allowed again and a save that could not be made is retried (never an overwrite: the
    // store still sends the revision the edits were made on). Pages whose wait was interrupted are looked for again.
    resumeAfterAuth() {
      if (closed) return
      setView({ access: { status: ACCESS_STATUS.ok, reason: null } })
      autosave.retry()
      if (typeof processing.prepare === 'function' && interruptedPages.size > 0) {
        const pages = [...interruptedPages]
        interruptedPages.clear()
        Promise.resolve(processing.prepare(record.id))
          .catch(() => {})
          .then(() => {
            if (closed) return
            const active = processing.getActivePages?.(record.id) ?? []
            for (const pageNumber of pages) {
              const job = active.find((entry) => entry.pageNumber === pageNumber)
              const waiting = job ? processing.adopt?.({ documentId: record.id, pageNumber }) : null
              if (waiting && getPage(pageNumber) && !controllers.has(pageNumber)) adoptRun(pageNumber, job.attempt ?? nextAttempt(pageNumber), waiting)
              else setNotice(pageNumber, { code: 'reprocessInterrupted' })
            }
          })
      }
    },

    // The user chose to look at the preserved edits although they could not be revalidated: read-only, nothing is saved.
    blockAccess(reason) {
      if (closed) return
      setView({ access: { status: ACCESS_STATUS.blocked, reason } })
    },

    // From the read-only view: checks again (the other editor left, the connection is back ...). Resumes on success; otherwise the
    // reason is updated. The caller passes the CURRENT signed-in user.
    async recoverAccess({ user }) {
      if (view.access.status !== ACCESS_STATUS.blocked) return { ok: accessIsOk() }
      const outcome = await session.revalidateAccess({ user })
      if (outcome.ok) session.resumeAfterAuth()
      else setView({ access: { status: ACCESS_STATUS.blocked, reason: outcome.reason } })
      return outcome
    },

    // The user explicitly gave the unsaved edits up (signed out). Nothing more is ever sent for them.
    discardUnsaved() {
      autosave.dispose()
      pendingFlushers.clear()
      setView({ access: { status: ACCESS_STATUS.blocked, reason: 'discarded' }, hasEdits: false, uncommittedCount: 0 })
    },

    // Starts the session: the first page opens like any other (a pending page is
    // processed). Creating a session has no side effects; calling open() again
    // after close() is allowed (React StrictMode mounts, unmounts and mounts again).
    open() {
      closed = false
      // Storing the recovered state is a side effect, so it happens here and not when
      // the session is created (a discarded duplicate session, e.g. under React
      // StrictMode, must not leave a scheduled write behind).
      if (recoveryPending) {
        recoveryPending = false
        autosave.markDirty()
        for (const page of view.editor.document.pages) reportServerPageState(page.pageNumber)
      }
      watchLock()
      if (lockService) {
        // Editing needs the lock; until it is known the document is read-only. A page the queue is
        // still working on is taken back (decision 2), and an untouched page starts when it is opened.
        acquireLock().then(() => maybeAutoProcess(view.editor.lastVisitedPage))
      } else {
        maybeAutoProcess(view.editor.lastVisitedPage)
      }
      for (const job of processing.getActivePages?.(record.id) ?? []) {
        const waiting = processing.adopt?.({ documentId: record.id, pageNumber: job.pageNumber })
        if (waiting && getPage(job.pageNumber) && !controllers.has(job.pageNumber)) adoptRun(job.pageNumber, job.attempt ?? nextAttempt(job.pageNumber), waiting)
      }
    },

    // Leaving the page. Cancels running extractions (their pages return to the
    // status they had before, so an interrupted run is never saved as a failure)
    // and gives pending changes a last chance to be stored.
    async close() {
      if (closed) return
      closed = true
      commitPendingEdits()
      if (processing.survivesSessionClose) {
        // Decision 2: leaving this screen does not cancel the work. The queue keeps the running
        // pages and finishes them into the store (apply, or keep as a candidate for the next visit).
        for (const pageNumber of controllers.keys()) processing.detach?.({ documentId: record.id, pageNumber })
      }
      // Aborting only makes THIS session stop waiting; a queue's own job does not listen to this signal.
      for (const controller of controllers.values()) controller.abort()
      controllers.clear()
      for (const [pageNumber, before] of statusBeforeProcessing) {
        applyToEditor({ type: ACTION.pageProcessingStatusSet, pageNumber, status: before.status, errorCode: before.errorCode })
      }
      statusBeforeProcessing.clear()
      setView({ processingPages: [] })
      // Stop listening at once (the session may be opened again right away, as React StrictMode does), and
      // release the lock only if it was NOT reopened meanwhile: the new run then owns it.
      unsubscribeLock?.()
      unsubscribeLock = null
      stopLeaseTimer()
      await autosave.flush()
      if (closed && lockService && lockStatus() === 'held') await lockService.release(record.id).catch(() => {})
    },
  }

  return session
}
