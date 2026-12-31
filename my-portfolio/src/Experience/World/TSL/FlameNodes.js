import * as THREE from 'three'
import {
    abs, cameraWorldMatrix, float, fract, fwidth, length, max, min, mix, select,
    sin, smoothstep, vec2, vec3, vec4
} from 'three/tsl'
import { falloff } from './NoiseNodes.js'

/**
 * The island's fire, shared by the campfire (Fire.js) and the torches
 * (Torches.js): a flame DRAWN on a card that faces the camera.
 *
 * Every tongue is a drop with a pointed top, and they are melted into one
 * another (a smooth minimum of distances), so the whole is a single shape with
 * one outline. The colour is the distance to that outline: orange at the edge,
 * yellow inside, as if lit from within, and never white.
 *
 * No noise and nothing eats it: a hole in a flame reads as an empty shell.
 * The tongues share the big sway and only differ in a ripple, so that two of
 * them never cross and close a gap between them. Keep the side ones short for
 * the same reason (checked over 1500 instants: no hole).
 *
 * Flame units: x from -0.5 to 0.5, y from -0.05 to 1.3, for a fire about 1 tall.
 */

/** x, half width, height, phase, how much faster than the tall one. */
export const CAMPFIRE = {
    tongues: [
        [0, 0.2, 0.68, 0, 1],
        [-0.15, 0.135, 0.33, 2.1, 1.25],
        [0.155, 0.135, 0.4, 4.0, 1.15],
        [-0.26, 0.08, 0.17, 1.1, 1.5],
        [0.265, 0.075, 0.14, 5.2, 1.6]
    ],
    // x, half width, phase: what comes off the top, rises and shrinks away.
    licks: [[-0.03, 0.06, 0], [0.07, 0.05, 0.5]]
}
export const TORCH = {
    tongues: [
        [0, 0.225, 0.66, 0, 1],
        [-0.13, 0.15, 0.3, 2.1, 1.25],
        [0.135, 0.15, 0.36, 4.0, 1.15]
    ],
    licks: [[0.02, 0.055, 0]]
}
export const FLAME_CARD = { width: 1.1, low: -0.08, high: 1.36 }

const TIP = 0.006

/** Distance to a drop standing on the origin: round below (r), a point at h. */
function drop(p, r, tip, h) {
    const x = abs(p.x)
    const b = r.sub(tip).div(h)
    const a = b.mul(b).oneMinus().max(0.0001).sqrt()
    const k = p.y.mul(a).sub(x.mul(b))
    return select(k.lessThan(0), length(vec2(x, p.y)).sub(r),
        select(k.greaterThan(a.mul(h)), length(vec2(x, p.y.sub(h))).sub(tip), x.mul(a).add(p.y.mul(b)).sub(r)))
}

/** Two distances melted together over k. */
function melt(a, b, k) {
    const h = max(float(k).sub(abs(a.sub(b))), 0).div(k)
    return min(a, b).sub(h.mul(h).mul(k * 0.25))
}

/**
 * @param {Node} p    vec2, flame units
 * @param {Node} t    seconds, with each fire's own offset
 * @param {object} kind CAMPFIRE or TORCH
 * @param {object} u  uniforms: edge, mid, inner, heart (colours), glow, sway
 * @returns {{color: Node, inside: Node}} inside: over 0 where there is flame
 */
export function flame(p, t, kind, u) {
    const y = p.y.max(0)
    let d = null
    for (const [cx, r, h, phase, quick] of kind.tongues) {
        const tall = sin(t.mul(4.3 * quick).add(phase)).mul(0.16)
            .add(sin(t.mul(7.1 * quick).add(phase * 1.7)).mul(0.09)).add(1).mul(h)
        const bend = y.mul(y).mul(0.17).mul(sin(t.mul(2.1)))
            .add(y.mul(0.12).mul(sin(y.mul(6.2).sub(t.mul(5.6)).add(phase * 0.22)))).mul(u.sway)
        const x = p.x.sub(y.div(0.7).min(1).mul(-0.12).add(1).mul(cx)).sub(bend)
        const one = drop(vec2(x, p.y.sub(0.15 + cx * cx * 1.1)), float(r), float(TIP), tall)
        d = d ? melt(d, one, 0.09) : one
    }
    for (const [cx, r, phase] of kind.licks) {
        const life = fract(t.mul(0.8).add(phase))
        const size = life.div(0.25).min(1).mul(life.oneMinus().max(0.0001).pow(0.8))
        const x = p.x.sub(cx).sub(sin(life.mul(5).add(t).add(phase * 9)).mul(0.07))
        const one = drop(vec2(x, p.y.sub(life.mul(0.62).add(0.62))),
            size.mul(r).add(0.001), size.mul(0.0025), size.mul(r * 2.4).add(0.004))
        d = melt(d, one, 0.06)
    }
    const inside = d.negate().toVar()
    // Hotter low down: the edge goes from orange to amber at the foot.
    const heat = inside.add(falloff(0.35, 0, p.y).mul(0.055)).sub(y.mul(0.012))
    const inner = mix(mix(mix(u.edge, u.mid, smoothstep(0, 0.05, heat)),
        u.inner, smoothstep(0.055, 0.105, heat)), u.heart, smoothstep(0.115, 0.17, heat))
    return { color: inner.mul(u.glow), inside }
}

/**
 * Where a corner of the card goes, from the fire's foot. Upright from the
 * side, and leaning back halfway with a camera that looks down on it, or from
 * above it would be seen squashed.
 */
export function flameCard(p, size) {
    const right = cameraWorldMatrix.mul(vec4(1, 0, 0, 0)).xyz
    const up = mix(vec3(0, 1, 0), cameraWorldMatrix.mul(vec4(0, 1, 0, 0)).xyz, 0.5).normalize()
    return right.mul(p.x).add(up.mul(p.y)).mul(size)
}

/** The card itself, its positions already in flame units. */
export function flameCardGeometry() {
    const { width, low, high } = FLAME_CARD
    return new THREE.PlaneGeometry(width, high - low).translate(0, (high + low) / 2, 0)
}

/** On screen, after ACES: orange, amber, butter yellow. */
export const FLAME_COLORS = { edge: '#ff5a14', mid: '#ff8620', inner: '#ffae2b', heart: '#ffd35a' }

/**
 * The outline, one pixel soft. Through the transparent pass only so that it
 * goes after the halo and covers it; it is solid, and writes its depth.
 */
export function cutFlame(material, inside) {
    material.transparent = true
    material.depthWrite = true
    material.opacityNode = inside.div(fwidth(inside).max(1e-5)).add(0.5).clamp(0, 1)
    material.alphaTest = 0.05
}
