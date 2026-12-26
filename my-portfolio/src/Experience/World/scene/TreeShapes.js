/**
 * TreeShapes — the pictorial trees and bushes, as data (no materials here).
 *
 * The look comes from the user's arbol_pictorico.blend: a crown is a volume,
 * leaves are brush-stroke cards scattered in its outer shell, and every leaf
 * carries what the shader reads -- a random value, `centro` (0 core → 1 rim),
 * `abajo` (0 top → 1 bottom) and the shape's normal at that point. The shapes
 * are new: rounded blobs, cones, and clipped topiary (rounded boxes,
 * cylinders, a heart) whose faces light as faces because each leaf takes the
 * implicit surface's gradient as its normal.
 *
 * A SHAPE is built once per variant, in its own local space (origin at the
 * foot of the trunk), and every tree of that shape reuses it, turned by the
 * tree's own heading. Output per variant:
 *   leaves:  [{ p:[x,y,z], n:[x,y,z], rnd, centro, abajo, alto, size, roll }]
 *            (abajo: within its own blob; alto: 0 crown bottom → 1 crown top)
 *   trunk:   { pos:[], nor:[], hebra:[], idx:[] }   (empty for bushes)
 *   proxy:   [{ type, c, r, rotY }]                  crown volumes, for shadows
 *   fruit:   [{ p:[x,y,z], r }]
 */
import * as THREE from 'three'

// ── Colour ramps (one row each of a small texture; see PictorialTrees) ──────
// One hue per ramp: shaded side → lit rim. Mixing two palettes on one crown
// (flowers over leaves) was tried and dropped -- it read as noise.
// Kept narrow and saturated on purpose: the median leaf sits at f ≈ 0.4 and
// Lambert shades the crown again on top, so a ramp that starts near black
// (as the blend's did) turns every crown's underside black. Made in OKLCH:
// one hue per ramp (a few degrees cooler in the shade for the greens, redder
// for the warm ones), chroma near the gamut edge, albedo lightness (× leafGain)
// 0.55 → 0.80, i.e. ~3:1 in luminance where the blend's ramps spanned ~13:1.
export const RAMPS = {
    hoja:    [[0.155, '#387606'], [0.30, '#508506'], [0.47, '#6a9801'], [0.60, '#83a80a'], [0.90, '#9cb706']],
    lima:    [[0.155, '#5a8a0c'], [0.30, '#6f9c0f'], [0.47, '#86ad18'], [0.60, '#9cbd22'], [0.90, '#b2cb2a']],
    oliva:   [[0.155, '#4a6b1a'], [0.30, '#5a7c22'], [0.47, '#6c8e2c'], [0.60, '#7f9f36'], [0.90, '#93ae40']],
    seto:    [[0.155, '#027423'], [0.30, '#18861a'], [0.47, '#3f9928'], [0.60, '#5ba933'], [0.90, '#74b93e']],
    pino:    [[0.155, '#0b6a2e'], [0.30, '#147d33'], [0.47, '#2a9139'], [0.60, '#55a540'], [0.90, '#79b647']],
    naranja: [[0.155, '#984e01'], [0.30, '#ab5e05'], [0.47, '#c27006'], [0.60, '#d68107'], [0.90, '#e99205']],
    rojo:    [[0.155, '#93361c'], [0.30, '#a84422'], [0.47, '#bd5429'], [0.60, '#cf6431'], [0.90, '#df7439']],
    ambar:   [[0.155, '#9a5a06'], [0.30, '#ad6b08'], [0.47, '#c27f0c'], [0.60, '#d39210'], [0.90, '#e2a414']],
    dorado:  [[0.155, '#956303'], [0.30, '#a67503'], [0.47, '#b88a0a'], [0.60, '#c79d08'], [0.90, '#d5b107']],
    rosa:    [[0.155, '#aa3b66'], [0.30, '#bc4d79'], [0.47, '#d1618f'], [0.60, '#e372a4'], [0.90, '#f583b8']],
}
export const RAMP_NAMES = Object.keys(RAMPS)

/** A small seeded generator (LCG): same seed, same tree. */
export function rng(seed) {
    let s = seed >>> 0
    return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296)
}

// ── Crown volumes ───────────────────────────────────────────────────────────
const sp = (v, p) => Math.abs(v) ** p
/** Implicit topiary shapes in unit space, inside where F <= 0. */
const IMPLICIT = {
    box: (x, y, z, b) => sp(x, b.p ?? 6) + sp(y, b.p ?? 6) + sp(z, b.p ?? 6) - 1,
    cyl: (x, y, z, b) => (x * x + z * z) ** ((b.p ?? 6) / 2) + sp(y, b.p ?? 6) - 1,
    heart: (x, y, z) => { // the classic heart surface, y up, flattened in z
        const a = x * x + 2.25 * z * z + y * y - 1
        return a * a * a - x * x * y * y * y - 0.1125 * z * z * y * y * y
    },
}
const SPAN = { heart: [1.2, 1.25, 0.8] } // unit box the shape fits in
/**
 * Leaves live in a thin shell, so a blob gets its share of them by SURFACE.
 * By volume a small blob starved: the pagoda's tip and the top cube read as
 * a few loose leaves floating over the rest.
 */
function blobArea(b) {
    const [a, h, c] = b.r
    if (b.type === 'box') return 8 * (a * h + h * c + a * c) * 0.95
    if (b.type === 'cyl') return 2 * Math.PI * a * c + Math.PI * (a + c) * 2 * h
    if (b.type === 'cone') return Math.PI * a * (a + Math.hypot(a, h))
    const k = SPAN[b.type] ?? [1, 1, 1], q = 1.6075 // ellipsoid (Thomsen)
    const x = (a * k[0]) ** q, y = (h * k[1]) ** q, z = (c * k[2]) ** q
    return 4 * Math.PI * ((x * y + x * z + y * z) / 3) ** (1 / q)
}

function rotY(v, a) {
    const c = Math.cos(a), s = Math.sin(a)
    return [v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c]
}

function sampleImplicit(b, rand, shell) {
    const F = IMPLICIT[b.type]
    const span = SPAN[b.type] ?? [1, 1, 1]
    const f = (x, y, z) => F(x, y, z, b)
    for (;;) {
        const x = (rand() * 2 - 1) * span[0], y = (rand() * 2 - 1) * span[1], z = (rand() * 2 - 1) * span[2]
        if (f(x, y, z) > 0) continue
        // how far out along the ray from the centre: 0 centre → 1 surface
        let lo = 1, hi = 4
        for (let k = 0; k < 10; k++) { const m = (lo + hi) / 2; if (f(x * m, y * m, z * m) > 0) hi = m; else lo = m }
        const centro = 1 / lo
        if (centro < shell) continue
        const e = 0.01
        const n = [f(x + e, y, z) - f(x - e, y, z), f(x, y + e, z) - f(x, y - e, z), f(x, y, z + e) - f(x, y, z - e)]
        const nl = Math.hypot(...n) || 1
        return {
            p: [x * b.r[0], y * b.r[1], z * b.r[2]],
            n: [n[0] / nl / b.r[0], n[1] / nl / b.r[1], n[2] / nl / b.r[2]],
            centro, abajo: (1 - y / span[1]) / 2, implicit: true,
        }
    }
}

function sampleBlob(b, rand, shell) {
    if (IMPLICIT[b.type]) return sampleImplicit(b, rand, b.shell ?? shell)
    if (b.type === 'cone') {
        for (;;) {
            const x = rand() * 2 - 1, z = rand() * 2 - 1, y = rand()
            const rad = Math.hypot(x, z), room = 1 - y
            if (rad > room) continue
            const frac = rad / Math.max(room, 1e-3)
            const bottom = y < 0.1
            if (frac < shell && !bottom) continue
            const ux = x / (rad || 1), uz = z / (rad || 1)
            const n = bottom && frac < shell ? [ux * 0.3, -1, uz * 0.3] : [ux, b.r[0] / b.r[1] * 1.2, uz]
            return { p: [x * b.r[0], y * b.r[1], z * b.r[2]], centro: bottom ? Math.max(frac, 0.7) : frac, abajo: 1 - y, n }
        }
    }
    for (;;) {
        const x = rand() * 2 - 1, y = rand() * 2 - 1, z = rand() * 2 - 1, l = Math.hypot(x, y, z)
        if (l > 1 || l < shell) continue
        return { p: [x * b.r[0], y * b.r[1], z * b.r[2]], centro: l, abajo: (1 - y) / 2, n: [x / b.r[0], y / b.r[1], z / b.r[2]] }
    }
}

/**
 * Is p buried inside another blob of the crown? Clumped crowns overlap their
 * balls, and a stroke under a neighbour's shell is never seen: it is drawn
 * again elsewhere instead.
 */
function buried(spec, bi, p) {
    for (let j = 0; j < spec.blobs.length; j++) {
        const o = spec.blobs[j]
        if (j === bi || o.type) continue
        const x = (p[0] - o.c[0]) / o.r[0], y = (p[1] - o.c[1]) / o.r[1], z = (p[2] - o.c[2]) / o.r[2]
        if (x * x + y * y + z * z < 0.92 * 0.92) return true
    }
    return false
}

function scatterLeaves(spec, rand, density) {
    const out = []
    const vols = spec.blobs.map(blobArea)
    const bottom = Math.min(...spec.blobs.map((b) => b.c[1] - (b.type === 'cone' ? 0 : b.r[1])))
    const top = Math.max(...spec.blobs.map((b) => b.c[1] + b.r[1]))
    const total = vols.reduce((a, v) => a + v, 0)
    const shell = spec.shell ?? 0.55
    const count = Math.round(spec.leaves * density)
    const size = spec.leafSize / Math.sqrt(density) // fewer leaves, same cover
    for (let i = 0, tries = 0; i < count && tries < count * 4; tries++) {
        let pick = rand() * total, bi = 0
        while (pick > vols[bi] && bi < vols.length - 1) pick -= vols[bi++]
        const b = spec.blobs[bi]
        const s = sampleBlob(b, rand, shell)
        if (s.implicit) { // pull cards in: their EDGES, not centres, sit on the surface
            const ins = size * 0.32
            s.p = s.p.map((v, k) => v * Math.max(0.5, 1 - ins / b.r[k]))
        }
        const p = rotY(s.p, b.rotY ?? 0), n0 = rotY(s.n, b.rotY ?? 0)
        const wp = [b.c[0] + p[0], b.c[1] + p[1], b.c[2] + p[2]]
        if (spec.blobs.length > 1 && buried(spec, bi, wp)) continue
        i++
        const nl = Math.hypot(...n0), j = spec.jitter ?? 0.3
        out.push({
            p: wp,
            n: n0.map((v) => v / nl + (rand() - 0.5) * j),
            rnd: rand(), centro: s.centro, abajo: s.abajo,
            alto: Math.min(1, Math.max(0, (wp[1] - bottom) / (top - bottom))),
            size: size * (0.75 + rand() * 0.5), roll: rand() * Math.PI * 2,
        })
    }
    return out
}

/**
 * Loose curls: a few of the crown's strokes become one-line spirals (cells
 * 24-29 of the atlas), a touch bigger and lifted off the surface so the
 * strokes around them do not bury the line. Scattered: never on the underside,
 * and apart from each other, so they read as an accent and not as a pattern.
 * `rnd` >= 1 is what tells the shader (PictorialTrees).
 */
function addCurls(leaves, count, seed) {
    const rand = rng(seed)
    const picked = []
    const rim = leaves.filter((l) => l.centro > 0.8 && l.alto > 0.25 && l.n[1] > -0.25)
    if (!rim.length) return
    const reach = Math.max(...rim.map((l) => Math.hypot(...l.p.map((v, k) => v - rim[0].p[k]))))
    for (let tries = 0; picked.length < count && tries < count * 40; tries++) {
        const l = rim[Math.floor(rand() * rim.length)]
        const apart = reach * 0.42 * (1 - tries / (count * 40))
        if (picked.some((o) => Math.hypot(...o.p.map((v, k) => v - l.p[k])) < apart)) continue
        picked.push(l)
    }
    for (const l of picked) {
        const nl = Math.hypot(...l.n)
        l.rnd = 1 + l.rnd * 0.999
        l.size *= CURL_SCALE
        l.p = l.p.map((v, k) => v + l.n[k] / nl * l.size * CURL_LIFT)
    }
}

function scatterFruit(spec, rand) {
    const out = []
    if (!spec.fruit) return out
    const b = spec.blobs[0]
    for (let i = 0; i < spec.fruit.count; i++) {
        let x, y, z, l
        do { x = rand() * 2 - 1; y = rand() * 1.6 - 0.7; z = rand() * 2 - 1; l = Math.hypot(x, y, z) } while (l < 0.2 || l > 1)
        const k = 0.93 / l
        out.push({ p: [b.c[0] + x * k * b.r[0], b.c[1] + y * k * b.r[1], b.c[2] + z * k * b.r[2]], r: spec.fruit.size * (0.85 + rand() * 0.3) })
    }
    return out
}

// ── Trunk ───────────────────────────────────────────────────────────────────
const _v = () => new THREE.Vector3()
const _t = _v()
function bez(a, c, b, u, P, T) {
    P.copy(a).multiplyScalar((1 - u) ** 2).addScaledVector(c, 2 * u * (1 - u)).addScaledVector(b, u * u)
    T.copy(c).sub(a).multiplyScalar(2 * (1 - u)).addScaledVector(_t.copy(b).sub(c), 2 * u).normalize()
}

function tube(samples, sides, strand, g) {
    const ring0 = g.pos.length / 3
    const N = _v(), B = _v(), ref = _v()
    for (const { p, t, r } of samples) {
        ref.set(0, 0, 1); if (Math.abs(t.z) > 0.9) ref.set(1, 0, 0)
        N.crossVectors(t, ref).normalize(); B.crossVectors(t, N)
        for (let k = 0; k < sides; k++) {
            const th = (k / sides) * Math.PI * 2, cx = Math.cos(th), sx = Math.sin(th)
            const nx = N.x * cx + B.x * sx, ny = N.y * cx + B.y * sx, nz = N.z * cx + B.z * sx
            g.pos.push(p.x + nx * r, p.y + ny * r, p.z + nz * r); g.nor.push(nx, ny, nz); g.hebra.push(strand)
        }
    }
    for (let r = 0; r < samples.length - 1; r++) {
        for (let k = 0; k < sides; k++) {
            const a = ring0 + r * sides + k, b = ring0 + r * sides + ((k + 1) % sides)
            g.idx.push(a, a + sides, b, b, a + sides, b + sides)
        }
    }
}

/**
 * The blend's twisted strands, rebuilt to read as ONE trunk and to stay cheap:
 * strands braid TIGHT round the axis (spread < strand radius) up a gently
 * S-bent, leaning trunk to a fork, then split between the crown's blobs; a
 * few short roots dive into the ground. Fat at the foot, thin at the tips.
 * ~300 triangles for a 2-strand trunk with 3 roots.
 */
function buildTrunk(spec, rand, lod) {
    const g = { pos: [], nor: [], hebra: [], idx: [] }
    const t = spec.trunk
    if (!t) return g
    const SIDES = lod.sides
    const blobs = spec.blobs.filter((b) => !b.noTrunk)
    const targets = blobs.map((b) => new THREE.Vector3(b.c[0], b.c[1] + (b.type === 'cone' ? b.r[1] * 0.25 : -b.r[1] * 0.3), b.c[2]))
    const lowest = Math.min(...blobs.map((b) => (b.type === 'cone' ? b.c[1] : b.c[1] - b.r[1] * 0.6)))
    const avg = targets.reduce((a, v) => a.add(v), _v()).multiplyScalar(1 / targets.length)
    const forkY = Math.max(0.5, Math.min(lowest, targets.length > 1 ? lowest * (t.forkAt ?? 0.75) : lowest))
    const leanA = rand() * Math.PI * 2
    const fork = new THREE.Vector3(avg.x * 0.6 + Math.cos(leanA) * (t.lean ?? 0), forkY, avg.z * 0.6 + Math.sin(leanA) * (t.lean ?? 0))
    const base = new THREE.Vector3(0, -0.05, 0)
    const ctrl = base.clone().lerp(fork, 0.5)
    const sA = rand() * Math.PI * 2
    ctrl.x += Math.cos(sA) * (t.bend ?? 0.2); ctrl.z += Math.sin(sA) * (t.bend ?? 0.2)
    const P = _v(), T = _v(), C = _v(), N = _v(), Bv = _v(), ref = _v(), mainT = _v()
    const R = t.radius, S = Math.min(t.strands, lod.maxStrands), RINGS = lod.rings, BR = lod.branchRings
    bez(base, ctrl, fork, 1, C, mainT)
    for (let s = 0; s < S; s++) {
        const target = targets[targets.length > 1 ? s % targets.length : 0]
        const bctrl = fork.clone().addScaledVector(mainT, fork.distanceTo(target) * 0.45)
        const phase = (s / S) * Math.PI * 2
        const samples = []
        const total = RINGS + BR
        for (let i = 0; i <= total; i++) {
            const onTrunk = i <= RINGS
            const u = onTrunk ? i / RINGS : (i - RINGS) / BR
            if (onTrunk) bez(base, ctrl, fork, u, C, T)
            else bez(fork, bctrl, target, u, C, T)
            const gg = i / total
            ref.set(0, 0, 1); if (Math.abs(T.z) > 0.9) ref.set(1, 0, 0)
            N.crossVectors(T, ref).normalize(); Bv.crossVectors(T, N)
            const a = phase + gg * t.twist * Math.PI * 2
            const flare = onTrunk ? Math.max(0, 1 - u / 0.18) ** 2 : 0
            const forkBulge = onTrunk ? Math.exp(-(((u - 1) / 0.12) ** 2)) * 0.25 : 0
            // 2 strands need a fuller section each to read as one trunk
            const fat = S <= 2 ? 0.78 : 0.62
            const r = R * (fat * (1 - 0.62 * gg) + 0.35 * flare + forkBulge * 0.4)
            const spread = onTrunk ? r * 0.7 + R * 0.25 * flare : r * 0.55 * (1 - u)
            P.copy(C).addScaledVector(N, Math.cos(a) * spread).addScaledVector(Bv, Math.sin(a) * spread)
            samples.push({ p: P.clone(), t: T.clone(), r })
        }
        tube(samples, SIDES, rand(), g)
    }
    // a straight pole up through stacked tiers (pagoda)
    if (spec.poleTo) {
        const samples = []
        for (let j = 0; j <= 3; j++) samples.push({ p: new THREE.Vector3(0, forkY + (spec.poleTo - forkY) * j / 3, 0), t: new THREE.Vector3(0, 1, 0), r: R * 0.55 * (1 - 0.5 * j / 3) })
        tube(samples, SIDES, rand(), g)
    }
    // roots: short tapered tubes that dive into the ground
    const roots = Math.min(t.roots ?? 3, lod.roots)
    for (let k = 0; k < roots; k++) {
        const a = (k / roots) * Math.PI * 2 + 0.6 + rand() * 0.5
        const len = R * (3.2 + rand() * 1.6)
        const from = base.clone(); from.y = R * (2.2 + rand())
        const to = base.clone().add(_v().set(Math.cos(a) * len, -0.04, Math.sin(a) * len))
        const mid = base.clone().add(_v().set(Math.cos(a) * len * 0.35, R * 0.5, Math.sin(a) * len * 0.35))
        const samples = []
        for (let j = 0; j <= 3; j++) {
            bez(from, mid, to, j / 3, C, T)
            samples.push({ p: C.clone(), t: T.clone(), r: R * 0.55 * (1 - 0.75 * j / 3) })
        }
        tube(samples, 4, rand(), g)
    }
    return g
}

// ── Catalogue ───────────────────────────────────────────────────────────────
// Lab sizes (metres), scaled by `scale` to the ~3 m trees the first version
// planted (like the ones they replace), and then by TREE_SIZE / BUSH_SIZE.
const T = (o) => ({ scale: 0.72, kind: 'tree', ...o })
const B = (o) => ({ scale: 0.8, kind: 'bush', ...o })

/**
 * Island size of the plants, relative to the catalogue (compared at 1, 0.8,
 * 0.7 and 0.6 in the woods). At 1 the trees stood ~3 m, nearly three times
 * the character, with 2.2 m crowns: the woods read as a wall of leaves. At
 * 0.7 each tree read on its own but the island looked bare next to the old
 * blob trees; at 0.6 the crowns came down onto his head. Now 0.8 for trees
 * whose round crowns are wider clumps (see SHAPES), planted in groves. Everything scales
 * with it -- crowns, trunks, strokes, fruit, chunk bounds, colliders and blob
 * shadows (PictorialTrees).
 */
export const TREE_SIZE = 0.8
export const BUSH_SIZE = 0.7
/**
 * Heights shrink a little less than widths (trees only): the trunk keeps some
 * length, so the crown's underside stays near his head (~0.95 m) instead of
 * at his shoulders.
 */
const TREE_HEIGHT_KEEP = 0.3
/**
 * Leaves per plant follow size^LEAF_COUNT_EXP. scatterLeaves keeps the cover
 * (fewer leaves come out bigger), so a smaller crown gets fewer, slightly
 * larger strokes for its size (x1.2 at 0.7) -- 26 % fewer leaves for the
 * island, and the brushwork reads at the same scale on screen.
 */
const LEAF_COUNT_EXP = 1
/** Loose curls (see addCurls): per plant, their size against the strokes', and
 *  how far they stand off the crown (in card sizes). */
const CURLS = { tree: 6, bush: 1 }
const CURL_SCALE = 0.9
const CURL_LIFT = 0.18

/** n round clumps of radii r on a circle of radius R at height y. */
const ring = (R, y, r, n, a0) => Array.from({ length: n }, (_, i) => {
    const a = a0 + (i / n) * Math.PI * 2
    return { c: [Math.cos(a) * R, y, Math.sin(a) * R], r }
})

export const SHAPES = {
    // Crowns sit LOW and wide on a short trunk (bottom ~1 m, about the
    // character's head) and are covered by few BIG strokes: ~0.4 m cards,
    // ~1.8 card-areas of stroke per m² of crown surface (the old foliage's
    // cover). With half that, as before, every face was a sieve: the sky
    // showed through the columns and the crown read as loose confetti.
    //
    // Round crowns are CLUMPS, not one ball: a core with three lower balls
    // round it (and a top one on bola). Each ball lights as its own mass --
    // a lit top-side and a shaded underside -- which is what made the old
    // blob trees read as volume from afar, and the crown comes out wider and
    // with a bumpy outline. Strokes buried under a neighbour are re-drawn on
    // the outside (see buried()); counts keep the strokes per m² of the
    // single balls they replace.
    bola: T({ leaves: 545, leafSize: 0.58, shell: 0.78, jitter: 0.2, clumpJitter: true,
        blobs: [{ c: [0, 2.95, 0], r: [1.45, 1.2, 1.45] }, ...ring(1.05, 2.55, [0.95, 0.85, 0.95], 3, 0.4),
                { c: [0.25, 3.85, -0.2], r: [0.85, 0.72, 0.85], noTrunk: true }],
        trunk: { strands: 3, radius: 0.17, twist: 0.8, bend: 0.12, lean: 0.08 } }),
    frutal: T({ leaves: 505, leafSize: 0.58, shell: 0.78, jitter: 0.2, clumpJitter: true,
        blobs: [{ c: [0, 2.75, 0], r: [1.6, 1.12, 1.55] }, ...ring(1.15, 2.45, [0.95, 0.8, 0.95], 3, 1.1)], fruit: { count: 9, size: 0.13 },
        trunk: { strands: 3, radius: 0.18, twist: 0.6, bend: 0.25, lean: 0.12 } }),
    cubo: T({ leaves: 430, leafSize: 0.55, jitter: 0.06,
        blobs: [{ type: 'box', c: [0, 2.8, 0], r: [1.3, 1.2, 1.3], shell: 0.9, p: 10 }],
        trunk: { strands: 2, radius: 0.16, twist: 0.6, bend: 0.05 } }),
    cubos: T({ leaves: 510, leafSize: 0.55, jitter: 0.06,
        blobs: [{ type: 'box', c: [0, 2.2, 0], r: [1.2, 0.85, 1.2], rotY: 0.2, shell: 0.9, p: 10 }, { type: 'box', c: [0, 3.7, 0], r: [0.82, 0.62, 0.82], rotY: 1.0, shell: 0.9, p: 10, noTrunk: true }],
        trunk: { strands: 2, radius: 0.16, twist: 0.6, bend: 0.04 } }),
    // thicker tiers (no pole showing between them) and a small tier as the
    // tip instead of a ball narrower than one leaf
    pagoda: T({ leaves: 540, leafSize: 0.5, jitter: 0.08,
        blobs: [{ type: 'cyl', c: [0, 1.7, 0], r: [1.4, 0.36, 1.4], shell: 0.8, p: 4 }, { type: 'cyl', c: [0, 2.75, 0], r: [1.08, 0.33, 1.08], shell: 0.8, p: 4, noTrunk: true },
                { type: 'cyl', c: [0, 3.7, 0], r: [0.75, 0.3, 0.75], shell: 0.8, p: 4, noTrunk: true }, { type: 'cyl', c: [0, 4.5, 0], r: [0.45, 0.27, 0.45], shell: 0.75, p: 4, noTrunk: true }],
        trunk: { strands: 2, radius: 0.15, twist: 0.3, bend: 0.03 }, poleTo: 4.3 }),
    columna: T({ leaves: 390, leafSize: 0.53, jitter: 0.06,
        blobs: [{ type: 'cyl', c: [0, 2.75, 0], r: [1.05, 1.6, 1.05], shell: 0.88, p: 10 }],
        trunk: { strands: 2, radius: 0.14, twist: 0.4, bend: 0.03 } }),
    corazon: T({ leaves: 430, leafSize: 0.46, jitter: 0.08, scale: 0.8,
        blobs: [{ type: 'heart', c: [0, 3.0, 0], r: [1.3, 1.2, 1.12], shell: 0.88 }],
        trunk: { strands: 3, radius: 0.16, twist: 0.7, bend: 0.12 } }),
    // bushes: no trunk, never wider than ~1.1 m nor taller than ~half the
    // character (0.5 m on the island, see _placeBushes)
    caja: B({ leaves: 200, leafSize: 0.34, jitter: 0.06,
        blobs: [{ type: 'box', c: [0, 0.4, 0], r: [0.55, 0.4, 0.55], shell: 0.9, p: 10 }] }),
    dado: B({ leaves: 130, leafSize: 0.31, jitter: 0.06,
        blobs: [{ type: 'box', c: [0, 0.38, 0], r: [0.4, 0.38, 0.4], shell: 0.88, p: 5 }] }),
    barril: B({ leaves: 165, leafSize: 0.33, jitter: 0.06,
        blobs: [{ type: 'cyl', c: [0, 0.42, 0], r: [0.5, 0.42, 0.5], shell: 0.88, p: 10 }] }),
    bolita: B({ leaves: 130, leafSize: 0.38, shell: 0.75, jitter: 0.2,
        blobs: [{ c: [0, 0.42, 0], r: [0.56, 0.44, 0.56] }] }),
}

/**
 * Per quality: leaf density and trunk detail. Density is relative to the
 * catalogue's counts; fewer leaves come out bigger (same cover), so keep it
 * from dropping far: at 0.45 the strokes grew to 0.6 m blots.
 */
export function treeLod(quality) {
    // `far`: distant crowns keep fewer, bigger strokes -- [from m, to m, share
    // kept]. Phones only on High; a desktop has the vertices to spare.
    if (quality?.isLow) return { far: quality.isMobile ? [9, 30, 0.3] : [12, 40, 0.45], density: 0.55, sides: 4, rings: 5, branchRings: 3, maxStrands: 2, roots: 3 }
    if (quality?.isMobileHigh) return { far: [11, 38, 0.4], density: 0.75, sides: 5, rings: 6, branchRings: 4, maxStrands: 2, roots: 3 }
    return { far: [100, 101, 1], density: 1, sides: 5, rings: 7, branchRings: 4, maxStrands: 3, roots: 3 }
}

/** Scale every length of a spec (positions, radii, leaf size, trunk). */
function scaled(spec) {
    const tree = spec.kind === 'tree'
    const size = tree ? TREE_SIZE : BUSH_SIZE
    const k = spec.scale * size
    // the whole crown rises by what its lowest centre would keep: tiers and
    // stacked boxes keep their spacing
    const lift = tree ? Math.min(...spec.blobs.map((b) => b.c[1])) * spec.scale * (1 - size) * TREE_HEIGHT_KEEP : 0
    return {
        ...spec,
        leafSize: spec.leafSize * k,
        poleTo: spec.poleTo && spec.poleTo * k + lift,
        blobs: spec.blobs.map((b) => ({ ...b, c: [b.c[0] * k, b.c[1] * k + lift, b.c[2] * k], r: b.r.map((v) => v * k) })),
        trunk: spec.trunk && { ...spec.trunk, radius: spec.trunk.radius * k, bend: (spec.trunk.bend ?? 0.2) * k, lean: (spec.trunk.lean ?? 0) * k },
        fruit: spec.fruit && { ...spec.fruit, size: spec.fruit.size * k },
    }
}

/**
 * Every variant of a clumped crown gets its own silhouette: the balls round
 * the core slide round it (±0.45 rad), in and out (±15 %), up and down and
 * grow or shrink (±15 %). With the clumps fixed, every bola was the same
 * cloud turned another way, and side by side the woods read as copies.
 */
function jitterClumps(spec, rand) {
    const core = spec.blobs[0]
    spec.blobs = spec.blobs.map((b, i) => {
        if (i === 0) return b
        const dx = b.c[0] - core.c[0], dz = b.c[2] - core.c[2]
        const a = Math.atan2(dz, dx) + (rand() - 0.5) * 0.9
        const d = Math.hypot(dx, dz) * (0.85 + rand() * 0.3)
        const k = 0.85 + rand() * 0.3
        return {
            ...b,
            c: [core.c[0] + Math.cos(a) * d, b.c[1] + (rand() - 0.5) * 0.3 * b.r[1], core.c[2] + Math.sin(a) * d],
            r: b.r.map((v) => v * k),
        }
    })
}

/** Build one variant of a shape. */
export function buildShape(name, seed, lod) {
    const spec = scaled(SHAPES[name])
    if (spec.clumpJitter) jitterClumps(spec, rng(seed * 31 + 7))
    const rand = rng(seed * 7919 + 13)
    const size = spec.kind === 'tree' ? TREE_SIZE : BUSH_SIZE
    // Crown bounds (vertical cylinder): chunk bounds and the see-through test.
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity
    for (const b of spec.blobs) {
        const h = Math.max(b.r[0], b.r[2]) * (b.type === 'heart' ? 1.2 : 1)
        const dy = b.r[1] * (b.type === 'heart' ? 1.25 : 1)
        x0 = Math.min(x0, b.c[0] - h); x1 = Math.max(x1, b.c[0] + h)
        z0 = Math.min(z0, b.c[2] - h); z1 = Math.max(z1, b.c[2] + h)
        y0 = Math.min(y0, b.c[1] - (b.type === 'cone' ? 0 : dy)); y1 = Math.max(y1, b.c[1] + dy)
    }
    const leaves = scatterLeaves(spec, rand, lod.density * size ** LEAF_COUNT_EXP)
    addCurls(leaves, CURLS[spec.kind], seed * 31 + 5)
    // Which strokes a distant crown gives up first (LEAF_LOD in PictorialTrees):
    // an even spread, since they were scattered in random order. Curls stay.
    leaves.forEach((l, i) => { l.rank = l.rnd >= 1 ? 0 : (i + 0.5) / leaves.length })
    return {
        name,
        kind: spec.kind,
        crown: { x: (x0 + x1) / 2, z: (z0 + z1) / 2, r: Math.max(x1 - x0, z1 - z0) / 2, y0, y1 },
        leaves,
        fruit: scatterFruit(spec, rand),
        trunk: buildTrunk(spec, rand, lod),
        proxy: spec.blobs.map((b) => ({ type: b.type, c: b.c, r: b.r, rotY: b.rotY ?? 0 })),
        top: Math.max(...spec.blobs.map((b) => b.c[1] + b.r[1])),
    }
}
