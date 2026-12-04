// Shared by the manual-UAT regression checks (mock mode and HTTP mode): edits EVERY kind of content of a review page the way a person does
// (real selection, real typing, real toolbar clicks) and reads the page back, so the same scenario can be run before and after a browser reload.
//
//   editEverything(page)  -> the values it wrote
//   readEverything(page)  -> what the page shows now (compare with the written values)

import { sleep } from './cdp.mjs'
import { blockSelector, docBlocks, EDITOR, replaceText, selectInBlock, toolbar } from './harness.mjs'

export const WRITTEN = Object.freeze({
  heading: 'عنوان محفوظ بعد التحديث',
  paragraph: 'فقرة معدلة وتبقى بعد التحديث',
  fieldValue: 'قيمة-حقل-771',
  cell: 'خلية-99',
  inserted: 'فقرة جديدة مضافة',
})

const indexOfKind = (blocks, kind) => blocks.findIndex((block) => block.kind === kind)

export async function editEverything(page) {
  const blocks = await docBlocks(page)
  const heading = indexOfKind(blocks, 'heading')
  const paragraph = indexOfKind(blocks, 'paragraph')
  const field = indexOfKind(blocks, 'field')
  const table = indexOfKind(blocks, 'table')
  if ([heading, paragraph, field, table].some((index) => index < 0)) throw new Error(`the page lacks a heading, paragraph, field or table: ${JSON.stringify(blocks.map((block) => block.kind))}`)

  await replaceText(page, blockSelector(heading), WRITTEN.heading)
  await replaceText(page, blockSelector(paragraph), WRITTEN.paragraph)
  await selectInBlock(page, paragraph, 0, 4)
  await toolbar(page, 'bold')
  await selectInBlock(page, paragraph, 0)
  await toolbar(page, 'align-center')
  await page.eval(`(() => { const el = document.querySelector('[data-command=fontSize]'); const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(el, '24'); el.dispatchEvent(new Event('change', { bubbles: true })) })()`)
  await sleep(150)
  await replaceText(page, `${blockSelector(field)} .doc-field__value`, WRITTEN.fieldValue)
  await replaceText(page, `${blockSelector(table)} td`, WRITTEN.cell)
  // inserted content goes last (it shifts the blocks after it)
  await selectInBlock(page, heading, 0)
  await toolbar(page, 'insert-paragraph')
  await page.type(WRITTEN.inserted)
  await sleep(150)
}

export async function readEverything(page) {
  const blocks = await docBlocks(page)
  const heading = indexOfKind(blocks, 'heading')
  const field = indexOfKind(blocks, 'field')
  const table = indexOfKind(blocks, 'table')
  const paragraph = blocks.findIndex((block) => block.text.includes(WRITTEN.paragraph))
  return {
    kinds: blocks.map((block) => block.kind).join(),
    heading: blocks[heading]?.text ?? null,
    paragraph: blocks[paragraph]?.text ?? null,
    paragraphAlign: blocks[paragraph]?.align ?? null,
    paragraphSize: blocks[paragraph]?.size ?? null,
    paragraphBold: paragraph < 0 ? null : await page.eval(`(document.querySelector('${blockSelector(paragraph)}').querySelector('strong, b')?.innerText ?? '').replace(/​/g, '')`),
    field: blocks[field]?.text ?? null,
    table: blocks[table]?.text ?? null,
    insertedAfterHeading: blocks[heading + 1]?.text === WRITTEN.inserted,
    editorShown: await page.eval(`Boolean(document.querySelector('${EDITOR}'))`),
  }
}

// What every check asserts about the page read back: [name, passed].
export function expectations(read) {
  return [
    ['the edited heading text', read.heading === WRITTEN.heading],
    ['the edited paragraph text', read.paragraph === WRITTEN.paragraph],
    ['the paragraph formatting (bold on the first characters, centred, 24 pt)', Boolean(read.paragraphBold) && WRITTEN.paragraph.startsWith(read.paragraphBold.trim()) && read.paragraphAlign === 'center' && read.paragraphSize === 24],
    ['the edited field value (its key is still the key)', typeof read.field === 'string' && read.field.endsWith(`| ${WRITTEN.fieldValue}`) && !read.field.startsWith('|')],
    ['the edited table cell', typeof read.table === 'string' && read.table.includes(WRITTEN.cell)],
    ['the paragraph inserted after the heading', read.insertedAfterHeading],
  ]
}
