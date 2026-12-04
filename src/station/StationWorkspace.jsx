import { lazy, Suspense, useState } from 'react'
import { PolicyNotice } from '../components/capture/PolicyNotice.jsx'
import { Alert } from '../components/common/Alert.jsx'
import { ConfirmActionDialog } from '../components/common/ConfirmActionDialog.jsx'
import { Icon } from '../components/common/Icon.jsx'
import { systemErrorMessage } from '../components/common/systemErrorMessage.js'
import { PageSelectionPanel } from '../components/upload/PageSelectionPanel.jsx'
import { PdfViewer } from '../components/upload/PdfViewer.jsx'
import { policyAllows } from '../domain/captureAssist/captureAssist.js'
import { useCapturePolicy } from '../hooks/useCapturePolicy.js'
import { useFileSizeFormatter } from '../hooks/useFileSizeFormatter.js'
import { PDF_PAGE_COUNT_STATUS, usePdfPageCount } from '../hooks/usePdfPageCount.js'
import { useTranslation } from '../hooks/useTranslation.js'
import { createProcessingRequest } from '../services/documentProcessingService.js'
import { SUBMISSION_OUTCOME } from '../state/station/stationDocument.js'
import { getAllPages, PAGE_SELECTION_MODE, parsePageSelection } from '../utils/pageSelection.js'
import { checkFileSize, checkSelectedPageCount, mbToBytes } from '../utils/uploadLimits.js'

// The camera, image processing and PDF generation (Decision 52) are loaded only when the employee opens the camera. They are the
// SAME components the earlier upload-page action used; nothing is duplicated.
const CameraCaptureDialog = lazy(() => import('../components/capture/CameraCaptureDialog.jsx'))

// What the signed-in employee works with: capture a document (camera, corners, correction, pages, local PDF), preview it, choose
// the pages to process with the SAME rules as the upload page, and submit it EXPLICITLY. Nothing leaves the phone before
// "Submit for processing". `document` = { file, pageCount, submissionId } (memory only); `submission` describes the attempt.
// Batch 1: `policy` is the capture policy monitor (src/capture/policyMonitor.js) and `service` the station service whose page checks the dialog
// uses. Without a verified `permitted` policy nothing can be captured or submitted (an absent monitor is "not verified"); the document and
// the captured pages are kept whatever the policy says.
export function StationWorkspace({ config, configStatus, onReloadConfig, document, submission, policy = null, service = null, isMock, onCaptured, onSubmit, onDiscard, onCaptureAnother, onSelectionChange }) {
  const { t, formatNumber, formatDateTime } = useTranslation()
  const [cameraOpen, setCameraOpen] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const policyState = useCapturePolicy(policy)
  const policyOk = policyAllows(policyState.status)
  const maxFileSizeBytes = config ? mbToBytes(config.maxFileSizeMb) : null

  if (submission.status === 'done' && !document) {
    const { answer } = submission
    return (
      <section className="card station-result" aria-labelledby="station-result-title">
        <span className="station-result__icon" aria-hidden="true">
          <Icon name="checkCircle" size={34} />
        </span>
        <h2 id="station-result-title" className="station-result__title">
          {t('station.result.title')}
        </h2>
        {answer.acknowledgedBy === 'mock' && <Alert tone="warning">{t('station.result.ackMock')}</Alert>}
        <p>{t('station.result.text')}</p>
        {answer.duplicate && <p className="station-result__detail">{t('station.result.duplicate')}</p>}
        {answer.queuePosition && <p className="station-result__detail">{t('station.result.position', { position: formatNumber(answer.queuePosition) })}</p>}
        {answer.receivedAt && <p className="station-result__detail">{t('station.result.receivedAt', { time: formatDateTime(answer.receivedAt) })}</p>}
        <p className="station-result__detail">{t('station.result.cleared')}</p>
        <button type="button" className="button button--primary station-capture-button" onClick={onCaptureAnother}>
          <Icon name="camera" size={22} />
          {t('station.result.another')}
        </button>
      </section>
    )
  }

  return (
    <>
      {configStatus === 'error' && (
        <Alert tone="error" title={t('station.config.errorTitle')}>
          <p>{t('station.config.errorText')}</p>
          <button type="button" className="button button--secondary button--sm" onClick={onReloadConfig}>
            <Icon name="refresh" size={16} />
            {t('common.retry')}
          </button>
        </Alert>
      )}
      {config && !config.uploadsAvailable && (
        <Alert tone="error" title={t('workflow.errors.storageFullTitle')}>
          {t('workflow.errors.storageFull')}
        </Alert>
      )}

      {document ? (
        <DocumentReview
          key={document.id}
          document={document}
          config={config}
          policy={policy}
          policyState={policyState}
          submission={submission}
          isMock={isMock}
          onSubmit={onSubmit}
          onDiscard={() => setConfirmDiscard(true)}
          onSelectionChange={onSelectionChange}
        />
      ) : (
        <section className="card station-start" aria-labelledby="station-start-title">
          <h2 id="station-start-title" className="station-start__title">
            {t('station.capture.title')}
          </h2>
          <p className="station-start__text">{t('station.capture.text')}</p>
          <PolicyGate policy={policy} state={policyState} />
          <button
            type="button"
            className="button button--primary station-capture-button"
            disabled={!config || !config.uploadsAvailable || !policyOk}
            onClick={async () => {
              // The policy is verified again before the camera is activated.
              if (policy && (await policy.ensure()).ok) setCameraOpen(true)
            }}
          >
            <Icon name="camera" size={26} />
            {t('station.capture.button')}
          </button>
          {configStatus === 'loading' && (
            <p className="station-start__limits" role="status">
              <span className="spinner" aria-hidden="true" />
              {t('station.config.loading')}
            </p>
          )}
          {config && <p className="station-start__limits">{t('station.capture.limits', { size: formatNumber(config.maxFileSizeMb), pages: formatNumber(config.maxSelectedPages) })}</p>}
          <p className="station-card__note">
            <Icon name="lock" size={16} />
            {t('station.capture.privacy')}
          </p>
        </section>
      )}

      {cameraOpen && (
        <Suspense
          fallback={
            <p className="station-start__limits" role="status">
              <span className="spinner" aria-hidden="true" />
              {t('common.loading')}
            </p>
          }
        >
          <CameraCaptureDialog
            maxFileSizeBytes={maxFileSizeBytes}
            assist={policy && service ? { policy, service } : null}
            onClose={() => setCameraOpen(false)}
            onComplete={(file, { pageCount, assessment }) => {
              setCameraOpen(false)
              onCaptured(file, pageCount, assessment ?? null)
            }}
          />
        </Suspense>
      )}

      {confirmDiscard && (
        <ConfirmActionDialog
          title={t('station.document.discardTitle')}
          confirmLabel={t('station.document.discardConfirm')}
          onConfirm={async () => ({ ok: true })}
          onCancel={() => setConfirmDiscard(false)}
          onDone={() => {
            setConfirmDiscard(false)
            onDiscard()
          }}
        >
          <p>{t('station.document.discardText')}</p>
        </ConfirmActionDialog>
      )}
    </>
  )
}

// Why capture or submission is not allowed right now (nothing while the policy is `permitted`; "checking" before the first answer).
function PolicyGate({ policy, state }) {
  const { t } = useTranslation()
  if (policyAllows(state.status)) return null
  if (state.checkedAt === null && state.checking) {
    return (
      <p className="station-start__limits" role="status">
        <span className="spinner" aria-hidden="true" />
        {t('capture.policy.checking')}
      </p>
    )
  }
  return <PolicyNotice policy={state} simulated={state.evaluatedBy === 'simulation'} onRecheck={() => policy?.check()} />
}

function DocumentReview({ document, config, policy, policyState, submission, isMock, onSubmit, onDiscard, onSelectionChange }) {
  const { t, formatNumber } = useTranslation()
  const formatFileSize = useFileSizeFormatter()
  const pdf = usePdfPageCount(document.file)
  const [mode, setMode] = useState(PAGE_SELECTION_MODE.all)
  const [rangeInput, setRangeInput] = useState('')

  const totalPages = pdf.status === PDF_PAGE_COUNT_STATUS.ready ? pdf.pageCount : null
  const selection = totalPages && mode === PAGE_SELECTION_MODE.selected ? parsePageSelection(rangeInput, totalPages) : null
  let selectedPages = null
  if (totalPages && mode === PAGE_SELECTION_MODE.all) selectedPages = getAllPages(totalPages)
  else if (selection?.ok) selectedPages = selection.pages

  // The Admin's limits with their ORIGINAL meaning (decisions 36 and 48): the file size, and the number of pages SELECTED for
  // processing (not the number of pages captured). The server checks both again.
  const fileLimit = config ? checkFileSize(document.file.size, config) : null
  const pageLimit = config && selectedPages ? checkSelectedPageCount(selectedPages.length, config) : null
  const sending = submission.status === 'sending'
  // No answer arrived: the server may already have the document, so the SAME document is retried with the SAME key.
  const locked = sending || (submission.status === 'failed' && submission.outcome === SUBMISSION_OUTCOME.unknown)
  const policyOk = policyAllows(policyState.status)
  const canSubmit = Boolean(config?.uploadsAvailable) && Boolean(selectedPages) && !fileLimit && !pageLimit && !sending && policyOk

  const changeSelection = (apply) => (value) => {
    apply(value)
    onSelectionChange()
  }

  function submit() {
    if (!canSubmit) return
    const request = createProcessingRequest({ file: document.file, documentKind: 'pdf', totalPages, mode, pages: selectedPages })
    onSubmit(request)
  }

  let submitLabel = 'station.submit.submit'
  if (sending) submitLabel = 'station.submit.submitting'
  else if (submission.status === 'failed') submitLabel = 'station.submit.retry'

  let blockedHint = null
  if (fileLimit) blockedHint = t('upload.actions.blocked.fileTooLarge', { max: formatFileSize(mbToBytes(config.maxFileSizeMb)) })
  else if (pageLimit) blockedHint = t('upload.pages.limitExceeded', { selected: formatNumber(pageLimit.selected), max: formatNumber(pageLimit.max) })
  else if (!config) blockedHint = t('station.config.loading')
  else if (!policyOk) blockedHint = t('capture.policy.submitBlocked')

  return (
    <div className="station-document">
      <section className="card station-document__preview" aria-labelledby="station-preview-title">
        <h2 id="station-preview-title" className="station-section-title">
          {t('station.document.previewTitle')}
        </h2>
        <PdfViewer file={document.file} title={t('upload.preview.pdfTitle', { name: document.file.name })} />
      </section>

      <section className="card station-document__panel" aria-labelledby="station-document-title">
        <h2 id="station-document-title" className="station-section-title">
          {t('station.document.title')}
        </h2>
        <dl className="station-facts">
          <div>
            <dt>{t('station.document.name')}</dt>
            <dd dir="ltr">{document.file.name}</dd>
          </div>
          <div>
            <dt>{t('station.document.pages')}</dt>
            <dd>{formatNumber(document.pageCount)}</dd>
          </div>
          <div>
            <dt>{t('station.document.size')}</dt>
            <dd>{formatFileSize(document.file.size)}</dd>
          </div>
        </dl>

        {document.assessment?.uncheckedPageCount > 0 && (
          <Alert tone="warning" title={t('capture.check.uncheckedNoteTitle')}>
            <p>{t('capture.check.uncheckedNote', { count: formatNumber(document.assessment.uncheckedPageCount) })}</p>
          </Alert>
        )}
        {document.assessment?.manualProcessingAdvised && (document.assessment.pages?.some((entry) => entry.quality === 'difficultToRead') || !(document.assessment.uncheckedPageCount > 0)) && (
          <Alert tone="info">
            <p>{t('capture.check.manualNote')}</p>
          </Alert>
        )}
        {!policyOk && <PolicyGate policy={policy} state={policyState} />}

        <fieldset className="station-fieldset" disabled={locked}>
          <legend className="visually-hidden">{t('station.document.selection')}</legend>
          <PageSelectionPanel
            pdf={pdf}
            mode={mode}
            onModeChange={changeSelection(setMode)}
            rangeInput={rangeInput}
            onRangeInputChange={changeSelection(setRangeInput)}
            selection={selection}
            selectedPages={selectedPages}
            maxSelectedPages={config?.maxSelectedPages ?? null}
          />
        </fieldset>

        {submission.status === 'failed' && (
          <Alert tone="error" title={t(submission.outcome === SUBMISSION_OUTCOME.unknown ? 'station.submit.unknownTitle' : 'station.submit.failedTitle')}>
            <p>{submission.outcome === SUBMISSION_OUTCOME.unknown ? t('station.submit.unknownText') : systemErrorMessage(t, submission.code, { max: config ? formatFileSize(mbToBytes(config.maxFileSizeMb)) : '' })}</p>
          </Alert>
        )}

        {sending && (
          <div className="capture-progress station-progress" role="status">
            <span>{t('station.submit.sending')}</span>
            <progress aria-label={t('station.submit.sending')} />
          </div>
        )}

        <div className="station-document__actions">
          <button type="button" className="button button--primary station-submit" disabled={!canSubmit} aria-describedby={blockedHint ? 'station-submit-hint' : undefined} onClick={submit}>
            {sending ? <span className="spinner" aria-hidden="true" /> : <Icon name="upload" size={20} />}
            {t(submitLabel)}
          </button>
          {blockedHint && (
            <p id="station-submit-hint" className="upload-actions__hint">
              {blockedHint}
            </p>
          )}
          <button type="button" className="button button--secondary" disabled={sending} onClick={onDiscard}>
            <Icon name="trash" size={18} />
            {t('station.document.discard')}
          </button>
        </div>
        <p className="station-card__note">
          <Icon name="info" size={16} />
          {t(isMock ? 'station.submit.noteMock' : 'station.submit.note')}
        </p>
      </section>
    </div>
  )
}
