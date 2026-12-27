/**
 * The way into the world: a frisbee runs a vine around the name, the dog
 * catches it, and throws it at the camera, where it opens onto the island.
 *
 * Everything here is a function of one number, the time in seconds: `draw(t)`
 * keeps no state between frames, so any frame can be drawn on its own. The
 * one thing that is not fixed is WHEN the dog throws. He sits with the disc in
 * his mouth until `release(t)`, which is how the animation covers a load of
 * any length without looking like it is waiting for one. `hold(t)` brings the
 * whole drawing gently to a stop first, for work that would freeze it.
 *
 * Units: the composition lives in its own space (about 1600 x 1050, origin in
 * the middle) and `resize` decides how many pixels one unit is.
 */
import { GLYPHS, LETTERS } from './letters.js'

const PAPER = '#fbf4e2', INK = [29, 66, 50]
const GREEN = '#1d4232', RED = '#e8432f', RED_DARK = '#b92d20', ORANGE = '#f58a28', LIGHT = '#ffd9a8'
const VINE = '#4e9148', VINE_DARK = '#2f7047'
// [lit half, shaded half]
const LEAF_TONES = [['#93c754', '#74ab41'], ['#5aa552', '#458a45'], ['#37804f', '#2a683f'], ['#c3d84f', '#a5bd3a']]

const { sin, cos, min, max, abs, exp, hypot, atan2, sqrt, sign, floor, ceil, PI } = Math
const TAU = PI * 2
const clamp = (x, a = 0, b = 1) => min(b, max(a, x))
const lerp = (a, b, k) => a + (b - a) * k
const smooth = (a, b, x) => { x = clamp((x - a) / (b - a)); return x * x * (3 - 2 * x) }
const spring = (t, freq = 17, damp = 7) => t <= 0 ? 0 : 1 - exp(-damp * t) * cos(freq * t)
const easeOut = (x, p = 3) => 1 - (1 - clamp(x)) ** p
const bezier = (a, b, c, d, k) => [0, 1].map((i) => (1 - k) ** 3 * a[i] + 3 * (1 - k) ** 2 * k * b[i] + 3 * (1 - k) * k * k * c[i] + k ** 3 * d[i])

/** Seconds. Everything after the catch hangs off release(). */
const FLY_FROM = 0.3, FLY_TO = 1.72, PEEK = 2.0, CATCH = 2.72
const NEVER = 1e6
/** When the disc appears again, on its way to him. */
export const RETURN = CATCH - 0.5
/** From here on he is just holding it. */
const REST = CATCH + 0.55
/** The catch has died away by CALM + SETTLE: the soonest everything can be still. */
const CALM = CATCH + 0.72, SETTLE = 0.4
const WINDUP = 0.22
/** Seconds after the throw: the disc fills the screen / the last ring is out. */
export const COVERED = 0.46, OPENED = 1.14

const NAME_SCALE = 0.91, NAME_Y = 62   // name and dog, inside the vine
const CENTRE_Y = -20
const FONT_SIZE = 384
const DOG = { x: -92, y: -168, scale: 1.06 }
const MOUTH = [DOG.x + 188 * DOG.scale, DOG.y - 134 * DOG.scale]

// s along the vine, side (1 out, -1 in), length, angle, tone, behind the stem
const LEAVES = [
    [.03, 1, 114, .5, 1], [.055, -1, 82, .6, 0], [.085, 1, 134, .75, 0], [.105, 1, 104, 1.35, 2, 1], [.135, -1, 77, .7, 2], [.165, 1, 119, .6, 1], [.2, 1, 87, .9, 3],
    [.39, 1, 97, .6, 1], [.42, 1, 129, .8, 0], [.44, 1, 107, 1.4, 2, 1], [.455, -1, 82, .6, 1], [.485, 1, 139, .65, 1], [.51, 1, 102, 1.2, 3], [.53, -1, 77, .7, 0], [.56, 1, 112, .6, 2],
    [.615, 1, 92, .7, 0], [.65, -1, 72, .7, 1], [.68, 1, 109, .6, 1], [.725, 1, 89, .8, 3], [.765, 1, 129, .7, 0], [.79, 1, 109, 1.3, 2, 1], [.805, -1, 79, .65, 1], [.835, 1, 136, .6, 1], [.865, 1, 99, 1.15, 0], [.89, -1, 82, .7, 2], [.915, 1, 121, .7, 2], [.95, 1, 97, .7, 3]
]
// Shaken off by the catch: x, y, tone, delay
const LOOSE_LEAVES = [[-560, -200, 0, .1], [-300, -330, 3, 0], [330, -330, 1, .04], [600, -160, 0, .12], [470, -290, 2, .08]]
const VINE_POINTS = 720, TWISTS = 9

/**
 * @param ctx     2D context to draw into
 * @param images  { body, head, eye } of the start screen's own dog
 */
export function createIntroScene(ctx, images) {
    const g = ctx
    let W = 1, H = 1            // pixels
    let unit = 1                // pixels per unit
    let halfW = 1, halfH = 1    // the screen, in units
    let points = []             // the vine, evenly spaced
    let leaves = [], letters = []
    let calmAt = NEVER, windAt = NEVER, throwAt = NEVER

    // ── Layout ───────────────────────────────────────────────────────────

    function resize(width, height) {
        W = width
        H = height
        // An upright phone gets a rounder vine: the wide one would leave the
        // name tiny in the middle of an empty screen.
        const upright = W < H * 0.9
        const rx = upright ? 560 : 668, ry = upright ? 440 : 372
        unit = upright ? W * 0.95 / 1450 : min(H * 0.74 / 1050, W * 0.9 / 1600)
        halfW = W / 2 / unit
        halfH = H / 2 / unit
        points = buildVine(rx, ry)

        let seed = 7
        const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
        leaves = LEAVES.map(([s, side, size, angle, tone, behind]) => {
            const own = random()
            return { s, side, size, angle, tone, behind, seed: own, at: timeAt(s) + .07 + random() * .05 }
        })
        const quality = clamp(unit * NAME_SCALE * 1.5, .4, 2)
        letters = LETTERS.map(([ch, x, y, row]) => ({
            ch, x, y, row, lean: row ? -1 : 1, at: timeAt(passes(x, row)) + .05, glyph: distanceGlyph(ch, quality)
        }))
    }

    /** A little over one turn, wobbling, resampled so that equal s is equal length. */
    function buildVine(rx, ry) {
        const N = 2400, raw = [], squarish = (v) => sign(v) * abs(v) ** .88
        for (let i = 0; i <= N; i++) {
            const k = i / N, a = PI - .34 + k * TAU * 1.07
            const off = lerp(-20, 22, k) + 11 * sin(a * 3 + .8) + 6 * sin(a * 5)
            raw.push([(rx + off) * squarish(cos(a)), 48 + (ry + off) * squarish(sin(a))])
        }
        const length = [0]
        for (let i = 1; i <= N; i++) length.push(length[i - 1] + hypot(raw[i][0] - raw[i - 1][0], raw[i][1] - raw[i - 1][1]))
        const out = []
        for (let i = 0, k = 0; i <= VINE_POINTS; i++) {
            const d = length[N] * i / VINE_POINTS
            while (k < N - 1 && length[k + 1] < d) k++
            const q = (d - length[k]) / (length[k + 1] - length[k] || 1)
            out.push([lerp(raw[k][0], raw[k + 1][0], q), lerp(raw[k][1], raw[k + 1][1], q)])
        }
        return out
    }

    /** [x, y, heading] at s = 0..1 */
    function vine(s) {
        const f = clamp(s) * VINE_POINTS, i = min(VINE_POINTS - 1, floor(f))
        const a = points[i], b = points[i + 1], c = points[max(0, i - 2)], d = points[min(VINE_POINTS, i + 3)]
        return [lerp(a[0], b[0], f - i), lerp(a[1], b[1], f - i), atan2(d[1] - c[1], d[0] - c[0])]
    }

    /** How much of the vine is out at time t, its inverse, and where it passes over x. */
    const grown = (t) => { const x = clamp((t - FLY_FROM) / (FLY_TO - FLY_FROM)); return clamp(x + .05 * sin(x * TAU)) }
    function timeAt(s) {
        let a = FLY_FROM, b = FLY_TO
        for (let i = 0; i < 30; i++) { const m = (a + b) / 2; if (grown(m) < s) a = m; else b = m }
        return a
    }
    function passes(x, row) {
        for (let i = row ? 200 : 10; i < VINE_POINTS; i++) {
            const [px, py] = points[i]
            if (row ? py > 108 && px <= x : py < 48 && px >= x) return i / VINE_POINTS
        }
        return .5
    }

    // ── Flight ───────────────────────────────────────────────────────────

    /** In from the left, once around, and out. */
    function outbound(t) {
        const a = vine(0), b = vine(1)
        if (t < FLY_FROM) return bezier([-halfW - 200, 560], [-halfW * .8, 520], [a[0] - cos(a[2]) * 190, a[1] - sin(a[2]) * 190], a, clamp(t / FLY_FROM))
        if (t < FLY_TO) return vine(grown(t))
        // Over the top on a wide screen, off the side on an upright one: the
        // nearest edge, so that it is really gone when it comes back.
        const over = halfH < 1000
        return bezier(b, [b[0] + cos(b[2]) * 220, b[1] + sin(b[2]) * 220],
            over ? [-520, -760] : [-halfW, -330], over ? [-300, -halfH - 170] : [-halfW - 260, -480], clamp((t - FLY_TO) / .34))
    }
    const inbound = (t) => bezier([halfW + 200, -520], [860, -560], [460, -430], MOUTH, clamp((t - RETURN) / (CATCH - RETURN)))

    /** What moves only to look alive: 1 as he waits, 0 once held. */
    const life = (t) => 1 - smooth(calmAt, calmAt + SETTLE, t)

    // ── Drawing ──────────────────────────────────────────────────────────

    function outline(left, right, color) {
        g.beginPath()
        left.forEach((p, i) => i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))
        for (let i = right.length - 1; i >= 0; i--) g.lineTo(right[i][0], right[i][1])
        g.closePath()
        g.fillStyle = color
        g.fill()
    }
    const ellipse = (x, y, a, b, color) => { g.beginPath(); g.ellipse(x, y, a, b, 0, 0, TAU); g.fillStyle = color; g.fill() }

    /** The trail: a tapering ribbon along where `path` was a moment ago. */
    function ribbon(path, t, seconds, width, color) {
        const n = 34, L = [], R = []
        for (let i = 0; i <= n; i++) {
            const p = path(t - seconds * i / n), q = path(t - seconds * (i + 1) / n)
            if (hypot(p[0] - q[0], p[1] - q[1]) < .01) break
            const a = atan2(p[1] - q[1], p[0] - q[0]), w = width * (1 - i / n) ** .8
            L.push([p[0] + sin(a) * w, p[1] - cos(a) * w])
            R.push([p[0] - sin(a) * w, p[1] + cos(a) * w])
        }
        if (L.length > 2) outline(L, R, color)
    }

    /** `open` is how much of its face we see: 0 edge-on, 1 facing us. */
    function disc(x, y, tilt, scale, open) {
        const r = 92, thick = 17 * sqrt(max(0, 1 - open * open))
        g.save()
        g.translate(x, y); g.rotate(tilt); g.scale(scale, scale)
        ellipse(0, thick, r, r * open, RED_DARK)
        g.fillRect(-r, 0, r * 2, thick)
        ellipse(0, 0, r, r * open, RED)
        g.lineWidth = 5; g.strokeStyle = LIGHT; g.globalAlpha = .75
        g.beginPath(); g.ellipse(0, 0, r * .68, r * .68 * open, 0, 0, TAU); g.stroke()
        g.globalAlpha = 1
        ellipse(0, 0, r * .25, r * .25 * open, PAPER)
        g.restore()
    }

    // Letters ─────────────────────────────────────────────────────────────

    /** The catch runs through the name; while he waits, a small hop does. */
    function wave(t, L, lift = 1) {
        const u = t - CATCH - hypot(L.x - DOG.x, L.y + 200) * .0003
        let y = u > 0 ? -exp(-u * 6) * sin(u * 18) * 20 : 0
        const w = t - CATCH - 1.6 - (L.x + 400) * .0008 - L.row * .12
        if (w > 0) y -= 17 * lift * life(t) * sin(min(1, (w % 2.5) / .36) * PI) * (1 - smooth(windAt, throwAt, t))
        return y
    }

    function drawLetters(t) {
        for (const L of letters) {
            const u = t - L.at
            if (u <= 0) continue
            const pop = spring(u, 19, 7.5), lean = L.lean * exp(-u * 8) * cos(u * 19) * .22
            const { width, path } = GLYPHS[L.ch], G = L.glyph
            g.save()
            g.translate(L.x, L.y + wave(t, L))
            g.transform(1, 0, -lean, 1, 0, 0)
            g.scale(1 + (1 - pop) * .12, 1 - (1 - pop) * .16)
            if (u < .7) {
                // From the skeleton out: the lower the threshold on the
                // distance to the edge, the fatter the letter.
                const over = u > .13 ? exp(-(u - .13) * 9) * sin((u - .13) * 20) * 9 : 0
                const threshold = lerp(G.deepest * .95, 0, easeOut(u / .26, 2.2)) - over
                g.scale(1 / G.quality, 1 / G.quality)
                g.drawImage(G.at(threshold), -G.pad - width / 2 * G.quality, -G.base)
            } else {
                g.translate(-width / 2, 0)
                g.fillStyle = GREEN
                g.fill(L.shape ??= new Path2D(path))
            }
            g.restore()
        }
        // The dots drop in and bounce.
        letters.filter((L) => L.ch === 'ı').forEach((L, i) => {
            const u = t - 1.42 - i * .085
            if (u <= 0) return
            const r = 34, rest = L.y - FONT_SIZE * .625, fall = .24
            let y = rest, squash = 0
            if (u < fall) y = rest - 620 * (1 - (u / fall) ** 2)
            else {
                let q = u - fall
                squash = exp(-q * 20) * .34
                for (const [time, height] of [[.24, 74], [.17, 30], [.11, 9]]) {
                    if (q < time) { y = rest - height * 4 * (q / time) * (1 - q / time); break }
                    q -= time
                }
            }
            // On an upright screen they start in plain view: grow in instead of popping up.
            const born = min(1, u / .1)
            g.save()
            g.translate(L.x, y + r + wave(t, L, 1.7))
            g.scale((1 + squash) * born, (1 - squash) * born)
            ellipse(0, -r, r, r, ORANGE)
            g.restore()
        })
    }

    // Vine ────────────────────────────────────────────────────────────────

    /** Leaves shiver with the catch and lean away from the throw. */
    function gust(t) {
        const u = t - CATCH
        return (u > 0 ? exp(-u * 4.5) * sin(u * 17) * .3 : 0) + .5 * smooth(throwAt, throwAt + .3, t)
    }

    function leafShape(size, tone, lit) {
        const [light, dark] = LEAF_TONES[tone], h = size * .33
        const half = (d) => { g.moveTo(0, 0); g.bezierCurveTo(size * .2, -d * h * 1.25, size * .72, -d * h * 1.2, size, 0) }
        g.fillStyle = dark
        g.beginPath(); half(1); g.closePath(); g.fill()
        g.beginPath(); half(-1); g.closePath(); g.fill()
        g.fillStyle = light
        g.beginPath(); half(lit); g.quadraticCurveTo(size * .5, lit * size * .05, 0, 0); g.fill()
    }

    function drawLeaf(leaf, t) {
        const e = spring(t - leaf.at, 15, 8)
        if (e <= .02) return
        const [x, y, a] = vine(leaf.s), heading = a - leaf.side * leaf.angle
        g.save()
        g.translate(x, y)
        g.rotate(heading + (1 - e) * leaf.side * .9 + sin(t * 2.2 + leaf.seed * 20) * .045 * life(t) + gust(t - leaf.seed * .05) * (.6 + leaf.seed))
        g.strokeStyle = VINE; g.lineWidth = 7 * min(1, e); g.lineCap = 'round'
        g.beginPath(); g.moveTo(0, 0); g.lineTo(26 * e, 0); g.stroke()
        g.translate(20 * e, 0)
        g.scale(e, e * (.55 + .45 * min(1, e)))
        leafShape(leaf.size, leaf.tone, cos(heading) >= 0 ? 1 : -1)
        g.restore()
    }

    function stem(path, from, to, width, color) {
        const n = max(2, ceil((to - from) * 420)), L = [], R = []
        for (let i = 0; i <= n; i++) {
            const s = lerp(from, to, i / n), [x, y, a] = path(s), w = width(s)
            L.push([x + sin(a) * w, y - cos(a) * w])
            R.push([x - sin(a) * w, y + cos(a) * w])
        }
        outline(L, R, color)
    }

    /** The second strand, winding around the first. */
    function twist(s) {
        const [x, y, a] = vine(s), phase = s * TAU * TWISTS + .6, o = sin(phase) * 19.5
        return [x + sin(a) * o, y - cos(a) * o, a - cos(phase) * .42]
    }

    /** Tendril: a stroke that winds into itself. `k` is how much of it is out. */
    function curl([x, y], a, turn, size, k, color, width) {
        if (k <= .02) return
        const n = 70, m = ceil(n * k), L = [], R = []
        for (let i = 0; i <= m; i++) {
            const q = i / n, w = lerp(width, 4.5, q) * sqrt(clamp((m - i) / 6 + .1)), step = size / n * (1 - .3 * q)
            L.push([x + sin(a) * w, y - cos(a) * w])
            R.push([x - sin(a) * w, y + cos(a) * w])
            a += turn * (.15 + 5.2 * q * q) * TAU / n * .82
            x += cos(a) * step
            y += sin(a) * step
        }
        outline(L, R, color)
    }

    function drawVine(t) {
        const tip = grown(t), tip2 = max(0, grown(t - .07) - .01)
        if (tip <= .004) return
        const taper = (s, end) => sqrt(clamp((end - s) / .035)) * sqrt(clamp(s / .03 + .02))
        const thick = (s) => 12.5 * taper(s, tip), thin = (s) => 6.5 * taper(s, tip2)

        for (const leaf of leaves) if (leaf.behind) drawLeaf(leaf, t)
        const tendril = (s, turn, size, angle, width) => {
            const p = vine(s)
            curl(p, p[2] + angle + gust(t) * .3, turn, size, easeOut((t - timeAt(s) - .1) / .55), VINE_DARK, width)
        }
        tendril(.24, -1, 190, -.6, 6)
        tendril(.585, -1, 200, -.55, 6)
        tendril(.74, 1, 150, .5, 5)
        tendril(.17, 1, 140, .5, 5)
        const root = vine(.02)
        curl(root, root[2] + PI, -1, 210, easeOut((t - FLY_FROM - .12) / .5), VINE, 9)

        // Whole thin strand, thick one over it, and then every other half
        // turn of the thin one again: that is the braid.
        if (tip2 > .01) stem(twist, 0, tip2, thin, VINE_DARK)
        stem(vine, 0, tip, thick, VINE)
        for (let k = 0; k <= TWISTS * 2; k += 2) {
            const a = (PI / 2 - .6 + PI * k) / (TAU * TWISTS)
            if (a < tip2) stem(twist, max(0, a), min(a + .5 / TWISTS, tip2), thin, VINE_DARK)
        }
        if (t > FLY_TO - .02) {
            const end = vine(1), near = vine(.985)
            curl([(end[0] + near[0]) / 2, (end[1] + near[1]) / 2], near[2], -1, 210, easeOut((t - FLY_TO + .02) / .5), VINE, 7)
        }
        for (const leaf of leaves) if (!leaf.behind) drawLeaf(leaf, t)
    }

    function drawLooseLeaves(t) {
        LOOSE_LEAVES.forEach(([x, y, tone, delay], i) => {
            const u = t - CATCH - delay
            if (u <= 0 || u > .98) return
            const e = min(1, u * 8) * (1 - smooth(.7, .98, u))
            g.save()
            g.translate(x + sin(u * 5 + i) * 46, y - 60 * sin(min(1, u * 2.4) * PI) + 230 * u * u + 60 * u)
            g.rotate(sin(u * 5 + i) * .8 + i)
            g.scale(e, e)
            leafShape(58, tone, 1)
            g.restore()
        })
    }

    // Dog ─────────────────────────────────────────────────────────────────

    /** Peeks out from behind the name, jumps, holds, throws. */
    function drawDog(t) {
        if (t < PEEK) return
        const u = t - CATCH
        const crouch = smooth(CATCH - .24, CATCH - .13, t) * (1 - smooth(CATCH - .13, CATCH - .02, t))
        const up = smooth(CATCH - .13, CATCH + .01, t)
        const wind = smooth(windAt, throwAt - .08, t), flick = smooth(throwAt - .08, throwAt + .03, t)
        const settle = spring(t - throwAt - .03, 16, 8)

        let y = lerp(330, 138, spring(t - PEEK, 14, 9))
        y = lerp(y + crouch * 46, 0, up) - (u > 0 ? exp(-u * 6.5) * sin(u * 15) * 62 : 0)
        y += 5 * sin(u * 3.1) * smooth(.6, 1.4, u) * life(t) * (1 - wind)                // breathing
        y += wind * (1 - flick) * 40 - flick * (1 - settle * flick) * 26

        let head = .15 * smooth(CATCH - .36, CATCH - .2, t) * (1 - smooth(CATCH, CATCH + .12, t))
        if (t < CATCH - .3) head += .1 * sin((t - PEEK) * 7) * (1 - up)
        if (u > 0) head += exp(-u * 7) * sin(u * 19) * .13 + .045 * sin(u * 8.5) * smooth(.3, .5, u) * life(t) * (1 - wind)
        head += -.16 * wind * (1 - flick) + .16 * flick * (1 - settle)

        // The last one is him coming back to life, right before the throw.
        const blink = max(u > .4 ? (1 - abs(((u - .4) % 2.7 - .12) / .07)) * life(t) : 0, 1 - abs((t - windAt - .07) / .06))
        const lid = max(1 - abs((t - PEEK - .3) / .06), blink, u > 0 && u < .16 ? 1 : 0, 0)
        const eye = () => {
            g.save()
            g.translate(87, 87); g.scale(1, max(.1, 1 - lid)); g.translate(-87, -87)
            g.drawImage(images.eye, 0, 0)
            g.restore()
        }

        g.save()
        // Nothing of him may show through the letters.
        g.beginPath(); g.rect(-900, -1200, 1800, 1200 - 134); g.clip()
        // The drawing looks left; here he looks right.
        g.translate(DOG.x, DOG.y + y); g.scale(-DOG.scale, DOG.scale); g.translate(-190, -268)
        g.drawImage(images.body, 0, 0)
        g.translate(165, 175); g.rotate(head); g.translate(-165, -175)
        g.drawImage(images.head, 0, 0)
        eye()
        if (u >= 0 && t < throwAt) {
            g.save()
            g.translate(2, 134); g.scale(-1, 1)
            disc(0, 0, -.14, 1.18, .3)
            g.restore()
            // The upper jaw again, over the disc: it is IN his mouth.
            g.save()
            g.beginPath(); g.moveTo(-30, 60); g.lineTo(200, 60); g.lineTo(200, 150); g.lineTo(98, 150)
            g.bezierCurveTo(70, 138, 40, 126, -30, 122); g.closePath(); g.clip()
            g.drawImage(images.head, 0, 0)
            eye()
            g.restore()
        }
        g.restore()
    }

    // The throw ───────────────────────────────────────────────────────────

    /** In pixels, because it ends up being about the screen and not the drawing. */
    function drawThrow(t) {
        const u = t - throwAt
        if (u < 0) return
        const reach = hypot(W, H) / 2 * 1.03
        const k = clamp(u / COVERED), left = 1 - k
        const x0 = MOUTH[0] * NAME_SCALE * unit
        const y0 = (NAME_Y + (MOUTH[1] - NAME_Y) * NAME_SCALE + CENTRE_Y) * unit
        const x = W / 2 + x0 * left ** 1.4 + 70 * unit * sin(k * PI) * left
        const y = H / 2 + y0 * left ** 1.4 - 120 * unit * sin(min(1, k * 1.5) * PI) * left
        const scale = lerp(1.08 * unit, reach / 92 * 1.15, k ** 2.5)
        if (k < 1) disc(x, y, lerp(-.14, .5, k) * left, scale, lerp(.32, 1, smooth(.05, .62, k)))
        else { g.fillStyle = RED; g.fillRect(0, 0, W, H) }

        // Each ring comes out of the one before, and the last one is a hole.
        const ring = (delay, time, power = 2.3) => reach * clamp((u - delay) / time) ** power
        const circle = (r, color) => { if (r > 0) { g.beginPath(); g.arc(x, y, r, 0, TAU); g.fillStyle = color; g.fill() } }
        circle(max(k > .62 ? 92 * scale * .25 : 0, ring(.3, .4)), PAPER)
        circle(ring(.37, .42), ORANGE)
        circle(ring(.45, .43), GREEN)
        g.globalCompositeOperation = 'destination-out'
        circle(ring(.5, .62, 2.1), '#000')
        g.globalCompositeOperation = 'source-over'
    }

    function draw(t) {
        g.setTransform(1, 0, 0, 1, 0, 0)
        g.globalAlpha = 1
        if (t > throwAt + OPENED) { g.clearRect(0, 0, W, H); return }
        g.fillStyle = PAPER
        g.fillRect(0, 0, W, H)

        // Once the disc covers it there is no drawing left to draw.
        if (t < throwAt + COVERED) {
            g.save()
            g.translate(W / 2, H / 2); g.scale(unit, unit); g.translate(0, CENTRE_Y)
            const push = 1 + .032 * smooth(0, 3.7, t) - .032
            g.scale(push, push)
            drawVine(t)
            drawLooseLeaves(t)
            if (t < FLY_TO + .34) {
                drawNameAndDog(t)
                ribbon(outbound, t, .13, 30, RED)
                ribbon(outbound, t, .09, 7, LIGHT)
                const p = outbound(t), q = outbound(t - .012), a = atan2(p[1] - q[1], p[0] - q[0])
                disc(p[0], p[1], sin(a) * .62 * (cos(a) < 0 ? -1 : 1) * abs(cos(a)) ** .5, 1, .36 + .3 * abs(sin(a)))
            } else drawNameAndDog(t)
            g.translate(0, NAME_Y); g.scale(NAME_SCALE, NAME_SCALE); g.translate(0, -NAME_Y)
            if (t > RETURN && t < CATCH) {
                const k = clamp((t - RETURN) / (CATCH - RETURN)), p = inbound(t)
                ribbon(inbound, t, .16, 30, RED)
                disc(p[0], p[1], lerp(.25, .14, k), lerp(1.25, 1.08, k), .34)
            }
            drawImpact(t - CATCH)
            g.restore()
        }
        drawThrow(t)
    }

    function drawNameAndDog(t) {
        g.save()
        g.translate(0, NAME_Y); g.scale(NAME_SCALE, NAME_SCALE); g.translate(0, -NAME_Y)
        drawDog(t)
        drawLetters(t)
        g.restore()
    }

    function drawImpact(u) {
        if (u <= 0 || u >= .26) return
        const k = easeOut(u / .26), x = MOUTH[0] + 40, y = MOUTH[1]
        g.strokeStyle = GREEN; g.lineCap = 'round'; g.lineWidth = 11 * (1 - k) + .5
        for (let i = 0; i < 7; i++) {
            const a = -1.25 + i * .42
            g.beginPath()
            g.moveTo(x + cos(a) * lerp(96, 168, k), y + sin(a) * lerp(80, 140, k))
            g.lineTo(x + cos(a) * lerp(140, 190, k), y + sin(a) * lerp(116, 160, k))
            g.stroke()
        }
    }

    return {
        resize,
        draw,
        /** Come to a stop, from `t` or as soon as the catch allows. */
        hold(t) { if (calmAt === NEVER) calmAt = max(t, CALM) },
        /** From here until the throw every frame is the same. */
        get stillAt() { return calmAt + SETTLE },
        /** Let go, at `t` or as soon as he has had the disc for a moment. */
        release(t) {
            if (throwAt !== NEVER) return
            windAt = max(t, REST)
            throwAt = windAt + WINDUP
        },
        get throwAt() { return throwAt }
    }
}

// ── Letters that grow from their skeleton ────────────────────────────────

const glyphCache = new Map()

/**
 * A glyph as the distance of every pixel to its edge, so that it can be drawn
 * at any weight: everything deeper than a threshold is ink.
 */
function distanceGlyph(ch, quality) {
    const key = ch + quality.toFixed(2)
    if (glyphCache.has(key)) return glyphCache.get(key)

    const pad = ceil(26 * quality), base = ceil(FONT_SIZE * .75 * quality) + pad
    const w = ceil(GLYPHS[ch].width * quality) + pad * 2, h = base + ceil(FONT_SIZE * .24 * quality) + pad
    const g = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true })
    g.translate(pad, base); g.scale(quality, quality)
    g.fill(new Path2D(GLYPHS[ch].path))
    const alpha = g.getImageData(0, 0, w, h).data
    const inside = new Float32Array(w * h), outside = new Float32Array(w * h)
    for (let i = 0; i < w * h; i++) {
        const a = alpha[i * 4 + 3] / 255
        inside[i] = a >= 1 ? 1e6 : max(0, a - .5) ** 2
        outside[i] = a <= 0 ? 1e6 : max(0, .5 - a) ** 2
    }
    distanceTransform(inside, w, h)
    distanceTransform(outside, w, h)
    const distance = new Float32Array(w * h)
    let deepest = 0
    for (let i = 0; i < w * h; i++) {
        distance[i] = (sqrt(inside[i]) - sqrt(outside[i])) / quality
        deepest = max(deepest, distance[i])
    }

    const canvas = new OffscreenCanvas(w, h), out = canvas.getContext('2d')
    const image = out.createImageData(w, h), pixels = new Uint32Array(image.data.buffer)
    const ink = INK[0] | INK[1] << 8 | INK[2] << 16
    const glyph = {
        quality, pad, base, deepest,
        at(threshold) {
            for (let i = 0; i < distance.length; i++) {
                const a = clamp((distance[i] - threshold) * quality + .5)
                pixels[i] = a ? (ink | (a * 255) << 24) >>> 0 : 0
            }
            out.putImageData(image, 0, 0)
            return canvas
        }
    }
    glyphCache.set(key, glyph)
    return glyph
}

/** Felzenszwalb & Huttenlocher: exact squared distances, in place, one axis at a time. */
function distanceTransform(f, w, h) {
    const n = max(w, h), v = new Int32Array(n), z = new Float64Array(n + 1), q = new Float64Array(n)
    const line = (offset, stride, length) => {
        for (let i = 0; i < length; i++) q[i] = f[offset + i * stride]
        let k = 0
        v[0] = 0; z[0] = -1e20; z[1] = 1e20
        for (let i = 1; i < length; i++) {
            let s
            do {
                const r = v[k]
                s = (q[i] - q[r] + i * i - r * r) / (2 * i - 2 * r)
            } while (s <= z[k] && --k > -1)
            k++
            v[k] = i; z[k] = s; z[k + 1] = 1e20
        }
        k = 0
        for (let i = 0; i < length; i++) {
            while (z[k + 1] < i) k++
            f[offset + i * stride] = q[v[k]] + (i - v[k]) ** 2
        }
    }
    for (let x = 0; x < w; x++) line(x, w, h)
    for (let y = 0; y < h; y++) line(y * w, 1, w)
}
