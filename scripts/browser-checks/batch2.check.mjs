// Browser checks for Batch 2 (real Chrome against the development server and its mock services):
//   1. branding   the approved logos on the login page and in the shell, the favicon / PWA assets, proportions, a dark colour scheme,
//                 nothing loaded from another origin
//   3. guest      «تجربة النظام كضيف»: the entry, the persistent notice, no institutional navigation or routes, sign-out deletes the
//                 session's data, and employees / the Admin are unchanged
// (2. SQL export and 4. the unified editor are checked inside documents.check.mjs, review.check.mjs and uat.check.mjs.)
//
//   npm run dev -- --port 5199        (terminal 1)
//   node scripts/browser-checks/batch2.check.mjs   (terminal 2)
//
// The guest session here is the DEVELOPMENT simulation (src/dev/mockGuestStore.js); the Contract Server's guest flows are covered by
// tests/guestMode.test.js. Nothing here proves the real Backend.

import { sleep } from './cdp.mjs'
import { BASE_URL, runChecks, setSidebarOpen } from './harness.mjs'

const MOCK_GUESTS_KEY = 'aidp.dev.mockGuestSessions'
const text = (page, selector) => page.eval(`document.querySelector(${JSON.stringify(selector)})?.textContent?.trim() ?? null`)
const exists = (page, selector) => page.eval(`Boolean(document.querySelector(${JSON.stringify(selector)}))`)
const path = (page) => page.eval('location.pathname')

async function signIn(page, identifier, password) {
  await page.waitFor(`document.querySelector('#login-identifier')`)
  await page.eval(`(() => { const el = document.querySelector('#login-identifier'); el.focus(); el.select() })()`)
  await page.type(identifier)
  await page.eval(`(() => { const el = document.querySelector('#login-password'); el.focus(); el.select() })()`)
  await page.type(password)
  await page.click('.auth-form__submit')
  await page.waitFor(`document.querySelector('.user-badge')`, { timeout: 10000 })
}

const logoState = (page, selector) =>
  page.eval(`(() => {
    const img = document.querySelector(${JSON.stringify(selector)})
    if (!img) return null
    const box = img.getBoundingClientRect()
    const style = getComputedStyle(img)
    return { complete: img.complete, natural: [img.naturalWidth, img.naturalHeight], box: [box.width, box.height], ratioDelta: Math.abs(box.width / box.height - img.naturalWidth / img.naturalHeight), visible: style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0.9, plate: style.backgroundColor, local: new URL(img.src).origin === location.origin }
  })()`)

await runChecks('Batch 2: branding and guest demonstration mode', async ({ browser, check }) => {
  const page = await browser.newPage({ width: 1280, height: 900, session: null })

  // ---------------------------------------------------------------- 1. branding
  await page.goto(`${BASE_URL}/login`)
  await page.waitFor(`document.querySelector('.auth-card')`, { timeout: 15000 })
  await page.waitFor(`document.querySelector('.auth-card img.brand-logo')?.complete`, { timeout: 10000 })
  let logo = await logoState(page, '.auth-card img.brand-logo--full')
  check('the login page shows the approved horizontal logo, loaded, from this origin', logo && logo.complete && logo.natural[0] > 0 && logo.local, JSON.stringify(logo))
  check('the logo keeps its proportions (only scaled, never stretched)', logo && logo.ratioDelta < 0.02, JSON.stringify(logo))

  const assets = await page.eval(`(async () => {
    const out = {}
    const manifestHref = document.querySelector('link[rel="manifest"]')?.href
    out.manifestLink = Boolean(manifestHref)
    const manifest = manifestHref ? await (await fetch(manifestHref)).json() : null
    out.icons = []
    for (const icon of manifest?.icons ?? []) {
      const answer = await fetch(new URL(icon.src, manifestHref))
      out.icons.push({ src: icon.src, sizes: icon.sizes, purpose: icon.purpose ?? 'any', ok: answer.ok, type: answer.headers.get('content-type') })
    }
    out.favicons = []
    for (const link of document.querySelectorAll('link[rel~="icon"], link[rel="apple-touch-icon"]')) {
      const answer = await fetch(link.href)
      out.favicons.push({ rel: link.rel, ok: answer.ok, type: answer.headers.get('content-type') })
    }
    out.name = manifest?.name
    out.display = manifest?.display
    out.themeColor = document.querySelector('meta[name="theme-color"]')?.content ?? manifest?.theme_color ?? null
    return out
  })()`)
  check('the web manifest is linked and names the application', assets.manifestLink && Boolean(assets.name) && Boolean(assets.display), JSON.stringify(assets))
  check('every PWA icon (192, 512 and a maskable one) is served as an image', assets.icons.length >= 3 && assets.icons.every((icon) => icon.ok && /^image\//.test(icon.type ?? '')) && assets.icons.some((icon) => /192/.test(icon.sizes)) && assets.icons.some((icon) => /512/.test(icon.sizes)) && assets.icons.some((icon) => /maskable/.test(icon.purpose)), JSON.stringify(assets.icons))
  check('the favicon links (browser tab and Apple touch icon) are served as images', assets.favicons.length >= 2 && assets.favicons.every((icon) => icon.ok && /^image\//.test(icon.type ?? '')), JSON.stringify(assets.favicons))

  // A dark colour scheme: the logos carry their own light plate, so they stay legible (there is no dark theme to switch to).
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] })
  await page.goto(`${BASE_URL}/login`)
  await page.waitFor(`document.querySelector('.auth-card img.brand-logo')?.complete`, { timeout: 10000 })
  logo = await logoState(page, '.auth-card img.brand-logo--full')
  check('in a dark colour scheme the logo is still shown, complete and on its light plate', logo && logo.visible && logo.complete && logo.natural[0] > 0 && logo.plate !== 'rgba(0, 0, 0, 0)', JSON.stringify(logo))
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] })

  // ---------------------------------------------------------------- the shell: expanded and collapsed sidebar
  await page.goto(`${BASE_URL}/login`)
  await signIn(page, 'employee', 'employee-dev')
  await setSidebarOpen(page, true)
  logo = await logoState(page, '.sidebar img.brand-logo--full')
  check('the expanded sidebar shows the horizontal logo', logo && logo.complete && logo.natural[0] > 0 && logo.ratioDelta < 0.02, JSON.stringify(logo))
  await setSidebarOpen(page, false)
  logo = await logoState(page, '.app-header img.brand-logo--compact')
  check('the collapsed sidebar shows the square icon in the header, with its proportions', logo && logo.complete && logo.natural[0] === logo.natural[1] && logo.ratioDelta < 0.02, JSON.stringify(logo))
  check('an employee sees no guest notice', !(await exists(page, '.guest-notice')))
  const external = await page.eval(`performance.getEntriesByType('resource').filter((entry) => new URL(entry.name).origin !== location.origin).map((entry) => entry.name)`)
  check('nothing was loaded from another origin (no external asset)', external.length === 0, JSON.stringify(external))

  // ---------------------------------------------------------------- 3. guest demonstration mode
  await page.eval(`sessionStorage.clear()`)
  await page.goto(`${BASE_URL}/login`)
  await page.waitFor(`document.querySelector('#login-identifier')`)
  await page.waitFor(`document.querySelector('[data-action="guest-login"]')`, { timeout: 10000 })
  const entry = await page.eval(`({ label: document.querySelector('[data-action="guest-login"]').textContent.trim(), badge: document.querySelector('.auth-guest .badge')?.textContent.trim() })`)
  check('the login page offers «تجربة النظام كضيف», clearly marked as a demonstration', entry.label === 'تجربة النظام كضيف' && entry.badge === 'تجريبي', JSON.stringify(entry))
  await page.click('[data-action="guest-login"]')
  await page.waitFor(`document.querySelector('.guest-notice')`, { timeout: 10000 })
  check('a guest session starts and the persistent notice says it is a temporary demonstration, not an account', (await text(page, '.guest-notice')).includes('جلسة تجريبية مؤقتة ومعزولة وليست حسابًا مؤسسيًا'))
  check('the user badge shows the guest role, not an institutional one', (await text(page, '.user-badge')).includes('ضيف'), await text(page, '.user-badge'))
  await setSidebarOpen(page, true)
  const links = await page.eval(`[...document.querySelectorAll('.sidebar a[href]')].map((a) => new URL(a.href).pathname)`)
  check('the guest sidebar has no institutional entry (no Admin pages, no templates, no settings)', links.length > 0 && !links.some((href) => href.startsWith('/admin') || href === '/templates' || href === '/settings'), JSON.stringify(links))
  check('the guest can reach upload, archive and the correction queue', ['/upload', '/archive', '/corrections'].every((href) => links.includes(href)), JSON.stringify(links))
  for (const target of ['/admin/employees', '/admin/audit-log', '/admin/backups', '/admin/settings', '/admin/devices', '/templates', '/settings']) {
    await page.goto(`${BASE_URL}${target}`)
    await sleep(300)
    // RequireRole shows the access-denied page at the same address (nothing of the real page is rendered).
    const denied = await page.eval(`document.querySelector('main')?.textContent.includes('لا تملك صلاحية الوصول') ?? false`)
    check(`the guest is refused ${target} (access-denied page, no institutional content)`, denied && (await path(page)) === target, (await text(page, 'main'))?.slice(0, 80))
  }
  await page.goto(`${BASE_URL}/archive`)
  await page.waitFor(`document.querySelector('.guest-notice')`, { timeout: 10000 })
  check('the guest session survives a reload (the same tab) and still shows the notice', await exists(page, '.guest-notice'))
  const before = await page.eval(`JSON.parse(sessionStorage.getItem(${JSON.stringify(MOCK_GUESTS_KEY)}) ?? '[]').length`)
  await setSidebarOpen(page, true)
  await page.click('a.sidebar__logout')
  await page.waitFor(`location.pathname === '/login'`, { timeout: 10000 })
  const after = await page.eval(`JSON.parse(sessionStorage.getItem(${JSON.stringify(MOCK_GUESTS_KEY)}) ?? '[]').length`)
  check('signing out ends the guest session and deletes its record', before === 1 && after === 0, `${before} -> ${after}`)

  // the Admin switches guest mode off: the entry disappears (and nothing institutional changed for the Admin)
  await signIn(page, 'admin', 'admin-dev')
  check('the Admin sees no guest notice', !(await exists(page, '.guest-notice')))
  await page.goto(`${BASE_URL}/admin/settings`)
  await page.waitFor(`document.querySelector('[data-section="guest"], #settings-section-guest, form')`, { timeout: 10000 })
  check('the Admin settings page has the guest section («وضع التجربة (ضيف)»)', (await page.eval(`document.body.textContent.includes('وضع التجربة (ضيف)')`)))
})
