import { useTranslation } from '../hooks/useTranslation.js'
import { CONNECTION, STATION_PHASE } from '../state/station/stationStore.js'
import { Icon } from '../components/common/Icon.jsx'
import { BrandImage } from '../components/layout/BrandLogo.jsx'

// The station's top bar: AIDP branding (NOT a link: the station has no desktop screen to go to), the authorized-device status,
// the local-server connection, the signed-in employee and sign-out.
export function StationHeader({ state, onLogout, logoutDisabled = false }) {
  const { t } = useTranslation()
  const { phase, device, user, connection } = state

  let deviceKey = 'unknown'
  if (phase === STATION_PHASE.revoked) deviceKey = 'revoked'
  else if (phase === STATION_PHASE.notEnrolled) deviceKey = 'notEnrolled'
  else if (device?.status === 'active') deviceKey = 'active'

  return (
    <header className="station-header">
      <div className="station-header__brand">
        <BrandImage variant="compact" alt="" className="station-header__logo" />
        <span className="station-header__titles">
          <span className="brand__name" lang="en" dir="ltr">
            {t('app.name')}
          </span>
          <span className="station-header__title">{t('station.title')}</span>
        </span>
      </div>

      <ul className="station-header__status" aria-label={t('station.statusLabel')}>
        <li className={`station-chip station-chip--device-${deviceKey}`}>
          <Icon name={deviceKey === 'active' ? 'shield' : 'smartphone'} size={16} />
          <span>
            {t(`station.device.${deviceKey}`)}
            {device?.label && deviceKey !== 'notEnrolled' && (
              <span className="station-chip__detail" dir="auto">
                {' · '}
                {device.label}
              </span>
            )}
          </span>
        </li>
        <li className={`station-chip station-chip--connection-${connection}`} role="status">
          <Icon name={connection === CONNECTION.offline ? 'wifiOff' : 'wifi'} size={16} />
          <span>{t(`station.connection.${connection}`)}</span>
        </li>
      </ul>

      {user && (
        <div className="station-header__user">
          <span className="station-header__name">
            <span className="visually-hidden">{t('station.user.label')} </span>
            <span dir="auto">{user.displayName}</span>
          </span>
          <button type="button" className="button button--secondary button--sm" disabled={logoutDisabled} onClick={onLogout}>
            <Icon name="logout" size={16} className="icon--dir" />
            {t('station.logout')}
          </button>
        </div>
      )}
    </header>
  )
}
