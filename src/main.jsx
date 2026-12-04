import { isCaptureStationPath } from './routes/paths.js'
import { checkServiceConfig } from './services/serviceMode.js'
import { showConfigurationError, showLoadFailure } from './startupError.js'

// Entry point. The build configuration is checked FIRST (VITE_API_MODE / VITE_API_BASE_URL, see
// services/serviceMode.js): an invalid one stops here with a clear message instead of a blank page or a silent fallback
// to simulated data. The application itself (and every service it creates) is only loaded afterwards.
//
// Decision 53: the institutional capture station (/capture-station) is a SEPARATE application with its own restricted session;
// it is loaded INSTEAD of the desktop application (never both), so neither its camera, image-processing and PDF-generation code
// is part of the desktop start-up, nor does the station load the desktop screens or restore a desktop session.
const configuration = checkServiceConfig()
if (configuration.ok) {
  // A chunk that cannot be loaded, or an application that fails while starting, is reported on the page (never a blank screen).
  const start = isCaptureStationPath(window.location.pathname) ? import('./station/startStation.jsx').then(({ startStation }) => startStation()) : import('./bootstrap.jsx').then(({ startApp }) => startApp())
  start.catch((error) => showLoadFailure(error))
} else {
  showConfigurationError(configuration.error)
}
