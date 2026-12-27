import * as THREE from 'three'

/**
 * Shells, starfish and driftwood drawn in code, coloured by vertex. Used on the
 * tide line (BeachFinds) and as the doors of the sandcastle (SandCastle).
 *
 * Each is about ONE unit across, lies on y = 0 looking up, and is a bare skin:
 * draw it DoubleSide. Colours are the beach's own pastels: pale enough to stand
 * out on dry sand (beige), wet sand (brown) and at night.
 */
const C = (hex) => new THREE.Color(hex)
export const SHELL = {
    cream: { pale: C(0xfff6e6), deep: C(0xf0b795) },
    pink: { pale: C(0xffe9e6), deep: C(0xee8f98) },
    peach: { pale: C(0xffedd9), deep: C(0xf79f74) },
    lilac: { pale: C(0xf6edff), deep: C(0xb396dc) }
}
export const STAR = {
    coral: { pale: C(0xffc2a6), deep: C(0xf0684f) },
    mustard: { pale: C(0xffeeb0), deep: C(0xeeb02f) }
}
const WOOD = { pale: C(0xe6d2b6), deep: C(0x7d6350), cut: C(0xf4e3c6) }

const _c = new THREE.Color()
const smooth = THREE.MathUtils.smoothstep

/** A sheet of nu x nv quads: `at(u, v, p)` fills p and returns its colour. */
function sheet(nu, nv, at, closed = false) {
    const cols = closed ? nu : nu + 1
    const pos = [], col = [], index = []
    const p = new THREE.Vector3()
    for (let j = 0; j <= nv; j++) {
        for (let i = 0; i < cols; i++) {
            const c = at(i / nu, j / nv, p)
            pos.push(p.x, p.y, p.z)
            col.push(c.r, c.g, c.b)
        }
    }
    for (let j = 0; j < nv; j++) {
        for (let i = 0; i < nu; i++) {
            const a = j * cols + i, b = j * cols + (i + 1) % cols
            index.push(a, b, b + cols, a, b + cols, a + cols)
        }
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
    g.setIndex(index)
    g.computeVertexNormals()
    return g
}

/** Fan with soft ribs. The hinge is at the origin and the fan opens to -z. */
export function scallop({ pale, deep }, ribs = 7) {
    const fan = sheet(ribs * 4, 7, (u, v, p) => {
        const s = u * 2 - 1
        const rib = Math.cos(s * ribs * Math.PI)            // 1 on the crest
        const a = s * 1.2
        const r = v * (1 - 0.13 * s * s) * (1 + 0.035 * rib * v)
        const dome = Math.pow(Math.sin(Math.PI * Math.min(1, 0.1 + v * 0.9)), 0.7) * Math.sqrt(1 - 0.8 * s * s)
        p.set(Math.sin(a) * r * 0.66, 0.26 * dome + 0.035 * rib * v * dome, -Math.cos(a) * r)
        const band = 0.5 + 0.5 * Math.cos(v * 13)
        return _c.copy(deep).lerp(pale, THREE.MathUtils.clamp(0.42 + 0.34 * rib + 0.3 * band * v - 0.25 * (1 - v), 0, 1))
    })
    // The two little ears by the hinge.
    const ears = sheet(6, 2, (u, v, p) => {
        const s = u * 2 - 1
        p.set(s * (0.27 - 0.06 * v), 0.05 + 0.06 * Math.sin(v * Math.PI) * (1 - s * s * 0.6), 0.05 - v * 0.24)
        return _c.copy(deep).lerp(pale, 0.35)
    })
    return [fan, ears]
}

/** A smooth clam valve with rings of growth round its beak. Hinge as the scallop. */
export function clam({ pale, deep }) {
    return [sheet(20, 6, (u, v, p) => {
        const t = u * 2 * Math.PI
        // A rounded triangle, drawn as rings that all grow out of the beak.
        const x = Math.sin(t) * 0.5 * (1 - 0.24 * Math.cos(t)), z = -0.4 + 0.4 * Math.cos(t)
        const r = v ** 0.85
        const y = 0.27 * Math.sqrt(1 - v ** 3) * (1 - 0.12 * v)
        p.set(x * r + 0.03 * (1 - v), y, -0.1 + (z + 0.1) * r)
        return _c.copy(pale).lerp(deep, 0.1 + 0.65 * (0.5 + 0.5 * Math.cos(v * 15)))
    }, true)]
}

/** Sea snail on its side: a tube that grows as it winds, tip at -x, mouth at +x. */
export function conch({ pale, deep }) {
    const TURNS = 3.6, GROWTH = Math.log(1.62), NV = 40
    const pt = (theta, a, k, p) => {
        const s = Math.exp(GROWTH * (theta / (2 * Math.PI) - TURNS))
        // Low rounded knobs along the shoulder.
        const knob = 1 + 0.12 * Math.max(0, Math.cos(a - 0.7)) * Math.max(0, Math.cos(theta * 7))
        const out = s * (0.2 + 0.23 * Math.cos(a) * k * knob)
        return p.set(s * 0.86 - 0.62 + s * 0.27 * Math.sin(a) * k, Math.cos(theta) * out, Math.sin(theta) * out)
    }
    const END = TURNS * 2 * Math.PI
    const tube = sheet(9, NV, (u, v, p) => {
        const lip = 1 + 0.22 * smooth(v, 0.93, 1)      // the mouth flares
        const a = u * 2 * Math.PI
        pt(v * END, a, lip, p)
        const band = 0.5 + 0.5 * Math.sin(a - 0.4)
        return _c.copy(pale).lerp(deep, 0.9 * smooth(band, 0.3, 0.9))
    }, true)
    const mouth = sheet(9, 2, (u, v, p) => {
        pt(END - v * 0.35, u * 2 * Math.PI, 1.22 * (1 - v * 0.95), p)
        return _c.copy(deep).lerp(pale, 0.35 - 0.35 * v)
    }, true)
    return [tube, mouth]
}

/** Fat five-armed starfish, arms a little bent, with a row of pale dots. */
export function starfish({ pale, deep }, random) {
    const bend = Array.from({ length: 5 }, () => (random() - 0.5) * 0.5)
    const long = Array.from({ length: 5 }, () => 0.94 + random() * 0.12)
    const at = (a, rho, p) => {
        const arm = Math.round(a / (Math.PI * 0.4)), off = a - arm * Math.PI * 0.4
        const i = (arm + 5) % 5
        const c = Math.pow(0.5 + 0.5 * Math.cos(off * 5), 1.5)
        const r = rho * (0.215 + 0.285 * c * long[i])
        // Round over the edge; the tips stay thinner than the middle.
        const y = 0.17 * Math.sqrt(Math.max(0, 1 - rho ** 3)) * (1 - 0.45 * smooth(r, 0.05, 0.5))
        const t = a + bend[i] * r * c
        return p.set(Math.sin(t) * r, y, -Math.cos(t) * r)
    }
    const body = sheet(50, 6, (u, v, p) => {
        const a = u * 2 * Math.PI
        at(a, v, p)
        return _c.copy(deep).lerp(pale, 0.3 * (1 - v)).multiplyScalar(1 - 0.18 * smooth(v, 0.7, 1))
    }, true)
    const parts = [body]
    const p = new THREE.Vector3()
    for (let i = -1; i < 15; i++) {
        const k = i < 0 ? 0 : (i % 3) + 1
        at(Math.floor(Math.max(i, 0) / 3) * Math.PI * 0.4, k * 0.235, p)
        const size = 0.034 - 0.005 * k
        const dot = new THREE.CircleGeometry(size, 6).rotateX(-Math.PI / 2)
        const q = dot.attributes.position
        q.setY(0, size * 0.55)      // the middle: a low bead
        dot.translate(p.x, p.y - 0.001, p.z)
        dot.computeVertexNormals()
        dot.setAttribute('color', new THREE.Float32BufferAttribute(Array.from({ length: q.count }, () => pale.toArray()).flat(), 3))
        dot.deleteAttribute('uv')
        parts.push(dot)
    }
    return parts
}

/** A tapered branch along `points` ([x, y, z, radius]), closed with pale cuts. */
function branch(points, sides, steps, random) {
    const curve = new THREE.CatmullRomCurve3(points.map(([x, y, z]) => new THREE.Vector3(x, y, z)))
    const frames = curve.computeFrenetFrames(steps, false)
    const grain = Array.from({ length: sides }, () => random())
    const axis = new THREE.Vector3()
    const ring = (t, a, k, p) => {
        const j = Math.round(t * steps)
        const at = t * (points.length - 1), i = Math.min(points.length - 2, Math.floor(at))
        const r = THREE.MathUtils.lerp(points[i][3], points[i + 1][3], smooth(at - i, 0, 1)) * k
        curve.getPoint(t, axis)
        return p.copy(axis).addScaledVector(frames.normals[j], Math.cos(a) * r).addScaledVector(frames.binormals[j], Math.sin(a) * r)
    }
    // Long soft grooves that come and go along the grain.
    const bark = sheet(sides, steps, (u, v, p) => {
        const i = Math.round(u * sides) % sides
        const groove = (i % 2) * smooth(Math.sin(v * 7 + grain[i] * 6.3), -0.5, 0.3)
        ring(v, u * 2 * Math.PI, 1 - 0.13 * groove, p)
        return _c.copy(WOOD.pale).lerp(WOOD.deep, groove * 0.8 + 0.1 * grain[i])
    }, true)
    const cuts = [0, 1].map((end) => sheet(sides, 2, (u, v, p) => {
        ring(end, u * 2 * Math.PI, 1 - v, p)
        return _c.copy(WOOD.deep).lerp(WOOD.cut, v < 0.1 ? 0.5 : 1)
    }, true))
    return [bark, ...cuts]
}

/** Sea-washed log along x, ~1 unit long, with a broken-off stub. */
export function driftwood(random) {
    const s = random() < 0.5 ? -1 : 1
    return [
        ...branch([[-0.5, 0.015, 0.12 * s, 0.03], [-0.29, 0.01, -0.02 * s, 0.056], [-0.05, 0.0, -0.06 * s, 0.054], [0.19, 0.005, 0.0, 0.07], [0.34, 0.01, 0.07 * s, 0.056], [0.5, 0.03, 0.06 * s, 0.036]], 16, 24, random),
        ...branch([[0.18, 0.0, 0.0, 0.05], [0.12, 0.08, -0.05 * s, 0.034], [0.03, 0.125, -0.12 * s, 0.028]], 10, 5, random)
    ]
}
