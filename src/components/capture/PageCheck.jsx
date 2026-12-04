import { useState } from 'react'
import { useTranslation } from '../../hooks/useTranslation.js'
import { EVALUATED_BY, PAGE_CHECK, PAGE_CHECK_ACTIONS } from '../../domain/captureAssist/captureAssist.js'
import { Alert } from '../common/Alert.jsx'
import { Icon } from '../common/Icon.jsx'

const ACTION_ICON = { keepUnchecked: 'alertCircle', retry: 'refresh', recheckPolicy: 'refresh', recapture: 'camera', edit: 'crop', keep: 'checkCircle', confirmDocument: 'checkCircle' }
const PRIMARY = {
  [PAGE_CHECK.blocked]: 'recheckPolicy',
  [PAGE_CHECK.validationFailed]: 'retry',
  [PAGE_CHECK.nonDocument]: 'recapture',
  [PAGE_CHECK.uncertain]: 'confirmDocument',
  [PAGE_CHECK.qualityFailed]: 'keep',
  [PAGE_CHECK.lowQuality]: 'recapture',
  [PAGE_CHECK.difficultToRead]: 'keep',
}
const TONE = {
  [PAGE_CHECK.blocked]: 'error',
  [PAGE_CHECK.validationFailed]: 'warning',
  [PAGE_CHECK.nonDocument]: 'error',
  [PAGE_CHECK.uncertain]: 'warning',
  [PAGE_CHECK.qualityFailed]: 'warning',
  [PAGE_CHECK.lowQuality]: 'warning',
  [PAGE_CHECK.difficultToRead]: 'info',
}

// The result of checking one corrected page (Batch 1): the progress while the institutional server checks it, then one of the outcomes of
// analyzePage() with ONLY the actions the approved workflow allows for it (PAGE_CHECK_ACTIONS). A confirmed non-document cannot be kept;
// an uncertain result or a failure is never shown as a rejection; a hard-to-read document continues to manual processing.
// `check` = { running: boolean, stage: 'validating' | 'assessing', result: analyzePage() result | null, previewUrl }. Presentational.
export function PageCheck({ number, check, onAction, onCancel }) {
  const { t, formatNumber } = useTranslation()
  const { running, stage, result } = check
  const simulated = [result?.validation?.evaluatedBy, result?.quality?.evaluatedBy].includes(EVALUATED_BY.simulation)

  return (
    <div className="page-check" data-check={running ? stage : result?.kind}>
      <figure className="page-check__preview">{check.previewUrl && <img src={check.previewUrl} alt={t('capture.check.title', { number: formatNumber(number) })} />}</figure>
      <div className="page-check__body">
        {running ? (
          <>
            <p className="page-check__progress" role="status">
              <span className="spinner" aria-hidden="true" />
              {t(stage === 'assessing' ? 'capture.check.assessing' : 'capture.check.validating')}
            </p>
            <p className="page-check__note">
              <Icon name="lock" size={16} />
              {t('capture.check.sentNote')}
            </p>
            <button type="button" className="button button--secondary" onClick={onCancel}>
              {t('capture.check.cancel')}
            </button>
          </>
        ) : (
          result && <Outcome result={result} simulated={simulated} onAction={onAction} />
        )}
      </div>
    </div>
  )
}

function Outcome({ result, simulated, onAction }) {
  const { t } = useTranslation()
  const { kind } = result
  const actions = PAGE_CHECK_ACTIONS[kind] ?? []
  const textKey = `capture.check.${kind}`
  const detail = kind === PAGE_CHECK.validationFailed ? t(`capture.check.validationFailed.${['network', 'assistUnavailable', 'invalidResponse'].includes(result.code) ? result.code : 'unknown'}`) : null
  const qualityDetail = kind === PAGE_CHECK.qualityFailed && result.code ? t(`capture.check.validationFailed.${['network', 'assistUnavailable', 'invalidResponse'].includes(result.code) ? result.code : 'unknown'}`) : null
  const issues = result.quality?.issues ?? []
  // The approved fallback needs an explicit, informed confirmation: the first click only opens the warning.
  const [confirming, setConfirming] = useState(false)
  const label = (action) => t(action === 'keep' && kind === PAGE_CHECK.difficultToRead ? 'capture.check.continue' : action === 'keep' && kind === PAGE_CHECK.qualityFailed ? 'capture.check.continueUnassessed' : action === 'retry' && kind === PAGE_CHECK.uncertain ? 'capture.check.recheck' : `capture.check.${action}`)

  return (
    <>
      <Alert tone={TONE[kind] ?? 'info'} title={t(`${textKey}.title`)}>
        <p>{t(`${textKey}.text`)}</p>
        {(detail || qualityDetail) && <p className="page-check__detail">{detail ?? qualityDetail}</p>}
        {kind === PAGE_CHECK.blocked && result.policyStatus && <p className="page-check__detail">{t(`capture.policy.${['internetAvailable', 'serverUnavailable', 'deviceRevoked'].includes(result.policyStatus) ? result.policyStatus : 'unknown'}.title`)}</p>}
        {issues.length > 0 && (
          <ul className="page-check__issues">
            {issues.map((issue) => (
              <li key={issue}>{t(`capture.check.issues.${issue}`)}</li>
            ))}
          </ul>
        )}
        {simulated && <p className="page-check__simulated">{t('capture.check.simulated')}</p>}
      </Alert>
      {confirming && (
        <Alert tone="warning" title={t('capture.check.unchecked.title')}>
          <p>{t('capture.check.unchecked.text')}</p>
          <div className="page-check__actions">
            <button type="button" className="button button--primary" data-action="confirmUnchecked" onClick={() => onAction('keepUnchecked')}>
              <Icon name="alertCircle" size={18} />
              {t('capture.check.unchecked.confirm')}
            </button>
            <button type="button" className="button button--secondary" data-action="cancelUnchecked" onClick={() => setConfirming(false)}>
              {t('capture.check.unchecked.back')}
            </button>
          </div>
        </Alert>
      )}
      <div className="page-check__actions">
        {actions.map((action) => (
          <button key={action} type="button" className={`button ${PRIMARY[kind] === action ? 'button--primary' : 'button--secondary'}`} data-action={action} onClick={() => (action === 'keepUnchecked' ? setConfirming(true) : onAction(action))}>
            <Icon name={ACTION_ICON[action] ?? 'info'} size={18} />
            {label(action)}
          </button>
        ))}
      </div>
      {kind === PAGE_CHECK.difficultToRead && <p className="page-check__note">{t('capture.check.manualNote')}</p>}
    </>
  )
}
