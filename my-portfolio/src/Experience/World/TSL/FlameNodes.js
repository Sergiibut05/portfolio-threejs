import * as THREE from 'three'
import {
    abs, attribute, cameraPosition, cos, exp, float, floor, fract, fwidth, hash, length, max, mix, positionWorld,
    sign, sin, smoothstep, varying, vec2, vec3, vec4
} from 'three/tsl'

/**
 * The campfire's flame, after Petit Planet's: a flat yellow fire hugging a
 * teepee of glowing logs, whose top stretches into tongues that go out in red.
 *
 * Theirs is boxed in by logs; ours is open, with the whole fire in sight. So
 * the outside keeps still -- a flat shape that dances reads as a sticker -- and
 * what moves is the inside and the top:
 *
 *   flame(): two shells. The body is only drawn on its far side, so the logs
 *     always stand in front of the fire, from wherever you look; the heart,
 *     paler, is inside the teepee and shows through the gaps.
 *   crown(): the top. The body's own outline carried on to a point, and the
 *     tongues that climb out of it, all ONE shape (smooth maximum), on a card.
 *     As pieces of their own you saw the cut between them and the rest.
 *
 * Nothing here is noise against a threshold: no holes.
 *
 * Flame units: about 1.3 tall, standing on y = 0.
 */

/** heart: its radius at the foot and how high it gets. */
const HEART = { r: 0.19, top: 0.62 }
const BODY_TOP = 0.74       // over this it is all the crown's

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

/** Both shells in one geometry. position: angle, 0..1 up; `shell`: 0 body, 1 heart. */
export function flameGeometry(around = 40, up = 16) {
    const pos = [], index = [], data = []
    for (const [k, far] of [[0, true], [1, false]]) {
        shell(pos, index, far, around, up)
        while (data.length < pos.length / 3) data.push(k)
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    g.setAttribute('shell', new THREE.Float32BufferAttribute(data, 1))
    g.setIndex(index)
    return g
}

/** Half the width of the fire at each height: tucked in among the coals, full
 *  just over them, then up along the logs. The body and the crown share it. */
const outline = (h) => exp(h.mul(h).mul(-2.7)).mul(0.225).add(0.125).mul(mix(0.74, 1, smoothstep(0, 0.17, h)))
/** The heart's: shut where the logs cross, so it never covers them. */
const heartOutline = (h) => exp(h.mul(h).mul(-6)).mul(0.9).add(0.1)

const swayAt = (h, t, sway) => vec2(
    h.mul(h).mul(0.07).mul(sin(t.mul(1.9))).add(h.mul(h).mul(0.03).mul(sin(h.mul(6).sub(t.mul(6))))),
    h.mul(h).mul(0.06).mul(cos(t.mul(1.6))).add(h.mul(h).mul(0.03).mul(cos(h.mul(6).sub(t.mul(5.4)))))
).mul(sway)

/**
 * @param {Node} shape positionGeometry.xy of flameGeometry()
 * @param {Node} t     seconds, with each fire's own offset
 * @param {object} u   uniforms: colors (4), sway
 * @returns {{position: Node, color: Node, alpha: Node}} position in flame units
 */
export function flame(shape, t, u) {
    const angle = shape.x, k = attribute('shell', 'float')

    // ── Vertex: still below, and hardly breathing above.
    const h = shape.y.mul(mix(float(BODY_TOP), float(HEART.top), k))
    const swell = sin(angle.mul(2).add(h.mul(8)).sub(t.mul(5))).mul(0.05)
        .mul(smoothstep(0.15, 0.4, h)).mul(smoothstep(0.42, 0.62, h).oneMinus()).add(1)
    // Its rim tucks in behind the crown's outline: flush with it, it showed as
    // a step on each side.
    const radius = mix(outline(h).sub(smoothstep(0.6, BODY_TOP, h).mul(0.05)), heartOutline(h).mul(HEART.r), k).mul(swell)
    const sway = swayAt(h, t, u.sway)
    const position = vec3(cos(angle).mul(radius).add(sway.x), h, sin(angle).mul(radius).add(sway.y))

    // ── Fragment.
    const at = varying(vec2(angle, h), 'vFlameAt'), y = at.y
    const heart = varying(k, 'vFlameShell')
    const look = cameraPosition.sub(positionWorld).xz.normalize()
    const side = vec2(cos(at.x), sin(at.x)).dot(look), facing = abs(side)
    // Deeper towards the outline: it is what gives a flat yellow some body.
    // Not at the top, where the crown takes over.
    const turned = smoothstep(0.05, 0.62, facing).oneMinus().mul(0.5)
    // Licks that climb inside it, pointed, in two close tones.
    const lick = smoothstep(-0.1, 0.75, sin(y.mul(10).sub(t.mul(6.5)).add(sin(at.x.mul(4)).mul(1.5)).add(sin(at.x.mul(7).add(1)).mul(0.7)))).mul(0.2)
    const low = smoothstep(0.02, 0.24, y).oneMinus().mul(0.55)
    const deep = max(max(turned, lick), low).mul(smoothstep(0.42, 0.7, y).oneMinus())
    const color = mix(mix(u.colors[0], u.colors[2], deep), u.colors[1], heart.mul(low.oneMinus()))
    // From high up the foot's near side faces away too: a ring on the ground.
    const alpha = smoothstep(0, 0.07, y).mul(smoothstep(0.08, 0.3, side).mul(heart.oneMinus()).oneMinus())
    return { position, color, alpha }
}

// ─────────────────────────────────────────────────────────────── Crown ──

/** to: how high it gets; aside: how far from the axis; wide: half its width; pace: lives per second. */
const TONGUES = [
    { to: 1.44, aside: 0.070, wide: 0.072, pace: 0.95 },
    { to: 1.30, aside: 0.115, wide: 0.058, pace: 1.20 },
    { to: 1.38, aside: 0.095, wide: 0.066, pace: 1.05 },
    { to: 1.24, aside: 0.130, wide: 0.054, pace: 1.35 },
    { to: 1.34, aside: 0.080, wide: 0.062, pace: 1.15 }
]
const CARD = { wide: 0.34, from: 0.5, to: 1.85 }

/** position: -1..1 across, 0..1 up, in strips so that it can bend. */
export const crownGeometry = () => new THREE.PlaneGeometry(2, 1, 1, 14).translate(0, 0.5, 0)

/**
 * @param {Node} shape positionGeometry.xy of crownGeometry()
 * @param {Node} spot  the foot of the fire, in the world
 * @param {Node} t     seconds, with each fire's own offset
 * @param {object} u   uniforms: colors (4), sway
 * @param {boolean} trail the soft red one over it, instead of the flame itself
 */
export function crown(shape, spot, t, u, trail = false) {
    // ── Vertex: a card turned about the vertical, just behind the axis, so
    // that the ends of the logs are in front.
    const look = spot.add(vec3(0, 0.66, 0)).sub(cameraPosition)
    const away = look.xz.normalize()
    const right = vec2(away.y.negate(), away.x)
    // Being behind, from above it is seen higher than it is: lowered by as
    // much, or its outline does not meet the body's.
    const drop = look.y.negate().div(length(look.xz).max(0.1)).clamp(-0.5, 1.5).mul(0.13)
    const h = mix(float(CARD.from), float(CARD.to), shape.y)
    const sway = swayAt(h, t, u.sway)
    const flat = right.mul(shape.x).mul(CARD.wide).add(away.mul(0.13)).add(sway)
    const position = vec3(flat.x, h.sub(drop), flat.y)

    // ── Fragment: one field, half its width minus the distance to its middle.
    const at = varying(vec2(shape.x.mul(CARD.wide), h), 'vCrownAt')
    const lift = trail ? 0.07 : 0
    const y = at.y.sub(lift)
    const wave = (k) => sin(y.mul(7).sub(t.mul(8)).add(k)).mul(0.026).add(sin(y.mul(13).sub(t.mul(13)).add(k * 2)).mul(0.01))
        .mul(smoothstep(0.75, 1.2, y))
    // What the body carries on into: to a point that rises and falls.
    const tip = sin(t.mul(2.7)).mul(0.05).add(sin(t.mul(4.3)).mul(0.04)).add(0.4)
    const q = y.sub(0.74).div(tip).clamp(1e-3, 1)
    // Tucked in at its foot, so that it comes out from inside the body.
    let field = outline(y).mul(1.04).sub(max(float(0.6).sub(y), 0).mul(0.8)).mul(q.pow(1.5).oneMinus()).sub(abs(at.x.sub(wave(0)))).sub(max(y.sub(0.74).sub(tip), 0))

    TONGUES.forEach((g, n) => {
        // Which life this is, and how far into it. Another one every time.
        const lives = t.mul(g.pace).add((n * 0.618) % 1)
        const age = fract(lives), dice = floor(lives).mul(13).add(n)
        const top = mix(float(0.86), hash(dice.add(317)).mul(0.2).add(0.88).mul(g.to), age.oneMinus().mul(age.oneMinus()).oneMinus())
        // The foot holds on to the fire, then catches up: used up from below.
        const foot = mix(float(0.66), top, smoothstep(0.34, 1, age).mul(0.8))
        const long = top.sub(foot)
        // Spent before it is a piece on its own. Under zero it sinks out of
        // sight whole: thinning to nothing, it ended as a loose hair.
        const spent = smoothstep(0.42, 0.74, age)
        const wide = hash(dice.add(723)).mul(0.4).add(0.8).mul(g.wide).mul(smoothstep(0, 0.25, age)).mul(smoothstep(0, 0.3, long))
            .mul(spent.oneMinus()).sub(spent.mul(0.07))
        const aside = hash(dice.add(11)).mul(2).sub(1).mul(g.aside)
        const life = varying(vec4(foot, long.max(1e-3), wide, aside), `vTongue${n}`)
        const loose = smoothstep(0.1, 0.42, life.x.sub(0.66))
        const s = y.sub(life.x).div(life.y).clamp(0, 1)
        // Blunt foot and sharp tip while it holds; a thinning tail once loose.
        const held = s.sqrt().mul(s.oneMinus()).mul(2.6), freed = s.mul(s.oneMinus()).mul(4)
        const one = mix(held, freed, loose).mul(life.z.max(0)).add(life.z.min(0)).sub(abs(at.x.sub(life.w).sub(wave(n + 1))))
            .sub(max(life.x.sub(y), 0)).sub(max(y.sub(life.x).sub(life.y), 0))
        // Smooth maximum: they grow out of the fire and leave it with a neck.
        const near = max(float(0.045).sub(abs(field.sub(one))), 0)
        field = max(field, one).add(near.mul(near).mul(1 / 0.18))
    })

    if (trail) {
        const soft = mix(float(0.025), float(0.045), smoothstep(0.8, 1.35, y))
        const d = max(field.negate().add(0.01), 0).div(soft)
        const alpha = exp(d.mul(d).negate()).mul(smoothstep(0.8, 1.12, y)).mul(smoothstep(1.15, 1.6, y).oneMinus())
            .mul(smoothstep(0.24, 0.33, abs(at.x)).oneMinus())
        return { position, alpha }
    }
    // The same yellow as the body where they meet, and redder as it climbs and
    // towards its edge.
    const rim = smoothstep(0, 0.05, field).oneMinus().mul(0.5).mul(smoothstep(0.84, 1.0, y))
    const warm = smoothstep(0.98, 1.3, y)
    const color = mix(mix(u.colors[0], u.colors[2], max(warm, rim)), u.colors[3], smoothstep(1.12, 1.42, y))
    // A clean edge below that softens on the way up: it goes out, it is not cut.
    const blur = smoothstep(1.0, 1.35, y).mul(0.016).add(fwidth(field).mul(0.7).max(1e-4))
    const alpha = smoothstep(blur.negate(), blur, field).mul(smoothstep(1.16, 1.5, y).oneMinus())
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
    const wide = outline(at.y.mul(0.8)).mul(0.6).add(0.14)
    const q = at.x.div(wide)
    const side = smoothstep(0.35, 0.72, abs(at.x)).oneMinus()
    const alpha = exp(q.mul(q).mul(-0.55)).mul(side).mul(smoothstep(-0.1, 0.35, at.y)).mul(smoothstep(0.55, 1.5, at.y).oneMinus())
    return { position, alpha }
}
