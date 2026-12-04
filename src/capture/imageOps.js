// Pixel operations for the document-capture feature (Decision 52): perspective correction, rotation,
// straightening and enhancement. Everything here works on plain RGBA buffers
//   { width, height, data: Uint8ClampedArray }          (the shape of a browser ImageData)
// so it runs the same in the browser and in Node tests, needs no OpenCV and no external service, and
// never leaves the device.
//
// The enhancement is deliberately gentle (levels, brightness, contrast on the colour image). It does NOT
// binarise or sharpen: thresholding destroys the thin strokes, dots and diacritics of Arabic print and the
// pressure variation of handwriting, which the later text recognition depends on.

import { computeHomography, correctedSize } from './geometry.js'

export function createImage(width, height, fill = [255, 255, 255, 255]) {
  const data = new Uint8ClampedArray(width * height * 4)
  if (fill) for (let index = 0; index < data.length; index += 4) data.set(fill, index)
  return { width, height, data }
}

const luminanceAt = (data, index) => 0.299 * data[index] + 0.587 * data[index + 1] + 0.114 * data[index + 2]

// Bilinear sample of (x, y) into `out[outIndex..+3]`; coordinates outside the image are clamped to the edge.
function sampleBilinear(src, x, y, out, outIndex) {
  const { width, height, data } = src
  const fx = Math.min(Math.max(x, 0), width - 1)
  const fy = Math.min(Math.max(y, 0), height - 1)
  const x0 = Math.floor(fx)
  const y0 = Math.floor(fy)
  const x1 = Math.min(x0 + 1, width - 1)
  const y1 = Math.min(y0 + 1, height - 1)
  const tx = fx - x0
  const ty = fy - y0
  const i00 = (y0 * width + x0) * 4
  const i10 = (y0 * width + x1) * 4
  const i01 = (y1 * width + x0) * 4
  const i11 = (y1 * width + x1) * 4
  for (let channel = 0; channel < 4; channel += 1) {
    const top = data[i00 + channel] * (1 - tx) + data[i10 + channel] * tx
    const bottom = data[i01 + channel] * (1 - tx) + data[i11 + channel] * tx
    out[outIndex + channel] = top * (1 - ty) + bottom * ty
  }
}

// Scales an image down so its longer side is at most `maxLongSide` (never up). Halves repeatedly with a
// 2×2 average (anti-aliasing) and finishes with one bilinear resample.
export function downscale(image, maxLongSide) {
  let current = image
  while (Math.max(current.width, current.height) >= maxLongSide * 2) current = halve(current)
  const longSide = Math.max(current.width, current.height)
  if (longSide <= maxLongSide) return current
  const factor = maxLongSide / longSide
  const width = Math.max(1, Math.round(current.width * factor))
  const height = Math.max(1, Math.round(current.height * factor))
  const result = createImage(width, height, null)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      sampleBilinear(current, ((x + 0.5) / width) * current.width - 0.5, ((y + 0.5) / height) * current.height - 0.5, result.data, (y * width + x) * 4)
    }
  }
  return result
}

function halve(image) {
  const width = Math.max(1, image.width >> 1)
  const height = Math.max(1, image.height >> 1)
  const result = createImage(width, height, null)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const sx = Math.min(x * 2, image.width - 2)
      const sy = Math.min(y * 2, image.height - 2)
      const a = (sy * image.width + sx) * 4
      const b = a + 4
      const c = a + image.width * 4
      const d = c + 4
      const o = (y * width + x) * 4
      for (let channel = 0; channel < 4; channel += 1) {
        result.data[o + channel] = (image.data[a + channel] + image.data[b + channel] + image.data[c + channel] + image.data[d + channel]) / 4
      }
    }
  }
  return result
}

// Perspective correction: cuts the quadrilateral `cornersPx` ([TL, TR, BR, BL] in source pixels) out of
// `src` and maps it onto an upright rectangle. The output keeps the real proportions of the page (taken from
// the quadrilateral's own side lengths) and is limited to `maxLongSide`. `onProgress(0..1)` may return a
// promise: awaiting it lets the caller yield to the browser so the page stays responsive.
// Returns null when the corners are degenerate.
//
// Coordinates are pixel EDGES (the whole frame is (0,0)–(width,height)) and every output pixel is sampled at its
// centre, so cropping to the whole frame reproduces the captured picture exactly ("restore the original").
export async function warpPerspective(src, cornersPx, { maxLongSide = Infinity, onProgress } = {}) {
  const { width, height } = correctedSize(cornersPx, maxLongSide)
  const rectangle = [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: width, y: height },
    { x: 0, y: height },
  ]
  const h = computeHomography(rectangle, cornersPx)
  if (!h) return null
  const result = createImage(width, height, null)
  const rowStep = Math.max(1, Math.floor(height / 40))
  for (let y = 0; y < height; y += 1) {
    const cy = y + 0.5
    for (let x = 0; x < width; x += 1) {
      const cx = x + 0.5
      const w = h[6] * cx + h[7] * cy + h[8]
      sampleBilinear(src, (h[0] * cx + h[1] * cy + h[2]) / w - 0.5, (h[3] * cx + h[4] * cy + h[5]) / w - 0.5, result.data, (y * width + x) * 4)
    }
    if (onProgress && y % rowStep === 0) await onProgress(y / height)
  }
  return result
}

// Turns the image by a multiple of 90° clockwise (`turns` = 1, 2 or 3; any integer is accepted).
export function rotateQuarter(image, turns) {
  const count = ((turns % 4) + 4) % 4
  if (count === 0) return image
  const { width, height, data } = image
  const swap = count % 2 === 1
  const result = createImage(swap ? height : width, swap ? width : height, null)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let nx
      let ny
      if (count === 1) [nx, ny] = [height - 1 - y, x]
      else if (count === 2) [nx, ny] = [width - 1 - x, height - 1 - y]
      else [nx, ny] = [y, width - 1 - x]
      const from = (y * width + x) * 4
      const to = (ny * result.width + nx) * 4
      result.data[to] = data[from]
      result.data[to + 1] = data[from + 1]
      result.data[to + 2] = data[from + 2]
      result.data[to + 3] = data[from + 3]
    }
  }
  return result
}

// Straightens a slightly tilted page: rotates the content by `degrees` (positive = clockwise on screen) about
// the centre and scales it up just enough that the result has the same size and proportions and NO blank
// corners (the largest same-shaped rectangle that fits inside the rotated page is kept).
export function rotateFine(image, degrees) {
  if (!degrees) return image
  const radians = (degrees * Math.PI) / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  const { width, height } = image
  const aspect = Math.max(width / height, height / width)
  const k = 1 / (Math.abs(cos) + Math.abs(sin) * aspect)
  const result = createImage(width, height, null)
  const cx = (width - 1) / 2
  const cy = (height - 1) / 2
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const dx = (x - cx) * k
      const dy = (y - cy) * k
      sampleBilinear(image, cx + dx * cos + dy * sin, cy - dx * sin + dy * cos, result.data, (y * width + x) * 4)
    }
  }
  return result
}

// The levels of a page: the dark point and the white (paper) point of its luminance histogram.
export function measureLevels(image, { blackPercentile = 0.005, whitePercentile = 0.97 } = {}) {
  const histogram = new Uint32Array(256)
  const step = Math.max(1, Math.floor(image.data.length / 4 / 250000)) // sample at most ~250k pixels
  let count = 0
  for (let pixel = 0; pixel < image.data.length / 4; pixel += step) {
    histogram[Math.round(luminanceAt(image.data, pixel * 4))] += 1
    count += 1
  }
  const percentile = (fraction) => {
    let running = 0
    for (let value = 0; value < 256; value += 1) {
      running += histogram[value]
      if (running >= count * fraction) return value
    }
    return 255
  }
  return { black: percentile(blackPercentile), white: percentile(whitePercentile) }
}

export const ENHANCE_DEFAULTS = Object.freeze({ autoLevels: false, brightness: 0, contrast: 0 })

export const isEnhanceNeutral = (enhance) => !enhance || (!enhance.autoLevels && !enhance.brightness && !enhance.contrast)

// Brightness / contrast (each -100..100) and optional automatic levels, applied equally to the three colour
// channels with a lookup table (fast, keeps colour). Returns a NEW image; the input is not modified. A flat
// image (no usable range) is left alone by the automatic levels.
export function enhanceImage(image, enhance = ENHANCE_DEFAULTS) {
  if (isEnhanceNeutral(enhance)) return image
  let black = 0
  let white = 255
  if (enhance.autoLevels) {
    const levels = measureLevels(image)
    if (levels.white - levels.black >= 40) ({ black, white } = levels)
  }
  const contrast = Math.max(-100, Math.min(100, enhance.contrast || 0)) * 2.55
  const factor = (259 * (contrast + 255)) / (255 * (259 - contrast))
  const brightness = Math.max(-100, Math.min(100, enhance.brightness || 0)) * 2.55
  const table = new Uint8ClampedArray(256)
  for (let value = 0; value < 256; value += 1) {
    const stretched = ((value - black) / (white - black)) * 255
    table[value] = factor * (stretched - 128) + 128 + brightness
  }
  const result = createImage(image.width, image.height, null)
  const { data } = image
  const out = result.data
  for (let index = 0; index < data.length; index += 4) {
    out[index] = table[data[index]]
    out[index + 1] = table[data[index + 1]]
    out[index + 2] = table[data[index + 2]]
    out[index + 3] = data[index + 3]
  }
  return result
}

// Estimates how far a page of text is tilted and returns the CORRECTION in degrees (positive = rotate
// clockwise), within ±maxDegrees, or 0 when there is no clear tilt. Method: project the dark (ink) pixels onto
// rows at each candidate angle; text lines are sharpest (largest row-to-row differences) at the right angle.
// Best effort: pages without text lines (a photo, a stamp) give 0.
export function estimateSkew(image, { maxDegrees = 10, stepDegrees = 0.5 } = {}) {
  const small = downscale(image, 480)
  const { width, height, data } = small
  const gray = new Uint8Array(width * height)
  const histogram = new Uint32Array(256)
  for (let index = 0; index < gray.length; index += 1) {
    gray[index] = luminanceAt(data, index * 4)
    histogram[gray[index]] += 1
  }
  // Otsu threshold: ink = the darker class.
  let sumAll = 0
  for (let value = 0; value < 256; value += 1) sumAll += value * histogram[value]
  let weightBackground = 0
  let sumBackground = 0
  let bestVariance = -1
  let threshold = 128
  for (let value = 0; value < 256; value += 1) {
    weightBackground += histogram[value]
    if (weightBackground === 0) continue
    const weightForeground = gray.length - weightBackground
    if (weightForeground === 0) break
    sumBackground += value * histogram[value]
    const meanBackground = sumBackground / weightBackground
    const meanForeground = (sumAll - sumBackground) / weightForeground
    const variance = weightBackground * weightForeground * (meanBackground - meanForeground) ** 2
    if (variance > bestVariance) {
      bestVariance = variance
      threshold = value
    }
  }
  const ink = []
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) if (gray[y * width + x] <= threshold) ink.push(x, y)
  const inkCount = ink.length / 2
  // Too little or too much "ink" means this is not a page of text lines.
  if (inkCount < 200 || inkCount > gray.length * 0.5) return 0

  const rows = Math.ceil(Math.hypot(width, height)) + 2
  const offset = rows / 2
  const sharpness = (degrees) => {
    const radians = (degrees * Math.PI) / 180
    const cos = Math.cos(radians)
    const sin = Math.sin(radians)
    const bins = new Float64Array(rows)
    for (let index = 0; index < ink.length; index += 2) bins[Math.round(ink[index + 1] * cos - ink[index] * sin + offset)] += 1
    let score = 0
    for (let row = 1; row < rows; row += 1) score += (bins[row] - bins[row - 1]) ** 2
    return score
  }
  const reference = sharpness(0)
  let bestAngle = 0
  let bestScore = reference
  for (let degrees = -maxDegrees; degrees <= maxDegrees + 1e-9; degrees += stepDegrees) {
    const score = sharpness(degrees)
    if (score > bestScore) {
      bestScore = score
      bestAngle = degrees
    }
  }
  // Only trust a clear improvement over "no tilt"; the correction is the opposite of the tilt.
  if (bestScore < reference * 1.08 || Math.abs(bestAngle) < stepDegrees) return 0
  return -bestAngle
}
