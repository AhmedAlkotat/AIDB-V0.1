// Batch 2, modification 1: the approved AIDP logos. The two JPG logos are used as approved (square: compact places; horizontal:
// full-branding places), every asset is local, and nothing is stretched. Pixel rendering in light/dark themes and the PWA install
// metadata are also checked in a real browser (scripts/browser-checks/branding.check.mjs).

import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import { describe, test } from 'node:test'

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const bytes = (path) => readFileSync(new URL(`../${path}`, import.meta.url))
const pngSize = (buffer) => ({ width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) })
const isPng = (buffer) => buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))

describe('brand assets', () => {
  test('the horizontal logo is the approved JPG (1280 x 487) and the square logo is a square PNG', () => {
    const full = bytes('src/assets/brand/logo-full.jpg')
    assert.deepEqual([...full.subarray(0, 3)], [0xff, 0xd8, 0xff]) // JPEG
    // SOF0/SOF2 marker carries the size; scan for it.
    let at = 2
    let size = null
    while (at < full.length) {
      const marker = full[at + 1]
      const length = full.readUInt16BE(at + 2)
      if (marker >= 0xc0 && marker <= 0xc3) {
        size = { height: full.readUInt16BE(at + 5), width: full.readUInt16BE(at + 7) }
        break
      }
      at += 2 + length
    }
    assert.deepEqual(size, { width: 1280, height: 487 })
    const icon = bytes('src/assets/brand/logo-icon.png')
    assert.ok(isPng(icon))
    const { width, height } = pngSize(icon)
    assert.equal(width, height)
  })

  test('every PWA / favicon icon exists, is a PNG and is square at the size its name and the manifest say', () => {
    const manifest = JSON.parse(read('public/manifest.webmanifest'))
    assert.ok(manifest.icons.length >= 3)
    for (const icon of manifest.icons) {
      const buffer = bytes(`public${icon.src}`)
      assert.ok(isPng(buffer), icon.src)
      const { width, height } = pngSize(buffer)
      assert.equal(`${width}x${height}`, icon.sizes, icon.src)
    }
    assert.ok(manifest.icons.some((icon) => icon.purpose === 'maskable'))
    assert.ok(manifest.icons.some((icon) => icon.sizes === '192x192'))
    assert.ok(manifest.icons.some((icon) => icon.sizes === '512x512'))
    assert.equal(manifest.dir, 'rtl')
    assert.equal(manifest.lang, 'ar')
    for (const name of ['favicon-32', 'apple-touch-icon']) assert.ok(statSync(new URL(`../public/icons/${name}.png`, import.meta.url)).size > 500)
  })

  test('index.html links the local icons and the manifest and no external address', () => {
    const html = read('index.html')
    assert.match(html, /rel="icon"[^>]*href="\/icons\/favicon-32\.png"/)
    assert.match(html, /rel="apple-touch-icon"[^>]*href="\/icons\/apple-touch-icon\.png"/)
    assert.match(html, /rel="manifest"[^>]*href="\/manifest\.webmanifest"/)
    assert.doesNotMatch(html, /(?:src|href)="https?:\/\//i)
    assert.doesNotMatch(read('public/manifest.webmanifest'), /https?:\/\//i)
  })

  test('the logos are used by the right places: horizontal in the login page and the expanded sidebar, square in the compact places', () => {
    const brand = read('src/components/layout/BrandLogo.jsx')
    assert.match(brand, /assets\/brand\/logo-full\.jpg/)
    assert.match(brand, /assets\/brand\/logo-icon\.png/)
    assert.match(read('src/components/layout/Sidebar.jsx'), /<BrandLogo onNavigate/) // the full logo is the default
    assert.match(read('src/pages/LoginPage.jsx'), /<BrandLogo\s*\/>/)
    assert.match(read('src/components/layout/Header.jsx'), /variant="compact"/) // shown when the sidebar is collapsed
    assert.match(read('src/station/StationHeader.jsx'), /variant="compact"/) // the mobile capture station
  })

  test('the logos are never stretched: the width/height attributes carry the file ratio and the CSS keeps the aspect ratio', () => {
    const css = read('src/styles/layout.css')
    assert.match(css, /\.brand-logo--full \{[^}]*aspect-ratio: 1280 \/ 487/)
    assert.match(css, /\.brand-logo--compact \{[^}]*aspect-ratio: 1 \/ 1/)
    assert.match(css, /\.brand-logo \{[^}]*block-size: auto/)
    assert.match(css, /\.brand-logo \{[^}]*background: var\(--color-logo-paper\)/) // the light plate: legible on any theme
    assert.match(css, /--color-logo-paper: #f7f7f7/)
  })

  test('the strict CSP evaluated by the project allows the manifest and nothing external', () => {
    const check = read('scripts/browser-checks/csp.check.mjs')
    const policy = /export const STRICT_CSP = \[([\s\S]*?)\]\.join/.exec(check)?.[1] ?? ''
    assert.match(policy, /manifest-src 'self'/)
    assert.doesNotMatch(policy.replace(/\/\/.*$/gm, ''), /unsafe-inline|unsafe-eval/) // the directives only (the comments say what is absent)
  })
})
