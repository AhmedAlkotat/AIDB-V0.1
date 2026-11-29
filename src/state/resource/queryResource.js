// A piece of server data that depends on a QUERY (filters, sort, page) and stays up to date, independent of React (so it is
// testable without a browser; hooks/useServerQuery.js connects it to a component). It is the query-shaped sibling of
// liveResource.js and keeps the same promises:
//
//   state: { status: 'loading' | 'ready' | 'error', data, error, refreshError, isFetching, query }
//     loading       nothing to show yet (the very first load)
//     ready         `data` answers the CURRENT query, or the previous query's data while `isFetching` is true (a screen may dim it)
//     error         the first load failed: `error` is the failure's code (the current query's answer never arrived)
//     refreshError  a LATER load failed while older data is shown: the data is kept, the code is here
//     isFetching    an answer for the current query is on its way
//
//   - a STALE answer never overwrites a newer one: every load gets a ticket, only the newest may write, and the previous
//     request is aborted (race protection while a user types or clicks through pages);
//   - changing the query to an EQUAL one does nothing (no needless request);
//   - leaving the screen (stop) aborts what is in flight and ignores whatever still arrives;
//   - a failed load never shows data of ANOTHER query as if it answered this one: when the data on screen belongs to an
//     earlier query the state becomes 'error' (the rows are dropped); only a failed refresh of the SAME query keeps its rows
//     together with `refreshError`;
//   - `peek(query)` (optional, synchronous) gives the first render real data when the source already holds it in memory.
//
//   createQueryResource({ load(query, signal) -> Promise<data>, peek(query) -> data | undefined, subscribe(listener) -> unsubscribe, initialQuery })

const isAbort = (error) => error?.name === 'AbortError'
const codeOf = (error) => (typeof error?.code === 'string' ? error.code : 'unknown')
const keyOf = (query) => JSON.stringify(query)

export function createQueryResource({ load, peek, subscribe, initialQuery }) {
  let query = initialQuery
  const first = peek?.(query)
  let state =
    first === undefined
      ? { status: 'loading', data: null, error: null, refreshError: null, isFetching: false, query }
      : { status: 'ready', data: first, error: null, refreshError: null, isFetching: false, query }
  const listeners = new Set()
  let ticket = 0
  let controller = null
  let started = false
  let unsubscribeSource = null
  let dataKey = first === undefined ? null : keyOf(query) // the query the data in `state` answers

  function setState(patch) {
    state = { ...state, ...patch }
    for (const listener of listeners) listener()
  }

  // `quiet`: a background refresh of the SAME query (a failure keeps the data, no loading flag for the first paint).
  async function reload({ quiet = false } = {}) {
    const mine = ++ticket
    controller?.abort()
    controller = new AbortController()
    const { signal } = controller
    setState({ query, isFetching: true, ...(state.status === 'ready' || quiet ? {} : { status: 'loading', error: null }) })
    try {
      const data = await load(query, signal)
      if (mine !== ticket || signal.aborted) return
      dataKey = keyOf(query)
      setState({ status: 'ready', data, error: null, refreshError: null, isFetching: false })
    } catch (error) {
      if (mine !== ticket || signal.aborted || isAbort(error)) return
      if (state.status === 'ready' && dataKey === keyOf(query)) setState({ refreshError: codeOf(error), isFetching: false })
      else {
        dataKey = null
        setState({ status: 'error', data: null, error: codeOf(error), refreshError: null, isFetching: false })
      }
    }
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    reload,

    // Asks for another query. Equal to the current one: nothing happens. Otherwise the previous request is abandoned and the
    // new one is made at once (a screen debounces what a user types BEFORE calling this).
    setQuery(next) {
      if (keyOf(next) === keyOf(query)) return
      query = next
      const known = peek?.(query)
      if (known !== undefined) {
        dataKey = keyOf(query)
        setState({ status: 'ready', data: known, error: null, refreshError: null, query })
      }
      else setState({ query })
      if (started) reload({ quiet: false })
    },

    // Called while a screen shows the data: loads it (always, even when `peek` gave a first value) and follows the source's
    // change signals. Returns the function that stops it.
    start() {
      if (started) return () => {}
      started = true
      reload({ quiet: state.status === 'ready' })
      unsubscribeSource = subscribe?.(() => reload({ quiet: true })) ?? null
      return () => {
        started = false
        ticket += 1 // anything still in flight is stale now
        controller?.abort()
        controller = null
        unsubscribeSource?.()
        unsubscribeSource = null
      }
    },
  }
}
