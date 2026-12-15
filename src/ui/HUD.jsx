import React, { useRef, useEffect, useState } from 'react'
import { useGameStore, charPosition } from '../store/gameStore.js'
import { TRAVEL_MODES } from '../game/travel.js'
import { safeLeft, safeRight, safeTop, safeBottom, HUD_BAR_HEIGHT } from './safeArea.js'

function fmtTime(mins) {
  const h = Math.floor(mins / 60) % 24
  const m = Math.floor(mins % 60)
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

export function HUD({ terrainDebug, showDebug, inCombat, enemyBearing, getEnemyPositions }) {
  const player = useGameStore(s => s.player)
  const enemyMorale = useGameStore(s => s.enemyMorale)
  const collapseDay       = useGameStore(s => s.collapseDay)
  const currentDay        = useGameStore(s => s.currentDay)
  const reportTime        = useGameStore(s => s.reportTime)
  const allies = useGameStore(s => s.allies)
  const activeAllyId = useGameStore(s => s.activeAllyId)
  const settlements = useGameStore(s => s.settlements)
  const invasionPoint = useGameStore(s => s.invasionPoint)
  const abandonedVehicles = useGameStore(s => s.abandonedVehicles)

  const personalTime = player.personalTime ?? 720
  const isFrozen     = personalTime >= reportTime
  const minsToSync   = reportTime - personalTime
  const approaching  = minsToSync <= 15 && minsToSync > 0

  const mode = TRAVEL_MODES[player.travelMode]
  const compassAngle = -(player.rotation?.y ?? 0)
  const speedKmh = Math.round((player.speed ?? 0) * 3.6)

  const compassDir = getCompassDir(compassAngle)

  const health = player.health ?? 100
  const healthColor = health > 60 ? '#27ae60' : health > 30 ? '#e67e22' : '#e74c3c'

  return (
    <>
    <div
      style={{
        position: 'fixed', bottom: 0, left: 0, right: 0,
        // A slim bar: its height plus the home-bar inset; the sides stay clear of rounded corners
        height: HUD_BAR_HEIGHT, paddingBottom: 'env(safe-area-inset-bottom, 0px)',
        paddingLeft: safeLeft(14), paddingRight: safeRight(14),
        boxSizing: 'content-box',
        background: 'linear-gradient(to top, rgba(10,22,40,0.95), rgba(10,22,40,0.6))',
        display: 'flex', alignItems: 'center', gap: 18,
        borderTop: '1px solid rgba(168,216,234,0.3)',
        fontFamily: 'Courier New, monospace',
        color: '#a8d8ea',
        fontSize: 12,
        userSelect: 'none',
        zIndex: 100,
      }}
    >
      {/* Compass, with direction and speed beside it */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <div style={{
          width: 40, height: 40, flex: '0 0 auto',
          border: '2px solid rgba(168,216,234,0.5)',
          borderRadius: '50%',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          fontWeight: 'bold', color: '#a8d8ea',
          position: 'relative', boxSizing: 'border-box',
        }}>
          <span style={{
            position: 'absolute', top: 1, fontSize: 9, color: '#e74c3c',
          }}>N</span>
          <span style={{
            transform: `rotate(${compassAngle * (180 / Math.PI)}deg)`,
            display: 'block', fontSize: 14,
          }}>↑</span>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.3, minWidth: 58 }}>
          <span style={{ fontSize: 12, fontWeight: 'bold' }}>{compassDir}</span>
          <span style={{ fontSize: 11, whiteSpace: 'nowrap' }}>{speedKmh} km/h</span>
        </div>
      </div>

      {/* Status bars: a fixed width, not the whole bar */}
      <div style={{ flex: '0 1 220px', minWidth: 120, display: 'flex', flexDirection: 'column', gap: 4 }}>
        <StatBar label="HP" value={health} color={healthColor} format={v => `${Math.round(v)}`} />
        {(player.travelMode === 'snowcat' || player.travelMode === 'paramotor') && (
          <StatBar label="FUEL" value={player.fuel} color="#f39c12" format={v => `${Math.max(0, Math.round(v))}%`} />
        )}
      </div>

      {/* Travel mode */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <div style={{ fontSize: 22, lineHeight: 1 }}>{mode?.icon ?? '⛷'}</div>
        <div style={{ fontSize: 10 }}>{mode?.label ?? 'Ski'}</div>
      </div>

      <div style={{ flex: 1 }} />

      {/* Watch: personal time, then FROZEN / SYNC warning and the team's sync time */}
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', lineHeight: 1.25 }}>
        <div style={{
          fontSize: 15, fontWeight: 'bold', letterSpacing: 2,
          color: isFrozen ? '#e05555' : approaching ? '#e6b020' : '#a8d8ea',
          fontVariantNumeric: 'tabular-nums',
        }}>{fmtTime(personalTime)}</div>
        <div style={{ fontSize: 9, letterSpacing: 1, whiteSpace: 'nowrap' }}>
          {isFrozen && <span style={{ color: '#e05555' }}>FROZEN · </span>}
          {approaching && !isFrozen && <span style={{ color: '#e6b020' }}>SYNC {minsToSync}m · </span>}
          <span style={{ color: '#5577aa' }}>SYNC {fmtTime(reportTime)}</span>
        </div>
      </div>

      {/* Day and enemy morale */}
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', lineHeight: 1.25, minWidth: 92 }}>
        <div style={{ fontSize: 10, color: '#aaa' }}>DAY {currentDay}/{collapseDay}</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 9, color: '#aaa', whiteSpace: 'nowrap' }}>
          MORALE
          <span style={{ color: enemyMorale <= 30 ? '#27ae60' : enemyMorale <= 60 ? '#e6b020' : '#e74c3c' }}>{enemyMorale}%</span>
        </div>
        <div style={{
          width: 92, height: 6,
          background: 'rgba(255,255,255,0.1)',
          borderRadius: 3, overflow: 'hidden', marginTop: 2,
        }}>
          <div style={{
            width: `${enemyMorale}%`, height: '100%',
            background: enemyMorale <= 30
              ? 'linear-gradient(to right, #27ae60, #2ecc71)'
              : enemyMorale <= 60
                ? 'linear-gradient(to right, #e6b020, #f39c12)'
                : 'linear-gradient(to right, #c0392b, #e74c3c)',
            transition: 'width 0.5s',
          }} />
        </div>
      </div>
    </div>

    {/* Terrain debug overlay */}
    {showDebug && terrainDebug && (
      <div style={{
        position: 'fixed', top: 12, left: '50%', transform: 'translateX(-50%)',
        background: 'rgba(0,0,0,0.75)',
        border: '1px solid rgba(168,216,234,0.4)',
        borderRadius: 4, padding: '6px 14px',
        fontFamily: 'Courier New, monospace',
        fontSize: 11, color: '#a8d8ea',
        pointerEvents: 'none', zIndex: 200,
        whiteSpace: 'nowrap',
        lineHeight: 1.8,
      }}>
        <div>height: <b>{terrainDebug.groundHeight?.toFixed(2)} m</b></div>
        <div>offset: <b>{terrainDebug.offset?.toFixed(2)} m</b></div>
        <div>player Y: <b>{terrainDebug.playerY?.toFixed(2)} m</b></div>
      </div>
    )}

    {/* Crosshair */}
    <div style={{
      position: 'fixed', top: '50%', left: '50%',
      transform: 'translate(-50%, -50%)',
      pointerEvents: 'none', zIndex: 110,
    }}>
      <div style={{ position: 'relative', width: 0, height: 0 }}>
        <div style={{ position: 'absolute', width: 14, height: 1, background: 'rgba(255,255,255,0.75)', top: 0, left: -7, boxShadow: '0 0 2px rgba(0,0,0,0.8)' }} />
        <div style={{ position: 'absolute', width: 1, height: 14, background: 'rgba(255,255,255,0.75)', top: -7, left: 0, boxShadow: '0 0 2px rgba(0,0,0,0.8)' }} />
      </div>
    </div>

    {/* Combat bearing indicators */}
    {inCombat && (
      <CombatBearingLights bearing={enemyBearing} />
    )}

    {/* Minimap */}
    <Minimap player={player} allies={allies} activeAllyId={activeAllyId} settlements={settlements} invasionPoint={invasionPoint} abandonedVehicles={abandonedVehicles} getEnemyPositions={getEnemyPositions} />
    </>
  )
}

function CombatBearingLights({ bearing }) {
  const [flash, setFlash] = useState(true)
  useEffect(() => {
    const id = setInterval(() => setFlash(f => !f), 250)
    return () => clearInterval(id)
  }, [])

  const lit = flash
  const leftOn  = lit && (bearing === 'left'  || bearing === 'both')
  const rightOn = lit && (bearing === 'right' || bearing === 'both')

  const dot = (on) => ({
    width: 14, height: 14,
    borderRadius: '50%',
    background: on ? '#e6b020' : 'rgba(230,176,32,0.15)',
    boxShadow: on ? '0 0 8px 3px rgba(230,176,32,0.7)' : 'none',
    border: '1px solid rgba(230,176,32,0.4)',
    transition: 'background 0.05s, box-shadow 0.05s',
  })

  return (
    <div style={{
      position: 'fixed',
      bottom: safeBottom(HUD_BAR_HEIGHT + 8),
      left: '50%',
      transform: 'translateX(-50%)',
      display: 'flex', gap: 120,
      pointerEvents: 'none', zIndex: 101,
    }}>
      <div style={dot(leftOn)} title="Enemy left" />
      <div style={dot(rightOn)} title="Enemy right" />
    </div>
  )
}

function StatBar({ label, value, color, format }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      <span style={{ width: 24, fontSize: 10, color: '#aaa' }}>{label}</span>
      <div style={{
        flex: 1, height: 8,
        background: 'rgba(255,255,255,0.1)',
        borderRadius: 4, overflow: 'hidden',
      }}>
        <div style={{
          width: `${value}%`, height: '100%',
          background: color,
          transition: 'width 0.3s',
          borderRadius: 4,
        }} />
      </div>
      <span style={{ minWidth: 44, fontSize: 10, textAlign: 'right', color }}>
        {format ? format(value) : Math.round(value)}
      </span>
    </div>
  )
}


function getCompassDir(radians) {
  const deg = ((radians * 180 / Math.PI) % 360 + 360) % 360
  if (deg < 22.5  || deg >= 337.5) return 'N'
  if (deg < 67.5)  return 'NE'
  if (deg < 112.5) return 'E'
  if (deg < 157.5) return 'SE'
  if (deg < 202.5) return 'S'
  if (deg < 247.5) return 'SW'
  if (deg < 292.5) return 'W'
  return 'NW'
}

const MAP_SIZE = 110 // canvas px
const MINIMAP_VIEW_RADIUS = 225 // world units (metres) visible from player centre

function Minimap({ player, allies, activeAllyId, settlements, invasionPoint, abandonedVehicles, getEnemyPositions }) {
  const canvasRef = useRef(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    const w = MAP_SIZE, h = MAP_SIZE

    ctx.clearRect(0, 0, w, h)

    // Background: land and water are both drawn black, so no height lookups are needed (P3)
    const px = player.position.x, pz = player.position.z
    ctx.save()
    ctx.beginPath()
    ctx.arc(w / 2, h / 2, w / 2, 0, Math.PI * 2)
    ctx.clip()
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, w, h)

    // Player-centred world→minimap coordinate transform
    function worldToMap(wx, wz) {
      return {
        mx: w / 2 + (wx - px) / MINIMAP_VIEW_RADIUS * (w / 2),
        my: h / 2 + (wz - pz) / MINIMAP_VIEW_RADIUS * (h / 2),
      }
    }

    // Settlements — small white squares
    for (const s of (settlements ?? [])) {
      const { mx, my } = worldToMap(s.x, s.z)
      if (mx < 0 || mx > w || my < 0 || my > h) continue
      ctx.fillStyle = 'rgba(255,255,255,0.7)'
      ctx.fillRect(mx - 2, my - 2, 4, 4)
    }

    // All living allies (colour-coded by status)
    for (const ally of allies) {
      if (ally.status === 'dead' || ally.id === activeAllyId) continue
      const apos = charPosition(ally)
      const { mx, my } = worldToMap(apos.x, apos.z)
      ctx.beginPath()
      ctx.arc(mx, my, 2, 0, Math.PI * 2)
      ctx.fillStyle = ally.status === 'recruited' ? '#3498db'
                    : ally.status === 'captured'  ? '#e67e22' : '#27ae60'
      ctx.fill()
    }

    // Invasion point — red downward triangle at the coastline
    if (invasionPoint) {
      const { mx, my } = worldToMap(invasionPoint.x, invasionPoint.z)
      const s = 4
      ctx.beginPath()
      ctx.moveTo(mx, my + s)
      ctx.lineTo(mx - s, my - s)
      ctx.lineTo(mx + s, my - s)
      ctx.closePath()
      ctx.fillStyle = '#e74c3c'
      ctx.fill()
    }

    // Abandoned vehicles
    for (const v of (abandonedVehicles ?? [])) {
      const { mx, my } = worldToMap(v.x, v.z)
      if (mx < 0 || mx > w || my < 0 || my > h) continue
      ctx.beginPath()
      ctx.arc(mx, my, 3, 0, Math.PI * 2)
      ctx.fillStyle = v.type === 'snowcat' ? '#f39c12' : '#7ec8e3'
      ctx.fill()
      ctx.strokeStyle = 'rgba(255,255,255,0.6)'
      ctx.lineWidth = 1
      ctx.stroke()
    }

    // Enemy vehicles where they are in the 3D world (N14): red diamonds, brighter when fighting
    for (const e of (getEnemyPositions?.() ?? [])) {
      const { mx, my } = worldToMap(e.x, e.z)
      if (mx < -4 || mx > w + 4 || my < -4 || my > h + 4) continue
      const s = e.fighting ? 4 : 3.5
      ctx.beginPath()
      ctx.moveTo(mx, my - s)
      ctx.lineTo(mx + s, my)
      ctx.lineTo(mx, my + s)
      ctx.lineTo(mx - s, my)
      ctx.closePath()
      ctx.fillStyle = e.fighting ? '#ff3b30' : '#c0392b'
      ctx.fill()
      ctx.strokeStyle = 'rgba(255,255,255,0.5)'
      ctx.lineWidth = 1
      ctx.stroke()
    }

    // Player dot + bearing arrow (always at centre)
    const rot = player.rotation?.y ?? 0
    const arrowLen = 7
    const ax = w / 2 - Math.sin(rot) * arrowLen
    const ay = h / 2 - Math.cos(rot) * arrowLen

    ctx.beginPath()
    ctx.arc(w / 2, h / 2, 3.5, 0, Math.PI * 2)
    ctx.fillStyle = '#f39c12'
    ctx.fill()

    ctx.beginPath()
    ctx.moveTo(w / 2, h / 2)
    ctx.lineTo(ax, ay)
    ctx.strokeStyle = '#f39c12'
    ctx.lineWidth = 1.5
    ctx.stroke()

    ctx.restore()

    // Border
    ctx.beginPath()
    ctx.arc(w / 2, h / 2, w / 2 - 1, 0, Math.PI * 2)
    ctx.strokeStyle = 'rgba(168,216,234,0.35)'
    ctx.lineWidth = 1.5
    ctx.stroke()

    // N label
    ctx.fillStyle = 'rgba(168,216,234,0.7)'
    ctx.font = 'bold 8px Courier New'
    ctx.textAlign = 'center'
    ctx.fillText('N', w / 2, 10)

  }, [player.position, player.rotation, allies, activeAllyId, settlements, invasionPoint, abandonedVehicles])

  return (
    <canvas
      ref={canvasRef}
      width={MAP_SIZE}
      height={MAP_SIZE}
      style={{
        position: 'fixed',
        top: safeTop(12), left: safeLeft(12),
        borderRadius: '50%',
        pointerEvents: 'none',
        zIndex: 110,
        opacity: 0.9,
      }}
    />
  )
}
