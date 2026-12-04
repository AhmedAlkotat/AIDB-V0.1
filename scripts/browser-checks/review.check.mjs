// Browser checks of the review page behaviour (real Chrome, real clicks and keys):
// L3 toolbar accessibility and focus (the insert menus of the card editor are now the toolbar of the document editor), L5 undo behind modals,
// L6 clipboard failure, L7 Arabic search, P4 review confirmation with pending text, P5 accept
// while processing, StrictMode (the dev server renders inside <StrictMode>).

import { blockCount, blockSelector, blockTextAt, EDITOR, openReview, replaceText, runChecks, selectInBlock, toolbar, waitForBlocks, BASE_URL } from './harness.mjs'
import { sleep } from './cdp.mjs'

const active = (page) => page.eval(`(() => { const a = document.activeElement; return a ? { tag: a.tagName, cls: a.className, label: a.getAttribute('aria-label') ?? '', command: a.dataset?.command ?? '', inEditor: Boolean(a.closest('${EDITOR}')) } : null })()`)
const cards = blockCount
const inputValue = (page, index = 0) => blockTextAt(page, index)

// Types into a block like a user: select its text, replace it, WITHOUT leaving the editor.
const typeIn = (page, index, text) => replaceText(page, blockSelector(index), text)

await runChecks('Review page behaviour', async ({ browser, check }) => {
  const page = await browser.newPage({ width: 1280, height: 900 })
  await openReview(page, { width: 1280, height: 900 })
  await waitForBlocks(page, 3)
  // The unified editor (Batch 2) holds the whole page: the five extracted elements are 3 texts + 1 table + 1 field.
  const tabCounts = await page.eval(`[...document.querySelectorAll('.result-tabs__count')].map((n) => Number(n.textContent.replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x660)))`)
  check('the mock extraction filled page 1 under StrictMode (one result, no duplicate run)', tabCounts.reduce((a, b) => a + b, 0) === 5 && (await cards(page)) === 5, `tabs: ${JSON.stringify(tabCounts)}, cards: ${await cards(page)}`)

  // ---------------------------------------------------------------- L3 (the toolbar is operable and named for assistive technology)
  const names = await page.eval(`[...document.querySelectorAll('[data-toolbar=main] button[data-command]')].map((b) => (b.getAttribute('aria-label') || b.textContent || b.title).trim())`)
  check('L3 every toolbar button has its own accessible name', names.every((n) => n.length > 0) && new Set(names).size === names.length && names.length >= 15, JSON.stringify(names))
  check('L3 the toolbar is a labelled toolbar and its groups are labelled', (await page.eval(`(() => { const t = document.querySelector('[data-toolbar=main]'); return t.getAttribute('role') === 'toolbar' && t.getAttribute('aria-label') && [...t.querySelectorAll('[role=group]')].every((g) => g.getAttribute('aria-label')) })()`)))
  const before = await cards(page)
  await page.eval(`document.querySelector('[data-command="insert-paragraph"]').focus()`)
  await page.pressEnter()
  await page.waitFor(`document.querySelectorAll('${EDITOR} > [data-id]').length === ${before + 1}`)
  let focus = await active(page)
  check('L3 a toolbar button works from the keyboard (Enter) and the focus STAYS on the button (the keyboard user is not thrown into the page)', focus.command === 'insert-paragraph', JSON.stringify(focus))
  await page.click('[data-command="insert-paragraph"]')
  await page.waitFor(`document.querySelectorAll('${EDITOR} > [data-id]').length === ${before + 2}`)
  await sleep(150)
  focus = await active(page)
  check('L3 with the mouse the new block is created and the caret is in the editor, ready to type', focus.inEditor, JSON.stringify(focus))
  await page.type('نص كُتب فور الإدراج')
  await sleep(150)
  check('L3 typing goes straight into the block that was just inserted', (await page.eval(`document.querySelector('${EDITOR}').innerText.includes('نص كُتب فور الإدراج')`)))
  await page.key('z', { ctrl: true, vk: 90 })
  await sleep(300)

  // ---------------------------------------------------------------- L7 (search)
  await typeIn(page, 1, 'ذهب المسؤول إلى المدرسة مع أحمد وعلي')
  await page.eval(`document.activeElement.blur()`)
  await sleep(200)
  const searchSelector = '.doc-toolbar__search input'
  for (const [query, label] of [['مدرسه', 'مدرسة/مدرسه'], ['مسوول', 'مسؤول/مسوول'], ['احمد', 'أحمد/احمد'], ['علي', 'على/علي']]) {
    await page.eval(`(() => { const el = document.querySelector('${searchSelector}'); el.focus(); el.select() })()`)
    await page.type(query)
    await sleep(150)
    const found = await page.eval(`({ summary: document.querySelector('.search-summary')?.textContent ?? '', marks: [...document.querySelectorAll('${EDITOR} .doc-match')].map((m) => m.textContent) })`)
    check(`L7 searching "${query}" finds the text written differently (${label})`, found.marks.length >= 1, JSON.stringify(found))
  }
  // "علي" is highlighted in BOTH spellings found on the page (علي and على).
  await page.eval(`(() => { const el = document.querySelector('${searchSelector}'); el.focus(); el.select() })()`)
  await page.type('علي')
  await sleep(150)
  const both = await page.eval(`[...document.querySelectorAll('${EDITOR} .doc-match')].map((m) => m.textContent)`)
  check('L7 both spellings (علي and على) are highlighted with their ORIGINAL letters', both.includes('علي') && both.includes('على'), JSON.stringify(both))
  check('L7 the stored text is not changed by searching', (await inputValue(page, 1)) === 'ذهب المسؤول إلى المدرسة مع أحمد وعلي')
  await page.eval(`(() => { const el = document.querySelector('${searchSelector}'); el.focus(); el.select() })()`)
  await page.type('')
  await page.key('Backspace', { code: 'Backspace', vk: 8 })
  await page.eval(`(() => { const el = document.querySelector('${searchSelector}'); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(el, ''); el.dispatchEvent(new Event('input', { bubbles: true })) })()`)

  // ---------------------------------------------------------------- L6 (clipboard)
  await page.click('[data-tab="json"]') // the JSON is a tab of the review now
  await page.waitFor(`document.querySelector('.json-preview__code')`)
  const jsonText = await page.eval(`document.querySelector('.json-preview__code').textContent`)
  check('L6 the JSON shows the stored text (not the normalized search form)', jsonText.includes('المدرسة') && !jsonText.includes('المدرسه'))
  check('L6 the JSON preview is read-only (no editable control)', await page.eval(`!document.querySelector('.json-preview__panel textarea, .json-preview__panel input, .json-preview__panel [contenteditable="true"]')`))
  const clip = (impl) => page.eval(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: ${impl} })`)
  const copyButton = '.json-preview__actions button'
  await clip(`{ writeText: () => Promise.reject(new DOMException('denied', 'NotAllowedError')) }`)
  await page.click(copyButton)
  await sleep(300)
  let ui = await page.eval(`({ alert: document.querySelector('.json-preview__error')?.textContent ?? '', role: document.querySelector('.json-preview__error')?.getAttribute('role'), label: document.querySelector('${copyButton}').textContent.trim() })`)
  check('L6 a refused clipboard shows a visible Arabic error with role="alert"', ui.alert.includes('تعذّر النسخ') && ui.role === 'alert', JSON.stringify(ui))
  check('L6 a refused clipboard never says "copied"', !ui.label.includes('تم النسخ'), ui.label)
  await clip(`undefined`)
  await page.click(copyButton)
  await sleep(300)
  ui = await page.eval(`({ alert: Boolean(document.querySelector('.json-preview__error')), label: document.querySelector('${copyButton}').textContent.trim() })`)
  check('L6 no clipboard API at all is also reported as an error', ui.alert && !ui.label.includes('تم النسخ'), JSON.stringify(ui))
  await page.eval(`window.__copied = null`)
  await clip(`{ writeText: (text) => { window.__copied = text; return Promise.resolve() } }`)
  await page.click(copyButton)
  await sleep(300)
  ui = await page.eval(`({ alert: Boolean(document.querySelector('.json-preview__error')), label: document.querySelector('${copyButton}').textContent.trim(), copied: window.__copied })`)
  check('L6 success is shown only after the clipboard accepted the text, and the error disappears', !ui.alert && ui.label.includes('تم النسخ') && ui.copied === jsonText, JSON.stringify({ ...ui, copied: ui.copied?.length }))
  await page.click('[data-tab="unified"]')

  // ---------------------------------------------------------------- L5 (undo behind modals)
  await typeIn(page, 0, 'عنوان بعد التعديل')
  await page.eval(`document.activeElement.blur()`)
  await sleep(150)
  const cardsBefore = await cards(page)
  await selectInBlock(page, (await page.eval(`[...document.querySelectorAll('${EDITOR} > [data-id]')].findIndex((el) => el.classList.contains('doc-unclassified'))`)), 0)
  await toolbar(page, 'delete-block') // preserved raw data: deleting asks for confirmation
  await page.waitFor(`document.querySelector('dialog[open]')`)
  await page.key('z', { ctrl: true, vk: 90 })
  await page.key('z', { ctrl: true, vk: 90 })
  await sleep(200)
  check('L5 Ctrl+Z while a modal dialog is open does not change the document', (await inputValue(page, 0)) === 'عنوان بعد التعديل' && (await cards(page)) === cardsBefore)
  await page.key('y', { ctrl: true, vk: 89 })
  await sleep(100)
  check('L5 Ctrl+Y while a modal dialog is open does nothing either', (await inputValue(page, 0)) === 'عنوان بعد التعديل')
  await page.eval(`document.querySelector('dialog[open] .button--secondary').click()`) // cancel
  await sleep(200)
  await page.eval(`document.activeElement?.blur?.(); document.body.focus()`)
  await page.key('z', { ctrl: true, vk: 90 })
  await sleep(200)
  check('L5 with no dialog open, Ctrl+Z still undoes (normal behaviour preserved)', (await inputValue(page, 0)) !== 'عنوان بعد التعديل', await inputValue(page, 0))
  await page.key('y', { ctrl: true, vk: 89 })
  await sleep(200)
  check('L5 and Ctrl+Y redoes it', (await inputValue(page, 0)) === 'عنوان بعد التعديل', await inputValue(page, 0))

  // ---------------------------------------------------------------- P4
  const reviewButton = '.review-bar .button--primary'
  const reviewedText = `.review-bar__done`
  // (a) the button is clicked WITHOUT blurring the field (as assistive technology can do).
  await typeIn(page, 0, 'نص كتبته للتو')
  await page.eval(`document.querySelector('${reviewButton}').click()`)
  await sleep(1200) // longer than the 400 ms debounce: the late commit must not undo the confirmation
  let p4 = await page.eval(`({ done: Boolean(document.querySelector('${reviewedText}')), invalidated: Boolean(document.querySelector('.review-bar__invalidated')), text: (document.querySelectorAll('${EDITOR} > [data-id]')[0].innerText ?? '').trim() })`)
  const stored = await page.eval(`(() => { document.querySelector('[data-tab="json"]').click(); return null })()`)
  await page.waitFor(`document.querySelector('.json-preview__code')`)
  const json = await page.eval(`JSON.parse(document.querySelector('.json-preview__code').textContent)`)
  const reviewedElement = JSON.stringify(json)
  check('P4 confirming right after typing (no blur) confirms the NEW text and stays confirmed', p4.done && !p4.invalidated && reviewedElement.includes('نص كتبته للتو'), JSON.stringify({ p4, stored }))
  await page.click('[data-tab="unified"]')
  // (b) the normal mouse path
  await typeIn(page, 0, 'تعديل ثانٍ')
  await page.click(reviewButton)
  await sleep(1000)
  p4 = await page.eval(`({ done: Boolean(document.querySelector('${reviewedText}')), text: (document.querySelectorAll('${EDITOR} > [data-id]')[0].innerText ?? '').trim() })`)
  check('P4 a real mouse click right after typing also confirms the new text', p4.done && p4.text === 'تعديل ثانٍ', JSON.stringify(p4))

  // ---------------------------------------------------------------- P5 (accept while processing)
  await page.goto(`${BASE_URL}/corrections/review/demo-review-8-pages`)
  await waitForBlocks(page, 1)
  for (let i = 0; i < 5; i += 1) {
    await page.eval(`[...document.querySelectorAll('.page-navigator__main .button')].find((b) => !b.disabled && b.closest('.page-navigator__main') && b.textContent.length > 0 && b.querySelector('svg') && b === document.querySelectorAll('.page-navigator__main .button')[1]).click()`)
    await sleep(900)
  }
  await page.waitFor(`document.querySelector('.processing__running, .processing .alert, .processing')`)
  await sleep(1200)
  const onPage8 = await page.eval(`document.querySelector('.page-navigator__current')?.textContent ?? ''`)
  check('P5 setup: page 8 (which fails its first mock attempt) is open', /8|٨/.test(onPage8), onPage8)
  // type manual content, then retry (creates a candidate because content exists), then retry again
  await toolbar(page, 'insert-paragraph') // the page of a failed extraction is empty: the paragraph goes into the empty page
  await sleep(250)
  await page.type('نص يدوي في صفحة فاشلة')
  await page.eval(`document.activeElement.blur()`)
  await sleep(300)
  await page.eval(`document.querySelector('.processing .button--secondary').click()`) // retry/reprocess (attempt 2 succeeds)
  await page.waitFor(`document.querySelector('.comparison')`, { timeout: 8000 })
  await page.eval(`[...document.querySelectorAll('.processing .button--secondary')].find((b) => !b.closest('.comparison')).click()`) // reprocess again
  // The server checks the edit lock before a re-processing (decision 47), so the run starts a moment later.
  await page.waitFor(`document.querySelector('.processing__running')`, { timeout: 5000 })
  const acceptState = await page.eval(`(() => { const b = document.querySelector('.comparison__actions .button--primary'); return { disabled: b.disabled, running: Boolean(document.querySelector('.processing__running')) } })()`)
  check('P5 while the page is being processed the accept button is disabled', acceptState.running && acceptState.disabled, JSON.stringify(acceptState))
  await sleep(1200)
  const after = await page.eval(`({ disabled: document.querySelector('.comparison__actions .button--primary')?.disabled, running: Boolean(document.querySelector('.processing__running')) })`)
  check('P5 when the run ends the comparison can be decided again', after.running === false && after.disabled === false, JSON.stringify(after))

  check('no console errors during the whole run', page.consoleErrors.length === 0, page.consoleErrors.join(' | '))
})
