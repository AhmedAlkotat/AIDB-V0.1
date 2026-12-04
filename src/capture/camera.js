// Camera access for the document-capture feature (Decision 52), on the browser's own MediaDevices API.
// Nothing here is React: `createCameraController` owns the stream, the device list and the torch, and the
// React hook is a thin wrapper. `mediaDevices` and `env` are injected so tests drive it with fake devices.
//
// Privacy rules enforced here:
//  - the stream is created only after the user opens the capture screen and is stopped (every track) when the
//    screen leaves the camera view, closes, unmounts, or the controller is destroyed;
//  - a stream that arrives after it was cancelled (the user left while the permission prompt was open) is
//    stopped immediately and never shown;
//  - no frame or label is logged.

export const CAMERA_ERROR = Object.freeze({
  insecure: 'insecure', // not a secure context: the browser hides getUserMedia on plain HTTP (except localhost)
  unsupported: 'unsupported', // the browser has no getUserMedia
  permissionDenied: 'permissionDenied',
  noCamera: 'noCamera',
  inUse: 'inUse', // another application or tab holds the camera
  initFailed: 'initFailed',
  disconnected: 'disconnected', // the camera was unplugged / revoked while in use
})

export const CAMERA_STATUS = Object.freeze({ idle: 'idle', starting: 'starting', ready: 'ready', error: 'error' })

// A good, but not extreme, request: Full-HD-class ideal size lets phones and laptops pick their best mode
// without refusing cameras that cannot do more. Frames are captured at the stream's real size.
const IDEAL_RESOLUTION = Object.freeze({ width: { ideal: 2560 }, height: { ideal: 1440 } })

// Can this page use the camera at all? `env` defaults to the real browser globals.
export function getCameraSupport(env = globalThis) {
  if (env.isSecureContext === false) return { ok: false, code: CAMERA_ERROR.insecure }
  if (typeof env.navigator?.mediaDevices?.getUserMedia !== 'function') return { ok: false, code: CAMERA_ERROR.unsupported }
  return { ok: true }
}

// Maps a DOMException from getUserMedia to one of CAMERA_ERROR (the screen translates the code).
export function mapCameraError(error) {
  switch (error?.name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return CAMERA_ERROR.permissionDenied
    case 'SecurityError':
      return CAMERA_ERROR.insecure
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return CAMERA_ERROR.noCamera
    case 'NotReadableError':
    case 'TrackStartError':
    case 'AbortError':
      return CAMERA_ERROR.inUse
    default:
      return CAMERA_ERROR.initFailed
  }
}

export function stopStream(stream) {
  for (const track of stream?.getTracks?.() ?? []) {
    try {
      track.stop()
    } catch {
      // a track that is already gone cannot be stopped again
    }
  }
}

// The constraints for one attempt. With a chosen device it is exact; otherwise the rear camera is preferred
// ("environment") without being required, so a laptop's only camera still opens.
export function buildConstraints({ deviceId, relaxed = false } = {}) {
  if (relaxed) return { video: deviceId ? { deviceId: { exact: deviceId } } : true, audio: false }
  const video = deviceId ? { deviceId: { exact: deviceId }, ...IDEAL_RESOLUTION } : { facingMode: { ideal: 'environment' }, ...IDEAL_RESOLUTION }
  return { video, audio: false }
}

export const supportsTorch = (track) => Boolean(track?.getCapabilities?.().torch)

export function createCameraController({ mediaDevices = globalThis.navigator?.mediaDevices, env = globalThis, onChange } = {}) {
  let state = { status: CAMERA_STATUS.idle, error: null, devices: [], deviceId: null, stream: null, torchSupported: false, torchOn: false }
  let attempt = 0 // every start/stop bumps it: a late answer for an older attempt is discarded
  let destroyed = false
  let detachEnded = () => {}

  const set = (patch) => {
    if (destroyed) return
    state = { ...state, ...patch }
    onChange?.(state)
  }

  async function refreshDevices() {
    try {
      const all = (await mediaDevices.enumerateDevices?.()) ?? []
      const devices = all.filter((device) => device.kind === 'videoinput').map((device, index) => ({ deviceId: device.deviceId, label: device.label || '', index }))
      set({ devices })
    } catch {
      // the list is a convenience; the camera itself keeps working
    }
  }

  function releaseStream() {
    detachEnded()
    detachEnded = () => {}
    stopStream(state.stream)
  }

  async function open(deviceId) {
    const mine = ++attempt
    releaseStream()
    set({ status: CAMERA_STATUS.starting, error: null, stream: null, torchSupported: false, torchOn: false })

    const support = getCameraSupport(env)
    if (!support.ok) {
      set({ status: CAMERA_STATUS.error, error: support.code })
      return false
    }

    const unsatisfiable = (error) => error?.name === 'OverconstrainedError' || error?.name === 'ConstraintNotSatisfiedError'
    let stream
    try {
      try {
        stream = await mediaDevices.getUserMedia(buildConstraints({ deviceId }))
      } catch (error) {
        // A camera that cannot satisfy the ideal size / facing: retry once with the bare request.
        if (!unsatisfiable(error)) throw error
        try {
          stream = await mediaDevices.getUserMedia(buildConstraints({ deviceId, relaxed: true }))
        } catch (relaxedError) {
          // The remembered camera is gone (unplugged): open the default camera instead of failing on every retry.
          if (!deviceId || (!unsatisfiable(relaxedError) && relaxedError?.name !== 'NotFoundError')) throw relaxedError
          stream = await mediaDevices.getUserMedia(buildConstraints())
        }
      }
    } catch (error) {
      if (mine === attempt) set({ status: CAMERA_STATUS.error, error: mapCameraError(error) })
      return false
    }

    if (mine !== attempt || destroyed) {
      stopStream(stream) // cancelled while the browser was asking for permission
      return false
    }

    const [track] = stream.getVideoTracks?.() ?? []
    const onEnded = () => {
      if (mine !== attempt) return
      releaseStream()
      set({ status: CAMERA_STATUS.error, error: CAMERA_ERROR.disconnected, stream: null, torchSupported: false, torchOn: false })
    }
    track?.addEventListener?.('ended', onEnded)
    detachEnded = () => track?.removeEventListener?.('ended', onEnded)

    const activeDeviceId = track?.getSettings?.().deviceId ?? deviceId ?? null
    set({ status: CAMERA_STATUS.ready, stream, deviceId: activeDeviceId, torchSupported: supportsTorch(track), torchOn: false })
    // Device labels are only filled in after permission was granted, so the list is read now.
    await refreshDevices()
    return true
  }

  const onDeviceChange = () => {
    if (!destroyed) refreshDevices()
  }
  mediaDevices?.addEventListener?.('devicechange', onDeviceChange)

  return {
    getState: () => state,
    start: (deviceId = null) => open(deviceId),
    // Switching keeps the app state (the captured pages live elsewhere) and only replaces the stream.
    switchTo: (deviceId) => open(deviceId),
    async toggleTorch() {
      const [track] = state.stream?.getVideoTracks?.() ?? []
      if (!state.torchSupported || !track) return false
      const next = !state.torchOn
      try {
        await track.applyConstraints({ advanced: [{ torch: next }] })
        set({ torchOn: next })
        return next
      } catch {
        set({ torchSupported: false, torchOn: false })
        return false
      }
    },
    stop() {
      attempt += 1
      releaseStream()
      set({ status: CAMERA_STATUS.idle, error: null, stream: null, torchSupported: false, torchOn: false })
    },
    destroy() {
      attempt += 1
      releaseStream()
      mediaDevices?.removeEventListener?.('devicechange', onDeviceChange)
      destroyed = true
      state = { ...state, status: CAMERA_STATUS.idle, stream: null }
    },
  }
}
