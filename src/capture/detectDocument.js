// Automatic document-boundary detection (Decision 52) — a BEST-EFFORT helper, written in plain JavaScript so
// nothing has to be downloaded or sent anywhere (no OpenCV, no service).
//
// Method: shrink the frame, blur it, split it into a light and a dark class with Otsu's threshold, take the
// largest connected region of each class that is not the surrounding background, wrap it in its convex
// hull and read the four extreme points of the hull as the page corners. A candidate is accepted only when
// the quadrilateral explains the hull well (a real page is a quadrilateral) and is large enough.
//
// It works for a page on a contrasting surface. It can and will fail on a white page on a white desk, in
// poor light or on a cluttered background: then `detectDocument` returns null and the interface falls back
// to manual corners. That fallback is part of the design, not an error.

import { isUsableQuad, orderCorners, polygonArea } from './geometry.js'
import { downscale } from './imageOps.js'

export const DETECTION_SIZE = 256
const MIN_AREA = 0.12 // the page must cover at least 12 % of the frame
const MAX_AREA = 0.985 // a region that is the whole frame is the background, not a page
const MIN_FIT = 0.88 // hull area / quadrilateral area: how "four-cornered" the region is

function blur3x3(gray, width, height) {
  const out = new Uint8Array(gray.length)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let sum = 0
      let count = 0
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx
          const ny = y + dy
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue
          sum += gray[ny * width + nx]
          count += 1
        }
      }
      out[y * width + x] = sum / count
    }
  }
  return out
}

function otsu(gray) {
  const histogram = new Uint32Array(256)
  for (const value of gray) histogram[value] += 1
  let sumAll = 0
  for (let value = 0; value < 256; value += 1) sumAll += value * histogram[value]
  let weightBackground = 0
  let sumBackground = 0
  let best = -1
  let threshold = 128
  for (let value = 0; value < 256; value += 1) {
    weightBackground += histogram[value]
    if (weightBackground === 0) continue
    const weightForeground = gray.length - weightBackground
    if (weightForeground === 0) break
    sumBackground += value * histogram[value]
    const variance = weightBackground * weightForeground * (sumBackground / weightBackground - (sumAll - sumBackground) / weightForeground) ** 2
    if (variance > best) {
      best = variance
      threshold = value
    }
  }
  return { threshold, separation: best }
}

// Largest 4-connected region of `mask` (1 = inside). Returns { area, rowMin, rowMax } or null.
function largestRegion(mask, width, height) {
  const label = new Int32Array(mask.length)
  const stack = new Int32Array(mask.length)
  let best = null
  let nextLabel = 0
  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start] || label[start]) continue
    nextLabel += 1
    let top = 0
    stack[top++] = start
    label[start] = nextLabel
    let area = 0
    const rowMin = new Int32Array(height).fill(width)
    const rowMax = new Int32Array(height).fill(-1)
    while (top > 0) {
      const index = stack[--top]
      const x = index % width
      const y = (index - x) / width
      area += 1
      if (x < rowMin[y]) rowMin[y] = x
      if (x > rowMax[y]) rowMax[y] = x
      const neighbours = [x > 0 ? index - 1 : -1, x < width - 1 ? index + 1 : -1, y > 0 ? index - width : -1, y < height - 1 ? index + width : -1]
      for (const next of neighbours) {
        if (next < 0 || !mask[next] || label[next]) continue
        label[next] = nextLabel
        stack[top++] = next
      }
    }
    if (!best || area > best.area) best = { area, rowMin, rowMax }
  }
  return best
}

// Andrew's monotone chain.
function convexHull(points) {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y)
  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)
  const build = (list) => {
    const hull = []
    for (const point of list) {
      while (hull.length >= 2 && cross(hull[hull.length - 2], hull[hull.length - 1], point) <= 0) hull.pop()
      hull.push(point)
    }
    hull.pop()
    return hull
  }
  return [...build(sorted), ...build([...sorted].reverse())]
}

function candidateFor(mask, width, height) {
  const region = largestRegion(mask, width, height)
  if (!region) return null
  const frameArea = width * height
  if (region.area / frameArea < MIN_AREA) return null
  const points = []
  for (let y = 0; y < height; y += 1) {
    if (region.rowMax[y] < 0) continue
    points.push({ x: region.rowMin[y], y }, { x: region.rowMax[y] + 1, y: y + 1 })
    points.push({ x: region.rowMin[y], y: y + 1 }, { x: region.rowMax[y] + 1, y })
  }
  const hull = convexHull(points)
  if (hull.length < 3) return null
  const hullArea = polygonArea(hull)
  const extreme = (score, pick) => hull.reduce((best, point) => (pick(score(point), score(best)) ? point : best))
  const quad = [
    extreme((p) => p.x + p.y, (a, b) => a < b),
    extreme((p) => p.x - p.y, (a, b) => a > b),
    extreme((p) => p.x + p.y, (a, b) => a > b),
    extreme((p) => p.x - p.y, (a, b) => a < b),
  ]
  if (new Set(quad).size < 4) return null
  const quadArea = polygonArea(quad)
  if (quadArea === 0) return null
  const fit = Math.min(hullArea, quadArea) / Math.max(hullArea, quadArea)
  const area = quadArea / frameArea
  if (fit < MIN_FIT || area < MIN_AREA || area > MAX_AREA) return null
  const corners = orderCorners(quad).map((point) => ({ x: point.x / width, y: point.y / height }))
  if (!isUsableQuad(corners, MIN_AREA)) return null
  return { corners, confidence: fit * Math.min(1, area / 0.35), area }
}

// image: an RGBA buffer { width, height, data }. Returns { corners, confidence } (corners normalised,
// [TL, TR, BR, BL]) or null when no page could be found.
export function detectDocument(image) {
  if (!image || image.width < 8 || image.height < 8) return null
  const small = downscale(image, DETECTION_SIZE)
  const { width, height, data } = small
  const gray = new Uint8Array(width * height)
  for (let index = 0; index < gray.length; index += 1) {
    gray[index] = 0.299 * data[index * 4] + 0.587 * data[index * 4 + 1] + 0.114 * data[index * 4 + 2]
  }
  const smooth = blur3x3(blur3x3(gray, width, height), width, height)
  const { threshold, separation } = otsu(smooth)
  // A frame with (almost) one brightness has no page in it.
  if (separation < 1e5) return null
  const light = new Uint8Array(smooth.length)
  const dark = new Uint8Array(smooth.length)
  for (let index = 0; index < smooth.length; index += 1) {
    if (smooth[index] > threshold) light[index] = 1
    else dark[index] = 1
  }
  const candidates = [candidateFor(light, width, height), candidateFor(dark, width, height)].filter(Boolean)
  if (candidates.length === 0) return null
  // Prefer the light page on a darker surface (the usual case) unless the dark candidate is clearly better.
  candidates.sort((a, b) => b.confidence - a.confidence)
  const [best] = candidates
  return { corners: best.corners, confidence: best.confidence }
}
