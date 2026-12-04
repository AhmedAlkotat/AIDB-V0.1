// Manual UAT (M1): the development simulation of the server keeps what was saved across a PAGE RELOAD of the same tab.
// (The real HTTP persistence is the Backend's; scripts/browser-checks/manual-uat.check.mjs proves the whole editor pipeline in a real browser.)

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { createDocument } from '../src/domain/document/document.js'
import { serializeDocument } from '../src/domain/document/serialization.js'
import { persistDocumentStore } from '../src/dev/mockStorePersistence.js'
import { createMemoryDocumentStore } from '../src/services/documentStore.js'
import { FILE } from './helpers.js'

const memoryStorage = () => {
  const map = new Map()
  return { map, getItem: (key) => map.get(key) ?? null, setItem: (key, value) => void map.set(key, String(value)), removeItem: (key) => void map.delete(key) }
}
const snapshot = () => serializeDocument(createDocument({ file: FILE, totalPages: 2, selectedPages: [1, 2] }), { includeOriginalExtraction: true })
const paragraph = (id, text) => ({ id, type: 'paragraph', order: 0, content: { text, format: { align: 'center', size: 24, marks: [{ type: 'bold', start: 0, end: 3 }] } }, source: { kind: 'manual', details: {} }, location: null, metadata: {} })
const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

describe('the development store survives a reload of the tab', () => {
  test('a saved edit, with its formatting, is there after a "reload" (a new store reading the same tab storage)', async () => {
    const storage = memoryStorage()
    const first = createMemoryDocumentStore()
    persistDocumentStore(first, storage)
    const id = first.create({ name: 'مستند', snapshot: snapshot(), kind: 'upload', ownerId: 'u', file: new File(['%PDF-1.4 demo'], 'a.pdf', { type: 'application/pdf' }) })
    const stored = first.get(id).snapshot.pages
    await first.savePages(id, [{ ...stored[0], elements: [paragraph('el-1', 'نص جديد محفوظ')] }])
    await settle()

    const second = createMemoryDocumentStore() // the page was reloaded: memory is empty, the tab's storage is not
    persistDocumentStore(second, storage)
    const record = second.get(id)
    assert.ok(record, 'the document is back')
    assert.equal(record.snapshot.pages[0].elements[0].content.text, 'نص جديد محفوظ')
    assert.deepEqual(record.snapshot.pages[0].elements[0].content.format, { align: 'center', size: 24, marks: [{ type: 'bold', start: 0, end: 3 }] })
    assert.equal(record.ownerId, 'u')
    assert.equal(record.file.name, 'a.pdf')
    assert.equal(await record.file.text(), '%PDF-1.4 demo', 'the original file is restored byte for byte')
  })

  test('every later save is kept (the last write wins), and a restored store keeps saving', async () => {
    const storage = memoryStorage()
    const first = createMemoryDocumentStore()
    persistDocumentStore(first, storage)
    const id = first.create({ name: 'م', snapshot: snapshot(), ownerId: 'u' })
    await first.savePages(id, [{ ...first.get(id).snapshot.pages[0], elements: [paragraph('a', 'الأول')] }])
    await first.savePages(id, [{ ...first.get(id).snapshot.pages[0], elements: [paragraph('a', 'الثاني')] }])
    const second = createMemoryDocumentStore()
    persistDocumentStore(second, storage)
    assert.equal(second.get(id).snapshot.pages[0].elements[0].content.text, 'الثاني')
    await second.savePages(id, [{ ...second.get(id).snapshot.pages[0], elements: [paragraph('a', 'الثالث')] }])
    const third = createMemoryDocumentStore()
    persistDocumentStore(third, storage)
    assert.equal(third.get(id).snapshot.pages[0].elements[0].content.text, 'الثالث')
  })

  test('a document that was waiting or being processed when the page reloaded is shown as interrupted, not stuck for ever', async () => {
    const storage = memoryStorage()
    const first = createMemoryDocumentStore()
    persistDocumentStore(first, storage)
    const id = first.create({ name: 'م', snapshot: snapshot(), ownerId: 'u', workflow: { phase: 'processing', startedAt: '2026-01-01T00:00:00.000Z' } })
    const second = createMemoryDocumentStore()
    persistDocumentStore(second, storage)
    assert.equal(second.get(id).workflow.phase, 'failed')
    assert.equal(second.get(id).workflow.errorCode, 'PROCESSING_INTERRUPTED')
  })

  test('signing out wipes it: reset() empties the tab storage and the files, so the next user starts clean', async () => {
    const storage = memoryStorage()
    const store = createMemoryDocumentStore()
    persistDocumentStore(store, storage)
    store.create({ name: 'م', snapshot: snapshot(), ownerId: 'u', file: new File(['x'], 'a.pdf', { type: 'application/pdf' }) })
    await settle()
    assert.ok([...storage.map.keys()].some((key) => key.startsWith('aidp.dev.mockDocumentFile.v1:')))
    store.reset()
    assert.equal(storage.getItem('aidp.dev.mockDocuments.v1'), '[]')
    assert.deepEqual([...storage.map.keys()].filter((key) => key.startsWith('aidp.dev.mockDocumentFile.v1:')), [])
    const next = createMemoryDocumentStore()
    persistDocumentStore(next, storage)
    assert.equal(next.list().length, 0)
  })

  test('a full or missing browser storage never breaks the simulation (it just cannot survive a reload); damaged data is ignored', async () => {
    const full = { getItem: () => null, setItem: () => { throw Object.assign(new Error('full'), { name: 'QuotaExceededError' }) }, removeItem: () => {} }
    const store = createMemoryDocumentStore()
    persistDocumentStore(store, full)
    const id = store.create({ name: 'م', snapshot: snapshot(), ownerId: 'u' })
    assert.ok(store.get(id))
    persistDocumentStore(createMemoryDocumentStore(), null) // no storage at all
    const damaged = memoryStorage()
    damaged.setItem('aidp.dev.mockDocuments.v1', '{not json')
    const fresh = createMemoryDocumentStore()
    persistDocumentStore(fresh, damaged)
    assert.equal(fresh.list().length, 0)
  })

  test('a record already in memory is never replaced by the saved copy (hydration only fills what is missing)', () => {
    const storage = memoryStorage()
    const a = createMemoryDocumentStore()
    persistDocumentStore(a, storage)
    a.create({ id: 'same', name: 'القديم', snapshot: snapshot(), ownerId: 'u' })
    const b = createMemoryDocumentStore()
    b.create({ id: 'same', name: 'الحالي', snapshot: snapshot(), ownerId: 'u' })
    persistDocumentStore(b, storage)
    assert.equal(b.get('same').name, 'الحالي')
  })
})
