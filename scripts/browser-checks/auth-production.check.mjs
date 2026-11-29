// Browser check: the development mock authentication is NOT available in a production
// build. Run it against `vite preview`, not the dev server (so it is not part of run-all):
//
//   npm run build
//   npm run contract-server -- --port 5302                          (terminal 1: a server that answers 401 / invalid credentials)
//   AIDP_DEV_API_PROXY=http://127.0.0.1:5302 npx vite preview --port 5198 --strictPort     (terminal 2; PowerShell: set $env:AIDP_DEV_API_PROXY first)
//   BASE_URL=http://localhost:5198 node scripts/browser-checks/auth-production.check.mjs   (terminal 3)
//
// Since Wave 2 the production build talks to a real (HTTP) auth service, so it needs SOME server to answer: with none, the
// application correctly shows "cannot verify the session" instead of the login page. Any mock account must be refused by that server.

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { sleep } from './cdp.mjs'
import { BASE_URL, runChecks } from './harness.mjs'

// L8: the strings that must NOT be in a production bundle are DERIVED from the development-only sources (src/dev, src/data/mock)
// instead of being a hand-kept list that new simulations would silently escape. A string literal that appears in those files
// and in NO production file is a development marker (a fixture id, a demo name, a session key, a "simulate" switch).
const srcRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src')
function sourceFiles(directory) {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name)
    return statSync(path).isDirectory() ? sourceFiles(path) : /\.(js|jsx)$/.test(name) ? [path] : []
  })
}
// A quoted string of 8-80 characters without interpolation (template parts and code-looking text are not markers).
const LITERAL = /(['"`])((?:(?!\1)[^\\\n$]){8,80})\1/g
const usable = (value) => /[\p{L}\p{N}]/u.test(value) && !/^[./@]|^https?:|^(?:import|export|function|return)\b|\s{2,}/.test(value)
const isDevelopmentFile = (file) => /[\\/]src[\\/](?:dev|data[\\/]mock)[\\/]/.test(file)
const literalsOf = (file) => [...readFileSync(file, 'utf8').matchAll(LITERAL)].map((match) => match[2]).filter(usable)
const developmentFiles = sourceFiles(srcRoot).filter((file) => isDevelopmentFile(file))
const productionFiles = sourceFiles(srcRoot).filter((file) => !developmentFiles.includes(file))
const productionLiterals = new Set(productionFiles.flatMap(literalsOf))
export const developmentMarkers = [...new Set(developmentFiles.flatMap(literalsOf))].filter((value) => !productionLiterals.has(value) && value.length >= 10)

const MOCK_KEY = 'aidp.dev.mockSession'
const text = (page, selector) => page.eval(`document.querySelector(${JSON.stringify(selector)})?.textContent?.trim() ?? null`)
const exists = (page, selector) => page.eval(`Boolean(document.querySelector(${JSON.stringify(selector)}))`)

async function submit(page, identifier, password) {
  await page.eval(`(() => { const el = document.querySelector('#login-identifier'); el.focus(); el.select() })()`)
  await page.type(identifier)
  await page.eval(`(() => { const el = document.querySelector('#login-password'); el.focus(); el.select() })()`)
  await page.type(password)
  await page.click('.auth-form__submit')
}

await runChecks('Production build has no mock authentication', async ({ browser, check }) => {
  // A forged development session marker must not sign anybody in.
  const page = await browser.newPage({ width: 1280, height: 900, session: null })
  await page.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { sessionStorage.setItem(${JSON.stringify(MOCK_KEY)}, JSON.stringify({ identifier: 'admin' })); sessionStorage.setItem('aidp.dev.mockSystem', JSON.stringify({ backups: [{ id: 'forged' }], settings: {}, audit: [], notifications: [] })); sessionStorage.setItem('aidp.dev.mockAccounts', JSON.stringify([{ id: 'forged', identifier: 'forged', password: 'forged-pass-1', displayName: 'x', role: 'orgAdmin', status: 'active' }])) } catch {}`,
  })

  await page.goto(`${BASE_URL}/admin/employees`)
  await page.waitFor(`location.pathname === '/login'`)
  check('a protected URL goes to the login page, even with a forged development session marker', true)
  check('the application shell is not rendered', !(await exists(page, '.sidebar')) && !(await exists(page, '.user-badge')))
  check('no development account helper is shown', !(await exists(page, '.auth-dev')))
  check('no mock credentials appear on the page', !(await page.eval(`/admin-dev|employee-dev|disabled-dev/.test(document.body.innerHTML)`)))

  for (const [identifier, password] of [['admin', 'admin-dev'], ['employee', 'employee-dev']]) {
    await submit(page, identifier, password)
    await page.waitFor(`document.querySelector('.alert--error')`)
    await sleep(200)
    check(`the former mock account "${identifier}" cannot sign in (the server refuses the credentials)`, (await text(page, '.alert--error')).includes('غير صحيحة') && !(await exists(page, '.user-badge')))
  }

  // Since Batch E the entry script only checks the build configuration and then loads the application as a second chunk
  // (src/main.jsx -> bootstrap.jsx), so EVERY script the page loaded is scanned, not just the first one.
  const scriptUrls = await page.eval(`performance.getEntriesByType('resource').map((entry) => entry.name).filter((name) => name.includes('.js') && !name.includes('pdf.worker'))`)
  const bundle = (await Promise.all(scriptUrls.map((url) => fetch(url).then((response) => response.text())))).join(' ')
  check('the page loaded more than the entry script (the application chunk is scanned too)', bundle.length > 100000)
  check('the bundle contains no mock accounts or passwords', !/employee-dev|admin-dev|disabled-dev|aidp\.dev\.mockSession|aidp\.dev\.mockAccounts|aidp\.dev\.mockSystem|bkp-seed|aud-seed|ntf-seed/.test(bundle))
  // Batch D: the simulated document workflow (queue, lock, approval, export, templates, demonstration documents).
  check('the bundle contains no simulated document workflow: no mock queue, lock, export or template data', !/sim-other-editor|tpl-demo|simulateOtherEditor|releaseOtherEditor|failNextDocument|setInsufficientSpace|failNextExport|createMockProcessingQueue|createMockDocumentWorkflowService/.test(bundle))
  check('the bundle contains no simulated document service, store or store change feed', !/createMockDocumentService|createMemoryDocumentStore|setSimulatedFailure|isSimulatingFailure|forceFailure|MOCK_OCR_FAILED_FIXTURE/.test(bundle))
  const leaked = developmentMarkers.filter((marker) => ['"', "'", '`'].some((quote) => bundle.includes(quote + marker + quote))) // a whole string literal, not a fragment of a longer production string
  check(`L8: none of the ${developmentMarkers.length} development-only strings found in src/dev and src/data/mock is in the production bundle`, developmentMarkers.length > 50 && leaked.length === 0, leaked.slice(0, 5).join(' | '))
  check('the bundle contains no demonstration documents', !/demo-review-8-pages|demo-approved-3-pages|مستند تجريبي للمراجعة|AIDP DEMO/.test(bundle))

  // A forged development account store must not create accounts either.
  await page.eval(`(() => { const el = document.querySelector('#login-identifier'); el.focus(); el.select() })()`)
  await submit(page, 'forged', 'forged-pass-1')
  await page.waitFor(`document.querySelector('.alert--error')`)
  await sleep(200)
  check('a forged development account store creates no account', (await text(page, '.alert--error')).includes('غير صحيحة') && !(await exists(page, '.user-badge')))
  check('no console errors', page.consoleErrors.length === 0, page.consoleErrors.join(' | '))
})
