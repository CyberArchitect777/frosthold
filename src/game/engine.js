import * as THREE from 'three'
import { WeatherSystem } from './weather.js'
import { PlayerController } from './player.js'
import { initTerrain, sampleHeight } from './terrain.js'

// Three.js FOV is vertical, so a fixed value gets wider sideways as the screen gets wider: 85 on a
// landscape phone (about 2.2:1) gave about 126 degrees across, which looks like a fish-eye lens.
// So the view is set by how many degrees it shows ACROSS (the player's field-of-view option, see
// store/settingsStore.js), and never more than 85 degrees top to bottom.
const DEFAULT_H_FOV = 90, MAX_V_FOV = 85
function fovFor(aspect, hFov = DEFAULT_H_FOV) {
  const v = 2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(hFov / 2)) / aspect)
  return Math.min(MAX_V_FOV, THREE.MathUtils.radToDeg(v))
}

const CHUNK_SIZE = 500  // metres per terrain chunk
const MOUNTAIN_FOG = 0.0022  // thinner than the flat island's 0.0036, so the mountains can be seen
const TREE_CELL  = 4    // metres per grid square for tree collision lookups
const SETTLEMENT_VIEW_DIST = 700 // m — settlements further away are hidden (P4)
const BUILDING_CELL = 16          // m — grid square for building collision lookups (P11)
const NO_BUILDINGS = []
const GUN_COOLDOWN_MS     = 250   // C13: at most 4 rounds a second (a kill takes about 2.5 s from the snowcat)
const MISSILE_COOLDOWN_MS = 1000  // and one missile a second
// C2: both weapons fire where the crosshair points. Horizontal angle (degrees) within which a target counts.
const GUN_AIM_DEG     = 8
const MISSILE_AIM_DEG = 20
const MISSILE_SPEED   = 35   // m/s across the ground
const MISSILE_GRAVITY = 2    // m/s² (enemy missiles fall the same)
// I12: enemy vehicles between syncs. A vehicle parked on a settlement (a siege, or a factory clone)
// waits SIEGE_STANDOFF m out from it instead of among its buildings, and every vehicle drives a
// slow loop around its spot so it isn't parked. Display only: the store's positions don't change.
const SIEGE_NEAR     = 40   // m — a vehicle this close to a settlement centre is moved out
const SIEGE_STANDOFF = 70   // m from the settlement centre
const PATROL_RADIUS  = 20   // m
const PATROL_SPEED   = 3    // m/s
const SHORE_HEIGHT   = 0.5  // m — enemy vehicles stay on ground higher than this (C14)
const COMBAT_RANGE   = 200  // m — an enemy this close starts a fight
// Enemy tanks in a fight: each keeps its distance, drives behind a rise while it reloads, comes out to
// a spot with a clear view, halts to aim and fire, then moves on. The halt is the player's best chance.
const TANK_NEAR       = 55    // m from the player — the distances a tank likes to keep
const TANK_FAR        = 115
const TANK_CROWDED    = 40    // m — closer than this, it breaks off and makes for somewhere else
const TANK_FIRE_RANGE = 150   // m — it doesn't shoot from further away
const TANK_SPEED      = 9     // m/s
const TANK_REVERSE    = 5     // m/s
const TANK_ACCEL      = 4     // m/s²
const TANK_TURN       = 1.2   // radians/s
const TANK_AIM_TIME   = 1.5   // s halted with the turret on the player before it fires
const TANK_LINGER     = 1.0   // s it stays put after firing
const TANK_EYE        = 1.5   // m above the ground: what it sees and is seen by
const TURRET_TURN     = Math.PI / 4          // radians/s (45°/s)
const TURRET_AIM      = 10 * Math.PI / 180   // fires only when within 10° of the player
const ENEMY_MISSILE_SPEED = 28  // m/s
// The gun is at its best up to GUN_FULL_RANGE, falling to GUN_FAR_FACTOR of that at GUN_FAR_RANGE and beyond
const GUN_FULL_RANGE = 50, GUN_FAR_RANGE = 150, GUN_FAR_FACTOR = 0.4
// N9: flags over settlements the enemy holds or besieges, and burnt-out sabotaged buildings
const FLAG_COLOUR = { captured: 0xb3201c, contested: 0xe07a1c }
const CHARRED_COLOUR = 0x231d1a

const angleDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b))

// Whether the ground leaves a clear line between two points
function clearLine(ax, ay, az, bx, by, bz) {
  const n = Math.ceil(Math.hypot(bx - ax, bz - az) / 4)
  for (let i = 1; i < n; i++) {
    const f = i / n
    if (sampleHeight(ax + (bx - ax) * f, az + (bz - az) * f) > ay + (by - ay) * f) return false
  }
  return true
}

// A stable number in [0, 1) from a string (an enemy vehicle's id)
function hash01(str) {
  let h = 2166136261
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) }
  return (h >>> 0) / 4294967296
}

// Half-width (x) and half-depth (z) of each building's footprint, in metres —
// used for its foundation and for collisions
const BUILDING_FOOTPRINT = {
  church:            [1.6, 2.95],
  store:             [2.5, 1.75],
  police_station:    [2.0, 1.8],
  garage:            [2.9, 2.15],
  paramotor_hanger:  [3.65, 2.65],
  heat_mine:         [1.3, 1.3],
  magazine:          [1.85, 1.35],
  bunker:            [1.6, 1.6],
  synthesis_factory: [2.6, 3.15],
  house:             [1.4, 1.1],
}
const CHUNK_SEGS = 256  // segments per chunk — gives ~2 m vertex spacing (~8 vertices per 15 m dune)

// Simple seeded LCG — deterministic tree placement independent of Math.random()
function seededRng(seed) {
  let s = seed >>> 0
  return () => {
    s = Math.imul(s, 1664525) + 1013904223 | 0
    return (s >>> 0) / 4294967296
  }
}

// Detect device performance tier
export function detectPerformanceTier() {
  const cores = navigator.hardwareConcurrency ?? 2
  const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)

  if (isMobile && cores <= 4) return 'low'
  if (isMobile) return 'mid'
  return 'high'
}

export class GameEngine {
  constructor(canvas, worldSeed, tier = 'high', startPosition = { x: 0, z: 22 }, audioManager = null, terrainType = 'flat') {
    this.canvas = canvas
    this.worldSeed = worldSeed
    this.terrainType = terrainType
    this.tier = tier
    this.startPosition = startPosition
    this._audio = audioManager

    this.isRunning = false
    this.isPaused = false
    this.lastTime = 0
    this.frameCount = 0
    this.fps = 0          // frames drawn per second, measured over the last full second
    this.fpsSeconds = 0   // how many of those have been measured
    this.fpsTimer = 0

    this._chunks = new Map()
    this._lastChunkKey = null
    this._collisionCooldown = 0

    // Combat state
    this._enemyVehicleData = []     // live 3D positions [{ id, x, z, sx, sz, bx, bz, angle, dir, heading }] (I12)
    this._enemyFightSpots = new Map() // id → { x, z, sx, sz }: where a vehicle ended a fight (C11)
    this._settlementStatus = { captured: [], contested: [], sabotaged: [] } // N9
    this._combatActive = false
    this._combatEnemies = []        // [{ id, x, z, vx, vz, speed, heading, turretYaw, state, goal, fireTimer, hits, … }]
    this._combatEnemyMeshes = new Map() // id → { body, turret, bodyGeo, turretGeo, barrelGeo, mat }
    this._playerMissiles = []       // { mesh, x, z, y, vx, vy, vz }
    this._enemyMissiles = []        // { mesh, x, z, y, vx, vy, vz }
    this._missileMat = null
    this._travelMode = 'ski'        // tracked for gun accuracy
    this._explosionEffects = []     // active explosion animations

    // World enemy vehicle rendering (visible at all times in 3D)
    this._worldEnemyMeshes = new Map() // vehicleId → { mesh, bodyGeo, mat }

    // Snipe mode state
    this._snipeActive = false
    this._snipeX = 0; this._snipeY = 0; this._snipeZ = 0
    this._snipeRange = 0
    this._snipeEnemyFireTimer = 0
    this._snipeVehicleHits = {}     // vehicleId → hit count for gun
    this._snipeYaw = 0              // camera yaw while sniping
    this._snipePitch = 0            // camera pitch while sniping

    this.onUpdate = null       // callback({ position, rotation, speed, fuelDrain, dt, … })
    this.onCombatEvent = null  // callback({ type, vehicleId, damage, mode, destroyed })

    this._init()
  }

  _init() {
    const { canvas, tier } = this

    // Seed the procedural terrain
    initTerrain(this.worldSeed, this.terrainType)

    // Renderer
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: tier === 'high',
      powerPreference: 'high-performance',
    })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, tier === 'low' ? 1 : 2))
    this.renderer.setSize(canvas.clientWidth || window.innerWidth, canvas.clientHeight || window.innerHeight, false)
    this.renderer.shadowMap.enabled = tier !== 'low'
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.2

    // Scene
    this.scene = new THREE.Scene()
    this.scene.background = new THREE.Color(0x2e5580)

    // Camera
    const aspect = (canvas.clientWidth || window.innerWidth) / (canvas.clientHeight || window.innerHeight)
    this.hFov = DEFAULT_H_FOV   // degrees across; App sets it from the Options screen (setViewWidth)
    this.camera = new THREE.PerspectiveCamera(fovFor(aspect, this.hFov), aspect, 0.1, 3000)
    this.camera.position.set(this.startPosition.x, 2, this.startPosition.z)

    // Lighting
    this._setupLighting()

    // Weather
    this.weather = new WeatherSystem(this.scene, tier)
    if (this.terrainType === 'mountains') this.scene.fog.density = MOUNTAIN_FOG

    // Player
    this.player = new PlayerController(this.camera)

    // Solid backstop below the ocean floor (−2 m)
    this._buildGroundBackstop()

    // Water plane at sea level — covers all ocean areas
    this._buildWater()

    if (this.terrainType === 'mountains') this._buildBackdrop()

    // Trees across the island
    this._buildTrees()

    // Initial terrain chunks around start position
    this._rebuildTerrain(this.startPosition.x, this.startPosition.z)

    // Resize handler
    this._handleResize = this._onResize.bind(this)
    window.addEventListener('resize', this._handleResize)

    this._onContextLost     = () => { this._contextLost = true }
    this._onContextRestored = () => { this._contextLost = false }
    canvas.addEventListener('webglcontextlost', this._onContextLost)
    canvas.addEventListener('webglcontextrestored', this._onContextRestored)
  }

  _setupLighting() {
    const ambient = new THREE.AmbientLight(0xaabbcc, 0.6)
    this.scene.add(ambient)

    const sun = new THREE.DirectionalLight(0xfff5e0, 1.2)
    sun.position.set(1000, 800, 500)
    sun.castShadow = this.tier !== 'low'

    if (this.tier !== 'low') {
      sun.shadow.camera.left   = -33
      sun.shadow.camera.right  =  33
      sun.shadow.camera.top    =  33
      sun.shadow.camera.bottom = -33
      sun.shadow.mapSize.width  = this.tier === 'high' ? 2048 : 1024
      sun.shadow.mapSize.height = this.tier === 'high' ? 2048 : 1024
      sun.shadow.bias = -0.001
    }

    this.scene.add(sun)
    this.sun = sun

    const hemi = new THREE.HemisphereLight(0x2e5580, 0xccddee, 0.5)
    this.scene.add(hemi)
  }

  _buildGroundBackstop() {
    // Opaque plane below the ocean floor — catches any gaps in terrain geometry.
    const geo = new THREE.PlaneGeometry(10000, 10000)
    geo.rotateX(-Math.PI / 2)
    const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.04, 0.10, 0.20) })
    const mesh = new THREE.Mesh(geo, mat)
    mesh.position.y = -6
    this.scene.add(mesh)
  }

  _buildWater() {
    // Flat opaque plane at sea level covering the full world extent.
    const geo = new THREE.PlaneGeometry(10000, 10000)
    geo.rotateX(-Math.PI / 2)
    const mat = new THREE.MeshLambertMaterial({
      color: new THREE.Color(0.04, 0.10, 0.22),
      emissive: new THREE.Color(0.0, 0.02, 0.06),
    })
    const mesh = new THREE.Mesh(geo, mat)
    mesh.position.y = 0.05
    this.scene.add(mesh)
  }

  // Mountainous terrain: the whole island as one coarse mesh, so far mountains show beyond the detailed
  // chunks (they'd be missing, with their trees in mid-air). It's cut away where chunks are loaded.
  _buildBackdrop() {
    const SIZE = 3500, SEGS = 175   // 20 m squares
    const geo = new THREE.PlaneGeometry(SIZE, SIZE, SEGS, SEGS)
    geo.rotateX(-Math.PI / 2)
    const pos = geo.attributes.position
    for (let i = 0; i < pos.count; i++) pos.setY(i, sampleHeight(pos.getX(i), pos.getZ(i)))
    geo.computeVertexNormals()
    const mat = new THREE.MeshLambertMaterial({
      color: new THREE.Color(0.92, 0.96, 1.0),
      emissive: new THREE.Color(0.0, 0.02, 0.05),
    })
    this._backdropHole = { value: new THREE.Vector3() }   // centre x, z and half-width of the loaded square
    mat.onBeforeCompile = shader => {
      shader.uniforms.uHole = this._backdropHole
      shader.vertexShader = 'varying vec2 vGround;\n' + shader.vertexShader
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGround = position.xz;')
      shader.fragmentShader = 'varying vec2 vGround;\nuniform vec3 uHole;\n' + shader.fragmentShader
        .replace('#include <clipping_planes_fragment>',
          '#include <clipping_planes_fragment>\nvec2 fromHole = abs(vGround - uHole.xy);\nif (max(fromHole.x, fromHole.y) < uHole.z) discard;')
    }
    this._backdrop = new THREE.Mesh(geo, mat)
    this.scene.add(this._backdrop)
  }

  // The 5×5 chunks once they're all built; until then only the 3×3 that are always there
  _cutBackdrop() {
    if (!this._backdropHole) return
    const [cx, cz] = this._lastChunkKey.split(',').map(Number)
    this._backdropHole.value.set(cx * CHUNK_SIZE, cz * CHUNK_SIZE, CHUNK_SIZE * (this._chunkQueue.length > 0 ? 1.5 : 2.5))
  }

  _buildTrees() {
    const rng   = seededRng(this.worldSeed ^ 0xf00dcafe)
    const STEP  = 40    // grid spacing (m)
    const JIT   = 15    // max jitter (m)
    const MIN_H = 0.5   // don't plant in shallow coastal strips
    const DENSITY = this.tier === 'low' ? 0.60 : this.tier === 'mid' ? 0.90 : 1.00

    const trunkGeo = new THREE.CylinderGeometry(0.09, 0.14, 1.1, 5)
    const coneLoGeo = new THREE.ConeGeometry(1.1, 2.2, 6)
    const coneHiGeo = new THREE.ConeGeometry(0.65, 1.6, 6)
    const trunkMat = new THREE.MeshLambertMaterial({ color: 0x3b2210 })
    const leafMat  = new THREE.MeshLambertMaterial({ color: 0x1b3d18 })

    const pts = []
    for (let gz = -1950; gz <= 1950; gz += STEP) {
      for (let gx = -1950; gx <= 1950; gx += STEP) {
        const wx = gx + (rng() - 0.5) * JIT * 2
        const wz = gz + (rng() - 0.5) * JIT * 2
        const den = rng()
        const sc  = 0.55 + rng() * 0.95
        const h   = sampleHeight(wx, wz)
        if (h < MIN_H || den > DENSITY) continue
        pts.push({ wx, wz, h, sc })
      }
    }

    // top: height of the tree's tip (upper cone centre 2.6 × scale + half its 1.6 m × 0.65 height)
    this._treePositions = pts.map(p => ({ x: p.wx, z: p.wz, top: p.h + 3.15 * p.sc }))
    // Trees bucketed by TREE_CELL-sized grid squares, so collision checks only nearby ones (P9)
    this._treeGrid = new Map()
    for (const t of this._treePositions) {
      const key = `${Math.floor(t.x / TREE_CELL)},${Math.floor(t.z / TREE_CELL)}`
      if (!this._treeGrid.has(key)) this._treeGrid.set(key, [])
      this._treeGrid.get(key).push(t)
    }

    const n = pts.length
    const trunkMesh = new THREE.InstancedMesh(trunkGeo, trunkMat, n)
    const coneLoMesh = new THREE.InstancedMesh(coneLoGeo, leafMat, n)
    const coneHiMesh = new THREE.InstancedMesh(coneHiGeo, leafMat, n)
    trunkMesh.castShadow = coneLoMesh.castShadow = coneHiMesh.castShadow = false

    const dummy = new THREE.Object3D()
    pts.forEach(({ wx, wz, h, sc }, i) => {
      // trunk
      dummy.position.set(wx, h + 0.55 * sc, wz)
      dummy.scale.setScalar(sc)
      dummy.updateMatrix()
      trunkMesh.setMatrixAt(i, dummy.matrix)

      // lower (wide) cone
      dummy.position.set(wx, h + 1.5 * sc, wz)
      dummy.updateMatrix()
      coneLoMesh.setMatrixAt(i, dummy.matrix)

      // upper (narrow) cone
      dummy.position.set(wx, h + 2.6 * sc, wz)
      dummy.scale.setScalar(sc * 0.65)
      dummy.updateMatrix()
      coneHiMesh.setMatrixAt(i, dummy.matrix)
    })

    trunkMesh.instanceMatrix.needsUpdate  = true
    coneLoMesh.instanceMatrix.needsUpdate = true
    coneHiMesh.instanceMatrix.needsUpdate = true

    this.scene.add(trunkMesh, coneLoMesh, coneHiMesh)
    this._treeMeshes = [trunkMesh, coneLoMesh, coneHiMesh]
    this._treeGeos   = [trunkGeo, coneLoGeo, coneHiGeo]
    this._treeMats   = [trunkMat, leafMat]
  }

  _buildChunk(cx, cz) {
    const segs = this.tier === 'low' ? 64 : this.tier === 'mid' ? 128 : CHUNK_SEGS
    const geo = new THREE.PlaneGeometry(CHUNK_SIZE, CHUNK_SIZE, segs, segs)
    geo.rotateX(-Math.PI / 2)

    const positions = geo.attributes.position
    const originX = cx * CHUNK_SIZE
    const originZ = cz * CHUNK_SIZE

    for (let i = 0; i < positions.count; i++) {
      const wx = positions.getX(i) + originX
      const wz = positions.getZ(i) + originZ
      positions.setY(i, sampleHeight(wx, wz))
    }

    geo.computeVertexNormals()

    const mat = new THREE.MeshLambertMaterial({
      color: new THREE.Color(0.92, 0.96, 1.0),
      emissive: new THREE.Color(0.0, 0.02, 0.05),
      side: THREE.DoubleSide,
    })

    const mesh = new THREE.Mesh(geo, mat)
    mesh.position.set(originX, 0, originZ)
    mesh.receiveShadow = true
    return mesh
  }

  _rebuildTerrain(playerX, playerZ) {
    const cx = Math.round(playerX / CHUNK_SIZE)
    const cz = Math.round(playerZ / CHUNK_SIZE)
    const key = `${cx},${cz}`

    if (key === this._lastChunkKey) return
    this._lastChunkKey = key

    // Remove chunks more than 2 away
    for (const [k, mesh] of this._chunks) {
      const [ox, oz] = k.split(',').map(Number)
      if (Math.abs(ox - cx) > 3 || Math.abs(oz - cz) > 3) {
        this.scene.remove(mesh)
        mesh.geometry.dispose()
        mesh.material.dispose()
        this._chunks.delete(k)
      }
    }

    // Missing chunks in the 5×5 grid around the player (P7): the 3×3 nearest are built now (only
    // after a jump, e.g. start-up or switching character: walking over a boundary they already
    // exist), the outer ring is queued nearest first and built one per frame by _buildQueuedChunk
    this._chunkQueue = []
    for (let dz = -2; dz <= 2; dz++) {
      for (let dx = -2; dx <= 2; dx++) {
        const nx = cx + dx, nz = cz + dz
        if (this._chunks.has(`${nx},${nz}`)) continue
        if (Math.abs(dx) <= 1 && Math.abs(dz) <= 1) this._addChunk(nx, nz)
        else this._chunkQueue.push([nx, nz, dx * dx + dz * dz])
      }
    }
    this._chunkQueue.sort((a, b) => a[2] - b[2])
  }

  _addChunk(cx, cz) {
    const mesh = this._buildChunk(cx, cz)
    this.scene.add(mesh)
    this._chunks.set(`${cx},${cz}`, mesh)
  }

  _buildQueuedChunk() {
    const next = this._chunkQueue?.shift()
    if (next && !this._chunks.has(`${next[0]},${next[1]}`)) this._addChunk(next[0], next[1])
  }

  _onResize() {
    const { canvas, camera, renderer } = this
    const w = canvas.clientWidth || window.innerWidth
    const h = canvas.clientHeight || window.innerHeight
    camera.aspect = w / h
    camera.fov = fovFor(camera.aspect, this.hFov)
    camera.updateProjectionMatrix()
    renderer.setSize(w, h, false)
  }

  // Field of view in degrees across (Options screen). Takes effect on the next frame drawn.
  setViewWidth(deg) {
    this.hFov = deg
    this.camera.fov = fovFor(this.camera.aspect, deg)
    this.camera.updateProjectionMatrix()
  }

  setGyroInput(gamma, beta) { this.player.setGyroInput(gamma, beta) }
  setTravelMode(mode) {
    this._travelMode = mode
    this.player.setTravelMode(mode)
  }

  // Going into the 3D view at a settlement: start a little way out from it, facing away,
  // so skis, a snowcat or a paramotor don't go straight into its buildings.
  leaveSettlement() {
    const START_DIST = 20  // m from the settlement centre
    const p = this.player
    let near = null, nearD = Infinity
    for (const s of this._settlementData ?? []) {
      const d = Math.hypot(p.position.x - s.x, p.position.z - s.z)
      if (d < nearD) { near = s; nearD = d }
    }
    if (!near || nearD >= START_DIST) return
    // Outward direction: away from the centre, or the current heading if standing on it
    let dx = p.position.x - near.x, dz = p.position.z - near.z
    if (nearD < 1) { dx = -Math.sin(p.rotation.y); dz = -Math.cos(p.rotation.y) }
    const len = Math.hypot(dx, dz)
    dx /= len; dz /= len
    const x = near.x + dx * START_DIST, z = near.z + dz * START_DIST
    const lift = p.travelMode === 'paramotor' ? 2 : 0.5
    p.position.set(x, Math.max(0, sampleHeight(x, z)) + lift, z)
    p.rotation.set(0, Math.atan2(-dx, -dz), 0)  // forward is (-sin y, -cos y)
    p.setTravelMode(p.travelMode)  // start from rest (a paramotor gets its take-off run)
    this._collisionCooldown = 1.5
    this.camera.position.copy(p.position)
    this._rebuildTerrain(x, z)
  }
  setTouchForward(active)  { this.player.setTouchForward(active) }
  setTouchBrake(active)    { this.player.setTouchBrake(active) }
  setTouchLeft(active)     { this.player.setTouchLeft(active) }
  setTouchRight(active)    { this.player.setTouchRight(active) }

  look(dYaw, dPitch)       { if (!this.isPaused) this.player.look(dYaw, dPitch) }
  endLook()                { this.player.endLook() }

  pause() {
    this.isPaused = true
    this.player.endLook(true)
  }
  resume() {
    this.isPaused = false
    this.lastTime = performance.now()
    this._onResize()  // the window may have changed (e.g. a phone rotated) while hidden
  }

  // A phone can drop the WebGL context while the app is in the background; if it never
  // comes back, App rebuilds the engine on a fresh canvas
  isContextLost() { return this._contextLost || this.renderer.getContext().isContextLost() }

  start() {
    this.isRunning = true
    this.lastTime = performance.now()
    this._loop()
  }

  stop() { this.isRunning = false }

  _loop() {
    if (!this.isRunning) return
    // Next frame is booked first, so one failing frame can't stop the 3D view for good
    requestAnimationFrame(() => this._loop())
    try {
      this._frame()
    } catch (e) {
      if (!this._frameErrorLogged) console.error('Frosthold: 3D frame failed', e)
      this._frameErrorLogged = true
    }
  }

  _frame() {
    const now = performance.now()
    const elapsed = (now - this.lastTime) / 1000
    const dt = Math.min(elapsed, 0.05)
    this.lastTime = now

    // Real time, not the capped dt, or anything under 20 a second reads too high. Not while paused, nor
    // across a gap of over 2 s (the app was in the background).
    if (this.isPaused || elapsed > 2) {
      this.frameCount = this.fpsTimer = 0
    } else {
      this.frameCount++
      this.fpsTimer += elapsed
      if (this.fpsTimer >= 1) {
        this.fps = Math.round(this.frameCount / this.fpsTimer)
        this.fpsSeconds++
        this.frameCount = this.fpsTimer = 0
      }
    }

    if (!this.isPaused) this._update(dt)

    // While paused (pause menu, or the canvas hidden behind another screen) nothing moves,
    // so redraw only twice a second, enough to catch a window resize (P8)
    if (!this.isPaused || now - (this._pausedRenderAt ?? 0) > 500) {
      this._pausedRenderAt = now
      this.renderer.render(this.scene, this.camera)
    }
  }

  _update(dt) {
    let playerState
    let landed = false

    if (this._snipeActive) {
      // Player is stationary while sniping — freeze physics
      playerState = {
        position: this.player.position.clone(),
        speed: 0,
        rotation: { y: this.player.rotation.y },
        travelMode: this.player.travelMode,
      }
    } else {
      playerState = this.player.update(dt)
      // Detect paramotor landing (player.js sets travelMode internally on touchdown)
      landed = this._travelMode === 'paramotor' && playerState.travelMode === 'ski'
      if (landed) this._travelMode = 'ski'
    }

    // Per-frame audio update (skip in snipe mode — player is stationary)
    if (!this._snipeActive && this._audio) {
      const fwdX = -Math.sin(playerState.rotation.y)
      const fwdZ = -Math.cos(playerState.rotation.y)
      const hAhead  = sampleHeight(playerState.position.x + fwdX, playerState.position.z + fwdZ)
      const hBehind = sampleHeight(playerState.position.x - fwdX, playerState.position.z - fwdZ)
      const slopeGradient = (hAhead - hBehind) / 2  // positive = uphill, negative = downhill
      this._audio.update(dt, this._travelMode, playerState.speed, slopeGradient, playerState.velocity.y, playerState.rotation.y)
    }

    // Snipe mode: override camera to fixed position + independent rotation
    if (this._snipeActive) {
      this.camera.position.set(this._snipeX, this._snipeY, this._snipeZ)
      const euler = new THREE.Euler(this._snipePitch, this._snipeYaw, 0, 'YXZ')
      this.camera.quaternion.setFromEuler(euler)

      this._snipeEnemyFireTimer -= dt
      if (this._snipeEnemyFireTimer <= 0) {
        this._snipeEnemyFireTimer = 4 + Math.random() * 5
        const inRange = this._enemyVehicleData.some(v =>
          Math.hypot(v.x - this._snipeX, v.z - this._snipeZ) < this._snipeRange
        )
        if (inRange && this.onCombatEvent) this.onCombatEvent({ type: 'snipeEnemyFire' })
      }
    }

    this._rebuildTerrain(playerState.position.x, playerState.position.z)
    this._buildQueuedChunk()
    this._cutBackdrop()
    this._cullSettlements()

    // Keep shadow camera centred on player
    if (this.sun) {
      this.sun.position.set(
        playerState.position.x + 11,
        // On the mountains the light has to climb with the player
        this.terrainType === 'mountains' ? playerState.position.y + 6 : 9,
        playerState.position.z + 6
      )
      this.sun.target.position.copy(playerState.position)
      this.sun.target.updateMatrixWorld()
    }

    this.weather.update(dt, this.camera.position)

    // Collision detection — trees and buildings, with 1.5 s cooldown to avoid repeated hits
    this._collisionCooldown = Math.max(0, this._collisionCooldown - dt)
    let collisionDamage = 0
    let buildingCrash = false
    const spd = playerState.speed
    if (this._collisionCooldown === 0 && spd > 0.5) {
      const px = playerState.position.x, pz = playerState.position.z

      if (this._treeGrid) {
        // The 1 m hit radius is smaller than a cell, so the player's cell and its neighbours cover it
        const cx = Math.floor(px / TREE_CELL), cz = Math.floor(pz / TREE_CELL)
        search:
        for (let gx = cx - 1; gx <= cx + 1; gx++) {
          for (let gz = cz - 1; gz <= cz + 1; gz++) {
            for (const t of this._treeGrid.get(`${gx},${gz}`) ?? []) {
              if (playerState.position.y > t.top) continue  // flying over it
              if (Math.hypot(t.x - px, t.z - pz) < 1.0) {
                collisionDamage = Math.max(5, Math.round(spd * 2.5))
                this._collisionCooldown = 1.5
                this._audio?.playCollision()
                break search
              }
            }
          }
        }
      }

    }

    // Buildings are solid across their whole footprint: push the player back out.
    // Only a fast hit is a crash (damage, back to the Team screen); a slow one just stops you.
    if (!this._snipeActive && this._buildingPositions) {
      const R = 0.4          // the player's own half-width
      const TOP = 8          // m — flying higher than this above a building clears it
      const CRASH_SPEED = 4  // m/s
      const p = this.player.position
      let hit = false
      for (const b of this._buildingsNear(p.x, p.z)) {
        const ox = b.hw + R - Math.abs(p.x - b.x)
        const oz = b.hd + R - Math.abs(p.z - b.z)
        if (ox <= 0 || oz <= 0 || p.y - b.y > TOP) continue
        if (ox < oz) p.x += (p.x >= b.x ? 1 : -1) * ox
        else         p.z += (p.z >= b.z ? 1 : -1) * oz
        hit = true
      }
      if (hit) {
        this.player.velocity.x = 0
        this.player.velocity.z = 0
        this.player._skiingActive = false
        this.player._braking = false
        playerState.position.copy(p)
        this.camera.position.x = p.x
        this.camera.position.z = p.z
        if (spd > CRASH_SPEED && this._collisionCooldown === 0 && collisionDamage === 0) {
          collisionDamage = Math.max(10, Math.round(spd * 5))
          this._collisionCooldown = 1.5
          buildingCrash = true
          this._audio?.playCollision()
        }
      }
    }

    this._updateExplosions(dt)

    // Enemy vehicles drive their loops, then combat update or proximity check
    this._updateEnemyPatrol(dt)
    if (this._enemyVehicleData.length > 0) {
      const px = playerState.position.x, pz = playerState.position.z
      for (const v of this._enemyVehicleData) {
        if (Math.hypot(v.x - px, v.z - pz) < COMBAT_RANGE) this._enterCombat(v)
      }
    }
    if (this._combatActive) this._updateCombat(dt)

    if (this.onUpdate) {
      let nearSettlement = null
      if (this._settlementData) {
        for (const s of this._settlementData) {
          const d = Math.hypot(playerState.position.x - s.x, playerState.position.z - s.z)
          if (d < 8) { nearSettlement = s; break }
        }
      }

      const groundH = sampleHeight(playerState.position.x, playerState.position.z)
      this.onUpdate({
        position: playerState.position,
        rotation: playerState.rotation,
        speed: playerState.speed,
        fuelDrain: this.player.getFuelDrain(dt),
        landingDamage: this.player.consumeLandingDamage(),
        landed,
        collisionDamage,
        buildingCrash,
        nearSettlement,
        combatEnemies: this._combatEnemies.map(e => ({ x: e.x, z: e.z })),
        dt,
        debug: {
          groundHeight: groundH,
          offset: playerState.position.y - groundH,
          playerY: playerState.position.y,
        },
      })
    }
  }

  // Put the player at a character's saved spot (switching character, G4).
  placePlayer({ x, z, rotationY = 0, travelMode = 'ski' }) {
    if (this._combatActive) this._endCombat('retreat')
    const p = this.player
    p.position.set(x, sampleHeight(x, z) + 2, z)
    p.velocity.set(0, 0, 0)
    p.rotation.set(0, rotationY, 0)
    p.travelMode = travelMode
    p._skiingActive = false
    p._braking = false
    p._landingDamage = 0
    this._travelMode = travelMode
    this._collisionCooldown = 1.5
    this.camera.position.copy(p.position)
    this._rebuildTerrain(x, z)
  }

  // End real-time combat (used when the active character goes down).
  endCombat() {
    if (this._combatActive) this._endCombat('retreat')
  }

  // Abandoned snowcats and paramotors, left where they were parked (N8)
  setAbandonedVehicles(vehicles) {
    this._vehicleData = vehicles ?? []
    if (!this._abandonedMeshes) this._abandonedMeshes = new Map()  // id → THREE.Group
    const ids = new Set(this._vehicleData.map(v => v.id))
    for (const [id, group] of this._abandonedMeshes) {
      if (!ids.has(id)) { this.scene.remove(group); this._abandonedMeshes.delete(id) }
    }
    for (const v of this._vehicleData) {
      if (this._abandonedMeshes.has(v.id)) continue
      const group = v.type === 'snowcat' ? this._makeSnowcatMesh() : this._makeParamotorMesh()
      group.position.set(v.x, sampleHeight(v.x, v.z), v.z)
      group.rotation.y = (v.x * 7 + v.z * 13) % (Math.PI * 2)  // some variety, stable per spot
      this.scene.add(group)
      this._abandonedMeshes.set(v.id, group)
    }
  }

  // Geometry and materials shared by every abandoned vehicle
  _vehicleParts() {
    if (!this._vparts) {
      const box = (w, h, d) => new THREE.BoxGeometry(w, h, d)
      this._vparts = {
        catBody:   box(1.9, 0.7, 3.6),
        catCab:    box(1.7, 0.95, 1.5),
        track:     box(0.5, 0.75, 3.9),
        roadWheel: new THREE.CylinderGeometry(0.28, 0.28, 0.52, 10).rotateZ(Math.PI / 2),
        windscreen: box(1.4, 0.5, 0.05),
        sideWindow: box(0.05, 0.45, 1.1),
        rackPost:  box(0.08, 0.5, 0.08),
        rackRail:  box(0.08, 0.08, 1.5),
        rackBar:   box(1.78, 0.08, 0.08),
        headlight: box(0.3, 0.2, 0.05),
        gunMount:  box(0.3, 0.3, 0.3),
        gun:       new THREE.CylinderGeometry(0.06, 0.06, 0.9, 6).rotateX(Math.PI / 2),
        cage:      new THREE.TorusGeometry(0.9, 0.05, 6, 20),
        seat:      box(0.6, 0.5, 0.5),
        wing:      box(3.2, 0.08, 1.2),
        catMat:    new THREE.MeshLambertMaterial({ color: 0xc08a2e }),   // amber, unlike the enemy's olive
        cabMat:    new THREE.MeshLambertMaterial({ color: 0xd9a441 }),
        glassMat:  new THREE.MeshLambertMaterial({ color: 0x9fd3ea }),
        lightMat:  new THREE.MeshLambertMaterial({ color: 0xfff3b0, emissive: 0x665f30 }),
        darkMat:   new THREE.MeshLambertMaterial({ color: 0x222222 }),
        metalMat:  new THREE.MeshLambertMaterial({ color: 0x9aa4ad }),
        wingMat:   new THREE.MeshLambertMaterial({ color: 0xd04a2a }),
      }
    }
    return this._vparts
  }

  // A tracked civilian snowcat with a mounted gun: cab at the front (−z), cargo rack at the back
  _makeSnowcatMesh() {
    const p = this._vehicleParts()
    const g = new THREE.Group()
    const add = (geo, mat, x, y, z) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; g.add(m) }
    for (const x of [-1.1, 1.1]) {
      add(p.track, p.darkMat, x, 0.38, 0)
      for (const z of [-1.35, -0.45, 0.45, 1.35]) add(p.roadWheel, p.metalMat, x, 0.36, z)
    }
    add(p.catBody, p.catMat, 0, 0.95, 0)
    add(p.catCab, p.cabMat, 0, 1.775, -0.8)
    add(p.windscreen, p.glassMat, 0, 1.85, -1.56)
    for (const x of [-0.86, 0.86]) add(p.sideWindow, p.glassMat, x, 1.85, -0.8)
    for (const x of [-0.6, 0.6]) add(p.headlight, p.lightMat, x, 1.05, -1.81)
    for (const x of [-0.85, 0.85]) {
      for (const z of [0.3, 1.7]) add(p.rackPost, p.darkMat, x, 1.55, z)
      add(p.rackRail, p.darkMat, x, 1.8, 1.0)
    }
    add(p.rackBar, p.darkMat, 0, 1.8, 1.7)
    add(p.gunMount, p.darkMat, 0, 2.4, -0.6)
    add(p.gun, p.darkMat, 0, 2.45, -1.1)
    return g
  }

  // A paramotor frame on the snow with its wing laid out behind
  _makeParamotorMesh() {
    const p = this._vehicleParts()
    const g = new THREE.Group()
    const add = (geo, mat, x, y, z) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; g.add(m) }
    add(p.cage, p.metalMat, 0, 0.95, 0)
    add(p.seat, p.darkMat, 0, 0.3, 0.2)
    add(p.wing, p.wingMat, 0, 0.05, 2.2)
    return g
  }

  // Build meshes for a single building type, positioned at world (wx, groundY, wz).
  // Returns an array of THREE.Mesh to add to the scene.
  _makeBuildingMeshes(type, wx, wz) {
    const groundY = sampleHeight(wx, wz)
    const meshes = []

    // Materials and geometries are shared by every building that uses the same colour or shape
    // (P4: there used to be one of each per part, thousands in all). See _sharedPart.
    const mat = (hex) => this._sharedPart(`m${hex}`, () => new THREE.MeshLambertMaterial({ color: hex }))
    const box = (w, h, d) => this._sharedPart(`b${w},${h},${d}`, () => new THREE.BoxGeometry(w, h, d))
    const cone4 = (r, h) => this._sharedPart(`c${r},${h}`, () => { const g = new THREE.ConeGeometry(r * Math.SQRT2, h, 4); g.rotateY(Math.PI / 4); return g })
    const cyl = (r, h, seg = 8) => this._sharedPart(`y${r},${h},${seg}`, () => new THREE.CylinderGeometry(r, r, h, seg))

    const place = (geo, mat, x, y, z, ry = 0, scale = null) => {
      const m = new THREE.Mesh(geo, mat)
      m.position.set(wx + x, groundY + y, wz + z)
      if (scale) m.scale.set(...scale)
      if (ry) m.rotation.y = ry
      m.castShadow = true
      m.receiveShadow = true
      meshes.push(m)
    }

    // Foundation: on a slope, fill from the lowest ground under the footprint up to the
    // floor so the building sits on the hill with no gap underneath
    const [hw, hd] = BUILDING_FOOTPRINT[type] ?? BUILDING_FOOTPRINT.house
    let lowest = groundY
    for (const [fx, fz] of [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]]) {
      lowest = Math.min(lowest, sampleHeight(wx + fx * hw, wz + fz * hd))
    }
    if (groundY - lowest > 0.05) {
      const h = groundY - lowest + 0.3  // reaches a little below the ground
      place(box(1, 1, 1), mat(0x5a5a55), 0, -h / 2 + 0.05, 0, 0, [hw * 2, h, hd * 2]) // a shared unit box, scaled
    }

    switch (type) {
      case 'church': {
        // Stone nave + tall steeple
        place(box(3.2, 2.2, 4.5), mat(0xc8b89a), 0, 1.1, 0)         // nave
        place(cone4(1.8, 1.2), mat(0x2a3520), 0, 2.2, 0)              // nave roof
        place(box(1.1, 3.5, 1.1), mat(0xc8b89a), 0, 1.75, -2.4)     // tower
        place(cone4(0.85, 1.8), mat(0x2a3520), 0, 3.5, -2.4)          // spire
        break
      }
      case 'store': {
        // Wide shopfront with flat roof overhang
        place(box(4.5, 1.4, 3.0), mat(0x8a7060), 0, 0.7, 0)          // body
        place(box(5.0, 0.15, 3.5), mat(0x4a3018), 0, 1.5, 0)         // flat roof slab
        place(box(4.4, 0.6, 0.2),  mat(0x6a5040), 0, 0.8, -1.55)    // shopfront board
        break
      }
      case 'police_station': {
        // Solid 2-storey block
        place(box(4.0, 2.4, 3.2), mat(0x8a9090), 0, 1.2, 0)          // body
        place(cone4(2.2, 0.9), mat(0x2a3035), 0, 2.45, 0)             // roof
        place(box(0.6, 2.4, 0.6), mat(0x6a7878), -1.5, 1.2, -1.5)   // corner pillar
        place(box(0.6, 2.4, 0.6), mat(0x6a7878),  1.5, 1.2, -1.5)   // corner pillar
        break
      }
      case 'garage': {
        // Low wide workshop
        place(box(5.5, 1.5, 4.0), mat(0x6a6060), 0, 0.75, 0)         // body
        place(box(5.8, 0.18, 4.3), mat(0x3a3030), 0, 1.59, 0)        // flat roof
        place(box(2.4, 1.2, 0.15), mat(0x3a3030), 0, 0.75, -2.05)   // door panel
        break
      }
      case 'paramotor_hanger': {
        // Hangar — wide curved-ish roof (approximated with a wide box + wedge top)
        place(box(7.0, 1.8, 5.0), mat(0x707880), 0, 0.9, 0)          // walls
        place(box(7.3, 0.3, 5.3), mat(0x505860), 0, 1.95, 0)         // roof cap
        place(box(3.5, 1.8, 0.15), mat(0x3a3a3a), -1.75, 0.9, -2.55) // hangar door L
        place(box(3.5, 1.8, 0.15), mat(0x3a3a3a),  1.75, 0.9, -2.55) // hangar door R
        break
      }
      case 'heat_mine': {
        // Industrial pipe/shaft emerging from ground
        place(cyl(0.9, 3.5), mat(0x3a3a3a), 0, 1.75, 0)              // shaft
        place(cyl(1.3, 0.4), mat(0x5a4030), 0, 3.75, 0)              // flange cap
        place(cyl(0.35, 1.2), mat(0x3a3a3a), 0.9, 3.2, 0)           // small pipe
        place(cyl(0.35, 1.2), mat(0x3a3a3a), -0.9, 3.2, 0)          // small pipe
        break
      }
      case 'magazine': {
        // Low concrete bunker
        place(box(3.5, 0.9, 2.5), mat(0x6a6a5a), 0, 0.45, 0)        // body
        place(box(3.7, 0.25, 2.7), mat(0x4a4a3a), 0, 0.95, 0)       // flat roof slab
        place(box(1.0, 0.9, 0.15), mat(0x3a3a2a), 0, 0.45, -1.33)  // door
        break
      }
      case 'bunker': {
        // Round watchtower
        place(cyl(1.2, 3.5, 8), mat(0x5a6055), 0, 1.75, 0)           // tower
        place(cyl(1.6, 0.35, 8), mat(0x4a5045), 0, 3.68, 0)          // parapet cap
        place(box(0.35, 0.7, 0.35), mat(0x3a3a30), 0, 4.05, -1.5)   // flagpole base
        break
      }
      case 'synthesis_factory': {
        // Large industrial block with chimney
        place(box(5.0, 3.0, 4.0), mat(0x4a5050), 0, 1.5, 0)          // main block
        place(box(5.2, 0.2, 4.2), mat(0x3a4040), 0, 3.1, 0)          // roof
        place(cyl(0.5, 4.5), mat(0x3a3a3a), 1.8, 5.25, 1.0)          // chimney
        place(cyl(0.5, 4.5), mat(0x3a3a3a), -1.8, 5.25, -1.0)        // chimney
        place(box(1.5, 2.0, 1.5), mat(0x3a4848), -1.5, 1.0, -2.4)   // side unit
        break
      }
      default: { // house — and any unknown type
        place(box(2.8, 1.1, 2.2), mat(0x7a6a5a), 0, 0.55, 0)
        place(cone4(1.4, 0.9), mat(0x4a3020), 0, 1.15, 0)
        break
      }
    }
    return meshes
  }

  // One material or geometry per key, shared by all buildings (P4)
  _sharedPart(key, make) {
    this._buildingParts ??= new Map()
    let part = this._buildingParts.get(key)
    if (!part) { part = make(); this._buildingParts.set(key, part) }
    return part
  }

  _disposeSettlements() {
    for (const g of this._settlementGroups ?? []) this.scene.remove(g)
    for (const part of this._buildingParts?.values() ?? []) part.dispose()
    this._buildingParts?.clear()
  }

  // Settlements past the fog are hidden, so they cost no draw calls or shadow work (P4).
  // FogExp2 0.0036 leaves under 0.2% of a colour at 700 m. Checked 4 times a second.
  _cullSettlements() {
    const now = performance.now()
    if (!this._settlementGroups || now - (this._lastCull ?? 0) < 250) return
    this._lastCull = now
    const { x, z } = this.camera.position
    for (let i = 0; i < this._settlementGroups.length; i++) {
      const s = this._settlementData[i]
      this._settlementGroups[i].visible = Math.hypot(s.x - x, s.z - z) < SETTLEMENT_VIEW_DIST
    }
  }

  // Buildings near a point, from a grid of BUILDING_CELL squares (P11): each building is listed
  // in every cell its footprint (plus the player's half-width) touches
  _buildingsNear(x, z) {
    return this._buildingGrid?.get(`${Math.floor(x / BUILDING_CELL)},${Math.floor(z / BUILDING_CELL)}`) ?? NO_BUILDINGS
  }

  setSettlements(settlements) {
    // Clear previous
    this._disposeSettlements()

    this._settlementGroups = []
    this._settlementData = []
    this._buildingPositions = []

    const OFFSETS = [
      [[0, 0]],
      [[-2, -0.9], [2, 0.9]],
      [[0, -2.2], [-2.4, 1.3], [2.4, 1.3]],
      [[-2.2, -1.7], [2.2, -1.7], [-2.2, 1.7], [2.2, 1.7]],
      [[0, -2.4], [-2.7, -0.7], [2.7, -0.7], [-1.7, 2.2], [1.7, 2.2]],
    ]

    this._settlementMeshes = []   // per settlement: building type → its meshes (N9)
    this._settlementFlags = []    // per settlement: its flag, made when first needed (N9)

    for (const s of settlements) {
      const group = new THREE.Group()
      const offsets = OFFSETS[s.buildings.length - 1]
      const byType = new Map()

      for (let b = 0; b < s.buildings.length; b++) {
        const [ox, oz] = offsets[b]
        const bType = s.buildings[b]
        const bMeshes = this._makeBuildingMeshes(bType, s.x + ox, s.z + oz)
        bMeshes.forEach(m => { m.userData.baseMat = m.material; group.add(m) })
        byType.set(bType, [...(byType.get(bType) ?? []), ...bMeshes])
        const [hw, hd] = BUILDING_FOOTPRINT[bType] ?? BUILDING_FOOTPRINT.house
        this._buildingPositions.push({ x: s.x + ox, z: s.z + oz, y: sampleHeight(s.x + ox, s.z + oz), hw, hd })
      }

      group.position.set(0, 0, 0)
      this.scene.add(group)
      this._settlementGroups.push(group)
      this._settlementData.push({ settlementId: s.id, allyId: s.allyId, x: s.x, z: s.z })
      this._settlementMeshes.push(byType)
      this._settlementFlags.push(null)
    }

    this._buildingGrid = new Map()
    const R = 0.4 // the player's half-width, as in the collision check
    for (const b of this._buildingPositions) {
      for (let gx = Math.floor((b.x - b.hw - R) / BUILDING_CELL); gx <= Math.floor((b.x + b.hw + R) / BUILDING_CELL); gx++) {
        for (let gz = Math.floor((b.z - b.hd - R) / BUILDING_CELL); gz <= Math.floor((b.z + b.hd + R) / BUILDING_CELL); gz++) {
          const k = `${gx},${gz}`
          if (!this._buildingGrid.has(k)) this._buildingGrid.set(k, [])
          this._buildingGrid.get(k).push(b)
        }
      }
    }
    this._lastCull = 0
    this._applySettlementStatus()
  }

  // N9: what the enemy holds or besieges, and what's been blown up, from the store:
  // { captured: [settlementId], contested: [settlementId], sabotaged: ['settlementId:buildingType'] }
  setSettlementStatus(status) {
    this._settlementStatus = {
      captured: status?.captured ?? [], contested: status?.contested ?? [], sabotaged: status?.sabotaged ?? [],
    }
    this._applySettlementStatus()
  }

  // A red flag flies over a settlement the enemy holds, an orange one over a settlement under siege;
  // a sabotaged building is burnt black
  _applySettlementStatus() {
    if (!this._settlementData || !this._settlementStatus) return
    const { captured, contested, sabotaged } = this._settlementStatus
    const held = new Set(captured), sieged = new Set(contested), burnt = new Set(sabotaged)
    const charred = this._sharedPart('charred', () => new THREE.MeshLambertMaterial({ color: CHARRED_COLOUR }))
    for (let i = 0; i < this._settlementData.length; i++) {
      const s = this._settlementData[i]
      for (const [type, meshes] of this._settlementMeshes[i]) {
        const isBurnt = burnt.has(`${s.settlementId}:${type}`)
        for (const m of meshes) m.material = isBurnt ? charred : m.userData.baseMat
      }
      const state = held.has(s.settlementId) ? 'captured' : sieged.has(s.settlementId) ? 'contested' : null
      let flag = this._settlementFlags[i]
      if (!state) { if (flag) flag.visible = false; continue }
      if (!flag) {
        flag = this._makeFlag(s.x, s.z)
        this._settlementGroups[i].add(flag)
        this._settlementFlags[i] = flag
      }
      flag.visible = true
      flag.userData.cloth.material = this._sharedPart(`flag${state}`,
        () => new THREE.MeshLambertMaterial({ color: FLAG_COLOUR[state], side: THREE.DoubleSide }))
    }
  }

  // A flagpole just outside the settlement's buildings (they reach about 6 m from the centre)
  _makeFlag(sx, sz) {
    const x = sx + 1.5, z = sz + 7
    const y = sampleHeight(x, z)
    const flag = new THREE.Group()
    const pole = new THREE.Mesh(
      this._sharedPart('flagpole', () => new THREE.CylinderGeometry(0.07, 0.07, 6, 6)),
      this._sharedPart('m4a4a4a', () => new THREE.MeshLambertMaterial({ color: 0x4a4a4a })))
    pole.position.set(x, y + 3, z)
    const cloth = new THREE.Mesh(this._sharedPart('flagcloth', () => new THREE.BoxGeometry(1.8, 1.1, 0.04)))
    cloth.position.set(x + 0.95, y + 5.35, z)
    pole.castShadow = cloth.castShadow = true
    flag.add(pole, cloth)
    flag.userData.cloth = cloth
    return flag
  }

  // period: the store's reportTime. A new one means a sync has happened.
  setEnemyVehicles(vehicles, period) {
    const list = vehicles ?? []
    // C11: a vehicle stays where it ended a fight until the next sync (a besieger, which the store
    // never moves, then goes back to its post) or until the store moves it
    const reset = new Set()
    for (const [id, spot] of this._enemyFightSpots) {
      const v = list.find(v => v.id === id)
      const newPeriod = period !== undefined && this._enemyPeriod !== undefined && period !== this._enemyPeriod
      if (!v || v.x !== spot.sx || v.z !== spot.sz || newPeriod) { this._enemyFightSpots.delete(id); reset.add(id) }
    }
    if (period !== undefined) this._enemyPeriod = period
    const prev = new Map(this._enemyVehicleData.map(e => [e.id, e]))
    this._enemyVehicleData = list.map(v => {
      const old = prev.get(v.id)
      if (old && !reset.has(v.id) && old.sx === v.x && old.sz === v.z) return old   // unchanged: keep it moving smoothly
      const spot = this._enemyFightSpots.get(v.id) ?? this._enemySpot(v)
      return { id: v.id, sx: v.x, sz: v.z, bx: spot.x, bz: spot.z, x: spot.x, z: spot.z,
        angle: this._patrolStart(v.id, spot), dir: 1, heading: 0 }
    })

    // Sync world enemy vehicle meshes
    const activeIds = new Set(this._enemyVehicleData.map(v => v.id))
    for (const [id, entry] of this._worldEnemyMeshes) {
      if (!activeIds.has(id)) {
        this.scene.remove(entry.mesh)
        entry.bodyGeo.dispose(); entry.mat.dispose()
        this._worldEnemyMeshes.delete(id)
      }
    }
    const combatIds = new Set(this._combatEnemies.map(e => e.id))
    for (const v of this._enemyVehicleData) {
      if (!this._worldEnemyMeshes.has(v.id)) {
        const bodyGeo = new THREE.BoxGeometry(2.4, 0.9, 3.8)
        const mat = new THREE.MeshLambertMaterial({ color: 0x3a4a2a })
        const mesh = new THREE.Mesh(bodyGeo, mat)
        this.scene.add(mesh)
        this._worldEnemyMeshes.set(v.id, { mesh, bodyGeo, mat })
      }
      const entry = this._worldEnemyMeshes.get(v.id)
      entry.mesh.position.set(v.x, sampleHeight(v.x, v.z) + 0.5, v.z)
      entry.mesh.rotation.y = v.heading
      entry.mesh.visible = !combatIds.has(v.id)
    }

    // Clean up any combat enemies removed from the store (e.g. via snipe)
    if (this._combatActive) {
      for (const enemy of [...this._combatEnemies]) {
        if (!activeIds.has(enemy.id)) this._destroyCombatEnemy(enemy.id, true)
      }
    }
  }

  // I12: the centre of a vehicle's loop. On (or right next to) a settlement it waits out on dry land
  // SIEGE_STANDOFF m away, in a direction fixed by its id, rather than among the buildings.
  _enemySpot(v) {
    let near = null, nearD = SIEGE_NEAR
    for (const s of this._settlementData ?? []) {
      const d = Math.hypot(s.x - v.x, s.z - v.z)
      if (d < nearD) { near = s; nearD = d }
    }
    if (!near) return { x: v.x, z: v.z }
    const a0 = hash01(v.id) * Math.PI * 2
    for (let k = 0; k < 8; k++) {
      const a = a0 + k * Math.PI / 4
      const x = near.x + Math.cos(a) * SIEGE_STANDOFF, z = near.z + Math.sin(a) * SIEGE_STANDOFF
      if (sampleHeight(x, z) > 1) return { x, z }
    }
    return { x: v.x, z: v.z }
  }

  // Where on its loop a vehicle starts: fixed by its id, moved round to dry land if need be
  _patrolStart(id, spot) {
    const a0 = hash01(id) * Math.PI * 2
    for (let k = 0; k < 8; k++) {
      const a = a0 + k * Math.PI / 4
      if (sampleHeight(spot.x + Math.cos(a) * PATROL_RADIUS, spot.z + Math.sin(a) * PATROL_RADIUS) > SHORE_HEIGHT) return a
    }
    return a0
  }

  // I12: each vehicle not in a fight drives a slow loop around its spot (turning back rather than
  // driving into the sea), so the world's vehicles aren't parked between syncs
  _updateEnemyPatrol(dt) {
    const fighting = this._combatActive ? new Set(this._combatEnemies.map(e => e.id)) : null
    for (const v of this._enemyVehicleData) {
      if (fighting?.has(v.id)) continue
      const a = v.angle + v.dir * dt * PATROL_SPEED / PATROL_RADIUS
      const x = v.bx + Math.cos(a) * PATROL_RADIUS, z = v.bz + Math.sin(a) * PATROL_RADIUS
      const h = sampleHeight(x, z)
      if (h <= SHORE_HEIGHT && h <= sampleHeight(v.x, v.z)) { v.dir = -v.dir; continue }
      v.angle = a; v.x = x; v.z = z
      v.heading = Math.atan2(-Math.sin(a) * v.dir, Math.cos(a) * v.dir)   // along the loop, as combat headings are atan2(vx, vz)
      const entry = this._worldEnemyMeshes.get(v.id)
      if (entry) { entry.mesh.position.set(x, h + 0.5, z); entry.mesh.rotation.y = v.heading }
    }
  }

  // N14: where every enemy vehicle is in the 3D world right now (the minimap), fighting ones included
  enemyPositions() {
    const fighting = new Map(this._combatEnemies.map(e => [e.id, e]))
    return this._enemyVehicleData.map(v => {
      const e = fighting.get(v.id) ?? v
      return { x: e.x, z: e.z, fighting: fighting.has(v.id) }
    })
  }

  _nearestCombatEnemy() {
    if (this._combatEnemies.length === 0) return null
    const pp = this.camera.position
    return this._combatEnemies.reduce((best, e) => {
      const d = Math.hypot(e.x - pp.x, e.z - pp.z)
      const bd = Math.hypot(best.x - pp.x, best.z - pp.z)
      return d < bd ? e : best
    })
  }

  // C2: the combat enemy closest to the crosshair's direction, if one is within maxDeg of it
  // (horizontally). Both weapons use it, so both fire where the player is pointing.
  _aimedCombatEnemy(maxDeg) {
    const pp = this.camera.position
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion)
    const heading = Math.atan2(fwd.x, fwd.z)
    let best = null, bestDeg = maxDeg
    for (const e of this._combatEnemies) {
      let d = Math.atan2(e.x - pp.x, e.z - pp.z) - heading
      d = Math.abs(Math.atan2(Math.sin(d), Math.cos(d))) * 180 / Math.PI
      if (d <= bestDeg) { best = e; bestDeg = d }
    }
    return best
  }

  // The missile flies the way the crosshair points. Its climb is set for the enemy nearest the
  // crosshair (within MISSILE_AIM_DEG), allowing for its fall (C10), or follows the camera's pitch.
  fireMissile() {
    if (!this._combatActive) return
    const mGeo = new THREE.SphereGeometry(0.18, 6, 6)
    const mesh = new THREE.Mesh(mGeo, this._missileMat)
    const pp = this.camera.position

    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion)
    const hLen = Math.hypot(fwd.x, fwd.z) || 1
    const hx = fwd.x / hLen, hz = fwd.z / hLen

    let vy = fwd.y / hLen * MISSILE_SPEED
    const target = this._aimedCombatEnemy(MISSILE_AIM_DEG)
    if (target) {
      // Time to reach the target's distance along the line of fire, then the climb that lands it there
      const along = Math.max(1, (target.x - pp.x) * hx + (target.z - pp.z) * hz)
      const t = along / MISSILE_SPEED
      const targetH = sampleHeight(target.x, target.z) + 0.8
      vy = (targetH - pp.y + 0.5 * MISSILE_GRAVITY * t * t) / t
    }

    this.scene.add(mesh)
    this._playerMissiles.push({
      mesh, geo: mGeo,
      x: pp.x, y: pp.y, z: pp.z,
      vx: hx * MISSILE_SPEED, vy, vz: hz * MISSILE_SPEED,
    })
    this._audio?.playMissileLaunch()
  }

  // One shot from the active weapon, only in combat with a target and once the weapon is ready
  // (I1: no ammo spent when it can't fire; C13: a fire-rate limit). spend() takes the round or
  // missile from the store and returns false if there's none left.
  tryFire(weapon, spend) {
    if (!this._combatActive || !this._nearestCombatEnemy()) return false
    const now = performance.now()
    this._weaponReadyAt ??= {}
    if (now < (this._weaponReadyAt[weapon] ?? 0)) return false
    if (!spend()) return false
    this._weaponReadyAt[weapon] = now + (weapon === 'gun' ? GUN_COOLDOWN_MS : MISSILE_COOLDOWN_MS)
    if (weapon === 'gun') this.fireGun()
    else this.fireMissile()
    return true
  }

  // C2: the gun hits only an enemy near the crosshair (within GUN_AIM_DEG) that isn't behind a rise,
  // and less often from further away
  fireGun() {
    if (!this._combatActive) return false
    const enemy = this._aimedCombatEnemy(GUN_AIM_DEG)
    let hitChance = this._travelMode === 'snowcat' ? 0.50 : 0.25
    if (enemy) {
      const pp = this.camera.position
      const far = (Math.hypot(enemy.x - pp.x, enemy.z - pp.z) - GUN_FULL_RANGE) / (GUN_FAR_RANGE - GUN_FULL_RANGE)
      hitChance *= 1 - (1 - GUN_FAR_FACTOR) * Math.max(0, Math.min(1, far))
      if (!this._tankSees(enemy.x, enemy.z)) hitChance = 0
    }
    const hit = !!enemy && Math.random() < hitChance
    this._audio?.playGunShot()              // every shot is heard; a miss also ricochets
    if (!hit) this._audio?.playRicochet()
    if (hit) {
      this._showGlint(enemy.id)
      enemy.hits = (enemy.hits ?? 0) + 1
      if (enemy.hits >= 5) {
        this._destroyCombatEnemy(enemy.id, true)
        return true
      }
      if (this.onCombatEvent) this.onCombatEvent({ type: 'gunHit', hits: enemy.hits })
    }
    return hit
  }

  _showGlint(enemyId) {
    const meshes = this._combatEnemyMeshes.get(enemyId)
    if (!meshes) return
    meshes.mat.color.setHex(0xffee44)
    setTimeout(() => {
      if (this._combatEnemyMeshes.has(enemyId))
        this._combatEnemyMeshes.get(enemyId).mat.color.setHex(0x3a4a2a)
    }, 200)
  }

  _triggerExplosion(x, y, z) {
    const cp = this.camera.position
    this._audio?.playExplosion(Math.hypot(x - cp.x, y - cp.y, z - cp.z))   // quieter (and a distant blast) far away
    // Core fireball
    const ballGeo = new THREE.SphereGeometry(1, 8, 6)
    const ballMat = new THREE.MeshBasicMaterial({ color: 0xff6600, transparent: true, opacity: 1 })
    const ball = new THREE.Mesh(ballGeo, ballMat)
    ball.position.set(x, y + 0.8, z)
    this.scene.add(ball)

    // Secondary smoke puff
    const smokeGeo = new THREE.SphereGeometry(1.2, 8, 6)
    const smokeMat = new THREE.MeshBasicMaterial({ color: 0x331100, transparent: true, opacity: 0.8 })
    const smoke = new THREE.Mesh(smokeGeo, smokeMat)
    smoke.position.set(x, y + 1.2, z)
    this.scene.add(smoke)

    // Bright point light — colours the surrounding landscape orange
    const light = new THREE.PointLight(0xff5500, 180, 100)
    light.position.set(x, y + 2, z)
    this.scene.add(light)

    this._explosionEffects.push({ ball, ballGeo, ballMat, smoke, smokeGeo, smokeMat, light, age: 0 })
  }

  _updateExplosions(dt) {
    const DURATION = 1.8
    for (let i = this._explosionEffects.length - 1; i >= 0; i--) {
      const e = this._explosionEffects[i]
      e.age += dt
      const t = Math.min(1, e.age / DURATION)

      // Fireball: expand quickly then fade
      e.ball.scale.setScalar(1 + t * 7)
      e.ballMat.opacity = t < 0.25 ? 1 : Math.max(0, 1 - (t - 0.25) / 0.75)

      // Smoke: slower rise and fade
      e.smoke.scale.setScalar(1 + t * 5)
      e.smoke.position.y += dt * 0.6
      e.smokeMat.opacity = t < 0.5 ? 0.8 : Math.max(0, 0.8 - (t - 0.5) * 1.6)

      // Light fades out over full duration
      e.light.intensity = 180 * Math.max(0, 1 - t)

      if (e.age >= DURATION) {
        this.scene.remove(e.ball, e.smoke, e.light)
        e.ballGeo.dispose(); e.ballMat.dispose()
        e.smokeGeo.dispose(); e.smokeMat.dispose()
        this._explosionEffects.splice(i, 1)
      }
    }
  }

  // ---- Snipe mode ----

  enterSnipeMode(x, z, height, range) {
    // Capture current camera yaw as starting aim direction
    const euler = new THREE.Euler().setFromQuaternion(this.camera.quaternion, 'YXZ')
    this._snipeYaw = euler.y
    this._snipePitch = 0
    this._snipeActive = true
    this._snipeX = x
    this._snipeZ = z
    this._snipeY = sampleHeight(x, z) + height
    this._snipeRange = range
    this._snipeVehicleHits = {}
    this._snipeEnemyFireTimer = 3 + Math.random() * 3
  }

  rotateSnipeCam(dYaw, dPitch) {
    if (!this._snipeActive) return
    this._snipeYaw -= dYaw
    this._snipePitch = Math.max(-Math.PI * 0.4, Math.min(Math.PI * 0.4, this._snipePitch - dPitch))
  }

  exitSnipeMode() {
    this._snipeActive = false
    this._snipeVehicleHits = {}
  }

  // Returns { hit: bool, vehicleId?, destroyed?, hits? }
  snipeFire(weaponType) {
    if (!this._snipeActive) return { hit: false }
    // The scope's real line of sight, up/down included (C5: aim used to ignore pitch, so a
    // shot at the sky above a vehicle still hit it)
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion).normalize()

    const aimDeg = weaponType === 'missile' ? 10 : 6
    let bestVehicle = null, bestAngle = Infinity

    for (const v of this._enemyVehicleData) {
      const dx = v.x - this._snipeX, dz = v.z - this._snipeZ
      const dist = Math.hypot(dx, dz)
      if (dist > this._snipeRange) continue
      const dy = sampleHeight(v.x, v.z) + 0.5 - this._snipeY   // to the middle of its hull
      const toEnemy = new THREE.Vector3(dx, dy, dz).normalize()
      const dot = Math.max(-1, Math.min(1, fwd.dot(toEnemy)))
      const angleDeg = Math.acos(dot) * (180 / Math.PI)
      if (angleDeg < aimDeg && angleDeg < bestAngle) {
        bestAngle = angleDeg
        bestVehicle = v
      }
    }

    if (!bestVehicle) return { hit: false }

    const ex = bestVehicle.x, ez = bestVehicle.z
    const eh = sampleHeight(ex, ez)

    if (weaponType === 'missile') {
      this._triggerExplosion(ex, eh, ez)  // audio handled inside _triggerExplosion
      return { hit: true, vehicleId: bestVehicle.id, destroyed: true }
    } else {
      if (Math.random() < 0.55) {
        // The shot itself is played by App.handleSnipeFire (C12: was played twice on a hit)
        this._snipeVehicleHits[bestVehicle.id] = (this._snipeVehicleHits[bestVehicle.id] ?? 0) + 1
        const hits = this._snipeVehicleHits[bestVehicle.id]
        const destroyed = hits >= 5
        if (destroyed) {
          this._triggerExplosion(ex, eh, ez)
          delete this._snipeVehicleHits[bestVehicle.id]
        }
        return { hit: true, vehicleId: bestVehicle.id, destroyed, hits }
      }
      return { hit: false }
    }
  }

  _enterCombat(vehicle) {
    // Skip if already tracking this enemy
    if (this._combatEnemies.find(e => e.id === vehicle.id)) return

    if (!this._missileMat) {
      this._missileMat = new THREE.MeshBasicMaterial({ color: 0xff4400 })
    }

    const bodyGeo = new THREE.BoxGeometry(2.4, 0.9, 3.8)
    const turretGeo = new THREE.BoxGeometry(1.0, 0.7, 1.4)
    const mat = new THREE.MeshLambertMaterial({ color: 0x3a4a2a })
    const body = new THREE.Mesh(bodyGeo, mat)
    const turret = new THREE.Mesh(turretGeo, mat)
    const barrelGeo = new THREE.BoxGeometry(0.22, 0.22, 2.2)   // shows where it's aiming
    const barrel = new THREE.Mesh(barrelGeo, mat)
    barrel.position.set(0, 0.05, 1.6)
    turret.add(barrel)
    const h = sampleHeight(vehicle.x, vehicle.z)
    body.position.set(vehicle.x, h + 0.55, vehicle.z)
    turret.position.set(vehicle.x, h + 1.15, vehicle.z)
    this.scene.add(body, turret)
    this._combatEnemyMeshes.set(vehicle.id, { body, turret, bodyGeo, turretGeo, barrelGeo, mat })

    const heading = vehicle.heading ?? 0   // carries on the way it was driving
    this._combatEnemies.push({
      id: vehicle.id,
      x: vehicle.x, z: vehicle.z,
      vx: 0, vz: 0,
      speed: 0,                             // along its heading; negative in reverse
      state: 'attack',                      // 'cover' (reloading) → 'attack' (finding a shot) → 'aim' (halted)
      goal: null, goalTime: 0,              // where it's driving, and how long it will keep trying
      aimTime: 0, blindTime: 0, linger: 0,
      fireTimer: 4.0 + Math.random() * 1.0, // hold fire at first so the player can turn to face them
      hits: 0,
      zigPhase: Math.random() * Math.PI * 2,
      heading,
      turretYaw: heading,                   // turret starts facing the way the body faces
    })

    const worldEntry = this._worldEnemyMeshes.get(vehicle.id)
    if (worldEntry) worldEntry.mesh.visible = false

    const wasActive = this._combatActive
    this._combatActive = true
    if (!wasActive && this.onCombatEvent) this.onCombatEvent({ type: 'enter' })
  }

  // Destroy one combat enemy. If it's the last, fully end combat.
  _destroyCombatEnemy(id, destroyed) {
    const enemy = this._combatEnemies.find(e => e.id === id)
    if (!enemy) return

    if (destroyed) {
      this._triggerExplosion(enemy.x, sampleHeight(enemy.x, enemy.z), enemy.z)
    }

    const meshes = this._combatEnemyMeshes.get(id)
    if (meshes) {
      this.scene.remove(meshes.body, meshes.turret)
      meshes.bodyGeo.dispose(); meshes.turretGeo.dispose(); meshes.barrelGeo.dispose(); meshes.mat.dispose()
      this._combatEnemyMeshes.delete(id)
    }

    this._combatEnemies = this._combatEnemies.filter(e => e.id !== id)

    if (this._combatEnemies.length > 0) {
      // More enemies remain — report kill but stay in combat
      if (this.onCombatEvent) this.onCombatEvent({ type: 'vehicleDestroyed', vehicleId: id })
    } else {
      // Last enemy gone — end combat
      this._endCombat(destroyed ? 'exit' : 'retreat', id)
    }
  }

  _endCombat(eventType, vehicleId) {
    for (const m of [...this._playerMissiles, ...this._enemyMissiles]) {
      this.scene.remove(m.mesh); m.geo?.dispose()
    }
    this._playerMissiles = []
    this._enemyMissiles = []

    if (eventType === 'retreat') {
      // Restore world meshes — vehicles survive, and stay where the fight left them (C11: they used
      // to jump back to where they started, often close enough to start the fight again at once).
      // Their loop is centred so that it carries on from that spot.
      for (const e of this._combatEnemies) {
        const v = this._enemyVehicleData.find(v => v.id === e.id)
        if (v) {
          v.bx = e.x - Math.cos(v.angle) * PATROL_RADIUS
          v.bz = e.z - Math.sin(v.angle) * PATROL_RADIUS
          v.x = e.x; v.z = e.z; v.heading = e.heading
          this._enemyFightSpots.set(e.id, { x: v.bx, z: v.bz, sx: v.sx, sz: v.sz })
        }
        const we = this._worldEnemyMeshes.get(e.id)
        if (we) {
          we.mesh.visible = true
          we.mesh.position.set(e.x, sampleHeight(e.x, e.z) + 0.5, e.z)
          we.mesh.rotation.y = e.heading
        }
      }
    }

    for (const [, meshes] of this._combatEnemyMeshes) {
      this.scene.remove(meshes.body, meshes.turret)
      meshes.bodyGeo.dispose(); meshes.turretGeo.dispose(); meshes.barrelGeo.dispose(); meshes.mat.dispose()
    }
    this._combatEnemyMeshes.clear()
    this._combatEnemies = []
    this._combatActive = false
    this._playerTrack = null

    if (this.onCombatEvent) this.onCombatEvent({ type: eventType, vehicleId, destroyed: eventType === 'exit' })
  }

  // C14: enemy vehicles can't cross the sea either (as the player, I43): a step that ends in water is
  // undone unless it climbs, sliding along the shore on whichever axis stays dry. They shoot from there.
  _keepEnemyOutOfSea(enemy, ox, oz) {
    const nx = enemy.x, nz = enemy.z
    const h = sampleHeight(nx, nz)
    if (h > SHORE_HEIGHT || h > sampleHeight(ox, oz)) return
    if (sampleHeight(nx, oz) > SHORE_HEIGHT)      { enemy.z = oz; enemy.vz = 0 }
    else if (sampleHeight(ox, nz) > SHORE_HEIGHT) { enemy.x = ox; enemy.vx = 0 }
    else { enemy.x = ox; enemy.z = oz; enemy.vx = 0; enemy.vz = 0 }
  }

  // The player's recent velocity, smoothed, which tanks use to aim ahead. Because it lags, a player
  // who keeps changing course or speed is hard to hit.
  _trackPlayer(dt) {
    const pp = this.camera.position
    const t = this._playerTrack ??= { x: pp.x, y: pp.y, z: pp.z, vx: 0, vy: 0, vz: 0 }
    if (dt <= 0) return
    const k = Math.min(1, dt / 0.5)
    const jumped = Math.hypot(pp.x - t.x, pp.z - t.z) > 20   // moved by the game, not by travelling
    for (const a of ['x', 'y', 'z']) {
      const v = jumped ? 0 : (pp[a] - t[a]) / dt
      t['v' + a] += (v - t['v' + a]) * k
      t[a] = pp[a]
    }
  }

  // Whether a tank at (x, z) and the player can see each other over the ground
  _tankSees(x, z) {
    const pp = this.camera.position
    return clearLine(x, sampleHeight(x, z) + TANK_EYE, z, pp.x, pp.y, pp.z)
  }

  // What a tank does next. Against a paramotor in the air it stays put and only shoots: ground
  // vehicles can't follow it (owner decision 2026-11-07).
  _thinkTank(enemy, dt, dist, sees, onTarget) {
    const flying = this._travelMode === 'paramotor'
    enemy.goalTime -= dt
    enemy.linger = Math.max(0, enemy.linger - dt)

    if (flying) { enemy.state = 'aim'; enemy.goal = null }
    else if (enemy.state !== 'aim' && enemy.linger === 0) {
      // No hiding while the player is getting away
      if (enemy.state === 'cover' && (enemy.fireTimer === 0 || dist > TANK_FAR)) { enemy.state = 'attack'; enemy.goal = null }
      // Loaded, in view and at a fair distance: halt here
      if (enemy.state === 'attack' && enemy.fireTimer === 0 && sees && dist > TANK_CROWDED && dist < TANK_FAR + 25) {
        enemy.state = 'aim'; enemy.goal = null; enemy.aimTime = 0; enemy.blindTime = 0
      } else {
        const there = enemy.goal && Math.hypot(enemy.goal.x - enemy.x, enemy.goal.z - enemy.z) < 6
        // In cover it waits out the reload, unless the player has found it
        const waiting = there && enemy.state === 'cover' && !sees && dist > TANK_CROWDED
        if (!waiting && (!enemy.goal || there || enemy.goalTime <= 0)) this._pickTankGoal(enemy, enemy.state === 'cover')
      }
    }

    // The player is right on top of it: shoot on the move rather than stop
    if (enemy.state !== 'aim' && dist < TANK_CROWDED && sees && onTarget && enemy.fireTimer === 0) {
      this._fireEnemyMissileFrom(enemy)
      enemy.fireTimer = 3.0 + Math.random() * 2.0
    }
    if (enemy.state !== 'aim') return
    enemy.blindTime = sees ? 0 : enemy.blindTime + dt
    enemy.aimTime = sees && onTarget && Math.abs(enemy.speed) < 1 ? enemy.aimTime + dt : 0
    if (enemy.aimTime >= TANK_AIM_TIME && enemy.fireTimer === 0 && dist < TANK_FIRE_RANGE) {
      this._fireEnemyMissileFrom(enemy)
      enemy.fireTimer = 3.0 + Math.random() * 2.0
      enemy.aimTime = 0
      enemy.linger = TANK_LINGER
      enemy.state = 'cover'; enemy.goal = null
    } else if (!flying && (enemy.blindTime > 2 || dist < TANK_CROWDED || dist > TANK_FIRE_RANGE)) {
      enemy.state = 'attack'; enemy.goal = null   // lost sight of the player, or they've come too close
    }
  }

  // Choose somewhere within a short drive: out of the player's sight to reload (hide), or with a clear
  // view to shoot from. Never across water, and preferably not past the player or up a steep slope.
  _pickTankGoal(enemy, hide) {
    const pp = this.camera.position
    const dist = Math.hypot(enemy.x - pp.x, enemy.z - pp.z)
    const h0 = sampleHeight(enemy.x, enemy.z)
    // Judge the distance from where the player is heading, to get ahead of one who's on the move
    const track = this._playerTrack ?? { vx: 0, vz: 0 }
    const fx = pp.x + track.vx * 4, fz = pp.z + track.vz * 4
    let best = null, bestScore = -Infinity
    const a0 = Math.random() * Math.PI * 2
    for (let k = 0; k < 16; k++) {
      const a = a0 + k * Math.PI / 8
      const d = 18 + Math.random() * 32
      const dx = Math.sin(a), dz = Math.cos(a)
      let score = -d * 0.03 + Math.random(), wet = false, prev = h0, steepest = 0, nearest = dist
      for (let i = 1; i <= 5; i++) {
        const x = enemy.x + dx * d * i / 5, z = enemy.z + dz * d * i / 5
        const h = sampleHeight(x, z)
        if (h <= SHORE_HEIGHT) { wet = true; break }
        steepest = Math.max(steepest, Math.abs(h - prev) / (d / 5)); prev = h
        nearest = Math.min(nearest, Math.hypot(x - pp.x, z - pp.z))
      }
      if (wet) continue
      const x = enemy.x + dx * d, z = enemy.z + dz * d
      const r = Math.hypot(x - fx, z - fz)
      score -= Math.max(0, TANK_NEAR - r, r - TANK_FAR) * 0.15
      if (nearest < TANK_CROWDED && nearest < dist - 2) score -= 6
      if (steepest > 0.4) score -= 3
      if (this._tankSees(x, z) !== hide) score += 4
      for (const o of this._combatEnemies) {   // spread out, so they come from different sides
        if (o !== enemy && Math.hypot((o.goal ?? o).x - x, (o.goal ?? o).z - z) < 30) score -= 4
      }
      if (score > bestScore) { bestScore = score; best = { x, z } }
    }
    enemy.goal = best          // none (water all round): stay here and try again shortly
    enemy.goalTime = best ? 8 : 1
  }

  // Drives the way a tracked vehicle does: along its hull, turning at a limited rate, backing away
  // rather than turning round when the goal is behind it
  _driveTank(enemy, dt, dist) {
    let want = 0
    if (enemy.goal && enemy.linger === 0) {
      let gx = enemy.goal.x - enemy.x, gz = enemy.goal.z - enemy.z
      const left = Math.hypot(gx, gz) || 1
      gx /= left; gz /= left
      for (const o of this._combatEnemies) {   // steer clear of each other
        const dx = enemy.x - o.x, dz = enemy.z - o.z, d = Math.hypot(dx, dz)
        if (o !== enemy && d < 12) { gx += dx / (d || 1) * (12 - d) / 6; gz += dz / (d || 1) * (12 - d) / 6 }
      }
      let course = Math.atan2(gx, gz)
      if (left > 15) {
        enemy.zigPhase += 1.2 * dt
        if (dist < TANK_FAR) course += Math.sin(enemy.zigPhase) * 0.35   // weaves, so it isn't an easy moving target
        // Swerves when one of the player's missiles comes near
        for (const m of this._playerMissiles) {
          if (Math.hypot(m.x - enemy.x, m.z - enemy.z) < 30) course += enemy.zigPhase % 2 < 1 ? 0.8 : -0.8
        }
      }
      let diff = angleDiff(course, enemy.heading)
      const reverse = Math.abs(diff) > 2.1 && (enemy.speed <= 0.5 || dist < TANK_CROWDED)
      if (reverse) diff = angleDiff(course + Math.PI, enemy.heading)
      enemy.heading += Math.sign(diff) * Math.min(Math.abs(diff), TANK_TURN * dt)
      want = (reverse ? -TANK_REVERSE : TANK_SPEED) * Math.max(0.25, Math.cos(Math.min(Math.abs(diff), 1.4)))
      if (left < 15) want *= Math.max(0.3, left / 15)
      const s = Math.sign(want)
      const climb = (sampleHeight(enemy.x + Math.sin(enemy.heading) * s * 4, enemy.z + Math.cos(enemy.heading) * s * 4) - sampleHeight(enemy.x, enemy.z)) / 4
      want *= Math.max(0.35, 1 - Math.max(0, climb) * 0.9)   // slower uphill
    }
    const change = want - enemy.speed
    enemy.speed += Math.sign(change) * Math.min(Math.abs(change), TANK_ACCEL * (want === 0 ? 2 : 1) * dt)
    enemy.vx = Math.sin(enemy.heading) * enemy.speed
    enemy.vz = Math.cos(enemy.heading) * enemy.speed
    const ox = enemy.x, oz = enemy.z
    enemy.x += enemy.vx * dt
    enemy.z += enemy.vz * dt
    this._keepEnemyOutOfSea(enemy, ox, oz)
    if (Math.hypot(enemy.x - ox, enemy.z - oz) < Math.abs(enemy.speed) * dt * 0.5) {
      enemy.speed = 0; enemy.goal = null   // stopped by the shore: think again
    }
  }

  _updateCombat(dt) {
    if (!this._combatActive) return

    const pp = this.camera.position
    this._trackPlayer(dt)

    for (const enemy of this._combatEnemies) {
      const toPX = pp.x - enemy.x, toPZ = pp.z - enemy.z
      const dist = Math.hypot(toPX, toPZ)
      const sees = this._tankSees(enemy.x, enemy.z)

      // Turret turns towards the player at a limited rate
      const aimDiff = angleDiff(Math.atan2(toPX, toPZ), enemy.turretYaw)
      enemy.turretYaw += Math.sign(aimDiff) * Math.min(Math.abs(aimDiff), TURRET_TURN * dt)
      enemy.fireTimer = Math.max(0, enemy.fireTimer - dt)

      this._thinkTank(enemy, dt, dist, sees, Math.abs(aimDiff) <= TURRET_AIM)
      this._driveTank(enemy, dt, dist)

      const meshes = this._combatEnemyMeshes.get(enemy.id)
      if (meshes) {
        const eh = sampleHeight(enemy.x, enemy.z)
        meshes.body.position.set(enemy.x, eh + 0.55, enemy.z)
        meshes.body.rotation.y = enemy.heading
        meshes.turret.position.set(enemy.x, eh + 1.15, enemy.z)
        meshes.turret.rotation.y = enemy.turretYaw
      }
    }

    // Player missiles — can hit any combat enemy
    for (let i = this._playerMissiles.length - 1; i >= 0; i--) {
      const m = this._playerMissiles[i]
      m.x += m.vx * dt; m.y += m.vy * dt; m.z += m.vz * dt
      m.vy -= MISSILE_GRAVITY * dt
      m.mesh.position.set(m.x, m.y, m.z)

      const gh = sampleHeight(m.x, m.z)
      let hitId = null
      for (const enemy of this._combatEnemies) {
        // Not when it passes well overhead, so a tank behind a rise is safe there
        if (Math.hypot(m.x - enemy.x, m.z - enemy.z) < 2.5 &&
            Math.abs(m.y - sampleHeight(enemy.x, enemy.z) - 0.8) < 3) { hitId = enemy.id; break }
      }

      if (hitId !== null) {
        this.scene.remove(m.mesh); m.geo?.dispose()
        this._playerMissiles.splice(i, 1)
        this._destroyCombatEnemy(hitId, true)
        return  // _destroyCombatEnemy may call _endCombat — stop this frame
      }
      if (m.y <= gh || m.y < -10) {
        this.scene.remove(m.mesh); m.geo?.dispose()
        this._playerMissiles.splice(i, 1)
      }
    }

    // Enemy missiles — hit player
    for (let i = this._enemyMissiles.length - 1; i >= 0; i--) {
      const m = this._enemyMissiles[i]
      m.x += m.vx * dt; m.y += m.vy * dt; m.z += m.vz * dt
      m.vy -= MISSILE_GRAVITY * dt
      m.mesh.position.set(m.x, m.y, m.z)

      const gh = sampleHeight(m.x, m.z)
      const dToPlayer = Math.hypot(m.x - pp.x, m.y - pp.y, m.z - pp.z)

      if (dToPlayer < 2.0) {
        this.scene.remove(m.mesh); m.geo?.dispose()
        this._enemyMissiles.splice(i, 1)
        const damage = Math.round(10 + Math.random() * 90)
        if (this.onCombatEvent) this.onCombatEvent({ type: 'playerHit', damage, mode: this._travelMode })
        continue
      }
      if (m.y <= gh || m.y < -10) {
        this.scene.remove(m.mesh); m.geo?.dispose()
        this._enemyMissiles.splice(i, 1)
      }
    }

    // Retreat when ALL enemies are beyond 250 units
    if (this._combatEnemies.length > 0 &&
        this._combatEnemies.every(e => Math.hypot(e.x - pp.x, e.z - pp.z) > 250)) {
      this._endCombat('retreat', null)
    }
  }

  // Aimed at where the player will be if they carry on as they are, allowing for the missile's fall,
  // with an error that grows with distance
  _fireEnemyMissileFrom(enemy) {
    const pp = this.camera.position
    this._audio?.playEnemyFire(Math.hypot(enemy.x - pp.x, enemy.z - pp.z))
    const mGeo = new THREE.SphereGeometry(0.18, 6, 6)
    const mesh = new THREE.Mesh(mGeo, this._missileMat)
    const y = sampleHeight(enemy.x, enemy.z) + TANK_EYE
    const track = this._playerTrack ?? { vx: 0, vy: 0, vz: 0 }
    const flying = this._travelMode === 'paramotor'
    const eye = pp.y - sampleHeight(pp.x, pp.z)

    let tx = pp.x, ty = pp.y, tz = pp.z, t = 0
    for (let i = 0; i < 3; i++) {
      t = Math.max(0.1, Math.hypot(tx - enemy.x, tz - enemy.z) / ENEMY_MISSILE_SPEED)
      tx = pp.x + track.vx * t; tz = pp.z + track.vz * t
      ty = flying ? pp.y + track.vy * t : sampleHeight(tx, tz) + eye
    }
    const spread = (1 + Math.hypot(tx - enemy.x, tz - enemy.z) * 0.035) * (flying ? 2.5 : 1)   // a flier is harder to hit
    tx += (Math.random() * 2 - 1) * spread
    tz += (Math.random() * 2 - 1) * spread

    mesh.position.set(enemy.x, y, enemy.z)
    this.scene.add(mesh)
    this._enemyMissiles.push({
      mesh, geo: mGeo,
      x: enemy.x, y, z: enemy.z,
      vx: (tx - enemy.x) / t, vy: (ty - y + 0.5 * MISSILE_GRAVITY * t * t) / t, vz: (tz - enemy.z) / t,
    })
  }

  dispose() {
    this.stop()
    window.removeEventListener('resize', this._handleResize)
    this.canvas.removeEventListener('webglcontextlost', this._onContextLost)
    this.canvas.removeEventListener('webglcontextrestored', this._onContextRestored)
    this.weather.dispose()
    this.player.dispose()

    for (const mesh of this._chunks.values()) {
      mesh.geometry.dispose()
      mesh.material.dispose()
    }
    this._chunks.clear()

    this._disposeSettlements()
    this._backdrop?.geometry.dispose()
    this._backdrop?.material.dispose()

    if (this._treeMeshes) {
      for (const m of this._treeMeshes) { this.scene.remove(m); m.geometry.dispose() }
      for (const g of this._treeGeos)   g.dispose()
      for (const m of this._treeMats)   m.dispose()
    }

    if (this._combatActive) this._endCombat('retreat', null)
    this._missileMat?.dispose()

    for (const e of this._explosionEffects) {
      this.scene.remove(e.ball, e.smoke, e.light)
      e.ballGeo.dispose(); e.ballMat.dispose()
      e.smokeGeo.dispose(); e.smokeMat.dispose()
    }
    this._explosionEffects = []

    for (const [, entry] of this._worldEnemyMeshes) {
      this.scene.remove(entry.mesh)
      entry.bodyGeo.dispose(); entry.mat.dispose()
    }
    this._worldEnemyMeshes.clear()

    if (this._abandonedMeshes) {
      for (const group of this._abandonedMeshes.values()) this.scene.remove(group)
      this._abandonedMeshes.clear()
    }
    if (this._vparts) {
      for (const part of Object.values(this._vparts)) part.dispose()
    }

    this.renderer.dispose()
  }
}
