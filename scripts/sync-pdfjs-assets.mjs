// Copies the PDF.js RUNTIME assets this application needs from the installed `pdfjs-dist` into `public/pdfjs/`, so the viewer
// loads them from the application itself and never from a CDN or any other host (decision 21: no Internet in the final system).
//
//   npm run assets:pdfjs          copy (after upgrading pdfjs-dist, and commit the result)
//   npm run assets:pdfjs -- --check   only compare: exit 1 when public/pdfjs does not match the installed version
//
// WHY EACH FOLDER (pdfjs-dist 6.x; `getDocument` options set in src/services/pdfjsAssets.js):
//   cmaps/          cMapUrl            predefined character maps. A PDF whose font names one of them (the CJK ones, Identity is built
//                                      in) needs the map to turn character codes into glyphs. Fetched lazily, one small file per map.
//   standard_fonts/ standardFontDataUrl  substitutes (Foxit, Liberation) for the 14 standard PDF fonts and look-alikes that a PDF
//                                      refers to without embedding them (Helvetica, Times, Courier, Symbol, ZapfDingbats).
//   wasm/           wasmUrl            the JBIG2 and JPEG 2000 image decoders that scanned PDFs use. ONLY the plain-JavaScript fallbacks
//                                      are shipped: the application opens PDFs with `useWasm: false` (no WebAssembly, so no
//                                      `wasm-unsafe-eval` content-security-policy is ever needed), which makes PDF.js load those.
// NOT copied (not used by this application): the .wasm binaries and the QuickJS scripting sandbox (PDF JavaScript is never run), the
// ICC profile (only used together with WebAssembly colour management) and the other builds, types and maps of the package.
//
// Licenses are copied next to what they cover (Apache-2.0 for PDF.js, Foxit and Liberation for the fonts, the JBIG2 and OpenJPEG
// licenses for the decoders) and the PDF.js license is also served at /licenses/pdfjs-Apache-2.0.txt.

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const source = join(root, 'node_modules', 'pdfjs-dist')
const target = join(root, 'public', 'pdfjs')

// folder -> which files (a function over the file name)
export const PDFJS_ASSET_SETS = Object.freeze({
  cmaps: (name) => name.endsWith('.bcmap') || name === 'LICENSE',
  standard_fonts: (name) => /\.(?:pfb|ttf)$/.test(name) || name === 'LICENSE_FOXIT' || name === 'LICENSE_LIBERATION',
  wasm: (name) => name === 'jbig2_nowasm_fallback.js' || name === 'openjpeg_nowasm_fallback.js' || ['LICENSE_JBIG2', 'LICENSE_OPENJPEG', 'LICENSE_PDFJS_JBIG2', 'LICENSE_PDFJS_OPENJPEG'].includes(name),
})

export function plannedFiles() {
  const files = []
  for (const [folder, wanted] of Object.entries(PDFJS_ASSET_SETS)) {
    for (const name of readdirSync(join(source, folder)).sort()) if (wanted(name)) files.push({ from: join(source, folder, name), to: join(target, folder, name), key: `${folder}/${name}` })
  }
  return files
}

export function installedVersion() {
  return JSON.parse(readFileSync(join(source, 'package.json'), 'utf8')).version
}

const NOTICE = (version) => `PDF.js runtime assets, copied UNCHANGED from the npm package pdfjs-dist@${version} by scripts/sync-pdfjs-assets.mjs.
Do not edit by hand: run \`npm run assets:pdfjs\` after upgrading pdfjs-dist.

  cmaps/            predefined CMaps (Apache-2.0, see cmaps/LICENSE)
  standard_fonts/   Foxit and Liberation substitutes for the standard PDF fonts (see LICENSE_FOXIT and LICENSE_LIBERATION)
  wasm/             JBIG2 and OpenJPEG decoders, JavaScript fallbacks only (see the LICENSE_* files)

PDF.js itself is Apache-2.0; its license text is served at /licenses/pdfjs-Apache-2.0.txt.
`

export function sync({ checkOnly = false } = {}) {
  const problems = []
  const planned = plannedFiles()
  const version = installedVersion()
  const expected = new Set(planned.map((file) => file.key))
  if (planned.length === 0) throw new Error('pdfjs-dist has no assets to copy: is it installed?')

  for (const file of planned) {
    const present = existsSync(file.to)
    if (checkOnly) {
      if (!present) problems.push(`missing: ${file.key}`)
      else if (!readFileSync(file.from).equals(readFileSync(file.to))) problems.push(`differs from pdfjs-dist@${version}: ${file.key}`)
    } else {
      mkdirSync(dirname(file.to), { recursive: true })
      copyFileSync(file.from, file.to)
    }
  }
  // Anything in public/pdfjs that is not planned is stale (an upgrade dropped it, or someone added it by hand).
  if (existsSync(target)) {
    for (const folder of Object.keys(PDFJS_ASSET_SETS)) {
      const directory = join(target, folder)
      if (!existsSync(directory)) continue
      for (const name of readdirSync(directory)) {
        if (statSync(join(directory, name)).isFile() && !expected.has(`${folder}/${name}`)) {
          if (checkOnly) problems.push(`not part of pdfjs-dist@${version}: ${folder}/${name}`)
          else rmSync(join(directory, name))
        }
      }
    }
  }

  const notice = NOTICE(version)
  const noticePath = join(target, 'NOTICE.txt')
  const licensePath = join(root, 'public', 'licenses', 'pdfjs-Apache-2.0.txt')
  if (checkOnly) {
    if (!existsSync(noticePath) || readFileSync(noticePath, 'utf8') !== notice) problems.push('NOTICE.txt is missing or does not name the installed version')
    if (!existsSync(licensePath) || !readFileSync(licensePath).equals(readFileSync(join(source, 'LICENSE')))) problems.push('licenses/pdfjs-Apache-2.0.txt is missing or differs')
  } else {
    mkdirSync(target, { recursive: true })
    writeFileSync(noticePath, notice)
    mkdirSync(dirname(licensePath), { recursive: true })
    copyFileSync(join(source, 'LICENSE'), licensePath)
  }
  return { version, files: planned.length, problems }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const checkOnly = process.argv.includes('--check')
  const result = sync({ checkOnly })
  if (result.problems.length > 0) {
    console.error(`public/pdfjs does not match pdfjs-dist@${result.version}:\n  ${result.problems.join('\n  ')}\nRun: npm run assets:pdfjs`)
    process.exit(1)
  }
  console.log(checkOnly ? `public/pdfjs matches pdfjs-dist@${result.version} (${result.files} files).` : `Copied ${result.files} PDF.js assets (pdfjs-dist@${result.version}) to public/pdfjs.`)
}
