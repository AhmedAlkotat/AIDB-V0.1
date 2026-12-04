// Browser check (Decision 53, as amended, and the PDF-preview CSP fix): the institutional capture station and the Admin's device
// management in a REAL Chrome/Edge, on the PRODUCTION build, against the development CONTRACT SERVER (the PROPOSED contract: it is a
// test tool, NOT the Backend, so a pass proves the frontend matches the draft and nothing about production enforcement).
//
//   npm run build
//   node scripts/browser-checks/capture-station.check.mjs
//
// Two browsers with separate cookie stores play the Admin's PC and an institutional PHONE. Every page is served with the strict
// Content-Security-Policy of csp.check.mjs (object-src 'none' included), and every request to another host fails as "Internet
// disconnected". No camera is used here (camera-capture.check.mjs covers it with a simulated camera).
//
// What it checks: the Admin registers a device on the new lazily loaded page (optional assignment) and sees the one-time code once;
// the phone enrolls (a wrong code is refused), shows device and connection status; ANY active employee signs in (not only the
// assigned one); sign-out / account switching clears the previous session; the station's capture session gives NO desktop access;
// revocation stops the phone; the desktop upload preview of a real Arabic PDF is drawn on a canvas with zero CSP violations; the
// station and the camera code are not loaded by the desktop, and the desktop is not loaded by the station; phone layout.

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchBrowser, sleep } from './cdp.mjs'
import { makeArabicPdfs } from './make-arabic-pdfs.mjs'
import { startStaticServer } from './static-server.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const PORT = 5198
const API_PORT = 5308
const BASE = `http://localhost:${PORT}`

const STRICT_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' blob: data:",
  "font-src 'self'",
  "connect-src 'self' blob:",
  "worker-src 'self' blob:",
  "manifest-src 'self'", // Batch 2: the PWA manifest (without it default-src 'none' blocks it)
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ')

const results = []
const check = (name, passed, detail = '') => {
  results.push({ name, passed: Boolean(passed) })
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}${detail && !passed ? `  -> ${detail}` : ''}`)
}

const isLocal = (url) => {
  try {
    const { protocol, hostname } = new URL(url)
    return ['data:', 'blob:', 'about:'].includes(protocol) || ['localhost', '127.0.0.1', '[::1]'].includes(hostname)
  } catch {
    return true
  }
}

async function guard(page) {
  const blocked = []
  await page.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] })
  page.on('Fetch.requestPaused', (event) => {
    if (isLocal(event.request.url)) page.send('Fetch.continueRequest', { requestId: event.requestId }).catch(() => {})
    else {
      blocked.push(event.request.url)
      page.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'InternetDisconnected' }).catch(() => {})
    }
  })
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__cspViolations = []; document.addEventListener('securitypolicyviolation', (e) => window.__cspViolations.push(e.violatedDirective + ' ' + e.blockedURI))` })
  return blocked
}

const typeInto = async (page, selector, text) => {
  await page.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); el.select() })()`)
  await page.type(text)
}
const textOf = (page, selector) => page.eval(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`)
const scripts = (page) => page.eval(`performance.getEntriesByType('resource').map((entry) => entry.name).filter((name) => /\\.js$/.test(name)).map((name) => name.split('/').pop())`)

async function desktopSignIn(page, identifier, password) {
  await page.goto(`${BASE}/login`)
  await page.waitFor(`document.querySelector('#login-identifier')`, { timeout: 20000 })
  await typeInto(page, '#login-identifier', identifier)
  await typeInto(page, '#login-password', password)
  await page.click('.auth-form__submit')
  await page.waitFor(`document.querySelector('.user-badge')`, { timeout: 20000 })
}

async function stationSignIn(phone, identifier, password) {
  await phone.waitFor(`document.querySelector('#station-identifier')`, { timeout: 20000 })
  await typeInto(phone, '#station-identifier', identifier)
  await typeInto(phone, '#station-password', password)
  await phone.click('.auth-form__submit')
  await phone.waitFor(`document.querySelector('.station-header__user') && document.querySelector('.station-capture-button:not([disabled])')`, { timeout: 20000 })
}

let contract
let server
let adminBrowser
let phoneBrowser
try {
  if (!existsSync(join(root, 'dist', 'index.html'))) throw new Error('dist/ is missing: run `npm run build` first')
  const [arabicPdf] = await makeArabicPdfs()
  contract = spawn(process.execPath, [join(root, 'scripts/contract-server/server.mjs'), '--port', String(API_PORT)], { cwd: root, stdio: 'ignore', windowsHide: true })
  for (const begin = Date.now(); ; await sleep(200)) {
    try {
      if ((await fetch(`http://127.0.0.1:${API_PORT}/api/v1/templates`)).status < 500) break
    } catch {
      // not up yet
    }
    if (Date.now() - begin > 20000) throw new Error('the contract server did not start')
  }
  server = await startStaticServer({ dir: join(root, 'dist'), port: PORT, apiTarget: `http://127.0.0.1:${API_PORT}`, headers: { 'Content-Security-Policy': STRICT_CSP } })
  adminBrowser = await launchBrowser()
  phoneBrowser = await launchBrowser()
  console.log('\n=== Decision 53: capture station and device management (production build, contract server, strict CSP, Internet blocked) ===')

  // ---------------------------------------------------------------- the Admin's PC
  const admin = await adminBrowser.newPage({ width: 1280, height: 900, session: null })
  const adminBlocked = await guard(admin)
  await desktopSignIn(admin, 'admin', 'fixture-admin')
  const before = await scripts(admin)
  check('desktop start-up loads neither the station, the camera nor the device page (lazy chunks)', !before.some((name) => /^(startStation|CameraCaptureDialog|CaptureDevicesPage|es)-/.test(name)), before.join(','))
  await admin.click('a.sidebar__link[href="/admin/devices"]')
  await admin.waitFor(`document.querySelector('.page-intro__title')?.textContent === 'الأجهزة المؤسسية' && !document.querySelector('.auth-loading')`, { timeout: 20000 })
  check('the Admin opens "الأجهزة المؤسسية" from the sidebar (its chunk loads on demand)', (await scripts(admin)).some((name) => name.startsWith('CaptureDevicesPage-')))
  check('the page shows the station address and the HTTPS requirement', (await textOf(admin, '.page')).includes('/capture-station') && (await textOf(admin, '.page')).includes('HTTPS'))

  // register a device WITHOUT an assignment through the form
  await admin.waitFor(`document.querySelector('.page-intro .button--primary:not([disabled])')`, { timeout: 20000 })
  await admin.click('.page-intro .button--primary')
  await admin.waitFor(`document.querySelector('dialog.confirm-dialog[open] input.form-field__input')`, { timeout: 5000 })
  check('the assignment is optional ("بدون تخصيص" is the default)', await admin.eval(`document.querySelector('dialog[open] select').value === '' && document.querySelector('dialog[open] select option').textContent.includes('بدون تخصيص')`))
  await typeInto(admin, 'dialog[open] input.form-field__input', 'هاتف الاستقبال ١')
  await admin.click('dialog[open] button[type=submit]')
  await admin.waitFor(`document.querySelector('dialog[open] .devices-code')`, { timeout: 10000 })
  const code = (await textOf(admin, 'dialog[open] .devices-code')).trim()
  check('the one-time enrollment code is shown ONCE, formatted XXXX-XXXX-XXXX, with its expiry', /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(code) && (await textOf(admin, 'dialog[open]')).includes('صالح لمرة واحدة'), code)
  await admin.click('dialog[open] button[type=submit]')
  await admin.waitFor(`!document.querySelector('dialog[open]') && document.querySelector('.devices-table tbody tr')`, { timeout: 5000 })
  const row = await textOf(admin, '.devices-table tbody tr')
  check('the list shows the device waiting for enrollment, "غير مخصص", and never the code', row.includes('بانتظار التسجيل') && row.includes('غير مخصص') && !(await textOf(admin, '.page')).includes(code), row)

  // ---------------------------------------------------------------- the PHONE
  const phone = await phoneBrowser.newPage({ width: 390, height: 844, session: null })
  const phoneBlocked = await guard(phone)
  await phone.goto(`${BASE}/capture-station`)
  await phone.waitFor(`document.querySelector('#station-enroll-code')`, { timeout: 20000 })
  const stationScripts = await scripts(phone)
  check('the station is its own application: the desktop start-up chunk is not loaded', stationScripts.some((name) => name.startsWith('startStation-')) && !stationScripts.some((name) => name.startsWith('bootstrap-')), stationScripts.join(','))
  check('a new phone asks for enrollment (header: not enrolled)', (await textOf(phone, '.station-header')).includes('جهاز غير مسجل'))
  await typeInto(phone, '#station-enroll-code', 'ABCD-EFGH-JKMN')
  await phone.click('.auth-form__submit')
  await phone.waitFor(`document.querySelector('.station-card .alert--error')`, { timeout: 10000 })
  check('a wrong code is refused with a clear Arabic message', (await textOf(phone, '.station-card .alert--error')).includes('رمز التسجيل غير صالح'))
  await typeInto(phone, '#station-enroll-code', code.toLowerCase())
  await phone.click('.auth-form__submit')
  await phone.waitFor(`document.querySelector('#station-identifier')`, { timeout: 20000 })
  check('the code enrolls the phone; the header shows the authorized device and the local-server connection', (await textOf(phone, '.station-header')).includes('جهاز معتمد') && (await textOf(phone, '.station-header')).includes('هاتف الاستقبال ١') && (await textOf(phone, '.station-header')).includes('متصل بالخادم المحلي'))
  check('no device credential is readable by the page (HttpOnly cookie, nothing in web storage)', await phone.eval(`document.cookie === '' && localStorage.length === 0 && sessionStorage.length === 0`))

  // ANY active employee (employee2 here) signs in on the unassigned institutional device
  await stationSignIn(phone, 'employee2', 'fixture-employee2')
  check('any active employee signs in with their own account (employee2 on an unassigned device)', (await textOf(phone, '.station-header__user')).includes('موظف آخر'))
  check('the workspace shows the prominent capture action and the Admin limits', (await textOf(phone, '.station-start')).includes('التقاط مستند') && (await textOf(phone, '.station-start__limits')).includes('ميجابايت'))
  const layout = await phone.eval(`(() => { const b = document.querySelector('.station-start .station-capture-button').getBoundingClientRect(); return { overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, w: Math.round(b.width), h: Math.round(b.height) } })()`)
  check('phone layout: no sideways scrolling, a large capture button', layout.overflow <= 1 && layout.w >= 300 && layout.h >= 64, JSON.stringify(layout))
  const desktopApi = await phone.eval(`fetch('/api/v1/documents', { credentials: 'include' }).then((r) => r.status)`)
  check('the capture session gives NO desktop API access (GET /documents without a desktop session: 401)', desktopApi === 401, String(desktopApi))
  check('the capture token is kept in memory only (nothing in web storage)', await phone.eval(`localStorage.length === 0 && sessionStorage.length === 0`))

  // account switching: sign out, the next employee signs in
  await phone.click('.station-header__user .button')
  await phone.waitFor(`document.querySelector('#station-identifier')`, { timeout: 10000 })
  check('sign-out / switch employee: back to sign-in, the previous session data is cleared', (await textOf(phone, '.station-card')).includes('حُذفت بيانات الجلسة السابقة') && !(await phone.eval(`Boolean(document.querySelector('.station-header__user'))`)))
  await phone.goto(`${BASE}/capture-station`)
  await phone.waitFor(`document.querySelector('#station-identifier')`, { timeout: 20000 })
  check('after sign-out a reload does not restore the previous employee', !(await phone.eval(`Boolean(document.querySelector('.station-header__user'))`)))
  await stationSignIn(phone, 'employee', 'fixture-employee')
  check('another employee signs in on the same device', (await textOf(phone, '.station-header__user')).includes('موظف تجريبي'))

  // the station gives no access to the desktop application
  await phone.goto(`${BASE}/archive`)
  await phone.waitFor(`location.pathname === '/login' && document.querySelector('#login-identifier')`, { timeout: 20000 }).catch(() => {})
  check('opening a desktop address on the phone asks for a DESKTOP sign-in (the capture session is not a desktop session)', await phone.eval(`location.pathname === '/login'`))

  // revocation (Admin) stops the phone
  await admin.goto(`${BASE}/admin/devices`)
  await admin.waitFor(`document.querySelector('.devices-table tbody tr .button--outline-danger')`, { timeout: 20000 })
  check('the device is shown as authorized after enrollment', (await textOf(admin, '.devices-table tbody tr')).includes('معتمد'))
  await admin.click('.devices-table tbody tr .button--outline-danger')
  await admin.waitFor(`document.querySelector('dialog[open] input[type=checkbox]')`, { timeout: 5000 })
  check('revoking needs an explicit acknowledgement', await admin.eval(`document.querySelector('dialog[open] button[type=submit]').disabled`))
  await admin.click('dialog[open] input[type=checkbox]')
  await admin.click('dialog[open] button[type=submit]')
  await admin.waitFor(`!document.querySelector('dialog[open]') && document.querySelector('.devices-table tbody tr').textContent.includes('ملغى')`, { timeout: 10000 })
  check('the Admin revokes the device', true)
  await phone.goto(`${BASE}/capture-station`)
  await phone.waitFor(`document.querySelector('#station-enroll-code')`, { timeout: 20000 })
  check('the revoked phone stops at once: "أُلغي اعتماد هذا الجهاز", no session, no capture action', (await textOf(phone, '.station-main')).includes('أُلغي اعتماد هذا الجهاز') && !(await phone.eval(`Boolean(document.querySelector('.station-capture-button, .station-header__user'))`)))

  // ---------------------------------------------------------------- the CSP fix on the desktop upload page
  await admin.goto(`${BASE}/upload`)
  await admin.waitFor(`document.querySelector('.dropzone input[type=file]')`, { timeout: 20000 })
  await admin.setFiles('.dropzone input[type=file]', [arabicPdf.path])
  await admin.waitFor(`document.querySelector('.pdf-canvas__canvas') && document.querySelector('.pdf-canvas__canvas').width > 0 && !document.querySelector('.pdf-canvas__status')`, { timeout: 30000 })
  const drawn = await admin.eval(`(() => { const c = document.querySelector('.pdf-canvas__canvas'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let ink = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 128) ink += 1; return { w: c.width, ink, page: document.querySelector('.pdf-canvas__page').textContent, plugin: Boolean(document.querySelector('object, embed, iframe')) } })()`)
  check('a real Arabic PDF picked on the upload page is DRAWN by PDF.js on a canvas (text pixels), no <object>', drawn.w > 0 && drawn.ink > 200 && !drawn.plugin, JSON.stringify(drawn))
  await admin.eval(`document.querySelectorAll('.pdf-canvas__toolbar .icon-button')[1].click()`)
  await admin.waitFor(`/2|٢/.test(document.querySelector('.pdf-canvas__page').textContent)`, { timeout: 10000 }).catch(() => {})
  check('page navigation works in the preview', /2|٢/.test(await textOf(admin, '.pdf-canvas__page')))
  await admin.waitFor(`document.querySelector('.page-selection__option')`, { timeout: 20000 })
  check('page selection still reads the PDF (2 pages)', /2|٢/.test(await textOf(admin, '.page-selection__option')))
  await admin.eval(`[...document.querySelectorAll('.preview__header-actions .button')].find((b) => b.textContent.includes('تكبير المعاينة')).click()`)
  await admin.waitFor(`document.querySelector('dialog.preview-dialog[open] .pdf-canvas__canvas')?.width > 0`, { timeout: 20000 })
  check('the enlarged preview draws the PDF too', true)

  // ---------------------------------------------------------------- offline and CSP
  check('no request tried to reach the Internet (PC and phone)', adminBlocked.length === 0 && phoneBlocked.length === 0, [...adminBlocked, ...phoneBlocked].join(' | '))
  const violations = [...(await admin.eval('window.__cspViolations')), ...(await phone.eval('window.__cspViolations'))]
  check('ZERO Content-Security-Policy violations (object-src \'none\' kept; the PDF preview works)', violations.length === 0, JSON.stringify(violations))
  check('no error was reported by the pages', admin.consoleErrors.length === 0 && phone.consoleErrors.filter((text) => !/401|Unauthorized/.test(text)).length === 0, [...admin.consoleErrors, ...phone.consoleErrors].join(' | '))
} catch (error) {
  check(`script error: ${error.message}`, false)
} finally {
  await adminBrowser?.close()
  await phoneBrowser?.close()
  await server?.close()
  contract?.kill()
}

const failed = results.filter((result) => !result.passed).length
console.log(`--- capture station (contract server, no camera): ${results.length - failed} passed, ${failed} failed`)
process.exitCode = failed > 0 ? 1 : 0
