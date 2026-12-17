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
    const cx = W / 2

    // A little rosette, as in the Petit Planet lawn: fat rounded leaflets
    // fanned out from the root -- tall in the middle, shorter and lower toward
    // the sides -- each ending in a soft point, with the odd small tooth on
    // its flank. Not blades: at 10 cm on screen a thin blade only shimmers,
    // and the reference's tufts read as bumpy little clumps.
    const n = 6 + Math.floor(rand() * 2)
    const spread = 1.3                                   // radians each side
    for (let i = 0; i < n; i++) {
        const u = (i + 0.5) / n * 2 - 1                   // -1..1 across
        const a = u * spread + (rand() - 0.5) * 0.18      // angle from vertical
        const len = H * (0.64 + 0.24 * rand()) * (1 - 0.22 * Math.abs(u))
        const wid = H * (0.145 + 0.035 * rand())             // leaflet half-width
        const dx = Math.sin(a), dy = -Math.cos(a)         // canvas y is down
        const lx = cx + dx * len * 0.52
        const ly = base + dy * len * 0.52

        // Body of the leaflet.
        ctx.beginPath()
        ctx.ellipse(lx, ly, wid, len * 0.5, a, 0, Math.PI * 2)
        ctx.fill()

        // Soft point past the end of it.
        const tx = cx + dx * len * 1.06, ty = base + dy * len * 1.06
        const px = -dy, py = dx                           // across the leaflet
        ctx.beginPath()
        ctx.moveTo(lx + dx * len * 0.3 + px * wid * 0.62, ly + dy * len * 0.3 + py * wid * 0.62)
        ctx.lineTo(tx, ty)
        ctx.lineTo(lx + dx * len * 0.3 - px * wid * 0.62, ly + dy * len * 0.3 - py * wid * 0.62)
        ctx.closePath()
        ctx.fill()
        ctx.stroke()

        // An occasional small tooth on the outer flank.
        if (rand() < 0.35) {
            const side = u === 0 ? (rand() < 0.5 ? -1 : 1) : Math.sign(u)
            const k = 0.45 + rand() * 0.3                 // how far up the leaflet
            const bx = cx + dx * len * k + px * wid * 0.85 * side
            const by = base + dy * len * k + py * wid * 0.85 * side
            const ta = a + side * 0.75                    // tooth leans outward-up
            const tl = wid * (0.45 + 0.3 * rand())
            ctx.beginPath()
            ctx.moveTo(bx - dx * wid * 0.45, by - dy * wid * 0.45)
            ctx.lineTo(bx + Math.sin(ta) * tl, by - Math.cos(ta) * tl)
            ctx.lineTo(bx + dx * wid * 0.45, by + dy * wid * 0.45)
            ctx.closePath()
            ctx.fill()
            ctx.stroke()
        }
    }

    // Solid heart at the root, so the tuft is closed where it meets the
    // ground of its own colour.
    ctx.beginPath()
    ctx.ellipse(cx, base, H * 0.72, H * 0.24, 0, Math.PI, 0)
    ctx.closePath()
    ctx.fill()
}

/** Paint the mask atlas onto a canvas (exported for previews). */
export function paintTuftMask(canvas, seed = 7) {
    const rowH = H + GUTTER
    canvas.width = W
    canvas.height = rowH * TUFT_VARIANTS
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.fillStyle = '#fff'
    ctx.strokeStyle = '#fff'
    ctx.lineJoin = 'round'
    ctx.lineWidth = 5

    const rand = rng(seed)
    // Canvas rows go top-down; texture v goes bottom-up (flipY), so variant k
    // is painted in band (VARIANTS - 1 - k) and lands at v in [k, k+1] / N.
    for (let k = 0; k < TUFT_VARIANTS; k++) {
        ctx.save()
        // Keep each variant inside its own band: nothing may spill into the
        // gutter of the next one down.
        ctx.beginPath()
        ctx.rect(0, (TUFT_VARIANTS - 1 - k) * rowH + GUTTER, W, H)
        ctx.clip()
        paintVariant(ctx, (TUFT_VARIANTS - 1 - k) * rowH, rand)
        ctx.restore()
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

/** Fraction of each band (in v) the tuft itself occupies, above its gutter. */
export const TUFT_BAND = H / (H + GUTTER)
