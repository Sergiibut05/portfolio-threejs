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
 *   leaves:  [{ p:[x,y,z], n:[x,y,z], rnd, centro, abajo, size, roll }]
 *   trunk:   { pos:[], nor:[], hebra:[], idx:[] }   (empty for bushes)
 *   proxy:   [{ type, c, r, rotY }]                  crown volumes, for shadows
 *   fruit:   [{ p:[x,y,z], r }]
 */
import * as THREE from 'three'

// ── Colour ramps (one row each of a small texture; see PictorialTrees) ──────
// One hue per ramp: dark core → lit rim. Mixing two palettes on one crown
// (flowers over leaves) was tried and dropped -- it read as noise.
export const RAMPS = {
    hoja:    [[0.155, '#1d4a2a'], [0.30, '#33703f'], [0.47, '#5f9c48'], [0.60, '#8fc25a'], [0.90, '#c6e48a']],
    seto:    [[0.155, '#163f2a'], [0.30, '#2a6640'], [0.47, '#4b8f52'], [0.60, '#77b562'], [0.90, '#a9d68a']],
    pino:    [[0.155, '#0e2a22'], [0.30, '#1f4a3a'], [0.47, '#4f8a52'], [0.60, '#a7cf6a'], [0.90, '#e6f2b0']],
    menta:   [[0.155, '#174a3c'], [0.30, '#2a7259'], [0.47, '#4fa883'], [0.60, '#86cfa8'], [0.90, '#c3ecd3']],
    naranja: [[0.155, '#5c2410'], [0.30, '#9a4119'], [0.47, '#d9712c'], [0.60, '#f09a4a'], [0.90, '#ffd2a0']],
    dorado:  [[0.155, '#5a3a0a'], [0.30, '#a8741a'], [0.47, '#e9b72e'], [0.60, '#f8d86e'], [0.90, '#fff4c8']],
    rosa:    [[0.155, '#7a2d4d'], [0.30, '#b8517a'], [0.47, '#e889ad'], [0.60, '#f7b6cf'], [0.90, '#ffe1ec']],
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
const VOLUME = { cone: 1 / 3, box: 1.9, cyl: 1.5, heart: 1.0 }
const blobVolume = (b) => (VOLUME[b.type] ?? 1) * b.r[0] * b.r[1] * b.r[2]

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

function scatterLeaves(spec, rand, density) {
    const out = []
    const vols = spec.blobs.map(blobVolume)
    const total = vols.reduce((a, v) => a + v, 0)
    const shell = spec.shell ?? 0.55
    const count = Math.round(spec.leaves * density)
    const size = spec.leafSize / Math.sqrt(density) // fewer leaves, same cover
    for (let i = 0; i < count; i++) {
        let pick = rand() * total, bi = 0
        while (pick > vols[bi] && bi < vols.length - 1) pick -= vols[bi++]
        const b = spec.blobs[bi]
        const s = sampleBlob(b, rand, shell)
        if (s.implicit) { // pull cards in: their EDGES, not centres, sit on the surface
            const ins = size * 0.32
            s.p = s.p.map((v, k) => v * Math.max(0.5, 1 - ins / b.r[k]))
        }
        const p = rotY(s.p, b.rotY ?? 0), n0 = rotY(s.n, b.rotY ?? 0)
        const nl = Math.hypot(...n0), j = spec.jitter ?? 0.3
        out.push({
            p: [b.c[0] + p[0], b.c[1] + p[1], b.c[2] + p[2]],
            n: n0.map((v) => v / nl + (rand() - 0.5) * j),
            rnd: rand(), centro: s.centro, abajo: s.abajo,
            size: size * (0.75 + rand() * 0.5), roll: rand() * Math.PI * 2,
        })
    }
    return out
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
// Lab sizes (metres), scaled by `scale` to the island's trees (~3–3.5 m tall,
// like the ones they replace). `variants` builds that many seeds per shape.
const T = (o) => ({ scale: 0.72, kind: 'tree', ...o })
const B = (o) => ({ scale: 0.8, kind: 'bush', ...o })

export const SHAPES = {
    bola: T({ leaves: 400, leafSize: 0.4, shell: 0.65, jitter: 0.22,
        blobs: [{ c: [0, 3.1, 0], r: [1.3, 1.2, 1.3] }],
        trunk: { strands: 3, radius: 0.16, twist: 0.8, bend: 0.12, lean: 0.08 } }),
    frutal: T({ leaves: 420, leafSize: 0.4, shell: 0.65, jitter: 0.22,
        blobs: [{ c: [0, 2.9, 0], r: [1.45, 1.15, 1.4] }], fruit: { count: 9, size: 0.13 },
        trunk: { strands: 3, radius: 0.17, twist: 0.6, bend: 0.25, lean: 0.12 } }),
    cubo: T({ leaves: 700, leafSize: 0.27, jitter: 0.06,
        blobs: [{ type: 'box', c: [0, 3.0, 0], r: [1.15, 1.05, 1.15], shell: 0.9, p: 10 }],
        trunk: { strands: 2, radius: 0.16, twist: 0.6, bend: 0.05 } }),
    cubos: T({ leaves: 760, leafSize: 0.26, jitter: 0.06,
        blobs: [{ type: 'box', c: [0, 2.3, 0], r: [1.05, 0.75, 1.05], rotY: 0.2, shell: 0.9, p: 10 }, { type: 'box', c: [0, 3.75, 0], r: [0.7, 0.55, 0.7], rotY: 1.0, shell: 0.9, p: 10, noTrunk: true }],
        trunk: { strands: 2, radius: 0.16, twist: 0.6, bend: 0.04 } }),
    pagoda: T({ leaves: 620, leafSize: 0.25, jitter: 0.08,
        blobs: [{ type: 'cyl', c: [0, 1.7, 0], r: [1.25, 0.3, 1.25], shell: 0.8, p: 4 }, { type: 'cyl', c: [0, 2.75, 0], r: [0.95, 0.27, 0.95], shell: 0.8, p: 4, noTrunk: true },
                { type: 'cyl', c: [0, 3.7, 0], r: [0.65, 0.25, 0.65], shell: 0.8, p: 4, noTrunk: true }, { c: [0, 4.4, 0], r: [0.32, 0.3, 0.32], noTrunk: true }],
        trunk: { strands: 2, radius: 0.15, twist: 0.3, bend: 0.03 }, poleTo: 4.3 }),
    columna: T({ leaves: 560, leafSize: 0.25, jitter: 0.06,
        blobs: [{ type: 'cyl', c: [0, 2.9, 0], r: [0.78, 1.55, 0.78], shell: 0.88, p: 10 }],
        trunk: { strands: 2, radius: 0.14, twist: 0.4, bend: 0.03 } }),
    corazon: T({ leaves: 680, leafSize: 0.26, jitter: 0.08, scale: 0.8,
        blobs: [{ type: 'heart', c: [0, 3.2, 0], r: [1.15, 1.05, 1.0], shell: 0.88 }],
        trunk: { strands: 3, radius: 0.16, twist: 0.7, bend: 0.12 } }),
    // bushes: no trunk, never wider than ~1.1 m
    caja: B({ leaves: 260, leafSize: 0.21, jitter: 0.06,
        blobs: [{ type: 'box', c: [0, 0.48, 0], r: [0.55, 0.48, 0.55], shell: 0.9, p: 10 }] }),
    dado: B({ leaves: 170, leafSize: 0.19, jitter: 0.06,
        blobs: [{ type: 'box', c: [0, 0.38, 0], r: [0.4, 0.38, 0.4], shell: 0.88, p: 5 }] }),
    barril: B({ leaves: 230, leafSize: 0.21, jitter: 0.06,
        blobs: [{ type: 'cyl', c: [0, 0.52, 0], r: [0.5, 0.52, 0.5], shell: 0.88, p: 10 }] }),
    bolita: B({ leaves: 170, leafSize: 0.28, shell: 0.65, jitter: 0.2,
        blobs: [{ c: [0, 0.52, 0], r: [0.56, 0.52, 0.56] }] }),
}

/** Per quality: leaf density and trunk detail. */
export function treeLod(quality) {
    if (quality?.isLow) return { density: 0.45, sides: 4, rings: 5, branchRings: 3, maxStrands: 2, roots: 3 }
    if (quality?.isMobileHigh) return { density: 0.65, sides: 5, rings: 6, branchRings: 4, maxStrands: 2, roots: 3 }
    return { density: 0.85, sides: 5, rings: 7, branchRings: 4, maxStrands: 3, roots: 3 }
}

/** Scale every length of a spec (positions, radii, leaf size, trunk). */
function scaled(spec) {
    const k = spec.scale
    return {
        ...spec,
        leafSize: spec.leafSize * k,
        poleTo: spec.poleTo && spec.poleTo * k,
        blobs: spec.blobs.map((b) => ({ ...b, c: b.c.map((v) => v * k), r: b.r.map((v) => v * k) })),
        trunk: spec.trunk && { ...spec.trunk, radius: spec.trunk.radius * k, bend: (spec.trunk.bend ?? 0.2) * k, lean: (spec.trunk.lean ?? 0) * k },
        fruit: spec.fruit && { ...spec.fruit, size: spec.fruit.size * k },
    }
}

/** Build one variant of a shape. */
export function buildShape(name, seed, lod) {
    const spec = scaled(SHAPES[name])
    const rand = rng(seed * 7919 + 13)
    return {
        name,
        kind: spec.kind,
        leaves: scatterLeaves(spec, rand, lod.density),
        fruit: scatterFruit(spec, rand),
        trunk: buildTrunk(spec, rand, lod),
        proxy: spec.blobs.map((b) => ({ type: b.type, c: b.c, r: b.r, rotY: b.rotY ?? 0 })),
        top: Math.max(...spec.blobs.map((b) => b.c[1] + b.r[1])),
    }
}
