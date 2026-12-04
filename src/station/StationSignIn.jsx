import { useRef, useState } from 'react'
import { Alert } from '../components/common/Alert.jsx'
import { systemErrorMessage } from '../components/common/systemErrorMessage.js'
import { useTranslation } from '../hooks/useTranslation.js'
import { SIGN_IN_REASON } from '../state/station/stationStore.js'

// The employee signs in with their EXISTING AIDP account (no second password database). The session this opens is a
// restricted capture session (Decision 53): it may only submit the employee's own new documents, from this device.
export function StationSignIn({ device, busy, error, reason, holdsDocument, onLogin, onClearError }) {
  const { t } = useTranslation()
  const [identifier, setIdentifier] = useState('')
  const [password, setPassword] = useState('')
  const passwordRef = useRef(null)

  async function submit(event) {
    event.preventDefault()
    if (busy) return
    const user = await onLogin({ identifier, password })
    if (!user) {
      setPassword('')
      passwordRef.current?.focus()
    }
  }

  return (
    <section className="card auth-card station-card" aria-labelledby="station-signin-title">
      <div className="auth-card__body">
        <h1 id="station-signin-title" className="auth-card__title">
          {t('station.signIn.title')}
        </h1>
        <p className="auth-card__subtitle">
          {t('station.signIn.text')}
          {device?.label && (
            <>
              {' '}
              <strong dir="auto">{t('station.signIn.device', { label: device.label })}</strong>
            </>
          )}
        </p>
        {reason === SIGN_IN_REASON.sessionExpired && <Alert tone="warning">{t('station.signIn.sessionExpired')}</Alert>}
        {reason === SIGN_IN_REASON.signedOut && !error && <Alert tone="info">{t('station.signIn.signedOut')}</Alert>}
        {holdsDocument && <Alert tone="info">{t('station.signIn.heldDocument')}</Alert>}
        {error && <Alert tone="error">{systemErrorMessage(t, error)}</Alert>}
        <form className="auth-form" onSubmit={submit} noValidate>
          <div className="form-field">
            <label className="form-field__label" htmlFor="station-identifier">
              {t('auth.login.identifier')}
            </label>
            <input
              id="station-identifier"
              className="form-field__input"
              type="text"
              name="identifier"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              dir="ltr"
              value={identifier}
              disabled={busy}
              onChange={(event) => {
                setIdentifier(event.target.value)
                onClearError()
              }}
            />
          </div>
          <div className="form-field">
            <label className="form-field__label" htmlFor="station-password">
              {t('auth.login.password')}
            </label>
            <input
              id="station-password"
              ref={passwordRef}
              className="form-field__input"
              type="password"
              name="password"
              autoComplete="current-password"
              dir="ltr"
              value={password}
              disabled={busy}
              onChange={(event) => {
                setPassword(event.target.value)
                onClearError()
              }}
            />
          </div>
          <button type="submit" className="button button--primary auth-form__submit" disabled={busy}>
            {busy && <span className="spinner" aria-hidden="true" />}
            {t(busy ? 'auth.login.submitting' : 'auth.login.submit')}
          </button>
        </form>
      </div>
    </section>
  )
}
