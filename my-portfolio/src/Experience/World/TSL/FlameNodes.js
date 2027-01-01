import * as THREE from 'three'
import {
    abs, attribute, cameraPosition, float, floor, fract, max, mix, mod, positionWorld,
    sin, cos, smoothstep, varying, vec2, vec3
} from 'three/tsl'

/**
 * The campfire's flame: sheets of fire one inside another, each a closed curtain
 * round the logs whose top edge is cut into tongues that race upwards.
 *
 * The two outer sheets are only drawn on their far side, behind everything,
 * and the inner ones on their near side: so there is red behind, yellow in the
 * middle and tongues crossing in front, and it changes as you walk round it.
 *
 * The edge of a sheet is a HEIGHT for each direction, never noise against a
 * threshold, so no sheet can have a hole in it (an eaten flame reads as an
 * empty egg shell). Tried before, and out: that shell, solid 3D drops (they
 * looked like plastic), and a drawing on a card facing the camera (a sticker).
 *
 * Flame units: about 1 tall, standing on y = 0.
 */

/** From the back to the front, which is the order they are drawn in.
 *  r, h: radius and height. far: its far side. from, to: colour at the edge and inside. */
const SHEETS = [
    { r: 0.30, h: 0.98, far: true, from: 0, to: 1, alpha: 0.96 },
    { r: 0.23, h: 1.12, far: true, from: 0, to: 2, alpha: 1 },
    { r: 0.15, h: 1.04, far: false, from: 1, to: 3, alpha: 1 },
    { r: 0.22, h: 0.70, far: false, from: 1, to: 2, alpha: 0.96 },
    { r: 0.26, h: 0.44, far: false, from: 2, to: 3, alpha: 0.94 }
]

/** Where they would all close. */
const TOP = 1.14

/** Edge to heart, on screen after ACES: red, orange, amber, yellow. No white. */
export const FLAME_COLORS = ['#e6300a', '#ff5c0d', '#ff8712', '#ffb329']

/** All the sheets in one geometry. position: angle, 0..1 up; `sheet`: r, h, alpha, number. */
export function flameGeometry(around = 48, up = 18) {
    const pos = [], sheet = [], ramp = [], index = []
    SHEETS.forEach(({ r, h, far, from, to, alpha }, k) => {
        const first = pos.length / 3
        for (let j = 0; j <= up; j++) for (let i = 0; i <= around; i++) {
            pos.push(i / around * Math.PI * 2, j / up, 0)
            sheet.push(r, h, alpha, k)
            ramp.push(from, to)
        }
        for (let j = 0; j < up; j++) for (let i = 0; i < around; i++) {
            const a = first + j * (around + 1) + i, b = a + 1, c = a + around + 1, d = c + 1
            if (far) index.push(a, b, c, c, b, d)
            else index.push(a, c, b, c, d, b)
        }
    })
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    g.setAttribute('sheet', new THREE.Float32BufferAttribute(sheet, 4))
    g.setAttribute('ramp', new THREE.Float32BufferAttribute(ramp, 2))
    g.setIndex(index)
    return g
}

/**
 * @param {Node} shape positionGeometry.xy of flameGeometry()
 * @param {Node} t     seconds, with each fire's own offset
 * @param {object} u   uniforms: colors (4), sway
 * @returns {{position: Node, color: Node, alpha: Node}} position in flame units
 */
export function flame(shape, t, u) {
    const angle = shape.x, v = shape.y
    const sheet = attribute('sheet', 'vec4'), ramp = attribute('ramp', 'vec2')

    // ── Vertex: wide among the coals, a belly low down, closing towards the
    // top. The outline goes by HEIGHT, the same one for every sheet, and so
    // does the sway: each stays inside the next, and none cuts another's tongues.
    const h = v.mul(sheet.y)
    const f = h.div(TOP)
    const radius = sheet.x.mul(f.mul(0.95).sub(f.mul(f).mul(1.76)).add(0.86))
    const swayX = h.mul(h).mul(0.12).mul(sin(t.mul(2))).add(h.mul(0.065).mul(sin(h.mul(5).sub(t.mul(5.5))))).mul(u.sway)
    const swayZ = h.mul(h).mul(0.09).mul(cos(t.mul(1.7))).add(h.mul(0.065).mul(cos(h.mul(5).sub(t.mul(5))))).mul(u.sway)
    const position = vec3(cos(angle).mul(radius).add(swayX), h, sin(angle).mul(radius).add(swayZ))

    // ── Fragment: how high the sheet reaches in this direction.
    const at = varying(vec3(angle, v, h), 'vFlameAt')
    const k = varying(sheet.w, 'vFlameSheet').round()
    const seed = k.mul(1.37)
    // Tongues lean as they rise, and the lean travels up with them.
    const a = at.x.add(at.y.mul(0.55).mul(sin(t.mul(0.9).add(seed))))
        .add(sin(at.y.mul(9).sub(t.mul(7)).add(seed)).mul(0.15))
    // Whole numbers picked by a golden ratio: a sin() hash of an interpolated
    // value is not the same in every pixel of one tongue.
    const tongues = (x, many, salt) => {
        const p = x.div(Math.PI * 2).mul(many).add(seed)
        const id = mod(floor(p), many).add(k.mul(7)).add(salt)
        const beat = sin(t.mul(fract(id.mul(0.7549)).mul(1.8).add(3)).add(fract(id.mul(0.618)).mul(Math.PI * 2)))
        return abs(fract(p).sub(0.5)).mul(2).max(1e-4).pow(1.25).oneMinus().mul(beat.mul(0.27).add(0.73))
    }
    const reach = max(tongues(a, 5, 0), tongues(a.add(0.5), 7, 3).mul(0.86)).mul(0.68).add(0.3)
    const inside = reach.sub(at.y)

    const shade = (i) => {
        let c = u.colors[0]
        for (let n = 1; n < 4; n++) c = mix(c, u.colors[n], i.sub(n - 1).clamp(0, 1))
        return c
    }
    const from = varying(shade(ramp.x), 'vFlameFrom'), to = varying(shade(ramp.y), 'vFlameTo')
    const color = mix(from, to, smoothstep(0.02, 0.34, inside))

    const out = vec2(cos(at.x), sin(at.x))
    const look = cameraPosition.sub(positionWorld).xz.normalize()
    // Seen edge-on a sheet is a hair: let it go before that.
    const facing = smoothstep(0.06, 0.38, abs(out.dot(look)))
    const alpha = smoothstep(0, 0.05, inside).mul(varying(sheet.z, 'vFlameAlpha'))
        .mul(smoothstep(0.0, 0.34, at.z)).mul(facing)
    return { position, color, alpha }
}
