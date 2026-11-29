// Shared helpers of the HTTP adapter tests (Batch E, Wave 2). Not a test file (the npm script only runs *.test.js).
//
//   scripted(routes)  a fetch replacement that answers from a table and records every request, so a test can assert exactly
//                     what an adapter SENT (method, path, query, headers, body) and what it did with the answer.
//   jsonResponse / errorResponse / noContent / binaryResponse   the answers.
//   clientFor(fetchImpl, options)   the real API client over a scripted fetch.

import { createApiClient } from '../src/services/apiClient.js'

export const BASE = 'http://backend.test/api/v1'

export const jsonResponse = (body, { status = 200, headers = {} } = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })
export const noContent = () => new Response(null, { status: 204 })
export const errorResponse = (status, code, { fields, details } = {}) => jsonResponse({ error: { code, message: code, ...(fields ? { fields } : {}), ...(details ? { details } : {}) } }, { status })
export const binaryResponse = (bytes, { type = 'application/octet-stream', headers = {} } = {}) => new Response(bytes, { status: 200, headers: { 'Content-Type': type, ...headers } })

// `routes`: { 'GET /employees': (request) => Response | Promise<Response>, ... } matched on `${METHOD} ${path-without-query}`.
// A route may also be an array of responders used one after the other (the last one repeats).
export function scripted(routes) {
  const requests = []
  const counters = new Map()
  async function fetchImpl(url, init = {}) {
    const parsed = new URL(url)
    const path = parsed.pathname.replace('/api/v1', '')
    const key = `${init.method ?? 'GET'} ${path}`
    const entry = {
      key,
      method: init.method ?? 'GET',
      path,
      query: Object.fromEntries(parsed.searchParams),
      searchParams: parsed.searchParams,
      headers: Object.fromEntries(Object.entries(init.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value])),
      body: typeof init.body === 'string' ? JSON.parse(init.body) : (init.body ?? null),
      rawBody: init.body ?? null,
      signal: init.signal,
      credentials: init.credentials,
    }
    requests.push(entry)
    let route = routes[key]
    if (Array.isArray(route)) {
      const index = counters.get(key) ?? 0
      counters.set(key, index + 1)
      route = route[Math.min(index, route.length - 1)]
    }
    if (!route) return errorResponse(404, 'notFound')
    // A prepared Response can be read only once: every request gets its own copy.
    return typeof route === 'function' ? route(entry) : route.clone()
  }
  fetchImpl.requests = requests
  fetchImpl.last = () => requests.at(-1)
  fetchImpl.count = (key) => requests.filter((request) => request.key === key).length
  return fetchImpl
}

export function clientFor(fetchImpl, options = {}) {
  return createApiClient({ baseUrl: BASE, fetchImpl, ...options })
}

// A cookie jar around fetch: what the browser does with an HttpOnly cookie that JavaScript can never read.
export function withCookies(fetchImpl = (...args) => globalThis.fetch(...args)) {
  const jar = new Map()
  const wrapped = async (url, init = {}) => {
    const headers = { ...(init.headers ?? {}) }
    if (jar.size > 0 && init.credentials === 'include') headers.Cookie = [...jar].map(([name, value]) => `${name}=${value}`).join('; ')
    const response = await fetchImpl(url, { ...init, headers })
    for (const cookie of response.headers.getSetCookie?.() ?? []) {
      const [pair, ...attributes] = cookie.split(';')
      const [name, value] = pair.split('=')
      if (attributes.some((attribute) => /^\s*Max-Age=0/i.test(attribute)) || value === '') jar.delete(name.trim())
      else jar.set(name.trim(), value)
    }
    return response
  }
  wrapped.jar = jar
  return wrapped
}

export const deferredPromise = () => {
  let resolve
  let reject
  const promise = new Promise((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}
