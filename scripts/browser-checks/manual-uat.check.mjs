// Manual-UAT regression (development MOCK mode, the mode `npm run dev` / start_AIDP.bat runs): the two failures the owner reproduced by hand.
//
//   M1  text and formatting typed into the review editor disappeared after a browser refresh (F5), with BOTH the explicit "Save draft" and the
//       automatic save; the original content came back.
//   M2  opening an editable document still showed «Start editing» (the lock had ended after the mock's 90 s lease while the user was reading;
//       nothing renewed it and nothing took it again).
//
// The automated checks before this one never reloaded the page and never waited for a lease, so they could not see either.
//
//   npm run dev -- --port 5199   (terminal 1)
//   node scripts/browser-checks/manual-uat.check.mjs   (terminal 2)

import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDemoPdfBytes } from '../../src/data/mock/demoPdf.js'
import { sleep } from './cdp.mjs'
import { openReview, openUploadedReview, runChecks, startProcessing, waitForBlocks, EDITOR, blockSelector, docBlocks, replaceText, flushEditor, BASE_URL } from './harness.mjs'
import { editEverything, expectations, readEverything, WRITTEN } from './persistence-scenario.mjs'

// The development tools of the review page (a <details> panel of simulation switches): opened once, then plain button clicks.
async function devButton(page, name) {
  await page.eval(`(() => { const d = document.querySelector('details.mock-tools, details:has([data-dev])'); if (d) d.open = true })()`)
  await page.eval(`document.querySelector('[data-dev=${name}]').click()`)
}
const lockState = (page) => page.eval(`document.querySelector('[data-lock]')?.dataset.lock ?? null`)
const startButton = (page) => page.eval(`Boolean(document.querySelector('[data-lock] button'))`)
const editable = (page) => page.eval(`document.querySelector('${EDITOR}')?.getAttribute('contenteditable') === 'true'`)
const saveClass = (page) => page.eval(`document.querySelector('.save-status')?.className ?? ''`)

async function reopen(page) {
  await page.eval('location.reload()')
  await page.waitFor(`document.querySelector('.original-viewer')`, { timeout: 20000 })
  await waitForBlocks(page, 1, { timeout: 20000 })
  await sleep(600)
}

await runChecks('Manual UAT regression: reload persistence (M1) and automatic edit lock (M2), mock mode', async ({ browser, check }) => {
  const page = await browser.newPage({ width: 1280, height: 900 })
  await openReview(page)

  // ------------------------------------------------------------------ M2: opening an editable document takes the lock by itself
  await page.waitFor(`document.querySelector('[data-lock=held]')`, { timeout: 8000 })
  check('M2: opening the document takes the lock by itself: editable, no «Start editing» button anywhere', (await editable(page)) && !(await startButton(page)))

  // ------------------------------------------------------------------ M1 (a): AUTOMATIC save, then a browser refresh
  await editEverything(page)
  const typed = await readEverything(page)
  check('M1: every kind of edit is on screen before saving (text, bold, centre, size, field, table cell, inserted paragraph)', expectations(typed).every(([, ok]) => ok), JSON.stringify(expectations(typed).filter(([, ok]) => !ok)))
  check('the save indicator does NOT claim "saved" while the changes are only typed', !(await saveClass(page)).includes('save-status--saved'), await saveClass(page))
  await page.waitFor(`document.querySelector('.save-status--saved')`, { timeout: 15000 })
  check('the automatic save finishes and the indicator then says saved', true)
  await reopen(page)
  const afterAuto = await readEverything(page)
  for (const [name, ok] of expectations(afterAuto)) check(`M1 (automatic save, then F5): ${name} is still there`, ok, JSON.stringify(afterAuto))
  check('M1: the original extraction content that was not edited is still there too (nothing replaced the page)', afterAuto.kinds.split(',').length >= 5)
  check('M2 after the refresh: the lock is taken again by itself and the document is editable', await page.waitFor(`document.querySelector('[data-lock=held]')`, { timeout: 8000 }).then(() => true).catch(() => false) && (await editable(page)) && !(await startButton(page)))

  // ------------------------------------------------------------------ M1 (b): EXPLICIT "Save draft", refresh at once
  const blocks = await docBlocks(page)
  const paragraph = blocks.findIndex((block) => block.text.includes(WRITTEN.paragraph))
  await replaceText(page, blockSelector(paragraph), 'نص ثان بعد الحفظ اليدوي')
  await flushEditor(page)
  await page.click('.save-status__draft')
  await page.waitFor(`document.querySelector('.save-status--saved')`, { timeout: 8000 })
  check('M1: the explicit "Save draft" ends with the indicator saying saved', true)
  await reopen(page)
  const afterManual = await docBlocks(page)
  check('M1 (explicit save, then F5): the text saved by hand is still there', afterManual.some((block) => block.text === 'نص ثان بعد الحفظ اليدوي'), JSON.stringify(afterManual.map((block) => block.text.slice(0, 20))))
  check('M1: an earlier edit (the table cell) is still there after the second refresh', (await readEverything(page)).table?.includes(WRITTEN.cell) === true)

  // ------------------------------------------------------------------ M2: the lease ends; presence takes the lock again without a click
  await page.waitFor(`document.querySelector('[data-lock=held]')`, { timeout: 8000 })
  await devButton(page, 'expire-lock')
  await page.waitFor(`document.querySelector('[data-lock=lost]')`, { timeout: 6000 })
  check('M2 setup: the lease ended (the lock is lost and «Start editing» is offered, as in the manual test)', (await startButton(page)) && !(await editable(page)))
  await sleep(1300) // the activity listener is throttled to one call a second
  await page.eval(`window.dispatchEvent(new Event('pointermove'))`)
  await page.waitFor(`document.querySelector('[data-lock=held]')`, { timeout: 8000 })
  check('M2: a lock that ended (lease expired) is taken again by itself when the user moves or types: editable again, no click on «Start editing»', (await editable(page)) && !(await startButton(page)))
  const afterRegain = await docBlocks(page)
  check('M2: nothing was lost across the loss and the automatic re-acquisition', afterRegain.some((block) => block.text === 'نص ثان بعد الحفظ اليدوي'))

  // another editor holds it: NOT taken by activity (pessimistic locking untouched), read-only with the notice
  await devButton(page, 'other-editor')
  await page.waitFor(`document.querySelector('[data-lock=readOnly]')`, { timeout: 6000 })
  await sleep(1300)
  await page.eval(`window.dispatchEvent(new Event('pointermove'))`)
  await sleep(1500)
  check('another editor holding the lock stays read-only whatever the user does (activity never takes someone else\'s lock)', (await lockState(page)) === 'readOnly' && !(await editable(page)))
  await devButton(page, 'other-leaves')
  await page.waitFor(`document.querySelector('[data-lock=available]') || document.querySelector('[data-lock=held]')`, { timeout: 8000 })
  await sleep(1300)
  await page.eval(`window.dispatchEvent(new Event('pointermove'))`)
  await page.waitFor(`document.querySelector('[data-lock=held]')`, { timeout: 8000 })
  check('when the other editor leaves, the lock is taken by itself too', await editable(page))

  // ------------------------------------------------------------------ an UPLOADED document (what a person really does): upload, process, edit, refresh
  const dir = join(tmpdir(), 'aidp-browser-checks', 'manual-uat')
  mkdirSync(dir, { recursive: true })
  const pdf = join(dir, 'reload-me.pdf')
  writeFileSync(pdf, Buffer.from(createDemoPdfBytes(2, 'AIDP reload-me')))
  await page.click('a.sidebar__link[href="/upload"]')
  await page.waitFor(`document.querySelector('.upload-layout')`, { timeout: 10000 })
  await page.setFiles('input[type=file]', [pdf])
  await startProcessing(page)
  await openUploadedReview(page, 'reload-me')
  await waitForBlocks(page, 1, { timeout: 30000 })
  await page.waitFor(`document.querySelector('[data-lock=held]')`, { timeout: 10000 })
  check('M2 (uploaded document): opening it from the queue takes the lock by itself', (await editable(page)) && !(await startButton(page)))
  await editEverything(page)
  await page.waitFor(`document.querySelector('.save-status--saved')`, { timeout: 15000 })
  await reopen(page)
  const uploadedAfter = await readEverything(page)
  for (const [name, ok] of expectations(uploadedAfter)) check(`M1 (uploaded document, F5): ${name} is still there`, ok, JSON.stringify(uploadedAfter))
  check('the original of the uploaded document is still shown after the refresh (the file was kept too)', await page.waitFor(`document.querySelector('.original-viewer canvas, .original-viewer img')`, { timeout: 15000 }).then(() => true).catch(() => false))

  // ------------------------------------------------------------------ privacy: signing out wipes what the reload kept
  await page.click('a.sidebar__logout')
  await page.waitFor(`location.pathname === '/login'`, { timeout: 10000 })
  await sleep(500)
  const kept = await page.eval(`sessionStorage.getItem('aidp.dev.mockDocuments.v1')`)
  const keptFiles = await page.eval(`Object.keys(sessionStorage).filter((key) => key.startsWith('aidp.dev.mockDocumentFile.v1:')).length`)
  check('signing out wipes the saved documents and their files from the tab (the next user never sees them)', (kept === null || kept === '[]') && keptFiles === 0, `${kept?.slice(0, 40)} / files ${keptFiles}`)
  void BASE_URL
})
