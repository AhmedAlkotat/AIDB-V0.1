// Manual-UAT regression in HTTP mode (against the development CONTRACT SERVER, not the Backend): the same two failures as
// manual-uat.check.mjs, through the real HTTP save / lock endpoints and a real browser refresh.
//
//   M1  text, table cell, field value, inserted paragraph and formatting typed in the review editor must still be there after F5, with the
//       automatic save and with the explicit "Save draft";
//   M2  opening an editable document takes the lock by itself, the user's presence keeps the lease alive, and a lease that ended is taken again
//       by the next activity (no «Start editing» click) - while somebody else's lock is never taken.
//
// It starts everything itself (contract server on 5301 with a 15 s lease, Vite HTTP mode on 5197):
//
//   node scripts/browser-checks/manual-uat-http.check.mjs

import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchBrowser, sleep } from './cdp.mjs'
import { EDITOR, blockSelector, docBlocks, flushEditor, replaceText, waitForBlocks } from './harness.mjs'
import { editEverything, expectations, readEverything, WRITTEN } from './persistence-scenario.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const WEB_PORT = 5197
const API_PORT = 5301
const LEASE_MS = 15_000
const WEB = `http://localhost:${WEB_PORT}`
const CONTROL = `http://127.0.0.1:${API_PORT}/__contract`
const REVIEW = `${WEB}/corrections/review/fx-ready`

const children = []
function start(args, env = {}) {
  const child = spawn(process.execPath, args, { cwd: root, env: { ...process.env, ...env }, stdio: 'ignore', windowsHide: true })
  children.push(child)
}
async function waitUntilServing(url, label, timeoutMs = 60000) {
  const began = Date.now()
  while (Date.now() - began < timeoutMs) {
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

const results = []
const check = (name, passed, detail = '') => {
  results.push({ name, passed: Boolean(passed) })
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}${detail && !passed ? `  -> ${detail}` : ''}`)
}
const lockState = (page) => page.eval(`document.querySelector('[data-lock]')?.dataset.lock ?? null`)
const startButton = (page) => page.eval(`Boolean(document.querySelector('[data-lock] button'))`)
const editable = (page) => page.eval(`document.querySelector('${EDITOR}')?.getAttribute('contenteditable') === 'true'`)
const saveClass = (page) => page.eval(`document.querySelector('.save-status')?.className ?? ''`)
async function typeInto(page, selector, value) {
  await page.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); el.select() })()`)
  if (value) await page.type(value)
}
async function open(page) {
  await page.goto(REVIEW)
  await page.waitFor(`document.querySelector('.original-viewer') || document.querySelector('.review-page')`, { timeout: 25000 })
  await waitForBlocks(page, 1, { timeout: 25000 })
}
async function reload(page) {
  await page.eval('location.reload()')
  await page.waitFor(`document.querySelector('.review-page')`, { timeout: 25000 })
  await waitForBlocks(page, 1, { timeout: 25000 })
  await sleep(500)
}
const mouseMove = (page, x) => page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: 420 })

let browser
try {
  start([join(root, 'scripts/contract-server/server.mjs'), '--port', String(API_PORT), '--lease-ms', String(LEASE_MS)])
  start([join(root, 'node_modules/vite/bin/vite.js'), '--port', String(WEB_PORT), '--strictPort', '--host', 'localhost'], {
    VITE_API_MODE: 'http',
    AIDP_DEV_API_PROXY: `http://127.0.0.1:${API_PORT}`,
    AIDP_VITE_CACHE_DIR: 'node_modules/.vite-http-check',
  })
  await waitUntilServing(`http://127.0.0.1:${API_PORT}/api/v1/templates`, 'the contract server')
  await waitUntilServing(WEB, 'the Vite dev server')
  await control('reset')

  browser = await launchBrowser()
  console.log('\n=== Manual UAT regression: reload persistence (M1) and automatic edit lock (M2), HTTP mode ===')
  const page = await browser.newPage({ width: 1280, height: 900, session: null })
  await page.goto(`${WEB}/login`)
  await page.waitFor(`document.querySelector('#login-identifier')`, { timeout: 15000 })
  await typeInto(page, '#login-identifier', 'employee')
  await typeInto(page, '#login-password', 'fixture-employee')
  await page.click('.auth-form__submit')
  await page.waitFor(`document.querySelector('.user-badge')`, { timeout: 15000 })

  await open(page)
  await page.waitFor(`document.querySelector('[data-lock=held]')`, { timeout: 12000 })
  check('M2: opening the document takes the lock by itself: editable, no «Start editing» button', (await editable(page)) && !(await startButton(page)))

  // ------------------------------------------------------------------ M1 (a): automatic save, F5
  await editEverything(page)
  const typed = await readEverything(page)
  check('M1: every kind of edit is on screen before saving', expectations(typed).every(([, ok]) => ok), JSON.stringify(expectations(typed).filter(([, ok]) => !ok)))
  check('the save indicator does NOT claim "saved" while the changes are only typed', !(await saveClass(page)).includes('save-status--saved'), await saveClass(page))
  await page.waitFor(`document.querySelector('.save-status--saved')`, { timeout: 15000 })
  check('the automatic save finishes and the indicator then says saved', true)
  await reload(page)
  const afterAuto = await readEverything(page)
  for (const [name, ok] of expectations(afterAuto)) check(`M1 (automatic save, then F5, from the server): ${name} is still there`, ok, JSON.stringify(afterAuto))
  await page.waitFor(`document.querySelector('[data-lock=held]')`, { timeout: 12000 })
  check('M2 after the refresh: the lock is taken again by itself and the document is editable', (await editable(page)) && !(await startButton(page)))

  // ------------------------------------------------------------------ M1 (b): explicit save, F5 at once
  const blocks = await docBlocks(page)
  const paragraph = blocks.findIndex((block) => block.text.includes(WRITTEN.paragraph))
  await replaceText(page, blockSelector(paragraph), 'نص ثان بعد الحفظ اليدوي')
  await flushEditor(page)
  await page.click('.save-status__draft')
  await page.waitFor(`document.querySelector('.save-status--saved')`, { timeout: 12000 })
  await reload(page)
  check('M1 (explicit save, then F5): the text saved by hand is still there', (await docBlocks(page)).some((block) => block.text === 'نص ثان بعد الحفظ اليدوي'))
  check('M1: the table cell edited earlier is still there after the second refresh', (await readEverything(page)).table?.includes(WRITTEN.cell) === true)

  // ------------------------------------------------------------------ M2: presence keeps the lease; the end of the lease is recovered by activity
  await page.waitFor(`document.querySelector('[data-lock=held]')`, { timeout: 12000 })
  const began = Date.now()
  let stayed = true
  for (let x = 300; Date.now() - began < LEASE_MS * 2.6; x += 9) {
    await mouseMove(page, x)
    await sleep(4000)
    if ((await lockState(page)) !== 'held') stayed = false
  }
  check(`M2: a user who is only reading (mouse movement, no typing) keeps the lock for ${Math.round((Date.now() - began) / 1000)} s, more than twice the ${LEASE_MS / 1000} s lease`, stayed && (await editable(page)))

  await waitLockLost(page)
  check('M2 setup: with no activity at all the lease ends and editing stops (the manual-test symptom)', (await lockState(page)) === 'lost' && !(await editable(page)))
  await sleep(1200)
  await mouseMove(page, 640)
  await page.waitFor(`document.querySelector('[data-lock=held]')`, { timeout: 10000 })
  check('M2: the next activity takes the lock again by itself: editable again, no click on «Start editing»', (await editable(page)) && !(await startButton(page)))
  check('M2: what was saved is untouched by the loss and the re-acquisition', (await docBlocks(page)).some((block) => block.text === 'نص ثان بعد الحفظ اليدوي'))

  // somebody else takes it: activity never takes it back
  await control('take-lock', { documentId: 'fx-ready', userId: 'usr-employee-2' })
  await page.waitFor(`document.querySelector('[data-lock=readOnly]')`, { timeout: 15000 })
  for (let x = 300; x < 360; x += 12) {
    await mouseMove(page, x)
    await sleep(1200)
  }
  check('M2: while somebody else holds the lock the document stays read-only whatever the user does (server authority untouched)', (await lockState(page)) === 'readOnly' && !(await editable(page)))
} catch (error) {
  check(`script error: ${error.message}`, false)
} finally {
  await browser?.close()
  for (const child of children) child.kill()
}

async function waitLockLost(page) {
  // no events at all: the 15 s lease runs out by itself
  await page.waitFor(`document.querySelector('[data-lock=lost]')`, { timeout: LEASE_MS + 10000 })
}

const failed = results.filter((result) => !result.passed).length
console.log(`--- Manual UAT regression (HTTP mode): ${results.length - failed} passed, ${failed} failed`)
process.exitCode = failed === 0 ? 0 : 1
