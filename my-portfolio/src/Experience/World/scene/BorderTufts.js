/**
 * BorderTufts — real grass on the green lips that crown the cliffs.
 *
 * The borders are a smooth, rounded strip: from up close it reads as moulded
 * plastic. This lays small fans of short leaves all over the strip, like
 * shingles, pointing up on top and down toward the lower edge: along the
 * top they break the silhouette into
 * blades, on the face their overlapping tones draw a soft leafy pattern, and
 * along the lower rim they hang over the wall as a fringe.
 *
 * They only exist near the camera. Each tuft shrinks into the strip between
 * `uFadeNear` and `uFadeFar`, so nothing pops: from afar the smooth strip,
 * which has the same colour, is all there is. Chunks wholly past that distance
 * are not drawn at all.
 *
 * Scattered once on the CPU over the border's own triangles (dart throwing:
 * random points kept at least `spacing` apart, which covers evenly without
 * rows), then 1 draw per ~14 m chunk: one instanced quad, 16 + 4 bytes per
 * tuft, placed in the vertex shader. Colour from the lawn's palette bake and
 * light from the strip's own normal, so tuft and strip melt together.
 */
import * as THREE from 'three'
import {
    Fn, float, vec2, vec3, vec4, uniform, uv, attribute, texture, varyingProperty, positionGeometry,
    smoothstep, mix, floor, fract, step, sin, cos, length, normalize, dot, clamp, Discard, mrt,
    cameraPosition, cameraWorldMatrix, cameraViewMatrix, sRGBTransferEOTF
} from 'three/tsl'
import Experience from '../../Experience.js'
import { applyDefaultLighting } from './DefaultLighting.js'
import { dayNightLitTint } from '../DayNight.js'
import { AO_MASK } from '../aoMask.js'
import { FX_NO_OCCLUDE_LAYER } from '../../Renderer.js'
import { REAL_SHADOWS_SUPPORTED } from '../../Utils/DeviceCaps.js'

/**
 * The normal a border is lit with, strip and tufts alike: its own, turned up.
 * Real grass has blades catching the sky all the way down; the strip's own
 * normals run from light top to dark underside, and that hard gradient is half
 * of what made it look like moulded plastic.
 */
export const softNormal = (n) => normalize(vec3(n.x, n.y.max(-0.1).add(0.9), n.z))

/** And the shade those normals no longer give, soft, toward the lower edge. */
export const undersideShade = (n) => mix(0.72, 1, smoothstep(-0.6, 0.6, n.y))

const CHUNK = 14

/** Triangles bigger than this (m²) are the plateau behind a strip, not the
 *  strip: only a band next to the rim gets tufts. */
const PLATEAU_AREA = 0.25
const PLATEAU_BAND = 0.7

/** Cell (m) of the check for tufts hanging apart from the strip. */
const ORPHAN = 0.1

/** East of this is the far side of the hills, which nobody ever sees. */
const MAX_X = 42

function rng(seed) {
    let s = seed >>> 0
    return () => {
        s = (s + 0x6D2B79F5) >>> 0
        let t = s
        t = Math.imul(t ^ (t >>> 15), t | 1)
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}

const VARIANTS = 4
const CELL = 128
const MARGIN = 8

/**
 * The tuft: a fan of short, fat, pointed leaves out of a common base, white on
 * black, 4 variants in a row. Not the lawn's splat (GrassTuftMask.js): that one
 * is buried to the waist in the ground, and whole, seen from the front at arm's
 * length, its fingers all round make it a starfish.
 */
function createLeafFanTexture() {
    const canvas = document.createElement('canvas')
    canvas.width = CELL * VARIANTS
    canvas.height = CELL
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, canvas.width, CELL)
    ctx.fillStyle = '#fff'
    // A soft edge, cut in the shader: rounds the notches between leaves.
    ctx.shadowColor = '#fff'
    ctx.shadowBlur = 3
    const rand = rng(23)
    const S = CELL - MARGIN * 2
    for (let k = 0; k < VARIANTS; k++) {
        const cx = k * CELL + CELL / 2
        const cy = CELL - MARGIN - S * 0.34          // base, canvas y down
        ctx.beginPath()
        ctx.ellipse(cx, cy + S * 0.02, S * 0.27, S * 0.22, 0, 0, Math.PI * 2)
        ctx.fill()
        const leaves = 12 + Math.floor(rand() * 3)
        for (let i = 0; i < leaves; i++) {
            const t = (i + 0.5 + (rand() - 0.5) * 0.5) / leaves * 2 - 1     // -1..1
            const a = t * 2.7                                               // from straight up, nearly all round
            // Long in the middle, short at the sides.
            const len = S * (0.6 - 0.27 * Math.abs(t)) * (0.78 + rand() * 0.22)
            const w = S * (0.075 + rand() * 0.03)
            const bend = (rand() - 0.5) * 0.3 + t * 0.12
            ctx.save()
            ctx.translate(cx + t * S * 0.08, cy)
            ctx.rotate(a)
            ctx.beginPath()
            ctx.moveTo(-w, 0)
            ctx.quadraticCurveTo(-w * 1.25, -len * 0.6, bend * len * 0.5, -len)
            ctx.quadraticCurveTo(w * 1.25, -len * 0.6, w, 0)
            ctx.fill()
            ctx.restore()
        }
    }
    const tex = new THREE.CanvasTexture(canvas)
    tex.colorSpace = THREE.NoColorSpace
    tex.minFilter = THREE.LinearMipmapLinearFilter
    tex.anisotropy = 4
    return tex
}

/** Accepts points at least `r` apart (3D hash grid). */
class Spacing {
    constructor(r) { this.r = r; this.cells = new Map() }

    add(x, y, z) {
        const { r, cells } = this
        const ix = Math.floor(x / r), iy = Math.floor(y / r), iz = Math.floor(z / r)
        for (let a = ix - 1; a <= ix + 1; a++) {
            for (let b = iy - 1; b <= iy + 1; b++) {
                for (let c = iz - 1; c <= iz + 1; c++) {
                    const list = cells.get((a * 73856093) ^ (b * 19349663) ^ (c * 83492791))
                    if (!list) continue
                    for (let i = 0; i < list.length; i += 3) {
                        const dx = list[i] - x, dy = list[i + 1] - y, dz = list[i + 2] - z
                        if (dx * dx + dy * dy + dz * dz < r * r) return false
                    }
                }
            }
        }
        const key = (ix * 73856093) ^ (iy * 19349663) ^ (iz * 83492791)
        const own = cells.get(key)
        if (own) own.push(x, y, z)
        else cells.set(key, [x, y, z])
        return true
    }
}

/**
 * Tuft roots over the strip: [{ x, y, z, nx, ny, nz }], world space.
 * @param {THREE.Mesh[]} meshes
 * @param {number} spacing metres between neighbours
 */
function scatter(meshes, spacing) {
    const rand = rng(41)
    const keep = new Spacing(spacing)
    let out = []
    const p = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()]
    const n = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()]
    const e1 = new THREE.Vector3(), e2 = new THREE.Vector3()
    const normalMatrix = new THREE.Matrix3()
    const plateau = []      // flat arrays of 9: the big triangles
    const rim = []          // [x, z, outward x, outward z] along the strip

    const put = (x, y, z, nx, ny, nz) => {
        if (x < MAX_X && keep.add(x, y, z)) out.push({ x, y, z, nx, ny, nz })
    }

    for (const mesh of meshes) {
        mesh.updateWorldMatrix(true, false)
        normalMatrix.getNormalMatrix(mesh.matrixWorld)
        const { position, normal } = mesh.geometry.attributes
        const index = mesh.geometry.index
        const count = index ? index.count : position.count
        for (let t = 0; t < count; t += 3) {
            for (let k = 0; k < 3; k++) {
                const v = index ? index.getX(t + k) : t + k
                p[k].fromBufferAttribute(position, v).applyMatrix4(mesh.matrixWorld)
                n[k].fromBufferAttribute(normal, v).applyMatrix3(normalMatrix).normalize()
            }
            if (Math.min(p[0].x, p[1].x, p[2].x) > MAX_X) continue
            e1.subVectors(p[1], p[0])
            e2.subVectors(p[2], p[0])
            const area = e1.cross(e2).length() / 2
            const up = e1.y / Math.max(area * 2, 1e-9)
            if (area > PLATEAU_AREA && up > 0.6) {
                plateau.push(p[0].x, p[0].y, p[0].z, p[1].x, p[1].y, p[1].z, p[2].x, p[2].y, p[2].z)
                continue
            }
            // The underside only shows as the fringe, which grows from its
            // front edge: the inner part is against the wall.
            if (up < -0.92) continue
            // Six darts per place a tuft fits.
            const darts = area / (spacing * spacing) * 6
            const tries = Math.floor(darts) + (rand() < darts % 1 ? 1 : 0)
            for (let i = 0; i < tries; i++) {
                let a = rand(), b = rand()
                if (a + b > 1) { a = 1 - a; b = 1 - b }
                const c = 1 - a - b
                const at = (f) => f(p[0]) * a + f(p[1]) * b + f(p[2]) * c
                const nt = (f) => f(n[0]) * a + f(n[1]) * b + f(n[2]) * c
                const X = (v) => v.x, Y = (v) => v.y, Z = (v) => v.z
                const x = at(X), z = at(Z)
                const nx = nt(X), ny = nt(Y), nz = nt(Z)
                const l = Math.hypot(nx, ny, nz) || 1
                put(x, at(Y), z, nx / l, ny / l, nz / l)
                const h = Math.hypot(nx, nz)
                if (ny / l > 0.4 && h > 0.05) rim.push(x, z, nx / h, nz / h)
            }
        }
    }

    // Underside roots with no face close above them would hang on the wall on
    // their own.
    const cell = (v) => Math.floor(v / ORPHAN)
    const faces = new Set()
    for (const t of out) if (t.ny > -0.35) faces.add(cell(t.x) + ',' + cell(t.y) + ',' + cell(t.z))
    const near = (t) => {
        for (let a = -1; a <= 1; a++) for (let b = 0; b <= 1; b++) for (let c = -1; c <= 1; c++) {
            if (faces.has((cell(t.x) + a) + ',' + (cell(t.y) + b) + ',' + (cell(t.z) + c))) return true
        }
        return false
    }
    out = out.filter((t) => t.ny > -0.35 || near(t))

    // The band of plateau next to the rim, thinning as it goes in, so the
    // strip's grass does not end in a line.
    for (let i = 0; plateau.length && i < rim.length; i += 4) {
        const u = rand()
        const d = u * u * PLATEAU_BAND
        const x = rim[i] - rim[i + 2] * d + (rand() - 0.5) * 0.1
        const z = rim[i + 1] - rim[i + 3] * d + (rand() - 0.5) * 0.1
        for (let t = 0; t < plateau.length; t += 9) {
            const ax = plateau[t], az = plateau[t + 2]
            const bx = plateau[t + 3] - ax, bz = plateau[t + 5] - az
            const cx = plateau[t + 6] - ax, cz = plateau[t + 8] - az
            const det = bx * cz - bz * cx
            if (Math.abs(det) < 1e-9) continue
            const s = ((x - ax) * cz - (z - az) * cx) / det
            const r = (bx * (z - az) - bz * (x - ax)) / det
            if (s < 0 || r < 0 || s + r > 1) continue
            const y = plateau[t + 1] * (1 - s - r) + plateau[t + 4] * s + plateau[t + 7] * r
            put(x, y, z, 0, 1, 0)
            break
        }
    }
    return out
}

export default class BorderTufts {
    /**
     * @param {THREE.Mesh[]} meshes      the border strips
     * @param {object} palette           Floor.bakedGrass: { texture, origin, invSize }
     * @param {object} floorUniforms     shared floor uniforms (ground shade, AO share)
     */
    constructor(meshes, palette, floorUniforms) {
        this.experience = new Experience()
        this.scene = this.experience.scene
        this.meshes = meshes

        this.group = new THREE.Group()
        this.group.name = 'BorderTufts'
        this.scene.add(this.group)

        this._setMaterial(palette, floorUniforms)
        this._build()

        this._onQuality = () => this._build()
        this._onTick = () => this._cull()
        this.experience.quality.on('change', this._onQuality)
        this.experience.time.on('tick', this._onTick)

        if (this.experience.debug?.active) this._setDebug()
    }

    _setMaterial(palette, floorUniforms) {
        const U = this.uniforms = {
            size: uniform(0.19),
            // How far a tuft stands off the strip, and how much of that is random:
            // the random part is what stacks them like shingles.
            lift: uniform(0.02),
            stack: uniform(0.045),
            // Tones: per tuft, and from its root to its tips.
            variation: uniform(0.1),
            rootShade: uniform(0.93),
            tipLift: uniform(1.05),
            fringe: uniform(0.05),
            fadeNear: uniform(18),
            fadeFar: uniform(30),
            cutoff: uniform(0.35)
        }
        const mask = this.mask = createLeafFanTexture()
        const groundShade = floorUniforms?.uGrassGroundShade ?? float(1)
        const ao = floorUniforms?.uGrassAo ?? float(0.35)

        const vColor = varyingProperty('vec3', 'vBorderColor')
        const vShape = varyingProperty('vec3', 'vBorderShape')     // seed, spin, points down
        const vNormal = varyingProperty('vec3', 'vBorderNormal')
        const vRoot = varyingProperty('vec3', 'vBorderRoot')

        const position = Fn(() => {
            const root = attribute('iRoot', 'vec4')
            const n = attribute('iNormal', 'vec4').xyz
            const r1 = root.w
            const r2 = fract(r1.mul(17.31))
            const r3 = fract(r1.mul(53.77))
            const r4 = fract(r1.mul(131.9))

            const camRight = cameraWorldMatrix.element(0).xyz
            const camUp = cameraWorldMatrix.element(1).xyz

            // On the face, half turned to the wall: a pattern that belongs to
            // the strip instead of following the camera. On top, to the camera.
            const flatRight = normalize(vec3(camRight.x, 0, camRight.z))
            const along = vec3(n.z, 0, n.x.negate())
            const right = normalize(mix(flatRight, along, clamp(dot(flatRight, along), 0, 1).mul(0.6)))
            const up = normalize(vec3(0, 1, 0).add(camUp.mul(0.6)))

            const dist = length(root.xyz.sub(cameraPosition))
            const size = U.size.mul(r2.mul(0.5).add(0.75))
                .mul(smoothstep(U.fadeNear, U.fadeFar, dist.add(r3.mul(3))).oneMinus())

            // The lowest ones slide down over the wall: the fringe.
            const hang = smoothstep(-0.5, -0.1, n.y).oneMinus().mul(U.fringe).mul(r4.add(0.3))
            const centre = root.xyz
                .add(normalize(vec3(n.x, n.y.max(0), n.z).add(vec3(0, 0.001, 0))).mul(U.lift.add(U.stack.mul(r3))))
                .sub(vec3(0, hang, 0))

            const g = positionGeometry.xy
            const p = centre
                .add(right.mul(g.x.mul(size)))
                .add(up.mul(g.y.mul(size).mul(0.92)))

            const st = root.xz.sub(palette.origin).mul(palette.invSize)
            const tone = sRGBTransferEOTF(texture(palette.texture, st).level(0).rgb).mul(groundShade).mul(undersideShade(n))
            const v = r4.sub(0.5).mul(2).mul(U.variation)
            // Lighter ones lean yellow, darker ones blue-green.
            vColor.assign(tone.mul(vec3(1).add(vec3(1.15, 1, 0.55).mul(v))))
            // Up on top, down toward the lower edge, mixed in between.
            const down = step(mix(-0.35, 0.45, fract(r1.mul(211.3))), n.y).oneMinus()
            vShape.assign(vec3(r2, r3.sub(0.5).mul(0.9), down))
            vNormal.assign(softNormal(n))
            // Shadow looked up clear of the strip: just outside it, the lowest
            // tufts fell in or out of its own shadow one by one.
            vRoot.assign(root.xyz.add(vec3(n.x.mul(0.14), 0.04, n.z.mul(0.14))))
            return p
        })()

        const color = Fn(() => {
            const seed = vShape.x
            const c = uv().sub(0.5).mul(vShape.z.mul(-2).add(1))
            // Each one turned a little, about its centre.
            const cs = cos(vShape.y), sn = sin(vShape.y)
            const q = vec2(c.x.mul(cs).sub(c.y.mul(sn)), c.x.mul(sn).add(c.y.mul(cs))).add(0.5)
            const pick = seed.mul(VARIANTS)
            const mu = mix(q.x, q.x.oneMinus(), step(0.5, fract(pick)))
            // Clamped into the black margin of its own cell: turning a square
            // takes its corners out of it.
            const coverage = texture(mask, vec2(
                floor(pick).min(VARIANTS - 1).add(clamp(mu, 0.02, 0.98)).div(VARIANTS),
                clamp(q.y, 0.02, 0.98)
            )).r
            Discard(coverage.lessThan(U.cutoff))
            const shade = mix(U.rootShade, U.tipLift.sub(vShape.z.mul(0.06)), smoothstep(0.3, 0.9, q.y))
            return vec4(vColor.mul(shade).mul(dayNightLitTint), 1)
        })()

        const material = this.material = new THREE.MeshLambertNodeMaterial({ side: THREE.DoubleSide })
        material.positionNode = position
        material.colorNode = color
        material.normalNode = cameraViewMatrix.mul(vec4(vNormal, 0)).xyz
        applyDefaultLighting(material, { lawn: float(1) })
        // The whole tuft in the shade its root is in, as in Grass.js.
        material.receivedShadowPositionNode = vRoot
        material.mrtNode = mrt({ [AO_MASK]: vec4(ao, ao, ao, 1) })
    }

    _build() {
        this._clear()
        const q = this.experience.quality
        this.uniforms.fadeNear.value = q.isLow ? 11 : 18
        this.uniforms.fadeFar.value = q.isLow ? 19 : 30
        // Fewer tufts are bigger ones, so the strip stays covered.
        this.uniforms.size.value = 0.13 + q.borderTuftSpacing * 0.8
        const t0 = performance.now()
        const roots = scatter(this.meshes, q.borderTuftSpacing)
        const chunks = new Map()
        for (const r of roots) {
            const key = Math.floor(r.x / CHUNK) + ',' + Math.floor(r.z / CHUNK)
            if (!chunks.has(key)) chunks.set(key, [])
            chunks.get(key).push(r)
        }

        const rand = rng(97)
        this.count = roots.length
        this.chunks = []
        for (const list of chunks.values()) {
            const g = new THREE.InstancedBufferGeometry()
            g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
                -0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0
            ]), 3))
            g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), 3))
            g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2))
            g.setIndex([0, 1, 2, 0, 2, 3])

            const root = new Float32Array(list.length * 4)
            const normal = new Int8Array(list.length * 4)
            const box = new THREE.Box3()
            const v = new THREE.Vector3()
            list.forEach((r, i) => {
                root.set([r.x, r.y, r.z, rand()], i * 4)
                normal.set([Math.round(r.nx * 127), Math.round(r.ny * 127), Math.round(r.nz * 127), 0], i * 4)
                box.expandByPoint(v.set(r.x, r.y, r.z))
            })
            g.setAttribute('iRoot', new THREE.InstancedBufferAttribute(root, 4))
            g.setAttribute('iNormal', new THREE.InstancedBufferAttribute(normal, 4, true))
            g.instanceCount = list.length
            g.boundingSphere = box.expandByScalar(0.3).getBoundingSphere(new THREE.Sphere())

            const mesh = new THREE.Mesh(g, this.material)
            mesh.name = 'BorderTufts'
            mesh.castShadow = false
            mesh.receiveShadow = REAL_SHADOWS_SUPPORTED
            // Not an outline occluder: see Grass.js.
            mesh.layers.set(FX_NO_OCCLUDE_LAYER)
            this.group.add(mesh)
            this.chunks.push(mesh)
        }
        this._cull()
        console.log(`🌿 BorderTufts: ${this.count} matas en ${this.chunks.length} trozos, ${(performance.now() - t0).toFixed(0)} ms`)
    }

    /** Skip the chunks whose tufts have all shrunk to nothing. */
    _cull() {
        const cam = this.experience.camera?.instance
        if (!cam) return
        const far = this.uniforms.fadeFar.value
        for (const mesh of this.chunks) {
            const s = mesh.geometry.boundingSphere
            mesh.visible = s.center.distanceTo(cam.position) - s.radius < far
        }
    }

    _setDebug() {
        const U = this.uniforms
        const f = this.experience.debug.ui.addFolder('Bordes · matas')
        f.close()
        f.add(this.group, 'visible').name('Visible')
        f.add(U.size, 'value', 0.05, 0.4, 0.005).name('Tamaño (m)')
        f.add(U.lift, 'value', 0, 0.1, 0.002).name('Despegue')
        f.add(U.stack, 'value', 0, 0.15, 0.005).name('Capas')
        f.add(U.fringe, 'value', 0, 0.2, 0.005).name('Flecos')
        f.add(U.variation, 'value', 0, 0.4, 0.01).name('Variación de tono')
        f.add(U.rootShade, 'value', 0.5, 1.2, 0.01).name('Raíz')
        f.add(U.tipLift, 'value', 0.8, 1.5, 0.01).name('Punta')
        f.add(U.cutoff, 'value', 0.02, 0.9, 0.01).name('Corte de la máscara')
        f.add(U.fadeNear, 'value', 2, 60, 0.5).name('Encogen desde (m)')
        f.add(U.fadeFar, 'value', 4, 80, 0.5).name('Desaparecen a (m)')
    }

    _clear() {
        for (const mesh of this.chunks || []) {
            this.group.remove(mesh)
            mesh.geometry.dispose()
        }
        this.chunks = []
    }

    dispose() {
        this.experience.quality.off?.('change', this._onQuality)
        this.experience.time.off?.('tick', this._onTick)
        this._clear()
        this.scene.remove(this.group)
        this.material.dispose()
        this.mask.dispose()
    }
}
