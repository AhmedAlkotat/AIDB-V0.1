// DEVELOPMENT-ONLY mock of the Admin's institutional device management (Decision 53, as amended; see
// services/captureDeviceService.js). It plays the SERVER's part against the simulated registry (mockCaptureRegistry.js): only the
// Admin may call it, every enrollment, revocation and replacement is written to the (simulated) audit log, and a code is returned
// ONCE, when it is created. Devices are authorized for the INSTITUTION: the optional assignment to an employee is metadata only.
// Mock authorization is NOT production security; nothing here is part of production bundles.

import { DEVICE_STATUS, validateDeviceLabel } from '../domain/captureDevice/captureDevice.js'
import { EMPLOYEE_STATUS } from '../domain/employee/employee.js'
import { USER_ROLES } from '../constants/roles.js'
import { SYSTEM_ERROR, SystemError } from '../services/systemErrors.js'
import { getMockCaptureRegistry } from './mockCaptureRegistry.js'
import { getMockContext } from './mockContext.js'

export function createMockCaptureDeviceService({ context = getMockContext(), registry = getMockCaptureRegistry() } = {}) {
  const accounts = context.accountStore
  const withName = (device) => ({ ...device, assignedEmployeeName: device.assignedEmployeeId ? (accounts.findById(device.assignedEmployeeId)?.displayName ?? null) : null })
  const deviceSubject = (device) => `${device.label} [${device.id}]`

  // The optional assignment: none, or an existing ACTIVE employee account (not the Admin).
  function optionalAssignment(assignedEmployeeId) {
    if (assignedEmployeeId === undefined || assignedEmployeeId === null || assignedEmployeeId === '') return null
    const account = accounts.findById(assignedEmployeeId)
    if (!account || account.role !== USER_ROLES.employee) throw new SystemError(SYSTEM_ERROR.invalidInput, { fields: { assignedEmployeeId: 'notFound' } })
    if (account.status !== EMPLOYEE_STATUS.active) throw new SystemError(SYSTEM_ERROR.invalidInput, { fields: { assignedEmployeeId: 'inactive' } })
    return account.id
  }

  function checkedLabel(label) {
    const result = validateDeviceLabel(label)
    if (!result.ok) throw new SystemError(SYSTEM_ERROR.invalidInput, { fields: { label: result.error } })
    return result.value
  }

  return {
    isMock: true,

    listDevices: () => context.run(context.requireAdmin, () => registry.list().map(withName).sort((a, b) => b.createdAt.localeCompare(a.createdAt))),

    createEnrollment: ({ label, assignedEmployeeId = null } = {}) =>
      context.run(context.requireAdmin, (actor) => {
        const value = checkedLabel(label)
        const assigned = optionalAssignment(assignedEmployeeId)
        const { device, enrollment } = registry.createEnrollment({ assignedEmployeeId: assigned, label: value })
        context.recordAudit({ category: 'employeeAccounts', action: 'deviceEnrollmentCreated', actor, subject: deviceSubject(device) })
        return { device: withName(device), enrollment }
      }),

    revokeDevice: (deviceId) =>
      context.run(context.requireAdmin, (actor) => {
        const device = registry.get(deviceId)
        if (!device) throw new SystemError(SYSTEM_ERROR.notFound)
        if (device.status === DEVICE_STATUS.revoked) return withName(device) // already revoked: nothing changes, nothing is logged twice
        const revoked = registry.revoke(deviceId)
        context.recordAudit({ category: 'employeeAccounts', action: 'deviceRevoked', actor, subject: deviceSubject(device) })
        return withName(revoked)
      }),

    // A lost or damaged phone: the old device is revoked AT ONCE and a new enrollment code is issued for its replacement (the
    // optional assignment metadata is carried over).
    replaceDevice: (deviceId, { label } = {}) =>
      context.run(context.requireAdmin, (actor) => {
        const old = registry.get(deviceId)
        if (!old) throw new SystemError(SYSTEM_ERROR.notFound)
        if (old.status === DEVICE_STATUS.pending) throw new SystemError(SYSTEM_ERROR.invalidInput, { fields: { deviceId: 'notEnrolled' } })
        const value = checkedLabel(label ?? old.label)
        const revoked = registry.revoke(deviceId)
        const { device, enrollment } = registry.createEnrollment({ assignedEmployeeId: old.assignedEmployeeId, label: value, replacesDeviceId: old.id })
        context.recordAudit({ category: 'employeeAccounts', action: 'deviceReplaced', actor, subject: `${deviceSubject(old)} -> ${deviceSubject(device)}` })
        return { revokedDevice: withName(revoked), device: withName(device), enrollment }
      }),
  }
}
