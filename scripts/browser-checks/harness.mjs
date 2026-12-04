// Tiny runner for the browser checks. Every check is recorded as PASS or FAIL and
// the process exits with a non-zero code when one fails. Nothing is simulated:
// the checks drive a real Chrome/Edge against the running dev server.
//
//   npm run dev -- --port 5199        (in one terminal)
//   node scripts/browser-checks/layout.check.mjs   (in another)
//
// BASE_URL overrides the address (default http://localhost:5199).

import { launchBrowser, sleep } from './cdp.mjs'

export const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5199'
export const REVIEW_URL = `${BASE_URL}/corrections/review/demo-review-8-pages`

// No single script may run forever: after this long the script reports a FAILURE (with the last check that ran), closes its browser and exits.
// The longest script takes a few minutes; CHECK_TIMEOUT_MS overrides the limit.
export const SCRIPT_TIMEOUT_MS = Number(process.env.CHECK_TIMEOUT_MS) || 15 * 60 * 1000

export async function runChecks(title, body) {
  const results = []
  const browser = await launchBrowser()
  const check = (name, passed, detail = '') => {
    results.push({ name, passed: Boolean(passed), detail })
    console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}${detail && !passed ? `  -> ${detail}` : ''}`)
  }
  console.log(`\n=== ${title} ===`)
  const watchdog = setTimeout(async () => {
    console.log(`FAIL  ${title}: no result after ${Math.round(SCRIPT_TIMEOUT_MS / 60000)} minutes (the last check that ran: ${results.at(-1)?.name ?? 'none'}); the browser is closed and the script stopped`)
    await browser.close().catch(() => {})
    process.exit(2)
  }, SCRIPT_TIMEOUT_MS)
  try {
    await body({ browser, check })
  } catch (error) {
    check(`script error: ${error.message}`, false)
  } finally {
    clearTimeout(watchdog)
    await browser.close()
  }
  const failed = results.filter((result) => !result.passed).length
  console.log(`--- ${title}: ${results.length - failed} passed, ${failed} failed`)
  process.exitCode = failed > 0 ? 1 : 0
  return results
}

// Opens the demo review page and waits until the editor and the original page are shown.
export async function openReview(page, { width = 1280, height = 800, language = 'ar' } = {}) {
  await page.setViewport(width, height)
  await page.goto(REVIEW_URL)
  await page.waitFor(`document.querySelector('.original-viewer')`)
  await setLanguage(page, language)
  await waitForEditor(page)
  await waitForBlocks(page, 1, { timeout: 20000 }) // the demo extraction fills the page (the review screen is loaded lazily)
  // The viewer toolbar is disabled until the PDF has been opened.
  await page.waitFor(`document.querySelector('.viewer-toolbar button:not([disabled])')`, { timeout: 15000 })
}

export async function setLanguage(page, language) {
  await page.eval(`document.querySelector('.lang-switch__option[lang=${language}]').click()`)
  await page.waitFor(`document.documentElement.lang === '${language}'`)
}

// The real upload flow (decision 41): with a file selected on the upload page, "Start processing" registers the
// document (Pending) and queues it; nothing opens by itself. Resolves once the page confirms the registration.
export async function startProcessing(page, { timeout = 20000 } = {}) {
  await page.waitFor(`document.querySelector('.upload-actions__start.button--primary:not([disabled])')`, { timeout })
  await page.click('.upload-actions__start.button--primary')
  await page.waitFor(`document.querySelector('.upload-actions .alert--success')`, { timeout })
}

// After startProcessing: goes to the correction queue with the in-app link (a reload would empty the temporary
// store), waits until the document leaves Pending / Processing (the simulated queue works in the background) and
// opens its review from the list. `fileName` picks the row.
export async function openUploadedReview(page, fileName, { timeout = 60000 } = {}) {
  await page.eval(`document.querySelector('.upload-actions .alert--success a.inline-link').click()`)
  await page.waitFor(`location.pathname === '/corrections'`, { timeout: 10000 })
  const row = `[...document.querySelectorAll('.queue-item')].find((li) => li.textContent.includes(${JSON.stringify(fileName)}))`
  await page.waitFor(`(() => { const li = ${row}; return li && li.dataset.state !== 'pending' && li.dataset.state !== 'processing' })()`, { timeout })
  await page.eval(`${row}.querySelector('a.button--primary').click()`)
  await page.waitFor(`location.pathname.includes('/corrections/review/')`, { timeout: 10000 })
}

// Collapses (false) or expands (true) the docked sidebar with the header menu button.
export async function setSidebarOpen(page, open) {
  const isOpen = await page.eval(`getComputedStyle(document.querySelector('.sidebar')).display !== 'none'`)
  if (isOpen !== open) await page.click('.app-header__menu')
  await page.waitFor(`(getComputedStyle(document.querySelector('.sidebar')).display !== 'none') === ${open}`)
}

// ---- the document editor (M1) -----------------------------------------------------------------------------------------------------
// The review's unified editor is ONE rich-text surface (`.doc-prose`, ProseMirror). Its top-level children are the blocks of the page in
// reading order: p, h1..h6, .doc-field, table.doc-table, .doc-unclassified. These helpers drive it like a person does: real selection,
// real key events, real text insertion, real mouse clicks on the toolbar.
export const EDITOR = '.doc-prose'
export const BLOCKS = `${EDITOR} > [data-id]`

export async function waitForEditor(page, { timeout = 15000 } = {}) {
  await page.waitFor(`document.querySelector('${EDITOR}')`, { timeout })
}

// The blocks as { id, tag, kind, text, align, size } (text of a field is "key | value"; a table is its cells' text joined by " | " per row).
export const docBlocks = (page) =>
  page.eval(`[...document.querySelectorAll('${BLOCKS}')].map((el) => {
    const kind = el.matches('.doc-field') ? 'field' : el.matches('table') ? 'table' : el.matches('.doc-unclassified') ? 'unclassified' : /^H[1-6]$/.test(el.tagName) ? 'heading' : 'paragraph'
    const clean = (n) => n.innerText.replace(/\u200b/g, '')
    const text = kind === 'field' ? [...el.querySelectorAll('.doc-field__key, .doc-field__value')].map(clean).join(' | ')
      : kind === 'table' ? [...el.querySelectorAll('tr')].map((tr) => [...tr.cells].map(clean).join(' | ')).join(' // ')
      : clean(el)
    return { id: el.dataset.id, tag: el.tagName, kind, text, align: el.dataset.align ?? null, size: el.dataset.size ? Number(el.dataset.size) : null }
  })`)

// Puts the selection inside the element matched by `selector` (a CSS selector, looked up in the document), `start`..`end` characters
// in (a line break counts as one character), and focuses the editor so the toolbar and typing act on it.
export async function selectIn(page, selector, start = 0, end = start) {
  const found = await page.eval(`(() => {
    const root = document.querySelector(${JSON.stringify(selector)})
    if (!root) return false
    document.querySelector('${EDITOR}').focus()
    const locate = (target) => {
      let seen = 0
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
      let node
      while ((node = walker.nextNode())) {
        if (node.nodeType === 3) {
          const text = node.nodeValue.replace(/\u200b/g, '')
          if (target <= seen + text.length) return [node, Math.min(target - seen, node.nodeValue.length)]
          seen += text.length
        } else if (node.tagName === 'BR' && !node.classList.contains('ProseMirror-trailingBreak')) {
          if (target <= seen) return [node.parentNode, [...node.parentNode.childNodes].indexOf(node)]
          seen += 1
        }
      }
      return [root, root.childNodes.length]
    }
    const [a, ao] = locate(${start})
    const [b, bo] = locate(${end})
    const range = document.createRange()
    range.setStart(a, ao)
    range.setEnd(b, bo)
    const selection = getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    return true
  })()`)
  if (!found) throw new Error(`No element for ${selector}`)
  await sleep(120) // ProseMirror reads the DOM selection on selectionchange
}

export const blockSelector = (index) => `${EDITOR} > [data-id]:nth-child(${index + 1})`
export const selectInBlock = (page, index, start = 0, end = start) => selectIn(page, blockSelector(index), start, end)

// Replaces the text of a block (or of `selector`) by typing: selects it all, then inserts the text like the keyboard / an IME does.
export async function replaceText(page, selector, text) {
  const length = await page.eval(`document.querySelector(${JSON.stringify(selector)}).innerText.replace(/\u200b/g, '').replace(/\\n$/, '').length`)
  await selectIn(page, selector, 0, length)
  if (text === '') await page.key('Backspace', { code: 'Backspace', vk: 8 })
  else await page.type(text)
  await sleep(120)
}

// Clicks a toolbar command (a real mouse click) and waits a moment for the editor to apply it.
export async function toolbar(page, command) {
  await page.click(`[data-toolbar] [data-command="${command}"]`)
  await sleep(150)
}

export const toolbarState = (page) =>
  page.eval(`Object.fromEntries([...document.querySelectorAll('[data-toolbar] [data-command]')].map((el) => [el.dataset.command, { disabled: el.disabled, pressed: el.getAttribute('aria-pressed'), value: el.value ?? null }]))`)

// Waits for the debounced commit of the editor (400 ms) and the autosave.
export const flushEditor = () => sleep(900)

// Pastes `html` and / or `text` like the browser does (a real ClipboardEvent on the editor, dispatched at the focused selection).
export const pasteInto = (page, { html = '', text = '' }) =>
  page.eval(`(() => {
    const data = new DataTransfer()
    if (${JSON.stringify(html)}) data.setData('text/html', ${JSON.stringify(html)})
    data.setData('text/plain', ${JSON.stringify(text)})
    const event = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
    document.querySelector('${EDITOR}').dispatchEvent(event)
    return event.defaultPrevented
  })()`)

// ---- small helpers for the older checks (they used to read textareas of the card editor) -----------------------------------------------
export const waitForBlocks = (page, minimum = 1, { timeout = 15000 } = {}) => page.waitFor(`document.querySelectorAll('${BLOCKS}').length >= ${minimum}`, { timeout })
export const blockCount = (page) => page.eval(`document.querySelectorAll('${BLOCKS}').length`)
export const editorHasText = (page, text) => page.eval(`document.querySelector('${EDITOR}')?.innerText.includes(${JSON.stringify(text)}) ?? false`)
export const blockTextAt = (page, index = 0) => page.eval(`(document.querySelectorAll('${BLOCKS}')[${index}]?.innerText ?? '').split('​').join('').trim()`)
// Replaces the text of the first block (what the old checks did with the first textarea): select it all, type.
export const typeInFirstBlock = (page, text) => replaceText(page, blockSelector(0), text)
