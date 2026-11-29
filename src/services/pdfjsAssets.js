// Where PDF.js finds its runtime assets (character maps, standard-font substitutes, JBIG2/JPEG 2000 decoders): in THIS application,
// under `<base>/pdfjs/`, never on a CDN or any other host (decision 21: the final system has no Internet access). The files are
// copied from the installed pdfjs-dist by `npm run assets:pdfjs` (scripts/sync-pdfjs-assets.mjs explains each folder) and served from
// `public/`, so `vite build` puts them in `dist/pdfjs/` next to the application.
//
// The URLs are ABSOLUTE and resolved against the page: PDF.js fetches them from its worker, which lives at a different path, so a
// relative URL would resolve there. The base is Vite's `BASE_URL`, so THIS module resolves the asset URLs correctly for any build base.
// That does NOT make sub-path hosting supported: the application as a whole is served from the ORIGIN ROOT (the router has no `basename`,
// docs/backend-integration-handover.md §4), and only the origin root has been tested. Do not read this module as a deployment promise.

export const PDFJS_ASSET_FOLDERS = Object.freeze({
  cMapUrl: 'pdfjs/cmaps/',
  standardFontDataUrl: 'pdfjs/standard_fonts/',
  wasmUrl: 'pdfjs/wasm/',
})

const withTrailingSlash = (value) => (value.endsWith('/') ? value : `${value}/`)

// The `getDocument` options that point PDF.js at the application's own assets. Pure (tests pass `baseUrl` and `documentBase`).
export function resolvePdfjsAssetOptions({ baseUrl = '/', documentBase = 'http://localhost/' } = {}) {
  const base = new URL(withTrailingSlash(baseUrl), documentBase)
  const url = (folder) => new URL(folder, base).href
  return {
    cMapUrl: url(PDFJS_ASSET_FOLDERS.cMapUrl),
    cMapPacked: true, // the files are the packed .bcmap form
    standardFontDataUrl: url(PDFJS_ASSET_FOLDERS.standardFontDataUrl),
    wasmUrl: url(PDFJS_ASSET_FOLDERS.wasmUrl),
  }
}

// The options for the running application.
export function getPdfjsAssetOptions() {
  return resolvePdfjsAssetOptions({
    baseUrl: import.meta.env?.BASE_URL ?? '/',
    documentBase: globalThis.document?.baseURI ?? globalThis.location?.href ?? 'http://localhost/',
  })
}
