import React, { useRef, useEffect, useCallback, useState } from 'react'
import { useGameStore, charPosition, siegeNeed, vehicleHolder, supplyKey, stationKey } from '../store/gameStore.js'
import { sampleHeight } from '../game/terrain.js'
const ISLAND_HALF = 2500


// Module-level island cache — survives component unmount/remount so the
// expensive sampleHeight loop only runs once per world seed, not on every map open.
let _islandCache = null
let _islandCacheSeed = null
let _islandCacheTerrain = null
let _islandCacheW = 0
let _islandCacheH = 0

// The island is square: draw it as the largest square that fits the canvas, centred, so it keeps its
// true shape on any screen (it used to be stretched to fill the canvas: tall on an upright phone,
// wide in landscape). Returns the square's side and its top-left corner.
function mapSquare(w, h) {
  const size = Math.min(w, h)
  return { size, ox: (w - size) / 2, oy: (h - size) / 2 }
}

// What's used up or gone at a settlement's building, or null if it's all still there
function buildingGone(s, settlement, type) {
  if (s.sabotagedBuildings.includes(`${settlement.id}:${type}`)) return 'destroyed'
  if (type === 'store' || type === 'magazine') {
    const names = s.allies.filter(a => s.recruitedAllies.includes(a.id) &&
      s.usedSupplies.includes(supplyKey(a.id, settlement.id, type))).map(a => a.name)
    return names.length > 0 ? `used by ${names.join(', ')} until the next sync` : null
  }
  const vehicle = type === 'garage' ? 'snowcat' : type === 'paramotor_hanger' ? 'paramotor' : null
  if (vehicle && s.lostVehicles.includes(stationKey(settlement.id, vehicle))) return `empty, ${vehicle} lost`
  const holder = vehicle && vehicleHolder(s, vehicle)
  return holder ? `${vehicle} taken by ${holder.name}` : null
}

const TAP_PX     = 28  // a tap selects the nearest marker within this distance
const OVERLAP_PX = 8   // markers closer together than this overlap: tapping again goes to the next one
const DRAG_PX    = 6   // the pointer has to move this far before the map pans

export function StrategyMap({ onBack }) {
  const canvasRef = useRef(null)
  const player = useGameStore(s => s.player)
  const allies = useGameStore(s => s.allies)
  const settlements = useGameStore(s => s.settlements)
  const enemyMorale = useGameStore(s => s.enemyMorale)
  const collapseDay       = useGameStore(s => s.collapseDay)
  const capturedHeatMines = useGameStore(s => s.capturedHeatMines)
  const totalHeatMines    = useGameStore(s => s.totalHeatMines)
  const currentDay        = useGameStore(s => s.currentDay)
  const invasionPoint = useGameStore(s => s.invasionPoint)
  const abandonedVehicles = useGameStore(s => s.abandonedVehicles)
  const enemyVehicles = useGameStore(s => s.enemyVehicles)
  const capturedSettlements = useGameStore(s => s.capturedSettlements)
  const contestedSettlements = useGameStore(s => s.contestedSettlements)
  const worldSeed    = useGameStore(s => s.worldSeed)
  const terrainType  = useGameStore(s => s.terrainType)
  const activeAllyId = useGameStore(s => s.activeAllyId)
  const recruitedAllies = useGameStore(s => s.recruitedAllies)
  const selectAlly = useGameStore(s => s.selectAlly)
  const selectedAlly = useGameStore(s => s.selectedAlly)
  const setUiMode = useGameStore(s => s.setUiMode)

  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [selectedSelf, setSelectedSelf] = useState(false)
  const [selectedSettlement, setSelectedSettlement] = useState(null)
  const sabotagedBuildings = useGameStore(s => s.sabotagedBuildings)
  const usedSupplies = useGameStore(s => s.usedSupplies)
  const lostVehicles = useGameStore(s => s.lostVehicles)
  const lastTapRef = useRef(null)   // the marker nearest the last tap
  const draggedRef = useRef(false)  // the press moved the map, so its click isn't a tap
  const dragRef = useRef(null)
  const pinchRef = useRef(null)
  // island cache lives at module level — see _islandCache above
  const zoomRef = useRef(zoom)
  const panRef = useRef(pan)
  zoomRef.current = zoom
  panRef.current = pan

  // Transform: world → canvas. Zoom is centred on canvas centre.
  const worldToCanvas = useCallback((wx, wz, canvas) => {
    const w = canvas.width
    const h = canvas.height
    const { size, ox, oy } = mapSquare(w, h)
    const cx0 = ox + ((wx + ISLAND_HALF) / (ISLAND_HALF * 2)) * size
    const cy0 = oy + ((wz + ISLAND_HALF) / (ISLAND_HALF * 2)) * size
    const cx = (cx0 - w / 2) * zoomRef.current + w / 2 + panRef.current.x
    const cy = (cy0 - h / 2) * zoomRef.current + h / 2 + panRef.current.y
    return { cx, cy }
  }, [])

  // Wheel zoom must be registered as native listener (passive:false) to call preventDefault
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const onWheel = e => {
      e.preventDefault()
      const factor = e.deltaY < 0 ? 1.2 : 1 / 1.2
      setZoom(z => Math.max(1, Math.min(8, z * factor)))
    }
    canvas.addEventListener('wheel', onWheel, { passive: false })
    return () => canvas.removeEventListener('wheel', onWheel)
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')

    function draw() {
      const w = canvas.width
      const h = canvas.height
      ctx.clearRect(0, 0, w, h)

      // Island background — build once per seed/size; reuse on every subsequent draw and remount.
      if (!_islandCache || _islandCacheSeed !== worldSeed || _islandCacheTerrain !== terrainType || _islandCacheW !== w || _islandCacheH !== h) {
        const island = document.createElement('canvas')
        island.width = w
        island.height = h
        const ic = island.getContext('2d')
        ic.fillStyle = '#081420'      // ocean
        ic.fillRect(0, 0, w, h)
        const STEP = 5               // px per sample — ~5 world-km resolution
        const { size, ox, oy } = mapSquare(w, h)
        for (let py = 0; py < size; py += STEP) {
          for (let px = 0; px < size; px += STEP) {
            const wx = (px / size) * (ISLAND_HALF * 2) - ISLAND_HALF
            const wz = (py / size) * (ISLAND_HALF * 2) - ISLAND_HALF
            const height = sampleHeight(wx, wz)
            // Paler with height (only the mountains are high enough)
            if (height > 0) ic.fillStyle = height > 80 ? '#7d8c90' : height > 45 ? '#56676a' : height > 18 ? '#34483e' : '#1a2e1a'
            if (height > 0) ic.fillRect(ox + px, oy + py, STEP + 1, STEP + 1)
          }
        }
        _islandCache = island
        _islandCacheSeed = worldSeed
        _islandCacheTerrain = terrainType
        _islandCacheW = w
        _islandCacheH = h
      }

      // Draw island with zoom/pan applied (scales the cached bitmap)
      ctx.save()
      ctx.setTransform(zoom, 0, 0, zoom, pan.x + w / 2 * (1 - zoom), pan.y + h / 2 * (1 - zoom))
      ctx.drawImage(_islandCache, 0, 0)
      ctx.restore()

      // Grid lines (in screen space, faint)
      ctx.strokeStyle = 'rgba(168,216,234,0.05)'
      ctx.lineWidth = 1
      for (let i = 0; i <= 10; i++) {
        ctx.beginPath(); ctx.moveTo(w * i / 10, 0); ctx.lineTo(w * i / 10, h); ctx.stroke()
        ctx.beginPath(); ctx.moveTo(0, h * i / 10); ctx.lineTo(w, h * i / 10); ctx.stroke()
      }

      // Draw settlements (circles; colour shows ally status)
      for (const s of settlements) {
        const { cx, cy } = worldToCanvas(s.x, s.z, canvas)
        const hasHeatMine = s.buildings.includes('heat_mine')
        const r = (hasHeatMine ? 4 : 2) + (s.buildings.length - 1) * 0.5

        // Determine colour: invasion state overrides ally status
        const isCaptured = capturedSettlements.includes(s.id)
        const isContested = contestedSettlements.some(cs => cs.id === s.id)
        const residentAlly = s.allyId ? allies.find(a => a.id === s.allyId) : null
        let fill
        if (isCaptured) {
          fill = 'rgba(231,76,60,0.9)'
        } else if (isContested) {
          fill = 'rgba(230,126,34,0.9)'
        } else if (hasHeatMine) {
          fill = 'rgba(255,160,60,0.7)'
        } else if (residentAlly) {
          if (residentAlly.status === 'recruited') fill = 'rgba(52,152,219,0.85)'
          else if (residentAlly.status === 'captured') fill = 'rgba(230,126,34,0.85)'
          else fill = 'rgba(39,174,96,0.85)'
        } else {
          fill = 'rgba(200,200,200,0.45)'
        }

        ctx.beginPath()
        ctx.arc(cx, cy, r, 0, Math.PI * 2)
        ctx.fillStyle = fill
        ctx.fill()

        // Siege progress, e.g. "1/2"
        const siege = contestedSettlements.find(cs => cs.id === s.id)
        if (siege) {
          ctx.fillStyle = '#e67e22'
          ctx.font = 'bold 9px Courier New'
          ctx.textAlign = 'left'
          ctx.textBaseline = 'middle'
          ctx.fillText(`${siege.progress ?? 0}/${siegeNeed(s)}`, cx + r + 3, cy)
        }
      }

      // Invasion point — red triangle with label
      if (invasionPoint) {
        const { cx: ix, cy: iy } = worldToCanvas(invasionPoint.x, invasionPoint.z, canvas)
        const s = 7
        ctx.beginPath()
        ctx.moveTo(ix, iy + s)
        ctx.lineTo(ix - s, iy - s)
        ctx.lineTo(ix + s, iy - s)
        ctx.closePath()
        ctx.fillStyle = '#e74c3c'
        ctx.fill()
        ctx.fillStyle = '#e74c3c'
        ctx.font = 'bold 9px Courier New'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'bottom'
        ctx.fillText('INVASION', ix, iy - s - 2)
      }

      // Abandoned vehicles
      for (const v of (abandonedVehicles ?? [])) {
        const { cx: vx, cy: vy } = worldToCanvas(v.x, v.z, canvas)
        ctx.beginPath()
        ctx.arc(vx, vy, 5, 0, Math.PI * 2)
        ctx.fillStyle = '#ff8fab'
        ctx.fill()
        ctx.strokeStyle = '#fff'
        ctx.lineWidth = 1.5
        ctx.stroke()
        ctx.fillStyle = '#fff'
        ctx.font = 'bold 7px Courier New'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(v.type === 'snowcat' ? 'SC' : 'PM', vx, vy)
      }

      // Enemy vehicles — red diamond icons
      for (const v of (enemyVehicles ?? [])) {
        const { cx: ex, cy: ey } = worldToCanvas(v.x, v.z, canvas)
        const s2 = 6
        ctx.beginPath()
        ctx.moveTo(ex, ey - s2)
        ctx.lineTo(ex + s2, ey)
        ctx.lineTo(ex, ey + s2)
        ctx.lineTo(ex - s2, ey)
        ctx.closePath()
        ctx.fillStyle = 'rgba(231,76,60,0.85)'
        ctx.fill()
        ctx.strokeStyle = '#fff'
        ctx.lineWidth = 1
        ctx.stroke()
        ctx.fillStyle = '#fff'
        ctx.font = 'bold 6px Courier New'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText('E', ex, ey)
      }

      // All allies — coloured by status, except the active one (shown as player marker)
      const ALLY_COLOURS = {
        free:      'rgba(39,174,96,0.85)',
        recruited: 'rgba(52,152,219,0.85)',
        captured:  'rgba(230,126,34,0.85)',
      }
      // Name (and any vehicle held) beside a team member's marker
      function teamLabel(a, x, y, r, colour) {
        const tag = a.vehicle === 'snowcat' ? ' · SNOWCAT' : a.vehicle === 'paramotor' ? ' · PARAMOTOR' : ''
        ctx.font = 'bold 10px Courier New'
        ctx.textAlign = 'left'
        ctx.textBaseline = 'middle'
        ctx.lineWidth = 3
        ctx.strokeStyle = 'rgba(8,15,28,0.9)'
        ctx.strokeText(a.name + tag, x + r + 4, y)
        ctx.fillStyle = colour
        ctx.fillText(a.name + tag, x + r + 4, y)
      }
      // Officers not on the team first (small), then team members on top (large, named)
      const others = (allies ?? []).filter(a => a.status !== 'dead' && a.id !== activeAllyId)
      const team = others.filter(a => recruitedAllies.includes(a.id))  // free or captured
      for (const a of others.filter(a => !team.includes(a))) {
        const apos = charPosition(a)          // officers sit at home
        if (!apos) continue
        const { cx: ax, cy: ay } = worldToCanvas(apos.x, apos.z, canvas)
        ctx.beginPath()
        ctx.arc(ax, ay, 4, 0, Math.PI * 2)
        ctx.fillStyle = ALLY_COLOURS[a.status] ?? 'rgba(39,174,96,0.85)'
        ctx.fill()
        ctx.strokeStyle = '#fff'
        ctx.lineWidth = 1
        ctx.stroke()
      }
      for (const a of team) {
        const apos = charPosition(a)          // team members where they are
        if (!apos) continue
        const { cx: ax, cy: ay } = worldToCanvas(apos.x, apos.z, canvas)
        ctx.beginPath()
        ctx.arc(ax, ay, 7, 0, Math.PI * 2)
        ctx.fillStyle = a.status === 'captured' ? ALLY_COLOURS.captured : '#3498db'
        ctx.fill()
        ctx.strokeStyle = '#fff'
        ctx.lineWidth = 2
        ctx.stroke()
        ctx.fillStyle = '#fff'
        ctx.font = 'bold 8px Courier New'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(a.name.charAt(0).toUpperCase(), ax, ay)
        teamLabel(a.status === 'captured' ? { ...a, name: `${a.name} (captured)` } : a, ax, ay, 7,
          a.status === 'captured' ? '#f0a860' : '#a8d8ff')
      }

      // Draw player position (active character, if one is deployed)
      if (activeAllyId) {
      const { cx: plx, cy: ply } = worldToCanvas(player.position.x, player.position.z, canvas)
      ctx.beginPath()
      ctx.arc(plx, ply, 8, 0, Math.PI * 2)
      ctx.fillStyle = '#f39c12'
      ctx.fill()
      ctx.strokeStyle = '#fff'
      ctx.lineWidth = 2
      ctx.stroke()

      const rot = player.rotation?.y ?? 0
      ctx.beginPath()
      ctx.moveTo(plx, ply)
      ctx.lineTo(plx - Math.sin(rot) * 14, ply - Math.cos(rot) * 14)
      ctx.strokeStyle = '#f39c12'
      ctx.lineWidth = 2
      ctx.stroke()
      teamLabel(player, plx, ply, 8, '#f39c12')
      }

      // Ring round the selected settlement, over every other marker so it always shows
      if (selectedSettlement) {
        const { cx, cy } = worldToCanvas(selectedSettlement.x, selectedSettlement.z, canvas)
        ctx.beginPath()
        ctx.arc(cx, cy, 13, 0, Math.PI * 2)
        ctx.strokeStyle = '#ffe08a'
        ctx.lineWidth = 2.5
        ctx.stroke()
      }

      // North indicator (always in screen corner)
      ctx.fillStyle = '#e74c3c'
      ctx.font = 'bold 12px Courier New'
      ctx.textAlign = 'left'
      ctx.textBaseline = 'top'
      ctx.fillText('N', 8, 8)
      ctx.beginPath()
      ctx.moveTo(20, 25); ctx.lineTo(20, 8)
      ctx.strokeStyle = '#e74c3c'
      ctx.lineWidth = 2
      ctx.stroke()
    }

    draw()
  }, [player, allies, activeAllyId, recruitedAllies, settlements, worldSeed, terrainType, invasionPoint, abandonedVehicles, enemyVehicles, capturedSettlements, contestedSettlements, selectedAlly, selectedSettlement, worldToCanvas, zoom, pan])

  function handleTap(e) {
    if (draggedRef.current) { draggedRef.current = false; return }
    const canvas = canvasRef.current
    if (!canvas) return

    const rect = canvas.getBoundingClientRect()
    const tapX = (e.clientX ?? e.touches?.[0]?.clientX) - rect.left
    const tapY = (e.clientY ?? e.touches?.[0]?.clientY) - rect.top

    const w = canvas.width, h = canvas.height

    // Reverse the zoom/pan transform to get base canvas coords
    const cx0 = (tapX - pan.x - w / 2) / zoom + w / 2
    const cy0 = (tapY - pan.y - h / 2) / zoom + h / 2

    // Convert base canvas coords to world coords
    const { size, ox, oy } = mapSquare(w, h)
    const wx = ((cx0 - ox) / size) * (ISLAND_HALF * 2) - ISLAND_HALF
    const wz = ((cy0 - oy) / size) * (ISLAND_HALF * 2) - ISLAND_HALF

    const px = ISLAND_HALF * 2 / size / zoom // one screen pixel in world units

    // Every marker within reach of the tap, nearest first. The character's own marker counts as a
    // little further away, so a settlement they're standing at is picked before them.
    const markers = settlements.map(s => ({ key: s.id, type: 'settlement', item: s, x: s.x, z: s.z, extra: 0 }))
    if (activeAllyId) markers.push({ key: 'self', type: 'self', x: player.position.x, z: player.position.z, extra: OVERLAP_PX })
    const dist = m => Math.hypot(m.x - wx, m.z - wz) / px
    const candidates = markers.filter(m => dist(m) < TAP_PX).sort((a, b) => dist(a) + a.extra - dist(b) - b.extra)

    if (candidates.length === 0) {
      // Deselect
      lastTapRef.current = null
      setSelectedSelf(false)
      selectAlly(null)
      setSelectedSettlement(null)
      return
    }

    // The nearest marker is selected. Tapping it again goes round the markers it overlaps, if any
    // (this used to go round everything near the last tap, so tapping a neighbour picked the wrong one)
    const first = candidates[0]
    const apart = m => Math.hypot(m.x - first.x, m.z - first.z) / px
    const stack = markers.filter(m => apart(m) < OVERLAP_PX).sort((a, b) => apart(a) + a.extra - apart(b) - b.extra)
    const current = stack.findIndex(m => m.key === (selectedSelf ? 'self' : selectedSettlement?.id))
    const chosen = lastTapRef.current === first.key && current >= 0 ? stack[(current + 1) % stack.length] : first
    lastTapRef.current = first.key
    setSelectedSelf(false)
    selectAlly(null)
    setSelectedSettlement(null)

    if (chosen.type === 'self') {
      setSelectedSelf(true)
    } else if (chosen.type === 'settlement') {
      setSelectedSettlement(chosen.item)
    }
  }

  function handleMouseDown(e) {
    draggedRef.current = false
    dragRef.current = { startX: e.clientX, startY: e.clientY, startPan: { ...panRef.current } }
  }

  function handleMouseMove(e) {
    if (!dragRef.current) return
    if (!draggedRef.current &&
        Math.hypot(e.clientX - dragRef.current.startX, e.clientY - dragRef.current.startY) < DRAG_PX) return
    draggedRef.current = true
    setPan({
      x: dragRef.current.startPan.x + e.clientX - dragRef.current.startX,
      y: dragRef.current.startPan.y + e.clientY - dragRef.current.startY,
    })
  }

  function handleMouseUp() { dragRef.current = null }

  function handleTouchStartMap(e) {
    if (e.touches.length === 2) {
      const d = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY,
      )
      pinchRef.current = { dist: d, zoom: zoomRef.current }
    } else if (e.touches.length === 1) {
      dragRef.current = {
        startX: e.touches[0].clientX,
        startY: e.touches[0].clientY,
        startPan: { ...panRef.current },
      }
    }
  }

  function handleTouchMoveMap(e) {
    e.preventDefault()
    if (e.touches.length === 2 && pinchRef.current) {
      const canvas = canvasRef.current
      if (!canvas) return
      const rect = canvas.getBoundingClientRect()
      const d = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY,
      )
      const oldZoom = zoomRef.current
      const newZoom = Math.max(1, Math.min(8, pinchRef.current.zoom * (d / pinchRef.current.dist)))

      // Pinch midpoint in canvas-local coords
      const mx = (e.touches[0].clientX + e.touches[1].clientX) / 2 - rect.left
      const my = (e.touches[0].clientY + e.touches[1].clientY) / 2 - rect.top
      const w = canvas.width, h = canvas.height

      // Keep the pinch midpoint fixed: adjust pan so same world point stays under fingers
      const oldPan = panRef.current
      const txOld = oldPan.x + w / 2 * (1 - oldZoom)
      const tyOld = oldPan.y + h / 2 * (1 - oldZoom)
      const txNew = mx - (mx - txOld) * (newZoom / oldZoom)
      const tyNew = my - (my - tyOld) * (newZoom / oldZoom)
      const newPan = {
        x: txNew - w / 2 * (1 - newZoom),
        y: tyNew - h / 2 * (1 - newZoom),
      }

      setZoom(newZoom)
      setPan(newPan)
    } else if (e.touches.length === 1 && dragRef.current) {
      setPan({
        x: dragRef.current.startPan.x + e.touches[0].clientX - dragRef.current.startX,
        y: dragRef.current.startPan.y + e.touches[0].clientY - dragRef.current.startY,
      })
    }
  }

  function handleTouchEndMap() {
    pinchRef.current = null
    dragRef.current = null
  }

  function resetView() { setZoom(1); setPan({ x: 0, y: 0 }) }

  return (
    <div style={{
      position: 'fixed', inset: 0,
      background: '#0a1628',
      display: 'flex', flexDirection: 'column',
      fontFamily: 'Courier New, monospace',
      zIndex: 50,
    }}>
      {/* Top bar */}
      <div style={{
        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        padding: '8px 16px',
        borderBottom: '1px solid rgba(168,216,234,0.3)',
        color: '#a8d8ea', fontSize: 12,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
          <span><span style={{ color: '#aaa' }}>DAY </span>{currentDay}</span>
          <span>
            <span style={{ color: '#aaa' }}>COLLAPSE </span>
            <span style={{ color: currentDay >= collapseDay - 5 ? '#e74c3c' : '#f39c12' }}>DAY {collapseDay}</span>
          </span>
          <span>
            <span style={{ color: '#aaa' }}>ENEMY MORALE </span>
            <span style={{ color: enemyMorale <= 30 ? '#27ae60' : enemyMorale <= 60 ? '#f39c12' : '#e74c3c' }}>
              {enemyMorale}%
            </span>
          </span>
          {totalHeatMines > 0 && (
            <span>
              <span style={{ color: '#aaa' }}>MINES </span>
              <span style={{ color: capturedHeatMines > 0 ? '#e74c3c' : '#a8d8ea' }}>
                {totalHeatMines - capturedHeatMines}/{totalHeatMines}
              </span>
            </span>
          )}
        </div>
        <button
          onClick={onBack ?? (() => setUiMode('hub'))}
          style={{
            background: 'rgba(168,216,234,0.1)',
            border: '1px solid rgba(168,216,234,0.3)',
            color: '#a8d8ea', cursor: 'pointer',
            padding: '4px 12px', borderRadius: 4, fontSize: 11,
          }}
        >◀ BACK</button>
      </div>

      {/* Map canvas */}
      <div style={{ flex: 1, position: 'relative', overflow: 'hidden' }}>
        <canvas
          ref={canvasRef}
          width={window.innerWidth}
          height={window.innerHeight - 120}
          onClick={handleTap}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onMouseLeave={handleMouseUp}
          onTouchStart={e => { handleTouchStartMap(e); if (e.touches.length > 1) e.preventDefault() }}
          onTouchMove={handleTouchMoveMap}
          onTouchEnd={handleTouchEndMap}
          style={{ display: 'block', cursor: 'crosshair', touchAction: 'none' }}
        />

        {/* Zoom controls */}
        <div style={{
          position: 'absolute', top: 8, right: 8,
          display: 'flex', flexDirection: 'column', gap: 4,
        }}>
          {[
            { label: '+', action: () => setZoom(z => Math.min(8, z * 1.4)) },
            { label: '−', action: () => setZoom(z => Math.max(1, z / 1.4)) },
            { label: '⌂', action: resetView },
          ].map(({ label, action }) => (
            <button key={label} onClick={action} style={zoomBtnStyle}>{label}</button>
          ))}
          <div style={{ fontSize: 9, color: 'rgba(168,216,234,0.5)', textAlign: 'center', marginTop: 2 }}>
            {zoom.toFixed(1)}x
          </div>
        </div>

        {/* Legend */}
        <div style={{
          position: 'absolute', bottom: 8, left: 8,
          background: 'rgba(10,22,40,0.8)',
          border: '1px solid rgba(168,216,234,0.2)',
          borderRadius: 4, padding: '4px 8px',
          fontSize: 9, color: '#a8d8ea', pointerEvents: 'none', // taps go through to the map
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span>🟡 You</span>
            {[
              ['rgba(200,200,200,0.6)',  'Settlement'],
              ['rgba(255,160,60,0.8)',   'Heat mine'],
              ['rgba(39,174,96,0.85)',   'Officer (not recruited)'],
              ['#3498db',                'Team member'],
              ['rgba(231,76,60,0.9)',    'Captured settlement'],
              ['rgba(255,143,171,0.9)', 'Abandoned vehicle'],
            ].map(([fill, label]) => (
              <span key={label} style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
                <svg width="10" height="10"><circle cx="5" cy="5" r="4" fill={fill}/></svg>
                {label}
              </span>
            ))}
          </div>
        </div>
      </div>

      {/* Player info */}
      {selectedSelf && !selectedAlly && (
        <div style={{
          padding: '8px 16px',
          background: 'rgba(15,30,55,0.97)',
          borderTop: '1px solid rgba(168,216,234,0.3)',
          color: '#a8d8ea', fontSize: 11,
          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        }}>
          <div>
            <div style={{ fontWeight: 'bold', color: '#f39c12' }}>
              {player.name} <span style={{ color: '#aaa', fontWeight: 'normal' }}>[YOU]</span>
            </div>
            <div style={{ color: '#aaa', marginTop: 4, fontSize: 10 }}>
              Health: {Math.round(player.health ?? 100)}
            </div>
            {player.relationships?.length > 0 && (
              <div style={{ marginTop: 6, fontSize: 10 }}>
                <span style={{ color: '#aaa' }}>Known: </span>
                {player.relationships.slice(0, 6).map(rel => {
                  const person = allies.find(a => a.id === rel.allyId)
                  if (!person) return null
                  return (
                    <span key={rel.allyId} style={{ marginRight: 8, color: rel.trust > 0 ? '#27ae60' : '#e74c3c' }}>
                      {person.name} ({rel.trust > 0 ? '+' : ''}{rel.trust})
                    </span>
                  )
                })}
              </div>
            )}
          </div>
          <button onClick={() => setSelectedSelf(false)} style={{ background: 'none', border: '1px solid rgba(168,216,234,0.3)', color: '#a8d8ea', cursor: 'pointer', padding: '2px 8px', borderRadius: 4, fontSize: 11 }}>✕</button>
        </div>
      )}

      {/* Selected ally info */}
      {selectedAlly && (
        <div style={{
          padding: '8px 16px',
          background: 'rgba(15,30,55,0.97)',
          borderTop: '1px solid rgba(168,216,234,0.3)',
          color: '#a8d8ea', fontSize: 11,
          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        }}>
          <div>
            <div style={{ fontWeight: 'bold', color: '#a8d8ea' }}>{selectedAlly.name}</div>
            <div style={{ color: '#aaa', marginTop: 4, fontSize: 10 }}>
              Status: {selectedAlly.status} | Morale: {selectedAlly.morale}
            </div>
          </div>
          {selectedAlly.status === 'free' && (
            <div style={{ fontSize: 9, color: '#80ee80', textAlign: 'right', letterSpacing: 1 }}>
              VISIT POLICE STATION
            </div>
          )}
          {selectedAlly.status === 'captured' && (
            <div style={{ fontSize: 9, color: '#e05555', textAlign: 'right', letterSpacing: 1 }}>
              DESTROY STATION TO RESCUE
            </div>
          )}
        </div>
      )}

      {/* Selected settlement info */}
      {selectedSettlement && !selectedAlly && (
        <div style={{
          padding: '8px 16px',
          background: 'rgba(15,30,55,0.97)',
          borderTop: '1px solid rgba(168,216,234,0.3)',
          color: '#a8d8ea', fontSize: 11,
          display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start',
        }}>
          <div>
            <div style={{ fontWeight: 'bold', color: '#a8d8ea', marginBottom: 4 }}>
              SETTLEMENT
            </div>
            <div style={{ color: '#ccc', marginBottom: 4 }}>
              <span style={{ color: '#888' }}>Buildings: </span>
              {selectedSettlement.buildings.map((b, i) => {
                const gone = buildingGone({ allies, activeAllyId, player, recruitedAllies, sabotagedBuildings, usedSupplies, lostVehicles }, selectedSettlement, b)
                return (
                  <span key={i}>
                    {i > 0 && '  ·  '}
                    <span style={gone ? { color: '#777', textDecoration: 'line-through' } : undefined}>{b.replace(/_/g, ' ')}</span>
                    {gone && <span style={{ color: '#e0a050' }}> ({gone})</span>}
                  </span>
                )
              })}
            </div>
            {(() => {
              const siege = contestedSettlements.find(cs => cs.id === selectedSettlement.id)
              if (capturedSettlements.includes(selectedSettlement.id))
                return <div style={{ color: '#e74c3c', marginBottom: 4 }}>ENEMY-HELD</div>
              if (siege) {
                const left = siegeNeed(selectedSettlement) - (siege.progress ?? 0)
                return <div style={{ color: '#e67e22', marginBottom: 4 }}>
                  UNDER SIEGE {siege.progress ?? 0}/{siegeNeed(selectedSettlement)} · falls in {left} sync{left === 1 ? '' : 's'} unless the vehicle is destroyed
                </div>
              }
              return null
            })()}
            {(() => {
              const here = allies.filter(a => a.id !== activeAllyId && charPosition(a) && Math.hypot(charPosition(a).x - selectedSettlement.x, charPosition(a).z - selectedSettlement.z) < 55 && a.status !== 'dead')
              return here.length > 0 ? (
                <div>
                  <span style={{ color: '#888' }}>People: </span>
                  {here.map(a => (
                    <span key={a.id} style={{ marginRight: 10, color: a.status === 'recruited' ? '#3498db' : '#27ae60' }}>
                      {a.name}
                    </span>
                  ))}
                </div>
              ) : <div style={{ color: '#555' }}>No known contacts here</div>
            })()}
          </div>
          <button onClick={() => setSelectedSettlement(null)} style={{ background: 'none', border: '1px solid rgba(168,216,234,0.3)', color: '#a8d8ea', cursor: 'pointer', padding: '2px 8px', borderRadius: 4, fontSize: 11 }}>✕</button>
        </div>
      )}

    </div>
  )
}

const zoomBtnStyle = {
  width: 28, height: 28,
  background: 'rgba(10,22,40,0.85)',
  border: '1px solid rgba(168,216,234,0.3)',
  borderRadius: 4, color: '#a8d8ea',
  cursor: 'pointer', fontSize: 16, lineHeight: '1',
  display: 'flex', alignItems: 'center', justifyContent: 'center',
  fontFamily: 'Courier New, monospace',
}
