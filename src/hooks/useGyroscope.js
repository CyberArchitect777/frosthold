import { useState, useEffect, useRef } from 'react'

const clamp = v => Math.max(-1, Math.min(1, v))
// Difference between two angles in degrees, wrapped to -180..180 (beta runs -180..180)
const diff = (a, b) => ((a - b + 540) % 360) - 180

// How far the screen is turned from the phone's upright position: 0, 90, 180 or 270
function screenAngle() {
  const a = screen.orientation?.angle ?? window.orientation ?? 0
  return ((a % 360) + 360) % 360
}

// The sensor reports tilt in the phone's upright (portrait) frame. Turn it into the screen's frame,
// so "left/right" is always tilting the screen's left or right side down (I52): held sideways like
// a steering wheel that is beta, and its sign depends on which landscape side is up.
function toScreen(gamma, beta, angle) {
  switch (angle) {
    case 90:  return { lr:  beta,  fb: -gamma }
    case 180: return { lr: -gamma, fb: -beta }
    case 270: return { lr: -beta,  fb:  gamma }
    default:  return { lr:  gamma, fb:  beta }
  }
}

/**
 * Tilt steering from the phone's motion sensor.
 * onTilt(gamma, beta) gets each reading, normalised to -1..1 (gamma: left/right, negative = left;
 * beta: forward/back), in the screen's frame: readings are turned to match the screen's rotation,
 * and the level position is taken again whenever the screen turns (I52, 2026-12-10). Readings go straight to the callback and never into React state, so tilting
 * doesn't re-render App 60 times a second (P12).
 * Returns { active, needsPermission, requestPermission, recalibrate }:
 *  - active: a real reading has arrived (desktops report none, so they show no tilt controls)
 *  - needsPermission: a touch device with the permission call and no reading yet, i.e. iOS 13+,
 *    where permission can only be asked from a tap (I48); call requestPermission() from the tap.
 *    Listening starts at once everywhere, so Android (no permission needed) just works. Desktop
 *    Chrome also has the permission call now, but no touch, so it gets no tilt controls.
 */
export function useGyroscope(onTilt) {
  const [status, setStatus] = useState({ active: false, needsPermission: false })
  const baseRef = useRef(null)
  const onTiltRef = useRef(onTilt)
  onTiltRef.current = onTilt
  const handlerRef = useRef(null)
  const activeRef = useRef(false)

  function listen() {
    if (handlerRef.current) return
    handlerRef.current = e => {
      if (e.gamma === null) return
      const angle = screenAngle()
      const t = toScreen(e.gamma, e.beta ?? 0, angle)
      // The first reading is the "level" position; turning the screen round starts again
      if (baseRef.current === null || baseRef.current.angle !== angle) baseRef.current = { ...t, angle }
      onTiltRef.current?.(
        clamp(diff(t.lr, baseRef.current.lr) / 45),
        clamp(diff(t.fb, baseRef.current.fb) / 45),
      )
      if (!activeRef.current) {
        activeRef.current = true
        setStatus({ active: true, needsPermission: false })
      }
    }
    window.addEventListener('deviceorientation', handlerRef.current)
  }

  useEffect(() => {
    if (typeof DeviceOrientationEvent === 'undefined') return
    listen()
    const touch = navigator.maxTouchPoints > 0 // iPhones and iPads report 5; desktop Chrome 0
    if (touch && typeof DeviceOrientationEvent.requestPermission === 'function' && !activeRef.current) {
      setStatus({ active: false, needsPermission: true })
    }
    return () => {
      if (handlerRef.current) window.removeEventListener('deviceorientation', handlerRef.current)
      handlerRef.current = null
    }
  }, [])

  // Must run inside a tap handler: iOS refuses (or never shows the prompt) otherwise
  async function requestPermission() {
    try {
      if (await DeviceOrientationEvent.requestPermission() !== 'granted') return false
    } catch {
      return false
    }
    setStatus(s => ({ ...s, needsPermission: false }))
    listen()
    return true
  }

  function recalibrate() {
    baseRef.current = null
  }

  return { ...status, requestPermission, recalibrate }
}
