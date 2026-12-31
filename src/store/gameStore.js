import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { generateAllies, generatePlayerCharacter } from '../world/allies.js'
import { initTerrain, findInvasionPoint } from '../game/terrain.js'
import { useSettings } from './settingsStore.js'

const INITIAL_SEED = Math.floor(Math.random() * 100000)
const INITIAL_PLAYER_CHAR = generatePlayerCharacter(INITIAL_SEED)

// When a character's health reaches 0 (G5). Provisional values — see decisions.md.
const DEATH_CHANCE   = 0.25  // otherwise captured or rescued
const CAPTURE_RADIUS = 400   // m — an enemy vehicle this close means capture
const DOWN_HEALTH    = 25    // health after being captured or rescued

// Healing (owner 2026-11-07: no stamina or body parts; health is the only condition).
// A REST tile used with a whole sync period left heals REST_HEALTH × the building's rate; less time, pro rata.
// It's the only healing over time: the sync itself heals nothing (2026-11-27).
const REST_RATE      = { high: 1.0, moderate: 0.6, low: 0.35, minimal: 0.1 }
const REST_HEALTH    = 30
const REST_FULL_MINS = 120  // a whole sync period
const FIRST_AID      = 40   // health from first aid, once per character per sync period

// Counters for the situation report, reset at each sync
const NO_STATS = { kills: 0, sabotages: 0, recruits: 0 }

// Kit every character starts with (the starting character and each recruit)
const STARTING_KIT = {
  health: 100, missiles: 1, ammo: 50, dynamite: 0, fuel: 100,
  activeWeapon: 'missile', travelMode: 'ski', vehicle: null,
}

// `player` is the live copy of the active character; `allies` holds every character's
// record (team members included). This returns `allies` with the live copy folded in.
export function withActive(allies, activeAllyId, player) {
  if (!activeAllyId) return allies
  return allies.map(a => a.id === activeAllyId ? { ...a, ...player } : a)
}

// Key for usedSupplies: each character can use each store or magazine once per sync period
export function supplyKey(charId, settlementId, type) {
  return `${charId}:${settlementId}:${type}`
}

// Each garage has one snowcat and each hangar one paramotor (owner, 2026-12-31). True when this settlement's
// isn't there: someone has it, it was left somewhere on the island, or it's gone for good.
export function stationEmpty(s, settlementId, vehicle) {
  return s.lostVehicles.includes(stationKey(settlementId, vehicle)) ||
    s.abandonedVehicles.some(v => v.type === vehicle && v.from === settlementId) ||
    withActive(s.allies, s.activeAllyId, s.player)
      .some(a => a.vehicle === vehicle && a.vehicleFrom === settlementId && a.status !== 'dead')
}

// Where a character is now: team members have a position, others sit at their home settlement.
export function charPosition(a) {
  return a.position ?? a.location
}

// First aid is possible when hurt and not yet given this sync period
export function canFirstAid(char, reportTime) {
  return (char.health ?? 100) < 100 && char.firstAidAt !== reportTime
}

function nearest(items, pos) {
  let best = null, bestD = Infinity
  for (const it of items) {
    const d = Math.hypot(it.x - pos.x, it.z - pos.z)
    if (d < bestD) { best = it; bestD = d }
  }
  return best
}

// Vehicles left in the field. One that has run dry can't be refuelled out there, so it's gone for good
// (owner, 2026-12-22). Older saves can have a vehicle with no fuel recorded: that one stays.
const notEmpty = v => v.fuel === undefined || v.fuel > 0
// The active character's vehicle is gone for good, so the garage or hangar it came from has none left
function vehicleLost(s) {
  const { vehicle, vehicleFrom } = s.player
  return vehicleFrom ? { lostVehicles: [...new Set([...s.lostVehicles, stationKey(vehicleFrom, vehicle)])] } : {}
}
// Leave the active character's vehicle where it is. An empty one is lost.
function leaveVehicle(s) {
  const p = s.player
  const left = { id: `v_${Date.now()}`, type: p.vehicle, x: p.position.x, z: p.position.z, fuel: p.fuel, from: p.vehicleFrom ?? null }
  return notEmpty(left) ? { abandonedVehicles: [...s.abandonedVehicles, left] } : vehicleLost(s)
}

// Key for lostVehicles: this settlement's garage (snowcat) or hangar (paramotor) has lost its vehicle for good
export function stationKey(settlementId, vehicle) {
  return `${settlementId}:${vehicle}`
}

// Enemy invasion pace (G8). An unopposed enemy wins in about 6 days (5–7; was about 15 before sieges
// were cut to 2 syncs, owner 2026-12-15).
// Provisional values — see decisions.md and plans/g8-enemy-pace.md.
const ENEMY_MOVE        = 200 // m per sync
const ENEMY_START       = 4   // vehicles at the invasion point when the game starts
const ENEMY_GROW_SYNCS  = 24  // the enemy's target force grows by 1 every 24 syncs (2 days)
const ENEMY_CAP         = 10  // most vehicles at once (target force and factory clones)
const SIEGE_SYNCS       = 2   // syncs a vehicle must besiege a settlement to capture it (was 6)
const SIEGE_SYNCS_MINE  = 2   // ... a settlement with a heat mine (was 12)
const MINE_LOST_DAYS    = 1   // collapse day pushed back per heat mine lost
const MINE_LOST_MORALE  = 5   // enemy morale gained per heat mine lost
const SIEGE_BROKEN_DAYS = 1   // collapse day pulled forward by destroying a besieging vehicle
const KILL_MORALE       = 2   // enemy morale lost per vehicle destroyed
const STALL_MORALE      = 2   // enemy morale lost per day without taking a heat mine

// Syncs needed to capture a settlement
export function siegeNeed(settlement) {
  return settlement?.buildings.includes('heat_mine') ? SIEGE_SYNCS_MINE : SIEGE_SYNCS
}

// Enemy force the invasion aims to keep in the field after `syncs` syncs
function enemyTargetForce(syncs) {
  return Math.min(ENEMY_CAP, ENEMY_START + Math.floor(syncs / ENEMY_GROW_SYNCS))
}

// How the game stands: 'won', 'lost', or null while it's still on. gamePhase isn't saved,
// so this is also how a saved game is known to have finished (G11).
export function gameResult(s) {
  if (!s.allies.some(a => a.status === 'recruited' && s.recruitedAllies.includes(a.id))) return 'lost'
  if (s.enemyMorale <= 0 || s.currentDay >= s.collapseDay) return 'won'
  if (s.totalHeatMines > 0 && s.capturedHeatMines >= s.totalHeatMines) return 'lost'
  return null
}

// Collapse day after a success: earlier, but no nearer than 2 days away, and never later (G10)
function hastenCollapse(s, days) {
  return Math.min(s.collapseDay, Math.max(s.currentDay + 2, s.collapseDay - days))
}

function spawnEnemy(invasionPoint, i) {
  return {
    id: `ev_${Date.now()}_${i}`,
    x: invasionPoint.x + (Math.random() - 0.5) * 60,
    z: invasionPoint.z + (Math.random() - 0.5) * 60,
    targetSettlementId: null,
    status: 'active',
  }
}

// The engine changes the store several times a frame, so writing the save to localStorage
// on every change is slow (P1). Writes are batched instead: at most one every SAVE_INTERVAL,
// plus one straight away when the page is hidden or closed.
const SAVE_INTERVAL = 2000 // ms
function batchedStorage() {
  let pending = null
  let timer = null
  const flush = () => {
    clearTimeout(timer)
    timer = null
    if (!pending) return
    const [name, value] = pending
    pending = null
    if (typeof localStorage === 'undefined') return
    try { localStorage.setItem(name, JSON.stringify(value)) }
    catch (e) { console.warn('Frosthold: could not save', e) }
  }
  // Not in plain Node (headless checks import this file without a browser) (S9)
  const browser = typeof window !== 'undefined'
  if (browser) {
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush()
    })
  }
  return {
    getItem(name) {
      if (typeof localStorage === 'undefined') return null
      const str = localStorage.getItem(name)
      return str ? JSON.parse(str) : null
    },
    setItem(name, value) {
      pending = [name, value]
      if (!timer) timer = setTimeout(flush, SAVE_INTERVAL)
    },
    removeItem(name) {
      pending = null
      clearTimeout(timer)
      timer = null
      if (typeof localStorage !== 'undefined') localStorage.removeItem(name)
    },
  }
}

export const useGameStore = create(
  persist(
    (set, get) => ({
  // World
  worldSeed: INITIAL_SEED,
  terrainType: 'flat', // 'flat' | 'mountains': set by newGame from the options, then fixed for this game. Saves without it are flat
  reportTime: 840, // team sync clock: minutes since midnight (14:00); fires every 120 min

  // Player
  player: {
    name: INITIAL_PLAYER_CHAR.name,
    position: { x: 0, y: 1, z: 22 }, // Start south of centre
    rotation: { y: 0 },
    health: 100,
    travelMode: 'ski',
    inventory: [],
    reputation: 10,
    fuel: 100,
    missiles: 1,
    ammo: 50,
    dynamite: 0,
    activeWeapon: 'missile', // 'missile' | 'gun'
    personalTime: 720, // personal watch: minutes since midnight (12:00)
    vehicle: null,
  },

  // Allies & Settlements
  allies: [],
  settlements: [],
  invasionPoint: null, // { x, z } — coastline point where enemy forces land
  recruitedAllies: [],    // ids of everyone who has joined the team (starting character included)
  sabotagedBuildings: [], // ["settlementId:buildingType", ...]
  abandonedVehicles: [],      // { id, type, x, z, fuel, from }[] — from: the settlement it was taken from
  lostVehicles: [],           // stationKey()s of garages and hangars whose vehicle ran out of fuel or was destroyed

  // Mission
  enemyMorale: 100,       // 100–0; reaching 0 = occupation collapses = win
  collapseDay: 40,         // day on which occupation collapses; shortened by sabotage
  capturedHeatMines: 0,   // enemy-captured heat mines; all captured = lose
  totalHeatMines: 0,       // set by initWorld
  gamePhase: 'menu', // 'menu' | 'playing' | 'won' | 'lost'
  currentDay: 1,
  totalTime: 0, // seconds elapsed

  // Invasion
  enemyVehicles: [],          // { id, x, z, targetSettlementId, status: 'active' }[]
  capturedSettlements: [],    // settlement IDs fully under enemy control
  contestedSettlements: [],   // [{ id, vehicleId, progress }] — under siege; progress = syncs so far
  minesAtDayStart: 0,         // capturedHeatMines when the current day began (stalled-offensive check)
  usedSupplies: [],           // ["characterId:settlementId:buildingType"] resupplied this sync period
  periodStats: { ...NO_STATS }, // what the team did this sync period, for the situation report
  situationReport: null,      // the last sync's report; shown on the Team screen until dismissed
  inCombat: false,            // true while engine is running real-time combat
  pendingSync: false,         // sync queued while in combat

  // UI
  uiMode: 'hub', // 'hub' | 'action' | 'strategy'
  selectedAlly: null,
  activeAllyId: null,       // id of the character being played; null = none deployed
  downReport: null,         // { name, outcome: 'killed'|'captured'|'rescued' } shown on the Team screen
  isPaused: false,

  // Performance tier
  performanceTier: 'high', // 'low' | 'mid' | 'high'

  // Save state
  hasSave: false,

  // Actions
  initWorld() {
    const seed = get().worldSeed
    // Seed terrain noise before any height sampling (settlements, invasion point)
    initTerrain(seed, get().terrainType)
    const { playerChar, allies, settlements } = generateAllies(seed)
    const invasionPoint = findInvasionPoint(seed)
    const startX = invasionPoint.x * 0.5
    const startZ = invasionPoint.z * 0.5
    const totalHeatMines = settlements.filter(s => s.buildings.includes('heat_mine')).length
    const startChar = {
      ...playerChar,
      ...STARTING_KIT,
      position: { x: startX, y: 2, z: startZ },
      rotation: { y: 0 },
      reputation: 10,
      inventory: [],
    }
    set({
      allies: [startChar, ...allies],
      settlements,
      invasionPoint,
      gamePhase: 'playing',
      hasSave: true,
      totalHeatMines,
      enemyMorale: 100,
      collapseDay: 40,
      capturedHeatMines: 0,
      reportTime: 840,
      currentDay: 1,
      totalTime: 0,
      activeAllyId: startChar.id,
      downReport: null,
      selectedAlly: null,
      uiMode: 'hub',
      isPaused: false,
      recruitedAllies: [startChar.id],
      sabotagedBuildings: [],
      abandonedVehicles: [],
      lostVehicles: [],
      enemyVehicles: Array.from({ length: ENEMY_START }, (_, i) => spawnEnemy(invasionPoint, i)),
      capturedSettlements: [],
      contestedSettlements: [],
      minesAtDayStart: 0,
      usedSupplies: [],
      periodStats: { ...NO_STATS },
      situationReport: null,
      inCombat: false,
      pendingSync: false,
      player: { ...startChar },
    })
  },

  continueGame() {
    // Re-seed terrain (lives outside Zustand, not persisted)
    initTerrain(get().worldSeed, get().terrainType)
    const gamePhase = gameResult(get()) ?? 'playing'
    set({ gamePhase, uiMode: 'hub', isPaused: false, inCombat: false, pendingSync: false })
  },

  loadGame(savedState) {
    // Re-seed terrain with the loaded world seed
    initTerrain(savedState.worldSeed, savedState.terrainType)
    set({
      // Older save files don't have these
      usedSupplies: [], periodStats: { ...NO_STATS }, situationReport: null, lostVehicles: [], terrainType: 'flat',
      ...savedState,
      abandonedVehicles: (savedState.abandonedVehicles ?? []).filter(notEmpty),
      gamePhase: gameResult({ ...get(), ...savedState }) ?? 'playing',
      uiMode: 'hub',
      isPaused: false,
      inCombat: false,
      pendingSync: false,
      hasSave: true,
    })
  },

  setGamePhase(phase) { set({ gamePhase: phase }) },

  setUiMode(mode) { set({ uiMode: mode }) },

  togglePause() { set(s => ({ isPaused: !s.isPaused })) },

  updatePlayer(updates) {
    set(s => ({ player: { ...s.player, ...updates } }))
  },

  setTravelMode(mode) {
    set(s => ({ player: { ...s.player, travelMode: mode } }))
  },

  drainFuel(amount) {
    set(s => ({
      player: { ...s.player, fuel: Math.max(0, s.player.fuel - amount) }
    }))
  },

  takeDamage(amount) {
    set(s => {
      const health = Math.max(0, s.player.health - amount)
      return { player: { ...s.player, health } }
    })
    const s = get()
    // Not once the game is over: a hit in the same frame as the winning kill can't undo it
    if (s.gamePhase === 'playing' && s.activeAllyId && s.player.health <= 0) s.characterDown()
  },

  // The active character's health reached 0 (G5): killed, captured or rescued by locals.
  // Leaves nobody deployed; the Team screen shows what happened and the owner picks who's next.
  characterDown(roll = Math.random()) {
    set(s => {
      const me = s.player
      const pos = me.position
      const left = me.vehicle ? leaveVehicle(s) : {}

      const held = se => s.capturedSettlements.includes(se.id)
      const enemyNear = s.enemyVehicles.some(v => Math.hypot(v.x - pos.x, v.z - pos.z) <= CAPTURE_RADIUS)
      const closest = nearest(s.settlements, pos)
      const prison = nearest(s.settlements.filter(se =>
        held(se) && se.buildings.includes('police_station') &&
        !s.sabotagedBuildings.includes(`${se.id}:police_station`)
      ), pos)
      const refuge = nearest(s.settlements.filter(se => !held(se)), pos)

      let outcome
      if (roll < DEATH_CHANCE) outcome = 'killed'
      else if ((enemyNear || (closest && held(closest))) && prison) outcome = 'captured'
      else if (refuge) outcome = 'rescued'
      else outcome = prison ? 'captured' : 'killed'

      const down = { ...me, vehicle: null, travelMode: 'ski', speed: 0 }
      if (outcome === 'killed') {
        Object.assign(down, { status: 'dead', health: 0 })
      } else if (outcome === 'captured') {
        Object.assign(down, {
          status: 'captured', heldAt: prison.id, health: DOWN_HEALTH,
          missiles: 0, ammo: 0, dynamite: 0,
          position: { x: prison.x, y: 2, z: prison.z },
        })
      } else {
        // Frozen until the next sync
        Object.assign(down, {
          health: DOWN_HEALTH,
          personalTime: Math.max(me.personalTime, s.reportTime),
          position: { x: refuge.x, y: 2, z: refuge.z },
        })
      }

      const allies = s.allies.map(a => a.id === s.activeAllyId ? { ...a, ...down } : a)
      const anyoneLeft = allies.some(a => s.recruitedAllies.includes(a.id) && a.status === 'recruited')
      return {
        allies,
        player: down,
        activeAllyId: null,
        ...left,
        downReport: { name: me.name, outcome },
        uiMode: 'hub',
        gamePhase: anyoneLeft ? s.gamePhase : 'lost',
      }
    })
  },

  clearDownReport() { set({ downReport: null }) },
  // The report is kept (the next one compares against it); it's only marked as read
  clearSituationReport() {
    set(s => ({ situationReport: s.situationReport && { ...s.situationReport, seen: true } }))
  },

  recruitAlly(allyId) {
    const s = get()
    const ally = s.allies.find(a => a.id === allyId)
    if (!ally || ally.status !== 'free') return { result: 'invalid' }
    // Someone who turned this character down won't be asked again by them
    if (s.player.refusedBy?.includes(allyId)) return { result: 'refused' }

    const settlement = s.settlements.find(se => se.allyId === allyId)
    if (!settlement) return { result: 'invalid' }
    if (s.capturedSettlements.includes(settlement.id)) return { result: 'captured' }

    // Police station allies are guaranteed; non-police allies require a persuasion roll
    if (!settlement.buildings.includes('police_station')) {
      const rel = s.player.relationships.find(r => r.allyId === allyId)
      const trust = rel?.trust ?? 0
      const chance = trust > 30 ? 0.75 : trust < -30 ? 0.25 : 0.50
      if (Math.random() >= chance) {
        set(s => ({ player: { ...s.player, refusedBy: [...(s.player.refusedBy ?? []), allyId] } }))
        return { result: 'refused' }
      }
    }

    set(s => ({
      // A recruit starts on the recruiter's personal time
      allies: s.allies.map(a => a.id === allyId ? {
        ...a, ...STARTING_KIT, status: 'recruited', personalTime: s.player.personalTime,
        position: { x: a.location.x, y: 2, z: a.location.z }, rotation: { y: 0 },
        reputation: 10, inventory: [],
      } : a),
      recruitedAllies: [...s.recruitedAllies, allyId],
      player: { ...s.player, reputation: s.player.reputation + 5 },
      periodStats: { ...s.periodStats, recruits: s.periodStats.recruits + 1 },
    }))
    return { result: 'success' }
  },

  // First aid at a rest building: an instant health boost, once per sync period
  applyFirstAid() {
    set(s => canFirstAid(s.player, s.reportTime)
      ? { player: { ...s.player, health: Math.min(100, s.player.health + FIRST_AID), firstAidAt: s.reportTime } }
      : {})
  },

  // Building interactions
  // Resting uses up the rest of the period until sync. Recovery scales with the time rested:
  // a full period (REST_FULL_MINS) gives the full amount for the building.
  // Returns false if there's no time left to rest, or in combat (G9: it would freeze the character mid-fight).
  restAtBuilding(rate = 'high') {
    if (get().inCombat || get().reportTime - get().player.personalTime <= 0) return false
    const m = REST_RATE[rate] ?? 1.0
    set(s => {
      const mins = s.reportTime - s.player.personalTime
      if (mins <= 0) return {}
      const f = Math.min(1, mins / REST_FULL_MINS)
      return {
        player: {
          ...s.player,
          health: Math.min(100, s.player.health + Math.round(REST_HEALTH * m * f)),
          personalTime: s.reportTime,
        }
      }
    })
    return true
  },

  // Each character can use each store or magazine once per sync period.
  // Returns false if this character has already used this one.
  resupplyStore(settlementId) {
    const key = supplyKey(get().activeAllyId, settlementId, 'store')
    if (get().usedSupplies.includes(key)) return false
    set(s => ({
      usedSupplies: [...s.usedSupplies, key],
      player: {
        ...s.player, missiles: 1, ammo: Math.min(50, (s.player.ammo ?? 0) + 20),
        // A store also refuels the snowcat or paramotor
        fuel: s.player.vehicle ? 100 : s.player.fuel,
      },
    }))
    return true
  },

  resupplyMagazine(settlementId) {
    const key = supplyKey(get().activeAllyId, settlementId, 'magazine')
    if (get().usedSupplies.includes(key)) return false
    set(s => ({
      usedSupplies: [...s.usedSupplies, key],
      player: { ...s.player, missiles: 1, ammo: 50, dynamite: 1 },
    }))
    return true
  },

  consumeMissile() {
    let had = false
    set(s => {
      if (s.player.missiles <= 0) return {}
      had = true
      return { player: { ...s.player, missiles: 0 } }
    })
    return had
  },

  consumeBullet() {
    let had = false
    set(s => {
      if ((s.player.ammo ?? 0) <= 0) return {}
      had = true
      return { player: { ...s.player, ammo: s.player.ammo - 1 } }
    })
    return had
  },

  switchWeapon() {
    set(s => ({
      player: { ...s.player, activeWeapon: s.player.activeWeapon === 'missile' ? 'gun' : 'missile' }
    }))
  },

  // Garage refuel for the snowcat (the hangar refuels in ascendCableCar)
  refuelVehicle() {
    set(s => ({
      player: { ...s.player, fuel: 100 }
    }))
  },

  // Returns false if this garage's snowcat isn't there, or the character already has a vehicle
  acquireSnowcat(settlementId = null) {
    const s = get()
    if (s.player.vehicle || stationEmpty(s, settlementId, 'snowcat')) return false
    set(s => ({
      player: { ...s.player, travelMode: 'snowcat', fuel: 100, vehicle: 'snowcat', vehicleFrom: settlementId },
    }))
    return true
  },

  // Take off from a hangar, refuelled. A character who already has a paramotor can relaunch it from any
  // hangar (I30). Otherwise returns false if this hangar's isn't there.
  ascendCableCar(settlementId = null) {
    const s = get()
    const hasOne = s.player.vehicle === 'paramotor'
    if (!hasOne && stationEmpty(s, settlementId, 'paramotor')) return false
    // A snowcat is left behind at the hangar rather than lost
    if (s.player.vehicle === 'snowcat') s.abandonVehicle()
    set(s => ({
      player: { ...s.player, travelMode: 'paramotor', vehicle: 'paramotor', fuel: 100,
        vehicleFrom: hasOne ? s.player.vehicleFrom : settlementId },
    }))
    return true
  },

  // Blowing up a factory, or a police station to free its prisoners, needs and uses one dynamite (I51).
  // A factory only hurts the enemy (morale, collapse day) if they hold or besiege it; blowing up a
  // safe one just stops it ever cloning vehicles (I50). Returns false if refused.
  sabotageBuilding(settlementId, buildingType) {
    const key = `${settlementId}:${buildingType}`
    const s0 = get()
    if (s0.gamePhase !== 'playing' || s0.sabotagedBuildings.includes(key)) return false
    const usesDynamite = buildingType === 'synthesis_factory' || buildingType === 'police_station'
    if (usesDynamite && s0.player.dynamite <= 0) return false
    const enemyThere = s0.capturedSettlements.includes(settlementId) ||
      s0.contestedSettlements.some(c => c.id === settlementId)
    // Political pressure gained and days removed per sabotage type
    const SABOTAGE_FX = {
      synthesis_factory: enemyThere ? { morale: 5, days: 3 } : { morale: 0, days: 0 },
    }
    const fx = SABOTAGE_FX[buildingType] ?? { morale: 3, days: 1 }
    set(s => {
      const newSabotaged = [...s.sabotagedBuildings, key]
      const newMorale = Math.max(0, s.enemyMorale - fx.morale)
      const newCollapseDay = fx.days ? hastenCollapse(s, fx.days) : s.collapseDay

      // Police station in captured settlement: free its own officer and any team members held there
      let alliesUpdate = {}
      if (buildingType === 'police_station') {
        const settlement = s.settlements.find(se => se.id === settlementId)
        const freed = s.allies.filter(a => a.status === 'captured' &&
          (a.id === settlement?.allyId || a.heldAt === settlementId))
        if (freed.length > 0) {
          const ids = freed.map(a => a.id)
          const here = { x: settlement.x, y: 2, z: settlement.z }
          alliesUpdate = {
            allies: s.allies.map(a => {
              if (!ids.includes(a.id)) return a
              // A team member keeps their record; a first-time recruit gets the starting kit
              const fresh = s.recruitedAllies.includes(a.id) ? {} : {
                ...STARTING_KIT, rotation: { y: 0 }, reputation: 10, inventory: [],
              }
              // Freed characters carry on from the rescuer's personal time (or their own, if later)
              const personalTime = Math.max(a.personalTime ?? 0, s.player.personalTime)
              return { ...a, ...fresh, status: 'recruited', heldAt: null, position: here, personalTime }
            }),
            recruitedAllies: [...s.recruitedAllies, ...ids.filter(id => !s.recruitedAllies.includes(id))],
          }
        }
      }

      const won = newMorale <= 0
      const playerUpdate = {
        ...s.player,
        reputation: s.player.reputation + 5,
        dynamite: usesDynamite ? s.player.dynamite - 1 : s.player.dynamite,
      }
      return {
        sabotagedBuildings: newSabotaged,
        periodStats: { ...s.periodStats, sabotages: s.periodStats.sabotages + 1 },
        enemyMorale: newMorale,
        collapseDay: newCollapseDay,
        gamePhase: won ? 'won' : s.gamePhase,
        player: playerUpdate,
        ...alliesUpdate,
      }
    })
    return true
  },

  // Save the active character's live copy into their record and load another character.
  // Returns false if the switch isn't allowed.
  switchCharacter(allyId) {
    const s = get()
    if (s.inCombat) return false
    // Land first. Only in the 3D view: on the Team screen a paramotor is just being carried.
    if (s.uiMode === 'action' && s.player.travelMode === 'paramotor' && s.activeAllyId) return false
    const target = s.allies.find(a => a.id === allyId)
    if (!target || target.status !== 'recruited' || !s.recruitedAllies.includes(allyId)) return false
    if (allyId === s.activeAllyId) return true
    const allies = withActive(s.allies, s.activeAllyId, s.player)
    set({
      allies,
      player: { ...allies.find(a => a.id === allyId) },
      activeAllyId: allyId,
    })
    return true
  },

  abandonVehicle() {
    set(s => {
      const type = s.player.vehicle
      // No vehicle to leave, but never stay in a vehicle mode without one
      if (!type) return s.player.travelMode === 'ski' ? {} : { player: { ...s.player, travelMode: 'ski' } }
      return {
        // The vehicle keeps its own fuel for whoever collects it (I40); an empty one is lost
        ...leaveVehicle(s),
        player: { ...s.player, vehicle: null, travelMode: 'ski' },
      }
    })
  },

  // The active character's vehicle was destroyed by the enemy: gone for good (owner, 2026-12-31)
  destroyVehicle() {
    set(s => s.player.vehicle
      ? { ...vehicleLost(s), player: { ...s.player, vehicle: null, travelMode: 'ski' } }
      : {})
  },

  collectVehicle(vehicleId) {
    set(s => {
      if (s.player.vehicle) return {}
      const v = s.abandonedVehicles.find(v => v.id === vehicleId)
      if (!v) return {}
      return {
        abandonedVehicles: s.abandonedVehicles.filter(av => av.id !== vehicleId),
        // Older saves have no fuel on the record: a snowcat came with 50, a paramotor with the collector's
        player: { ...s.player, vehicle: v.type, travelMode: v.type, vehicleFrom: v.from ?? null, fuel: v.fuel ?? (v.type === 'snowcat' ? 50 : s.player.fuel) },
      }
    })
  },

  destroyEnemyVehicle(vehicleId) {
    set(s => {
      // Already gone: a sniped vehicle can be reported twice (C8)
      if (!s.enemyVehicles.some(v => v.id === vehicleId)) return {}
      // Destroying a besieging vehicle breaks the siege and brings collapse closer
      const besieging = s.contestedSettlements.some(c => c.vehicleId === vehicleId)
      const enemyMorale = Math.max(0, s.enemyMorale - KILL_MORALE)
      const won = s.gamePhase === 'playing' && enemyMorale <= 0
      return {
        // A kill that breaks their will wins there and then (I14), leaving the 3D view
        ...(won && { gamePhase: 'won', uiMode: 'hub' }),
        enemyVehicles: s.enemyVehicles.filter(v => v.id !== vehicleId),
        contestedSettlements: s.contestedSettlements.filter(c => c.vehicleId !== vehicleId),
        enemyMorale,
        collapseDay: besieging ? hastenCollapse(s, SIEGE_BROKEN_DAYS) : s.collapseDay,
        player: { ...s.player, reputation: s.player.reputation + 10 },
        periodStats: { ...s.periodStats, kills: s.periodStats.kills + 1 },
      }
    })
  },

  enterCombat() {
    set({ inCombat: true })
  },

  exitCombat() {
    const { pendingSync } = get()
    set({ inCombat: false, pendingSync: false })
    if (pendingSync) {
      // Use setTimeout to avoid calling synchroniseWatches inside a set callback
      setTimeout(() => useGameStore.getState().synchroniseWatches(), 0)
    }
  },

  selectAlly(ally) { set({ selectedAlly: ally }) },

  setPerformanceTier(tier) { set({ performanceTier: tier }) },

  advanceTime(dt) {
    set(s => {
      const total = s.totalTime + dt

      // Personal time advances 1 game-minute per real second (1:1 ratio).
      // advanceTime is only called from the engine, which only runs in action mode,
      // so personal time already only ticks during active play.
      // Update once per real second to avoid mapping the allies array every frame.
      const prevSec = Math.floor(s.totalTime)
      const newSec  = Math.floor(total)
      const minsGained = newSec - prevSec // 0 most frames, 1 once per second

      return {
        totalTime: total,
        player: minsGained > 0
          ? { ...s.player, personalTime: s.player.personalTime + minsGained }
          : s.player,
      }
    })
  },

  // Charge one minute of personal time for entering a building.
  chargeEntryTime() {
    set(s => s.activeAllyId
      ? { player: { ...s.player, personalTime: s.player.personalTime + 1 } }
      : {})
  },

  // Synchronise all watches: fire situation report, auto-rest characters with
  // spare time, snap personal clocks to reportTime, advance team clock +120 min.
  // Also runs the enemy invasion phase.
  synchroniseWatches() {
    const s = get()
    if (s.gamePhase !== 'playing') return // a sync queued in combat, and the game has since ended

    // If combat is active, queue the sync and return; App.jsx fires it on exitCombat
    if (s.inCombat) {
      set({ pendingSync: true })
      return
    }

    const rt = s.reportTime

    // Every watch moves up to the report time. Spare time heals nothing: only a REST tile in a
    // building does (owner decision 2026-11-27; until then spare time healed by location)
    let newAllies = withActive(s.allies, s.activeAllyId, s.player).map(a => ({
      ...a,
      personalTime: Math.max(a.personalTime, rt),
    }))

    // ---- Enemy invasion phase (G8) ----
    const byId = id => s.settlements.find(se => se.id === id)
    const alive = new Set(s.enemyVehicles.filter(v => v.status === 'active').map(v => v.id))
    let capturedSettlements = [...s.capturedSettlements]
    let contestedSettlements = []

    // 1. Sieges advance; a settlement is captured once its siege has lasted long enough.
    //    A siege whose vehicle was destroyed is already gone (destroyEnemyVehicle).
    const besiegersDone = new Set()
    for (const c of s.contestedSettlements) {
      if (!alive.has(c.vehicleId) || capturedSettlements.includes(c.id)) continue
      const progress = (c.progress ?? 0) + 1
      if (progress < siegeNeed(byId(c.id))) {
        contestedSettlements.push({ ...c, progress })
        continue
      }
      capturedSettlements.push(c.id)
      besiegersDone.add(c.vehicleId)
      // If this settlement has a police station, capture the ally inside
      const se = byId(c.id)
      if (se?.buildings.includes('police_station') && se.allyId) {
        newAllies = newAllies.map(a =>
          a.id === se.allyId && a.status === 'free' ? { ...a, status: 'captured' } : a
        )
      }
    }

    // 2. Reinforcements. The enemy keeps a force that grows on a timetable; anything
    //    below it (including destroyed vehicles) is replaced from the invasion point,
    //    one per sync. Captured, unsabotaged factories add clones on top, up to the cap.
    let enemyVehicles = s.enemyVehicles.filter(v => v.status === 'active')
    const syncsSoFar = Math.round((rt - 840) / 120)
    if (s.invasionPoint && enemyVehicles.length < enemyTargetForce(syncsSoFar)) {
      enemyVehicles.push(spawnEnemy(s.invasionPoint, 0))
    }
    for (const id of capturedSettlements.filter(id => !s.capturedSettlements.includes(id))) {
      const se = byId(id)
      if (se?.buildings.includes('synthesis_factory') && !s.sabotagedBuildings.includes(`${id}:synthesis_factory`)
          && enemyVehicles.length < ENEMY_CAP) {
        enemyVehicles.push({ id: `clone_${id}_${Date.now()}`, x: se.x, z: se.z, targetSettlementId: null, status: 'active' })
      }
    }

    // 3. Front line: each free vehicle heads for the nearest resistance settlement that no
    //    other vehicle is besieging or heading for, and starts a siege when it arrives.
    const besieging = new Set(contestedSettlements.map(c => c.vehicleId))
    const claimed = new Set(contestedSettlements.map(c => c.id))
    enemyVehicles = enemyVehicles.map(v => {
      if (besieging.has(v.id)) return v
      let target = null, dist = Infinity
      for (const se of s.settlements) {
        if (capturedSettlements.includes(se.id) || claimed.has(se.id)) continue
        const d = Math.hypot(se.x - v.x, se.z - v.z)
        if (d < dist) { dist = d; target = se }
      }
      if (!target) return v
      claimed.add(target.id)
      if (dist <= ENEMY_MOVE) {
        contestedSettlements.push({ id: target.id, vehicleId: v.id, progress: 0 })
        return { ...v, x: target.x, z: target.z, targetSettlementId: target.id }
      }
      const r = ENEMY_MOVE / dist
      return { ...v, x: v.x + (target.x - v.x) * r, z: v.z + (target.z - v.z) * r, targetSettlementId: target.id }
    })

    // 4. Heat mines lost this sync: each raises enemy morale and delays collapse
    const isHeatMine = id => s.settlements.find(se => se.id === id)?.buildings.includes('heat_mine')
    const capturedHeatMines = capturedSettlements.filter(isHeatMine).length
    const minesLost = Math.max(0, capturedHeatMines - s.capturedHeatMines)
    let enemyMorale = Math.min(100, s.enemyMorale + minesLost * MINE_LOST_MORALE)
    const collapseDay = s.collapseDay + minesLost * MINE_LOST_DAYS

    // 5. Stalled offensive: a whole day without taking a heat mine lowers enemy morale
    //    (counted on the first sync of the new day, before that sync's captures)
    const currentDay = Math.floor(rt / 1440) + 1
    let minesAtDayStart = s.minesAtDayStart ?? 0
    if (currentDay > s.currentDay) {
      if (s.capturedHeatMines <= minesAtDayStart) enemyMorale = Math.max(0, enemyMorale - STALL_MORALE)
      minesAtDayStart = s.capturedHeatMines
    }

    // 6. Win / lose conditions. The day comes from the team clock (minutes since day 1 00:00).
    const result = gameResult({ ...s, allies: newAllies, enemyMorale, currentDay, collapseDay, capturedHeatMines })

    // 7. Situation report: where things stand, and what changed since the last report
    const prev = s.situationReport
    const team = newAllies.filter(a => s.recruitedAllies.includes(a.id))
    const situationReport = {
      day: currentDay,
      time: rt,
      enemy: {
        morale: enemyMorale,
        moraleChange: enemyMorale - (prev?.enemy.morale ?? 100),
        vehicles: enemyVehicles.length,
        vehicleChange: enemyVehicles.length - (prev?.enemy.vehicles ?? ENEMY_START),
        sieges: contestedSettlements.length,
        newSieges: contestedSettlements.filter(c => !s.contestedSettlements.some(o => o.id === c.id)).length,
        captured: capturedSettlements.length - s.capturedSettlements.length,
        minesLost,
        minesHeld: capturedHeatMines,
        totalMines: s.totalHeatMines,
        officersCaptured: newAllies.filter(a => a.status === 'captured').length
          - withActive(s.allies, s.activeAllyId, s.player).filter(a => a.status === 'captured').length,
      },
      friendly: {
        settlementsHeld: s.settlements.length - capturedSettlements.length,
        totalSettlements: s.settlements.length,
        collapseDay,
        collapseChange: collapseDay - (prev?.friendly.collapseDay ?? 40),
        ...s.periodStats,
        teamFree: team.filter(a => a.status === 'recruited').length,
        teamWounded: team.filter(a => a.status === 'recruited' && (a.health ?? 100) < 50).length,
        teamCaptured: team.filter(a => a.status === 'captured').length,
        teamKilled: team.filter(a => a.status === 'dead').length,
      },
    }

    set({
      reportTime: rt + 120,
      currentDay,
      capturedHeatMines,
      enemyMorale,
      collapseDay,
      player: s.activeAllyId ? { ...newAllies.find(a => a.id === s.activeAllyId) } : s.player,
      allies: newAllies,
      gamePhase: result ?? s.gamePhase,
      enemyVehicles,
      capturedSettlements,
      contestedSettlements,
      minesAtDayStart,
      pendingSync: false,
      usedSupplies: [],
      periodStats: { ...NO_STATS },
      situationReport,
    })
  },

  newGame(seed) {
    const newSeed = seed ?? Math.floor(Math.random() * 100000)
    const pc = generatePlayerCharacter(newSeed)
    set({
      worldSeed: newSeed,
      terrainType: useSettings.getState().terrain,
      reportTime: 840,
      player: {
        name: pc.name,
        position: { x: 0, y: 1, z: 22 },
        rotation: { y: 0 },
        health: 100,
        travelMode: 'ski',
        inventory: [],
        reputation: 10,
        fuel: 100,
        missiles: 1,
        dynamite: 0,
        personalTime: 720,
        vehicle: null,
      },
      allies: [],
      settlements: [],
      recruitedAllies: [],
      sabotagedBuildings: [],
      abandonedVehicles: [],
      lostVehicles: [],
      gamePhase: 'loading',
      currentDay: 1,
      totalTime: 0,
      uiMode: 'hub',
      selectedAlly: null,
      activeAllyId: null,
      downReport: null,
      enemyMorale: 100,
      collapseDay: 40,
      capturedHeatMines: 0,
      totalHeatMines: 0,
      isPaused: false,
      enemyVehicles: [],
      capturedSettlements: [],
      contestedSettlements: [],
      minesAtDayStart: 0,
      inCombat: false,
      pendingSync: false,
    })
    // initWorld sets gamePhase:'playing' with the correct start position
    useGameStore.getState().initWorld()
  },
    }),
    {
      name: 'frosthold-save',
      storage: batchedStorage(),
      // v2: independent characters (G4). v3: sieges and enemy pace (G8).
      // Older saves aren't converted; they're dropped.
      version: 3,
      migrate: () => ({}),
      merge: (saved, current) => ({
        ...current, ...saved,
        abandonedVehicles: (saved?.abandonedVehicles ?? current.abandonedVehicles).filter(notEmpty),
      }),
      partialize: (s) => ({
        worldSeed:            s.worldSeed,
        terrainType:          s.terrainType,
        reportTime:           s.reportTime,
        player:               s.player, // missiles & dynamite live inside player
        allies:               s.allies,
        settlements:          s.settlements,
        invasionPoint:        s.invasionPoint,
        recruitedAllies:      s.recruitedAllies,
        sabotagedBuildings:   s.sabotagedBuildings,
        abandonedVehicles:    s.abandonedVehicles,
        lostVehicles:         s.lostVehicles,
        enemyVehicles:        s.enemyVehicles,
        capturedSettlements:  s.capturedSettlements,
        contestedSettlements: s.contestedSettlements,
        minesAtDayStart:      s.minesAtDayStart,
        usedSupplies:         s.usedSupplies,
        periodStats:          s.periodStats,
        situationReport:      s.situationReport,
        enemyMorale:          s.enemyMorale,
        collapseDay:          s.collapseDay,
        capturedHeatMines:    s.capturedHeatMines,
        totalHeatMines:       s.totalHeatMines,
        currentDay:           s.currentDay,
        totalTime:            s.totalTime,
        activeAllyId:         s.activeAllyId,
        downReport:           s.downReport,
        performanceTier:      s.performanceTier,
        hasSave:              s.hasSave,
      }),
    }
  )
)
