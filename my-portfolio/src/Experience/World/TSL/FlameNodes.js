import * as THREE from 'three'
import {
    abs, attribute, cameraPosition, cos, exp, float, floor, fract, fwidth, hash, max, mix, positionWorld,
    sign, sin, smoothstep, varying, vec2, vec3, vec4
} from 'three/tsl'

/**
 * The campfire's flame, after Petit Planet's: a flat yellow mass hugging a
 * teepee of glowing logs, whose top breaks into tongues that stretch, let go
 * and go out in red.
 *
 * Two shells. The body is only drawn on its far side, so the logs always stand
 * in front of the fire, from wherever you look; the heart, paler, is inside the
 * teepee and shows through the gaps.
 *
 * The tongues are apart (tongues()): each one a column that shoots up out of
 * the body, comes away and is used up FROM BELOW, leaving a soft red trail.
 * Every time round it is another one, in another place. As leaves cut out of
 * the shells they joined side by side and came off as a crown, all at once.
 *
 * Nothing here is noise against a threshold: no holes.
 *
 * Flame units: about 1.3 tall, standing on y = 0.
 */

/** r: radius at the foot. body: how high the solid part is between its peaks. */
const SHELLS = [
    { r: 0.345, body: 0.47, far: true },
    { r: 0.19, body: 0.44, far: false }
]
const TOP = 1.5

/** Body, heart, and what a tongue turns into on its way up. No white. */
export const FLAME_COLORS = ['#ffb000', '#ffc93a', '#ff6a08', '#f02408']

const shell = (pos, index, far, around, up) => {
    const first = pos.length / 3
    for (let j = 0; j <= up; j++) for (let i = 0; i <= around; i++) pos.push(i / around * Math.PI * 2, j / up, 0)
    for (let j = 0; j < up; j++) for (let i = 0; i < around; i++) {
        const a = first + j * (around + 1) + i, b = a + 1, c = a + around + 1, d = c + 1
        if (far) index.push(a, b, c, c, b, d)
        else index.push(a, c, b, c, d, b)
    }
}

/** Both shells in one geometry. position: angle, 0..1 up; `shell`: r, body, number. */
export function flameGeometry(around = 40, up = 20) {
    const pos = [], index = [], data = []
    SHELLS.forEach(({ r, body, far }, k) => {
        shell(pos, index, far, around, up)
        while (data.length < pos.length) data.push(r, body, k)
    })
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    g.setAttribute('shell', new THREE.Float32BufferAttribute(data, 3))
    g.setIndex(index)
    return g
}

/** Outline by height, 1 at the foot: full low down, then a column. */
const outline = (h) => exp(h.mul(h).mul(h).mul(-2.6)).mul(0.66).add(0.34)
/** The heart's: shut where the logs cross, so it never covers them. */
const heartOutline = (h) => exp(h.mul(h).mul(-6)).mul(0.9).add(0.1)

const swayAt = (h, t, sway) => vec2(
    h.mul(h).mul(0.07).mul(sin(t.mul(1.9))).add(h.mul(0.03).mul(sin(h.mul(6).sub(t.mul(6))))),
    h.mul(h).mul(0.06).mul(cos(t.mul(1.6))).add(h.mul(0.03).mul(cos(h.mul(6).sub(t.mul(5.4)))))
).mul(sway)

/**
 * @param {Node} shape positionGeometry.xy of flameGeometry()
 * @param {Node} t     seconds, with each fire's own offset
 * @param {object} u   uniforms: colors (4), sway
 * @returns {{position: Node, color: Node, alpha: Node}} position in flame units
 */
export function flame(shape, t, u) {
    const angle = shape.x
    const data = attribute('shell', 'vec3')

    // ── Vertex: swellings that climb, so the sides are never a clean cone.
    const h = shape.y.mul(TOP)
    const swell = sin(angle.mul(2).add(h.mul(7)).sub(t.mul(5))).mul(0.12)
        .add(sin(angle.mul(3).sub(h.mul(10)).add(t.mul(7))).mul(0.085)).add(1)
    const radius = data.x.mul(mix(outline(h), heartOutline(h), data.z)).mul(swell)
    const sway = swayAt(h, t, u.sway)
    const position = vec3(cos(angle).mul(radius).add(sway.x), h, sin(angle).mul(radius).add(sway.y))

    // ── Fragment: one field, over 0 inside the fire.
    const at = varying(vec2(angle, h), 'vFlameAt')
    const k = varying(data.z, 'vFlameShell').round(), y = at.y
    const a = at.x.add(sin(y.mul(8).sub(t.mul(6.5)).add(k)).mul(0.16)).add(k.mul(0.7))

    // Pointed peaks that wander round it; both close after a full turn.
    const peak = (many, pace) => abs(sin(a.mul(many).add(t.mul(pace)))).oneMinus()
    const edge = varying(data.y, 'vFlameBody').add(peak(1.5, 1.1).mul(0.32).add(peak(2.5, -1.7).mul(0.17)).mul(k.mul(-0.6).add(1)))
    // A peak seen edge-on is a hair that flickers: lower it there.
    const look = cameraPosition.sub(positionWorld).xz.normalize()
    const facing = abs(vec2(cos(at.x), sin(at.x)).dot(look))
    const thin = smoothstep(0.1, 0.55, facing).oneMinus().mul(smoothstep(0.55, 0.85, y)).mul(0.5)
    const field = edge.sub(y).sub(thin)

    const own = mix(u.colors[0], u.colors[1], k)
    const rim = smoothstep(0.0, 0.05, field).oneMinus().mul(0.4)
    const color = mix(own, u.colors[2], max(smoothstep(0.84, 1.15, y), rim))
    const alpha = field.div(fwidth(field).max(1e-4)).add(0.5).clamp(0, 1)
    return { position, color, alpha }
}

// ───────────────────────────────────────────────────────────── Tongues ──

/** From: how high it is born and its tail; to: how high it gets; out: how far
 *  from the axis; wide: half its width; pace: lives per second. */
const TONGUES = [
    { from: 0.62, tail: 0.34, to: 1.34, out: 0.13, wide: 0.105, pace: 1.05 },
    { from: 0.60, tail: 0.34, to: 1.24, out: 0.15, wide: 0.088, pace: 1.25 },
    { from: 0.62, tail: 0.36, to: 1.42, out: 0.09, wide: 0.092, pace: 0.95 },
    { from: 0.60, tail: 0.34, to: 1.18, out: 0.16, wide: 0.080, pace: 1.40 },
    { from: 0.62, tail: 0.36, to: 1.28, out: 0.11, wide: 0.098, pace: 1.15 },
    // Low ones that lick up the sides.
    { from: 0.34, tail: 0.10, to: 0.92, out: 0.25, wide: 0.075, pace: 1.20 },
    { from: 0.36, tail: 0.10, to: 1.00, out: 0.23, wide: 0.085, pace: 1.00 },
    { from: 0.34, tail: 0.10, to: 0.86, out: 0.26, wide: 0.070, pace: 1.35 }
]
const CARD = 0.34           // half the width of a tongue's card

/** One card each. position: -1..1, 0..1; `born`: from, tail, to, out; `kind`: wide, pace, number. */
export function tongueGeometry() {
    const pos = [], born = [], kind = [], index = []
    TONGUES.forEach((g, n) => {
        for (const [x, y] of [[-1, 0], [1, 0], [-1, 1], [1, 1]]) {
            pos.push(x, y, 0)
            born.push(g.from, g.tail, g.to, g.out)
            kind.push(g.wide, g.pace, n)
        }
        index.push(n * 4, n * 4 + 1, n * 4 + 2, n * 4 + 2, n * 4 + 1, n * 4 + 3)
    })
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    g.setAttribute('born', new THREE.Float32BufferAttribute(born, 4))
    g.setAttribute('kind', new THREE.Float32BufferAttribute(kind, 3))
    g.setIndex(index)
    return g
}

/**
 * @param {Node} shape positionGeometry.xy of tongueGeometry()
 * @param {Node} spot  the foot of the fire, in the world
 * @param {Node} t     seconds, with each fire's own offset
 * @param {object} u   uniforms: colors (4), sway
 * @param {boolean} trail the soft red one, instead of the flame itself
 */
export function tongues(shape, spot, t, u, trail = false) {
    const born = attribute('born', 'vec4'), kind = attribute('kind', 'vec3')

    // ── Vertex: which life this is, and how far into it.
    const lives = t.mul(kind.y).add(fract(kind.z.mul(0.618)))
    const age = fract(lives)
    const dice = floor(lives).mul(13).add(kind.z)
    const r1 = hash(dice.add(11)), r2 = hash(dice.add(317)), r3 = hash(dice.add(723))

    // Up fast and slowing; the tail holds on to the body, then catches up.
    const reach = mix(born.z.mul(0.86), born.z.mul(1.08), r2)
    const top = mix(born.x, reach, age.oneMinus().pow(2).oneMinus())
    const tail = mix(born.y, top, smoothstep(0.22, 1, age))
    const long = top.sub(tail)
    const wide = kind.x.mul(mix(0.8, 1.15, r3)).mul(smoothstep(0, 0.2, age)).mul(age.mul(age).mul(0.45).oneMinus())
        .mul(smoothstep(0, 0.28, long))
    // Blunt foot and sharp tip while it holds on; a thinning tail once it is loose.
    const loose = smoothstep(0.2, 0.7, age)
    const foot = mix(0.28, 0.85, loose), tip = mix(0.9, 0.62, loose)
    const peak = foot.div(foot.add(tip))
    const norm = peak.pow(foot).mul(peak.oneMinus().pow(tip)).reciprocal()

    // Where it stands: round the axis as seen from here, but all of them just
    // behind it, so the logs go in front. Each card a hair nearer than the one
    // before: drawn in that order, their soft edges blend instead of leaving a
    // dotted line where two overlap.
    const away = spot.sub(cameraPosition).xz.normalize()
    const turn = r1.mul(Math.PI * 2)
    const aside = cos(turn).mul(away.y.negate()).add(sin(turn).mul(away.x)).mul(born.w)
    const foothold = vec2(away.y.negate(), away.x).mul(aside).add(away.mul(kind.z.mul(-0.006).add(0.13)))
    const y0 = shape.y.mul(1.9)
    const sway = swayAt(y0, t, u.sway)
    const position = vec3(
        foothold.x.add(away.y.negate().mul(shape.x).mul(CARD)).add(sway.x), y0,
        foothold.y.add(away.x.mul(shape.x).mul(CARD)).add(sway.y))

    // ── Fragment.
    const at = varying(vec2(shape.x.mul(CARD), y0), 'vTongueAt')
    const span = varying(vec4(tail, long.max(1e-3), wide, norm), 'vTongueSpan')
    const form = varying(vec4(foot, tip, r1.mul(40), age), 'vTongueForm')
    const y = at.y, seed = form.z
    const bend = sin(y.mul(6).sub(t.mul(9)).add(seed)).mul(0.035).add(sin(y.mul(11).sub(t.mul(13)).add(seed)).mul(0.014))
        .mul(smoothstep(0.4, 1.1, y))
    const x = at.x.sub(bend)
    const lift = trail ? 0.07 : 0
    const s = y.sub(span.x).sub(lift).div(span.y.add(lift * 0.6)).clamp(1e-3, 0.999)
    const outlineHere = s.pow(form.x).mul(s.oneMinus().pow(form.y)).mul(span.w)
    // Torn a little, each side on its own, and more the higher it is.
    const edge = sign(x).mul(1.9).add(seed)
    const torn = sin(y.mul(27).sub(t.mul(17)).add(edge)).mul(0.13).add(sin(y.mul(49).sub(t.mul(27)).add(edge.mul(2))).mul(0.08))
        .mul(smoothstep(0.5, 1.1, y)).add(1)
    const field = outlineHere.mul(span.z).mul(torn).sub(abs(x))
        .sub(max(span.x.add(lift).sub(y), 0)).sub(max(y.sub(span.x).sub(span.y).sub(lift * 1.6), 0))

    if (trail) {
        const soft = mix(float(0.035), float(0.065), smoothstep(0.7, 1.4, y))
        const q = max(field.negate().add(0.012), 0).div(soft)
        const alpha = exp(q.mul(q).negate()).mul(smoothstep(0.62, 1.05, y)).mul(smoothstep(1.22, 1.66, y).oneMinus())
            .mul(smoothstep(0, 0.05, span.z)).mul(smoothstep(0.24, 0.33, abs(at.x)).oneMinus())
        return { position, alpha }
    }
    const warm = smoothstep(0.98, 1.24, y).max(smoothstep(0.55, 0.95, form.w).mul(0.75))
    const red = smoothstep(1.16, 1.42, y)
    // Only against the air: over the body it would draw the tongue's outline.
    const rim = smoothstep(0, 0.02, field).oneMinus().mul(0.3).mul(smoothstep(0.86, 1.02, y))
    const color = mix(mix(u.colors[0], u.colors[2], max(warm, rim)), u.colors[3], red)
    // The tip has no edge of its own: it goes out into its trail.
    const alpha = field.div(fwidth(field).max(1e-4)).add(0.5).clamp(0, 1)
        .mul(smoothstep(1.14, 1.46, y).oneMinus())
    return { position, color, alpha }
}

/**
 * The glow, on a card that turns about the vertical: red, strongest right
 * behind the fire and gone before the stones, which it would cut in two.
 * @param {Node} shape positionGeometry.xy: -1..1, 0..1
 * @param {Node} spot  the foot of the fire, in the world
 */
export function aura(shape, spot) {
    const away = spot.sub(cameraPosition).xz.normalize()
    const h = shape.y.mul(1.9).sub(0.1)
    const position = vec3(
        away.y.negate().mul(shape.x).mul(0.72).add(away.x.mul(0.2)), h,
        away.x.mul(shape.x).mul(0.72).add(away.y.mul(0.2)))
    const at = varying(vec2(shape.x.mul(0.72), h), 'vAuraAt')
    const wide = outline(at.y.mul(0.8)).mul(0.2).add(0.14)
    const q = at.x.div(wide)
    const side = smoothstep(0.35, 0.72, abs(at.x)).oneMinus()
    const alpha = exp(q.mul(q).mul(-0.55)).mul(side).mul(smoothstep(-0.1, 0.35, at.y)).mul(smoothstep(0.55, 1.5, at.y).oneMinus())
    return { position, alpha }
}
