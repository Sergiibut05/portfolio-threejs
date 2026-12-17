import * as THREE from 'three'
import {
    Fn, float, vec2, vec3, vec4,
    uniform, uv, texture, instanceIndex, varyingProperty, positionGeometry,
    smoothstep, mix, max, abs, floor, fract, sin, cos, atan, length, step, pow, dot, mod,
    normalize, cameraViewMatrix, sRGBTransferEOTF, mrt, If, Discard
} from 'three/tsl'
import Experience from '../Experience.js'
import { hashTexture, smoothNoiseTexture } from './TSL/NoiseNodes.js'
import { createTuftMaskTexture, TUFT_VARIANTS, MASK_STYLES, MASK_STYLE_NAMES, MASK_CELL, MASK_MARGIN } from './TSL/GrassTuftMask.js'
import { dayNightLitTint } from './DayNight.js'
import { applyDefaultLighting } from './scene/DefaultLighting.js'
import { AO_MASK } from './aoMask.js'
import { FX_NO_OCCLUDE_LAYER } from '../Renderer.js'
import { REAL_SHADOWS_SUPPORTED } from '../Utils/DeviceCaps.js'

/**
 * Grass — a short, dense, still lawn in the style of Petit Planet.
 *
 * WHAT IT IS
 *
 * Thousands of ankle-high tufts, each a single camera-facing quad cut out in
 * the shape of a rounded mound with a serrated top. Nothing moves: no wind,
 * so a tuft is four vertices of cheap arithmetic and the budget goes into
 * density instead.
 *
 * The colour is not the tufts' own. Each tuft reads the lawn's tone at its
 * root from the same bake the floor draws (Floor._bakeGrassPalette): the tip
 * is the tone, the base is the tone times uGrassGroundShade -- exactly the
 * ground under it. So blade and ground meet without a seam, and where two
 * tones meet, the tufts standing on the lighter side lay their rounded tops
 * over the darker ground: that is the scalloped, cloud-like edge.
 *
 * Lit by the default lighting model with a straight-up normal, the same
 * normal the ground has, so sun, shade, the day/night tint and the sun's
 * shadow map treat tuft and ground identically. Shadows land on the tufts
 * themselves (at the height of each tuft), which is what gives a shadow on the
 * lawn its tufted edge.
 *
 * WHERE THE TUFTS ARE
 *
 * Not a fixed scatter over the whole floor any more. The tufts are a K x K
 * grid of cells that follows the point the camera looks at (pushed
 * `viewAhead` metres further along the view): each instance owns one cell
 * modulo K, and as the window moves, a cell that falls off one side comes
 * back on the other. Per cell, a hash keyed on the WORLD cell index gives the
 * jitter, size and shape, so a tuft never swims as the window slides -- it is
 * the same tuft whenever that piece of ground is in view.
 *
 * Height and "is this grass at all" come from Floor.getGrassField(), one
 * texture fetch. The visible region is a disc around the view centre, an
 * ellipse along the CAMERA's own axes (so it turns with an orbiting camera),
 * thinned toward its rim. Everything outside collapses to a point.
 *
 * Mixed into the same draw: a sprinkle of tiny cream star-flowers (a cell in
 * a hundred or so), which glow and twinkle softly at night. And, in colour
 * only, slow bands of breeze that roll across the lawn and lighten the tufts
 * they pass over.
 *
 * One draw call, no instance matrices, no per-instance attributes: the
 * instance index is all the vertex shader needs.
 */
export default class Grass {
    constructor(options = {}) {
        this.experience = new Experience()
        this.scene = this.experience.scene
        this.time = this.experience.time
        this.debug = this.experience.debug

        // { texture, origin, invSize } from Floor -- height + mask, and the
        // lawn palette bake. Both over the same world box.
        this.field = options.field
        this.palette = options.palette
        this.floorUniforms = options.floorUniforms

        this.cellSize = options.cellSize ?? 0.2
        this.viewRadius = options.viewRadius ?? 18
        this.viewFadeBand = options.viewFadeBand ?? 3.0
        this.viewAhead = options.viewAhead ?? 0
        this.cullAspectX = options.cullAspectX ?? 1.0
        this.enableCharacterCulling = options.enableCharacterCulling ?? true

        this.tuftWidth = options.tuftWidth ?? 0.18
        this.tuftHeight = options.tuftHeight ?? 0.18

        this.setGeometry()
        this.setMaterial()
        this.setMesh()

        if (this.debug.active) this.setDebug()
    }

    /** Instances = cells in a square window two view radii across. */
    get gridSize() {
        return Math.ceil((this.viewRadius * 2) / this.cellSize)
    }

    get count() {
        return this.gridSize * this.gridSize
    }

    /** Tufts per square metre: the same knob as cellSize, the other way up. */
    get density() {
        return 1 / (this.cellSize * this.cellSize)
    }

    set density(d) {
        this.cellSize = 1 / Math.sqrt(Math.max(d, 1))
    }

    setGeometry() {
        this.geometry?.dispose()
        // One quad: x in [-0.5, 0.5], y in [0, 1]. The normal is straight up
        // on purpose -- the ground's normal -- so the tuft lights like the
        // ground it stands on. Positions are rebuilt in the vertex shader.
        const g = new THREE.InstancedBufferGeometry()
        g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
            -0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0
        ]), 3))
        g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([
            0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0
        ]), 3))
        g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([
            0, 0, 1, 0, 1, 1, 0, 1
        ]), 2))
        g.setIndex([0, 1, 2, 0, 2, 3])
        g.instanceCount = this.count
        this.geometry = g
    }

    setMaterial() {
        const field = this.field
        const palette = this.palette

        // ─── Uniforms ────────────────────────────────────────────────────────
        this.uTime = uniform(0)
        this.uNight = uniform(0)

        // Window / culling
        this.uGrid = uniform(this.gridSize)
        this.uCell = uniform(this.cellSize)
        this.uViewCenter = uniform(new THREE.Vector2())
        this.uViewForward = uniform(new THREE.Vector2(0, -1))
        this.uGrassViewRadius = uniform(this.viewRadius)
        this.uGrassViewFadeBand = uniform(this.viewFadeBand)
        this.uCullAspectX = uniform(this.cullAspectX)
        this.uCullEnabled = uniform(this.enableCharacterCulling ? 1 : 0)
        // Far from the CAMERA a share of the tufts drops out and the rest grow
        // to cover: far away, more tufts only means more overdraw. Measured
        // from the camera, not from the view centre -- that sits metres ahead
        // of the player, and thinning around it ran right through the tufts
        // at the player's feet, which flickered in and out as they walked.
        // A dropping tuft shrinks away over a band of its random value
        // instead of vanishing on one frame.
        this.uCamPos = uniform(new THREE.Vector3())
        this.uThinNear = uniform(12)
        this.uThinFar = uniform(34)
        this.uThinAmount = uniform(0.55)
        this.uThinGrow = uniform(0.45)
        // Tufts only where the floor is ALL grass. On the blend toward dirt
        // the ground is part sand, and a green tuft standing on it is exactly
        // the seam that must not show: the painted blend carries the border on
        // its own, and the tufts start where it is finished.
        this.uMinGrass = uniform(0.94)

        // Camera basis for the billboards
        this.uCamRight = uniform(new THREE.Vector3(1, 0, 0))
        this.uCamUp = uniform(new THREE.Vector3(0, 1, 0))

        // Tuft shape
        this.uTuftWidth = uniform(this.tuftWidth)
        this.uTuftHeight = uniform(this.tuftHeight)
        // Its silhouette: a black-and-white alpha mask, see GrassTuftMask.js.
        this.tuftMask = createTuftMaskTexture()
        // Low: the mask is stored blurred, so a low cut keeps the whole soft
        // splat and its fingers come out round and full.
        this.uMaskCutoff = uniform(0.05)
        // Which splat style (GrassTuftMask.js); MASK_STYLES = all of them
        // mixed, one per tuft at random.
        this.uMaskStyle = uniform(0)
        // The splat is round, with fingers all round it: its lower part is
        // sunk into the ground so only the upper fingers show, ankle-high.
        this.uTuftSink = uniform(0.3)
        // Orientation. A tuft turns about the vertical to face the camera
        // (cylindrical billboard), and leans back by a share of the camera's
        // pitch so a camera above it still sees its face. Never by all of it:
        // a card that fully faces a camera looking straight down lies flat
        // and its silhouette spins with every turn of the camera -- the tell
        // of a billboard. Past `topFadeFrom` the tufts sink away instead and
        // the painted ground, the same colours, carries the lawn alone.
        this.lean = 0.6
        this.topFadeFrom = 48   // degrees of camera pitch
        this.topFadeTo = 72
        this.uTuftUp = uniform(new THREE.Vector3(0, 1, 0))
        this.uTopFade = uniform(1)

        // Tuft colour. The base shade is the floor's own uniform -- the same
        // object -- so tuft base and ground cannot drift apart.
        this.uBaseShade = this.floorUniforms?.uGrassGroundShade ?? uniform(0.86)
        this.uTipLift = uniform(1.0)
        // Only the bottom of a tuft shades toward the ground. A gradient over
        // the whole height turns every row of tufts into a dark-to-light
        // stripe.
        this.uShadeHeight = uniform(0.4)
        this.uTuftVariation = uniform(0.0)
        // The share of ambient occlusion the lawn receives -- the FLOOR'S uniform,
        // so ground and tufts are occluded alike and cannot drift apart.
        this.uAoAmount = this.floorUniforms?.uGrassAo ?? uniform(0.35)

        // The player's feet press the tufts down.
        this.uCharacterPosition = uniform(new THREE.Vector3())
        // Gentle and wide: a strong, tight press flicks the tufts down and back
        // up in a tenth of a second at walking speed.
        this.uSquashRadius = uniform(0.6)
        this.uSquashAmount = uniform(0.3)

        // Breeze: slow bands of lighter colour rolling across the lawn.
        this.uBreezeStrength = uniform(0.14)
        this.uBreezeWavelength = uniform(26)
        this.uBreezeSpeed = uniform(1.4)
        this.uBreezeWidth = uniform(0.3)
        this.uBreezeDir = uniform(new THREE.Vector2(0.8, 0.6).normalize())
        this.uBreezeGustScale = uniform(0.012)

        // Star-flowers
        this.uStarDensity = uniform(0.012)
        this.uStarSize = uniform(0.085)
        this.uStarColor = uniform(new THREE.Color(0xfff6e2))
        this.uStarCenter = uniform(new THREE.Color(0xf6dc8a))
        this.uStarGlow = uniform(0.9)
        this.uStarTwinkleSpeed = uniform(2.2)
        // A star faces the camera fully, so seen from above it would spin with
        // the camera's turn. Its petals are turned back by the camera's yaw,
        // weighted by how much the camera looks down (none at eye level, all
        // of it from straight above): the flower stays put on the ground.
        this.uStarSpin = uniform(0)
        this._yaw = null
        this._yawUnwrapped = 0

        // Per-instance values handed from the vertex to the fragment stage.
        const vColor = varyingProperty('vec3', 'vGrassColor')
        const vShape = varyingProperty('vec4', 'vGrassShape')   // aspect, seed, isStar, rotation
        const vGlow = varyingProperty('vec3', 'vGrassGlow')
        const vRoot = varyingProperty('vec3', 'vGrassRoot')
        const vNormal = varyingProperty('vec3', 'vGrassNormal')

        // ─── VERTEX ──────────────────────────────────────────────────────────
        const posNode = Fn(() => {
            // Which world cell this instance owns.
            const K = this.uGrid
            const i = float(instanceIndex)
            const iz = floor(i.div(K))
            const ix = i.sub(iz.mul(K))
            const start = floor(this.uViewCenter.div(this.uCell)).sub(floor(K.mul(0.5)))
            const cell = start.add(mod(vec2(ix, iz).sub(start), K)).toVar()

            // Eight random numbers per world cell (nearest, repeating every
            // 256 cells -- tens of metres, invisible under the palette).
            const r1 = texture(hashTexture, cell.add(0.5).div(256)).level(0).toVar()
            const r2 = texture(hashTexture, cell.add(vec2(97.5, 41.5)).div(256)).level(0).toVar()

            // Full-cell jitter: anything tighter lines the tufts up in rows, and
            // camera-facing rows read as stripes.
            const rootXZ = cell.add(r1.xy).mul(this.uCell).toVar()

            // Ground height and grass mask; palette tone. Same UV: same box.
            const fieldUv = rootXZ.sub(field.origin).mul(field.invSize)
            const f = texture(field.texture, fieldUv).level(0)
            const groundY = f.r
            const grassMask = f.g
            const tone = sRGBTransferEOTF(texture(palette.texture, fieldUv).level(0).rgb)

            // Visible disc: an ellipse in the CAMERA's frame (forward / side),
            // so the region turns with the camera instead of assuming one.
            const d = rootXZ.sub(this.uViewCenter)
            const fwd = this.uViewForward
            const along = dot(d, fwd)
            const side = d.x.mul(fwd.y).sub(d.y.mul(fwd.x))
            const dist = length(vec2(side.mul(this.uCullAspectX), along))
            const R = this.uGrassViewRadius
            const inDisc = mix(float(1), smoothstep(R, R.sub(this.uGrassViewFadeBand), dist), this.uCullEnabled)
            const camDist = length(rootXZ.sub(this.uCamPos.xz))
            const far = smoothstep(this.uThinNear, this.uThinFar, camDist)
            const keep = smoothstep(0, 0.15, r2.x.sub(far.mul(this.uThinAmount)))
            // Each tuft has its own threshold, so the lawn's border with the
            // dirt is ragged and made of whole tufts, not of shrunken ones.
            const onGrass = step(this.uMinGrass.add(fract(r1.w.mul(5.37)).mul(float(1).sub(this.uMinGrass))), grassMask)
                .mul(step(-0.3, groundY))
            const visible = inDisc.mul(keep).mul(onGrass)

            const isStar = step(float(1).sub(this.uStarDensity), r2.y).mul(onGrass)

            // Feet press the tufts flat.
            const toChar = length(rootXZ.sub(this.uCharacterPosition.xz))
            const squash = mix(float(1).sub(this.uSquashAmount), float(1), smoothstep(0.0, this.uSquashRadius, toChar))

            const W = this.uTuftWidth.mul(r1.z.mul(0.45).add(0.8)).mul(far.mul(this.uThinGrow).add(1))
                .mul(this.uTopFade.mul(0.4).add(0.6))
            const H = this.uTuftHeight.mul(r1.w.mul(0.5).add(0.75)).mul(squash).mul(this.uTopFade)

            const root = vec3(rootXZ.x, groundY.sub(0.015), rootXZ.y)
            const gx = positionGeometry.x
            const gy = positionGeometry.y

            // Tufts: rooted on the ground, turned about the vertical to the
            // camera, leaned back (uTuftUp, see update()).
            const flatRight = vec3(this.uCamRight.x, 0, this.uCamRight.z).normalize()
            const tuftPos = root.add(flatRight.mul(gx.mul(W))).add(this.uTuftUp.mul(gy.sub(this.uTuftSink).mul(H)))
            // Stars: facing the camera fully, nestled in the tops of the tufts.
            const S = this.uStarSize.mul(r1.z.mul(0.4).add(0.8))
            const starPos = root.add(vec3(0, this.uTuftHeight.mul(0.62).mul(squash), 0))
                .add(this.uCamRight.mul(gx.mul(S)))
                .add(this.uCamUp.mul(gy.sub(0.5).mul(S)))
            const pos = mix(tuftPos, starPos, isStar)
            vRoot.assign(root.add(vec3(0, 0.04, 0)))

            // The ground's normal under the tuft, from the height field: the
            // tuft is lit exactly as the slope it stands on, not as flat
            // ground -- on a hill facing the sun the two differed visibly.
            const fx = field.invSize.x.mul(0.35)
            const fz = field.invSize.y.mul(0.35)
            const hx = texture(field.texture, fieldUv.add(vec2(fx, 0))).level(0).r
                .sub(texture(field.texture, fieldUv.sub(vec2(fx, 0))).level(0).r)
            const hz = texture(field.texture, fieldUv.add(vec2(0, fz))).level(0).r
                .sub(texture(field.texture, fieldUv.sub(vec2(0, fz))).level(0).r)
            vNormal.assign(normalize(vec3(hx.div(-0.7), 1, hz.div(-0.7))))

            // ── Colour, once per tuft ──
            // Breeze: crests of a slow travelling wave, warped by a low-
            // frequency noise so the bands meander, and gated by a second one
            // so they come and go instead of striping the whole lawn.
            const gustUv = rootXZ.mul(this.uBreezeGustScale)
            const n = texture(smoothNoiseTexture, gustUv).level(0)
            const travel = dot(rootXZ, this.uBreezeDir).sub(this.uTime.mul(this.uBreezeSpeed))
            const phase = travel.div(this.uBreezeWavelength).add(n.r.mul(1.6))
            const crest = smoothstep(float(1).sub(this.uBreezeWidth), float(1), sin(phase.mul(Math.PI * 2)))
            const gust = smoothstep(0.38, 0.62, texture(smoothNoiseTexture,
                gustUv.mul(0.5).add(this.uBreezeDir.mul(this.uTime.mul(0.0015)))).level(0).g)
            const breeze = crest.mul(gust).mul(this.uBreezeStrength)

            const variation = r2.z.sub(0.5).mul(2).mul(this.uTuftVariation).add(1)
            const tuftColor = tone.mul(variation).mul(vec3(1.0, 1.0, 0.75).mul(breeze).add(1))
            const starColor = vec3(this.uStarColor)
            vColor.assign(mix(tuftColor, starColor, isStar))

            vShape.assign(vec4(
                W.div(H),
                fract(r1.x.add(r1.y).mul(3.17)),
                isStar,
                r2.w.mul(6.2832)
            ))

            // Night: the stars glow faintly, each on its own slow twinkle.
            const twinkle = sin(this.uTime.mul(this.uStarTwinkleSpeed).add(r2.z.mul(40))).mul(0.35).add(0.65)
            vGlow.assign(starColor.mul(this.uNight.mul(this.uStarGlow).mul(twinkle).mul(isStar)))

            // Hidden tufts collapse to their root: zero area, no fragments.
            return root.add(pos.sub(root).mul(visible))
        })()

        // ─── FRAGMENT ────────────────────────────────────────────────────────
        const colorNode = Fn(() => {
            const st = uv()
            const color = vec3(0).toVar()

            // Silhouette from the mask. Sampled up here, in uniform control
            // flow, because a mipmapped fetch needs derivatives (Firefox's
            // WGSL enforces it). One of four variants, mirrored at random.
            const pick = fract(vShape.y.mul(7.31))
            const variant = floor(pick.mul(TUFT_VARIANTS))
            const mirror = step(0.5, fract(pick.mul(TUFT_VARIANTS)))
            const mu = mix(st.x, float(1).sub(st.x), mirror)
            const randomStyle = floor(fract(pick.mul(53.7)).mul(MASK_STYLES))
            const style = mix(this.uMaskStyle, randomStyle, step(MASK_STYLES - 0.5, this.uMaskStyle))
            const inner = (MASK_CELL - 2 * MASK_MARGIN) / MASK_CELL
            const m0 = MASK_MARGIN / MASK_CELL
            const maskU = style.add(mu.mul(inner).add(m0)).div(MASK_STYLES)
            const maskV = variant.add(st.y.mul(inner).add(m0)).div(TUFT_VARIANTS)
            const coverage = texture(this.tuftMask, vec2(maskU, maskV)).r

            If(vShape.z.greaterThan(0.5), () => {
                // Five-petal star-flower with a warm centre.
                const p = st.mul(2).sub(1)
                const r = length(p)
                const a = atan(p.y, p.x).add(vShape.w).add(this.uStarSpin)
                const petal = abs(cos(a.mul(2.5)))
                const edge = pow(petal, 2.0).mul(0.55).add(0.38)
                If(r.greaterThan(edge), () => { Discard() })
                color.assign(mix(this.uStarCenter, vColor, smoothstep(0.16, 0.3, r)))
            }).Else(() => {
                If(coverage.lessThan(this.uMaskCutoff), () => { Discard() })
                // The tuft IS the ground's colour (base shade 1, no lift by
                // default): it only shows where it overlaps a different tone
                // or a shadow edge -- the painted look of the reference.
                const shade = mix(this.uBaseShade, this.uTipLift, smoothstep(0.0, this.uShadeHeight, st.y))
                color.assign(vColor.mul(shade))
            })

            return vec4(color.mul(dayNightLitTint), 1)
        })()

        this.material = new THREE.MeshLambertNodeMaterial({ side: THREE.DoubleSide })
        this.material.positionNode = posNode
        this.material.colorNode = colorNode
        this.material.emissiveNode = vGlow
        // Lit with the ground's normal (view space, as normalNode is), and as
        // lawn: the same gloss and tints the floor gets under it.
        this.material.normalNode = cameraViewMatrix.mul(vec4(vNormal, 0)).xyz
        applyDefaultLighting(this.material, { lawn: float(1) })
        // The sun's shadow is looked up at the tuft's ROOT, not at each
        // fragment: a 10 cm card sampled along its height pokes out of the
        // shadow of a tree or of the character and reads as a lit tuft on
        // shaded ground. At the root it is in exactly the shadow the ground
        // under it is in.
        this.material.receivedShadowPositionNode = vRoot

        // A share of the ambient occlusion, not all of it: thousands of small
        // cards read as dirt under full GTAO. Opaque, so the value lands as is.
        this.material.mrtNode = mrt({ [AO_MASK]: vec4(this.uAoAmount, this.uAoAmount, this.uAoAmount, 1) })
    }

    setMesh() {
        if (this.mesh) this.scene.remove(this.mesh)
        this.mesh = new THREE.Mesh(this.geometry, this.material)
        this.mesh.frustumCulled = false
        this.mesh.castShadow = false
        this.mesh.receiveShadow = REAL_SHADOWS_SUPPORTED
        this.mesh.name = 'Grass'

        // Never an outline occluder: the outline pass draws the scene with an
        // override material, which would throw away the cut-out and the cull
        // and leave a field of invisible cards eating the player's outline.
        this.mesh.layers.set(FX_NO_OCCLUDE_LAYER)

        this.scene.add(this.mesh)
        console.log(`🌿 Grass: ${this.gridSize}² = ${this.count} tufts, cell ${this.cellSize} m, radius ${this.viewRadius} m`)
    }

    applyQuality(q) {
        this.cellSize = q.grassCellSize
        this.viewRadius = q.grassViewRadius
        this.viewAhead = q.grassViewAhead
        this.cullAspectX = q.isLow ? 1.8 : 1.0
        this._resize()
    }

    /** Resize the window after radius / cell changes. */
    _resize() {
        this.uGrid.value = this.gridSize
        this.uCell.value = this.cellSize
        this.geometry.instanceCount = this.count
    }

    update() {
        this.uTime.value = this.time.elapsed * 0.001
        const env = this.experience.world.environment
        this.uNight.value = env?.skyNightFactor?.value ?? 0

        const character = this.experience.world.character
        if (character) this.uCharacterPosition.value.copy(character.position)

        // View centre = what the camera looks at, pushed `viewAhead` metres
        // further along the view. smoothLookAt is kept by every camera mode
        // (follow, orbit, aim, frisbee flight...), so this follows the shot
        // wherever it goes. The forward used here, and by the ellipse in the
        // shader, is the camera's real one -- it orbits.
        const camera = this.experience.camera
        const cam = camera.instance
        const look = camera.smoothLookAt
        const e = cam.matrixWorld.elements
        let dx = look.x - cam.position.x
        let dz = look.z - cam.position.z
        const len = Math.hypot(dx, dz)
        if (len > 1e-4) {
            dx /= len; dz /= len
        } else {
            // Looking straight down: the camera's up points "forward".
            const l = Math.hypot(e[4], e[6]) || 1
            dx = e[4] / l; dz = e[6] / l
        }
        this.uViewForward.value.set(dx, dz)
        this.uViewCenter.value.set(look.x + dx * this.viewAhead, look.z + dz * this.viewAhead)

        this.uCamRight.value.set(e[0], e[1], e[2])
        this.uCamUp.value.set(e[4], e[5], e[6])
        this.uCamPos.value.copy(cam.position)

        // Column 2 of the camera matrix is its +Z, so e[9] = -forward.y =
        // sin(pitch down). The follow camera sits near 0.33 (19 degrees).
        const pitch = Math.asin(THREE.MathUtils.clamp(e[9], -1, 1))
        const lean = Math.max(pitch, 0) * this.lean
        // Lean back = top away from the camera, along its horizontal forward.
        this.uTuftUp.value.set(dx * Math.sin(lean), Math.cos(lean), dz * Math.sin(lean))
        // Unwrapped yaw, so the compensation never jumps at +-180 degrees.
        const yaw = Math.atan2(dx, dz)
        if (this._yaw !== null) {
            let d = yaw - this._yaw
            if (d > Math.PI) d -= Math.PI * 2
            else if (d < -Math.PI) d += Math.PI * 2
            this._yawUnwrapped += d
        }
        this._yaw = yaw
        const sp = Math.sin(Math.max(pitch, 0))
        this.uStarSpin.value = this._yawUnwrapped * sp * sp
        const deg = THREE.MathUtils.radToDeg(pitch)
        this.uTopFade.value = 1 - THREE.MathUtils.smoothstep(deg, this.topFadeFrom, this.topFadeTo)

        this.uCullEnabled.value = this.enableCharacterCulling ? 1 : 0
        this.uCullAspectX.value = this.cullAspectX
        this.uGrassViewRadius.value = this.viewRadius
        this.uGrassViewFadeBand.value = this.viewFadeBand
    }

    setDebug() {
        const folder = this.debug.ui.addFolder('Césped · matas (Grass)')
        folder.close()
        this.debugFolder = folder

        const grid = folder.addFolder('Rejilla y recorte')
        grid.add(this, 'cellSize', 0.08, 0.6, 0.01).name('Celda (m)').onFinishChange(() => this._resize())
        grid.add(this, 'viewRadius', 5, 40, 0.5).name('Radio visible').onFinishChange(() => this._resize())
        grid.add(this, 'viewFadeBand', 0.5, 10, 0.5).name('Fundido del borde')
        grid.add(this, 'viewAhead', 0, 20, 0.5).name('Adelanto de la vista')
        grid.add(this, 'cullAspectX', 1, 3, 0.1).name('Aspecto lateral')
        grid.add(this, 'enableCharacterCulling').name('Recorte circular')
        grid.add(this.uThinNear, 'value', 0, 40, 0.5).name('Aclarado: desde (m)')
        grid.add(this.uThinFar, 'value', 5, 60, 0.5).name('Aclarado: hasta (m)')
        grid.add(this.uThinAmount, 'value', 0, 1, 0.01).name('Aclarado: cuánto')
        grid.add(this.uThinGrow, 'value', 0, 1.5, 0.01).name('Aclarado: crecen')
        grid.add(this.uMinGrass, 'value', 0, 1, 0.01).name('Máscara mínima')

        const tuft = folder.addFolder('Matas')
        // Density first, where it is looked for. The cell slider below is the
        // same thing in metres; refresh it when this one moves.
        const cellCtl = grid.controllers.find((c) => c.property === 'cellSize')
        tuft.add(this, 'density', 5, 150, 1).name('Densidad (matas/m²)')
            .onFinishChange(() => { this._resize(); cellCtl?.updateDisplay() })
        tuft.add(this.uTuftWidth, 'value', 0.05, 0.8, 0.01).name('Ancho')
        tuft.add(this.uTuftHeight, 'value', 0.02, 0.5, 0.005).name('Alto')
        const styles = Object.fromEntries(MASK_STYLE_NAMES.map((n, i) => [n, i]))
        styles['Mezcla de todas'] = MASK_STYLES
        tuft.add(this.uMaskStyle, 'value', styles).name('Forma de la mata')
        tuft.add(this.uMaskCutoff, 'value', 0.01, 0.95, 0.01).name('Corte de la máscara')
        tuft.add(this.uTuftSink, 'value', 0, 0.6, 0.01).name('Hundida en el suelo')
        tuft.add(this, 'lean', 0, 1, 0.01).name('Inclinación (parte del pitch)')
        tuft.add(this, 'topFadeFrom', 20, 90, 1).name('Desde arriba: se hunden desde (°)')
        tuft.add(this, 'topFadeTo', 20, 90, 1).name('Desde arriba: ocultas a (°)')
        tuft.add(this.uTipLift, 'value', 0.8, 1.4, 0.01).name('Punta más clara')
        tuft.add(this.uShadeHeight, 'value', 0.05, 1, 0.01).name('Altura de la sombra')
        tuft.add(this.uTuftVariation, 'value', 0, 0.3, 0.005).name('Variación por mata')
        tuft.add(this.uAoAmount, 'value', 0, 1, 0.05).name('Oclusión recibida')
        tuft.add(this.uSquashRadius, 'value', 0.1, 1.5, 0.05).name('Pisada: radio')
        tuft.add(this.uSquashAmount, 'value', 0, 1, 0.05).name('Pisada: fuerza')

        const breeze = folder.addFolder('Brisa (solo color)')
        breeze.add(this.uBreezeStrength, 'value', 0, 0.6, 0.01).name('Intensidad')
        breeze.add(this.uBreezeWavelength, 'value', 4, 80, 1).name('Separación (m)')
        breeze.add(this.uBreezeSpeed, 'value', 0, 6, 0.05).name('Velocidad (m/s)')
        breeze.add(this.uBreezeWidth, 'value', 0.02, 1, 0.01).name('Anchura')
        breeze.add(this.uBreezeGustScale, 'value', 0.002, 0.05, 0.001).name('Escala de rachas')

        const stars = folder.addFolder('Estrellitas')
        stars.add(this.uStarDensity, 'value', 0, 0.08, 0.001).name('Densidad')
        stars.add(this.uStarSize, 'value', 0.02, 0.3, 0.005).name('Tamaño')
        stars.add(this.uStarGlow, 'value', 0, 3, 0.05).name('Brillo de noche')
        stars.add(this.uStarTwinkleSpeed, 'value', 0, 8, 0.1).name('Parpadeo')
        stars.addColor({ c: '#' + this.uStarColor.value.getHexString() }, 'c').name('Pétalos')
            .onChange((v) => this.uStarColor.value.set(v))
        stars.addColor({ c: '#' + this.uStarCenter.value.getHexString() }, 'c').name('Centro')
            .onChange((v) => this.uStarCenter.value.set(v))
    }

    dispose() {
        if (this.mesh) this.scene.remove(this.mesh)
        this.geometry?.dispose()
        this.material?.dispose()
    }
}
