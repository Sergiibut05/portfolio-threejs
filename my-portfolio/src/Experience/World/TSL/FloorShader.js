/**
 * Floor Shader – TSL
 *
 * Replica del material híbrido de Blender que mezcla:
 *   1. **Grass** (tres verdes planos en manchas de ruido Perlin, estilo Petit Planet;
 *      horneado por Floor y compartido con las matas de Grass.js)
 *   2. **Dirt / sand** (Voronoi estilizado, mismos colores que GroundShader)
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
    sin, floor, fract,
    smoothstep, clamp, mix, dot,
    min, max, sqrt, If, sRGBTransferEOTF, mx_noise_float
} from 'three/tsl'

// ── Hash helpers (shared with GroundShader) ─────────────────────────────────
const hash21 = Fn(([p]) => {
    const d = dot(p, vec2(127.1, 311.7))
    return fract(sin(d).mul(43758.5453123))
})

const hash22 = Fn(([p]) => {
    const px = dot(p, vec2(127.1, 311.7))
    const py = dot(p, vec2(269.5, 183.3))
    return vec2(fract(sin(px).mul(43758.5453)), fract(sin(py).mul(43758.5453)))
})

const valueNoise2D = Fn(([p]) => {
    const i = floor(p).toVar()
    const f = fract(p).toVar()
    const u = f.mul(f).mul(float(3.0).sub(f.mul(2.0)))

    const a = hash21(i)
    const b = hash21(i.add(vec2(1.0, 0.0)))
    const c = hash21(i.add(vec2(0.0, 1.0)))
    const d = hash21(i.add(vec2(1.0, 1.0)))

    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y)
})

const voronoiF1 = Fn(([p, smoothness]) => {
    const pi = floor(p).toVar()
    const pf = fract(p).toVar()
    const res = float(8.0).toVar()

    const offsets = [
        vec2(-1, -1), vec2(0, -1), vec2(1, -1),
        vec2(-1, 0), vec2(0, 0), vec2(1, 0),
        vec2(-1, 1), vec2(0, 1), vec2(1, 1)
    ]

    for (const offset of offsets) {
        const point = hash22(pi.add(offset)).toVar()
        const diff = offset.add(point).sub(pf)
        const dist = dot(diff, diff)
        const h = clamp(
            float(0.5).add(float(0.5).mul(res.sub(dist)).div(smoothness)),
            0.0, 1.0
        )
        res.assign(
            mix(res, dist, h).sub(smoothness.mul(h).mul(float(1.0).sub(h)))
        )
    }
    return res
})

const voronoiDistToEdge = Fn(([p]) => {
    const pi = floor(p).toVar()
    const pf = fract(p).toVar()

    const f1 = float(8.0).toVar()
    const f2 = float(8.0).toVar()

    const offsets = [
        vec2(-1, -1), vec2(0, -1), vec2(1, -1),
        vec2(-1, 0), vec2(0, 0), vec2(1, 0),
        vec2(-1, 1), vec2(0, 1), vec2(1, 1)
    ]

    for (const offset of offsets) {
        const point = hash22(pi.add(offset)).toVar()
        const diff = offset.add(point).sub(pf)
        const dist = dot(diff, diff)
        f2.assign(mix(min(dist, f2), f1, dist.lessThan(f1)))
        f1.assign(min(dist, f1))
    }
    return sqrt(f2).sub(sqrt(f1))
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

const dirtPalette = (uniforms) => {
    const wp = vertexStage(positionWorld)
    return Fn(() => {
        const sandUV = wp.xz.mul(uniforms.uSandNoiseScale).toVar()
        const noiseUV = sandUV.mul(5.0)
        const noiseVal = valueNoise2D(noiseUV)
        sandUV.x.addAssign(uniforms.uSandDistortion.mul(noiseVal.mul(2.0).sub(1.0)))
        sandUV.y.addAssign(uniforms.uSandDistortion.mul(noiseVal.mul(2.0).sub(1.0)).mul(0.5))

        const vf1 = voronoiF1(sandUV.mul(uniforms.uSandVoronoiScale), float(0.5))
        const vEdge = voronoiDistToEdge(sandUV.mul(uniforms.uSandVoronoiScale))
        const combinedVoronoi = mix(vf1, vEdge, float(0.3))
        // Beach shift: run the dirt toward sand as the ground goes south.
        // Both ends of the palette are remapped BEFORE the voronoi mix, rather
        // than tinting the result. A multiply can only ever darken, so it could
        // never pull this saturated orange-brown up to pale sand — swapping the
        // palette itself can, and keeps every bit of the voronoi detail because
        // the mix ratio is untouched.
        const beach = smoothstep(uniforms.uBeachStartZ, uniforms.uBeachEndZ, wp.z)
            .mul(uniforms.uBeachStrength)
        const c1 = mix(uniforms.uSandColor1, uniforms.uBeachColor1, beach)
        const c2 = mix(uniforms.uSandColor2, uniforms.uBeachColor2, beach)
        return mix(c1, c2, clamp(combinedVoronoi, 0.0, 1.0))
    })()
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
            grassMask = smoothstep(
                uniforms.uGrassMaskLow, uniforms.uGrassMaskHigh, luminance
            )
        } else {
            grassMask = float(1.0)
        }
        grassMask = grassMask.toVar()

        if (bakedGrass) {
            const wp = vertexStage(positionWorld)
            const bakeUv = wp.xz.sub(bakedGrass.origin).mul(bakedGrass.invSize)
            bakedSample = sRGBTransferEOTF(textureNode(bakedGrass.texture, bakeUv).rgb).toVar()
        }

        // Only the palette a pixel actually shows.
        //
        // Both used to be computed everywhere and blended by the mask -- two
        // octave stacks of noise for the grass, two voronoi passes and a
        // value noise for the dirt, on every pixel of the largest surface on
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
            baseColor.assign(dirtPalette(uniforms))
        }).Else(() => {
            baseColor.assign(mix(dirtPalette(uniforms), grassAt(), grassMask))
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
