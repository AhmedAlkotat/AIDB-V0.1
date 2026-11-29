// Browser check: cross-tab logout and Decision 51 in a REAL browser with TWO tabs of the same profile (same origin, same cookies, the
// real BroadcastChannel), against the PRODUCTION build in HTTP mode and the development contract server (a test tool, NOT the Backend).
//
//   npm run build
//   node scripts/browser-checks/cross-tab.check.mjs
//
// Covers: logout propagation, no duplicate logout request, protected screens unreachable afterwards, Decision 51 for a tab with unsaved
// edits (content hidden, edits preserved in memory only, same user only, revalidation, save arrives), nothing in web storage, and
// session isolation (a tab never silently becomes another user when the shared refresh cookie changes owner).
//
// Not claimed: a logout reaching another browser, profile or device (BroadcastChannel cannot), or any real-Backend behaviour.

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchBrowser, sleep } from './cdp.mjs'
import { startStaticServer } from './static-server.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const PORT = 5195
const API_PORT = 5304
const BASE = `http://127.0.0.1:${PORT}`
const API = `http://127.0.0.1:${API_PORT}/api/v1`
const CONTROL = `http://127.0.0.1:${API_PORT}/__contract`
const SECRET = 'نص-لم-يُحفظ-بعد-٧٣١'
const results = []
const check = (name, passed, detail = '') => {
  results.push({ name, passed: Boolean(passed) })
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}${detail && !passed ? `  -> ${detail}` : ''}`)
}
const control = (name, body = {}) => fetch(`${CONTROL}/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

let contract
let server
let browser
try {
  if (!existsSync(join(root, 'dist', 'index.html'))) throw new Error('dist/ is missing: run `npm run build` first')
  contract = spawn(process.execPath, [join(root, 'scripts/contract-server/server.mjs'), '--port', String(API_PORT)], { cwd: root, stdio: 'ignore', windowsHide: true })
  for (const begin = Date.now(); ; await sleep(200)) {
    try {
      if ((await fetch(`${API}/templates`)).status < 500) break
    } catch {
      // not up yet
    }
    if (Date.now() - begin > 20000) throw new Error('the contract server did not start')
  }
  server = await startStaticServer({ dir: join(root, 'dist'), port: PORT, apiTarget: `http://127.0.0.1:${API_PORT}` })
  browser = await launchBrowser()

  const loginApi = async (identifier, password) => (await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier, password }) })).json()).accessToken
  const serverParagraph = async () => {
    const token = await loginApi('employee', 'fixture-employee')
    const record = await (await fetch(`${API}/documents/fx-ready`, { headers: { Authorization: `Bearer ${token}` } })).json()
    return record.snapshot.pages[0].elements.find((element) => element.type === 'paragraph').content.text
  }
  const hitsOf = (method, path) => server.hits.filter((hit) => hit.method === method && hit.path === path).length

  async function openTab() {
    const tab = await browser.newPage({ width: 1280, height: 900, session: null })
    return tab
  }
  async function signIn(tab, identifier, password) {
    await tab.goto(`${BASE}/login`)
    await tab.waitFor(`document.querySelector('#login-identifier') || document.querySelector('.user-badge')`, { timeout: 20000 })
    if (await tab.eval(`Boolean(document.querySelector('.user-badge'))`)) return
    await tab.eval(`(() => { const el = document.querySelector('#login-identifier'); el.focus(); el.select() })()`)
    await tab.type(identifier)
    await tab.eval(`(() => { const el = document.querySelector('#login-password'); el.focus(); el.select() })()`)
    await tab.type(password)
    await tab.click('.auth-form__submit')
    await tab.waitFor(`document.querySelector('.user-badge')`, { timeout: 20000 })
  }
  const pathOf = (tab) => tab.eval(`location.pathname`)

  // ================================================================== 1. logout propagation, no unsaved work
  console.log('\n=== 1. Logout in one tab ends the other tab (no unsaved work) ===')
  const a = await openTab()
  const b = await openTab()
  await signIn(a, 'employee', 'fixture-employee')
  await signIn(b, 'employee', 'fixture-employee')
  await b.goto(`${BASE}/archive`)
  await b.waitFor(`document.querySelector('.queue-item__name')`, { timeout: 20000 })
  check('both tabs are signed in as the same employee (the shared refresh cookie)', (await a.eval(`Boolean(document.querySelector('.user-badge'))`)) && (await b.eval(`Boolean(document.querySelector('.user-badge'))`)))
  const logoutsBefore = hitsOf('POST', '/api/v1/auth/logout')
  await a.click('a.sidebar__logout')
  await a.waitFor(`location.pathname === '/login'`, { timeout: 15000 })
  await b.waitFor(`location.pathname === '/login'`, { timeout: 10000 }).catch(() => {})
  check('tab B left its protected screen for the login page WITHOUT any action and without a reload', (await pathOf(b)) === '/login')
  check('tab B explains why in Arabic (signed out in another tab)', (await b.eval(`document.body.innerText.includes('سُجّل الخروج من تبويب آخر')`)))
  check('the server was asked to log out ONCE (the tab that logged out); tab B made no logout request of its own', hitsOf('POST', '/api/v1/auth/logout') - logoutsBefore === 1, String(hitsOf('POST', '/api/v1/auth/logout') - logoutsBefore))
  await b.goto(`${BASE}/archive`)
  await sleep(600)
  check('tab B cannot open a protected screen any more (it is sent to the login page)', (await pathOf(b)) === '/login' && !(await b.eval(`Boolean(document.querySelector('.queue-item'))`)))
  check('the revoked refresh cookie cannot restore a session in a brand-new tab either (server-side revocation, not only the signal)', await (async () => {
    const fresh = await openTab()
    await fresh.goto(`${BASE}/archive`)
    await sleep(800)
    return (await pathOf(fresh)) === '/login'
  })())

  // ================================================================== 2. Decision 51 in tab B (unsaved edits)
  console.log('\n=== 2. A tab with UNSAVED edits: Decision 51 ===')
  await control('reset')
  await signIn(a, 'employee', 'fixture-employee')
  await b.goto(`${BASE}/corrections/review/fx-ready`)
  await b.waitFor(`document.querySelector('textarea.editor-input, input.editor-input')`, { timeout: 30000 })
  await sleep(500)
  await control('fail-next', { status: 500, code: 'unknown', times: 1000 }) // tab B's saves fail, so its edit stays unsaved
  await b.eval(`(() => { const el = document.querySelector('textarea.editor-input'); el.focus(); el.select() })()`)
  await b.type(SECRET)
  await b.eval(`document.activeElement.blur()`)
  await b.waitFor(`document.body.innerText.includes('${SECRET}') || [...document.querySelectorAll('textarea')].some((el) => el.value.includes('${SECRET}'))`, { timeout: 5000 })
  await sleep(1500)
  check('the edit is on screen and NOT saved (the save failed)', (await serverParagraph().catch(() => '')) !== SECRET && (await b.eval(`[...document.querySelectorAll('textarea')].some((el) => el.value === '${SECRET}')`)))

  await a.click('a.sidebar__logout')
  await a.waitFor(`location.pathname === '/login'`, { timeout: 15000 })
  await b.waitFor(`document.querySelector('[data-auth-gate]')`, { timeout: 10000 }).catch(() => {})
  check('tab B shows the Arabic re-authentication screen (alertdialog) instead of the document', await b.eval(`Boolean(document.querySelector('[data-auth-gate="reauth"][role="alertdialog"]')) && document.body.innerText.includes('أُخفي محتوى المستند')`))
  check('NO document content is visible or present: the editor is not in the DOM and the typed text is nowhere in the page', await b.eval(`!document.querySelector('.review-page') && !document.querySelector('textarea, input.editor-input') && !document.documentElement.innerHTML.includes('${SECRET}')`))
  check('the whole interface behind the gate is hidden and inert', await b.eval(`(() => { const shell = document.querySelector('.app-shell'); return Boolean(shell) && shell.hidden && shell.inert && getComputedStyle(shell).display === 'none' })()`))
  check('the screen states the memory-only preservation and the reload limit', await b.eval(`document.body.innerText.includes('ذاكرة هذا التبويب فقط') && document.body.innerText.includes('فستضيع هذه التعديلات')`))
  const storage = await b.eval(`(async () => { const databases = (await indexedDB.databases?.()) ?? []; return JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage }, databases: databases.map((db) => db.name) }) })()`)
  check('the preserved edit is NOT in localStorage, sessionStorage or IndexedDB', !storage.includes(SECRET) && !storage.includes('"databases":["'), storage.slice(0, 200))
  check('no cross-tab message carried content: tab A (the sender) shows nothing of it either', await a.eval(`!document.documentElement.innerHTML.includes('${SECRET}')`))

  // another user cannot take over
  await b.eval(`(() => { const el = document.querySelector('.reauth-gate input[name=identifier]'); el.focus(); el.select() })()`)
  await b.type('employee2')
  await b.eval(`(() => { const el = document.querySelector('.reauth-gate input[name=password]'); el.focus(); el.select() })()`)
  await b.type('fixture-employee2')
  await b.click('.reauth-gate button[type=submit]')
  await b.waitFor(`document.body.innerText.includes('هذه ليست بيانات المستخدم الذي بدأ هذا العمل')`, { timeout: 15000 }).catch(() => {})
  check('a DIFFERENT user is refused with the Arabic mismatch message and the gate stays', await b.eval(`document.body.innerText.includes('هذه ليست بيانات المستخدم الذي بدأ هذا العمل') && Boolean(document.querySelector('[data-auth-gate]'))`))
  check('the different user\'s session did not stay open in tab A or the cookie jar: a brand-new tab is not signed in', await (async () => {
    const fresh = await openTab()
    await fresh.goto(`${BASE}/archive`)
    await sleep(800)
    return (await pathOf(fresh)) === '/login'
  })())

  // wrong password keeps the gate
  await b.eval(`(() => { const el = document.querySelector('.reauth-gate input[name=identifier]'); el.focus(); el.select() })()`)
  await b.type('employee')
  await b.eval(`(() => { const el = document.querySelector('.reauth-gate input[name=password]'); el.focus(); el.select() })()`)
  await b.type('wrong-password')
  await b.click('.reauth-gate button[type=submit]')
  await b.waitFor(`document.body.innerText.includes('اسم المستخدم أو كلمة المرور غير صحيحة')`, { timeout: 15000 }).catch(() => {})
  check('a wrong password keeps the gate, says so in Arabic and clears the password field', await b.eval(`document.body.innerText.includes('اسم المستخدم أو كلمة المرور غير صحيحة') && document.querySelector('.reauth-gate input[name=password]').value === ''`))

  // the same user recovers; the save then arrives
  await control('fail-next', { times: 0 }) // let exactly one more protected request fail and clear the simulated failure
  await fetch(`${API}/templates`, { headers: { Authorization: `Bearer ${await loginApi('employee', 'fixture-employee')}` } })
  await b.eval(`(() => { const el = document.querySelector('.reauth-gate input[name=identifier]'); el.focus(); el.select() })()`)
  await b.type('employee')
  await b.eval(`(() => { const el = document.querySelector('.reauth-gate input[name=password]'); el.focus(); el.select() })()`)
  await b.type('fixture-employee')
  await b.click('.reauth-gate button[type=submit]')
  await b.waitFor(`!document.querySelector('[data-auth-gate]') && document.querySelector('.review-page')`, { timeout: 25000 }).catch(() => {})
  check('the SAME user signs in again: the gate goes away and the review page is back', await b.eval(`!document.querySelector('[data-auth-gate]') && Boolean(document.querySelector('.review-page'))`))
  check('the preserved edit is still in the editor, exactly as typed', await b.eval(`[...document.querySelectorAll('textarea')].some((el) => el.value === '${SECRET}')`))
  for (const begin = Date.now(); Date.now() - begin < 12000 && (await serverParagraph().catch(() => '')) !== SECRET; await sleep(500));
  check('after the re-check the save was retried and the edit REACHED the server', (await serverParagraph().catch(() => '')) === SECRET)

  // ================================================================== 3. Session isolation
  console.log('\n=== 3. Session isolation: a tab never silently becomes another user ===')
  await control('reset')
  await signIn(a, 'employee', 'fixture-employee')
  await b.goto(`${BASE}/archive`)
  await b.waitFor(`document.querySelector('.queue-item__name') || location.pathname === '/login'`, { timeout: 20000 })
  await control('revoke-refresh') // the cookie dies; tab A still holds its access token in memory
  await b.goto(`${BASE}/login`)
  await b.waitFor(`document.querySelector('#login-identifier')`, { timeout: 15000 })
  await signIn(b, 'employee2', 'fixture-employee2') // the shared cookie now belongs to employee2
  const badgeB = await b.eval(`document.querySelector('.user-badge').textContent`)
  check('tab B is employee2 (another user in the same browser)', badgeB.includes('آخر'), badgeB)
  await control('expire-access-tokens') // tab A's access token expires: its silent refresh would now answer with employee2's session
  // In-app navigation (NOT a reload: a reload restores whoever owns the browser's cookie, as any cookie session does) makes tab A call
  // the server with its expired token; the silent refresh would answer with employee2's session.
  await a.click('a.sidebar__link[href="/archive"]')
  await a.waitFor(`location.pathname === '/login' || document.querySelector('[data-auth-gate]')`, { timeout: 15000 }).catch(() => {})
  const badgeA = await a.eval(`document.querySelector('.user-badge')?.textContent ?? ''`)
  check('tab A did NOT continue as employee2: it ended its session (login page) and shows no employee2 name or data', (await pathOf(a)) === '/login' && !badgeA.includes('آخر') && !(await a.eval(`document.body.innerText.includes('موظف آخر')`)), `${await pathOf(a)} ${badgeA}`)
  check('tab A says its session ended (Arabic message), it was not silently replaced', await a.eval(`document.body.innerText.includes('انتهت جلستك')`))
} catch (error) {
  check(`script error: ${error.stack ?? error.message}`, false)
} finally {
  await browser?.close()
  await server?.close()
  contract?.kill()
}

const failed = results.filter((result) => !result.passed).length
console.log(`--- cross-tab: ${results.length - failed} passed, ${failed} failed`)
process.exitCode = failed === 0 ? 0 : 1
