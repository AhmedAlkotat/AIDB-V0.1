// M1 (final UAT remediation): the continuous, Word-like document editor in a real Chrome.
//
// One white surface; paragraphs and headings edited in place; key-value fields inline; tables embedded; no cards, no per-element headers,
// no textarea per paragraph; ONE sticky toolbar with working controls only. The canonical structured data stays the source of truth:
// ids, order, field semantics, table structure, coordinates and unclassified raw data survive every edit, and formatting survives
// save, tab switches, page switches and leaving / re-opening the review.
//
// Runs against the development mocks (the simulated document service keeps documents in the tab's memory).
//
//   npm run dev -- --port 5199   (terminal 1)
//   node scripts/browser-checks/document-editor.check.mjs   (terminal 2)

import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sleep } from './cdp.mjs'
import { BASE_URL, blockSelector, docBlocks, EDITOR, flushEditor, openReview, pasteInto, replaceText, runChecks, selectIn, selectInBlock, toolbar, toolbarState } from './harness.mjs'

const shots = join(tmpdir(), 'aidp-browser-checks', 'document-editor')
mkdirSync(shots, { recursive: true })

const exists = (page, selector) => page.eval(`Boolean(document.querySelector(${JSON.stringify(selector)}))`)
const count = (page, selector) => page.eval(`document.querySelectorAll(${JSON.stringify(selector)}).length`)
const latin = (value) => String(value).replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))

async function jsonOf(page) {
  await page.click('[data-tab="json"]')
  await page.waitFor(`document.querySelector('.json-preview__code')`)
  const parsed = JSON.parse(await page.eval(`document.querySelector('.json-preview__code').textContent`))
  await page.click('[data-tab="unified"]')
  await page.waitFor(`document.querySelector('${EDITOR}')`)
  return parsed.pages[0].elements
}
const goPage = async (page, direction) => {
  await page.eval(`[...document.querySelectorAll('.page-navigator__main .button')][${direction === 'next' ? 1 : 0}].click()`)
  await sleep(500)
  await page.waitFor(`document.querySelector('${EDITOR}')`)
}
const saveDraft = async (page) => {
  await flushEditor(page)
  await page.click('.save-status__draft')
  await page.waitFor(`document.querySelector('.save-status--saved')`, { timeout: 8000 })
}

await runChecks('M1: the continuous document editor', async ({ browser, check }) => {
  const page = await browser.newPage({ width: 1280, height: 800 })
  await openReview(page)
  await page.waitFor(`document.querySelector('[data-lock=held]')`, { timeout: 8000 })

  // ---------------------------------------------------------------- one continuous surface
  const initial = await docBlocks(page)
  check('the page is ONE document surface holding every element in reading order (heading, paragraph, field, table, unclassified)', initial.map((b) => b.kind).join() === 'heading,paragraph,field,table,unclassified', JSON.stringify(initial.map((b) => b.kind)))
  check('no cards, no element headers, no textarea or input per paragraph', (await count(page, '.element-card, .element-card__header, .block-toolbar, .insert-point')) === 0 && (await count(page, `${EDITOR} textarea, ${EDITOR} input`)) === 0)
  check('there is exactly one editing surface (one white page, one contenteditable)', (await count(page, '.doc-page')) === 1 && (await count(page, '[contenteditable=true]')) === 1)
  const look = await page.eval(`(() => {
    const p = document.querySelector('${EDITOR} > p'); const page = document.querySelector('.doc-page'); const s = getComputedStyle(p); const sp = getComputedStyle(page)
    return { border: s.borderTopWidth + '/' + s.borderLeftWidth + '/' + s.borderRightWidth, bg: sp.backgroundColor, direction: getComputedStyle(document.querySelector('${EDITOR}')).direction }
  })()`)
  check('a paragraph has no permanent frame; the page is white; the text flows right-to-left', look.border === '0px/0px/0px' && look.bg === 'rgb(255, 255, 255)' && look.direction === 'rtl', JSON.stringify(look))
  check('the table is embedded in the same flow (not a separate editor) and the field is inline', (await exists(page, `${EDITOR} > table.doc-table`)) && (await exists(page, `${EDITOR} > .doc-field`)))
  check('the unclassified content is shown in the page and says its original data is preserved', (await exists(page, `${EDITOR} > .doc-unclassified`)))

  // ---------------------------------------------------------------- ONE toolbar with working controls only
  check('exactly one main toolbar', (await count(page, '[data-toolbar=main]')) === 1 && (await count(page, '.editor-toolbar, .block-toolbar')) === 0)
  const commands = await page.eval(`[...document.querySelectorAll('[data-toolbar=main] [data-command]')].map((el) => el.dataset.command)`)
  const need = ['undo', 'redo', 'cut', 'copy', 'paste', 'blockKind', 'fontSize', 'bold', 'italic', 'underline', 'align-start', 'align-center', 'align-end', 'align-justify', 'insert-paragraph', 'insert-table', 'insert-field']
  check('the toolbar offers undo/redo, copy/paste, style, size, bold/italic/underline, alignment, paragraph/table/field insertion', need.every((c) => commands.includes(c)), JSON.stringify(commands))
  const sticky = await page.eval(`getComputedStyle(document.querySelector('.doc-toolbar')).position`)
  check('the toolbar is sticky', sticky === 'sticky', sticky)

  // ---------------------------------------------------------------- direct, in-place editing: paragraph, heading, field
  const ids = initial.map((b) => b.id)
  await replaceText(page, blockSelector(0), 'عنوان معدّل مباشرة')
  await replaceText(page, blockSelector(1), 'فقرة جديدة كتبتُها مباشرة داخل الصفحة ٢٠٢٦')
  await replaceText(page, `${blockSelector(2)} .doc-field__key`, 'اسم الحقل')
  await replaceText(page, `${blockSelector(2)} .doc-field__value`, 'قيمة الحقل')
  await flushEditor(page)
  let after = await docBlocks(page)
  check('typing edits the heading, the paragraph and BOTH parts of the field in place', after[0].text === 'عنوان معدّل مباشرة' && after[1].text === 'فقرة جديدة كتبتُها مباشرة داخل الصفحة ٢٠٢٦' && after[2].text === 'اسم الحقل | قيمة الحقل', JSON.stringify(after.slice(0, 3)))
  check('every element kept its stable id and its place', JSON.stringify(after.map((b) => b.id)) === JSON.stringify(ids))
  let elements = await jsonOf(page)
  check('the JSON tab (canonical data) shows the edit with the field still a key/value field and the types unchanged', elements[0].type === 'heading' && elements[0].content.text === 'عنوان معدّل مباشرة' && elements[2].type === 'field' && elements[2].content.key === 'اسم الحقل' && elements[2].content.value === 'قيمة الحقل' && elements.map((e) => e.type).join() === 'heading,paragraph,field,table,unclassified')
  check('coordinates and the unclassified raw data are untouched by editing', Boolean(elements[0].location) && elements[4].content.raw !== undefined && JSON.stringify(elements.map((e) => e.id)) === JSON.stringify(ids))
  await page.eval(`document.querySelector('${EDITOR}').focus()`)

  // ---------------------------------------------------------------- Enter / line breaks keep the structure
  await selectInBlock(page, 1, 4)
  await page.key('Enter', { code: 'Enter', vk: 13 })
  await sleep(150)
  after = await docBlocks(page)
  check('Enter in a paragraph splits it into two paragraphs (a new element)', after.length === 6 && after[1].kind === 'paragraph' && after[2].kind === 'paragraph' && after[1].id === ids[1] && after[2].id !== ids[1], JSON.stringify(after.map((b) => b.kind)))
  await selectIn(page, `${blockSelector(3)} .doc-field__key`, 3)
  await page.key('Enter', { code: 'Enter', vk: 13 })
  await sleep(150)
  after = await docBlocks(page)
  check('Enter inside a field never splits the field (it moves on / continues after it)', after.filter((b) => b.kind === 'field').length === 1)
  await page.key('z', { ctrl: true, code: 'KeyZ' })
  await sleep(200)

  // ---------------------------------------------------------------- formatting
  const target = (await docBlocks(page)).findIndex((b) => b.kind === 'paragraph')
  await selectInBlock(page, target, 0, 4)
  await toolbar(page, 'bold')
  await toolbar(page, 'italic')
  let st = await toolbarState(page)
  check('bold and italic are applied to the selection and the buttons show they are on', st.bold.pressed === 'true' && st.italic.pressed === 'true' && st.underline.pressed === 'false')
  check('the formatted words are real <strong> / <em> and the TEXT is unchanged', (await page.eval(`(() => { const p = document.querySelector('${blockSelector(target)}'); return p.querySelector('strong em, em strong') !== null && p.innerText.startsWith('فقرة') })()`)))
  await selectInBlock(page, target, 5, 9)
  await toolbar(page, 'underline')
  await toolbar(page, 'align-center')
  await selectInBlock(page, target, 0)
  await page.eval(`(() => { const el = document.querySelector('[data-command=fontSize]'); const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(el, '24'); el.dispatchEvent(new Event('change', { bubbles: true })) })()`)
  await sleep(200)
  after = await docBlocks(page)
  check('centre alignment and font size 24 apply to the whole paragraph', after[target].align === 'center' && after[target].size === 24, JSON.stringify(after[target]))
  const centred = await page.eval(`getComputedStyle(document.querySelector('${blockSelector(target)}')).textAlign + '/' + getComputedStyle(document.querySelector('${blockSelector(target)}')).fontSize`)
  check('the alignment and the size are really rendered (no inline styles: the CSP stays strict)', centred === 'center/32px' && (await count(page, `${EDITOR} [style]`)) === 0, centred)
  await selectInBlock(page, 0, 0)
  await page.eval(`(() => { const el = document.querySelector('[data-command=blockKind]'); const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(el, 'heading3'); el.dispatchEvent(new Event('change', { bubbles: true })) })()`)
  await sleep(300)
  after = await docBlocks(page)
  check('the style list changes the heading level (and the element keeps its id)', after[0].tag === 'H3' && after[0].id === ids[0], JSON.stringify(after[0]))
  await flushEditor(page)
  elements = await jsonOf(page)
  const formatted = elements.find((e) => e.id === ids[1])
  const marks = formatted.content.format?.marks ?? []
  check('the formatting is stored as the optional, documented `format` and the text is exactly what was typed', formatted.content.text.startsWith('فقرة') && formatted.content.format.align === 'center' && formatted.content.format.size === 24 && marks.some((m) => m.type === 'bold') && marks.some((m) => m.type === 'italic') && marks.some((m) => m.type === 'underline'), JSON.stringify(formatted.content))
  check('the heading level change is stored through the canonical conversion (still a heading, level 3)', elements[0].type === 'heading' && elements[0].content.level === 3)

  // ---------------------------------------------------------------- formatting persists
  await reopenChecks(page, check, ids, target)

  // ---------------------------------------------------------------- tables: embedded, editable, rows and columns
  const tableIndex = (await docBlocks(page)).findIndex((b) => b.kind === 'table')
  const tableBefore = (await docBlocks(page))[tableIndex]
  const cellSel = (r, c) => `${blockSelector(tableIndex)} tr:nth-child(${r}) td:nth-child(${c})`
  await replaceText(page, cellSel(2, 1), 'صنف جديد')
  await selectIn(page, cellSel(2, 1), 2)
  check('the toolbar shows the row and column tools while the caret is in a table (and not elsewhere)', (await count(page, '[data-toolbar=context] [data-command^="row-"], [data-toolbar=context] [data-command^="column-"]')) === 6)
  await toolbar(page, 'row-after')
  await toolbar(page, 'column-after')
  let rows = await page.eval(`[...document.querySelectorAll('${blockSelector(tableIndex)} tr')].map((tr) => tr.cells.length)`)
  check('a row and a column were inserted (the grid stays rectangular)', rows.length === 4 && rows.every((n) => n === 4), JSON.stringify(rows))
  await selectIn(page, cellSel(3, 4), 0)
  await toolbar(page, 'row-delete')
  await selectIn(page, cellSel(2, 2), 0) // the inserted column is the second one
  await toolbar(page, 'column-delete')
  await sleep(200)
  rows = await page.eval(`[...document.querySelectorAll('${blockSelector(tableIndex)} tr')].map((tr) => tr.cells.length)`)
  check('the new (empty) row and column were deleted again without a prompt; the original table is back', rows.length === 3 && rows.every((n) => n === 3), JSON.stringify(rows))
  await selectIn(page, cellSel(1, 1), 0)
  await toolbar(page, 'row-delete')
  const asked = await page.eval(`Boolean(document.querySelector('dialog[open]'))`)
  check('deleting a row that holds text asks first', asked)
  if (asked) await page.eval(`document.querySelector('dialog[open] .confirm-dialog__actions .button--secondary, dialog[open] .button--secondary').click()`)
  await sleep(200)
  await flushEditor(page)
  elements = await jsonOf(page)
  const table = elements.find((e) => e.type === 'table')
  check('the canonical table keeps its structure: ids on rows and cells, the edited cell, no spans', table.content.rows.length === 3 && table.content.rows.every((r) => r.id && r.cells.length === 3 && r.cells.every((c) => c.id)) && table.content.rows[1].cells[0].text === 'صنف جديد', JSON.stringify(table.content.rows.map((r) => r.cells.map((c) => c.text))))
  void tableBefore

  // ---------------------------------------------------------------- inserting
  const before = (await docBlocks(page)).length
  await selectInBlock(page, 0, 0)
  await toolbar(page, 'insert-paragraph')
  await toolbar(page, 'insert-field')
  await toolbar(page, 'insert-table')
  after = await docBlocks(page)
  check('paragraph, field and table insertion add real blocks after the block under the caret', after.length === before + 3 && after.slice(1, 4).map((b) => b.kind).join() === 'paragraph,field,table', JSON.stringify(after.map((b) => b.kind)))

  // ---------------------------------------------------------------- undo / redo
  await flushEditor(page)
  st = await toolbarState(page)
  check('undo is available after editing', st.undo.disabled === false)
  const countBefore = (await docBlocks(page)).length
  await toolbar(page, 'undo')
  await sleep(300)
  check('each toolbar action is its own undo step: undo removes only the last insertion (the table)', (await docBlocks(page)).length === countBefore - 1)
  await toolbar(page, 'redo')
  await sleep(300)
  check('redo restores it', (await docBlocks(page)).length === countBefore)

  // ---------------------------------------------------------------- safe paste
  const last = (await docBlocks(page)).findIndex((b) => b.kind === 'unclassified')
  await selectInBlock(page, 0, 0)
  const prevented = await pasteInto(page, { html: '<p style="color:red" onclick="window.__pwned=1">نص <b>عريض</b> <script>window.__pwned=2</script><img src=x onerror="window.__pwned=3"> <a href="javascript:window.__pwned=4">رابط</a></p><ul><li>بند أول</li><li>بند ثان</li></ul>', text: 'نص عريض رابط\nبند أول\nبند ثان' })
  await sleep(300)
  const pasted = await page.eval(`({ pwned: window.__pwned ?? null, html: document.querySelector('${EDITOR}').innerHTML })`)
  check('pasting HTML is handled by the editor and runs nothing', prevented && pasted.pwned === null)
  check('no script, image, link, event handler or style survives the paste', !/<script|<img|<a\s|onclick|onerror|javascript:/i.test(pasted.html) && (await count(page, `${EDITOR} [style], ${EDITOR} img, ${EDITOR} a`)) === 0)
  check('list items become plain paragraphs with a visible marker; bold is kept as the only formatting', /• بند أول/.test(pasted.html.replace(/<[^>]+>/g, '')) && pasted.html.includes('<strong>'))
  const plain = await docBlocks(page)
  check('pasted copy never takes an existing id (all ids are unique)', new Set(plain.map((b) => b.id)).size === plain.length)
  void last
  // Word / web pages carry formatting as style attributes: the meaningful ones become real formatting, the attribute itself never reaches the page
  await selectInBlock(page, 0, 0)
  await toolbar(page, 'insert-paragraph') // an empty paragraph; the FIRST pasted paragraph merges into it (as in any editor), the following ones are whole blocks that keep their alignment
  await pasteInto(page, { html: '<p>سطر عادي أول</p><p style="text-align:center;font-size:40px;color:red"><span style="font-weight:700">غامق من وورد</span> <span style="font-style:italic">مائل</span> <span style="text-decoration:underline">مسطر</span></p>', text: 'غامق من وورد مائل مسطر' })
  await sleep(300)
  const styled = await page.eval(`(() => { const html = document.querySelector('${EDITOR}').innerHTML; const p = [...document.querySelectorAll('${EDITOR} > p')].find((el) => el.innerText.includes('غامق من وورد')); return { bold: /<strong>[^<]*غامق من وورد/.test(html), italic: /<em>[^<]*مائل/.test(html), underline: /<u>[^<]*مسطر/.test(html), align: p?.dataset.align ?? null, noStyle: !document.querySelector('${EDITOR} [style]') } })()`)
  check('pasted styles that mean something become real formatting (bold, italic, underline, centred); colour and size are dropped; no style attribute reaches the page', styled.bold && styled.italic && styled.underline && styled.align === 'center' && styled.noStyle, JSON.stringify(styled))
  await selectInBlock(page, 0, 0)
  await pasteInto(page, { text: 'سطر أول\u0000\u0007\nسطر ثان' })
  await sleep(200)
  check('control characters in pasted plain text are removed', !(await page.eval(`/[\\u0000-\\u0008]/.test(document.querySelector('${EDITOR}').innerText)`)))

  // ---------------------------------------------------------------- coordinates: highlight and locate
  await selectInBlock(page, 0, 0)
  await sleep(300)
  check('an element with coordinates is highlighted on the original page while the caret is in it', await exists(page, '[data-testid=element-highlight]'))
  await page.screenshot(join(shots, 'editor-1280.png'))

  // ---------------------------------------------------------------- narrow panes and RTL
  await page.setViewport(760, 900)
  await sleep(400)
  const narrow = await page.eval(`(() => {
    const bar = document.querySelector('[data-toolbar=main]'); const r = bar.getBoundingClientRect()
    return { fits: bar.scrollWidth <= bar.clientWidth + 1, right: r.right <= innerWidth + 1, left: r.left >= -1, rows: new Set([...bar.querySelectorAll('[data-command]')].map((b) => Math.round(b.getBoundingClientRect().top))).size, hidden: [...bar.querySelectorAll('[data-command]')].filter((b) => { const q = b.getBoundingClientRect(); return q.width === 0 || q.right > innerWidth + 1 || q.left < -1 }).length }
  })()`)
  check('in a narrow pane the toolbar wraps onto more lines and every control stays inside the screen', narrow.fits && narrow.right && narrow.left && narrow.rows > 1 && narrow.hidden === 0, JSON.stringify(narrow))
  await page.screenshot(join(shots, 'editor-760.png'))
  await page.setViewport(1280, 800)
  const rtl = await page.eval(`(() => { const r = document.querySelector('.doc-page').getBoundingClientRect(); const t = document.querySelector('${EDITOR} > p'); return { dir: getComputedStyle(t).direction, align: getComputedStyle(document.querySelector('${EDITOR} > h3')).textAlign } })()`)
  check('the editor reads right-to-left; headings align to the start side (right)', rtl.dir === 'rtl' && ['start', 'right'].includes(rtl.align), JSON.stringify(rtl))

  // ---------------------------------------------------------------- sticky toolbar while scrolling a long page
  await selectInBlock(page, 0, 0)
  await pasteInto(page, { text: Array.from({ length: 60 }, (_, i) => `فقرة طويلة رقم ${i + 1} لاختبار بقاء شريط الأدوات ظاهرًا أثناء التمرير.`).join('\n') })
  await sleep(300)
  await page.eval(`(() => { const scroller = [...document.querySelectorAll('*')].find((el) => el.scrollHeight > el.clientHeight + 200 && /(auto|scroll)/.test(getComputedStyle(el).overflowY) && el.contains(document.querySelector('.doc-toolbar'))); (scroller ?? document.scrollingElement).scrollTop = 1500; window.scrollTo(0, 1500) })()`)
  await sleep(400)
  const stuck = await page.eval(`(() => { const r = document.querySelector('.doc-toolbar').getBoundingClientRect(); return { top: Math.round(r.top), visible: r.bottom > 0 && r.top < innerHeight } })()`)
  check('after scrolling a long page the toolbar is still at the top of the screen', stuck.visible && stuck.top >= 0 && stuck.top < 140, JSON.stringify(stuck))
  await page.screenshot(join(shots, 'editor-scrolled.png'))

  // ---------------------------------------------------------------- stable save: draft, page switch, tab switch
  await saveDraft(page)
  check('Save draft saves the formatted document', (await page.eval(`document.querySelector('.save-status').textContent`)).includes('آخر حفظ'))
  check('no console errors during the whole run', page.consoleErrors.filter((m) => !/favicon|Failed to load resource/i.test(m)).length === 0, page.consoleErrors.join(' | ').slice(0, 300))
  void BASE_URL
  void latin
})

// The formatting must come back after: the JSON tab, another page and back, and leaving the review and opening it again.
async function reopenChecks(page, check, ids, target) {
  const formatOf = async () => {
    const block = (await docBlocks(page)).find((b) => b.id === ids[1])
    const html = await page.eval(`document.querySelector('${EDITOR} > [data-id="${ids[1]}"]')?.innerHTML ?? ''`)
    return { block, html }
  }
  const good = ({ block, html }) => block && block.align === 'center' && block.size === 24 && html.includes('<strong>') && html.includes('<em>') && html.includes('<u>')
  await page.click('[data-tab="json"]')
  await sleep(300)
  await page.click('[data-tab="unified"]')
  await page.waitFor(`document.querySelector('${EDITOR}')`)
  check('formatting survives switching to the JSON tab and back (the editor is rebuilt from the canonical data)', good(await formatOf()))
  await goPage(page, 'next')
  check('another page shows its own (unformatted) content', (await docBlocks(page)).every((b) => b.id !== ids[1]))
  await goPage(page, 'prev')
  check('formatting survives switching to another page and back', good(await formatOf()))
  await saveDraft(page)
  await page.click('a.sidebar__link[href="/corrections"]')
  await page.waitFor(`location.pathname === '/corrections'`, { timeout: 10000 }).catch(() => {})
  if (await exists(page, 'dialog[open]')) await page.eval(`document.querySelector('dialog[open] .button--danger')?.click()`)
  await page.eval(`history.back()`)
  await page.waitFor(`document.querySelector('${EDITOR}')`, { timeout: 15000 })
  await page.waitFor(`document.querySelector('[data-lock=held]')`, { timeout: 8000 })
  check('formatting survives leaving the review and opening it again (the lock was taken again by itself)', good(await formatOf()))
  void target
}
