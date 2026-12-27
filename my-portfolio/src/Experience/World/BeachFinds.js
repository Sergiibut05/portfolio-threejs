import * as THREE from 'three'
import { attribute, vec4 } from 'three/tsl'
import Experience from '../Experience.js'
import { dayNightLitTint } from './DayNight.js'
import { applyDefaultLighting } from './scene/DefaultLighting.js'
import { PropBatch } from './scene/PropParts.js'
import { SHELL, STAR, clam, conch, driftwood, scallop, starfish } from './scene/SeaShells.js'

/**
 * What the sea leaves on the beach: shells, starfish and two washed logs, in a
 * few handfuls along the tide line with bare sand between them (spread evenly
 * they read as a pattern). Bigger than life, to be told apart from the normal
 * camera. The lowest are on the damp sand, where the longest waves arrive (z ~ 48.4).
 *
 * Everything is one static draw, the soft contact shadows included: they are
 * discs that follow the sand, with their own alpha. That is why the material is
 * transparent (and still writes depth: the pieces themselves are opaque), and it
 * draws before the water (renderOrder 1), which reads the depth for its foam.
 *
 * Free on purpose: the bottle's corner at (-2.5, 48.6) and the sandcastle.
 */

// [kind, x, z, size in metres, colour, yaw, rise, sink]
//   rise  how far the fan stands up out of the sand, leaning back (degrees)
//   sink  share of `size` that is under the sand
const FINDS = [
    // West, at the foot of the dune.
    ['log', -10.3, 47.75, 1.05, null, 22, 0, 0.012],
    ['scallop', -9.45, 48.1, 0.22, SHELL.pink, -18, 42, 0.03],
    // On the damp sand, past where the crabs walk.
    ['star', -6.35, 47.85, 0.31, STAR.coral, 14, 6, 0.015],
    ['clam', -5.8, 48.08, 0.18, SHELL.cream, 24, 14, 0.03],
    ['scallop', -5.95, 47.6, 0.22, SHELL.lilac, 24, 38, 0.03],
    // By the way down to the water.
    ['conch', 0.35, 47.7, 0.27, SHELL.peach, 28, 0, 0],
    ['clam', 0.78, 47.98, 0.16, SHELL.lilac, -30, 16, 0.03],
    // Below the castle: what was left over.
    ['star', 5.7, 47.62, 0.29, STAR.mustard, -12, 6, 0.015],
    ['scallop', 6.2, 47.42, 0.21, SHELL.cream, -26, 40, 0.03],
    ['conch', 6.2, 47.95, 0.23, SHELL.lilac, 160, 0, 0],
    // East, the second log and what it caught.
    ['log', 10.7, 47.9, 1.25, null, -14, 0, 0.012],
    ['star', 10.0, 48.22, 0.28, STAR.coral, 40, 8, 0.015],
    ['conch', 11.62, 48.12, 0.24, SHELL.pink, 200, 0, 0],
    ['scallop', 9.5, 47.85, 0.19, SHELL.peach, 30, 36, 0.03]
]

const SHADOW = new THREE.Color(0x3a1c0c)
const SHADOW_ALPHA = 0.42
const UP = new THREE.Vector3(0, 1, 0)
const rad = THREE.MathUtils.degToRad

function seeded(seed) {
    return () => {
        seed = (seed + 0x6d2b79f5) | 0
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}

export default class BeachFinds {
    constructor() {
        const experience = new Experience()
        const world = experience.world
        this.scene = experience.scene
        const height = (x, z) => world.groundHeightAt(x, z) ?? 0.15

        const batch = new PropBatch({ color: 4 })
        const random = seeded(7)
        // Shadows first: within the draw, the pieces go over them.
        for (const find of FINDS) this._addShadow(batch, find, height)
        for (const find of FINDS) this._addPiece(batch, find, height, random)

        const material = applyDefaultLighting(new THREE.MeshLambertNodeMaterial({
            transparent: true, depthWrite: true, side: THREE.DoubleSide
        }))
        material.forceSinglePass = true
        material.colorNode = attribute('color', 'vec4').mul(vec4(dayNightLitTint, 1))

        this.mesh = new THREE.Mesh(batch.build(), material)
        this.mesh.name = 'BeachFinds'
        this.mesh.castShadow = false        // palm-sized: the map's texel is ~5 cm
        this.mesh.receiveShadow = true
        this.scene.add(this.mesh)
    }

    /** Stands on the sand at (x, z), square to its slope, turned by `yaw`. */
    _seat([, x, z, , , yaw], height) {
        const e = 0.12
        const normal = new THREE.Vector3(
            height(x - e, z) - height(x + e, z), 2 * e, height(x, z - e) - height(x, z + e)).normalize()
        const turn = new THREE.Quaternion().setFromUnitVectors(UP, normal)
            .multiply(new THREE.Quaternion().setFromAxisAngle(UP, rad(yaw)))
        return new THREE.Matrix4().compose(new THREE.Vector3(x, height(x, z), z), turn, new THREE.Vector3(1, 1, 1))
    }

    _addPiece(batch, find, height, random) {
        const [kind, , , size, colour, , rise, sink] = find
        const seat = this._seat(find, height)
        const put = (parts, local) => {
            const m = seat.clone().multiply(new THREE.Matrix4().makeTranslation(0, -sink * size, 0))
                .multiply(local).multiply(new THREE.Matrix4().makeScale(size, size, size))
            for (const g of parts) {
                const c = g.attributes.color
                batch.add(g, m, (name, x, y, z, i) => [c.getX(i), c.getY(i), c.getZ(i), 1])
            }
        }
        const tilt = (deg) => new THREE.Matrix4().makeRotationX(rad(deg))

        if (kind === 'scallop') put(scallop(colour), tilt(rise))
        else if (kind === 'clam') put(clam(colour), tilt(rise))
        else if (kind === 'star') put(starfish(colour, random), tilt(rise))
        else if (kind === 'conch') put(conch(colour), new THREE.Matrix4().makeTranslation(0, 0.2 * size, 0).multiply(tilt(-35)))
        else if (kind === 'log') put(driftwood(random), new THREE.Matrix4().makeTranslation(0, 0.045 * size, 0))
    }

    /** A soft oval on the sand, fading out; its rim dips under, or its edge would show. */
    _addShadow(batch, find, height) {
        const [kind, x, z, size, , yaw] = find
        const long = kind === 'log'
        // Fans and valves reach out from their hinge, not around it.
        const ahead = kind === 'scallop' ? 0.36 : kind === 'clam' ? 0.4 : 0
        const rx = size * (long ? 0.6 : kind === 'star' ? 0.62 : kind === 'conch' ? 0.66 : 0.72)
        const rz = size * (long ? 0.17 : kind === 'star' ? 0.62 : kind === 'conch' ? 0.45 : 0.66)
        const c = Math.cos(rad(yaw)), s = Math.sin(rad(yaw))
        const RINGS = 6, SIDES = 20
        const position = [], alpha = [], index = []
        for (let j = 0; j <= RINGS; j++) {
            const k = j / RINGS
            for (let i = 0; i < SIDES; i++) {
                const a = i / SIDES * 2 * Math.PI
                const lx = Math.cos(a) * rx * k, lz = Math.sin(a) * rz * k - ahead * size
                const wx = x + lx * c + lz * s, wz = z - lx * s + lz * c
                position.push(wx, height(wx, wz) + 0.008 - 0.016 * k ** 9, wz)
                alpha.push(SHADOW_ALPHA * (1 - THREE.MathUtils.smoothstep(k, 0.3, 0.82)))
                if (j) {
                    const n = (i + 1) % SIDES, o = (j - 1) * SIDES, q = j * SIDES
                    index.push(o + i, q + n, q + i, o + i, o + n, q + n)
                }
            }
        }
        const g = new THREE.BufferGeometry()
        g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3))
        g.setIndex(index)
        g.computeVertexNormals()
        batch.add(g, new THREE.Matrix4(), (name, _x, _y, _z, i) => [SHADOW.r, SHADOW.g, SHADOW.b, alpha[i]])
    }

    // Nothing moves: one static mesh, culled by its own bounds.
    update() {}

    destroy() {
        this.scene.remove(this.mesh)
        this.mesh.geometry.dispose()
        this.mesh.material.dispose()
    }
}
