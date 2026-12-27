/**
 * The swell of the sea, for the one water mesh that is both river and sea
 * (scene/River.js). It really moves the surface: waves roll in from the south,
 * the level climbs the sand and drains back, and the depth-driven foam of
 * StylizedWaterShader follows the waterline by itself, on rocks and all.
 *
 * Every mask fades to zero towards the river mouth (west), so the river stays
 * level and there is no seam between the two.
 */
import {
    Fn, float, vec3, vec4, positionGeometry, positionLocal, modelWorldMatrix,
    varying, sin, cos, fract, abs, max, mix, select, smoothstep
} from 'three/tsl'
import { falloff } from './NoiseNodes.js'

const SHORE_Z = 49      // world z of the waterline when a wave reaches it
const RISE = 0.34       // share of the period spent climbing; the rest drains

/**
 * @returns {{ positionNode, sea, swell }}
 *   sea   = varying vec4: beach 0..1, climb 0..1, draining 0..1, open sea 0..1
 *   swell = varying float: wave phase in periods, a crest at every whole number
 */
export function createSeaWaves(u, upLocal) {
    const world = modelWorldMatrix.mul(vec4(positionGeometry, 1)).xyz.toVar()
    const x = world.x
    const z = world.z

    // Each stretch of shore a little early or late: the front is never straight.
    const shorePhase = u.uTime.div(u.uWavePeriod)
        .add(sin(x.mul(0.23)).mul(0.09))
        .add(sin(x.mul(0.61).add(1.7)).mul(0.045))
        .toVar()
    const s = fract(shorePhase).toVar()
    // 0 -> 1 -> 0, level at both ends: quick up, slow down.
    const climb = float(0.5).sub(cos(
        select(s.lessThan(RISE), s.div(RISE).mul(0.5), s.sub(RISE).div(1 - RISE).mul(0.5).add(0.5)).mul(Math.PI * 2)
    ).mul(0.5)).toVar()
    const draining = smoothstep(RISE * 0.7, RISE * 1.5, s).mul(falloff(1, 0.8, s))
    // No two waves alike.
    const size = sin(u.uTime.mul(0.31).add(x.mul(0.12))).mul(0.16).add(0.84)

    const beach = falloff(15.5, 11.5, abs(x.sub(0.8))).toVar()
    const open = smoothstep(44, 48.5, z).mul(smoothstep(-34, -20, x)).toVar()
    const level = climb.mul(size).mul(u.uWaveRun).sub(0.09)
        .mul(mix(float(0.3), float(1), beach))
        .mul(open).mul(falloff(58, 51, z))

    const swell = shorePhase.add(max(z.sub(SHORE_Z), 0).div(u.uWaveLength)).sub(0.06).toVar()
    const off = abs(fract(swell.add(0.5)).sub(0.5))
    const crest = falloff(0.2, 0, off).mul(u.uWaveHeight)
        .mul(open).mul(smoothstep(SHORE_Z, 51.5, z)).mul(falloff(64, 56, z))

    return {
        positionNode: positionLocal.add(vec3(upLocal.x, upLocal.y, upLocal.z).mul(level.add(crest))),
        sea: varying(vec4(beach.mul(open), climb, draining, open)),
        swell: varying(swell)
    }
}

/**
 * What the waves draw on the water. `n` is one read of smooth noise that
 * travels with the sheet of water.
 */
export const seaFoam = Fn(([sea, swell, depth, z, n]) => {
    // Breaking crest: a sharp front towards the beach, a ragged trail behind.
    const behind = fract(swell.add(0.5)).sub(0.5).toVar()
    const near = falloff(60, 50.5, z)
    const lip = smoothstep(-0.02, -0.004, behind)
        .mul(falloff(mix(float(0.035), float(0.085), near), 0.015, behind.add(n.x.sub(0.5).mul(0.1))))
        .mul(smoothstep(0.34, 0.5, n.y.add(near.mul(0.22))))
        .mul(smoothstep(49.2, 50.4, z)).mul(falloff(63, 56, z)).mul(sea.w)
    // Lace the wave leaves on the sand as it drains.
    const net = falloff(0.07, 0.02, abs(n.z.sub(0.5))).max(falloff(0.05, 0.015, abs(n.w.sub(0.5))))
    const lace = net.mul(falloff(0.5, 0.12, depth)).mul(sea.x)
        .mul(mix(float(0.3), float(0.85), sea.z))
    return max(lip, lace).clamp(0, 1)
})
