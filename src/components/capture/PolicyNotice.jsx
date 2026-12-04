import { useTranslation } from '../../hooks/useTranslation.js'
import { POLICY_STATUS } from '../../domain/captureAssist/captureAssist.js'
import { Alert } from '../common/Alert.jsx'
import { Icon } from '../common/Icon.jsx'

// Explains why capture is not allowed right now (Batch 1). Shown instead of the camera, on the station's start screen and next to the
// submit button. Nothing but a fresh `permitted` answer lets capture continue: `unknown` and `serverUnavailable` are NOT permission.
// The text is honest about the limits: the decision is the institutional server's (and the network's), not the browser's.
export function PolicyNotice({ policy, onRecheck, simulated = false }) {
  const { t } = useTranslation()
  if (policy.status === POLICY_STATUS.permitted) return null
  const key = [POLICY_STATUS.internetAvailable, POLICY_STATUS.serverUnavailable, POLICY_STATUS.deviceRevoked].includes(policy.status) ? policy.status : POLICY_STATUS.unknown
  return (
    <div className="policy-notice" data-policy-status={policy.status}>
      <Alert tone={policy.status === POLICY_STATUS.unknown ? 'warning' : 'error'} title={t(`capture.policy.${key}.title`)}>
        <p>{t(`capture.policy.${key}.text`)}</p>
        {simulated && <p className="policy-notice__simulated">{t('capture.policy.simulated')}</p>}
      </Alert>
      {policy.status !== POLICY_STATUS.deviceRevoked && (
        <button type="button" className="button button--secondary button--sm" disabled={policy.checking} onClick={onRecheck}>
          {policy.checking ? <span className="spinner" aria-hidden="true" /> : <Icon name="refresh" size={16} />}
          {t(policy.checking ? 'capture.policy.checking' : 'capture.policy.recheck')}
        </button>
      )}
    </div>
  )
}
