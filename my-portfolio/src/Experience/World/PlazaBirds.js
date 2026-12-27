import * as THREE from 'three'
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { attribute, texture, uv, vec3, vec4 } from 'three/tsl'
import Experience from '../Experience.js'
import { FX_NO_OCCLUDE_LAYER } from '../Renderer.js'
import { ignoreAO } from './aoMask.js'
import { dayNightLitTint } from './DayNight.js'
import { createShadowTexture } from './FakeShadow.js'
import { applyDefaultLighting } from './scene/DefaultLighting.js'

/**
 * PlazaBirds -- four round little birds on the dirt in front of the house.
 *
 * They hop, peck and look about; when he comes near they duck and are off, one
 * after another, to the fence, the roof, the finger post or the leaderboard,
 * and glide back down once he has left them alone. At night they sleep side by
 * side on the porch's fence.
 *
 * Built like the crabs (see Crabs.js): one SkinnedMesh for the four, a second
 * draw for their blob shadows, and a pose made only of springs (CHANNELS), so
 * any state may cut into any other without a jump.
 *
 * A flight is one curve, chosen on take-off: a dozen are tried against a height
 * map of everything around the plaza (_survey), against him and against the
 * other birds, and the first that is clear is flown. Where a perch is comes
 * from the models themselves: PERCHES only says which spot, and its height is
 * whatever is really there. If something else has been put on it, it is skipped.
 */

// Where they are when he first walks in. He appears at (1.2, 0), and on an
// upright phone the picture there only spans x -0.5..2.7: two of them have to
// be right of him and one left, and all of them just out of his reach.
const BIRDS = [
    { x: 2.14, z: -2.14, yaw: -0.5, size: 1, coat: '#4fb4ea', belly: '#fff0d0', wing: '#2f92d0', tuft: true },
    { x: 2.56, z: -2.42, yaw: 0.7, size: 0.94, coat: '#fff6e6', belly: '#ffffff', wing: '#f3d3ae', tuft: false },
    { x: -0.28, z: -1.75, yaw: 0.5, size: 0.97, coat: '#ff8f80', belly: '#ffeed2', wing: '#ee6a62', tuft: true },
    { x: 3.42, z: -1.5, yaw: -0.9, size: 0.86, coat: '#7cc9f2', belly: '#fff0d0', wing: '#4aa9de', tuft: false }
]

/** The dirt they keep to. */
const PLAZA = { x0: -1.9, x1: 4.1, z0: -2.6, z1: 3.4 }

/**
 * Places to sit. `y` is about how high it should be: a surprise means there is
 * something on it. `face`: the way they look; `shy`: how near he may come.
 */
const PERCHES = [
    { x: -2.35, z: -1.85, y: 1.86, face: 0.5, shy: 0.9 },          // the finger post
    { x: -0.02, z: -5.38, y: 3.1, face: 0.1, shy: 0 },             // the roof, left ridge
    { x: 0.3, z: -5.7, y: 3.1, face: 0.7, shy: 0 },
    { x: 2.44, z: -5.42, y: 3.05, face: 0.2, shy: 0 },             // right ridge
    { x: 2.1, z: -5.76, y: 3.05, face: -0.6, shy: 0 },
    { x: 0.06, z: -3.28, y: 0.68, face: -0.7, shy: 1.6 },          // the fence, left of the pad
    { x: -0.5, z: -3.82, y: 0.68, face: -0.5, shy: 1.6 },
    { x: 1.65, z: -2.24, y: 0.68, face: 0.7, shy: 1.6 },           // and right of it
    { x: 2.62, z: -3.25, y: 0.68, face: 0.9, shy: 1.6 },
    { x: 4.7, z: -5.37, y: 0.68, face: 0.5, shy: 1.6 },
    { x: 3.02, z: -3.41, y: 1, face: 0.4, shy: 1.7 },              // the mailbox's post
    { x: 4.78, z: 0.79, y: 2.27, face: -0.4, shy: 1 },             // the leaderboard
    { x: 5.785, z: -0.245, y: 2.27, face: -0.5, shy: 1 }
]
// Asleep: two and two on the rail, either side of this post. They come down at
// the outside and shuffle in.
const BED = { x: 1.89, z: -2.49, y: 0.68, alongX: Math.SQRT1_2, alongZ: -Math.SQRT1_2, face: Math.PI / 4, snug: [0.205, 0.432], land: 0.45 }

const FAR = 28                   // m from him: they stop, unseen
const FAR_GAME = 12              // in the middle of a minigame they keep still from here
const SCARE = 2.2                // walking; and running
const SCARE_RUN = 3.3
const TRUST = 2.9                // they land this near him if he keeps still
const WARY = 4.4
const CLEAR = 0.32               // m kept between two of them
const DUSK = 0.55, DAWN = 0.4    // of skyNightFactor
const GRAVITY = 9.8

/** The springs a pose is made of: [stiffness rad/s, damping ratio < 1]. */
const CHANNELS = {
    crouch: [24, 0.55],          // 1 belly down, below 0 on tiptoe
    pitch: [25, 0.78],           // the whole bird tipping over its legs
    nod: [32, 0.75],             // the head: down, turned, tilted
    turn: [30, 0.85],
    tilt: [22, 0.7],
    sink: [9, 0.9],              // the head drawn into the feathers
    fluff: [12, 0.7],
    spread: [20, 0.8],           // the wings: 0 folded, 1 out
    beat: [16, 0.9],             // how hard they flap
    tail: [20, 0.5],
    lid: [40, 0.95],
    legs: [15, 0.85],            // 1 tucked back
    lean: [9, 0.85],             // of the whole bird, in the air
    bank: [7, 0.85],
    yaw: [13, 0.9]
}
const NAMES = Object.keys(CHANNELS)

const HIP = 0.11                 // m, before `size`
const MIDDLE = 0.17              // what it turns about in the air
const STEP = 0.2                 // of the height map
const AREA = { x0: -6, x1: 8, z0: -11, z1: 6 }
const TAU = Math.PI * 2
const { clamp, lerp, smoothstep } = THREE.MathUtils
const rand = (a, b) => a + Math.random() * (b - a)
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a))

const _q = new THREE.Quaternion()
const _flap = new THREE.Quaternion()
const _m = new THREE.Matrix4()
const _p = new THREE.Vector3()
const _o = new THREE.Vector3()
const _s = new THREE.Vector3()
const _z = new THREE.Vector3(0, 0, 1)
const _level = new THREE.Quaternion()
const _box = new THREE.Box3()

export default class PlazaBirds {
    constructor() {
        this.experience = new Experience()
        this.time = this.experience.time
        this.bones = []
        this.perches = []
        this.bed = null
        this.tops = null
        this.staged = false
        this.clock = 0
        this.nextDown = 0            // one at a time, on the way back
        this.still = 0               // for how long he has not moved
        this.chase = null
        this.night = this.goesX = this.goesZ = 0
        this.birds = BIRDS.map((def, i) => this._rig(def, i))
        this._buildMesh()
        this._buildShadows()
        for (const b of this.birds) this._pose(b, 0)
        this._commit()
    }

    // ── Shape ───────────────────────────────────────────────────────────────

    /** One bird's bones, in its own metres: feet on y = 0, +z is its face. */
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
        const frame = bone(root, 0, MIDDLE, 0)
        const body = bone(frame, 0, HIP - MIDDLE, 0)
        const head = bone(body, 0, 0.115, 0.028)
        frame.rotation.order = head.rotation.order = 'YXZ'
        const bird = {
            ...def, home: { x: def.x, z: def.z, yaw: def.yaw },
            index, root, frame, body, head,
            eyes: bone(head, 0, 0.05, 0),
            lids: bone(head),
            tail: bone(body, 0, 0.066, -0.105),
            wings: [], legs: [],
            v: {}, d: {}, goal: {},
            y: 0.204, ground: 0.204, state: 'rest', t: 0, act: null, wait: 1,
            perch: null, inBed: false, asleep: false,
            hops: 0, destX: 0, destZ: 0, hopFrom: { x: 0, y: 0, z: 0 }, hopTo: { x: 0, y: 0, z: 0 }, hopTime: 0.2, hopHigh: 0.06,
            path: { p0: new THREE.Vector3(), v0: new THREE.Vector3(), p1: new THREE.Vector3(), v1: new THREE.Vector3(), hump: 0, side: 0, sideX: 0, sideZ: 0, time: 1 },
            speed: new THREE.Vector3(), phase: rand(0, TAU), rate: 0, shiver: 0,
            breath: rand(0, TAU), blinkIn: rand(1, 4), sat: 0, nerve: 0, tries: 0, check: 0, patience: 5, glance: 0, acts: 0,
            side: 1, pecks: 2, glances: [0.7, 0, -0.7, 0], berth: 0, berthAt: 0, lie: 0, hurry: false
        }
        for (const s of [1, -1]) {
            const wing = bone(body, s * 0.1, 0.082, 0.04)
            wing.side = s
            // Folded it lies back along the flank; out, its length goes
            // sideways and its flat side down.
            wing.folded = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.28, s * 0.2, s * 0.16, 'YXZ'))
            wing.out = new THREE.Quaternion().setFromRotationMatrix(_m.makeBasis(
                new THREE.Vector3(0, -s, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(-s, 0, 0)))
            bird.wings.push(wing)
            const leg = bone(frame, s * 0.042, 0.1 - MIDDLE, 0.006)
            bird.legs.push(leg)
        }
        for (const name of NAMES) bird.v[name] = bird.d[name] = bird.goal[name] = 0
        bird.v.yaw = bird.goal.yaw = def.yaw
        return bird
    }

    _buildMesh() {
        const parts = new Parts()
        for (const bird of this.birds) buildBird(parts, bird)
        const material = new THREE.MeshLambertNodeMaterial()
        material.name = 'PlazaBirds'
        material.colorNode = vec4(attribute('tint', 'vec3').mul(dayNightLitTint), 1)
        applyDefaultLighting(material)

        const mesh = this.mesh = new THREE.SkinnedMesh(parts.build(), material)
        mesh.name = 'PlazaBirds'
        mesh.receiveShadow = true
        // The parts are modelled around their own bone: nothing to undo.
        mesh.bind(new THREE.Skeleton(this.bones, this.bones.map(() => new THREE.Matrix4())), new THREE.Matrix4())
        mesh.boundingSphere = new THREE.Sphere()      // kept by _commit: it follows them up
        this.experience.scene.add(mesh)
    }

    _buildShadows() {
        const plane = new THREE.PlaneGeometry(0.42, 0.42).rotateX(-Math.PI / 2)
        this.fade = new THREE.InstancedBufferAttribute(new Float32Array(this.birds.length).fill(1), 1)
        plane.setAttribute('fade', this.fade)
        const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false })
        material.name = 'PlazaBirdShadows'
        this.shadowMap = createShadowTexture()
        material.colorNode = vec3(0)
        material.opacityNode = texture(this.shadowMap, uv()).a.mul(attribute('fade', 'float')).mul(1.5)
        ignoreAO(material)
        const mesh = this.blobs = new THREE.InstancedMesh(plane, material, this.birds.length)
        mesh.name = 'PlazaBirdShadows'
        mesh.renderOrder = -1
        mesh.layers.set(FX_NO_OCCLUDE_LAYER)          // see hideFromOutline in FakeShadow
        mesh.boundingSphere = this.mesh.boundingSphere
        this.experience.scene.add(mesh)
    }

    // ── The lie of the land ─────────────────────────────────────────────────

    /**
     * Once the house is in: how high everything stands, on a 20 cm grid, and
     * how high exactly each perch is.
     */
    _survey() {
        const world = this.experience.world
        const { house, outsideHouseThings, scoreboard, fence } = world.patioScene?.pieces ?? {}
        if (!house?.root || !outsideHouseThings?.root || !fence?.meshes?.length || !world.signPost?.wood) return
        const nx = Math.round((AREA.x1 - AREA.x0) / STEP), nz = Math.round((AREA.z1 - AREA.z0) / STEP)
        const raw = new Float32Array(nx * nz).fill(-1)
        const spots = [...PERCHES]
        for (const u of [...BED.snug, BED.land, ...BED.snug.map((s) => -s), -BED.land]) {
            spots.push({ x: BED.x + BED.alongX * u, z: BED.z + BED.alongZ * u, y: BED.y, bed: u })
        }
        const found = spots.map(() => -1)

        const raise = (x, y, z) => {
            const i = Math.floor((x - AREA.x0) / STEP), j = Math.floor((z - AREA.z0) / STEP)
            if (i >= 0 && j >= 0 && i < nx && j < nz && raw[j * nx + i] < y) raw[j * nx + i] = y
        }
        const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3()
        const add = (mesh, matrix, every = 1) => {
            const p = mesh.geometry.attributes.position, index = mesh.geometry.index
            const count = index ? index.count : p.count
            for (let t = 0; t < count; t += 3 * every) {
                const at = (v, k) => v.fromBufferAttribute(p, index ? index.getX(t + k) : t + k).applyMatrix4(matrix)
                at(A, 0)
                if (A.x < AREA.x0 - 2 || A.x > AREA.x1 + 2 || A.z < AREA.z0 - 2 || A.z > AREA.z1 + 2) continue
                at(B, 1); at(C, 2)
                const n = Math.min(60, Math.ceil(Math.max(A.distanceTo(B), B.distanceTo(C), C.distanceTo(A)) / 0.15))
                for (let i = 0; i <= n; i++) {
                    for (let j = 0; j <= n - i; j++) {
                        const u = i / n, v = j / n, w = 1 - u - v
                        raise(A.x * w + B.x * u + C.x * v, A.y * w + B.y * u + C.y * v, A.z * w + B.z * u + C.z * v)
                    }
                }
                spots.forEach((s, k) => {
                    const y = heightIn(A, B, C, s.x, s.z)
                    if (y > found[k]) found[k] = y
                })
            }
        }
        const roots = [house.root, outsideHouseThings.root, scoreboard?.root, world.signPost.wood]
        // Whatever else has been put on the house, by the name of its mesh.
        this.experience.scene.traverse((o) => { if (o.isMesh && /^House(Chimney|Plant)(?!.*Smoke)/.test(o.name)) roots.push(o) })
        for (const root of roots) {
            root?.updateWorldMatrix(true, true)
            root?.traverse((o) => { if (o.isMesh && !o.isInstancedMesh && o.geometry.attributes.position) add(o, o.matrixWorld) })
        }
        // The giant pad is 16,000 tiny triangles: a few of them say enough.
        const pad = world.controllerProp?.node
        pad?.updateWorldMatrix(true, true)
        pad?.traverse((o) => { if (o.isMesh) add(o, o.matrixWorld, 8) })
        const one = new THREE.Matrix4()
        for (const mesh of fence.meshes) {
            mesh.updateWorldMatrix(true, false)
            for (let i = 0; i < mesh.count; i++) {
                mesh.getMatrixAt(i, one)
                one.premultiply(mesh.matrixWorld)
                const e = one.elements
                if (e[12] > AREA.x0 && e[12] < AREA.x1 && e[14] > AREA.z0 && e[14] < AREA.z1) add(mesh, one)
            }
        }
        for (const crown of world.pictorialTrees?._crowns ?? []) {
            for (let x = -crown.r; x <= crown.r; x += STEP) {
                for (let z = -crown.r; z <= crown.r; z += STEP) {
                    if (x * x + z * z <= crown.r * crown.r) raise(crown.x + x, crown.y1, crown.z + z)
                }
            }
        }

        // Each cell with its neighbours: a bird is wider than its middle.
        const tops = new Float32Array(nx * nz)
        for (let j = 0; j < nz; j++) {
            for (let i = 0; i < nx; i++) {
                let y = -1
                for (let b = Math.max(0, j - 1); b <= Math.min(nz - 1, j + 1); b++) {
                    for (let a = Math.max(0, i - 1); a <= Math.min(nx - 1, i + 1); a++) y = Math.max(y, raw[b * nx + a])
                }
                tops[j * nx + i] = y
            }
        }
        this.tops = { data: tops, nx, nz }
        const good = spots.map((s, i) => ({ ...s, top: found[i], ok: Math.abs(found[i] - s.y) < 0.1, taken: null }))
        this.perches = good.filter((s) => s.ok && s.bed === undefined)
        for (const s of this.perches) s.y = s.top
        const rail = good.filter((s) => s.bed !== undefined)
        // All of the rail or none of it: then they sleep where they perch.
        this.bed = rail.every((s) => s.ok) ? { y: rail[0].top, taken: [null, null, null, null] } : null
        this.surveyed = good
    }

    /** The highest thing at (x, z), or -1. */
    _top(x, z) {
        const i = Math.floor((x - AREA.x0) / STEP), j = Math.floor((z - AREA.z0) / STEP)
        const { data, nx, nz } = this.tops
        return i < 0 || j < 0 || i >= nx || j >= nz ? -1 : data[j * nx + i]
    }

    // ── Frame ───────────────────────────────────────────────────────────────

    update() {
        const world = this.experience.world
        if (!world?.character?.position) return
        if (!this.tops) this._survey()
        // Until the last ring of the intro opens nobody sees them: they wait in
        // the opening picture, so that it is the first thing there is.
        const { ready, intro, bootScreen } = this.experience
        if (!ready || (intro && !bootScreen?.classList.contains('is-open'))) {
            this.staged = false
            return
        }
        this.step(this.time.delta * 0.001)
    }

    step(dt) {
        if (!(dt > 0)) return
        const world = this.experience.world
        const he = world.character
        const inside = !!world.houseInterior?.isInside
        const playing = (world.frisbeeMinigame?.state ?? 'idle') !== 'idle' || (world.beachMinigame?.state ?? 'idle') !== 'idle'
        const gone = Math.hypot(he.position.x - 1.2, he.position.z + 1.5)
        this.mesh.visible = this.blobs.visible = !inside
        if (inside || gone > FAR) {
            this.staged = false       // and next time, as if they had been there all along
            return
        }
        if (playing && gone > FAR_GAME && !this.birds.some((b) => b.state === 'fly' || b.state === 'hop')) return
        if (!this.staged) this._stage()

        this.clock += dt
        this.still = he.groundSpeed < 0.2 ? this.still + dt : 0
        // Where he will be in a moment, for whoever is about to fly by.
        const k = he.groundSpeed > 0.2 && this.wasX !== undefined ? 1 / dt : 0
        this.goesX = clamp((he.position.x - this.wasX) * k || 0, -5, 5)
        this.goesZ = clamp((he.position.z - this.wasZ) * k || 0, -5, 5)
        this.wasX = he.position.x
        this.wasZ = he.position.z
        this.night = world.environment?.skyNightFactor?.value ?? 0
        const scare = he.groundSpeed > 2.2 ? SCARE_RUN : SCARE
        for (const b of this.birds) {
            const dx = he.position.x - b.x, dz = he.position.z - b.z
            b.far = Math.hypot(dx, dz)
            b.him = Math.atan2(dx, dz)
            b.scared = b.far < (b.perch ? b.perch.shy : scare)
            b.t += dt
            this[b.state](b, dt, he.position)
            this._pose(b, dt)
        }
        this._commit()
    }

    /** Put them where they would be by now, all at once: for when nobody sees. */
    _stage() {
        this.staged = true
        const world = this.experience.world
        const he = world.character.position
        const night = this.night = world.environment?.skyNightFactor?.value ?? 0
        this.chase = null
        for (const s of this.perches) s.taken = null
        if (this.bed) this.bed.taken.fill(null)
        for (const b of this.birds) {
            b.perch = null
            b.inBed = b.asleep = false
            for (const name of NAMES) b.v[name] = b.d[name] = b.goal[name] = 0
            b.shiver = b.phase = b.rate = 0
            b.speed.set(0, 0, 0)
            Object.assign(b.home, { x: BIRDS[b.index].x, z: BIRDS[b.index].z })
            let yaw = b.home.yaw
            if (night > DUSK && this.bed) {
                this._claimBed(b)
                const at = this._bedSpot(b, true)
                b.x = at.x; b.y = at.y; b.z = at.z
                yaw = BED.face
                this._enter(b, 'sleep')
                b.asleep = true
                b.v.lid = b.v.sink = b.v.fluff = b.v.crouch = 1
            } else {
                b.x = b.home.x
                b.z = b.home.z
                const near = Math.hypot(he.x - b.x, he.z - b.z) < SCARE + 0.05
                const perch = near && this.perches.filter((s) => !s.taken && Math.hypot(he.x - s.x, he.z - s.z) > s.shy + 0.3)
                    .sort((p, q) => (p.y > 2.5) - (q.y > 2.5))[0]
                if (perch) {
                    this._take(b, perch)
                    b.x = perch.x; b.y = perch.y; b.z = perch.z
                    yaw = perch.face
                } else b.y = this._ground(b.x, b.z)
                this._enter(b, 'rest')
                b.act = perch ? 'look' : 'peck'
                b.acts = 0
                b.pecks = 3
                b.wait = 1.6
                b.t = b.index * 0.21             // not all heads down at once
            }
            b.v.yaw = b.goal.yaw = yaw
            this._pose(b, 0)
        }
        this._commit()
    }

    _enter(b, state) {
        b.state = state
        b.t = 0
    }

    _take(b, perch) {
        if (b.perch) b.perch.taken = null
        b.perch = perch
        if (perch) perch.taken = b
    }

    // ── States ──────────────────────────────────────────────────────────────
    // Each moves the goals of the springs and says what comes next.

    _calm(b) {
        const g = b.goal
        g.crouch = g.pitch = g.nod = g.turn = g.tilt = g.sink = g.fluff = g.spread = g.beat = g.tail = g.lid = g.legs = g.lean = g.bank = 0
        b.shiver = 0
    }

    /** On its feet, on the ground or up on something, doing one small thing. */
    rest(b, dt, he) {
        const g = b.goal, t = b.t
        this._calm(b)
        if (b.scared) return this._startle(b)
        this[`_${b.act}`]?.(b, g, t)
        if (t < b.wait) return

        const up = !!b.perch
        b.sat += up ? b.wait : 0
        if (this.night > DUSK && !b.inBed && this._toBed(b, he)) return
        if (up) {
            if (b.sat > b.patience && this.night < DAWN && this.clock > this.nextDown && this._comeDown(b, he)) return
            if (Math.abs(wrap(b.perch.face + b.glance - b.v.yaw)) > 0.5) return this._hop(b, b.x, b.z, b.perch.face + b.glance)
            if (Math.random() < 0.05 && this.night < DAWN && this._flee(b, he)) return
            b.glance = rand(-0.5, 0.5)
            return this._do(b, pick(['look', 'look', 'look', 'gaze', 'preen', 'shake', 'pause']))
        }
        if (this.chase && this._chasing(b, he)) return
        // The first thing he sees is birds pecking: they keep at it a while.
        if (b.acts > 2 && !this.chase && Math.random() < 0.09 && this._startChase(b, he)) return
        if (b.act !== 'hopped' && Math.random() < (b.acts > 2 ? 0.55 : 0.3) && this._wander(b, he)) return
        this._do(b, b.acts < 3 ? pick(['peck', 'peck', 'look']) : pick(['peck', 'peck', 'peck', 'peck', 'look', 'look', 'gaze', 'shake', 'preen', 'pause']))
    }

    _do(b, act) {
        this._enter(b, 'rest')
        b.act = act
        b.acts++
        b.pecks = 2 + (Math.random() < 0.5 ? 1 : 0)
        b.side = Math.random() < 0.5 ? 1 : -1
        b.wait = act === 'peck' ? 0.2 + b.pecks * 0.32 + rand(0.35, 0.8)
            : act === 'look' ? rand(1.5, 2.6) : act === 'gaze' ? rand(1.2, 2)
                : act === 'shake' ? 1.15 : act === 'preen' ? 1.9 : act === 'stretch' ? 1.5 : rand(0.4, 1)
        b.glances = [rand(0.5, 0.95) * b.side, rand(-0.25, 0.25), -rand(0.5, 0.95) * b.side, 0]
    }

    /** Head up, then down two or three times, and a look at what it got. */
    _peck(b, g, t) {
        const k = (t - 0.16) / 0.32
        if (t < 0.16) {
            g.crouch = -0.35
            g.nod = -0.25
        } else if (k < b.pecks) {
            const down = k % 1 < 0.5
            g.pitch = down ? 0.95 : 0.55
            g.nod = down ? 0.42 : 0.1
            g.crouch = 0.25
            g.tail = down ? 0.5 : 0.1
        } else {
            g.tilt = k < b.pecks + 1.4 ? 0.3 * b.side : 0
            g.turn = 0.3 * b.side
        }
    }

    /** Birds do not turn their heads, they set them. */
    _look(b, g, t) {
        const i = Math.min(3, Math.floor(t / 0.42))
        g.turn = b.glances[i]
        g.tilt = i % 2 ? 0.28 * b.side : 0
        g.crouch = -0.2
        g.tail = i % 2 ? 0.35 : 0
    }

    /** What is he up to? */
    _gaze(b, g, t) {
        const a = clamp(wrap(b.him - b.v.yaw), -1.3, 1.3)
        g.turn = t > 0.15 ? a : 0
        g.tilt = t > 0.6 ? 0.42 * b.side : 0
        g.nod = b.perch ? 0.2 : -0.18
    }

    _shake(b, g, t) {
        const on = t > 0.22 && t < 0.8
        g.fluff = t < 0.95 ? 1 : 0
        g.crouch = t < 0.22 ? 0.5 : -0.15
        g.spread = on ? 0.28 : 0
        g.nod = on ? 0.15 : 0
        b.shiver = on ? 1 : 0
    }

    /** Its beak in the feathers of a wing. */
    _preen(b, g, t) {
        const on = t > 0.12 && t < 1.55
        g.turn = on ? 1.75 * b.side : 0
        g.nod = on ? 0.45 + 0.16 * Math.sin(t * 21) : 0
        g.tilt = on ? -0.25 * b.side : 0
        g.fluff = on ? 0.45 : 0
        g.crouch = on ? 0.2 : 0
    }

    /** In the morning: up on its toes, wings out behind. */
    _stretch(b, g, t) {
        const on = t > 0.15 && t < 0.95
        g.crouch = t < 0.15 ? 0.6 : on ? -0.7 : 0
        g.spread = on ? 0.8 : 0
        g.nod = on ? -0.3 : 0
        g.tail = on ? 0.9 : 0
    }

    /** Ducks, stock still, and is off. */
    _startle(b, nerve = rand(0, 0.26)) {
        this._enter(b, 'alarm')
        b.nerve = nerve
        b.tries = 0
        if (this.chase && (this.chase.lead === b || this.chase.tail === b)) this.chase = null
    }

    alarm(b, dt, he) {
        const g = b.goal
        this._calm(b)
        g.turn = clamp(wrap(b.him - b.v.yaw), -1.1, 1.1)
        g.crouch = b.t < b.nerve ? -0.5 : 1
        g.spread = b.t < b.nerve ? 0 : 0.35
        if (b.t < b.nerve + 0.13) return
        if (!this._flee(b, he)) {
            // Nowhere to go just now: keep still and try again.
            b.nerve = b.t + 0.12
            if (++b.tries > 6) return this._do(b, 'gaze')
        }
    }

    /** One hop after another towards `dest`: gather, fly, land. */
    hop(b, dt, he) {
        const g = b.goal
        this._calm(b)
        const gather = 0.075, t = (b.t - gather) / b.hopTime
        if (t < 0) {
            g.crouch = 0.75
            if (b.scared) this._startle(b)
            return
        }
        if (t < 1) {
            const s = t
            b.x = lerp(b.hopFrom.x, b.hopTo.x, s)
            b.z = lerp(b.hopFrom.z, b.hopTo.z, s)
            b.y = lerp(b.hopFrom.y, b.hopTo.y, s) + 4 * b.hopHigh * s * (1 - s)
            g.crouch = -0.4
            g.legs = 0.35
            g.spread = 0.12
            g.pitch = s < 0.5 ? -0.12 : 0.12
            g.tail = 0.4
            return
        }
        b.x = b.hopTo.x; b.y = b.hopTo.y; b.z = b.hopTo.z
        b.d.crouch += 9                              // lands on bent legs
        if (b.scared) return this._startle(b)
        if (--b.hops > 0 && this._nextHop(b, he)) return
        if (b.inBed) return this._enter(b, 'sleep')
        this._do(b, b.perch ? 'look' : Math.random() < 0.6 ? 'peck' : 'pause')
    }

    fly(b, dt, he) {
        const g = b.goal, P = b.path
        this._calm(b)
        const u = Math.min(1, b.t / P.time)
        along(P, u, _p)
        slope(P, u, b.speed)
        b.x = _p.x; b.y = _p.y; b.z = _p.z
        const flat = Math.hypot(b.speed.x, b.speed.z)
        const left = P.time - b.t
        if (flat > 0.35) {
            const turn = wrap(Math.atan2(b.speed.x, b.speed.z) - b.goal.yaw)
            b.goal.yaw += turn
            g.bank = clamp(-b.d.yaw * 0.16, -0.6, 0.6)
        }
        g.legs = left < 0.4 ? 0 : 1
        g.spread = 1
        const landing = left < 0.45
        // Up it works hard; on the way down it glides, with a few beats.
        const climbing = b.speed.y > 0.25
        g.beat = climbing || landing ? 1 : Math.sin(b.t * 5.2 + b.index) > 0.55 ? 0.7 : 0.1
        b.rate = climbing || landing ? 10.5 : 8
        g.lean = landing ? -0.75 : clamp(-b.speed.y * 0.16, -0.55, 0.3)
        g.tail = landing ? 0.9 : 0.15
        g.nod = -g.lean * 0.7
        g.crouch = -0.3
        if (u >= 1) {
            b.x = P.p1.x; b.y = P.p1.y; b.z = P.p1.z
            b.speed.set(0, 0, 0)
            b.d.crouch += 13
            b.sat = 0
            b.patience = rand(4.5, 9)
            b.glance = rand(-0.4, 0.4)
            if (b.inBed) {
                this._enter(b, 'sleep')
                return
            }
            return this._do(b, b.perch ? 'gaze' : 'look')
        }
        // He has got there first: somewhere else, from here.
        b.check -= dt
        if (b.check < 0 && left > 0.5) {
            b.check = 0.2
            const gap = Math.hypot(he.x - P.p1.x, he.z - P.p1.z)
            if (gap < (b.perch ? b.perch.shy : b.inBed ? 0 : SCARE)) this._flee(b, he)
        }
    }

    /** On the rail with the others: shuffle up, tuck in, breathe. */
    sleep(b, dt, he) {
        const g = b.goal
        this._calm(b)
        if (this.night < DAWN) {
            // One after another, whoever has slept least first.
            if (!b.asleep || b.t > b.lie) {
                b.asleep = b.inBed = false
                this.bed.taken[this.bed.taken.indexOf(b)] = null
                // From here on it is simply sitting on the fence.
                this._take(b, { x: b.x, y: b.y, z: b.z, face: BED.face, shy: 1.6, taken: null })
                b.sat = 0
                b.patience = rand(1.5, 3) + b.index * 1.3
                return this._do(b, 'stretch')
            }
        } else {
            b.lie = b.t + 0.6 + b.index * 1.4
        }

        const at = this._bedSpot(b, true)
        const off = Math.hypot(at.x - b.x, at.z - b.z)
        if (off > 0.015 && b.t > 0.7) return this._hop(b, at.x, at.z, BED.face)
        if (Math.abs(wrap(BED.face - b.v.yaw)) > 0.35 && b.t > 0.35) return this._hop(b, b.x, b.z, BED.face)
        if (off > 0.015) return

        const drowsy = smoothstep(b.t, 0.8, 2.4)
        // He is right there: one eye on him, without getting up.
        const peek = b.far < 1.45 && b.t > 3 && Math.sin(this.clock * 0.7 + b.index * 1.9) > 0.1
        b.asleep = drowsy > 0.9 || b.asleep
        g.fluff = drowsy
        g.crouch = drowsy
        g.sink = peek ? 0.5 : drowsy
        g.nod = peek ? 0 : 0.32 * drowsy
        g.lid = peek ? 0.25 : drowsy > 0.6 ? 1 : drowsy * 0.7
        g.turn = peek ? clamp(wrap(b.him - b.v.yaw), -0.9, 0.9) : 0
        // Leaning on the one next to it.
        g.tilt = peek ? 0 : (b.berth % 2 ? 0.16 : -0.05) * Math.sign(b.berthAt) * drowsy
    }

    // ── Where to ────────────────────────────────────────────────────────────

    _ground(x, z) {
        return this.experience.world.groundHeightAt?.(x, z) ?? 0.204
    }

    /** May a bird stand here, coming from there? */
    _free(b, x, z, gap = SCARE + 0.25) {
        const { x0, x1, z0, z1 } = PLAZA
        if (x < x0 || x > x1 || z < z0 || z > z1) return false
        if (this.tops && this._top(x, z) > this._ground(x, z) + 0.04) return false
        if (!this.experience.world.isDirtAt?.(x, z)) return false
        const he = this.experience.world.character.position
        if (Math.hypot(he.x - x, he.z - z) < gap) return false
        for (const o of this.birds) {
            if (o === b || (o.state !== 'fly' && o.perch) || o.inBed) continue
            const end = o.state === 'fly' ? o.path.p1 : o.state === 'hop' ? o.hopTo : o
            if (Math.hypot(end.x - x, end.z - z) < CLEAR) return false
            if (o.state !== 'fly' && segmentGap(b.x, b.z, x, z, o.x, o.z, end.x, end.z) < CLEAR * 0.85) return false
        }
        return true
    }

    /** A few hops to somewhere near where it lives. */
    _wander(b, he) {
        for (let i = 0; i < 8; i++) {
            const a = rand(0, TAU), r = rand(0.15, 0.75)
            let x = b.x + Math.sin(a) * r, z = b.z + Math.cos(a) * r
            if (Math.hypot(x - b.home.x, z - b.home.z) > 0.8) continue
            if (!this._free(b, x, z)) continue
            b.destX = x
            b.destZ = z
            b.hops = 6
            b.hurry = false
            if (this._nextHop(b, he)) return true
        }
        return false
    }

    _nextHop(b) {
        const dx = b.destX - b.x, dz = b.destZ - b.z, d = Math.hypot(dx, dz)
        if (d < 0.05) return false
        const go = Math.min(d, b.hurry ? rand(0.22, 0.28) : rand(0.13, 0.2))
        const x = b.x + dx / d * go, z = b.z + dz / d * go
        if (!this._free(b, x, z)) return false
        const hops = b.hops
        this._hop(b, x, z, Math.atan2(dx, dz))
        b.hops = hops
        return true
    }

    /** One hop, onto the same height; also how it turns round on the spot. */
    _hop(b, x, z, yaw) {
        this._enter(b, 'hop')
        b.hops = 1
        b.hopFrom.x = b.x; b.hopFrom.y = b.y; b.hopFrom.z = b.z
        b.hopTo.x = x; b.hopTo.z = z
        b.hopTo.y = b.perch || b.inBed ? b.y : this._ground(x, z)
        const far = Math.hypot(x - b.x, z - b.z)
        b.hopHigh = 0.03 + far * 0.2
        b.hopTime = 2 * Math.sqrt(2 * b.hopHigh / GRAVITY) * 0.95
        b.goal.yaw = b.v.yaw + wrap(yaw - b.v.yaw)
    }

    /** One takes it into its head to run after another. */
    _startChase(b, he) {
        for (const o of this.birds) {
            if (o === b || o.perch || o.inBed || o.state !== 'rest') continue
            if (Math.hypot(o.x - b.x, o.z - b.z) > 1.6) continue
            this.chase = { lead: o, tail: b, until: this.clock + rand(3, 5) }
            o.wait = Math.min(o.wait, o.t + 0.25)         // it notices
            return this._chasing(b, he)
        }
        return false
    }

    _chasing(b, he) {
        const { lead, tail, until } = this.chase
        if (b !== lead && b !== tail) return false
        if (this.clock > until || lead.perch || tail.perch || lead.inBed || tail.inBed) {
            this.chase = null
            return false
        }
        b.hurry = true
        b.hops = 1
        if (b === lead) {
            // On, and round.
            const a = Math.atan2(b.x - tail.x, b.z - tail.z)
            for (let i = 0; i < 8; i++) {
                const turn = a + 0.5 + (i % 2 ? -1 : 1) * i * 0.3
                b.destX = b.x + Math.sin(turn) * 0.27
                b.destZ = b.z + Math.cos(turn) * 0.27
                if (this._nextHop(b, he)) return true
            }
            return false
        }
        b.destX = lead.x
        b.destZ = lead.z
        if (Math.hypot(lead.x - b.x, lead.z - b.z) > 0.6 && this._nextHop(b, he)) return true
        b.act = 'pause'
        b.t = 0
        b.wait = 0.1
        return true
    }

    /** Off to a perch away from him. */
    _flee(b, he) {
        const flying = b.state === 'fly'
        if (this.night > DUSK && !b.inBed && this._toBed(b, he)) return true
        const options = this.perches.filter((s) => !s.taken && Math.hypot(he.x - s.x, he.z - s.z) > s.shy + 0.7)
        for (const s of options) {
            // Rather ahead of it than back over his head.
            const ax = b.x - he.x, az = b.z - he.z, bx = s.x - b.x, bz = s.z - b.z
            const l = Math.hypot(ax, az) * Math.hypot(bx, bz) || 1
            // The roof is above the picture from most places: the last resort.
            s.score = rand(0, 1) + 0.8 * (ax * bx + az * bz) / l - (s.y > 2.5 ? 0.9 : 0)
        }
        options.sort((p, q) => q.score - p.score)
        for (const s of options) {
            if (!this._chart(b, s.x, s.y, s.z, he)) continue
            this._take(b, s)
            this._takeOff(b, flying)
            return true
        }
        // The house has not come yet, or every way is shut: along the ground.
        const at = this._landing(b, he, WARY)
        if (!at) return false
        this._take(b, null)
        this._takeOff(b, flying)
        return true
    }

    _comeDown(b, he) {
        const at = this._landing(b, he, this.still > 4 ? TRUST : this.still > 1 ? WARY : WARY + 2)
        if (!at) {
            b.sat = b.patience - rand(1, 2)
            return false
        }
        this._take(b, null)
        this._takeOff(b, false)
        this.nextDown = this.clock + rand(1.1, 2.6)
        return true
    }

    /** A clear spot on the dirt with a clear way to it, charted. */
    _landing(b, he, gap) {
        let first = null
        for (let i = 0; i < 14; i++) {
            const old = i < 3 ? BIRDS[(b.index + i) % BIRDS.length] : null
            const x = old ? old.x + rand(-0.15, 0.15) : rand(PLAZA.x0, PLAZA.x1)
            const z = old ? old.z + rand(-0.15, 0.15) : rand(PLAZA.z0, PLAZA.z1)
            if (!this._free(b, x, z, gap)) continue
            if (!this._chart(b, x, this._ground(x, z), z, he)) continue
            first = { x, z }
            break
        }
        if (first) {
            b.home.x = first.x
            b.home.z = first.z
        }
        return first
    }

    _claimBed(b) {
        const { taken } = this.bed
        // The two in the middle first.
        const berth = [0, 2, 1, 3].find((i) => !taken[i])
        taken[berth] = b
        b.inBed = true
        b.berth = berth % 2                             // 0 by the post, 1 outside
        b.berthAt = (berth < 2 ? 1 : -1) * BED.snug[b.berth]
    }

    _bedSpot(b, snug) {
        const u = snug ? b.berthAt : Math.sign(b.berthAt) * BED.land
        _o.set(BED.x + BED.alongX * u, this.bed.y, BED.z + BED.alongZ * u)
        return _o
    }

    _toBed(b, he) {
        if (!this.bed || this.clock < this.nextDown || Math.hypot(he.x - BED.x, he.z - BED.z) < 1.9) return false
        this._claimBed(b)
        const at = this._bedSpot(b, false)
        // The inside one settles before its neighbour comes down beside it.
        const inner = b.berth === 1 && this.bed.taken[b.berthAt > 0 ? 0 : 2]
        if ((inner && inner.state !== 'sleep') || !this._chart(b, at.x, at.y, at.z, he)) {
            this.bed.taken[this.bed.taken.indexOf(b)] = null
            b.inBed = false
            return false
        }
        this._take(b, null)
        this._takeOff(b, false)
        b.asleep = false
        this.nextDown = this.clock + rand(1.3, 2.8)
        return true
    }

    _takeOff(b, flying) {
        this._enter(b, 'fly')
        b.check = 0.3
        if (flying) return
        b.d.crouch -= 16
        this.experience.world.footDust?.spawn(b.x, b.y, b.z, b.v.yaw, 0.15, b.y < 0.3)
        // Whoever is next to it goes too, a moment later.
        if (!b.scared) return
        for (const o of this.birds) {
            if (o === b || o.perch || o.inBed || (o.state !== 'rest' && o.state !== 'hop')) continue
            if (o.far < 3.6 && Math.hypot(o.x - b.x, o.z - b.z) < 1.4 && o.y < o.ground + 0.02) this._startle(o, rand(0.12, 0.5))
        }
    }

    /**
     * Find a way through the air to (x, y, z) and leave it in b.path. The curve
     * is a cubic with an arch on top, and swings to a side if it has to; both
     * are zero at the ends, speed included, so it can start from any speed.
     */
    _chart(b, x, y, z, he) {
        const P = _try
        P.p0.set(b.x, b.y, b.z)
        P.p1.set(x, y, z)
        const dx = x - b.x, dz = z - b.z, d = Math.hypot(dx, dz) || 1
        const flying = b.state === 'fly'
        if (flying) P.v0.copy(b.speed)
        else {
            // Up, and more away from him than towards where it is going.
            const ax = b.x - he.x, az = b.z - he.z, a = Math.hypot(ax, az) || 1
            const shy = clamp(1.6 - a / 3, 0, 1)
            P.v0.set(dx / d * 0.9 + ax / a * shy, y > b.y + 1 ? 2.7 : 2, dz / d * 0.9 + az / a * shy)
        }
        P.v1.set(dx / d * 0.45, -0.55, dz / d * 0.45)
        P.sideX = dz / d
        P.sideZ = -dx / d
        const base = Math.min(0.7, 0.12 + d * 0.06)
        const first = Math.random() < 0.5 ? 1 : -1
        for (let i = 0; i < 15; i++) {
            P.hump = base + Math.floor(i / 3) * 0.45
            P.side = [0, first, -first][i % 3] * (0.35 + 0.12 * i)
            P.time = (Math.hypot(d, y - b.y) + P.hump) / (y < b.y - 0.8 ? 2.5 : 2.9) + 0.35
            if (this._clearWay(b, P, he)) {
                const Q = b.path
                for (const key of ['p0', 'v0', 'p1', 'v1']) Q[key].copy(P[key])
                for (const key of ['hump', 'side', 'sideX', 'sideZ', 'time']) Q[key] = P[key]
                return true
            }
        }
        return false
    }

    _clearWay(b, P, he) {
        const N = 26
        for (let i = 1; i < N; i++) {
            const u = i / N
            along(P, u, _p)
            const fromStart = Math.hypot(_p.x - P.p0.x, _p.z - P.p0.z), toEnd = Math.hypot(_p.x - P.p1.x, _p.z - P.p1.z)
            // Close to either end what is under it is what it stands on: steep
            // enough there to clear the pickets of the fence.
            if (fromStart < 0.42 && b.state !== 'fly') { if (_p.y < P.p0.y + fromStart * 0.4) return false }
            else if (toEnd < 0.42) { if (_p.y < P.p1.y + toEnd * 0.4) return false }
            else if (_p.y < Math.max(this._ground(_p.x, _p.z) + 0.25, this.tops ? this._top(_p.x, _p.z) + 0.16 : 0)) return false
            const when = u * P.time
            // Not through him: neither where he is nor where he is heading.
            if (_p.y < he.y + 1.6 && u > 0.08) {
                const soon = Math.min(when, 1)
                if (Math.hypot(_p.x - he.x, _p.z - he.z) < 0.9 ||
                    Math.hypot(_p.x - he.x - this.goesX * soon, _p.z - he.z - this.goesZ * soon) < 0.9) return false
            }
            for (const o of this.birds) {
                if (o === b) continue
                let apart
                if (o.state === 'fly') {
                    along(o.path, Math.min(1, (o.t + when) / o.path.time), _s)
                    apart = _s.distanceTo(_p)
                } else apart = Math.hypot(o.x - _p.x, o.y - _p.y, o.z - _p.z)
                if (apart < (toEnd < 0.3 ? 0.21 : fromStart < 0.3 ? 0.24 : 0.42)) return false
            }
        }
        return true
    }

    // ── Pose ────────────────────────────────────────────────────────────────

    _pose(b, dt) {
        const { v, d, goal: g } = b
        // Blinks on its own clock.
        b.blinkIn -= dt
        if (b.blinkIn < 0) b.blinkIn = rand(1.2, 4.2)
        if (!b.asleep && b.blinkIn < 0.09) g.lid = 1
        if (dt > 0) for (const name of NAMES) spring(v, d, name, g[name], dt)
        const flying = b.state === 'fly'
        b.breath = (b.breath + (b.asleep ? 1.55 : 4.2) * dt) % TAU
        if (flying || v.beat > 0.05) b.phase = (b.phase + b.rate * TAU * dt) % TAU
        const breath = Math.sin(b.breath) * (b.asleep ? 0.03 : 0.008)
        const shake = b.shiver ? Math.sin(b.t * 47) * Math.max(0, v.fluff) : 0

        // Landing and springing off squash the whole of it a little.
        const squash = clamp(v.crouch, -0.6, 1.3)
        b.root.position.set(b.x, b.y, b.z)
        b.root.rotation.y = v.yaw + shake * 0.12
        b.root.scale.set(b.size * (1 + 0.035 * squash), b.size * (1 - 0.05 * squash), b.size * (1 + 0.035 * squash))
        b.frame.rotation.set(v.lean, 0, v.bank + shake * 0.08)
        // The wings lift it: down on the beat up, up on the beat down.
        const beat = Math.max(0, v.beat) * clamp(v.spread, 0, 1)
        const stroke = Math.sin(b.phase)
        b.frame.position.y = MIDDLE - (flying ? beat * 0.016 * Math.cos(b.phase) : 0)

        const fluff = v.fluff, body = b.body
        body.position.y = body.home.y - v.crouch * 0.045
        body.rotation.x = v.pitch
        body.scale.set(1 + 0.1 * fluff + breath, 1 + 0.045 * fluff + breath * 0.6, 1 + 0.06 * fluff + breath * 0.5)
        const head = b.head
        head.position.set(0, head.home.y - 0.036 * v.sink + breath * 0.25, head.home.z + 0.012 * v.sink)
        head.rotation.set(v.nod - v.pitch * 0.12, v.turn, v.tilt + shake * 0.35)
        // Shut, an eye is a little arc.
        const lid = clamp(v.lid, 0, 1)
        b.eyes.scale.setScalar(lid > 0.85 ? 0.0001 : 1)
        b.eyes.scale.y *= 1 - lid
        b.lids.scale.setScalar(lid > 0.85 ? 1 : 0.0001)
        b.tail.rotation.set(0.25 * v.tail + 0.12 * fluff - v.sink * 0.35, shake * 0.5, 0)

        const out = clamp(v.spread, 0, 1.08)
        for (const wing of b.wings) {
            const s = wing.side
            wing.quaternion.slerpQuaternions(wing.folded, wing.out, out)
            // Gliding they sit a little above level; the beat goes round that.
            const up = out * (0.2 + (flying ? 0 : 0.5)) + beat * (0.85 * stroke + 0.12)
            wing.quaternion.premultiply(_flap.setFromAxisAngle(_z, s * up))
            wing.scale.set(1, 1 + 0.4 * out, 1 + 0.62 * out)
            wing.position.set(wing.home.x + s * 0.012 * (fluff - out), wing.home.y + 0.012 * out, wing.home.z - 0.012 * out)
        }
        const tucked = clamp(v.legs, 0, 1)
        for (const leg of b.legs) {
            leg.rotation.x = 1.25 * tucked + (flying ? 0 : -v.lean)
            leg.scale.setScalar(1 - 0.35 * tucked)
        }

        // Under it, on the ground: smaller and fainter as it leaves.
        b.ground = this._ground(b.x, b.z)
        const high = Math.max(0, b.y - b.ground)
        this.fade.array[b.index] = clamp(1 - high / 1.5, 0, 1) ** 1.5
        _m.compose(_p.set(b.x, b.ground + 0.012, b.z), _level, _s.setScalar(b.size * (1 - 0.45 * clamp(high / 1.5, 0, 1))))
        this.blobs.setMatrixAt(b.index, _m)
    }

    /** Hand the pose over: world matrices, and a sphere round all of them. */
    _commit() {
        const box = _box.makeEmpty()
        for (const b of this.birds) {
            b.root.updateMatrixWorld(true)
            box.expandByPoint(b.root.position)
            box.expandByPoint(_p.set(b.x, b.ground, b.z))
        }
        box.getBoundingSphere(this.mesh.boundingSphere)
        this.mesh.boundingSphere.radius += 0.45
        this.blobs.instanceMatrix.needsUpdate = true
        this.fade.needsUpdate = true
    }

    destroy() {
        for (const mesh of [this.mesh, this.blobs]) {
            mesh.removeFromParent()
            mesh.geometry.dispose()
            mesh.material.dispose()
        }
        this.shadowMap.dispose()
        this.mesh.skeleton.dispose()
        this.blobs.dispose()
    }
}

const pick = (list) => list[Math.floor(Math.random() * list.length)]

const _try = { p0: new THREE.Vector3(), v0: new THREE.Vector3(), p1: new THREE.Vector3(), v1: new THREE.Vector3(), hump: 0, side: 0, sideX: 0, sideZ: 0, time: 1 }

/** Where a flight is at u (0..1). */
function along(P, u, out) {
    const u2 = u * u, u3 = u2 * u, T = P.time
    const a = 2 * u3 - 3 * u2 + 1, b = (u3 - 2 * u2 + u) * T, c = 3 * u2 - 2 * u3, d = (u3 - u2) * T
    const arch = 16 * u2 * (1 - u) * (1 - u)
    out.x = a * P.p0.x + b * P.v0.x + c * P.p1.x + d * P.v1.x + arch * P.side * P.sideX
    out.y = a * P.p0.y + b * P.v0.y + c * P.p1.y + d * P.v1.y + arch * P.hump
    out.z = a * P.p0.z + b * P.v0.z + c * P.p1.z + d * P.v1.z + arch * P.side * P.sideZ
    return out
}

/** And how fast it goes there. */
function slope(P, u, out) {
    const u2 = u * u, T = P.time
    const a = (6 * u2 - 6 * u) / T, b = 3 * u2 - 4 * u + 1, d = 3 * u2 - 2 * u
    const arch = 32 * u * (1 - u) * (1 - 2 * u) / T
    out.x = a * (P.p0.x - P.p1.x) + b * P.v0.x + d * P.v1.x + arch * P.side * P.sideX
    out.y = a * (P.p0.y - P.p1.y) + b * P.v0.y + d * P.v1.y + arch * P.hump
    out.z = a * (P.p0.z - P.p1.z) + b * P.v0.z + d * P.v1.z + arch * P.side * P.sideZ
    return out
}

/** Height of a triangle over (x, z), or -1 beside it. */
function heightIn(A, B, C, x, z) {
    const den = (B.z - C.z) * (A.x - C.x) + (C.x - B.x) * (A.z - C.z)
    if (Math.abs(den) < 1e-10) return -1
    const u = ((B.z - C.z) * (x - C.x) + (C.x - B.x) * (z - C.z)) / den
    const v = ((C.z - A.z) * (x - C.x) + (A.x - C.x) * (z - C.z)) / den
    return u < 0 || v < 0 || u + v > 1 ? -1 : u * A.y + v * B.y + (1 - u - v) * C.y
}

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

const ORANGE = new THREE.Color('#ff9a2e')
const LEG = new THREE.Color('#e8792c')
const INK = new THREE.Color('#1d1420')
const WHITE = new THREE.Color('#ffffff')
const BLUSH = new THREE.Color('#ff9a94')

/** Everything in one geometry, each part tied to its bone. */
class Parts {
    constructor() {
        this.position = []; this.normal = []; this.tint = []
        this.skinIndex = []; this.skinWeight = []; this.index = []
    }

    /** `paint(x, y, z)` gives a Color. Smooth all over: the seams are welded. */
    add(geometry, bone, paint) {
        geometry.deleteAttribute('uv')
        geometry.deleteAttribute('normal')
        const g = mergeVertices(geometry, 1e-5)
        g.computeVertexNormals()
        const p = g.attributes.position, n = g.attributes.normal, first = this.position.length / 3
        for (let i = 0; i < p.count; i++) {
            const c = paint.isColor ? paint : paint(p.getX(i), p.getY(i), p.getZ(i))
            this.position.push(p.getX(i), p.getY(i), p.getZ(i))
            this.normal.push(n.getX(i), n.getY(i), n.getZ(i))
            this.tint.push(c.r, c.g, c.b)
            this.skinIndex.push(bone.slot, 0, 0, 0)
            this.skinWeight.push(1, 0, 0, 0)
        }
        for (const i of g.index.array) this.index.push(first + i)
    }

    build() {
        const g = new THREE.BufferGeometry()
        const f = (name, size) => g.setAttribute(name, new THREE.Float32BufferAttribute(this[name], size))
        f('position', 3); f('normal', 3); f('tint', 3); f('skinWeight', 4)
        g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(this.skinIndex, 4))
        g.setIndex(this.index)
        return g
    }
}

const ball = (rx, ry, rz, w = 8, h = 6) => new THREE.SphereGeometry(1, w, h).scale(rx, ry, rz)

/** A round limb through some points: [x, y, z, radius], closed at both ends. */
function limb(points, sides = 4) {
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

/** The body, before it is drawn out behind. */
const EGG = { rx: 0.112, ry: 0.105, rz: 0.128, y: 0.055 }

/**
 * Half the body's width at (y, z): what a folded wing lies on. Towards the
 * outline it stops narrowing, so the tip of a wing stands free of the body
 * instead of wrapping round it.
 */
function flank(y, z) {
    // Undo what buildBird does to the egg, from the back forward.
    const back = z < 0 ? (Math.sqrt(1 - 0.4 * z / EGG.rz) - 1) / 0.2 : 0
    const w = z < 0 ? back : z / EGG.rz
    const h = (y - EGG.y - 0.03 * back * back) / (1 - 0.12 * back) / EGG.ry
    return EGG.rx * Math.sqrt(1 - Math.min(0.66, h * h + w * w)) * (1 - 0.22 * Math.min(1, back * back))
}

function buildBird(parts, b) {
    const coat = new THREE.Color(b.coat), belly = new THREE.Color(b.belly), dark = new THREE.Color(b.wing)
    const c = new THREE.Color()

    // The body: an egg lying down, full in the chest and drawn out behind.
    const egg = ball(EGG.rx, EGG.ry, EGG.rz, 14, 9)
    const p = egg.attributes.position
    for (let i = 0; i < p.count; i++) {
        const z = p.getZ(i), back = Math.max(0, -z) / EGG.rz
        p.setXYZ(i, p.getX(i) * (1 - 0.22 * back * back), p.getY(i) * (1 - 0.12 * back) + 0.03 * back * back, z * (1 + 0.1 * back))
    }
    egg.translate(0, EGG.y, 0)
    parts.add(egg, b.body, (x, y, z) => c.copy(coat).lerp(belly, 1 - smoothstep(y - z * 0.42, -0.012, 0.03)))

    // The head sits in it with no neck to speak of.
    const R = 0.094, hy = 0.05, hz = 0.014
    parts.add(ball(R * 1.04, R * 0.97, R, 14, 10).translate(0, hy, hz), b.head,
        (x, y, z) => c.copy(coat).lerp(belly, (1 - smoothstep(y + Math.abs(x) * 0.25, 0.012, 0.05)) * smoothstep(z, 0.02, 0.06)))
    /** A spot on the face: `a` round to the side, `e` up. */
    const face = (geometry, a, e, lift = 0) => geometry.rotateX(-e).rotateY(a)
        .translate(Math.sin(a) * Math.cos(e) * (R * 1.04 + lift), hy + Math.sin(e) * (R * 0.97 + lift), hz + Math.cos(a) * Math.cos(e) * (R + lift))

    // A short fat beak.
    const beak = new THREE.ConeGeometry(0.024, 0.05, 7, 2).rotateX(Math.PI / 2).scale(1.1, 0.82, 1)
    parts.add(beak.translate(0, hy - 0.012, hz + R + 0.012), b.head, ORANGE)
    for (const s of [1, -1]) {
        const eyes = (g) => g.translate(0, -b.eyes.home.y, 0)
        parts.add(eyes(face(ball(0.0165, 0.02, 0.0065, 9, 5), s * 0.58, 0.1, -0.002)), b.eyes, INK)
        parts.add(eyes(face(ball(0.0062, 0.0068, 0.003, 6, 3).translate(-0.004, 0.0075, 0.0045), s * 0.58, 0.1, -0.002)), b.eyes, WHITE)
        const arc = [-2, -1, 0, 1, 2].map((i) => [i * 0.0085, 0.0021 * i * i - 0.006, 0, Math.abs(i) === 2 ? 0.0022 : 0.0036])
        parts.add(face(limb(arc, 4), s * 0.58, 0.1, 0.0015), b.lids, INK)
        parts.add(face(ball(0.0175, 0.0125, 0.004, 7, 3), s * 0.9, -0.2, -0.001), b.head, BLUSH)
    }
    if (b.tuft) {
        parts.add(limb([[0, hy + 0.08, hz + 0.01, 0.012], [0, hy + 0.112, hz - 0.004, 0.01], [0, hy + 0.128, hz - 0.028, 0.003]], 5), b.head, coat)
        parts.add(limb([[0, hy + 0.082, hz - 0.008, 0.011], [0, hy + 0.1, hz - 0.03, 0.009], [0, hy + 0.106, hz - 0.052, 0.003]], 5), b.head, dark)
    }

    b.wings.forEach((wing) => {
        // A leaf, its root forward: length back, width up. Not flat: it is
        // laid on the flank as it is folded, so it hugs the body all over
        // (flat, the belly came out through it); spread, that is its camber.
        const leaf = ball(1, 0.05, 0.078, 10, 9)
        const q = leaf.attributes.position
        const unfold = wing.folded.clone().invert()
        for (let i = 0; i < q.count; i++) {
            const t = (0.078 - q.getZ(i)) / 0.156              // 0 root, 1 tip
            const plump = q.getX(i) * wing.side                // out of the body, -1..1
            _p.set(0, q.getY(i) * (1.12 - 0.5 * t * t) - 0.012 * t, q.getZ(i) - 0.058).applyQuaternion(wing.folded).add(wing.home)
            _p.x = wing.side * (flank(_p.y, _p.z) + 0.003 + plump * (plump > 0 ? 0.017 : 0.006))
            _p.sub(wing.home).applyQuaternion(unfold)
            q.setXYZ(i, _p.x, _p.y, _p.z)
        }
        parts.add(leaf, wing, (x, y, z) => c.copy(coat).lerp(dark, smoothstep(-z, 0.015, 0.075)))
    })
    parts.add(ball(0.034, 0.012, 0.062, 7, 4).translate(0, 0, -0.04).rotateX(0.42), b.tail, (x, y, z) => c.copy(coat).lerp(dark, smoothstep(-z, 0.01, 0.05)))

    for (const leg of b.legs) {
        // From the feathers to the ground; it hangs from y = 0.1.
        parts.add(limb([[0, 0, 0, 0.0085], [0, -0.092, 0.002, 0.0072]], 4), leg, LEG)
        for (const a of [-0.55, 0, 0.55, Math.PI]) {
            const l = a > 3 ? 0.024 : 0.036
            parts.add(limb([[0, -0.093, 0.002, 0.0068], [Math.sin(a) * l, -0.0945, 0.002 + Math.cos(a) * l, 0.0055]], 4), leg, LEG)
        }
    }
}
