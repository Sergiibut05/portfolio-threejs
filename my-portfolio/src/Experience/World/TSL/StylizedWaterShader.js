/**
 * Stylized Water — TSL (full rewrite, replaces WaterShader.js)
 * ------------------------------------------------------------
 * One material that reads as river AND sea/shore. Pure visual, cheap:
 * a single depth-buffer read + a few value-noise taps per pixel.
 *
 * Everything is keyed on the WORLD-SPACE water column height ("depth"),
 * reconstructed from the depth buffer — camera-invariant, so nothing swims
 * or changes with distance/angle.
 *
 *   1. SHORE CORE — an *unconditionally solid* white line wherever the water
 *      meets ground/objects (depth → 0). This is what kills the ugly
 *      geometric intersection cuts: the seam is always covered by opaque
 *      foam. Its outer boundary is wobbled by animated noise so it reads as
 *      a living waterline, but the core near depth 0 can never be eaten.
 *   2. FLOWING FOAM BANDS — thin stepped white lines that travel toward the
 *      shore (fract(depth·freq + noise − time)), fading out as the water
 *      gets deep. They ring every island/rock/pillar automatically.
 *   3. CURRENT STREAKS — sparse, soft white marks drifting slowly over open
 *      water (two scrolling noises multiplied → thresholded). Subtle.
 *   4. COLOR & ALPHA — shallow→deep gradient; translucent near shore (the
 *      bed tints through), more solid when deep; foam is fully opaque.
 *   5. SEA — the moving waves of SeaWaves.js: thin clear water where they run
 *      up the sand, breaking crests, lace. Fades out towards the river.
 *   6. GLINTS by day; at night the foam GLOWS blue, faintly up the river too.
 *   7. Distance fade for the infinite-floor illusion (kept from before).
 */
import {
    Fn, float, vec2, vec3, vec4,
    positionWorld, positionView, vertexStage,
    smoothstep, clamp, mix, sin, length, max, pow, fract, abs, step,
    viewportDepthTexture, perspectiveDepthToViewZ,
    cameraNear, cameraFar, cameraWorldMatrix, screenUV, screenSize
} from 'three/tsl'

import { falloff } from './NoiseNodes.js'
import { softNoise } from './FloorShader.js'
import { seaFoam } from './SeaWaves.js'

// NoiseNodes' snoise, value for value, in one texture read instead of four.
const snoise = (p) => softNoise(p).x.mul(2).sub(1)

/**
 * @param waves the varyings of createSeaWaves
 * @param tint  day/night colour. Applied in here so the night glow escapes it.
 */
export function createStylizedWaterNode(uniforms, waves, tint) {
    const {
        uTime,
        // Depth gradient
        uShallowColor, uDeepColor, uDepthMax, uDepthPower,
        // Foam (shared color)
        uFoamColor,
        // 1. Shore core
        uShoreWidth, uShoreNoiseScale, uShoreNoiseAmp,
        // 2. Flowing bands
        uBandZone, uBandCount, uBandSpeed, uBandThickness,
        uBandNoiseScale, uBandNoiseAmp, uBandStrength,
        // 3. Current streaks
        uStreakScale, uStreakSpeed, uStreakThreshold, uStreakStrength,
        // Alpha
        uOpacity, uShallowOpacity, uDeepOpacity,
        // Distance fade
        uFadeDistance, uFadeStrength, uCamXZ,
        // Glints and night glow
        uGlint, uNight, uGlow, uGlowColor
    } = uniforms

    const worldPos = vertexStage(positionWorld)
    const viewPos = vertexStage(positionView)

    return Fn(() => {
        const wp = worldPos.xz

        // ── World-space water column height (camera-invariant) ──────────
        // Reconstruct the bed's world Y from the depth buffer and measure the
        // vertical gap to the surface. Real world units → stable everywhere.
        // The depth is sampled with a 5-tap cross and BILATERALLY averaged:
        // the raw buffer gives pixel stair-steps along the waterline (worse
        // over a low-poly bed), but a plain average bleeds the depth of
        // FOREGROUND objects (bridge, character) across their silhouettes and
        // paints a white halo around them. Each neighbour therefore only
        // counts when its depth is close to the centre tap's.
        const dz = (uv) => perspectiveDepthToViewZ(viewportDepthTexture(uv), cameraNear, cameraFar)
        const texel = vec2(1.5).div(screenSize)
        const center = dz(screenUV).toVar()
        const range = float(0.6) // max viewZ divergence (m) to join the average
        const acc = center.toVar()
        const cnt = float(1.0).toVar()
        const taps = [
            vec2(texel.x, 0.0), vec2(texel.x.negate(), 0.0),
            vec2(0.0, texel.y), vec2(0.0, texel.y.negate())
        ]
        for (const offset of taps) {
            const s = dz(screenUV.add(offset))
            const w = float(1.0).sub(step(range, abs(s.sub(center))))
            acc.addAssign(s.mul(w))
            cnt.addAssign(w)
        }
        const sceneViewZ = acc.div(cnt)
        const bedViewPos = viewPos.mul(sceneViewZ.div(viewPos.z))
        const bedWorldY = cameraWorldMatrix.mul(vec4(bedViewPos, 1.0)).y
        const depth = max(worldPos.y.sub(bedWorldY), float(0.0)).toVar()

        // ── Base gradient: shallow → deep ────────────────────────────────
        const depthT = pow(
            clamp(depth.div(max(uDepthMax, float(0.001))), 0.0, 1.0),
            uDepthPower
        ).toVar()
        const color = mix(uShallowColor, uDeepColor, depthT).toVar()

        // ── 1. Shore core — solid, alive, and NEVER broken ──────────────
        // The waterline noise only pushes the OUTER boundary of the band in
        // and out over time; at depth≈0 the smoothstep is 0 → core = 1 solid.
        const shoreWobble = snoise(
            wp.mul(uShoreNoiseScale).add(vec2(uTime.mul(0.18), uTime.mul(-0.13)))
        ).mul(uShoreNoiseAmp)
        const shoreEdge = max(uShoreWidth.add(shoreWobble), float(0.015))
        // Tight transition (78% → 100% of the width) → crisp toon waterline
        // with just enough antialiasing, instead of a wide soft gradient.
        const shoreCore = float(1.0).sub(
            smoothstep(shoreEdge.mul(0.78), shoreEdge, depth)
        ).toVar()

        // ── 2. Flowing foam bands (travel toward the shore) ─────────────
        // Iso-lines of the depth field, animated: fract(d·count + n − t).
        // Wobbling the coordinate with world noise bends the rings organically.
        const dNorm = clamp(depth.div(max(uBandZone, float(0.001))), 0.0, 1.0)
        const bandNoise = snoise(
            wp.mul(uBandNoiseScale).add(vec2(uTime.mul(0.05), uTime.mul(0.04)))
        ).mul(uBandNoiseAmp)
        const bandCoord = dNorm.mul(uBandCount).add(bandNoise).sub(uTime.mul(uBandSpeed))
        const bandPhase = fract(bandCoord)
        // Soft, relaxed line profile: gentle rise, gentle fall.
        const line = smoothstep(float(1.0).sub(uBandThickness), float(1.0).sub(uBandThickness.mul(0.35)), bandPhase)
            .mul(float(1.0).sub(smoothstep(float(0.92), float(1.0), bandPhase)))
        // Bands live near the shore only, and get fainter as they get deeper.
        const bandFalloff = float(1.0).sub(smoothstep(float(0.15), float(1.0), dNorm))
        const bands = line.mul(bandFalloff).mul(uBandStrength).toVar()

        // ── 3. Current streaks over open water (subtle) ──────────────────
        const streakA = snoise(
            wp.mul(vec2(uStreakScale, uStreakScale.mul(2.6)))
                .add(vec2(uTime.mul(uStreakSpeed), 0.0))
        ).mul(0.5).add(0.5)
        const streakB = snoise(
            wp.mul(uStreakScale.mul(0.55))
                .add(vec2(uTime.mul(uStreakSpeed).negate().mul(0.7), uTime.mul(uStreakSpeed).mul(0.4)))
        ).mul(0.5).add(0.5)
        const streakField = streakA.mul(streakB)
        const openWater = smoothstep(float(0.55), float(1.0), dNorm) // only where deep
        const streaks = smoothstep(uStreakThreshold, uStreakThreshold.add(float(0.08)), streakField)
            .mul(openWater)
            .mul(uStreakStrength)

        // ── 5. Sea: a thin clear sheet over the sand, crests and lace ────
        const { sea, swell } = waves
        const sheet = falloff(0.55, 0.03, depth).mul(sea.x).toVar()
        color.assign(mix(color, uShallowColor.mul(1.12), sheet.mul(0.75)))
        // The lace is carried up and down with the sheet it floats on.
        // Turned and bent, or the noise's square lattice shows in its loops.
        const lp = vec2(wp.x, wp.y.add(sea.y.mul(sea.x).mul(1.1))).toVar()
        const lq = vec2(lp.x.mul(0.8).sub(lp.y.mul(0.6)), lp.x.mul(0.6).add(lp.y.mul(0.8))).mul(1.9)
        const lace = softNoise(lq.add(sin(lq.yx.mul(2.3).add(uTime.mul(0.3))).mul(0.32)))
        const waveFoam = seaFoam(sea, swell, depth, wp.y, lace).toVar()

        // ── Combine foam layers ──────────────────────────────────────────
        // The rings of still water step aside where real waves break.
        const still = max(bands.mul(sea.x.oneMinus()), streaks)
        const foam = clamp(max(max(shoreCore, still), waveFoam), 0.0, 1.0).toVar()
        color.assign(mix(color, uFoamColor, foam))

        // ── Distance fade (infinite-floor illusion) ──────────────────────
        const dist = length(wp.sub(uCamXZ))
        const fade = float(1.0).sub(
            pow(clamp(dist.div(uFadeDistance), 0.0, 1.0), uFadeStrength)
        )

        // ── Alpha ─────────────────────────────────────────────────────────
        // Shallow water is translucent (bed tints through), deep is solid and
        // foam is fully opaque — the shore core therefore hides the raw
        // geometric seam completely.
        const baseAlpha = mix(mix(uShallowOpacity, uDeepOpacity, depthT), float(0.42), sheet)
        const alpha = clamp(max(baseAlpha, foam), 0.0, 1.0).mul(uOpacity).mul(fade)

        // ── 6. Glints and glow ───────────────────────────────────────────
        // Two noises sliding over each other: where both peak, a spark.
        const near = falloff(28, 12, dist)
        const g1 = softNoise(wp.mul(vec2(6.1, 9.7)).add(vec2(uTime.mul(0.5), uTime.mul(0.23))))
        const g2 = softNoise(wp.mul(vec2(7.3, 11.3)).sub(vec2(uTime.mul(0.37), uTime.mul(0.41))))
        const spark = smoothstep(0.78, 0.85, g1.x.mul(g2.y).sqrt()).mul(near).toVar()

        // Living light: the foam and a halo in the shallows, strongest when a
        // wave climbs; a third of it along the river, where the water is calm.
        const surge = mix(float(0.3), mix(float(0.55), float(1), sea.y), sea.w)
        const halo = falloff(0.5, 0, depth).mul(0.4)
        const glow = max(max(foam.mul(0.85), halo).mul(surge), spark.mul(0.8)).mul(uGlow).mul(uNight)

        const lit = color.add(spark.mul(uGlint).mul(uNight.oneMinus())).mul(tint)
            .add(uGlowColor.mul(glow))
        return vec4(lit.min(vec3(1)), max(alpha, spark.mul(0.6)).mul(fade))
    })()
}

/** Fresh defaults for the stylized water (see River.js). */
export function createStylizedWaterDefaults(uniform, THREE) {
    return {
        uTime: uniform(0),

        uShallowColor: uniform(new THREE.Color('#68d6c6')),
        uDeepColor: uniform(new THREE.Color('#1c6ba8')),
        uDepthMax: uniform(1.2),
        uDepthPower: uniform(0.25),     // low curve → deep colour dominates early

        uFoamColor: uniform(new THREE.Color('#ffffff')),

        uShoreWidth: uniform(0.075),
        uShoreNoiseScale: uniform(2.6),
        uShoreNoiseAmp: uniform(0.05),

        // Slow, relaxed bands hugging the shore.
        uBandZone: uniform(0.5),
        uBandCount: uniform(1.6),
        uBandSpeed: uniform(0.09),
        uBandThickness: uniform(0.32),
        uBandNoiseScale: uniform(1.3),
        uBandNoiseAmp: uniform(0.3),
        uBandStrength: uniform(0.55),

        uStreakScale: uniform(0.8),
        uStreakSpeed: uniform(0.05),
        uStreakThreshold: uniform(0.72),
        uStreakStrength: uniform(0.22),

        uOpacity: uniform(1.0),
        uShallowOpacity: uniform(0.95),
        uDeepOpacity: uniform(1.0),

        uFadeDistance: uniform(275),
        uFadeStrength: uniform(1.3),
        uCamXZ: uniform(new THREE.Vector2(0, 0)),

        // Waves of the sea (SeaWaves.js)
        uWavePeriod: uniform(6.5),      // seconds between waves
        uWaveRun: uniform(0.52),        // how far up the level climbs (m)
        uWaveHeight: uniform(0.14),     // crests out at sea (m)
        uWaveLength: uniform(6.5),      // metres between crests

        uGlint: uniform(0.55),
        uNight: uniform(0),             // 0 day .. 1 night, set by River
        uGlow: uniform(0.75),
        uGlowColor: uniform(new THREE.Color('#38c8ff'))
    }
}
