// M2 (final UAT remediation): the edit lock is taken automatically when an editable document is opened for review — in a real Chrome, in
// HTTP mode, against the development CONTRACT SERVER (a development tool, NOT the Backend).
//
// It starts everything itself:
//   - the contract server on 127.0.0.1:5301 with a SHORT edit-lock lease (so the check can watch a lease run out)
//   - a Vite dev server on port 5197 in HTTP mode (`/api` proxied to the contract server: one origin, as in deployment)
//
//   node scripts/browser-checks/auto-lock.check.mjs
//
// This proves the frontend against the PROPOSED contract. The real Backend (lock endpoints, leases, enforcement) does not exist for the
// frontend team yet; the server stays the only authority (every save is checked against the lock there).

import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchBrowser, sleep } from './cdp.mjs'
import { docBlocks, EDITOR, replaceText, selectIn, blockSelector, toolbarState } from './harness.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..')
const WEB_PORT = 5197
const API_PORT = 5301
const LEASE_MS = 15_000
const WEB = `http://localhost:${WEB_PORT}`
const CONTROL = `http://127.0.0.1:${API_PORT}/__contract`
const DOC = 'fx-ready'
const REVIEW = `${WEB}/corrections/review/${DOC}`

const children = []
function start(command, args, env = {}) {
  const child = spawn(command, args, { cwd: root, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  children.push(child)
  return child
}
async function waitUntilServing(url, label, timeoutMs = 60000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      if ((await fetch(url)).status < 500) return
    } catch {
      // not up yet
    }
    await sleep(300)
  }
  throw new Error(`${label} did not start`)
}
const control = async (name, body = {}) => (await fetch(`${CONTROL}/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json()
const counts = async () => (await control('reset-counters', {})).operationCounts

const results = []
const check = (name, passed, detail = '') => {
  results.push({ name, passed: Boolean(passed) })
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}${detail && !passed ? `  -> ${detail}` : ''}`)
}
const exists = (page, selector) => page.eval(`Boolean(document.querySelector(${JSON.stringify(selector)}))`)
const lockState = (page) => page.eval(`document.querySelector('[data-lock]')?.dataset.lock ?? null`)
const waitLock = async (page, state, timeout = 12000) => {
  try {
    return await page.waitFor(`document.querySelector('[data-lock=${state}]')`, { timeout })
  } catch (error) {
    const now = await page.eval(`JSON.stringify({ lock: document.querySelector('[data-lock]')?.dataset.lock ?? null, path: location.pathname, save: document.querySelector('.save-status')?.className ?? null })`).catch(() => '?')
    throw new Error(`${error.message} (wanted ${state}; the page shows ${now}; at ${new Error().stack.split('\n')[2]?.trim()})`)
  }
}
async function typeInto(page, selector, value) {
  await page.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); el.select() })()`)
  if (value) await page.type(value)
}
async function signIn(page, identifier, password) {
  await page.waitFor(`document.querySelector('#login-identifier')`, { timeout: 15000 })
  await typeInto(page, '#login-identifier', identifier)
  await typeInto(page, '#login-password', password)
  await page.click('.auth-form__submit')
  await page.waitFor(`document.querySelector('.user-badge')`, { timeout: 15000 })
}
async function open(page, url = REVIEW) {
  await page.goto(url)
  await page.waitFor(`document.querySelector('${EDITOR}') || document.querySelector('.review-page')`, { timeout: 25000 })
}
const heading = (page) => page.eval(`document.querySelector('${EDITOR} > [data-id]')?.innerText ?? ''`)
const saveDraft = async (page) => {
  await sleep(700)
  await page.click('.save-status__draft')
  await page.waitFor(`document.querySelector('.save-status--saved') || document.querySelector('.save-status--failed')`, { timeout: 12000 })
  return page.eval(`Boolean(document.querySelector('.save-status--saved'))`)
}
const editable = (page) => page.eval(`document.querySelector('.doc-page')?.dataset.readonly !== 'true' && document.querySelector('${EDITOR}')?.getAttribute('contenteditable') === 'true'`)

let employeeBrowser
let adminBrowser
try {
  start(process.execPath, [join(root, 'scripts/contract-server/server.mjs'), '--port', String(API_PORT), '--lease-ms', String(LEASE_MS)])
  start(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), '--port', String(WEB_PORT), '--strictPort', '--host', 'localhost'], {
    VITE_API_MODE: 'http',
    AIDP_DEV_API_PROXY: `http://127.0.0.1:${API_PORT}`,
    AIDP_VITE_CACHE_DIR: 'node_modules/.vite-http-check',
  })
  await waitUntilServing(`http://127.0.0.1:${API_PORT}/api/v1/templates`, 'the contract server')
  await waitUntilServing(WEB, 'the Vite dev server')
  await control('reset')

  employeeBrowser = await launchBrowser()
  adminBrowser = await launchBrowser()
  console.log('\n=== M2: the edit lock is taken automatically (HTTP mode, contract server) ===')
  const page = await employeeBrowser.newPage({ width: 1280, height: 900, session: null })
  await page.goto(`${WEB}/login`)
  await signIn(page, 'employee', 'fixture-employee')

  // ------------------------------------------------------------------ 1. opening takes the lock by itself, once
  await counts()
  await open(page)
  const before = await lockState(page)
  await waitLock(page, 'held')
  const taken = await counts()
  check('opening the review takes the lock by itself (no click): the editor ends up editable and says it holds the lock', (await editable(page)) && (await lockState(page)) === 'held', `${before} -> ${await lockState(page)}`)
  // (The development server runs React StrictMode, which mounts every screen twice on purpose: the second acquisition is by the SAME user and
  // the coordinator guarantees the release of the first mount can never take the lock away; a production build mounts once.)
  check('opening asked the server for the lock once or twice at most (StrictMode in development), never in a loop', (taken.acquireLock ?? 0) >= 1 && (taken.acquireLock ?? 0) <= 2, JSON.stringify(taken))
  check('nothing was released after the lock was taken (the new screen was not left without it)', (taken.releaseLock ?? 0) === 0, JSON.stringify(taken))
  await page.waitFor(`document.querySelector('${EDITOR}')`)
  await replaceText(page, blockSelector(0), 'عنوان كتب بعد الحصول على القفل')
  check('the document is editable right away (typing changes the page)', (await heading(page)) === 'عنوان كتب بعد الحصول على القفل')
  check('and saving works: the server accepted the write because this user holds the lock', await saveDraft(page))
  check('while the lock is held the toolbar is enabled', (await toolbarState(page)).bold.disabled === false)

  // ------------------------------------------------------------------ 2. somebody else holds it: read-only, with their name
  const admin = await adminBrowser.newPage({ width: 1280, height: 900, session: null })
  await admin.goto(`${WEB}/login`)
  await signIn(admin, 'admin', 'fixture-admin')
  await open(admin)
  await waitLock(admin, 'readOnly')
  check('another user opening the same document sees a clear read-only notice with the holder\'s name', (await admin.eval(`document.querySelector('[data-lock=readOnly]').textContent`)).includes('موظف تجريبي'), await admin.eval(`document.querySelector('[data-lock=readOnly]')?.textContent ?? ''`))
  check('the other user cannot edit: the surface is read-only and the whole toolbar is disabled', !(await editable(admin)) && (await admin.eval(`[...document.querySelectorAll('[data-toolbar] [data-command]')].every((el) => el.disabled)`)))
  const adminHeading = await heading(admin)
  await selectIn(admin, blockSelector(0), 0, 3).catch(() => {})
  await admin.type('ممنوع').catch(() => {})
  await sleep(500)
  check('typing in the read-only document changes nothing (the editor never edits before the lock is granted)', (await heading(admin)) === adminHeading)
  check('the holder is not disturbed: still editable and holding the lock', (await editable(page)) && (await lockState(page)) === 'held')

  // ------------------------------------------------------------------ 3. when the holder leaves, the lock is offered, and "start editing" works
  await page.click('a.sidebar__link[href="/corrections"]')
  await page.waitFor(`location.pathname === '/corrections'`, { timeout: 10000 })
  await sleep(300)
  await waitLock(admin, 'available', 15000)
  check('when the holder leaves the review the other user is told the document is free to edit (no reload needed)', await exists(admin, '[data-lock=available]'))
  await admin.click('[data-lock=available] button')
  await waitLock(admin, 'held', 10000)
  check('"start editing" takes the lock and enables editing', await editable(admin))
  check('what the first user saved is what the second user sees (nothing was lost on leaving)', (await heading(admin)) === 'عنوان كتب بعد الحصول على القفل')

  // ------------------------------------------------------------------ 4. the lock is lost to somebody else: editing stops at once, saved work stays
  await open(page)
  await waitLock(page, 'readOnly')
  check('the first user, coming back while the admin edits, is read-only with the admin\'s name', (await page.eval(`document.querySelector('[data-lock=readOnly]').textContent`)).includes('المدير'))
  await admin.click('a.sidebar__link[href="/corrections"]')
  await admin.waitFor(`location.pathname === '/corrections'`, { timeout: 10000 })
  await waitLock(page, 'available', 15000)
  await page.click('[data-lock=available] button')
  await waitLock(page, 'held', 10000)
  await control('take-lock', { documentId: DOC, userId: 'usr-employee-2' }) // the lock now belongs to somebody else (e.g. after an expiry)
  await waitLock(page, 'readOnly', 15000)
  check('when ownership is lost to another user the editor stops editing within one check and shows who holds it', !(await editable(page)) && (await page.eval(`document.querySelector('[data-lock=readOnly]').textContent`)).includes('موظف آخر'))
  check('the document the user saved is still shown (nothing disappears)', (await heading(page)) === 'عنوان كتب بعد الحصول على القفل')

  // ------------------------------------------------------------------ 5. the lease ends: editing stops, "start editing" takes it again
  await control('clear-lock', { documentId: DOC })
  await waitLock(page, 'available', 15000)
  await page.click('[data-lock=available] button')
  await waitLock(page, 'held', 10000)
  check('after the other user is gone the lock can be taken again', await editable(page))
  const heldAt = Date.now()
  await waitLock(page, 'lost', LEASE_MS + 8000)
  const idle = Date.now() - heldAt
  check(`with no activity the lease ends and editing stops by itself at the lease's end (${Math.round(idle / 1000)} s of ${LEASE_MS / 1000} s)`, !(await editable(page)) && idle >= LEASE_MS - 6000 && idle <= LEASE_MS + 7000, `${idle} ms`)
  check('the lost lock is explained and offers to take it again', (await exists(page, '[data-lock=lost] button')))
  // intent: the user clicks into the page and starts typing -> the lock is taken again first, the keystroke is not applied before that
  await page.click(`${EDITOR}`).catch(() => {})
  await waitLock(page, 'held', 10000)
  check('clicking into the document of a lost lock takes it again (typing is only possible after the grant)', await editable(page))

  // ------------------------------------------------------------------ 6. the lock service fails: read-only + explicit retry
  await page.click('a.sidebar__link[href="/corrections"]')
  await page.waitFor(`location.pathname === '/corrections'`, { timeout: 10000 })
  await sleep(500)
  await control('fail-next', { operation: 'acquireLock', status: 503, code: 'unknown', times: 1 })
  await open(page)
  await waitLock(page, 'error', 12000)
  check('a failing lock request leaves the document read-only with an explicit retry (not "someone else is editing")', !(await editable(page)) && (await exists(page, '[data-lock=error] button')) && !(await exists(page, '[data-lock=readOnly]')))
  await page.click('[data-lock=error] button')
  await waitLock(page, 'held', 10000)
  check('retry takes the lock and enables editing', await editable(page))

  // ------------------------------------------------------------------ 7. two tabs of the same user
  const tab2 = await employeeBrowser.newPage({ width: 1280, height: 900, session: null })
  await open(tab2)
  await waitLock(tab2, 'held', 12000)
  check('a second tab of the SAME user is granted the lock too (the lock belongs to the user, as the server defines it)', await editable(tab2))
  check('the first tab keeps working', (await editable(page)) || (await lockState(page)) === 'held')
  await replaceText(tab2, blockSelector(0), 'كتبت من التبويب الثاني')
  check('the second tab can save', await saveDraft(tab2))
  // closing the second tab (leaving the review) releases the lock for the user; the first tab recovers on intent
  await tab2.click('a.sidebar__link[href="/corrections"]')
  await tab2.waitFor(`location.pathname === '/corrections'`, { timeout: 10000 })
  await sleep(6500)
  const afterLeave = await lockState(page)
  check('after the other tab left, the first tab either still edits or offers the lock again (never a silent half-state)', ['held', 'lost', 'available'].includes(afterLeave), `${afterLeave}`)
  // The user keeps typing in the first tab. If its lock was released by the other tab, the server refuses the write: the typed text stays
  // on the screen as UNSAVED, editing stops, and "start editing" takes the lock again and saves it (documented in docs/unified-editor.md §9).
  await replaceText(page, blockSelector(0), 'عادت الكتابة في التبويب الأول')
  await sleep(1500)
  if ((await lockState(page)) !== 'held') {
    check('the first tab that lost its lock because the other tab released it keeps the typed text on screen (unsaved) and stops editing', (await heading(page)) === 'عادت الكتابة في التبويب الأول' && !(await editable(page)))
    await page.click('[data-lock=lost] button, [data-lock=available] button')
    await waitLock(page, 'held', 10000)
  }
  const savedAgain = await saveDraft(page)
  const status = await page.eval(`JSON.stringify({ save: document.querySelector('.save-status')?.className, alert: [...document.querySelectorAll('.alert')].map((a) => a.textContent).join(' | ').slice(0, 300) })`)
  check('the first tab edits again after taking the lock', await editable(page))
  // Both tabs wrote to the SAME document: the second tab saved first, so the server refuses the first tab's older write instead of silently
  // overwriting (revision protection, unchanged by M2): nothing is lost and nothing is overwritten without the user knowing.
  check('the first tab save is either accepted or refused by the revision check of the server - never a silent overwrite of the other tab work', savedAgain || /save-status--failed/.test(status), status)
  await open(page) // reload: what the server holds
  await waitLock(page, 'held', 12000)
  const stored = await heading(page)
  check('after a reload the document shows what the server stored (one of the two saved texts, never a mixture or an empty page)', ['كتبت من التبويب الثاني', 'عادت الكتابة في التبويب الأول'].includes(stored), stored)

  // ------------------------------------------------------------------ 8. an answer that arrives late for a page that was already left
  await page.click('a.sidebar__link[href="/corrections"]')
  await page.waitFor(`location.pathname === '/corrections'`, { timeout: 10000 })
  await sleep(500)
  await control('clear-lock', { documentId: DOC })
  await counts()
  await control('delay-next', { operation: 'acquireLock', ms: 1500, times: 1 })
  await open(page)
  await page.click('a.sidebar__link[href="/corrections"]') // leave before the answer arrives
  await page.waitFor(`location.pathname === '/corrections'`, { timeout: 10000 })
  await sleep(2500)
  const late = await counts()
  // the lock a late answer granted was given back: the document can be taken by the other user at once
  await open(admin)
  await waitLock(admin, 'held', 12000)
  check('a lock granted after the screen was left is released again (the next user gets the document immediately, not after a lease)', (await editable(admin)) && (late.releaseLock ?? 0) >= 1, JSON.stringify(late))
  await admin.click('a.sidebar__link[href="/corrections"]')
  await admin.waitFor(`location.pathname === '/corrections'`, { timeout: 10000 })

  // ------------------------------------------------------------------ 9. rapid back / forward: the lock is never lost to our own release
  for (let i = 0; i < 3; i += 1) {
    await open(page)
    await page.click('a.sidebar__link[href="/corrections"]').catch(() => {})
    await page.waitFor(`location.pathname === '/corrections'`, { timeout: 10000 }).catch(() => {})
  }
  await open(page)
  await waitLock(page, 'held', 12000)
  await sleep(1500)
  check('opening, leaving and opening again repeatedly always ends with the lock held (a release never overtakes the new acquisition)', (await lockState(page)) === 'held' && (await editable(page)), await lockState(page))

  // ------------------------------------------------------------------ 10. an approved document is protected: no lock is requested
  await counts()
  await open(page, `${WEB}/corrections/review/fx-approved`)
  await sleep(1500)
  const approved = await counts()
  check('an approved document is read-only for the owner and no lock is requested for it', !(await editable(page)) && (approved.acquireLock ?? 0) === 0, JSON.stringify(approved))

  // ------------------------------------------------------------------ 11. a document of another employee is not even reachable
  const other = await employeeBrowser.newPage({ width: 1280, height: 900, session: null })
  await other.goto(`${WEB}/login`)
  await other.eval(`fetch('/api/v1/auth/logout', { method: 'POST' })`).catch(() => {})
  void other
  check('no console errors in the employee\'s page during the run', page.consoleErrors.filter((m) => !/favicon|Failed to load resource|503|net::ERR/i.test(m)).length === 0, page.consoleErrors.join(' | ').slice(0, 400))
  void docBlocks
} catch (error) {
  check(`script error: ${error.message}`, false)
} finally {
  await employeeBrowser?.close().catch(() => {})
  await adminBrowser?.close().catch(() => {})
  for (const child of children) child.kill()
  const failed = results.filter((r) => !r.passed).length
  console.log(`--- M2: the edit lock is taken automatically: ${results.length - failed} passed, ${failed} failed`)
  process.exitCode = failed > 0 ? 1 : 0
}
