import { useState, useEffect, useRef } from 'react'

const clamp = v => Math.max(-1, Math.min(1, v))

/**
 * Tilt steering from the phone's motion sensor.
 * onTilt(gamma, beta) gets each reading, normalised to -1..1 (gamma: left/right, negative = left;
 * beta: forward/back). Readings go straight to the callback and never into React state, so tilting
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
      // The first reading is the "level" position
      if (baseRef.current === null) baseRef.current = { gamma: e.gamma, beta: e.beta }
      onTiltRef.current?.(
        clamp((e.gamma - baseRef.current.gamma) / 45),
        clamp((e.beta - baseRef.current.beta) / 45),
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
