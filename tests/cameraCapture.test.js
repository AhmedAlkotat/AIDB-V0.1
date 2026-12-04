// DECISION 52 — multi-page document capture with the device camera: the logic, tested without a browser.
//
//   1. geometry and pixel operations: corner order, homography, perspective correction, rotation, straightening, enhancement
//   2. best-effort boundary detection, and its failure (the manual fallback)
//   3. the camera controller against SIMULATED media devices (fake MediaDevices / MediaStream / MediaStreamTrack): initialisation,
//      rear-camera preference, every permission / device error, switching, torch, disconnection and the release of every track
//   4. the capture session: add, delete, reorder, retake (replace in place)
//   5. the PDF: one valid application/pdf File, page order and count, proportions, the size limit and the compression ladder,
//      readable by PDF.js (the library the upload page previews and counts pages with)
//   6. the integration rules: the Admin's limits keep their original meaning, nothing is uploaded or stored, everything is local
//
// IMPORTANT: the camera tests use simulated devices. They prove the logic; they do NOT prove that a physical camera works. Real
// cameras are covered by the manual acceptance checklist (docs/decision-52-camera-capture.md).

import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { deflateSync } from 'node:zlib'
import { CAMERA_ERROR, CAMERA_STATUS, buildConstraints, createCameraController, getCameraSupport, mapCameraError } from '../src/capture/camera.js'
import { detectDocument } from '../src/capture/detectDocument.js'
import { applyHomography, computeHomography, correctedSize, defaultCorners, fullFrameCorners, isConvex, isUsableQuad, moveCorner, orderCorners } from '../src/capture/geometry.js'
import { createImage, downscale, enhanceImage, estimateSkew, rotateFine, rotateQuarter, warpPerspective } from '../src/capture/imageOps.js'
import { COMPRESSION_LEVELS, PDF_ERROR, PDF_LONG_SIDE_POINTS, PDF_MIME, captureFileName, createCapturePdf } from '../src/capture/pdf.js'
import { MAX_SESSION_PAGES, addPage, canAddPage, createSession, defaultEdits, moveEarlier, moveLater, movePage, originalEdits, pageIds, removePage, replacePage } from '../src/capture/session.js'
import { FILE_ERROR, validateDocumentFile } from '../src/utils/documentFile.js'
import { parsePageSelection } from '../src/utils/pageSelection.js'
import { checkFileSize, checkSelectedPageCount, mbToBytes } from '../src/utils/uploadLimits.js'

const require = createRequire(import.meta.url)

// ------------------------------------------------------------------ synthetic images

const pixel = (image, x, y) => {
  const index = (Math.round(y) * image.width + Math.round(x)) * 4
  return [image.data[index], image.data[index + 1], image.data[index + 2], image.data[index + 3]]
}
const gray = (image, x, y) => {
  const [r, g, b] = pixel(image, x, y)
  return (r + g + b) / 3
}

function paint(width, height, colourAt) {
  const image = createImage(width, height, null)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) image.data.set(colourAt(x, y), (y * width + x) * 4)
  }
  return image
}

// A "photo": a page (the quadrilateral `quad`, in pixels) on a surface. `pageAt(u, v)` colours the page in its own
// coordinates (0..1), so the expected content after perspective correction is known exactly.
function photo({ width = 400, height = 300, quad, surface = [40, 42, 48, 255], pageAt = () => [236, 236, 230, 255] }) {
  const toPage = computeHomography(quad, fullFrameCorners())
  return paint(width, height, (x, y) => {
    const { x: u, y: v } = applyHomography(toPage, x + 0.5, y + 0.5)
    return u >= 0 && u <= 1 && v >= 0 && v <= 1 ? pageAt(u, v) : surface
  })
}

const PAGE_QUAD = [
  { x: 80, y: 50 },
  { x: 330, y: 72 },
  { x: 312, y: 262 },
  { x: 62, y: 238 },
]

// Text-like lines: dark dashes on white, tilted by `degrees` (clockwise on screen).
function textPage(width, height, degrees) {
  const tan = Math.tan((degrees * Math.PI) / 180)
  return paint(width, height, (x, y) => {
    const shifted = y - (x - width / 2) * tan
    const onLine = shifted > 40 && shifted < height - 40 && Math.floor(shifted) % 28 < 6
    const inWord = x > 40 && x < width - 40 && Math.floor(x / 23) % 5 !== 4
    return onLine && inWord ? [25, 25, 25, 255] : [250, 250, 250, 255]
  })
}

// Minimal PNG encoder (RGBA, no filter) for PDF tests.
function crc32(buffer) {
  let c = 0xffffffff
  for (const byte of buffer) {
    c ^= byte
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  }
  return (c ^ 0xffffffff) >>> 0
}
function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const out = Buffer.alloc(body.length + 8)
  out.writeUInt32BE(data.length, 0)
  body.copy(out, 4)
  out.writeUInt32BE(crc32(body), body.length + 4)
  return out
}
function encodePng(image) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(image.width, 0)
  header.writeUInt32BE(image.height, 4)
  header[8] = 8
  header[9] = 6
  const raw = Buffer.alloc((image.width * 4 + 1) * image.height)
  for (let y = 0; y < image.height; y += 1) Buffer.from(image.data.buffer, y * image.width * 4, image.width * 4).copy(raw, y * (image.width * 4 + 1) + 1)
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))])
}

// A session page whose corrected result is a PNG of the given size and colour.
function pngPage(id, width, height, colour = [200, 200, 200, 255]) {
  const blob = new Blob([encodePng(paint(width, height, () => colour))], { type: 'image/png' })
  return { id, result: { blob, width, height, mime: 'image/png' } }
}

// ------------------------------------------------------------------ 1. geometry and pixels

describe('geometry', () => {
  test('orderCorners sorts any four points into top-left, top-right, bottom-right, bottom-left (screen directions, never RTL-mirrored)', () => {
    const shuffled = [PAGE_QUAD[2], PAGE_QUAD[0], PAGE_QUAD[3], PAGE_QUAD[1]]
    assert.deepEqual(orderCorners(shuffled), PAGE_QUAD)
    assert.throws(() => orderCorners([{ x: 0, y: 0 }]), RangeError)
  })

  test('a usable quadrilateral is convex and not tiny; crossed or collapsed corners are refused', () => {
    assert.equal(isUsableQuad(defaultCorners()), true)
    assert.equal(isUsableQuad(fullFrameCorners()), true)
    const crossed = [fullFrameCorners()[0], fullFrameCorners()[2], fullFrameCorners()[1], fullFrameCorners()[3]]
    assert.equal(isConvex(crossed), false)
    assert.equal(isUsableQuad(crossed), false)
    assert.equal(isUsableQuad([{ x: 0.5, y: 0.5 }, { x: 0.51, y: 0.5 }, { x: 0.51, y: 0.51 }, { x: 0.5, y: 0.51 }]), false)
    assert.equal(isUsableQuad([{ x: NaN, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }]), false)
  })

  test('the homography maps each corner onto its target (perspective correction is exact at the corners)', () => {
    const h = computeHomography(fullFrameCorners(), PAGE_QUAD)
    fullFrameCorners().forEach((corner, index) => {
      const mapped = applyHomography(h, corner.x, corner.y)
      assert.ok(Math.abs(mapped.x - PAGE_QUAD[index].x) < 1e-6 && Math.abs(mapped.y - PAGE_QUAD[index].y) < 1e-6)
    })
    assert.equal(computeHomography([{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 }, { x: 3, y: 3 }], PAGE_QUAD), null, 'collinear points have no homography')
  })

  test('the corrected size keeps the longer opposite sides and respects a maximum without changing the proportions', () => {
    assert.deepEqual(correctedSize([{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 100 }, { x: 0, y: 100 }]), { width: 200, height: 100 })
    const limited = correctedSize([{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 3000 }, { x: 0, y: 3000 }], 2000)
    assert.deepEqual(limited, { width: 2000, height: 1500 })
  })

  test('moving a corner (drag or arrow keys) keeps it inside the picture and leaves the others alone', () => {
    const moved = moveCorner(defaultCorners(), 0, -1, -1)
    assert.deepEqual(moved[0], { x: 0, y: 0 })
    assert.deepEqual(moved.slice(1), defaultCorners().slice(1))
  })
})

describe('perspective correction, cropping and rotation', () => {
  test('the tilted page is cut out and straightened: the mark in its top-left corner lands top-left, the surface is gone', async () => {
    const source = photo({ quad: PAGE_QUAD, pageAt: (u, v) => (u > 0.05 && u < 0.15 && v > 0.05 && v < 0.15 ? [10, 10, 10, 255] : [236, 236, 230, 255]) })
    let progressCalls = 0
    const page = await warpPerspective(source, PAGE_QUAD, { onProgress: () => (progressCalls += 1) })
    assert.ok(page.width > 230 && page.height > 180, `${page.width}x${page.height}`)
    assert.ok(gray(page, page.width * 0.1, page.height * 0.1) < 60, 'the mark is in the top-left corner')
    for (const [u, v] of [[0.5, 0.5], [0.9, 0.9], [0.9, 0.1], [0.1, 0.9], [0.03, 0.5], [0.5, 0.97]]) {
      assert.ok(gray(page, page.width * u, page.height * v) > 200, `page content at ${u},${v} (no dark surface left)`)
    }
    assert.ok(progressCalls > 0, 'progress is reported (the browser can repaint during long corrections)')
  })

  test('the corrected page can be limited in size (the PDF page resolution) and degenerate corners give null', async () => {
    const source = photo({ quad: PAGE_QUAD })
    const small = await warpPerspective(source, PAGE_QUAD, { maxLongSide: 100 })
    assert.equal(Math.max(small.width, small.height), 100)
    assert.equal(await warpPerspective(source, [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 }, { x: 3, y: 3 }]), null)
  })

  test('cropping to the whole frame ("restore the original") returns the captured picture unchanged in size and content', async () => {
    const source = paint(60, 40, (x, y) => [x * 4, y * 6, 100, 255])
    // The editor's "whole image" corners, converted the way the pipeline converts them (pixel edges).
    const same = await warpPerspective(source, fullFrameCorners().map((point) => ({ x: point.x * 60, y: point.y * 40 })))
    assert.deepEqual([same.width, same.height], [60, 40])
    assert.deepEqual(same.data, source.data, 'pixel for pixel')
  })

  test('quarter turns move every pixel clockwise and swap the dimensions; four turns are the identity', () => {
    const source = paint(3, 2, (x, y) => [x * 50, y * 100, 7, 255])
    const once = rotateQuarter(source, 1)
    assert.deepEqual([once.width, once.height], [2, 3])
    assert.deepEqual(pixel(once, 1, 0), pixel(source, 0, 0), 'top-left goes to top-right')
    assert.deepEqual(pixel(once, 0, 2), pixel(source, 2, 1), 'bottom-right goes to bottom-left')
    assert.deepEqual(rotateQuarter(rotateQuarter(rotateQuarter(once, 1), 1), 1).data, source.data)
    assert.deepEqual(rotateQuarter(source, 3).data, rotateQuarter(rotateQuarter(rotateQuarter(source, 1), 1), 1).data)
    assert.equal(rotateQuarter(source, 0), source)
  })

  test('fine rotation (straightening) turns clockwise for a positive angle, keeps the size and leaves no blank corners', () => {
    const line = paint(200, 200, (x, y) => (Math.abs(y - 100) < 2 && x > 20 && x < 180 ? [0, 0, 0, 255] : [255, 255, 255, 255]))
    const turned = rotateFine(line, 8)
    assert.deepEqual([turned.width, turned.height], [200, 200])
    const darkestRow = (x) => {
      let best = 0
      for (let y = 1; y < 200; y += 1) if (gray(turned, x, y) < gray(turned, x, best)) best = y
      return best
    }
    assert.ok(darkestRow(150) > darkestRow(50) + 5, 'the right end is lower after a clockwise turn')
    const uniform = rotateFine(paint(80, 120, () => [210, 220, 230, 255]), -6)
    for (let index = 0; index < uniform.data.length; index += 4) assert.deepEqual([...uniform.data.slice(index, index + 4)], [210, 220, 230, 255])
    assert.equal(rotateFine(line, 0), line)
  })

  test('skew estimation finds a tilt of text lines and returns the correcting angle; straight or blank pages give 0', () => {
    const correction = estimateSkew(textPage(600, 800, 4))
    assert.ok(Math.abs(correction + 4) <= 1, `estimated ${correction}`)
    assert.ok(Math.abs(estimateSkew(textPage(600, 800, -3)) - 3) <= 1)
    assert.equal(estimateSkew(textPage(600, 800, 0)), 0)
    assert.equal(estimateSkew(paint(300, 300, () => [255, 255, 255, 255])), 0)
    const straightened = rotateFine(textPage(600, 800, 4), correction)
    assert.ok(Math.abs(estimateSkew(straightened)) <= 1, 'applying the correction leaves (almost) no tilt')
  })

  test('downscale keeps the proportions and never enlarges', () => {
    const big = paint(800, 400, () => [1, 2, 3, 255])
    assert.deepEqual([downscale(big, 200).width, downscale(big, 200).height], [200, 100])
    assert.equal(downscale(big, 1000), big)
  })
})

describe('brightness, contrast and automatic levels (gentle: no binarisation of Arabic text)', () => {
  const ramp = paint(256, 4, (x) => [x, x, x, 255])

  test('neutral settings return the image untouched', () => {
    assert.equal(enhanceImage(ramp, { autoLevels: false, brightness: 0, contrast: 0 }), ramp)
    assert.equal(enhanceImage(ramp), ramp)
  })

  test('brightness lifts the mid-tones; contrast spreads dark and light apart', () => {
    assert.ok(gray(enhanceImage(ramp, { brightness: 20 }), 128, 0) > 160)
    const contrasted = enhanceImage(ramp, { contrast: 40 })
    assert.ok(gray(contrasted, 64, 0) < 64 && gray(contrasted, 192, 0) > 192)
  })

  test('automatic levels stretch a dull page (grey paper, grey ink) and leave a flat image alone', () => {
    const dull = paint(200, 100, (x) => (x < 20 ? [70, 70, 70, 255] : [170, 168, 165, 255]))
    const levelled = enhanceImage(dull, { autoLevels: true })
    assert.ok(gray(levelled, 100, 50) > 240, 'the paper becomes white')
    assert.ok(gray(levelled, 5, 50) < 20, 'the ink becomes dark')
    const flat = paint(50, 50, () => [128, 128, 128, 255])
    assert.ok(gray(enhanceImage(flat, { autoLevels: true }), 10, 10) === 128)
  })

  test('enhancement keeps the grey levels (strokes, dots and diacritics are not thresholded away)', () => {
    const enhanced = enhanceImage(ramp, { autoLevels: true, brightness: 10, contrast: 20 })
    const levels = new Set()
    for (let x = 0; x < 256; x += 1) levels.add(enhanced.data[x * 4])
    assert.ok(levels.size > 100, `${levels.size} distinct levels`)
    assert.notEqual(enhanced, ramp, 'a new image; the original stays available for "restore"')
    assert.equal(ramp.data[128 * 4], 128)
  })
})

// ------------------------------------------------------------------ 2. detection

describe('automatic boundary detection (best effort) and the manual fallback', () => {
  const close = (found, expected, tolerance = 0.035) =>
    found.every((point, index) => Math.abs(point.x - expected[index].x) <= tolerance && Math.abs(point.y - expected[index].y) <= tolerance)
  const expected = PAGE_QUAD.map((point) => ({ x: point.x / 400, y: point.y / 300 }))

  test('a light page on a dark surface is found, with its four corners in order', () => {
    const textLines = (u, v) => (v > 0.1 && v < 0.9 && u > 0.1 && u < 0.9 && Math.floor(v * 40) % 3 === 0 ? [30, 30, 30, 255] : [236, 236, 230, 255])
    const found = detectDocument(photo({ quad: PAGE_QUAD, pageAt: textLines }))
    assert.ok(found, 'detected')
    assert.ok(close(found.corners, expected), JSON.stringify(found.corners))
    assert.ok(found.confidence > 0.5)
  })

  test('a dark page on a light surface is found too', () => {
    const found = detectDocument(photo({ quad: PAGE_QUAD, surface: [225, 225, 225, 255], pageAt: () => [35, 40, 60, 255] }))
    assert.ok(found && close(found.corners, expected), JSON.stringify(found?.corners))
  })

  test('a larger, high-resolution frame is handled (it is reduced first)', () => {
    const big = photo({ width: 1600, height: 1200, quad: PAGE_QUAD.map((point) => ({ x: point.x * 4, y: point.y * 4 })) })
    const found = detectDocument(big)
    assert.ok(found && close(found.corners, expected), JSON.stringify(found?.corners))
  })

  test('FAILURE is reported as null (white page on white desk, a too small page, an empty frame), never as wrong corners', () => {
    assert.equal(detectDocument(photo({ quad: PAGE_QUAD, surface: [236, 236, 230, 255] })), null, 'white on white')
    const tiny = [{ x: 190, y: 140 }, { x: 215, y: 140 }, { x: 215, y: 165 }, { x: 190, y: 165 }]
    assert.equal(detectDocument(photo({ quad: tiny })), null, 'too small to be the page')
    assert.equal(detectDocument(paint(100, 100, () => [0, 0, 0, 255])), null, 'black frame (covered lens)')
    assert.equal(detectDocument(null), null)
    assert.equal(detectDocument({ width: 4, height: 4, data: new Uint8ClampedArray(64) }), null)
  })

  test('the manual fallback: without detection the editor starts from usable default corners that can be moved and corrected', async () => {
    const corners = defaultCorners()
    assert.equal(isUsableQuad(corners), true)
    const adjusted = moveCorner(moveCorner(corners, 0, 0.05, 0.02), 2, -0.03, -0.04)
    assert.equal(isUsableQuad(adjusted), true)
    const source = photo({ quad: PAGE_QUAD, surface: [236, 236, 230, 255] })
    const corrected = await warpPerspective(source, adjusted.map((point) => ({ x: point.x * 400, y: point.y * 300 })))
    assert.ok(corrected.width > 0 && corrected.height > 0)
  })
})

// ------------------------------------------------------------------ 3. the camera (simulated devices)

function fakeTrack({ deviceId, torch = false } = {}) {
  const listeners = new Map()
  const track = {
    kind: 'video',
    stopped: false,
    applied: [],
    stop() {
      track.stopped = true
    },
    getSettings: () => ({ deviceId }),
    getCapabilities: () => (torch ? { torch: true } : {}),
    async applyConstraints(constraints) {
      track.applied.push(constraints)
    },
    addEventListener: (type, listener) => listeners.set(type, listener),
    removeEventListener: (type) => listeners.delete(type),
    fire: (type) => listeners.get(type)?.(),
    hasListener: (type) => listeners.has(type),
  }
  return track
}

const fakeStream = (track) => ({ getTracks: () => [track], getVideoTracks: () => [track] })
const domError = (name) => Object.assign(new Error(name), { name })

const CAMERAS = [
  { kind: 'videoinput', deviceId: 'front', label: 'Front camera' },
  { kind: 'audioinput', deviceId: 'mic', label: 'Microphone' },
  { kind: 'videoinput', deviceId: 'back', label: 'Back camera' },
]

function fakeDevices({ devices = CAMERAS, answer, torch = false } = {}) {
  const calls = []
  const tracks = []
  const listeners = new Map()
  const media = {
    calls,
    tracks,
    async getUserMedia(constraints) {
      calls.push(constraints)
      if (answer) return answer(constraints, calls.length)
      const track = fakeTrack({ deviceId: constraints.video?.deviceId?.exact ?? 'back', torch })
      tracks.push(track)
      return fakeStream(track)
    },
    async enumerateDevices() {
      return devices
    },
    addEventListener: (type, listener) => listeners.set(type, listener),
    removeEventListener: (type) => listeners.delete(type),
    fire: (type) => listeners.get(type)?.(),
    hasListener: (type) => listeners.has(type),
  }
  return media
}

const secureEnv = (mediaDevices) => ({ isSecureContext: true, navigator: { mediaDevices } })

describe('camera support and errors', () => {
  test('an insecure page (plain HTTP on a LAN address) and a browser without getUserMedia are recognised before anything is requested', () => {
    assert.deepEqual(getCameraSupport({ isSecureContext: false, navigator: {} }), { ok: false, code: CAMERA_ERROR.insecure })
    assert.deepEqual(getCameraSupport({ isSecureContext: true, navigator: {} }), { ok: false, code: CAMERA_ERROR.unsupported })
    assert.deepEqual(getCameraSupport(secureEnv(fakeDevices())), { ok: true })
  })

  test('every getUserMedia failure maps to a translated reason', () => {
    assert.equal(mapCameraError(domError('NotAllowedError')), CAMERA_ERROR.permissionDenied)
    assert.equal(mapCameraError(domError('SecurityError')), CAMERA_ERROR.insecure)
    assert.equal(mapCameraError(domError('NotFoundError')), CAMERA_ERROR.noCamera)
    assert.equal(mapCameraError(domError('NotReadableError')), CAMERA_ERROR.inUse)
    assert.equal(mapCameraError(domError('AbortError')), CAMERA_ERROR.inUse)
    assert.equal(mapCameraError(domError('TypeError')), CAMERA_ERROR.initFailed)
    assert.equal(mapCameraError(undefined), CAMERA_ERROR.initFailed)
  })

  test('the first request prefers the rear camera without requiring it, asks for no audio, and an exact device is requested when one is chosen', () => {
    const first = buildConstraints()
    assert.deepEqual(first.video.facingMode, { ideal: 'environment' })
    assert.equal(first.audio, false)
    assert.deepEqual(buildConstraints({ deviceId: 'x' }).video.deviceId, { exact: 'x' })
    assert.equal(buildConstraints({ relaxed: true }).video, true)
  })
})

describe('camera controller (simulated MediaDevices)', () => {
  test('initialisation: starting → ready with the stream, the active device and the camera list (labels after permission)', async () => {
    const media = fakeDevices()
    const states = []
    const camera = createCameraController({ mediaDevices: media, env: secureEnv(media), onChange: (state) => states.push(state.status) })
    assert.equal(camera.getState().status, CAMERA_STATUS.idle)
    assert.equal(await camera.start(), true)
    const state = camera.getState()
    assert.equal(state.status, CAMERA_STATUS.ready)
    assert.ok(state.stream)
    assert.equal(state.deviceId, 'back')
    assert.deepEqual(state.devices.map((device) => device.deviceId), ['front', 'back'], 'only video inputs')
    assert.equal(state.devices[1].label, 'Back camera')
    assert.deepEqual(states.slice(0, 2), [CAMERA_STATUS.starting, CAMERA_STATUS.ready])
    camera.destroy()
  })

  for (const [name, code] of [
    ['NotAllowedError', CAMERA_ERROR.permissionDenied],
    ['NotFoundError', CAMERA_ERROR.noCamera],
    ['NotReadableError', CAMERA_ERROR.inUse],
    ['SecurityError', CAMERA_ERROR.insecure],
    ['TypeError', CAMERA_ERROR.initFailed],
  ]) {
    test(`a ${name} from the browser ends in the "${code}" error state with no stream`, async () => {
      const media = fakeDevices({ answer: async () => Promise.reject(domError(name)) })
      const camera = createCameraController({ mediaDevices: media, env: secureEnv(media) })
      assert.equal(await camera.start(), false)
      assert.equal(camera.getState().status, CAMERA_STATUS.error)
      assert.equal(camera.getState().error, code)
      assert.equal(camera.getState().stream, null)
    })
  }

  test('an insecure context never calls getUserMedia', async () => {
    const media = fakeDevices()
    const camera = createCameraController({ mediaDevices: media, env: { isSecureContext: false, navigator: { mediaDevices: media } } })
    await camera.start()
    assert.equal(camera.getState().error, CAMERA_ERROR.insecure)
    assert.equal(media.calls.length, 0)
  })

  test('a camera that cannot meet the preferred size or facing is retried once with a plain request', async () => {
    const media = fakeDevices({
      answer: async (constraints, attempt) => {
        if (attempt === 1) throw domError('OverconstrainedError')
        return fakeStream(fakeTrack({ deviceId: 'usb' }))
      },
    })
    const camera = createCameraController({ mediaDevices: media, env: secureEnv(media) })
    assert.equal(await camera.start(), true)
    assert.equal(media.calls[1].video, true)
    camera.destroy()
  })

  test('a remembered camera that is no longer there (unplugged) falls back to the default camera instead of failing for ever', async () => {
    const media = fakeDevices({
      answer: async (constraints) => {
        if (constraints.video?.deviceId) throw domError(constraints.video === true ? 'NotFoundError' : 'OverconstrainedError')
        const track = fakeTrack({ deviceId: 'back' })
        media.tracks.push(track)
        return fakeStream(track)
      },
    })
    const camera = createCameraController({ mediaDevices: media, env: secureEnv(media) })
    assert.equal(await camera.start('usb-gone'), true)
    assert.equal(camera.getState().deviceId, 'back')
    assert.deepEqual(media.calls.at(-1).video.facingMode, { ideal: 'environment' }, 'the last attempt asks for no particular device')
    camera.destroy()
  })

  test('switching cameras stops every track of the previous stream and opens the chosen device exactly', async () => {
    const media = fakeDevices()
    const camera = createCameraController({ mediaDevices: media, env: secureEnv(media) })
    await camera.start()
    const [first] = media.tracks
    await camera.switchTo('front')
    assert.equal(first.stopped, true)
    assert.deepEqual(media.calls[1].video.deviceId, { exact: 'front' })
    assert.equal(camera.getState().deviceId, 'front')
    assert.equal(media.tracks[1].stopped, false)
    camera.destroy()
    assert.equal(media.tracks[1].stopped, true)
  })

  test('stop() and destroy() release the camera; destroy also stops listening for device changes and reporting state', async () => {
    const media = fakeDevices()
    let changes = 0
    const camera = createCameraController({ mediaDevices: media, env: secureEnv(media), onChange: () => (changes += 1) })
    await camera.start()
    camera.stop()
    assert.equal(media.tracks[0].stopped, true)
    assert.equal(camera.getState().status, CAMERA_STATUS.idle)
    await camera.start()
    assert.equal(media.hasListener('devicechange'), true)
    camera.destroy()
    assert.equal(media.tracks[1].stopped, true)
    assert.equal(media.hasListener('devicechange'), false)
    const before = changes
    media.fire('devicechange')
    assert.equal(changes, before)
  })

  test('a stream that arrives AFTER the user left (permission prompt still open) is stopped at once and never shown', async () => {
    let release
    const late = fakeTrack({ deviceId: 'back' })
    const media = fakeDevices({ answer: () => new Promise((resolve) => (release = () => resolve(fakeStream(late)))) })
    const camera = createCameraController({ mediaDevices: media, env: secureEnv(media) })
    const starting = camera.start()
    camera.stop()
    release()
    assert.equal(await starting, false)
    assert.equal(late.stopped, true)
    assert.equal(camera.getState().status, CAMERA_STATUS.idle)
    assert.equal(camera.getState().stream, null)
  })

  test('the same holds when the screen is unmounted (destroy) while waiting', async () => {
    let release
    const late = fakeTrack()
    const media = fakeDevices({ answer: () => new Promise((resolve) => (release = () => resolve(fakeStream(late)))) })
    const camera = createCameraController({ mediaDevices: media, env: secureEnv(media) })
    const starting = camera.start()
    camera.destroy()
    release()
    await starting
    assert.equal(late.stopped, true)
  })

  test('a camera unplugged during capture ends in the "disconnected" state and its tracks are released', async () => {
    const media = fakeDevices()
    const camera = createCameraController({ mediaDevices: media, env: secureEnv(media) })
    await camera.start()
    const [track] = media.tracks
    track.fire('ended')
    assert.equal(camera.getState().status, CAMERA_STATUS.error)
    assert.equal(camera.getState().error, CAMERA_ERROR.disconnected)
    assert.equal(camera.getState().stream, null)
    assert.equal(track.stopped, true)
    assert.equal(track.hasListener('ended'), false)
    assert.equal(await camera.start(), true, 'the user can try again')
    camera.destroy()
  })

  test('the torch is offered only when the selected camera supports it, and toggled through applyConstraints', async () => {
    const plain = fakeDevices()
    const noTorch = createCameraController({ mediaDevices: plain, env: secureEnv(plain) })
    await noTorch.start()
    assert.equal(noTorch.getState().torchSupported, false)
    assert.equal(await noTorch.toggleTorch(), false)
    assert.deepEqual(plain.tracks[0].applied, [])
    noTorch.destroy()

    const media = fakeDevices({ torch: true })
    const camera = createCameraController({ mediaDevices: media, env: secureEnv(media) })
    await camera.start()
    assert.equal(camera.getState().torchSupported, true)
    assert.equal(await camera.toggleTorch(), true)
    assert.deepEqual(media.tracks[0].applied, [{ advanced: [{ torch: true }] }])
    assert.equal(camera.getState().torchOn, true)
    assert.equal(await camera.toggleTorch(), false)
    assert.equal(camera.getState().torchOn, false)
    camera.destroy()
  })

  test('a newly plugged-in camera appears in the list (devicechange)', async () => {
    const devices = [CAMERAS[0]]
    const media = fakeDevices({ devices })
    const camera = createCameraController({ mediaDevices: media, env: secureEnv(media) })
    await camera.start()
    assert.equal(camera.getState().devices.length, 1)
    devices.push({ kind: 'videoinput', deviceId: 'usb', label: 'USB camera' })
    media.fire('devicechange')
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.deepEqual(camera.getState().devices.map((device) => device.deviceId), ['front', 'usb'])
    camera.destroy()
  })
})

// ------------------------------------------------------------------ 4. the session

describe('capture session', () => {
  const page = (id) => ({ id })

  test('sequential capture adds pages in order; deleting removes only that page', () => {
    let session = createSession()
    for (const id of ['a', 'b', 'c', 'd']) session = addPage(session, page(id))
    assert.deepEqual(pageIds(session), ['a', 'b', 'c', 'd'])
    session = removePage(session, 'b')
    assert.deepEqual(pageIds(session), ['a', 'c', 'd'])
    assert.deepEqual(pageIds(removePage(session, 'missing')), ['a', 'c', 'd'])
  })

  test('reordering moves one page and shifts the others; moves past either end are clamped', () => {
    let session = { pages: ['a', 'b', 'c', 'd'].map(page) }
    assert.deepEqual(pageIds(movePage(session, 'd', 0)), ['d', 'a', 'b', 'c'])
    assert.deepEqual(pageIds(movePage(session, 'a', 2)), ['b', 'c', 'a', 'd'])
    assert.deepEqual(pageIds(movePage(session, 'a', 99)), ['b', 'c', 'd', 'a'])
    assert.deepEqual(pageIds(moveEarlier(session, 'c')), ['a', 'c', 'b', 'd'])
    assert.deepEqual(pageIds(moveLater(session, 'c')), ['a', 'b', 'd', 'c'])
    assert.equal(moveEarlier(session, 'a'), session, 'the first page cannot move earlier')
    assert.equal(moveLater(session, 'd'), session)
    session = movePage(session, 'missing', 0)
    assert.deepEqual(pageIds(session), ['a', 'b', 'c', 'd'])
  })

  test('retaking (or editing) a page replaces it IN PLACE: same position, the other pages untouched', () => {
    const session = { pages: ['a', 'b', 'c'].map(page) }
    const retaken = replacePage(session, 'b', { id: 'b', retaken: true })
    assert.deepEqual(pageIds(retaken), ['a', 'b', 'c'])
    assert.equal(retaken.pages[1].retaken, true)
    assert.equal(retaken.pages[0], session.pages[0])
    assert.equal(session.pages[1].retaken, undefined, 'the previous session is not mutated')
  })

  test('the memory ceiling of one session stops adding pages and is unrelated to the Admin page limit', () => {
    let session = createSession()
    for (let index = 0; index < MAX_SESSION_PAGES + 3; index += 1) session = addPage(session, page(`p${index}`))
    assert.equal(session.pages.length, MAX_SESSION_PAGES)
    assert.equal(canAddPage(session), false)
    assert.ok(MAX_SESSION_PAGES >= 50, 'a generous ceiling: long documents can be captured')
  })

  test('"restore the original" selects the whole frame with no rotation and no enhancement', () => {
    const restored = originalEdits()
    assert.deepEqual(restored.corners, fullFrameCorners())
    assert.equal(restored.rotation, 0)
    assert.equal(restored.fine, 0)
    assert.deepEqual(restored.enhance, { autoLevels: false, brightness: 0, contrast: 0 })
    assert.deepEqual(defaultEdits(defaultCorners()).corners, defaultCorners())
  })
})

// ------------------------------------------------------------------ 5. the PDF

async function loadWithPdfLib(file) {
  const { PDFDocument } = await import('pdf-lib')
  return PDFDocument.load(new Uint8Array(await file.arrayBuffer()))
}

describe('client-side PDF generation', () => {
  test('one valid application/pdf File; pages in the session order; every page has exactly its image proportions', async () => {
    const pages = [pngPage('portrait', 300, 400), pngPage('landscape', 400, 300), pngPage('tall', 200, 600)]
    const outcome = await createCapturePdf({ pages, maxBytes: null, now: new Date(2026, 11, 2, 15, 30) })
    assert.equal(outcome.ok, true)
    assert.ok(outcome.file instanceof File)
    assert.equal(outcome.file.type, PDF_MIME)
    assert.equal(outcome.file.name, 'scan-2026-12-02-1530.pdf')
    assert.equal(outcome.pageCount, 3)
    assert.equal(outcome.level, 'original')
    const bytes = new Uint8Array(await outcome.file.arrayBuffer())
    assert.equal(new TextDecoder().decode(bytes.slice(0, 5)), '%PDF-')
    const pdf = await loadWithPdfLib(outcome.file)
    assert.equal(pdf.getPageCount(), 3)
    pages.forEach((source, index) => {
      const { width, height } = pdf.getPage(index).getSize()
      assert.ok(Math.abs(width / height - source.result.width / source.result.height) < 0.001, `page ${index + 1} keeps its proportions`)
      assert.ok(Math.abs(Math.max(width, height) - PDF_LONG_SIDE_POINTS) < 0.01, 'A4-sized long side, no margins')
    })
  })

  test('reordering, deleting and retaking change the PDF accordingly (order and count follow the session)', async () => {
    let session = createSession()
    for (const [id, w, h] of [['a', 100, 100], ['b', 200, 100], ['c', 100, 300], ['d', 300, 100]]) session = addPage(session, pngPage(id, w, h))
    session = movePage(session, 'd', 0)
    session = removePage(session, 'b')
    session = replacePage(session, 'c', pngPage('c', 100, 200))
    const outcome = await createCapturePdf({ pages: session.pages })
    const pdf = await loadWithPdfLib(outcome.file)
    const ratios = pdf.getPages().map((page) => Math.round((page.getSize().width / page.getSize().height) * 100) / 100)
    assert.deepEqual(ratios, [3, 1, 0.5])
  })

  test('the generated PDF opens in PDF.js (the library the upload page uses to preview it and count its pages)', async () => {
    const outcome = await createCapturePdf({ pages: [pngPage('a', 120, 160), pngPage('b', 160, 120)] })
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const task = pdfjs.getDocument({ data: new Uint8Array(await outcome.file.arrayBuffer()), isEvalSupported: false, disableFontFace: true })
    const document = await task.promise
    assert.equal(document.numPages, 2)
    const [, , width, height] = (await document.getPage(2)).view
    assert.ok(width > height, 'the second page is landscape')
    await task.destroy()
  })

  test('an empty session produces no PDF', async () => {
    assert.deepEqual(await createCapturePdf({ pages: [] }), { ok: false, code: PDF_ERROR.empty })
  })

  test('over the size limit the pages are re-encoded down the ladder, in order, until the PDF fits', async () => {
    const pages = [pngPage('a', 300, 300, [10, 200, 30, 255]), pngPage('b', 300, 300)]
    const original = await createCapturePdf({ pages })
    const limit = original.size - 50
    const seen = []
    const small = pngPage('small', 60, 60).result
    const outcome = await createCapturePdf({
      pages,
      maxBytes: limit,
      reencode: async (result, level) => {
        seen.push(level.id)
        return level.id === 'medium' ? small : result
      },
    })
    assert.equal(outcome.ok, true)
    assert.equal(outcome.level, 'medium')
    assert.deepEqual(seen, ['high', 'high', 'medium', 'medium'])
    assert.ok(outcome.size <= limit)
    assert.equal((await loadWithPdfLib(outcome.file)).getPageCount(), 2, 'no page is dropped to fit')
    assert.ok(COMPRESSION_LEVELS.every((level) => level.quality === null || (level.quality >= 0.6 && level.scale >= 0.65)), 'the ladder stops at a readable quality')
  })

  test('a PDF that cannot fit even at the lowest level is REFUSED with its size, so the user can return to the session', async () => {
    const pages = [pngPage('a', 200, 200)]
    const outcome = await createCapturePdf({ pages, maxBytes: 100, reencode: async (result) => result })
    assert.equal(outcome.ok, false)
    assert.equal(outcome.code, PDF_ERROR.tooLarge)
    assert.equal(outcome.maxBytes, 100)
    assert.ok(outcome.size > 100)
    assert.equal(pages[0].result.width, 200, 'the session pages are untouched')
  })

  test('a failure while building is reported as "failed" (and nothing about the content is logged)', async () => {
    const logged = []
    const original = console.error
    console.error = (...args) => logged.push(args)
    try {
      const broken = { id: 'x', result: { blob: new Blob([new Uint8Array([1, 2, 3])]), width: 10, height: 10, mime: 'image/jpeg' } }
      assert.deepEqual(await createCapturePdf({ pages: [broken] }), { ok: false, code: PDF_ERROR.failed })
    } finally {
      console.error = original
    }
    assert.deepEqual(logged, [])
  })

  test('file names are plain ASCII with the date and time, never document content', () => {
    assert.match(captureFileName(new Date(2026, 0, 5, 9, 7)), /^scan-2026-01-05-0907\.pdf$/)
  })
})

// ------------------------------------------------------------------ 6. integration rules

describe('the Admin limits keep their original meaning (decisions 36 and 48)', () => {
  test('the generated PDF passes the existing file validation as a normal PDF, and the existing size limit applies to it', async () => {
    const outcome = await createCapturePdf({ pages: [pngPage('a', 100, 140)] })
    const valid = validateDocumentFile(outcome.file, mbToBytes(20))
    assert.equal(valid.valid, true)
    assert.equal(valid.type.kind, 'pdf')
    assert.equal(validateDocumentFile(outcome.file, 10).error, FILE_ERROR.tooLarge)
    assert.deepEqual(checkFileSize(outcome.file.size, { maxFileSizeMb: 20 }), null)
  })

  test('the selected-page limit is NOT a limit on captured pages: a 7-page capture is generated whole, and only the SELECTION is checked later', async () => {
    const limits = { maxFileSizeMb: 20, maxSelectedPages: 3 }
    const pages = Array.from({ length: 7 }, (_, index) => pngPage(`p${index}`, 80, 100))
    const outcome = await createCapturePdf({ pages, maxBytes: mbToBytes(limits.maxFileSizeMb) })
    assert.equal(outcome.ok, true)
    assert.equal((await loadWithPdfLib(outcome.file)).getPageCount(), 7)
    // On the upload page: all 7 pages selected exceeds the limit; choosing pages 1-3 is accepted (the original semantics).
    assert.ok(checkSelectedPageCount(7, limits))
    const selection = parsePageSelection('1-3', 7)
    assert.equal(selection.ok, true)
    assert.equal(checkSelectedPageCount(selection.pages.length, limits), null)
  })

  test('no capture module reads the selected-page limit', () => {
    for (const file of sourceFiles(['src/capture', 'src/components/capture'])) assert.doesNotMatch(read(file), /maxSelectedPages|checkSelectedPageCount/, file)
  })
})

function sourceFiles(directories) {
  return directories.flatMap((directory) =>
    readdirSync(directory).flatMap((name) => {
      const path = join(directory, name)
      return statSync(path).isDirectory() ? sourceFiles([path]) : /\.(js|jsx)$/.test(name) ? [path] : []
    }),
  )
}
const read = (path) => readFileSync(path, 'utf8')
const withoutComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1')

describe('no premature upload, no persistence, no external dependency', () => {
  const captureFiles = sourceFiles(['src/capture', 'src/components/capture'])

  test('the capture code never uploads: no request API, no workflow or document service, no registerDocument', () => {
    for (const file of captureFiles) {
      const code = withoutComments(read(file))
      assert.doesNotMatch(code, /\bfetch\(|XMLHttpRequest|sendBeacon|WebSocket|EventSource/, file)
      assert.doesNotMatch(code, /registerDocument|documentWorkflowService|apiClient|services\//, file)
    }
  })

  test('captured images are never written to persistent browser storage and never logged', () => {
    for (const file of captureFiles) {
      const code = withoutComments(read(file))
      assert.doesNotMatch(code, /localStorage|sessionStorage|indexedDB|caches\.|navigator\.storage|document\.cookie/, file)
      assert.doesNotMatch(code, /console\.(log|info|debug|warn|error)/, file)
    }
  })

  test('every object URL the dialog creates is registered and revoked (on deletion, replacement and close)', () => {
    const dialog = read('src/components/capture/CameraCaptureDialog.jsx')
    assert.equal((dialog.match(/URL\.createObjectURL/g) ?? []).length, 1, 'one place creates URLs (makeUrl)')
    assert.match(dialog, /for \(const url of registry\) URL\.revokeObjectURL\(url\)/)
    assert.match(dialog, /dropUrl\(page\.url\)[\s\S]*dropUrl\(page\.thumbUrl\)/, 'a deleted page releases its images')
    assert.match(dialog, /dropUrl\(previous\?\.url\)[\s\S]*dropUrl\(previous\?\.thumbUrl\)/, 'a retaken page releases the old images')
  })

  // Decision 53 (intentional change): the generated PDF is handed to the capture STATION, not to the upload page. It uses the
  // same processing request (whole file + selected pages) and is sent ONLY from the station's explicit submit.
  test('the capture station hands the PDF to the SAME processing request and submits only from the explicit "Submit for processing"', () => {
    const page = read('src/pages/UploadDocumentPage.jsx')
    assert.doesNotMatch(page, /CameraCaptureDialog|handleCaptureComplete/, 'no camera on the desktop upload page')
    assert.equal((page.match(/workflow\.registerDocument\(/g) ?? []).length, 1, 'the desktop upload call is unchanged')
    const workspace = read('src/station/StationWorkspace.jsx')
    const captured = workspace.slice(workspace.indexOf('onComplete='), workspace.indexOf('</Suspense>'))
    assert.match(captured, /onCaptured\(file, pageCount, assessment \?\? null\)/, 'the PDF (with the advisory summary of its page checks, Batch 1) only becomes the station document')
    assert.doesNotMatch(captured, /submitDocument|onSubmit|createProcessingRequest/)
    assert.match(workspace, /createProcessingRequest\(\{ file: document\.file, documentKind: 'pdf', totalPages, mode, pages: selectedPages \}\)/)
    const app = read('src/station/StationApp.jsx')
    assert.equal((app.match(/service\.submitDocument\(/g) ?? []).length, 1, 'one submission call')
    const submit = app.slice(app.indexOf('async function handleSubmit'))
    assert.match(submit.slice(0, submit.indexOf('const insecure')), /service\.submitDocument\(\{ request, submissionId: document\.submissionId, captureAssessment: document\.assessment \?\? null \}\)/)
  })

  test('pdf-lib is a pinned, locally installed dependency loaded on demand (no CDN), and its licence is MIT', async () => {
    const manifest = JSON.parse(read('package.json'))
    assert.match(manifest.dependencies['pdf-lib'], /^\d+\.\d+\.\d+$/, 'an exact version')
    const resolved = require.resolve('pdf-lib')
    assert.ok(resolved.includes('node_modules'), resolved)
    assert.equal(JSON.parse(read('node_modules/pdf-lib/package.json')).license, 'MIT')
    assert.match(read('src/capture/pdf.js'), /await import\('pdf-lib'\)/)
    assert.equal(typeof (await import('pdf-lib')).PDFDocument.create, 'function')
  })

  test('no OpenCV, no remote model, no external URL in the capture code', () => {
    for (const file of captureFiles) {
      const code = withoutComments(read(file))
      assert.doesNotMatch(code, /opencv|tensorflow|onnx|https?:\/\//i, file)
    }
  })

  test('the built bundle (when dist/ exists) contains the capture dialog and the PDF library as local chunks', () => {
    const assets = 'dist/assets'
    if (!existsSync(assets)) return
    const names = readdirSync(assets)
    assert.ok(names.some((name) => /^CameraCaptureDialog-.*\.js$/.test(name)), 'the dialog is its own lazily loaded chunk')
    assert.ok(names.some((name) => name.endsWith('.js') && read(join(assets, name)).includes('PDFDocument')), 'pdf-lib is bundled')
  })
})
