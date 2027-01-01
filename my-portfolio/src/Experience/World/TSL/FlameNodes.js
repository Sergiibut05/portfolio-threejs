import * as THREE from 'three'
import {
    abs, attribute, cameraPosition, cos, exp, float, floor, fract, log, max, mix, mod,
    sin, smoothstep, varying, vec2, vec3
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
 * A tongue is a leaf with a life: born inside the body, it climbs, thins and
 * ends. Body and leaves are joined by a smooth maximum, so they part with a
 * neck. Nothing here is noise against a threshold: no holes.
 *
 * Flame units: about 1.3 tall, standing on y = 0.
 */

/** r: radius at the foot. body: how high the solid part is between its peaks. */
const SHELLS = [
    { r: 0.345, body: 0.47, far: true },
    { r: 0.19, body: 0.72, far: false }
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
/** The heart's: shut where the logs cross, so it never covers them, and open again between their ends. */
const heartOutline = (h) => exp(h.mul(h).mul(-6)).mul(0.9).add(0.1).add(smoothstep(0.7, 0.92, h).mul(0.34))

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

    // Whole numbers picked by a golden ratio: a sin() hash of an interpolated
    // value is not the same in every pixel of one tongue.
    const leaf = (x, many, salt, rate) => {
        const p = x.div(Math.PI * 2).mul(many)
        const id = mod(floor(p), many).add(k.mul(9)).add(salt)
        const pace = fract(id.mul(0.7549)).mul(0.35).add(0.85).mul(rate)
        const age = fract(t.mul(pace).add(fract(id.mul(0.618))))
        const half = mix(float(0.36), float(0.1), age)
        const q = y.sub(mix(float(0.42), float(1.26), age)).div(half)
        // Round below and pointed above.
        const wide = q.add(1).max(0).sqrt().mul(q.oneMinus().max(0)).mul(0.92)
        return wide.mul(mix(float(0.95), float(0.5), age)).sub(abs(fract(p).sub(0.5)).mul(2))
            .sub(max(abs(q).sub(1), 0))
    }
    // Pointed peaks that wander round it; both close after a full turn.
    const peak = (many, pace) => abs(sin(a.mul(many).add(t.mul(pace)))).oneMinus()
    const edge = varying(data.y, 'vFlameBody').add(peak(1.5, 1.1).mul(0.32)).add(peak(2.5, -1.7).mul(0.17))
    const body = edge.sub(y).mul(3.2).min(1)
    const first = leaf(a, 4, 0, 1.0), second = leaf(a.add(0.6), 3, 5, 0.75)
    // Smooth maximum: what joins a tongue to the body while it pulls away.
    const S = 9
    const field = log(exp(body.mul(S)).add(exp(first.mul(S))).add(exp(second.mul(S)))).div(S)

    const warm = smoothstep(0.78, 1.06, y), red = smoothstep(1.0, 1.28, y)
    const own = mix(u.colors[0], u.colors[1], k)
    const rim = smoothstep(0.02, 0.2, field).oneMinus().mul(0.45)
    const color = mix(mix(own, u.colors[2], max(warm, rim)), u.colors[3], red)
    const alpha = smoothstep(0.02, 0.1, field).mul(mix(float(1), float(0.6), red))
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
