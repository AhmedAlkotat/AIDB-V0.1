import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserRouter, Navigate, RouterProvider } from 'react-router'
// The shared design system (the same tokens and components as the desktop), the camera dialog and the station's own layout.
import '../styles/fonts.css'
import '../styles/global.css'
import '../styles/layout.css'
import '../styles/components.css'
import '../styles/pages.css'
import '../styles/review.css'
import '../styles/auth.css'
import '../styles/employees.css'
import '../styles/admin.css'
import '../styles/capture.css'
import '../styles/station.css'
import { LanguageProvider } from '../contexts/LanguageProvider.jsx'
import { ROUTES } from '../routes/paths.js'
import { StationApp } from './StationApp.jsx'

// Decision 53 — the institutional capture station, a SEPARATE application entry (main.jsx starts it for /capture-station).
// It has NO desktop AuthProvider: its own store (state/station/stationStore.js) holds the restricted capture session, so the
// station can neither restore nor use a desktop session, and it offers no desktop screen (dashboard, archive, review, export,
// administration). A data router is used because the camera dialog protects captured pages with useBlocker.
const router = createBrowserRouter([
  { path: `${ROUTES.captureStation}/*`, element: <StationApp /> },
  { path: '*', element: <Navigate to={ROUTES.captureStation} replace /> },
])

export function startStation() {
  createRoot(document.getElementById('root')).render(
    <StrictMode>
      <LanguageProvider>
        <RouterProvider router={router} />
      </LanguageProvider>
    </StrictMode>,
  )
}
