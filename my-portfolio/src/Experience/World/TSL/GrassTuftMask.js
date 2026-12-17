import * as THREE from 'three'

/**
 * The shape of a grass tuft: a black-and-white alpha mask (white = grass).
 *
 * Painted at startup on a 2D canvas instead of shipped as an image: a few
 * milliseconds, no download, no licence to track, and the shape is tuned
 * here in code.
 *
 * The shape is the one in the Petit Planet lawn: a SPLAT -- a round body with
 * rounded fingers sticking out in every direction, of different lengths and
 * thicknesses, like a dab of paint. Tufts overlap, so mostly the upper half
 * of each splat is what shows, as the tufted edge where two tones of the lawn
 * meet or where a shadow ends.
 *
 * Everything is rounded the same way at the end: the hard shape is blurred
 * and stored blurred, and the shader cuts it at 0.5. Thresholding a blur
 * rounds BOTH kinds of corner -- the fingertips and the notches between the
 * fingers -- which no amount of round line caps does for the notches.
 *
 * Atlas: MASK_STYLES columns (one per style) x TUFT_VARIANTS rows (variants
 * of that style, so neighbouring tufts do not repeat). Each cell is square
 * with a black margin all round, so the mipmaps of one never bleed into the
 * next. See the mask lookup in Grass.js.
 */
export const TUFT_VARIANTS = 4
export const MASK_STYLES = 3
export const MASK_STYLE_NAMES = ['Salpicadura', 'Dedos finos', 'Nube']
export const MASK_CELL = 144        // px per cell
export const MASK_MARGIN = 8        // black margin inside each cell

const INNER = MASK_CELL - MASK_MARGIN * 2

/**
 * Style parameters, in units of the inner cell (1 = its full width).
 *   body:    radius of the round centre
 *   fingers: [min, max] count
 *   len:     [min, max] how far a finger reaches past the body
 *   width:   [min, max] finger thickness
 *   up:      extra length for fingers pointing up (0 = same all round)
 *   blur:    rounding, as a share of the cell
 */
const STYLES = [
    // 0 -- the drawing: a fat body, 8-11 chunky fingers of mixed lengths.
    { body: 0.2, fingers: [8, 11], len: [0.08, 0.27], width: [0.075, 0.12], up: 0.35, blur: 0.022 },
    // 1 -- more, thinner, longer fingers: spikier, closer to grass.
    { body: 0.17, fingers: [11, 14], len: [0.12, 0.3], width: [0.05, 0.075], up: 0.45, blur: 0.016 },
    // 2 -- short fat lobes: a bumpy little cloud.
    { body: 0.24, fingers: [7, 9], len: [0.04, 0.14], width: [0.11, 0.16], up: 0.2, blur: 0.03 }
]

// Deterministic: the same lawn every load.
function rng(seed) {
    let s = seed >>> 0
    return () => {
        s = (s + 0x6D2B79F5) >>> 0
        let t = s
        t = Math.imul(t ^ (t >>> 15), t | 1)
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}

const lerp = (a, b, t) => a + (b - a) * t

/** One splat, hard-edged, into a square canvas of side INNER. */
function paintSplat(ctx, style, rand) {
    const S = INNER
    const c = S / 2
    // The body sits a little low: the fingers that point up are the ones
    // that get seen, and they need the room.
    const cy = c + S * 0.06
    ctx.fillStyle = '#fff'
    ctx.strokeStyle = '#fff'
    ctx.lineCap = 'round'

    ctx.beginPath()
    ctx.arc(c, cy, style.body * S, 0, Math.PI * 2)
    ctx.fill()

    const n = Math.round(lerp(style.fingers[0], style.fingers[1], rand()))
    const phase = rand() * Math.PI * 2
    for (let i = 0; i < n; i++) {
        // Evenly round, then jittered, so no two splats share a rhythm.
        const a = phase + (i + (rand() - 0.5) * 0.6) / n * Math.PI * 2
        const dx = Math.cos(a), dy = Math.sin(a)          // canvas y is down
        const upness = Math.max(0, -dy)                   // 1 = straight up
        const reach = (style.body + lerp(style.len[0], style.len[1], rand()) * (1 + style.up * upness)) * S
        const w = lerp(style.width[0], style.width[1], rand()) * S
        // Never past the edge of the cell: a finger cut flat by it reads as
        // a stump. Distance to the border along this direction, less the
        // finger's own half-width and the blur's reach.
        // 2.5 blur widths: at a cut as low as 0.05 even the blur's faint tail
        // must end inside the cell, or the tuft shows a straight edge.
        const pad = w / 2 + style.blur * S * 2.5 + 1
        const lim = Math.min(
            dx > 0 ? (S - pad - c) / dx : dx < 0 ? (pad - c) / dx : Infinity,
            dy > 0 ? (S - pad - cy) / dy : dy < 0 ? (pad - cy) / dy : Infinity)
        const r = Math.min(reach, lim)
        const from = style.body * S * 0.4
        // A finger is a capsule from inside the body to its tip, wider at
        // the root so it grows out of the body instead of being stuck on.
        ctx.lineWidth = w
        ctx.beginPath()
        ctx.moveTo(c + dx * from, cy + dy * from)
        ctx.lineTo(c + dx * r, cy + dy * r)
        ctx.stroke()
        ctx.lineWidth = w * 1.35
        ctx.beginPath()
        ctx.moveTo(c + dx * from, cy + dy * from)
        ctx.lineTo(c + dx * (style.body * S + w * 0.3), cy + dy * (style.body * S + w * 0.3))
        ctx.stroke()
    }
}

/** Separable box blur, 3 passes (about a gaussian), written to all channels. */
function blurRed(img, radius) {
    const { width: w, height: h, data } = img
    const a = new Float32Array(w * h)
    for (let i = 0; i < w * h; i++) a[i] = data[i * 4] / 255
    const b = new Float32Array(w * h)
    const r = Math.max(1, Math.round(radius))
    const pass = (src, dst, horizontal) => {
        const n = horizontal ? w : h, m = horizontal ? h : w
        const at = (j, k) => {
            const kk = Math.min(n - 1, Math.max(0, k))
            return horizontal ? src[j * w + kk] : src[kk * w + j]
        }
        for (let j = 0; j < m; j++) {
            let acc = 0
            for (let k = -r; k <= r; k++) acc += at(j, k)
            for (let k = 0; k < n; k++) {
                const v = acc / (2 * r + 1)
                if (horizontal) dst[j * w + k] = v
                else dst[k * w + j] = v
                acc += at(j, k + r + 1) - at(j, k - r)
            }
        }
    }
    for (let p = 0; p < 3; p++) {
        pass(a, b, true)
        pass(b, a, false)
    }
    for (let i = 0; i < w * h; i++) {
        const v = Math.round(a[i] * 255)
        data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = v
        data[i * 4 + 3] = 255
    }
}

/** Paint the whole atlas onto a canvas (exported for previews). */
export function paintTuftMask(canvas, seed = 7) {
    canvas.width = MASK_CELL * MASK_STYLES
    canvas.height = MASK_CELL * TUFT_VARIANTS
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, canvas.width, canvas.height)

    const cell = document.createElement('canvas')
    cell.width = cell.height = INNER
    const cctx = cell.getContext('2d', { willReadFrequently: true })

    for (let s = 0; s < MASK_STYLES; s++) {
        const rand = rng(seed + s * 101)
        for (let k = 0; k < TUFT_VARIANTS; k++) {
            cctx.fillStyle = '#000'
            cctx.fillRect(0, 0, INNER, INNER)
            paintSplat(cctx, STYLES[s], rand)
            const img = cctx.getImageData(0, 0, INNER, INNER)
            blurRed(img, STYLES[s].blur * INNER)
            cctx.putImageData(img, 0, 0)
            // Canvas rows go top-down, texture v bottom-up (flipY): variant k
            // is painted in row (VARIANTS - 1 - k) and lands at v in [k, k+1].
            ctx.drawImage(cell, s * MASK_CELL + MASK_MARGIN, (TUFT_VARIANTS - 1 - k) * MASK_CELL + MASK_MARGIN)
        }
    }
    return canvas
}

let cached = null

/** One shared texture for every Grass instance. */
export function createTuftMaskTexture(seed = 7) {
    if (cached) return cached
    const canvas = paintTuftMask(document.createElement('canvas'), seed)
    const tex = new THREE.CanvasTexture(canvas)
    tex.colorSpace = THREE.NoColorSpace
    tex.wrapS = THREE.ClampToEdgeWrapping
    tex.wrapT = THREE.ClampToEdgeWrapping
    tex.minFilter = THREE.LinearMipmapLinearFilter
    tex.magFilter = THREE.LinearFilter
    tex.anisotropy = 4
    tex.generateMipmaps = true
    tex.needsUpdate = true
    cached = tex
    return tex
}
