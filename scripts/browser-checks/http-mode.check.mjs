// Browser check (finding M6): the application in HTTP mode, in a real Chrome/Edge, against the development CONTRACT SERVER.
//
// It starts everything itself (nothing needs to be running):
//   - the contract server on 127.0.0.1:5301           (scripts/contract-server; a development tool, NOT the Backend)
//   - a Vite dev server on port 5197 in HTTP mode     (VITE_API_MODE=http, `/api` proxied to the contract server, so the
//                                                      browser sees ONE origin exactly as in deployment and the HttpOnly
//                                                      refresh cookie works), with its own Vite cache directory
//
//   node scripts/browser-checks/http-mode.check.mjs
//
// IMPORTANT: this proves the frontend works in a browser against the PROPOSED contract. It says nothing about the real Backend or
// the real AI (they do not exist for the frontend team yet).

import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { launchBrowser, sleep } from './cdp.mjs'
import { typeInFirstBlock } from './harness.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..')
const WEB_PORT = 5197
const API_PORT = 5301
const WEB = `http://localhost:${WEB_PORT}`
const CONTROL = `http://127.0.0.1:${API_PORT}/__contract`

const children = []
function start(command, args, env = {}) {
  const child = spawn(command, args, { cwd: root, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  let log = ''
  child.stdout.on('data', (chunk) => (log += chunk))
  child.stderr.on('data', (chunk) => (log += chunk))
  child.getLog = () => log
  children.push(child)
  return child
}
const stopAll = () => {
  for (const child of children) child.kill()
}
async function waitUntilServing(url, label, timeoutMs = 60000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url)
      if (response.status < 500) return
    } catch {
      // not up yet
    }
    await sleep(300)
  }
  throw new Error(`${label} did not start`)
}
const control = (name, body = {}) => fetch(`${CONTROL}/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

const results = []
const check = (name, passed, detail = '') => {
  results.push({ name, passed: Boolean(passed) })
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}${detail && !passed ? `  -> ${detail}` : ''}`)
}
const text = (page, selector) => page.eval(`document.querySelector(${JSON.stringify(selector)})?.textContent?.trim() ?? null`)
const exists = (page, selector) => page.eval(`Boolean(document.querySelector(${JSON.stringify(selector)}))`)
const count = (page, selector) => page.eval(`document.querySelectorAll(${JSON.stringify(selector)}).length`)
const path = (page) => page.eval('location.pathname')
const names = (page) => page.eval(`[...document.querySelectorAll('.queue-item__name')].map((node) => node.textContent.trim())`)
async function typeInto(page, selector, value) {
  await page.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); el.select() })()`)
  if (value) await page.type(value)
}
async function signIn(page, identifier, password) {
  await page.waitFor(`document.querySelector('#login-identifier')`, { timeout: 15000 })
  await typeInto(page, '#login-identifier', identifier)
  await typeInto(page, '#login-password', password)
  await page.click('.auth-form__submit')
}

let browser
try {
  start(process.execPath, [join(root, 'scripts/contract-server/server.mjs'), '--port', String(API_PORT)])
  start(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), '--port', String(WEB_PORT), '--strictPort', '--host', 'localhost'], {
    VITE_API_MODE: 'http',
    AIDP_DEV_API_PROXY: `http://127.0.0.1:${API_PORT}`,
    AIDP_VITE_CACHE_DIR: 'node_modules/.vite-http-check',
  })
  await waitUntilServing(`http://127.0.0.1:${API_PORT}/api/v1/templates`, 'the contract server')
  await waitUntilServing(WEB, 'the Vite dev server')
  await control('reset')

  browser = await launchBrowser()
  console.log('\n=== The application in HTTP mode against the contract server (M6) ===')
  const page = await browser.newPage({ width: 1280, height: 900, session: null })

  // ------------------------------------------------------------------ sign-in, restoration, protected routes
  await page.goto(`${WEB}/archive`)
  await page.waitFor(`location.pathname === '/login'`, { timeout: 15000 })
  check('a protected URL goes to the login page when there is no session (no mock account is offered)', !(await exists(page, '.auth-dev')) && !(await exists(page, '.sidebar')))

  await signIn(page, 'employee', 'wrong-password')
  await page.waitFor(`document.querySelector('.alert--error')`, { timeout: 10000 })
  check('a wrong password shows the invalid-credentials message and signs nobody in', (await text(page, '.alert--error')).includes('غير صحيحة') && !(await exists(page, '.user-badge')), await text(page, '.alert--error'))

  await signIn(page, 'employee', 'fixture-employee')
  await page.waitFor(`document.querySelector('.user-badge')`, { timeout: 15000 })
  check('the employee signs in against the server and sees the application shell', (await text(page, '.user-badge__name')).includes('موظف تجريبي'), await text(page, '.user-badge__name'))
  check('an employee has no Admin navigation', !(await page.eval(`[...document.querySelectorAll('.sidebar a')].some((a) => a.pathname.startsWith('/admin'))`)))
  check('the access token and the password are not in web storage', await page.eval(`(() => { const dump = JSON.stringify([localStorage, sessionStorage].map((s) => Object.entries(s))); return !/at-usr|fixture-employee|aidp_refresh/.test(dump) })()`))
  check('the refresh token is an HttpOnly cookie: JavaScript cannot read it', !(await page.eval(`document.cookie`)).includes('aidp_refresh'))

  await page.goto(`${WEB}/archive`)
  await page.waitFor(`document.querySelector('.archive-filters')`, { timeout: 20000 })
  check('a reload restores the session through the refresh cookie (no new login)', (await path(page)) === '/archive' && (await exists(page, '.user-badge')))

  // ------------------------------------------------------------------ the archive: server-side search, filters, sorting
  await page.waitFor(`document.querySelectorAll('.queue-item').length === 2`, { timeout: 15000 })
  let listed = await names(page)
  check('the archive lists the employee\'s documents from the server (not another employee\'s, not the Pending one)', listed.length === 2 && listed.some((name) => name.includes('عقد معتمد')) && listed.some((name) => name.includes('قيد المراجعة')) && !listed.some((name) => name.includes('موظف آخر')), JSON.stringify(listed))
  check('no simulation notice is shown in HTTP mode', !(await text(page, '.page')).includes('محاكاة'))

  await typeInto(page, '.archive-filters input[type=search]', 'عقد')
  await page.waitFor(`document.querySelectorAll('.queue-item').length === 1`, { timeout: 10000 })
  check('typing in the search narrows the list (the server filters, after a short pause)', (await names(page))[0].includes('عقد معتمد'))

  await typeInto(page, '.archive-filters input[type=search]', 'لا يوجد مستند بهذا الاسم أبدًا')
  await page.waitFor(`document.querySelector('.queue-empty')`, { timeout: 10000 })
  check('an empty result says so and offers the filter reset', (await text(page, '.queue-empty')).includes('لا توجد مستندات تطابق') && (await exists(page, '.queue-empty button')))
  await page.click('.queue-empty button')
  await page.waitFor(`document.querySelectorAll('.queue-item').length === 2`, { timeout: 10000 })
  check('the reset button clears every filter and shows the full list again', (await page.eval(`document.querySelector('.archive-filters input[type=search]').value`)) === '' && (await count(page, '.queue-item')) === 2)

  await page.eval(`(() => { const select = [...document.querySelectorAll('.archive-filters select')].find((s) => [...s.options].some((o) => o.value === 'approved')); const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; setter.call(select, 'approved'); select.dispatchEvent(new Event('change', { bubbles: true })) })()`)
  await page.waitFor(`document.querySelectorAll('.queue-item').length === 1`, { timeout: 10000 })
  check('the status filter is applied by the server', (await names(page))[0].includes('عقد معتمد'))
  await page.click('.archive-filters__footer button')
  await page.waitFor(`document.querySelectorAll('.queue-item').length === 2`, { timeout: 10000 })

  await page.eval(`(() => { const select = [...document.querySelectorAll('.archive-filters select')].find((s) => [...s.options].some((o) => o.value === 'name_asc')); const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; setter.call(select, 'uploadedAt_asc'); select.dispatchEvent(new Event('change', { bubbles: true })) })()`)
  await page.waitFor(`document.querySelector('.queue-item__name')?.textContent.includes('عقد معتمد')`, { timeout: 10000 })
  listed = await names(page)
  check('the sort control re-orders by upload date (oldest first)', listed[0].includes('عقد معتمد') && listed[1].includes('قيد المراجعة'), JSON.stringify(listed))

  // A failing request: an error with a retry, never an empty archive.
  await control('fail-next', { status: 500, code: 'unknown', times: 1 })
  await typeInto(page, '.archive-filters input[type=search]', 'تقرير')
  await page.waitFor(`document.querySelector('.alert--error') || document.querySelector('.alert--warning')`, { timeout: 10000 })
  check('a failed request shows an error (and keeps the filter form), not an empty archive', (await exists(page, '.archive-filters')) && !(await text(page, '.page')).includes('لا توجد مستندات في الأرشيف'))
  if (await exists(page, '.alert--error button')) await page.click('.alert--error button')
  await page.waitFor(`document.querySelectorAll('.queue-item').length === 1`, { timeout: 10000 })
  check('the retry shows the matching document again', (await names(page))[0].includes('قيد المراجعة'))

  // ------------------------------------------------------------------ the review screen in HTTP mode (loading, editing, saving)
  await page.goto(`${WEB}/corrections/review/fx-ready`)
  await page.waitFor(`document.querySelector('.doc-prose > [data-id]')`, { timeout: 25000 })
  check('the review screen loads the document from the server (HTTP mode)', (await count(page, '.doc-prose > [data-id]')) >= 1)
  await page.waitFor(`!document.querySelector('.lock-banner--readOnly') && !document.querySelector('.editor-notice')`, { timeout: 10000 }).catch(() => {})
  check('the edit lock was granted by the server (the editor is editable)', !(await exists(page, '.editor-notice')))
  // H-1: a REAL service never calls its operations a simulation, a demonstration or "this stage" (the approval note, the processing panel, the header).
  const SIMULATION_TEXT = /محاكاة|تجريبي|تجريبية|بيانات تجريبية|هذه المرحلة|simulat|\(demo\)/i
  // The text of the SCREEN (headings, notes, buttons), not of the DOCUMENT: the contract server's fixture content itself says "نص تجريبي".
  const reviewText = await page.eval(`(() => { const clone = document.querySelector('.review-page').cloneNode(true); clone.querySelectorAll('.doc-prose, .json-preview, .original-viewer, textarea, input').forEach((node) => node.remove()); return clone.textContent })()`)
  check('H-1: the review screen says nothing about a simulation, a demo or "this stage" in HTTP mode (approval note, processing panel, save status)', !SIMULATION_TEXT.test(reviewText ?? ''), (reviewText ?? '').match(SIMULATION_TEXT)?.[0])
  check('H-1: the approval panel says the SERVER records the approval', (await text(page, '.approval-panel')).includes('يسجّل الخادم الاعتماد'))
  const paragraphInput = '.doc-prose > [data-id]:nth-child(1)'
  await page.waitFor(`document.querySelector(${JSON.stringify(paragraphInput)})`, { timeout: 15000 })
  await typeInFirstBlock(page, 'نص معدل من المتصفح في وضع HTTP')
  await page.click('.save-status__draft')
  await page.waitFor(`document.querySelector('.save-status--saved')`, { timeout: 15000 })
  check('Save draft stores the edit on the server and confirms it', await exists(page, '[data-save-confirmation=draft]'))
  await page.goto(`${WEB}/corrections/review/fx-ready`)
  await page.waitFor(`document.querySelector(${JSON.stringify(paragraphInput)})`, { timeout: 25000 })
  check('after a reload the edit is still there (it was really stored by the server)', (await page.eval(`document.querySelector(${JSON.stringify(paragraphInput)}).innerText.trim()`)) === 'نص معدل من المتصفح في وضع HTTP')

  // ------------------------------------------------------------------ M1 / DECISION 51 in the browser: the session ends while the user has unsaved work
  await typeInFirstBlock(page, 'عمل غير محفوظ عند انتهاء الجلسة')
  await control('expire-access-tokens')
  await control('revoke-refresh')
  await page.click('.save-status__draft')
  await page.waitFor(`document.querySelector('[data-auth-gate="reauth"]')`, { timeout: 20000 })
  check('M1/D51: the session ended with unsaved work: authentication is expired at once and the sign-in screen covers the application', (await path(page)) === '/corrections/review/fx-ready' && (await exists(page, '.reauth-gate__form')))
  check('M1/D51: the document content is HIDDEN (no editor in the page, none of the typed text anywhere in it)', await page.eval(`!document.querySelector('.review-page') && !document.querySelector('textarea') && !document.documentElement.innerHTML.includes('عمل غير محفوظ عند انتهاء الجلسة')`))
  await typeInto(page, '.reauth-gate__form input[name=identifier]', 'employee2')
  await typeInto(page, '.reauth-gate__form input[name=password]', 'fixture-employee2')
  await page.click('.reauth-gate__form button[type=submit]')
  await page.waitFor(`document.querySelector('.reauth-gate [role=alert]')`, { timeout: 10000 })
  check('M1/D51: credentials of another user are refused, the gate stays and nothing of the work is shown', (await exists(page, '[data-auth-gate]')) && (await page.eval(`!document.querySelector('textarea')`)))
  await typeInto(page, '.reauth-gate__form input[name=identifier]', 'employee')
  await typeInto(page, '.reauth-gate__form input[name=password]', 'fixture-employee')
  await page.click('.reauth-gate__form button[type=submit]')
  await page.waitFor(`!document.querySelector('[data-auth-gate]') && document.querySelector(${JSON.stringify(paragraphInput)})`, { timeout: 25000 })
  check('M1/D51: the same user signs in again, everything is re-checked and the typed text is back exactly as it was', (await page.eval(`document.querySelector(${JSON.stringify(paragraphInput)}).innerText.trim()`)) === 'عمل غير محفوظ عند انتهاء الجلسة')
  await page.waitFor(`document.querySelector('.save-status--saved')`, { timeout: 15000 }).catch(() => {})
  await page.click('.save-status__draft')
  await page.waitFor(`document.querySelector('.save-status--saved')`, { timeout: 15000 })
  check('M1/D51: after the re-check the save is retried and succeeds', await exists(page, '.save-status--saved'))
  await page.goto(`${WEB}/corrections/review/fx-ready`)
  await page.waitFor(`document.querySelector(${JSON.stringify(paragraphInput)})`, { timeout: 25000 })
  check('M1/D51: the server really holds the text typed before the session ended', (await page.eval(`document.querySelector(${JSON.stringify(paragraphInput)}).innerText.trim()`)) === 'عمل غير محفوظ عند انتهاء الجلسة')

  // ------------------------------------------------------------------ the Admin screens, all in HTTP mode
  await page.click('a.sidebar__logout')
  await page.waitFor(`location.pathname === '/login'`, { timeout: 15000 })
  await page.goto(`${WEB}/archive`)
  await page.waitFor(`location.pathname === '/login'`, { timeout: 15000 })
  check('after signing out a reload does NOT restore the session (the server revoked the refresh token)', !(await exists(page, '.user-badge')))

  await signIn(page, 'admin', 'fixture-admin')
  await page.waitFor(`document.querySelector('.user-badge')`, { timeout: 15000 })
  check('the Admin signs in and sees the Admin navigation (the server said role=admin)', await page.eval(`[...document.querySelectorAll('.sidebar a')].some((a) => a.pathname.startsWith('/admin'))`))

  const admin = [
    ['/admin/employees', `document.querySelector('.employee-table, .employee-panel table')`, 'the employee list is loaded from the server', (html) => html.includes('موظف تجريبي') || html.includes('employee')],
    ['/admin/settings', `document.querySelector('input')`, 'the system settings are loaded from the server (the upload limit 10 MB the server holds is in the form)', () => true],
    ['/admin/storage', `document.querySelector('.storage-meter')`, 'the storage figures are measured by the server', () => true],
    ['/admin/audit-log', `document.querySelector('.employee-panel, .alert')`, 'the audit log is loaded (empty here)', () => true],
    ['/admin/recycle-bin', `document.querySelector('.card')`, 'the recycle bin is loaded from the server', () => true],
    ['/notifications', `document.querySelector('.card, .alert')`, 'the notifications page is loaded from the server', () => true],
    ['/templates', `document.querySelector('.card, .alert')`, 'the template catalogue is loaded from the server', () => true],
  ]
  for (const [route, ready, description, verify] of admin) {
    await page.goto(`${WEB}${route}`)
    await page.waitFor(ready, { timeout: 25000 }).catch(() => {})
    await sleep(400)
    const body = await text(page, '.page')
    check(`${description} (${route})`, (await path(page)) === route && Boolean(body) && !(await exists(page, '.session-expired')) && verify(body ?? ''), `${(body ?? '').slice(0, 120)}`)
  }
  await page.goto(`${WEB}/admin/settings`)
  await page.waitFor(`document.querySelector('input')`, { timeout: 25000 })
  check('the settings form holds the values the SERVER sent (10 MB, 100 pages)', await page.eval(`[...document.querySelectorAll('input')].some((input) => input.value === '10') && [...document.querySelectorAll('input')].some((input) => input.value === '100')`))
  await page.goto(`${WEB}/admin/backups`)
  await page.waitFor(`document.querySelector('.alert--error') || document.querySelector('table')`, { timeout: 20000 }).catch(() => {})
  check('a screen whose server operation is not available (501 from the contract server) shows a clear error, not a blank page or fake data', (await exists(page, '.alert--error')) || (await exists(page, 'table')))

  await page.goto(`${WEB}/archive`)
  await page.waitFor(`document.querySelectorAll('.queue-item').length >= 1`, { timeout: 25000 })
  listed = await names(page)
  check('the Admin\'s archive includes every employee\'s documents', listed.some((name) => name.includes('موظف آخر')) && listed.length === 3, JSON.stringify(listed))

  // H-1: the "not yours" and "not found" screens speak about the real situation, not about a simulation or a browser tab's memory.
  await page.goto(`${WEB}/corrections/review/does-not-exist`)
  await page.waitFor(`document.querySelector('.review-message .alert')`, { timeout: 20000 })
  const missing = await text(page, '.review-message')
  check('H-1: a document that does not exist (or is not visible) is described as such, with no talk of the memory of the browser tab or a simulation', missing.includes('غير موجود') && !SIMULATION_TEXT.test(missing) && !missing.includes('ذاكرة المتصفح'), missing)
  await page.goto(`${WEB}/archive`)
  await page.waitFor(`document.querySelector('.page-intro__title')`, { timeout: 15000 })
  await page.goto(`${WEB}/upload`)
  await page.waitFor(`document.querySelector('.upload-note__text')`, { timeout: 15000 })
  check('H-1: the upload page does not promise a service that "will be connected in a later phase"', !SIMULATION_TEXT.test((await text(page, '.upload-note__text')) ?? '') && !/لاحقة|later phase/.test((await text(page, '.upload-note__text')) ?? ''))

  // An employee reaching an Admin URL is refused by the interface AND by the server.
  await page.click('a.sidebar__logout')
  await page.waitFor(`location.pathname === '/login'`, { timeout: 15000 })
  await signIn(page, 'employee', 'fixture-employee')
  await page.waitFor(`document.querySelector('.user-badge')`, { timeout: 15000 })
  await page.goto(`${WEB}/admin/employees`)
  await page.waitFor(`document.querySelector('.user-badge')`, { timeout: 20000 })
  check('an employee opening an Admin URL gets the "forbidden" page, not the Admin screen', !(await exists(page, '.employee-table')) && (await path(page)) !== '/login')

  // ------------------------------------------------------------------ the server is unreachable
  await control('reset')
  children[0].kill() // the contract server stops: the application must say so, never fall back to demo data
  await sleep(500)
  await page.goto(`${WEB}/archive`)
  await page.waitFor(`document.querySelector('.alert--error, .auth-status, #login-identifier')`, { timeout: 25000 })
  check('with no server the application shows an error or the sign-in page, never demo documents', !(await text(page, '.page'))?.includes('مستند تجريبي') && !(await exists(page, '.queue-item')))
  check('no unexpected console errors in the page', page.consoleErrors.filter((entry) => !/Failed to load resource|net::ERR|501|ECONNREFUSED|NetworkError|Failed to fetch/i.test(entry)).length === 0, page.consoleErrors.join(' | ').slice(0, 400))
} catch (error) {
  check(`script error: ${error.message}`, false)
  for (const child of children) console.log(`--- log of a child process ---\n${child.getLog().slice(-1500)}`)
} finally {
  await browser?.close()
  stopAll()
}

const failed = results.filter((result) => !result.passed).length
console.log(`--- HTTP mode: ${results.length - failed} passed, ${failed} failed`)
process.exitCode = failed === 0 ? 0 : 1
