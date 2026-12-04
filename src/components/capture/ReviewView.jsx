import { useState } from 'react'
import { useTranslation } from '../../hooks/useTranslation.js'
import { isUnchecked, QUALITY_OUTCOME, QUALITY_UNAVAILABLE } from '../../domain/captureAssist/captureAssist.js'
import { Alert } from '../common/Alert.jsx'
import { Icon } from '../common/Icon.jsx'

// The pages of the capture session: a large preview of the selected page, numbered thumbnails in the document's
// order, and the per-page actions (move earlier / later, edit, retake, delete). Reordering works with the buttons
// (keyboard and screen readers) and by dragging a thumbnail onto another one.
// Presentational: the session and every action belong to CameraCaptureDialog.
// Batch 1: what the page checks found, as short badges (the page's `assessment`; absent when the page was not checked).
function assessmentBadges(page) {
  const assessment = page.assessment
  if (!assessment) return []
  const badges = []
  if (assessment.quality.outcome === QUALITY_OUTCOME.difficultToRead) badges.push('difficultToRead')
  if (assessment.quality.outcome === QUALITY_OUTCOME.lowQuality) badges.push('lowQuality')
  if (isUnchecked(assessment)) badges.push('unchecked') // never validated: human review needed (approved fallback)
  else if (assessment.quality.outcome === QUALITY_UNAVAILABLE) badges.push('unassessed')
  if (assessment.validation.confirmedByEmployee) badges.push('uncertain')
  return badges
}

export function ReviewView({ pages, selectedId, busy = false, canAddPage = true, generation = null, error = null, onSelect, onMove, onEdit, onRetake, onDelete, onAddPage, onGenerate }) {
  const { t, formatNumber } = useTranslation()
  const [dragId, setDragId] = useState(null)
  const total = pages.length
  const selectedIndex = Math.max(0, pages.findIndex((page) => page.id === selectedId))
  const selected = pages[selectedIndex] ?? null
  const number = (index) => formatNumber(index + 1)

  if (total === 0) {
    return (
      <div className="capture-review capture-review--empty">
        <p className="capture-review__empty">{t('capture.review.empty')}</p>
        <button type="button" className="button button--primary" disabled={busy} onClick={onAddPage}>
          <Icon name="camera" />
          {t('capture.review.addPage')}
        </button>
      </div>
    )
  }

  return (
    <div className="capture-review">
      <div className="capture-review__main">
        <figure className="capture-review__preview">
          <img src={selected.url} alt={t('capture.review.pageOf', { number: number(selectedIndex), total: formatNumber(total) })} />
          <figcaption>
            {t('capture.review.pageOf', { number: number(selectedIndex), total: formatNumber(total) })}
            {assessmentBadges(selected).map((badge) => (
              <span key={badge} className={`badge capture-review__badge badge--${badge === 'difficultToRead' || badge === 'lowQuality' || badge === 'unchecked' ? 'warning' : 'neutral'}`} data-badge={badge}>
                {t(`capture.check.badge.${badge}`)}
              </span>
            ))}
          </figcaption>
        </figure>
        <div className="capture-review__page-actions" role="group" aria-label={t('capture.review.pageOf', { number: number(selectedIndex), total: formatNumber(total) })}>
          <button type="button" className="button button--secondary button--sm" disabled={busy || selectedIndex === 0} onClick={() => onMove(selected.id, selectedIndex - 1)}>
            <Icon name="chevronStart" size={16} className="icon--dir" />
            {t('capture.review.moveEarlier')}
          </button>
          <button type="button" className="button button--secondary button--sm" disabled={busy || selectedIndex === total - 1} onClick={() => onMove(selected.id, selectedIndex + 1)}>
            {t('capture.review.moveLater')}
            <Icon name="chevronEnd" size={16} className="icon--dir" />
          </button>
          <button type="button" className="button button--secondary button--sm" disabled={busy} onClick={() => onEdit(selected.id)}>
            <Icon name="crop" size={16} />
            {t('capture.review.edit')}
          </button>
          <button type="button" className="button button--secondary button--sm" disabled={busy} onClick={() => onRetake(selected.id)}>
            <Icon name="camera" size={16} />
            {t('capture.review.retake')}
          </button>
          <button type="button" className="button button--outline-danger button--sm" disabled={busy} onClick={() => onDelete(selected.id)}>
            <Icon name="trash" size={16} />
            {t('capture.review.delete')}
          </button>
        </div>
      </div>

      <div className="capture-review__side">
        <p className="capture-review__count">{t('capture.review.count', { count: formatNumber(total) })}</p>
        <p className="capture-review__hint">{t('capture.review.reorderHint')}</p>
        <ol className="capture-thumbs" aria-label={t('capture.review.title')}>
          {pages.map((page, index) => (
            <li
              key={page.id}
              className={`capture-thumbs__item${page.id === selected.id ? ' is-selected' : ''}${dragId === page.id ? ' is-dragging' : ''}`}
              draggable={!busy}
              onDragStart={(event) => {
                setDragId(page.id)
                event.dataTransfer.effectAllowed = 'move'
                event.dataTransfer.setData('text/plain', page.id)
              }}
              onDragOver={(event) => {
                if (dragId) event.preventDefault()
              }}
              onDrop={(event) => {
                event.preventDefault()
                if (dragId && dragId !== page.id) onMove(dragId, index)
                setDragId(null)
              }}
              onDragEnd={() => setDragId(null)}
            >
              <button type="button" className="capture-thumbs__button" aria-current={page.id === selected.id ? 'true' : undefined} aria-label={t('capture.review.pageOf', { number: number(index), total: formatNumber(total) })} disabled={busy} onClick={() => onSelect(page.id)}>
                <img src={page.thumbUrl} alt="" draggable={false} />
                <span className="capture-thumbs__number" aria-hidden="true">
                  {number(index)}
                </span>
              </button>
            </li>
          ))}
          <li className="capture-thumbs__item capture-thumbs__item--add">
            <button type="button" className="capture-thumbs__add" disabled={busy || !canAddPage} onClick={onAddPage}>
              <Icon name="plus" />
              <span>{t('capture.review.addPage')}</span>
            </button>
          </li>
        </ol>
        {!canAddPage && <Alert tone="warning">{t('capture.review.limitReached')}</Alert>}

        {error && (
          <Alert tone="error" title={t('capture.generate.errors.title')}>
            {error}
          </Alert>
        )}
        {generation && (
          <div className="capture-progress" role="status">
            <span>{t(`capture.generate.phases.${generation.phase}`, { done: formatNumber(generation.done), total: formatNumber(generation.total) })}</span>
            <progress max={generation.total} value={generation.done} aria-label={t('capture.generate.working')} />
          </div>
        )}
        <button type="button" className="button button--primary capture-review__generate" disabled={busy} onClick={onGenerate}>
          {generation && <span className="spinner" aria-hidden="true" />}
          <Icon name="fileText" />
          {generation ? t('capture.generate.working') : t('capture.generate.action', { count: formatNumber(total) })}
        </button>
        <p className="capture-review__note">{t('capture.generate.note')}</p>
      </div>
    </div>
  )
}
