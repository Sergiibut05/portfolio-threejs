/**
 * Cliff shader — painted strata for the patio's cliffs (Petit Planet's banks):
 * a crumbly cream lip under the grass, peach, gold, a whitish pebbly seam,
 * bright yellow and ochre at the foot, in soft horizontal smears.
 *
 * The bands do not follow plain height. The model has two wavy ledges, and
 * CliffWalls bakes, per vertex, how far each point is from them and from the
 * wall's top (`aStrata`, metres), so every seam runs along its real ledge.
 *
 * Everything is read from positionGeometry: positionWorld.y is bent by the
 * planet's curvature and the bands would slide as the player walks.
 *
 * Seven fetches, none mipmapped (so no derivatives): two for the smears, two for
 * the ragged edges, three for clods and pebbles.
 */
import * as THREE from 'three'
import {
    Fn, float, vec2, vec3, vec4, uniform, attribute, texture, positionGeometry,
    positionWorld, cameraPosition, floor, fract, length, mix, smoothstep, abs,
    normalize, normalGeometry, transformNormalToView
} from 'three/tsl'
import { hashTexture, smoothNoiseTexture, falloff } from './NoiseNodes.js'
import { dayNightLitTint } from '../DayNight.js'

export function createCliffUniforms() {
    const c = (hex) => uniform(new THREE.Color(hex))
    return {
        uCrumb: c(0xfccf84),       // crumbly lip under the grass
        uCrumbDark: c(0xd98d4e),   // its shaded lower edge, and the dark pebbles
        uPeach: c(0xf7b578),       // top band
        uGold: c(0xf4c272),        // around the upper ledge
        uGoldDeep: c(0xf6c069),    // under the upper ledge
        uYellow: c(0xfcda78),      // over and under the lower ledge
        uOchre: c(0xdcab50),       // foot
        uLip: c(0xfbdd9f),         // top of the upper ledge
        uSeam: c(0xfff0cb),        // top of the lower ledge, and the pale pebbles
        uCrumbDepth: uniform(0.42),  // m under the wall's top (the border hides ~0.3)
        uSmear: uniform(0.13),
        uRagged: uniform(0.09),
        uPebbles: uniform(1)
    }
}

/** One pebble per 3D cell: a ball cut by the wall, so it needs no unwrap. */
const pebble = (p, cell, shift) => {
    const q = p.div(cell).add(shift)
    const c = floor(q)
    const h = texture(hashTexture, vec2(c.x.add(c.z.mul(37)), c.y.add(c.z.mul(17))).add(0.5).div(256)).level(0).toVar()
    const r = h.w.mul(h.w).mul(0.26).add(0.16)
    const d = fract(q).sub(mix(vec3(r), vec3(r.oneMinus()), h.xyz)).div(r).toVar()
    return {
        cover: falloff(1, 0.72, length(d)),
        pick: fract(h.x.mul(7.3).add(h.w.mul(3.1))),
        tone: fract(h.y.mul(5.7).add(h.z.mul(2.3))),
        up: d.y
    }
}

/**
 * The ledges' tops look up and would take the sun like ground: a hard bright
 * ribbon with the model's polygon edges. Lit nearly as the wall instead, the
 * ledge is drawn by the paint, which has soft ragged edges.
 */
export const cliffNormalNode = Fn(() => {
    return transformNormalToView(normalize(normalGeometry.mul(vec3(1, 0.3, 1))))
})()

export const cliffColorNode = (u) => Fn(() => {
    const p = positionGeometry
    const strata = attribute('aStrata', 'vec3')

    // Horizontal streaks: metres long, a hand tall. The wall turns, so both
    // ground axes are read and averaged: whichever runs along it shows.
    const sv = p.y.mul(9)
    const s = texture(smoothNoiseTexture, vec2(p.x.mul(0.9), sv).div(256)).level(0)
        .add(texture(smoothNoiseTexture, vec2(p.z.mul(0.9).add(91.3), sv.add(37.7)).div(256)).level(0))
        .mul(0.5).sub(0.5).toVar()
    // Crumbs: rounder and smaller, for the edges.
    const k = texture(smoothNoiseTexture, vec2(p.x.mul(6), p.y.mul(5)).div(256)).level(0)
        .add(texture(smoothNoiseTexture, vec2(p.z.mul(6).add(23.9), p.y.mul(5).add(141.1)).div(256)).level(0))
        .mul(0.5).sub(0.5).toVar()

    const rag = k.x.mul(u.uRagged).mul(1.6).toVar()
    const d1 = strata.x.add(rag).toVar()    // over the lower ledge
    const d2 = strata.y.add(rag).toVar()    // over the upper ledge
    const top = strata.z.toVar()            // under the wall's top
    const wash = s.x.mul(0.45)              // the wide gradients wander more

    // The bands, bottom to top.
    const col = vec3(mix(u.uOchre, u.uYellow, smoothstep(-0.48, -0.1, d1.add(wash.mul(0.6))))).toVar()
    col.assign(mix(col, mix(u.uYellow, u.uGoldDeep, smoothstep(0.1, 0.75, d1.add(wash))), smoothstep(-0.02, 0.06, d1)))
    col.assign(mix(col, mix(u.uGold, u.uPeach, smoothstep(0.05, 0.4, d2.add(wash.mul(0.6)))), smoothstep(-0.05, 0.05, d2)))

    // Smears.
    col.mulAssign(s.y.mul(u.uSmear).mul(2.2).add(1))
    col.assign(mix(col, u.uLip, smoothstep(0.04, 0.26, s.z).mul(0.4)))

    // The ledges catch the light: a cream line on the upper one, a whiter,
    // crumblier one on the lower.
    // Broken up by the crumb noise: chalk smeared on the edge, not a ribbon.
    const ridge = (d, w) => smoothstep(-0.07, 0.03, d).mul(falloff(w, w * 0.3, d.sub(s.w.mul(0.2))))
    col.assign(mix(col, u.uLip, ridge(d2, 0.24).mul(k.w.mul(1.5).add(0.62).clamp(0, 0.85))))
    col.assign(mix(col, u.uSeam, ridge(d1, 0.24).mul(k.w.mul(1.9).add(0.72).clamp(0, 0.92))))

    // Crumbly lip: clods hanging under the grass, with a soft warm shade
    // beneath.
    const under = top.sub(u.uCrumbDepth).sub(k.y.mul(0.34)).toVar()
    col.assign(mix(col, u.uCrumbDark, falloff(0.17, 0, under).mul(0.42)))
    const clod = pebble(p, 0.24, 5.13)
    const crumb = falloff(0.03, -0.02, under)
        .max(clod.cover.mul(falloff(0.2, 0.08, under)))
    // Clods bulge out of it: lit on top, an orange crease below.
    const earth = mix(u.uCrumb, u.uCrumbDark, falloff(0.02, -0.3, k.z).mul(0.45))
        .mul(clod.cover.mul(clod.up).mul(0.16).add(1))
    col.assign(mix(col, earth, crumb))

    // Pebbles, thick along the seams and rare elsewhere. No mipmaps: they
    // fade out before they get small enough to shimmer.
    const near = falloff(26, 12, length(cameraPosition.sub(positionWorld)))
    const seams = falloff(0.34, 0.08, abs(d1.sub(0.12)))
        .max(falloff(0.2, 0.05, abs(d2.sub(0.08))).mul(0.6))
        .max(falloff(0.16, 0.02, abs(under)).mul(0.8))
    const density = seams.mul(0.8).add(0.12).toVar()
    for (const [cell, shift] of [[0.15, 0.37], [0.075, 11.61]]) {
        const b = pebble(p, cell, shift)
        // Mostly pale; one in four a burnt orange.
        const stone = mix(u.uSeam, u.uCrumbDark, smoothstep(0.72, 0.78, b.tone).mul(0.7))
            .mul(b.up.mul(0.1).add(0.98))
        const there = falloff(density, density.sub(0.2), b.pick)
        col.assign(mix(col, stone, b.cover.mul(there).mul(near).mul(u.uPebbles).mul(0.8)))
    }

    return vec4(col.mul(dayNightLitTint), 1)
})()
