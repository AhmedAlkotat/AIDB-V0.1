import { lazy, Suspense, useEffect } from 'react'
import { Route, Routes, useLocation } from 'react-router'
import { RequireAuth } from '../components/auth/RequireAuth.jsx'
import { RequireRole } from '../components/auth/RequireRole.jsx'
import { AppLayout } from '../components/layout/AppLayout.jsx'
import { ADMIN_ROLES, INSTITUTIONAL_ROLES } from '../constants/roles.js'
import { useTranslation } from '../hooks/useTranslation.js'
import CorrectionQueuePage from '../pages/CorrectionQueuePage.jsx'
import DashboardPage from '../pages/DashboardPage.jsx'
import DocumentArchivePage from '../pages/DocumentArchivePage.jsx'
import DocumentTemplatesPage from '../pages/DocumentTemplatesPage.jsx'
import LoginPage from '../pages/LoginPage.jsx'
import LogoutPage from '../pages/LogoutPage.jsx'
import NotFoundPage from '../pages/NotFoundPage.jsx'
import NotificationsPage from '../pages/NotificationsPage.jsx'
import SettingsPage from '../pages/SettingsPage.jsx'
import UploadDocumentPage from '../pages/UploadDocumentPage.jsx'
import { ROUTES } from './paths.js'

// Route-level code splitting (Decision 53 batch, bundle budget): the Admin-only pages are loaded when an Admin opens them, so an
// employee's browser never downloads them and the start-up chunk stays below its size budget. They are ordinary chunks of this
// application (same origin, available offline); nothing else changes: the same guards, the same pages.
// M1: the review screen (with the bundled document editor, ProseMirror) is loaded when a review is opened, not at start-up.
const DocumentReviewPage = lazy(() => import('../pages/DocumentReviewPage.jsx'))
const AdminEmployeesPage = lazy(() => import('../pages/AdminEmployeesPage.jsx'))
const AuditLogPage = lazy(() => import('../pages/AuditLogPage.jsx'))
const BackupsPage = lazy(() => import('../pages/BackupsPage.jsx'))
const CaptureDevicesPage = lazy(() => import('../pages/CaptureDevicesPage.jsx'))
const RecycleBinPage = lazy(() => import('../pages/RecycleBinPage.jsx'))
const StoragePage = lazy(() => import('../pages/StoragePage.jsx'))
const SystemSettingsPage = lazy(() => import('../pages/SystemSettingsPage.jsx'))

function PageLoading() {
  const { t } = useTranslation()
  return (
    <p className="auth-loading" role="status">
      <span className="spinner" aria-hidden="true" />
      {t('common.loading')}
    </p>
  )
}

const lazyPage = (Page) => (
  <Suspense fallback={<PageLoading />}>
    <Page />
  </Suspense>
)

// Decision 53: the capture station is a SEPARATE application (see main.jsx). An in-app navigation to its address reloads the
// page so that main.jsx starts the station instead of this application (no desktop session is carried over).
function CaptureStationHandOff() {
  const location = useLocation()
  useEffect(() => {
    window.location.replace(`${location.pathname}${location.search}`)
  }, [location.pathname, location.search])
  return <PageLoading />
}

// Public: the login page and the logout step (which ends the session, then goes to login).
// Everything else sits behind RequireAuth; Admin-only pages are also behind RequireRole.
// These guards only shape the interface: the backend enforces permissions.
export function AppRoutes() {
  return (
    <Routes>
      <Route path={ROUTES.login} element={<LoginPage />} />
      <Route path={ROUTES.logout} element={<LogoutPage />} />
      <Route path={`${ROUTES.captureStation}/*`} element={<CaptureStationHandOff />} />
      <Route element={<RequireAuth />}>
        <Route element={<AppLayout />}>
          <Route index element={<DashboardPage />} />
          <Route path={ROUTES.upload} element={<UploadDocumentPage />} />
          <Route path={ROUTES.archive} element={<DocumentArchivePage />} />
          <Route path={ROUTES.corrections} element={<CorrectionQueuePage />} />
          <Route path={ROUTES.reviewDocument} element={lazyPage(DocumentReviewPage)} />
          {/* Batch 2: the templates and the personal settings are institutional; a guest session is refused them. */}
          <Route element={<RequireRole roles={INSTITUTIONAL_ROLES} />}>
            <Route path={ROUTES.templates} element={<DocumentTemplatesPage />} />
            <Route path={ROUTES.settings} element={<SettingsPage />} />
          </Route>
          <Route path={ROUTES.notifications} element={<NotificationsPage />} />
          <Route element={<RequireRole roles={ADMIN_ROLES} />}>
            <Route path={ROUTES.adminEmployees} element={lazyPage(AdminEmployeesPage)} />
            <Route path={ROUTES.adminDevices} element={lazyPage(CaptureDevicesPage)} />
            <Route path={ROUTES.adminRecycleBin} element={lazyPage(RecycleBinPage)} />
            <Route path={ROUTES.adminBackups} element={lazyPage(BackupsPage)} />
            <Route path={ROUTES.adminAuditLog} element={lazyPage(AuditLogPage)} />
            <Route path={ROUTES.adminStorage} element={lazyPage(StoragePage)} />
            <Route path={ROUTES.adminSettings} element={lazyPage(SystemSettingsPage)} />
          </Route>
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Route>
    </Routes>
  )
}
