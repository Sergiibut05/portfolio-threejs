/**
 * GrassBorders — perimeter cliffs/borders around the patio. Uses the same
 * grass palette as the Floor's grass region so the seam between borders and
 * grass-floor stays invisible.
 */
import * as THREE from 'three'
import { float, vec4, mrt, cameraViewMatrix, normalWorldGeometry } from 'three/tsl'
import Experience from '../../Experience.js'
import { createFloorColorNode } from '../TSL/FloorShader.js'
import { mergeStaticMeshes } from './SceneUtils.js'
import { applyDefaultLighting } from './DefaultLighting.js'
import { dayNightLitTint } from '../DayNight.js'
import { AO_MASK } from '../aoMask.js'
import BorderTufts, { softNormal, undersideShade } from './BorderTufts.js'

export default class GrassBorders {
    constructor(gltf, sharedUniforms, bakedGrass = null) {
        this.experience = new Experience()
        this.scene = this.experience.scene

        if (!gltf || !gltf.scene) {
            console.warn('GrassBorders: missing gltf.scene')
            return
        }

        this.root = gltf.scene
        this.root.name = 'GrassBorders'

        const material = new THREE.MeshLambertNodeMaterial({
            side: THREE.DoubleSide,
            depthWrite: true
        })
        material.colorNode = createFloorColorNode(sharedUniforms, { mode: 'grass', bakedGrass })
            .mul(vec4(dayNightLitTint.mul(undersideShade(normalWorldGeometry)), 1.0))   // as the floor and the tufts
        // Same normal and same share of occlusion as the tufts that cover the
        // strip up close, so it changes shape with distance, never colour.
        material.normalNode = cameraViewMatrix.mul(vec4(softNormal(normalWorldGeometry), 0)).xyz
        const ao = sharedUniforms.uGrassAo ?? float(0.35)
        material.mrtNode = mrt({ [AO_MASK]: vec4(ao, ao, ao, 1) })
        applyDefaultLighting(material, { lawn: float(1) })

        this.root.traverse((child) => {
            if (!child.isMesh) return
            child.material?.dispose?.()
            child.material = material
            child.castShadow = true
            child.receiveShadow = true
        })

        // ~20 hills, one material, nothing that looks them up by name: one
        // draw instead of one per hill, in both the scene and shadow passes.
        mergeStaticMeshes(this.root)

        this.scene.add(this.root)

        // Grass on the strips near the camera; it reads its tone from the bake.
        if (bakedGrass) {
            const strips = []
            this.root.traverse((child) => { if (child.isMesh) strips.push(child) })
            this.tufts = new BorderTufts(strips, bakedGrass, sharedUniforms)
        }
    }
}
