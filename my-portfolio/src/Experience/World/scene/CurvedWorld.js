import * as THREE from 'three'
import { uniform, vec3, vec4, positionLocal, modelWorldMatrix, modelWorldMatrixInverse } from 'three/tsl'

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

export const curveK = uniform(0)                       // 1 / (2R), 0 = flat
export const curveOrigin = uniform(new THREE.Vector2()) // xz of the player

const settings = {
    enabled: true,
    radius: 60,     // metres; the island is ~50 m across. PP-like: ~40-80
}

let worldScene = null
const target = () => (settings.enabled && settings.radius > 0 ? 1 / (2 * settings.radius) : 0)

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
        return this.intersectsSphere(bendSphere(_sphere))
    }
    F.intersectsSprite = function (sprite) {
        if (curveK.value === 0) return baseSprite.call(this, sprite)
        _sphere.center.set(0, 0, 0)
        _sphere.radius = 0.7071067811865476 + _spriteCenter.distanceTo(sprite.center)
        _sphere.applyMatrix4(sprite.matrixWorld)
        return this.intersectsSphere(bendSphere(_sphere))
    }

    // k per scene. The shadow map renders the same scene from inside the main
    // render, so it gets the same k; every other scene (or renderer) is flat.
    const baseRender = THREE.Renderer.prototype.render
    THREE.Renderer.prototype.render = function (scene, camera) {
        if (scene && scene.isScene) curveK.value = scene === worldScene ? target() : 0
        return baseRender.call(this, scene, camera)
    }
}

/** The scene that bends (the island). */
export function setCurvedScene(scene) {
    worldScene = scene
}

/** Follow the player. Call once per frame, before rendering. */
export function updateCurveOrigin(x, z) {
    curveOrigin.value.set(x, z)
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
    return f
}

export const curvedWorldSettings = settings
