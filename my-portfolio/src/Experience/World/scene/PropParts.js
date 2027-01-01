import * as THREE from 'three'

/**
 * Props put together in code out of the island's own pieces, so they are the
 * same wood as the fences and the street lamps: the same atlas, the same
 * material (createStylizedPropNodeMaterial) and, for the posts, the lamps'
 * very own beam.
 *
 * Tiny_Atlas is a grid of vertical gradients, an eighth wide and a quarter
 * tall. A part is coloured by where its uv falls in one of them.
 */
export const ATLAS = {
    wood: (k) => [0.945, 0.13 + 0.09 * k],      // k: 0 light → 1 dark, the fences' range
    iron: (k) => [0.19, 0.11 + 0.11 * k],       // the lamps' lantern
    black: () => [0.06, 0.1]
}

/** Collects small geometries into one, each vertex with its own extras. */
export class PropBatch {
    constructor(extras) {
        this.extras = extras        // { name: itemSize }
        this.index = []
        this.data = { position: [], normal: [] }
        for (const name in extras) this.data[name] = []
        this.count = 0
    }

    /**
     * Uses the geometry up. `extra(name, x, y, z, i)` gives the extra's array
     * for vertex i, whose world position is x, y, z.
     */
    add(geometry, matrix, extra) {
        const g = geometry
        g.applyMatrix4(matrix)
        const p = g.attributes.position, n = g.attributes.normal
        for (let i = 0; i < p.count; i++) {
            const x = p.getX(i), y = p.getY(i), z = p.getZ(i)
            this.data.position.push(x, y, z)
            this.data.normal.push(n.getX(i), n.getY(i), n.getZ(i))
            for (const name in this.extras) this.data[name].push(...extra(name, x, y, z, i))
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
        return g
    }
}

/**
 * The upright of the street lamps (post.glb), on its own: standing on y = 0,
 * centred, square to the axes, with its uvs.
 *
 * The model's `post` is three loose pieces in one mesh -- upright, arm and
 * brace -- so it is taken apart by which triangles touch, and the tallest is
 * the one.
 *
 * @returns {{geometry: THREE.BufferGeometry, height: number, width: number}}
 */
export function lampPostBeam(model) {
    model.scene.updateMatrixWorld(true)
    let mesh = null
    model.scene.getObjectByName('post')?.traverse((c) => { if (!mesh && c.isMesh) mesh = c })
    if (!mesh) return null
    const { position, normal, uv } = mesh.geometry.attributes
    const index = mesh.geometry.index?.array ?? Array.from({ length: position.count }, (_, i) => i)

    const at = [], v = new THREE.Vector3()
    for (let i = 0; i < position.count; i++) at.push(v.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld).clone())

    // Union-find: vertices in the same place, then vertices of one triangle.
    const parent = at.map((_, i) => i)
    const root = (i) => { while (parent[i] !== i) i = parent[i]; return i }
    const first = new Map()
    at.forEach((p, i) => {
        const key = `${p.x.toFixed(3)},${p.y.toFixed(3)},${p.z.toFixed(3)}`
        if (first.has(key)) parent[root(i)] = root(first.get(key)); else first.set(key, i)
    })
    for (let t = 0; t < index.length; t += 3) {
        parent[root(index[t])] = root(index[t + 1])
        parent[root(index[t + 1])] = root(index[t + 2])
    }
    const spans = new Map()
    at.forEach((p, i) => {
        const box = spans.get(root(i)) ?? new THREE.Box3()
        spans.set(root(i), box.expandByPoint(p))
    })
    const [piece, box] = [...spans].reduce((a, b) => (b[1].max.y - b[1].min.y > a[1].max.y - a[1].min.y ? b : a))

    // Its yaw in the model is whatever it was exported with: turn it to where
    // its footprint is smallest, which is square to the axes.
    const mine = at.filter((_, i) => root(i) === piece)
    let best = { size: Infinity }
    for (let deg = 0; deg < 90; deg += 0.5) {
        const c = Math.cos(deg * Math.PI / 180), s = Math.sin(deg * Math.PI / 180)
        const foot = new THREE.Box2()
        for (const p of mine) foot.expandByPoint(new THREE.Vector2(p.x * c + p.z * s, p.z * c - p.x * s))
        const size = (foot.max.x - foot.min.x) * (foot.max.y - foot.min.y)
        if (size < best.size) best = { size, deg, foot }
    }
    const centre = best.foot.getCenter(new THREE.Vector2())
    const turn = new THREE.Matrix4().makeRotationY(best.deg * Math.PI / 180)
    const put = new THREE.Matrix4().makeTranslation(-centre.x, -box.min.y, -centre.y).multiply(turn).multiply(mesh.matrixWorld)
    const putNormal = new THREE.Matrix3().getNormalMatrix(put)

    const pos = [], nor = [], tex = []
    for (const i of index) {
        if (root(i) !== piece) continue
        pos.push(...v.fromBufferAttribute(position, i).applyMatrix4(put).toArray())
        nor.push(...v.fromBufferAttribute(normal, i).applyMatrix3(putNormal).normalize().toArray())
        tex.push(uv.getX(i), uv.getY(i))
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3))
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(tex, 2))
    return {
        geometry,
        height: box.max.y - box.min.y,
        width: Math.max(best.foot.max.x - best.foot.min.x, best.foot.max.y - best.foot.min.y)
    }
}

/** A standing post nobody walks through. `wide`: half the width of a board on it. */
export function addPostCollider(physics, { x, y, z, h, wide }) {
    const { world, RAPIER } = physics ?? {}
    if (!world || !RAPIER) return null
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(x, y + h / 2, z))
    return world.createCollider(
        (wide ? RAPIER.ColliderDesc.cuboid(wide, h / 2, 0.14) : RAPIER.ColliderDesc.cylinder(h / 2, 0.16)).setFriction(0.7).setRestitution(0)
            .setActiveCollisionTypes(RAPIER.ActiveCollisionTypes.DEFAULT | RAPIER.ActiveCollisionTypes.KINEMATIC_FIXED),
        body)
}

/**
 * The street lamps' iron lantern (post.glb), on its own: standing on y = 0,
 * centred, with its uvs. `body` is the iron, `glass` what lights up.
 *
 * @returns {{body: THREE.BufferGeometry, glass: THREE.BufferGeometry, glassAt: number, height: number, width: number}}
 */
export function lampLantern(model) {
    model.scene.updateMatrixWorld(true)
    const take = (name) => {
        let mesh = null
        model.scene.getObjectByName(name)?.traverse((c) => { if (!mesh && c.isMesh) mesh = c })
        if (!mesh) return null
        // Read through getX: the compressed model stores them quantised.
        const g = new THREE.BufferGeometry(), v = new THREE.Vector3(), turn = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld)
        const { position, normal, uv } = mesh.geometry.attributes
        const pos = [], nor = [], tex = []
        for (let i = 0; i < position.count; i++) {
            pos.push(...v.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld).toArray())
            nor.push(...v.fromBufferAttribute(normal, i).applyMatrix3(turn).normalize().toArray())
            tex.push(uv.getX(i), uv.getY(i))
        }
        g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
        g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3))
        g.setAttribute('uv', new THREE.Float32BufferAttribute(tex, 2))
        if (mesh.geometry.index) g.setIndex([...mesh.geometry.index.array])
        return g
    }
    const body = take('lamp'), glass = take('lamp-light')
    if (!body || !glass) return null
    // It hangs turned with the arm: square it to the axes, as lampPostBeam does.
    let best = { size: Infinity }
    for (let deg = 0; deg < 90; deg += 0.5) {
        const g = body.clone().rotateY(deg * Math.PI / 180)
        g.computeBoundingBox()
        const b = g.boundingBox, size = (b.max.x - b.min.x) * (b.max.z - b.min.z)
        if (size < best.size) best = { size, deg, box: b.clone() }
    }
    const c = best.box.getCenter(new THREE.Vector3())
    for (const g of [body, glass]) g.rotateY(best.deg * Math.PI / 180).translate(-c.x, -best.box.min.y, -c.z)
    glass.computeBoundingBox()
    const glassAt = glass.boundingBox.getCenter(new THREE.Vector3()).y
    return { body, glass, glassAt, height: best.box.max.y - best.box.min.y, width: best.box.max.x - best.box.min.x }
}
