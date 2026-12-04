import { useState } from 'react'
import { Alert } from '../components/common/Alert.jsx'
import { Icon } from '../components/common/Icon.jsx'
import { systemErrorMessage } from '../components/common/systemErrorMessage.js'
import { formatEnrollmentCode, isEnrollmentCodeFormat, normalizeEnrollmentCode } from '../domain/captureDevice/captureDevice.js'
import { useTranslation } from '../hooks/useTranslation.js'

// One-time enrollment of this phone with the code the Admin generated for it (Decision 53). The code is sent once and is never
// stored by the page; on success the SERVER sets the device credential as an HttpOnly cookie. `revoked` shows why a device that
// was authorized is not any more (a new code from the Admin enrolls it again).
export function StationEnrollment({ busy, error, revoked = false, onEnroll, onClearError }) {
  const { t } = useTranslation()
  const [code, setCode] = useState('')
  const [touched, setTouched] = useState(false)
  const bare = normalizeEnrollmentCode(code)
  const formatOk = isEnrollmentCodeFormat(bare)

  async function submit(event) {
    event.preventDefault()
    setTouched(true)
    if (!formatOk || busy) return
    const ok = await onEnroll(bare)
    if (ok) setCode('')
  }

  return (
    <section className="card auth-card station-card" aria-labelledby="station-enroll-title">
      <div className="auth-card__body">
        <h1 id="station-enroll-title" className="auth-card__title">
          {t(revoked ? 'station.enroll.revokedTitle' : 'station.enroll.title')}
        </h1>
        {revoked ? (
          <Alert tone="warning">{t('station.enroll.revokedText')}</Alert>
        ) : (
          <p className="auth-card__subtitle">{t('station.enroll.text')}</p>
        )}
        {error && <Alert tone="error">{systemErrorMessage(t, error)}</Alert>}
        <form className="auth-form" onSubmit={submit} noValidate>
          <div className="form-field">
            <label className="form-field__label" htmlFor="station-enroll-code">
              {t('station.enroll.codeLabel')}
            </label>
            <input
              id="station-enroll-code"
              className="form-field__input station-code-input"
              type="text"
              inputMode="text"
              autoComplete="one-time-code"
              autoCapitalize="characters"
              spellCheck={false}
              dir="ltr"
              maxLength={20}
              value={code}
              aria-invalid={touched && !formatOk}
              aria-describedby="station-enroll-hint"
              disabled={busy}
              onChange={(event) => {
                setCode(formatEnrollmentCode(event.target.value))
                onClearError()
              }}
              onBlur={() => setTouched(true)}
            />
            <p id="station-enroll-hint" className={`form-field__hint${touched && !formatOk ? ' is-error' : ''}`}>
              {touched && !formatOk ? t('station.enroll.invalidFormat') : t('station.enroll.codeHint')}
            </p>
          </div>
          <button type="submit" className="button button--primary auth-form__submit" disabled={busy}>
            {busy ? <span className="spinner" aria-hidden="true" /> : <Icon name="shield" size={18} />}
            {t(busy ? 'station.enroll.submitting' : 'station.enroll.submit')}
          </button>
        </form>
        <p className="station-card__note">
          <Icon name="lock" size={16} />
          {t('station.enroll.note')}
        </p>
      </div>
    </section>
  )
}
