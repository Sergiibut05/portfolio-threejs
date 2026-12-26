/**
 * CliffWalls — the cliffs around the patio (walls.glb), painted in strata by
 * TSL/CliffShader.js instead of two flat swatches of the Forest atlas.
 *
 * One merged mesh, one draw. What this file adds is `aStrata`, baked once per
 * vertex: metres above the lower ledge, above the upper ledge, and below the
 * wall's top. The model's ledges rise and fall by half a metre along the wall
 * and the river banks sit lower than the back wall, so no single height could
 * tell a shader where a seam goes.
 */
import * as THREE from 'three'
import Experience from '../../Experience.js'
import { mergeStaticMeshes } from './SceneUtils.js'
import { applyDefaultLighting } from './DefaultLighting.js'
import { createCliffUniforms, cliffColorNode, cliffNormalNode } from '../TSL/CliffShader.js'

/** A ledge whose face starts less than this under the wall's top is the upper one. */
const UPPER_LEDGE_MAX_DEPTH = 1.25
/** The ledges' usual depth, for stretches of wall that have none nearby. */
const DEFAULT_DEPTH = [1.95, 0.8]
/** How far along the wall a vertex looks for its ledges and its top. */
const REACH = 1.6

const cellKey = (i, j) => i * 65536 + j

/** Vertices bucketed in square ground cells of `size` metres. */
class GroundIndex {
    constructor(points, size = REACH) {
        this.size = size
        this.cells = new Map()
        for (const p of points) {
            const key = cellKey(Math.floor(p.x / size), Math.floor(p.z / size))
            if (!this.cells.has(key)) this.cells.set(key, [])
            this.cells.get(key).push(p)
        }
    }

    /** Calls fn(point, groundDistance) for every point within `radius` (<= size). */
    each(x, z, radius, fn) {
        const cx = Math.floor(x / this.size), cz = Math.floor(z / this.size)
        for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
            const cell = this.cells.get(cellKey(cx + i, cz + j))
            if (!cell) continue
            for (const p of cell) {
                const d2 = (p.x - x) ** 2 + (p.z - z) ** 2
                if (d2 <= radius * radius) fn(p, Math.sqrt(d2))
            }
        }
    }

    /** Height at a ground position, from the points around it. Null if none. */
    height(x, z) {
        let sum = 0, weight = 0
        this.each(x, z, REACH, (p, d) => {
            const w = 1 / (d * d * d + 1e-5)
            sum += p.y * w
            weight += w
        })
        return weight ? sum / weight : null
    }
}

/** Bake `aStrata` (see the file header) onto the merged wall. */
export function bakeStrata(geometry) {
    const pos = geometry.attributes.position
    const nor = geometry.attributes.normal
    const points = []
    for (let i = 0; i < pos.count; i++) {
        points.push({ x: pos.getX(i), y: pos.getY(i), z: pos.getZ(i), up: nor.getY(i) })
    }
    const all = new GroundIndex(points, 0.45)

    // The top edge: vertices with nothing above them.
    const crest = new GroundIndex(points.filter((p) => {
        let highest = true
        all.each(p.x, p.z, 0.45, (q) => { if (q.y > p.y + 0.15) highest = false })
        return highest
    }))
    for (const p of points) p.top = crest.height(p.x, p.z) ?? p.y

    // The ledges: narrow faces that look up, two rows of vertices each. The
    // front row, the lower one, is where the seam starts.
    const ledge = points.filter((p) => p.up > 0.45 && p.top - p.y > 0.2)
    const ledgeIndex = new GroundIndex(ledge, 0.24)
    for (const p of ledge) {
        p.front = p.y
        ledgeIndex.each(p.x, p.z, 0.24, (q) => {
            if (q.y < p.front && p.y - q.y < 0.3) p.front = q.y
        })
    }
    // Upper or lower: by the other ledge, where one stands over or under it.
    // Depth under the top only decides alone, because beside the river's cave
    // the top jumps up a metre and the ledges do not.
    const ledgeColumns = new GroundIndex(ledge, 0.5)
    const isUpper = (p) => {
        let above = false, below = false
        ledgeColumns.each(p.x, p.z, 0.5, (q) => {
            if (q.front > p.front + 0.6) above = true
            if (q.front < p.front - 0.6) below = true
        })
        return above === below ? p.top - p.front < UPPER_LEDGE_MAX_DEPTH : below
    }
    const rows = [ledge.filter((p) => !isUpper(p)), ledge.filter(isUpper)].map((row) => ({
        members: new GroundIndex(row, 0.24),
        front: new GroundIndex(row.filter((p) => p.y - p.front < 0.02))
    }))

    const strata = new Float32Array(pos.count * 3)
    points.forEach((p, i) => {
        rows.forEach(({ members, front }, r) => {
            // On the ledge itself (or on a face that shares its edge), its own
            // front row; elsewhere, the front row interpolated along the wall.
            let base = null
            members.each(p.x, p.z, 0.02, (q) => { if (Math.abs(q.y - p.y) < 0.02) base = q.front })
            base ??= front.height(p.x, p.z) ?? p.top - DEFAULT_DEPTH[r]
            strata[i * 3 + r] = p.y - base
        })
        strata[i * 3 + 2] = p.top - p.y
    })
    geometry.setAttribute('aStrata', new THREE.BufferAttribute(strata, 3))
}

export default class CliffWalls {
    constructor(gltf) {
        this.experience = new Experience()
        this.scene = this.experience.scene

        if (!gltf || !gltf.scene) {
            console.warn('CliffWalls: missing gltf.scene')
            return
        }

        this.root = gltf.scene
        this.root.name = 'StaticPiece:walls'

        this.uniforms = createCliffUniforms()
        this.material = new THREE.MeshLambertNodeMaterial()
        this.material.colorNode = cliffColorNode(this.uniforms)
        this.material.normalNode = cliffNormalNode
        applyDefaultLighting(this.material)

        this.root.traverse((child) => {
            if (!child.isMesh) return
            child.material?.dispose?.()
            child.material = this.material
            child.castShadow = true
            child.receiveShadow = true
        })
        mergeStaticMeshes(this.root, { attributes: ['position', 'normal'] })
        this.root.traverse((child) => { if (child.isMesh) bakeStrata(child.geometry) })

        this.scene.add(this.root)

        if (this.experience.debug?.active) this._setupGUI()
    }

    _setupGUI() {
        const u = this.uniforms
        const f = this.experience.debug.ui.addFolder('Paredes (estratos)')
        f.close()
        const color = (key, name) => f.addColor(u[key], 'value').name(name)
        color('uCrumb', 'Labio de tierra')
        color('uCrumbDark', 'Sombra y piedras oscuras')
        color('uPeach', 'Melocotón')
        color('uGold', 'Dorado')
        color('uGoldDeep', 'Dorado hondo')
        color('uYellow', 'Amarillo')
        color('uOchre', 'Ocre (pie)')
        color('uLip', 'Repisa de arriba')
        color('uSeam', 'Repisa de abajo y piedras')
        f.add(u.uCrumbDepth, 'value', 0, 0.9, 0.01).name('Labio: caída (m)')
        f.add(u.uSmear, 'value', 0, 0.3, 0.01).name('Vetas')
        f.add(u.uRagged, 'value', 0, 0.3, 0.01).name('Bordes irregulares')
        f.add(u.uPebbles, 'value', 0, 1, 0.01).name('Piedrecitas')
    }
}
