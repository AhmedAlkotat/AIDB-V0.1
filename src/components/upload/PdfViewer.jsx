import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from '../../hooks/useTranslation.js'
import { openPdfDocument } from '../../services/pdfDocumentService.js'
import { Icon } from '../common/Icon.jsx'
import { PreviewMessage } from './PreviewMessage.jsx'

const MIN_ZOOM = 0.5
const MAX_ZOOM = 3
const ZOOM_STEP = 1.25
const RENDER_DELAY_MS = 60
const FRAME_PADDING = 24

// The PDF preview of the upload page and of the capture station, drawn by the application's OWN bundled PDF.js onto a canvas
// (services/pdfDocumentService.js, the renderer of the review page): one page at a time, page navigation, zoom and a
// display-only rotation. It replaced the browser's built-in viewer (<object data="blob:…">), which the production content
// security policy forbids (`object-src 'none'`); nothing here needs a plugin, a frame or a weaker policy, and it works offline.
// The file is never modified, and the opened document is released when the file changes or the viewer goes away.
export function PdfViewer({ file, title }) {
  const { t, formatNumber } = useTranslation()
  const frameRef = useRef(null)
  const canvasRef = useRef(null)
  const labelId = useId()
  const [doc, setDoc] = useState({ status: 'loading', value: null, error: null, file: null })
  const [page, setPage] = useState(1)
  const [zoom, setZoom] = useState(1)
  const [rotation, setRotation] = useState(0)
  const [width, setWidth] = useState(0)
  const [renderState, setRenderState] = useState('idle')

  // Open once per file; destroy on change/unmount (the worker and the parsed document are released).
  useEffect(() => {
    if (!file) return undefined
    let cancelled = false
    let opened = null
    openPdfDocument(file).then(
      (value) => {
        if (cancelled) {
          value.destroy()
          return
        }
        opened = value
        setDoc({ status: 'ready', value, error: null, file })
      },
      (error) => !cancelled && setDoc({ status: 'error', value: null, error, file }),
    )
    return () => {
      cancelled = true
      opened?.destroy()
    }
  }, [file])

  // A new file starts on its first page, fitted and unrotated.
  const [shownFile, setShownFile] = useState(file)
  if (shownFile !== file) {
    setShownFile(file)
    setPage(1)
    setZoom(1)
    setRotation(0)
  }

  // Follow the width of the frame (the page is fitted to it).
  useEffect(() => {
    const frame = frameRef.current
    if (!frame) return undefined
    let timer = null
    const measure = () => setWidth(Math.max(0, frame.clientWidth - FRAME_PADDING))
    const observer = new ResizeObserver(() => {
      clearTimeout(timer)
      timer = setTimeout(measure, 100)
    })
    observer.observe(frame)
    measure()
    return () => {
      clearTimeout(timer)
      observer.disconnect()
    }
  }, [])

  const ready = doc.status === 'ready' && doc.file === file ? doc.value : null
  const pageCount = ready?.numPages ?? 0

  useEffect(() => {
    const canvas = canvasRef.current
    if (!ready || !canvas || width <= 0) return undefined
    let cancelled = false
    const timer = setTimeout(async () => {
      try {
        setRenderState('rendering')
        const base = await ready.getPageSize(page, rotation)
        if (cancelled) return
        const scale = Math.max(0.1, width / base.width) * zoom
        const size = await ready.renderPage({ pageNumber: page, canvas, scale, rotation, devicePixelRatio: window.devicePixelRatio || 1 })
        if (!cancelled && size) setRenderState('ready')
      } catch {
        if (!cancelled) setRenderState('error')
      }
    }, RENDER_DELAY_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [ready, page, zoom, rotation, width])

  const goTo = (next) => setPage((current) => Math.min(Math.max(1, typeof next === 'function' ? next(current) : next), Math.max(1, pageCount)))

  function handleKeyDown(event) {
    if (!ready) return
    if (event.key === 'PageDown') goTo((current) => current + 1)
    else if (event.key === 'PageUp') goTo((current) => current - 1)
    else if (event.key === 'Home') goTo(1)
    else if (event.key === 'End') goTo(pageCount)
    else return
    event.preventDefault()
  }

  if (doc.status === 'error' && doc.file === file) {
    return (
      <div className="preview__frame has-file">
        <PreviewMessage icon="fileWarning" title={t('review.viewer.errorTitle')} text={t(`review.viewer.errors.${doc.error?.code ?? 'failed'}`)} />
      </div>
    )
  }

  return (
    <div className="pdf-canvas" aria-labelledby={labelId}>
      <span id={labelId} className="visually-hidden">
        {title}
      </span>
      <div className="viewer-toolbar pdf-canvas__toolbar" role="toolbar" aria-label={t('upload.preview.pdfToolbar')}>
        <button type="button" className="icon-button" disabled={!ready || page <= 1} aria-label={t('upload.preview.previousPage')} onClick={() => goTo((current) => current - 1)}>
          <Icon name="chevronStart" size={18} className="icon--dir" />
        </button>
        <span className="viewer-toolbar__level pdf-canvas__page" aria-live="polite">
          {ready ? t('upload.preview.pdfPage', { page: formatNumber(page), pages: formatNumber(pageCount) }) : t('review.viewer.loading')}
        </span>
        <button type="button" className="icon-button" disabled={!ready || page >= pageCount} aria-label={t('upload.preview.nextPage')} onClick={() => goTo((current) => current + 1)}>
          <Icon name="chevronEnd" size={18} className="icon--dir" />
        </button>
        <span className="pdf-canvas__separator" aria-hidden="true" />
        <button type="button" className="icon-button" disabled={!ready || zoom <= MIN_ZOOM} aria-label={t('review.viewer.zoomOut')} onClick={() => setZoom((value) => Math.max(MIN_ZOOM, value / ZOOM_STEP))}>
          <Icon name="zoomOut" size={18} />
        </button>
        <button type="button" className="icon-button" disabled={!ready || zoom >= MAX_ZOOM} aria-label={t('review.viewer.zoomIn')} onClick={() => setZoom((value) => Math.min(MAX_ZOOM, value * ZOOM_STEP))}>
          <Icon name="zoomIn" size={18} />
        </button>
        <button type="button" className="icon-button" disabled={!ready} aria-label={t('review.viewer.rotate')} title={t('review.viewer.rotateHint')} onClick={() => setRotation((value) => (value + 90) % 360)}>
          <Icon name="rotate" size={18} />
        </button>
        <button type="button" className="button button--secondary button--sm" disabled={!ready} 
          onClick={() => {
            setZoom(1)
            setRotation(0)
          }}
        >
          <Icon name="fit" size={16} />
          {t('review.viewer.reset')}
        </button>
      </div>
      <div ref={frameRef} className="preview__frame has-file pdf-canvas__frame" tabIndex={0} aria-label={t('upload.preview.pdfFrame')} onKeyDown={handleKeyDown}>
        {ready && <canvas ref={canvasRef} className="pdf-canvas__canvas" dir="ltr" role="img" aria-label={t('upload.preview.pdfCanvas', { page: formatNumber(page) })} />}
        {(!ready || renderState === 'rendering') && (
          <p className="pdf-canvas__status" role="status">
            <span className="spinner" aria-hidden="true" />
            {t('review.viewer.loading')}
          </p>
        )}
        {ready && renderState === 'error' && (
          <p className="pdf-canvas__status pdf-canvas__status--error" role="alert">
            {t('review.viewer.renderError')}
          </p>
        )}
      </div>
    </div>
  )
}
