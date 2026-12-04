import { useCallback, useEffect, useRef, useState } from 'react'
import { useBlocker } from 'react-router'
import { analyzePage } from '../../station/analyzePage.js'
import { detectDocument } from '../../capture/detectDocument.js'
import { defaultCorners } from '../../capture/geometry.js'
import { createCapturePdf, PDF_ERROR } from '../../capture/pdf.js'
import { captureFrame, decodeBlob, grabDetectionFrame, makeThumbnail, reencodeResult, renderResult, yieldToBrowser } from '../../capture/pipeline.js'
import { addPage, canAddPage, createSession, defaultEdits, getPage, indexOfPage, movePage, newPageId, removePage, replacePage } from '../../capture/session.js'
import { CAMERA_STATUS } from '../../capture/camera.js'
import { useCamera } from '../../capture/useCamera.js'
import { pageAssessment, PAGE_CHECK, PAGE_CHECK_ACTIONS, policyAllows, summarizeAssessment } from '../../domain/captureAssist/captureAssist.js'
import { useCapturePolicy } from '../../hooks/useCapturePolicy.js'
import { useFileSizeFormatter } from '../../hooks/useFileSizeFormatter.js'
import { useTranslation } from '../../hooks/useTranslation.js'
import { ConfirmActionDialog } from '../common/ConfirmActionDialog.jsx'
import { Icon } from '../common/Icon.jsx'
import { CameraView } from './CameraView.jsx'
import { PageCheck } from './PageCheck.jsx'
import { PageEditor } from './PageEditor.jsx'
import { PolicyNotice } from './PolicyNotice.jsx'
import { ReviewView } from './ReviewView.jsx'

// The decoded frame kept for the editor (previews, detection, straightening). The final page is always rendered
// from the full captured frame.
const EDIT_SOURCE_LONG_SIDE = 1600
const LIVE_DETECTION_INTERVAL_MS = 700

// DECISION 52 — multi-page document capture with the device camera.
//
// A full-screen dialog with three views: the live CAMERA, the page EDITOR (corners, perspective, rotation,
// straightening, enhancement) and the REVIEW of all pages (order, edit, retake, delete, generate). When the user
// confirms, the pages become ONE PDF in the browser and `onComplete(file, { pageCount })` hands it to the upload
// page as an ordinary File. Nothing is uploaded here: the upload page's own "Start processing" remains the only
// place a document leaves the browser (decision 41).
//
// Memory and privacy: the pages are Blobs in component state only; every object URL is registered and revoked
// when it is no longer shown and when the dialog closes; the camera runs only in the camera view and is released
// when the user leaves it, closes the dialog or navigates away. Losing work is guarded three ways: closing the
// dialog, in-app navigation (React Router blocker) and closing / reloading the tab (beforeunload) all ask first.
//
// BATCH 1 — with `assist` ({ policy, service }, supplied by the capture station) every saved page is also CHECKED before it joins the
// pages: the capture policy must allow it, the institutional server's AI must not find the image to be a non-document, and its quality
// is assessed (analyzePage.js). The corrected page is sent to the institutional server only for this check. The captured pages stay in
// memory whatever happens: a refusal, a failure, a policy change or a lost connection never discards a page (a page leaves the dialog
// only when the employee recaptures or deletes it). Without `assist` the dialog behaves exactly as in Decision 52.
export function CameraCaptureDialog({ maxFileSizeBytes = null, assist = null, onComplete, onClose, mediaDevices, env }) {
  const { t, formatNumber } = useTranslation()
  const formatFileSize = useFileSizeFormatter()
  const camera = useCamera({ mediaDevices, env })
  const [session, setSession] = useState(createSession)
  const [view, setView] = useState('camera') // 'camera' | 'edit' | 'review'
  const [selectedId, setSelectedId] = useState(null)
  const [draft, setDraft] = useState(null)
  const [retakeId, setRetakeId] = useState(null)
  const [busy, setBusy] = useState(null) // 'capture' | 'open' | 'save' | 'generate' | null
  const [saveProgress, setSaveProgress] = useState(null)
  const [generation, setGeneration] = useState(null)
  const [captureError, setCaptureError] = useState(null)
  const [editError, setEditError] = useState(null)
  const [generateError, setGenerateError] = useState(null)
  const [confirm, setConfirm] = useState(null) // { kind: 'discard' | 'delete', id? }
  const [announcement, setAnnouncement] = useState('')
  const [check, setCheck] = useState(null) // Batch 1: { prepared, running, stage, result, confirmed, previewUrl } while a saved page is being checked
  const policyState = useCapturePolicy(assist?.policy)
  const policyOk = !assist || policyAllows(policyState.status)
  const checkAbort = useRef(null)
  const [liveQuad, setLiveQuad] = useState(null)
  const dialogRef = useRef(null)
  const videoRef = useRef(null)
  const busyRef = useRef(null)
  const sessionRef = useRef(session)
  const urls = useRef(new Set())
  const preferredDevice = useRef(null)

  const hasWork = session.pages.length > 0 || draft !== null
  const hasWorkRef = useRef(hasWork)
  useEffect(() => {
    sessionRef.current = session
    hasWorkRef.current = hasWork
  })

  // ---------------------------------------------------------------- object URLs (all revoked on close)
  const makeUrl = useCallback((blob) => {
    const url = URL.createObjectURL(blob)
    urls.current.add(url)
    return url
  }, [])
  const dropUrl = useCallback((url) => {
    if (url && urls.current.delete(url)) URL.revokeObjectURL(url)
  }, [])
  useEffect(() => {
    const registry = urls.current
    return () => {
      for (const url of registry) URL.revokeObjectURL(url)
      registry.clear()
    }
  }, [])

  // ---------------------------------------------------------------- the modal itself
  useEffect(() => {
    const dialog = dialogRef.current
    const opener = document.activeElement
    if (dialog && !dialog.open) dialog.showModal?.()
    return () => {
      if (dialog?.open) dialog.close()
      if (opener?.isConnected) opener.focus?.()
    }
  }, [])

  // ---------------------------------------------------------------- the camera: on only in the camera view
  useEffect(() => {
    if (camera.deviceId) preferredDevice.current = camera.deviceId
  }, [camera.deviceId])

  // BATCH 1: the policy is verified BEFORE the camera is activated; when it stops being `permitted` the camera is released at once and
  // restarts only when the policy is confirmed again. The captured pages stay where they are.
  const { start: startCamera, stop: stopCamera } = camera
  const policy = assist?.policy
  useEffect(() => {
    if (view !== 'camera' || !policyOk) return undefined
    let cancelled = false
    ;(async () => {
      if (policy) {
        const gate = await policy.ensure()
        if (cancelled || !gate.ok) return
      }
      startCamera(preferredDevice.current)
    })()
    return () => {
      cancelled = true
      stopCamera()
    }
  }, [view, policyOk, policy, startCamera, stopCamera])

  useEffect(() => () => checkAbort.current?.abort(), [])

  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    video.srcObject = camera.stream ?? null
    if (camera.stream) video.play?.()?.catch?.(() => {})
  }, [camera.stream, camera.status, view])

  // Best-effort live outline of the page on a tiny copy of the frame (nothing is stored).
  const liveDetection = view === 'camera' && camera.status === CAMERA_STATUS.ready
  useEffect(() => {
    if (!liveDetection) return undefined
    const timer = setInterval(() => {
      if (busyRef.current || !videoRef.current) return
      try {
        const frame = grabDetectionFrame(videoRef.current)
        setLiveQuad(frame ? (detectDocument(frame)?.corners ?? null) : null)
      } catch {
        setLiveQuad(null)
      }
    }, LIVE_DETECTION_INTERVAL_MS)
    return () => {
      clearInterval(timer)
      setLiveQuad(null)
    }
  }, [liveDetection])

  // ---------------------------------------------------------------- protection against losing the pages
  const blocker = useBlocker(useCallback(({ currentLocation, nextLocation }) => hasWorkRef.current && currentLocation.pathname !== nextLocation.pathname, []))
  // An in-app navigation (e.g. the browser's Back button) waits here until the user decides.
  const leaving = blocker.state === 'blocked'

  useEffect(() => {
    if (!hasWork) return undefined
    const warn = (event) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [hasWork])

  // ---------------------------------------------------------------- helpers
  const begin = (kind) => {
    busyRef.current = kind
    setBusy(kind)
  }
  const end = () => {
    busyRef.current = null
    setBusy(null)
  }

  function requestClose() {
    if (busyRef.current) return
    if (hasWorkRef.current) setConfirm({ kind: 'discard' })
    else onClose()
  }

  function closeDraft() {
    if (draft) dropUrl(draft.originalUrl)
    setDraft(null)
    setEditError(null)
  }

  // ---------------------------------------------------------------- actions
  async function handleCapture() {
    if (busyRef.current || !videoRef.current) return
    if (!retakeId && !canAddPage(sessionRef.current)) return
    begin('capture')
    setCaptureError(null)
    try {
      // The policy is verified again at the moment of capture (a still-valid answer is reused; anything else is asked again).
      if (policy && !(await policy.ensure()).ok) return
      const frame = await captureFrame(videoRef.current)
      const source = await decodeBlob(frame.blob, EDIT_SOURCE_LONG_SIDE)
      const found = detectDocument(source)
      const retakeIndex = retakeId ? indexOfPage(sessionRef.current, retakeId) : -1
      setDraft({
        key: newPageId(),
        pageId: retakeIndex >= 0 ? retakeId : null,
        isNew: retakeIndex < 0,
        number: retakeIndex >= 0 ? retakeIndex + 1 : sessionRef.current.pages.length + 1,
        original: frame.blob,
        originalSize: { width: frame.width, height: frame.height },
        originalUrl: makeUrl(frame.blob),
        source,
        autoDetected: Boolean(found),
        edits: defaultEdits(found?.corners ?? defaultCorners()),
      })
      setView('edit')
    } catch {
      setCaptureError('captureFailed')
    } finally {
      end()
    }
  }

  async function handleEdit(id) {
    const page = getPage(sessionRef.current, id)
    if (!page || busyRef.current) return
    begin('open')
    setGenerateError(null)
    try {
      const source = await decodeBlob(page.original, EDIT_SOURCE_LONG_SIDE)
      setDraft({
        key: newPageId(),
        pageId: id,
        isNew: false,
        number: indexOfPage(sessionRef.current, id) + 1,
        original: page.original,
        originalSize: page.originalSize,
        originalUrl: makeUrl(page.original),
        source,
        autoDetected: null,
        edits: page.edits,
      })
      setView('edit')
    } catch {
      setGenerateError(t('capture.edit.errors.openFailed'))
    } finally {
      end()
    }
  }

  async function handleSave() {
    if (!draft || busyRef.current) return
    begin('save')
    setEditError(null)
    setSaveProgress(0)
    try {
      const result = await renderResult(draft.original, draft.edits, {
        onProgress: async (fraction) => {
          setSaveProgress(fraction)
          await yieldToBrowser()
        },
      })
      const thumbnail = await makeThumbnail(result)
      const prepared = { result, url: makeUrl(result.blob), thumbUrl: makeUrl(thumbnail) }
      if (!assist) {
        commitPage(prepared, null)
        return
      }
      // BATCH 1: the corrected page is checked before it is added. The draft (the original frame and the edits) is kept until then.
      setCheck({ prepared, running: true, stage: 'validating', result: null, confirmed: false, previewUrl: prepared.url })
      setView('check')
      end()
      runCheck(prepared, {})
    } catch {
      setEditError('saveFailed')
    } finally {
      setSaveProgress(null)
      end()
    }
  }

  // Adds (or replaces) the page. `assessment` is the advisory record of its checks (null without `assist`).
  function commitPage(prepared, assessment) {
    const current = draft
    const page = {
      id: current.pageId ?? current.key,
      original: current.original,
      originalSize: current.originalSize,
      autoDetected: current.autoDetected ?? getPage(sessionRef.current, current.pageId)?.autoDetected ?? false,
      edits: current.edits,
      result: prepared.result,
      url: prepared.url,
      thumbUrl: prepared.thumbUrl,
      ...(assessment ? { assessment } : {}),
    }
    if (current.pageId) {
      const previous = getPage(sessionRef.current, current.pageId)
      dropUrl(previous?.url)
      dropUrl(previous?.thumbUrl)
      setSession((existing) => replacePage(existing, current.pageId, page))
      setAnnouncement(t('capture.announce.updated', { number: formatNumber(current.number) }))
      setRetakeId(null)
      setSelectedId(page.id)
      closeDraft()
      setCheck(null)
      setView('review')
    } else {
      setSession((existing) => addPage(existing, page))
      setAnnouncement(t('capture.announce.added', { number: formatNumber(current.number) }))
      setSelectedId(page.id)
      closeDraft()
      setCheck(null)
      setView('camera') // ready for the next page
    }
  }

  // ---------------------------------------------------------------- BATCH 1: checking a saved page
  async function runCheck(prepared, prior) {
    checkAbort.current?.abort()
    const controller = new AbortController()
    checkAbort.current = controller
    setCheck((existing) => (existing ? { ...existing, running: true, stage: prior.validation ? 'assessing' : 'validating', result: null } : existing))
    let result
    try {
      result = await analyzePage({
        service: assist.service,
        policy: assist.policy,
        image: prepared.result.blob,
        pageNumber: draft.number,
        signal: controller.signal,
        prior,
        onStage: (stage) => !controller.signal.aborted && setCheck((existing) => (existing ? { ...existing, stage } : existing)),
      })
    } catch {
      result = { kind: PAGE_CHECK.validationFailed, code: 'unknown' } // never a rejection, and the page is kept
    }
    if (controller.signal.aborted || result.kind === 'cancelled') return
    const confirmed = prior.confirmedByEmployee === true
    if (result.kind === PAGE_CHECK.accepted) {
      setAnnouncement(t('capture.check.accepted', { number: formatNumber(draft.number) }))
      commitPage(prepared, pageAssessment({ validation: result.validation, quality: result.quality, confirmedByEmployee: confirmed }))
      return
    }
    setCheck((existing) => (existing ? { ...existing, running: false, result, confirmed } : existing))
  }

  function abandonCheck() {
    checkAbort.current?.abort()
    if (check?.prepared) {
      dropUrl(check.prepared.url)
      dropUrl(check.prepared.thumbUrl)
    }
    setCheck(null)
  }

  async function handleCheckAction(action) {
    if (!check?.prepared) return
    const { prepared, result } = check
    // Only what the outcome allows: a confirmed non-document can never be kept, whatever calls this.
    if (!(PAGE_CHECK_ACTIONS[result?.kind] ?? []).includes(action)) return
    switch (action) {
      case 'retry':
        // After a quality failure the document is already confirmed: only the assessment is repeated.
        return runCheck(prepared, result?.kind === PAGE_CHECK.qualityFailed ? { validation: result.validation, confirmedByEmployee: check.confirmed } : {})
      case 'recheckPolicy':
        await assist.policy.check()
        return runCheck(prepared, {})
      case 'confirmDocument':
        return runCheck(prepared, { validation: result.validation, confirmedByEmployee: true })
      case 'keepUnchecked': {
        // APPROVED FALLBACK: only when validation could not complete (never after a confirmed non-document, which PAGE_CHECK_ACTIONS excludes),
        // only after the employee confirmed the warning, and NEVER around the capture policy: the policy is asked again right now.
        if (result?.kind !== PAGE_CHECK.validationFailed) return
        const gate = await assist.policy.ensure()
        if (!gate.ok) return setCheck((existing) => (existing ? { ...existing, running: false, result: { kind: PAGE_CHECK.blocked, policyStatus: gate.status } } : existing))
        setAnnouncement(t('capture.check.uncheckedKept', { number: formatNumber(draft.number) }))
        return commitPage(prepared, pageAssessment({ validation: null, quality: null, uncheckedByEmployee: true }))
      }
      case 'keep':
        // A valid document that is hard to read, of low quality, or not assessed is NEVER discarded: the employee decides.
        return commitPage(prepared, pageAssessment({ validation: result.validation, quality: result.quality ?? null, confirmedByEmployee: check.confirmed }))
      case 'recapture':
        abandonCheck()
        return handleRetakeFromEditor()
      case 'edit':
        abandonCheck()
        return setView('edit')
      default:
    }
  }

  function handleRetakeFromEditor() {
    const pageId = draft?.pageId ?? null
    closeDraft()
    setRetakeId(pageId)
    setView('camera')
  }

  function handleBackFromEditor() {
    closeDraft()
    setRetakeId(null)
    setView('review')
  }

  function handleMove(id, toIndex) {
    const total = sessionRef.current.pages.length
    const target = Math.max(0, Math.min(total - 1, toIndex))
    setSession((current) => movePage(current, id, target))
    setSelectedId(id)
    setAnnouncement(t('capture.announce.moved', { position: formatNumber(target + 1), total: formatNumber(total) }))
  }

  function handleDelete(id) {
    const current = sessionRef.current
    const index = indexOfPage(current, id)
    const page = current.pages[index]
    if (!page) return { ok: true }
    dropUrl(page.url)
    dropUrl(page.thumbUrl)
    const next = removePage(current, id)
    setSession(next)
    setSelectedId(next.pages[Math.min(index, next.pages.length - 1)]?.id ?? null)
    setGenerateError(null)
    setAnnouncement(t('capture.announce.deleted', { number: formatNumber(index + 1) }))
    return { ok: true }
  }

  async function handleGenerate() {
    if (busyRef.current) return
    const pages = sessionRef.current.pages
    if (pages.length === 0) return
    begin('generate')
    setGenerateError(null)
    setGeneration({ phase: 'building', done: 0, total: pages.length })
    let finished = false
    try {
      const outcome = await createCapturePdf({
        pages,
        maxBytes: maxFileSizeBytes,
        reencode: reencodeResult,
        onProgress: async (progress) => {
          setGeneration(progress)
          await yieldToBrowser()
        },
      })
      if (outcome.ok) {
        finished = true
        hasWorkRef.current = false
        onComplete(outcome.file, { pageCount: outcome.pageCount, ...(assist ? { assessment: summarizeAssessment(pages) } : {}) })
        return
      }
      if (outcome.code === PDF_ERROR.tooLarge && Number.isFinite(outcome.maxBytes)) {
        setGenerateError(t('capture.generate.errors.tooLarge', { size: formatFileSize(outcome.size), max: formatFileSize(outcome.maxBytes) }))
      } else {
        setGenerateError(t('capture.generate.errors.failed'))
      }
    } catch {
      setGenerateError(t('capture.generate.errors.failed'))
    } finally {
      if (!finished) {
        setGeneration(null)
        end()
      }
    }
  }

  // ---------------------------------------------------------------- render
  const pageCount = session.pages.length
  const retakeIndex = retakeId ? indexOfPage(session, retakeId) : -1
  let heading = t('capture.title')
  if (view === 'edit' && draft) heading = t('capture.edit.title', { number: formatNumber(draft.number) })
  else if (view === 'review') heading = t('capture.review.title')
  else if (view === 'check' && draft) heading = t('capture.check.title', { number: formatNumber(draft.number) })

  return (
    <dialog
      ref={dialogRef}
      className="capture-dialog"
      aria-labelledby="capture-dialog-title"
      onCancel={(event) => {
        // React also delivers the Escape of a nested confirmation here: that one closes only itself.
        if (event.target !== dialogRef.current) return
        event.preventDefault()
        requestClose()
      }}
    >
      <div className="capture-dialog__inner">
        <header className="capture-dialog__header">
          <span className="capture-dialog__icon" aria-hidden="true">
            <Icon name="camera" size={22} />
          </span>
          <h2 id="capture-dialog-title" className="capture-dialog__title">
            {heading}
          </h2>
          <span className="badge badge--neutral capture-dialog__count">{t('capture.pageCount', { count: formatNumber(pageCount) })}</span>
          <button type="button" className="icon-button capture-dialog__close" aria-label={t('common.close')} title={t('common.close')} disabled={busy !== null} onClick={requestClose}>
            <Icon name="close" />
          </button>
        </header>

        <div className="capture-dialog__body">
          {view === 'camera' && !policyOk && (
            <div className="capture-policy-block">
              <PolicyNotice policy={policyState} simulated={policyState.evaluatedBy === 'simulation'} onRecheck={() => policy.check()} />
              {pageCount > 0 && (
                <button
                  type="button"
                  className="button button--secondary"
                  onClick={() => {
                    setRetakeId(null)
                    setView('review')
                  }}
                >
                  {t('capture.camera.showPages', { count: formatNumber(pageCount) })}
                </button>
              )}
            </div>
          )}
          {view === 'camera' && policyOk && (
            <CameraView
              camera={camera}
              videoRef={videoRef}
              liveQuad={liveQuad}
              pageCount={pageCount}
              retakeNumber={retakeIndex >= 0 ? retakeIndex + 1 : null}
              canAddPage={retakeIndex >= 0 || canAddPage(session)}
              busy={busy !== null}
              captureError={captureError}
              onCapture={handleCapture}
              onSelectDevice={(deviceId) => camera.switchTo(deviceId)}
              onNextDevice={() => {
                const index = camera.devices.findIndex((device) => device.deviceId === camera.deviceId)
                const next = camera.devices[(index + 1) % camera.devices.length]
                if (next) camera.switchTo(next.deviceId)
              }}
              onToggleTorch={() => camera.toggleTorch()}
              onRetry={() => camera.start(preferredDevice.current)}
              onShowPages={() => {
                setRetakeId(null)
                setView('review')
              }}
            />
          )}
          {view === 'check' && draft && check && <PageCheck number={draft.number} check={check} onAction={handleCheckAction} onCancel={() => { abandonCheck(); setView('edit') }} />}
          {view === 'edit' && draft && (
            <PageEditor
              key={draft.key}
              draft={draft}
              busy={busy !== null}
              progress={saveProgress}
              error={editError}
              onChange={(edits) => setDraft((current) => (current ? { ...current, edits } : current))}
              onSave={handleSave}
              onRetake={handleRetakeFromEditor}
              onBack={draft.isNew ? null : handleBackFromEditor}
            />
          )}
          {view === 'review' && (
            <ReviewView
              pages={session.pages}
              selectedId={selectedId}
              busy={busy !== null}
              canAddPage={canAddPage(session)}
              generation={generation}
              error={generateError}
              onSelect={setSelectedId}
              onMove={handleMove}
              onEdit={handleEdit}
              onRetake={(id) => {
                setRetakeId(id)
                setView('camera')
              }}
              onDelete={(id) => setConfirm({ kind: 'delete', id })}
              onAddPage={() => {
                setRetakeId(null)
                setView('camera')
              }}
              onGenerate={handleGenerate}
            />
          )}
        </div>

        <p className="capture-dialog__privacy">
          <Icon name="lock" size={16} />
          {t('capture.privacy')}
        </p>
        <p className="visually-hidden" role="status" aria-live="polite">
          {announcement}
        </p>
      </div>

      {confirm?.kind === 'delete' && (
        <ConfirmActionDialog
          title={t('capture.review.deleteTitle', { number: formatNumber(indexOfPage(session, confirm.id) + 1) })}
          confirmLabel={t('capture.review.delete')}
          onConfirm={async () => handleDelete(confirm.id)}
          onCancel={() => setConfirm(null)}
          onDone={() => setConfirm(null)}
        >
          <p>{t('capture.review.deleteText')}</p>
        </ConfirmActionDialog>
      )}
      {(confirm?.kind === 'discard' || leaving) && (
        <ConfirmActionDialog
          title={t('capture.discard.title')}
          confirmLabel={t('capture.discard.confirm')}
          onConfirm={async () => ({ ok: true })}
          onCancel={() => {
            if (leaving) blocker.reset?.()
            setConfirm(null)
          }}
          onDone={() => {
            setConfirm(null)
            hasWorkRef.current = false
            if (leaving) blocker.proceed?.()
            else onClose()
          }}
        >
          <p>{t('capture.discard.text', { count: formatNumber(pageCount) })}</p>
        </ConfirmActionDialog>
      )}
    </dialog>
  )
}

export default CameraCaptureDialog
