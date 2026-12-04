import { useEffect, useState } from 'react'
import { guestMinutesLeft } from '../../domain/guest/guest.js'
import { useCurrentUser } from '../../hooks/useCurrentUser.js'
import { useTranslation } from '../../hooks/useTranslation.js'
import { Icon } from '../common/Icon.jsx'

// Batch 2: the persistent notice of a GUEST (demonstration) session. It says plainly that this is a temporary, isolated demonstration and
// NOT an institutional account, and how long the session lasts. The time left is informational: the server decides when the session ends.
// Renders nothing for employees and the Admin.
export function GuestNotice() {
  const { t, formatNumber } = useTranslation()
  const user = useCurrentUser()
  const expiresAt = user.session?.expiresAt ?? null
  const [now, setNow] = useState(() => new Date())

  useEffect(() => {
    if (user.role !== 'guest' || !expiresAt) return undefined
    const timer = setInterval(() => setNow(new Date()), 20_000)
    return () => clearInterval(timer)
  }, [user.role, expiresAt])

  if (user.role !== 'guest') return null
  const minutes = expiresAt ? guestMinutesLeft(expiresAt, now) : null

  return (
    <div className="guest-notice" role="region" aria-label={t('guest.notice.title')}>
      <Icon name="info" size={18} />
      <p>
        <strong>{t('guest.notice.title')}</strong> {t('guest.notice.text')}
        {minutes !== null && <> {t('guest.notice.remaining', { minutes: formatNumber(minutes) })}</>}
      </p>
    </div>
  )
}
