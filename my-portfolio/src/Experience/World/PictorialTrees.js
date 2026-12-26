import * as THREE from 'three'
import {
    Fn, attribute, uniform, vec2, vec3, float, floor, mod, texture, smoothstep, dot, clamp, mix, max,
    normalize, cameraViewMatrix, cameraPosition, positionGeometry, positionLocal,
    screenUV, screenSize, mx_noise_float, step, sin, cos, fract, varying,
} from 'three/tsl'
import { screenCoordinate } from 'three/tsl'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import Experience from '../Experience.js'
import { RAMPS, RAMP_NAMES, SHAPES, buildShape, treeLod, rng, TREE_SIZE, BUSH_SIZE } from './scene/TreeShapes.js'
import { applyDefaultLighting, applyCardLighting } from './scene/DefaultLighting.js'
import { propSunDirection } from './scene/StylizedPropMaterial.js'
import { dayNightLitTint } from './DayNight.js'
import { REAL_SHADOWS_SUPPORTED } from '../Utils/DeviceCaps.js'
import { excludeFromAO } from './aoMask.js'
import { SHADOW_ONLY_LAYER } from '../Renderer.js'

/**
 * PictorialTrees — the island's trees and bushes, after arbol_pictorico.blend.
 *
 * Every tree stands where the Blender references put the old ones (same
 * positions and headings; trunk colliders and blob shadows sized to the new
 * trees, see TREE_SIZE), plus the spots in extra-tree-spots.json: a
 * companion next to about half of them (groves whose crowns touch), a double
 * row outside the north wall (the backdrop behind the house) and clusters
 * of 1-3 bushes round the foot of the trees. Those were placed once, off
 * line, on grass only and clear of paths, water and every collider.
 * The colour family comes from WHERE a tree stands (zoneAt): large patches
 * of autumn among the green woods, instead of the old types' mix, which
 * spotted green and orange tree by tree. Within a zone, neighbours tend to
 * share a shape (groves). Bushes have no colliders.
 *
 * Cost: the leaves go by small CELLS (LEAF_CELL) and the rest by CHUNKS of
 * the island (48 m), whatever the number of shapes in them:
 *   - leaves: ONE instanced quad a cell, one instance per leaf, turned to the
 *     camera in the vertex shader. There are ~120k of them, half a million
 *     vertices: in 48 m chunks nearly all were processed every frame, seen or
 *     not, and that alone was half of a phone's frame. Small cells let the
 *     frustum drop them, and far cells draw fewer, bigger ones (treeLod().far);
 *   - trunks: one merged static mesh;
 *   - shadow casters: one merged mesh of the crown volumes, shadow pass only
 *     (cards in the shadow map are squares -- see Foliage history);
 * plus one instanced mesh for all the fruit. Chunks keep their real bounding
 * spheres, so frustum and horizon culling skip the ones out of view.
 *
 * Lighting: leaves and bark are Lambert node materials through
 * applyDefaultLighting (CLAUDE.md "una sola luz"). On top, the leaves keep the
 * blend's painterly ramp: how much a leaf faces the sun, how far out in the
 * crown and how high it is pick its colour from a one-hue ramp.
 */

const CHUNK = 48
const LEAF_CELL = 16
const LOD_SOFT = 0.12        // share of the strokes shrinking away at any one distance
const VARIANTS = 6
// See-through (see _buildMaterials / _updateSeeThrough)
const SEE_RADIUS = 1.0       // m around the character's body centre
const SEE_IN = 0.12          // s, time constant opening the hole
const SEE_OUT = 0.3          // s, closing it
const _seeP = new THREE.Vector3(), _seeD = new THREE.Vector3(), _seeF = new THREE.Vector3()

// Which shapes grow where: [shape, ramps, weight]; each tree takes one of
// the ramps (one hue per crown, see RAMPS). Several greens -- and several
// autumn hues -- per zone, plus a few accents from the other zone (ACCENT):
// with one ramp per shape, a patch of woods was one flat colour.
// Old = the 5 special spots (hearts).
const ZONES = {
    verde: [['bola', ['hoja', 'lima', 'oliva', 'seto'], 30], ['frutal', ['hoja', 'lima'], 12], ['cubo', ['seto', 'pino', 'oliva'], 20],
            ['pagoda', ['pino', 'seto'], 18], ['columna', ['seto', 'pino', 'oliva'], 20]],
    otono: [['bola', ['naranja', 'rojo', 'ambar'], 30], ['frutal', ['dorado', 'ambar'], 12], ['cubo', ['naranja', 'rojo'], 16],
            ['cubos', ['dorado', 'ambar'], 14], ['columna', ['naranja', 'rojo', 'dorado'], 12], ['pagoda', ['naranja', 'ambar'], 16]],
    especial: [['corazon', ['rosa'], 1]],
}
const BUSHES = {
    verde: [['caja', ['seto', 'oliva'], 3], ['barril', ['seto', 'pino'], 2], ['dado', ['hoja', 'lima'], 2], ['bolita', ['hoja', 'lima', 'oliva'], 2]],
    otono: [['caja', ['naranja', 'rojo'], 3], ['barril', ['dorado', 'ambar'], 2], ['dado', ['dorado', 'ambar'], 2], ['bolita', ['naranja', 'rojo'], 2]],
}
const ACCENT = { verde: ['naranja', 'ambar', 'dorado'], otono: ['hoja', 'lima', 'seto'] }
const ACCENT_CHANCE = 0.1
/** The ramp of one plant: one of its entry's, or now and then an accent. */
function pickRamp(zone, ramps, r1, r2) {
    const accent = ACCENT[zone]
    if (accent && r1 < ACCENT_CHANCE) return accent[Math.floor(r2 * accent.length) % accent.length]
    return ramps[Math.floor(r2 * ramps.length) % ramps.length]
}
// Autumn patches: smooth value noise over the island, autumn above this.
const AUTUMN_CELL = 13       // m, size of the noise cells
const AUTUMN_ABOVE = 0.59    // ~40 % of the trees
const BACKDROP_SCALE = 1.25  // the back row is only seen from afar, over the wall
const BACKDROP_DENSITY = 0.6 // fewer, bigger strokes: it is never close
// Hand turns for single trees, by trunk position: a heading that shows a
// thin side of the crown where the opening shot looks at it.
// [x, z, extra yaw]
const YAW_NUDGES = [
    [-5.74, -3.28, Math.PI / 2], // columna left of the house: gap at its top from the spawn
]
const yawNudge = (x, z) => YAW_NUDGES.find(([nx, nz]) => Math.abs(nx - x) < 0.3 && Math.abs(nz - z) < 0.3)?.[2] ?? 0
const FRUIT_COLORS = ['#e8463c', '#f05a3a', '#d93a3f']
// Bark: four flat tones, groove to ridge. Narrow on purpose -- the sun already
// darkens the far side, and with a near-black groove tone (the blend's, and
// the first version's #4f3828) the trunk was cut into hard dark patches.
const BARKS = {
    marron:  ['#7d5b43', '#8d6a4e', '#a37f5e', '#bf9a75'],
    canela:  ['#96573c', '#a86748', '#bd7c59', '#d39a75'], // reddish pine
    gris:    ['#7e736a', '#8e8379', '#a2978b', '#bbb0a2'],
    abedul:  ['#b3a48f', '#c6b8a3', '#d8ccb8', '#e8dfce'], // pale birch
    ciruela: ['#85595c', '#966a6c', '#ad8180', '#c69e98'], // the hearts
}
const BARK_NAMES = Object.keys(BARKS)
// Which crowns may stand on another bark than the brown: ramp → [bark, chance]
// (about one tree in five).
const BARK_BY_RAMP = {
    rosa: ['ciruela', 1], dorado: ['abedul', 0.6], lima: ['abedul', 0.3],
    pino: ['canela', 0.5], ambar: ['canela', 0.25], rojo: ['gris', 0.35], oliva: ['gris', 0.35],
}
/** The bark row of one tree, by its crown's ramp and a random. */
function pickBark(ramp, r) {
    const [bark, chance] = BARK_BY_RAMP[ramp] ?? ['marron', 0]
    return BARK_NAMES.indexOf(r < chance ? bark : 'marron')
}

function pickWeighted(list, r) {
    const total = list.reduce((a, e) => a + e[2], 0)
    let x = r * total
    for (const e of list) { if ((x -= e[2]) <= 0) return e }
    return list[list.length - 1]
}
const hash2 = (x, z) => {
    const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453
    return s - Math.floor(s)
}

/** 0..1, smooth over ~AUTUMN_CELL m: two octaves of value noise. */
function patchNoise(x, z) {
    const oct = (cell, sx, sz) => {
        const u = x / cell + sx, v = z / cell + sz
        const i = Math.floor(u), j = Math.floor(v)
        let fu = u - i, fv = v - j
        fu = fu * fu * (3 - 2 * fu); fv = fv * fv * (3 - 2 * fv)
        const a = hash2(i, j), b = hash2(i + 1, j), c = hash2(i, j + 1), d = hash2(i + 1, j + 1)
        return a + (b - a) * fu + (c - a) * fv + (a - b - c + d) * fu * fv
    }
    return oct(AUTUMN_CELL, 0.37, 0.71) * 0.72 + oct(AUTUMN_CELL * 0.45, 5.1, 2.3) * 0.28
}
const zoneAt = (x, z) => (patchNoise(x, z) > AUTUMN_ABOVE ? 'otono' : 'verde')

function buildRampTexture() {
    const W = 128
    const data = new Uint8Array(W * RAMP_NAMES.length * 4)
    const c = new THREE.Color()
    RAMP_NAMES.forEach((name, row) => {
        // Interpolated in sRGB like a painter would mix; stored as sRGB.
        const stops = RAMPS[name].map(([p, hex]) => [p, new THREE.Color().setHex(parseInt(hex.slice(1), 16), THREE.LinearSRGBColorSpace)])
        for (let x = 0; x < W; x++) {
            const f = x / (W - 1)
            let i = 0
            while (i < stops.length - 1 && f > stops[i + 1][0]) i++
            if (f <= stops[0][0]) c.copy(stops[0][1])
            else if (i >= stops.length - 1) c.copy(stops[stops.length - 1][1])
            else c.copy(stops[i][1]).lerp(stops[i + 1][1], (f - stops[i][0]) / (stops[i + 1][0] - stops[i][0]))
            const k = (row * W + x) * 4
            data[k] = c.r * 255; data[k + 1] = c.g * 255; data[k + 2] = c.b * 255; data[k + 3] = 255
        }
    })
    const t = new THREE.DataTexture(data, W, RAMP_NAMES.length)
    t.colorSpace = THREE.SRGBColorSpace
    t.magFilter = THREE.LinearFilter
    t.minFilter = THREE.LinearFilter
    t.needsUpdate = true
    return t
}

/** One row per bark, its four tones side by side (nearest: they are flat). */
function buildBarkTexture() {
    const data = new Uint8Array(BARK_NAMES.flatMap((name) => BARKS[name].flatMap((hex) => {
        const v = parseInt(hex.slice(1), 16)
        return [v >> 16, (v >> 8) & 255, v & 255, 255]
    })))
    const t = new THREE.DataTexture(data, 4, BARK_NAMES.length)
    t.colorSpace = THREE.SRGBColorSpace
    t.needsUpdate = true
    return t
}

export default class PictorialTrees {
    /**
     * @param {object} o
     * @param {{verde: THREE.Object3D[], otono: THREE.Object3D[], especial: THREE.Object3D[]}} o.zones
     * @param {{groves: number[][], backdrop: number[][], bushes: number[][]}} [o.extra]
     *        [x, y, z, yaw] each (extra-tree-spots.json)
     */
    constructor({ zones, extra }) {
        this.experience = new Experience()
        this.scene = this.experience.scene
        this.time = this.experience.time
        this.debug = this.experience.debug
        this.physics = this.experience.world.physics
        this.lod = treeLod(this.experience.quality)

        this.uniforms = {
            time: uniform(0),
            sunGain: uniform(0.42),   // how much facing the sun moves a leaf along its ramp
            curlLight: uniform(0.15), // the loose curls: how much further up the ramp they sit
            leafGain: uniform(1.3),   // albedo scale after the ramp (Lambert takes ~1/π of it back)
            windStrength: uniform(0.03),
            // Distance, from/to in metres, and the share of strokes kept at the far end
            lod: uniform(new THREE.Vector3(...this.lod.far)),
            shadowOffset: uniform(1.4),
            crownShade: uniform(1),   // crown-scale gradient: cool dark underside, sunlit top
            // See-through: where the character is on screen (screenUV), the
            // hole's radius (screen heights), how open it is (0..1, eased),
            // and his depth along the view.
            seeCenter: uniform(new THREE.Vector2(0.5, 0.5)),
            seeRadius: uniform(0.15),
            seeAmount: uniform(0),
            seeDepth: uniform(8),
            seeForward: uniform(new THREE.Vector3(0, 0, -1)),
        }
        this.seeThroughMultiplier = 1

        this._templates = new Map()
        this.chunks = new Map()
        this.cells = new Map()
        this.fruit = []

        this._placeTrees(zones, extra)
        this._placeBushes(extra)
        this._buildMaterials()
        this._buildMeshes()
        this._buildColliders()

        // What World and Camera expect of `world.trees`: references (blob
        // shadows), colliders (ground rays, orbit camera) and update().
        this.groups = [
            { name: 'Árboles', references: this.treeRefs, colliders: this.treeColliders, shadowRadius: 1.05 * TREE_SIZE, update: () => this.update() },
            { name: 'Arbustos', references: this.bushRefs, colliders: this.bushColliders, shadowRadius: 0.62 * BUSH_SIZE, update: () => {} },
        ]

        // A quality switch rebuilds the leaves and trunks at the new density
        // (positions, colliders and blob shadows stay as they are).
        this._args = { zones, extra }
        this.experience.quality?.on?.('change', () => this._rebuildForQuality())

        if (this.debug.active) this._setDebug()
    }

    _rebuildForQuality() {
        const lod = treeLod(this.experience.quality)
        if (JSON.stringify(lod) === JSON.stringify(this.lod)) return
        this.lod = lod
        this.uniforms.lod.value.set(...lod.far)
        for (const m of this.meshes) { this.scene.remove(m); m.geometry.dispose() }
        const keep = [this.treeRefs, this.bushRefs]
        this._templates.clear()
        this.chunks.clear()
        this.cells.clear()
        this.fruit = []
        // Same seeds, same places: only the detail changes.
        this._placeTrees(this._args.zones, this._args.extra)
        this._placeBushes(this._args.extra)
        this._buildMeshes()
        ;[this.treeRefs, this.bushRefs] = keep
    }

    _template(shape, variant, far = false) {
        const key = `${shape}:${variant}${far ? ':far' : ''}`
        let t = this._templates.get(key)
        if (!t) {
            const lod = far ? { ...this.lod, density: this.lod.density * BACKDROP_DENSITY } : this.lod
            t = buildShape(shape, variant + 1 + Object.keys(SHAPES).indexOf(shape) * 17, lod)
            this._templates.set(key, t)
        }
        return t
    }

    _chunk(x, z) {
        const key = `${Math.floor(x / CHUNK)},${Math.floor(z / CHUNK)}`
        let c = this.chunks.get(key)
        if (!c) {
            c = {
                key,
                trunk: { pos: [], nor: [], hebra: [], idx: [] },    // hebra: strand random, bark row
                proxies: [],
                min: new THREE.Vector3(Infinity, Infinity, Infinity),
                max: new THREE.Vector3(-Infinity, -Infinity, -Infinity),
            }
            this.chunks.set(key, c)
        }
        return c
    }

    _cell(x, z) {
        const key = `${Math.floor(x / LEAF_CELL)},${Math.floor(z / LEAF_CELL)}`
        let c = this.cells.get(key)
        if (!c) {
            c = {
                key,
                leaves: [],     // { center, data, n (w: rank), roll (roll, ramp row, tone, alto) }
                min: new THREE.Vector3(Infinity, Infinity, Infinity),
                max: new THREE.Vector3(-Infinity, -Infinity, -Infinity),
            }
            this.cells.set(key, c)
        }
        return c
    }

    /** One plant: a template turned to `yaw`, scaled and moved to `pos`. */
    _add(shape, ramp, pos, yaw, scale, seed, far = false) {
        const rand = rng(seed)
        const t = this._template(shape, Math.floor(rand() * VARIANTS), far)
        const c = this._chunk(pos.x, pos.z)
        const cs = Math.cos(yaw), sn = Math.sin(yaw)
        const rampRow = RAMP_NAMES.indexOf(ramp)
        const tone = rand()
        const cell = this._cell(pos.x, pos.z)
        for (const l of t.leaves) {
            const x = l.p[0] * scale, y = l.p[1] * scale, z = l.p[2] * scale
            const wx = pos.x + x * cs + z * sn, wy = pos.y + y, wz = pos.z - x * sn + z * cs
            cell.leaves.push({
                center: [wx, wy, wz],
                data: [l.rnd, l.centro, l.abajo, l.size * scale],
                n: [l.n[0] * cs + l.n[2] * sn, l.n[1], -l.n[0] * sn + l.n[2] * cs, l.rank],
                roll: [l.roll, rampRow, tone, l.alto],
            })
        }
        // Crown cylinder in the world: chunk bounds and the see-through test.
        const K = t.crown
        const kx = pos.x + (K.x * cs + K.z * sn) * scale, kz = pos.z + (-K.x * sn + K.z * cs) * scale
        const kr = K.r * scale
        this._crowns.push({ x: kx, z: kz, r: kr, y0: pos.y + K.y0 * scale, y1: pos.y + K.y1 * scale })
        const r = Math.max(kr + Math.hypot(kx - pos.x, kz - pos.z), 0.6 * scale) + 0.1
        for (const o of [c, cell]) {
            o.min.min({ x: pos.x - r, y: pos.y - 0.2, z: pos.z - r })
            o.max.max({ x: pos.x + r, y: pos.y + t.top * scale + 0.3, z: pos.z + r })
        }

        const T = t.trunk, G = c.trunk
        if (T.idx.length) {
            const base = G.pos.length / 3
            for (let i = 0; i < T.pos.length; i += 3) {
                const x = T.pos[i] * scale, y = T.pos[i + 1] * scale, z = T.pos[i + 2] * scale
                G.pos.push(pos.x + x * cs + z * sn, pos.y + y, pos.z - x * sn + z * cs)
                const nx = T.nor[i], ny = T.nor[i + 1], nz = T.nor[i + 2]
                G.nor.push(nx * cs + nz * sn, ny, -nx * sn + nz * cs)
            }
            const bark = pickBark(ramp, hash2(pos.x * 2.9, pos.z * 1.7))
            for (const h of T.hebra) G.hebra.push(h, bark)
            for (const i of T.idx) G.idx.push(base + i)
        }

        for (const b of t.proxy) c.proxies.push({ ...b, pos, yaw, scale })

        for (const f of t.fruit) {
            const x = f.p[0] * scale, y = f.p[1] * scale, z = f.p[2] * scale
            this.fruit.push({
                p: new THREE.Vector3(pos.x + x * cs + z * sn, pos.y + y, pos.z - x * sn + z * cs),
                r: f.r * scale, color: FRUIT_COLORS[Math.floor(rand() * FRUIT_COLORS.length)],
            })
        }
    }

    _placeTrees(zones, extra) {
        this.treeRefs = []
        this._crowns = []
        this._treeSpots = []
        const _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3()
        // The groves' trees become references like the Blender ones (trunk
        // collider, blob shadow, orbit camera); the back row does not: it
        // stands outside the wall, out of reach.
        const groves = (extra?.groves ?? []).map(([x, y, z, yaw]) => {
            const ref = new THREE.Object3D()
            ref.position.set(x, y - 0.08, z)
            ref.rotation.y = yaw
            ref.updateMatrixWorld(true)
            return ref
        })
        for (const [kind, refs] of [...Object.entries(zones), ['grove', groves]]) {
            refs.forEach((ref, i) => {
                ref.updateWorldMatrix(true, false)
                ref.matrixWorld.decompose(_p, _q, _s)
                // Any heading: the references' came in runs of near-equal
                // angles, and neighbours of one shape read as copies.
                const yaw = hash2(_p.x * 3.1 + i, _p.z * 2.7) * Math.PI * 2 + yawNudge(_p.x, _p.z)
                const zone = kind === 'especial' ? kind : zoneAt(_p.x, _p.z)
                const list = ZONES[zone]
                if (kind === 'grove') i += 1000
                // Groves: 65 % of trees take their 9 m cell's shape.
                const cell = hash2(Math.floor(_p.x / 9), Math.floor(_p.z / 9))
                const own = hash2(_p.x * 0.73 + i, _p.z * 1.31)
                const [shape, ramps] = pickWeighted(list, own < 0.65 ? cell : hash2(_p.z, _p.x + i))
                const ramp = kind === 'especial' ? ramps[0] : pickRamp(zone, ramps, hash2(_p.x * 1.9, _p.z * 0.7 + i), hash2(_p.z * 2.3 + i, _p.x))
                const scale = _s.x * (0.92 + hash2(i, _p.x) * 0.16)
                this._add(shape, ramp, _p.clone(), yaw, scale, (i + 1) * 9973 + zone.length)
                this.treeRefs.push(ref)
                this._treeSpots.push({ x: _p.x, y: _p.y, z: _p.z, zone, shape })
            })
        }
        // The back row: round crowns only (a wall of topiary reads as a
        // hedge), a size up, sparser strokes.
        ;(extra?.backdrop ?? []).forEach(([x, y, z, yaw], i) => {
            const zone = zoneAt(x, z)
            const list = ZONES[zone].filter(([shape]) => shape === 'bola' || shape === 'frutal' || shape === 'columna')
            const [shape, ramps] = pickWeighted(list, hash2(x * 0.61, z + i))
            const ramp = pickRamp(zone, ramps, hash2(x * 1.3 + i, z), hash2(z * 0.8, x + i))
            const scale = BACKDROP_SCALE * (0.88 + hash2(i, x) * 0.24)
            this._add(shape, ramp, new THREE.Vector3(x, y - 0.08, z), yaw, scale, (i + 1) * 7717 + 3, true)
        })
    }

    /**
     * Clusters of 1-3 bushes round the foot of the trees (extra-tree-spots
     * .json): the mid-ground between the grass and the crowns. Their colour
     * follows the zone like the trees'.
     */
    _placeBushes(extra) {
        this.bushRefs = []
        ;(extra?.bushes ?? []).forEach(([x, y, z, yaw], i) => {
            const zone = zoneAt(x, z)
            const [shape, ramps] = pickWeighted(BUSHES[zone], hash2(x * 1.7 + i, z * 0.9))
            const ramp = pickRamp(zone, ramps, hash2(x + i, z * 1.7), hash2(z * 1.1 + i, x * 0.6))
            const pos = new THREE.Vector3(x, y - 0.06, z)
            // 0.75-0.95: up to ~0.5 m, half the character (at 1.2 some
            // reached his chest)
            this._add(shape, ramp, pos, yaw, 0.75 + hash2(z, x + i) * 0.2, (i + 1) * 4243 + 7)
            const ref = new THREE.Object3D()
            ref.position.copy(pos)
            ref.updateMatrixWorld(true)
            this.bushRefs.push(ref)
        })
    }

    _buildMaterials() {
        const U = this.uniforms
        const res = this.experience.resources.items
        const atlas = res.treeLeafAtlas
        const rampTex = buildRampTexture()
        this.rampTexture = rampTex

        // ── Leaves ──
        const data = attribute('iData', 'vec4')     // rnd (>= 1: a loose curl), centro, abajo, size
        const curl = step(1, data.x)
        const rnd = data.x.sub(curl)
        const roll = attribute('iRoll', 'vec4')     // roll, ramp row, tree tone, alto (crown 0 bottom → 1 top)
        const center = attribute('iCenter', 'vec3')
        const iN = attribute('iN', 'vec4')          // normal, rank (see treeLod().far)
        const nrad = iN.xyz

        const m = new THREE.MeshLambertNodeMaterial()
        m.name = 'PictorialLeaves'

        m.positionNode = Fn(() => {
            const t = U.time
            // Wind: the card drifts a little (more at the top) and rocks.
            const top = float(1.2).sub(data.z)
            const sway = vec3(sin(t.mul(1.7).add(center.x.mul(0.35)).add(center.z.mul(0.25))), 0,
                cos(t.mul(1.3).add(center.x.mul(0.21)).sub(center.z.mul(0.33)))).mul(U.windStrength.mul(top))
            const a = roll.x.add(sin(t.mul(2.3).add(data.x.mul(40))).mul(0.12))
            const cs = cos(a), sn = sin(a)
            const q = positionGeometry.xy
            const rx = q.x.mul(cs).sub(q.y.mul(sn)), ry = q.x.mul(sn).add(q.y.mul(cs))
            const right = vec3(cameraViewMatrix[0].x, cameraViewMatrix[1].x, cameraViewMatrix[2].x)
            const up = vec3(cameraViewMatrix[0].y, cameraViewMatrix[1].y, cameraViewMatrix[2].y)
            // Far away, the last strokes of the ranking shrink to nothing and
            // the others grow to cover for them. By distance, continuously:
            // nothing pops. _updateLod draws only the ones that can be alive.
            const keep = mix(1, U.lod.z, smoothstep(U.lod.x, U.lod.y, center.sub(cameraPosition).length()))
            const alive = keep.mul(1 + LOD_SOFT).sub(iN.w).div(LOD_SOFT).clamp(0, 1)
            const size = data.w.mul(alive).div(keep.sqrt())
            return center.add(sway).add(right.mul(rx).add(up.mul(ry)).mul(size))
        })()

        // Everything about a leaf but its outline is ONE value: colour and
        // light are worked out per vertex (applyCardLighting) and the fragment
        // keeps the stroke, the shadow and the see-through window. The cards
        // overlap several deep; per pixel, they were half of a phone's frame.
        const N = normalize(nrad)
        // Colour: the blend's ramp lookup, lit by the scene's own sun. Depth in
        // the crown (centro) and height (abajo) only nudge it: Lambert already
        // darkens the side away from the sun, and at the blend's weights
        // (0.3 + 0.7·centro, 0.5 + 0.5·top) a third of the leaves landed on
        // the ramp's darkest stop.
        const light = clamp(dot(N, propSunDirection).mul(U.sunGain).add(0.5), 0, 1)
        const f = light.mul(data.y.mul(0.25).add(0.75))
            .mul(float(1).sub(data.z).mul(0.2).add(0.8))
            .add(rnd.sub(0.5).mul(0.1))
            .add(roll.z.sub(0.5).mul(0.12))
        // Crown-scale volume on top: the whole crown darkens toward its
        // underside and cools (blue-green, never black), and the top catches
        // a little more sun. Per blob, Lambert and `abajo` already shade each
        // clump; this is the big light/dark split of the old blob trees that
        // made a crown read as one mass from afar.
        const alto = roll.w
        // A curl is a line of light: its own crown's ramp, further up, or it
        // would be lost on strokes of its same colour.
        const ff = f.sub(float(1).sub(alto).mul(U.crownShade.mul(0.25))).add(curl.mul(U.curlLight))
        const ramp = texture(rampTex, vec2(clamp(ff, 0.02, 0.98), roll.y.add(0.5).div(RAMP_NAMES.length))).level(0).rgb
        const under = smoothstep(0.55, 0.0, alto).mul(U.crownShade)
        const shade = mix(vec3(1), vec3(0.7, 0.8, 0.93), under)
        const lift = alto.mul(alto).mul(light).mul(U.crownShade.mul(0.16)).add(1)
        // Per plant, a slight warm/cool and light/dark shift from its tone:
        // two crowns of one ramp side by side are never quite the same.
        const tw = roll.z.sub(0.5).mul(2)
        const tint = vec3(1).add(vec3(0.07, 0.025, -0.08).mul(tw)).mul(fract(roll.z.mul(7.31)).sub(0.5).mul(0.12).add(1))
        const albedo = ramp.mul(shade).mul(lift).mul(tint).mul(U.leafGain).mul(dayNightLitTint)

        // Alpha: one of the 24 brush strokes, picked by the leaf's random, or
        // for the loose curls one of the 6 of the top row (6×5 atlas).
        const cell = mix(floor(rnd.mul(24)), floor(rnd.mul(6)).add(24), curl)
        const leafUv = positionGeometry.xy.add(0.5)
        const auv = varying(vec2(leafUv.x.add(mod(cell, 6)).div(6), leafUv.y.add(floor(cell.div(6))).div(5)))
        const stroke = smoothstep(0.4, 0.6, texture(atlas, auv).r)
        // See-through: a round window on the character, cut only in the
        // leaves standing in front of him. Whole crown in front -> its strokes
        // inside the circle go; the rim is a 4×4 ordered dither (the Animal
        // Crossing camera fade), so the edge is soft without blending. Each
        // stroke nudges the radius by its own random so the rim follows the
        // brushwork instead of a compass line. Depth is the stroke's CENTRE,
        // so a card is never split by the test, and it ramps over ~0.8 m:
        // nothing pops as the camera swings. seeAmount eases the window in
        // and out (see _updateSeeThrough), and is 0 while no crown is in the
        // way, so the trees are left alone.
        const toChar = screenUV.sub(U.seeCenter).mul(vec2(screenSize.x.div(screenSize.y), 1))
        const rim = toChar.length().div(U.seeRadius.mul(U.seeAmount.mul(0.35).add(0.65)))
            .add(varying(rnd.sub(0.5).mul(0.16)))
        const inFront = varying(smoothstep(0.25, 1.05, U.seeDepth.sub(dot(center.sub(cameraPosition), U.seeForward))).mul(U.seeAmount))
        const cut = float(1).sub(smoothstep(0.7, 1.0, rim)).mul(inFront)
        const px = floor(screenCoordinate.xy)
        const b2 = (q) => q.x.mul(2).add(q.y.mul(3)).sub(q.x.mul(q.y).mul(4))
        const bayer = b2(mod(px, 2)).mul(4).add(b2(mod(floor(px.mul(0.5)), 2))).add(0.5).div(16)
        m.opacityNode = stroke.mul(step(cut, bayer))
        m.alphaTest = 0.5
        // Lit as what they are, cards FACING THE CAMERA: the crown's volume is
        // already in the ramp (which does read N) and in crownShade. With N
        // here too it was counted twice, and the shaded side went much darker.
        const facing = vec3(cameraViewMatrix[0].z, cameraViewMatrix[1].z, cameraViewMatrix[2].z)
        applyCardLighting(m, { albedo, normal: facing, position: center })
        // Cards and screen-space AO do not mix (see aoMask.js).
        excludeFromAO(m)
        if (REAL_SHADOWS_SUPPORTED) {
            // Sample the shadow a little toward the sun: the crown's own
            // caster volume would otherwise shade every leaf inside it.
            m.receivedShadowPositionNode = positionLocal.add(propSunDirection.mul(U.shadowOffset))
        }
        this.leafMaterial = m

        // ── Bark: four flat tones on noise (BARKS), lit like everything else ──
        const b = new THREE.MeshLambertNodeMaterial()
        b.name = 'PictorialBark'
        // positionGeometry, not positionLocal: CurvedWorld lowers positionLocal
        // by the drop around the PLAYER, and that varying reaches the fragment
        // stage, so the noise slid up and down the trunk as they walked.
        const hebra = attribute('hebra', 'vec2')    // strand random, bark row
        const n = mx_noise_float(positionGeometry.mul(vec3(9, 1.5, 9))).mul(0.5).add(0.5)
        const bf = n.sub(0.5).mul(0.8).add(0.62).add(hebra.x.sub(0.5).mul(0.12))
        const tono = step(0.4, bf).add(step(0.62, bf)).add(step(0.86, bf))
        this.barkTexture = buildBarkTexture()
        const bc = texture(this.barkTexture, vec2(tono.add(0.5).div(4), hebra.y.add(0.5).div(BARK_NAMES.length))).level(0).rgb
        b.colorNode = bc.mul(1.35).mul(dayNightLitTint)
        applyDefaultLighting(b)
        // GTAO reads the gaps between the braided strands as deep creases and
        // paints them black: the trunk came out as dark stripes. The bark's
        // own ramp already carries the grooves.
        excludeFromAO(b)
        this.barkMaterial = b

        // ── Fruit ──
        const fm = new THREE.MeshLambertNodeMaterial()
        fm.name = 'PictorialFruit'
        fm.colorNode = vec3(1).mul(dayNightLitTint) // × instanceColor
        applyDefaultLighting(fm)
        this.fruitMaterial = fm

        // Shadow casters: never seen, the shadow pass swaps its own material in.
        this.proxyMaterial = new THREE.MeshBasicNodeMaterial({ colorWrite: false })
    }

    _proxyGeometry(p) {
        let g
        if (p.type === 'box') g = new THREE.BoxGeometry(2, 2, 2)
        else if (p.type === 'cyl') g = new THREE.CylinderGeometry(1, 1, 2, 10)
        else if (p.type === 'cone') g = new THREE.ConeGeometry(1, 1, 10).translate(0, 0.5, 0)
        else g = new THREE.IcosahedronGeometry(1, 1)
        g = g.index ? g.toNonIndexed() : g
        for (const k of Object.keys(g.attributes)) if (k !== 'position') g.deleteAttribute(k)
        const k = p.scale
        const m = new THREE.Matrix4()
            .makeTranslation(p.pos.x, p.pos.y, p.pos.z)
            .multiply(new THREE.Matrix4().makeRotationY(p.yaw))
            .multiply(new THREE.Matrix4().makeTranslation(p.c[0] * k, p.c[1] * k, p.c[2] * k))
            .multiply(new THREE.Matrix4().makeRotationY(p.rotY))
            .multiply(new THREE.Matrix4().makeScale(p.r[0] * k * 0.95, p.r[1] * k * 0.95, p.r[2] * k * 0.95))
        return g.applyMatrix4(m)
    }

    _buildMeshes() {
        this.meshes = []
        const quad = new THREE.PlaneGeometry(1, 1)
        quad.deleteAttribute('uv')
        quad.deleteAttribute('normal')
        let leafCount = 0, trunkTris = 0

        this.leafCells = []
        for (const c of this.cells.values()) {
            // Ranked, so a far cell simply draws the first ones.
            const L = c.leaves.sort((a, b) => a.n[3] - b.n[3])
            const pack = (k, size) => {
                const a = new Float32Array(L.length * size)
                L.forEach((l, i) => a.set(l[k], i * size))
                return new THREE.InstancedBufferAttribute(a, size)
            }
            // A plain Mesh drawing an instanced geometry: no instanceMatrix
            // (16 floats a leaf for nothing -- a leaf's place is iCenter).
            const g = new THREE.InstancedBufferGeometry()
            g.instanceCount = L.length
            g.index = quad.index
            g.setAttribute('position', quad.getAttribute('position'))
            g.setAttribute('iCenter', pack('center', 3))
            g.setAttribute('iData', pack('data', 4))
            g.setAttribute('iN', pack('n', 4))
            g.setAttribute('iRoll', pack('roll', 4))
            const box = new THREE.Box3(c.min, c.max)
            g.boundingSphere = box.getBoundingSphere(new THREE.Sphere()) // the cell's, by hand
            const mesh = new THREE.Mesh(g, this.leafMaterial)
            mesh.receiveShadow = true
            mesh.castShadow = false
            mesh.name = `PictorialLeaves_${c.key}`
            this.scene.add(mesh)
            this.meshes.push(mesh)
            this.leafCells.push({ geometry: g, box, count: L.length })
            leafCount += L.length
            c.leaves = null
        }

        for (const c of this.chunks.values()) {
            const sphere = new THREE.Sphere()
            new THREE.Box3(c.min, c.max).getBoundingSphere(sphere)

            if (c.trunk.idx.length) {
                const g = new THREE.BufferGeometry()
                g.setAttribute('position', new THREE.Float32BufferAttribute(c.trunk.pos, 3))
                g.setAttribute('normal', new THREE.Float32BufferAttribute(c.trunk.nor, 3))
                g.setAttribute('hebra', new THREE.Float32BufferAttribute(c.trunk.hebra, 2))
                g.setIndex(c.trunk.pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(c.trunk.idx, 1) : new THREE.Uint16BufferAttribute(c.trunk.idx, 1))
                g.boundingSphere = sphere.clone()
                const mesh = new THREE.Mesh(g, this.barkMaterial)
                mesh.castShadow = true
                mesh.receiveShadow = true
                mesh.name = `PictorialTrunks_${c.key}`
                this.scene.add(mesh)
                this.meshes.push(mesh)
                trunkTris += c.trunk.idx.length / 3
            }

            if (REAL_SHADOWS_SUPPORTED && c.proxies.length) {
                const g = mergeGeometries(c.proxies.map((p) => this._proxyGeometry(p)))
                g.boundingSphere = sphere.clone()
                const mesh = new THREE.Mesh(g, this.proxyMaterial)
                mesh.castShadow = true
                mesh.receiveShadow = false
                mesh.layers.set(SHADOW_ONLY_LAYER)
                mesh.name = `PictorialCrownShadow_${c.key}`
                this.scene.add(mesh)
                this.meshes.push(mesh)
            }
        }

        if (this.fruit.length) {
            const g = new THREE.IcosahedronGeometry(1, 1)
            const mesh = new THREE.InstancedMesh(g, this.fruitMaterial, this.fruit.length)
            const m = new THREE.Matrix4(), col = new THREE.Color()
            this.fruit.forEach((f, i) => {
                m.makeScale(f.r, f.r, f.r).setPosition(f.p)
                mesh.setMatrixAt(i, m)
                mesh.setColorAt(i, col.set(f.color))
            })
            mesh.instanceMatrix.needsUpdate = true
            mesh.computeBoundingSphere()
            mesh.castShadow = false
            mesh.receiveShadow = true
            mesh.name = 'PictorialFruit'
            this.scene.add(mesh)
            this.meshes.push(mesh)
        }

        this.stats = { trees: this.treeRefs.length, bushes: this.bushRefs.length, chunks: this.chunks.size, cells: this.cells.size, leaves: leafCount, trunkTris }
        // Build data is not needed any more.
        for (const c of this.chunks.values()) { c.trunk = null; c.proxies = null }
        this._templates.clear()
    }

    _buildColliders() {
        this.treeColliders = []
        this.bushColliders = []
        if (!this.physics?.world || !this.physics.RAPIER) return
        const RAPIER = this.physics.RAPIER
        const make = (ref, halfH, radius, out) => {
            const p = new THREE.Vector3().setFromMatrixPosition(ref.matrixWorld)
            const rigidBody = this.physics.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(p.x, p.y + halfH, p.z))
            const collider = this.physics.world.createCollider(
                RAPIER.ColliderDesc.cylinder(halfH, radius)
                    .setFriction(0.7)
                    .setRestitution(0.0)
                    .setActiveCollisionTypes(RAPIER.ActiveCollisionTypes.DEFAULT | RAPIER.ActiveCollisionTypes.KINEMATIC_FIXED),
                rigidBody)
            out.push({ rigidBody, collider })
        }
        // Trunks only (a cylinder up to about the crown's top). Bushes have
        // none: the character walks through them, like through tall grass.
        for (const ref of this.treeRefs) make(ref, 2.5 * TREE_SIZE, 0.18 * TREE_SIZE, this.treeColliders)
    }

    update() {
        const U = this.uniforms
        U.time.value = this.time.elapsed * 0.001
        this._updateLod()
        this._updateSeeThrough()
    }

    /** How many strokes each cell draws: the ones its NEAREST point keeps. */
    _updateLod() {
        const eye = this.experience.camera.instance?.position
        if (!eye) return
        const { x: from, y: to, z: far } = this.uniforms.lod.value
        for (const c of this.leafCells) {
            // Same curve as the shader's; a metre short, for the wind and the
            // camera's own move between this and the draw.
            const t = THREE.MathUtils.smoothstep(c.box.distanceToPoint(eye) - 1, from, to)
            const keep = 1 + (far - 1) * t
            c.geometry.instanceCount = Math.min(c.count, Math.ceil(c.count * Math.min(1, keep * (1 + LOD_SOFT))) + 8)
        }
    }

    /**
     * Where the window goes and whether it is open. The window itself is cut
     * in the leaf shader; here: the character's body centre on screen, the
     * radius SEE_RADIUS projects to at his depth, and seeAmount, eased toward
     * 1 while some crown actually stands between the lens and him (the
     * segment lens → body, sampled, against each crown's cylinder grown by
     * the window's radius) and toward 0 otherwise.
     */
    _updateSeeThrough() {
        const U = this.uniforms
        const character = this.experience.world.character
        const camera = this.experience.camera.instance
        if (!character || !camera) { U.seeAmount.value = 0; return }

        const P = _seeP.copy(character.position)
        P.y += 0.05
        camera.getWorldDirection(_seeF)
        const eye = camera.position
        const depth = _seeD.copy(P).sub(eye).dot(_seeF)
        U.seeForward.value.copy(_seeF)
        U.seeDepth.value = depth

        let target = 0
        if (depth > 0.3) {
            const v = _seeD.copy(P).project(camera)
            U.seeCenter.value.set((v.x + 1) * 0.5, (1 - v.y) * 0.5)
            const tanHalf = Math.tan(THREE.MathUtils.degToRad(camera.fov) * 0.5) / (camera.zoom || 1)
            U.seeRadius.value = SEE_RADIUS * this.seeThroughMultiplier / (2 * depth * tanHalf)
            target = this._crownBetween(eye, P) ? 1 : 0
        }
        const dt = Math.min(this.time.delta * 0.001, 0.1)
        const tau = target > U.seeAmount.value ? SEE_IN : SEE_OUT
        U.seeAmount.value += (target - U.seeAmount.value) * (1 - Math.exp(-dt / tau))
        if (U.seeAmount.value < 0.002) U.seeAmount.value = 0
    }

    /** Does any crown cross the segment eye → p (grown by the window)? */
    _crownBetween(eye, p) {
        const dx = p.x - eye.x, dy = p.y - eye.y, dz = p.z - eye.z
        const a = dx * dx + dz * dz
        if (a < 1e-6) return false
        // stop short of him: a crown he stands under is not in the way
        const tMax = Math.max(0, 1 - 0.35 / Math.sqrt(a + dy * dy))
        const grow = SEE_RADIUS * 0.6
        for (const c of this._crowns) {
            // where the segment (in xz) runs inside the crown's grown circle
            const ox = eye.x - c.x, oz = eye.z - c.z, R = c.r + grow
            const b = ox * dx + oz * dz, cc = ox * ox + oz * oz - R * R
            const disc = b * b - a * cc
            if (disc <= 0) continue
            const sq = Math.sqrt(disc)
            const t0 = Math.max(0, (-b - sq) / a), t1 = Math.min(tMax, (-b + sq) / a)
            if (t0 >= t1) continue
            // and its height there, against the crown's (± the window)
            const ya = eye.y + dy * t0, yb = eye.y + dy * t1
            if (Math.max(ya, yb) > c.y0 - grow && Math.min(ya, yb) < c.y1 + grow) return true
        }
        return false
    }

    _setDebug() {
        const f = this.debug.ui.addFolder('Árboles pictóricos')
        f.close()
        const U = this.uniforms
        f.add(U.sunGain, 'value', 0, 1, 0.01).name('Luz en la rampa')
        f.add(U.leafGain, 'value', 0.5, 1.6, 0.01).name('Brillo hojas')
        f.add(U.curlLight, 'value', 0, 0.6, 0.01).name('Ovillos: claridad')
        f.add(U.windStrength, 'value', 0, 0.1, 0.001).name('Viento')
        f.add(U.shadowOffset, 'value', 0, 2, 0.01).name('Desfase sombra')
        f.add(U.crownShade, 'value', 0, 1.5, 0.01).name('Volumen de copa')
        f.add(this, 'seeThroughMultiplier', 0, 2, 0.01).name('Ver a través (radio)')
    }

    dispose() {
        for (const m of this.meshes) {
            this.scene.remove(m)
            m.geometry.dispose()
        }
        this.leafMaterial.dispose()
        this.barkMaterial.dispose()
        this.fruitMaterial.dispose()
        this.proxyMaterial.dispose()
        this.rampTexture.dispose()
        this.barkTexture.dispose()
    }
}
