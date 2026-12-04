import { Link } from 'react-router'
import logoFull from '../../assets/brand/logo-full.jpg'
import logoIcon from '../../assets/brand/logo-icon.png'
import { useTranslation } from '../../hooks/useTranslation.js'
import { ROUTES } from '../../routes/paths.js'

// The approved AIDP logos (Batch 2). Both are used exactly as approved: only scaled, never stretched or recoloured.
// They carry their own light paper colour (#f7f7f7), so they sit on a light "plate" (see .brand-logo in layout.css) and stay
// legible on the dark navy sidebar, the light page and any dark surface alike. All files are bundled locally.
//
//   full     the horizontal logo: login, expanded sidebar, guest entry, about/full-branding places
//   compact  the square logo: the collapsed sidebar / header, the capture station, other compact places
const BRAND_LOGO_SIZE = Object.freeze({ full: { width: 1280, height: 487 }, compact: { width: 256, height: 256 } })

// The image alone (decorative when `alt` is empty, e.g. next to the application name).
export function BrandImage({ variant = 'full', alt, className = '' }) {
  const { t } = useTranslation()
  const size = BRAND_LOGO_SIZE[variant]
  return (
    <img
      className={`brand-logo brand-logo--${variant} ${className}`.trim()}
      src={variant === 'compact' ? logoIcon : logoFull}
      width={size.width}
      height={size.height}
      alt={alt ?? `${t('app.name')} — ${t('app.tagline')}`}
      draggable={false}
    />
  )
}

// The logo as the link to the start page.
export function BrandLogo({ onNavigate, variant = 'full', className = '' }) {
  return (
    <Link to={ROUTES.dashboard} className={`brand brand--${variant} ${className}`.trim()} onClick={onNavigate}>
      <BrandImage variant={variant} />
    </Link>
  )
}
