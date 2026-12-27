/**
 * River — applies the stylized water shader to the single "agua" mesh of
 * `river.glb`. The shader (TSL/StylizedWaterShader.js) is depth-driven, so the
 * same flat plane reads as river or sea shore and every intersection with the
 * ground/props gets a living white waterline instead of a raw geometric cut.
 */
import * as THREE from 'three'
import { uniform } from 'three/tsl'
import Experience from '../../Experience.js'
import { createStylizedWaterNode, createStylizedWaterDefaults } from '../TSL/StylizedWaterShader.js'
import { createSeaWaves } from '../TSL/SeaWaves.js'
import { dayNightTint } from '../DayNight.js'
import { withAOMask } from '../aoMask.js'
import { addHorizonGround, tessellateForCurve } from './CurvedWorld.js'

// Lift of the whole water plane: separates it from near-coplanar ground
// (less z-precision stress at the seam) and reads better against the banks.
const WATER_LIFT = 0.11
// Longest triangle edge (m) of the water on the curved world. The 14-vertex
// plane sank under its banks (see tessellateForCurve); at 2 m the sag is
// L²/(8R) ≈ 8 mm, well inside the lift.
const WATER_MAX_EDGE = 2
// Finer where the waves lift it: a crest is about 1.5 m across.
const waterEdge = (x, z) => (z > 46 && z < 60 && x > -30 ? 0.9 : WATER_MAX_EDGE)

export default class River {
    constructor(gltf, options = {}) {
        this.experience = new Experience()
        this.scene = this.experience.scene
        this.time = this.experience.time
        this.debug = this.experience.debug

        if (!gltf || !gltf.scene) {
            console.warn('River: missing gltf.scene')
            return
        }

        this.root = gltf.scene
        this.root.name = 'River'
        this.root.position.y += WATER_LIFT

        this.uniforms = createStylizedWaterDefaults(uniform, THREE)
        if (options.uTime) this.uniforms.uTime = options.uTime

        this._applyWater(this.root.getObjectByName('agua'))
        // Water is ground for the horizon test too (lower than the bank).
        addHorizonGround([this.root.getObjectByName('agua')])

        this.scene.add(this.root)

        if (this.debug?.active) this._setupGUI()
    }

    _applyWater(mesh) {
        if (!mesh) {
            console.warn('River: agua mesh not found')
            return
        }
        const mat = new THREE.MeshBasicNodeMaterial({
            side: THREE.DoubleSide,
            forceSinglePass: true,
            transparent: true,
            depthWrite: false
        })
        // One metre up in the world, in the mesh's own (scaled) space.
        mesh.updateWorldMatrix(true, false)
        const toLocal = mesh.matrixWorld.clone().invert()
        const up = new THREE.Vector3(0, 1, 0).applyMatrix4(toLocal)
            .sub(new THREE.Vector3().applyMatrix4(toLocal))
        const waves = createSeaWaves(this.uniforms, up)
        this.waves = waves      // the map tool draws this water with its own material
        mat.positionNode = waves.positionNode

        // writesDepth: false -- the water has depthWrite off just above, so it
        // must not state a normal either. See aoMask.js.
        mat.fragmentNode = withAOMask(
            createStylizedWaterNode(this.uniforms, waves, dayNightTint),
            { writesDepth: false })

        const flat = mesh.geometry
        mesh.geometry = tessellateForCurve(flat, waterEdge, mesh.matrixWorld)
        flat.dispose()

        mesh.material?.dispose?.()
        mesh.material = mat
        mesh.castShadow = false
        mesh.receiveShadow = false
        mesh.renderOrder = 1
        this.waterMesh = mesh
    }

    update() {
        if (this.uniforms.uTime) this.uniforms.uTime.value = this.time.elapsed * 0.001
        if (this.uniforms.uCamXZ) {
            const cam = this.experience.camera.instance.position
            this.uniforms.uCamXZ.value.set(cam.x, cam.z)
        }
        this.uniforms.uNight.value = this.experience.world?.environment?.skyNightFactor?.value ?? 0
    }

    _setupGUI() {
        const u = this.uniforms

        const root = this.debug.ui.addFolder('🌊 Water (stylized)')
        root.close()

        const colors = root.addFolder('Color')
        colors.close()
        colors.addColor({ v: u.uShallowColor.value }, 'v').name('Shallow')
            .onChange((v) => u.uShallowColor.value.copy(v))
        colors.addColor({ v: u.uDeepColor.value }, 'v').name('Deep')
            .onChange((v) => u.uDeepColor.value.copy(v))
        colors.add(u.uDepthMax, 'value', 0.2, 6.0, 0.05).name('Depth max (m)')
        colors.add(u.uDepthPower, 'value', 0.2, 3.0, 0.05).name('Depth curve')
        colors.add(u.uShallowOpacity, 'value', 0.0, 1.0, 0.01).name('Shallow opacity')
        colors.add(u.uDeepOpacity, 'value', 0.0, 1.0, 0.01).name('Deep opacity')

        const shore = root.addFolder('Shore line')
        shore.close()
        shore.add(u.uShoreWidth, 'value', 0.02, 0.6, 0.005).name('Width (m)')
        shore.add(u.uShoreNoiseScale, 'value', 0.3, 8.0, 0.1).name('Wobble scale')
        shore.add(u.uShoreNoiseAmp, 'value', 0.0, 0.2, 0.005).name('Wobble amount')

        const bands = root.addFolder('Flowing bands')
        bands.close()
        bands.add(u.uBandStrength, 'value', 0.0, 1.0, 0.02).name('Strength')
        bands.add(u.uBandZone, 'value', 0.1, 3.0, 0.05).name('Zone (m of depth)')
        bands.add(u.uBandCount, 'value', 0.5, 6.0, 0.1).name('Count')
        bands.add(u.uBandSpeed, 'value', 0.0, 1.5, 0.02).name('Flow speed')
        bands.add(u.uBandThickness, 'value', 0.05, 0.6, 0.01).name('Thickness')
        bands.add(u.uBandNoiseScale, 'value', 0.2, 5.0, 0.1).name('Bend scale')
        bands.add(u.uBandNoiseAmp, 'value', 0.0, 1.2, 0.02).name('Bend amount')

        const sea = root.addFolder('Olas y brillo')
        sea.close()
        sea.add(u.uWavePeriod, 'value', 3, 14, 0.1).name('Segundos entre olas')
        sea.add(u.uWaveRun, 'value', 0, 0.8, 0.01).name('Cuánto suben (m)')
        sea.add(u.uWaveHeight, 'value', 0, 0.4, 0.01).name('Altura mar adentro')
        sea.add(u.uWaveLength, 'value', 3, 14, 0.1).name('Metros entre olas')
        sea.add(u.uGlint, 'value', 0, 1, 0.01).name('Destellos de día')
        sea.add(u.uGlow, 'value', 0, 1.2, 0.01).name('Brillo de noche')
        sea.addColor({ v: u.uGlowColor.value }, 'v').name('Color del brillo')
            .onChange((v) => u.uGlowColor.value.copy(v))

        const streaks = root.addFolder('Current streaks')
        streaks.close()
        streaks.add(u.uStreakStrength, 'value', 0.0, 1.0, 0.02).name('Strength')
        streaks.add(u.uStreakScale, 'value', 0.1, 4.0, 0.05).name('Scale')
        streaks.add(u.uStreakSpeed, 'value', 0.0, 0.4, 0.005).name('Drift speed')
        streaks.add(u.uStreakThreshold, 'value', 0.4, 0.95, 0.01).name('Sparseness')
    }
}
