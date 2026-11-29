import { useEffect, useState, useSyncExternalStore } from 'react'
import { createQueryResource } from '../state/resource/queryResource.js'

// Shows server data that depends on a query and stays up to date (see state/resource/queryResource.js):
//   { status, data, error, refreshError, isFetching, reload }
// `options` = { load(query, signal), peek(query), subscribe(listener) }. The resource is created ONCE per mounted screen; the
// `query` argument is the current query (a screen debounces typing before passing it).
export function useServerQuery(query, options) {
  const [resource] = useState(() => createQueryResource({ ...options, initialQuery: query }))
  const state = useSyncExternalStore(resource.subscribe, resource.getState, resource.getState)
  useEffect(() => resource.start(), [resource])
  useEffect(() => resource.setQuery(query), [resource, query])
  return { ...state, reload: resource.reload }
}
