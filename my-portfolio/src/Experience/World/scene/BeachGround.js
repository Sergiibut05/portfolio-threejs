import * as THREE from 'three'

/**
 * The beach's walkable ground.
 *
 * The island's floor collider is one flat slab (y = 0.19) with a straight ramp
 * at the shore. That is right everywhere but on the beach, where the drawn sand
 * climbs a dune on the west side and curves down into the water: the character
 * walked INSIDE the dune. So the slab is cut open under the beach and a grid
 * that follows the drawn floor (`floor.heightAt`) goes in the hole.
 *
 * A grid and not the floor's own triangles, so that flat cells can be merged:
 * most of the beach is still a handful of triangles.
 */

// A little past the invisible walls on the west, east and south, so the seams
// there are out of reach. The north side is where he walks in: the drawn
// ground is dead flat along it, and the grid starts exactly at slab height.
const RECT = { x0: -12.5, x1: 13.75, z0: 35, z1: 49.5 }
const STEP = 0.25

/** The slab sits this far under the drawn ground on the whole island, and the
 *  soles were set by eye on top of that: the beach has to keep the same gap. */
const DRAWN_OVER_SLAB = 0.0125

const _v = new THREE.Vector3()

/** Whether (x, z) is where the collider follows the drawn sand. */
export function onBeachGround(x, z) {
    return x > RECT.x0 && x < RECT.x1 && z > RECT.z0 && z < RECT.z1
}

/**
 * @param {THREE.Mesh[]} meshes  every collider mesh, matrices up to date
 * @param {?object} floor        the drawn floor (Floor.js)
 * @returns {THREE.Mesh[]} the meshes to build colliders from
 */
export function fitBeachGround(meshes, floor) {
    const slab = findSlab(meshes)
    if (!slab || floor?.heightAt?.((RECT.x0 + RECT.x1) / 2, (RECT.z0 + RECT.z1) / 2) == null) {
        console.warn('BeachGround: no floor to follow, the beach keeps its flat collider')
        return meshes
    }
    const top = slab.bounds.max.y
    return [
        ...meshes.filter((m) => m !== slab.mesh),
        cutSlab(slab.mesh),
        buildSand(floor, top)
    ]
}

/** The ground slab: the lowest mesh that spans the whole beach. Found by shape,
 *  because the names in Collaiders.glb change when it is exported again. */
function findSlab(meshes) {
    let best = null
    for (const mesh of meshes) {
        const bounds = new THREE.Box3().setFromObject(mesh)
        if (bounds.min.x > RECT.x0 || bounds.max.x < RECT.x1) continue
        if (bounds.min.z > RECT.z0 || bounds.max.z < RECT.z1 - 1) continue
        if (!best || bounds.max.y < best.bounds.max.y) best = { mesh, bounds }
    }
    return best
}

/** The slab's triangles, in world space, minus what falls inside RECT. */
function cutSlab(mesh) {
    const pos = mesh.geometry.attributes.position
    const index = mesh.geometry.index
    const count = index ? index.count : pos.count
    const out = []
    const vertex = (i) => {
        _v.fromBufferAttribute(pos, index ? index.getX(i) : i).applyMatrix4(mesh.matrixWorld)
        return [_v.x, _v.y, _v.z]
    }
    // Peel off what lies beyond each side; whatever survives all four is inside.
    const sides = [[0, RECT.x0, -1], [0, RECT.x1, 1], [2, RECT.z0, -1], [2, RECT.z1, 1]]
    for (let i = 0; i < count; i += 3) {
        let rest = [vertex(i), vertex(i + 1), vertex(i + 2)]
        for (const [axis, at, sign] of sides) {
            pushFan(out, clip(rest, axis, at, sign))
            rest = clip(rest, axis, at, -sign)
        }
    }
    return worldMesh(`${mesh.name}:sinPlaya`, new Float32Array(out))
}

/** The part of a convex polygon where sign · (p[axis] − at) ≥ 0. */
function clip(polygon, axis, at, sign) {
    const out = []
    for (let i = 0; i < polygon.length; i++) {
        const a = polygon[i], b = polygon[(i + 1) % polygon.length]
        const da = (a[axis] - at) * sign, db = (b[axis] - at) * sign
        if (da >= 0) out.push(a)
        if (da * db < 0) {
            const t = da / (da - db)
            out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t])
        }
    }
    return out
}

function pushFan(out, polygon) {
    for (let i = 2; i < polygon.length; i++) out.push(...polygon[0], ...polygon[i - 1], ...polygon[i])
}

/** The drawn sand as a grid, flat cells merged into rectangles. */
function buildSand(floor, top) {
    const nx = Math.round((RECT.x1 - RECT.x0) / STEP), nz = Math.round((RECT.z1 - RECT.z0) / STEP)
    const xAt = (i) => RECT.x0 + i * STEP, zAt = (j) => RECT.z0 + j * STEP
    const W = nx + 1
    const heights = new Float32Array(W * (nz + 1))
    for (let j = 0; j <= nz; j++) {
        for (let i = 0; i <= nx; i++) {
            const drawn = floor.heightAt(xAt(i), zAt(j))
            const d = drawn == null ? 0 : drawn - DRAWN_OVER_SLAB - top
            // Millimetres are noise: exactly slab height there and along the
            // seam, eased in so that the threshold is not a step itself.
            const keep = j === 0 ? 0 : THREE.MathUtils.smoothstep(Math.abs(d), 0.003, 0.012)
            heights[j * W + i] = top + d * keep
        }
    }

    const vertices = [], indices = [], ids = new Map()
    const id = (i, j) => {
        const k = j * W + i
        if (!ids.has(k)) {
            ids.set(k, vertices.length / 3)
            vertices.push(xAt(i), heights[k], zAt(j))
        }
        return ids.get(k)
    }
    const quad = (i0, j0, i1, j1) => {
        const a = id(i0, j0), b = id(i1, j0), c = id(i0, j1), d = id(i1, j1)
        // Split along the diagonal that bends less: no ridges across the slope.
        const ad = Math.abs(vertices[a * 3 + 1] - vertices[d * 3 + 1])
        const bc = Math.abs(vertices[b * 3 + 1] - vertices[c * 3 + 1])
        if (ad < bc) indices.push(a, c, d, a, d, b)
        else indices.push(a, c, b, b, c, d)
    }

    const topF = Math.fround(top)
    const flat = (i, j) => heights[j * W + i] === topF && heights[j * W + i + 1] === topF &&
        heights[(j + 1) * W + i] === topF && heights[(j + 1) * W + i + 1] === topF
    const done = new Uint8Array(nx * nz)
    for (let j = 0; j < nz; j++) {
        for (let i = 0; i < nx; i++) {
            if (done[j * nx + i]) continue
            if (!flat(i, j)) { quad(i, j, i + 1, j + 1); continue }
            const free = (a, b) => flat(a, b) && !done[b * nx + a]
            let i1 = i + 1, j1 = j + 1
            while (i1 < nx && free(i1, j)) i1++
            grow: while (j1 < nz) {
                for (let a = i; a < i1; a++) if (!free(a, j1)) break grow
                j1++
            }
            for (let b = j; b < j1; b++) done.fill(1, b * nx + i, b * nx + i1)
            quad(i, j, i1, j1)
        }
    }

    const mesh = worldMesh('BeachGround', new Float32Array(vertices), indices)
    // Its box reaches the top of the dune, so it overlaps the volleyball court's:
    // PatioScene.suspendCollidersIn must not take the ground from under him.
    mesh.userData.walkable = true
    return mesh
}

function worldMesh(name, vertices, indices) {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(vertices, 3))
    if (indices) geometry.setIndex(indices)
    const mesh = new THREE.Mesh(geometry)
    mesh.name = name
    return mesh
}
