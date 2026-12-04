import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Alert } from '../components/common/Alert.jsx'
import { ConfirmActionDialog } from '../components/common/ConfirmActionDialog.jsx'
import { Icon } from '../components/common/Icon.jsx'
import { SimulationNotice } from '../components/common/SimulationNotice.jsx'
import { systemErrorMessage } from '../components/common/systemErrorMessage.js'
import { createCapturePolicyMonitor, POLICY_CHECK_INTERVAL_MS } from './policyMonitor.js'
import { createSubmissionId } from '../domain/captureDevice/captureDevice.js'
import { POLICY_CODES } from '../services/captureErrors.js'
import { useTranslation } from '../hooks/useTranslation.js'
import { createCaptureStationService } from '../services/captureStationService.js'
import { DOCUMENT_EVENT, keepDocumentAfter, outcomeOfFailure } from '../state/station/stationDocument.js'
import { createStationStore, STATION_PHASE } from '../state/station/stationStore.js'
import { StationEnrollment } from './StationEnrollment.jsx'
import { StationHeader } from './StationHeader.jsx'
import { StationSignIn } from './StationSignIn.jsx'
import { StationWorkspace } from './StationWorkspace.jsx'

// How often the station re-checks the device and the local server while it is visible (connection indicator, revocation).
export const STATION_CHECK_INTERVAL_MS = 30_000

const IDLE_SUBMISSION = Object.freeze({ status: 'idle', code: null, outcome: null, answer: null })

// Decision 53 — the institutional capture station: a dedicated, mobile-first Arabic RTL interface for an institution-owned
// phone. Device enrollment -> employee sign-in (restricted capture session) -> capture (the Decision 52 components) -> local PDF
// -> preview and page selection -> explicit submission -> acknowledgement -> ready for the next document.
//
// The captured document lives ONLY in this component's memory (never in storage, never logged) and follows the rules of
// state/station/stationDocument.js. `service` can be replaced (tests); the default is the build's capture-station service.
export function StationApp({ service: injected = null }) {
  const { t } = useTranslation()
  // { id, file, pageCount, holderId, submissionId } — the generated PDF and the idempotency key of its submission.
  const [document, setDocument] = useState(null) // { id, file, pageCount, holderId, submissionId, assessment }
  const [submission, setSubmission] = useState(IDLE_SUBMISSION)
  const [confirmLogout, setConfirmLogout] = useState(false)
  const [{ service, store, policy }] = useState(() => {
    const station = injected ?? createCaptureStationService()
    const clear = () => {
      setDocument(null)
      setSubmission(IDLE_SUBMISSION)
    }
    // A revoked (or no longer enrolled) device is a secure termination: the document is cleared at once.
    const stationStore = createStationStore(station, { onDeviceEnded: clear })
    // Batch 1: the capture policy (may this device capture now?). The institutional server decides; an unknown answer is never permission.
    // A failure that is not about the policy (an ended session, a revoked device) is handled by the station store as ever.
    return { service: station, store: stationStore, policy: createCapturePolicyMonitor(station, { onFailure: (code) => stationStore.handleFailure(code) }) }
  })
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState)
  const sending = submission.status === 'sending'
  const sendingRef = useRef(false)
  useEffect(() => {
    sendingRef.current = sending
  })

  useEffect(() => {
    store.initialize()
  }, [store])

  // A light periodic check while the page is visible (device status only).
  useEffect(() => {
    if (state.phase !== STATION_PHASE.ready && state.phase !== STATION_PHASE.signedOut) return undefined
    const timer = setInterval(() => {
      if (globalThis.document?.visibilityState !== 'hidden' && !sending) store.checkConnection()
    }, STATION_CHECK_INTERVAL_MS)
    return () => clearInterval(timer)
  }, [store, state.phase, sending])

  // Batch 1: the policy is asked as soon as an employee is signed in and then regularly, so a change (Internet became available, the
  // server went away) is noticed during a capture session. It is forgotten when the station leaves the ready state.
  useEffect(() => {
    if (state.phase !== STATION_PHASE.ready) {
      policy.reset()
      return undefined
    }
    policy.check()
    const timer = setInterval(() => {
      if (globalThis.document?.visibilityState !== 'hidden' && !sendingRef.current) policy.check()
    }, POLICY_CHECK_INTERVAL_MS)
    return () => clearInterval(timer)
  }, [policy, state.phase])

  // Leaving or reloading the page loses the document held in memory: the browser asks first.
  useEffect(() => {
    if (!document && !sending) return undefined
    const warn = (event) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [document, sending])

  function clearDocument() {
    setDocument(null)
    setSubmission(IDLE_SUBMISSION)
    store.releaseHold()
  }

  async function handleLogin(credentials) {
    const user = await store.login(credentials)
    // Only the SAME employee continues with a held document; anybody else starts empty.
    if (user && document && !keepDocumentAfter(DOCUMENT_EVENT.signedIn, { holderId: document.holderId, userId: user.id })) clearDocument()
    else if (user) store.releaseHold()
    return user
  }

  async function logout() {
    clearDocument()
    setConfirmLogout(false)
    await store.logout()
  }

  function handleCaptured(file, pageCount, assessment = null) {
    setSubmission(IDLE_SUBMISSION)
    setDocument({ id: createSubmissionId(), file, pageCount, holderId: state.user?.id ?? null, submissionId: createSubmissionId(), assessment })
  }

  // A changed page selection is a different submission: it gets a new key (only possible after a DEFINITE refusal or before any
  // attempt; after an attempt without an answer the selection is locked and the same key is retried).
  function handleSelectionChange() {
    setDocument((current) => (current ? { ...current, submissionId: createSubmissionId() } : current))
    if (submission.status === 'failed') setSubmission(IDLE_SUBMISSION)
  }

  async function handleSubmit(request) {
    if (!document || sending) return
    // Batch 1: the policy is verified before the document leaves the phone. Anything but a fresh `permitted` keeps the document here.
    const gate = await policy.ensure()
    if (!gate.ok) {
      setSubmission({ status: 'failed', code: gate.status === 'internetAvailable' ? 'capturePolicyDenied' : gate.status === 'deviceRevoked' ? 'deviceRevoked' : 'capturePolicyUnknown', outcome: 'refused', answer: null })
      return
    }
    setSubmission({ ...IDLE_SUBMISSION, status: 'sending' })
    try {
      const answer = await service.submitDocument({ request, submissionId: document.submissionId, captureAssessment: document.assessment ?? null })
      // Acknowledged (by the server, or by the labelled simulation): the temporary document is cleared.
      setDocument(null)
      store.releaseHold()
      setSubmission({ ...IDLE_SUBMISSION, status: 'done', answer })
    } catch (error) {
      const code = error?.code ?? 'unknown'
      if (POLICY_CODES.includes(code)) policy.report(code) // the server refused for a policy reason: the document stays on the phone
      store.handleFailure(code) // device ended -> cleared by the store's callback; session ended -> kept for the same employee
      setSubmission({ status: 'failed', code, outcome: outcomeOfFailure(code), answer: null })
    }
  }

  const insecure = typeof window !== 'undefined' && window.isSecureContext === false

  let body
  switch (state.phase) {
    case STATION_PHASE.checking:
      body = (
        <p className="auth-loading station-loading" role="status">
          <span className="spinner" aria-hidden="true" />
          {t('station.checking')}
        </p>
      )
      break
    case STATION_PHASE.unreachable:
      body = (
        <section className="card auth-card station-card" aria-labelledby="station-unreachable-title">
          <div className="auth-card__body">
            <h1 id="station-unreachable-title" className="auth-card__title">
              {t('station.unreachable.title')}
            </h1>
            <Alert tone="error">{state.error === 'network' ? t('station.unreachable.text') : systemErrorMessage(t, state.error)}</Alert>
            <button type="button" className="button button--primary auth-form__submit" onClick={() => store.initialize()}>
              <Icon name="refresh" size={18} />
              {t('common.retry')}
            </button>
          </div>
        </section>
      )
      break
    case STATION_PHASE.notEnrolled:
    case STATION_PHASE.revoked:
      body = <StationEnrollment busy={state.busy} error={state.error} revoked={state.phase === STATION_PHASE.revoked} onEnroll={store.enroll} onClearError={store.clearError} />
      break
    case STATION_PHASE.signedOut:
      body = <StationSignIn device={state.device} busy={state.busy} error={state.error} reason={state.signInReason} holdsDocument={Boolean(document)} onLogin={handleLogin} onClearError={store.clearError} />
      break
    default:
      body = (
        <StationWorkspace
          config={state.config}
          configStatus={state.configStatus}
          onReloadConfig={store.loadConfig}
          document={document}
          submission={submission}
          policy={policy}
          service={service}
          isMock={service.isMock === true}
          onCaptured={handleCaptured}
          onSubmit={handleSubmit}
          onDiscard={clearDocument}
          onCaptureAnother={() => setSubmission(IDLE_SUBMISSION)}
          onSelectionChange={handleSelectionChange}
        />
      )
  }

  return (
    <div className="station">
      <a className="skip-link" href="#station-main">
        {t('a11y.skipToContent')}
      </a>
      <StationHeader state={state} logoutDisabled={sending} onLogout={() => (document ? setConfirmLogout(true) : logout())} />
      <main id="station-main" className="station-main" tabIndex={-1}>
        {service.isMock === true && <SimulationNotice textKey="station.simulation" />}
        {insecure && (
          <Alert tone="warning" title={t('station.insecure.title')}>
            {t('station.insecure.text')}
          </Alert>
        )}
        {body}
      </main>
      {confirmLogout && (
        <ConfirmActionDialog title={t('station.logoutConfirm.title')} confirmLabel={t('station.logoutConfirm.confirm')} onConfirm={async () => ({ ok: true })} onCancel={() => setConfirmLogout(false)} onDone={logout}>
          <p>{t('station.logoutConfirm.text')}</p>
        </ConfirmActionDialog>
      )}
    </div>
  )
}
