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
    Fn, float, vec3, vec4, uniform, normalWorld, positionWorld, diffuseColor, max, mix,
    getDistanceAttenuation, cameraPosition, normalize, pow, varying
} from 'three/tsl'
import { propLightsNode } from './StylizedPropMaterial.js'
import { curveDrop } from './CurvedWorld.js'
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

/**
 * The lawn's stylised extras, shared by every surface that is lawn -- the
 * floor where its mask says grass, the borders, the tufts of Grass.js -- so
 * ground and tufts keep lighting exactly alike. See `lawn` in
 * applyDefaultLighting.
 */
export const lawnLighting = {
    // The light that is NOT the sun (ambient + sky) tinted cool: shade on the
    // lawn turns blue-green instead of just darker, the anime-painting way.
    shadeTint: uniform(new THREE.Color(0.8, 1.0, 1.08)),
    // And the sun's own light a touch warm, so lit grass leans yellow-green.
    sunTint: uniform(new THREE.Color(1.06, 1.03, 0.9)),
    // A broad, soft gloss where the sun would reflect off the lawn (half-vector
    // lobe on the ground normal): the bright sheen of grass looked at toward
    // the sun. Shadowed areas get none.
    sheen: uniform(1.1),
    sheenPower: uniform(8.0),
    sheenColor: uniform(new THREE.Color(0xf4ffb0)),
    // Grazing-angle lift: lawn seen edge-on (far away) picks up the sky, so
    // the distance glows lighter instead of going flat and dark.
    rim: uniform(0.7),
    rimPower: uniform(2.5)
}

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

/** The adopted point lights at a (bent) world position with normal N. */
function pointIrradiance(N, position) {
    let sum = vec3(0)
    for (const slot of pointSlots) {
        // Positions are BENT (CurvedWorld lowers every vertex with its
        // distance to the player), so the light is bent the same way, or
        // the campfire's pool would rise off the ground as you walk away.
        // curveK is per scene: 0, no bend, in the flat ones.
        const lightPos = slot.position.sub(vec3(0, curveDrop(slot.position.xz), 0))
        const toLight = lightPos.sub(position)
        const dist = toLight.length()
        const attenuation = getDistanceAttenuation({
            lightDistance: dist,
            cutoffDistance: slot.distance,
            decayExponent: slot.decay
        })
        sum = sum.add(slot.color.mul(attenuation)
            .mul(max(N.dot(toLight.div(max(dist, 1e-4))), 0)))
    }
    return sum
}

/**
 * The same model for FLAT cards: one normal, one place and one colour for the
 * whole quad, so all of it is worked out in the VERTEX stage and the fragment
 * only multiplies by the shadow. For the tree leaves, whose quads pile up
 * several deep: evaluated per pixel they were half of a phone's frame.
 *
 * @param {THREE.NodeMaterial} material  a Lambert node material; sets its
 *   outputNode (colorNode is not read)
 * @param {object} card
 * @param {Node<vec3>} card.albedo    vertex-stage colour
 * @param {Node<vec3>} card.normal    vertex-stage world normal, unit
 * @param {Node<vec3>} card.position  vertex-stage world position, NOT bent
 */
export function applyCardLighting(material, { albedo, normal, position }) {
    material.lightsNode = propLightsNode

    const shadow = float(1).toVar()
    if (REAL_SHADOWS_SUPPORTED) {
        material.receivedShadowNode = Fn(([s]) => {
            shadow.mulAssign(s.r)
            return float(1)
        })
    }

    const bent = position.sub(vec3(0, curveDrop(position.xz), 0))
    const base = albedo.mul(1 / Math.PI)
    const sun = varying(base.mul(sunRadiance).mul(max(normal.dot(sunDirection), 0)))
    const rest = varying(base.mul(ambientIrradiance
        .add(mix(hemiGround, hemiSky, normal.y.mul(0.5).add(0.5)))
        .add(pointIrradiance(normal, bent))))

    material.outputNode = Fn(() => vec4(sun.mul(shadow).add(rest), diffuseColor.a))()
    return material
}

/**
 * Light `material` with the default model. Its colour inputs (map, color,
 * colorNode, alpha test, skinning...) are untouched: the output reads them
 * from `diffuseColor`, after three has assembled it.
 *
 * @param {THREE.NodeMaterial} material  a Lambert/Standard node material
 * @param {object} [options]
 * @param {Node<float>} [options.lawn]  0..1, how much of the surface is lawn:
 *   there it gets lawnLighting's cool shade, warm sun, gloss and grazing lift.
 *   Every lawn surface must pass the same value for the same ground, or the
 *   tufts stop matching the floor.
 * @returns {THREE.NodeMaterial} the same material
 */
export function applyDefaultLighting(material, { lawn = null } = {}) {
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
        const NdotL = max(N.dot(sunDirection), 0)
        let direct = sunRadiance.mul(NdotL).mul(shadow)
        let indirect = ambientIrradiance.add(mix(hemiGround, hemiSky, N.y.mul(0.5).add(0.5)))
        if (lawn) {
            direct = direct.mul(mix(vec3(1), lawnLighting.sunTint, lawn))
            indirect = indirect.mul(mix(vec3(1), lawnLighting.shadeTint, lawn))
        }
        const irradiance = direct.add(indirect).toVar()

        irradiance.addAssign(pointIrradiance(N, positionWorld))

        let rgb = diffuseColor.rgb.mul(irradiance).mul(1 / Math.PI)
        if (lawn) {
            const V = normalize(cameraPosition.sub(positionWorld))
            const H = normalize(V.add(sunDirection))
            const L = lawnLighting
            // Gloss: half-vector lobe, only where the sun reaches.
            const gloss = pow(max(N.dot(H), 0), L.sheenPower).mul(L.sheen).mul(NdotL).mul(shadow)
            const glossRgb = mix(diffuseColor.rgb, L.sheenColor, 0.5).mul(sunRadiance).mul(gloss)
            // Grazing lift toward the sky's light.
            // Clamped AFTER the subtraction: where the ground faces the camera
            // head on, N.V rounds to a hair over 1, and pow of a negative is
            // NaN on Direct3D. One such pixel (and lawn = 0 does not help:
            // NaN * 0 is NaN) went through the bloom's blur and blacked out
            // half the screen for a frame -- the beach dune, at dusk.
            const rim = pow(N.dot(V).oneMinus().clamp(0, 1), L.rimPower).mul(L.rim)
            const rimRgb = diffuseColor.rgb.mul(hemiSky.add(direct.mul(0.5))).mul(rim)
            rgb = rgb.add(glossRgb.add(rimRgb).mul(lawn).mul(1 / Math.PI))
        }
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
