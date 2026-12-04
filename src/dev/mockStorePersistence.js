// DEVELOPMENT-ONLY: lets the in-browser simulation of the document server survive a PAGE RELOAD (F5) in the same browser tab.
//
// Manual UAT found the real problem behind "my text disappears after refresh": the development store lived only in the page's memory, so a
// reload emptied it and the demonstration documents were created again with their ORIGINAL content. A real server keeps what was saved, so the
// simulation now keeps it for the lifetime of the TAB (sessionStorage, the same lifetime as the simulated sign-in): it is written after every change,
// it is read back before the first screen is drawn, and it is wiped with the rest of the session data when the user signs out or changes
// (documentStore.reset() writes the empty state).
//
// What this is NOT: durable storage. It is not shared between tabs, it does not survive closing the tab, and it is not the Backend; the
// save indicator keeps saying so («حفظ مؤقت … لهذه الجلسة فقط»). Original files are kept too when they fit in the browser's small quota (a file
// that does not fit simply has no original after a reload; its extracted results are never dropped). Only reachable from the development
// simulation (src/dev); production builds do not contain it.

const KEY = 'aidp.dev.mockDocuments.v1'
const FILE_KEY = 'aidp.dev.mockDocumentFile.v1:'
// The original files share the browser's small quota (about 5 MB for the whole tab); a larger file is not kept across a reload.
const MAX_FILE_BYTES = 1_500_000

const INTERRUPTED = 'PROCESSING_INTERRUPTED'

const safe = (action) => {
  try {
    return action()
  } catch {
    return undefined
  }
}

function toBase64(buffer) {
  let binary = ''
  const bytes = new Uint8Array(buffer)
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
  return btoa(binary)
}

function fromBase64(text) {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

function readFile(storage, id) {
  const stored = safe(() => JSON.parse(storage.getItem(FILE_KEY + id) ?? 'null'))
  if (!stored?.data) return null
  return safe(() => new File([fromBase64(stored.data)], stored.name, { type: stored.type, lastModified: stored.lastModified })) ?? null
}

// A reload ended whatever the (in-memory) queue was doing: a document that was waiting or being processed is shown as interrupted instead of
// waiting for ever for a job that no longer exists (its pages keep whatever they had).
function afterReload(record) {
  const phase = record.workflow?.phase
  if (phase !== 'pending' && phase !== 'processing') return record
  return { ...record, workflow: { ...record.workflow, phase: 'failed', finishedAt: record.workflow.finishedAt ?? new Date().toISOString(), errorCode: INTERRUPTED } }
}

// Reads the saved state into `store` (call once, before anything reads the store) and keeps it saved from then on. Returns a function that stops it.
export function persistDocumentStore(store, storage = globalThis.sessionStorage) {
  if (!storage || typeof store.exportRecords !== 'function') return () => {}

  const stored = safe(() => JSON.parse(storage.getItem(KEY) ?? '[]'))
  if (Array.isArray(stored) && stored.length > 0) {
    store.importRecords(stored.map((record) => afterReload({ ...record, file: readFile(storage, record.id) })))
  }

  const savedFiles = new Set() // ids whose file was already handed to the storage in this page
  const saveFile = (record) => {
    if (!record.file || savedFiles.has(record.id)) return
    savedFiles.add(record.id)
    if (record.file.size > MAX_FILE_BYTES) return
    const { id, file } = record
    file.arrayBuffer().then(
      (buffer) => safe(() => storage.setItem(FILE_KEY + id, JSON.stringify({ name: file.name, type: file.type, lastModified: file.lastModified, data: toBase64(buffer) }))),
      () => {},
    )
  }

  const save = () => {
    const records = store.exportRecords()
    const text = JSON.stringify(records.map(({ file: _file, ...rest }) => rest))
    try {
      storage.setItem(KEY, text)
    } catch (error) {
      // The quota is full: the simulation still works in memory for this page; it just cannot survive a reload.
      console.warn('The development store could not be kept for a reload (browser storage is full).', error?.name)
      return
    }
    const live = new Set(records.map((record) => record.id))
    for (const record of records) saveFile(record)
    // A record that is gone (reset, guest cleanup, purge) takes its file with it.
    for (const id of [...savedFiles]) {
      if (!live.has(id)) {
        savedFiles.delete(id)
        safe(() => storage.removeItem(FILE_KEY + id))
      }
    }
  }

  save()
  return store.subscribe(save)
}
