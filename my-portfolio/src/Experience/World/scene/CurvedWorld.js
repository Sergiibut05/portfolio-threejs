import * as THREE from 'three'
import { uniform, vec3, vec4, positionLocal, modelWorldMatrix, modelWorldMatrixInverse, renderGroup } from 'three/tsl'

/**
 * Small-planet curvature, Petit Planet style: the island bends away below the
 * horizon with distance from the player, as if it were the top of a tiny
 * planet.
 *
 * Nothing is modelled on a sphere. Every vertex is lowered, in the vertex
 * shader, by
 *
 *     drop = k · |xz − origin|²        k = 1 / (2 · planetRadius)
 *
 * which is the paraboloid that matches a sphere of that radius near the top.
 * The origin is the player, so the ground under their feet does not move and
 * everything else falls away around them.
 *
 * WHERE: one patch of `NodeMaterial.setupPosition`, after skinning, instancing
 * and the material's own `positionNode` -- so every node material bends,
 * including the ones three converts from Lambert/Standard/Sprite, and the
 * shadow pass (it builds through the same method with the caster as object),
 * so shadows land where the bent geometry is. Sprites build their position in
 * `setupPositionView` from `positionNode`, so they get their own small patch.
 *
 * NOT BENT:
 *   - full-screen quads (every post-processing pass, the grass-palette bake);
 *   - materials flagged `material.flatWorld = true` (sky, stars, clouds: far
 *     away, they would sink by kilometres);
 *   - materials with their own `vertexNode` (they skip this path anyway);
 *   - any scene other than the one registered with `setScene` -- the cover,
 *     the preloader and the dog/hero portraits render with k = 0 (the patch
 *     sets it in `render()`, per scene).
 *
 * Physics stays flat: Rapier never sees the bend, and near the player -- the
 * only place collisions matter -- the drop is ~0. CPU code that projects a
 * world point to the screen or picks with the mouse must go through
 * `bendPoint` / `intersectCurved` so it agrees with what is drawn.
 */

// In the RENDER group, uploaded once per render() for every object. In the
// default object group they were only refreshed for objects whose material has
// nodes of its own: three's NodeMaterialObserver skips the upload for a
// still object with a plain material (the black cave, a MeshBasicMaterial),
// which then kept the bend of the first frame it was drawn in -- built with
// the player far away it sank out of its arch, built nearby it floated as a
// black block over the cliffs and the trees from afar.
export const curveK = uniform(0).setGroup(renderGroup)                       // 1 / (2R), 0 = flat
export const curveOrigin = uniform(new THREE.Vector2()).setGroup(renderGroup) // xz of the player

const settings = {
    enabled: true,
    radius: 60,     // metres; the island is ~50 m across. PP-like: ~40-80
    horizonCulling: true,
    hidden: 0,      // objects skipped behind the horizon in the last frame (read-only)
}

let worldScene = null
// Temporary flattening (0 = full bend, 1 = flat), eased: a minigame whose
// targets lie 30+ m away (frisbee) would otherwise lose them under the
// horizon. See setCurveFlatten.
let _flatten = 0, _flattenTarget = 0, _flattenT = 0
const target = () => (settings.enabled && settings.radius > 0 ? (1 - _flatten) / (2 * settings.radius) : 0)

/** How far (world Y) the bend lowers a point at world `xz`. For shaders that
 *  write their own `vertexNode` and so skip the automatic patch. */
export function curveDrop(xz) {
    const d = xz.sub(curveOrigin)
    return d.dot(d).mul(curveK)
}

/** Local-space offset that lowers the vertex by the drop, in world Y. */
function bentLocal(p) {
    const world = modelWorldMatrix.mul(vec4(p, 1)).xyz
    const drop = curveDrop(world.xz)
    return p.sub(modelWorldMatrixInverse.mul(vec4(0, drop, 0, 0)).xyz)
}

const bends = (material, builder) =>
    material.flatWorld !== true && builder.object != null && builder.object.isQuadMesh !== true

let installed = false
const _sphere = new THREE.Sphere()
const _spriteCenter = new THREE.Vector2(0.5, 0.5)

function bendSphere(sphere) {
    const k = curveK.value
    const c = sphere.center, r = sphere.radius
    const d = Math.hypot(c.x - curveOrigin.value.x, c.z - curveOrigin.value.y)
    const near = Math.max(0, d - r) ** 2
    const far = (d + r) ** 2
    c.y -= k * (near + far) / 2
    sphere.radius = r + k * (far - near) / 2
    return sphere
}

export function installCurvedWorld() {
    if (installed) return
    installed = true

    const baseSetupPosition = THREE.NodeMaterial.prototype.setupPosition
    THREE.NodeMaterial.prototype.setupPosition = function (builder) {
        const out = baseSetupPosition.call(this, builder)
        if (bends(this, builder)) positionLocal.assign(bentLocal(positionLocal))
        return out
    }

    // Sprites place their centre from positionNode (0 by default) and add the
    // billboard offset in view space: bend the centre, keep the quad upright.
    const baseSpriteView = THREE.SpriteNodeMaterial.prototype.setupPositionView
    THREE.SpriteNodeMaterial.prototype.setupPositionView = function (builder) {
        if (!bends(this, builder)) return baseSpriteView.call(this, builder)
        const own = this.positionNode
        this.positionNode = bentLocal(own ? vec3(own) : vec3(0))
        try {
            return baseSpriteView.call(this, builder)
        } finally {
            this.positionNode = own
        }
    }

    // Culling. three culls with the flat bounding sphere, so a far object the
    // bend lowers INTO view (from above the top edge) would be culled and pop
    // in late. Bend the sphere the same way: centre down by the mean drop over
    // its xz extent, radius grown by half the spread. Uses the k of the scene
    // being rendered (0 for the others), shadow cameras included.
    const F = THREE.Frustum.prototype
    const baseObject = F.intersectsObject
    const baseSprite = F.intersectsSprite
    F.intersectsObject = function (object) {
        if (curveK.value === 0) return baseObject.call(this, object)
        if (object.boundingSphere !== undefined) {
            if (object.boundingSphere === null) object.computeBoundingSphere()
            _sphere.copy(object.boundingSphere)
        } else {
            const g = object.geometry
            if (g.boundingSphere === null) g.computeBoundingSphere()
            _sphere.copy(g.boundingSphere)
        }
        _sphere.applyMatrix4(object.matrixWorld)
        if (!this.intersectsSphere(bendSphere(_sphere))) return false
        return !behindHorizon(this, _sphere)
    }
    F.intersectsSprite = function (sprite) {
        if (curveK.value === 0) return baseSprite.call(this, sprite)
        _sphere.center.set(0, 0, 0)
        _sphere.radius = 0.7071067811865476 + _spriteCenter.distanceTo(sprite.center)
        _sphere.applyMatrix4(sprite.matrixWorld)
        if (!this.intersectsSphere(bendSphere(_sphere))) return false
        return !behindHorizon(this, _sphere)
    }

    // k per scene. The shadow map renders the same scene from inside the main
    // render, so it gets the same k; every other scene (or renderer) is flat.
    //
    // Horizon culling only for the island seen through a perspective camera:
    // not for shadow maps (an object behind the horizon can still throw its
    // shadow onto ground you see) and not for any other scene. The state is
    // saved and restored because the shadow maps render from INSIDE the main
    // render. Culling runs at the start of render(), before those nested ones.
    const baseRender = THREE.Renderer.prototype.render
    THREE.Renderer.prototype.render = function (scene, camera) {
        if (!scene || !scene.isScene) return baseRender.call(this, scene, camera)
        const prevK = curveK.value
        const prevCam = _horizonOn
        curveK.value = scene === worldScene ? target() : 0
        _horizonOn = curveK.value !== 0 && settings.horizonCulling && _ground !== null &&
            camera.isPerspectiveCamera === true
        if (scene === worldScene && camera.isPerspectiveCamera) settings.hidden = 0
        if (_horizonOn) _camPos.setFromMatrixPosition(camera.matrixWorld)
        try {
            return baseRender.call(this, scene, camera)
        } finally {
            curveK.value = prevK
            _horizonOn = prevCam
        }
    }
}

// ── Horizon culling ─────────────────────────────────────────────────────────
//
// On a planet, what is past the horizon cannot be seen, so it need not be
// drawn: one draw call less per object, vertex work included. An object is
// skipped when the bent ground stands between the camera and EVERY one of
// three points on top of its (bent) bounding sphere: the one nearest the
// camera and the two at its sides.
//
// The ground is a coarse height grid built once from the terrain meshes,
// keeping the LOWEST height that touches each 2 m cell. Everything about it
// errs towards drawing: a cell's minimum is at or below the real surface, a
// cell with no terrain (sea, the house interior, outside the island) never
// blocks, a ridge the samples miss just means the object is drawn, and the
// sight line has to pass a margin below the ground. Instanced meshes (grass,
// trees, foliage) have whole-island bounds, so this never hides them.

const CELL = 2
const MARGIN = 0.1
const SAMPLES = 16
let _ground = null          // { minX, minZ, nx, nz, h: Float32Array }
let _horizonOn = false
const _camPos = new THREE.Vector3()

function groundMin(x, z) {
    const g = _ground
    const i = Math.floor((x - g.minX) / CELL)
    const j = Math.floor((z - g.minZ) / CELL)
    if (i < 0 || j < 0 || i >= g.nx || j >= g.nz) return -Infinity
    return g.h[j * g.nx + i]
}

function sightBlocked(tx, ty, tz) {
    const C = _camPos
    const dx = tx - C.x, dy = ty - C.y, dz = tz - C.z
    const len = Math.hypot(dx, dz)
    if (len < 4) return false
    const sMax = 1 - 1 / len  // the last metre before the target is its own
    const k = curveK.value, ox = curveOrigin.value.x, oz = curveOrigin.value.y
    for (let j = 1; j < SAMPLES; j++) {
        const s = (sMax * j) / SAMPLES
        const x = C.x + dx * s, z = C.z + dz * s
        const g = groundMin(x, z)
        if (g === -Infinity) continue
        const ex = x - ox, ez = z - oz
        if (g - k * (ex * ex + ez * ez) - (C.y + dy * s) > MARGIN) return true
    }
    return false
}

function behindHorizon(frustum, sphere) {
    if (!_horizonOn) return false
    const c = sphere.center, r = sphere.radius
    const dx = c.x - _camPos.x, dz = c.z - _camPos.z
    const d = Math.hypot(dx, dz)
    if (d < r + 6) return false
    const ux = dx / d, uz = dz / d
    const top = c.y + r
    const hidden =
        sightBlocked(c.x - ux * r, top, c.z - uz * r) &&
        sightBlocked(c.x - uz * r, top, c.z + ux * r) &&
        sightBlocked(c.x + uz * r, top, c.z - ux * r)
    if (hidden) settings.hidden++
    return hidden
}

const _v = new THREE.Vector3()

const _groundMeshes = []

/**
 * Adds terrain meshes (floor, water) to the ground grid and rebuilds it, in
 * world space, unbent. A one-off of a few milliseconds per call.
 */
export function addHorizonGround(meshes) {
    for (const m of meshes) {
        if (m && m.geometry?.attributes.position && !_groundMeshes.includes(m)) _groundMeshes.push(m)
    }
    if (_groundMeshes.length) buildGround(_groundMeshes)
}

function buildGround(meshes) {
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity
    const world = meshes.map((m) => {
        m.updateWorldMatrix(true, false)
        const pos = m.geometry.attributes.position
        const out = new Float32Array(pos.count * 3)
        for (let i = 0; i < pos.count; i++) {
            _v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld)
            out[i * 3] = _v.x; out[i * 3 + 1] = _v.y; out[i * 3 + 2] = _v.z
            if (_v.x < minX) minX = _v.x
            if (_v.x > maxX) maxX = _v.x
            if (_v.z < minZ) minZ = _v.z
            if (_v.z > maxZ) maxZ = _v.z
        }
        return { out, index: m.geometry.index ? m.geometry.index.array : null, count: pos.count }
    })
    const nx = Math.max(1, Math.ceil((maxX - minX) / CELL))
    const nz = Math.max(1, Math.ceil((maxZ - minZ) / CELL))
    const h = new Float32Array(nx * nz).fill(Infinity)
    const cellOf = (v, min, n) => Math.min(n - 1, Math.max(0, Math.floor((v - min) / CELL)))
    for (const { out, index, count } of world) {
        const tris = index ? index.length / 3 : count / 3
        for (let t = 0; t < tris; t++) {
            const a = index ? index[t * 3] : t * 3
            const b = index ? index[t * 3 + 1] : t * 3 + 1
            const c = index ? index[t * 3 + 2] : t * 3 + 2
            const ax = out[a * 3], az = out[a * 3 + 2]
            const bx = out[b * 3], bz = out[b * 3 + 2]
            const cx = out[c * 3], cz = out[c * 3 + 2]
            const y = Math.min(out[a * 3 + 1], out[b * 3 + 1], out[c * 3 + 1])
            const i0 = cellOf(Math.min(ax, bx, cx), minX, nx), i1 = cellOf(Math.max(ax, bx, cx), minX, nx)
            const j0 = cellOf(Math.min(az, bz, cz), minZ, nz), j1 = cellOf(Math.max(az, bz, cz), minZ, nz)
            for (let j = j0; j <= j1; j++) {
                for (let i = i0; i <= i1; i++) {
                    const k = j * nx + i
                    if (y < h[k]) h[k] = y
                }
            }
        }
    }
    for (let k = 0; k < h.length; k++) if (h[k] === Infinity) h[k] = -Infinity
    _ground = { minX, minZ, nx, nz, h }
}

/** The scene that bends (the island). */
export function setCurvedScene(scene) {
    worldScene = scene
}

/** Follow the player. Call once per frame, before rendering. */
export function updateCurveOrigin(x, z) {
    curveOrigin.value.set(x, z)
    // ease the flattening (~0.5 s), by wall clock: no dt reaches here
    const now = performance.now()
    const dt = _flattenT ? Math.min((now - _flattenT) / 1000, 0.1) : 0
    _flattenT = now
    _flatten += (_flattenTarget - _flatten) * (1 - Math.exp(-dt / 0.5))
    if (Math.abs(_flattenTarget - _flatten) < 1e-3) _flatten = _flattenTarget
}

/**
 * Flatten the planet for a while: 0 = the normal bend, 1 = flat. Eased in
 * updateCurveOrigin, so the world unbends smoothly instead of popping.
 */
export function setCurveFlatten(amount) {
    _flattenTarget = Math.min(1, Math.max(0, amount))
}

/**
 * The bend moves VERTICES: between them a triangle stays flat, so a big flat
 * polygon is a chord under the curve and sinks below the (finely meshed)
 * ground around it -- by k·L²/4 in the middle of an edge L metres long:
 * 3 m for the 40 m diagonal of the baseball field, which vanished under the
 * grass, as the 14-vertex river did. Ground decals and water must be meshed
 * finely enough for that sag to stay under their clearance over the ground.
 *
 * Returns a new geometry where no edge is longer than `maxEdge` metres in
 * world XZ (`matrix` = the mesh's matrixWorld, if it is scaled). Edges are
 * split at their midpoint, the same on both triangles that share one, so the
 * result has no cracks; every attribute is interpolated linearly. A plane
 * keeps its exact shape: only its triangle count grows.
 */
export function tessellateForCurve(geometry, maxEdge = 1, matrix = null) {
    if (geometry.groups.length > 1) {
        console.warn('tessellateForCurve: geometries with groups are not supported')
        return geometry
    }
    const attrs = Object.keys(geometry.attributes).map((name) => {
        const a = geometry.attributes[name]
        const arr = []
        for (let i = 0; i < a.count; i++) for (let c = 0; c < a.itemSize; c++) arr.push(a.getComponent(i, c))
        return { name, size: a.itemSize, arr }
    })
    // world XZ of every vertex, grown along with the attributes
    const pos = geometry.attributes.position
    const wx = [], wz = []
    for (let i = 0; i < pos.count; i++) {
        _v.fromBufferAttribute(pos, i)
        if (matrix) _v.applyMatrix4(matrix)
        wx.push(_v.x); wz.push(_v.z)
    }
    let count = pos.count
    let tris = geometry.index ? Array.from(geometry.index.array) : Array.from({ length: count }, (_, i) => i)
    const max2 = maxEdge * maxEdge
    const long = (a, b) => (wx[a] - wx[b]) ** 2 + (wz[a] - wz[b]) ** 2 > max2

    for (let pass = 0; pass < 16; pass++) {
        const mids = new Map()
        const mid = (a, b) => {
            const key = a < b ? `${a},${b}` : `${b},${a}`
            let m = mids.get(key)
            if (m === undefined) {
                m = count++
                for (const at of attrs) {
                    for (let c = 0; c < at.size; c++) at.arr.push((at.arr[a * at.size + c] + at.arr[b * at.size + c]) * 0.5)
                }
                wx.push((wx[a] + wx[b]) * 0.5); wz.push((wz[a] + wz[b]) * 0.5)
                mids.set(key, m)
            }
            return m
        }
        const out = []
        for (let t = 0; t < tris.length; t += 3) {
            const v = [tris[t], tris[t + 1], tris[t + 2]]
            const m = [0, 1, 2].map((e) => (long(v[e], v[(e + 1) % 3]) ? mid(v[e], v[(e + 1) % 3]) : -1))
            const n = (m[0] >= 0) + (m[1] >= 0) + (m[2] >= 0)
            if (n === 0) {
                out.push(v[0], v[1], v[2])
            } else if (n === 3) {
                out.push(v[0], m[0], m[2], m[0], v[1], m[1], m[2], m[1], v[2], m[0], m[1], m[2])
            } else if (n === 1) {
                // edge e (a→b) split at s; c is the opposite corner
                const e = m.findIndex((x) => x >= 0)
                const a = v[e], b = v[(e + 1) % 3], c = v[(e + 2) % 3], s = m[e]
                out.push(a, s, c, s, b, c)
            } else {
                // edge e (a→b) kept; b→c split at s1, c→a at s2
                const e = m.findIndex((x) => x < 0)
                const a = v[e], b = v[(e + 1) % 3], c = v[(e + 2) % 3]
                const s1 = m[(e + 1) % 3], s2 = m[(e + 2) % 3]
                out.push(s1, c, s2, a, b, s1, a, s1, s2)
            }
        }
        const done = out.length === tris.length
        tris = out
        if (done) break
    }

    const g = new THREE.BufferGeometry()
    for (const at of attrs) g.setAttribute(at.name, new THREE.Float32BufferAttribute(at.arr, at.size))
    g.setIndex(tris)
    if (g.attributes.normal) g.normalizeNormals()
    g.computeBoundingBox()
    g.computeBoundingSphere()
    return g
}

/** CPU twin of the shader: lowers `v` (a world point) in place. */
export function bendPoint(v) {
    const k = target()
    if (k === 0) return v
    const dx = v.x - curveOrigin.value.x
    const dz = v.z - curveOrigin.value.y
    v.y -= k * (dx * dx + dz * dz)
    return v
}

const _a = new THREE.Vector3()
const _b = new THREE.Vector3()
const _dir = new THREE.Vector3()
const _ray = new THREE.Raycaster()

/**
 * `raycaster.intersectObjects` for a camera ray through the bent world.
 *
 * A straight ray in what you SEE is a parabola in the flat world the meshes
 * live in, so it is walked as a polyline: each piece is un-bent and cast on
 * its own, and the first piece with a hit wins. Distances are along the
 * original ray, so callers that sort or compare them keep working.
 */
export function intersectCurved(raycaster, objects, recursive = true, maxDist = 160, steps = 20) {
    const k = target()
    if (k === 0) return raycaster.intersectObjects(objects, recursive)

    const { origin, direction } = raycaster.ray
    const far = Math.min(raycaster.far, maxDist)
    _ray.layers.mask = raycaster.layers.mask
    _ray.params = raycaster.params
    _ray.camera = raycaster.camera

    for (let i = 0; i < steps; i++) {
        // Finer near the camera, where things are clicked.
        const t0 = far * (i / steps) ** 2
        const t1 = far * ((i + 1) / steps) ** 2
        _a.copy(origin).addScaledVector(direction, t0)
        _b.copy(origin).addScaledVector(direction, t1)
        unbend(_a); unbend(_b)
        _dir.subVectors(_b, _a)
        const len = _dir.length()
        if (len < 1e-6) continue
        _ray.set(_a, _dir.divideScalar(len))
        _ray.near = 0
        _ray.far = len
        const hits = _ray.intersectObjects(objects, recursive)
        if (hits.length) {
            const scale = (t1 - t0) / len
            for (const h of hits) h.distance = t0 + h.distance * scale
            return hits
        }
    }
    return []
}

function unbend(v) {
    const k = target()
    const dx = v.x - curveOrigin.value.x
    const dz = v.z - curveOrigin.value.y
    v.y += k * (dx * dx + dz * dz)
    return v
}

export function curvedWorldDebug(gui) {
    window.curvedWorld = { settings, bendPoint, intersectCurved } // console / tests
    const f = gui.addFolder('Planeta (curvatura)')
    f.add(settings, 'enabled').name('Curvatura')
    f.add(settings, 'radius', 10, 300, 1).name('Radio del planeta (m)')
    f.add(settings, 'horizonCulling').name('Ocultar tras el horizonte')
    f.add(settings, 'hidden').name('Ocultos (último frame)').listen().disable()
    return f
}

export const curvedWorldSettings = settings
