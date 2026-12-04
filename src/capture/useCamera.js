import { useCallback, useEffect, useRef, useState } from 'react'
import { CAMERA_STATUS, createCameraController } from './camera.js'

const INITIAL = Object.freeze({ status: CAMERA_STATUS.idle, error: null, devices: [], deviceId: null, stream: null, torchSupported: false, torchOn: false })

// React wrapper around the camera controller. The controller is created on mount and DESTROYED on unmount, which
// stops every track of the stream: leaving the screen, closing the dialog or navigating away always releases the
// camera. `mediaDevices` / `env` are only passed by tests.
export function useCamera({ mediaDevices, env } = {}) {
  const controllerRef = useRef(null)
  const [state, setState] = useState(INITIAL)

  useEffect(() => {
    const controller = createCameraController({ mediaDevices: mediaDevices ?? globalThis.navigator?.mediaDevices, env: env ?? globalThis, onChange: setState })
    controllerRef.current = controller
    return () => {
      controller.destroy()
      controllerRef.current = null
    }
  }, [mediaDevices, env])

  const start = useCallback((deviceId) => controllerRef.current?.start(deviceId ?? null), [])
  const switchTo = useCallback((deviceId) => controllerRef.current?.switchTo(deviceId), [])
  const stop = useCallback(() => controllerRef.current?.stop(), [])
  const toggleTorch = useCallback(() => controllerRef.current?.toggleTorch(), [])

  return { ...state, start, switchTo, stop, toggleTorch }
}
