import * as THREE from 'three'
import {
    attribute, float, mix, normalWorld, positionGeometry, positionLocal, sin, cos, smoothstep, time, uniform, varying, vec3, vec4
} from 'three/tsl'
import { REAL_SHADOWS_SUPPORTED } from '../../Utils/DeviceCaps.js'
import { dayNightLitTint } from '../DayNight.js'
import { createShadowTexture } from '../FakeShadow.js'
import { ignoreAO } from '../aoMask.js'
import { FX_NO_OCCLUDE_LAYER } from '../../Renderer.js'
import { applyDefaultLighting } from './DefaultLighting.js'
import { PropBatch } from './PropParts.js'
import { SHELL, STAR, scallop, starfish } from './SeaShells.js'
import { propSunDirection } from './StylizedPropMaterial.js'

/**
 * The beach's sandcastle (`castle`, from beach-things.glb).
 *
 * In the ground's plain sand it could not be seen: the light here is mostly
 * ambient, above all at night, so its faces came out one colour, and the
 * ground's colour at that. It is still that sand, but damp: a darker, warmer
 * tone, with the volume painted in -- the hollows darkened by an occlusion
 * worked out once per vertex, a side in shade, a wet foot and tops dried pale by
 * the sun. None of it needs the shadow map, so it holds at night and on phones.
 *
 * A flag on the tallest tower, a shell for a door and a starfish go in one more
 * draw, a child of the castle in ITS units (~4.8 cm each).
 */
const DETAILS = 'castle-details', BLOB = 'castle-blob'
const FLAG = 0xff8468
const POLE = 0xf3e6cf

const look = {
    damp: uniform(new THREE.Color(1.0, 0.89, 0.74)),   // over the ground's sand
    hollow: uniform(new THREE.Color(0.50, 0.37, 0.33)),
    shade: uniform(new THREE.Color(0.86, 0.80, 0.82)),
    dry: uniform(new THREE.Color(1.3, 1.32, 1.3))
}

export function dressSandCastle(mesh, material) {
    const geometry = mesh.geometry
    for (const name of [DETAILS, BLOB]) mesh.getObjectByName(name)?.removeFromParent()   // dressed before

    geometry.computeBoundingBox()
    const top = geometry.boundingBox.max.y
    const relief = heightField(geometry)
    geometry.setAttribute('aOpen', new THREE.BufferAttribute(bakeOpenness(geometry, relief), 1))

    const open = attribute('aOpen', 'float')
    const up = smoothstep(0.55, 0.95, normalWorld.y)
    const lit = smoothstep(-0.35, 0.55, normalWorld.dot(propSunDirection)).max(up)
    // Uncurved height, so the damp line stays put as the player walks.
    const foot = smoothstep(top * 0.3, 0, positionGeometry.y)
    const paint = mix(look.hollow, vec3(1), open)
        .mul(mix(look.shade, vec3(1), lit))
        .mul(mix(vec3(1), look.dry, up.mul(open)))
        .mul(foot.mul(-0.22).add(1))
        .mul(look.damp)
    material.colorNode = material.colorNode.mul(vec4(paint, 1))

    mesh.add(buildDetails(geometry, relief))
    // Without the shadow map (Android), the usual blob ties it to the ground.
    if (!REAL_SHADOWS_SUPPORTED) mesh.add(buildBlob(geometry.boundingBox))
    return material
}

function buildBlob(box) {
    const plane = new THREE.PlaneGeometry((box.max.x - box.min.x) * 1.5, (box.max.z - box.min.z) * 1.6).rotateX(-Math.PI / 2)
    const material = new THREE.MeshBasicMaterial({ map: createShadowTexture(), transparent: true, depthWrite: false })
    ignoreAO(material)
    const blob = new THREE.Mesh(plane, material)
    blob.name = BLOB
    blob.position.set((box.max.x + box.min.x) / 2, 0.75, (box.max.z + box.min.z) / 2)
    blob.renderOrder = -1
    blob.layers.set(FX_NO_OCCLUDE_LAYER)    // not an outline occluder, see FakeShadow
    return blob
}

/** Height of the model from above, on a grid: what each vertex can see over. */
function heightField(geometry) {
    const N = 80
    const { min, max } = geometry.boundingBox
    const cell = Math.max(max.x - min.x, max.z - min.z) / N
    const h = new Float32Array((N + 1) * (N + 1))
    const p = geometry.attributes.position, index = geometry.index.array
    const put = (x, y, z) => {
        const i = Math.round((x - min.x) / cell) + Math.round((z - min.z) / cell) * (N + 1)
        if (y > h[i]) h[i] = y
    }
    const v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()]
    for (let t = 0; t < index.length; t += 3) {
        for (let k = 0; k < 3; k++) v[k].fromBufferAttribute(p, index[t + k])
        const [a, b, c] = v
        const n = Math.max(1, Math.ceil(Math.max(
            Math.hypot(a.x - b.x, a.z - b.z), Math.hypot(b.x - c.x, b.z - c.z), Math.hypot(c.x - a.x, c.z - a.z)) / cell * 1.5))
        for (let i = 0; i <= n; i++) {
            for (let j = 0; j <= n - i; j++) {
                const s = i / n, r = j / n, q = 1 - s - r
                put(a.x * s + b.x * r + c.x * q, a.y * s + b.y * r + c.y * q, a.z * s + b.z * r + c.z * q)
            }
        }
    }
    return (x, z) => {
        const i = Math.round((x - min.x) / cell), j = Math.round((z - min.z) / cell)
        return i < 0 || j < 0 || i > N || j > N ? 0 : h[i + j * (N + 1)]
    }
}

/** 1 in the open, towards 0 in the hollows and under the battlements. */
function bakeOpenness(geometry, relief) {
    const { position: p, normal: n } = geometry.attributes
    const out = new Float32Array(p.count)
    const DIRS = 12
    for (let i = 0; i < p.count; i++) {
        const nx = n.getX(i), ny = n.getY(i), nz = n.getZ(i)
        const x = p.getX(i) + nx * 0.4, y = p.getY(i) + ny * 0.2, z = p.getZ(i) + nz * 0.4
        let sum = 0, weight = 0
        for (let d = 0; d < DIRS; d++) {
            const a = d / DIRS * 2 * Math.PI, dx = Math.cos(a), dz = Math.sin(a)
            const w = Math.max(0, 0.35 + dx * nx + dz * nz)
            if (!w) continue
            let hide = 0
            for (let r = 0.45; r < 7; r *= 1.45) {
                const rise = relief(x + dx * r, z + dz * r) - y
                if (rise > 0) hide = Math.max(hide, rise / Math.hypot(rise, r) * (1 - r / 9))
            }
            sum += hide * w
            weight += w
        }
        const roof = relief(x, z) - y > 0.6 ? 0.35 : 0
        const under = THREE.MathUtils.smoothstep(-ny, 0.1, 0.7) * 0.4
        out[i] = THREE.MathUtils.clamp(1 - 0.85 * sum / (weight || 1) - Math.max(roof, under), 0, 1)
    }
    return out
}

/** The round towers: loose pieces that rise from the ground to near the top. */
function findTowers(geometry) {
    const p = geometry.attributes.position, index = geometry.index.array
    const parent = Array.from({ length: p.count }, (_, i) => i)
    const root = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i }
    const first = new Map()
    for (let i = 0; i < p.count; i++) {
        const key = `${p.getX(i).toFixed(3)},${p.getY(i).toFixed(3)},${p.getZ(i).toFixed(3)}`
        if (first.has(key)) parent[root(i)] = root(first.get(key)); else first.set(key, i)
    }
    for (let t = 0; t < index.length; t += 3) {
        parent[root(index[t])] = root(index[t + 1])
        parent[root(index[t + 1])] = root(index[t + 2])
    }
    const boxes = new Map(), v = new THREE.Vector3()
    for (let i = 0; i < p.count; i++) {
        const r = root(i)
        if (!boxes.has(r)) boxes.set(r, new THREE.Box3())
        boxes.get(r).expandByPoint(v.fromBufferAttribute(p, i))
    }
    const top = geometry.boundingBox.max.y
    return [...boxes.values()]
        .filter((b) => b.min.y < top * 0.05 && b.max.y > top * 0.65)
        .map((b) => ({ x: (b.min.x + b.max.x) / 2, z: (b.min.z + b.max.z) / 2, top: b.max.y }))
}

function buildDetails(geometry, relief) {
    // color, and how far the wind moves it (0 at the pole).
    const batch = new PropBatch({ color: 3, sway: 1 })
    const painted = (g, m) => {
        const c = g.attributes.color
        batch.add(g, m, (name, x, y, z, i) => name === 'sway' ? [0] : [c.getX(i), c.getY(i), c.getZ(i)])
    }
    const plain = (g, m, hex, sway = () => 0) => {
        const c = new THREE.Color(hex).toArray()
        batch.add(g, m, (name, x, y, z) => name === 'sway' ? [sway(x)] : c)
    }

    const towers = findTowers(geometry)
    if (towers.length) {
        // Of the equally tall, the one nearest the camera's side (south, +z).
        const tallest = Math.max(...towers.map((t) => t.top))
        const tower = towers.filter((t) => t.top > tallest - 0.1).reduce((a, b) => (b.z > a.z ? b : a))
        const floor = relief(tower.x, tower.z) - 0.3
        const pole = geometry.boundingBox.max.y + 5.4 - floor
        const at = new THREE.Matrix4().makeTranslation(tower.x, floor, tower.z)
        plain(new THREE.CylinderGeometry(0.17, 0.2, pole, 6).translate(0, pole / 2, 0), at.clone(), POLE)
        plain(new THREE.SphereGeometry(0.36, 8, 6).translate(0, pole, 0), at.clone(), POLE)
        // Pennant, tapering to a blunt tip.
        const cloth = new THREE.PlaneGeometry(1, 1, 8, 2).translate(0.5, 0, 0)
        const q = cloth.attributes.position
        for (let i = 0; i < q.count; i++) {
            const x = q.getX(i)
            q.setXYZ(i, 0.1 + x * 5, q.getY(i) * 3.1 * (1 - 0.72 * x) - 0.25 * x, 0)
        }
        plain(cloth.translate(0, pole - 1.9, 0), at.clone(), FLAG, (x) => Math.max(0, (x - tower.x - 0.1) / 5))
    }

    // Door and starfish: on whatever wall a ray from the south finds there.
    const probe = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }))
    const ray = new THREE.Raycaster()
    const south = new THREE.Vector3(0, 0, -1)
    const wall = (x, y, size, parts, lean = 90) => {
        ray.set(new THREE.Vector3(x, y, 100), south)
        const hit = ray.intersectObject(probe)[0]
        if (!hit) return parts.forEach((g) => g.dispose())
        const yaw = Math.atan2(hit.face.normal.x, hit.face.normal.z)
        const m = new THREE.Matrix4().makeTranslation(hit.point.x, y, hit.point.z)
            .multiply(new THREE.Matrix4().makeRotationY(yaw))
            .multiply(new THREE.Matrix4().makeRotationX(THREE.MathUtils.degToRad(lean)))
            .multiply(new THREE.Matrix4().makeScale(size, size, size))
        for (const g of parts) painted(g, m)
    }
    const front = [...towers].sort((a, b) => b.z - a.z).slice(0, 2).sort((a, b) => a.x - b.x)
    if (front.length === 2) {
        const [west, east] = front
        wall((west.x + east.x) / 2, 0.3, 4.6, scallop(SHELL.cream))
        wall(east.x, 7.2, 2.6, starfish(STAR.mustard, () => 0.5))
    }
    probe.material.dispose()

    const material = applyDefaultLighting(new THREE.MeshLambertNodeMaterial({ side: THREE.DoubleSide }))
    const sway = attribute('sway', 'float')
    const phase = positionGeometry.x.mul(1.35).sub(time.mul(3.2))
    material.positionNode = positionLocal.add(vec3(0, sin(phase.mul(0.6)).mul(0.12), sin(phase).mul(0.62)).mul(sway))
    // The folds, which the still normals know nothing about.
    const fold = varying(cos(phase).mul(sway).mul(0.16).add(1))
    material.colorNode = vec4(attribute('color', 'vec3').mul(fold).mul(dayNightLitTint), float(1))

    const mesh = new THREE.Mesh(batch.build(), material)
    mesh.name = DETAILS
    mesh.receiveShadow = true
    return mesh
}
