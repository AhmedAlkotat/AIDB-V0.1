// The two user roles of AIDP (approved decisions 15 and 20: one institution per
// installation, one Admin, no Super Admin). `orgAdmin` is the Admin role. These values
// are the frontend's internal identifiers; how the backend names roles in its responses
// is still to be agreed (the auth service is the only place that should map them).
//
// Frontend role checks only decide what the INTERFACE shows. They are not a security
// boundary: the backend must enforce every permission itself.
//
// Batch 2 adds the GUEST role: a temporary demonstration session (docs/guest-demonstration-mode.md). A guest is NOT an institutional
// account: it is never in the employee directory, owns only the documents of its own isolated session and is refused everything
// institutional by the service/API (not merely hidden in the interface).
export const USER_ROLES = Object.freeze({
  employee: 'employee',
  orgAdmin: 'orgAdmin',
  guest: 'guest',
})

// Every role, the guest included (who may work on documents of their own).
export const ALL_ROLES = Object.freeze(Object.values(USER_ROLES))

// The roles of real institutional accounts (employee, Admin): the screens and operations that touch institutional data.
export const INSTITUTIONAL_ROLES = Object.freeze([USER_ROLES.employee, USER_ROLES.orgAdmin])

export const isGuestRole = (role) => role === USER_ROLES.guest

// Roles allowed on Admin-only screens and navigation entries.
export const ADMIN_ROLES = Object.freeze([USER_ROLES.orgAdmin])
