/**
 * Floor — applies the hybrid grass/dirt + slabs material to the floor meshes
 * inside `floor.glb`:
 *   - "grass-floor-1" → full hybrid (grass + dirt + slabs).
 *   - "ground-floor-1" / "ground-floor-2" → pure dirt (no masks).
 *
 * The terrain used to ship as two grass meshes with one baked mask each. They
 * were joined into a single mesh in Blender, which also removed the tonal step
 * where the two masks met, so the lists below stay arrays only because the
 * dirt meshes are still optional and plural.
 *
 * Grass-floor meshes carry baked masks (KTX2 textures sampled by UV in the
 * shader). For CPU-side grass spawn distribution we additionally accept the
 * raw PNG (`maskCpuImages`) since KTX2 is GPU-only and can't be drawn to
 * a 2D canvas.
 *
 * Slabs overlay is driven by a vertex color attribute. Blender can export
 * up to two color attributes (COLOR_0 → "color", COLOR_1 → "color_1"); the
 * "right" one depends on the user's setup, so the attribute and channel
 * are configurable both via constructor options and the debug GUI.
 */
import * as THREE from 'three'
import { uniform, vec3, vec4, float, uv, sRGBTransferOETF, texture as textureNode, smoothstep, mix, mrt } from 'three/tsl'
import Experience from '../../Experience.js'
import { createFloorColorNode, grassPalette, groundField, grassMaskAt } from '../TSL/FloorShader.js'
import { createStylizedPropNodeMaterial } from './StylizedPropMaterial.js'
import { dayNightLitTint } from '../DayNight.js'
import { REAL_SHADOWS_SUPPORTED } from '../../Utils/DeviceCaps.js'
import { applyDefaultLighting, lawnLighting } from './DefaultLighting.js'
import { AO_MASK } from '../aoMask.js'
import { addHorizonGround } from './CurvedWorld.js'

const _vA = new THREE.Vector3()
const _vB = new THREE.Vector3()
const _vC = new THREE.Vector3()

const GRASS_MESH_NAMES = ['grass-floor-1']
const DIRT_MESH_NAMES = ['ground-floor-1', 'ground-floor-2']
// Decor meshes shipped inside floor.glb that are textured from the Sushi
// atlas instead of the floor shader (they keep their own UVs).
const ATLAS_MESH_NAMES = ['Torus', 'black-plane']

// Meshes that floor.glb may ship but that ANOTHER component owns. The water
// plane lives in river.glb (River.js gives it the stylized shader); a copy
// exported inside floor.glb gets no material — it renders default grey and,
// sitting slightly higher, hides the real river underneath.
const FOREIGN_MESH_NAMES = ['agua']

// No vegetation at (or below) water level: the river surface sits at world
// y ≈ -0.5 (agua plane -0.61 + lift), so blades spawned on the lower bank
// would poke through the water. Anything under this Y is skipped.
const GRASS_MIN_WORLD_Y = -0.3
const SLABS_CHANNELS = ['lum', 'r', 'g', 'b', 'a']

/**
 * Texels per side of the baked grass palette (see _bakeGrassPalette). Over the
 * ~110 m floor that is ~5 cm a texel against a palette whose finest variation
 * is ~45 cm, so filtering it is invisible. 16 MB of VRAM with mipmaps.
 */
const GRASS_BAKE_SIZE = 2048

/**
 * Texels per side of the grass field (height + grass mask, see getGrassField).
 * ~22 cm a texel over the floor: the terrain's triangles are far larger, so the
 * bilinear height is exact enough to stand a tuft on, and the mask edge only
 * needs to be about a tuft wide. 2 MB as half floats.
 */
const GRASS_FIELD_SIZE = 512

/**
 * Width, in metres, of the blur that tells how far inside the lawn a point is
 * (the grass field's B channel). Roughly the band along the lawn's edge where
 * its greens settle into one.
 */
const EDGE_BLUR_METRES = 2.2

/** In-place separable box blur of an N x N float grid, edges clamped. */
function boxBlur(a, N, r) {
    const tmp = new Float32Array(N)
    const w = 1 / (2 * r + 1)
    for (let pass = 0; pass < 2; pass++) {
        for (let line = 0; line < N; line++) {
            const at = pass === 0
                ? (i) => line * N + i          // rows
                : (i) => i * N + line          // columns
            let sum = 0
            for (let i = -r; i <= r; i++) sum += a[at(Math.min(N - 1, Math.max(0, i)))]
            for (let i = 0; i < N; i++) {
                tmp[i] = sum * w
                sum += a[at(Math.min(N - 1, i + r + 1))] - a[at(Math.max(0, i - r))]
            }
            for (let i = 0; i < N; i++) a[at(i)] = tmp[i]
        }
    }
}

/** Same response as shader `smoothstep(uGrassMaskLow, uGrassMaskHigh, lum)` — CPU-side. */
function grassMaskBlendCpu(lum, low, high) {
    const denom = Math.max(1e-6, high - low)
    const t = THREE.MathUtils.clamp((lum - low) / denom, 0, 1)
    return t * t * (3 - 2 * t)
}

export default class Floor {
    constructor(gltf, options = {}) {
        this.experience = new Experience()
        this.scene = this.experience.scene
        this.resources = this.experience.resources
        this.debug = this.experience.debug

        if (!gltf || !gltf.scene) {
            console.warn('Floor: missing gltf.scene')
            return
        }

        this.root = gltf.scene
        this.root.name = 'Floor'

        this.grassFloorMasks = options.grassFloorMasks || {}
        this.maskCpuImages = options.maskCpuImages || {}
        this.slabsTexture = options.slabsTexture || null
        this.atlasTexture = options.atlasTexture || null

        this.grassMeshes = []
        this.dirtMeshes = []
        this.atlasMeshes = []

        this.uniforms = options.sharedUniforms || createDefaultFloorUniforms()
        // User-tuned slabs config (frozen from the runtime GUI session).
        this.slabsConfig = {
            attribute: options.slabsAttribute || 'color_1',
            channel: options.slabsChannel || 'lum',
            debug: false
        }

        this._diagnoseColorAttributes()
        this._setupMeshes()
        if (this._bakeGrassPalette()) this._rebuildGrassMaterials()
        this.scene.add(this.root)

        if (this.debug?.active) this._setupGUI()
    }

    _diagnoseColorAttributes() {
        for (const name of GRASS_MESH_NAMES) {
            const mesh = this.root.getObjectByName(name)
            if (!mesh) continue
            const attrs = mesh.geometry.attributes
            const summary = {}
            for (const key of ['color', 'color_1']) {
                const a = attrs[key]
                if (!a) { summary[key] = 'missing'; continue }
                const sx = a.getX?.(0) ?? '?'
                const sy = a.getY?.(0) ?? '?'
                const sz = a.getZ?.(0) ?? '?'
                const sw = a.itemSize >= 4 ? a.getW?.(0) : '-'
                summary[key] = `itemSize=${a.itemSize}, count=${a.count}, sample[0]=(${sx}, ${sy}, ${sz}, ${sw})`
            }
            console.log(`🎨 ${name} color attrs:`, summary)
        }
    }

    _setupMeshes() {
        for (const name of GRASS_MESH_NAMES) {
            const mesh = this.root.getObjectByName(name)
            if (!mesh) {
                console.warn(`Floor: ${name} not found`)
                continue
            }
            this._applyGrassFloorMaterial(mesh, name)
            this.grassMeshes.push(mesh)
        }
        // The terrain is what hides things behind the planet's horizon.
        addHorizonGround(this.grassMeshes)

        // Optional: floor.glb has never shipped these (the terrain is all
        // grass-floor meshes whose mask paints the dirt). Kept so a future
        // export CAN add them — absence is normal, so it isn't a warning.
        for (const name of DIRT_MESH_NAMES) {
            const mesh = this.root.getObjectByName(name)
            if (!mesh) continue
            this._applyDirtFloorMaterial(mesh)
            this.dirtMeshes.push(mesh)
        }

        // Duplicates of meshes owned elsewhere: hide instead of rendering them
        // untextured on top of the real thing.
        for (const name of FOREIGN_MESH_NAMES) {
            const mesh = this.root.getObjectByName(name)
            if (!mesh) continue
            mesh.visible = false
            mesh.material?.dispose?.()
            console.warn(
                `Floor: "${name}" also exists in floor.glb — hidden, since another ` +
                `component owns it (river.glb). Remove it from the floor export.`
            )
        }

        // Atlas-textured decor (Torus / black-plane). The atlas is a decorative
        // asset that may still be in flight — retry on arrival (see setAtlas).
        for (const name of ATLAS_MESH_NAMES) {
            const mesh = this.root.getObjectByName(name)
            if (!mesh) continue
            this.atlasMeshes.push(mesh)
            if (this.atlasTexture) this._applyAtlasMaterial(mesh)
        }
    }

    _applyAtlasMaterial(mesh) {
        mesh.material?.dispose?.()
        mesh.material = createStylizedPropNodeMaterial({ map: this.atlasTexture })
        mesh.castShadow = false
        mesh.receiveShadow = REAL_SHADOWS_SUPPORTED
    }

    /** Called when the Sushi atlas finishes loading after the floor was built. */
    setAtlas(texture) {
        if (!texture || this.atlasTexture === texture) return
        this.atlasTexture = texture
        for (const mesh of this.atlasMeshes) this._applyAtlasMaterial(mesh)
    }

    /**
     * The grass/dirt mask is sampled by UV, so a mesh whose unwrap collapsed
     * (a re-export that reset the UV map) samples a single texel and renders
     * as one flat colour over the whole floor. Silent and very confusing —
     * so check the span explicitly and say what to fix.
     */
    _validateMaskUVs(mesh, key) {
        const uv = mesh.geometry?.attributes?.uv
        if (!uv) {
            console.error(`Floor: "${key}" has NO uv attribute — the grass mask cannot be sampled.`)
            return
        }
        let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity
        for (let i = 0; i < uv.count; i++) {
            const u = uv.getX(i), v = uv.getY(i)
            if (u < minU) minU = u
            if (u > maxU) maxU = u
            if (v < minV) minV = v
            if (v > maxV) maxV = v
        }
        // A valid unwrap covers most of the 0..1 mask. Anything tiny is broken.
        if (maxU - minU < 0.5 || maxV - minV < 0.5) {
            console.error(
                `Floor: "${key}" UV map looks COLLAPSED — U[${minU.toFixed(3)}..${maxU.toFixed(3)}] ` +
                `V[${minV.toFixed(3)}..${maxV.toFixed(3)}] instead of ~0..1. The whole mesh will ` +
                `sample one texel of the grass mask and render as a single flat colour. ` +
                `Re-export ${key} from Blender with its original UV map active.`
            )
        }
    }

    _applyGrassFloorMaterial(mesh, key) {
        const maskTex = this.grassFloorMasks[key] || null
        this._validateMaskUVs(mesh, key)

        // Pick attribute that actually exists; fall back to whichever is
        // available so the shader never references a missing attribute.
        const attrs = mesh.geometry.attributes
        const requested = this.slabsConfig.attribute
        const slabsAttribute = attrs[requested]
            ? requested
            : (attrs.color ? 'color' : (attrs.color_1 ? 'color_1' : null))

        if (!slabsAttribute) {
            console.warn(`Floor: ${key} has no color attribute — slabs disabled`)
        }

        const material = new THREE.MeshLambertNodeMaterial({
            side: THREE.DoubleSide,
            depthWrite: true
        })
        material.colorNode = createFloorColorNode(this.uniforms, {
            mode: 'floor',
            bakedGrass: this.bakedGrass || null,
            grassMaskTexture: maskTex,
            slabsTexture: slabsAttribute ? this.slabsTexture : null,
            slabsAttribute: slabsAttribute || 'color',
            slabsChannel: this.slabsConfig.channel,
            debugSlabsMask: this.slabsConfig.debug
        }).mul(vec4(dayNightLitTint, 1.0))

        // Where the floor is lawn it receives the same share of ambient
        // occlusion as the tufts standing on it (Grass.js reads uGrassAo too).
        // Full AO on the ground and a share on the tufts was a visible seam:
        // the ground between tufts darkened under every tree and wall and the
        // tufts stayed bright.
        //
        // The same mask tells the lighting where the lawn's gloss and tints
        // apply (DefaultLighting lawnLighting), exactly as on the tufts.
        let lawn = null
        if (maskTex) {
            const m = textureNode(maskTex, uv())
            const lum = m.r.mul(0.299).add(m.g.mul(0.587)).add(m.b.mul(0.114))
            lawn = grassMaskAt(this.uniforms, lum)
            const ao = mix(float(1), this.uniforms.uGrassAo, lawn)
            material.mrtNode = mrt({ [AO_MASK]: vec4(ao, ao, ao, 1) })
        }
        applyDefaultLighting(material, { lawn })

        mesh.material?.dispose?.()
        mesh.material = material
        mesh.castShadow = false
        // Quality-independent, but only where the real shadow pipeline exists
        // (on Android it is disabled entirely — see Utils/DeviceCaps.js).
        mesh.receiveShadow = REAL_SHADOWS_SUPPORTED
    }

    _applyDirtFloorMaterial(mesh) {
        const material = new THREE.MeshLambertNodeMaterial({
            side: THREE.DoubleSide,
            depthWrite: true
        })
        applyDefaultLighting(material)
        material.colorNode = createFloorColorNode(this.uniforms, { mode: 'dirt' })
            .mul(vec4(dayNightLitTint, 1.0))

        mesh.material?.dispose?.()
        mesh.material = material
        mesh.castShadow = false
        // Quality-independent, but only where the real shadow pipeline exists
        // (on Android it is disabled entirely — see Utils/DeviceCaps.js).
        mesh.receiveShadow = REAL_SHADOWS_SUPPORTED
    }

    /**
     * Render the grass palette into a texture once, in world XZ, so the floor
     * reads it with one fetch instead of computing it per pixel.
     *
     * The palette is four Perlin noises and a colour ramp a pixel, on the
     * largest surface on screen, and nothing in it
     * moves: it depends on world position and on uniforms only the debug panel
     * touches. Baked here rather than shipped as a file, so it costs no
     * download and always matches the live uniforms and this load's noise.
     *
     * The RGB is the grass. The alpha is the drawing of the bare ground as a
     * smooth field that the floor cuts into three tones (see groundField).
     *
     * Drawn with a full-screen quad, the same way three's post passes write
     * their targets, so a texel is written and read through the same UV and
     * there is no orientation to get wrong. Stored sRGB-encoded in 8 bits:
     * linear 8-bit would band in the dark greens.
     *
     * @returns {boolean} whether a bake now exists
     */
    _bakeGrassPalette() {
        const renderer = this.experience.renderer?.instance
        if (!renderer || this.grassMeshes.length === 0) return false

        const box = new THREE.Box3()
        for (const mesh of this.grassMeshes) box.expandByObject(mesh)
        if (box.isEmpty()) return false
        const pad = 1
        const minX = box.min.x - pad
        const minZ = box.min.z - pad
        const sizeX = box.max.x - box.min.x + pad * 2
        const sizeZ = box.max.z - box.min.z + pad * 2

        // Re-baking (debug panel) renders into the SAME target with the same
        // quad, so every material sampling the bake -- floor and tufts --
        // picks the change up without being rebuilt.
        if (this._grassBake) {
            this._renderGrassBake()
            return true
        }

        const target = new THREE.RenderTarget(GRASS_BAKE_SIZE, GRASS_BAKE_SIZE, {
            type: THREE.UnsignedByteType,
            depthBuffer: false,
            generateMipmaps: true,
            minFilter: THREE.LinearMipmapLinearFilter,
            magFilter: THREE.LinearFilter,
            wrapS: THREE.ClampToEdgeWrapping,
            wrapT: THREE.ClampToEdgeWrapping
        })
        target.texture.name = 'Floor grass bake'

        this.bakedGrass = {
            texture: target.texture,
            origin: uniform(new THREE.Vector2(minX, minZ)),
            invSize: uniform(new THREE.Vector2(1 / sizeX, 1 / sizeZ))
        }
        this._bakeBox = { minX, minZ, sizeX, sizeZ }

        // The field over the same box: its B channel says how far inside the
        // lawn a point is (see getGrassField), and the palette goes flat
        // toward the lawn's edge with it.
        const field = this.getGrassField()

        const at = vec3(
            float(minX).add(uv().x.mul(sizeX)),
            float(0),
            float(minZ).add(uv().y.mul(sizeZ))
        )
        const inside = field ? textureNode(field.texture, uv()).b : float(1)
        const material = new THREE.MeshBasicNodeMaterial()
        // Alpha: the drawing of the earth and the sand (groundField), which the
        // floor gets for free with the lawn's tone.
        const ground = groundField(this.uniforms, at,
            field ? textureNode(field.texture, uv()).r.max(-1) : float(0))
        material.fragmentNode = vec4(sRGBTransferOETF(grassPalette(this.uniforms, at, inside)), ground)
        this._grassBake = { target, material, quad: new THREE.QuadMesh(material) }
        this.experience.whenGpuIsFree(() => {
            this._renderGrassBake()
            // Kept only where the panel can ask for a re-bake.
            if (!this.debug?.active) {
                material.dispose()
                this._grassBake.quad = null
            }
        })
        return true
    }

    _renderGrassBake() {
        const renderer = this.experience.renderer?.instance
        const bake = this._grassBake
        if (!renderer || !bake?.quad) return
        const state = THREE.RendererUtils.resetRendererState(renderer)
        renderer.setRenderTarget(bake.target)
        bake.quad.render(renderer)
        THREE.RendererUtils.restoreRendererState(renderer, state)
    }

    /**
     * Where the lawn's tufts may stand, as a texture over the same world box
     * as the palette bake: R = ground height, G = how much grass the mask
     * puts there (the exact smoothstep the shader and the old spawner used).
     *
     * Grass.js no longer scatters a fixed set of tufts over the whole floor.
     * It lays a grid of them around wherever the camera looks and asks this
     * texture, per tuft, for the height to stand at and whether it is on
     * grass at all -- so the density is the same everywhere and only the
     * tufts in view exist.
     *
     * Rasterised on the CPU from the floor triangles and the PNG mask (the
     * same inputs getGrassSpawnPositions read), not rendered: a DataTexture
     * reads the same way on both backends, with no render-target flip to get
     * wrong. Where two surfaces overlap in XZ the higher one wins. Texels the
     * floor does not cover, or under water, get no grass.
     *
     * @param {number} [res] texels per side
     * @returns {?{texture: THREE.DataTexture, origin, invSize}} null without a
     *   palette bake (the two share their world box)
     */
    getGrassField(res = GRASS_FIELD_SIZE, rebuild = false) {
        if (this.grassField && !rebuild) return this.grassField
        if (this.grassField) res = this.grassField.texture.image.width
        if (!this._bakeBox || this.grassMeshes.length === 0) return null
        const t0 = performance.now()

        const { minX, minZ, sizeX, sizeZ } = this._bakeBox
        const N = res
        const height = new Float32Array(N * N).fill(-1000)
        const mask = new Float32Array(N * N)
        const low = this.uniforms.uGrassMaskLow?.value ?? 0.45
        const high = this.uniforms.uGrassMaskHigh?.value ?? 0.62
        const flipCpuV = (this.uniforms.uGrassSpawnFlipMaskV?.value ?? 0) > 0.5
        // Texel (i, j) stands for world (x, z) at its centre.
        const toTx = (x) => (x - minX) / sizeX * N - 0.5
        const toTz = (z) => (z - minZ) / sizeZ * N - 0.5

        for (const mesh of this.grassMeshes) {
            const geometry = mesh.geometry
            const posAttr = geometry.attributes.position
            const uvAttr = geometry.attributes.uv
            if (!posAttr || !uvAttr) continue
            const cpuImage = this.maskCpuImages[mesh.name] || null
            const sampleMask = cpuImage ? this._buildMaskSampler(cpuImage, flipCpuV) : null

            mesh.updateWorldMatrix(true, false)
            const wm = mesh.matrixWorld
            const indexArray = geometry.index ? geometry.index.array : null
            const faceCount = indexArray ? indexArray.length / 3 : posAttr.count / 3

            for (let f = 0; f < faceCount; f++) {
                const iA = indexArray ? indexArray[f * 3] : f * 3
                const iB = indexArray ? indexArray[f * 3 + 1] : f * 3 + 1
                const iC = indexArray ? indexArray[f * 3 + 2] : f * 3 + 2
                _vA.fromBufferAttribute(posAttr, iA).applyMatrix4(wm)
                _vB.fromBufferAttribute(posAttr, iB).applyMatrix4(wm)
                _vC.fromBufferAttribute(posAttr, iC).applyMatrix4(wm)

                const ax = toTx(_vA.x), az = toTz(_vA.z)
                const bx = toTx(_vB.x), bz = toTz(_vB.z)
                const cx = toTx(_vC.x), cz = toTz(_vC.z)
                const denom = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz)
                if (Math.abs(denom) < 1e-9) continue   // edge-on (a wall)
                const inv = 1 / denom

                const i0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx)))
                const i1 = Math.min(N - 1, Math.floor(Math.max(ax, bx, cx)))
                const j0 = Math.max(0, Math.ceil(Math.min(az, bz, cz)))
                const j1 = Math.min(N - 1, Math.floor(Math.max(az, bz, cz)))
                if (i0 > i1 || j0 > j1) continue

                const ua = uvAttr.getX(iA), va = uvAttr.getY(iA)
                const ub = uvAttr.getX(iB), vb = uvAttr.getY(iB)
                const uc = uvAttr.getX(iC), vc = uvAttr.getY(iC)

                for (let j = j0; j <= j1; j++) {
                    for (let i = i0; i <= i1; i++) {
                        const w0 = ((bz - cz) * (i - cx) + (cx - bx) * (j - cz)) * inv
                        if (w0 < -1e-4) continue
                        const w1 = ((cz - az) * (i - cx) + (ax - cx) * (j - cz)) * inv
                        if (w1 < -1e-4) continue
                        const w2 = 1 - w0 - w1
                        if (w2 < -1e-4) continue

                        const k = j * N + i
                        const y = _vA.y * w0 + _vB.y * w1 + _vC.y * w2
                        if (y <= height[k]) continue
                        height[k] = y
                        if (y < GRASS_MIN_WORLD_Y) { mask[k] = 0; continue }
                        if (!sampleMask) { mask[k] = 1; continue }
                        const u = ua * w0 + ub * w1 + uc * w2
                        const v = va * w0 + vb * w1 + vc * w2
                        mask[k] = grassMaskBlendCpu(sampleMask(u, v), low, high)
                    }
                }
            }
        }

        this._heights = { data: height, N, toTx, toTz }

        // B: the mask blurred over about EDGE_BLUR_METRES -- how far inside
        // the lawn a point is. 0.5 on the edge itself, 1 well inside. The
        // palette bake uses it to let the tones settle into one before the
        // lawn ends, so no patch of another green is cut off by the dirt.
        // Where there is no floor at all (under the border hills) it counts
        // as lawn, so the hills keep their patches.
        const inside = new Float32Array(N * N)
        for (let k = 0; k < N * N; k++) inside[k] = height[k] < -999 ? 1 : mask[k]
        const texel = Math.max(sizeX, sizeZ) / N
        const radius = Math.max(1, Math.round(EDGE_BLUR_METRES / texel / 2))
        boxBlur(inside, N, radius)
        boxBlur(inside, N, radius)

        // Half floats: filterable on both backends (WebGL2 and WebGPU), so the
        // tufts get a bilinear height instead of 20 cm terraces.
        const data = new Uint16Array(N * N * 4)
        const toHalf = THREE.DataUtils.toHalfFloat
        const one = toHalf(1)
        for (let k = 0; k < N * N; k++) {
            data[k * 4] = toHalf(height[k])
            data[k * 4 + 1] = toHalf(mask[k])
            data[k * 4 + 2] = toHalf(inside[k])
            data[k * 4 + 3] = one
        }
        if (this.grassField) {
            // Debug re-bake: same texture object, new texels.
            this.grassField.texture.image.data = data
            this.grassField.texture.needsUpdate = true
            return this.grassField
        }
        const texture = new THREE.DataTexture(data, N, N, THREE.RGBAFormat, THREE.HalfFloatType)
        texture.minFilter = THREE.LinearFilter
        texture.magFilter = THREE.LinearFilter
        texture.wrapS = THREE.ClampToEdgeWrapping
        texture.wrapT = THREE.ClampToEdgeWrapping
        texture.generateMipmaps = false
        texture.name = 'Floor grass field'
        texture.needsUpdate = true

        this.grassField = {
            texture,
            origin: this.bakedGrass.origin,
            invSize: this.bakedGrass.invSize
        }
        console.log(`🌿 Grass field ${N}x${N} in ${(performance.now() - t0).toFixed(0)} ms`)
        return this.grassField
    }

    /**
     * Height of the DRAWN ground at world (x, z), without the planet's curve.
     * Bilinear on the ~20 cm grid; null off the island.
     */
    heightAt(x, z) {
        const g = this._heights
        if (!g) return null
        const { data, N } = g
        const fx = THREE.MathUtils.clamp(g.toTx(x), 0, N - 1.001), fz = THREE.MathUtils.clamp(g.toTz(z), 0, N - 1.001)
        const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, k = j * N + i
        const a = data[k], b = data[k + 1], c = data[k + N], d = data[k + N + 1]
        if (Math.min(a, b, c, d) < -999) return null
        return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v
    }

    /** Re-create the grass-floor material with the current slabs config. */
    _rebuildGrassMaterials() {
        for (const mesh of this.grassMeshes) {
            this._applyGrassFloorMaterial(mesh, mesh.name)
        }
    }

    /**
     * Re-rasterise the grass field (mask thresholds changed in the panel).
     * Grass.js samples the same texture object, so nothing else to do.
     */
    _rebuildGrassInstances() {
        if (this.grassField) this.getGrassField(undefined, true)
        this._bakeGrassPalette()
    }

    _refreshGrassMaskShaderAndSpawn() {
        this._rebuildGrassMaterials()
        this._rebuildGrassInstances()
    }

    /**
     * Sample triangles of grass meshes by UV against the baked grass mask
     * (PNG, CPU-readable) and return random spawn positions for the Grass
     * system. If no mask image is available, returns ALL triangles as grass.
     *
     * When masks exist: (1) drop triangles wholly on dirt vs shared floor uniforms;
     * (2) rejection sample each blade — only place where mask blend matches shader.
     */
    getGrassSpawnPositions(count = 3000) {
        const positions = []
        if (this.grassMeshes.length === 0) return positions

        const grassLow = this.uniforms.uGrassMaskLow?.value ?? 0.45
        const grassHigh = this.uniforms.uGrassMaskHigh?.value ?? 0.62
        const minBladeGrass = this.uniforms.uGrassSpawnMinBlade?.value ?? 0.16
        const triPeakScale = this.uniforms.uGrassSpawnTriPeakScale?.value ?? 0.88
        const attemptsMult = this.uniforms.uGrassSpawnAttemptsMult?.value ?? 56
        const triMinPeak = grassLow * triPeakScale

        const meshData = []
        let grandTotalArea = 0

        for (const mesh of this.grassMeshes) {
            const geometry = mesh.geometry
            const posAttr = geometry.attributes.position
            const uvAttr = geometry.attributes.uv
            if (!posAttr || !uvAttr) continue

            const cpuImage = this.maskCpuImages[mesh.name] || null
            const flipCpuV = (this.uniforms.uGrassSpawnFlipMaskV?.value ?? 0) > 0.5
            const sampleMask = cpuImage ? this._buildMaskSampler(cpuImage, flipCpuV) : null

            mesh.updateWorldMatrix(true, false)
            const worldMatrix = mesh.matrixWorld
            const indexArray = geometry.index ? geometry.index.array : null
            const faceCount = indexArray ? indexArray.length / 3 : posAttr.count / 3

            const grassTriangles = []
            let totalArea = 0

            for (let f = 0; f < faceCount; f++) {
                const iA = indexArray ? indexArray[f * 3]     : f * 3
                const iB = indexArray ? indexArray[f * 3 + 1] : f * 3 + 1
                const iC = indexArray ? indexArray[f * 3 + 2] : f * 3 + 2

                const ua = uvAttr.getX(iA)
                const va = uvAttr.getY(iA)
                const ub = uvAttr.getX(iB)
                const vb = uvAttr.getY(iB)
                const uc = uvAttr.getX(iC)
                const vc = uvAttr.getY(iC)

                if (sampleMask) {
                    const lA = sampleMask(ua, va)
                    const lB = sampleMask(ub, vb)
                    const lC = sampleMask(uc, vc)
                    const peak = Math.max(lA, lB, lC)
                    if (peak < triMinPeak) continue
                }

                _vA.set(posAttr.getX(iA), posAttr.getY(iA), posAttr.getZ(iA)).applyMatrix4(worldMatrix)
                _vB.set(posAttr.getX(iB), posAttr.getY(iB), posAttr.getZ(iB)).applyMatrix4(worldMatrix)
                _vC.set(posAttr.getX(iC), posAttr.getY(iC), posAttr.getZ(iC)).applyMatrix4(worldMatrix)

                const ab = new THREE.Vector3().subVectors(_vB, _vA)
                const ac = new THREE.Vector3().subVectors(_vC, _vA)
                const area = ab.cross(ac).length() * 0.5
                if (area > 0.0001) {
                    grassTriangles.push({
                        a: _vA.clone(),
                        b: _vB.clone(),
                        c: _vC.clone(),
                        ua, va, ub, vb, uc, vc,
                        area
                    })
                    totalArea += area
                }
            }

            if (grassTriangles.length > 0 && totalArea > 0) {
                // Precalculate cumulative areas for O(log M) binary search
                const cumulativeAreas = new Float32Array(grassTriangles.length)
                let runningArea = 0
                for (let i = 0; i < grassTriangles.length; i++) {
                    runningArea += grassTriangles[i].area
                    cumulativeAreas[i] = runningArea
                }
                meshData.push({
                    mesh,
                    grassTriangles,
                    cumulativeAreas,
                    totalArea,
                    sampleMask
                })
                grandTotalArea += totalArea
            }
        }

        if (grandTotalArea === 0) return positions

        const pickTriangle = (grassTriangles, cumulativeAreas, totalArea) => {
            const r = Math.random() * totalArea
            let lo = 0
            let hi = cumulativeAreas.length - 1
            while (lo < hi) {
                const mid = (lo + hi) >> 1
                if (r <= cumulativeAreas[mid]) hi = mid
                else lo = mid + 1
            }
            return grassTriangles[lo]
        }

        for (const { mesh, grassTriangles, cumulativeAreas, totalArea, sampleMask } of meshData) {
            const meshCount = Math.round(count * (totalArea / grandTotalArea))
            console.log(`🌿 ${mesh.name}: ${grassTriangles.length} tris, area ${totalArea.toFixed(2)} m², ${meshCount} blades`)

            const attemptsCap = Math.max(meshCount * attemptsMult, meshCount + attemptsMult)

            for (let i = 0; i < meshCount; i++) {
                let placed = false
                let tries = 0

                while (!placed && tries < attemptsCap) {
                    tries++
                    const tri = pickTriangle(grassTriangles, cumulativeAreas, totalArea)
                    let u = Math.random()
                    let vv = Math.random()
                    if (u + vv > 1) { u = 1 - u; vv = 1 - vv }
                    const ww = 1 - u - vv

                    const x = tri.a.x * u + tri.b.x * vv + tri.c.x * ww
                    const y = tri.a.y * u + tri.b.y * vv + tri.c.y * ww
                    const z = tri.a.z * u + tri.b.z * vv + tri.c.z * ww

                    // Never at/below the water surface (see GRASS_MIN_WORLD_Y).
                    if (y < GRASS_MIN_WORLD_Y) continue

                    if (!sampleMask) {
                        positions.push({ x, y, z })
                        placed = true
                        break
                    }

                    // Same barycentric weights as position: u·A + vv·B + ww·C
                    const sampU = tri.ua * u + tri.ub * vv + tri.uc * ww
                    const sampV = tri.va * u + tri.vb * vv + tri.vc * ww
                    const lum = sampleMask(sampU, sampV)
                    const g = grassMaskBlendCpu(lum, grassLow, grassHigh)

                    if (g >= minBladeGrass) {
                        positions.push({ x, y, z })
                        placed = true
                    }
                }
            }
        }

        console.log(`🌿 Total grass positions: ${positions.length} (density: ${(positions.length / grandTotalArea).toFixed(1)} blades/m²)`)
        return positions
    }

    // ─── CPU dirt query (footprints) ─────────────────────────────────────

    /**
     * True when world (x,z) lands on dirt: on a pure-dirt floor mesh, or on a
     * grass-floor mesh where the baked mask says "dirt" (low grass blend —
     * the exact same response the shader and the grass spawner use).
     */
    isDirtAt(x, z) {
        if (this._surfCache === undefined) this._surfCache = this._buildSurfaceCache()
        const C = this._surfCache
        if (!C) return false

        for (const m of C.dirt) {
            if (x < m.minX || x > m.maxX || z < m.minZ || z > m.maxZ) continue
            if (this._findTriangle2D(m.tris, x, z)) return true
        }

        for (const m of C.grass) {
            if (x < m.minX || x > m.maxX || z < m.minZ || z > m.maxZ) continue
            const hit = this._findTriangle2D(m.tris, x, z)
            if (!hit) continue
            if (!m.sampler) return false
            const { tri, w0, w1, w2 } = hit
            const u = tri.ua * w0 + tri.ub * w1 + tri.uc * w2
            const v = tri.va * w0 + tri.vb * w1 + tri.vc * w2
            const low = this.uniforms.uGrassMaskLow?.value ?? 0.45
            const high = this.uniforms.uGrassMaskHigh?.value ?? 0.62
            return grassMaskBlendCpu(m.sampler(u, v), low, high) < 0.3
        }
        return false
    }

    /** One-time CPU cache: XZ triangles (+uvs for grass meshes) per floor mesh. */
    _buildSurfaceCache() {
        const collect = (mesh, withUv) => {
            const geometry = mesh.geometry
            const posAttr = geometry.attributes.position
            const uvAttr = geometry.attributes.uv
            if (!posAttr || (withUv && !uvAttr)) return null

            mesh.updateWorldMatrix(true, false)
            const wm = mesh.matrixWorld
            const indexArray = geometry.index ? geometry.index.array : null
            const faceCount = indexArray ? indexArray.length / 3 : posAttr.count / 3

            const tris = []
            let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
            for (let f = 0; f < faceCount; f++) {
                const iA = indexArray ? indexArray[f * 3] : f * 3
                const iB = indexArray ? indexArray[f * 3 + 1] : f * 3 + 1
                const iC = indexArray ? indexArray[f * 3 + 2] : f * 3 + 2
                _vA.set(posAttr.getX(iA), posAttr.getY(iA), posAttr.getZ(iA)).applyMatrix4(wm)
                _vB.set(posAttr.getX(iB), posAttr.getY(iB), posAttr.getZ(iB)).applyMatrix4(wm)
                _vC.set(posAttr.getX(iC), posAttr.getY(iC), posAttr.getZ(iC)).applyMatrix4(wm)

                const denom = (_vB.z - _vC.z) * (_vA.x - _vC.x) + (_vC.x - _vB.x) * (_vA.z - _vC.z)
                if (Math.abs(denom) < 1e-8) continue

                const tri = {
                    ax: _vA.x, az: _vA.z, bx: _vB.x, bz: _vB.z, cx: _vC.x, cz: _vC.z,
                    invDenom: 1 / denom
                }
                if (withUv) {
                    tri.ua = uvAttr.getX(iA); tri.va = uvAttr.getY(iA)
                    tri.ub = uvAttr.getX(iB); tri.vb = uvAttr.getY(iB)
                    tri.uc = uvAttr.getX(iC); tri.vc = uvAttr.getY(iC)
                }
                tris.push(tri)
                minX = Math.min(minX, _vA.x, _vB.x, _vC.x)
                maxX = Math.max(maxX, _vA.x, _vB.x, _vC.x)
                minZ = Math.min(minZ, _vA.z, _vB.z, _vC.z)
                maxZ = Math.max(maxZ, _vA.z, _vB.z, _vC.z)
            }
            return tris.length ? { tris, minX, maxX, minZ, maxZ } : null
        }

        const dirt = []
        for (const mesh of this.dirtMeshes) {
            const d = collect(mesh, false)
            if (d) dirt.push(d)
        }
        const grass = []
        const flipCpuV = (this.uniforms.uGrassSpawnFlipMaskV?.value ?? 0) > 0.5
        for (const mesh of this.grassMeshes) {
            const g = collect(mesh, true)
            if (!g) continue
            const cpuImage = this.maskCpuImages[mesh.name] || null
            g.sampler = cpuImage ? this._buildMaskSampler(cpuImage, flipCpuV) : null
            grass.push(g)
        }
        if (!dirt.length && !grass.length) return null
        return { dirt, grass }
    }

    /** Barycentric point-in-triangle over XZ; returns weights for uv interpolation. */
    _findTriangle2D(tris, x, z) {
        for (const t of tris) {
            const w0 = ((t.bz - t.cz) * (x - t.cx) + (t.cx - t.bx) * (z - t.cz)) * t.invDenom
            if (w0 < -1e-4 || w0 > 1.0001) continue
            const w1 = ((t.cz - t.az) * (x - t.cx) + (t.ax - t.cx) * (z - t.cz)) * t.invDenom
            if (w1 < -1e-4) continue
            const w2 = 1 - w0 - w1
            if (w2 < -1e-4) continue
            return { tri: t, w0, w1, w2 }
        }
        return null
    }

    /**
     * @param {boolean} flipV Use `v` instead of `(1-v)` for row index if PNG differs from GPU UV.
     */
    _buildMaskSampler(imageOrTexture, flipV = false) {
        try {
            const image = imageOrTexture?.image || imageOrTexture
            if (!image || (!image.width && !image.naturalWidth)) return null

            const isDrawable = (image instanceof HTMLImageElement)
                || (typeof HTMLCanvasElement !== 'undefined' && image instanceof HTMLCanvasElement)
                || (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap)
            if (!isDrawable) return null

            const w = image.naturalWidth || image.width
            const h = image.naturalHeight || image.height
            const canvas = document.createElement('canvas')
            canvas.width = Math.min(w, 512)
            canvas.height = Math.min(h, 512)
            const ctx = canvas.getContext('2d', { willReadFrequently: true })
            ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
            const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data

            return (u, v) => {
                const x = Math.max(0, Math.min(canvas.width - 1, Math.floor(u * canvas.width)))
                const yNorm = flipV ? v : (1 - v)
                const y = Math.max(0, Math.min(canvas.height - 1, Math.floor(yNorm * canvas.height)))
                const i = (y * canvas.width + x) * 4
                return (data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114) / 255
            }
        } catch (e) {
            console.warn('Floor: mask sampler unavailable —', e.message)
            return null
        }
    }

    _setupGUI() {
        const folder = this.debug.ui.addFolder('Floor')
        folder.close()

        const u = this.uniforms

        const ground = this.debug.ui.addFolder('Suelo · tierra y arena')
        ground.close()
        // Raw channels throughout: these are shader-space colours, so they must
        // not go through the sRGB conversion lil-gui assumes.
        const groundColor = (key, label) => {
            ground.addColor({ [label]: '#' + u[key].value.getHexString(THREE.LinearSRGBColorSpace) }, label)
                .name(label)
                .onChange((v) => u[key].value.setStyle(v, THREE.LinearSRGBColorSpace))
        }
        groundColor('uEarthLight', 'Tierra clara')
        groundColor('uEarthMid', 'Tierra base')
        groundColor('uEarthDark', 'Tierra oscura')
        groundColor('uSandLight', 'Arena clara')
        groundColor('uSandMid', 'Arena base')
        groundColor('uSandDark', 'Arena oscura')
        ground.add(u.uGroundStop1, 'value', 0, 1, 0.01).name('Umbral oscuro→base')
        ground.add(u.uGroundStop2, 'value', 0, 1, 0.01).name('Umbral base→claro')
        ground.add(u.uGroundEdge, 'value', 0, 0.2, 0.002).name('Suavidad del borde')
        ground.add(u.uGroundDabs, 'value', 0, 0.4, 0.01).name('Pinceladas')
        ground.add(u.uGroundGrain, 'value', 0, 0.4, 0.01).name('Grano')
        const redraw = () => this._bakeGrassPalette()
        ground.add(u.uGroundScale, 'value', 0.05, 1, 0.01).name('Tierra: tamaño manchas').onFinishChange(redraw)
        ground.add(u.uRippleSpacing, 'value', 0.5, 4, 0.05).name('Arena: entre ondas (m)').onFinishChange(redraw)
        ground.add(u.uRippleWidth, 'value', 0.04, 0.25, 0.005).name('Arena: grosor onda').onFinishChange(redraw)
        ground.add(u.uRippleWarp, 'value', 0, 6, 0.1).name('Arena: deformación').onFinishChange(redraw)
        ground.add(u.uBeachStartZ, 'value', 10, 50, 0.5).name('Arena: empieza en Z').onFinishChange(redraw)
        ground.add(u.uBeachEndZ, 'value', 10, 60, 0.5).name('Arena: acaba en Z').onFinishChange(redraw)
        ground.add(u.uWetTop, 'value', -0.5, 0.6, 0.01).name('Arena mojada: altura')
        ground.add(u.uPebbleAmount, 'value', 0, 1, 0.01).name('Piedrecitas')
        ground.add(u.uGrassEdgeRag, 'value', 0, 0.4, 0.01).name('Borde de hierba: irregular')
        ground.add(u.uGrassEdgeShade, 'value', 0, 1, 0.01).name('Borde de hierba: sombra')

        // Lawn palette. Baked, so every change re-renders the bake (a couple
        // of ms) -- floor, borders and tufts all read it.
        // Top level, next to the tufts' own "Césped · matas": where anyone tuning
        // the lawn looks first, not buried in the floor's folder.
        const lawn = this.debug.ui.addFolder('Césped · paleta (Petit Planet)')
        lawn.close()
        const rebake = () => this._bakeGrassPalette()
        const lawnColor = (key, label) => {
            lawn.addColor({ [label]: '#' + u[key].value.getHexString() }, label)
                .name(label)
                .onChange((v) => {
                    const c = new THREE.Color(v)
                    u[key].value.setRGB(c.r, c.g, c.b)
                })
                .onFinishChange(rebake)
        }
        lawnColor('uGrassColor0', 'Verde oscuro')
        lawnColor('uGrassColor1', 'Verde medio')
        lawnColor('uGrassColor2', 'Verde claro')
        lawn.add(u.uGrassRampStop1, 'value', -0.8, 0.8, 0.01).name('Umbral oscuro→medio').onFinishChange(rebake)
        lawn.add(u.uGrassRampStop2, 'value', -0.8, 0.8, 0.01).name('Umbral medio→claro').onFinishChange(rebake)
        lawn.add(u.uGrassEdge, 'value', 0.001, 0.3, 0.001).name('Suavidad del borde').onFinishChange(rebake)
        lawn.add(u.uScale, 'value', 0.02, 0.4, 0.005).name('Escala de manchas').onFinishChange(rebake)
        lawn.add(u.uGrassWarp, 'value', 0, 3, 0.05).name('Deformación').onFinishChange(rebake)
        lawn.add(u.uGrassDetail, 'value', 0, 1, 0.01).name('Detalle (2ª octava)').onFinishChange(rebake)
        lawn.add(u.uGrassToneGradient, 'value', 0, 0.3, 0.005).name('Degradado dentro del tono').onFinishChange(rebake)
        lawn.add(u.uGrassEdgeFadeLow, 'value', 0.3, 1, 0.01).name('Borde: un solo verde hasta').onFinishChange(rebake)
        lawn.add(u.uGrassEdgeFadeHigh, 'value', 0.3, 1, 0.01).name('Borde: manchas desde').onFinishChange(rebake)
        lawn.add(u.uGrassGroundShade, 'value', 0.5, 1.1, 0.01).name('Suelo bajo la hierba')
        lawn.add(u.uGrassAo, 'value', 0, 1, 0.05).name('Oclusión (suelo y matas)')

        // The lawn's lighting extras (DefaultLighting lawnLighting): shared by
        // floor, borders and tufts, live -- no re-bake.
        const shine = this.debug.ui.addFolder('Césped · brillo y tintes')
        shine.close()
        const L = lawnLighting
        const lawnRgb = (u, label) => {
            const o = { v: [u.value.r, u.value.g, u.value.b] }
            shine.add(o.v, 0, 0.5, 1.5, 0.01).name(label + ' R').onChange((x) => { u.value.r = x })
            shine.add(o.v, 1, 0.5, 1.5, 0.01).name(label + ' G').onChange((x) => { u.value.g = x })
            shine.add(o.v, 2, 0.5, 1.5, 0.01).name(label + ' B').onChange((x) => { u.value.b = x })
        }
        shine.add(L.sheen, 'value', 0, 4, 0.05).name('Brillo hacia el sol')
        shine.add(L.sheenPower, 'value', 1, 32, 0.5).name('Brillo: concentración')
        shine.addColor({ c: '#' + L.sheenColor.value.getHexString() }, 'c').name('Brillo: color')
            .onChange((v) => L.sheenColor.value.set(v))
        shine.add(L.rim, 'value', 0, 3, 0.05).name('Luz rasante (lejos)')
        shine.add(L.rimPower, 'value', 0.5, 8, 0.1).name('Luz rasante: caída')
        lawnRgb(L.shadeTint, 'Tinte sombra')
        lawnRgb(L.sunTint, 'Tinte sol')

        const grassFolder = folder.addFolder('Grass mask (GPU / floor shader)')
        grassFolder
            .add(u.uGrassMaskLow, 'value', 0, 1, 0.01)
            .name('Mask Low')
            .onFinishChange(() => this._refreshGrassMaskShaderAndSpawn())
        grassFolder
            .add(u.uGrassMaskHigh, 'value', 0, 1, 0.01)
            .name('Mask High')
            .onFinishChange(() => this._refreshGrassMaskShaderAndSpawn())

        const spawnCpu = folder.addFolder('Grass spawn (CPU · anti-dirt)')
        spawnCpu.close()
        spawnCpu.add(u.uGrassSpawnMinBlade, 'value', 0.02, 0.55, 0.01).name('Min blade grass blend')
            .onFinishChange(() => this._rebuildGrassInstances())
        spawnCpu.add(u.uGrassSpawnTriPeakScale, 'value', 0.5, 1.02, 0.01).name('Triangle peak × maskLow')
            .onFinishChange(() => this._rebuildGrassInstances())
        spawnCpu.add(u.uGrassSpawnAttemptsMult, 'value', 12, 160, 1).name('Reject tries multiplier')
            .onFinishChange(() => this._rebuildGrassInstances())
        spawnCpu.add(u.uGrassSpawnFlipMaskV, 'value', 0, 1, 1).name('Flip CPU mask V (0=no, 1=sí)')
            .onFinishChange(() => this._rebuildGrassInstances())

        spawnCpu.add(
            {
                rebakeGrass: () => this._rebuildGrassInstances()
            },
            'rebakeGrass'
        ).name('Re-bake grass field NOW')

        const slabsFolder = folder.addFolder('Slabs overlay')
        slabsFolder
            .add(this.slabsConfig, 'attribute', ['color', 'color_1'])
            .name('Vertex attribute')
            .onChange(() => this._rebuildGrassMaterials())
        slabsFolder
            .add(this.slabsConfig, 'channel', SLABS_CHANNELS)
            .name('Channel')
            .onChange(() => this._rebuildGrassMaterials())
        slabsFolder
            .add(this.slabsConfig, 'debug')
            .name('Debug mask (B/W)')
            .onChange(() => this._rebuildGrassMaterials())
        slabsFolder.add(u.uSlabsMaskLow, 'value', 0, 1, 0.01).name('Threshold Low')
        slabsFolder.add(u.uSlabsMaskHigh, 'value', 0, 1, 0.01).name('Threshold High')
        slabsFolder.add(u.uSlabsScale, 'value', 1, 80, 0.5).name('Tile Scale')
        slabsFolder.add(u.uSlabsStrength, 'value', 0, 1, 0.01).name('Strength')
    }
}

export function createDefaultFloorUniforms() {
    return {
        // Lawn palette (Petit Planet): three flat greens in soft blotches --
        // see grassPalette in FloorShader.js. Baked once; the floor, the
        // borders and the tufts of Grass.js all sample that one bake.
        uScale: uniform(0.3),
        uGrassColor0: uniform(new THREE.Color(0x3f8f3a)),   // deep
        uGrassColor1: uniform(new THREE.Color(0x58ab44)),   // mid
        uGrassColor2: uniform(new THREE.Color(0x76c452)),   // light
        uGrassRampStop1: uniform(-0.15),
        uGrassRampStop2: uniform(0.25),
        uGrassEdge: uniform(0.03),
        uGrassWarp: uniform(0.7),
        // Weight of the second noise octave: lobes on the blobs.
        uGrassDetail: uniform(0.3),
        // Faint ramp inside each tone, following the same noise.
        uGrassToneGradient: uniform(0.06),
        // Toward the lawn's edge (the field's blurred mask: 0.5 on the edge,
        // 1 well inside) the patches fade into the middle green, so no tone
        // change is cut off by the dirt right at the border.
        uGrassEdgeFadeLow: uniform(0.62),
        uGrassEdgeFadeHigh: uniform(0.92),
        // The ground between the tufts and the base of every tuft: 1 = the
        // tone itself, so ground and grass are one colour and only the tufted
        // borders between tones (and the shadows) show the tufts.
        uGrassGroundShade: uniform(1.0),
        // Share of the ambient occlusion the lawn (ground and tufts) receives.
        uGrassAo: uniform(0.35),

        // Bare ground: three close tones each, linear values. See dirtPalette
        // in FloorShader.js.
        uEarthDark: uniform(new THREE.Color(0.70, 0.405, 0.085)),
        uEarthMid: uniform(new THREE.Color(0.755, 0.45, 0.10)),
        uEarthLight: uniform(new THREE.Color(0.81, 0.505, 0.133)),
        uSandDark: uniform(new THREE.Color(0.834, 0.473, 0.182)),
        uSandMid: uniform(new THREE.Color(0.90, 0.53, 0.215)),
        uSandLight: uniform(new THREE.Color(0.942, 0.593, 0.272)),
        // Where earth turns into sand (world Z, across the lake's edge).
        uBeachStartZ: uniform(36.0),
        uBeachEndZ: uniform(41.0),
        uBeachStrength: uniform(1.0),
        // The drawing (baked: see groundField).
        uGroundScale: uniform(0.34),
        uGroundStop1: uniform(0.4),
        uGroundStop2: uniform(0.62),
        uGroundEdge: uniform(0.1),
        uGroundDabs: uniform(0.09),
        uGroundGrain: uniform(0.09),
        uRippleSpacing: uniform(1.3),       // m between ridges
        uRippleWidth: uniform(0.095),        // of a ridge's stroke, as a share of that
        uRippleWarp: uniform(1.6),
        uWetTop: uniform(0.05),             // height where the damp band starts
        uWetTint: uniform(new THREE.Color(0.78, 0.64, 0.58)),
        uPebbleScale: uniform(1.1),
        uPebbleAmount: uniform(0.32),
        // Sand / earth: the pale one of the beach read as white on the ochre.
        uPebble: uniform(new THREE.Color(0.95, 0.80, 0.56)),
        uPebbleEarth: uniform(new THREE.Color(0.90, 0.665, 0.31)),
        uPebbleShade: uniform(new THREE.Color(0.80, 0.70, 0.62)),

        // Grass mask (UV-baked). Narrow: the ragged border of grassMaskAt.
        uGrassMaskLow: uniform(0.475),
        uGrassMaskHigh: uniform(0.52),
        uGrassEdgeRag: uniform(0.05),
        uGrassEdgeShade: uniform(0.25),

        // CPU grass spawn (PNG masks vs shader) — see Floor → lil-gui «Grass spawn»
        uGrassSpawnMinBlade: uniform(0.16),
        uGrassSpawnTriPeakScale: uniform(0.88),
        uGrassSpawnAttemptsMult: uniform(56),
        /** Toggle if grass lines up on GPU but spawn still hits dirt (PNG V vs glTF UV). */
        uGrassSpawnFlipMaskV: uniform(1),

        // Slabs overlay — values tuned in the live GUI.
        uSlabsMaskLow: uniform(0.0),
        uSlabsMaskHigh: uniform(0.29),
        uSlabsScale: uniform(1.0),
        uSlabsStrength: uniform(0.24)
    }
}
