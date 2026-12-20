import * as THREE from 'three'
import {
    Fn, attribute, uniform, vec2, vec3, float, floor, mod, texture, smoothstep, dot, clamp, mix, max,
    normalize, cameraViewMatrix, cameraPosition, positionGeometry, positionLocal, positionWorld, normalLocal,
    screenUV, screenSize, mx_noise_float, step, sin, cos, color, fract,
} from 'three/tsl'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import Experience from '../Experience.js'
import { RAMPS, RAMP_NAMES, SHAPES, buildShape, treeLod, rng } from './scene/TreeShapes.js'
import { applyDefaultLighting } from './scene/DefaultLighting.js'
import { propSunDirection } from './scene/StylizedPropMaterial.js'
import { dayNightLitTint } from './DayNight.js'
import { REAL_SHADOWS_SUPPORTED } from '../Utils/DeviceCaps.js'
import { excludeFromAO } from './aoMask.js'
import { SHADOW_ONLY_LAYER } from '../Renderer.js'

/**
 * PictorialTrees — the island's trees and bushes, after arbol_pictorico.blend.
 *
 * Every tree stands where the Blender references put the old ones (same
 * positions, headings, colliders and blob shadows); what changed is what
 * stands there. The zone the old type marked picks a family of shapes and one
 * colour ramp each (see ZONES), in groves: neighbours tend to share a shape.
 * Bushes are new: a few next to the trees, never on dirt or sand.
 *
 * Cost, per CHUNK of the island (a 48 m square), whatever the number of
 * shapes in it:
 *   - leaves: ONE instanced quad, one instance per leaf, turned to the camera
 *     in the vertex shader (no per-frame JS);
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
const VARIANTS = 3
const SEE_THROUGH_OFFSET_Y = -0.04

// Which shapes grow where: [shape, ramp, weight]. The zones are the old tree
// types (Normal = green woods, Abedul = the autumn side, Old = 5 specials).
const ZONES = {
    verde: [['bola', 'hoja', 30], ['frutal', 'hoja', 12], ['cubo', 'seto', 20], ['pagoda', 'pino', 18], ['columna', 'menta', 20]],
    otono: [['bola', 'naranja', 28], ['cubo', 'naranja', 18], ['cubos', 'dorado', 20], ['columna', 'dorado', 16], ['pagoda', 'naranja', 18]],
    especial: [['corazon', 'rosa', 1]],
}
const BUSHES = {
    verde: [['caja', 'seto', 3], ['barril', 'menta', 2], ['dado', 'hoja', 2], ['bolita', 'hoja', 2]],
    otono: [['caja', 'naranja', 3], ['barril', 'dorado', 2], ['dado', 'dorado', 2], ['bolita', 'naranja', 2]],
}
const BUSH_CHANCE = 0.28
const FRUIT_COLORS = ['#e8463c', '#f05a3a', '#d93a3f']
const BARK = ['#4f3828', '#73523a', '#9c7655', '#d2ab80']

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

export default class PictorialTrees {
    /**
     * @param {object} o
     * @param {{verde: THREE.Object3D[], otono: THREE.Object3D[], especial: THREE.Object3D[]}} o.zones
     * @param {(x:number, z:number) => boolean} [o.isDirtAt]
     */
    constructor({ zones, isDirtAt }) {
        this.experience = new Experience()
        this.scene = this.experience.scene
        this.time = this.experience.time
        this.debug = this.experience.debug
        this.physics = this.experience.world.physics
        this.lod = treeLod(this.experience.quality)

        this.uniforms = {
            time: uniform(0),
            sunGain: uniform(0.42),   // how much facing the sun moves a leaf along its ramp
            leafGain: uniform(1.3),   // albedo scale after the ramp (Lambert takes ~1/π of it back)
            windStrength: uniform(0.03),
            shadowOffset: uniform(1.4),
            seeThroughPosition: uniform(new THREE.Vector2(0.5, 0.5 + SEE_THROUGH_OFFSET_Y)),
            seeThroughEdgeMin: uniform(0.11),
            seeThroughEdgeMax: uniform(0.57),
            characterCameraDistance: uniform(8),
            seeThroughFloor: uniform(0.3),
        }
        this.seeThroughMultiplier = 0.5

        this._templates = new Map()
        this.chunks = new Map()
        this.fruit = []

        this._placeTrees(zones)
        this._placeBushes(zones, isDirtAt)
        this._buildMaterials()
        this._buildMeshes()
        this._buildColliders()

        // What World and Camera expect of `world.trees`: references (blob
        // shadows), colliders (ground rays, orbit camera) and update().
        this.groups = [
            { name: 'Árboles', references: this.treeRefs, colliders: this.treeColliders, shadowRadius: 1.05, update: () => this.update() },
            { name: 'Arbustos', references: this.bushRefs, colliders: this.bushColliders, shadowRadius: 0.62, update: () => {} },
        ]

        // A quality switch rebuilds the leaves and trunks at the new density
        // (positions, colliders and blob shadows stay as they are).
        this._args = { zones, isDirtAt }
        this.experience.quality?.on?.('change', () => this._rebuildForQuality())

        if (this.debug.active) this._setDebug()
    }

    _rebuildForQuality() {
        const lod = treeLod(this.experience.quality)
        if (JSON.stringify(lod) === JSON.stringify(this.lod)) return
        this.lod = lod
        for (const m of this.meshes) { this.scene.remove(m); m.geometry.dispose() }
        const keep = [this.treeRefs, this.bushRefs]
        this._templates.clear()
        this.chunks.clear()
        this.fruit = []
        // Same seeds, same places: only the detail changes.
        this._placeTrees(this._args.zones)
        this._placeBushes(this._args.zones, this._args.isDirtAt)
        this._buildMeshes()
        ;[this.treeRefs, this.bushRefs] = keep
    }

    _template(shape, variant) {
        const key = `${shape}:${variant}`
        let t = this._templates.get(key)
        if (!t) {
            t = buildShape(shape, variant + 1 + Object.keys(SHAPES).indexOf(shape) * 17, this.lod)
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
                leaves: { center: [], data: [], n: [], roll: [] },
                trunk: { pos: [], nor: [], hebra: [], idx: [] },
                proxies: [],
                min: new THREE.Vector3(Infinity, Infinity, Infinity),
                max: new THREE.Vector3(-Infinity, -Infinity, -Infinity),
            }
            this.chunks.set(key, c)
        }
        return c
    }

    /** One plant: a template turned to `yaw`, scaled and moved to `pos`. */
    _add(shape, ramp, pos, yaw, scale, seed) {
        const rand = rng(seed)
        const t = this._template(shape, Math.floor(rand() * VARIANTS))
        const c = this._chunk(pos.x, pos.z)
        const cs = Math.cos(yaw), sn = Math.sin(yaw)
        const rampRow = RAMP_NAMES.indexOf(ramp)
        const tone = rand()
        const L = c.leaves
        for (const l of t.leaves) {
            const x = l.p[0] * scale, y = l.p[1] * scale, z = l.p[2] * scale
            const wx = pos.x + x * cs + z * sn, wy = pos.y + y, wz = pos.z - x * sn + z * cs
            L.center.push(wx, wy, wz)
            L.data.push(l.rnd, l.centro, l.abajo, l.size * scale)
            L.n.push(l.n[0] * cs + l.n[2] * sn, l.n[1], -l.n[0] * sn + l.n[2] * cs)
            L.roll.push(l.roll, rampRow, tone)
        }
        const r = (t.kind === 'tree' ? 1.6 : 0.7) * scale
        c.min.min({ x: pos.x - r, y: pos.y - 0.2, z: pos.z - r })
        c.max.max({ x: pos.x + r, y: pos.y + t.top * scale + 0.3, z: pos.z + r })

        const T = t.trunk, G = c.trunk
        if (T.idx.length) {
            const base = G.pos.length / 3
            for (let i = 0; i < T.pos.length; i += 3) {
                const x = T.pos[i] * scale, y = T.pos[i + 1] * scale, z = T.pos[i + 2] * scale
                G.pos.push(pos.x + x * cs + z * sn, pos.y + y, pos.z - x * sn + z * cs)
                const nx = T.nor[i], ny = T.nor[i + 1], nz = T.nor[i + 2]
                G.nor.push(nx * cs + nz * sn, ny, -nx * sn + nz * cs)
            }
            for (const h of T.hebra) G.hebra.push(h)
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

    _placeTrees(zones) {
        this.treeRefs = []
        this._treeSpots = []
        const _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _f = new THREE.Vector3()
        for (const [zone, refs] of Object.entries(zones)) {
            const list = ZONES[zone]
            refs.forEach((ref, i) => {
                ref.updateWorldMatrix(true, false)
                ref.matrixWorld.decompose(_p, _q, _s)
                // Heading only: a reference's tilt is Blender noise, not intent.
                _f.set(0, 0, 1).applyQuaternion(_q)
                const yaw = Math.atan2(_f.x, _f.z)
                // Groves: 65 % of trees take their 9 m cell's shape.
                const cell = hash2(Math.floor(_p.x / 9), Math.floor(_p.z / 9))
                const own = hash2(_p.x * 0.73 + i, _p.z * 1.31)
                const [shape, ramp] = pickWeighted(list, own < 0.65 ? cell : hash2(_p.z, _p.x + i))
                const scale = _s.x * (0.92 + hash2(i, _p.x) * 0.16)
                this._add(shape, ramp, _p.clone(), yaw, scale, (i + 1) * 9973 + zone.length)
                this.treeRefs.push(ref)
                this._treeSpots.push({ x: _p.x, y: _p.y, z: _p.z, zone, shape })
            })
        }
    }

    /** A few bushes next to the trees: not on dirt/sand, not in a trunk. */
    _placeBushes(zones, isDirtAt) {
        this.bushRefs = []
        const spots = this._treeSpots
        const taken = spots.map((s) => ({ x: s.x, z: s.z, r: 1.25 }))
        const rand = rng(4242)
        for (const s of spots) {
            const list = BUSHES[s.zone]
            if (!list || rand() > BUSH_CHANCE) continue
            for (let attempt = 0; attempt < 4; attempt++) {
                const a = rand() * Math.PI * 2, d = 1.7 + rand() * 0.9
                const x = s.x + Math.cos(a) * d, z = s.z + Math.sin(a) * d
                if (isDirtAt?.(x, z)) continue
                if (taken.some((t) => (t.x - x) ** 2 + (t.z - z) ** 2 < (t.r + 0.7) ** 2)) continue
                const [shape, ramp] = pickWeighted(list, rand())
                const pos = new THREE.Vector3(x, s.y - 0.06, z)
                this._add(shape, ramp, pos, rand() * Math.PI * 2, 0.9 + rand() * 0.25, Math.floor(rand() * 1e6))
                taken.push({ x, z, r: 0.6 })
                const ref = new THREE.Object3D()
                ref.position.copy(pos)
                ref.updateMatrixWorld(true)
                this.bushRefs.push(ref)
                break
            }
        }
    }

    _buildMaterials() {
        const U = this.uniforms
        const res = this.experience.resources.items
        const atlas = res.treeLeafAtlas
        const rampTex = buildRampTexture()
        this.rampTexture = rampTex

        // ── Leaves ──
        const data = attribute('iData', 'vec4')     // rnd, centro, abajo, size
        const roll = attribute('iRoll', 'vec3')     // roll, ramp row, tree tone
        const center = attribute('iCenter', 'vec3')
        const nrad = attribute('iN', 'vec3')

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
            normalLocal.assign(normalize(nrad))
            return center.add(sway).add(right.mul(rx).add(up.mul(ry)).mul(data.w))
        })()

        // Colour: the blend's ramp lookup, lit by the scene's own sun. Depth in
        // the crown (centro) and height (abajo) only nudge it: Lambert already
        // darkens the side away from the sun, and at the blend's weights
        // (0.3 + 0.7·centro, 0.5 + 0.5·top) a third of the leaves landed on
        // the ramp's darkest stop.
        const light = clamp(dot(normalize(nrad), propSunDirection).mul(U.sunGain).add(0.5), 0, 1)
        const f = light.mul(data.y.mul(0.25).add(0.75))
            .mul(float(1).sub(data.z).mul(0.2).add(0.8))
            .add(data.x.sub(0.5).mul(0.1))
            .add(roll.z.sub(0.5).mul(0.12))
        const ramp = texture(rampTex, vec2(clamp(f, 0.02, 0.98), roll.y.add(0.5).div(RAMP_NAMES.length))).rgb
        m.colorNode = ramp.mul(U.leafGain).mul(dayNightLitTint)

        // Alpha: one of 24 brush strokes (6×4 atlas), picked by the leaf's random.
        // (The blend's atlas had 36; its spirals and clipped strokes are out.)
        const cell = floor(data.x.mul(24))
        const leafUv = positionGeometry.xy.add(0.5)
        const auv = vec2(leafUv.x.add(mod(cell, 6)).div(6), leafUv.y.add(floor(cell.div(6))).div(4))
        const stroke = smoothstep(0.4, 0.6, texture(atlas, auv).r)
        // See-through: around the screen centre, only where the leaves stand
        // well in front of the character (same rule as the old foliage). Cards
        // drop out one by one, by their own random, so the crown thins out
        // instead of getting a hole with a hard edge.
        const toChar = screenUV.sub(U.seeThroughPosition).mul(vec2(screenSize.x.div(screenSize.y), 1))
        const fade = smoothstep(U.seeThroughEdgeMin, U.seeThroughEdgeMax, toChar.length())
        const isOccluder = step(1.0, U.characterCameraDistance.sub(positionWorld.sub(cameraPosition).length()))
        const keep = step(fract(data.x.mul(7.13)), max(fade, U.seeThroughFloor))
        m.opacityNode = stroke.mul(mix(float(1), keep, isOccluder))
        m.alphaTest = 0.5
        applyDefaultLighting(m)
        // Cards and screen-space AO do not mix (see aoMask.js).
        excludeFromAO(m)
        if (REAL_SHADOWS_SUPPORTED) {
            // Sample the shadow a little toward the sun: the crown's own
            // caster volume would otherwise shade every leaf inside it.
            m.receivedShadowPositionNode = positionLocal.add(propSunDirection.mul(U.shadowOffset))
        }
        this.leafMaterial = m

        // ── Bark: the blend's Corteza ramp on noise, lit like everything else ──
        const b = new THREE.MeshLambertNodeMaterial()
        b.name = 'PictorialBark'
        // positionGeometry, not positionLocal: CurvedWorld lowers positionLocal
        // by the drop around the PLAYER, and that varying reaches the fragment
        // stage, so the noise slid up and down the trunk as they walked.
        const n = mx_noise_float(positionGeometry.mul(vec3(9, 1.5, 9))).mul(0.5).add(0.5)
        const bf = n.sub(0.5).mul(0.8).add(0.62).add(attribute('hebra', 'float').sub(0.5).mul(0.12))
        let bc = color(BARK[0])
        ;[0.4, 0.62, 0.86].forEach((p, i) => { bc = mix(bc, color(BARK[i + 1]), step(p, bf)) })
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

        for (const c of this.chunks.values()) {
            const sphere = new THREE.Sphere()
            new THREE.Box3(c.min, c.max).getBoundingSphere(sphere)

            const n = c.leaves.center.length / 3
            if (n > 0) {
                // A plain Mesh drawing an instanced geometry: no instanceMatrix
                // (16 floats a leaf for nothing -- a leaf's place is iCenter).
                const g = new THREE.InstancedBufferGeometry()
                g.instanceCount = n
                g.index = quad.index
                g.setAttribute('position', quad.getAttribute('position'))
                g.setAttribute('iCenter', new THREE.InstancedBufferAttribute(new Float32Array(c.leaves.center), 3))
                g.setAttribute('iData', new THREE.InstancedBufferAttribute(new Float32Array(c.leaves.data), 4))
                g.setAttribute('iN', new THREE.InstancedBufferAttribute(new Float32Array(c.leaves.n), 3))
                g.setAttribute('iRoll', new THREE.InstancedBufferAttribute(new Float32Array(c.leaves.roll), 3))
                g.boundingSphere = sphere.clone() // the chunk's, by hand
                const mesh = new THREE.Mesh(g, this.leafMaterial)
                mesh.receiveShadow = true
                mesh.castShadow = false
                mesh.name = `PictorialLeaves_${c.key}`
                this.scene.add(mesh)
                this.meshes.push(mesh)
                leafCount += n
            }

            if (c.trunk.idx.length) {
                const g = new THREE.BufferGeometry()
                g.setAttribute('position', new THREE.Float32BufferAttribute(c.trunk.pos, 3))
                g.setAttribute('normal', new THREE.Float32BufferAttribute(c.trunk.nor, 3))
                g.setAttribute('hebra', new THREE.Float32BufferAttribute(c.trunk.hebra, 1))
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

        this.stats = { trees: this.treeRefs.length, bushes: this.bushRefs.length, chunks: this.chunks.size, leaves: leafCount, trunkTris }
        // Build data is not needed any more.
        for (const c of this.chunks.values()) { c.leaves = null; c.trunk = null; c.proxies = null }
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
        for (const ref of this.treeRefs) make(ref, 2.5, 0.18, this.treeColliders)
        for (const ref of this.bushRefs) make(ref, 0.4, 0.42, this.bushColliders)
    }

    update() {
        const U = this.uniforms
        U.time.value = this.time.elapsed * 0.001
        const character = this.experience.world.character
        const camera = this.experience.camera.instance
        const camDist = character ? camera.position.distanceTo(character.position) : 8
        U.characterCameraDistance.value = camDist
        U.seeThroughEdgeMin.value = 3 / camDist * this.seeThroughMultiplier
        U.seeThroughEdgeMax.value = 15 / camDist * this.seeThroughMultiplier
    }

    _setDebug() {
        const f = this.debug.ui.addFolder('Árboles pictóricos')
        f.close()
        const U = this.uniforms
        f.add(U.sunGain, 'value', 0, 1, 0.01).name('Luz en la rampa')
        f.add(U.leafGain, 'value', 0.5, 1.6, 0.01).name('Brillo hojas')
        f.add(U.windStrength, 'value', 0, 0.1, 0.001).name('Viento')
        f.add(U.shadowOffset, 'value', 0, 2, 0.01).name('Desfase sombra')
        f.add(this, 'seeThroughMultiplier', 0, 2, 0.01).name('Ver a través')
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
    }
}
