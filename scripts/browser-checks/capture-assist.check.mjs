// Browser check (Batch 1): the page checks (document validation, quality and readability) and the offline capture policy, driven through
// the institutional capture station in a REAL Chrome/Edge, on the PRODUCTION build, against the development CONTRACT SERVER.
//
//   npm run build
//   node scripts/browser-checks/capture-assist.check.mjs
//
// EVERYTHING SERVER-SIDE HERE IS SIMULATED: the contract server answers with SCRIPTED outcomes (`POST /__contract/capture-assist`), it
// never looks at the pixels, and every answer is labelled `evaluatedBy: simulation`. Chrome's own fake camera feeds the dialog (the page
// editor starts from default corners: the boundary detector is not what is tested here). A pass is NOT a test with a real AI model,
// a real network policy or a physical phone (deferred by the project owner).
//
// What it checks, in one capture session: a confirmed non-document is rejected (and cannot be kept; the draft survives); an UNAVAILABLE
// validation is retryable and never a rejection; an UNCERTAIN result waits for the employee; low quality lists its issues and may be kept;
// a DIFFICULT-TO-READ page continues to manual processing and is flagged on the review and on the station; a policy that turns
// "Internet available" mid-session refuses the next page check without losing the page; the document is generated; a refused submission
// (policy) keeps the document; after the policy is confirmed again the SAME document is submitted once; zero CSP violations and no request to
// another host.

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchBrowser, sleep } from './cdp.mjs'
import { startStaticServer } from './static-server.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const PORT = 5196
const API_PORT = 5309
const BASE = `http://localhost:${PORT}`
const API = `http://127.0.0.1:${API_PORT}/api/v1`
const CONTROL = `http://127.0.0.1:${API_PORT}/__contract`

const STRICT_CSP = ["default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' blob: data:", "font-src 'self'", "connect-src 'self' blob:", "worker-src 'self' blob:", "manifest-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'"].join('; ')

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
const script = (scenario) => fetch(`${CONTROL}/capture-assist`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(scenario) })
const typeInto = async (page, selector, text) => {
  await page.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); el.select() })()`)
  await page.type(text)
}
const text = (page, selector) => page.eval(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`)
const actions = (page) => page.eval(`[...document.querySelectorAll('.page-check__actions [data-action]')].map((button) => button.dataset.action)`)
const act = (page, name) => page.eval(`document.querySelector('.page-check__actions [data-action="${name}"]').click()`)
const pageCount = (page) => page.eval(`document.querySelector('.capture-dialog__count')?.textContent ?? ''`)
const cameraReady = `document.querySelector('.capture-shutter') && !document.querySelector('.capture-shutter').disabled && document.querySelector('.capture-camera__video')?.readyState >= 2`
const waitCheck = (page, selector = '.page-check[data-check]:not([data-check="validating"]):not([data-check="assessing"])') => page.waitFor(`document.querySelector(${JSON.stringify(selector)})`, { timeout: 20000 })

// Captures one frame and saves it (the editor opens with usable default corners); the page check view follows.
async function captureAndSave(page) {
  await page.waitFor(cameraReady, { timeout: 20000 })
  await page.click('.capture-shutter')
  await page.waitFor(`document.querySelector('.page-editor')`, { timeout: 20000 })
  await page.eval(`document.querySelector('.page-editor__actions .button--primary').click()`)
  await page.waitFor(`document.querySelector('.page-check')`, { timeout: 30000 })
}
const saveAgainFromEditor = async (page) => {
  await page.waitFor(`document.querySelector('.page-editor')`, { timeout: 10000 })
  await page.eval(`document.querySelector('.page-editor__actions .button--primary').click()`)
}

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
  server = await startStaticServer({ dir: join(root, 'dist'), port: PORT, apiTarget: `http://127.0.0.1:${API_PORT}`, headers: { 'Content-Security-Policy': STRICT_CSP } })
  browser = await launchBrowser({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] })
  console.log('\n=== Batch 1: page checks and the offline capture policy (SIMULATED server outcomes, production build, strict CSP, Internet blocked) ===')

  const page = await browser.newPage({ width: 1280, height: 900, session: null })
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

  // the Admin's part: a device WITHOUT an assignment (any employee may sign in) and its code
  const login = await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: 'admin', password: 'fixture-admin' }) })).json()
  const issued = await (await fetch(`${API}/capture-devices`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${login.accessToken}` }, body: JSON.stringify({ label: 'هاتف الاستقبال' }) })).json()
  await page.goto(`${BASE}/capture-station`)
  await page.waitFor(`document.querySelector('#station-enroll-code')`, { timeout: 20000 })
  await typeInto(page, '#station-enroll-code', issued.enrollment.code)
  await page.click('.auth-form__submit')
  await page.waitFor(`document.querySelector('#station-identifier')`, { timeout: 20000 })
  await typeInto(page, '#station-identifier', 'employee2')
  await typeInto(page, '#station-password', 'fixture-employee2')
  await page.click('.auth-form__submit')
  await page.waitFor(`document.querySelector('.station-capture-button:not([disabled])')`, { timeout: 20000 })
  check('capture is enabled once the server confirms the policy (the policy is asked after sign-in)', server.hits.some((hit) => hit.method === 'GET' && hit.path.endsWith('/capture-station/policy')))
  check('a device with NO assignment lets any active employee sign in (Decision 53 unchanged)', (await text(page, '.station-header')).includes('موظف'), await text(page, '.station-header'))

  await page.click('.station-capture-button')
  await page.waitFor(`document.querySelector('dialog.capture-dialog[open]')`, { timeout: 20000 })
  check('the dialog tells the employee that a page is sent to the institutional server for checking only', (await text(page, '.capture-dialog__privacy')).includes('تُرسل كل صفحة مؤقتًا إلى خادم المؤسسة المحلي للفحص فقط'))

  // ---- 1. a confirmed non-document is rejected; it cannot be kept; the page is not lost
  await script({ validation: ['nonDocument', 'document'] })
  await captureAndSave(page)
  await waitCheck(page)
  check('a CONFIRMED non-document is rejected with a clear Arabic message', (await text(page, '.page-check')).includes('الصورة ليست مستندًا') && (await text(page, '.page-check')).includes('لم تُضف إلى الصفحات'))
  check('...and the only actions are recapture and edit (it cannot be kept)', JSON.stringify(await actions(page)) === '["recapture","edit"]', JSON.stringify(await actions(page)))
  check('...and no page was added', (await pageCount(page)).includes('0') || (await pageCount(page)).includes('٠'), await pageCount(page))
  await act(page, 'edit')
  await page.waitFor(`document.querySelector('.page-editor')`, { timeout: 10000 })
  check('"edit" returns to the SAME draft (the crop may have been wrong); nothing was discarded', await page.eval(`Boolean(document.querySelector('.corner-editor'))`))
  await saveAgainFromEditor(page)
  await page.waitFor(cameraReady, { timeout: 30000 })
  check('after the page is classified as a document and its quality is acceptable it is added automatically (count 1)', (await pageCount(page)).match(/[1١]/) !== null, await pageCount(page))

  // ---- 2. validation unavailable: not a rejection; retry works
  await script({ validation: ['unavailable', 'document'], quality: ['acceptable'] })
  await captureAndSave(page)
  await waitCheck(page)
  const failedText = await text(page, '.page-check')
  check('validation UNAVAILABLE is "could not be checked", explicitly not a rejection, and the page is kept', failedText.includes('تعذّر فحص الصورة') && failedText.includes('لا يعني ذلك أن الصورة مرفوضة') && failedText.includes('خدمة الفحص غير متاحة'), failedText)
  check('...with retry, recapture and edit', JSON.stringify(await actions(page)) === '["retry","keepUnchecked","recapture","edit"]', JSON.stringify(await actions(page)))
  await act(page, 'retry')
  await page.waitFor(cameraReady, { timeout: 30000 })
  check('the retry succeeds and the page joins the document (count 2)', (await pageCount(page)).match(/[2٢]/) !== null, await pageCount(page))

  // ---- 3. uncertain: the employee decides
  await script({ validation: ['uncertain'], quality: ['acceptable'] })
  await captureAndSave(page)
  await waitCheck(page)
  check('an UNCERTAIN result is not a rejection: confirm, check again, recapture or edit', (await text(page, '.page-check')).includes('تعذّر الجزم') && JSON.stringify(await actions(page)) === '["confirmDocument","retry","recapture","edit"]', JSON.stringify(await actions(page)))
  await act(page, 'confirmDocument')
  await page.waitFor(cameraReady, { timeout: 30000 })
  check('after the employee confirms it, the page is added (count 3)', (await pageCount(page)).match(/[3٣]/) !== null, await pageCount(page))

  // ---- 4. low quality: issues listed; keeping is allowed
  await script({ validation: ['document'], quality: [{ outcome: 'lowQuality', issues: ['glare', 'lowResolution'] }] })
  await captureAndSave(page)
  await waitCheck(page)
  const lowText = await text(page, '.page-check')
  check('LOW QUALITY lists the problems in Arabic and recommends recapture first', lowText.includes('جودة الصورة منخفضة') && lowText.includes('انعكاس ضوء زائد') && lowText.includes('دقة الصورة منخفضة') && JSON.stringify(await actions(page)) === '["recapture","keep","edit"]', lowText)
  await act(page, 'recapture')
  await page.waitFor(cameraReady, { timeout: 30000 })
  check('recapture reopens the camera for a NEW photo; the low-quality one was not added (count stays 3)', (await pageCount(page)).match(/[3٣]/) !== null, await pageCount(page))
  await script({ validation: ['document'], quality: ['difficultToRead'] })
  // ---- 5. difficult to read: a valid document, never rejected, flagged for manual processing
  await captureAndSave(page)
  await waitCheck(page)
  const hardText = await text(page, '.page-check')
  check('DIFFICULT TO READ is a valid document (not an error) that continues to manual review and correction', hardText.includes('المستند صعب القراءة') && hardText.includes('ولن يُرفض') && hardText.includes('المراجعة والتصحيح اليدوي') && !(await page.eval(`Boolean(document.querySelector('.page-check .alert--error'))`)), hardText)
  await act(page, 'keep')
  await page.waitFor(`document.querySelector('.capture-shutter')`, { timeout: 20000 })
  check('the hard-to-read page was kept (count 4)', (await pageCount(page)).match(/[4٤]/) !== null, await pageCount(page))

  // ---- 6. the policy changes during the session: Internet became available
  await script({ validation: ['document'], quality: ['acceptable'], policy: ['internetAvailable'] })
  await captureAndSave(page)
  await waitCheck(page)
  const policyText = await text(page, '.page-check')
  check('when the server refuses a page check because Internet is available the page is NOT lost: "blocked", with its reason', policyText.includes('تعذّر فحص الصفحة الآن') && policyText.includes('صفحتك محفوظة ولم تُفقد') && JSON.stringify(await actions(page)) === '["recheckPolicy","edit"]', policyText)
  await act(page, 'recheckPolicy')
  await sleep(600)
  check('checking the policy again while it is still prohibited stays blocked (no page is sent)', await page.eval(`Boolean(document.querySelector('.page-check[data-check="blocked"]'))`))
  await script({ validation: ['document'], quality: ['acceptable'], policy: ['permitted'] })
  await act(page, 'recheckPolicy')
  await page.waitFor(cameraReady, { timeout: 30000 })
  check('once the server confirms the policy again the SAME page is checked and added (count 5)', (await pageCount(page)).match(/[5٥]/) !== null, await pageCount(page))

  // ---- 5b. APPROVED fallback: validation cannot complete -> the employee may continue UNCHECKED after an explicit warning
  await script({ validation: ['unavailable'], quality: ['acceptable'], policy: ['permitted'] })
  await captureAndSave(page)
  await waitCheck(page)
  await act(page, 'keepUnchecked')
  await page.waitFor(`document.querySelector('[data-action="confirmUnchecked"]')`, { timeout: 5000 })
  const warningText = await text(page, '.page-check')
  check('asking to continue unchecked first shows a clear Arabic warning (not validated, human review, on the employee’s responsibility)', warningText.includes('لم يتحقق النظام من أن هذه الصورة مستند') && warningText.includes('مراجعة بشرية') && warningText.includes('على مسؤوليتك'), warningText)
  check('...and nothing was added yet (count stays 5)', (await pageCount(page)).match(/[5٥]/) !== null, await pageCount(page))
  await page.eval(`document.querySelector('[data-action="cancelUnchecked"]').click()`)
  await sleep(200)
  check('going back closes the warning and keeps the page waiting', !(await page.eval(`Boolean(document.querySelector('[data-action="confirmUnchecked"]'))`)) && (await pageCount(page)).match(/[5٥]/) !== null)
  await act(page, 'keepUnchecked')
  await page.waitFor(`document.querySelector('[data-action="confirmUnchecked"]')`, { timeout: 5000 })
  await page.eval(`document.querySelector('[data-action="confirmUnchecked"]').click()`)
  await page.waitFor(cameraReady, { timeout: 30000 })
  check('after the explicit confirmation the unchecked page joins the document (count 6)', (await pageCount(page)).match(/[6٦]/) !== null, await pageCount(page))
  // a confirmed non-document can NEVER be kept this way
  await script({ validation: ['nonDocument'], quality: ['acceptable'] })
  await captureAndSave(page)
  await waitCheck(page)
  check('a CONFIRMED non-document still cannot be kept or skipped (no unchecked option)', JSON.stringify(await actions(page)) === '["recapture","edit"]', JSON.stringify(await actions(page)))
  await act(page, 'recapture')
  await page.waitFor(cameraReady, { timeout: 30000 })
  check('...and it was not added (count stays 6)', (await pageCount(page)).match(/[6٦]/) !== null, await pageCount(page))

  // ---- review: the flags; then generate the PDF
  await page.eval(`[...document.querySelectorAll('.capture-camera__controls .button')].find((b) => b.textContent.includes('عرض الصفحات')).click()`)
  await page.waitFor(`document.querySelectorAll('.capture-thumbs__button').length >= 3`, { timeout: 10000 })
  const found = new Set()
  const total = await page.eval(`document.querySelectorAll('.capture-thumbs__button').length`)
  for (let index = 0; index < total; index += 1) {
    await page.eval(`document.querySelectorAll('.capture-thumbs__button')[${index}].click()`)
    await sleep(150)
    for (const badge of await page.eval(`[...document.querySelectorAll('.capture-review__badge')].map((b) => b.dataset.badge)`)) found.add(badge)
  }
  check('the review flags the hard-to-read page and the page the employee confirmed', found.has('difficultToRead') && found.has('uncertain') && found.has('unchecked'), JSON.stringify([...found]))
  await page.eval(`document.querySelector('.capture-review__generate').click()`)
  await page.waitFor(`!document.querySelector('dialog.capture-dialog')`, { timeout: 60000 })
  await page.waitFor(`document.querySelector('.station-document')`, { timeout: 20000 })
  check('the PDF is generated locally and the station notes that hard-to-read pages continue to manual review', (await text(page, '.station-document__panel')).includes('صفحات صعبة القراءة'))
  check('...and that ONE page was added unchecked and will be flagged for human review (never shown as validated)', (await text(page, '.station-document__panel')).includes('صفحات غير مفحوصة') && (await text(page, '.station-document__panel')).includes('ستُعلَّم للمراجعة البشرية'))
  const documentPosts = () => server.hits.filter((hit) => hit.method === 'POST' && /\/capture-station\/documents$/.test(hit.path)).length
  check('NOTHING was sent as a document by capturing, checking or generating', documentPosts() === 0, String(documentPosts()))

  // ---- 7. a refused submission keeps the document; the same document is submitted once after the policy allows it
  await page.waitFor(`document.querySelector('.station-submit:not([disabled])')`, { timeout: 20000 })
  await script({ policy: ['internetAvailable'] })
  await page.click('.station-submit')
  await page.waitFor(`document.querySelector('.station-document .alert--error')`, { timeout: 20000 })
  check('a submission refused by the policy explains why, and the document stays on the phone', (await text(page, '.station-document__panel')).includes('ممنوعان لأن الإنترنت متاح') && (await page.eval(`Boolean(document.querySelector('.station-document'))`)))
  check('...and it blocks submission until the policy is confirmed (the button is disabled and the reason shown)', (await page.eval(`document.querySelector('.station-submit').disabled && Boolean(document.querySelector('.policy-notice'))`)) === true)
  await script({ policy: ['permitted'] })
  await page.eval(`document.querySelector('.station-document .policy-notice button').click()`)
  await page.waitFor(`document.querySelector('.station-submit:not([disabled])')`, { timeout: 20000 })
  await page.click('.station-submit')
  await page.waitFor(`document.querySelector('.station-result')`, { timeout: 30000 })
  check('after the policy is confirmed again the SAME document is submitted ONCE and acknowledged', documentPosts() === 2 && (await text(page, '.station-result')).includes('تم استلام المستند'), String(documentPosts()))
  const employee = await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: 'employee2', password: 'fixture-employee2' }) })).json()
  const listed = await (await fetch(`${API}/documents?view=all&pageSize=200`, { headers: { Authorization: `Bearer ${employee.accessToken}` } })).json()
  check('on the server: ONE pending document, owned by the employee who signed in at the station', listed.items.filter((item) => item.ownerId === 'usr-employee-2' && item.name.startsWith('scan-')).length === 1)

  check('no request tried to reach the Internet during the whole session', blocked.length === 0, blocked.join(' | '))
  const violations = await page.eval('window.__cspViolations')
  check('ZERO Content-Security-Policy violations', violations.length === 0, JSON.stringify(violations))
  check('no error was reported by the page', page.consoleErrors.length === 0, page.consoleErrors.join(' | '))
} catch (error) {
  check(`script error: ${error.message}`, false)
} finally {
  await browser?.close()
  await server?.close()
  contract?.kill()
}

const failed = results.filter((result) => !result.passed).length
console.log(`--- Batch 1 page checks and capture policy (simulated outcomes): ${results.length - failed} passed, ${failed} failed`)
process.exitCode = failed === 0 ? 0 : 1
