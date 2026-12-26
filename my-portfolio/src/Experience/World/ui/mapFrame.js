/**
 * What the world map shows: a square of the island, north up, seen from
 * straight above. `x`, `z` are its north-west corner and `size` its side, in
 * world metres.
 *
 * The only place this is written down. tools/render-world-map.mjs renders
 * exactly this square into /images/map/world-map.webp and WorldMap.js places
 * its pins with it, so the two cannot disagree. After changing it, render the
 * map again. No imports here: the tool reads it from Node.
 */
export const MAP_FRAME = { x: -59, z: -35, size: 98 }

/** World XZ → a fraction of the picture, 0..1 on each axis while it is on it. */
export function worldToMap(x, z) {
    return {
        u: (x - MAP_FRAME.x) / MAP_FRAME.size,
        v: (z - MAP_FRAME.z) / MAP_FRAME.size
    }
}
