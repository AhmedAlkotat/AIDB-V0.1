// Search and filters of the archive (decision 9): by document type, date and status, plus a text search on
// the name. Pure functions over store summaries (already limited to what the user may see and to the
// archive's states, see access.js).
//
// "Type" is the kind of document the processing recognised (an invoice, a contract ...). The approved
// decisions do not list the types, so the filter offers the types that exist in the data plus
// "unclassified" (nothing recognised); see docs/batch-d-document-management.md, open questions.
// "Date" is the UPLOAD date (when the document was registered), a day range, inclusive, local time.

import { stateOf } from './access.js'
import { DOCUMENT_STATE } from './lifecycle.js'

// Every state the archive lists (decision 12: all of them except Pending).
export const ARCHIVE_STATES = Object.freeze([
  DOCUMENT_STATE.processing,
  DOCUMENT_STATE.readyForReview,
  DOCUMENT_STATE.failed,
  DOCUMENT_STATE.manualEditing,
  DOCUMENT_STATE.approved,
])

export const UNCLASSIFIED = 'unclassified'

export const EMPTY_FILTERS = Object.freeze({ query: '', type: 'all', state: 'all', from: '', to: '' })

export const hasActiveFilters = (filters) => Object.keys(EMPTY_FILTERS).some((key) => filters[key] !== EMPTY_FILTERS[key])

// The document types present in `items`, sorted, with "unclassified" last when some document has none.
export function availableTypes(items) {
  const types = [...new Set(items.map((item) => item.documentType).filter(Boolean))].sort()
  return items.some((item) => !item.documentType) ? [...types, UNCLASSIFIED] : types
}

export function filterDocuments(items, { query = '', type = 'all', state = 'all', from = '', to = '' } = {}) {
  const needle = String(query).trim().toLowerCase()
  const start = from ? new Date(`${from}T00:00:00`).getTime() : null
  const end = to ? new Date(`${to}T23:59:59.999`).getTime() : null
  return items
    .filter((item) => {
      if (needle !== '' && !String(item.name).toLowerCase().includes(needle)) return false
      if (type !== 'all' && (item.documentType ?? UNCLASSIFIED) !== type) return false
      if (state !== 'all' && stateOf(item) !== state) return false
      const at = new Date(item.createdAt).getTime()
      if (start !== null && at < start) return false
      if (end !== null && at > end) return false
      return true
    })
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
}

// ---- the server-side archive query ------------------------------------------------------------------------------------
// The archive asks the SERVER for one page of documents (filters, sorting and paging are applied there, in both modes: the
// development simulation answers the same query). Everything the user chooses becomes one plain query object; the document
// service turns it into the request (documentDto.toListQuery).

export const ARCHIVE_SORTS = Object.freeze(['uploadedAt_desc', 'uploadedAt_asc', 'name_asc'])
export const DEFAULT_ARCHIVE_SORT = 'uploadedAt_desc'
export const ARCHIVE_PAGE_SIZE = 25

// The functional document classes the approved clarifications list (invoice, certificate, contract, administrative request),
// plus "unclassified". The Backend/AI developers own the real catalogue (docs/api/questions.md Q-B8): a class that the server
// returns and that is not listed here is still offered (see archiveTypeOptions).
export const KNOWN_DOCUMENT_TYPES = Object.freeze(['invoice', 'certificate', 'contract', 'administrativeRequest'])

// The options of the type filter: the known classes, any other class present in what the server returned, and "unclassified".
export function archiveTypeOptions(items = []) {
  const extra = items.map((item) => item.documentType).filter((type) => type && !KNOWN_DOCUMENT_TYPES.includes(type))
  return [...KNOWN_DOCUMENT_TYPES, ...new Set(extra), UNCLASSIFIED]
}

// The filters, the sort and the page the user chose -> the query of the document service. Text is trimmed and an unknown
// sort falls back to the default (never sent as is); a page below 1 is page 1.
export function buildArchiveQuery({ filters = EMPTY_FILTERS, sort = DEFAULT_ARCHIVE_SORT, page = 1, pageSize = ARCHIVE_PAGE_SIZE } = {}) {
  return {
    view: 'archive',
    query: String(filters.query ?? '').trim(),
    type: filters.type ?? 'all',
    state: filters.state ?? 'all',
    from: filters.from ?? '',
    to: filters.to ?? '',
    sort: ARCHIVE_SORTS.includes(sort) ? sort : DEFAULT_ARCHIVE_SORT,
    page: Number.isInteger(page) && page >= 1 ? page : 1,
    pageSize,
  }
}

export const archivePageCount = (total, pageSize = ARCHIVE_PAGE_SIZE) => Math.max(1, Math.ceil((Number.isFinite(total) ? total : 0) / pageSize))
