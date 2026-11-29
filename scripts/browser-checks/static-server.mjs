// A tiny production-like server for the browser checks: it serves the built `dist/` (single-page application fallback) and forwards
// `/api` to another server (the development contract server), so the production bundle talks to ONE origin exactly as in
// deployment (same origin, Q-A6; the HttpOnly refresh cookie works). Unlike `vite preview` it LOGS every request it answers, which
// is the only way to see what a Web Worker (PDF.js) fetched.
//
//   const server = await startStaticServer({ dir, port, apiTarget: 'http://127.0.0.1:5302' })
//   server.hits        [{ method, path, status }]   in order
//   await server.close()

import { createReadStream, existsSync, statSync } from 'node:fs'
import http from 'node:http'
import { extname, join, normalize, sep } from 'node:path'

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.bcmap': 'application/octet-stream', '.pfb': 'application/octet-stream', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8', '.ico': 'image/x-icon' }

// `headers`: extra response headers for every file the server serves (e.g. a Content-Security-Policy under evaluation).
export function startStaticServer({ dir, port, apiTarget, headers = {} }) {
  const hits = []
  // `server.block` (a RegExp tested against the request path) makes matching requests answer 404: a NEGATIVE CONTROL for a check.
  const state = { block: null }
  const target = apiTarget ? new URL(apiTarget) : null

  const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost')
    const done = (status) => hits.push({ method: request.method, path: url.pathname, status })

    if (target && url.pathname.startsWith('/api/')) {
      const upstream = http.request({ host: target.hostname, port: target.port, method: request.method, path: request.url, headers: { ...request.headers, host: target.host } }, (answer) => {
        done(answer.statusCode)
        response.writeHead(answer.statusCode, answer.headers)
        answer.pipe(response)
      })
      upstream.on('error', () => {
        done(502)
        response.writeHead(502).end()
      })
      request.pipe(upstream)
      return
    }

    if (state.block?.test(url.pathname)) {
      done(404)
      return void response.writeHead(404).end()
    }
    const requested = normalize(join(dir, decodeURIComponent(url.pathname)))
    if (!requested.startsWith(normalize(dir + sep)) && requested !== normalize(dir)) {
      done(403)
      return void response.writeHead(403).end()
    }
    const isFile = existsSync(requested) && statSync(requested).isFile()
    // A path with a file extension that does not exist is a real 404 (so a missing asset is visible); any other path is a route.
    if (!isFile && extname(url.pathname) !== '') {
      done(404)
      return void response.writeHead(404).end()
    }
    const file = isFile ? requested : join(dir, 'index.html')
    done(200)
    response.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store', ...headers })
    createReadStream(file).pipe(response)
  })

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () =>
      resolve({
        hits,
        setBlock: (pattern) => (state.block = pattern),
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => (server.closeAllConnections?.(), server.close(done))),
      }),
    )
  })
}
