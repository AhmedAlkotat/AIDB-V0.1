import { useState } from 'react'
import { useTranslation } from '../../hooks/useTranslation.js'
import { Alert } from '../common/Alert.jsx'
import { ConfirmDialog } from './ConfirmDialog.jsx'

const REASONS = ['permissionsChanged', 'accountUnavailable', 'accessLost', 'revisionConflict', 'lockHeld', 'lockLost', 'network', 'identityMismatch']

// DECISION 51, read-only recovery. After a re-authentication the preserved edits could not be revalidated (a newer revision on the
// server, the edit lock taken by somebody else, ...) and the user chose to look at them. They are shown READ-ONLY: nothing can be
// edited, saved, reprocessed or approved, and nothing is ever sent to the server on their behalf, so newer server content is never
// overwritten. The user can check again (it resumes when the check succeeds) or give the edits up and load the server's version.
//
//   access     { status, reason } from the review session (view.access); renders only when status is 'blocked'
//   onRecheck  an async function: asks the session to revalidate again with the signed-in user
//   onDiscard  () => void              loads the server's version (the unsaved edits are dropped; asked first)
export function AccessRecoveryBanner({ access, onRecheck, onDiscard }) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  if (!access || access.status !== 'blocked' || access.reason === 'discarded') return null

  async function recheck() {
    setBusy(true)
    try {
      await onRecheck()
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Alert tone="warning" title={t('review.access.title')}>
        <div data-access="blocked" data-access-reason={access.reason}>
          <p>{t(`auth.reauth.blocked.reasons.${REASONS.includes(access.reason) ? access.reason : 'unknown'}`)}</p>
          <p>{t('review.access.text')}</p>
          <p>
            <button type="button" className="button button--primary button--sm" disabled={busy} onClick={recheck}>
              {t('auth.reauth.blocked.retry')}
            </button>{' '}
            <button type="button" className="button button--secondary button--sm" disabled={busy} onClick={() => setConfirming(true)}>
              {t('review.access.discard')}
            </button>
          </p>
        </div>
      </Alert>
      <ConfirmDialog
        open={confirming}
        title={t('review.access.discardTitle')}
        confirmLabel={t('review.access.discardConfirm')}
        cancelLabel={t('auth.reauth.discard.cancel')}
        tone="danger"
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false)
          onDiscard()
        }}
      >
        <p>{t('review.access.discardText')}</p>
      </ConfirmDialog>
    </>
  )
}
