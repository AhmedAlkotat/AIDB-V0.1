import { useId } from 'react'
import { CAMERA_ERROR, CAMERA_STATUS } from '../../capture/camera.js'
import { useTranslation } from '../../hooks/useTranslation.js'
import { Alert } from '../common/Alert.jsx'
import { Icon } from '../common/Icon.jsx'

// Errors after which trying again can help (the user may have granted access, closed the other app, plugged
// the camera back in). An insecure page or an unsupported browser cannot be fixed by retrying.
const RETRYABLE = new Set([CAMERA_ERROR.permissionDenied, CAMERA_ERROR.noCamera, CAMERA_ERROR.inUse, CAMERA_ERROR.initFailed, CAMERA_ERROR.disconnected])

// The live camera: preview, best-effort document outline, shutter, camera choice and torch. Purely presentational:
// the stream, the session and the actions belong to CameraCaptureDialog. `videoRef` receives the <video>.
export function CameraView({ camera, videoRef, liveQuad = null, pageCount = 0, retakeNumber = null, canAddPage = true, busy = false, captureError = null, onCapture, onSelectDevice, onNextDevice, onToggleTorch, onRetry, onShowPages }) {
  const { t, formatNumber } = useTranslation()
  const selectId = useId()
  const ready = camera.status === CAMERA_STATUS.ready
  const hasManyCameras = camera.devices.length > 1
  const polygon = liveQuad ? liveQuad.map((point) => `${point.x * 100},${point.y * 100}`).join(' ') : null

  return (
    <div className="capture-camera">
      {retakeNumber !== null && (
        <p className="capture-camera__banner">
          <Icon name="refresh" size={16} />
          {t('capture.camera.retaking', { number: formatNumber(retakeNumber) })}
        </p>
      )}

      <div className="capture-camera__viewport">
        {camera.status === CAMERA_STATUS.error ? (
          <div className="capture-camera__message">
            <Alert tone="error" title={t('capture.camera.errors.title')}>
              <p>{t(`capture.camera.errors.${camera.error}`)}</p>
              {RETRYABLE.has(camera.error) && (
                <button type="button" className="button button--secondary button--sm" onClick={onRetry}>
                  <Icon name="refresh" size={16} />
                  {t('capture.camera.retry')}
                </button>
              )}
            </Alert>
          </div>
        ) : (
          <div className="capture-camera__frame" dir="ltr">
            <video ref={videoRef} className="capture-camera__video" autoPlay playsInline muted aria-label={t('capture.camera.preview')} />
            {ready && polygon && (
              <svg className="capture-camera__outline" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                <polygon points={polygon} vectorEffect="non-scaling-stroke" />
              </svg>
            )}
            {!ready && (
              <p className="capture-camera__starting" role="status">
                <span className="spinner" aria-hidden="true" />
                {t('capture.camera.starting')}
              </p>
            )}
          </div>
        )}
      </div>

      <p className="capture-camera__hint" role="status" aria-live="polite">
        {ready && (liveQuad ? t('capture.camera.detected') : t('capture.camera.hint'))}
      </p>
      {captureError && <Alert tone="error">{t(`capture.camera.errors.${captureError}`)}</Alert>}
      {!canAddPage && <Alert tone="warning">{t('capture.review.limitReached')}</Alert>}

      <div className="capture-camera__controls">
        <div className="capture-camera__side">
          {hasManyCameras && (
            <>
              <label className="visually-hidden" htmlFor={selectId}>
                {t('capture.camera.selectCamera')}
              </label>
              <select id={selectId} className="capture-camera__select" value={camera.deviceId ?? ''} disabled={busy || camera.status === CAMERA_STATUS.starting} onChange={(event) => onSelectDevice(event.target.value)}>
                {camera.deviceId === null && <option value="">{t('capture.camera.selectCamera')}</option>}
                {camera.devices.map((device) => (
                  <option key={device.deviceId} value={device.deviceId}>
                    {device.label || t('capture.camera.cameraN', { number: formatNumber(device.index + 1) })}
                  </option>
                ))}
              </select>
              <button type="button" className="icon-button" aria-label={t('capture.camera.switchCamera')} title={t('capture.camera.switchCamera')} disabled={busy || camera.status === CAMERA_STATUS.starting} onClick={onNextDevice}>
                <Icon name="refresh" />
              </button>
            </>
          )}
          {ready && camera.torchSupported && (
            <button type="button" className="icon-button" aria-pressed={camera.torchOn} aria-label={camera.torchOn ? t('capture.camera.torchOff') : t('capture.camera.torchOn')} title={camera.torchOn ? t('capture.camera.torchOff') : t('capture.camera.torchOn')} onClick={onToggleTorch}>
              <Icon name="flash" />
            </button>
          )}
        </div>

        <button type="button" className="capture-shutter" disabled={!ready || busy || !canAddPage} aria-label={busy ? t('capture.camera.capturing') : t('capture.camera.shutter')} onClick={onCapture}>
          <span className="capture-shutter__ring" aria-hidden="true" />
        </button>

        <div className="capture-camera__side capture-camera__side--end">
          {pageCount > 0 && (
            <button type="button" className="button button--secondary button--sm" disabled={busy} onClick={onShowPages}>
              <Icon name="list" size={16} />
              {t('capture.camera.showPages', { count: formatNumber(pageCount) })}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
