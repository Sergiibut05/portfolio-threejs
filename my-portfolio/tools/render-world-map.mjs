// The world map, taken from the island itself: a picture of it from straight
// above, without the things that move. Run it again whenever the island
// changes in a way the map should show.
//
//   npx vite --port 5173 &            (from my-portfolio/)
//   node tools/render-world-map.mjs [--url https://localhost:5173/]
//        [--out static/images/map/world-map.webp] [--px 1024] [--frame x,z,size]
//        [--raw file.png]          the render before the coast is painted
//
// What it frames is MAP_FRAME, in src/Experience/World/ui/mapFrame.js: the
// game places the pins from the same numbers. --frame is only for trying one.
import { createRequire } from 'module'
import { dirname, resolve } from 'path'
import { fileURLToPath } from 'url'
import sharp from 'sharp'
import { MAP_FRAME } from '../src/Experience/World/ui/mapFrame.js'
// Playwright is preinstalled globally, not a project dependency: resolve it the CommonJS way.
const { chromium } = createRequire(import.meta.url)('playwright')

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, arr) => {
    if (a.startsWith('--')) acc.push([a.slice(2), arr[i + 1]])
    return acc
}, []))
const here = dirname(fileURLToPath(import.meta.url))
const url = args.url || 'https://localhost:5173/'
const out = resolve(args.out || resolve(here, '../static/images/map/world-map.webp'))
const px = +(args.px || 1024)
const frame = args.frame ? args.frame.split(',').map(Number) : [MAP_FRAME.x, MAP_FRAME.z, MAP_FRAME.size]
// Drawn with a margin, cut off at the end: the coast needs to know what comes
// past the edge.
const MARGIN = 6
const x = frame[0] - MARGIN, z = frame[1] - MARGIN, size = frame[2] + MARGIN * 2

const TILE = 1024, TILES = 3         // 3072 px, brought down to `px`

// No GPU in the cloud: hide navigator.gpu and let three use its WebGL2 backend.
const browser = await chromium.launch({ args: ['--ignore-gpu-blocklist', '--use-angle=swiftshader'] })
const page = await browser.newPage({ viewport: { width: 640, height: 360 }, ignoreHTTPSErrors: true })
page.on('pageerror', (e) => console.error('page:', String(e).slice(0, 300)))
page.on('console', (m) => { if (m.type() === 'error' && !/ERR_|Failed to load/.test(m.text())) console.error('page:', m.text().slice(0, 700)) })
await page.addInitScript(() => {
    try { delete Object.getPrototypeOf(navigator).gpu } catch {}
    localStorage.setItem('portfolio.quality', '0')      // the best one
    delete window.OffscreenCanvas                       // skips the intro
})
// #debug keeps what it takes to paint the lawn's palette again, see below.
await page.goto(`${url}#debug`, { waitUntil: 'load', timeout: 60000 })
await page.waitForFunction(() => !document.getElementById('loading-enter-btn').disabled, null, { timeout: 60000 })
await page.evaluate(() => {
    const e = window.experience
    e.waitMs = () => Promise.resolve()
    e.animateValue = (a, b, d, f) => { f(b); return Promise.resolve() }
    e._waitForSteadyFrames = () => Promise.resolve()
    document.getElementById('loading-enter-btn').click()
})
// Everything decorative arrives after the door opens.
await page.waitForFunction(() => {
    const w = window.experience?.world
    return w?.character?.rigidBody && w.stringLights?.ready && w.signPost?.ready && w.projectCarts?.ready &&
        w.patioScene?.pieces?.infoBoard && w.patioScene.pieces.socialEntrance && w.patioScene.pieces.beachThings &&
        w.patioScene.pieces.blackCave
}, null, { timeout: 90000, polling: 200 })
await page.waitForTimeout(1500)

// ── Set the scene ───────────────────────────────────────────────────────────
await page.evaluate(async ({ x, z, size, tile }) => {
    const e = window.experience, w = e.world, env = w.environment, scene = e.scene
    env.cycle.enabled = false
    env.timeOfDay = 0.5
    env._applyTimeOfDay(0.5)
    e.time.trigger('tick')
    e.time.trigger = () => {}                           // the world stops here

    // Everything that moves, floats or belongs to the player.
    const gone = [w.patioScene.pieces.blackCave?.root, w.character?.container, w.grass?.mesh, w.ball?.mesh, w.ball?.group, w.frisbeeMinigame?.dog?.group]
    for (const o of scene.children) {
        const named = o.name || ''
        if (/^(CharacterContainer|DogCompanion|MusicNotes|Footprints|FootDust|Grass|BorderTufts|Colliders|sit-proxy|StringLights|Crabs|CrabShadows|BeachTorches|BeachBottle|HouseChimneySmoke|PlazaBirds|PlazaBirdShadows)/.test(named)) gone.push(o)
        if (/^StaticPiece:interior/.test(named)) gone.push(o)
        const m = o.material
        // Sky, sprites, glows, the pools of light and the wind.
        if (m && (o.isSprite || m.flatWorld || m.blending === 2)) gone.push(o)
    }
    for (const system of ['flowers', 'fireflies', 'windLines', 'fire']) {
        scene.traverse((o) => { if (o === w[system]?.mesh || o === w[system]?.group || o === w[system]?.points) gone.push(o) })
    }
    for (const o of gone) if (o) o.visible = false
    scene.background = null
    // Straight to the canvas, not through the game's pipeline: the materials
    // must not write the pipeline's extra outputs.
    scene.traverse((o) => {
        for (const m of [o.material].flat()) if (m?.mrtNode) { m.mrtNode = null; m.needsUpdate = true }
    })

    // The water writes its outputs itself, so it needs its shader again.
    const river = w.patioScene.pieces.river, water = river.waterMesh.material.clone()
    const { createStylizedWaterNode } = await import('/Experience/World/TSL/StylizedWaterShader.js')
    water.fragmentNode = null
    water.fog = false
    const { dayNightTint } = await import('/Experience/World/DayNight.js')
    water.colorNode = createStylizedWaterNode(river.uniforms, river.waves, dayNightTint)
    // Between two waves: the shore where it is most of the time.
    river.uniforms.uWaveRun.value = 0
    river.uniforms.uWaveHeight.value = 0
    river.uniforms.uCamXZ.value.set(x + size / 2, z + size / 2)
    river.uniforms.uStreakStrength.value = 0
    river.waterMesh.material = water

    // Flat, all of it.
    const { curvedWorldSettings } = await import('/Experience/World/scene/CurvedWorld.js')
    curvedWorldSettings.enabled = false

    // Seen from straight above the lawn is all gloss: without it, its greens.
    const { lawnLighting } = await import('/Experience/World/scene/DefaultLighting.js')
    lawnLighting.sheen.value = 0
    lawnLighting.rim.value = 0
    // And its three greens closer together: at this size the painted patches
    // compete with the trees.
    const floor = w.patioScene.pieces.floor, g = floor.uniforms
    g.uGrassColor0.value.lerp(g.uGrassColor1.value, 0.5)
    g.uGrassColor2.value.lerp(g.uGrassColor1.value, 0.4)
    floor._bakeGrassPalette()
    // Crowns are seen from the top: the dark of their undersides only shows as
    // specks between the leaves.
    w.pictorialTrees.uniforms.crownShade.value = 0.3

    // The sun, from high in the north-west: short shadows that fall the way
    // they do on any map. Its shadow map covers the square instead of the
    // player's surroundings.
    const sun = env.sunLight, cam = sun.shadow.camera, half = size * 0.75
    const cx = x + size / 2, cz = z + size / 2
    sun.target.position.set(cx, 0, cz)
    sun.position.set(cx - 34, 120, cz - 44)
    sun.target.updateMatrixWorld(true)
    sun.updateMatrixWorld(true)
    cam.left = -half; cam.right = half; cam.top = half; cam.bottom = -half
    cam.near = 1; cam.far = 320
    cam.updateProjectionMatrix()
    sun.shadow.bias = -0.0006
    sun.shadow.normalBias = 0.05
    sun.shadow.radius = 2

    // A telephoto from two kilometres up rather than an orthographic camera:
    // the water reads the depth buffer as a perspective one. Two metres of
    // height at the edge of the square move it 5 cm.
    const camera = e.camera.instance.clone()
    camera.clearViewOffset()
    const up = 2000
    camera.fov = 2 * Math.atan(size / 2 / up) * 180 / Math.PI
    camera.aspect = 1
    camera.zoom = 1
    camera.near = up - 60
    camera.far = up + 30
    camera.position.set(cx, up, cz)
    camera.up.set(0, 0, -1)
    camera.lookAt(cx, 0, cz)
    camera.updateMatrixWorld(true)
    camera.layers.enableAll()
    camera.layers.disable(5)                            // shadow-only stand-ins

    e.renderer.instance.setPixelRatio(1)
    e.renderer.instance.setClearColor(0xff00ff, 1)      // "nothing here"
    e.renderer.instance.setSize(tile, tile, false)
    window.__map = { camera, water: river.waterMesh, floor: floor.root }
}, { x, z, size, tile: TILE })

// Shaders compile in the background and until then a mesh is simply missing:
// draw the whole square until two pictures in a row come out the same.
let last = '', same = 0
for (let i = 0; i < 40 && same < 3; i++) {
    const now = await page.evaluate(() => {
        const { camera } = window.__map, r = window.experience.renderer.instance
        camera.clearViewOffset()
        r.setRenderTarget(null)
        r.render(window.experience.scene, camera)
        // Size only roughly: the water never holds still.
        return `${r.info.render.drawCalls} ${Math.round(r.domElement.toDataURL('image/png').length / 20000)}`
    })
    same = now === last ? same + 1 : 0
    last = now
    if (args.verbose) console.log(i, now)
    await page.waitForTimeout(700)
}

// ── Tiles ───────────────────────────────────────────────────────────────────
const N = TILE * TILES
/** The square as raw RGB, N × N. */
async function shoot() {
    const parts = []
    for (let row = 0; row < TILES; row++) for (let col = 0; col < TILES; col++) {
        const data = await page.evaluate(({ row, col, tile, tiles }) => {
            const { camera } = window.__map, r = window.experience.renderer.instance
            camera.setViewOffset(tile * tiles, tile * tiles, col * tile, row * tile, tile, tile)
            r.setRenderTarget(null)
            r.render(window.experience.scene, camera)
            return r.domElement.toDataURL('image/png')
        }, { row, col, tile: TILE, tiles: TILES })
        parts.push({ input: Buffer.from(data.split(',')[1], 'base64'), left: col * TILE, top: row * TILE })
    }
    return sharp({ create: { width: N, height: N, channels: 3, background: '#000' } }).composite(parts).removeAlpha().raw().toBuffer()
}

const picture = await shoot()

// Where there is ground (red if dry, blue if under water) and, on top of it,
// where water shows (green).
await page.evaluate(async () => {
    const { water, floor } = window.__map, e = window.experience, scene = e.scene
    const { color, positionWorld, vec3, step } = await import('/@id/three/tsl').catch(() => import('three/tsl'))
    const Basic = water.material.constructor
    const paint = (node) => { const m = new Basic(); m.colorNode = node; m.fog = false; m.toneMapped = false; return m }
    const keep = new Set()
    for (const mesh of [floor, water]) { mesh.traverse((o) => keep.add(o)); mesh.traverseAncestors((o) => keep.add(o)) }
    scene.traverse((o) => { if (!keep.has(o) && (o.isMesh || o.isSprite)) o.visible = false })
    const box = new water.geometry.boundingBox.constructor().setFromObject(water)
    const dry = paint(vec3(step(box.max.y, positionWorld.y), 0, step(positionWorld.y, box.max.y)))
    floor.traverse((o) => { if (o.isMesh) o.material = dry })
    water.material = paint(vec3(0, 1, 0))
    water.material.transparent = true
    water.material.depthWrite = false
    water.material.blending = 2     // additive
    e.renderer.instance.toneMapping = 0
    e.renderer.instance.setClearColor(0x000000, 1)
    e.renderer.instance.render(scene, window.__map.camera)
})
await page.waitForTimeout(1500)
const areas = await shoot()
await browser.close()

if (args.raw) {
    await sharp(picture, { raw: { width: N, height: N, channels: 3 } }).toFile(args.raw)
    await sharp(areas, { raw: { width: N, height: N, channels: 3 } }).toFile(args.raw.replace('.png', '-areas.png'))
}

// ── The sea ─────────────────────────────────────────────────────────────────
// The island's model stops in straight cuts that nobody sees from inside. On
// the map it gets a coast: smooth, with a strip of sand, foam and shallows.
const perMetre = N / size
const at = (k) => picture[k * 3] > 200 && picture[k * 3 + 1] < 60 && picture[k * 3 + 2] > 200    // nothing drawn

/** Distance in metres from every pixel to the nearest one of `inside`. */
function distanceTo(inside) {
    const far = 1e12, d = new Float64Array(N * N)
    for (let k = 0; k < d.length; k++) d[k] = inside(k) ? 0 : far
    const f = new Float64Array(N), v = new Int32Array(N), z = new Float64Array(N + 1)
    const line = (start, step) => {
        for (let q = 0; q < N; q++) f[q] = d[start + q * step]
        let k = 0
        v[0] = 0; z[0] = -Infinity; z[1] = Infinity
        for (let q = 1; q < N; q++) {
            let s
            do { const p = v[k]; s = ((f[q] + q * q) - (f[p] + p * p)) / (2 * q - 2 * p) } while (s <= z[k] && --k > -1)
            v[++k] = q; z[k] = s; z[k + 1] = Infinity
        }
        k = 0
        for (let q = 0; q < N; q++) {
            while (z[k + 1] < q) k++
            d[start + q * step] = (q - v[k]) ** 2 + f[v[k]]
        }
    }
    for (let i = 0; i < N; i++) line(i, N)
    for (let i = 0; i < N; i++) line(i * N, 1)
    const out = new Float32Array(N * N)
    for (let k = 0; k < out.length; k++) out[k] = Math.sqrt(d[k]) / perMetre
    return out
}

const dry = new Uint8Array(N * N), wet = new Uint8Array(N * N)
for (let k = 0; k < dry.length; k++) {
    const land = areas[k * 3] > 128, water = areas[k * 3 + 1] > 128, bed = areas[k * 3 + 2] > 128
    wet[k] = bed ? 1 : 0
    // Dry land, and whatever stands past its end (the last row of trees).
    dry[k] = land || (!bed && !water && !at(k)) ? 1 : 0
}
const REACH = 5, STRIP = 1.3        // m: gaps it rounds over, sand past the grass
const toDry = distanceTo((k) => dry[k])
const toOpen = distanceTo((k) => toDry[k] > REACH)
const hull = (k) => toOpen[k] > REACH - STRIP
const ground = new Uint8Array(N * N)
for (let k = 0; k < ground.length; k++) ground[k] = hull(k) && !wet[k] ? 1 : 0
const offshore = distanceTo((k) => ground[k])
const inland = distanceTo((k) => !hull(k))

const mix = (a, b, t) => [0, 1, 2].map((c) => a[c] + (b[c] - a[c]) * t)
const ease = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t) }
const SHALLOW = [126, 211, 214], SEA = [74, 163, 214], DEEP = [52, 138, 200]
const FOAM = [255, 255, 255], SAND = [240, 214, 158], GRASS = [150, 200, 96]
for (let k = 0; k < ground.length; k++) {
    const px_ = k % N / perMetre, pz = Math.floor(k / N) / perMetre
    if (ground[k]) {
        if (dry[k]) continue
        const c = mix(SAND, GRASS, ease(1.5, 1.9, inland[k] + 0.25 * Math.sin(px_ * 1.3) * Math.sin(pz * 1.1)))
        for (let i = 0; i < 3; i++) picture[k * 3 + i] = c[i]
        continue
    }
    const d = offshore[k] + 0.16 * Math.sin(px_ * 0.9 + 2 * Math.sin(pz * 0.31)) * Math.sin(pz * 0.8 + 2 * Math.sin(px_ * 0.27))
    let c = mix(mix(SHALLOW, SEA, ease(0.3, 3.4, d)), DEEP, ease(3, 14, d))
    c = mix(c, FOAM, 0.55 * ease(1.75, 1.9, d) * (1 - ease(2.0, 2.2, d)))
    c = mix(c, FOAM, 1 - ease(0.42, 0.52, d))
    // Up the river, its own water; at the mouth, one into the other.
    const own = wet[k] ? ease(0, 2.5, inland[k]) : 0
    for (let i = 0; i < 3; i++) picture[k * 3 + i] = c[i] + (picture[k * 3 + i] - c[i]) * own
}

// ── Finish ──────────────────────────────────────────────────────────────────
const info = await sharp(picture, { raw: { width: N, height: N, channels: 3 } })
    .extract({ left: Math.round(MARGIN * perMetre), top: Math.round(MARGIN * perMetre), width: Math.round(frame[2] * perMetre), height: Math.round(frame[2] * perMetre) })
    .resize(px, px, { kernel: 'lanczos3' })
    .webp({ quality: 84, effort: 6, smartSubsample: true })
    .toFile(out)
console.log(`${out}  ${info.width}x${info.height}  ${(info.size / 1024).toFixed(0)} KB  (x ${frame[0]}…${frame[0] + frame[2]}, z ${frame[1]}…${frame[1] + frame[2]})`)
