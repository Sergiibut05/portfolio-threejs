import * as THREE from 'three'
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { attribute, color, mix, vec4 } from 'three/tsl'
import Experience from '../Experience.js'
import { FX_NO_OCCLUDE_LAYER } from '../Renderer.js'
import { ignoreAO } from './aoMask.js'
import { dayNightLitTint } from './DayNight.js'
import { createShadowTexture } from './FakeShadow.js'
import { applyDefaultLighting } from './scene/DefaultLighting.js'

/**
 * Crabs -- three small ones that scuttle sideways along the beach and dig
 * themselves in when he comes near.
 *
 * One draw for the three: a single SkinnedMesh whose skeleton is every part of
 * every crab, posed here with plain transforms. The bones hang from nothing in
 * the scene, so three does not walk them. A second draw is their blob shadows.
 *
 * Nothing in a pose is ever set outright: a state only moves the goals of a
 * handful of springs (CHANNELS), so any state may cut into any other without a
 * jump. Likewise a run has a speed that ramps, and a crab that is interrupted
 * brakes before it does anything else.
 *
 * They cannot run into each other because a run is only taken when its whole
 * line is clear of where the others are and of where they are going.
 */

// Where they live: the sand either side of the court, short of the shells.
const LEFT = { x0: -10.2, x1: -5.3, z0: 43.8, z1: 46.4 }
const RIGHT = { x0: 7.4, x1: 12.3, z0: 43.8, z1: 46.4 }
// `owl` stays up at night; the others sleep dug in, eyes out.
const CRABS = [
    { zone: LEFT, x: -6.6, z: 45.3, size: 1, shell: '#f4694f', owl: true },
    { zone: LEFT, x: -8.9, z: 44.4, size: 0.86, shell: '#f58a5a', owl: false },
    { zone: RIGHT, x: 8.8, z: 45.2, size: 0.93, shell: '#ec5a4a', owl: false }
]
const FAR = 26                  // m from him: they stop, unseen
const SCARE = 2                 // m, walking; and running, and during a rally
const SCARE_RUN = 2.9
const SCARE_GAME = 3.4
const SAFE = 3.6                // past this, for a while, they come out
const CLEAR = 0.62              // m kept between two of them

/** The springs a pose is made of: [stiffness rad/s, damping ratio < 1]. */
const CHANNELS = {
    bury: [9, 0.82],            // 0 standing, 1 only the eyes out, 1.8 gone
    crouch: [21, 0.5],
    roll: [15, 0.6],            // leaning, + to its left (+x)
    claw0: [17, 0.55],          // 0 resting, 1 up in the air. 0 is the big one
    claw1: [17, 0.55],
    open0: [38, 0.9],
    open1: [38, 0.9],
    wave: [22, 0.8],            // the big claw, side to side
    tuck: [15, 0.9],            // claws folded down in front, to go under
    eyes: [19, 0.45],           // 0 in, 1 out, more: startled
    look: [13, 0.85],           // radians, where the eyes point
    lid: [44, 0.95],
    wag: [16, 0.95],            // shivering its way into the sand
    mound: [13, 0.6],
    yaw: [10, 0.92]
}
const NAMES = Object.keys(CHANNELS)

const EYE = 1.3                  // the eyeballs, over life size
const GRAINS = 6
const DIG_PUFFS = [0.2, 0.5], OUT_PUFFS = [0.08]     // s into the state
const TAU = Math.PI * 2
const { clamp, lerp, smoothstep } = THREE.MathUtils
const rand = (a, b) => a + Math.random() * (b - a)

const _q = new THREE.Quaternion()
const _n = new THREE.Vector3()
const _up = new THREE.Vector3(0, 1, 0)
const _m = new THREE.Matrix4()
const _p = new THREE.Vector3()
const _s = new THREE.Vector3()

export default class Crabs {
    constructor() {
        this.experience = new Experience()
        this.time = this.experience.time
        this.bones = []
        this.crabs = CRABS.map((def, i) => this._rig(def, i))
        this._buildMesh()
        this._buildShadows()
        for (const crab of this.crabs) this._pose(crab, 0)
        this._commit()
    }

    // ── Shape ───────────────────────────────────────────────────────────────

    /** One crab's bones, all in its own metres: +z is its face. */
    _rig(def, index) {
        const bone = (parent, x = 0, y = 0, z = 0) => {
            const b = new THREE.Bone()
            b.position.set(x, y, z)
            b.home = b.position.clone()
            b.slot = this.bones.push(b) - 1
            parent?.add(b)
            return b
        }
        const root = bone(null)
        root.scale.setScalar(def.size)
        const body = bone(root)
        body.rotation.order = 'YXZ'
        const crab = {
            ...def, index, root, body,
            mound: bone(root),
            grains: Array.from({ length: GRAINS }, () => bone(root)),
            eyes: [], balls: [], claws: [], fingers: [], legs: [],
            v: {}, d: {}, goal: {},
            normal: new THREE.Vector3(0, 1, 0), y: 0,
            state: 'rest', t: 0, wait: rand(0.5, 2.5), act: null,
            speed: 0, dirX: 1, dirZ: 0, toX: def.x, toZ: def.z, cruise: 0,
            gait: rand(0, TAU), hop: 0, hopV: 0, blinkIn: rand(1, 4), blink: 0, breath: rand(0, TAU),
            calm: 0, peek: 0, puffs: 0, asleep: false, spray: 0,
            flight: Array.from({ length: GRAINS }, () => ({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, size: 0 }))
        }
        for (const s of [1, -1]) {
            const eye = bone(body, s * 0.054, 0.2, 0.05)
            crab.eyes.push(eye)
            crab.balls.push(bone(eye, s * 0.008, 0.075, 0.008))
            const claw = bone(body, s * 0.118, 0.105, 0.065)
            claw.scale.setScalar(s > 0 ? 1.5 : 1.2)
            crab.claws.push(claw)
            crab.fingers.push(bone(claw, s * 0.052, 0.088, 0.035))
            for (let k = 0; k < 3; k++) {
                const leg = bone(body, s * 0.105, 0.085, 0.045 - k * 0.055)
                leg.side = s
                leg.order = k
                crab.legs.push(leg)
            }
        }
        for (const name of NAMES) crab.v[name] = crab.d[name] = crab.goal[name] = 0
        crab.v.eyes = crab.goal.eyes = 1
        crab.v.yaw = crab.goal.yaw = rand(-0.3, 0.3)
        return crab
    }

    _buildMesh() {
        const parts = new Parts()
        for (const crab of this.crabs) buildCrab(parts, crab)
        const geometry = parts.build()

        const sand = this.experience.world?.patioScene?.floorUniforms?.uSandMid ?? color('#f0bf80')
        const material = new THREE.MeshLambertNodeMaterial()
        material.name = 'Crabs'
        material.colorNode = vec4(
            mix(attribute('tint', 'vec3'), sand.mul(attribute('tint', 'vec3')), attribute('sand', 'float'))
                .mul(dayNightLitTint), 1)
        applyDefaultLighting(material)

        const mesh = this.mesh = new THREE.SkinnedMesh(geometry, material)
        mesh.name = 'Crabs'
        mesh.receiveShadow = true
        // The parts are modelled around their own bone: nothing to undo.
        mesh.bind(new THREE.Skeleton(this.bones, this.bones.map(() => new THREE.Matrix4())), new THREE.Matrix4())
        mesh.boundingSphere = new THREE.Sphere()      // kept by _commit: three would never redo it
        this.experience.scene.add(mesh)
    }

    /** The sun's shadow map is too soft to hold something this small. */
    _buildShadows() {
        const material = new THREE.MeshBasicMaterial({ map: createShadowTexture(), transparent: true, depthWrite: false })
        ignoreAO(material)
        const mesh = this.blobs = new THREE.InstancedMesh(
            new THREE.PlaneGeometry(0.64, 0.48).rotateX(-Math.PI / 2), material, this.crabs.length)
        mesh.name = 'CrabShadows'
        mesh.renderOrder = -1
        mesh.layers.set(FX_NO_OCCLUDE_LAYER)          // see hideFromOutline in FakeShadow
        mesh.boundingSphere = this.mesh.boundingSphere
        this.experience.scene.add(mesh)
    }

    // ── Frame ───────────────────────────────────────────────────────────────

    update() {
        if (this.experience.world?.character?.position) this.step(this.time.delta * 0.001)
    }

    step(dt) {
        if (!(dt > 0)) return
        const world = this.experience.world
        const he = world.character
        const eye = this.experience.camera?.instance?.position
        const game = world.beachMinigame
        const playing = !!game && game.state !== 'idle'
        const ball = playing ? game.ballMesh?.position : null
        const night = world.environment?.skyNightFactor?.value ?? 0
        const scare = playing ? SCARE_GAME : he.groundSpeed > 2.2 ? SCARE_RUN : SCARE

        let any = false
        for (const crab of this.crabs) {
            const dx = he.position.x - crab.x, dz = he.position.z - crab.z
            crab.far = Math.hypot(dx, dz)
            if (crab.far > FAR) continue
            any = true
            const under = ball && ball.y - crab.y < 1.6 && Math.hypot(ball.x - crab.x, ball.z - crab.z) < 1.3
            crab.scared = crab.far < scare || under
            crab.safe = crab.far > (playing ? SCARE_GAME + 1 : SAFE) && !under
            crab.him = Math.atan2(dx, dz)
            crab.lens = eye ? Math.atan2(eye.x - crab.x, eye.z - crab.z) : 0
            crab.t += dt
            this[crab.state](crab, dt, night, he.position)
            this._move(crab, dt)
            this._pose(crab, dt)
        }
        if (any) this._commit()
    }

    _enter(crab, state) {
        crab.state = state
        crab.t = 0
        crab.peek = 0
        crab.puffs = 0
        // Here to stay: what was left of its line is free for the others.
        if (state === 'rest' || state === 'dig') {
            crab.toX = crab.x
            crab.toZ = crab.z
        }
    }

    // ── States ──────────────────────────────────────────────────────────────
    // Each moves the goals of the springs and says what comes next.

    /** Standing: claws clicking, looking about, now and then a wave. */
    rest(crab, dt, night, he) {
        const g = crab.goal, t = crab.t
        crab.cruise = 0
        g.crouch = 0; g.roll = 0; g.tuck = 0; g.bury = 0; g.wag = 0; g.mound = 0; g.eyes = 1
        g.claw0 = g.claw1 = 0; g.open0 = g.open1 = 0.12; g.wave = 0
        g.look = 0
        if (crab.scared) return this._startle(crab)
        // The camera has gone round: shuffle about to keep its face in view.
        const off = Math.atan2(Math.sin(crab.lens - g.yaw), Math.cos(crab.lens - g.yaw))
        if (t > 0.3 && Math.abs(off) > 0.8) g.yaw += off - 0.4 * Math.sign(off)

        if (crab.act === 'snap') {
            // The two claws by turns, like castanets.
            const beat = Math.sin(t * 13)
            const on = t > 0.25 && t < 0.25 + TAU * 3 / 13
            g.claw0 = g.claw1 = on ? 0.3 : 0
            g.open0 = on && beat > 0 ? 1 : 0.1
            g.open1 = on && beat < 0 ? 1 : 0.1
        } else if (crab.act === 'wave') {
            const on = t > 0.2 && t < 1.9
            g.look = this._gaze(crab, crab.him)
            g.claw0 = on ? 1.15 : 0
            g.wave = on ? Math.sin((t - 0.2) * 12.5) : 0
            g.open0 = on ? 0.8 : 0.12
            g.roll = on ? -0.1 : 0
            g.eyes = on ? 1.12 : 1
        } else if (crab.act === 'look') {
            g.look = t < 0.3 ? 0 : t < 1.1 ? 0.75 : t < 2 ? -0.75 : 0
            g.crouch = t > 0.3 && t < 2 ? -0.5 : 0
        } else if (crab.far < 7) g.look = this._gaze(crab, crab.him)

        if (t < crab.wait) return
        if (night > 0.6 && !crab.owl) {
            crab.asleep = true
            return this._enter(crab, 'dig')
        }
        if (this._plan(crab, he)) this._enter(crab, 'aim')
        else this._rest(crab, 0.8)
    }

    _rest(crab, wait) {
        this._enter(crab, 'rest')
        // Runs come in twos and threes with a breath between them.
        const short = Math.random() < 0.4
        crab.act = short ? null : crab.far < 9 && Math.random() < 0.3 ? 'wave' : Math.random() < 0.6 ? 'snap' : 'look'
        crab.wait = wait ?? (short ? rand(0.25, 0.6) : rand(2.3, 4.2))
    }

    /** Turning side on to where it is going, and gathering for it. */
    aim(crab) {
        const g = crab.goal
        if (crab.scared) return this._startle(crab)
        g.crouch = 0.9
        g.roll = 0.16 * crab.side
        g.look = 0.8 * crab.side
        g.claw0 = g.claw1 = 0.12
        g.wave = 0
        g.open0 = g.open1 = 0
        if (crab.t > 0.3 && Math.abs(crab.v.yaw - g.yaw) < 0.12) this._enter(crab, 'run')
    }

    run(crab) {
        const g = crab.goal
        if (crab.scared) return this._startle(crab)
        crab.cruise = crab.pace
        g.crouch = 0.25
        g.roll = -0.13 * crab.side
        if (this._left(crab) < 0.02) this._rest(crab)
    }

    /** A hop, claws up; then it runs for it, or straight down. */
    _startle(crab) {
        this._enter(crab, 'startle')
        crab.cruise = 0
        crab.nerve = rand(0, 0.12)
        crab.asleep = false
        crab.jumped = false
    }

    startle(crab, dt, night, he) {
        const g = crab.goal
        crab.cruise = 0
        if (crab.t < crab.nerve) return
        g.look = this._gaze(crab, crab.him)
        g.claw0 = g.claw1 = 1
        g.wave = 0
        g.open0 = g.open1 = 1
        g.eyes = 1.4
        g.roll = 0
        g.crouch = crab.jumped ? 0 : 0.8
        if (!crab.jumped && crab.t > crab.nerve + 0.07) {
            crab.jumped = true
            crab.hopV = 1.15
        }
        if (crab.t < crab.nerve + 0.42 || crab.speed > 0.05) return
        this._enter(crab, crab.far > 1 && this._plan(crab, he, true) ? 'flee' : 'dig')
    }

    flee(crab) {
        const g = crab.goal
        g.crouch = 0.35
        g.roll = -0.2 * crab.side
        g.claw0 = g.claw1 = 0.85
        g.look = this._gaze(crab, crab.him)
        crab.cruise = crab.far < 0.8 ? 0 : 1.5
        if (this._left(crab) < 0.02 || (crab.cruise === 0 && crab.speed < 0.05)) this._enter(crab, 'dig')
    }

    /** Up on its toes, then down, shivering, with the sand flying. */
    dig(crab) {
        const g = crab.goal, t = crab.t
        const calm = crab.asleep
        crab.cruise = 0
        g.roll = 0
        g.look = 0
        g.claw0 = g.claw1 = t < 0.4 ? 0.9 : 0.2
        g.open0 = g.open1 = 0.2
        g.eyes = 1.1
        if (t < 0.16) {
            g.crouch = -1
            return
        }
        g.crouch = 0
        g.wag = 1
        g.mound = 1
        g.tuck = t > 0.34 ? 1 : 0
        g.bury = calm ? 1 : 1.8
        g.eyes = calm ? 1 : 0.4
        crab.spray = t < 0.6 ? 1 : 0
        this._puff(crab, DIG_PUFFS)
        if (t > 0.85) {
            crab.spray = 0
            crab.calm = 0
            crab.wait = rand(1, 1.8)
            crab.patience = rand(1.6, 3.2)
            this._enter(crab, 'hidden')
        }
    }

    /**
     * Under the sand. While he stands there the eyes come up for a look at him
     * and go down again; once he has been gone a while, out it comes.
     */
    hidden(crab, dt, night) {
        const g = crab.goal
        crab.cruise = 0
        g.wag = 0; g.tuck = 1; g.crouch = 0; g.claw0 = g.claw1 = 0; g.open0 = g.open1 = 0; g.roll = 0
        g.mound = crab.far < 0.45 ? 0.25 : 1          // not through his shoes
        const bed = night > 0.6 && !crab.owl

        crab.calm = crab.safe ? crab.calm + dt : 0
        if (crab.far < 0.9) crab.peek = 0
        else if (crab.t > crab.wait) {
            crab.peek = crab.peek ? 0 : 1
            crab.t = 0
            crab.wait = crab.peek ? rand(1.5, 2.6) : crab.safe ? rand(0.5, 1) : rand(1.6, 3)
        }
        if (bed && crab.safe && crab.calm > 1.5) crab.asleep = true
        if (crab.scared || !bed) crab.asleep = false

        const out = crab.peek || crab.asleep
        g.bury = out ? 1 : 1.8
        g.eyes = out ? 1 : 0.4
        // First a look around, then at him.
        g.look = !out || crab.asleep ? 0 : crab.far > 9 ? 0.7 * Math.sin(crab.t * 2.6) : this._gaze(crab, crab.him)
        if (crab.asleep) g.eyes = 0.86
        if (!bed && crab.peek && crab.calm > crab.patience && crab.t > 0.6) this._enter(crab, 'emerge')
    }

    emerge(crab) {
        const g = crab.goal, t = crab.t
        if (crab.scared) return this._enter(crab, 'dig')
        g.bury = 0
        g.mound = 0
        g.eyes = 1.1
        g.look = 0
        g.tuck = t > 0.2 ? 0 : 1
        // Out first, then a good shake.
        g.wag = t < 0.25 || (t > 0.55 && t < 1) ? 1 : 0
        g.claw0 = g.claw1 = t > 0.35 && t < 1 ? 0.8 : 0
        g.crouch = t > 0.55 && t < 1 ? -0.6 : 0
        crab.spray = t < 0.3 || (t > 0.55 && t < 0.85) ? 1 : 0
        this._puff(crab, OUT_PUFFS)
        if (t > 1.25) {
            crab.spray = 0
            this._rest(crab, rand(0.9, 1.6))
        }
    }

    // ── Getting about ───────────────────────────────────────────────────────

    _gaze(crab, angle) {
        const a = angle - crab.v.yaw
        return clamp(Math.atan2(Math.sin(a), Math.cos(a)), -1.1, 1.1)
    }

    _left(crab) {
        return (crab.toX - crab.x) * crab.dirX + (crab.toZ - crab.z) * crab.dirZ
    }

    /**
     * Pick the next run: sideways to a facing that is never far from the
     * camera, inside its patch and clear of the others. In a hurry, the one of
     * a dozen that ends farthest from him.
     */
    _plan(crab, he, hurry = false) {
        const { x0, x1, z0, z1 } = crab.zone
        let best = -Infinity
        for (let i = 0; i < 12; i++) {
            const side = i % 2 ? 1 : -1
            // Frightened it hardly turns: there is no time.
            const base = hurry ? crab.v.yaw : crab.lens
            const yaw = base + rand(-0.55, 0.55) * (hurry ? 0.6 : 1)
            const length = hurry ? rand(0.6, 1.6) : rand(0.45, 1.7)
            const dirX = side * Math.cos(yaw), dirZ = -side * Math.sin(yaw)
            const toX = crab.x + dirX * length, toZ = crab.z + dirZ * length
            if (toX < x0 || toX > x1 || toZ < z0 || toZ > z1) continue
            const away = Math.hypot(toX - he.x, toZ - he.z)
            if (hurry ? away < crab.far + 0.3 : segmentGap(crab.x, crab.z, toX, toZ, he.x, he.z, he.x, he.z) < SCARE + 0.4) continue
            let clear = true
            for (const other of this.crabs) {
                if (other === crab) continue
                if (segmentGap(crab.x, crab.z, toX, toZ, other.x, other.z, other.toX, other.toZ) < CLEAR) { clear = false; break }
            }
            if (!clear) continue
            const score = hurry ? away : Math.random()
            if (score <= best) continue
            best = score
            crab.side = side
            crab.dirX = dirX
            crab.dirZ = dirZ
            crab.toX = toX
            crab.toZ = toZ
            // The nearest turn of the spring's angle, not once round.
            crab.goal.yaw = crab.v.yaw + Math.atan2(Math.sin(yaw - crab.v.yaw), Math.cos(yaw - crab.v.yaw))
            crab.pace = rand(0.5, 0.8)
        }
        return best > -Infinity
    }

    _move(crab, dt) {
        const left = this._left(crab)
        const brake = crab.cruise === 0 ? 9 : crab.cruise > 1 ? 7 : 3.5
        // As fast as it may go and still stop in time.
        const most = Math.min(crab.cruise, Math.sqrt(Math.max(0, 2 * brake * left)))
        crab.speed = crab.speed < most ? Math.min(most, crab.speed + (crab.cruise > 1 ? 11 : 5) * dt) : Math.max(most, crab.speed - brake * 1.4 * dt)
        const go = Math.min(crab.speed * dt, Math.max(0, left))
        crab.x += crab.dirX * go
        crab.z += crab.dirZ * go

        if (crab.hopV !== 0) {
            crab.hopV -= 9.5 * dt
            crab.hop += crab.hopV * dt
            if (crab.hop <= 0) {
                crab.hop = crab.hopV = 0
                crab.d.crouch += 14                   // lands on bent legs
            }
        }
        // Legs keep up with the ground, and with a turn on the spot.
        const rate = Math.max(crab.speed / 0.085, Math.abs(crab.d.yaw) * 1.3)
        crab.gait = (crab.gait + Math.min(rate, 9.5) * TAU * dt) % TAU
        crab.breath = (crab.breath + (crab.asleep ? 1.7 : 3.4) * dt) % TAU
    }

    /** Puffs of the footsteps' dust, one at each of these moments of the state. */
    _puff(crab, times) {
        if (crab.puffs >= times.length || crab.t < times[crab.puffs]) return
        const turn = crab.lens + (crab.puffs++ % 2 ? -1.9 : 1.9)      // to either side of it
        this.experience.world.footDust?.spawn(
            crab.x + Math.sin(turn) * 0.1, crab.y, crab.z + Math.cos(turn) * 0.1, turn + Math.PI, 0.4, true)
    }

    // ── Pose ────────────────────────────────────────────────────────────────

    _pose(crab, dt) {
        const { v, d, goal: g } = crab

        // Blinks on its own clock; asleep the lids are down.
        crab.blinkIn -= dt
        if (crab.blinkIn < 0) crab.blinkIn = crab.asleep ? rand(5, 9) : rand(1.4, 4.5)
        g.lid = crab.asleep ? (crab.blinkIn < 0.9 ? 0.45 : 1) : crab.blinkIn < 0.1 ? 1 : 0
        if (dt > 0) for (const name of NAMES) spring(v, d, name, g[name], dt)

        // Standing on the drawn ground, square to its slope.
        const world = this.experience.world
        const y = world.groundHeightAt(crab.x, crab.z) ?? 0.2
        const e = 0.14
        _n.set(
            (world.groundHeightAt(crab.x - e, crab.z) ?? y) - (world.groundHeightAt(crab.x + e, crab.z) ?? y), 2 * e,
            (world.groundHeightAt(crab.x, crab.z - e) ?? y) - (world.groundHeightAt(crab.x, crab.z + e) ?? y)).normalize()
        crab.normal.lerp(_n, dt > 0 ? 1 - Math.exp(-dt / 0.08) : 1).normalize()
        crab.y = y
        crab.root.position.set(crab.x, y, crab.z)
        crab.root.quaternion.setFromUnitVectors(_up, crab.normal)

        const step = clamp(crab.speed / 0.4 + Math.abs(d.yaw) * 0.25, 0, 1)
        const wag = Math.max(0, v.wag)
        const shiver = Math.sin(crab.t * 41) * wag
        const breath = Math.sin(crab.breath)
        const down = v.bury < 1 ? v.bury * 0.192 : 0.192 + (v.bury - 1) * 0.15

        const body = crab.body
        body.position.set(shiver * 0.006,
            crab.hop - down - v.crouch * 0.02 + breath * (crab.asleep ? 0.007 : 0.0025) + step * 0.009 * Math.abs(Math.sin(crab.gait)), 0)
        body.rotation.set(-0.06 - v.crouch * 0.05, v.yaw + shiver * 0.3, v.roll + step * 0.055 * Math.sin(crab.gait) + Math.sin(crab.t * 33) * wag * 0.12)

        for (let i = 0; i < 2; i++) {
            const s = i ? -1 : 1
            const eye = crab.eyes[i], ball = crab.balls[i], claw = crab.claws[i]
            const out = Math.max(0.2, v.eyes)
            eye.scale.set(1, out, 1)
            eye.rotation.set(0.02 * breath, 0, -0.16 * v.look - 0.35 * v.roll - s * 0.05 * (v.eyes - 1) + step * 0.05 * Math.sin(crab.gait + i))
            ball.scale.set(EYE, EYE * (1 - 0.86 * clamp(v.lid, 0, 1)) / out, EYE)
            ball.rotation.y = v.look * 0.8

            const up = i ? v.claw1 : v.claw0
            claw.position.set(claw.home.x - s * 0.012 * v.tuck, claw.home.y + up * 0.055 - v.tuck * 0.03, claw.home.z - 0.01 * v.tuck)
            claw.rotation.set(
                0.18 - 0.35 * up + 1.25 * v.tuck,
                -s * 0.25 * v.tuck,
                s * (0.06 * up - 0.06 + 0.03 * breath) + (i ? 0 : 0.42 * v.wave) + step * 0.05 * Math.sin(crab.gait + i * 2))
            crab.fingers[i].rotation.z = s * 0.75 * clamp(i ? v.open1 : v.open0, 0, 1.2)
        }

        // A tripod gait: the first and last leg of one side with the middle of the other.
        const heading = crab.speed > 0.02 ? Math.sign(crab.dirX * Math.cos(v.yaw) - crab.dirZ * Math.sin(v.yaw)) : 1
        for (const leg of crab.legs) {
            const phase = crab.gait + (leg.order + (leg.side > 0 ? 1 : 0)) % 2 * Math.PI + leg.order * 0.35
            const swing = Math.cos(phase) * step, lift = Math.max(0, Math.sin(phase)) * step
            const air = crab.hop * 5
            leg.position.set(leg.home.x - heading * swing * 0.014, leg.home.y + lift * 0.01 + v.crouch * 0.014, leg.home.z)
            leg.rotation.z = leg.side * (lift * 0.42 - air + v.tuck * 0.5 - v.crouch * 0.1) + heading * swing * 0.16
        }

        // Sand: the heap over it, and what it throws.
        const heap = Math.max(0.001, v.mound)
        crab.mound.scale.set(lerp(0.5, 1, Math.min(1, heap)), heap * (1 + 0.12 * shiver), lerp(0.5, 1, Math.min(1, heap)))
        crab.mound.position.y = -0.04 * (1 - Math.min(1, heap * 8))
        this._grains(crab, dt)

        // On the ground wherever the crab is: smaller and fainter as it leaves.
        const size = clamp(1 - v.bury * 1.3, 0.001, 1) * (1 - Math.min(0.4, crab.hop * 4))
        _q.setFromUnitVectors(_up, crab.normal)
        _m.compose(_p.set(crab.x, y + 0.012, crab.z), _q, _s.setScalar(size * crab.size))
        if (this.blobs) this.blobs.setMatrixAt(crab.index, _m)
    }

    _grains(crab, dt) {
        for (let i = 0; i < GRAINS; i++) {
            const f = crab.flight[i], bone = crab.grains[i]
            if (f.size > 0) {
                f.vy -= 7 * dt
                f.x += f.vx * dt
                f.y += f.vy * dt
                f.z += f.vz * dt
                if (f.y < -0.02) f.size = 0
            } else if (crab.spray && Math.random() < dt * 20) {
                const a = rand(0, TAU), r = 0.13
                f.x = Math.cos(a) * r; f.y = 0.01; f.z = Math.sin(a) * r
                const out = rand(0.25, 0.65)
                f.vx = Math.cos(a) * out; f.vz = Math.sin(a) * out; f.vy = rand(0.7, 1.25)
                f.size = rand(0.7, 1.2)
            }
            bone.position.set(f.x, f.y, f.z)
            bone.scale.setScalar(f.size || 0.0001)
        }
    }

    /** Hand the pose over: world matrices, and a sphere round all three. */
    _commit() {
        const box = _box.makeEmpty()
        for (const crab of this.crabs) {
            crab.root.updateMatrixWorld(true)
            box.expandByPoint(crab.root.position)
        }
        box.getBoundingSphere(this.mesh.boundingSphere)
        this.mesh.boundingSphere.radius += 0.8
        this.blobs.instanceMatrix.needsUpdate = true
    }

    destroy() {
        for (const mesh of [this.mesh, this.blobs]) {
            mesh.removeFromParent()
            mesh.geometry.dispose()
            mesh.material.map?.dispose()
            mesh.material.dispose()
        }
        this.mesh.skeleton.dispose()
        this.blobs.dispose()
    }
}

const _box = new THREE.Box3()

/** One step of a damped spring, solved exactly: steady at any frame rate. */
function spring(v, d, name, goal, dt) {
    const [w, z] = CHANNELS[name]
    const x = v[name] - goal, fall = Math.exp(-z * w * dt), wd = w * Math.sqrt(1 - z * z)
    const c = Math.cos(wd * dt), s = Math.sin(wd * dt)
    const b = (d[name] + z * w * x) / wd
    v[name] = goal + fall * (x * c + b * s)
    d[name] = fall * ((b * wd - z * w * x) * c - (x * wd + z * w * b) * s)
}

/** Shortest distance between two segments on the ground. */
function segmentGap(ax, az, bx, bz, cx, cz, dx, dz) {
    const cross = (ox, oz, px, pz, qx, qz) => (px - ox) * (qz - oz) - (pz - oz) * (qx - ox)
    if (cross(ax, az, bx, bz, cx, cz) * cross(ax, az, bx, bz, dx, dz) < 0 &&
        cross(cx, cz, dx, dz, ax, az) * cross(cx, cz, dx, dz, bx, bz) < 0) return 0
    return Math.min(pointGap(ax, az, cx, cz, dx, dz), pointGap(bx, bz, cx, cz, dx, dz),
        pointGap(cx, cz, ax, az, bx, bz), pointGap(dx, dz, ax, az, bx, bz))
}

function pointGap(px, pz, ax, az, bx, bz) {
    const ux = bx - ax, uz = bz - az, l = ux * ux + uz * uz
    const t = l > 0 ? clamp(((px - ax) * ux + (pz - az) * uz) / l, 0, 1) : 0
    return Math.hypot(px - ax - ux * t, pz - az - uz * t)
}

// ── Geometry ────────────────────────────────────────────────────────────────

const CREAM = new THREE.Color('#ffe6c9')
const WHITE = new THREE.Color('#ffffff')
const INK = new THREE.Color('#2a1a22')

/** Everything in one geometry, each part tied to its bone. */
class Parts {
    constructor() {
        this.position = []; this.normal = []; this.tint = []; this.sand = []
        this.skinIndex = []; this.skinWeight = []; this.index = []
    }

    /** `paint(x, y, z, ny)` gives a Color. Smooth all over: the seams are welded. */
    add(geometry, bone, paint, sand = 0) {
        geometry.deleteAttribute('uv')
        geometry.deleteAttribute('normal')
        const g = mergeVertices(geometry, 1e-5)
        g.computeVertexNormals()
        const p = g.attributes.position, n = g.attributes.normal, first = this.position.length / 3
        for (let i = 0; i < p.count; i++) {
            const c = paint.isColor ? paint : paint(p.getX(i), p.getY(i), p.getZ(i), n.getY(i), n.getZ(i))
            this.position.push(p.getX(i), p.getY(i), p.getZ(i))
            this.normal.push(n.getX(i), n.getY(i), n.getZ(i))
            this.tint.push(c.r, c.g, c.b)
            this.sand.push(sand)
            this.skinIndex.push(bone.slot, 0, 0, 0)
            this.skinWeight.push(1, 0, 0, 0)
        }
        for (const i of g.index.array) this.index.push(first + i)
    }

    build() {
        const g = new THREE.BufferGeometry()
        const f = (name, size) => g.setAttribute(name, new THREE.Float32BufferAttribute(this[name], size))
        f('position', 3); f('normal', 3); f('tint', 3); f('sand', 1); f('skinWeight', 4)
        g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(this.skinIndex, 4))
        g.setIndex(this.index)
        return g
    }
}

const ball = (rx, ry, rz, w = 8, h = 6) => new THREE.SphereGeometry(1, w, h).scale(rx, ry, rz)

/** A round limb through some points: [x, y, z, radius], closed at both ends. */
function limb(points, sides = 5) {
    const at = points.map(([x, y, z]) => new THREE.Vector3(x, y, z))
    const pos = [], idx = []
    const t = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3()
    points.forEach(([x, y, z, r], i) => {
        t.subVectors(at[Math.min(i + 1, at.length - 1)], at[Math.max(i - 1, 0)]).normalize()
        a.set(0, 0, 1)
        if (Math.abs(t.z) > 0.9) a.set(1, 0, 0)
        a.cross(t).normalize()
        b.crossVectors(t, a)
        for (let k = 0; k < sides; k++) {
            const c = Math.cos(k / sides * TAU) * r, s = Math.sin(k / sides * TAU) * r
            pos.push(x + a.x * c + b.x * s, y + a.y * c + b.y * s, z + a.z * c + b.z * s)
            if (!i) continue
            const k1 = (k + 1) % sides, p = (i - 1) * sides, q = i * sides
            idx.push(p + k, p + k1, q + k, q + k, p + k1, q + k1)
        }
    })
    const last = (points.length - 1) * sides
    for (let k = 1; k < sides - 1; k++) idx.push(0, k + 1, k, last, last + k, last + k + 1)
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(pos.length / 3 * 2, 2))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(pos.length, 3))
    g.setIndex(idx)
    return g
}

function buildCrab(parts, crab) {
    const shell = new THREE.Color(crab.shell)
    const dark = shell.clone().multiplyScalar(0.72)
    const pale = shell.clone().lerp(CREAM, 0.3)
    const c = new THREE.Color()

    // The body: a bun, flat underneath, its face a little fuller than its back.
    const bun = ball(0.155, 0.104, 0.115, 14, 8)
    const p = bun.attributes.position
    for (let i = 0; i < p.count; i++) {
        const y = p.getY(i)
        p.setXYZ(i, p.getX(i) * (1 + 0.6 * y), y < 0 ? y * 0.78 : y, p.getZ(i) * (p.getZ(i) > 0 ? 1.05 : 0.95))
    }
    bun.translate(0, 0.125, 0)
    parts.add(bun, crab.body, (x, y, z, ny) => {
        c.copy(shell).lerp(pale, smoothstep(ny, 0.5, 1) * 0.7)
        return c.lerp(CREAM, 1 - smoothstep(y + 0.25 * Math.max(0, -z), 0.075, 0.118))
    })
    // A smile, laid on the face.
    const smile = []
    for (let i = -2; i <= 2; i++) {
        const x = i * 0.0115, y = 0.13 + 0.0022 * i * i
        smile.push([x, y, 0.1212 * Math.sqrt(1 - (x / 0.155) ** 2 - ((y - 0.125) / 0.104) ** 2), Math.abs(i) === 2 ? 0.0025 : 0.0042])
    }
    parts.add(limb(smile, 4), crab.body, INK)

    for (let i = 0; i < 2; i++) {
        const s = i ? -1 : 1
        // Eyes on stalks, dark and shining.
        parts.add(limb([[0, -0.03, 0, 0.018], [s * 0.004, 0.03, 0.004, 0.0135], [s * 0.008, 0.075, 0.008, 0.016]], 5), crab.eyes[i], shell)
        parts.add(ball(0.03, 0.032, 0.028, 9, 6), crab.balls[i], INK)
        parts.add(ball(0.0105, 0.0115, 0.005, 6, 3).translate(-0.009, 0.0135, 0.0235), crab.balls[i], WHITE)

        // Claws: a short arm, a fat hand, and two fingers, the inner one moves.
        const side = (points) => points.map(([x, y, z, r]) => [x * s, y, z, r])
        const hand = (x, y) => c.copy(shell).lerp(pale, smoothstep(y, 0.03, 0.14))
        parts.add(limb(side([[-0.02, 0, -0.01, 0.018], [0.035, -0.008, 0.02, 0.018], [0.06, 0.03, 0.035, 0.02]]), 5), crab.claws[i], dark)
        parts.add(ball(0.043, 0.045, 0.034, 8, 6).rotateZ(-s * 0.15).translate(s * 0.066, 0.064, 0.036), crab.claws[i], hand)
        parts.add(limb(side([[0.076, 0.066, 0.036, 0.031], [0.094, 0.1, 0.036, 0.0255], [0.094, 0.13, 0.036, 0.0175], [0.082, 0.149, 0.036, 0.008]]), 6), crab.claws[i], hand)
        parts.add(limb(side([[0.004, -0.018, 0, 0.025], [-0.01, 0.012, 0, 0.0205], [-0.009, 0.037, 0, 0.0135], [0.002, 0.053, 0, 0.006]]), 6), crab.fingers[i],
            (x, y) => hand(x, y + 0.088))
    }

    for (const leg of crab.legs) {
        const fan = [0.5, 0.02, -0.5][leg.order], s = leg.side
        const reach = (r) => [s * Math.cos(fan) * r, Math.sin(fan) * r]
        const [kx, kz] = reach(0.07), [mx, mz] = reach(0.102), [fx, fz] = reach(0.118)
        parts.add(limb([[-s * 0.02, 0, 0, 0.018], [kx, 0.026, kz, 0.021], [mx, -0.026, mz, 0.017], [fx, -0.084, fz, 0.007]], 4), leg,
            (x, y) => c.copy(shell).lerp(dark, 1 - smoothstep(y, -0.07, 0.01)))
    }

    // The heap it leaves on top: its rim runs flat into the sand.
    const heap = new THREE.LatheGeometry([[0.225, -0.02], [0.195, 0.004], [0.145, 0.03], [0.09, 0.06], [0.035, 0.071], [0, 0.072]]
        .map(([x, y]) => new THREE.Vector2(x, y)), 12)
    parts.add(heap, crab.mound, (x, y) => c.setScalar(lerp(0.9, 1.06, smoothstep(y, 0, 0.06))), 1)
    for (const grain of crab.grains) parts.add(new THREE.OctahedronGeometry(0.018, 0), grain, c.setScalar(1.08).clone(), 1)
}
