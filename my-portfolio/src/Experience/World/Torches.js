import * as THREE from 'three'
import {
    attribute, cameraPosition, color, cos, float, length, mix,
    normalWorld, positionGeometry, positionWorld, sin, smoothstep, time, uniform, varying, vec3, vec4
} from 'three/tsl'
import Experience from '../Experience.js'
import { FX_NO_OCCLUDE_LAYER } from '../Renderer.js'
import { excludeFromAO, ignoreAO } from './aoMask.js'
import { ATLAS, PropBatch, addPostCollider, lampPostBeam } from './scene/PropParts.js'
import { createStylizedPropNodeMaterial } from './scene/StylizedPropMaterial.js'
import { falloff } from './TSL/NoiseNodes.js'

/**
 * Torches — low torches: a pair around each two deckchairs on the beach, and
 * along the paths where the night had no light of its own.
 *
 * Bamboo and a woven basket on the beach, and only there. Everywhere else they
 * are the island's wood, the one of the fences and the street lamps: the
 * lamps' own beam with a square bowl on it, framed at its corners (`_post`).
 * The same flame on both.
 *
 * They come in groups of up to four, each on screen or not as one. Three
 * draws a group: the stands, the flames, and what lies on the ground and the
 * air around (halos, pools of light and the contact shadow at each foot, in
 * one mesh). By day the flames are not drawn, and halos and pools shrink to
 * nothing: only the small shadows are left of that mesh. The three materials
 * are shared by all the groups.
 *
 * They catch with the street lamps (Environment.lampFactor), one after
 * another, each with a little flare. That part runs on the clock and not on
 * the lamps' curve, which takes as long as dusk does: a flare in slow motion
 * is not one. The state of a group travels in one vec4 (`uLit`, read off the
 * mesh being drawn), and every vertex says which is its own with `pick`, a
 * one-hot vec4.
 *
 * No light of their own: the four point lights the materials take are in use
 * (see DefaultLighting). The pools are drawn, draped over the ground.
 */

const BAMBOO_GROUPS = ['beach']

/** In the order they catch. `lean`: degrees off the vertical, towards `to`
 *  (degrees, 0 = +x, 90 = towards the camera). `h`: height of the basket's rim.
 *  On the paths they stand where the grass begins, clear of every crown: a
 *  crown's underside is lower than the flame. */
const GROUPS = {
    beach: [
        { x: -9.45, z: 41.3, h: 1.3, lean: 5, to: 200 },
        { x: -4.95, z: 38.8, h: 1.4, lean: 4, to: 20 },
        { x: 7.4, z: 39.0, h: 1.38, lean: 4.5, to: 165 },
        { x: 12.95, z: 41.1, h: 1.28, lean: 5, to: -15 }
    ],
    // The crossroads before the bridge, round the signpost.
    crossroads: [
        { x: -23.75, z: 2.8, h: 1.36, lean: 3, to: -60 },
        { x: -25.3, z: 6.45, h: 1.3, lean: 4, to: 40 },
        { x: -31.15, z: 3.05, h: 1.38, lean: 3.5, to: 230 },
        { x: -28.55, z: 8.5, h: 1.32, lean: 4, to: 170 }
    ],
    // The long way round to the beach, with the turning to the social corner.
    south: [
        { x: -23.1, z: 17.45, h: 1.36, lean: 4, to: 15 },
        { x: -20, z: 27, h: 1.32, lean: 3.5, to: 150 },
        { x: -10.9, z: 23.65, h: 1.38, lean: 4, to: -80 },
        { x: -4, z: 27.35, h: 1.3, lean: 4, to: 220 }
    ],
    // From there up to the pitch.
    east: [
        { x: 3.85, z: 27, h: 1.34, lean: 4, to: 40 },
        { x: 11.85, z: 20.05, h: 1.36, lean: 3.5, to: 200 }
    ],
    plaza: [
        { x: -4.65, z: -1.55, h: 1.34, lean: 3.5, to: 210 }
    ],
    projects: [
        { x: -39.2, z: 5.85, h: 1.3, lean: 4, to: 60 },
        { x: -52.3, z: 2.4, h: 1.36, lean: 3.5, to: 200 }      // behind the goal line
    ]
}

const SUNK = 0.15                // of the cane, under the sand
const CANE_R = 0.043
const CUP = { h: 0.19, low: 0.066, high: 0.122 }
const cupRadius = (t) => THREE.MathUtils.lerp(CUP.low, CUP.high, Math.sin(t * Math.PI / 2))
// Of the wooden ones. `low`, `high`: half the bowl's width at its foot and its
// rim; `stake`: the thickness of the four at its corners, `over` the rim.
const POST = { girth: 0.68, bowl: 0.185, low: 0.088, high: 0.128, wall: 0.022, stake: 0.042, over: 0.022, bevel: 0.01 }
const FLAME_H = 0.4
/** The flame's outline, radius and height from 0 to 1. */
const DROP = [[0, 0], [0.6, 0.02], [0.88, 0.1], [1, 0.23], [0.93, 0.38], [0.74, 0.54], [0.5, 0.69], [0.27, 0.83], [0.1, 0.94], [0.001, 1]]
const POOL_R = 1.9
const POOL_LIFT = 0.014          // over the sand, plus a depth offset
const HALO_BACK = 0.24           // behind the post, clear of the bowl
const HALO = 1, POOL = 0, SHADE = -1

/** Tiny_Atlas (see PropParts): the honey ramp of the parchment colours. */
const TWINE = (k) => [0.0625, 0.76 + 0.22 * k]
/** The peach-wood ramp next to the fences' own: the same family, paler. */
const BAMBOO = (k) => [0.6875, 0.02 + 0.21 * k]

export default class Torches {
    constructor() {
        this.experience = new Experience()
        this.scene = this.experience.scene
        this.debug = this.experience.debug
        this.colliders = []

        // One component a torch: 0 out, 1 burning, over 1 as it catches.
        this.uLit = uniform(new THREE.Vector4()).onObjectUpdate(({ object }) => object.userData.lit)
        this.uGlow = uniform(1.2)
        this.uHalo = uniform(0.42)
        this.uHaloSize = uniform(0.7)
        this.uPool = uniform(0.3)

        this.groups = []

        this._build()
        if (this.debug?.active) this._debug()
    }

    /** Waits for the atlas and the lamp's model, which arrive late. */
    _build() {
        const { tinyAtlas, postModel } = this.experience.resources.items
        this.beam ??= postModel && tinyAtlas && lampPostBeam(postModel)
        if (!this.beam) return
        const materials = { wood: this._woodMaterial(tinyAtlas), flames: this._flameMaterial(), light: this._lightMaterial() }
        let seed = 0
        for (const name in GROUPS) this.groups.push(this._group(name, GROUPS[name], materials, seed++ * 4))
        this.ready = true
    }

    _group(name, torches, materials, firstSeed) {
        const wood = new PropBatch({ uv: 2, warm: 4 })
        const flames = new PropBatch({ base: 4, pick: 4 })
        const light = new PropBatch({ disc: 4, foot: 3, pick: 4 })
        torches.forEach((torch, i) => this._torch(wood, flames, light, torch, i, firstSeed + i, BAMBOO_GROUPS.includes(name)))

        const lit = new THREE.Vector4()
        const mesh = (batch, material, part) => {
            const m = new THREE.Mesh(batch.build(), material)
            m.name = `Torches_${name}_${part}`
            m.userData.lit = lit
            this.scene.add(m)
            return m
        }
        const group = {
            wood: mesh(wood, materials.wood, 'wood'),
            flames: mesh(flames, materials.flames, 'flames'),
            light: mesh(light, materials.light, 'light'),
            lit, state: torches.map(() => ({ on: false, age: 9 })), wait: 0
        }
        group.wood.castShadow = group.wood.receiveShadow = true
        group.light.renderOrder = 4

        // The flames' geometry is teardrops at the origin (their `base` moves
        // them) and the halos open in the shader: both are culled by the
        // bamboo's bounds.
        const bounds = group.wood.geometry.boundingSphere.clone()
        bounds.radius += 2
        for (const m of [group.flames, group.light]) {
            m.geometry.boundingSphere = bounds.clone()
            m.layers.set(FX_NO_OCCLUDE_LAYER)     // no say in the outlines
        }
        group.flames.visible = false
        return group
    }

    // ── Geometry ────────────────────────────────────────────────────────────

    _torch(wood, flames, light, torch, slot, index, bamboo) {
        const ground = (x, z) => this.experience.world?.groundHeightAt?.(x, z) ?? null
        const y = ground(torch.x, torch.z) ?? 0.204
        const to = THREE.MathUtils.degToRad(torch.to), lean = THREE.MathUtils.degToRad(torch.lean * (bamboo ? 1 : 0.4))
        const stand = new THREE.Matrix4()
            .makeRotationAxis(new THREE.Vector3(Math.sin(to), 0, -Math.cos(to)), lean)
            .setPosition(torch.x, y, torch.z)
        const at = (up) => stand.clone().multiply(new THREE.Matrix4().makeTranslation(0, up, 0))
        const still = new THREE.Matrix4()

        const seat = new THREE.Vector3(0, torch.h - 0.045, 0).applyMatrix4(stand)
        const pick = [0, 0, 0, 0]
        pick[slot] = 1
        /** A piece of the stand: `uvAt(i)` for its colour. */
        const cane = (geometry, matrix, uvAt) => wood.add(geometry, matrix, (name, x, yy, z, i) => {
            if (name === 'uv') return uvAt(i)
            const near = Math.max(0, 1 - Math.max(0, seat.y - yy) / 0.6) ** 2
            return pick.map((mine) => mine * near)
        })

        if (bamboo) this._bamboo(cane, at, stand, torch, index)
        else this._post(cane, at, torch, index)

        const collider = addPostCollider(this.experience.world?.physics, { x: torch.x, y, z: torch.z, h: torch.h })
        if (collider) this.colliders.push(collider)

        // Flame: a teardrop from 0 to 1, put in its place by the shader.
        const seed = index * 7.31 + 1.7
        flames.add(new THREE.LatheGeometry(DROP.map(([r, h]) => new THREE.Vector2(r, h)), 16), still,
            (name) => name === 'pick' ? pick : [seat.x, seat.y, seat.z, seed])

        // disc: xy across the disc (-1..1), z which of the three, w the seed.
        // foot: where a piece shrinks to when the torch is out.
        const foot = [torch.x, y, torch.z]
        const add = (geometry, matrix, what, disc, home, much = () => 1) => light.add(geometry, matrix, (name, x, yy, z, i) =>
            name === 'pick' ? pick.map((mine) => mine * much(x, z)) : name === 'foot' ? home : [...disc(x, z, i), what, seed])

        // Halo: a square with no size of its own, opened towards the camera.
        const heart = [seat.x, seat.y + FLAME_H * 0.42, seat.z]
        const corners = [[-1, 1], [1, 1], [-1, -1], [1, -1]]
        add(new THREE.PlaneGeometry(0, 0), new THREE.Matrix4().makeTranslation(...heart), HALO, (x, z, i) => corners[i], heart)

        // Pool and shadow: rings laid on the sand vertex by vertex, so they
        // take the dune's slope and bend with the planet as the ground does.
        // Fainter over grass: its tufts stand through the pool and take none of
        // it, and at full strength they were dark cut-outs on orange.
        const onDirt = (x, z) => {
            let dirt = 0
            for (const [dx, dz] of [[0, 0], [0.3, 0], [-0.3, 0], [0, 0.3], [0, -0.3]]) dirt += this.experience.world?.isDirtAt?.(x + dx, z + dz) ? 0.2 : 0
            return 0.25 + 0.75 * dirt
        }
        const lay = (what, cx, cz, reach, rings, lift, much) => {
            const disc = new THREE.RingGeometry(0.001, reach, 20, rings).rotateX(-Math.PI / 2)
            const p = disc.attributes.position
            for (let i = 0; i < p.count; i++) {
                const x = cx + p.getX(i), z = cz + p.getZ(i)
                p.setXYZ(i, x, (ground(x, z) ?? y) + lift, z)
            }
            add(disc, still, what, (x, z) => [(x - cx) / reach, (z - cz) / reach], foot, much)
        }
        lay(SHADE, torch.x, torch.z, 0.27, 2, POOL_LIFT * 0.6)
        lay(POOL, torch.x, torch.z, POOL_R, 7, POOL_LIFT, onDirt)
    }

    _bamboo(cane, at, stand, torch, index) {
        // The cane: four lengths, each swelling a little into the next knot.
        const top = torch.h - CUP.h + 0.02
        const profile = [], shade = []
        const point = (r, h, k) => { profile.push(new THREE.Vector2(r, h)); shade.push(k) }
        const knots = [0.24, 0.51, 0.77].map((f, i) => top * (f + 0.03 * Math.sin(index * 2.4 + i * 1.9)))
        point(CANE_R * 1.08, -SUNK, 0.95)
        point(CANE_R * 1.08, 0.015, 0.95)
        point(CANE_R * 1.05, 0.12, 0.66)
        knots.forEach((k, i) => {
            const r = CANE_R * (1.04 - 0.05 * i)
            point(r, k - 0.05, 0.56)
            point(r * 1.1, k - 0.016, 0.64)
            point(r * 1.3, k - 0.007, 0.98)
            point(r * 1.3, k + 0.007, 0.98)
            point(r * 1.04, k + 0.018, 0.24)
            point(r * 0.97, k + 0.1, 0.36)
        })
        point(CANE_R * 0.9, top, 0.6)
        const sides = 9
        cane(new THREE.LatheGeometry(profile, sides), stand, (i) => BAMBOO(shade[i % profile.length]))

        // Twine under the basket.
        for (let i = 0; i < 3; i++) {
            cane(new THREE.TorusGeometry(CANE_R * 1.12, 0.013, 5, 10).rotateX(Math.PI / 2),
                at(top - 0.045 + i * 0.021), () => TWINE(0.75 - 0.2 * (i % 2)))
        }

        // The basket: woven cells, a rim, and the dark of the wick inside.
        const cup = this._basket()
        cane(cup.geometry, at(torch.h - CUP.h), (i) => cup.uv[i])
        // Behind the weave, or daylight shows between one strip and the next.
        const lining = [0, 0.3, 0.65, 1].map((t) => new THREE.Vector2(cupRadius(t) - 0.005, t * CUP.h))
        cane(new THREE.LatheGeometry(lining, 12), at(torch.h - CUP.h), () => BAMBOO(1))
        cane(new THREE.TorusGeometry(CUP.high, 0.013, 6, 16).rotateX(Math.PI / 2), at(torch.h), () => BAMBOO(0.3))
        cane(new THREE.CircleGeometry(CUP.high, 12).rotateX(-Math.PI / 2), at(torch.h - 0.008), () => ATLAS.iron(1))
    }

    /**
     * The wooden one: the street lamps' beam, a board, and a square bowl of
     * two planks a side. The bowl is one piece, mitred at the corners, with a
     * stake over each of them: like the fences, all posts and boards.
     */
    _post(wood, at, torch, index) {
        const { girth, bowl, low, high, wall, stake, over, bevel } = POST
        const turned = (up) => at(up).multiply(new THREE.Matrix4().makeRotationY(Math.sin(index * 5.3) * 0.35))
        const foot = torch.h - bowl

        const beamUv = this.beam.geometry.attributes.uv
        wood(this.beam.geometry.clone(),
            turned(-SUNK).scale(new THREE.Vector3(girth, (foot + SUNK) / this.beam.height, girth)),
            (i) => [beamUv.getX(i), beamUv.getY(i)])

        // A block with every edge planed, `half` wide at its foot and `top` at its head.
        const block = (half, height, top = half) => {
            const b = bevel, k = top / half
            const rings = [[half - b, 0, 0], [half, b, 0], [half * k, height - b, 0], [half * k - b, height, 0]]
            return squareLathe([[0, 0], ...rings.map(([r, h]) => [r, h]), [0, height]], b)
        }
        wood(block(low + 0.03, 0.036), turned(foot - 0.03), () => ATLAS.wood(0.75))

        // Outside up, over the rim, and down the inside. The step between the
        // two planks is a groove, dark at its bottom.
        const out = (t) => low + (high - low) * t
        const profile = [
            [out(0), 0, 0.85], [out(0.44), 0.44, 0.45], [out(0.47) - 0.01, 0.465, 1.2], [out(0.53) - 0.01, 0.515, 1.2], [out(0.56), 0.54, 0.6],
            [out(0.96), 0.96, 0.05], [out(1) - 0.007, 1, 0], [out(1) - wall, 1, 0.1], [out(0.55) - wall, 0.55, 1]
        ]
        const shell = squareLathe(profile.map(([r, t]) => [r, t * bowl]), 0)
        wood(shell, turned(foot), (i) => ATLAS.wood(profile[shell.userData.row[i]][2]))

        const lean = Math.atan2((high - low) * Math.SQRT2, bowl)
        for (let k = 0; k < 4; k++) {
            const tall = bowl + over + Math.sin(index * 12.9 + k * 7.7) * 0.006
            const g = block(stake / 2, tall)
            const y = Array.from({ length: g.attributes.position.count }, (_, i) => g.attributes.position.getY(i) / tall)
            const r = (low - 0.002) * Math.SQRT2
            wood(g.rotateY(Math.PI / 4).rotateZ(-lean).translate(r, -0.004, 0),
                turned(foot).multiply(new THREE.Matrix4().makeRotationY(Math.PI / 4 + k * Math.PI / 2)),
                (i) => ATLAS.wood(0.7 - 0.65 * y[i]))
        }
        // The coals: dark wood by day, and the flame lights them.
        const inside = out(0.75) - wall + 0.004
        wood(new THREE.PlaneGeometry(inside * 2, inside * 2).rotateX(-Math.PI / 2), turned(foot + bowl * 0.75), () => ATLAS.wood(1.15))
    }

    /** Five rounds of cells, in and out by turns. Every cell has its own
     *  vertices: the weave is a change of colour as much as of depth. */
    _basket() {
        const rows = 5, cells = 10
        const pos = [], nor = [], uv = [], index = []
        for (let r = 0; r < rows; r++) for (let c = 0; c < cells; c++) {
            const over = (r + c) % 2 === 0
            const first = pos.length / 3
            for (let i = 0; i < 3; i++) for (let j = 0; j < 2; j++) {
                const a = (c + i / 2) / cells * Math.PI * 2
                const t = (r + j) / rows
                const out = cupRadius(t) + (i === 1 ? (over ? 0.013 : -0.001) : 0.002)
                pos.push(Math.cos(a) * out, t * CUP.h, Math.sin(a) * out)
                // Rounded across: each strip catches the light on its own.
                const b = a + (i - 1) * (over ? 0.35 : -0.2), up = (j - 0.5) * 0.8 - 0.15
                const n = new THREE.Vector3(Math.cos(b), up, Math.sin(b)).normalize()
                nor.push(n.x, n.y, n.z)
                uv.push(over ? BAMBOO(0.4 + 0.2 * (1 - j)) : BAMBOO(0.86 + 0.12 * (1 - j)))
            }
            for (let i = 0; i < 2; i++) {
                const a = first + i * 2
                index.push(a, a + 1, a + 2, a + 2, a + 1, a + 3)
            }
        }
        const geometry = new THREE.BufferGeometry()
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
        geometry.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3))
        geometry.setIndex(index)
        return { geometry, uv }
    }

    // ── Materials ───────────────────────────────────────────────────────────

    /** The fences' material, with the flame's glow on what is just under it.
     *  `warm` is `pick` times how much each vertex gets. */
    _woodMaterial(map) {
        const material = createStylizedPropNodeMaterial({ map })
        material.name = 'TorchesWood'
        const base = vec4(material.outputNode)
        const warm = varying(this.uLit.dot(attribute('warm', 'vec4')))
        material.outputNode = vec4(base.rgb.mul(vec3(2.6, 1.25, 0.35).mul(warm).add(1)), base.a)
        return material
    }

    /** The breathing of a flame, shared with its light. Around 1. */
    _flicker(seed) {
        return sin(time.mul(5.3).add(seed.mul(3))).mul(0.05)
            .add(sin(time.mul(8.9).add(seed.mul(5))).mul(0.035))
            .add(sin(time.mul(1.7).add(seed)).mul(0.035)).add(1)
    }

    /**
     * A candle's flame: one solid teardrop, yellow where it looks at you and
     * amber to orange round it and up. Nothing eats it and nothing in it is
     * white: with noise it read as a shell with holes, and a pale burning edge
     * left a white cap on the tip.
     *
     * The shape comes from positionGeometry: positionLocal reaches the
     * fragment already bent by the planet (see CLAUDE.md).
     */
    _flameMaterial() {
        const material = new THREE.MeshBasicNodeMaterial()
        material.name = 'TorchesFlames'
        material.fog = false

        const base = attribute('base', 'vec4')
        const seed = base.w
        const lit = this.uLit.dot(attribute('pick', 'vec4'))
        const P = positionGeometry
        const h = P.y

        const t = time.add(seed.mul(9))
        const sway = h.mul(h)
        const waveX = sin(t.mul(2.3)).mul(0.1).add(sin(h.mul(4).sub(t.mul(6.1))).mul(0.055))
        const waveZ = cos(t.mul(1.9)).mul(0.07).add(cos(h.mul(3.4).sub(t.mul(5.2))).mul(0.045))
        // It swells as it climbs, and the swelling runs up to the tip.
        const swell = sin(h.mul(8).sub(t.mul(7.4))).mul(0.07).mul(smoothstep(0.15, 0.5, h)).add(1)
        const wide = lit.min(1).mul(0.112).mul(sin(t.mul(7.1)).mul(0.03).add(1)).mul(swell)
        const tall = lit.mul(FLAME_H).mul(this._flicker(seed))
        material.positionNode = base.xyz.add(vec3(
            P.x.mul(wide).add(waveX.mul(sway).mul(lit)),
            h.mul(tall),
            P.z.mul(wide).add(waveZ.mul(sway).mul(lit))))

        const height = varying(h, 'vTorchFlame')
        const facing = normalWorld.dot(cameraPosition.sub(positionWorld).normalize()).abs().clamp(0, 1)
        const outer = mix(color('#ff9a2a'), color('#ff4d12'), smoothstep(0.25, 0.95, height))
        // The heart: low in the flame and where it looks at you.
        const heart = facing.mul(facing).mul(falloff(0.78, 0.12, height))
        material.colorNode = mix(outer, color('#ffd070'), heart.mul(0.9)).mul(this.uGlow)
        excludeFromAO(material)
        return material
    }

    /**
     * Halos and pools add their light, the shadow at the foot takes some
     * away, in one draw: the source goes in as it is and its alpha is only
     * how much of what is behind it to remove.
     */
    _lightMaterial() {
        const material = new THREE.MeshBasicNodeMaterial()
        material.name = 'TorchesLight'
        material.fog = false
        const disc = attribute('disc', 'vec4')
        const isHalo = disc.z.max(0), isShade = disc.z.negate().max(0)
        const lit = this.uLit.dot(attribute('pick', 'vec4'))
        // The halo stands upright behind the post, stretched to look round from
        // above. Squarely facing the camera and through the flame, it cut the
        // bowl in two: boards behind it took the glow and those in front did
        // not, in hard dark wedges. The wood has its own glow (`_woodMaterial`).
        const look = attribute('foot', 'vec3').sub(cameraPosition)
        const flat = length(look.xz).max(1e-3), away = look.xz.div(flat)
        const steep = look.y.negate().div(flat).clamp(0, 1.5)
        const rise = disc.y.mul(this.uHaloSize).mul(steep.mul(steep).add(1).sqrt()).sub(steep.mul(HALO_BACK))
        const side = disc.x.mul(this.uHaloSize)
        const open = vec3(away.y.negate().mul(side).add(away.x.mul(HALO_BACK)), rise, away.x.mul(side).add(away.y.mul(HALO_BACK)))
        const out = lit.add(isShade).lessThan(0.002)
        material.positionNode = out.select(attribute('foot', 'vec3'), positionGeometry.add(open.mul(isHalo)))

        const soft = float(1).sub(length(disc.xy)).clamp(0, 1)
        const halo = soft.pow(2.6).mul(this.uHalo)
        // Flat in the middle and gone at the rim: a patch of light, not a dot.
        // And not against the cane: lifted off the sand as it is, it would
        // paint a bright ring around its foot.
        const pool = smoothstep(0, 1, soft).pow(1.25).mul(this.uPool)
            .mul(smoothstep(CANE_R * 1.1 / POOL_R, 0.09 / POOL_R, length(disc.xy)))
        const strength = varying(lit.mul(this._flicker(disc.w)))
        const glow = mix(pool, halo, isHalo).mul(strength).mul(isShade.oneMinus())
        const shade = smoothstep(0, 0.9, soft).mul(lit.min(1).mul(-0.26).add(0.4)).mul(isShade)
        material.outputNode = vec4(vec3(color('#ffa04a')).mul(glow), shade)
        material.blending = THREE.CustomBlending
        material.blendSrc = THREE.OneFactor
        material.blendDst = THREE.OneMinusSrcAlphaFactor
        material.transparent = true
        material.depthWrite = false
        material.polygonOffset = true
        material.polygonOffsetFactor = -1
        material.polygonOffsetUnits = -2
        ignoreAO(material)
        return material
    }

    // ── World ───────────────────────────────────────────────────────────────

    update() {
        if (!this.ready) this._build()
        if (!this.ready) return
        const night = this.experience.world?.environment?.lampFactor ?? 0
        if (night === this._night && this._still) return
        const dt = Math.min(this.experience.time.delta * 0.001, 0.1)
        // Arriving at night they are already burning.
        const arrive = this._night === undefined
        this._night = night
        this._still = true

        for (const group of this.groups) this._burn(group, night, dt, arrive)
    }

    _burn(group, night, dt, arrive) {
        const { state, lit } = group
        let any = false
        group.wait -= dt
        state.forEach((s, i) => {
            const on = night > (i + 0.5) / state.length * 0.8
            if (arrive) s.on = on
            else if (s.on !== on) {
                // Never two at once, however fast the hour goes by.
                if (group.wait <= 0) { s.on = on; s.age = 0; group.wait = 0.45 }
                this._still = false
            }
            s.age += dt
            if (s.age < 1.2) this._still = false
            const k = s.on ? 1 - Math.exp(-5.5 * s.age) * Math.cos(9 * s.age) : Math.max(0, 1 - s.age * 2.5)
            lit.setComponent(i, k)
            any ||= k > 0.001
        })
        group.flames.visible = any
    }

    destroy() {
        for (const { wood, flames, light } of this.groups) for (const mesh of [wood, flames, light]) {
            mesh.removeFromParent()
            mesh.geometry.dispose()
            mesh.material.dispose()
        }
    }

    _debug() {
        const f = this.debug.ui.addFolder('Antorchas')
        f.close()
        f.add(this.uGlow, 'value', 0, 3, 0.05).name('Brillo de la llama')
        f.add(this.uHalo, 'value', 0, 1.5, 0.01).name('Halo')
        f.add(this.uHaloSize, 'value', 0.1, 1.5, 0.01).name('Tamaño del halo')
        f.add(this.uPool, 'value', 0, 1, 0.01).name('Luz en el suelo')
    }
}

/**
 * A square piece turned from a profile of [half width, height]: four flat
 * sides that meet at true corners. `cut` planes the four upright edges.
 * userData.row: which point of the profile each vertex came from.
 */
function squareLathe(profile, cut) {
    const plan = (r) => {
        const c = Math.min(cut, r)
        return c > 0 ? [[r, c - r], [r, r - c], [r - c, r], [c - r, r], [-r, r - c], [-r, c - r], [c - r, -r], [r - c, -r]]
            : [[r, -r], [r, r], [-r, r], [-r, -r]]
    }
    const pos = [], row = [], sides = cut > 0 ? 8 : 4
    for (let j = 0; j + 1 < profile.length; j++) {
        const a = profile[j][0] > 0 ? plan(profile[j][0]) : null, b = profile[j + 1][0] > 0 ? plan(profile[j + 1][0]) : null
        for (let i = 0; i < sides; i++) {
            const n = (i + 1) % sides
            const at = (ring, j0, k) => { pos.push(ring ? ring[k][0] : 0, profile[j0][1], ring ? ring[k][1] : 0); row.push(j0) }
            if (a) { at(a, j, i); at(b, j + 1, b ? i : 0); at(a, j, n) }
            if (b) { at(b, j + 1, i); at(b, j + 1, n); at(a, j, a ? n : 0) }
        }
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    g.computeVertexNormals()
    g.userData.row = row
    return g
}
