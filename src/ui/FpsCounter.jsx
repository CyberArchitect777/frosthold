import React, { useEffect, useRef, useState } from 'react'
import { safeTop, safeLeft } from './safeArea.js'

// Frames per second in the 3D view, switched on in Options: now, and the average and lowest since
// entering the 3D view. The first two seconds are left out, while the ground around you is being built.
const SKIP = 2

export function FpsCounter({ engineRef, sniping }) {
  const seen = useRef({ engine: null, seconds: 0, count: 0, total: 0, low: Infinity })
  const [shown, setShown] = useState(null)

  useEffect(() => {
    const id = setInterval(() => {
      const e = engineRef.current, r = seen.current
      if (!e) return
      // Start from this engine's next reading, not one left from an earlier visit
      if (r.engine !== e) { r.engine = e; r.seconds = e.fpsSeconds; return }
      if (e.fpsSeconds === r.seconds) return
      r.seconds = e.fpsSeconds
      r.count++
      const n = r.count - SKIP
      if (n > 0) { r.total += e.fps; r.low = Math.min(r.low, e.fps) }
      setShown({ now: e.fps, avg: n > 0 ? Math.round(r.total / n) : '–', low: n > 0 ? r.low : '–' })
    }, 250)
    return () => clearInterval(id)
  }, [engineRef])

  return (
    <div style={{
      // Beside the minimap, clear of the touch buttons; the sniper view has its own buttons up there
      position: 'fixed', top: safeTop(sniping ? 82 : 12), left: safeLeft(sniping ? 12 : 134), zIndex: 150,
      background: 'rgba(10,22,40,0.8)', border: '1px solid rgba(168,216,234,0.4)', borderRadius: 4,
      padding: '4px 8px', color: '#a8d8ea', fontSize: 10, lineHeight: 1.5, letterSpacing: 1,
      fontFamily: 'Courier New, monospace', pointerEvents: 'none', whiteSpace: 'nowrap',
    }}>
      <div style={{ color: '#fff', fontWeight: 'bold' }}>FPS {shown?.now ?? '–'}</div>
      <div>AVG {shown?.avg ?? '–'} · LOW {shown?.low ?? '–'}</div>
    </div>
  )
}
