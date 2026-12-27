/**
 * Floor Shader – TSL
 *
 * Replica del material híbrido de Blender que mezcla:
 *   1. **Grass** (tres verdes planos en manchas de ruido Perlin, estilo Petit Planet;
 *      horneado por Floor y compartido con las matas de Grass.js)
 *   2. **Dirt / sand** (tres tonos planos por zona, ver groundField y dirtPalette)
 *   3. **Slabs overlay** (textura tileada de baldosas modulando en multiply)
 *
 * Máscaras:
 *   - `grassMask`: textura UV horneada desde Blender (vertex group → emission
 *     bake). Bright = grass, dark = dirt.
 *   - `slabsMask`: vertex color attribute "slabs" (color_0). 1 = slabs overlay.
 *
 * Modos:
 *   - 'floor':  máscaras completas (grass + dirt + slabs).
 *   - 'dirt':   solo dirt, ignora máscaras.
 *   - 'grass':  solo grass (para grass-borders, sin slabs/dirt), del mismo
 *               horneado que el suelo si se le pasa `bakedGrass`.
 *
 * Las texturas se inyectan **como Three.Texture directamente** (no envueltas
 * en uniforms), porque la función TSL `texture()` exige una instancia válida
 * de THREE.Texture en tiempo de compilación del nodo.
 */
import {
    Fn, float, vec2, vec3, vec4,
    attribute, uv, texture as textureNode,
    positionWorld, vertexStage,
    positionGeometry, modelWorldMatrix, cameraPosition,
    sin, floor, fract, length, step, exp, fwidth,
    smoothstep, mix, If, sRGBTransferEOTF, mx_noise_float
} from 'three/tsl'
import { hashTexture, smoothNoiseTexture, falloff } from './NoiseNodes.js'

// ── Noise ──────────────────────────────────────────────────────────────────
/**
 * Four independent smooth noises (0..1) for one texture fetch. The sampler does
 * the bilinear part; easing the lattice fraction first gives it the rounded
 * profile of value noise instead of the tent shape of plain linear filtering.
 * Explicit level 0, so it is legal inside the per-pixel grass/dirt branch.
 */
export const softNoise = Fn(([p]) => {
    const i = floor(p)
    const f = fract(p)
    const eased = f.mul(f).mul(float(3).sub(f.mul(2)))
    return textureNode(smoothNoiseTexture, i.add(eased).add(0.5).div(256)).level(0)
})

// ── Reusable nodes ─────────────────────────────────────────────────────────
/**
 * The lawn's tone at a world position: three flat greens in soft, rounded
 * blotches, the look of Petit Planet's meadows.
 *
 * Gradient (Perlin) noise, not the value noise the rest of the floor uses:
 * value noise is bilinear between lattice points, and posterised it shows its
 * lattice as straight and diagonal edges. Two octaves only, the second turned
 * so the lattices never line up: the edges stay round and clean, and nothing
 * smaller than a patch crosses a threshold to leave specks or islands. A soft
 * low-frequency domain warp makes the blobs lobed instead of round.
 *
 * Posterised into deep / mid / light with narrow, anti-aliased edges, because
 * the painted look is flat areas of colour meeting at an edge. Inside each
 * area a faint continuous ramp (uGrassToneGradient) follows the same noise,
 * so a patch is a touch lighter toward its middle: depth without a pattern.
 *
 * `inside` (the bake passes the grass field's blurred mask) fades the tones
 * into the middle green toward the lawn's edge, so a patch of another green
 * never ends against the dirt.
 *
 * The result is the TONE, unshaded. Floor, borders and tufts all read it from
 * one bake (Floor._bakeGrassPalette), so they cannot disagree.
 *
 * `wp` defaults to the fragment's own position; the bake passes the position a
 * texel of the bake texture stands for instead.
 */
export const grassPalette = (uniforms, wp = vertexStage(positionWorld), inside = null) => {
    return Fn(() => {
        const p = wp.xz.mul(uniforms.uScale).toVar()

        // Domain warp at half the patch frequency: bends, never tears.
        const warp = vec2(
            mx_noise_float(p.mul(0.5).add(vec2(17.3, 3.1))),
            mx_noise_float(p.mul(0.5).add(vec2(-5.7, 11.9)))
        )
        const q = p.add(warp.mul(uniforms.uGrassWarp)).toVar()

        // Second octave on a turned lattice (0.6 rad), at about twice the
        // frequency: lobes on the blobs.
        const q2 = vec2(q.x.mul(0.825).sub(q.y.mul(0.565)), q.x.mul(0.565).add(q.y.mul(0.825)))
            .mul(2.03).add(vec2(31.1, 7.7))
        const v = mx_noise_float(q).add(mx_noise_float(q2).mul(uniforms.uGrassDetail)).toVar()

        const e = uniforms.uGrassEdge
        const toMid = smoothstep(uniforms.uGrassRampStop1.sub(e), uniforms.uGrassRampStop1.add(e), v)
        const toLight = smoothstep(uniforms.uGrassRampStop2.sub(e), uniforms.uGrassRampStop2.add(e), v)
        const tone = mix(mix(uniforms.uGrassColor0, uniforms.uGrassColor1, toMid), uniforms.uGrassColor2, toLight)

        const shaded = tone.mul(v.mul(uniforms.uGrassToneGradient).add(1))
        if (!inside) return shaded
        // Near the lawn's edge, fade softly into the middle green: no ramp,
        // no threshold, so the fade itself draws no new contour.
        const interior = smoothstep(uniforms.uGrassEdgeFadeLow, uniforms.uGrassEdgeFadeHigh, inside)
        return mix(uniforms.uGrassColor1, shaded, interior)
    })()
}

/**
 * The drawing of the bare ground, as one smooth number per point of the map:
 * low = dark tone, middle = base tone, high = light tone. Floor bakes it into
 * the ALPHA of the lawn's palette bake, and dirtPalette cuts it into three flat
 * tones -- the lawn's own recipe, so the two sit side by side as one painting.
 *
 *   earth  the lawn's rounded blotches, larger.
 *   sand   ridges drawn like a cartoon dune: a dark stroke with a light one
 *          beside it and plain sand between. Each ridge starts and ends on its
 *          own and tapers, because its strength is what varies along it. They
 *          run with the shore and bend round the foot of the dunes, because
 *          their position counts the height as well as the distance.
 *
 * Cutting a smooth field gives clean edges at any distance from a texel of
 * ~6 cm, which a baked picture of the strokes would not.
 */
export const groundField = (uniforms, wp, height) => Fn(() => {
    const u = uniforms
    const p = wp.xz
    const q = p.mul(u.uGroundScale).toVar()
    const warp = vec2(
        mx_noise_float(q.mul(0.5).add(vec2(41.7, 9.2))),
        mx_noise_float(q.mul(0.5).add(vec2(-13.1, 27.4)))
    ).toVar()
    const bent = q.add(warp.mul(0.7)).toVar()
    const blotch = mx_noise_float(bent).add(mx_noise_float(bent.yx.mul(2.1).add(5.3)).mul(0.25))

    const across = p.y.add(height.mul(0.9)).add(warp.x.mul(u.uRippleWarp)).div(u.uRippleSpacing).toVar()
    const id = floor(across)
    const f = fract(across).sub(0.5).div(u.uRippleWidth).toVar()
    // -f e^(-f^2): one trough and one crest, zero everywhere else.
    const stroke = f.mul(exp(f.mul(f).negate())).mul(2.33)
    const along = mx_noise_float(vec2(p.x.mul(0.2), id.mul(7.31)))
    const ridge = stroke.mul(smoothstep(-0.12, 0.3, along))

    return mix(blotch, ridge, beachAt(u, p)).mul(0.5).add(0.5)
})()

/** 0 on the island's earth, 1 on the lake's sand. */
const beachAt = (u, p) => smoothstep(u.uBeachStartZ, u.uBeachEndZ, p.y).mul(u.uBeachStrength)

/**
 * Bare ground: ochre earth inland, golden sand at the lake. Three close
 * tones cut with a soft edge from the baked `field` (see groundField), a faint
 * texture over them, a few painted pebbles, and a damp band along the water.
 *
 * `field` is null for what has no bake behind it (the sand castle): the base
 * tone alone. `soft` is how much the field changes across a pixel; it widens
 * the cuts with distance so they never alias.
 *
 * Heights are read before the planet curve (positionGeometry): the curved ones
 * move with the player and the damp band would crawl.
 *
 * Three fetches, for the dabs, the grain and the pebbles. The field came with the lawn's tone.
 */
const dirtPalette = (uniforms, field = null, soft = float(0)) => {
    const wp = vertexStage(positionWorld)
    const height = vertexStage(modelWorldMatrix.mul(vec4(positionGeometry, 1)).y)
    return Fn(() => {
        const u = uniforms
        const p = wp.xz
        const beach = beachAt(u, p).toVar()
        const base = mix(u.uEarthMid, u.uSandMid, beach)
        if (!field) return base

        const e = soft.add(u.uGroundEdge)
        const toMid = smoothstep(u.uGroundStop1.sub(e), u.uGroundStop1.add(e), field)
        const toLight = smoothstep(u.uGroundStop2.sub(e), u.uGroundStop2.add(e), field)
        const ground = mix(
            mix(mix(u.uEarthDark, u.uSandDark, beach), base, toMid),
            mix(u.uEarthLight, u.uSandLight, beach), toLight).toVar()

        // A breath of texture over the tones, so large areas are painted, not
        // filled: faint dabs a hand or two across, and close by a fine grain.
        const dist = length(cameraPosition.sub(wp)).toVar()
        const dab = softNoise(vec2(p.x.mul(0.82).sub(p.y.mul(0.57)), p.x.mul(0.57).add(p.y.mul(0.82))).mul(2.4))
        const grain = softNoise(p.mul(32)).x.sub(0.5).mul(falloff(18, 5, dist))
        ground.mulAssign(dab.x.add(dab.y).sub(1).mul(u.uGroundDabs).add(grain.mul(u.uGroundGrain)).add(1))

        // Pebbles: at most one per cell, kept clear of the cell's edge so none
        // is cut. A flat pale blob with a darker underside, like a dab of paint.
        const cellUv = p.mul(u.uPebbleScale).toVar()
        const h = textureNode(hashTexture, floor(cellUv).add(0.5).div(256)).level(0).toVar()
        const size = h.w.mul(0.035).add(0.03)
        const d = fract(cellUv).sub(h.xy.mul(0.7).add(0.15)).div(size)
            .mul(vec2(1, h.x.mul(0.5).add(1))).toVar()
        const there = step(float(1).sub(u.uPebbleAmount), h.z)
            .mul(falloff(26, 14, dist))
        const r = length(d)
        ground.assign(mix(ground, ground.mul(u.uPebbleShade), falloff(1.1, 0.95, length(d.sub(vec2(0.12, 0.35)))).mul(there)))
        ground.assign(mix(ground, mix(ground, mix(u.uPebbleEarth, u.uPebble, beach), 0.8), falloff(1, 0.85, r).mul(there)))

        // Damp ground along the waterline, its upper edge a lazy hand-drawn wave.
        const edge = u.uWetTop.add(sin(p.x.mul(0.85)).mul(0.05)).add(sin(p.x.mul(2.1).add(p.y)).mul(0.03))
        ground.assign(mix(ground, ground.mul(u.uWetTint), falloff(edge, edge.sub(0.05), height)))
        return ground
    })()
}

/**
 * Mask luminance -> how much of the ground is grass. The bake's edge is a blur
 * about half a metre wide; noise the size of a tuft's fingers shifts where it
 * is cut, so the narrow threshold leaves a lobed, tufted border instead of a
 * green haze over the earth. The CPU copies (tufts, footsteps) use the plain threshold.
 */
export const grassMaskAt = (uniforms, luminance) => {
    const w = vertexStage(positionWorld).xz
    const p = vec2(w.x.mul(0.8).sub(w.y.mul(0.6)), w.x.mul(0.6).add(w.y.mul(0.8)))
    const rag = softNoise(p.mul(5)).x.sub(0.5)
    return smoothstep(uniforms.uGrassMaskLow, uniforms.uGrassMaskHigh,
        luminance.add(rag.mul(uniforms.uGrassEdgeRag)))
}

/**
 * Build the floor color node.
 * @param {object} uniforms shared palette/control uniforms
 * @param {object} options
 *   - mode: 'floor' | 'dirt' | 'grass'
 *   - grassMaskTexture: THREE.Texture for the baked grass mask (UV-sampled)
 *   - slabsTexture: THREE.Texture for the tiled slabs overlay
 *   - slabsAttribute: vertex color attribute name ('color' = COLOR_0,
 *     'color_1' = COLOR_1; default 'color')
 *   - slabsChannel: which channel to read from the attribute
 *     ('r' | 'g' | 'b' | 'a' | 'lum'; default 'lum'). If 'a', the attribute
 *     is read as vec4; otherwise as vec3 to maximise compatibility with
 *     glTF COLOR_X primitives that may be exported as either size.
 *   - debugSlabsMask: if true, output the raw slabs mask as the final
 *     color (white where slabs are detected, black elsewhere).
 */
export function createFloorColorNode(uniforms, options = {}) {
    const mode = options.mode || 'floor'
    const slabsAttribute = options.slabsAttribute || 'color'
    const slabsChannel = options.slabsChannel || 'lum'
    const grassMaskTexture = options.grassMaskTexture || null
    const slabsTexture = options.slabsTexture || null
    const debugSlabsMask = options.debugSlabsMask === true
    // { texture, origin: uniform(vec2), invSize: uniform(vec2) } -- the grass
    // palette baked to a texture in world XZ. See Floor._bakeGrassPalette.
    const bakedGrass = options.bakedGrass || null

    // Pure grass: one fetch from the bake instead of four Perlin noises and a
    // colour ramp, on the largest surface on screen.
    // Stored sRGB-encoded in 8 bits so the dark greens do not band, hence the
    // decode. The palette varies over half a metre at its finest and a bake
    // texel is a few centimetres, so filtering it loses nothing visible.
    //
    // Sampled ONCE, before the grass/dirt branch, by the floor below. The
    // bake has mipmaps, and a mipmapped sample needs derivatives, which are
    // only defined in uniform control flow -- Firefox's WGSL enforces that.
    let bakedSample = null
    let field = null        // the bake's alpha: the drawing of the bare ground
    let fieldSoft = null
    // The ground under the lawn is the SHADE between the tufts: the tone, a
    // little darker. Grass.js shades each tuft's base to exactly this value.
    const grassAt = () => (bakedSample ?? grassPalette(uniforms)).mul(uniforms.uGrassGroundShade)

    return Fn(() => {
        if (mode === 'grass') {
            // The borders read the floor's bake too (they lie inside its
            // box): the same texels, so the seam where a hill meets the
            // floor cannot show, and no live noise on the hills.
            if (bakedGrass) {
                const wp = vertexStage(positionWorld)
                const bakeUv = wp.xz.sub(bakedGrass.origin).mul(bakedGrass.invSize)
                return vec4(sRGBTransferEOTF(textureNode(bakedGrass.texture, bakeUv).rgb)
                    .mul(uniforms.uGrassGroundShade), 1.0)
            }
            return vec4(grassPalette(uniforms).mul(uniforms.uGrassGroundShade), 1.0)
        }
        if (mode === 'dirt') {
            return vec4(dirtPalette(uniforms), 1.0)
        }

        // 'floor' mode — grass/dirt blended by baked texture (if provided),
        // then optional slabs overlay.
        let grassMask
        if (grassMaskTexture) {
            const maskTex = textureNode(grassMaskTexture, uv())
            const luminance = maskTex.r.mul(0.299)
                .add(maskTex.g.mul(0.587))
                .add(maskTex.b.mul(0.114))
            grassMask = grassMaskAt(uniforms, luminance)
        } else {
            grassMask = float(1.0)
        }
        grassMask = grassMask.toVar()

        if (bakedGrass) {
            const wp = vertexStage(positionWorld)
            const bakeUv = wp.xz.sub(bakedGrass.origin).mul(bakedGrass.invSize)
            const texel = textureNode(bakedGrass.texture, bakeUv).toVar()
            bakedSample = sRGBTransferEOTF(texel.rgb).toVar()
            field = texel.a
            fieldSoft = fwidth(field).toVar()
        }

        // Only the palette a pixel actually shows.
        //
        // Both used to be computed everywhere and blended by the mask -- two
        // octave stacks of noise for the grass, two voronoi passes for the dirt,
        // on every pixel of the largest surface on
        // screen. But the mask is a smoothstep: past its edges it is exactly
        // 0 or exactly 1, and mix() there returns one input untouched. So
        // pure grass and pure dirt skip the other palette, with output that is
        // bit-identical, and only the thin band where they meet pays for both.
        // Large regions branch the same way, which is the case GPUs handle
        // well.
        const baseColor = vec3(0.0).toVar()
        If(grassMask.greaterThanEqual(1.0), () => {
            baseColor.assign(grassAt())
        }).ElseIf(grassMask.lessThanEqual(0.0), () => {
            baseColor.assign(dirtPalette(uniforms, field, fieldSoft))
        }).Else(() => {
            // A thin shaded line on the earth, where the blades overhang it.
            const lip = smoothstep(0, 0.5, grassMask).mul(uniforms.uGrassEdgeShade).oneMinus()
            baseColor.assign(mix(dirtPalette(uniforms, field, fieldSoft).mul(lip), grassAt(), smoothstep(0.35, 0.9, grassMask)))
        })

        // Slabs overlay — multiply by tiled slabs pattern where attribute > threshold.
        if (slabsTexture) {
            const attrType = slabsChannel === 'a' ? 'vec4' : 'vec3'
            const slabsAttr = attribute(slabsAttribute, attrType)

            let slabsValue
            if (slabsChannel === 'r') slabsValue = slabsAttr.r
            else if (slabsChannel === 'g') slabsValue = slabsAttr.g
            else if (slabsChannel === 'b') slabsValue = slabsAttr.b
            else if (slabsChannel === 'a') slabsValue = slabsAttr.a
            else {
                slabsValue = slabsAttr.r.mul(0.299)
                    .add(slabsAttr.g.mul(0.587))
                    .add(slabsAttr.b.mul(0.114))
            }

            const slabsMask = smoothstep(
                uniforms.uSlabsMaskLow, uniforms.uSlabsMaskHigh, slabsValue
            )

            if (debugSlabsMask) return vec4(vec3(slabsMask), 1.0)

            const wp = vertexStage(positionWorld)
            const slabsUV = wp.xz.mul(uniforms.uSlabsScale)
            const slabsTex = textureNode(slabsTexture, slabsUV)
            const slabsMixed = mix(
                float(1.0),
                slabsTex.r,
                uniforms.uSlabsStrength
            )
            const slabsColor = baseColor.mul(slabsMixed)

            baseColor.assign(mix(baseColor, slabsColor, slabsMask))
        }

        return vec4(baseColor, 1.0)
    })()
}
