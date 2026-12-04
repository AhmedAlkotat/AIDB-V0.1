import { useId, useRef } from 'react'
import { useTranslation } from '../../hooks/useTranslation.js'
import { CORNER_ORDER, moveCorner } from '../../capture/geometry.js'

const KEY_STEP = 0.005
const KEY_STEP_LARGE = 0.03

// The captured frame with the four draggable corners of the document. The image is NEVER mirrored by the page
// direction (`dir="ltr"` on the stage): the corners are physical positions of the picture, so "top left" is
// always the top left of the photo, in Arabic too.
//
// Each handle is a real button: drag it with a mouse, finger or pen (pointer events with capture, so it keeps
// following the pointer outside the picture), or focus it and use the arrow keys (Shift = larger steps).
export function CornerEditor({ imageUrl, corners, onChange, disabled = false, alt }) {
  const { t } = useTranslation()
  const stageRef = useRef(null)
  const dragging = useRef(null)
  const helpId = useId()
  const polygon = corners.map((point) => `${point.x * 100},${point.y * 100}`).join(' ')

  function pointFromEvent(event) {
    const box = stageRef.current.getBoundingClientRect()
    return { x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height }
  }

  function startDrag(index, event) {
    if (disabled) return
    dragging.current = index
    event.currentTarget.setPointerCapture?.(event.pointerId)
    event.preventDefault()
  }

  function drag(event) {
    const index = dragging.current
    if (index === null || disabled) return
    const target = pointFromEvent(event)
    const current = corners[index]
    onChange(moveCorner(corners, index, target.x - current.x, target.y - current.y))
  }

  function endDrag(event) {
    dragging.current = null
    event.currentTarget.releasePointerCapture?.(event.pointerId)
  }

  function handleKey(index, event) {
    if (disabled) return
    const step = event.shiftKey ? KEY_STEP_LARGE : KEY_STEP
    const delta = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key]
    if (!delta) return
    event.preventDefault()
    onChange(moveCorner(corners, index, delta[0], delta[1]))
  }

  return (
    <div className="corner-editor">
      <p id={helpId} className="visually-hidden">
        {t('capture.edit.cornersHelp')}
      </p>
      <div className="corner-editor__stage" dir="ltr" ref={stageRef}>
        <img className="corner-editor__image" src={imageUrl} alt={alt} draggable={false} />
        <svg className="corner-editor__overlay" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <path className="corner-editor__shade" fillRule="evenodd" d={`M0,0H100V100H0Z M${polygon.replaceAll(' ', 'L')}Z`} />
          <polygon className="corner-editor__outline" points={polygon} vectorEffect="non-scaling-stroke" />
        </svg>
        {corners.map((point, index) => (
          <button
            key={CORNER_ORDER[index]}
            type="button"
            className="corner-editor__handle"
            style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }}
            aria-label={t('capture.edit.cornerLabel', { corner: t(`capture.edit.corners.${CORNER_ORDER[index]}`) })}
            aria-describedby={helpId}
            disabled={disabled}
            onPointerDown={(event) => startDrag(index, event)}
            onPointerMove={drag}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onKeyDown={(event) => handleKey(index, event)}
          />
        ))}
      </div>
    </div>
  )
}
