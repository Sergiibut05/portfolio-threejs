import * as THREE from 'three'
import {
    Fn, float, vec2,
    uniform, uv, texture,
    mix, normalWorld, sin, cos,
    positionLocal, rotateUV, smoothstep,
    screenUV, screenSize, positionWorld, cameraPosition,
    attribute, vec3, normalLocal, max, vertexStage
} from 'three/tsl'
import Experience from '../Experience.js'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { propSunDirection } from './scene/StylizedPropMaterial.js'
import { dayNightLitTint } from './DayNight.js'
import { REAL_SHADOWS_SUPPORTED } from '../Utils/DeviceCaps.js'
import { excludeFromAO } from './aoMask.js'
import { SHADOW_ONLY_LAYER } from '../Renderer.js'
import { applyDefaultLighting } from './scene/DefaultLighting.js'

/**
 * Shadow stand-in for one foliage cluster: a low-poly ball.
 *
 * The clusters themselves are 80 crossed cards (160 triangles), and in the
 * shadow pass they are not even cards with leaf shapes: three's shadow
 * material inherits `map.a`, `colorNode.a`, castShadowNode and maskShadowNode
 * -- not opacityNode, which is where this material keeps its cutout -- and
 * colorNode is a vec3 whose `.a` reads as 1. So every card landed in the
 * shadow map as a solid square, 80 of them per cluster, ~330k triangles a
 * frame for what reads on the ground as a soft round blob.
 *
 * A ball draws that same blob from 80 triangles, under the same 35 cm blur,
 * and it does not care which way the camera faces -- the cards turn to face
 * the camera every frame, so their shadow shifted whenever the camera did.
 * The radius sits a touch past the unit sphere the cards are scattered in,
 * because their 0.8 m faces reach beyond it.
 */
let _proxyGeometry = null
let _proxyMaterial = null
function shadowProxyAssets() {
    if (!_proxyGeometry) {
        _proxyGeometry = new THREE.IcosahedronGeometry(1.05, 1)
        // Never drawn by a visible camera; the shadow pass swaps in its own
        // material. This one only has to exist.
        _proxyMaterial = new THREE.MeshBasicNodeMaterial({ colorWrite: false })
    }
    return { geometry: _proxyGeometry, material: _proxyMaterial }
}

function createRng(seed) {
    let s = seed | 0
    return () => {
        s |= 0
        s = s + 0x6D2B79F5 | 0
        let t = Math.imul(s ^ s >>> 15, 1 | s)
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
        return ((t ^ t >>> 14) >>> 0) / 4294967296
    }
}

export default class Foliage {
    constructor(references, colorANode, colorBNode, seeThrough = false) {
        this.experience = new Experience()
        this.scene = this.experience.scene
        this.resources = this.experience.resources
        this.time = this.experience.time

        this.references = references
        this.colorANode = colorANode
        this.colorBNode = colorBNode
        this.seeThrough = seeThrough
        this.seeThroughMultiplier = 0.5
        this.lockSeeThroughToScreenCenter = true
        this.seeThroughCenterOffsetY = -0.04
        this.rng = createRng(42)

        // Pre-allocated helpers — avoid GC pressure in update()
        this._tmpVec3 = new THREE.Vector3()
        this._instances = [] // { position: Vector3, size: number }

        this.setGeometry()
        this.setMaterial()
        this.setFromReferences()
        this.setInstancedMesh()
    }

    setGeometry() {
        const count = this.experience.quality?.foliagePlanes ?? 80
        const planes = []

        for (let i = 0; i < count; i++) {
            const plane = new THREE.PlaneGeometry(0.8, 0.8)

            const spherical = new THREE.Spherical(
                1 - Math.pow(this.rng(), 3),
                Math.PI * 2 * this.rng(),
                Math.PI * this.rng()
            )
            const position = new THREE.Vector3().setFromSpherical(spherical)

            // Match original foliage orientation logic
            plane.rotateZ(this.rng() * 9999)
            plane.rotateY(0)
            plane.translate(position.x, position.y, position.z)

            const normal = position.clone().normalize()
            const normalArray = new Float32Array(12)
            for (let j = 0; j < 4; j++) {
                const j3 = j * 3
                const vertPos = new THREE.Vector3(
                    plane.attributes.position.array[j3],
                    plane.attributes.position.array[j3 + 1],
                    plane.attributes.position.array[j3 + 2]
                )
                const mixedNormal = vertPos.lerp(normal, 0.85)
                normalArray[j3] = mixedNormal.x
                normalArray[j3 + 1] = mixedNormal.y
                normalArray[j3 + 2] = mixedNormal.z
            }

            plane.setAttribute('normal', new THREE.BufferAttribute(normalArray, 3))
            planes.push(plane)
        }

        this.geometry = mergeGeometries(planes)
    }

    setMaterial() {
        this.material = {}

        // Alpha
        this.material.threshold = uniform(0.3)

        // See-through
        this.material.seeThroughPosition = uniform(vec2(0, 0))
        this.material.seeThroughEdgeMin = uniform(0.11)
        this.material.seeThroughEdgeMax = uniform(0.57)
        this.material.characterCameraDistance = uniform(8)

        // Wind
        this.material.uTime = uniform(0)
        this.material.windSpeed = uniform(1.1)
        this.material.windStrength = uniform(0.27)

        // Shadow
        this.material.shadowOffset = uniform(1)
        // 0.5 = neutral, > 0.5 = more Color A presence, < 0.5 = more Color B
        this.material.colorAPresence = uniform(0.5)
        // Per-TREE tonal variation (± fraction of brightness). A tree is made
        // of several foliage-cluster instances, so the seed comes from an
        // instanced attribute (aTreeSeed) that all clusters of the same tree
        // share — the WHOLE tree shifts lighter/darker together.
        this.material.toneVariation = uniform(0.16)

        const foliageTexture = this.resources.items.foliageTexture

        // Same world-space sun vector as stylized props (updated in Environment.update)
        const lightDir = propSunDirection

        // Wind: time-based UV rotation
        const windOffset = Fn(() => {
            const t = this.material.uTime.mul(this.material.windSpeed)
            const w1 = sin(t.mul(1.1).add(positionLocal.x.mul(0.5)).add(positionLocal.z.mul(0.3)))
            const w2 = cos(t.mul(0.7).add(positionLocal.x.mul(0.3)).add(positionLocal.z.mul(0.5)))
            return vec2(w1, w2).length().mul(this.material.windStrength)
        })

        // Foliage alpha: sample texture with wind-rotated UVs
        const foliageAlpha = Fn(() => {
            // Per VERTEX, then interpolated: the sway angle comes from
            // sin/cos of the card's position, which barely changes across a
            // 0.8 m card, and the cards are the most overdrawn surface in the
            // scene -- four evaluations a card instead of hundreds.
            const rotatedUv = rotateUV(
                uv(),
                vertexStage(windOffset()).mul(2.2),
                vec2(0.5)
            )
            return texture(foliageTexture, rotatedUv).b
        })

        // Alpha node with see-through around character
        const alphaNode = Fn(() => {
            let alpha = float(1)

            if (this.seeThrough) {
                const toChar = screenUV.sub(this.material.seeThroughPosition)
                toChar.mulAssign(vec2(screenSize.x.div(screenSize.y), 1))
                const distToChar = toChar.length()
                const distanceFade = smoothstep(
                    this.material.seeThroughEdgeMin,
                    this.material.seeThroughEdgeMax,
                    distToChar
                )

                const foliageSDF = foliageAlpha()
                const seeThroughAlpha = foliageSDF.mul(
                    distanceFade.mul(this.material.threshold.oneMinus()).add(this.material.threshold)
                )

                // Enable see-through only when foliage is between camera and character.
                const fragmentCameraDistance = positionWorld.sub(cameraPosition).length()
                const isOccluder = smoothstep(
                    0.0,
                    0.5,
                    this.material.characterCameraDistance.sub(fragmentCameraDistance)
                )
                alpha.assign(mix(foliageSDF, seeThroughAlpha, isOccluder))
            } else {
                alpha.assign(foliageAlpha())
            }

            alpha.subAssign(this.material.threshold)
            return alpha
        })()

        // Color: mix A/B based on how much the normal faces the sun, then
        // shift the whole tree's tone by its per-instance random (see above).
        const colorNode = Fn(() => {
            const mixStrength = normalWorld.dot(lightDir).smoothstep(0, 1)
            const bias = float(0.5).sub(this.material.colorAPresence)
            const shiftedMix = mixStrength.add(bias).clamp(0.0, 1.0)
            const base = mix(this.colorANode, this.colorBNode, shiftedMix)
            const treeTone = mix(
                float(1.0).sub(this.material.toneVariation),
                float(1.0).add(this.material.toneVariation),
                attribute('aTreeSeed', 'float')
            )
            return base.mul(treeTone).mul(dayNightLitTint)
        })()

        this.material.instance = new THREE.MeshLambertNodeMaterial({
            side: THREE.DoubleSide
        })
        this.material.instance.colorNode = colorNode
        applyDefaultLighting(this.material.instance)

        // Billboarding, on the GPU.
        //
        // Every cluster turns about its own vertical axis to face the camera.
        // That used to be done on the CPU: an atan2 and a matrix compose for
        // each of ~2,000 instances, and the whole instanceMatrix buffer
        // re-uploaded, every frame. Here the instance matrices are static
        // (position and size only) and each vertex is turned about its
        // instance's centre instead -- same rotation, no per-frame JS, no
        // upload, and it holds for any camera, including the ones the
        // minigames swing around.
        //
        // Since three r187 the instance matrix is applied BEFORE positionNode,
        // so positionLocal arrives already placed in the world (this mesh sits
        // at the origin). The turn is therefore about the instance's own
        // centre: rotating about the local origin -- which is what r183 wanted
        // -- swung every crown around the world origin as the camera moved.
        // The normal turns with it: the colour above reads normalWorld to
        // split the crown into its lit and shaded tones.
        const center = attribute('aFoliageCenter', 'vec3')
        this.material.instance.positionNode = Fn(() => {
            // sin and cos of atan2(dx, dz), straight from the normalised
            // offset -- the trig would only be undone again.
            const d = cameraPosition.xz.sub(center.xz)
            const dir = d.div(max(d.length(), float(1e-4)))
            const s = dir.x
            const c = dir.y
            const p = positionLocal.sub(center)
            const n = normalLocal
            normalLocal.assign(vec3(
                n.x.mul(c).add(n.z.mul(s)), n.y, n.z.mul(c).sub(n.x.mul(s))))
            return vec3(
                p.x.mul(c).add(p.z.mul(s)), p.y, p.z.mul(c).sub(p.x.mul(s))).add(center)
        })()
        this.material.instance.opacityNode = smoothstep(0.0, 0.03, alphaNode)
        this.material.instance.alphaTestNode = uniform(0.5)
        this.material.instance.transparent = false
        this.material.instance.depthWrite = true
        this.material.instance.alphaTest = 0.5

        // Leaf cards and screen-space ambient occlusion do not mix; this opts
        // the foliage out of RECEIVING it while it keeps casting. Set once and
        // never changed — see aoMask.js for why that matters.
        excludeFromAO(this.material.instance)

        if (REAL_SHADOWS_SUPPORTED) {
            this.material.instance.receivedShadowPositionNode = positionLocal.add(lightDir.mul(this.material.shadowOffset))
        }
    }

    setFromReferences() {
        this._instances = []
        this.transformMatrices = []
        for (const _child of this.references) {
            const size = _child.scale.x
            const pos = _child.position.clone()
            this._instances.push({ position: pos, size })

            // Position and size only: the turn toward the camera happens in
            // the vertex shader -- see positionNode in setMaterial.
            const object = new THREE.Object3D()
            object.position.copy(pos)
            object.scale.setScalar(size)
            object.updateMatrix()
            this.transformMatrices.push(object.matrix.clone())
        }
    }

    setInstancedMesh() {
        if (this.mesh) {
            this.scene.remove(this.mesh)
            this.mesh = null
        }
        if (this.shadowProxy) {
            this.scene.remove(this.shadowProxy)
            this.shadowProxy.dispose()
            this.shadowProxy = null
        }

        const count = this.transformMatrices.length
        if (count === 0) return

        // Per-instance tree seed for the tonal variation. Clusters tagged by
        // Trees.setLeaves share their tree's seed; untagged users (bushes…)
        // get their own random per instance.
        const seeds = new Float32Array(count)
        for (let i = 0; i < count; i++) {
            seeds[i] = this.references[i]?.userData?.treeSeed ?? this.rng()
        }
        this.geometry.setAttribute('aTreeSeed', new THREE.InstancedBufferAttribute(seeds, 1))

        const centers = new Float32Array(count * 3)
        for (let i = 0; i < count; i++) {
            const p = this._instances[i].position
            centers[i * 3] = p.x; centers[i * 3 + 1] = p.y; centers[i * 3 + 2] = p.z
        }
        this.geometry.setAttribute('aFoliageCenter', new THREE.InstancedBufferAttribute(centers, 3))

        this.mesh = new THREE.InstancedMesh(this.geometry, this.material.instance, count)
        this.mesh.receiveShadow = true
        // The cards receive; a ball per cluster casts. See shadowProxyAssets.
        this.mesh.castShadow = !REAL_SHADOWS_SUPPORTED
        this.mesh.frustumCulled = false

        for (let i = 0; i < count; i++) {
            this.mesh.setMatrixAt(i, this.transformMatrices[i])
        }
        this.mesh.instanceMatrix.needsUpdate = true
        this.mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage)

        this.scene.add(this.mesh)

        if (REAL_SHADOWS_SUPPORTED) {
            const { geometry, material } = shadowProxyAssets()
            const proxy = new THREE.InstancedMesh(geometry, material, count)
            const m = new THREE.Matrix4()
            const q = new THREE.Quaternion()
            const sc = new THREE.Vector3()
            for (let i = 0; i < count; i++) {
                const inst = this._instances[i]
                m.compose(inst.position, q, sc.setScalar(inst.size))
                proxy.setMatrixAt(i, m)
            }
            proxy.instanceMatrix.needsUpdate = true
            // Static: a ball looks the same from every side, so unlike the
            // cards these never need to turn.
            proxy.instanceMatrix.setUsage(THREE.StaticDrawUsage)
            proxy.computeBoundingSphere()
            proxy.castShadow = true
            proxy.receiveShadow = false
            proxy.layers.set(SHADOW_ONLY_LAYER)
            proxy.name = 'FoliageShadowProxy'
            this.scene.add(proxy)
            this.shadowProxy = proxy
        }
    }

    update() {
        // Wind time
        this.material.uTime.value = this.time.elapsed * 0.001

        // (The billboard turn lives in the vertex shader now -- positionNode.)

        // See-through: use stable center to avoid projection jitter
        if (this.seeThrough) {
            const character = this.experience.world.character
            const camera = this.experience.camera.instance

            if (this.lockSeeThroughToScreenCenter || !character) {
                this.material.seeThroughPosition.value.set(0.5, 0.5 + this.seeThroughCenterOffsetY)
            } else {
                // Reuse pre-allocated vector — avoids new THREE.Vector3() every frame
                this._tmpVec3.copy(character.position).project(camera)
                this.material.seeThroughPosition.value.set(
                    THREE.MathUtils.clamp((this._tmpVec3.x + 1) * 0.5, 0, 1),
                    THREE.MathUtils.clamp((1 - this._tmpVec3.y) * 0.5 + this.seeThroughCenterOffsetY, 0, 1)
                )
            }

            // Scale edges by camera distance
            const camDist = character
                ? camera.position.distanceTo(character.position)
                : 8
            this.material.characterCameraDistance.value = camDist
            this.material.seeThroughEdgeMin.value = 3 / camDist * this.seeThroughMultiplier
            this.material.seeThroughEdgeMax.value = 15 / camDist * this.seeThroughMultiplier
        }
    }

    dispose() {
        if (this.shadowProxy) {
            this.scene.remove(this.shadowProxy)
            this.shadowProxy.dispose()
            this.shadowProxy = null
        }
        if (this.mesh) {
            this.scene.remove(this.mesh)
            this.mesh.geometry?.dispose?.()
            this.mesh.material?.dispose?.()
            this.mesh = null
        }
    }
}
