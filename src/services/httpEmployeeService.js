// The HTTP adapter of the employee-management service (see employeeService.js). PROPOSED CONTRACT, NOT AGREED
// (docs/api/openapi.draft.yaml, tag `employees`). Admin only: the SERVER enforces it; a 403 simply surfaces as `forbidden`.
//
// The interface is unchanged. There is deliberately no delete operation (decision 16). A password is only ever SENT:
// it is not returned, not kept, and never part of an error. Validation is repeated by the server, whose `fields` map
// reaches the form through EmployeeError.fields.

import { apiClient as defaultClient } from './apiClient.js'
import { toEmployeeError } from './apiErrors.js'
import { EMPLOYEE_STATUS } from '../domain/employee/employee.js'
import { EMPLOYEE_ERROR, EmployeeError } from './employeeErrors.js'
import { createCaller, idSegment, isObject } from './httpSupport.js'

const STATUSES = Object.values(EMPLOYEE_STATUS)

// Employee DTO -> { id, displayName, identifier, status, createdAt, updatedAt }. A malformed account is an error: the
// screens never show a half-known account.
function toEmployee(dto) {
  if (!isObject(dto) || typeof dto.id !== 'string' || typeof dto.displayName !== 'string' || typeof dto.identifier !== 'string' || !STATUSES.includes(dto.status)) {
    throw new EmployeeError(EMPLOYEE_ERROR.unknown, { message: 'The server sent an invalid employee.' })
  }
  return { id: dto.id, displayName: dto.displayName, identifier: dto.identifier, status: dto.status, createdAt: dto.createdAt ?? null, updatedAt: dto.updatedAt ?? dto.createdAt ?? null }
}

export function createHttpEmployeeService({ client = defaultClient } = {}) {
  const call = createCaller(toEmployeeError)
  const one = async (operation) => toEmployee(await call(operation))

  return {
    isMock: false,

    listEmployees: async ({ signal } = {}) => {
      const body = await call(() => client.get('/employees', { signal }))
      if (!Array.isArray(body)) throw new EmployeeError(EMPLOYEE_ERROR.unknown, { message: 'The server sent an invalid employee list.' })
      return body.map(toEmployee)
    },

    createEmployee: ({ displayName, identifier, password }) => one(() => client.post('/employees', { displayName, identifier, password })),

    updateEmployee: (id, { displayName, identifier } = {}) => one(() => client.patch(`/employees/${idSegment(id)}`, { displayName, identifier })),

    setEmployeePassword: async (id, password) => {
      await call(() => client.put(`/employees/${idSegment(id)}/password`, { password }))
    },

    deactivateEmployee: (id) => one(() => client.post(`/employees/${idSegment(id)}/deactivate`)),

    reactivateEmployee: (id) => one(() => client.post(`/employees/${idSegment(id)}/reactivate`)),
  }
}
