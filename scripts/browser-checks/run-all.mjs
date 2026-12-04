// Runs every browser check one after the other (needs the dev server and Chrome/Edge):
//
//   npm run dev -- --port 5199        (terminal 1)
//   npm run check:browser             (terminal 2)
//
// The exit code is non-zero when any check fails. BASE_URL / CHROME_PATH are honoured.

import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { killProcessTree } from './cdp.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const scripts = ['layout.check.mjs', 'image-rotation.check.mjs', 'review.check.mjs', 'navigation.check.mjs', 'integration.check.mjs', 'uat.check.mjs', 'auth.check.mjs', 'employees.check.mjs', 'admin.check.mjs', 'documents.check.mjs', 'documents-admin.check.mjs', 'decision51-mock.check.mjs', 'batch2.check.mjs', 'document-editor.check.mjs', 'manual-uat.check.mjs']
// Not in this list (they start their own servers; see their headers): http-mode.check.mjs (HTTP mode against the contract server), auto-lock.check.mjs and manual-uat-http.check.mjs (M2 and the manual-UAT fixes over HTTP: the automatic edit lock, two browsers, short lease),
// offline.check.mjs, pdf-offline.check.mjs, cross-tab.check.mjs, csp.check.mjs (a strict Content-Security-Policy), camera-capture.check.mjs
// (Decisions 52 and 53, with Chrome's SIMULATED camera), capture-station.check.mjs (Decision 53, contract server), capture-assist.check.mjs (Batch 1: page checks and capture policy, scripted outcomes) and auth-production.check.mjs (the production build). `npm run check:browser:self-contained`
// runs all of them except auth-production.check.mjs.
// Every script is bounded (final remediation batch): one that gives no result within the limit is stopped TOGETHER WITH its browser (the whole
// process tree) and counted as a failure, so a stall can never freeze the whole run silently. CHECK_TIMEOUT_MS (default 15 minutes) is the limit.
const LIMIT_MS = Number(process.env.CHECK_TIMEOUT_MS) || 15 * 60 * 1000
const run = (script) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [join(here, script)], { stdio: 'inherit' })
    const timer = setTimeout(() => {
      console.log(`\nFAIL  ${script}: no result after ${Math.round(LIMIT_MS / 60000)} minutes; the script and its browser were stopped`)
      killProcessTree(child.pid)
    }, LIMIT_MS)
    child.on('exit', (code) => {
      clearTimeout(timer)
      resolve(code === 0)
    })
    child.on('error', () => {
      clearTimeout(timer)
      resolve(false)
    })
  })
let failed = 0
for (const script of scripts) {
  if (!(await run(script))) failed += 1
}
console.log(failed === 0 ? '\nAll browser check scripts passed.' : `\n${failed} browser check script(s) failed.`)
process.exitCode = failed === 0 ? 0 : 1
