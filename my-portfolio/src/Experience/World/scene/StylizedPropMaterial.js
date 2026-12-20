/**
 * Minimal “folio-style” shading for static props: Lambert-family node material
 * with stylized core shadow (N·L band) + projected shadow map, no terrain bounce.
 */
import * as THREE from 'three'
import {
    Fn, float, vec3, vec4,
    uniform,
    texture, uv,
    normalWorld, positionWorld, cameraPosition, frontFacing,
    mix, smoothstep, max, pow, normalize,
    If, Discard, lights
} from 'three/tsl'
import { dayNightTint } from '../DayNight.js'
import { REAL_SHADOWS_SUPPORTED } from '../../Utils/DeviceCaps.js'

/** Unit vector toward the directional sun (props, tree leaves: PictorialTrees.js). */
export const propSunDirection = uniform(new THREE.Vector3(4, 5, -3).normalize())

/** Lit-side albedo multiplier (Vector3 uniform; tweak in lil-gui under Environment). */
export const propLitTint = uniform(new THREE.Vector3(1.04, 1.01, 0.96))
/** Shadow-side albedo multiplier. */
export const propShadowTint = uniform(new THREE.Vector3(0.58, 0.56, 0.68))

/** N·L smoothstep edges on lit side (see outputNode). */
export const propCoreLit0 = uniform(-0.22)
export const propCoreLit1 = uniform(0.52)

/**
 * The only light these materials listen to: the sun, and only for its shadow.
 *
 * outputNode replaces the whole lit result, but NodeMaterial.setup() still
 * builds the full Lambert lighting first and throws it away afterwards. With
 * the scene's own lights node that meant every prop shader carried ambient,
 * hemisphere, the sun AND both point lights (campfire, interior lamp) as dead
 * code -- bigger WGSL, longer compiles, and a recompile whenever the set of
 * lights changed. Ambient and hemisphere are already imitated by the tints
 * above; the sun is kept because its shadow is what receivedShadowNode reads.
 *
 * Empty until Environment hands it the sun (setPropShadowLight), which happens
 * long before the first frame compiles anything. Empty is also safe: no lights
 * means no lighting and no shadow, and the output is unchanged.
 */
export const propLightsNode = lights([])

export function setPropShadowLight(sunLight) {
    propLightsNode.setLights(sunLight ? [sunLight] : [])
}

/**
 * The base texture of any material: `map` for glTF/three materials, and the
 * one a createStylizedPropNodeMaterial samples in its outputNode (which keeps
 * `material.map` null on purpose, see below). Use this, never `material.map`,
 * when re-materialing a mesh that may already carry a stylized prop material.
 */
export function propMaterialMap(material) {
    return material?.map || (material && propMaps.get(material)) || null
}
// A WeakMap, not userData: Material.copy/toJSON stringify userData, and a
// texture in there would be serialised image and all.
const propMaps = new WeakMap()

function toThreeColor(c) {
    if (c instanceof THREE.Color) return c.clone()
    return new THREE.Color(c ?? 0xffffff)
}

/**
 * Keep stylized props aligned with `DirectionalLight` position (world space).
 * Call from `Environment.update()` (or whenever the sun moves).
 */
export function syncPropStylizedSunDirection(sunLight) {
    if (!sunLight?.position) return
    propSunDirection.value.copy(sunLight.position).normalize()
}

/**
 * @param {object} options
 * @param {THREE.Texture|null} [options.map]
 * @param {number|THREE.Color} [options.color]
 * @param {boolean} [options.flatShading]
 * @param {boolean} [options.mapAlpha] Use texture alpha in output (transparent cutout / billboard)
 * @param {number} [options.alphaCutoff] glTF alphaMode MASK: DISCARD below this
 *   alpha and stay fully opaque (keeps depth write). Preferred over `mapAlpha`
 *   for foliage — blending without depth write makes leaves show through each
 *   other. Takes precedence over `mapAlpha` when > 0.
 * @param {number} [options.gloss] 0 = matte (default). Above 0 adds a stylized
 *   specular highlight from the same fake sun the shading uses, which is what
 *   sells "moulded plastic" (beach ball) versus "cloth/matte" props.
 * @param {number} [options.shininess] Highlight tightness; higher = smaller dot.
 */
export function createStylizedPropNodeMaterial(options = {}) {
    const {
        map = null,
        color = 0xffffff,
        flatShading = false,
        mapAlpha = false,
        alphaCutoff = 0,
        gloss = 0,
        shininess = 26,
        // Which faces to draw. Worth passing through rather than defaulting,
        // because a glTF says so per material: an artist marks flat foliage
        // doubleSided precisely because a frond is a plane with nothing on its
        // back, and dropping the flag makes it vanish from underneath.
        side = THREE.FrontSide
    } = options

    // Cutout (MASK) wins over blending: opaque + depth write + discard.
    const useCutout = alphaCutoff > 0 && !!map
    const useBlend = mapAlpha && !!map && !useCutout

    const tc = toThreeColor(color)
    const tintRgb = uniform(new THREE.Vector3(tc.r, tc.g, tc.b))
    // Exposed so consumers (e.g. Coblestone's GUI) can retint live.
    // (assigned to userData after material creation below)

    const material = new THREE.MeshLambertNodeMaterial({
        flatShading,
        side,
        transparent: useBlend,
        depthWrite: !useBlend
    })
    // material.map is deliberately NOT set. outputNode samples the texture on
    // its own, and the only other reader of `map` is the shadow pass: three
    // turns a non-null map into `vec4(0, 0, 0, map.a)` there, which is one
    // texture fetch per shadow-map fragment for props whose atlas has no
    // useful alpha -- and with alphaTest at 0 it never discarded anything
    // anyway. Cutouts say what they want explicitly, with maskShadowNode below.
    //
    // The texture is still recorded (propMaps), though: code that re-materials
    // a mesh reads the map off whatever material it finds there, and if that is
    // already one of these (a StaticPiece prop, a GLB shared by two systems)
    // `material.map` is null and the texture silently disappears. The beach
    // ball lost its panels exactly like that. Read it with propMaterialMap().
    if (map) propMaps.set(material, map)
    material.lightsNode = propLightsNode
    material.userData.uTint = tintRgb
    if (useCutout) {
        // Leaf-shaped shadows instead of a solid card per frond.
        material.maskShadowNode = texture(map, uv()).a.greaterThanEqual(float(alphaCutoff))
    }

    const catchedShadow = float(1).toVar()

    // Custom shadow hook — only where the real shadow pipeline exists. On
    // Android this hook + three's TEXTURE_COMPARE fallback fails to build and
    // the prop simply vanishes (see Utils/DeviceCaps.js). Without the hook,
    // catchedShadow stays 1 → no drop shadows, everything else identical.
    if (REAL_SHADOWS_SUPPORTED) {
        material.receivedShadowNode = Fn(([shadow]) => {
            catchedShadow.mulAssign(shadow.r)
            return float(1)
        })
    }

    material.outputNode = Fn(() => {
        const texel = map ? texture(map, uv()) : null
        const base = map ? texel.rgb.mul(tintRgb) : tintRgb

        // Alpha cutout: kill the fragment outright so the leaf still writes
        // depth where it IS opaque — that's what makes overlapping fronds
        // occlude each other correctly.
        if (useCutout) {
            If(texel.a.lessThan(float(alphaCutoff)), () => { Discard() })
        }

        // frontFacing flips the normal on back faces. The shading below is a
        // hand-rolled N·L against a fake sun, so nothing upstream does this for
        // it: without the flip the underside of a double-sided leaf is lit by a
        // normal pointing away from the camera and reads as permanently in
        // shadow — visible, but a flat dark grey.
        const N = side === THREE.DoubleSide
            ? normalWorld.normalize().mul(frontFacing.select(float(1), float(-1)))
            : normalWorld.normalize()
        const ndl = N.dot(propSunDirection.normalize())
        const coreMix = float(1).sub(smoothstep(propCoreLit0, propCoreLit1, ndl))
        const dropMix = catchedShadow.oneMinus()
        const combined = max(coreMix, dropMix).clamp(float(0), float(1))

        const lit = base.mul(propLitTint)
        const shaded = base.mul(propShadowTint)
        let rgb = mix(lit, shaded, combined).mul(dayNightTint)

        // Blinn-Phong style highlight, driven by the SAME fake sun direction the
        // core shading uses so it never contradicts the stylized lighting.
        if (gloss > 0) {
            const V = normalize(cameraPosition.sub(positionWorld))
            const H = normalize(propSunDirection.normalize().add(V))
            const spec = pow(max(N.dot(H), float(0)), float(shininess)).mul(gloss)
            // Fades with the core shadow: no gleam on the dark side.
            rgb = rgb.add(spec.mul(combined.oneMinus()).mul(dayNightTint))
        }

        const outA = useBlend ? texel.a : float(1)
        return vec4(rgb, outA)
    })()

    return material
}
