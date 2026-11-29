import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { archivePageCount, ARCHIVE_PAGE_SIZE, buildArchiveQuery, DEFAULT_ARCHIVE_SORT, EMPTY_FILTERS } from '../domain/document/archiveFilter.js'
import { documentService } from '../services/documentService.js'
import { useCurrentUser } from './useCurrentUser.js'
import { useServerQuery } from './useServerQuery.js'

// A value that follows `value` after it stayed unchanged for `delayMs` (what the user types is not sent on every key).
function useDebounced(value, delayMs) {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    if (delayMs <= 0 || value === debounced) return undefined
    const timer = setTimeout(() => setDebounced(value), delayMs)
    return () => clearTimeout(timer)
  }, [value, delayMs, debounced])
  return delayMs <= 0 ? value : debounced
}

// The archive as a SERVER query (decisions 9, 12, 15, 43): the filters, the sort and the page the user chose are sent to the
// document service, which answers one page. It returns the controls and the answer:
//   { filters, setFilters, sort, setSort, page, setPage, pageCount, clear, hasFilters, resource }
// `resource` is { status: 'loading'|'ready'|'error', data: { items, total, page, pageSize } | null, error, refreshError,
// isFetching, reload }. Typing is debounced; every other change is sent at once; any change of filter or sort returns to page 1;
// an answer that arrives late for an earlier query is ignored (state/resource/queryResource.js).
export function useArchiveQuery({ service = documentService, pageSize = ARCHIVE_PAGE_SIZE, debounceMs = 300 } = {}) {
  const user = useCurrentUser()
  const userRef = useRef(user)
  useEffect(() => {
    userRef.current = user
  })

  const [filters, setFiltersState] = useState(EMPTY_FILTERS)
  const [sort, setSortState] = useState(DEFAULT_ARCHIVE_SORT)
  const [page, setPage] = useState(1)

  const typed = useDebounced(filters.query, debounceMs)
  const query = useMemo(() => buildArchiveQuery({ filters: { ...filters, query: typed }, sort, page, pageSize }), [filters, typed, sort, page, pageSize])

  const resource = useServerQuery(query, {
    // `actor` is a hint for the development simulation only (a real server knows the caller from the session).
    load: (next, signal) => service.listPage(next, { signal, actor: userRef.current }),
    peek: (next) => service.peekPage?.(next, { actor: userRef.current }),
    subscribe: (listener) => service.subscribe(listener),
  })

  const setFilters = useCallback((next) => {
    setFiltersState(next)
    setPage(1)
  }, [])
  const setSort = useCallback((next) => {
    setSortState(next)
    setPage(1)
  }, [])
  const clear = useCallback(() => {
    setFiltersState(EMPTY_FILTERS)
    setPage(1)
  }, [])

  const pageCount = archivePageCount(resource.data?.total, pageSize)
  // A page that no longer exists (documents were removed meanwhile): go to the last one that does.
  useEffect(() => {
    if (resource.status !== 'ready' || resource.isFetching || page <= pageCount) return undefined
    const timer = setTimeout(() => setPage(pageCount), 0) // not synchronously inside the effect
    return () => clearTimeout(timer)
  }, [resource.status, resource.isFetching, page, pageCount])

  const hasFilters = Object.keys(EMPTY_FILTERS).some((key) => filters[key] !== EMPTY_FILTERS[key])
  return { filters, setFilters, sort, setSort, page, setPage, pageCount, clear, hasFilters, resource }
}
