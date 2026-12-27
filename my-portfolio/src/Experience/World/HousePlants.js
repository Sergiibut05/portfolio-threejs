import * as THREE from 'three'
import { attribute, positionLocal, sin, time, uniform, varying, vec3, vec4 } from 'three/tsl'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import Experience from '../Experience.js'
import { FX_NO_OCCLUDE_LAYER } from '../Renderer.js'
import { ignoreAO } from './aoMask.js'
import { curvedWorldSettings } from './scene/CurvedWorld.js'
import { ATLAS, PropBatch, addPostCollider } from './scene/PropParts.js'
import { createStylizedPropNodeMaterial } from './scene/StylizedPropMaterial.js'

/**
 * HousePlants — what makes the house look lived in: a clay pot on each side of
 * the door, a window box under the round window, a doormat and a watering can.
 *
 * Two draws: everything solid, coloured out of the island's atlas with the
 * house's own material, and the soft contact shadows. The breeze is in the
 * vertex shader and every vertex carries how far it goes (`sway`): pots, soil
 * and the foot of each stem carry 0. Nothing runs per frame but one uniform.
 *
 * All of it is laid out on the door wall: `u` metres to the right of the door
 * as you face it, `n` metres out of the wall, y up. The house stands at 45°,
 * so that frame is a plain turn. Walls measured on house-compressed.glb: the
 * door's at n = -0.06 (its white footing at 0), the window's at n = -1.10.
 */
const DOOR = { x: 2.62, z: -5.25, yaw: Math.PI / 4 }

/** Pots: the wall is 0.44 m wide on each side of the door frame. */
const TALL = { u: 0.7, n: 0.21 }
const BUSHY = { u: -0.7, n: 0.215 }
const BOX = { u: -1.385, back: -1.1, w: 0.62, d: 0.2, top: 0.862, h: 0.16 }
const CAN = { u: -1.17, n: -0.5 }
const PANE = { u: -1.375, y: 1.19 }           // the round window over the box
const MAT = { n: 0.43, w: 0.76, d: 0.48, r: 0.12, h: 0.016 }

// ── Colours: Tiny_Atlas ramps (see PropParts), k = 0 light → 1 dark ─────────
const ramp = (col, row) => (k) => [(col + 0.5) / 8, (row + 0.03 + 0.94 * THREE.MathUtils.clamp(k, 0, 1)) / 4]
const CLAY = ramp(5, 0), BLUE = ramp(3, 1), CREAM = ramp(0, 3), LEAF = ramp(0, 1), YELLOW = ramp(1, 2), PINK = ramp(3, 2), ORANGE = ramp(0, 2)
const WOOD = ATLAS.wood
const CORAL_TINT = [1, 0.62, 0.3]             // over the pink ramp: the atlas has no coral
const SOIL_TINT = [0.42, 0.33, 0.33]
const FLOWER = {
    coral: { petal: PINK, tint: CORAL_TINT, heart: YELLOW, heartK: 0.35, from: 0.8, to: 0 },
    pink: { petal: PINK, heart: YELLOW, heartK: 0.2, from: 0.75, to: 0 },
    yellow: { petal: YELLOW, heart: ORANGE, heartK: 0.75, from: 0.75, to: 0.05 },
    cream: { petal: CREAM, heart: YELLOW, heartK: 0.75, from: 0.75, to: 0 }
}

/** The portfolio's maple leaf (ui/StartEmblem.js), thinned to 32 points, ±50. */
const EMBLEM = [4, -47, 10, -43, 5, -32, 3, -22, 18, -27, 35, -26, 26, -14, 42, -3, 50, 7, 37, 10, 41, 24, 28, 19, 25, 25, 13, 9, 17, 35, 9, 33,
    8, 36, 1, 47, -8, 33, -16, 35, -13, 9, -25, 25, -28, 19, -41, 24, -37, 10, -50, 7, -43, -2, -25, -15, -34, -26, -19, -28, -2, -22, 0, -37]

const V = (x, y, z) => new THREE.Vector3(x, y, z)
const at = (x, y, z) => new THREE.Matrix4().makeTranslation(x, y, z)
const FRONT = V(0, 0, 1), UP = V(0, 1, 0)

/** Local +z towards `facing`, turned `spin` around it. */
function aim(position, facing, spin = 0) {
    const q = new THREE.Quaternion().setFromUnitVectors(FRONT, facing.clone().normalize())
        .multiply(new THREE.Quaternion().setFromAxisAngle(FRONT, spin))
    return new THREE.Matrix4().compose(position, q, V(1, 1, 1))
}

/** Local +y along `along`, +z as close to `facing` as that allows. */
function lay(position, along, facing) {
    const y = along.clone().normalize()
    const x = y.clone().cross(facing).normalize()
    return new THREE.Matrix4().makeBasis(x, y, x.clone().cross(y)).setPosition(position)
}

function seeded(seed) {
    return () => {
        seed = (seed + 0x6d2b79f5) | 0
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}

/**
 * Lays a leaf over the rim of a pot. The pot is a full block up to its rim, a
 * little fatter than it is; whatever falls inside is pushed out from a point
 * under the rim, so neighbours stay neighbours and the leaf bends over the
 * edge in one piece. Near the stem it may start lower, down in the soil.
 */
function drape({ u, n }, rim, radius, soil) {
    const GAP = 0.02, R = radius + GAP
    const hub = { r: radius - 0.05, y: rim - 0.05 }
    return (v) => {
        const dx = v.x - u, dz = v.z - n, r = Math.hypot(dx, dz)
        const top = THREE.MathUtils.lerp(soil, rim + GAP, THREE.MathUtils.smoothstep(r, radius * 0.25, radius * 0.6))
        if (r >= R || v.y >= top) return
        if (r <= hub.r) { v.y = top; return }
        // Along the ray from the hub to the edge of the block, corner rounded.
        const a = Math.atan2(Math.max(v.y - hub.y, 0), r - hub.r)
        const e = 4, w = R - hub.r, h = rim + GAP - hub.y
        const far = (Math.abs(Math.cos(a) / w) ** e + Math.abs(Math.sin(a) / h) ** e) ** (-1 / e)
        if (v.y < hub.y) { v.x = u + dx / r * R; v.z = n + dz / r * R; return }
        if (Math.hypot(r - hub.r, v.y - hub.y) >= far) return
        const out = hub.r + far * Math.cos(a)
        v.x = u + dx / r * out
        v.z = n + dz / r * out
        v.y = hub.y + far * Math.sin(a)
    }
}

export default class HousePlants {
    constructor() {
        this.experience = new Experience()
        this.scene = this.experience.scene
        this.colliders = []
        this.uGlow = uniform(0)       // the lit window on the box under it
        this._build()
    }

    /** The house and its deck arrive late. */
    _build() {
        const pieces = this.experience.world?.patioScene?.pieces
        const { tinyAtlas } = this.experience.resources.items
        const deck = pieces?.outsideHouseThings?.root
        if (!tinyAtlas || !deck || !pieces.house?.root) return

        this.frame = new THREE.Matrix4().makeRotationY(DOOR.yaw).setPosition(DOOR.x, 0, DOOR.z)
        this.batch = new PropBatch({ uv: 2, tint: 4, sway: 2 })
        this.shade = new PropBatch({ dark: 1 })
        this.random = seeded(11)

        const tall = this._deckAt(deck, TALL.u, TALL.n)
        const bushy = this._deckAt(deck, BUSHY.u, BUSHY.n)
        const can = this._deckAt(deck, CAN.u, CAN.n)
        this._tallPot(tall)
        this._bushyPot(bushy)
        this._wateringCan(can)
        this._windowBox()
        this._doormat(this._deckAt(deck, 0, MAT.n))

        this.mesh = new THREE.Mesh(this.batch.build(), this._material(tinyAtlas))
        this.mesh.name = 'HousePlants'
        this.mesh.castShadow = this.mesh.receiveShadow = true
        this.contact = new THREE.Mesh(this.shade.build(), this._contactMaterial())
        this.contact.name = 'HousePlantsContact'
        this.contact.layers.set(FX_NO_OCCLUDE_LAYER)
        this.scene.add(this.mesh, this.contact)

        // Low enough to be seen over, but not to be walked through.
        for (const [pot, y, h] of [[TALL, tall, 0.36], [BUSHY, bushy, 0.36], [CAN, can, 0.24]]) {
            const p = V(pot.u, y, pot.n).applyMatrix4(this.frame)
            const collider = addPostCollider(this.experience.world?.physics, { x: p.x, y: p.y, z: p.z, h })
            if (collider) this.colliders.push(collider)
        }
        this.batch = this.shade = this.random = null
        this.ready = true
    }

    /**
     * Height of the deck as it is DRAWN. Its boards are long, and a long edge
     * hangs as a chord under the planet's curve (see CurvedWorld): by the same
     * amount wherever the player stands, so it can be taken off once.
     */
    _deckAt(deck, u, n) {
        const p = V(u, 3, n).applyMatrix4(this.frame)
        const meshes = []
        deck.updateMatrixWorld(true)
        deck.traverse((c) => { if (c.isMesh) meshes.push(c) })
        const hit = new THREE.Raycaster(p, V(0, -1, 0), 0, 4).intersectObjects(meshes, false)[0]
        if (!hit) return 0.39
        const position = hit.object.geometry.attributes.position
        const [a, b, c] = ['a', 'b', 'c'].map((k) => V().fromBufferAttribute(position, hit.face[k]).applyMatrix4(hit.object.matrixWorld))
        const w = THREE.Triangle.getBarycoord(hit.point, a, b, c, V())
        const far = (q) => (q.x - p.x) ** 2 + (q.z - p.z) ** 2
        const sag = w ? (w.x * far(a) + w.y * far(b) + w.z * far(c)) / (2 * curvedWorldSettings.radius) : 0
        return hit.point.y - sag
    }

    // ── Pieces ──────────────────────────────────────────────────────────────

    /**
     * Adds a geometry placed in the door's frame. `paint(x, y, z, i)`: atlas uv
     * from the piece's own coordinates. `sway(i, x, y, z)`: metres it moves.
     */
    _put(geometry, matrix, paint, { tint = [1, 1, 1], sway = 0, phase = 0 } = {}) {
        const p = geometry.attributes.position
        const uv = [], move = [], warm = [], v = V()
        for (let i = 0; i < p.count; i++) {
            v.fromBufferAttribute(p, i)
            uv.push(paint(v.x, v.y, v.z, i))
            move.push(typeof sway === 'function' ? sway(i, v.x, v.y, v.z) : sway)
            v.applyMatrix4(matrix)
            // Light from the window falls on what is near it and in front.
            const d = Math.hypot(v.x - PANE.u, v.y - PANE.y, (v.z - BOX.back) * 0.8)
            warm.push(v.z < -0.75 ? THREE.MathUtils.smoothstep(0.62 - d, 0, 0.42) : 0)
        }
        this.batch.add(geometry, this.frame.clone().multiply(matrix), (name, x, y, z, i) =>
            name === 'uv' ? uv[i] : name === 'tint' ? [...tint, warm[i]] : [move[i], phase])
    }

    /** Five chubby petals, each lapping over the next, and a button. */
    _bloom(matrix, r, kind, moves) {
        const { petal, tint, heart, heartK, from, to } = FLOWER[kind]
        for (let i = 0; i < 5; i++) {
            // Domes, open behind: the material is double-sided.
            const g = new THREE.SphereGeometry(1, 10, 2, 0, Math.PI * 2, 0, Math.PI / 2).rotateX(Math.PI / 2).rotateZ(Math.PI / 10).scale(r * 0.46, r * 0.47, r * 0.18)
                .rotateY(0.28).translate(0, r * 0.6, 0).rotateX(0.24).rotateZ(i / 5 * Math.PI * 2)
            this._put(g, matrix, (x, y) => petal(THREE.MathUtils.lerp(from, to, THREE.MathUtils.smoothstep(Math.hypot(x, y) / r, 0.2, 0.75))), { tint, ...moves })
        }
        const g = new THREE.SphereGeometry(r * 0.29, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2).rotateX(Math.PI / 2).scale(1, 1, 0.8).translate(0, 0, r * 0.1)
        this._put(g, matrix, (x, y, z) => heart(heartK + 0.25 - z / r), moves)
    }

    /** A round ball of a flower. */
    _button(matrix, r, moves) {
        this._put(new THREE.SphereGeometry(r, 9, 6), matrix, (x, y, z) => YELLOW(0.45 - 0.5 * z / r), moves)
    }

    /** A plump leaf along local +y, folded a little on its rib and curling back.
     *  `over`: what it has to pass over instead of through (see drape). */
    _leaf(matrix, length, width, { curl = 0.5, dark = 0, over, ...moves } = {}) {
        const ROWS = 5, pos = [], index = []
        for (let j = 0; j <= ROWS; j++) {
            const t = j / ROWS
            const half = width / 2 * Math.sin(Math.PI * (0.06 + 0.88 * t ** 0.9)) ** 0.62     // a blunt tip
            const a = curl * t
            const y = curl ? length * Math.sin(a) / curl : length * t
            const z = curl ? -length * (1 - Math.cos(a)) / curl : 0
            for (const s of [-1, 0, 1]) pos.push(s * half, y, z + (s ? half * 0.32 : 0))
            if (j) for (const s of [0, 1]) {
                const o = (j - 1) * 3 + s
                index.push(o, o + 1, o + 4, o, o + 4, o + 3)
            }
        }
        const g = new THREE.BufferGeometry()
        g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
        g.setIndex(index)
        if (over) {
            const p = g.attributes.position, back = matrix.clone().invert(), v = V()
            for (let i = 0; i < p.count; i++) {
                over(v.fromBufferAttribute(p, i).applyMatrix4(matrix))
                p.setXYZ(i, ...v.applyMatrix4(back).toArray())
            }
        }
        g.computeVertexNormals()
        this._put(g, matrix, (x, y, z, i) => LEAF(dark + 0.62 - 0.45 * Math.floor(i / 3) / ROWS + (i % 3 === 1 ? 0.1 : 0)), moves)
    }

    /** A stem from a to b leaning out through `bend`; returns its curve. */
    _stem(a, bend, b, thick, amount, phase, dark = 0.45) {
        const curve = new THREE.QuadraticBezierCurve3(a, bend, b)
        const SEGMENTS = 5, SIDES = 5
        this._put(new THREE.TubeGeometry(curve, SEGMENTS, thick, SIDES), new THREE.Matrix4(),
            (x, y, z, i) => LEAF(dark + 0.2 - 0.3 * Math.floor(i / (SIDES + 1)) / SEGMENTS),
            { phase, sway: (i) => amount * (Math.floor(i / (SIDES + 1)) / SEGMENTS) ** 2 })
        return curve
    }

    /** A turned clay pot standing at (u, y, n). `profile`: [radius, height, k]. */
    _pot({ u, n }, y, profile, soil) {
        const sides = 18, count = profile.length
        const g = new THREE.LatheGeometry(profile.map(([r, h]) => new THREE.Vector2(r, h)), sides)
        const band = profile.map(([, , , cream]) => cream)
        this._put(g, at(u, y, n), (x, yy, z, i) => (band[i % count] ? CREAM : CLAY)(profile[i % count][2]))
        this._put(new THREE.CircleGeometry(soil.r, 12).rotateX(-Math.PI / 2), at(u, y + soil.h, n), () => WOOD(1), { tint: SOIL_TINT })
        this._contactDisc(u, y, n, profile[0][0] * 2.3)
    }

    _tallPot(y) {
        this._pot(TALL, y, [
            [0.1, -0.01, 0.95], [0.112, 0.008, 0.9], [0.142, 0.07, 0.72], [0.155, 0.13, 0.58], [0.148, 0.19, 0.5], [0.136, 0.222, 0.62],
            [0.136, 0.226, 0.85], [0.164, 0.234, 0.5], [0.174, 0.255, 0.28], [0.17, 0.28, 0.12], [0.156, 0.288, 0.05], [0.142, 0.28, 0.4], [0.138, 0.25, 0.9]
        ], { h: 0.262, r: 0.14 })
        const foot = V(TALL.u, y + 0.255, TALL.n)
        const over = drape(TALL, y + 0.288, 0.174, y + 0.255)
        // Around the foot, wide leaves that hide the soil: some stand among the
        // stems, the rest hang over the rim.
        for (let i = 0; i < 17; i++) {
            const a = i * 2.39996 + 0.4, tier = i < 6 ? 0 : i < 11 ? 1 : 2
            const out = V(Math.cos(a), 0, Math.sin(a))
            this._leaf(lay(foot.clone().addScaledVector(out, 0.02 + 0.03 * tier), out.clone().add(V(0, [2.6, 1.3, 0.7][tier], 0)), UP.clone().addScaledVector(out, -0.6)),
                [0.25, 0.23, 0.17][tier] + 0.02 * this.random(), [0.115, 0.12, 0.11][tier],
                { over, curl: [0.7, 1.1, 1.45][tier], dark: 0.12 * tier + 0.14 * this.random(), sway: (k) => 0.008 * (Math.floor(k / 3) / 5) ** 2, phase: a })
        }
        // [across, out of the wall, height over the soil, size, kind]
        const heads = [
            [-0.02, -0.02, 0.46, 0.084, 'coral'],
            [0.135, 0.03, 0.375, 0.08, 'coral'],
            [-0.165, 0.03, 0.35, 0.078, 'coral'],
            [0.035, 0.13, 0.285, 0.076, 'coral'],
            [0.095, -0.06, 0.5, 0.037, 'button'],
            [-0.12, -0.05, 0.455, 0.034, 'button'],
            [-0.09, 0.14, 0.245, 0.034, 'button'],
        ]
        heads.forEach(([x, z, h, r, kind], i) => {
            const top = foot.clone().add(V(x, h, z))
            const root = foot.clone().add(V(x * 0.3, 0, z * 0.3))
            const phase = i * 1.7, amount = 0.02 * h / 0.4
            const curve = this._stem(root, foot.clone().add(V(x * 0.45, h * 0.6, z * 0.45)), top, 0.0095, amount, phase)
            const facing = V(x * 2.2, 0.5, 0.75 + z * 2)
            const moves = { sway: amount, phase }
            if (kind === 'button') this._button(aim(top, facing), r, moves)
            else this._bloom(aim(top.clone().addScaledVector(facing.normalize(), 0.014), facing, i * 0.9), r, kind, moves)
            if (h > 0.3 && kind !== 'button') {
                const t = 0.55, side = i % 2 ? 1 : -1
                this._leaf(lay(curve.getPoint(t), V(side, 0.75, 0.25), V(-side * 0.6, 1, 0.5)), 0.12, 0.078, { curl: 0.8, sway: amount * t * t, phase })
            }
        })
    }

    /** Low and full: a cushion of round leaves dotted with flowers. */
    _bushyPot(y) {
        this._pot(BUSHY, y, [
            [0.105, -0.01, 0.95], [0.12, 0.01, 0.88], [0.15, 0.05, 0.7], [0.166, 0.095, 0.58],
            [0.168, 0.1, 0.4, true], [0.172, 0.148, 0.15, true],
            [0.172, 0.153, 0.5], [0.168, 0.176, 0.6],
            [0.166, 0.178, 0.8], [0.18, 0.185, 0.45], [0.186, 0.2, 0.25], [0.18, 0.217, 0.1], [0.166, 0.22, 0.05], [0.154, 0.21, 0.5], [0.15, 0.19, 0.9]
        ], { h: 0.2, r: 0.152 })
        const heart = V(BUSHY.u, y + 0.215, BUSHY.n), size = V(0.18, 0.19, 0.175)
        const over = drape(BUSHY, y + 0.22, 0.186, y + 0.2)
        this._put(new THREE.SphereGeometry(1, 10, 5, 0, Math.PI * 2, 0, Math.PI * 0.6).scale(size.x * 0.86, size.y * 0.84, size.z * 0.86),
            at(...heart.toArray()), (x, yy) => LEAF(0.95 - yy * 1.6))
        const LEAVES = 46
        for (let i = 0; i < LEAVES; i++) {
            const h = 1 - (i + 0.5) / LEAVES * 1.12, a = i * 2.39996
            const flat = Math.sqrt(Math.max(0, 1 - h * h))
            const normal = V(Math.cos(a) * flat, h, Math.sin(a) * flat)
            const down = V(Math.cos(a) * h, -flat, Math.sin(a) * h)       // away from the top
            const seat = heart.clone().add(normal.clone().multiply(size).multiplyScalar(0.84)).addScaledVector(down, -0.035)
            this._leaf(lay(seat, down.addScaledVector(normal, 0.55), normal), 0.088 + 0.02 * this.random(), 0.072,
                { over, curl: 0.6, dark: 0.16 - 0.24 * h + 0.16 * this.random(), sway: 0.004 * (h + 0.3), phase: a })
        }
        // Directions out of the cushion [across, up, out], size, kind.
        const heads = [
            [-0.1, 0.95, 0.35, 0.07, 'cream'], [-0.78, 0.5, 0.5, 0.066, 'cream'], [0.66, 0.68, 0.35, 0.067, 'cream'],
            [0.08, 0.36, 0.95, 0.068, 'cream'], [-0.6, 0.85, -0.25, 0.058, 'yellow'], [0.75, 0.15, 0.7, 0.058, 'yellow'],
            [-0.45, 0.12, 0.95, 0.058, 'yellow'], [0.25, 1, -0.4, 0.06, 'cream'],
        ]
        heads.forEach(([x, up, z, r, kind], i) => {
            const out = V(x, up, z).normalize()
            const seat = heart.clone().add(out.clone().multiply(size).multiplyScalar(1.13))
            this._bloom(aim(seat, out.clone().add(V(0, 0.15, 0.35)), i * 1.3), r, kind, { sway: 0.006 + 0.006 * Math.max(0, out.y), phase: i * 1.9 })
        })
    }

    /** Left by whoever looks after them, in the corner under the window. */
    _wateringCan(y) {
        const yaw = 0.5
        const here = at(CAN.u, y, CAN.n).multiply(new THREE.Matrix4().makeRotationY(yaw))
        const profile = [[0.001, 0.004, 0.9], [0.08, 0, 0.9], [0.092, 0.012, 0.8], [0.09, 0.07, 0.5], [0.083, 0.128, 0.25], [0.088, 0.134, 0.1], [0.088, 0.146, 0], [0.078, 0.15, 0.1], [0.06, 0.156, 0.3], [0.001, 0.158, 0.35]]
        this._put(new THREE.LatheGeometry(profile.map(([r, h]) => new THREE.Vector2(r, h)), 16), here, (x, yy, z, i) => BLUE(profile[i % profile.length][2]))
        const tube = (points, thick, segments) => this._put(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), segments, thick, 6), here, (x, yy) => BLUE(0.75 - 3 * yy))
        tube([V(-0.07, 0.045, 0), V(-0.125, 0.075, 0), V(-0.17, 0.15, 0), V(-0.2, 0.2, 0)], 0.016, 6)
        tube([V(0.08, 0.045, 0), V(0.13, 0.08, 0), V(0.125, 0.165, 0), V(0.05, 0.222, 0), V(-0.03, 0.2, 0), V(-0.05, 0.145, 0)], 0.011, 12)
        const rose = here.clone().multiply(at(-0.208, 0.212, 0)).multiply(new THREE.Matrix4().makeRotationZ(0.95))
        this._put(new THREE.CylinderGeometry(0.036, 0.016, 0.03, 10), rose, (x, yy) => BLUE(yy > 0 ? 0.05 : 0.5))
        this._contactDisc(CAN.u, y, CAN.n, 0.17)
    }

    _windowBox() {
        const { u, back, w, d, top, h } = BOX
        const mid = back + d / 2, face = back + d
        const box = (sx, sy, sz, r, x, y, z, k) => this._put(new RoundedBoxGeometry(sx, sy, sz, 1, r), at(x, y, z), (px, py) => WOOD(k - 0.35 * py / sy))
        // Two boards in front, one at each end standing a little proud.
        box(w - 0.03, h * 0.54, 0.03, 0.011, u, top - h * 0.27 - 0.008, face - 0.02, 0.3)
        box(w - 0.03, h * 0.5, 0.03, 0.011, u, top - h * 0.75 - 0.01, face - 0.024, 0.55)
        for (const side of [-1, 1]) {
            box(0.036, h + 0.012, d, 0.014, u + side * (w / 2 - 0.018), top - h / 2, mid, 0.42)
            // What holds it to the wall.
            box(0.04, 0.05, d * 0.72, 0.014, u + side * w * 0.29, top - h - 0.022, back + d * 0.36, 0.75)
        }
        box(w - 0.04, 0.03, d - 0.02, 0.008, u, top - h + 0.012, mid, 0.8)
        this._put(new THREE.PlaneGeometry(w - 0.05, d - 0.03).rotateX(-Math.PI / 2), at(u, top - 0.032, mid - 0.005), () => WOOD(1), { tint: SOIL_TINT })

        const soil = top - 0.03
        // Round leaves in three rows: behind, standing in the middle, and
        // tumbling over the front board.
        for (let row = 0; row < 3; row++) for (let i = 0; i < 9; i++) {
            const f = (i + (row % 2 ? 0.5 : 0.2) + 0.3 * this.random()) / 9.2 - 0.5
            const lean = f * 1.3 + (this.random() - 0.5) * 0.7
            const along = [V(lean, 1.5, 0.25), V(lean, 1, 0.75), V(lean, 0.6, 1)][row]
            this._leaf(lay(V(u + f * (w - 0.05), soil, mid + [-0.05, 0, 0.045][row]), along, V(0, [0.4, 0.8, 1][row], [0.9, 0.5, 0][row])),
                [0.115, 0.115, 0.1][row] + 0.015 * this.random(), 0.088,
                { curl: [0.4, 0.8, 1.5][row], dark: [0.3, 0.14, 0][row] + 0.14 * this.random(), sway: (k) => 0.006 * (Math.floor(k / 3) / 5) ** 2, phase: i * 1.3 + row })
        }
        // Higher at the ends than in the middle: the glass stays clear.
        const heads = [
            [-0.245, 0.125, 0.03, 0.058, 'pink'], [-0.15, 0.075, 0.085, 0.054, 'cream'], [-0.055, 0.06, 0.06, 0.054, 'yellow'],
            [0.05, 0.065, 0.09, 0.057, 'pink'], [0.15, 0.085, 0.05, 0.054, 'cream'], [0.25, 0.12, 0.03, 0.056, 'yellow'], [0.235, 0.045, 0.1, 0.05, 'pink'],
        ]
        heads.forEach(([x, up, out, r, kind], i) => {
            const head = V(u + x, soil + up, mid + out), phase = i * 1.7 + 0.6, amount = 0.009
            this._stem(V(u + x * 0.92, soil - 0.01, mid), V(u + x * 0.95, soil + up * 0.8, mid + out * 0.25), head, 0.008, amount, phase)
            const facing = V(x * 1.6, 0.42, 1).normalize()
            this._bloom(aim(head.addScaledVector(facing, 0.012), facing, i * 1.1), r, kind, { sway: amount, phase })
        })
        // Trailing over the front board.
        for (const [x, length, side] of [[-0.215, 0.17, 1], [0.0, 0.1, -1], [0.18, 0.215, 1]]) {
            const phase = x * 9 + 2, amount = 0.05 * length
            const lip = V(u + x, top + 0.012, face + 0.012)
            this._stem(V(u + x, soil, mid + 0.05), lip.clone().add(V(0, 0.03, -0.02)), lip, 0.007, 0, phase, 0.3)
            const tip = lip.clone().add(V(0.03 * side, -length, 0.006))
            const curve = this._stem(lip, lip.clone().add(V(-0.015 * side, -length * 0.35, 0.03)), tip, 0.0065, amount, phase, 0.3)
            const leaves = Math.round(length / 0.033)
            for (let j = 0; j <= leaves; j++) {
                const t = j / leaves, s = j % 2 ? 1 : -1, last = j === leaves
                this._leaf(lay(curve.getPoint(t), V(last ? 0 : s, last ? -1 : -0.55, 0.25), V(0, 0.35, 1)), 0.058 - 0.012 * t, 0.05 - 0.01 * t,
                    { curl: 0.7, dark: -0.05 + 0.15 * this.random(), sway: amount * t * t, phase })
            }
        }
        // The box's shade on the wall under it.
        const under = new THREE.PlaneGeometry(w * 1.06, 0.13, 8, 4)
        const p = under.attributes.position
        const dark = Array.from({ length: p.count }, (_, i) =>
            0.34 * THREE.MathUtils.smoothstep(p.getY(i), -0.065, 0.065) * (1 - THREE.MathUtils.smoothstep(Math.abs(p.getX(i)), w * 0.4, w * 0.53)))
        this.shade.add(under, this.frame.clone().multiply(at(u, top - h - 0.06, back + 0.006)), (name, x, y, z, i) => [dark[i]])
    }

    /** Cream with a green rim and the portfolio's leaf. The pieces of the
     *  drawing fit into each other on one plane: nothing to fight over depth. */
    _doormat(y) {
        const { n, w, d, r, h } = MAT
        const rounded = (hw, hd, q, steps = 6) => {
            const pts = []
            for (const [sx, sy, from] of [[1, 1, 0], [-1, 1, 1], [-1, -1, 2], [1, -1, 3]]) for (let i = 0; i <= steps; i++) {
                const a = (from + i / steps) * Math.PI / 2
                pts.push(new THREE.Vector2(sx * (hw - q) + Math.cos(a) * q, sy * (hd - q) + Math.sin(a) * q))
            }
            return pts
        }
        const outer = rounded(w / 2 - 0.007, d / 2 - 0.007, r - 0.007), rim = rounded(w / 2 - 0.05, d / 2 - 0.05, r - 0.05)
        const leaf = []
        const scale = d * 0.0062
        for (let i = 0; i < EMBLEM.length; i += 2) leaf.push(new THREE.Vector2(EMBLEM[i] * scale, -EMBLEM[i + 1] * scale))
        const flat = (points, hole) => {
            const shape = new THREE.Shape(points)
            if (hole) shape.holes.push(new THREE.Path(hole))
            return new THREE.ShapeGeometry(shape).rotateX(-Math.PI / 2)
        }
        const top = at(0, y + h, n)
        this._put(flat(outer, rim), top, () => LEAF(0.62))
        this._put(flat(rim, leaf), top, (x) => CREAM(0.3 + 0.2 * Math.abs(x) / w))
        this._put(flat(leaf), top, (x, yy, z) => LEAF(0.5 + 0.25 * z / d))

        // Its thickness: one bevel, one straight side.
        const edge = rounded(w / 2, d / 2, r), pos = [], index = [], N = edge.length
        for (const [ring, up] of [[outer, h], [edge, h - 0.005], [edge, -0.012]]) for (const p of ring) pos.push(p.x, up, -p.y)
        for (let k = 0; k < 2; k++) for (let i = 0; i < N; i++) {
            const a = k * N + i, b = k * N + (i + 1) % N
            index.push(a, a + N, b, b, a + N, b + N)
        }
        const side = new THREE.BufferGeometry()
        side.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
        side.setIndex(index)
        side.computeVertexNormals()
        this._put(side, at(0, y, n), (x, yy) => LEAF(yy > 0 ? 0.7 : 0.95))

        // Its shade on the boards: from its edge outwards.
        const around = rounded(w / 2 + 0.05, d / 2 + 0.05, r + 0.05), soft = [], tri = []
        for (const ring of [rounded(w / 2 - 0.02, d / 2 - 0.02, r - 0.02), around]) for (const p of ring) soft.push(p.x, 0.004, -p.y)
        for (let i = 0; i < N; i++) { const b = (i + 1) % N; tri.push(i, i + N, b, b, i + N, b + N) }
        const halo = new THREE.BufferGeometry()
        halo.setAttribute('position', new THREE.Float32BufferAttribute(soft, 3))
        halo.setIndex(tri)
        halo.computeVertexNormals()
        this.shade.add(halo, this.frame.clone().multiply(at(0, y, n)), (name, x, yy, z, i) => [i < N ? 0.4 : 0])
    }

    _contactDisc(u, y, n, reach) {
        const disc = new THREE.RingGeometry(0.001, reach, 22, 5).rotateX(-Math.PI / 2)
        const p = disc.attributes.position
        const dark = Array.from({ length: p.count }, (_, i) =>
            0.62 * (1 - THREE.MathUtils.smoothstep(Math.hypot(p.getX(i), p.getZ(i)) / reach, 0.38, 1)))
        this.shade.add(disc, this.frame.clone().multiply(at(u, y + 0.004, n)), (name, x, yy, z, i) => [dark[i]])
    }

    // ── Materials ───────────────────────────────────────────────────────────

    _material(map) {
        const material = createStylizedPropNodeMaterial({ map, side: THREE.DoubleSide })
        material.name = 'HousePlants'
        const tint = attribute('tint', 'vec4')
        const base = vec4(material.outputNode)
        const warm = varying(tint.w.mul(this.uGlow))
        material.outputNode = vec4(base.rgb.mul(varying(tint.rgb)).mul(vec3(2.1, 1.25, 0.45).mul(warm).add(1)), base.a)

        const sway = attribute('sway', 'vec2')
        const t = time.mul(1.5).add(sway.y)
        const gust = sin(time.mul(0.37).add(sway.y.mul(0.15))).mul(0.35).add(0.75)
        const side = sin(t).add(sin(t.mul(2.3)).mul(0.25)).mul(gust).mul(sway.x)
        const out = sin(t.mul(0.8).add(1.3)).mul(0.5).mul(gust).mul(sway.x)
        const c = Math.SQRT1_2
        material.positionNode = positionLocal.add(vec3(side.add(out).mul(c), 0, out.sub(side).mul(c)))
        return material
    }

    _contactMaterial() {
        const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false })
        material.name = 'HousePlantsContact'
        material.colorNode = vec4(0.05, 0.018, 0.012, attribute('dark', 'float'))
        material.polygonOffset = true
        material.polygonOffsetFactor = -1
        material.polygonOffsetUnits = -2
        ignoreAO(material)
        return material
    }

    // ── World ───────────────────────────────────────────────────────────────

    update() {
        if (!this.ready) { this._build(); return }
        this.uGlow.value = this.experience.world?.environment?.windowFactor ?? 0
    }

    destroy() {
        for (const mesh of [this.mesh, this.contact]) {
            mesh?.removeFromParent()
            mesh?.geometry.dispose()
            mesh?.material.dispose()
        }
    }
}
