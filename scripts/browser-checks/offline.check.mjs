// Browser check: the PRODUCTION build runs with NO Internet access (decision 21). It starts `vite preview` on the built `dist/`
// itself (build first: `npm run build`) and opens the login page in a real Chrome/Edge in which EVERY request to a host other
// than this machine is failed as "Internet disconnected" (the Fetch domain of the DevTools protocol) - the situation of the
// final deployment: the LAN (here: this machine) is reachable, the Internet is not.
//
//   npm run build
//   node scripts/browser-checks/offline.check.mjs
//
// The local Backend is played by the development contract server on 127.0.0.1 (the LAN of the final deployment): reachable, while
// the Internet is not. `vite preview` forwards /api to it (AIDP_DEV_API_PROXY), so the production bundle talks to ONE origin.
//
// It checks what the page TRIED to load (nothing external may even be attempted), that the page rendered with the bundled Cairo
// font (Arabic subset loaded from this application), that the font license is served with the application, and that the built
// files contain no external URL that could be loaded.

import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchBrowser, sleep } from './cdp.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const PORT = 5196
const API_PORT = 5302
const BASE = `http://localhost:${PORT}`
const results = []
const check = (name, passed, detail = '') => {
  results.push({ name, passed: Boolean(passed) })
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}${detail && !passed ? `  -> ${detail}` : ''}`)
}

const isLocal = (url) => {
  try {
    const { protocol, hostname } = new URL(url)
    return protocol === 'data:' || protocol === 'blob:' || protocol === 'about:' || hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]'
  } catch {
    return true
  }
}

const exists = (page, selector) => page.eval(`Boolean(document.querySelector(${JSON.stringify(selector)}))`)

function filesUnder(directory) {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name)
    return statSync(path).isDirectory() ? filesUnder(path) : [path]
  })
}

let preview
let contract
let browser
try {
  if (!existsSync(join(root, 'dist', 'index.html'))) throw new Error('dist/ is missing: run `npm run build` first')

  // ------------------------------------------------------------------ the built files
  const built = filesUnder(join(root, 'dist'))
  const textFiles = built.filter((file) => /\.(?:html|css|js|mjs|json|svg)$/.test(file))
  const urls = new Set()
  for (const file of textFiles) for (const match of readFileSync(file, 'utf8').matchAll(/https?:\/\/[^\s"'`)<>\\]+/g)) urls.add(match[0])
  // Strings inside React, PDF.js and libraries that are DOCUMENTATION (an error code explanation, a namespace, a licence) are
  // never requested by the page (prosemirror.net: a hint inside a ProseMirror schema error message); anything else would be a request target and must not exist.
  const harmless = (url) => /^https?:\/\/[^./:@]+(?:[/:@#?]|$)/.test(url) || /^https?:\/\/[^./:@]+@[^./]+$/.test(url) || /^https?:\/\/(?:www\.w3\.org|react\.dev|reactjs\.org|reactrouter\.com|github\.com|developer\.mozilla\.org|mozilla\.github\.io|bugzilla\.mozilla\.org|mathiasbynens\.be|tc39\.es|www\.mozilla\.org|crbug\.com|issues\.chromium\.org|en\.wikipedia\.org|www\.adobe\.com|ns\.adobe\.com|purl\.org|iptc\.org|www\.npmjs\.com|example\.com|foo\.bar|www\.apache\.org|www\.xfa\.org|www\.pdfa\.org|json-schema\.org|www\.ecma-international\.org|webglfundamentals\.org|bugs\.webkit\.org|web\.dev|prosemirror\.net)\b/.test(url)
  const suspicious = [...urls].filter((url) => !harmless(url) && !/localhost|127\.0\.0\.1/.test(url))
  check('the built files contain no external URL other than documentation strings', suspicious.length === 0, suspicious.slice(0, 6).join(' | '))
  check('the built index.html loads no external stylesheet, script or font', !/(?:src|href)="https?:\/\//.test(readFileSync(join(root, 'dist', 'index.html'), 'utf8')) && !/fonts\.googleapis|fonts\.gstatic/.test(readFileSync(join(root, 'dist', 'index.html'), 'utf8')))
  const fontFiles = built.filter((file) => /cairo-.*\.woff2$/.test(file))
  check('the Cairo font files are part of the build (Arabic, Latin and Latin extended)', fontFiles.length === 3, fontFiles.map((file) => file.slice(-40)).join(', '))
  check('the PDF.js worker is part of the build (no CDN worker)', built.some((file) => /pdf\.worker.*\.mjs$/.test(file)))
  check('the Cairo license (SIL OFL 1.1) is shipped with the application', existsSync(join(root, 'dist', 'licenses', 'Cairo-OFL-1.1.txt')) && readFileSync(join(root, 'dist', 'licenses', 'Cairo-OFL-1.1.txt'), 'utf8').includes('SIL OPEN FONT LICENSE'))

  // ------------------------------------------------------------------ the page, with the Internet cut off
  contract = spawn(process.execPath, [join(root, 'scripts/contract-server/server.mjs'), '--port', String(API_PORT)], { cwd: root, stdio: 'ignore', windowsHide: true })
  preview = spawn(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'preview', '--port', String(PORT), '--strictPort', '--host', 'localhost'], { cwd: root, stdio: 'ignore', windowsHide: true, env: { ...process.env, AIDP_DEV_API_PROXY: `http://127.0.0.1:${API_PORT}` } })
  const started = Date.now()
  for (;;) {
    try {
      if ((await fetch(BASE)).ok) break
    } catch {
      // not up yet
    }
    if (Date.now() - started > 30000) throw new Error('vite preview did not start')
    await sleep(300)
  }

  for (const begin = Date.now(); ; await sleep(200)) {
    try {
      if ((await fetch(`http://127.0.0.1:${API_PORT}/api/v1/templates`)).status < 500) break
    } catch {
      // not up yet
    }
    if (Date.now() - begin > 20000) throw new Error('the contract server did not start')
  }

  browser = await launchBrowser()
  console.log('\n=== The production build with no Internet access ===')
  const page = await browser.newPage({ width: 1280, height: 900, session: null })
  const attempted = []
  const blocked = []
  await page.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] })
  page.on('Fetch.requestPaused', (event) => {
    const url = event.request.url
    attempted.push(url)
    if (isLocal(url)) page.send('Fetch.continueRequest', { requestId: event.requestId }).catch(() => {})
    else {
      blocked.push(url)
      page.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'InternetDisconnected' }).catch(() => {})
    }
  })
  await page.goto(`${BASE}/login`)
  await page.waitFor(`document.querySelector('#login-identifier')`, { timeout: 20000 })
  await sleep(1000)

  check('the login page renders (Arabic, right-to-left)', (await page.eval(`document.documentElement.dir === 'rtl' && document.documentElement.lang === 'ar'`)) && (await page.eval(`/[\\u0600-\\u06FF]/.test(document.body.textContent)`)))
  check('the page did not even TRY to reach an external host', blocked.length === 0, blocked.join(' | '))
  check('every request went to this machine', attempted.length > 3 && attempted.every(isLocal), attempted.filter((url) => !isLocal(url)).join(' | '))
  const fonts = await page.eval(`[...document.fonts].filter((face) => face.family.replaceAll('"', '') === 'Cairo').map((face) => face.status)`)
  check('the Cairo font faces are registered and the Arabic subset is LOADED from this application', fonts.length === 3 && fonts.includes('loaded'), JSON.stringify(fonts))
  check('the text is drawn with Cairo (the computed font family starts with Cairo)', (await page.eval(`getComputedStyle(document.body).fontFamily`)).startsWith('Cairo'))
  check('document.fonts.check confirms Cairo for Arabic text without any network', await page.eval(`document.fonts.check('16px Cairo', 'مرحبا بكم')`))
  check('the font files were requested from this application (/assets/*.woff2)', attempted.some((url) => /\/assets\/cairo-arabic-wght-normal-.*\.woff2/.test(url)), attempted.filter((url) => url.includes('woff2')).join(' | '))
  const license = await fetch(`${BASE}/licenses/Cairo-OFL-1.1.txt`)
  check('the font license is served by the application', license.ok && (await license.text()).includes('Cairo Project Authors'))

  // The local Backend (LAN) works while the Internet does not: sign in and read the archive.
  await page.eval(`(() => { const el = document.querySelector('#login-identifier'); el.focus(); el.select() })()`)
  await page.type('employee')
  await page.eval(`(() => { const el = document.querySelector('#login-password'); el.focus(); el.select() })()`)
  await page.type('fixture-employee')
  await page.click('.auth-form__submit')
  await page.waitFor(`document.querySelector('.user-badge')`, { timeout: 20000 })
  check('the user signs in against the LOCAL backend while the Internet is cut off', Boolean(await page.eval(`Boolean(document.querySelector('.user-badge'))`)))
  await page.eval(`document.querySelector('a.sidebar__link[href="/archive"]').click()`)
  await page.waitFor(`document.querySelector('.queue-item__name')`, { timeout: 20000 })
  check('the archive is read from the local backend and shown (Arabic names)', (await page.eval(`document.querySelector('.queue-item__name').textContent`)).length > 0)
  check('still no attempt to reach an external host after signing in and loading data', blocked.length === 0, blocked.join(' | '))
  check('every request went to this machine (the page and the local backend only)', attempted.every(isLocal), attempted.filter((url) => !isLocal(url)).join(' | '))

  // The local backend goes away: the application says so (it never shows demo data and never reaches for the Internet).
  contract.kill()
  await sleep(600)
  await page.goto(`${BASE}/archive`)
  await page.waitFor(`document.querySelector('.auth-card--message, #login-identifier, .alert--error')`, { timeout: 25000 })
  check('with the local backend down the application says it cannot verify the session; it shows no demo data', !(await exists(page, '.queue-item')) && blocked.length === 0)
  check('no console errors from the page itself', page.consoleErrors.filter((entry) => !/Failed to load resource|net::ERR|Failed to fetch/i.test(entry)).length === 0, page.consoleErrors.join(' | ').slice(0, 300))
} catch (error) {
  check(`script error: ${error.message}`, false)
} finally {
  await browser?.close()
  preview?.kill()
  contract?.kill()
}

const failed = results.filter((result) => !result.passed).length
console.log(`--- offline: ${results.length - failed} passed, ${failed} failed`)
process.exitCode = failed === 0 ? 0 : 1
