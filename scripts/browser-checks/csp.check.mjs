// Browser check (L-7): does the PRODUCTION build run under a STRICT Content-Security-Policy?
//
//   npm run build
//   node scripts/browser-checks/csp.check.mjs
//
// The policy is served as an HTTP header by scripts/browser-checks/static-server.mjs. It is deliberately strict: NO 'unsafe-inline', NO
// 'unsafe-eval', NO 'wasm-unsafe-eval' (PDF.js runs with `useWasm: false`), no external host. The check opens the login page, signs in and opens a
// real Arabic PDF (embedded fonts) in the review page, and records EVERY violation Chrome reports: from the page (the `securitypolicyviolation`
// event) and from the PDF.js Web Worker (the DevTools Audits domain, which a page-level listener cannot see). The policy is NEVER loosened to make
// the check pass: a violation is a finding, reported with the directive that blocked it.
//
// WHAT THIS PROVES AND WHAT IT DOES NOT. It proves that the application as built, on the paths exercised here (login, dashboard, archive, review page
// with a PDF, rendering, page navigation, rotation), works under this policy. It does NOT prove the policy for paths that are not exercised (every
// screen, every PDF feature: JBIG2 was never run with a real file) and it is not the institution's deployment policy: the real policy belongs to the
// reverse proxy of the deployment, which must be validated with this check before it is enabled (docs/backend-integration-handover.md §21).

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchBrowser, sleep } from './cdp.mjs'
import { pasteInto, selectInBlock, toolbar, typeInFirstBlock } from './harness.mjs'
import { makeArabicPdf } from './make-arabic-pdfs.mjs'
import { startStaticServer } from './static-server.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const PORT = 5194
const API_PORT = 5305
const BASE = `http://127.0.0.1:${PORT}`
const API = `http://127.0.0.1:${API_PORT}/api/v1`
const CONTROL = `http://127.0.0.1:${API_PORT}/__contract`
const OUT = join(tmpdir(), 'aidp-browser-checks', 'csp')

// The policy under evaluation. Every directive is the narrowest that the application needs; see the comments.
export const STRICT_CSP = [
  "default-src 'none'",
  "script-src 'self'", // the application's own scripts and its module worker: no inline script, no eval, no wasm-unsafe-eval
  "style-src 'self'", // the built stylesheet only: no inline <style>
  "img-src 'self' blob: data:", // the original is shown through blob: object URLs
  "font-src 'self'", // Cairo and the PDF.js standard fonts come from this origin
  "connect-src 'self' blob:", // the API (same origin) and PDF.js reading its own assets
  "worker-src 'self' blob:", // the PDF.js worker
  "manifest-src 'self'", // Batch 2: the PWA manifest (its icons are local images, already covered by img-src); without it default-src 'none' blocks the manifest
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

  const login = await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: 'employee', password: 'fixture-employee' }) })).json()
  mkdirSync(OUT, { recursive: true })
  const arabic = makeArabicPdf({ font: 'Arial', outDir: OUT })
  const form = new FormData()
  form.append('file', new Blob([readFileSync(arabic.path)], { type: 'application/pdf' }), 'arabic-embedded.pdf')
  form.append('selectedPages', JSON.stringify([1, 2]))
  const answer = await fetch(`${API}/documents`, { method: 'POST', headers: { Authorization: `Bearer ${login.accessToken}` }, body: form })
  if (!answer.ok) throw new Error(`upload failed: ${answer.status}`)
  const { documentId } = await answer.json()
  await fetch(`${CONTROL}/process`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ documentId }) })

  browser = await launchBrowser()
  console.log(`\n=== The production build under a strict Content-Security-Policy ===\n${STRICT_CSP}\n`)
  const page = await browser.newPage({ width: 1280, height: 900, session: null })
  const violations = []
  const errors = []
  await page.send('Audits.enable')
  page.on('Audits.issueAdded', (event) => {
    const details = event.issue?.details?.contentSecurityPolicyIssueDetails
    if (details) violations.push(`${details.effectiveDirective ?? details.violatedDirective} blocked ${details.blockedURL ?? details.contentSecurityPolicyViolationType ?? ''}`.trim())
  })
  page.on('Runtime.consoleAPICalled', (event) => {
    const line = event.args.map((arg) => arg.value ?? arg.description ?? '').join(' ')
    if (event.type === 'error') errors.push(line)
    if (/Content Security Policy|Refused to/i.test(line)) violations.push(line)
  })
  page.on('Runtime.exceptionThrown', (event) => errors.push(event.exceptionDetails?.exception?.description ?? event.exceptionDetails?.text ?? 'exception'))
  // In-page listener: catches what the page itself triggers (the worker's violations arrive through the Audits domain above).
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__cspViolations = []; document.addEventListener('securitypolicyviolation', (e) => window.__cspViolations.push(e.effectiveDirective + ' blocked ' + (e.blockedURI || e.sample || '')))` })

  await page.goto(`${BASE}/login`)
  await page.waitFor(`document.querySelector('#login-identifier')`, { timeout: 20000 })
  check('the login page renders under the policy (the stylesheet and the script were allowed)', await page.eval(`getComputedStyle(document.body).fontFamily.includes('Cairo') || document.fonts.size > 0`))
  await page.eval(`(() => { const el = document.querySelector('#login-identifier'); el.focus(); el.select() })()`)
  await page.type('employee')
  await page.eval(`(() => { const el = document.querySelector('#login-password'); el.focus(); el.select() })()`)
  await page.type('fixture-employee')
  await page.click('.auth-form__submit')
  await page.waitFor(`document.querySelector('.user-badge')`, { timeout: 20000 })
  check('signing in and the application shell work under the policy', true)

  for (const path of ['/archive', '/corrections', '/notifications', '/settings']) {
    await page.goto(`${BASE}${path}`)
    await page.waitFor(`document.querySelector('.page-intro__title')`, { timeout: 15000 })
  }
  check('the archive, queue, notifications and settings screens render under the policy', true)

  await page.goto(`${BASE}/corrections/review/${documentId}`)
  await page.waitFor(`document.querySelector('.original-viewer')`, { timeout: 30000 })
  let ink = 0
  for (const begin = Date.now(); Date.now() - begin < 25000 && ink <= 2500; await sleep(300)) {
    ink = await page.eval(`(() => { const c = document.querySelector('.original-viewer canvas'); if (!c || !c.width) return 0; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0 && (d[i] < 200 || d[i + 1] < 200 || d[i + 2] < 200)) n += 1; return n })()`)
  }
  check('a real Arabic PDF (embedded fonts) is rendered by PDF.js under the policy (worker, canvas)', ink > 2500, `ink=${ink}`)
  const rotated = await page.eval(`(() => { const buttons = [...document.querySelectorAll('.viewer-toolbar button')]; buttons[2]?.click(); return buttons.length })()`)
  await sleep(1500)
  check('rotation and the review controls still work under the policy', rotated > 0)

  // M1: the document editor (ProseMirror) in the PRODUCTION build under the same policy: typing, formatting (alignment and size are data attributes
  // + generated rules, never inline styles), a table, a paste, undo, and the formatted result in the JSON tab.
  await page.waitFor(`document.querySelector('.doc-prose > [data-id]')`, { timeout: 20000 })
  await page.waitFor(`document.querySelector('[data-lock=held]')`, { timeout: 15000 })
  await typeInFirstBlock(page, 'عنوان كُتب تحت سياسة CSP صارمة')
  await selectInBlock(page, 0, 0, 5)
  await toolbar(page, 'bold')
  await toolbar(page, 'align-center')
  await page.eval(`(() => { const el = document.querySelector('[data-command=fontSize]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, '24'); el.dispatchEvent(new Event('change', { bubbles: true })) })()`)
  await sleep(300)
  await toolbar(page, 'insert-table')
  await pasteInto(page, { html: '<p style="color:red">منسوخ <b>عريض</b></p>', text: 'منسوخ عريض' })
  await sleep(300)
  await toolbar(page, 'undo')
  await sleep(500)
  const editorState = await page.eval(`(() => { const first = document.querySelector('.doc-prose > [data-id]'); return { text: first.innerText.trim(), align: first.dataset.align, size: first.dataset.size, fontSize: getComputedStyle(first).fontSize, textAlign: getComputedStyle(first).textAlign, bold: Boolean(first.querySelector('strong')), inlineStyles: document.querySelectorAll('.doc-prose [style]').length, tables: document.querySelectorAll('.doc-prose table').length } })()`)
  check('the document editor works under the policy: typing, bold, alignment and size are applied and RENDERED (no inline styles), a table can be inserted', editorState.text.includes('CSP') && editorState.bold && editorState.align === 'center' && editorState.fontSize === '32px' && editorState.textAlign === 'center' && editorState.inlineStyles === 0 && editorState.tables >= 1, JSON.stringify(editorState))
  await page.click('[data-tab="json"]')
  await page.waitFor(`document.querySelector('.json-preview__code')`, { timeout: 10000 })
  const jsonText = await page.eval(`document.querySelector('.json-preview__code').textContent`)
  check('the formatting reached the canonical data (the optional format of the first element) under the policy', jsonText.includes('"format"') && jsonText.includes('"bold"') && jsonText.includes('"align": "center"') && jsonText.includes('"size": 24'))
  await page.click('[data-tab="unified"]')

  await sleep(500)
  const inPage = await page.eval(`window.__cspViolations`)
  const all = [...new Set([...violations, ...inPage])]
  check('NO Content-Security-Policy violation was reported by the page or by the PDF.js worker', all.length === 0, all.join(' | '))
  check('no console error or exception while exercising these paths', errors.length === 0, errors.slice(0, 3).join(' | '))
  check('the policy contains no unsafe-inline, no unsafe-eval and no wasm-unsafe-eval (it was not loosened)', !/unsafe-inline|unsafe-eval|wasm-unsafe-eval/.test(STRICT_CSP))
  // NEGATIVE CONTROL: the same page under a policy that forbids workers must be REPORTED as a violation, so a silent check is not a blind check.
  const control = await startStaticServer({ dir: join(root, 'dist'), port: PORT - 1, apiTarget: `http://127.0.0.1:${API_PORT}`, headers: { 'Content-Security-Policy': STRICT_CSP.replace("worker-src 'self' blob:", "worker-src 'none'") } })
  try {
    violations.length = 0
    const second = await browser.newPage({ width: 1280, height: 900, session: null })
    await second.send('Audits.enable')
    second.on('Audits.issueAdded', (event) => {
      const details = event.issue?.details?.contentSecurityPolicyIssueDetails
      if (details) violations.push(`${details.effectiveDirective ?? details.violatedDirective}`)
    })
    second.on('Runtime.consoleAPICalled', (event) => {
      const line = event.args.map((arg) => arg.value ?? arg.description ?? '').join(' ')
      if (/Content Security Policy|Refused to/i.test(line)) violations.push(line)
    })
    // The refresh cookie is shared by every port of 127.0.0.1, so this origin restores the signed-in session by itself.
    await second.goto(`http://127.0.0.1:${PORT - 1}/corrections/review/${documentId}`)
    await second.waitFor(`document.querySelector('.original-viewer')`, { timeout: 30000 })
    await sleep(4000)
    check('control: under a policy that forbids workers the check REPORTS a violation (the check can fail)', violations.length > 0, 'nothing reported')
  } finally {
    await control.close()
  }
  console.log('(NOT covered: JBIG2 with a real file, every screen, every PDF feature; the deployment policy itself is the reverse proxy\'s.)')
} catch (error) {
  check(`script error: ${error.stack ?? error.message}`, false)
} finally {
  await browser?.close()
  await server?.close()
  contract?.kill()
}

const failed = results.filter((result) => !result.passed).length
console.log(`--- csp: ${results.length - failed} passed, ${failed} failed`)
process.exitCode = failed === 0 ? 0 : 1
