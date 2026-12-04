// Single place for application URLs.
export const ROUTES = Object.freeze({
  login: '/login',
  logout: '/logout',
  dashboard: '/',
  upload: '/upload',
  archive: '/archive',
  corrections: '/corrections',
  reviewDocument: '/corrections/review/:documentId',
  templates: '/templates',
  settings: '/settings',
  notifications: '/notifications',
  adminEmployees: '/admin/employees',
  adminRecycleBin: '/admin/recycle-bin',
  adminBackups: '/admin/backups',
  adminAuditLog: '/admin/audit-log',
  adminStorage: '/admin/storage',
  adminSettings: '/admin/settings',
  // Decision 53: the Admin's institutional devices, and the capture station (a SEPARATE application entry, see main.jsx).
  adminDevices: '/admin/devices',
  captureStation: '/capture-station',
})

// True for the capture station's own addresses. main.jsx starts the station application for them instead of the desktop one, so
// the station never loads (or shares a session with) the desktop application.
export const isCaptureStationPath = (pathname) => pathname === ROUTES.captureStation || String(pathname).startsWith(`${ROUTES.captureStation}/`)

// Where "back" goes from a document's review page: an approved document came from the
// archive, a pending one from the correction queue.
export const backFromReviewPath = (isApproved) => (isApproved ? ROUTES.archive : ROUTES.corrections)

// URL of the review page of one document.
export const reviewPath = (documentId) => `/corrections/review/${encodeURIComponent(documentId)}`
