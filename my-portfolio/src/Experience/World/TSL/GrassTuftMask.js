import * as THREE from 'three'

/**
 * The shape of a grass tuft: a black-and-white alpha mask (white = grass).
 *
 * Painted at startup on a 2D canvas instead of shipped as an image: it is a
 * few milliseconds, no download, no licence to track, and the shape can be
 * tuned here in code. Four variants stacked in one column so neighbouring
 * tufts do not repeat; each sits in its own band with a black gutter, so the
 * mipmaps of one never bleed into the next.
 *
 * The shape follows the painted dabs of the Petit Planet lawn: a solid mound
 * at the base (where the tuft meets the ground of its own colour, so the two
 * cannot separate) and a fan of short, broad, leaf-like blades with rounded
 * tips -- more "little clump" than "blades of grass", because at 10 cm on a
 * phone screen thin blades only shimmer.
 *
 * Layout: u across the tuft (0..1), v = (variant + y) / VARIANTS with
 * y in [0, 1] from the root up -- see tuftMaskUv().
 */
export const TUFT_VARIANTS = 4
const W = 256           // per variant, 2:1 like the tuft quad
const H = 128
const GUTTER = 12       // black rows above each band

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

function paintVariant(ctx, top, rand) {
    const base = top + GUTTER + H       // y of the root line (canvas y grows down)

    // Mound: the tuft's solid lower part, full width, rounded at the ends.
    ctx.beginPath()
    ctx.ellipse(W / 2, base, W * 0.47, H * 0.3, 0, Math.PI, 0)
    ctx.lineTo(W / 2 - W * 0.47, base)
    ctx.fill()

    // Blades: a fan, taller in the middle, leaning outward toward the sides.
    const n = 9 + Math.floor(rand() * 4)
    for (let i = 0; i < n; i++) {
        const t = (i + 0.2 + rand() * 0.6) / n          // 0..1 across
        const x = W * (0.07 + 0.86 * t)
        const centre = 1 - Math.pow(2 * t - 1, 2) * 0.5
        const h = H * (0.55 + 0.4 * rand()) * centre
        const w = W * (0.075 + 0.045 * rand())
        const lean = (t - 0.5) * W * 0.12 + (rand() - 0.5) * W * 0.06
        const tipX = x + lean
        const tipY = base - h

        ctx.beginPath()
        ctx.moveTo(x - w / 2, base)
        // Left flank bulges out a little, then curls in to the tip.
        ctx.quadraticCurveTo(x - w * 0.55 + lean * 0.4, base - h * 0.62, tipX, tipY)
        ctx.quadraticCurveTo(x + w * 0.55 + lean * 0.4, base - h * 0.58, x + w / 2, base)
        ctx.closePath()
        ctx.fill()
        // Round the tip: a stroke with round joins softens the point into the
        // rounded dab the reference is painted with.
        ctx.stroke()
    }
}

let cached = null

/** One shared texture for every Grass instance. */
export function createTuftMaskTexture(seed = 7) {
    if (cached) return cached
    const rowH = H + GUTTER
    const canvas = document.createElement('canvas')
    canvas.width = W
    canvas.height = rowH * TUFT_VARIANTS
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.fillStyle = '#fff'
    ctx.strokeStyle = '#fff'
    ctx.lineJoin = 'round'
    ctx.lineWidth = 11

    const rand = rng(seed)
    // Canvas rows go top-down; texture v goes bottom-up (flipY), so variant k
    // is painted in band (VARIANTS - 1 - k) and lands at v in [k, k+1] / N.
    for (let k = 0; k < TUFT_VARIANTS; k++) {
        paintVariant(ctx, (TUFT_VARIANTS - 1 - k) * rowH, rand)
    }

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

/** Fraction of each band (in v) the tuft itself occupies, above its gutter. */
export const TUFT_BAND = H / (H + GUTTER)
