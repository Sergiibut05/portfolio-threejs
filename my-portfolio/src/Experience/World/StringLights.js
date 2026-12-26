import * as THREE from 'three'
import {
    attribute, cameraPosition, color, float, instancedArray, length, mix,
    normalWorld, positionLocal, positionWorld, sin, smoothstep, time, uniform, uv, vec3, vec4
} from 'three/tsl'
import Experience from '../Experience.js'
import { FX_NO_OCCLUDE_LAYER } from '../Renderer.js'
import { excludeFromAO, ignoreAO } from './aoMask.js'
import { dayNightTint } from './DayNight.js'
import { adoptPointLight, applyDefaultLighting } from './scene/DefaultLighting.js'

/**
 * StringLights — the garlands of warm bulbs over the campfire.
 *
 * Wooden poles around the clearing with a cable hanging from one to the next,
 * all built here (no model). Three draws: the woodwork (poles, cables and lamp
 * holders in one mesh), the bulbs, and their halos.
 *
 * They come on with the street lamps (Environment.lampFactor), but one after
 * another along each cable. The light they throw on the ground is two point
 * lights evaluated by the lit materials (see DefaultLighting), not one a bulb.
 *
 * The breeze is a sine in the vertex shader. Everything that hangs carries
 * the same `sway` (xyz: how far it goes at the peak, w: phase), so a bulb
 * never leaves its holder, nor a halo its bulb.
 */

/**
 * Where each pole stands (y: the ground) and how far up the cable is tied.
 *
 * Placed by measuring: clear of the crowns, which start at ~1 m (a cable tied
 * to a trunk would run through the leaves), of the seats and of both paths.
 * The height is what the follow camera has in frame: at 3 m they are above the
 * screen. And none on the south side, where they would cross his face.
 */
const POLES = {
    nw: { x: -17.3, y: 0.204, z: 0.7, h: 2.6 },
    ne: { x: -10.9, y: 0.204, z: 0.6, h: 2.6 },
    e: { x: -10.0, y: 0.204, z: 4.6, h: 2.55 },
    w: { x: -18.0, y: 0.204, z: 4.9, h: 2.55 }
}
/** Pole to pole; `sag` is how far the middle hangs, in metres. In the order
 *  they light up. The two diagonals make the roof over the fire. */
const STRANDS = [
    { from: 'w', to: 'nw', sag: 0.3 },
    { from: 'nw', to: 'ne', sag: 0.4 },
    { from: 'ne', to: 'e', sag: 0.3 },
    { from: 'e', to: 'nw', sag: 0.46 },
    { from: 'w', to: 'ne', sag: 0.36 }
]
/** Their light on the ground. The materials take four point lights at most:
 *  these, the campfire's and the lamp inside the house. */
const LIGHTS = [[-16.6, 2.2, 2.6], [-11.4, 2.2, 2.4]]

const BULB_EVERY = 0.62          // m along the cable
const BULB_R = 0.075
const BULB_DROP = 0.085          // cable to the centre of the bulb's neck
const SWAY = 0.05                // m, at the middle of a strand
const BULB_SWING = 0.16          // extra, per metre below the cable

const WOOD = new THREE.Color('#8a5a3a')
const WOOD_FOOT = new THREE.Color('#66402b')
const ROPE = new THREE.Color('#d9bd8b')
const STONE = new THREE.Color('#9a9080')
const CABLE = new THREE.Color('#3b2c26')
const HOLDER = new THREE.Color('#4a3730')

const hash = (n) => { const s = Math.sin(n * 127.1 + 11.7) * 43758.5453; return s - Math.floor(s) }

/** Collects small geometries into one, each vertex with its own extras. */
class Batch {
    constructor(extras) {
        this.extras = extras        // { name: itemSize }
        this.index = []
        this.data = { position: [], normal: [] }
        for (const name in extras) this.data[name] = []
        this.count = 0
    }

    /** `extra(name, x, y, z)` gives the extra's array for a vertex (world). */
    add(geometry, matrix, extra) {
        const g = geometry.index ? geometry : geometry.clone()
        g.applyMatrix4(matrix)
        const p = g.attributes.position, n = g.attributes.normal
        for (let i = 0; i < p.count; i++) {
            const x = p.getX(i), y = p.getY(i), z = p.getZ(i)
            this.data.position.push(x, y, z)
            this.data.normal.push(n.getX(i), n.getY(i), n.getZ(i))
            for (const name in this.extras) this.data[name].push(...extra(name, x, y, z))
        }
        if (g.index) for (const i of g.index.array) this.index.push(this.count + i)
        else for (let i = 0; i < p.count; i++) this.index.push(this.count + i)
        this.count += p.count
        g.dispose()
    }

    build() {
        const g = new THREE.BufferGeometry()
        const size = { position: 3, normal: 3, ...this.extras }
        for (const name in size) g.setAttribute(name, new THREE.Float32BufferAttribute(this.data[name], size[name]))
        g.setIndex(this.index)
        g.computeBoundingSphere()
        g.boundingSphere.radius += SWAY * 2
        return g
    }
}

export default class StringLights {
    constructor() {
        this.experience = new Experience()
        this.scene = this.experience.scene
        this.debug = this.experience.debug
        this.colliders = []

        this.uNight = uniform(0)         // 0 day → 1 night, see update()
        this.uGlow = uniform(1.5)
        this.uHalo = uniform(0.34)
        this.uHaloSize = uniform(0.42)
        this.uSway = uniform(1)
        this.lightIntensity = 5

        this._build()
        this._buildLights()
        this._buildColliders()
        if (this.debug?.active) this._debug()
    }

    // ── Geometry ────────────────────────────────────────────────────────────

    _build() {
        const wood = new Batch({ color: 3, sway: 4 })
        const bulbs = new Batch({ sway: 4, bulb: 2 })
        const halos = []

        for (const name in POLES) this._pole(wood, POLES[name], hash(name.charCodeAt(0)))
        STRANDS.forEach((strand, i) => this._strand(wood, bulbs, halos, strand, i))

        this.wood = new THREE.Mesh(wood.build(), this._woodMaterial())
        this.wood.name = 'StringLightsWood'
        this.wood.castShadow = this.wood.receiveShadow = true

        this.bulbs = new THREE.Mesh(bulbs.build(), this._bulbMaterial())
        this.bulbs.name = 'StringLightsBulbs'

        this.halos = this._halos(halos, this.bulbs.geometry.boundingSphere)
        this.scene.add(this.wood, this.bulbs, this.halos)
        this.bulbCount = halos.length
    }

    /** Where a cable is tied: just under the top of the pole. */
    _tie(pole) {
        return new THREE.Vector3(pole.x, pole.y + pole.h, pole.z)
    }

    _pole(batch, pole, seed) {
        const still = [0, 0, 0, 0]
        const tint = new THREE.Color()
        const paint = (pick) => (name, x, y, z) => name === 'sway' ? still : pick(x, y, z).toArray()
        const m = new THREE.Matrix4()
        const top = pole.h + 0.14, sunk = 0.3

        // Tapered, with a rounded head. Turned by hand: a hair off round.
        const profile = [[0.001, top + 0.045], [0.035, top + 0.036], [0.056, top + 0.008], [0.06, top - 0.03]]
        for (let i = 1; i <= 5; i++) {
            const k = i / 5
            profile.push([0.06 + 0.024 * k + 0.004 * Math.sin(i * 2.1 + seed * 9), (top - 0.03) * (1 - k) - sunk * k])
        }
        batch.add(new THREE.LatheGeometry(profile.reverse().map(([r, y]) => new THREE.Vector2(r, y)), 9),
            m.makeRotationY(seed * 6.28).setPosition(pole.x, pole.y, pole.z),
            paint((x, y) => tint.copy(WOOD_FOOT).lerp(WOOD, THREE.MathUtils.smoothstep(y - pole.y, 0, 0.9))))

        // The knot: three turns of rope.
        for (let i = 0; i < 3; i++) {
            const ring = new THREE.TorusGeometry(0.067, 0.014, 5, 12)
            batch.add(ring, m.makeRotationX(Math.PI / 2 + 0.08 * (i - 1)).setPosition(pole.x, pole.y + pole.h - 0.024 + i * 0.024, pole.z),
                paint(() => ROPE))
        }

        // A few stones holding it up.
        for (let i = 0; i < 5; i++) {
            const a = (i / 5 + seed) * Math.PI * 2, r = 0.085 + 0.035 * hash(seed * 40 + i)
            const stone = new THREE.IcosahedronGeometry(r, 1)
            m.makeRotationY(a * 3).scale(new THREE.Vector3(1.15, 0.72, 1))
                .setPosition(pole.x + Math.cos(a) * 0.15, pole.y + r * 0.25, pole.z + Math.sin(a) * 0.15)
            const shade = 0.86 + 0.24 * hash(seed * 70 + i)
            batch.add(stone, m, paint(() => tint.copy(STONE).multiplyScalar(shade)))
        }
    }

    _strand(wood, bulbs, halos, { from, to, sag }, index) {
        const a = this._tie(POLES[from]), b = this._tie(POLES[to])
        const at = (t) => new THREE.Vector3().lerpVectors(a, b, t).setY(a.y + (b.y - a.y) * t - sag * 4 * t * (1 - t))
        const across = new THREE.Vector3(b.z - a.z, 0, a.x - b.x).normalize()
        const phase = hash(index + 3) * 6.28
        const span = a.clone().sub(b)
        const flat = Math.hypot(span.x, span.z)
        const along = (x, z) => THREE.MathUtils.clamp(((x - a.x) * (b.x - a.x) + (z - a.z) * (b.z - a.z)) / (flat * flat), 0, 1)

        /** How far a point at `t`, hanging `below` the cable, goes at the peak. */
        const sway = (t, below) => {
            const w = 4 * t * (1 - t)
            const far = SWAY * w + BULB_SWING * below
            return [across.x * far, -0.25 * SWAY * w, across.z * far, phase]
        }

        // Cable.
        const steps = Math.ceil(flat / 0.22)
        const curve = new THREE.CatmullRomCurve3(Array.from({ length: steps + 1 }, (_, i) => at(i / steps)))
        const still = new THREE.Matrix4()
        const cable = CABLE.toArray()
        wood.add(new THREE.TubeGeometry(curve, steps, 0.013, 5), still,
            (name, x, y, z) => name === 'sway' ? sway(along(x, z), 0) : cable)

        // Bulbs, evenly, none on the knots.
        const total = curve.getLength()
        const count = Math.max(1, Math.floor(total / BULB_EVERY))
        const m = new THREE.Matrix4()
        for (let i = 0; i < count; i++) {
            const t = (i + 0.5) / count
            const p = at(t)
            const s = sway(t, BULB_DROP + BULB_R)
            const id = index * 31 + i
            const size = 0.92 + 0.16 * hash(id * 1.7)
            const holder = HOLDER.toArray()
            // One rigid piece: every vertex moves as the bulb does.
            wood.add(new THREE.CylinderGeometry(0.02, 0.032, BULB_DROP, 7), m.makeTranslation(p.x, p.y - BULB_DROP / 2 + 0.008, p.z),
                (name) => name === 'sway' ? s : holder)

            const r = BULB_R * size
            const pear = [[0.001, -1.55], [0.42, -1.45], [0.8, -1.12], [0.98, -0.68], [0.94, -0.3], [0.68, 0.12], [0.4, 0.42]]
                .map(([x, y]) => new THREE.Vector2(x * r, y * r))
            const order = (index + t) / STRANDS.length
            const info = [hash(id * 3.3), order]
            const y = p.y - BULB_DROP - 0.3 * r
            bulbs.add(new THREE.LatheGeometry(pear, 10), m.makeTranslation(p.x, y, p.z),
                (name) => name === 'sway' ? s : info)
            halos.push({ x: p.x, y: y - 0.65 * r, z: p.z, sway: s, info })
        }
    }

    // ── Materials ───────────────────────────────────────────────────────────

    _swayed(sway) {
        const swing = sin(time.mul(1.1).add(sway.w)).mul(0.7).add(sin(time.mul(1.9).add(sway.w.mul(1.7))).mul(0.3))
        return sway.xyz.mul(swing).mul(this.uSway)
    }

    /** One after another, and never perfectly steady. */
    _lit(info) {
        const from = info.y.mul(0.7)
        return smoothstep(from, from.add(0.3), this.uNight)
            .mul(sin(time.mul(info.x.mul(0.9).add(0.8)).add(info.x.mul(40))).mul(0.07).add(0.95))
    }

    _woodMaterial() {
        const material = new THREE.MeshLambertNodeMaterial({ vertexColors: true })
        material.name = 'StringLightsWood'
        material.positionNode = positionLocal.add(this._swayed(attribute('sway', 'vec4')))
        // Thin cables and occlusion do not mix: a dark fringe along each one.
        excludeFromAO(material)
        return applyDefaultLighting(material)
    }

    _bulbMaterial() {
        const material = new THREE.MeshBasicNodeMaterial()
        material.name = 'StringLightsBulbs'
        material.fog = false
        const info = attribute('bulb', 'vec2')
        material.positionNode = positionLocal.add(this._swayed(attribute('sway', 'vec4')))

        const facing = normalWorld.dot(cameraPosition.sub(positionWorld).normalize()).clamp(0, 1)
        // Off: milky glass, lighter where it looks up.
        const glass = mix(color('#d9b98c'), color('#fff3da'), normalWorld.y.mul(0.5).add(0.5)).mul(dayNightTint)
        // On: pale in the middle, honey to amber at the rim. Over 1, so the
        // bloom takes it.
        const rim = mix(color('#ff9a2e'), color('#ff7a1c'), info.x)
        const heart = mix(color('#ffe2a0'), color('#ffd07a'), info.x)
        const glow = mix(rim, heart, facing.mul(facing)).mul(this.uGlow)
        material.colorNode = mix(glass, glow, this._lit(info))
        excludeFromAO(material)
        return material
    }

    _halos(list, sphere) {
        const at = new Float32Array(list.length * 3), sway = new Float32Array(list.length * 4), info = new Float32Array(list.length * 2)
        list.forEach((h, i) => { at.set([h.x, h.y, h.z], i * 3); sway.set(h.sway, i * 4); info.set(h.info, i * 2) })

        const material = new THREE.SpriteNodeMaterial()
        material.positionNode = instancedArray(at, 'vec3').toAttribute().add(this._swayed(instancedArray(sway, 'vec4').toAttribute()))
        material.scaleNode = this.uHaloSize
        const d = length(uv().sub(0.5)).mul(2)
        const soft = float(1).sub(d).clamp(0, 1).pow(2.6)
        const own = instancedArray(info, 'vec2').toAttribute()
        const tone = mix(color('#ffb14a'), color('#ff8f35'), own.x)
        material.outputNode = vec4(vec3(tone).mul(soft).mul(this.uHalo).mul(this._lit(own)), soft)
        material.blending = THREE.AdditiveBlending
        material.transparent = true
        material.depthWrite = false
        ignoreAO(material)

        const geometry = new THREE.CircleGeometry(1, 12)
        // Its own is one sprite at the origin; this is what gets culled.
        geometry.boundingSphere = sphere.clone()
        geometry.boundingSphere.radius += 0.5
        const mesh = new THREE.Mesh(geometry, material)
        mesh.name = 'StringLightsHalos'
        mesh.count = list.length
        mesh.renderOrder = 5
        mesh.layers.set(FX_NO_OCCLUDE_LAYER)     // no say in the outlines
        mesh.visible = false
        return mesh
    }

    // ── World ───────────────────────────────────────────────────────────────

    _buildLights() {
        this.lights = LIGHTS.map(([x, y, z]) => {
            const light = new THREE.PointLight('#ffb264', 0, 9, 2)
            light.position.set(x, y, z)
            adoptPointLight(light)
            return light
        })
    }

    _buildColliders() {
        const { world, RAPIER } = this.experience.world?.physics ?? {}
        if (!world || !RAPIER) return
        for (const name in POLES) {
            const { x, y, z, h } = POLES[name]
            const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(x, y + h / 2, z))
            this.colliders.push(world.createCollider(
                RAPIER.ColliderDesc.cylinder(h / 2, 0.16).setFriction(0.7).setRestitution(0)
                    .setActiveCollisionTypes(RAPIER.ActiveCollisionTypes.DEFAULT | RAPIER.ActiveCollisionTypes.KINEMATIC_FIXED),
                body))
        }
    }

    update() {
        const night = this.experience.world?.environment?.lampFactor ?? 0
        this.uNight.value = night
        // Not drawn at all by day: an additive quad at zero still dirties what
        // is behind it (see Fire.js).
        this.halos.visible = night > 0.01
        for (const light of this.lights) light.intensity = this.lightIntensity * night
    }

    _debug() {
        const f = this.debug.ui.addFolder('Guirnaldas')
        f.close()
        f.add(this.uGlow, 'value', 0, 4, 0.05).name('Brillo de las bombillas')
        f.add(this.uHalo, 'value', 0, 1.5, 0.01).name('Halo')
        f.add(this.uHaloSize, 'value', 0.1, 1.2, 0.01).name('Tamaño del halo')
        f.add(this, 'lightIntensity', 0, 30, 0.5).name('Luz en el suelo')
        f.add(this.uSway, 'value', 0, 4, 0.1).name('Brisa')
    }
}
