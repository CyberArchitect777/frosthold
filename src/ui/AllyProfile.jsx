import React, { useState } from 'react'
import { useGameStore, withActive, charPosition, canFirstAid, vehicleHolder, supplyKey, stationKey } from '../store/gameStore.js'
import { SnowcatIcon } from './SnowcatIcon.jsx'

function fmtTime(mins) {
  const h = Math.floor(mins / 60) % 24
  const m = Math.floor(mins % 60)
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

// Building definitions — recovery rates and tile metadata
const BUILDING_TILE_DEFS = {
  house:           { label: 'HOUSE · REST',       sub: 'Eat, sleep & recover',        icon: '🏠', tileType: 'rest',      danger: false, recoveryRate: 'high'     },
  church:          { label: 'CHURCH · REST',       sub: 'Shelter & sniping platform',  icon: '⛪', tileType: 'rest',      danger: false, recoveryRate: 'moderate' },
  store:           { label: 'STORE · SUPPLIES',    sub: 'Missile, ammo & fuel', icon: '🏪', tileType: 'store',     danger: false, recoveryRate: 'high'     },
  police_station:  { label: 'POLICE · REST',        sub: 'Rest — ally already recruited', icon: '🔓', tileType: 'police',   danger: false, recoveryRate: 'high'     },
  garage:          { label: 'GARAGE · VEHICLES',   sub: 'Acquire & refuel snowcat',    icon: <SnowcatIcon />, tileType: 'garage',    danger: false, recoveryRate: 'moderate' },
  paramotor_hanger: { label: 'HANGAR · FLY',      sub: 'Refuel & launch paramotor',  icon: '🪂', tileType: 'ascend',    danger: false, recoveryRate: 'moderate' },
  heat_mine:       { label: 'HEAT MINE · DEFEND',  sub: 'Resistance asset — hold',     icon: '♨️', tileType: 'heat_mine', danger: false, recoveryRate: 'minimal'  },
  magazine:        { label: 'MAGAZINE · AMMO',     sub: 'Full resupply',      icon: '🎯', tileType: 'magazine',  danger: false, recoveryRate: 'low'      },
  bunker:          { label: 'WATCHTOWER · REST',   sub: 'Elevated cover — partial rest', icon: '🗼', tileType: 'bunker',  danger: false, recoveryRate: 'low'      },
  synthesis_factory: { label: 'FACTORY · DESTROY', sub: 'Clones enemy vehicles — use dynamite', icon: '🏭', tileType: 'sabotage', danger: true, recoveryRate: 'low' },
}

export function AllyProfile({ allyId, nearSettlement, onBack, onMap, onSki, onSwitch, onSnipe }) {
  const allies            = useGameStore(s => s.allies)
  const player            = useGameStore(s => s.player)
  const reportTime        = useGameStore(s => s.reportTime)
  const activeAllyId      = useGameStore(s => s.activeAllyId)
  const inCombat          = useGameStore(s => s.inCombat)
  const settlements       = useGameStore(s => s.settlements)
  const sabotagedBuildings  = useGameStore(s => s.sabotagedBuildings)
  const contestedSettlements = useGameStore(s => s.contestedSettlements)
  const capturedSettlements = useGameStore(s => s.capturedSettlements)

  const restAtBuilding   = useGameStore(s => s.restAtBuilding)
  const resupplyStore    = useGameStore(s => s.resupplyStore)
  const resupplyMagazine = useGameStore(s => s.resupplyMagazine)
  const refuelVehicle    = useGameStore(s => s.refuelVehicle)
  const acquireSnowcat   = useGameStore(s => s.acquireSnowcat)
  const ascendCableCar   = useGameStore(s => s.ascendCableCar)
  const sabotageBuilding = useGameStore(s => s.sabotageBuilding)
  const abandonVehicle   = useGameStore(s => s.abandonVehicle)
  const recruitAlly      = useGameStore(s => s.recruitAlly)
  const applyFirstAid   = useGameStore(s => s.applyFirstAid)
  const collectVehicle   = useGameStore(s => s.collectVehicle)
  const abandonedVehicles = useGameStore(s => s.abandonedVehicles)
  const lostVehicles = useGameStore(s => s.lostVehicles)
  const usedSupplies      = useGameStore(s => s.usedSupplies)

  const [feedback, setFeedback] = useState(null)
  function flash(msg) { setFeedback(msg); setTimeout(() => setFeedback(null), 2500) }

  const isActive = allyId === activeAllyId
  // The active character's record is folded together with the live copy
  const char = withActive(allies, activeAllyId, player).find(a => a.id === allyId)

  if (!char) return null
  const isAvailable = char.status === 'recruited'

  const pt          = char.personalTime ?? 720
  const isFrozen    = pt >= reportTime
  const minsLeft    = reportTime - pt
  const approaching = minsLeft <= 15 && minsLeft > 0
  const clockColor  = isFrozen ? '#e05555' : approaching ? '#e6b020' : '#a8d8ea'

  // Find the settlement this character is at.
  // Active character: use engine proximity (nearSettlement).
  // Others: the settlement within 8 m of where they are (same radius the engine uses).
  let charSettlement = null
  const pos = charPosition(char)
  if (isActive && nearSettlement) {
    charSettlement = settlements.find(s => s.id === nearSettlement.settlementId) ?? null
  } else if (!isActive && pos) {
    charSettlement = settlements.find(s => Math.hypot(s.x - pos.x, s.z - pos.z) < 8) ?? null
  }

  // An abandoned vehicle where this character is standing (each character has their own position)
  const nearbyVehicle = isActive && !char.vehicle && pos
    ? abandonedVehicles.find(v => Math.hypot(v.x - pos.x, v.z - pos.z) < 10)
    : null

  // Resting uses up the rest of the period; show how long that is
  const restLabel = isFrozen ? '' : ` (${Math.round(minsLeft)} min)`

  const locationLabel = charSettlement
    ? charSettlement.buildings[0]?.replace(/_/g, ' ') ?? 'settlement'
    : 'field'

  // Build action tiles for this character's location.
  // Only the active character can act; others show their location's buildings as info.
  const buildingTiles = []
  if (charSettlement) {
    const seenTypes = new Set()
    const isCaptured = capturedSettlements.includes(charSettlement.id)
    for (const bType of charSettlement.buildings) {
      const def = BUILDING_TILE_DEFS[bType]
      if (!def || seenTypes.has(def.tileType)) continue
      const key = `${charSettlement.id}:${bType}`
      if (sabotagedBuildings.includes(key) && (def.tileType === 'sabotage' || def.tileType === 'police')) continue
      seenTypes.add(def.tileType)

      let action = null
      let customTile = null
      // A garage or hangar whose vehicle ran dry has none left; it still refuels one that's brought in
      const stocks = { garage: 'snowcat', ascend: 'paramotor' }[def.tileType]
      const noneLeft = stocks && lostVehicles.includes(stationKey(charSettlement.id, stocks))
        && !(isActive && player.vehicle === stocks)
      if (isActive) {
        const rate = def.recoveryRate
        // Resting uses up the period, so it ends on the Team screen
        const rest = () => { if (restAtBuilding(rate)) onBack(); else flash('No time left to rest before sync') }
        switch (def.tileType) {
          case 'rest':    action = rest; break
          case 'store':
          case 'magazine': {
            // Each character can use each store or magazine once per sync period
            if (usedSupplies.includes(supplyKey(activeAllyId, charSettlement.id, def.tileType))) {
              customTile = { ...def, buildingType: bType, action: null, highlight: false, sub: 'Used — restocks at the next sync' }
            } else if (def.tileType === 'store') {
              action = () => { resupplyStore(charSettlement.id); flash(player.vehicle ? 'Resupplied: missile, 20 rounds and fuel' : 'Resupplied: missile + 20 rounds') }
            } else {
              action = () => { resupplyMagazine(charSettlement.id); flash('Armoury: full resupply') }
            }
            break
          }
          case 'garage': action = () => {
            if (player.vehicle === 'snowcat') { refuelVehicle(); flash('Snowcat refuelled') }
            else if (player.vehicle === 'paramotor') flash('A garage only refuels snowcats')
            else if (acquireSnowcat(charSettlement.id)) onSki()
            else flash(`The snowcat is with ${vehicleHolder(useGameStore.getState(), 'snowcat')?.name ?? 'the team'}`)
          }; break
          case 'ascend':  action = () => {
            if (ascendCableCar(charSettlement.id)) onSki()
            else flash(`The paramotor is with ${vehicleHolder(useGameStore.getState(), 'paramotor')?.name ?? 'the team'}`)
          }; break
          case 'police': {
            const stationAlly = allies.find(a => a.id === charSettlement.allyId)
            // The station's own officer and any team members held here
            const prisoners = allies.filter(a => a.status === 'captured' &&
              (a.id === charSettlement.allyId || a.heldAt === charSettlement.id))
            if (isCaptured && prisoners.length > 0) {
              const names = prisoners.map(a => a.name).join(', ')
              // Needs and uses one dynamite (I51)
              const armed = player.dynamite > 0
              customTile = {
                label: 'POLICE · RESCUE',
                sub: armed ? `Blow up station — free ${names}` : `Needs dynamite — to free ${names}`,
                icon: '🧨', tileType: 'rescue', buildingType: 'police_station',
                danger: true, highlight: armed,
                action: armed ? () => {
                  if (sabotageBuilding(charSettlement.id, 'police_station'))
                    flash(`${names} freed — ${prisoners.length > 1 ? 'join' : 'joins'} the resistance`)
                } : null,
              }
            } else if (!isCaptured && stationAlly?.status === 'free') {
              customTile = {
                label: 'POLICE · RECRUIT',
                sub: `${stationAlly.name} — guaranteed`,
                icon: '🤝', tileType: 'recruit_station', buildingType: 'police_station',
                danger: false, highlight: false,
                action: () => {
                  const res = recruitAlly(stationAlly.id)
                  flash(res.result === 'success' ? `${stationAlly.name} joined the resistance` : 'Already recruited')
                },
              }
            } else {
              action = rest
            }
            break
          }
          case 'heat_mine': break
          case 'bunker':  action = rest; break
          case 'sabotage':
            if (player.dynamite > 0) {
              // Only a factory the enemy holds or besieges hurts them (I50)
              const enemyThere = isCaptured || contestedSettlements.some(c => c.id === charSettlement.id)
              action = () => {
                if (sabotageBuilding(charSettlement.id, bType))
                  flash(enemyThere ? 'Factory destroyed — the enemy is shaken' : 'Factory destroyed — the enemy can never use it')
              }
            }
            break
        }
      }
      if (noneLeft) {
        customTile = { ...def, buildingType: bType, action: null, highlight: false, sub: `Empty — its ${stocks} ran out of fuel and was lost` }
      }
      const tile = customTile ?? { ...def, buildingType: bType, action, highlight: def.danger }
      // Rest tiles say how much time resting will take
      if (isActive && !customTile && action && (def.tileType === 'rest' || def.tileType === 'bunker' || def.tileType === 'police')) {
        tile.sub = `Rest until sync${restLabel}`
      }
      buildingTiles.push(tile)
    }

    // Recruit non-police ally present at this settlement
    if (isActive && !isCaptured) {
      const settlementAlly = allies.find(a =>
        a.id === charSettlement.allyId && a.status === 'free' &&
        !charSettlement.buildings.includes('police_station')
      )
      if (settlementAlly && player.refusedBy?.includes(settlementAlly.id)) {
        buildingTiles.push({
          label: 'RECRUIT ALLY',
          sub: `${settlementAlly.name} turned ${char.name} down`,
          icon: '🤝', tileType: 'recruit_field',
          danger: false, highlight: false, action: null,
        })
      } else if (settlementAlly) {
        const rel = player.relationships?.find(r => r.allyId === settlementAlly.id)
        const trust = rel?.trust ?? 0
        const oddsLabel = trust > 30 ? '75% chance' : trust < -30 ? '25% chance' : '50% chance'
        buildingTiles.push({
          label: 'RECRUIT ALLY',
          sub: `${settlementAlly.name} — ${oddsLabel}`,
          icon: '🤝', tileType: 'recruit_field',
          danger: false, highlight: false,
          action: () => {
            const res = recruitAlly(settlementAlly.id)
            flash(
              res.result === 'success' ? `${settlementAlly.name} joined the resistance` :
              res.result === 'refused' ? `${settlementAlly.name} refused` :
              'Recruitment failed'
            )
          },
        })
      }
    }

    // First Aid — +40 health at a rest building, once per sync period
    if (isActive) {
      const hasRestBuilding = charSettlement.buildings.some(b =>
        ['house', 'church', 'police_station', 'bunker'].includes(b)
      )
      if (hasRestBuilding && (char.health ?? 100) < 100) {
        const ready = canFirstAid(char, reportTime)
        buildingTiles.push({
          label: 'FIRST AID',
          sub: ready ? '+40 health, once per sync' : 'Used — again after the next sync',
          icon: '🩹', tileType: 'first_aid',
          danger: false, highlight: false,
          action: ready ? () => { applyFirstAid(); flash('First aid applied — +40 health') } : null,
        })
      }
    }

    // Snipe action tiles — church (elevated 360°) and bunker (ground-level 360°)
    if (isActive && onSnipe) {
      if (charSettlement.buildings.includes('church')) {
        buildingTiles.push({
          label: 'CHURCH · SNIPE', sub: 'Church tower — elevated 360° platform',
          icon: '🎯', tileType: 'snipe', buildingType: 'church',
          danger: false, highlight: false,
          action: () => onSnipe({ buildingType: 'church', x: charSettlement.x, z: charSettlement.z }),
        })
      }
      if (charSettlement.buildings.includes('bunker')) {
        buildingTiles.push({
          label: 'WATCHTOWER · SNIPE', sub: 'Ground-level 360° covered position',
          icon: '🎯', tileType: 'snipe', buildingType: 'bunker',
          danger: false, highlight: false,
          action: () => onSnipe({ buildingType: 'bunker', x: charSettlement.x, z: charSettlement.z }),
        })
      }
    }
  }

  // I3: once the watch has run out the character can't act until the sync, so no tile works
  // (only REST used to refuse); the tiles still show what's here
  if (isActive && isFrozen) {
    for (let i = 0; i < buildingTiles.length; i++) {
      buildingTiles[i] = { ...buildingTiles[i], action: null, highlight: false, sub: 'Frozen — wait for the sync' }
    }
  }

  return (
    <div style={{
      position: 'fixed', inset: 0,
      background: 'linear-gradient(to bottom, #080f1c, #0d1f3a)',
      display: 'flex', flexDirection: 'column', alignItems: 'center',
      fontFamily: 'Courier New, monospace', color: '#a8d8ea',
      zIndex: 200, overflowY: 'auto', padding: 'min(20px, 3vh) 0 24px',
    }}>
      {/* Landscape (2026-12-10): the character on the left, actions on the right; stacks when narrow */}
      <div style={{
        display: 'flex', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'flex-start',
        gap: '0 24px', width: '100%',
      }}>
      <div style={{ ...PROFILE_COLUMN, alignItems: 'center' }}>
      <div style={{ fontSize: 10, letterSpacing: 6, color: '#446688', marginBottom: 'min(12px, 2vh)' }}>PROFILE</div>

      {/* Personal watch */}
      <div style={{
        fontSize: 'clamp(32px, min(9vw, 11vh), 52px)', fontWeight: 'bold',
        letterSpacing: 4, color: clockColor,
        fontVariantNumeric: 'tabular-nums', marginBottom: 4,
      }}>{fmtTime(pt)}</div>

      <div style={{ fontSize: 10, letterSpacing: 2, color: clockColor, marginBottom: 'min(20px, 3vh)' }}>
        {isFrozen
          ? `FROZEN — ${Math.round(pt - reportTime)}m OVER SYNC`
          : approaching ? `SYNC IN ${Math.round(minsLeft)}m`
          : `SYNC AT ${fmtTime(reportTime)}`}
      </div>

      <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 10 }}>

        {/* Identity + status */}
        <InfoBlock>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <div style={{ fontSize: 14, letterSpacing: 3, fontWeight: 'bold', marginBottom: 4 }}>{char.name}</div>
              <div style={{ fontSize: 9, color: '#5577aa', letterSpacing: 1 }}>
                {isActive ? 'ACTIVE  ·  ' : ''}{char.status === 'dead' ? 'KILLED' : char.status === 'captured' ? 'CAPTURED' : 'TEAM MEMBER'}
              </div>
              {char.vehicle && (
                <div style={{ fontSize: 9, color: '#a8d8ea', letterSpacing: 1, marginTop: 4 }}>
                  {char.vehicle === 'snowcat' ? <><SnowcatIcon /> HAS SNOWCAT</> : '🪂 HAS PARAMOTOR'}
                </div>
              )}
            </div>
            <div style={{ fontSize: 9, color: '#446688', letterSpacing: 1, textAlign: 'right' }}>
              SYNC<br />
              <span style={{ color: '#a8d8ea', fontVariantNumeric: 'tabular-nums' }}>{fmtTime(reportTime)}</span>
            </div>
          </div>
        </InfoBlock>

        <InfoBlock label="VITALS">
          <StatBar label="HEALTH" value={char.health ?? 100} color={
            (char.health ?? 100) > 60 ? '#27ae60' : (char.health ?? 100) > 30 ? '#e67e22' : '#e74c3c'
          } />
        </InfoBlock>

        {/* Supplies — each character carries their own */}
        {isAvailable && (
          <InfoBlock label="SUPPLIES">
            <SupplyRow icon="🚀" label="MISSILE"  value={char.missiles ?? 0}     max={1}   color="#a8d8ea" />
            <SupplyRow icon="🔫" label="AMMO"     value={char.ammo ?? 0}         max={50}  color="#c8d8a0" />
            <SupplyRow icon="🧨" label="DYNAMITE" value={char.dynamite ?? 0}     max={5}   color="#e74c3c" />
            {char.vehicle && (
              <SupplyRow icon="⛽" label="FUEL" value={Math.round(char.fuel ?? 0)} max={100} color="#f39c12" />
            )}
          </InfoBlock>
        )}

        {/* Location */}
        <InfoBlock label="LOCATION">
          <div style={{ fontSize: 11, letterSpacing: 1 }}>{locationLabel.toUpperCase()}</div>
          {charSettlement && (
            <div style={{ fontSize: 9, color: '#446688', marginTop: 4, letterSpacing: 1 }}>
              {charSettlement.buildings.map(b => b.replace(/_/g, ' ').toUpperCase()).join('  ·  ')}
            </div>
          )}
        </InfoBlock>

      </div>
      </div>

      <div style={{ ...PROFILE_COLUMN, alignItems: 'stretch' }}>
      {/* Feedback flash */}
      {feedback && (
        <div style={{
          margin: '12px 0 0', padding: '6px 16px', textAlign: 'center',
          background: 'rgba(168,216,234,0.1)',
          border: '1px solid rgba(168,216,234,0.3)',
          borderRadius: 4, fontSize: 10, color: '#a8d8ea', letterSpacing: 1,
        }}>{feedback}</div>
      )}

      {/* Action buttons */}
      <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 8, marginTop: 16 }}>

        {/* SKI / DEPLOY */}
        {isActive ? (
          <>
            {char.vehicle ? (
              <>
                <ActionBtn
                  label={`CONTINUE — ${char.vehicle === 'snowcat' ? 'SNOWCAT' : 'PARAMOTOR'}`}
                  sub={`Riding ${char.vehicle === 'snowcat' ? 'snowcat' : 'paramotor'}`}
                  icon={char.vehicle === 'snowcat' ? <SnowcatIcon /> : '🪂'}
                  disabled={isFrozen}
                  onClick={onSki}
                />
                <ActionBtn
                  label="SWITCH TO SKI"
                  sub="Leave vehicle behind as a map item"
                  icon="⛷"
                  disabled={isFrozen}
                  onClick={() => { abandonVehicle(); onSki() }}
                />
              </>
            ) : (
              <ActionBtn
                label="SKI — CONTINUE MISSION"
                sub="Return to action as this character"
                icon="⛷"
                disabled={isFrozen}
                onClick={onSki}
              />
            )}
          </>
        ) : isAvailable ? (
          // Only reached when a switch was refused (in combat); the Team screen switches otherwise
          <ActionBtn
            label="SWITCH TO THIS CHARACTER"
            sub={isFrozen ? 'FROZEN — cannot act until sync'
              : inCombat ? 'IN COMBAT — finish the fight first' : 'Make this the active character'}
            icon="⛷"
            disabled={isFrozen || inCombat}
            onClick={() => onSwitch(allyId)}
          />
        ) : null}

        {nearbyVehicle && (
          <ActionBtn
            label={`COLLECT ${nearbyVehicle.type === 'snowcat' ? 'SNOWCAT' : 'PARAMOTOR'}`}
            sub="Abandoned vehicle here"
            icon={nearbyVehicle.type === 'snowcat' ? <SnowcatIcon /> : '🪂'}
            disabled={isFrozen}
            onClick={() => collectVehicle(nearbyVehicle.id)}
          />
        )}

        {/* MAP */}
        <ActionBtn
          label="VIEW MAP"
          sub="Strategy overview — island & locations"
          icon="🗺"
          disabled={false}
          onClick={onMap}
        />

        {/* Building tiles for this location */}
        {buildingTiles.length > 0 && (
          <>
            <div style={{ fontSize: 9, letterSpacing: 3, color: '#446688', marginTop: 4 }}>
              {isActive ? 'AVAILABLE ACTIONS' : 'LOCATION BUILDINGS'}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              {buildingTiles.map(t => (
                <BuildingTile
                  key={t.tileType + (t.buildingType ?? '')}
                  tile={t}
                  active={isActive}
                />
              ))}
            </div>
          </>
        )}


        <button
          onClick={onBack}
          style={{
            marginTop: 8, background: 'transparent',
            border: '1px solid rgba(168,216,234,0.3)', borderRadius: 4,
            color: '#5577aa', cursor: 'pointer', padding: '8px 28px',
            fontSize: 10, fontFamily: 'Courier New, monospace', letterSpacing: 2,
          }}
        >BACK TO TEAM</button>
      </div>
      </div>
      </div>
    </div>
  )
}

// Two columns side by side on any landscape phone, one when the screen is narrow
const PROFILE_COLUMN = { width: 'min(94vw, clamp(300px, calc(50vw - 28px), 360px))', display: 'flex', flexDirection: 'column' }

function InfoBlock({ label, children, style = {} }) {
  return (
    <div style={{
      padding: '12px 16px',
      background: 'rgba(14,30,56,0.9)',
      border: '1px solid rgba(168,216,234,0.25)',
      borderRadius: 6, ...style,
    }}>
      {label && <div style={{ fontSize: 9, letterSpacing: 3, color: '#446688', marginBottom: 8 }}>{label}</div>}
      {children}
    </div>
  )
}

function SupplyRow({ icon, label, value, max, color }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
      <span style={{ fontSize: 14 }}>{icon}</span>
      <span style={{ fontSize: 9, color: '#446688', letterSpacing: 1, minWidth: 62 }}>{label}</span>
      <div style={{ flex: 1, height: 6, background: 'rgba(255,255,255,0.08)', borderRadius: 3, overflow: 'hidden' }}>
        <div style={{ width: `${Math.min(100, (value / max) * 100)}%`, height: '100%', background: color, borderRadius: 3 }} />
      </div>
      <span style={{ fontSize: 9, color, minWidth: 24, textAlign: 'right' }}>{value}</span>
    </div>
  )
}

function StatBar({ label, value, color }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
      <span style={{ fontSize: 9, color: '#446688', letterSpacing: 1, minWidth: 90 }}>{label}</span>
      <div style={{ flex: 1, height: 6, background: 'rgba(255,255,255,0.08)', borderRadius: 3, overflow: 'hidden' }}>
        <div style={{ width: `${value}%`, height: '100%', background: color, borderRadius: 3 }} />
      </div>
      <span style={{ fontSize: 9, color, minWidth: 24, textAlign: 'right' }}>{Math.round(value)}</span>
    </div>
  )
}

function ActionBtn({ label, sub, icon, disabled, onClick }) {
  return (
    <button
      onClick={disabled ? undefined : onClick}
      disabled={disabled}
      style={{
        background: disabled ? 'rgba(20,20,20,0.7)' : 'rgba(14,50,90,0.9)',
        border: `1px solid ${disabled ? 'rgba(80,80,80,0.3)' : 'rgba(100,180,255,0.5)'}`,
        borderRadius: 6, color: disabled ? '#334455' : '#a8d8ea',
        cursor: disabled ? 'not-allowed' : 'pointer', padding: '12px 14px',
        fontFamily: 'Courier New, monospace', textAlign: 'left',
        display: 'flex', alignItems: 'center', gap: 12,
      }}
    >
      <span style={{ fontSize: 22 }}>{icon}</span>
      <div>
        <div style={{ fontSize: 11, letterSpacing: 2, fontWeight: 'bold' }}>{label}</div>
        <div style={{ fontSize: 8, color: disabled ? '#334455' : '#5577aa', letterSpacing: 1, marginTop: 2 }}>{sub}</div>
      </div>
    </button>
  )
}

function BuildingTile({ tile: t, active }) {
  const bg     = t.highlight ? 'rgba(50,14,14,0.9)' : 'rgba(14,30,56,0.9)'
  const border = t.highlight ? 'rgba(200,70,70,0.5)' : 'rgba(168,216,234,0.25)'
  const color  = t.highlight ? '#ee8080' : active ? '#a8d8ea' : '#556677'

  return (
    <button
      onClick={active && t.action ? t.action : undefined}
      disabled={!active || !t.action}
      style={{
        background: bg, border: `1px solid ${border}`,
        borderRadius: 6, color,
        cursor: active && t.action ? 'pointer' : 'default',
        padding: '14px 10px',
        display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4,
        fontFamily: 'Courier New, monospace',
        opacity: active ? 1 : 0.55,
      }}
    >
      <span style={{ fontSize: 22 }}>{t.icon}</span>
      <span style={{ fontSize: 10, letterSpacing: 2, fontWeight: 'bold' }}>{t.label}</span>
      <span style={{ fontSize: 7, color: t.highlight ? 'rgba(220,100,100,0.7)' : '#446688', letterSpacing: 1, textAlign: 'center' }}>{t.sub}</span>
    </button>
  )
}
