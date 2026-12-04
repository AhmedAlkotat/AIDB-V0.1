import { useId, useState } from 'react'
import { Alert } from '../components/common/Alert.jsx'
import { ConfirmActionDialog } from '../components/common/ConfirmActionDialog.jsx'
import { FormDialog } from '../components/common/FormDialog.jsx'
import { FormField } from '../components/common/FormField.jsx'
import { Icon } from '../components/common/Icon.jsx'
import { PageIntro } from '../components/common/PageIntro.jsx'
import { ResourceState } from '../components/common/ResourceState.jsx'
import { SimulationNotice } from '../components/common/SimulationNotice.jsx'
import { systemErrorMessage } from '../components/common/systemErrorMessage.js'
import { DEVICE_LABEL_MAX_LENGTH, DEVICE_STATUS, deviceActions, deviceDisplayStatus, formatEnrollmentCode, validateDeviceLabel } from '../domain/captureDevice/captureDevice.js'
import { EMPLOYEE_STATUS } from '../domain/employee/employee.js'
import { useResource } from '../hooks/useResource.js'
import { useTranslation } from '../hooks/useTranslation.js'
import { ROUTES } from '../routes/paths.js'
import { captureDeviceService } from '../services/captureDeviceService.js'
import { employeeService } from '../services/employeeService.js'

const STATUS_BADGE = Object.freeze({
  [DEVICE_STATUS.active]: 'badge--success',
  [DEVICE_STATUS.pending]: 'badge--info',
  [DEVICE_STATUS.enrollmentExpired]: 'badge--warning',
  [DEVICE_STATUS.revoked]: 'badge--danger',
})

// Institutional capture devices (Admin only, Decision 53 as amended). A device is authorized for the INSTITUTION: the Admin registers
// it (optionally noting the employee who usually uses it - metadata only, never a restriction) and reads out or types on the phone the
// temporary, single-use enrollment code shown ONCE. Any active employee then signs in on the device with their own account. The Admin
// can revoke a device (lost, compromised) or replace it (a new code; the old device stops working at once). No reusable credential is
// ever shown here. The SERVER enforces every rule; this page only shapes the interface.
//
// `service` and `employees` can be replaced (tests).
export default function CaptureDevicesPage({ service = captureDeviceService, employees = employeeService }) {
  const { t, formatDateTime } = useTranslation()
  const devices = useResource(() => service.listDevices())
  const staff = useResource(() => employees.listEmployees())
  // { kind: 'create' } | { kind: 'revoke' | 'replace', device } | { kind: 'code', device, enrollment }
  const [dialog, setDialog] = useState(null)
  const [notice, setNotice] = useState(null)
  const close = () => setDialog(null)
  const stationUrl = typeof window === 'undefined' ? ROUTES.captureStation : `${window.location.origin}${ROUTES.captureStation}`

  const items = devices.data ?? []
  // The optional assignment (metadata only): the employee's name, or "not assigned".
  const nameOf = (device) => (device.assignedEmployeeId ? (device.assignedEmployeeName ?? staff.data?.find((employee) => employee.id === device.assignedEmployeeId)?.displayName ?? device.assignedEmployeeId) : t('devices.table.unassigned'))
  const assignable = (staff.data ?? []).filter((employee) => employee.status === EMPLOYEE_STATUS.active)

  function issued({ device, enrollment, revokedDevice = null }, key) {
    devices.set([device, ...items.map((entry) => (revokedDevice && entry.id === revokedDevice.id ? revokedDevice : entry))])
    setNotice({ key, label: device.label })
    setDialog({ kind: 'code', device, enrollment })
  }

  return (
    <div className="page">
      <PageIntro id="devices-title" icon="smartphone" title={t('nav.adminDevices')} description={t('devices.description')}>
        <button type="button" className="button button--primary" disabled={devices.status !== 'ready'} onClick={() => setDialog({ kind: 'create' })}>
          <Icon name="plus" size={18} />
          {t('devices.add')}
        </button>
      </PageIntro>

      {service.isMock && <SimulationNotice textKey="devices.simulation" />}

      <Alert tone="info" title={t('devices.station.title')}>
        <p>
          {t('devices.station.address')}{' '}
          <code dir="ltr" className="devices-address">
            {stationUrl}
          </code>
        </p>
        <p>{t('devices.station.https')}</p>
      </Alert>

      {notice && (
        <Alert tone="success" onDismiss={() => setNotice(null)}>
          {t(`devices.notice.${notice.key}`, { label: notice.label })}
        </Alert>
      )}

      <ResourceState resource={devices}>
        <section className="card employee-panel" aria-label={t('devices.table.caption')}>
          {items.length === 0 ? (
            <div className="queue-empty">
              <p className="employee-empty__title">{t('devices.empty.title')}</p>
              <p>{t('devices.empty.text')}</p>
            </div>
          ) : (
            <div className="employee-table-wrap">
              <table className="employee-table devices-table">
                <caption className="visually-hidden">{t('devices.table.caption')}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t('devices.table.label')}</th>
                    <th scope="col">{t('devices.table.employee')}</th>
                    <th scope="col">{t('devices.table.status')}</th>
                    <th scope="col">{t('devices.table.enrolled')}</th>
                    <th scope="col">{t('devices.table.lastUsed')}</th>
                    <th scope="col">{t('devices.table.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((device) => {
                    const status = deviceDisplayStatus(device)
                    const actions = deviceActions(device)
                    return (
                      <tr key={device.id} data-status={status}>
                        <th scope="row" className="employee-table__name" dir="auto">
                          {device.label}
                        </th>
                        <td dir="auto">{nameOf(device)}</td>
                        <td>
                          <span className={`badge ${STATUS_BADGE[status] ?? 'badge--neutral'}`}>{t(`devices.status.${status}`)}</span>
                          {status === DEVICE_STATUS.pending && device.enrollmentExpiresAt && (
                            <small className="devices-table__hint">{t('devices.table.codeExpires', { time: formatDateTime(device.enrollmentExpiresAt) })}</small>
                          )}
                        </td>
                        <td>{device.enrolledAt ? formatDateTime(device.enrolledAt) : t('devices.table.never')}</td>
                        <td>{device.lastUsedAt ? formatDateTime(device.lastUsedAt) : t('devices.table.never')}</td>
                        <td>
                          <div className="employee-table__actions">
                            {actions.replace && (
                              <button type="button" className="button button--secondary button--sm" aria-label={`${t('devices.actions.replace')}: ${device.label}`} onClick={() => setDialog({ kind: 'replace', device })}>
                                <Icon name="refresh" size={16} />
                                {t('devices.actions.replace')}
                              </button>
                            )}
                            {actions.revoke && (
                              <button type="button" className="button button--secondary button--sm button--outline-danger" aria-label={`${t('devices.actions.revoke')}: ${device.label}`} onClick={() => setDialog({ kind: 'revoke', device })}>
                                <Icon name="lock" size={16} />
                                {t('devices.actions.revoke')}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </ResourceState>

      {dialog?.kind === 'create' && (
        <CreateDeviceDialog
          employees={assignable}
          onCancel={close}
          onCreate={async (values) => {
            try {
              issued(await service.createEnrollment(values), 'created')
              return null
            } catch (error) {
              return error
            }
          }}
        />
      )}

      {dialog?.kind === 'revoke' && (
        <ConfirmActionDialog
          key={dialog.device.id}
          title={t('devices.revoke.title', { label: dialog.device.label })}
          confirmLabel={t('devices.revoke.confirm')}
          acknowledgement={t('devices.revoke.acknowledgement')}
          onConfirm={async () => {
            try {
              const revoked = await service.revokeDevice(dialog.device.id)
              devices.set(items.map((entry) => (entry.id === revoked.id ? revoked : entry)))
              return { ok: true }
            } catch (error) {
              return { ok: false, message: systemErrorMessage(t, error?.code) }
            }
          }}
          onCancel={close}
          onDone={() => {
            setNotice({ key: 'revoked', label: dialog.device.label })
            close()
          }}
        >
          <p>{t('devices.revoke.text')}</p>
        </ConfirmActionDialog>
      )}

      {dialog?.kind === 'replace' && (
        <ConfirmActionDialog
          key={dialog.device.id}
          title={t('devices.replace.title', { label: dialog.device.label })}
          confirmLabel={t('devices.replace.confirm')}
          onConfirm={async () => {
            try {
              const answer = await service.replaceDevice(dialog.device.id, {})
              return { ok: true, answer }
            } catch (error) {
              return { ok: false, message: systemErrorMessage(t, error?.code) }
            }
          }}
          onCancel={close}
          onDone={({ answer }) => issued(answer, 'replaced')}
        >
          <p>{t('devices.replace.text')}</p>
        </ConfirmActionDialog>
      )}

      {dialog?.kind === 'code' && (
        <FormDialog title={t('devices.code.title', { label: dialog.device.label })} submitLabel={t('devices.code.done')} hideCancel onSubmit={close} onCancel={close}>
          <p>{t('devices.code.text')}</p>
          <p className="devices-code" dir="ltr" aria-label={t('devices.code.label')}>
            {formatEnrollmentCode(dialog.enrollment.code)}
          </p>
          <p>{t('devices.code.expires', { time: formatDateTime(dialog.enrollment.expiresAt) })}</p>
          <p>
            {t('devices.station.address')}{' '}
            <code dir="ltr" className="devices-address">
              {stationUrl}
            </code>
          </p>
          <Alert tone="warning">{t('devices.code.once')}</Alert>
        </FormDialog>
      )}
    </div>
  )
}

function CreateDeviceDialog({ employees, onCreate, onCancel }) {
  const { t } = useTranslation()
  const selectId = useId()
  const [assignedEmployeeId, setAssignedEmployeeId] = useState('')
  const [label, setLabel] = useState('')
  const [errors, setErrors] = useState({})
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState(null)

  async function submit() {
    const next = {}
    const checked = validateDeviceLabel(label)
    if (!checked.ok) next.label = checked.error
    setErrors(next)
    if (Object.keys(next).length > 0) return
    setBusy(true)
    setFailure(null)
    const error = await onCreate({ label: checked.value, assignedEmployeeId: assignedEmployeeId || null })
    setBusy(false)
    if (!error) return
    if (error.fields && Object.keys(error.fields).length > 0) setErrors(error.fields)
    else setFailure(systemErrorMessage(t, error.code))
  }

  return (
    <FormDialog title={t('devices.create.title')} submitLabel={t('devices.create.submit')} cancelLabel={t('common.cancel')} busy={busy} error={failure} onSubmit={submit} onCancel={onCancel}>
      <p>{t('devices.create.text')}</p>
      <div className="form-field">
        <label className="form-field__label" htmlFor={selectId}>
          {t('devices.create.employee')}
        </label>
        <select
          id={selectId}
          className="form-field__input"
          value={assignedEmployeeId}
          disabled={busy}
          aria-invalid={errors.assignedEmployeeId ? true : undefined}
          aria-describedby={errors.assignedEmployeeId ? `${selectId}-error` : undefined}
          onChange={(event) => setAssignedEmployeeId(event.target.value)}
        >
          <option value="">{t('devices.create.employeePlaceholder')}</option>
          {employees.map((employee) => (
            <option key={employee.id} value={employee.id}>
              {employee.displayName} ({employee.identifier})
            </option>
          ))}
        </select>
        {errors.assignedEmployeeId && (
          <p id={`${selectId}-error`} className="form-field__error">
            {t(`devices.errors.assignedEmployeeId.${errors.assignedEmployeeId}`)}
          </p>
        )}
      </div>
      <FormField
        label={t('devices.create.label')}
        hint={t('devices.create.labelHint', { max: DEVICE_LABEL_MAX_LENGTH })}
        error={errors.label ? t(`devices.errors.label.${errors.label}`, { max: DEVICE_LABEL_MAX_LENGTH }) : null}
        value={label}
        maxLength={DEVICE_LABEL_MAX_LENGTH + 10}
        disabled={busy}
        onChange={(event) => setLabel(event.target.value)}
      />
    </FormDialog>
  )
}
