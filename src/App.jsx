import React, { useEffect, useRef, useState } from 'react'
import { useGameStore, withActive, gameResult } from './store/gameStore.js'
import { useOrientation } from './hooks/useOrientation.js'
import { useGyroscope } from './hooks/useGyroscope.js'
import { isTouchDevice, isIOS, lockLandscape } from './hooks/landscapeLock.js'
import { GameEngine, detectPerformanceTier } from './game/engine.js'
import { AudioManager } from './game/audio.js'
import { HUD } from './ui/HUD.jsx'
import { FpsCounter } from './ui/FpsCounter.jsx'
import { StrategyMap } from './ui/StrategyMap.jsx'
import { AllyPanel } from './ui/AllyPanel.jsx'
import { AllyProfile } from './ui/AllyProfile.jsx'
import { PauseMenu } from './ui/PauseMenu.jsx'
import { Guide } from './ui/Guide.jsx'
import { Options } from './ui/Options.jsx'
import { useSettings } from './store/settingsStore.js'
import { SnowcatIcon } from './ui/SnowcatIcon.jsx'
import { safeLeft, safeRight, safeTop, safeBottom } from './ui/safeArea.js'
import { BUILD_LABEL } from './buildInfo.js'

// The whole game is landscape (owner, 2026-12-10). A phone or tablet held upright gets a
// full-screen prompt to turn it; desktops (fine pointer) are never blocked, whatever the window shape.
// Starting or resuming play also asks for full screen + a landscape lock where allowed (lockLandscape).

export default function App() {
  const orientation = useOrientation()
  const needsRotate = orientation === 'portrait' && isTouchDevice()
  return (
    <>
      <Game needsRotate={needsRotate} />
      {needsRotate && <RotatePrompt />}
    </>
  )
}

// What the 3D world shows of the war at each settlement (N9): engine.setSettlementStatus
function settlementStatus(s) {
  return {
    captured: s.capturedSettlements,
    contested: s.contestedSettlements.map(c => c.id),
    sabotaged: s.sabotagedBuildings,
  }
}

function Game({ needsRotate }) {
  const canvasRef = useRef(null)
  const engineRef = useRef(null)
  const audioRef  = useRef(null)
  const soundStyle = useSettings(s => s.soundStyle)
  const [showOptions, setShowOptions] = useState(false)
  // One AudioManager per App mount, made on first need (game start or the Options test buttons)
  const getAudio = () => audioRef.current ?? (audioRef.current = new AudioManager(useSettings.getState().soundStyle))
  // Tilt readings go straight to the engine (no App re-render per reading, P12), while
  // tilt steering is on, the sensor is live and the scope isn't up
  const tiltLiveRef = useRef(false)
  const gyro = useGyroscope((gamma, beta) => { if (tiltLiveRef.current) engineRef.current?.setGyroInput(gamma, beta) })

  const gamePhase = useGameStore(s => s.gamePhase)
  const uiMode = useGameStore(s => s.uiMode)
  const isPaused = useGameStore(s => s.isPaused)
  const worldSeed = useGameStore(s => s.worldSeed)
  const terrainType = useGameStore(s => s.terrainType)
  const selectedAlly = useGameStore(s => s.selectedAlly)
  const activeAllyId = useGameStore(s => s.activeAllyId)

  const continueGame  = useGameStore(s => s.continueGame)
  // Only the title screen needs this: is there an unfinished game to continue?
  const canContinue   = useGameStore(s => s.gamePhase === 'menu' && s.hasSave && !gameResult(s))
  const setUiMode = useGameStore(s => s.setUiMode)
  const setPerformanceTier = useGameStore(s => s.setPerformanceTier)
  const updatePlayer = useGameStore(s => s.updatePlayer)
  const allies = useGameStore(s => s.allies)
  const settlements = useGameStore(s => s.settlements)
  const drainFuel = useGameStore(s => s.drainFuel)
  const advanceTime           = useGameStore(s => s.advanceTime)
  const chargeEntryTime       = useGameStore(s => s.chargeEntryTime)
  const synchroniseWatches    = useGameStore(s => s.synchroniseWatches)
  const switchCharacter       = useGameStore(s => s.switchCharacter)
  const takeDamage            = useGameStore(s => s.takeDamage)
  const abandonVehicle        = useGameStore(s => s.abandonVehicle)
  const abandonedVehicles     = useGameStore(s => s.abandonedVehicles)
  const enemyVehicles         = useGameStore(s => s.enemyVehicles)
  const capturedSettlements   = useGameStore(s => s.capturedSettlements)
  const contestedSettlements  = useGameStore(s => s.contestedSettlements)
  const sabotagedBuildings    = useGameStore(s => s.sabotagedBuildings)
  const inCombat              = useGameStore(s => s.inCombat)
  const enterCombat           = useGameStore(s => s.enterCombat)
  const exitCombat            = useGameStore(s => s.exitCombat)
  const destroyEnemyVehicle   = useGameStore(s => s.destroyEnemyVehicle)
  const loadGame              = useGameStore(s => s.loadGame)
  const consumeMissile        = useGameStore(s => s.consumeMissile)
  const consumeBullet         = useGameStore(s => s.consumeBullet)
  const switchWeapon          = useGameStore(s => s.switchWeapon)
  const activeWeapon          = useGameStore(s => s.player.activeWeapon)

  const [retreatFlash, setRetreatFlash] = useState(false)
  const [fuelFlash, setFuelFlash] = useState(null)   // the vehicle just lost to an empty tank
  const [leaveBlocked, setLeaveBlocked] = useState(null) // why the 3D view can't be left: 'LAND FIRST' or in combat
  const [nearSettlement, setNearSettlement] = useState(null)
  const [gyroEnabled, setGyroEnabled] = useState(true)
  const [terrainDebug, setTerrainDebug] = useState(null)
  const [engineKey, setEngineKey] = useState(0)  // bumped to rebuild the engine on a fresh canvas
  const fov = useSettings(s => s.fov)               // field of view (Options screen), applied live
  useEffect(() => { engineRef.current?.setViewWidth(fov) }, [fov])
  const showFps = useSettings(s => s.showFps)
  const [showDebug, setShowDebug] = useState(false)
  const showDebugRef = useRef(false)  // read by the per-frame engine bridge
  const [enemyBearing, setEnemyBearing] = useState(null)
  const enemyBearingRef = useRef(null)
  // Ally roster / profile navigation (null = roster, allyId string or 'player-char' = profile)
  const [profileAllyId, setProfileAllyId] = useState(undefined)
  // Snipe mode: { buildingType, coverHp } | null
  const [snipeState, setSnipeState] = useState(null)
  const snipeStateRef = useRef(null)
  const [snipeFlash, setSnipeFlash] = useState(null)
  // Ref to GunSight's fireWithEffect so keyboard Space key triggers visual
  const gunSightFireRef = useRef(null)


  // Keep snipeStateRef in sync for keyboard handler (avoids stale closure)
  useEffect(() => { snipeStateRef.current = snipeState }, [snipeState])
  useEffect(() => { showDebugRef.current = showDebug }, [showDebug])

  // Detect performance tier on mount
  useEffect(() => {
    const tier = detectPerformanceTier()
    setPerformanceTier(tier)
  }, [setPerformanceTier])

  // Turning a phone upright in the 3D view pauses the game (the rotate prompt covers it); the
  // pause menu's RESUME carries on once it's sideways again. Turning no longer leaves the 3D view (I21).
  useEffect(() => {
    const s = useGameStore.getState()
    if (needsRotate && s.gamePhase === 'playing' && s.uiMode === 'action' && !s.isPaused) s.togglePause()
  }, [needsRotate])

  // When coming in from action: charge entry time and jump straight to current character's profile.
  // Exception: if the active character has overrun the sync period, go to the strategy hub
  // instead so no further actions can be taken until the team syncs.
  const prevUiMode = useRef(null)
  useEffect(() => {
    // Going into the 3D view at a settlement: start a little way out, facing away (not when sniping)
    if (prevUiMode.current && prevUiMode.current !== 'action' && uiMode === 'action' && !snipeState) {
      engineRef.current?.leaveSettlement()
    }
    // Any other way out of the 3D view (scope, crash, cover lost, character down) ends a fight as
    // a retreat, so the Team screen is never left in combat with SYNC only queued (G9)
    if (prevUiMode.current === 'action' && uiMode !== 'action' && useGameStore.getState().inCombat) {
      engineRef.current?.endCombat()
    }
    if (prevUiMode.current === 'action' && uiMode === 'hub' && gamePhase === 'playing') {
      if (nearSettlement) chargeEntryTime()
      const { activeAllyId, player, reportTime } = useGameStore.getState()
      const overrun = (player.personalTime ?? 720) >= reportTime
      setProfileAllyId(overrun || !activeAllyId ? undefined : activeAllyId)
    }
    prevUiMode.current = uiMode
  }, [uiMode]) // eslint-disable-line

  // Out of play (title or end screen): App stays mounted, so clear what belonged to
  // that game before another starts (G12), and stop its sound
  useEffect(() => {
    if (gamePhase === 'playing') return
    setNearSettlement(null)
    setProfileAllyId(undefined)
    setSnipeState(null)
    setSnipeFlash(null)
    setRetreatFlash(false)
    audioRef.current?.suspend()
  }, [gamePhase])

  // Initialize Three.js engine when canvas is ready and game starts
  useEffect(() => {
    if (gamePhase !== 'playing' || !canvasRef.current) return

    const canvas = canvasRef.current
    const tier = detectPerformanceTier()

    // Re-init the shared AudioManager on each game start
    getAudio().init()

    const { player } = useGameStore.getState()
    const engine = new GameEngine(canvas, worldSeed, tier, { x: player.position.x, z: player.position.z }, audioRef.current, terrainType)
    engineRef.current = engine
    engine.setViewWidth(useSettings.getState().fov)

    // Combat event handler
    engine.onCombatEvent = ({ type, vehicleId, damage, mode, destroyed }) => {
      if (type === 'enter') {
        enterCombat()
      } else if (type === 'vehicleDestroyed') {
        destroyEnemyVehicle(vehicleId)
      } else if (type === 'exit') {
        exitCombat()
        if (destroyed) destroyEnemyVehicle(vehicleId)
      } else if (type === 'retreat') {
        exitCombat()
        setRetreatFlash(true)
        setTimeout(() => setRetreatFlash(false), 2500)
      } else if (type === 'playerHit') {
        // The snowcat first: if the hit also brings the character down, no wreck is left to collect
        if (mode === 'snowcat') useGameStore.getState().destroyVehicle()
        takeDamage(damage)
      } else if (type === 'snipeEnemyFire') {
        // Enemy fires back at sniper — reduce cover HP
        const current = snipeStateRef.current
        if (!current) return
        const hp = current.coverHp - 1
        if (hp <= 0) {
          engine.exitSnipeMode()
          setSnipeState(null)
          setSnipeFlash(null)
          takeDamage(25)
          setUiMode('hub')
        } else {
          setSnipeState({ ...current, coverHp: hp })
        }
      }
    }

    // Bridge engine updates → Zustand store
    engine.onUpdate = ({ position, rotation, speed, fuelDrain, landingDamage, landed, collisionDamage, buildingCrash, nearSettlement, combatEnemies, dt, debug }) => {
      updatePlayer({ position, rotation, speed })

      // Compute enemy bearing for HUD directional lights
      if (combatEnemies && combatEnemies.length > 0) {
        const nearest = combatEnemies.reduce((best, e) => {
          const d = Math.hypot(e.x - position.x, e.z - position.z)
          return d < Math.hypot(best.x - position.x, best.z - position.z) ? e : best
        })
        const fwdX = -Math.sin(rotation.y), fwdZ = -Math.cos(rotation.y)
        const dx = nearest.x - position.x, dz = nearest.z - position.z
        const ang = Math.atan2(fwdX * dz - fwdZ * dx, fwdX * dx + fwdZ * dz)
        const newBearing = (Math.abs(ang) < Math.PI / 4 || Math.abs(ang) > 3 * Math.PI / 4)
          ? 'both' : ang < 0 ? 'left' : 'right'
        if (newBearing !== enemyBearingRef.current) {
          enemyBearingRef.current = newBearing
          setEnemyBearing(newBearing)
        }
      } else if (enemyBearingRef.current !== null) {
        enemyBearingRef.current = null
        setEnemyBearing(null)
      }
      if (fuelDrain > 0) {
        drainFuel(fuelDrain)
        const { player: p } = useGameStore.getState()
        if (p.fuel <= 0 && (p.travelMode === 'snowcat' || p.travelMode === 'paramotor')) {
          const lost = p.travelMode
          abandonVehicle()   // empty, so it's gone rather than left behind
          setFuelFlash(lost)
          setTimeout(() => setFuelFlash(null), 3000)
        }
      }
      if (landingDamage > 0) takeDamage(landingDamage)
      if (landed) abandonVehicle()
      if (collisionDamage > 0) takeDamage(collisionDamage)
      if (buildingCrash) {
        if (useGameStore.getState().player.vehicle) abandonVehicle()
        setUiMode('hub')
      }
      advanceTime(dt)
      // G9: the watch ran out mid-fight. The character can't act past the sync time and the sync
      // waits for the fight to end, so retreat (the vehicles survive) and go to the Team screen.
      {
        const s = useGameStore.getState()
        if (s.inCombat && s.player.personalTime >= s.reportTime) {
          engine.endCombat()
          if (snipeStateRef.current) { engine.exitSnipeMode(); setSnipeState(null); setSnipeFlash(null) }
          setUiMode('hub')
          return
        }
      }
      setNearSettlement(nearSettlement ?? null)
      // A new object each frame re-renders all of App, so only while the debug readout is on (P2)
      if (showDebugRef.current) setTerrainDebug(debug ?? null)
    }

    engine.start()
    // Sync initial state — these effects won't re-fire because the values
    // haven't changed since the engine didn't exist yet.
    const { isPaused: paused, uiMode: mode, player: currentPlayer } = useGameStore.getState()
    engine.setTravelMode(currentPlayer.travelMode)
    // init() above woke the sound (it must, from the tap that started the game); keep it quiet
    // until the 3D view shows, or PLAY AGAIN plays the last game's loops on the Team screen (I47)
    if (paused || mode !== 'action') { engine.pause(); audioRef.current?.suspend() }

    // Place settlement buildings at ally locations
    const { settlements: currentSettlements, enemyVehicles: currentEnemies, abandonedVehicles: currentAbandoned } = useGameStore.getState()
    if (currentSettlements.length > 0) engine.setSettlements(currentSettlements)
    engine.setSettlementStatus(settlementStatus(useGameStore.getState()))
    // Vehicles too: after Continue they haven't changed, so their effects below don't fire
    engine.setEnemyVehicles(currentEnemies, useGameStore.getState().reportTime)
    engine.setAbandonedVehicles(currentAbandoned)

    return () => {
      engine.dispose()
      engineRef.current = null
    }
  }, [gamePhase, worldSeed, terrainType, engineKey]) // eslint-disable-line

  // Pause engine whenever not in action mode
  useEffect(() => {
    if (!engineRef.current) return
    if (isPaused || uiMode !== 'action') {
      engineRef.current.pause()
      audioRef.current?.suspend()
    } else {
      // Graphics lost while away (seen as a grey 3D view): start the engine again
      if (engineRef.current.isContextLost()) { setEngineKey(k => k + 1); return }
      engineRef.current.resume()
      audioRef.current?.resume()
    }
  }, [isPaused, uiMode])

  // Back to a phone app that dropped its graphics while the 3D view was showing: rebuild
  useEffect(() => {
    function onVisible() {
      const { uiMode, isPaused } = useGameStore.getState()
      // No game sound while the app is in the background (it used to keep playing)
      if (document.visibilityState === 'hidden') { audioRef.current?.suspend(); return }
      if (uiMode === 'action' && !isPaused) audioRef.current?.resume()
      if (document.visibilityState === 'visible' && uiMode === 'action' && !isPaused &&
          engineRef.current?.isContextLost()) setEngineKey(k => k + 1)
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [])

  // Sound style from the Options screen
  useEffect(() => { audioRef.current?.setStyle(soundStyle) }, [soundStyle])

  // Start/stop combat buzz
  useEffect(() => {
    if (inCombat) audioRef.current?.startCombatBuzz()
    else audioRef.current?.stopCombatBuzz()
  }, [inCombat])

  // Sync abandoned vehicles to engine
  useEffect(() => {
    engineRef.current?.setAbandonedVehicles(abandonedVehicles)
  }, [abandonedVehicles])

  // Sync enemy vehicles to engine
  useEffect(() => {
    engineRef.current?.setEnemyVehicles(enemyVehicles, useGameStore.getState().reportTime)
  }, [enemyVehicles])

  // Flags over held and besieged settlements, burnt sabotaged buildings (N9)
  useEffect(() => {
    engineRef.current?.setSettlementStatus(settlementStatus(useGameStore.getState()))
  }, [capturedSettlements, contestedSettlements, sabotagedBuildings])

  // Sync travel mode to engine when changed from store (garage/cable car)
  const storeTravelMode = useGameStore(s => s.player.travelMode)
  useEffect(() => {
    engineRef.current?.setTravelMode(storeTravelMode)
  }, [storeTravelMode])

  // Tilt steering only when enabled, never in snipe mode; level the controls when it stops
  useEffect(() => {
    tiltLiveRef.current = gyro.active && gyroEnabled && !snipeState
    if (!tiltLiveRef.current) engineRef.current?.setGyroInput(0, 0)
  }, [gyro.active, gyroEnabled, snipeState])

  // Active character went down (killed, captured or rescued): stop combat and sniping,
  // and show the Team screen so the owner can pick who to play next.
  useEffect(() => {
    if (activeAllyId !== null || gamePhase !== 'playing') return
    engineRef.current?.endCombat()
    if (snipeStateRef.current) {
      engineRef.current?.exitSnipeMode()
      setSnipeState(null)
      setSnipeFlash(null)
    }
    setProfileAllyId(undefined)
  }, [activeAllyId]) // eslint-disable-line

  // Leave the 3D view for the Team screen: not while flying (land first) or in combat (G9: get
  // clear, 250 m from every enemy, or win; the watch running out retreats automatically, see onUpdate)
  function leaveAction() {
    const { player, inCombat } = useGameStore.getState()
    const why = player.travelMode === 'paramotor' ? 'LAND FIRST' : inCombat ? 'IN COMBAT — GET CLEAR' : null
    if (why) {
      setLeaveBlocked(why)
      setTimeout(() => setLeaveBlocked(null), 2000)
      return
    }
    setUiMode('hub')
  }

  // Back into the 3D view: needs a deployed character who isn't frozen
  function canEnterAction() {
    const { activeAllyId, player, reportTime } = useGameStore.getState()
    return !!activeAllyId && (player.personalTime ?? 720) < reportTime
  }

  // The full-screen sync report is up until CONTINUE is pressed
  function reportOpen() {
    const r = useGameStore.getState().situationReport
    return !!r && !r.seen
  }

  // Picking a character on the Team screen switches to them and opens their profile.
  // If the switch is refused (in combat) the profile opens view-only.
  function handleSelectCharacter(id) {
    const before = useGameStore.getState().activeAllyId
    if (id !== before && switchCharacter(id)) {
      const p = useGameStore.getState().player
      engineRef.current?.placePlayer({
        x: p.position.x, z: p.position.z,
        rotationY: p.rotation?.y ?? 0, travelMode: p.travelMode,
      })
    }
    // The engine only reports the settlement while the 3D view runs; work it out here (same 8 m
    // radius) so the profile has the right buildings after a switch, CONTINUE or LOAD FILE (I20).
    const { activeAllyId, player: p, settlements } = useGameStore.getState()
    if (id === activeAllyId) {
      const here = settlements.find(s => Math.hypot(s.x - p.position.x, s.z - p.position.z) < 8)
      setNearSettlement(here ? { settlementId: here.id, allyId: here.allyId, x: here.x, z: here.z } : null)
    }
    setProfileAllyId(id)
  }

  // Where the enemy vehicles are in the 3D world, for the minimap (N14)
  function getEnemyPositions() {
    return engineRef.current?.enemyPositions?.() ?? []
  }

  function handleSnipe({ buildingType, x, z }) {
    if (!canEnterAction()) return   // not once the watch has run out (I3)
    const height = 8
    const range  = buildingType === 'church' ? 600 : 300
    engineRef.current?.enterSnipeMode(x, z, height, range)
    setSnipeState({ buildingType, coverHp: 5 })
    setSnipeFlash(null)
    setProfileAllyId(undefined)
    setUiMode('action')
  }

  function handleExitSnipe() {
    engineRef.current?.exitSnipeMode()
    setSnipeState(null)
    setSnipeFlash(null)
    setUiMode('hub')
  }

  function handleSnipeFire() {
    const weapon = useGameStore.getState().player.activeWeapon ?? 'missile'
    let canFire = false
    if (weapon === 'gun') canFire = consumeBullet()
    else canFire = consumeMissile()

    if (!canFire) {
      setSnipeFlash(weapon === 'gun' ? 'NO AMMO' : 'NO MISSILE')
      setTimeout(() => setSnipeFlash(null), 1500)
      return
    }
    // Play fire sound immediately (before result so it always fires)
    if (weapon === 'gun') audioRef.current?.playGunShot()
    else audioRef.current?.playMissileLaunch()

    const result = engineRef.current?.snipeFire(weapon)
    if (!result || !result.hit) {
      if (weapon === 'gun') audioRef.current?.playRicochet()
      setSnipeFlash('MISSED')
      setTimeout(() => setSnipeFlash(null), 1000)
      return
    }
    if (result.destroyed) {
      destroyEnemyVehicle(result.vehicleId)
      setSnipeFlash('ENEMY DESTROYED!')
      setTimeout(() => setSnipeFlash(null), 2500)
    } else {
      setSnipeFlash(`HIT — ${result.hits}/5`)
      setTimeout(() => setSnipeFlash(null), 1200)
    }
  }

  // Keyboard: Tab = strategy hub, Esc = strategy hub, Space = fire in combat / snipe
  useEffect(() => {
    function handleKey(e) {
      // Only in play: the title, end screens and Options page keep normal keys (Tab moves focus) (I46)
      if (gamePhase !== 'playing' || showOptions) return
      if (e.code === 'Tab') {
        e.preventDefault()
        if (snipeStateRef.current) handleExitSnipe() // as Esc and E do (I41)
        else if (uiMode === 'action') leaveAction()
        else if (uiMode === 'hub' && canEnterAction() && !reportOpen()) setUiMode('action') // not from the map (I2), nor past the report
      }
      if (e.code === 'Escape' && uiMode === 'action') {
        if (snipeStateRef.current) handleExitSnipe()
        else leaveAction()
      }
      if (e.code === 'KeyE') {
        if (snipeStateRef.current) handleExitSnipe()
        else if (uiMode === 'action') leaveAction()
      }
      if (e.code === 'Space' && uiMode === 'action') {
        e.preventDefault()
        if (e.repeat) return // one shot per press (C13)
        if (snipeStateRef.current) {
          if (gunSightFireRef.current) gunSightFireRef.current()
          else handleSnipeFire()
        } else {
          const weapon = useGameStore.getState().player.activeWeapon ?? 'missile'
          engineRef.current?.tryFire(weapon, weapon === 'gun' ? consumeBullet : consumeMissile)
        }
      }
      if (e.code === 'KeyG' && uiMode === 'action') {
        e.preventDefault()
        switchWeapon()
      }
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [uiMode, setUiMode, gamePhase, showOptions])

  const lookRef = useRef({ id: null, x: 0, y: 0, moved: 0 })   // the finger or mouse looking around, see below

  // Let go of the mouse pointer outside the 3D view. While locked, every click goes to the 3D canvas
  // even when it's hidden, so nothing on the map could be selected. The lock can also arrive late,
  // just after leaving, hence the listener.
  const needsPointer = uiMode !== 'action' || isPaused || gamePhase !== 'playing'
  useEffect(() => {
    if (!needsPointer) return
    lookRef.current.id = null   // a drag still held when leaving is over (its release may never reach the canvas)
    const release = () => { if (document.pointerLockElement) document.exitPointerLock?.() }
    release()
    document.addEventListener('pointerlockchange', release)
    return () => document.removeEventListener('pointerlockchange', release)
  }, [needsPointer])

  // Hold and drag on the 3D view to look around; the character keeps its heading, and the view
  // comes back to the front on letting go. Only the canvas listens, so the buttons work as before.
  const LOOK_DRAG_PX = 6, LOOK_SPEED = 0.006   // radians per pixel: a third of a turn in about 350 px
  function handleLookStart(e) {
    if (lookRef.current.id !== null || e.button !== 0) return
    lookRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: 0 }
    // Keeps the drag going over buttons (a locked mouse can't leave the canvas anyway)
    if (!document.pointerLockElement) e.currentTarget.setPointerCapture(e.pointerId)
  }
  function handleLookMove(e) {
    const l = lookRef.current
    if (e.pointerId !== l.id) return
    const locked = !!document.pointerLockElement   // then only the movement is reported
    if (e.buttons === 0 && !locked) { handleLookEnd(e); return }   // let go outside the window
    const dx = locked ? e.movementX : e.clientX - l.x, dy = locked ? e.movementY : e.clientY - l.y
    l.x = e.clientX; l.y = e.clientY
    l.moved += Math.hypot(dx, dy)
    engineRef.current?.look(dx * LOOK_SPEED, dy * LOOK_SPEED)
  }
  function handleLookEnd(e) {
    if (e.pointerId !== lookRef.current.id) return
    lookRef.current.id = null
    engineRef.current?.endLook()
  }

  // Click canvas to lock pointer (mouse look; a finger tap must not lock it)
  function handleCanvasClick() {
    if (lookRef.current.moved > LOOK_DRAG_PX) return   // that was looking around, not a click
    if (uiMode === 'action' && canvasRef.current && !isTouchDevice() && !document.pointerLockElement) {
      canvasRef.current.requestPointerLock?.()
    }
  }

  function handleSaveGame() {
    const s = useGameStore.getState()
    const data = {
      saveVersion: 3,
      worldSeed: s.worldSeed, terrainType: s.terrainType, reportTime: s.reportTime,
      player: s.player, allies: s.allies, settlements: s.settlements,
      invasionPoint: s.invasionPoint, recruitedAllies: s.recruitedAllies,
      sabotagedBuildings: s.sabotagedBuildings, abandonedVehicles: s.abandonedVehicles, lostVehicles: s.lostVehicles,
      enemyVehicles: s.enemyVehicles,
      capturedSettlements: s.capturedSettlements, contestedSettlements: s.contestedSettlements,
      minesAtDayStart: s.minesAtDayStart,
      usedSupplies: s.usedSupplies, periodStats: s.periodStats, situationReport: s.situationReport,
      enemyMorale: s.enemyMorale,
      collapseDay: s.collapseDay, capturedHeatMines: s.capturedHeatMines,
      totalHeatMines: s.totalHeatMines, currentDay: s.currentDay, totalTime: s.totalTime,
      activeAllyId: s.activeAllyId, downReport: s.downReport,
      performanceTier: s.performanceTier, hasSave: true,
    }
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `frosthold-day${s.currentDay}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  // Options page (title screen and Team screen). Leaving it re-silences the
  // game's sounds if a test button woke them while the 3D view is hidden.
  const optionsPage = showOptions && (
    <Options audio={getAudio()} onBack={() => {
      setShowOptions(false)
      if (gamePhase !== 'playing' || uiMode !== 'action' || isPaused) audioRef.current?.suspend()
    }} />
  )

  if (gamePhase === 'menu') {
    return <>
      <TitleScreen onStart={() => { lockLandscape(); useGameStore.getState().newGame() }} onContinue={() => { lockLandscape(); continueGame() }} canContinue={canContinue} onLoad={loadGame} onOptions={() => setShowOptions(true)} />
      {optionsPage}
    </>
  }

  if (gamePhase === 'won') {
    return <EndScreen won={true} onRestart={() => { lockLandscape(); useGameStore.getState().newGame() }} />
  }

  if (gamePhase === 'lost') {
    return <EndScreen won={false} onRestart={() => { lockLandscape(); useGameStore.getState().newGame() }} />
  }

  return (
    <div style={{ position: 'fixed', inset: 0, background: '#0a1628' }}>
      {/* Three.js canvas — always mounted when playing */}
      <canvas
        key={engineKey}
        ref={canvasRef}
        onClick={handleCanvasClick}
        onPointerDown={handleLookStart}
        onPointerMove={handleLookMove}
        onPointerUp={handleLookEnd}
        onPointerCancel={handleLookEnd}
        onLostPointerCapture={handleLookEnd}
        style={{
          position: 'absolute', inset: 0,
          width: '100%', height: '100%',
          display: uiMode === 'action' ? 'block' : 'none',
          cursor: 'crosshair',
        }}
      />

      {/* Strategy hub — team screen */}
      {uiMode === 'hub' && profileAllyId === undefined && (
        <StrategyHub
          onSync={() => synchroniseWatches()}
          onProfile={handleSelectCharacter}
          onMap={() => setUiMode('strategy')}
          onSave={handleSaveGame}
          onOptions={() => setShowOptions(true)}
          nearSettlement={nearSettlement}
          allies={allies}
        />
      )}
      {uiMode === 'hub' && profileAllyId === undefined && optionsPage}

      {/* Ally profile — opened from team screen */}
      {uiMode === 'hub' && profileAllyId !== undefined && (
        <AllyProfile
          allyId={profileAllyId}
          nearSettlement={nearSettlement}
          onBack={() => setProfileAllyId(undefined)}
          onMap={() => setUiMode('strategy')}
          onSki={() => { lockLandscape(); setUiMode('action'); setProfileAllyId(undefined) }}
          onSwitch={handleSelectCharacter}
          onSnipe={handleSnipe}
        />
      )}

      {/* Strategy map overlay */}
      {uiMode === 'strategy' && <StrategyMap onBack={() => setUiMode('hub')} />}

      {/* HUD — only in action mode and not sniping */}
      {uiMode === 'action' && !snipeState && <HUD terrainDebug={terrainDebug} showDebug={showDebug} inCombat={inCombat} enemyBearing={enemyBearing} getEnemyPositions={getEnemyPositions} />}

      {/* Mobile speed controls — hidden in snipe mode (GunSight has its own buttons) */}
      {uiMode === 'action' && !snipeState && (
        <MobileSpeedControls engineRef={engineRef} inCombat={inCombat} activeWeapon={activeWeapon} travelMode={storeTravelMode} />
      )}

      {/* Gun sight overlay — snipe mode */}
      {uiMode === 'action' && snipeState && (
        <GunSight
          snipeState={snipeState}
          snipeFlash={snipeFlash}
          activeWeapon={activeWeapon}
          onFire={handleSnipeFire}
          onExit={handleExitSnipe}
          onSwitch={switchWeapon}
          engineRef={engineRef}
          fireRef={gunSightFireRef}
        />
      )}

      {/* Can't leave the 3D view while flying or in combat (below the combat indicator) */}
      {uiMode === 'action' && leaveBlocked && (
        <div style={{
          position: 'fixed', top: inCombat ? 84 : 56, left: '50%', transform: 'translateX(-50%)',
          background: 'rgba(60,40,10,0.9)',
          border: '1px solid rgba(230,176,32,0.7)',
          color: '#e6b020', fontFamily: 'Courier New, monospace',
          fontSize: 11, letterSpacing: 3, padding: '4px 14px',
          borderRadius: 4, zIndex: 150,
        }}>
          {leaveBlocked}
        </div>
      )}

      {/* Retreat flash */}
      {uiMode === 'action' && !snipeState && retreatFlash && (
        <div style={{
          position: 'fixed', top: 56, left: '50%', transform: 'translateX(-50%)',
          background: 'rgba(10,60,20,0.9)',
          border: '1px solid rgba(80,220,80,0.7)',
          color: '#80ee80', fontFamily: 'Courier New, monospace',
          fontSize: 11, letterSpacing: 3, padding: '4px 14px',
          borderRadius: 4, zIndex: 150,
        }}>
          RETREATED SUCCESSFULLY
        </div>
      )}

      {/* Out of fuel: below the retreat and combat notices, which can show at the same time */}
      {uiMode === 'action' && !snipeState && fuelFlash && (
        <div style={{
          position: 'fixed', top: 84, left: '50%', transform: 'translateX(-50%)',
          background: 'rgba(60,40,10,0.9)',
          border: '1px solid rgba(230,176,32,0.7)',
          color: '#e6b020', fontFamily: 'Courier New, monospace',
          fontSize: 11, letterSpacing: 3, padding: '4px 14px',
          borderRadius: 4, zIndex: 150,
        }}>
          OUT OF FUEL — {fuelFlash.toUpperCase()} LOST
        </div>
      )}

      {/* Combat indicator */}
      {uiMode === 'action' && !snipeState && inCombat && (
        <div style={{
          position: 'fixed', top: 56, left: '50%', transform: 'translateX(-50%)',
          background: 'rgba(120,10,10,0.9)',
          border: '1px solid rgba(255,80,80,0.7)',
          color: '#ff8080', fontFamily: 'Courier New, monospace',
          fontSize: 11, letterSpacing: 3, padding: '4px 14px',
          borderRadius: 4, zIndex: 150,
        }}>
          {activeWeapon === 'gun' ? '🔫 GUN' : '🚀 MISSILE'} — SPACE  [G] SWITCH
        </div>
      )}

      {uiMode === 'action' && showFps && <FpsCounter engineRef={engineRef} sniping={!!snipeState} />}

      {/* Debug toggle */}
      {uiMode === 'action' && (
        <button
          onClick={() => setShowDebug(v => !v)}
          style={{
            position: 'fixed', top: safeTop(130), left: safeLeft(12),
            background: showDebug ? 'rgba(20,50,20,0.9)' : 'rgba(10,22,40,0.8)',
            border: `1px solid ${showDebug ? 'rgba(100,220,100,0.5)' : 'rgba(168,216,234,0.4)'}`,
            color: showDebug ? '#80ee80' : '#a8d8ea',
            cursor: 'pointer',
            padding: '4px 8px', borderRadius: 4, fontSize: 10,
            fontFamily: 'Courier New, monospace', zIndex: 150,
            letterSpacing: 1,
          }}
        >DEBUG {showDebug ? 'ON' : 'OFF'}</button>
      )}

      {/* Gyro toggle — hidden in snipe mode. On iOS the first tap asks for the sensor (I48) */}
      {uiMode === 'action' && !snipeState && (gyro.active || gyro.needsPermission) && (
        <button
          onClick={() => {
            if (gyro.needsPermission) {
              gyro.requestPermission().then(ok => { if (ok) { setGyroEnabled(true); gyro.recalibrate() } })
              return
            }
            const next = !gyroEnabled
            setGyroEnabled(next)
            if (next) gyro.recalibrate()
          }}
          style={{
            position: 'fixed', top: safeTop(52), right: safeRight(12),
            background: gyro.active && gyroEnabled ? 'rgba(20,50,20,0.9)' : 'rgba(10,22,40,0.8)',
            border: `1px solid ${gyro.active && gyroEnabled ? 'rgba(100,220,100,0.5)' : 'rgba(168,216,234,0.4)'}`,
            color: gyro.active && gyroEnabled ? '#80ee80' : '#a8d8ea',
            cursor: 'pointer',
            padding: '6px 10px', borderRadius: 4, fontSize: 11,
            fontFamily: 'Courier New, monospace', zIndex: 150,
            letterSpacing: 1,
          }}
        >GYRO {gyro.active && gyroEnabled ? 'ON' : 'OFF'}</button>
      )}

      {/* Gyro calibrate — hidden in snipe mode */}
      {uiMode === 'action' && !snipeState && gyro.active && gyroEnabled && (
        <button
          onClick={() => gyro.recalibrate()}
          style={{
            position: 'fixed', top: safeTop(52), right: safeRight(100),
            background: 'rgba(10,22,40,0.8)',
            border: '1px solid rgba(168,216,234,0.4)',
            color: '#a8d8ea',
            cursor: 'pointer',
            padding: '6px 10px', borderRadius: 4, fontSize: 11,
            fontFamily: 'Courier New, monospace', zIndex: 150,
            letterSpacing: 1,
          }}
        >CAL</button>
      )}

      {/* Strategy / Enter button. The sniper view has its own EXIT, and its cover gauge goes here */}
      {uiMode === 'action' && !snipeState && (
        <button
          onClick={leaveAction}
          style={{
            position: 'fixed', top: safeTop(12), right: safeRight(12),
            background: nearSettlement ? 'rgba(40,80,40,0.9)' : 'rgba(10,22,40,0.8)',
            border: `1px solid ${nearSettlement ? 'rgba(100,220,100,0.6)' : 'rgba(168,216,234,0.4)'}`,
            color: nearSettlement ? '#80ee80' : '#a8d8ea',
            cursor: 'pointer',
            padding: '6px 12px', borderRadius: 4, fontSize: 11,
            fontFamily: 'Courier New, monospace', zIndex: 150,
            letterSpacing: 1,
            transition: 'all 0.2s',
          }}
        >{nearSettlement ? 'ENTER [E]' : 'STRATEGY'}</button>
      )}

      {/* Ally panel — shown over hub or strategy map */}
      {selectedAlly && (uiMode === 'hub' || uiMode === 'strategy') && <AllyPanel />}

      {/* Pause overlay */}
      <PauseMenu />
    </div>
  )
}


function fmtTime(mins) {
  const h = Math.floor(mins / 60) % 24
  const m = Math.floor(mins % 60)
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

// ---- Strategy Hub — team overview screen ----
// Shown on the Team screen after each sync until dismissed
function SituationReport({ report: r, onClose }) {
  const signed = n => (n > 0 ? `+${n}` : `${n}`)
  const Row = ({ label, value, note, warn, good }) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
      <span style={{ color: '#5577aa' }}>{label}</span>
      <span style={{ color: warn ? '#ee8080' : good ? '#80ee80' : '#a8d8ea', textAlign: 'right' }}>
        {value}{note ? <span style={{ color: '#5577aa' }}> ({note})</span> : null}
      </span>
    </div>
  )
  const e = r.enemy, f = r.friendly
  const okRef = useRef(null)
  useEffect(() => { okRef.current?.focus() }, [])
  return (
    <div role="dialog" aria-modal="true" aria-label="Situation report" style={{
      position: 'fixed', inset: 0, zIndex: 250, // over the Team screen (200), under Guide/Options/Pause
      background: 'linear-gradient(to bottom, #080f1c, #0d1f3a)',
      display: 'flex', flexDirection: 'column', alignItems: 'center',
      fontFamily: 'Courier New, monospace', color: '#a8d8ea',
      overflowY: 'auto', padding: 'min(24px, 4vh) 16px 24px',
    }}>
      <div style={{ fontSize: 10, letterSpacing: 6, color: '#446688', marginBottom: 4 }}>WATCHES SYNCHRONISED</div>
      <div style={{ fontSize: 'clamp(18px, 4vw, 26px)', letterSpacing: 4, marginBottom: 4 }}>SITUATION REPORT</div>
      <div style={{ fontSize: 10, color: '#5577aa', letterSpacing: 2, marginBottom: 'min(18px, 3vh)' }}>
        DAY {r.day} · {fmtTime(r.time)}
      </div>
      {/* Landscape (2026-12-10): enemy and resistance side by side; they stack when narrow */}
      <div style={{
        width: 'min(760px, 100%)', padding: '12px 16px',
        background: 'rgba(14,30,56,0.9)', border: '1px solid rgba(168,216,234,0.35)',
        borderRadius: 6, fontSize: 12, letterSpacing: 1, lineHeight: 1.8,
        display: 'flex', flexWrap: 'wrap', gap: '10px 32px',
      }}>
      <div style={{ flex: '1 1 260px' }}>
      <div style={{ fontSize: 10, letterSpacing: 3, color: '#e74c3c', marginTop: 2 }}>ENEMY</div>
      <Row label="Morale" value={`${e.morale}%`} note={e.moraleChange ? signed(e.moraleChange) : null}
        warn={e.moraleChange > 0} good={e.moraleChange < 0} />
      <Row label="Vehicles" value={e.vehicles} note={e.vehicleChange ? signed(e.vehicleChange) : null} />
      <Row label="Sieges under way" value={e.sieges} note={e.newSieges ? `${e.newSieges} new` : null} warn={e.newSieges > 0} />
      <Row label="Settlements taken this sync" value={e.captured} warn={e.captured > 0} />
      {e.officersCaptured > 0 && <Row label="Officers captured" value={e.officersCaptured} warn />}
      <Row label="Heat mines held" value={`${e.minesHeld} / ${e.totalMines}`} note={e.minesLost ? `+${e.minesLost}` : null} warn={e.minesLost > 0} />
      </div>
      <div style={{ flex: '1 1 260px' }}>
      <div style={{ fontSize: 10, letterSpacing: 3, color: '#3498db', marginTop: 2 }}>RESISTANCE</div>
      <Row label="Settlements held" value={`${f.settlementsHeld} / ${f.totalSettlements}`} />
      <Row label="Enemy vehicles destroyed" value={f.kills} good={f.kills > 0} />
      <Row label="Sabotage" value={f.sabotages} good={f.sabotages > 0} />
      <Row label="New recruits" value={f.recruits} good={f.recruits > 0} />
      <Row label="Team free" value={f.teamFree}
        note={[f.teamWounded && `${f.teamWounded} badly hurt`, f.teamCaptured && `${f.teamCaptured} captured`, f.teamKilled && `${f.teamKilled} killed`].filter(Boolean).join(', ') || null} />
      <Row label="Expected collapse" value={`day ${f.collapseDay}`}
        note={f.collapseChange ? `${signed(f.collapseChange)} days` : null} good={f.collapseChange < 0} warn={f.collapseChange > 0} />
      </div>
      </div>
      <button ref={okRef} onClick={onClose} style={{
        marginTop: 'min(20px, 3vh)', width: 'min(420px, 100%)', padding: '12px 16px',
        background: 'rgba(14,30,56,0.9)', border: '1px solid rgba(168,216,234,0.5)',
        borderRadius: 6, color: '#a8d8ea', cursor: 'pointer',
        fontSize: 12, fontWeight: 'bold', fontFamily: 'Courier New, monospace', letterSpacing: 3,
      }}>CONTINUE</button>
    </div>
  )
}

function StrategyHub({ onSync, onProfile, onMap, onSave, onOptions, nearSettlement, allies }) {
  const player            = useGameStore(s => s.player)
  const activeAllyId      = useGameStore(s => s.activeAllyId)
  const recruitedAllies   = useGameStore(s => s.recruitedAllies)
  const downReport        = useGameStore(s => s.downReport)
  const clearDownReport   = useGameStore(s => s.clearDownReport)
  const situationReport   = useGameStore(s => s.situationReport)
  const clearSituationReport = useGameStore(s => s.clearSituationReport)
  const reportTime        = useGameStore(s => s.reportTime)
  const enemyMorale = useGameStore(s => s.enemyMorale)
  const collapseDay       = useGameStore(s => s.collapseDay)
  const currentDay        = useGameStore(s => s.currentDay)

  // Everyone who has joined the team; the active character's live copy folded in
  const roster = withActive(allies ?? [], activeAllyId, player)
    .filter(a => recruitedAllies.includes(a.id))
  const available = roster.filter(c => c.status === 'recruited')

  const anyFrozen   = available.some(c => (c.personalTime ?? 720) >= reportTime)
  const anyApproach = available.some(c => { const m = reportTime - (c.personalTime ?? 720); return m <= 15 && m > 0 })
  const syncUrgent  = anyFrozen || anyApproach

  const DOWN_TEXT = {
    killed:   'was killed.',
    captured: 'was captured and is held at an enemy police station. Blow it up to free them.',
    rescued:  'was rescued by locals and is recovering until the next sync.',
  }

  return (
    <div style={{
      position: 'fixed', inset: 0,
      background: 'linear-gradient(to bottom, #080f1c, #0d1f3a)',
      display: 'flex', flexDirection: 'column', alignItems: 'center',
      fontFamily: 'Courier New, monospace', color: '#a8d8ea',
      zIndex: 200, overflowY: 'auto', padding: 'min(20px, 3vh) 0 24px',
    }}>
      {/* Landscape (2026-12-10): command column on the left, the team on the right; stacks when narrow */}
      <div style={HUB_COLUMNS}>
      <div style={{ ...HUB_COLUMN, alignItems: 'center' }}>
      <div style={{ fontSize: 10, letterSpacing: 6, color: '#446688', marginBottom: 4 }}>COMMAND</div>
      <div style={{ fontSize: 'clamp(18px, 4vw, 26px)', letterSpacing: 4, marginBottom: 6 }}>FROSTHOLD</div>
      <div style={{ fontSize: 10, color: '#5577aa', letterSpacing: 2, marginBottom: 2 }}>
        DAY {currentDay} / {collapseDay}
      </div>
      <div style={{ fontSize: 10, color: '#446688', letterSpacing: 1, marginBottom: 'min(16px, 3vh)' }}>
        ENEMY MORALE <span style={{ color: enemyMorale <= 30 ? '#27ae60' : enemyMorale <= 60 ? '#e6b020' : '#e74c3c', fontWeight: 'bold' }}>{enemyMorale}%</span>
      </div>

      {downReport && (
        <div style={{
          width: '100%', padding: '10px 14px', marginBottom: 14,
          background: 'rgba(60,20,20,0.95)', border: '1px solid rgba(220,80,80,0.6)',
          borderRadius: 6, fontSize: 11, color: '#ee9999', letterSpacing: 1, lineHeight: 1.5,
        }}>
          <b>{downReport.name}</b> {DOWN_TEXT[downReport.outcome]}
          {!activeAllyId && <div style={{ color: '#a8d8ea', marginTop: 4 }}>Choose who to deploy next.</div>}
          <button onClick={clearDownReport} style={{
            marginTop: 8, background: 'transparent', border: '1px solid rgba(220,80,80,0.5)',
            borderRadius: 4, color: '#ee9999', cursor: 'pointer', padding: '3px 12px',
            fontSize: 9, fontFamily: 'Courier New, monospace', letterSpacing: 2,
          }}>OK</button>
        </div>
      )}

      {situationReport && !situationReport.seen && (
        <SituationReport report={situationReport} onClose={clearSituationReport} />
      )}

      {/* SYNC button */}
      <button
        onClick={onSync}
        style={{
          width: '100%', padding: '12px 16px', marginBottom: 'min(20px, 3vh)',
          background: syncUrgent ? 'rgba(60,20,20,0.95)' : 'rgba(14,30,56,0.9)',
          border: `1px solid ${syncUrgent ? 'rgba(220,80,80,0.7)' : 'rgba(168,216,234,0.35)'}`,
          borderRadius: 6, cursor: 'pointer', fontFamily: 'Courier New, monospace',
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}>
          <span style={{ fontSize: 12, letterSpacing: 3, fontWeight: 'bold', color: syncUrgent ? '#ee8080' : '#a8d8ea' }}>
            SYNC WATCHES
          </span>
          <span style={{ fontSize: 9, color: syncUrgent ? 'rgba(220,100,100,0.8)' : '#5577aa', letterSpacing: 1 }}>
            {anyFrozen ? 'ONE OR MORE CHARACTERS FROZEN' : anyApproach ? 'SYNC DUE SOON' : 'NEXT PERIOD & SITUATION REPORT'}
          </span>
        </div>
        <span style={{
          fontSize: 15, letterSpacing: 2, fontWeight: 'bold',
          color: syncUrgent ? '#e05555' : '#a8d8ea',
          fontVariantNumeric: 'tabular-nums',
        }}>{fmtTime(reportTime)}</span>
      </button>

      {/* MAP button */}
      <button
        onClick={onMap}
        style={{
          width: '100%', padding: '10px 16px', marginBottom: 8,
          background: 'rgba(14,30,56,0.9)',
          border: '1px solid rgba(168,216,234,0.35)',
          borderRadius: 6, cursor: 'pointer', fontFamily: 'Courier New, monospace',
          display: 'flex', alignItems: 'center', gap: 12,
          color: '#a8d8ea',
        }}
      >
        <span style={{ fontSize: 20 }}>🗺</span>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}>
          <span style={{ fontSize: 12, letterSpacing: 3, fontWeight: 'bold' }}>VIEW MAP</span>
          <span style={{ fontSize: 9, color: '#5577aa', letterSpacing: 1 }}>Strategy overview — island & locations</span>
        </div>
      </button>

      {/* SAVE button */}
      <button
        onClick={onSave}
        style={{
          width: '100%', padding: '10px 16px', marginBottom: 8,
          background: 'rgba(14,30,56,0.9)',
          border: '1px solid rgba(168,216,234,0.35)',
          borderRadius: 6, cursor: 'pointer', fontFamily: 'Courier New, monospace',
          display: 'flex', alignItems: 'center', gap: 12,
          color: '#a8d8ea',
        }}
      >
        <span style={{ fontSize: 20 }}>💾</span>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}>
          <span style={{ fontSize: 12, letterSpacing: 3, fontWeight: 'bold' }}>SAVE GAME</span>
          <span style={{ fontSize: 9, color: '#5577aa', letterSpacing: 1 }}>Download save file to device</span>
        </div>
      </button>

      {/* OPTIONS button */}
      <button
        onClick={onOptions}
        style={{
          width: '100%', padding: '10px 16px', marginBottom: 20,
          background: 'rgba(14,30,56,0.9)',
          border: '1px solid rgba(168,216,234,0.35)',
          borderRadius: 6, cursor: 'pointer', fontFamily: 'Courier New, monospace',
          display: 'flex', alignItems: 'center', gap: 12,
          color: '#a8d8ea',
        }}
      >
        <span style={{ fontSize: 20 }}>⚙</span>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}>
          <span style={{ fontSize: 12, letterSpacing: 3, fontWeight: 'bold' }}>OPTIONS</span>
          <span style={{ fontSize: 9, color: '#5577aa', letterSpacing: 1 }}>Sound effects, field of view</span>
        </div>
      </button>

      </div>

      <div style={HUB_COLUMN}>
      <div style={{ fontSize: 9, letterSpacing: 4, color: '#446688', marginBottom: 10 }}>
        TEAM — {roster.length} MEMBER{roster.length !== 1 ? 'S' : ''}
      </div>

      <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 8 }}>
        {roster.map(char => {
          const pt       = char.personalTime ?? 720
          const gone     = char.status !== 'recruited'   // dead or captured
          const frozen   = gone || pt >= reportTime
          const mLeft    = reportTime - pt
          const approach = !gone && mLeft <= 15 && mLeft > 0
          const isActive = char.id === activeAllyId

          return (
            <button
              key={char.id}
              onClick={frozen ? undefined : () => onProfile(char.id)}
              disabled={frozen}
              style={{
                background: frozen ? 'rgba(30,10,10,0.9)' : 'rgba(14,30,56,0.9)',
                border: `1px solid ${frozen ? 'rgba(200,80,80,0.35)' : approach ? 'rgba(220,180,60,0.5)' : 'rgba(168,216,234,0.3)'}`,
                borderRadius: 6, cursor: frozen ? 'not-allowed' : 'pointer', padding: '10px 14px',
                fontFamily: 'Courier New, monospace', textAlign: 'left',
                color: frozen ? '#774444' : '#a8d8ea',
                opacity: frozen ? 0.7 : 1,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <span style={{ fontSize: 11, letterSpacing: 2, fontWeight: 'bold' }}>{char.name}</span>
                  {isActive && <span style={{ fontSize: 8, color: '#a8d8ea', letterSpacing: 1, border: '1px solid rgba(168,216,234,0.4)', borderRadius: 3, padding: '1px 4px' }}>ACTIVE</span>}
                  {char.vehicle && !gone && <span style={{ fontSize: 8, color: '#f39c12', letterSpacing: 1 }}>{char.vehicle === 'snowcat' ? <><SnowcatIcon /> SNOWCAT</> : '🪂 PARAMOTOR'}</span>}
                  {gone && <span style={{ fontSize: 8, color: '#e05555', letterSpacing: 1 }}>{char.status === 'dead' ? 'KILLED' : 'CAPTURED'}</span>}
                  {frozen && !gone && <span style={{ fontSize: 8, color: '#e05555', letterSpacing: 1 }}>FROZEN</span>}
                  {approach && !frozen && <span style={{ fontSize: 8, color: '#e6b020', letterSpacing: 1 }}>SYNC {Math.round(mLeft)}m</span>}
                </div>
                <span style={{
                  fontSize: 13, letterSpacing: 2, fontWeight: 'bold',
                  fontVariantNumeric: 'tabular-nums',
                  color: frozen ? '#e05555' : approach ? '#e6b020' : '#a8d8ea',
                }}>{fmtTime(pt)}</span>
              </div>
              <div style={{ display: 'flex', gap: 6, flexDirection: 'column' }}>
                <MiniBar value={char.health ?? 100} color={
                  (char.health ?? 100) > 60 ? '#27ae60' : (char.health ?? 100) > 30 ? '#e67e22' : '#e74c3c'
                } label="HP" />
              </div>
            </button>
          )
        })}
      </div>
      </div>
      </div>
    </div>
  )
}

// Two columns side by side when the screen is wide enough (any landscape phone), one when not
const HUB_COLUMNS = {
  display: 'flex', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'flex-start',
  gap: '0 24px', width: '100%',
}
const HUB_COLUMN = { width: 'min(94vw, clamp(300px, calc(50vw - 28px), 380px))', display: 'flex', flexDirection: 'column' }

function MiniBar({ value, color, label }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      <span style={{ fontSize: 8, color: '#446688', letterSpacing: 1, minWidth: 16 }}>{label}</span>
      <div style={{ flex: 1, height: 4, background: 'rgba(255,255,255,0.08)', borderRadius: 2, overflow: 'hidden' }}>
        <div style={{ width: `${value}%`, height: '100%', background: color, borderRadius: 2 }} />
      </div>
      <span style={{ fontSize: 8, color, minWidth: 22, textAlign: 'right' }}>{Math.round(value)}</span>
    </div>
  )
}


// ---- Mobile Speed Controls ----
function MobileSpeedControls({ engineRef, inCombat, activeWeapon, travelMode }) {
  const consumeMissile = useGameStore(s => s.consumeMissile)
  const consumeBullet  = useGameStore(s => s.consumeBullet)
  const switchWeapon   = useGameStore(s => s.switchWeapon)

  // Only render on touch devices
  if (!('ontouchstart' in window)) return null

  function makeHandlers(setter) {
    return {
      onTouchStart: (e) => { e.preventDefault(); setter(true) },
      onTouchEnd:   (e) => { e.preventDefault(); setter(false) },
      onTouchCancel:(e) => { e.preventDefault(); setter(false) },
    }
  }

  const btnBase = {
    position: 'fixed',
    width: 64, height: 64,
    borderRadius: '50%',
    border: '2px solid rgba(168,216,234,0.5)',
    background: 'rgba(10,22,40,0.7)',
    color: '#a8d8ea',
    fontSize: 24,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    userSelect: 'none',
    WebkitUserSelect: 'none',
    touchAction: 'none',
    zIndex: 120,
  }

  function handleFire(e) {
    e.preventDefault()
    const weapon = useGameStore.getState().player.activeWeapon ?? 'missile'
    engineRef.current?.tryFire(weapon, weapon === 'gun' ? consumeBullet : consumeMissile)
  }

  const isParamotor = travelMode === 'paramotor'

  return (
    <>
      {isParamotor ? (
        // ---- Paramotor layout ----
        // Left side: ▲ climb / ▼ descend (holds altitude otherwise)
        // Right side: ◀ turn left / ▶ turn right
        // Always flies at top speed
        <>
          <div style={{ ...btnBase, left: safeLeft(20), bottom: safeBottom(160) }}
            {...makeHandlers((v) => engineRef.current?.setTouchForward(v))}>▲</div>
          <div style={{ ...btnBase, left: safeLeft(20), bottom: safeBottom(88) }}
            {...makeHandlers((v) => engineRef.current?.setTouchBrake(v))}>▼</div>

          <div style={{ ...btnBase, right: safeRight(20), bottom: safeBottom(160) }}
            {...makeHandlers((v) => engineRef.current?.setTouchLeft(v))}>◀</div>
          <div style={{ ...btnBase, right: safeRight(20), bottom: safeBottom(88) }}
            {...makeHandlers((v) => engineRef.current?.setTouchRight(v))}>▶</div>
        </>
      ) : (
        // ---- Ski / snowcat layout ----
        // Left side: ▲ forward / ▼ brake
        // Right side: ◀ left / ▶ right
        <>
          <div style={{ ...btnBase, left: safeLeft(20), bottom: safeBottom(160) }}
            {...makeHandlers((v) => engineRef.current?.setTouchForward(v))}>▲</div>
          <div style={{ ...btnBase, left: safeLeft(20), bottom: safeBottom(88) }}
            {...makeHandlers((v) => engineRef.current?.setTouchBrake(v))}>▼</div>

          <div style={{ ...btnBase, right: safeRight(20), bottom: safeBottom(160) }}
            {...makeHandlers((v) => engineRef.current?.setTouchLeft(v))}>◀</div>
          <div style={{ ...btnBase, right: safeRight(20), bottom: safeBottom(88) }}
            {...makeHandlers((v) => engineRef.current?.setTouchRight(v))}>▶</div>
        </>
      )}

      {/* Fire + weapon switch — only in combat */}
      {inCombat && (
        <>
          <div
            style={{
              ...btnBase,
              bottom: safeBottom(88), left: '50%', marginLeft: -36,
              border: '2px solid rgba(255,80,80,0.7)',
              background: 'rgba(120,10,10,0.8)',
              color: '#ff8080',
              fontSize: 20,
              width: 72, height: 72,
            }}
            onTouchStart={handleFire}
            onTouchEnd={(e) => e.preventDefault()}
          >{activeWeapon === 'gun' ? '🔫' : '🚀'}</div>
          <div
            style={{
              ...btnBase,
              bottom: safeBottom(88), left: '50%', marginLeft: 44,
              width: 48, height: 48,
              fontSize: 14,
              border: '2px solid rgba(255,200,80,0.6)',
              background: 'rgba(60,40,10,0.8)',
              color: '#ffc850',
              letterSpacing: 0,
              fontFamily: 'Courier New, monospace',
            }}
            onTouchStart={(e) => { e.preventDefault(); switchWeapon() }}
            onTouchEnd={(e) => e.preventDefault()}
          >SW</div>
        </>
      )}
    </>
  )
}

// ---- Gun Sight Overlay (snipe mode) ----
function GunSight({ snipeState, snipeFlash, activeWeapon, onFire, onExit, onSwitch, engineRef, fireRef }) {
  const [vw, setVw] = useState(window.innerWidth)
  const [vh, setVh] = useState(window.innerHeight)
  const [aimLocked, setAimLocked] = useState(false)
  const [shotFx, setShotFx] = useState(null)   // { type: 'gun'|'missile', key }
  const aimTouchRef = useRef(null)
  const mouseAimRef = useRef(null)

  // Inject CSS keyframes for shot effects once
  useEffect(() => {
    const id = 'snipe-fx-style'
    if (document.getElementById(id)) return
    const s = document.createElement('style')
    s.id = id
    s.textContent = `
      @keyframes snipe-gun-fx    { 0%{opacity:.85;transform:scale(1)}  100%{opacity:0;transform:scale(3.5)} }
      @keyframes snipe-missile-fx{ 0%{opacity:1;transform:scale(1)}    100%{opacity:0;transform:scale(9)}   }
    `
    document.head.appendChild(s)
    return () => document.getElementById(id)?.remove()
  }, [])

  useEffect(() => {
    function onResize() { setVw(window.innerWidth); setVh(window.innerHeight) }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const cx = vw / 2, cy = vh / 2
  const r  = Math.min(vw, vh) * 0.42
  const gap = 12
  const isTouch = 'ontouchstart' in window

  function fireWithEffect() {
    const key = Date.now()
    setShotFx({ type: activeWeapon ?? 'missile', key })
    setTimeout(() => setShotFx(s => s?.key === key ? null : s), 350)
    onFire()
  }

  // Expose fireWithEffect to parent for keyboard Space key
  useEffect(() => { if (fireRef) fireRef.current = fireWithEffect }, [activeWeapon])

  // Touch aiming
  function handleTouchStart(e) {
    if (!aimLocked) return
    const t = e.touches[0]
    aimTouchRef.current = { x: t.clientX, y: t.clientY }
  }
  function handleTouchMove(e) {
    if (!aimLocked || !aimTouchRef.current) return
    e.preventDefault()
    const t = e.touches[0]
    const dx = t.clientX - aimTouchRef.current.x
    const dy = t.clientY - aimTouchRef.current.y
    aimTouchRef.current = { x: t.clientX, y: t.clientY }
    engineRef.current?.rotateSnipeCam(dx * 0.004, dy * 0.004)
  }
  function handleTouchEnd() { aimTouchRef.current = null }

  // Mouse aiming (desktop — drag anywhere)
  function handleMouseDown(e) {
    if (e.target.tagName === 'BUTTON') return
    mouseAimRef.current = { x: e.clientX, y: e.clientY }
  }
  function handleMouseMove(e) {
    if (!mouseAimRef.current) return
    const dx = e.clientX - mouseAimRef.current.x
    const dy = e.clientY - mouseAimRef.current.y
    mouseAimRef.current = { x: e.clientX, y: e.clientY }
    engineRef.current?.rotateSnipeCam(dx * 0.004, dy * 0.004)
  }
  function handleMouseUp() { mouseAimRef.current = null }

  return (
    <div
      style={{ position: 'fixed', inset: 0, zIndex: 130, userSelect: 'none', WebkitUserSelect: 'none', cursor: 'crosshair' }}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
    >

      {/* Scope mask + crosshair SVG */}
      <svg width={vw} height={vh} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
        <defs>
          <mask id="scope-mask">
            <rect width={vw} height={vh} fill="white" />
            <circle cx={cx} cy={cy} r={r} fill="black" />
          </mask>
        </defs>
        <rect width={vw} height={vh} fill="black" mask="url(#scope-mask)" />
        <circle cx={cx} cy={cy} r={r}     fill="none" stroke="rgba(12,24,12,0.98)" strokeWidth="12" />
        <circle cx={cx} cy={cy} r={r - 4} fill="none" stroke="rgba(60,90,50,0.45)" strokeWidth="1.5" />
        <line x1={cx - r*0.45} y1={cy} x2={cx - gap} y2={cy} stroke="rgba(170,200,150,0.65)" strokeWidth="1" />
        <line x1={cx + gap}    y1={cy} x2={cx + r*0.45} y2={cy} stroke="rgba(170,200,150,0.65)" strokeWidth="1" />
        <line x1={cx} y1={cy - r*0.45} x2={cx} y2={cy - gap} stroke="rgba(170,200,150,0.65)" strokeWidth="1" />
        <line x1={cx} y1={cy + gap}    x2={cx} y2={cy + r*0.45} stroke="rgba(170,200,150,0.65)" strokeWidth="1" />
        <circle cx={cx} cy={cy} r="2.5" fill="rgba(210,235,185,0.9)" />
      </svg>

      {/* Shot visual effects — rendered over the scope glass */}
      {shotFx && (
        <div
          key={shotFx.key}
          style={{
            position: 'absolute',
            left: cx - (shotFx.type === 'missile' ? 14 : 18),
            top:  cy - (shotFx.type === 'missile' ? 14 : 18),
            width:  shotFx.type === 'missile' ? 28 : 36,
            height: shotFx.type === 'missile' ? 28 : 36,
            borderRadius: '50%',
            background: shotFx.type === 'missile'
              ? 'radial-gradient(circle, rgba(255,200,60,1) 0%, rgba(255,100,20,0.7) 55%, transparent 100%)'
              : 'radial-gradient(circle, rgba(10,10,10,0.95) 0%, rgba(40,40,40,0.55) 55%, transparent 100%)',
            animation: shotFx.type === 'missile'
              ? 'snipe-missile-fx 0.32s ease-out forwards'
              : 'snipe-gun-fx 0.18s ease-out forwards',
            pointerEvents: 'none',
            zIndex: 2,
          }}
        />
      )}

      {/* Building label — top center */}
      <div style={{
        position: 'absolute', top: 14, left: 0, right: 0, textAlign: 'center',
        fontFamily: 'Courier New, monospace', color: '#a8d8ea',
        fontSize: 10, letterSpacing: 4, pointerEvents: 'none',
      }}>
        {snipeState.buildingType === 'church' ? '⛪ CHURCH TOWER' : '🗼 WATCHTOWER'}
      </div>

      {/* Cover HP — top right */}
      <div style={{
        position: 'absolute', top: safeTop(14), right: safeRight(16),
        fontFamily: 'Courier New, monospace',
        fontSize: 10, letterSpacing: 1,
        color: snipeState.coverHp > 2 ? '#a8d8ea' : '#e74c3c',
        pointerEvents: 'none',
      }}>
        COVER {'█'.repeat(snipeState.coverHp)}{'░'.repeat(5 - snipeState.coverHp)}
      </div>

      {/* Exit button — moved to second row */}
      <button
        onClick={onExit}
        style={{
          position: 'absolute', top: 46, left: 14,
          background: 'rgba(10,22,40,0.85)',
          border: '1px solid rgba(168,216,234,0.4)',
          color: '#a8d8ea', cursor: 'pointer',
          padding: '5px 10px', borderRadius: 4,
          fontSize: 10, fontFamily: 'Courier New, monospace', letterSpacing: 2,
        }}
      >EXIT [E]</button>

      {/* Aim lock — second row, mobile only */}
      {isTouch && (
        <button
          style={{
            position: 'absolute', top: 46, left: 100,
            background: aimLocked ? 'rgba(20,60,20,0.9)' : 'rgba(10,22,40,0.85)',
            border: `1px solid ${aimLocked ? 'rgba(100,220,100,0.6)' : 'rgba(168,216,234,0.4)'}`,
            color: aimLocked ? '#80ee80' : '#a8d8ea', cursor: 'pointer',
            padding: '5px 10px', borderRadius: 4,
            fontSize: 10, fontFamily: 'Courier New, monospace', letterSpacing: 2,
          }}
          onTouchStart={(e) => { e.stopPropagation(); e.preventDefault(); setAimLocked(v => !v) }}
          onTouchEnd={(e) => e.preventDefault()}
        >{aimLocked ? 'AIM ON' : 'AIM OFF'}</button>
      )}

      {/* Hit / miss flash */}
      {snipeFlash && (
        <div style={{
          position: 'absolute', left: 0, right: 0,
          top: cy + r + 12,
          textAlign: 'center',
          fontFamily: 'Courier New, monospace', color: '#e8ee80',
          fontSize: 12, letterSpacing: 3, pointerEvents: 'none',
        }}>{snipeFlash}</div>
      )}

      {/* Weapon + hint — bottom left */}
      <div style={{
        position: 'absolute', bottom: safeBottom(20), left: safeLeft(18),
        fontFamily: 'Courier New, monospace', color: '#a8d8ea',
        fontSize: 9, letterSpacing: 2, lineHeight: 1.8, pointerEvents: 'none',
      }}>
        {activeWeapon === 'gun' ? '━━┤ GUN' : '🚀 MISSILE'}<br />
        {isTouch
          ? <span style={{ color: '#446688' }}>DRAG TO AIM · TAP FIRE</span>
          : <span style={{ color: '#446688' }}>DRAG TO AIM · SPACE FIRE · G SWITCH · E EXIT</span>
        }
      </div>

      {/* Mobile fire + switch buttons */}
      {isTouch && (
        <>
          <div
            style={{
              position: 'absolute',
              bottom: Math.max(40, cy - r - 80),
              right: safeRight(28),
              width: 70, height: 70, borderRadius: '50%',
              border: '2px solid rgba(255,80,80,0.7)',
              background: 'rgba(120,10,10,0.85)',
              color: '#ff8080',
              fontSize: activeWeapon === 'gun' ? 13 : 22,
              fontFamily: 'Courier New, monospace',
              fontWeight: 'bold',
              letterSpacing: activeWeapon === 'gun' ? 1 : 0,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              touchAction: 'none',
            }}
            onTouchStart={(e) => { e.stopPropagation(); e.preventDefault(); fireWithEffect() }}
            onTouchEnd={(e) => e.preventDefault()}
          >{activeWeapon === 'gun' ? 'FIRE' : '🚀'}</div>
          <div
            style={{
              position: 'absolute',
              bottom: Math.max(122, cy - r + 4),
              right: safeRight(34),
              width: 50, height: 50, borderRadius: '50%',
              border: '2px solid rgba(255,200,80,0.6)',
              background: 'rgba(60,40,10,0.85)',
              color: '#ffc850', fontSize: 12,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              fontFamily: 'Courier New, monospace',
              touchAction: 'none',
            }}
            onTouchStart={(e) => { e.stopPropagation(); e.preventDefault(); onSwitch() }}
            onTouchEnd={(e) => e.preventDefault()}
          >SW</div>
        </>
      )}
    </div>
  )
}

// ---- Title Screen ----
function TitleScreen({ onStart, onContinue, canContinue, onLoad, onOptions }) {
  const fileInputRef = useRef(null)
  const [loadError, setLoadError] = useState(null)
  const [showGuide, setShowGuide] = useState(false)
  const [replaceWith, setReplaceWith] = useState(null) // { start } while asking to replace the save

  // There's one autosave, and both NEW GAME and LOAD FILE write over it (I45)
  function replaceGame(start) {
    if (canContinue) setReplaceWith({ start })
    else start()
  }

  function handleFileChange(e) {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = (ev) => {
      try {
        const data = JSON.parse(ev.target.result)
        if (data.worldSeed == null || !data.player || !data.settlements) { // seed 0 is valid (I34)
          setLoadError('Invalid save file.')
          return
        }
        if (data.saveVersion !== 3) {
          setLoadError('This save is from an older version and can\'t be loaded.')
          return
        }
        setLoadError(null)
        replaceGame(() => onLoad(data))
      } catch {
        setLoadError('Could not read file.')
      }
    }
    reader.readAsText(file)
    // Reset so the same file can be re-selected if needed
    e.target.value = ''
  }

  // Landscape (2026-12-10): title and story on the left, menu on the right; stacks if the
  // window is narrow, and scrolls (centred with margin: auto) rather than clipping when short
  const menuButton = (primary, extra = {}) => ({
    width: 260,
    background: primary ? 'linear-gradient(to right, #1e3a5f, #2e5a8f)' : 'rgba(14,30,56,0.8)',
    border: `2px solid ${primary ? '#a8d8ea' : 'rgba(168,216,234,0.4)'}`,
    color: '#a8d8ea', cursor: 'pointer',
    padding: 'clamp(8px, 2.2vh, 14px) 0', borderRadius: 4,
    fontSize: 16, fontFamily: 'Courier New, monospace', letterSpacing: 3,
    boxShadow: primary ? '0 0 20px rgba(168,216,234,0.3)' : 'none',
    ...extra,
  })
  return (
    <div style={{
      position: 'fixed', inset: 0,
      background: 'linear-gradient(to bottom, #0a1628, #1e3a5f)',
      display: 'flex', overflowY: 'auto',
      fontFamily: 'Courier New, monospace',
      color: '#a8d8ea',
      textAlign: 'center',
      padding: 'min(24px, 4vh) 24px',
    }}>
      <div style={{
        margin: 'auto', display: 'flex', flexWrap: 'wrap',
        alignItems: 'center', justifyContent: 'center',
        gap: 'min(32px, 5vh) clamp(32px, 6vw, 96px)',
      }}>
        <div style={{ width: 'min(100%, clamp(280px, calc(100vw - 380px), 400px))' }}>
          <div style={{ fontSize: 11, color: '#5577aa', letterSpacing: 3, marginBottom: 'min(20px, 3vh)' }}>
            INSPIRED BY MIKE SINGLETON'S MIDWINTER
          </div>
          <div style={{
            fontSize: 'clamp(32px, min(8vw, 12vh), 56px)',
            fontWeight: 'bold', color: '#fff',
            letterSpacing: 4, marginBottom: 'min(12px, 2vh)',
            textShadow: '0 0 40px rgba(168,216,234,0.6)',
          }}>
            FROSTHOLD
          </div>
          <div style={{ fontSize: 'clamp(14px, 3vw, 18px)', color: '#7aaccc', letterSpacing: 8, marginBottom: 'min(40px, 6vh)' }}>
            SAVE THE ISLAND
          </div>

          <div style={{ fontSize: 12, color: '#aaa', lineHeight: 1.7, marginBottom: 'min(28px, 4vh)' }}>
            The enemy general has started the invasion. Recruit allies, sabotage his installations,
            and prevent the takeover before the last fires go cold.
          </div>

          <div style={{ fontSize: 10, color: '#446688', lineHeight: 1.8 }}>
            <div>WASD / Arrows — Move | Space — Fire | G — Weapon</div>
            <div>E — Enter settlement | Tab — Team screen</div>
            <div>Mobile: Tilt to steer | STRATEGY for the Team screen</div>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 'min(12px, 2.4vh)' }}>
          {canContinue && (
            <button
              onClick={onContinue}
              style={menuButton(false, {
                background: 'linear-gradient(to right, #1a3a1a, #2a5a2a)',
                border: '2px solid #80ee80', color: '#80ee80',
                boxShadow: '0 0 20px rgba(128,238,128,0.3)',
              })}
            >
              CONTINUE
            </button>
          )}
          <button onClick={() => replaceGame(onStart)} style={menuButton(!canContinue)}>
            NEW GAME
          </button>
          <button onClick={() => setShowGuide(true)} style={menuButton(false)}>
            HOW TO PLAY
          </button>
          <button onClick={onOptions} style={menuButton(false)}>
            OPTIONS
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept=".json"
            onChange={handleFileChange}
            style={{ display: 'none' }}
          />
          <button
            onClick={() => { setLoadError(null); fileInputRef.current?.click() }}
            style={menuButton(false, { color: 'rgba(168,216,234,0.7)' })}
          >
            LOAD FILE
          </button>
          {loadError && (
            <div style={{ fontSize: 11, color: '#e74c3c', fontFamily: 'Courier New, monospace' }}>
              {loadError}
            </div>
          )}
        </div>
      </div>

      {replaceWith && (
        <ReplaceDialog
          onCancel={() => setReplaceWith(null)}
          onReplace={() => { setReplaceWith(null); replaceWith.start() }}
        />
      )}
      {showGuide && <Guide onBack={() => setShowGuide(false)} />}

      {/* Which version this is: the commit's date (owner, 2026-12-15) */}
      <div style={{
        position: 'fixed', bottom: safeBottom(6), right: safeRight(10), zIndex: 1,
        fontSize: 9, letterSpacing: 2, color: '#6a8fb5', fontFamily: 'Courier New, monospace', pointerEvents: 'none',
      }}>{BUILD_LABEL}</div>

      <SnowCanvas />
    </div>
  )
}

// Asks before the autosave is replaced. A modal <dialog>: Esc cancels, and CANCEL is first so it has focus.
function ReplaceDialog({ onCancel, onReplace }) {
  const currentDay = useGameStore(s => s.currentDay)
  const dialogRef = useRef(null)
  useEffect(() => { dialogRef.current.showModal() }, [])

  const button = {
    flex: 1, padding: '12px 0', borderRadius: 4, cursor: 'pointer',
    fontSize: 14, fontFamily: 'Courier New, monospace', letterSpacing: 3,
  }
  return (
    <dialog
      ref={dialogRef}
      onCancel={onCancel}
      onKeyDown={e => e.stopPropagation()} // keep the game's Tab and E shortcuts out of it
      style={{
        margin: 'auto', width: 'min(340px, 90vw)', padding: 20,
        background: '#0e1e38', color: '#a8d8ea',
        border: '1px solid rgba(168,216,234,0.5)', borderRadius: 6,
        fontFamily: 'Courier New, monospace', textAlign: 'center',
      }}
    >
      <div style={{ fontSize: 13, lineHeight: 1.7, marginBottom: 18 }}>
        This will replace your current game (day {currentDay}). Continue?
      </div>
      <div style={{ display: 'flex', gap: 10 }}>
        <button onClick={onCancel} style={{ ...button, background: '#1e3a5f', border: '2px solid #a8d8ea', color: '#a8d8ea' }}>
          CANCEL
        </button>
        <button onClick={onReplace} style={{ ...button, background: 'transparent', border: '2px solid rgba(220,80,80,0.6)', color: '#ee9999' }}>
          REPLACE
        </button>
      </div>
    </dialog>
  )
}

function SnowCanvas() {
  const canvasRef = useRef(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')

    const particles = Array.from({ length: 80 }, () => ({
      x: Math.random() * canvas.width,
      y: Math.random() * canvas.height,
      s: 1 + Math.random() * 2,
      v: 0.3 + Math.random() * 0.8,
    }))

    let animId
    function animate() {
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      ctx.fillStyle = 'rgba(168,216,234,0.6)'
      for (const p of particles) {
        ctx.beginPath()
        ctx.arc(p.x, p.y, p.s, 0, Math.PI * 2)
        ctx.fill()
        p.y += p.v
        p.x += (Math.random() - 0.5) * 0.5
        if (p.y > canvas.height) { p.y = 0; p.x = Math.random() * canvas.width }
      }
      animId = requestAnimationFrame(animate)
    }
    animate()
    return () => cancelAnimationFrame(animId)
  }, [])

  return (
    <canvas
      ref={canvasRef}
      width={window.innerWidth}
      height={window.innerHeight}
      style={{ position: 'fixed', inset: 0, pointerEvents: 'none', zIndex: -1 }}
    />
  )
}

// Shown over everything while a phone or tablet is held upright
function RotatePrompt() {
  return (
    <div role="alertdialog" aria-modal="true" aria-label="Rotate your device" style={{
      position: 'fixed', inset: 0, zIndex: 1000,
      background: 'linear-gradient(to bottom, #080f1c, #0d1f3a)',
      display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
      fontFamily: 'Courier New, monospace', color: '#a8d8ea', textAlign: 'center', padding: 24,
    }}>
      <style>{`@keyframes fh-rotate { 0%,25% { transform: rotate(0deg) } 60%,100% { transform: rotate(-90deg) } }`}</style>
      <div style={{
        width: 40, height: 66, border: '3px solid #a8d8ea', borderRadius: 8, marginBottom: 36,
        animation: 'fh-rotate 2.4s ease-in-out infinite alternate', boxSizing: 'border-box',
        display: 'flex', alignItems: 'flex-end', justifyContent: 'center', paddingBottom: 4,
      }}>
        <div style={{ width: 10, height: 3, borderRadius: 2, background: '#a8d8ea' }} />
      </div>
      <div style={{ fontSize: 18, letterSpacing: 4, marginBottom: 10 }}>ROTATE YOUR DEVICE</div>
      <div style={{ fontSize: 12, color: '#5577aa', letterSpacing: 1, lineHeight: 1.7, maxWidth: 280 }}>
        Frosthold is played in landscape. Turn your phone sideways to continue.
      </div>
      <div style={{ fontSize: 11, color: '#446688', letterSpacing: 1, lineHeight: 1.7, maxWidth: 280, marginTop: 14 }}>
        {isIOS()
          ? 'If it won\'t turn, switch off Portrait Orientation Lock in Control Centre.'
          : 'If it won\'t turn, switch on Auto-rotate in your quick settings.'}
      </div>
    </div>
  )
}

// ---- End Screen ----
function EndScreen({ won, onRestart }) {
  return (
    <div style={{
      position: 'fixed', inset: 0,
      background: won
        ? 'linear-gradient(to bottom, #0a2818, #1e5f3a)'
        : 'linear-gradient(to bottom, #1a0808, #3a1010)',
      display: 'flex', flexDirection: 'column',
      alignItems: 'center', justifyContent: 'center',
      fontFamily: 'Courier New, monospace',
      color: won ? '#a8d8ea' : '#d8a8a8',
      textAlign: 'center',
      padding: 24,
    }}>
      <div style={{ fontSize: 64, marginBottom: 16 }}>
        {won ? '🏆' : '💀'}
      </div>
      <div style={{ fontSize: 32, fontWeight: 'bold', color: '#fff', marginBottom: 8 }}>
        {won ? 'VICTORY!' : 'DEFEAT'}
      </div>
      <div style={{ fontSize: 14, marginBottom: 32, maxWidth: 360, lineHeight: 1.7 }}>
        {won
          ? "The enemy general's forces have been routed. The island is free once more."
          : "Your resistance has been crushed. The enemy general consolidates his iron grip on the frozen island."}
      </div>
      <button
        onClick={onRestart}
        style={{
          background: won ? '#27ae60' : '#c0392b',
          border: 'none', borderRadius: 4,
          color: '#fff', cursor: 'pointer',
          padding: '12px 32px', fontSize: 14,
          fontFamily: 'Courier New, monospace',
          letterSpacing: 2,
        }}
      >
        PLAY AGAIN
      </button>
    </div>
  )
}
