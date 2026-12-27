/**
 * The night sky's shapes, built for the sky dome's fragment shader.
 *
 * Everything here is arithmetic: no texture fetches, no loops. A sky pixel
 * finds the ONE cell it falls in, hashes that cell into a handful of random
 * numbers, and evaluates one little signed-distance shape around the cell's
 * star. Two such layers -- a dense one of small stars and a sparse one of big
 * puffy ones -- are the whole star field.
 *
 * WHY A WARPED CUBE AND NOT THE OLD FLATTENED DOME. The old field divided xz
 * by the height, which squashes cells toward the horizon: fine for round dots,
 * wrong for shapes, which came out as slivers. Here the direction is projected
 * onto the face of a cube and each face coordinate is passed through atan, so
 * a cell spans close to the same ANGLE wherever it is on the sphere (about 30%
 * variation, against 5x for the plain cube). Every star is then drawn in its
 * own tangent frame, in radians around its centre, so its shape does not
 * depend on the cell it happens to live in at all -- the grid only decides
 * WHERE stars are, never what they look like.
 *
 * WHY THERE ARE NO SEAMS. A star is kept at least 0.3 of a cell from the cell's
 * edges and its glow is faded out before reaching them, so a pixel never needs
 * to look at the neighbouring cells. The cube faces' edges are cell edges, so
 * the same holds across faces.
 */
import {
    Fn, vec2, vec3, vec4, float, abs, floor, fract, min, max, dot, cross,
    step, atan, tan, sign, clamp, length, pow, exp, smoothstep, mix, sin, cos
} from 'three/tsl'

const QUARTER_PI = Math.PI / 4

/**
 * Hash without sine (Dave Hoskins): four uncorrelated values in [0,1) from a
 * vec4. Float-only and stable on mobile, unlike fract(sin(x) * big).
 */
export const hash44 = Fn(([p_immutable]) => {
    const p4 = fract(vec4(p_immutable).mul(vec4(0.1031, 0.1030, 0.0973, 0.1099))).toVar()
    p4.addAssign(dot(p4, p4.wzxy.add(33.33)))
    return fract(p4.xxyz.add(p4.yzzw).mul(p4.zywx))
}, { p_immutable: 'vec4', return: 'vec4' })

/**
 * Inigo Quilez's exact SDF of a five-pointed star pointing up (+y).
 * `r` is the tip radius, `rf` how far in the notches sit (as a fraction).
 * Subtract a constant from the result to round it -- that is what makes the
 * big stars chubby rather than spiky.
 */
export const sdStar5 = Fn(([p_immutable, r, rf]) => {
    const k1x = 0.809016994375
    const k1y = -0.587785252292
    const p = vec2(p_immutable).toVar()
    p.x.assign(abs(p.x))
    p.subAssign(vec2(k1x, k1y).mul(max(dot(vec2(k1x, k1y), p), 0.0).mul(2.0)))
    p.subAssign(vec2(-k1x, k1y).mul(max(dot(vec2(-k1x, k1y), p), 0.0).mul(2.0)))
    p.x.assign(abs(p.x))
    p.y.subAssign(r)
    const ba = vec2(rf.mul(-k1y), rf.mul(k1x).sub(1.0))
    const h = clamp(dot(p, ba).div(dot(ba, ba)), 0.0, r)
    return length(p.sub(ba.mul(h))).mul(sign(p.y.mul(ba.x).sub(p.x.mul(ba.y))))
}, { p_immutable: 'vec2', r: 'float', rf: 'float', return: 'float' })

/**
 * A four-pointed twinkle (✦): the unit ball of an Lp "norm" with p < 1, whose
 * sides curve inward. 0 on the outline, negative inside, roughly in units of
 * the tip radius. Not an exact distance, but close enough along the body for
 * the antialiasing; the thin tips simply fade, which is what a twinkle does.
 */
export const sdSparkle4 = Fn(([q, k]) => {
    const a = pow(max(abs(q), vec2(1e-5)), vec2(k))
    return pow(a.x.add(a.y), float(1.0).div(k)).sub(1.0)
}, { q: 'vec2', k: 'float', return: 'float' })

/** 2D rotation of `q` by an angle in radians. */
const rotate2 = (q, angle) => {
    const c = cos(angle)
    const s = sin(angle)
    return vec2(q.x.mul(c).sub(q.y.mul(s)), q.x.mul(s).add(q.y.mul(c)))
}

/**
 * Which cell of an N x N warped-cube grid a unit direction falls in, and how
 * to turn a position in that cell back into a direction.
 *
 * Plain node expressions rather than an Fn, because it hands back several
 * values. Face ties (exactly on an edge) resolve to X, then Y; both ends of a
 * lookup use the same selection so they always agree.
 *
 * @param {Node} dir unit vec3
 * @param {Node} n   cells per face edge (float, whole)
 */
export function cubeCell(dir, n) {
    const a = abs(dir)
    const isX = step(a.y, a.x).mul(step(a.z, a.x))
    const isY = float(1.0).sub(isX).mul(step(a.z, a.y))
    const isZ = float(1.0).sub(isX).sub(isY)
    const axes = vec3(isX, isY, isZ)
    const major = dot(a, axes)
    const along = sign(dot(dir, axes))
    const uvRaw = vec2(dir.y, dir.z).mul(isX)
        .add(vec2(dir.x, dir.z).mul(isY))
        .add(vec2(dir.x, dir.y).mul(isZ))
    const face = isX.mul(step(dir.x, 0.0))
        .add(isY.mul(step(dir.y, 0.0).add(2.0)))
        .add(isZ.mul(step(dir.z, 0.0).add(4.0)))

    // atan warp: equal steps of face coordinate are now (nearly) equal angles.
    const warped = atan(uvRaw.div(major)).div(QUARTER_PI)
    const grid = warped.mul(0.5).add(0.5).mul(n)
    const cell = min(floor(grid), n.sub(1.0))

    /** Cell-space position (0..n) back to a unit direction on this face. */
    const toDir = (pos) => {
        const u = tan(pos.div(n).mul(2.0).sub(1.0).mul(QUARTER_PI))
        return vec3(along, u.x, u.y).mul(isX)
            .add(vec3(u.x, along, u.y).mul(isY))
            .add(vec3(u.x, u.y, along).mul(isZ))
            .normalize()
    }

    return { cell, face, toDir }
}

/**
 * Tangent-plane coordinates of `dir` around `center`, in radians, with +y
 * pointing toward `pole`. The epsilon keeps the frame finite when the centre
 * sits exactly on the pole (cross product of parallel vectors is zero).
 */
export function tangentCoords(dir, center, pole) {
    const right = cross(pole, center).add(vec3(1e-5, 0.0, 0.0)).normalize()
    const up = cross(center, right)
    return vec2(dot(dir, right), dot(dir, up))
}

/**
 * The small stars: a dense layer of dots, ✦ twinkles and little five-pointed
 * stars, mostly warm white to pale yellow, each twinkling on its own clock.
 *
 * @returns {Node} vec3 linear colour to ADD to the sky (already masked by
 *          presence, but not by night factor or horizon fade)
 */
export function smallStars({ dir, pole, worldUp, floorDrop, pxAngle, time, cells, fill, size, brightness, twinkle }) {
    const { cell, face, toDir } = cubeCell(dir, cells)
    const h1 = hash44(vec4(cell, face, 17.0))
    const h2 = hash44(vec4(cell, face, 59.0))

    // Centre anywhere in the middle 60% of the cell. That leaves 0.2 of a
    // cell of margin for the star and its glow; with much less jitter than
    // this the grid starts to show through as a lattice.
    const center = toDir(cell.add(0.5).add(h1.yz.sub(0.5).mul(0.6)))
    // Fewer, smaller and dimmer toward the field's floor, all by the star's
    // WORLD elevation over it (its centre), so a star is never cut through by
    // the fade.
    const elevation = dot(center, worldUp).add(floorDrop)
    const thinning = mix(float(0.35), float(1.0),
        smoothstep(float(0.0), float(0.45), elevation))
    // Eased, never a switch: the elevation changes as the field turns, and with
    // a step each star passing its own mark popped in or out at full size.
    const present = smoothstep(float(0.0), float(0.08), fill.mul(thinning).sub(h1.x))
    const lowSize = mix(float(0.55), float(1.0), smoothstep(float(0.0), float(0.30), elevation))
    const lowLevel = smoothstep(float(-0.03), float(0.12), elevation)

    // Type: dot (45%), twinkle (30%), five-pointed (25%).
    const isDot = step(h2.x, 0.45)
    const isStar5 = step(0.75, h2.x)
    const isSparkle = float(1.0).sub(isDot).sub(isStar5)

    // Size in CELLS, then radians. Cubed random: lots of small, a few large.
    const cellAngle = float(Math.PI / 2).div(cells)
    const sizeCells = mix(float(0.03), float(0.06), h1.w).mul(isDot)
        .add(mix(float(0.08), float(0.16), h1.w.mul(h1.w)).mul(isSparkle))
        .add(mix(float(0.08), float(0.14), h1.w.mul(h1.w)).mul(isStar5))

    // Twinkle: each star its own speed and phase. Scale AND brightness, the
    // twinkles more than the rest.
    const wave = sin(time.mul(mix(float(1.1), float(2.6), h2.w)).add(h2.w.mul(43.0)))
    const swing = twinkle.mul(mix(float(0.10), float(0.22), isSparkle))
    const radius = sizeCells.mul(cellAngle).mul(size).mul(wave.mul(swing).add(1.0)).mul(lowSize)
        .mul(mix(float(0.3), float(1.0), present))

    // Gentle random tilt, so they do not all stand to attention.
    const q = rotate2(tangentCoords(dir, center, pole).div(radius), h2.y.sub(0.5).mul(0.7))

    const dDot = length(q).sub(1.0)
    const dSparkle = sdSparkle4(q, float(0.58))
    const dStar5 = sdStar5(q, float(0.9), float(0.5)).sub(0.1)
    const d = dDot.mul(isDot).add(dSparkle.mul(isSparkle)).add(dStar5.mul(isStar5))

    // One pixel, in units of this star's radius. Sub-pixel stars get a wider
    // ramp, which spreads the same energy instead of letting them blink out.
    const aa = pxAngle.div(radius).mul(0.8).max(0.04)
    const body = smoothstep(aa, aa.negate(), d)
    const glow = exp(d.max(0.0).mul(-7.0)).mul(0.2).mul(float(1.0).sub(isDot))
    // Faded to nothing before the cell edge (0.2 of a cell away at worst).
    const edgeFade = smoothstep(float(0.19), float(0.14), length(q).mul(radius).div(cellAngle))

    // Linear values solved back through ACES, so they LAND on screen as warm
    // white (#faf1d6) and pale yellow (#ffeea8). Plain (1, 0.95, 0.8)
    // comes out of the tone mapper as flat grey-white.
    const warmWhite = vec3(1.9, 1.25, 0.5)
    const paleYellow = vec3(2.08, 1.10, 0.14)
    const color = mix(warmWhite, paleYellow, h2.z)
    const level = mix(float(0.45), float(1.0), h1.w).mul(mix(float(1.0), float(0.7), isDot))
        .mul(wave.mul(twinkle).mul(0.25).add(1.0)).mul(lowLevel)

    return color.mul(body.add(glow).mul(edgeFade)).mul(level).mul(brightness).mul(present)
}

/**
 * The big puffy stars: a sparse layer of chubby five-pointed stars with a
 * warm core, an orange rim and a halo, slowly breathing.
 *
 * The halo is drawn HERE rather than left to the bloom, so they glow the same
 * whether or not the bloom pass happens to run this frame; the core goes over
 * 1.0 on top of that, so when it does run it adds a little extra.
 *
 * @returns {Node} vec3 linear colour to ADD to the sky
 */
export function bigStars({ dir, pole, worldUp, floorDrop, pxAngle, time, cells, fill, size, brightness, glowAmount, appear }) {
    const { cell, face, toDir } = cubeCell(dir, cells)
    const h1 = hash44(vec4(cell, face, 101.0))
    const h2 = hash44(vec4(cell, face, 7.0))

    const center = toDir(cell.add(0.5).add(h1.yz.sub(0.5).mul(0.4)))
    // Only from about 10 degrees over the field's floor, judged by the CENTRE's
    // world elevation (the field turns) so none is ever cut by it.
    //
    // They come and go by SIZE, never by fading. A big star at half strength
    // is dim orange added over bright blue, and that reads as a pink-lavender
    // ghost -- which is what every one crossing the horizon band, and every
    // one coming out at dusk, looked like. Shrunk instead, it is always a
    // proper little yellow star, just smaller: it sets, and it pops out.
    const elevation = dot(center, worldUp).add(floorDrop)
    const scale = smoothstep(float(0.12), float(0.24), elevation).mul(appear)
    const present = step(h1.x, fill).mul(step(0.02, scale))

    const breathe = sin(time.mul(mix(float(0.6), float(1.1), h2.x)).add(h2.y.mul(31.0)))
    const radius = size.mul(mix(float(0.75), float(1.25), h1.w)).mul(breathe.mul(0.05).add(1.0))
        .mul(scale.max(0.02))

    const local = tangentCoords(dir, center, pole)
    const q = rotate2(local.div(radius), h2.z.sub(0.5).mul(0.8))
    // Chubby: deep notches (rf 0.62) and a fat rounding.
    const d = sdStar5(q, float(0.78), float(0.62)).sub(0.22)

    const aa = pxAngle.div(radius).mul(0.8).max(0.02)
    const body = smoothstep(aa, aa.negate(), d)

    // Core to rim: pale lemon in the middle, warm yellow, then orange at the
    // edge -- the gradient is what makes them read as soft and lit.
    // Solved back through ACES, and with NO blue at all: anything else
    // comes out of the tone mapper pale peach rather than the reference's
    // butter yellow. On screen: #ffb030 at the edge, #fdd041, #ffe05c, and a
    // small #fff8a0-ish heart (the only part over the bloom threshold).
    const edge = vec3(1.12, 0.28, 0.0)
    const gold = vec3(1.30, 0.49, 0.0)
    const yellow = vec3(1.61, 0.70, 0.0)
    const core = vec3(2.0, 1.45, 0.05)
    const inner = d.negate().max(0.0)
    const bodyColor = mix(
        mix(mix(edge, gold, smoothstep(float(0.0), float(0.07), inner)),
            yellow, smoothstep(float(0.07), float(0.25), inner)),
        core,
        smoothstep(float(0.32), float(0.62), inner))

    // Two-part halo: a tight warm one and a wide faint one. Faded out before
    // the cell edge (0.3 cell = several radii away).
    const out = d.max(0.0)
    // Golden and tight. Wide and orange, added over navy, it read as a pink
    // smudge; the reference's glow hugs the star.
    const halo = vec3(1.12, 0.38, 0.0).mul(exp(out.mul(-6.0)).mul(0.65))
        .add(vec3(1.0, 0.50, 0.04).mul(exp(out.mul(-1.6)).mul(0.06)))
    const cellAngle = float(Math.PI / 2).div(cells)
    const edgeFade = smoothstep(float(0.27), float(0.16), length(local).div(cellAngle))
    const pulse = breathe.mul(0.15).add(0.9)

    return bodyColor.mul(body).mul(brightness)
        .add(halo.mul(glowAmount).mul(pulse).mul(edgeFade).mul(float(1.0).sub(body)))
        .mul(present)
}
