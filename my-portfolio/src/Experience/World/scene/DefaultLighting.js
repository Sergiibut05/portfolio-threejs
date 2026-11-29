/**
 * DefaultLighting — the one lighting model every lit, non-stylized surface
 * uses, with the sun as the ONLY light in the scene.
 *
 * The idea is Bruno Simon's (folio-2025, MeshDefaultMaterial): a Lambert node
 * material whose `outputNode` computes the lighting itself from uniforms, with
 * the sun kept as a real light only so its shadow map exists. What it replaces
 * here is the scene's ambient, hemisphere and point lights. Every material
 * that used the scene's lights compiled all five of them into its shader --
 * and every change to that set recompiled them all.
 *
 * Unlike the stylized props (StylizedPropMaterial.js), this is NOT a new look.
 * It reproduces three's own Lambert exactly, term by term, from r187's sources
 * (PhongLightingModel with specular off, AmbientLightNode, HemisphereLightNode,
 * PointLightNode):
 *
 *   rgb = albedo / PI * ( sun * max(N.L, 0) * shadow
 *                       + ambient
 *                       + mix(hemiGround, hemiSky, N.y * 0.5 + 0.5)
 *                       + sum(point * attenuation * max(N.Lp, 0)) )
 *
 * so moving a material over changes how it is built, not how it looks. The
 * light objects still exist and are still animated by their owners
 * (Environment for ambient/hemisphere, Fire and HouseInterior for the point
 * lights); they are simply not in the scene graph. update() copies their
 * values into the uniforms below once a frame.
 */
import * as THREE from 'three'
import {
    Fn, float, vec4, uniform, normalWorld, positionWorld, diffuseColor, max, mix,
    getDistanceAttenuation
} from 'three/tsl'
import { propLightsNode } from './StylizedPropMaterial.js'
import { REAL_SHADOWS_SUPPORTED } from '../../Utils/DeviceCaps.js'

/** Point lights the model evaluates; the campfire pool plus the interior lamp. */
const MAX_POINT_LIGHTS = 4

const ambientIrradiance = uniform(new THREE.Color(0, 0, 0))
const hemiSky = uniform(new THREE.Color(0, 0, 0))
const hemiGround = uniform(new THREE.Color(0, 0, 0))
const sunRadiance = uniform(new THREE.Color(0, 0, 0))
const sunDirection = uniform(new THREE.Vector3(0, 1, 0))
const pointSlots = Array.from({ length: MAX_POINT_LIGHTS }, () => ({
    position: uniform(new THREE.Vector3()),
    color: uniform(new THREE.Color(0, 0, 0)),
    distance: uniform(0),
    decay: uniform(2)
}))

const sources = { ambient: null, hemisphere: null, sun: null }
const pointLights = new Set()

const _a = new THREE.Vector3()
const _b = new THREE.Vector3()

/**
 * Hand over the scene-wide lights. Ambient and hemisphere are taken OUT of the
 * scene graph -- from here on they are data, read by update().
 */
export function setDefaultLightingSources({ ambient, hemisphere, sun }) {
    sources.ambient = ambient || null
    sources.hemisphere = hemisphere || null
    sources.sun = sun || null
    ambient?.removeFromParent()
    hemisphere?.removeFromParent()
}

/**
 * A point light whose owner keeps animating it (position, colour, intensity,
 * visible), evaluated in the shader instead of by three. Removed from the
 * scene graph.
 *
 * @returns {() => void} unregisters it
 */
export function adoptPointLight(light) {
    light.removeFromParent()
    pointLights.add(light)
    return () => pointLights.delete(light)
}

/** Copy the lights into the uniforms. Once a frame, before rendering. */
export function updateDefaultLighting() {
    const { ambient, hemisphere, sun } = sources

    if (ambient) ambientIrradiance.value.copy(ambient.color).multiplyScalar(ambient.intensity)
    if (hemisphere) {
        hemiSky.value.copy(hemisphere.color).multiplyScalar(hemisphere.intensity)
        hemiGround.value.copy(hemisphere.groundColor).multiplyScalar(hemisphere.intensity)
    }
    if (sun) {
        sunRadiance.value.copy(sun.color).multiplyScalar(sun.intensity)
        // Same direction three gives a DirectionalLight: position -> target.
        sun.updateWorldMatrix(true, false)
        sun.target.updateWorldMatrix(true, false)
        _a.setFromMatrixPosition(sun.matrixWorld)
        _b.setFromMatrixPosition(sun.target.matrixWorld)
        sunDirection.value.copy(_a.sub(_b)).normalize()
    }

    let i = 0
    for (const light of pointLights) {
        if (i >= MAX_POINT_LIGHTS) break
        if (light.visible === false || !(light.intensity > 0)) continue
        const slot = pointSlots[i++]
        // Adopted lights have no parent, so position IS the world position.
        slot.position.value.copy(light.position)
        slot.color.value.copy(light.color).multiplyScalar(light.intensity)
        slot.distance.value = light.distance
        slot.decay.value = light.decay
    }
    for (; i < MAX_POINT_LIGHTS; i++) pointSlots[i].color.value.setRGB(0, 0, 0)
}

/**
 * Light `material` with the default model. Its colour inputs (map, color,
 * colorNode, alpha test, skinning...) are untouched: the output reads them
 * from `diffuseColor`, after three has assembled it.
 *
 * @param {THREE.NodeMaterial} material  a Lambert/Standard node material
 * @returns {THREE.NodeMaterial} the same material
 */
export function applyDefaultLighting(material) {
    // Sun only, for its shadow map -- see propLightsNode.
    material.lightsNode = propLightsNode

    const shadow = float(1).toVar()
    if (REAL_SHADOWS_SUPPORTED) {
        material.receivedShadowNode = Fn(([s]) => {
            shadow.mulAssign(s.r)
            return float(1)
        })
    }

    const emissiveNode = material.emissiveNode || null

    material.outputNode = Fn(() => {
        // normalWorld already faces the viewer on back faces of DoubleSide
        // materials, exactly as three's own lighting sees it.
        const N = normalWorld
        const irradiance = sunRadiance.mul(max(N.dot(sunDirection), 0)).mul(shadow)
            .add(ambientIrradiance)
            .add(mix(hemiGround, hemiSky, N.y.mul(0.5).add(0.5)))
            .toVar()

        for (const slot of pointSlots) {
            const toLight = slot.position.sub(positionWorld)
            const dist = toLight.length()
            const attenuation = getDistanceAttenuation({
                lightDistance: dist,
                cutoffDistance: slot.distance,
                decayExponent: slot.decay
            })
            irradiance.addAssign(slot.color.mul(attenuation)
                .mul(max(N.dot(toLight.div(max(dist, 1e-4))), 0)))
        }

        let rgb = diffuseColor.rgb.mul(irradiance).mul(1 / Math.PI)
        // .rgb: an emissive built from a texture sample is a vec4.
        if (emissiveNode) rgb = rgb.add(emissiveNode.rgb)
        return vec4(rgb, diffuseColor.a)
    })()

    return material
}

/**
 * A classic (non-node) lit material swapped for a Lambert node material with
 * the same inputs and the default lighting. For the meshes that arrive from a
 * glTF or a plain `new MeshLambertMaterial`.
 */
export function toDefaultLitMaterial(old) {
    const material = new THREE.MeshLambertNodeMaterial({
        map: old.map ?? null,
        color: old.color ? old.color.clone() : 0xffffff,
        side: old.side,
        transparent: old.transparent,
        opacity: old.opacity,
        alphaTest: old.alphaTest,
        vertexColors: old.vertexColors,
        flatShading: old.flatShading
    })
    material.name = old.name
    return applyDefaultLighting(material)
}
