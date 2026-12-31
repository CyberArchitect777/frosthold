import * as THREE from 'three'
import { sampleHeight, isMountainous } from './terrain.js'

// Physics constants (1 unit = 1 metre)
const SKI_GRAVITY      = 6
const SKI_FRICTION     = 0.0265625
const SKI_MIN_SPEED    = 0.556
const SKI_MAX_SPEED    = 12.5
const SKI_TURN_SPEED   = 2.0
const SNOWCAT_MIN_SPEED  = 6.944  // 25 km/h
const SNOWCAT_MAX_SPEED  = 19.44  // 70 km/h
const SNOWCAT_GRAVITY    = 7.0
const SNOWCAT_FRICTION   = 0.018
const SNOWCAT_TURN_SPEED = 1.4
const PARAMOTOR_MAX_SPEED  = 8.333  // 30 km/h — always flown at this speed
const PARAMOTOR_THRUST     = 8.0    // m/s² — how fast it gets up to speed
const PARAMOTOR_CLIMB      = 3.0    // m/s up while climbing (and during take-off)
const PARAMOTOR_SINK       = 3.0    // m/s down while descending
const PARAMOTOR_FLARE      = 1.2    // m/s — most sink rate in the last few metres, for a soft landing
const PARAMOTOR_TAKEOFF    = 2.0    // s of automatic climb after take-off
const COLLISION_RADIUS    = 0.5
const LOOK_RETURN         = 9      // how quickly the view swings back to the front once let go (most of the way in 0.3 s)
const LOOK_PITCH_MAX      = 1.2    // radians up or down while looking around

// Extra braking (m/s²) that cancels the pull of a long mountain slope, so you can always stop.
// Not on the flat island, whose dunes are too short to need it.
const brakeHold = (slope, gravity) => isMountainous() ? Math.max(0, slope) * gravity : 0

export class PlayerController {
  constructor(camera) {
    this.camera = camera

    // State — seed position from camera (set by engine from the store's start position)
    this.position = camera.position.clone()
    this.velocity = new THREE.Vector3()
    this.rotation = new THREE.Euler(0, 0, 0, 'YXZ')
    this.travelMode = 'ski'

    // Mouse look
    this.mouseDeltaX = 0
    this.mouseDeltaY = 0
    this.isPointerLocked = false

    // Looking around while the 3D view is held: turns the camera only, never the character
    this.isLooking = false
    this.lookYaw   = 0   // radians from straight ahead, up to half a turn either way
    this.lookPitch = 0

    // Keyboard state
    this.keys = {}

    // Gyroscope input (-1..1)
    this.gyroTilt = { gamma: 0, beta: 0 }

    // On-screen button state (mobile forward/brake/turn/throttle)
    this.touchForward  = false
    this.touchBrake    = false
    this.touchLeft     = false
    this.touchRight    = false

    // Mouse joystick for desktop steering (non-touch only)
    this.mouseX         = window.innerWidth / 2
    this._mouseMovedAt  = 0   // timestamp of last mousemove — 0 = never moved

    // Skiing latch — true once forward has been pressed; cleared when braked to a stop
    this._skiingActive = false
    this._braking = false
    this._landingDamage = 0
    this._takeoffTime = 0  // paramotor: seconds of take-off climb left

    this._bindInputs()
  }

  _bindInputs() {
    // Kept so dispose() can remove them (P5)
    this._onKeyDown = e => { this.keys[e.code] = true }
    this._onKeyUp   = e => { this.keys[e.code] = false }
    // A key released in another window never sends keyup here, so forget held keys (I49)
    this._onBlur    = () => { this.keys = {} }
    // Pointer lock for desktop mouse look
    this._onPointerLockChange = () => {
      this.isPointerLocked = document.pointerLockElement !== null
    }
    this._onMouseMove = e => {
      if (this.isLooking) return   // the mouse is moving the view, not steering
      this.mouseX        = e.clientX
      this._mouseMovedAt = performance.now()
      if (this.isPointerLocked) {
        this.mouseDeltaX += e.movementX
        this.mouseDeltaY += e.movementY
      }
    }
    window.addEventListener('keydown', this._onKeyDown)
    window.addEventListener('keyup',   this._onKeyUp)
    window.addEventListener('blur',    this._onBlur)
    document.addEventListener('pointerlockchange', this._onPointerLockChange)
    document.addEventListener('mousemove', this._onMouseMove)
  }

  // Turn the view by this many radians (right and down are positive), like the sniper view
  look(dYaw, dPitch) {
    this.isLooking = true
    this.lookYaw   = Math.max(-Math.PI, Math.min(Math.PI, this.lookYaw - dYaw))
    const pitch    = this.rotation.x + this.lookPitch - dPitch
    this.lookPitch = Math.max(-LOOK_PITCH_MAX, Math.min(LOOK_PITCH_MAX, pitch)) - this.rotation.x
  }

  // Let go: the view swings back to the front, or goes there at once
  endLook(atOnce = false) {
    this.isLooking = false
    this._mouseMovedAt = 0   // where the mouse ended up mustn't steer
    if (atOnce) {
      this.lookYaw = this.lookPitch = 0
      this.camera.rotation.copy(this.rotation)
    }
  }

  setGyroInput(gamma, beta) {
    this.gyroTilt.gamma = gamma
    this.gyroTilt.beta  = beta
  }

  setTouchForward(active)  { this.touchForward  = active }
  setTouchBrake(active)    { this.touchBrake    = active }
  setTouchLeft(active)     { this.touchLeft     = active }
  setTouchRight(active)   { this.touchRight = active }

  setTravelMode(mode) {
    this.travelMode = mode
    if (mode === 'paramotor') {
      // Running start — forward impulse + upward push so the motor can bite immediately
      const fwdX = -Math.sin(this.rotation.y)
      const fwdZ = -Math.cos(this.rotation.y)
      this.velocity.set(fwdX * 4, 2.0, fwdZ * 4)
      this.rotation.x = -0.2  // slight nose-up on launch
      this._takeoffTime = PARAMOTOR_TAKEOFF
    } else {
      this.velocity.set(0, 0, 0)
    }
    this._skiingActive = false
    this._braking = false
  }

  consumeLandingDamage() {
    const d = this._landingDamage
    this._landingDamage = 0
    return d
  }

  update(dt) {
    const px = this.position.x, pz = this.position.z
    switch (this.travelMode) {
      case 'ski':        this._updateSkiing(dt); break
      case 'snowcat':    this._updateSnowcat(dt); break
      case 'paramotor': this._updateParamotor(dt); break
    }
    if (this.travelMode !== 'paramotor') this._keepOutOfSea(px, pz)

    if (!this.isLooking) {
      const left = Math.exp(-LOOK_RETURN * dt)
      this.lookYaw   = Math.abs(this.lookYaw)   < 0.002 ? 0 : this.lookYaw   * left
      this.lookPitch = Math.abs(this.lookPitch) < 0.002 ? 0 : this.lookPitch * left
    }

    this._applyGround()
    this._updateCamera()

    // Consume mouse delta
    this.mouseDeltaX = 0
    this.mouseDeltaY = 0

    return {
      position: this.position.clone(),
      velocity: this.velocity.clone(),
      speed: this.velocity.length(),
      rotation: { y: this.rotation.y },
      travelMode: this.travelMode,
    }
  }

  // Returns a -1..1 steer value from mouse position — desktop only, and only
  // while the mouse has moved recently (avoids pulling when mouse is idle/off-screen).
  _mouseJoystick() {
    if ('ontouchstart' in window) return 0              // never on touch devices
    if (this.isLooking) return 0
    if (performance.now() - this._mouseMovedAt > 800) return 0  // idle = no pull
    const cx = window.innerWidth / 2
    return Math.max(-1, Math.min(1, (this.mouseX - cx) / cx))
  }

  _updateSkiing(dt) {
    // Yaw: pointer lock delta > gyro > mouse-position joystick (desktop fallback)
    if (this.isPointerLocked) {
      this.rotation.y -= this.mouseDeltaX * 0.002
      this.rotation.x -= this.mouseDeltaY * 0.001
    } else {
      const gamma = this.gyroTilt.gamma
      if (Math.abs(gamma) > 0.01) {
        this.rotation.y -= gamma * SKI_TURN_SPEED * dt
      } else {
        const mx = this._mouseJoystick()
        if (Math.abs(mx) > 0.05) this.rotation.y -= mx * SKI_TURN_SPEED * dt
      }
    }
    this.rotation.x = Math.max(-0.6, Math.min(0.4, this.rotation.x))

    if (this.keys['ArrowLeft']  || this.keys['KeyA'] || this.touchLeft)  this.rotation.y += SKI_TURN_SPEED * dt
    if (this.keys['ArrowRight'] || this.keys['KeyD'] || this.touchRight) this.rotation.y -= SKI_TURN_SPEED * dt

    const forwardDir = new THREE.Vector3(
      -Math.sin(this.rotation.y), 0, -Math.cos(this.rotation.y)
    )

    const forwardPush = this.keys['ArrowUp'] || this.keys['KeyW'] || this.touchForward
    const brakeTap    = this.keys['ArrowDown'] || this.keys['KeyS'] || this.touchBrake

    // Forward tap starts skiing; brake tap starts braking (forward cancels brake)
    if (forwardPush) { this._skiingActive = true; this._braking = false }
    if (brakeTap && this._skiingActive && !this._braking) this._braking = true

    if (!this._skiingActive) {
      this.velocity.set(0, 0, 0)
    } else {
      // Friction
      this.velocity.multiplyScalar(1 - SKI_FRICTION * dt)

      // Lateral damping — skis resist sideways movement
      const rightDir = new THREE.Vector3(forwardDir.z, 0, -forwardDir.x)
      const lateralVel = this.velocity.dot(rightDir)
      this.velocity.addScaledVector(rightDir, -lateralVel * Math.min(1, 10 * dt))

      // Slope gravity — sample terrain 1 m ahead and behind to get gradient
      const sd = 1.0
      const hAhead  = sampleHeight(this.position.x + forwardDir.x * sd, this.position.z + forwardDir.z * sd)
      const hBehind = sampleHeight(this.position.x - forwardDir.x * sd, this.position.z - forwardDir.z * sd)
      const slope = (hBehind - hAhead) / (2 * sd)  // positive when going downhill
      this.velocity.addScaledVector(forwardDir, slope * SKI_GRAVITY * dt)

      if (this._braking) {
        // Bleed all speed as fast as physics allows
        const fwdSpeedNow = this.velocity.dot(forwardDir)
        if (fwdSpeedNow > 0) {
          this.velocity.addScaledVector(forwardDir, -Math.min(fwdSpeedNow, (2 + brakeHold(slope, SKI_GRAVITY)) * dt))
        }
        if (this.velocity.length() < 0.1) {
          this.velocity.set(0, 0, 0)
          this._skiingActive = false
          this._braking = false
        }
      } else {
        // Minimum forward speed — floor on flat/uphill terrain
        const fwdSpeed = this.velocity.dot(forwardDir)
        if (fwdSpeed < SKI_MIN_SPEED) {
          this.velocity.addScaledVector(forwardDir, SKI_MIN_SPEED - fwdSpeed)
        }
      }

      // Speed cap
      const speed = this.velocity.length()
      if (speed > SKI_MAX_SPEED) {
        this.velocity.multiplyScalar(SKI_MAX_SPEED / speed)
      }
    }

    this.position.addScaledVector(this.velocity, dt)
  }

  _updateSnowcat(dt) {
    // Yaw: pointer lock delta > gyro > mouse-position joystick
    if (this.isPointerLocked) {
      this.rotation.y -= this.mouseDeltaX * 0.002
    } else {
      const gamma = this.gyroTilt.gamma
      if (Math.abs(gamma) > 0.01) {
        this.rotation.y -= gamma * SNOWCAT_TURN_SPEED * dt
      } else {
        const mx = this._mouseJoystick()
        if (Math.abs(mx) > 0.05) this.rotation.y -= mx * SNOWCAT_TURN_SPEED * dt
      }
    }
    if (this.keys['ArrowLeft']  || this.keys['KeyA'] || this.touchLeft)  this.rotation.y += SNOWCAT_TURN_SPEED * dt
    if (this.keys['ArrowRight'] || this.keys['KeyD'] || this.touchRight) this.rotation.y -= SNOWCAT_TURN_SPEED * dt

    const forwardDir = new THREE.Vector3(-Math.sin(this.rotation.y), 0, -Math.cos(this.rotation.y))
    const forwardPush = this.keys['ArrowUp'] || this.keys['KeyW'] || this.touchForward
    const brakeTap    = this.keys['ArrowDown'] || this.keys['KeyS'] || this.touchBrake

    if (forwardPush) { this._skiingActive = true; this._braking = false }
    if (brakeTap && this._skiingActive && !this._braking) this._braking = true

    if (!this._skiingActive) {
      this.velocity.set(0, 0, 0)
    } else {
      // Friction
      this.velocity.multiplyScalar(1 - SNOWCAT_FRICTION * dt)

      // Lateral damping — tracks resist sideways slip
      const rightDir = new THREE.Vector3(forwardDir.z, 0, -forwardDir.x)
      const lateralVel = this.velocity.dot(rightDir)
      this.velocity.addScaledVector(rightDir, -lateralVel * Math.min(1, 8 * dt))

      // Slope gravity
      const sd = 1.0
      const hAhead  = sampleHeight(this.position.x + forwardDir.x * sd, this.position.z + forwardDir.z * sd)
      const hBehind = sampleHeight(this.position.x - forwardDir.x * sd, this.position.z - forwardDir.z * sd)
      const slope = (hBehind - hAhead) / (2 * sd)
      this.velocity.addScaledVector(forwardDir, slope * SNOWCAT_GRAVITY * dt)

      if (this._braking) {
        const fwdSpeed = this.velocity.dot(forwardDir)
        if (fwdSpeed > 0) this.velocity.addScaledVector(forwardDir, -Math.min(fwdSpeed, (3 + brakeHold(slope, SNOWCAT_GRAVITY)) * dt))
        if (this.velocity.length() < 0.1) {
          this.velocity.set(0, 0, 0); this._skiingActive = false; this._braking = false
        }
      } else {
        // Engine floor — never drop below 25 km/h
        const fwdSpeed = this.velocity.dot(forwardDir)
        if (fwdSpeed < SNOWCAT_MIN_SPEED) {
          this.velocity.addScaledVector(forwardDir, SNOWCAT_MIN_SPEED - fwdSpeed)
        }
      }

      const speed = this.velocity.length()
      if (speed > SNOWCAT_MAX_SPEED) this.velocity.multiplyScalar(SNOWCAT_MAX_SPEED / speed)
    }

    this.position.addScaledVector(this.velocity, dt)
  }

  _updateParamotor(dt) {
    // Yaw (left/right) — gyro left/right only; pointer lock or mouse joystick on desktop
    if (this.isPointerLocked) {
      this.rotation.y -= this.mouseDeltaX * 0.002
      // No mouse pitch — vertical axis controlled by climb/descend buttons only
    } else {
      const gamma = this.gyroTilt.gamma
      if (Math.abs(gamma) > 0.01) {
        this.rotation.y -= gamma * 1.2 * dt
      } else {
        const mx = this._mouseJoystick()
        if (Math.abs(mx) > 0.05) this.rotation.y -= mx * 1.2 * dt
      }
    }
    if (this.keys['ArrowLeft']  || this.keys['KeyA'] || this.touchLeft)  this.rotation.y += 0.8 * dt
    if (this.keys['ArrowRight'] || this.keys['KeyD'] || this.touchRight) this.rotation.y -= 0.8 * dt

    // Controls (always flies at top speed, holds altitude unless told otherwise):
    //   Climb    — ArrowUp or W / ▲ touch button
    //   Descend  — ArrowDown or S / ▼ touch button
    this._takeoffTime = Math.max(0, this._takeoffTime - dt)
    const climbing   = this.keys['ArrowUp']   || this.keys['KeyW'] || this.touchForward || this._takeoffTime > 0
    const descending = this.keys['ArrowDown'] || this.keys['KeyS'] || this.touchBrake

    const fwdH = new THREE.Vector3(-Math.sin(this.rotation.y), 0, -Math.cos(this.rotation.y))

    // Horizontal: build up to top speed in the facing direction
    const toward = (v, target, step) => v + Math.max(-step, Math.min(step, target - v))
    const step = PARAMOTOR_THRUST * dt
    this.velocity.x = toward(this.velocity.x, fwdH.x * PARAMOTOR_MAX_SPEED, step)
    this.velocity.z = toward(this.velocity.z, fwdH.z * PARAMOTOR_MAX_SPEED, step)

    // Vertical: climb, descend or hold altitude; sink gently in the last few metres
    const height = this.position.y - Math.max(0, sampleHeight(this.position.x, this.position.z))
    let targetVY = climbing ? PARAMOTOR_CLIMB : descending ? -PARAMOTOR_SINK : 0
    if (targetVY < 0 && height < 4) targetVY = -PARAMOTOR_FLARE
    this.velocity.y = toward(this.velocity.y, targetVY, 6 * dt)

    this.position.addScaledVector(this.velocity, dt)

    // Visual pitch — camera tilts to reflect vertical velocity (cosmetic only)
    const targetPitch = -this.velocity.y * 0.045
    this.rotation.x += (targetPitch - this.rotation.x) * Math.min(1, 4 * dt)
    this.rotation.x = Math.max(-0.55, Math.min(0.55, this.rotation.x))

    // Ground collision
    const rawH = sampleHeight(this.position.x, this.position.z)
    const groundH = Math.max(0, rawH)
    if (this.position.y <= groundH + 0.3) {
      const climbInput = this.keys['ArrowUp'] || this.keys['KeyW'] || this.touchForward || this._takeoffTime > 0
      if (climbInput) {
        // Up pressed — take off instead of landing
        this.position.y = groundH + 0.3
        if (this.velocity.y < 3.0) this.velocity.y = 3.0
      } else {
        const impactVY = Math.abs(Math.min(0, this.velocity.y))
        if (impactVY > 1.5) {
          this._landingDamage += Math.round(Math.min(90, (impactVY - 1.5) * 18))
        }
        this.position.y = groundH + 0.3
        this.velocity.set(0, 0, 0)
        this.travelMode = 'ski'
        this.rotation.x = 0
      }
    }
  }

  // The sea can't be crossed on skis or by snowcat (I43). A step that ends in water is undone unless
  // it climbs (wading back out); along the shore the player slides on whichever axis stays dry.
  _keepOutOfSea(px, pz) {
    const nx = this.position.x, nz = this.position.z
    const h = sampleHeight(nx, nz)
    if (h >= 0 || h > sampleHeight(px, pz)) return
    if (sampleHeight(nx, pz) >= 0)      { this.position.x = nx; this.position.z = pz; this.velocity.z = 0 }
    else if (sampleHeight(px, nz) >= 0) { this.position.x = px; this.position.z = nz; this.velocity.x = 0 }
    else {
      this.position.x = px; this.position.z = pz
      this.velocity.x = 0; this.velocity.z = 0
      this._skiingActive = false
    }
  }

  _applyGround() {
    if (this.travelMode === 'paramotor') return

    const x = this.position.x, z = this.position.z
    const centreH = sampleHeight(x, z)
    const inWater = centreH < 0

    if (inWater) {
      // Kill momentum — water is not skiable
      this.velocity.multiplyScalar(0.05)
      this._skiingActive = false
      this._braking = false
    }

    // Sample a cross pattern so the player stays above the highest
    // nearby terrain point — prevents clipping through the mesh on drops
    // where linear interpolation between vertices sits above sampleHeight.
    const r = 0.8
    const rawH = Math.max(
      centreH,
      sampleHeight(x + r, z),
      sampleHeight(x - r, z),
      sampleHeight(x, z + r),
      sampleHeight(x, z - r),
    )

    const groundH = inWater ? 0 : rawH
    const targetY = groundH + 0.5

    if (this.position.y < targetY) {
      this.position.y = targetY
    } else {
      this.position.y += (targetY - this.position.y) * 0.3
    }
  }

  _updateCamera() {
    // First-person for all modes — eye height 0.3 m above player origin
    this.camera.position.copy(this.position)
    this.camera.position.y += 0.3

    const cx = this.camera.position.x, cz = this.camera.position.z
    const groundY = Math.max(
      sampleHeight(cx, cz),
      sampleHeight(cx + 0.5, cz),
      sampleHeight(cx - 0.5, cz),
      sampleHeight(cx, cz + 0.5),
      sampleHeight(cx, cz - 0.5),
    )
    if (this.camera.position.y < groundY + 0.4) {
      this.camera.position.y = groundY + 0.4
    }

    this.camera.rotation.copy(this.rotation)
    this.camera.rotation.y += this.lookYaw
    this.camera.rotation.x += this.lookPitch
  }

  getFuelDrain(dt) {
    // Fuel is % of a full tank (owner 2026-11-07: snowcat tank halved, paramotor tank cut by 70%)
    if (this.travelMode === 'snowcat')   return 0.6 * dt          // full tank ≈ 2.75 min
    if (this.travelMode === 'paramotor') return (0.25 / 0.3) * dt // full tank = 2 min
    return 0
  }

  dispose() {
    window.removeEventListener('keydown', this._onKeyDown)
    window.removeEventListener('keyup',   this._onKeyUp)
    window.removeEventListener('blur',    this._onBlur)
    document.removeEventListener('pointerlockchange', this._onPointerLockChange)
    document.removeEventListener('mousemove', this._onMouseMove)
  }
}
