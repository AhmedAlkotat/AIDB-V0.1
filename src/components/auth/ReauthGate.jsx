import { useEffect, useRef, useState } from 'react'
import { useAuth } from '../../hooks/useAuth.js'
import { useTranslation } from '../../hooks/useTranslation.js'
import { Alert } from '../common/Alert.jsx'

// What the keyboard can reach inside the gate (the interface behind it is hidden and inert, so this is everything there is).
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

const RECOVERY_REASONS = ['permissionsChanged', 'accountUnavailable', 'accessLost', 'revisionConflict', 'lockHeld', 'lockLost', 'network', 'identityMismatch']

// DECISION 51. Shown INSTEAD of the application while authentication is expired and the user has unsaved document edits. It covers the
// whole screen, so no document content is visible (the interface behind it is also hidden and inert, see AppLayout). The edits wait in
// the memory of their review session; this screen never receives, shows, stores or logs any of their content.
//
//   reauth        the SAME user (compared by account id, not by name) signs in again
//   revalidating  account, permissions, document access, revision and edit lock are re-checked before anything is editable again
//   blocked       that check failed: say why; the user may check again, look at the edits read-only (when that is safe) or sign
//                 out and give them up (asked twice: it can never happen by accident)
//
// There is no timer and no deadline: the edits are only discarded by the user's own explicit choice. Reloading or closing the tab
// loses memory-only edits; the text says so.
export function ReauthGate() {
  const { t } = useTranslation()
  const { status, error, recovery, isSubmitting, reauthenticate, retryRevalidation, keepEditsReadOnly, logout } = useAuth()
  const [identifier, setIdentifier] = useState('')
  const [password, setPassword] = useState('')
  const [confirmingDiscard, setConfirmingDiscard] = useState(false)
  const gateRef = useRef(null)
  const phase = recovery?.phase ?? 'reauth'

  // KEYBOARD (L-5). When the gate appears, when its step changes and when a sign-in attempt ends, focus moves to the first thing the user must do
  // (the account field, or the password once the account is typed; the heading while the check runs; the check-again button when it failed), so a
  // keyboard or screen-reader user is never left on the hidden page. Focus is trapped inside the gate (Tab and Shift+Tab wrap), because nothing
  // behind it may be reached.
  useEffect(() => {
    if (status !== 'expired') return
    const root = gateRef.current
    if (!root || isSubmitting) return
    const target =
      (phase === 'reauth' && (identifier === '' ? root.querySelector('input[name="identifier"]') : root.querySelector('input[name="password"]'))) ||
      (phase === 'blocked' && root.querySelector('[data-gate-primary]')) ||
      root.querySelector('h1')
    target?.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the step and the end of an attempt move focus, not every typed character
  }, [status, phase, isSubmitting, error, confirmingDiscard])

  if (status !== 'expired') return null

  function trapTab(event) {
    if (event.key !== 'Tab') return
    const items = [...gateRef.current.querySelectorAll(FOCUSABLE)]
    if (items.length === 0) {
      event.preventDefault()
      return
    }
    const first = items[0]
    const last = items[items.length - 1]
    if (event.shiftKey && (document.activeElement === first || !gateRef.current.contains(document.activeElement))) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && (document.activeElement === last || !gateRef.current.contains(document.activeElement))) {
      event.preventDefault()
      first.focus()
    }
  }

  async function handleSubmit(event) {
    event.preventDefault()
    const ok = await reauthenticate({ identifier, password })
    setPassword('') // the password never stays in the form, whatever the outcome
    if (ok) setIdentifier('')
  }

  const discard = (
    <div className="reauth-gate__discard">
      {confirmingDiscard ? (
        <Alert tone="warning" title={t('auth.reauth.discard.title')}>
          <p>{t('auth.reauth.discard.text')}</p>
          <p className="reauth-gate__actions">
            <button type="button" className="button button--danger button--sm" onClick={() => logout()}>
              {t('auth.reauth.discard.confirm')}
            </button>
            <button type="button" className="button button--secondary button--sm" onClick={() => setConfirmingDiscard(false)}>
              {t('auth.reauth.discard.cancel')}
            </button>
          </p>
        </Alert>
      ) : (
        <button type="button" className="button button--secondary button--sm" disabled={isSubmitting} onClick={() => setConfirmingDiscard(true)}>
          {t('auth.reauth.signOut')}
        </button>
      )}
    </div>
  )

  return (
    <div ref={gateRef} onKeyDown={trapTab} className="reauth-gate" role="alertdialog" aria-modal="true" aria-labelledby="reauth-title" aria-describedby="reauth-text" data-auth-gate={phase}>
      <section className="card reauth-gate__card">
        {phase === 'revalidating' && (
          <>
            <h1 id="reauth-title" className="reauth-gate__title" tabIndex={-1}>
              {t('auth.reauth.checking.title')}
            </h1>
            <p id="reauth-text" className="auth-loading" role="status">
              <span className="spinner" aria-hidden="true" />
              {t('auth.reauth.checking.text')}
            </p>
          </>
        )}

        {phase === 'blocked' && (
          <>
            <h1 id="reauth-title" className="reauth-gate__title" tabIndex={-1}>
              {t('auth.reauth.blocked.title')}
            </h1>
            <div id="reauth-text">
              <Alert tone="warning">
                <p>{t(`auth.reauth.blocked.reasons.${RECOVERY_REASONS.includes(recovery?.reason) ? recovery.reason : 'unknown'}`)}</p>
                <p>{t('auth.reauth.blocked.preserved')}</p>
              </Alert>
            </div>
            <p className="reauth-gate__actions">
              <button type="button" data-gate-primary className="button button--primary button--sm" onClick={() => retryRevalidation()}>
                {t('auth.reauth.blocked.retry')}
              </button>
              {recovery?.canViewReadOnly && (
                <button type="button" className="button button--secondary button--sm" onClick={() => keepEditsReadOnly()}>
                  {t('auth.reauth.blocked.viewReadOnly')}
                </button>
              )}
            </p>
            <p className="reauth-gate__limit">{t('auth.reauth.memoryLimit')}</p>
            {discard}
          </>
        )}

        {phase === 'reauth' && (
          <>
            <h1 id="reauth-title" className="reauth-gate__title" tabIndex={-1}>
              {t('auth.reauth.title')}
            </h1>
            <p id="reauth-text">{t('auth.reauth.text')}</p>
            {error && (
              <p role="alert" className="reauth-gate__error">
                {t(`auth.errors.${error}`)}
              </p>
            )}
            <form className="reauth-gate__form" onSubmit={handleSubmit} noValidate>
              <input className="form-field__input" type="text" name="identifier" autoComplete="username" autoCapitalize="none" spellCheck={false} dir="ltr" aria-label={t('auth.login.identifier')} placeholder={t('auth.login.identifier')} value={identifier} disabled={isSubmitting} onChange={(event) => setIdentifier(event.target.value)} />
              <input className="form-field__input" type="password" name="password" autoComplete="current-password" aria-label={t('auth.login.password')} placeholder={t('auth.login.password')} value={password} disabled={isSubmitting} onChange={(event) => setPassword(event.target.value)} />
              <button type="submit" className="button button--primary button--sm" disabled={isSubmitting}>
                {isSubmitting ? t('auth.reauth.submitting') : t('auth.reauth.submit')}
              </button>
            </form>
            <p className="reauth-gate__limit">{t('auth.reauth.memoryLimit')}</p>
            {discard}
          </>
        )}
      </section>
    </div>
  )
}
