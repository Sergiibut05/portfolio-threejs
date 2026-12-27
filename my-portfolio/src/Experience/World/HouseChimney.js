import * as THREE from 'three'
import {
    attribute, color, cos, float, floor, fract, max, mix, normalGeometry, positionGeometry,
    sin, smoothstep, time, uniform, varying, vec3, vec4
} from 'three/tsl'
import Experience from '../Experience.js'
import { FX_NO_OCCLUDE_LAYER } from '../Renderer.js'
import { excludeFromAO } from './aoMask.js'
import { dayNightTint } from './DayNight.js'
import { ATLAS, PropBatch } from './scene/PropParts.js'
import { createStylizedPropNodeMaterial, propSunDirection } from './scene/StylizedPropMaterial.js'
import { falloff } from './TSL/NoiseNodes.js'

/**
 * HouseChimney — the little chimney on the blue roof, and its smoke.
 *
 * Two draws. The chimney is the house's own cream, blue and wood (the same
 * atlas and material), standing on the front slope where rays against the roof
 * say it is. The smoke is a handful of solid balls, one instance each, that
 * live entirely in the vertex shader: where a ball is and how big depends only
 * on the time, and it goes by shrinking, so there is nothing to sort or blend.
 *
 * Height is dear here: the normal camera's upper edge never rises above the
 * horizon, so by the house it cuts at y ≈ 3.45. The chimney has to end below
 * that, and the smoke leans with the breeze early on instead of going straight
 * up and out of the picture.
 */

/** Centre on the roof, on the slope that faces the plaza. */
const AT = { x: 0.86, z: -5.39 }
const HALF = { low: 0.232, high: 0.212 }     // half the width of the body
const BODY = 0.55                            // from the roof, at its centre, to the crown
const CROWN = 0.1
/** Blue bands on the body, from and to. */
const PLANKS = [[-0.06, 0.1], [0.27, 0.42]]
const POT = { h: 0.1, r: 0.158, mouth: 0.122, deep: 0.24 }

const PUFFS = 7
const LIFE = 9.6                 // seconds from one birth to the next, for a ball
const RISE = 1.65
/** Metres a ball is carried in its life: right, and away from the camera. */
const BREEZE = { x: 1.75, z: -0.6 }

/** Tiny_Atlas (see PropParts), k from light to dark: the walls' cream, the
 *  blue of roof and planks, and the peach next to them. */
const CREAM = (k) => [0.5625, 0.05 + 0.18 * k]
const BLUE = (k) => [0.1875, 0.79 + 0.15 * k]
const PEACH = (k) => [0.6875, 0.02 + 0.21 * k]

export default class HouseChimney {
    constructor() {
        this.experience = new Experience()
        this.uGlow = uniform(0)          // the fire below: 0 day, 1 with the windows lit
        this._build()
    }

    /** Waits for the house and the atlas, which arrive late. */
    _build() {
        const world = this.experience.world
        const house = world?.patioScene?.pieces?.house?.root
        const { tinyAtlas } = this.experience.resources.items
        if (!house || !tinyAtlas) return
        const roof = this._roof(house)
        this.ready = true
        if (!roof) return console.warn('HouseChimney: no roof under it')

        const batch = new PropBatch({ uv: 2, warm: 1 })
        const mouth = this._chimney(batch, roof)
        this.chimney = new THREE.Mesh(batch.build(), this._chimneyMaterial(tinyAtlas))
        this.chimney.name = 'HouseChimney'
        this.chimney.castShadow = this.chimney.receiveShadow = true

        this.smoke = new THREE.Mesh(this._puffGeometry(), this._smokeMaterial())
        this.smoke.name = 'HouseChimneySmoke'
        this.smoke.position.copy(mouth)
        this.smoke.layers.set(FX_NO_OCCLUDE_LAYER)     // no say in the outlines
        this.experience.scene.add(this.chimney, this.smoke)
    }

    /** The slope under the chimney: its height at the centre, how much it
     *  drops a metre, and which way. */
    _roof(house) {
        house.updateWorldMatrix(true, true)
        const ray = new THREE.Raycaster(), down = new THREE.Vector3(0, -1, 0)
        // From heights and not from the hit's normal: the house is quantised
        // and squashed by its matrix, and its normals come out too upright.
        const height = (dx, dz) => {
            ray.set(new THREE.Vector3(AT.x + dx, 10, AT.z + dz), down)
            return ray.intersectObject(house, true)[0]?.point.y ?? NaN
        }
        const d = 0.16
        const gx = (height(d, 0) - height(-d, 0)) / (2 * d), gz = (height(0, d) - height(0, -d)) / (2 * d)
        const y = height(0, 0)
        if (Number.isNaN(y + gx + gz)) return null
        // +x of the chimney looks down the slope.
        return { y, drop: Math.hypot(gx, gz), yaw: Math.atan2(gz, -gx) }
    }

    // ── Geometry ────────────────────────────────────────────────────────────

    /** Its own frame: +x down the slope, y = 0 where the centre meets the roof. */
    _chimney(batch, roof) {
        const stand = new THREE.Matrix4().makeRotationY(roof.yaw).setPosition(AT.x, roof.y, AT.z)
        const put = (geometry, matrix, uvAt, warmAt = () => 0) => {
            const local = geometry.applyMatrix4(matrix ?? new THREE.Matrix4())
            const p = local.attributes.position.clone()
            batch.add(local, stand, (name, x, y, z, i) => name === 'warm'
                ? [warmAt(p.getY(i))] : uvAt(p.getX(i), p.getY(i), p.getZ(i)))
        }
        const over = (x, y) => y + roof.drop * x         // height over the roof right there
        const top = BODY

        // The body: starts under the tiles, darker where it meets them.
        const half = (y) => THREE.MathUtils.mapLinear(y, 0, top, HALF.low, HALF.high)
        put(loft([-0.4, -0.2, 0, 0.2, 0.4, top].map((y) => ({ y, half: half(y), round: 0.036 }))), null,
            (x, y) => CREAM(0.12 + 0.6 * Math.max(0, 1 - Math.max(0, over(x, y)) / 0.3)))

        // A roll of the roof's blue around the foot, laid along the slope: the
        // tiles are uneven, and this closes whatever they leave open.
        const foot = loft([[0.028, -0.09], [0.034, 0.012], [0.022, 0.034], [-0.03, 0.05]]
            .map(([out, y]) => ({ y, half: HALF.low + out, round: 0.09 })))
        const f = foot.attributes.position
        for (let i = 0; i < f.count; i++) f.setY(i, f.getY(i) - roof.drop * f.getX(i))
        foot.computeVertexNormals()
        put(foot, null, () => BLUE(0.42))

        // The walls' own blue planks. Red bricks were tried: on the cream they
        // looked like patches, and nothing else on the house has them.
        for (const [from, to] of PLANKS) {
            put(loft([[0.002, from - 0.004], [0.014, from + 0.008], [0.014, to - 0.008], [0.002, to + 0.004]]
                .map(([out, y]) => ({ y, half: half(y) + out, round: 0.04 }))), null, () => BLUE(0.12))
        }

        // Crown and pot.
        const c = top - 0.012
        put(loft([[0.02, 0], [0.062, 0.016], [0.07, 0.045], [0.064, CROWN - 0.018], [0.045, CROWN - 0.003], [-0.02, CROWN], [-0.21, CROWN]]
            .map(([out, y]) => ({ y: c + y, half: HALF.high + out, round: 0.095 }))), null,
        (x, y) => PEACH(0.85 - 0.4 * (y - c) / CROWN))
        const base = c + CROWN - 0.01, rim = base + POT.h
        const wall = [
            [POT.r + 0.008, 0], [POT.r, 0.03], [POT.r - 0.006, POT.h - 0.055], [POT.r + 0.014, POT.h - 0.042],
            [POT.r + 0.02, POT.h - 0.024], [POT.r + 0.012, POT.h - 0.006], [POT.r - 0.008, POT.h],
            [POT.mouth + 0.008, POT.h - 0.004], [POT.mouth, POT.h - 0.018]
        ].map(([r, y]) => new THREE.Vector2(r, base + y))
        put(new THREE.LatheGeometry(wall, 20), null, (x, y) => PEACH(0.72 - 0.35 * (y - base) / POT.h))
        // Inside: soot, and the fire's light on it at night.
        const well = [[POT.mouth, -0.018], [POT.mouth, -POT.deep], [0.001, -POT.deep]]
            .map(([r, y]) => new THREE.Vector2(r, rim + y))
        put(new THREE.LatheGeometry(well, 16), null, () => ATLAS.iron(0.9), (y) => 0.35 + 0.65 * Math.min(1, (rim - y) / POT.deep))

        return new THREE.Vector3(0, rim, 0).applyMatrix4(stand)
    }

    /** One ball with two smaller ones on it, so the outline is a little cloud
     *  and not a coin. `lobe` is where each has its centre: the shader opens
     *  them out as the puff grows. */
    _puffGeometry() {
        const batch = new PropBatch({ lobe: 3 })
        for (const [r, detail, x, y, z] of [[1, 3, 0, 0, 0], [0.66, 2, 0.62, 0.26, 0.2], [0.56, 2, -0.6, -0.12, 0.34]]) {
            const ball = new THREE.IcosahedronGeometry(r, detail)
            batch.add(ball, new THREE.Matrix4(), () => [x, y, z])
        }
        const g = new THREE.InstancedBufferGeometry().copy(batch.build())
        // x: its place in the queue, y: a seed.
        const puff = new Float32Array(PUFFS * 2)
        for (let i = 0; i < PUFFS; i++) puff.set([i / PUFFS, i * 1.37 + 0.5], i * 2)
        g.setAttribute('puff', new THREE.InstancedBufferAttribute(puff, 2))
        g.instanceCount = PUFFS
        // Where they go, not where the geometry is.
        g.boundingSphere = new THREE.Sphere(new THREE.Vector3(BREEZE.x / 2, RISE / 2, BREEZE.z / 2),
            Math.hypot(BREEZE.x, RISE, BREEZE.z) / 2 + 0.45)
        return g
    }

    // ── Materials ───────────────────────────────────────────────────────────

    _chimneyMaterial(map) {
        const material = createStylizedPropNodeMaterial({ map })
        material.name = 'HouseChimney'
        const base = vec4(material.outputNode)
        // Below 1: a glow, not a source for the bloom.
        const glow = vec3(color('#ff9a45')).mul(varying(attribute('warm', 'float')).mul(this.uGlow).mul(0.8))
        material.outputNode = vec4(max(base.rgb, glow), base.a)
        return material
    }

    _smokeMaterial() {
        const material = new THREE.MeshBasicNodeMaterial()
        material.name = 'HouseChimneySmoke'
        const puff = attribute('puff', 'vec2')

        // Each time round it is another ball: size, drift and delay come from
        // its seed and the lap it is on.
        const clock = time.div(LIFE).add(puff.x)
        const lap = floor(clock).mod(57)
        const dice = (k) => fract(sin(lap.mul(12.9898).add(puff.y.mul(7.233)).add(k)).mul(4375.85))
        const a = dice(0.3), b = dice(1.9), c = dice(4.1)
        const late = b.mul(0.045)
        const p = fract(clock).sub(late).div(0.955).clamp(0, 1).toVar()

        // Quick out of the mouth and slower as it cools. Height over the rim.
        const up = p.mul(mix(1.25, 1.5, c)).sub(p.mul(p).mul(0.35)).mul(RISE).sub(POT.deep - 0.02).toVar()

        // Small and straight until it is clear of the pot (hence by height and
        // not by age); then it opens and the breeze takes it.
        const open = smoothstep(0.05, 0.5, up).toVar()
        const free = smoothstep(0.02, 0.55, up).toVar()
        const size = mix(0.135, 0.215, a.mul(a))
        const radius = mix(float(0.088), size, open)
            .mul(smoothstep(0, 0.02, p)).mul(p.sub(0.58).div(0.42).max(0).pow2().oneMinus())
        const carried = p.mul(free).mul(mix(0.8, 1.15, b))
        const sway = sin(time.mul(0.9).add(puff.y.mul(5)).sub(p.mul(5))).mul(0.07).mul(free)
        const centre = vec3(carried.mul(BREEZE.x).add(sway), up, carried.mul(BREEZE.z).add(sway.mul(0.5)))

        // The lobes turn slowly around the ball; being balls, their normals stay.
        const turn = a.mul(6.28).add(p.mul(1.6))
        const lobe = attribute('lobe', 'vec3')
        const around = vec3(
            lobe.x.mul(cos(turn)).add(lobe.z.mul(sin(turn))),
            lobe.y,
            lobe.z.mul(cos(turn)).sub(lobe.x.mul(sin(turn))))
        material.positionNode = centre.add(positionGeometry.add(around.mul(open)).mul(radius))

        // Drawn, not lit: a pale top, a lilac belly, a soft step between them.
        const n = varying(normalGeometry).normalize()
        const lift = n.y.mul(0.75).add(n.dot(propSunDirection.normalize()).mul(0.45))
        const body = mix(color('#cfc6dc'), color('#fffaf1'), smoothstep(-0.55, 0.3, lift)).mul(dayNightTint)
            .mul(mix(vec3(1), vec3(0.96, 1.1, 1.24), this.uGlow))         // moonlit, not grey
        // At night the fire lights the belly of the ones still by the mouth.
        const warm = varying(falloff(0.3, 0.05, p)).mul(this.uGlow).mul(falloff(0.6, -0.7, n.y))
        material.colorNode = mix(body, color('#ffb066'), warm.mul(0.75))
        excludeFromAO(material)
        return material
    }

    // ── World ───────────────────────────────────────────────────────────────

    update() {
        if (!this.ready) this._build()
        this.uGlow.value = this.experience.world?.environment?.windowFactor ?? 0
    }

    destroy() {
        for (const mesh of [this.chimney, this.smoke]) {
            mesh?.removeFromParent()
            mesh?.geometry.dispose()
            mesh?.material.dispose()
        }
        this.ready = false
    }
}

/** A wall around a rounded square, ring by ring: { y, half, round }. Smooth. */
function loft(rings, corner = 4) {
    const pos = [], index = []
    const n = (corner + 1) * 4
    for (const { y, half, round } of rings) {
        const r = Math.min(round, half), flat = half - r
        for (let q = 0; q < 4; q++) for (let i = 0; i <= corner; i++) {
            const a = (q + i / corner) * Math.PI / 2
            const sx = q === 0 || q === 3 ? 1 : -1, sz = q < 2 ? 1 : -1
            pos.push(sx * flat + Math.cos(a) * r, y, sz * flat + Math.sin(a) * r)
        }
    }
    for (let k = 0; k + 1 < rings.length; k++) for (let i = 0; i < n; i++) {
        const j = (i + 1) % n, a = k * n + i, b = k * n + j
        index.push(a, a + n, b, b, a + n, b + n)
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    g.setIndex(index)
    g.computeVertexNormals()
    return g
}
