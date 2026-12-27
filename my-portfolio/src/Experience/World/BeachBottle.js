import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import {
    attribute, cameraPosition, float, max, mix, normalWorld, positionGeometry, positionWorld,
    smoothstep, uniform, varying, vec3
} from 'three/tsl'
import Experience from '../Experience.js'
import { excludeFromAO, excludeFromAOByCoverage } from './aoMask.js'
import { dayNightTint } from './DayNight.js'
import { REAL_SHADOWS_SUPPORTED } from '../Utils/DeviceCaps.js'
import { applyDefaultLighting } from './scene/DefaultLighting.js'
import { seatOwnsInteract } from './seated.js'
import BottleModal from './ui/BottleModal.js'
import InteractBadge from './ui/InteractBadge.js'

/**
 * BeachBottle — a message in a bottle at the water's edge. It lies half sunk
 * in the wet sand until a wave reaches it, floats and rocks on that wave, and
 * is laid back down in the same spot. Opening it reads one note (BottleModal).
 *
 * Two draws: the glass with its cork, and what is inside it (the rolled note
 * and its bow) plus the little star that twinkles on it.
 *
 * Its movement is a function of the sea's clock, with no state: the level is
 * the one TSL/SeaWaves.js gives the water, worked out again here.
 */
const X = -2.5
const Z = 49.25                         // the waves reach it here; past the invisible wall, within reach
const LYING = { pitch: 0.4, yaw: 0.3 }  // rad: neck up, and turned a little to the camera
const FLOATING = 0.95                   // it bobs neck up, as bottles do
const SUNK = 0.045                      // its axis above the sand when lying (radius 0.11)
const DRAFT = 0.01                      // ... and above the water when floating
const DRIFT = 0.34                      // metres a wave carries it up the sand
const FAR = 25
const TWINKLE = 5.5                     // seconds between glints

const SCALE = 1.12
const GLASS = 0x2fbfa2
const AXIS_MIDDLE = 0.17

const { clamp, smoothstep: step } = THREE.MathUtils
const fract = (v) => v - Math.floor(v)

export default class BeachBottle {
    constructor() {
        this.experience = new Experience()
        this.renderer = this.experience.renderer

        this.position = new THREE.Vector3(X, 0, Z)
        this.proximityRadius = 1.3
        this.isNear = this.isHovered = this.isHighlighted = false
        this._prevMobileB = this._prevPadA = false
        this._hopAt = -1
        this._clock = 0

        this._build()
        this._layGround()
        this._onKeyDown = (e) => { if (e.key === 'Enter' && !e.repeat) this._tryInteract() }
        window.addEventListener('keydown', this._onKeyDown)
    }

    // ── Building ────────────────────────────────────────────────────────────

    _build() {
        this.uSweep = uniform(-1)       // where the glint is along the bottle
        this.uStar = uniform(0)
        this.uRight = uniform(new THREE.Vector3(1, 0, 0))   // the camera's, in the bottle's space
        this.uUp = uniform(new THREE.Vector3(0, 1, 0))
        this.uShade = uniform(1)        // the contact shadow, laid on the sand under it
        this.uShadeAt = uniform(new THREE.Vector3())
        this.uShadeX = uniform(new THREE.Vector3())
        this.uShadeZ = uniform(new THREE.Vector3())

        this.mesh = new THREE.Mesh(shellGeometry(), this._shellMaterial())
        this.mesh.name = 'BeachBottleGlass'
        this.mesh.castShadow = true
        this.mesh.userData.interactiveObject = this

        this.inside = new THREE.Mesh(insideGeometry(), this._insideMaterial())
        this.inside.name = 'BeachBottleNote'
        this.inside.raycast = () => {}

        this.root = new THREE.Group()
        this.root.name = 'BeachBottle'
        this.root.rotation.order = 'YZX'
        this.root.scale.setScalar(SCALE)
        this.root.add(this.mesh, this.inside)
        this.experience.scene.add(this.root)
        this.experience.world?.raycaster?.addInteractiveObject(this)
    }

    _shellMaterial() {
        // Blended but writing depth: it is drawn before the water, which then
        // draws its foam line around it instead of painting over the glass.
        const material = new THREE.MeshLambertNodeMaterial({ transparent: true, depthWrite: true })
        material.name = 'BeachBottleGlass'
        const kind = attribute('kind', 'vec2')      // cork, contact shadow
        const cork = kind.x, shade = kind.y
        // The shadow travels in this draw: its corners come in `color`.
        const spot = attribute('color', 'vec3')
        material.positionNode = mix(positionGeometry,
            this.uShadeAt.add(this.uShadeX.mul(spot.x)).add(this.uShadeZ.mul(spot.z)), shade)
        if (REAL_SHADOWS_SUPPORTED) material.maskShadowNode = shade.lessThan(0.5)
        const dark = float(1).sub(smoothstep(0.3, 1, varying(spot.xz).length())).mul(0.5).mul(this.uShade)
        const N = normalWorld
        const V = cameraPosition.sub(positionWorld).normalize()
        const rim = N.dot(V).oneMinus().clamp(0, 1).toVar()

        // Drawn shine: a window over the viewer's left shoulder, whatever the
        // camera, and its thin echo on the other side.
        const at = N.dot(V.add(vec3(-0.35, 1.15, 0.1)).normalize())
        const echo = N.dot(V.add(vec3(0.5, -1.0, 0.2)).normalize())
        const shine = smoothstep(0.962, 0.978, at).mul(0.75)
            .add(smoothstep(0.965, 0.985, echo).mul(0.22))
        const along = positionGeometry.y.sub(this.uSweep).abs()
        const sweep = float(1).sub(smoothstep(0.012, 0.045, along)).mul(0.55)
        const gleam = max(shine, sweep).mul(cork.oneMinus()).mul(shade.oneMinus()).toVar()

        const glass = mix(vec3(...new THREE.Color(GLASS).toArray()), vec3(...new THREE.Color(0x12857a).toArray()), smoothstep(0.35, 1, rim))
        material.colorNode = mix(mix(glass, spot, cork), vec3(0.09, 0.05, 0.03), shade)
        material.opacityNode = mix(
            max(mix(float(0.42), float(0.95), smoothstep(0.25, 0.95, rim)), gleam).max(cork), dark, shade)
        // Its own light: the shine, and a breath of the sea's glow at night so
        // it can be found.
        material.emissiveNode = vec3(gleam).mul(mix(dayNightTint, vec3(1), 0.25))
            .add(glass.mul(cork.oneMinus()).mul(shade.oneMinus()).mul(dayNightTint.r.oneMinus().clamp(0, 1)).mul(0.22))
        applyDefaultLighting(material)
        excludeFromAOByCoverage(material, shade.oneMinus())
        return material
    }

    _insideMaterial() {
        const material = new THREE.MeshLambertNodeMaterial()
        material.name = 'BeachBottleNote'
        const star = attribute('star', 'vec3')      // x, y in the star; z = belongs to it
        material.positionNode = mix(
            positionGeometry,
            positionGeometry.add(this.uRight.mul(star.x).add(this.uUp.mul(star.y)).mul(this.uStar)),
            star.z)
        material.colorNode = attribute('color', 'vec3')
        const paper = attribute('color', 'vec3').mul(dayNightTint.r.oneMinus().clamp(0, 1)).mul(0.3)
        material.emissiveNode = mix(paper, vec3(1, 0.99, 0.93), star.z)
        applyDefaultLighting(material)
        excludeFromAO(material)
        return material
    }

    /** The sand along the stretch the waves carry it over. */
    _layGround() {
        const world = this.experience.world
        this.sand = Array.from({ length: 5 }, (_, i) => world?.groundHeightAt?.(X, Z - DRIFT * i / 4) ?? -0.3)
        const at = (dx, dz) => world?.groundHeightAt?.(X + dx, Z + dz) ?? this.sand[0]
        this.slope = [(at(0.25, 0) - at(-0.25, 0)) * 2, (at(0, 0.2) - at(0, -0.2)) * 2.5]
        this._pose(0, 0)
    }

    _sandAt(k) {
        const f = clamp(k, 0, 1) * 4, i = Math.min(3, Math.floor(f))
        return this.sand[i] + (this.sand[i + 1] - this.sand[i]) * (f - i)
    }

    // ── The sea ─────────────────────────────────────────────────────────────

    /** Height of the water over the bottle: `level` of createSeaWaves, on the beach. */
    _waterAt(t, u) {
        const phase = t / u.uWavePeriod.value + Math.sin(X * 0.23) * 0.09 + Math.sin(X * 0.61 + 1.7) * 0.045
        const s = fract(phase), rise = 0.34
        const climb = 0.5 - Math.cos((s < rise ? s / rise * 0.5 : (s - rise) / (1 - rise) * 0.5 + 0.5) * Math.PI * 2) * 0.5
        const size = Math.sin(t * 0.31 + X * 0.12) * 0.16 + 0.84
        return this._seaY + climb * size * u.uWaveRun.value - 0.09
    }

    /** Resting height of the sheet of water, from the river's own mesh. */
    _findSea() {
        const river = this.experience.world?.patioScene?.pieces?.river
        const mesh = river?.waterMesh
        if (!mesh) return null
        if (this._seaY === undefined) {
            mesh.updateWorldMatrix(true, false)
            this._seaY = new THREE.Vector3().fromBufferAttribute(mesh.geometry.attributes.position, 0)
                .applyMatrix4(mesh.matrixWorld).y
        }
        return river.uniforms
    }

    _pose(t, water) {
        // 0 lying on the sand, 1 afloat. A wave first loosens it, then lifts it.
        const wet = water - this.sand[0]
        const afloat = step(wet, 0.02, 0.14)
        const drift = step(wet, 0.03, 0.25)
        const ground = this._sandAt(drift) + SUNK + afloat * 0.03
        let y = Math.max(ground, water + DRAFT + 0.02 * afloat * Math.sin(t * 2.7))

        const rock = afloat * (Math.sin(t * 2.1) * 0.17 + Math.sin(t * 3.3 + 1) * 0.08)
        const pitch = LYING.pitch + (FLOATING - LYING.pitch) * afloat + rock
        const yaw = LYING.yaw + afloat * Math.sin(t * 0.9) * 0.28
        let spin = 0

        // Given back to the sea: one jump with a turn, and a small second one.
        if (this._hopAt >= 0) {
            const h = this._clock - this._hopAt
            if (h < 0.55) { const k = h / 0.55; y += 4 * k * (1 - k) * 0.42; spin = k * k * (3 - 2 * k) * Math.PI * 2 }
            else if (h < 0.83) { const k = (h - 0.55) / 0.28; y += 4 * k * (1 - k) * 0.09 }
            else this._hopAt = -1
        }

        this.position.set(X, y, Z - drift * DRIFT)
        this.root.position.copy(this.position)
        // Y first, then the lean that lays its axis towards +x.
        this.root.rotation.set(0, yaw, pitch - Math.PI / 2 + spin)
        this._layShade(yaw, this._sandAt(drift), (1 - step(wet, -0.07, -0.01)) * (y > ground + 0.02 ? 0.4 : 1))
    }

    /** Its contact shadow on the sloping sand, told in the bottle's own space. */
    _layShade(yaw, sand, dark) {
        this.uShade.value = dark
        _q.copy(this.root.quaternion).invert()
        // Gone before the water arrives: it writes depth, and the foam line
        // would show its edge.
        const c = Math.cos(yaw), s = Math.sin(yaw), open = dark > 0 ? 1 : 0
        this._onSlope(this.uShadeX.value, c * 0.29 * open, -s * 0.29 * open)
        this._onSlope(this.uShadeZ.value, s * 0.18 * open, c * 0.18 * open)
        this.uShadeAt.value.set(0, sand + 0.007 - this.root.position.y, 0).applyQuaternion(_q).divideScalar(SCALE)
    }

    _onSlope(v, x, z) {
        v.set(x, x * this.slope[0] + z * this.slope[1], z).applyQuaternion(_q).divideScalar(SCALE)
    }

    // ── Glint ───────────────────────────────────────────────────────────────

    _twinkle() {
        // A band of light runs up the glass, and the star opens at the shoulder.
        const t = (this._clock % TWINKLE)
        const run = clamp(t / 0.7, 0, 1)
        this.uSweep.value = run < 1 ? -0.24 + run * 0.52 : -1
        const s = clamp((t - 0.42) / 0.75, 0, 1)
        // Highlighted, the outline and the badge already say it.
        const star = this.isHighlighted ? 0 : Math.sin(s * Math.PI) ** 0.8
        this.uStar.value = star
        if (star <= 0) return
        const turn = (s - 0.5) * 0.9
        _q.copy(this.root.quaternion).invert().multiply(this.experience.camera.instance.quaternion)
        this.uRight.value.set(Math.cos(turn), Math.sin(turn), 0).applyQuaternion(_q)
        this.uUp.value.set(-Math.sin(turn), Math.cos(turn), 0).applyQuaternion(_q)
    }

    // ── Interaction ─────────────────────────────────────────────────────────

    onHover() {
        if (this.isHovered) return
        this.isHovered = true
        document.body.style.cursor = 'pointer'
    }

    onUnhover() {
        if (!this.isHovered) return
        this.isHovered = false
        document.body.style.cursor = ''
    }

    onClick() { this._tryInteract() }

    /** Someone else has the player, or the key. */
    _busy() {
        const world = this.experience.world
        const character = world?.character
        if (!character || character.movementLocked) return true
        if (this.experience.camera.mode === 'cinematic') return true
        const frisbee = world.frisbeeMinigame
        if (frisbee && frisbee.state !== 'idle') return true
        if (world.beachSession?.active || world.beachSession?._launching) return true
        if (seatOwnsInteract(this.position)) return true
        // The football can end up here, and it answers the same key.
        const ball = world.ball
        return !!ball?.isNear && floorDist(ball.position, character.position) < floorDist(this.position, character.position)
    }

    _tryInteract() {
        if (!(this.isNear || this.isHovered)) return
        if (document.querySelector(PANEL)) return
        if (this._busy()) return
        this.note ??= new BottleModal({ onReturn: () => this.hop() })
        this.note.open()
    }

    hop() { this._hopAt = this._clock }

    _highlight(on) {
        if (on === this.isHighlighted) return
        this.isHighlighted = on
        if (on) this.renderer.addOutlinedObject(this.mesh)
        else this.renderer.removeOutlinedObject(this.mesh)
    }

    update() {
        const character = this.experience.world?.character
        if (!character) return
        const away = floorDist(this.position, character.position)
        const mobile = this.experience.mobileControls?.actions?.button2 === true
        const pad = this.experience.gamepad?.actions?.button2 === true

        if (away < FAR) {
            const sea = this._findSea()
            if (sea) {
                this._clock += Math.min(this.experience.time.delta * 0.001, 0.1)
                // The clock itself: River copies it into uTime later in the frame.
                const t = this.experience.time.elapsed * 0.001
                this._pose(t, this._waterAt(t, sea))
                this._twinkle()
            }
            this.isNear = away < this.proximityRadius
            const open = this.note?.isOpen()
            this._highlight((this.isNear || this.isHovered) && (open || !this._busy()))

            this._badge ??= new InteractBadge()
            _anchor.copy(this.position).y += 0.36
            this._badge.update(_anchor, this.isHighlighted && !open)

            // The pad's A that closes a panel closes it earlier in this same
            // frame: a press only counts if there was none a frame ago.
            const pressed = (mobile && !this._prevMobileB) || (pad && !this._prevPadA)
            if (pressed && !this._hadPanel) this._tryInteract()
            this._hadPanel = this.isNear && !!document.querySelector(PANEL)
        } else if (this.isNear || this.isHighlighted) {
            // Teleported away while it was lit.
            this.isNear = false
            this._highlight(false)
            this._badge?.update(null, false)
        }
        // Kept from afar too, or a button held on arrival would open it.
        this._prevMobileB = mobile
        this._prevPadA = pad
    }

    destroy() {
        window.removeEventListener('keydown', this._onKeyDown)
        this._badge?.destroy()
        this.note?.destroy()
        this._highlight(false)
        this.experience.world?.raycaster?.removeInteractiveObject?.(this)
        this.root.removeFromParent()
        for (const m of [this.mesh, this.inside]) { m.geometry.dispose(); m.material.dispose() }
    }
}

const PANEL = '.fz-modal-overlay.is-open, .fz-proj.is-open'
const _q = new THREE.Quaternion()
const _anchor = new THREE.Vector3()
const floorDist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)

// ── Geometry (axis along y, bottom at 0; centred at the end) ────────────────

/** Give every vertex the same values of some attributes, and drop the uv. */
function tag(geometry, values) {
    const g = geometry.index ? geometry.toNonIndexed() : geometry
    g.deleteAttribute('uv')
    const n = g.attributes.position.count
    for (const [name, value] of Object.entries(values)) {
        const data = new Float32Array(n * value.length)
        for (let i = 0; i < n; i++) data.set(value, i * value.length)
        g.setAttribute(name, new THREE.BufferAttribute(data, value.length))
    }
    return g
}

const rgb = (hex) => new THREE.Color(hex).toArray()

function join(parts) {
    const g = mergeGeometries(parts).translate(0, -AXIS_MIDDLE, 0)
    parts.forEach((p) => p.dispose())
    return g
}

function shellGeometry() {
    // Chubby: a real wine bottle would be a line at this distance.
    const profile = new THREE.CatmullRomCurve3([
        [0.001, 0.008], [0.055, 0.002], [0.086, 0.014], [0.1, 0.05], [0.102, 0.12], [0.099, 0.19],
        [0.083, 0.236], [0.056, 0.268], [0.041, 0.292], [0.038, 0.322], [0.041, 0.334], [0.051, 0.341],
        [0.053, 0.354], [0.046, 0.366], [0.034, 0.367]
    ].map(([r, y]) => new THREE.Vector3(r, y, 0)), false, 'centripetal').getPoints(34).map((p) => new THREE.Vector2(p.x, p.y))
    const glass = new THREE.LatheGeometry(profile, 24)
    const cork = new THREE.LatheGeometry([
        [0.036, 0.355], [0.039, 0.385], [0.041, 0.403], [0.036, 0.412], [0.02, 0.416], [0.001, 0.417]
    ].map(([r, y]) => new THREE.Vector2(r, y)), 14)
    const shade = tag(new THREE.CircleGeometry(1, 20).rotateX(-Math.PI / 2), { kind: [0, 1], color: [0, 0, 0] })
    // Its place goes in `color` and the vertices to one point inside the
    // glass, so whoever draws this without the shader (outline) sees none.
    shade.attributes.color.array.set(shade.attributes.position.array)
    for (let i = 0; i < shade.attributes.position.count; i++) shade.attributes.position.setXYZ(i, 0, AXIS_MIDDLE, 0)
    return join([
        // In the order they blend: the glass over the other two.
        shade,
        tag(cork, { kind: [1, 0], color: rgb(0xc98f58) }),
        tag(glass, { kind: [0, 0], color: [0, 0, 0] })
    ])
}

function insideGeometry() {
    const none = [0, 0, 0]
    const parts = []
    const add = (g, hex) => parts.push(tag(g, { color: rgb(hex), star: none }))

    // The note: a roll, its loose edge standing off, and darker mouths.
    add(new THREE.CylinderGeometry(0.05, 0.05, 0.19, 16, 1, true).translate(0, 0.135, 0), 0xffe3a8)
    add(new THREE.CylinderGeometry(0.058, 0.058, 0.186, 8, 1, true, 0.2, 1.5).translate(0, 0.135, 0), 0xffdc9c)
    for (const [y, r] of [[0.23, -1], [0.04, 1]]) {
        add(new THREE.RingGeometry(0.022, 0.05, 16).rotateX(r * Math.PI / 2).translate(0, y, 0), 0xf0cf98)
        add(new THREE.CircleGeometry(0.022, 12).rotateX(r * Math.PI / 2).translate(0, y, 0), 0xb98a56)
    }
    // The bow, on the side that looks up at the camera when it lies.
    add(new THREE.CylinderGeometry(0.061, 0.061, 0.026, 18, 1, true).translate(0, 0.135, 0), 0xe2483f)
    const bow = [new THREE.SphereGeometry(0.013, 8, 6)]
    for (const side of [-1, 1]) {
        bow.push(new THREE.SphereGeometry(0.021, 10, 7).scale(1.25, 0.8, 0.5).rotateZ(side * 0.45).translate(side * 0.026, 0.004, 0))
    }
    for (const g of bow) add(g.translate(0, 0, 0.069).rotateY(-0.6).translate(0, 0.135, 0), 0xf5594c)

    // The star: four points, flat, opened and faced to the camera in the
    // vertex shader. Kept clear of the glass, on the shoulder.
    const R = 0.085, r = 0.017
    const star = [], corner = []
    for (let i = 0; i < 8; i++) {
        const a = i * Math.PI / 4, b = a + Math.PI / 4
        const ra = i % 2 ? r : R, rb = i % 2 ? R : r
        corner.push(0, 0, 1, Math.cos(a) * ra, Math.sin(a) * ra, 1, Math.cos(b) * rb, Math.sin(b) * rb, 1)
        for (let k = 0; k < 3; k++) star.push(-0.075, 0.262, 0.075)
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(star, 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(star.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3))
    g.setAttribute('color', new THREE.Float32BufferAttribute(star.map(() => 0), 3))
    g.setAttribute('star', new THREE.Float32BufferAttribute(corner, 3))
    parts.push(g)
    return join(parts)
}
