import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from '../../hooks/useTranslation.js'
import { detectDocument } from '../../capture/detectDocument.js'
import { defaultCorners, fullFrameCorners, isUsableQuad } from '../../capture/geometry.js'
import { estimateSkew } from '../../capture/imageOps.js'
import { imageToCanvas, renderPreview } from '../../capture/pipeline.js'
import { originalEdits } from '../../capture/session.js'
import { Alert } from '../common/Alert.jsx'
import { Icon } from '../common/Icon.jsx'
import { CornerEditor } from './CornerEditor.jsx'

export const MAX_FINE_DEGREES = 10
const PREVIEW_DELAY_MS = 150

// Corrects one captured page: the document corners on the original frame, and the corrected page with rotation,
// straightening and light enhancement. `draft` = { number, originalUrl, source, edits, autoDetected, isNew }, where
// `source` is the decoded (reduced) frame used for previews and detection. The final, full-resolution page is
// produced by the dialog when the user saves.
export function PageEditor({ draft, busy = false, progress = null, error = null, onChange, onSave, onRetake, onBack }) {
  const { t, formatNumber } = useTranslation()
  const [tab, setTab] = useState('corners')
  // The detection result is shown for a newly captured frame; a page opened again for editing starts quietly.
  const [notice, setNotice] = useState({ true: 'detected', false: 'notDetected' }[String(draft.autoDetected)] ?? null)
  const [previewState, setPreviewState] = useState('loading')
  const canvasHostRef = useRef(null)
  const tabsId = useId()
  const { edits } = draft
  const usable = isUsableQuad(edits.corners)

  // The corrected preview, recomputed shortly after the last change (dragging fires many changes).
  useEffect(() => {
    if (!draft.source || !usable) return undefined
    let cancelled = false
    const timer = setTimeout(async () => {
      setPreviewState('loading')
      try {
        const image = await renderPreview(draft.source, edits)
        if (cancelled || !image || !canvasHostRef.current) return
        const canvas = imageToCanvas(image)
        canvas.className = 'page-editor__canvas'
        canvas.setAttribute('role', 'img')
        canvas.setAttribute('aria-label', t('capture.edit.tabs.result'))
        canvasHostRef.current.replaceChildren(canvas)
        setPreviewState('ready')
      } catch {
        if (!cancelled) setPreviewState('error')
      }
    }, PREVIEW_DELAY_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [draft.source, edits, usable, t])

  const update = (patch) => onChange({ ...edits, ...patch })
  const updateEnhance = (patch) => update({ enhance: { ...edits.enhance, ...patch } })

  function redetect() {
    const found = draft.source ? detectDocument(draft.source) : null
    if (found) {
      update({ corners: found.corners })
      setNotice('detected')
    } else {
      setNotice('redetectFailed')
    }
  }

  async function autoStraighten() {
    if (!draft.source) return
    let correction = 0
    try {
      const image = await renderPreview(draft.source, { ...edits, fine: 0, enhance: { autoLevels: false, brightness: 0, contrast: 0 } })
      correction = image ? estimateSkew(image) : 0
    } catch {
      setPreviewState('error')
      return
    }
    const fine = Math.max(-MAX_FINE_DEGREES, Math.min(MAX_FINE_DEGREES, correction))
    update({ fine })
    setNotice(correction === 0 ? 'noSkew' : 'straightened')
  }

  const percent = progress === null ? null : Math.round(progress * 100)

  return (
    <div className="page-editor">
      <div className="page-editor__tabs" role="tablist" aria-label={t('capture.edit.title', { number: formatNumber(draft.number) })}>
        {['corners', 'result'].map((name) => (
          <button
            key={name}
            id={`${tabsId}-${name}`}
            type="button"
            role="tab"
            aria-selected={tab === name}
            aria-controls={`${tabsId}-${name}-panel`}
            className={`page-editor__tab${tab === name ? ' is-active' : ''}`}
            onClick={() => setTab(name)}
          >
            {t(`capture.edit.tabs.${name}`)}
          </button>
        ))}
      </div>

      {notice && (
        <p className={`page-editor__notice page-editor__notice--${notice}`} role="status">
          <Icon name={notice === 'detected' || notice === 'straightened' ? 'checkCircle' : 'info'} size={16} />
          {t(`capture.edit.notices.${notice}`)}
        </p>
      )}

      <div className="page-editor__body">
        <section id={`${tabsId}-corners-panel`} role="tabpanel" aria-labelledby={`${tabsId}-corners`} className="page-editor__panel" hidden={tab !== 'corners'}>
          <CornerEditor
            imageUrl={draft.originalUrl}
            corners={edits.corners}
            disabled={busy}
            onChange={(corners) => update({ corners })}
            alt={t('capture.edit.tabs.corners')}
          />
          {!usable && <Alert tone="warning">{t('capture.edit.invalidCorners')}</Alert>}
          <div className="page-editor__tools">
            <button type="button" className="button button--secondary button--sm" disabled={busy} onClick={redetect}>
              <Icon name="sparkles" size={16} />
              {t('capture.edit.redetect')}
            </button>
            <button type="button" className="button button--secondary button--sm" disabled={busy} onClick={() => update({ corners: fullFrameCorners() })}>
              <Icon name="expand" size={16} />
              {t('capture.edit.fullFrame')}
            </button>
            <button type="button" className="button button--secondary button--sm" disabled={busy} onClick={() => update({ corners: defaultCorners() })}>
              <Icon name="fit" size={16} />
              {t('capture.edit.resetCorners')}
            </button>
          </div>
        </section>

        <section id={`${tabsId}-result-panel`} role="tabpanel" aria-labelledby={`${tabsId}-result`} className="page-editor__panel" hidden={tab !== 'result'}>
          <div className="page-editor__preview">
            <div ref={canvasHostRef} className="page-editor__canvas-host" />
            {previewState === 'loading' && (
              <p className="page-editor__preview-state" role="status">
                <span className="spinner" aria-hidden="true" />
                {t('capture.edit.previewLoading')}
              </p>
            )}
            {previewState === 'error' && <Alert tone="error">{t('capture.edit.previewFailed')}</Alert>}
          </div>
          <div className="page-editor__tools">
            <button type="button" className="button button--secondary button--sm" disabled={busy} onClick={() => update({ rotation: (edits.rotation + 3) % 4 })}>
              <Icon name="rotate" size={16} className="icon--mirror" />
              {t('capture.edit.rotateLeft')}
            </button>
            <button type="button" className="button button--secondary button--sm" disabled={busy} onClick={() => update({ rotation: (edits.rotation + 1) % 4 })}>
              <Icon name="rotate" size={16} />
              {t('capture.edit.rotateRight')}
            </button>
            <button type="button" className="button button--secondary button--sm" disabled={busy || !usable} onClick={autoStraighten}>
              <Icon name="fit" size={16} />
              {t('capture.edit.autoStraighten')}
            </button>
          </div>
          <div className="page-editor__sliders">
            <Slider label={t('capture.edit.straighten')} value={edits.fine} min={-MAX_FINE_DEGREES} max={MAX_FINE_DEGREES} step={0.5} display={`${formatNumber(edits.fine)}°`} disabled={busy} onChange={(fine) => update({ fine })} />
            <label className="check-row">
              <input type="checkbox" checked={edits.enhance.autoLevels} disabled={busy} onChange={(event) => updateEnhance({ autoLevels: event.target.checked })} />
              <span>{t('capture.edit.autoEnhance')}</span>
            </label>
            <Slider label={t('capture.edit.brightness')} value={edits.enhance.brightness} min={-50} max={50} step={5} display={formatNumber(edits.enhance.brightness)} disabled={busy} onChange={(brightness) => updateEnhance({ brightness })} />
            <Slider label={t('capture.edit.contrast')} value={edits.enhance.contrast} min={-50} max={50} step={5} display={formatNumber(edits.enhance.contrast)} disabled={busy} onChange={(contrast) => updateEnhance({ contrast })} />
          </div>
        </section>
      </div>

      {error && <Alert tone="error">{t(`capture.edit.errors.${error}`)}</Alert>}
      {percent !== null && (
        <div className="capture-progress" role="status">
          <span>{t('capture.edit.saving')}</span>
          <progress max={100} value={percent} aria-label={t('capture.edit.saving')} />
        </div>
      )}

      <div className="page-editor__actions">
        <button type="button" className="button button--primary" disabled={busy || !usable} onClick={onSave}>
          {busy && <span className="spinner" aria-hidden="true" />}
          <Icon name="checkCircle" />
          {draft.isNew ? t('capture.edit.saveNew') : t('capture.edit.save')}
        </button>
        <button
          type="button"
          className="button button--secondary"
          disabled={busy}
          onClick={() => {
            onChange(originalEdits())
            setNotice('restored')
          }}
        >
          <Icon name="undo" />
          {t('capture.edit.restore')}
        </button>
        <button type="button" className="button button--secondary" disabled={busy} onClick={onRetake}>
          <Icon name="camera" />
          {t('capture.edit.retake')}
        </button>
        {onBack && (
          <button type="button" className="button button--secondary" disabled={busy} onClick={onBack}>
            {t('capture.edit.back')}
          </button>
        )}
      </div>
      <p className="visually-hidden" aria-live="polite">
        {t('capture.edit.title', { number: formatNumber(draft.number) })}
      </p>
    </div>
  )
}

function Slider({ label, value, min, max, step, display, disabled, onChange }) {
  const id = useId()
  return (
    <div className="capture-slider">
      <label htmlFor={id} className="capture-slider__label">
        <span>{label}</span>
        <output htmlFor={id}>{display}</output>
      </label>
      <input id={id} type="range" min={min} max={max} step={step} value={value} disabled={disabled} onChange={(event) => onChange(Number(event.target.value))} />
    </div>
  )
}
