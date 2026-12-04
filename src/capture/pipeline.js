// The browser-bound part of the capture feature (Decision 52): grabbing a frame, decoding and encoding images
// with the Canvas API, and running the pure pixel operations of imageOps.js over a page. These functions need a
// real browser (canvas, createImageBitmap); the logic they call is tested in Node, and this file is exercised in
// a real browser by scripts/browser-checks/camera-capture.check.mjs.

import { toPixels } from './geometry.js'
import { downscale, enhanceImage, rotateFine, rotateQuarter, warpPerspective } from './imageOps.js'

export const CAPTURE_MAX_LONG_SIDE = 3200 // the captured frame is kept at up to this size
export const RESULT_MAX_LONG_SIDE = 2600 // the corrected page (about 220 dpi on A4) that goes into the PDF
export const PREVIEW_MAX_LONG_SIDE = 900 // the live preview while editing
export const THUMBNAIL_LONG_SIDE = 240
export const JPEG_QUALITY = 0.9

const makeCanvas = (width, height) => {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas
}

// Lets the browser paint and handle input between two heavy steps.
export const yieldToBrowser = () => new Promise((resolve) => setTimeout(resolve, 0))

export const canvasToBlob = (canvas, mime = 'image/jpeg', quality = JPEG_QUALITY) =>
  new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('encode'))), mime, quality))

export function imageToCanvas(image) {
  const canvas = makeCanvas(image.width, image.height)
  canvas.getContext('2d').putImageData(new ImageData(image.data, image.width, image.height), 0, 0)
  return canvas
}

export async function encodeImage(image, mime = 'image/jpeg', quality = JPEG_QUALITY) {
  return canvasToBlob(imageToCanvas(image), mime, quality)
}

// Decodes an image Blob to RGBA pixels, optionally shrunk to `maxLongSide`.
export async function decodeBlob(blob, maxLongSide = Infinity) {
  const bitmap = await createImageBitmap(blob)
  try {
    const longSide = Math.max(bitmap.width, bitmap.height)
    const factor = Math.min(1, maxLongSide / longSide)
    const width = Math.max(1, Math.round(bitmap.width * factor))
    const height = Math.max(1, Math.round(bitmap.height * factor))
    const canvas = makeCanvas(width, height)
    const context = canvas.getContext('2d', { willReadFrequently: true })
    context.imageSmoothingQuality = 'high'
    context.drawImage(bitmap, 0, 0, width, height)
    const { data } = context.getImageData(0, 0, width, height)
    return { width, height, data }
  } finally {
    bitmap.close?.()
  }
}

// Grabs the current frame of a <video> at the stream's own resolution (limited to CAPTURE_MAX_LONG_SIDE).
export async function captureFrame(video) {
  const sourceWidth = video.videoWidth
  const sourceHeight = video.videoHeight
  if (!sourceWidth || !sourceHeight) throw new Error('no-frame')
  const factor = Math.min(1, CAPTURE_MAX_LONG_SIDE / Math.max(sourceWidth, sourceHeight))
  const width = Math.round(sourceWidth * factor)
  const height = Math.round(sourceHeight * factor)
  const canvas = makeCanvas(width, height)
  canvas.getContext('2d').drawImage(video, 0, 0, width, height)
  const blob = await canvasToBlob(canvas, 'image/jpeg', 0.92)
  return { blob, width, height }
}

// A small RGBA copy of the live frame for the boundary detector (never stored, never encoded).
export function grabDetectionFrame(video, size = 320) {
  if (!video.videoWidth || !video.videoHeight) return null
  const factor = Math.min(1, size / Math.max(video.videoWidth, video.videoHeight))
  const width = Math.max(1, Math.round(video.videoWidth * factor))
  const height = Math.max(1, Math.round(video.videoHeight * factor))
  const canvas = makeCanvas(width, height)
  const context = canvas.getContext('2d', { willReadFrequently: true })
  context.drawImage(video, 0, 0, width, height)
  return { width, height, data: context.getImageData(0, 0, width, height).data }
}

// Applies the edits (corners → perspective correction → turns → straightening → enhancement) to decoded pixels.
// `edits.corners` are normalised. Returns the corrected image, or null if the corners are degenerate.
export async function applyEdits(source, edits, { maxLongSide = RESULT_MAX_LONG_SIDE, onProgress } = {}) {
  const cornersPx = toPixels(edits.corners, source.width, source.height)
  const corrected = await warpPerspective(source, cornersPx, { maxLongSide, onProgress: onProgress ? (fraction) => onProgress(fraction * 0.7) : undefined })
  if (!corrected) return null
  await onProgress?.(0.75)
  let image = rotateQuarter(corrected, edits.rotation)
  image = rotateFine(image, edits.fine)
  await onProgress?.(0.9)
  return enhanceImage(image, edits.enhance)
}

// A fast, small rendering for the editor's preview (the source is decoded once and passed in).
export async function renderPreview(source, edits) {
  const small = downscale(source, PREVIEW_MAX_LONG_SIDE * 1.6)
  return applyEdits(small, edits, { maxLongSide: PREVIEW_MAX_LONG_SIDE })
}

// The final corrected page: decoded from the original frame, edited and encoded as a JPEG.
export async function renderResult(originalBlob, edits, { onProgress } = {}) {
  const source = await decodeBlob(originalBlob)
  const image = await applyEdits(source, edits, { onProgress })
  if (!image) throw new Error('degenerate-corners')
  const blob = await encodeImage(image, 'image/jpeg', JPEG_QUALITY)
  await onProgress?.(1)
  return { blob, width: image.width, height: image.height, mime: 'image/jpeg' }
}

// Used by the PDF builder when the file is too large: the page at a smaller scale / quality.
export async function reencodeResult(result, { scale, quality }) {
  const source = await decodeBlob(result.blob)
  const image = scale < 1 ? downscale(source, Math.round(Math.max(source.width, source.height) * scale)) : source
  const blob = await encodeImage(image, 'image/jpeg', quality ?? JPEG_QUALITY)
  return { blob, width: image.width, height: image.height, mime: 'image/jpeg' }
}

export async function makeThumbnail(result) {
  const source = await decodeBlob(result.blob, THUMBNAIL_LONG_SIDE)
  return encodeImage(source, 'image/jpeg', 0.7)
}
