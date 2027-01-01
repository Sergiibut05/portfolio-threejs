import * as THREE from 'three'
import {
    cameraPosition, instancedArray, instanceIndex,
    hash, sin, cos, vec2, vec3, vec4, float, uniform,
    attribute, color as tint, uv, time, smoothstep, mix, fract, length, clamp, positionGeometry, varying
} from 'three/tsl'
import Experience from '../Experience.js'
import { FLAME_COLORS, aura, flame, flameGeometry, tongueGeometry, tongues } from './TSL/FlameNodes.js'
import { excludeFromAO, excludeFromAOByCoverage, ignoreAO } from './aoMask.js'
import { adoptPointLight } from './scene/DefaultLighting.js'
import { ATLAS, PropBatch } from './scene/PropParts.js'
import { createStylizedPropNodeMaterial } from './scene/StylizedPropMaterial.js'

/** The teepee, in flame units: where a log stands (angle, distance), how far
 *  from the axis it crosses the others, its length and its thickness. */
const LOGS = [
    [0.35, 0.30, 0.035, 0.98, 0.066],
    [1.35, 0.31, 0.045, 0.80, 0.058],
    [2.30, 0.29, 0.040, 0.90, 0.064],
    [3.35, 0.31, 0.035, 0.84, 0.058],
    [4.25, 0.30, 0.045, 0.94, 0.068],
    [5.35, 0.31, 0.040, 0.76, 0.056]
]
const CROSSING = 0.66       // how high they meet

/**
 * Fire — the campfire
 * -------------------
 * After Petit Planet's: logs standing in a teepee, glowing orange, and a flat
 * yellow fire behind and between them (TSL/FlameNodes.js). Never white and
 * never over 1.0: it does not ask for the bloom, its glow is the aura's and,
 * at night, the halo's.
 *
 * Every mesh holds all the fires, so the draws are the same however many there
 * are. Everything moves on the GPU; the only work per frame here is the
 * flicker of the point lights.
 *
 *   - Aura: red, round the fire, day and night. Halo: a wide one, only at night.
 *   - Flame: two shells in one draw, after both of them.
 *   - Tongues: what comes off the top, in two draws: their red trails and them.
 *   - Logs: lit by themselves, not by the sun.
 *   - Bed: coals round their feet over scorched sand.
 *   - Embers: a few sparks, only at night.
 *   - Light: capped pool of PointLights, flickered in update().
 *
 * Usage:
 *   const fire = new Fire()
 *   fire.addFire(new THREE.Vector3(x, groundY, z), scale)
 */

export default class Fire {
    constructor(options = {}) {
        this.experience = new Experience()
        this.scene = this.experience.scene
        this.debug = this.experience.debug

        const isLow = this.experience.quality?.isLow

        this.maxFires = options.maxFires ?? 32
        this.embersPerFire = options.embersPerFire ?? (isLow ? 4 : 6)
        this.maxLights = options.maxLights ?? (isLow ? 1 : 3)
        this.fireCount = 0
        this.lights = []

        // ── Flame ──
        this.uFlameSize  = uniform(1.0)
        this.uSwayAmt    = uniform(1.0)    // how much the tips sway
        this.uSpeed      = uniform(1.0)
        this.uFlameGlow  = uniform(1.0)
        this.uTrailColor  = uniform(new THREE.Color('#ff4a0e'))
        this.uTrailAmount = uniform(0.55)
        this.uAuraColor  = uniform(new THREE.Color('#ff5014'))
        this.uAuraAmount = uniform(0.38)
        this.flameColors = FLAME_COLORS.map((c) => uniform(new THREE.Color(c)))

        // ── Embers ──
        this.uEmberColor       = uniform(new THREE.Color('#ffac4d'))
        this.uEmberSize        = uniform(0.026)
        this.uEmberBrightness  = uniform(1.9)   // over 2 it crosses the bloom's threshold
        this.uEmberRise        = uniform(1.6)   // max rise height (× scale)
        this.uEmberDrift       = uniform(0.8)   // lateral drift amount (× scale)
        this.uEmberCycleSpeed  = uniform(0.6)   // how fast embers loop

        // ── Halo / glow ──
        this.uGlowColor    = uniform(new THREE.Color('#ff7a30'))
        this.uGlowStrength = uniform(0.54)
        // Cuanta noche hay, de 0 a 1. Lo escribe update() desde el ciclo
        // dia/noche del Environment -- ver el nodo del halo mas abajo.
        this.uGlowNight = uniform(1.0)
        this.uGlowSize     = uniform(1.2)       // halo sprite scale (× fire scale)
        this.uGlowHeight   = uniform(0.45)      // halo center height offset (× scale)

        // ── Point-light (CPU side) ──
        this.lightBaseIntensity = options.lightIntensity ?? 4.4
        this.lightDistance      = 8.5
        this.lightFlicker1      = 0.07
        this.lightFlicker2      = 0.04
        this.lightFlicker3      = 0.01

        this._debugScale = { value: 1.2 }

        this._buildFlames()
        this._buildTongues()
        this._buildAura()
        this._buildEmbers()
        this._buildGlow()

        if (this.debug.active) this.setDebug()
    }

    // ─────────────────────────────────────────────────────────── Flame ──

    _buildFlames() {
        // Per-fire data: xyz = base position, w = scale
        this._flameData = new Float32Array(this.maxFires * 4)
        this._flameBuffer = instancedArray(this._flameData, 'vec4')
        const fire = this._flameBuffer.toAttribute()
        const seed = hash(instanceIndex).mul(100.0)

        // positionGeometry, NOT positionLocal, for the shape: by the fragment
        // positionLocal carries the planet bend (CurvedWorld) and "height in
        // the flame" would sink with the distance to the player.
        const t = time.mul(this.uSpeed).add(seed)
        const { position, color, alpha } = flame(positionGeometry.xy, varying(t), { colors: this.flameColors, sway: this.uSwayAmt })
        const material = new THREE.MeshBasicNodeMaterial()
        material.name = 'FireFlames'
        material.positionNode = fire.xyz.add(position.mul(fire.w).mul(this.uFlameSize))
        material.fog = false
        material.colorNode = color.mul(this.uFlameGlow)
        material.opacityNode = alpha
        material.transparent = true
        // Body first and heart after, so each can write its depth: the tilt-shift then blurs the fire for where it is.
        material.depthWrite = true
        material.alphaTest = 0.3
        // It does not receive shade: it is the light.
        excludeFromAOByCoverage(material, alpha)

        this.flameMesh = new THREE.Mesh(flameGeometry(), material)
        this.flameMesh.count = 1
        this.flameMesh.renderOrder = 5             // over the halo
        this.flameMesh.visible = false             // until the first addFire()
        this.flameMesh.frustumCulled = false       // positions live in instance data
        this.scene.add(this.flameMesh)
        this.flameMaterial = material
    }

    _buildTongues() {
        const fire = this._flameBuffer.toAttribute()
        const t = time.mul(this.uSpeed).add(hash(instanceIndex).mul(100.0))
        const make = (name, trail) => {
            const { position, color, alpha } = tongues(positionGeometry.xy, fire.xyz, t,
                { colors: this.flameColors, sway: this.uSwayAmt }, trail)
            const material = new THREE.MeshBasicNodeMaterial()
            material.name = name
            material.positionNode = fire.xyz.add(position.mul(fire.w).mul(this.uFlameSize))
            material.fog = false
            material.transparent = true
            material.side = THREE.DoubleSide
            material.forceSinglePass = true
            material.colorNode = trail ? this.uTrailColor : color.mul(this.uFlameGlow)
            material.opacityNode = trail ? alpha.mul(this.uTrailAmount) : alpha
            if (trail) {
                material.depthWrite = false
                ignoreAO(material)
            } else {
                material.alphaTest = 0.06
                excludeFromAOByCoverage(material, alpha)
            }
            const mesh = new THREE.Mesh(tongueGeometry(), material)
            mesh.name = name
            mesh.count = 1
            mesh.renderOrder = trail ? 4.5 : 5.5    // the trail under the flame, the tongues over it
            mesh.visible = false
            mesh.frustumCulled = false
            this.scene.add(mesh)
            return mesh
        }
        this.trailMesh = make('FireTrails', true)
        this.tongueMesh = make('FireTongues', false)
    }

    _buildAura() {
        const fire = this._flameBuffer.toAttribute()
        const { position, alpha } = aura(positionGeometry.xy, fire.xyz)
        const material = new THREE.MeshBasicNodeMaterial()
        material.name = 'FireAura'
        material.positionNode = fire.xyz.add(position.mul(fire.w).mul(this.uFlameSize))
        material.fog = false
        material.colorNode = this.uAuraColor
        material.opacityNode = alpha.mul(this.uAuraAmount)
        material.transparent = true
        material.depthWrite = false
        ignoreAO(material)
        this.auraMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 1, 8, 8).translate(0, 0.5, 0), material)
        this.auraMesh.count = 1
        this.auraMesh.renderOrder = 4
        this.auraMesh.visible = false
        this.auraMesh.frustumCulled = false
        this.scene.add(this.auraMesh)
    }

    // ──────────────────────────────────────────────────────────── Logs ──

    /** The glowing teepee of every fire, in one draw. */
    _buildLogs() {
        if (this.logMesh) {
            this.scene.remove(this.logMesh)
            this.logMesh.geometry.dispose()
            this.logMesh.material.dispose()
        }
        // heat: 0 at the foot, 1 at the top; face: how light that side is.
        const batch = new PropBatch({ look: 2 })
        const SIDES = 7, up = new THREE.Vector3(0, 1, 0)
        for (let f = 0; f < this.fireCount; f++) {
            const [x, y, z, scale] = this._flameData.subarray(f * 4, f * 4 + 4)
            LOGS.forEach(([angle, out, off, length, thick], n) => {
                const foot = new THREE.Vector3(Math.cos(angle) * out, -0.03, Math.sin(angle) * out)
                // Past the axis by one side, so that they lean on each other.
                const cross = new THREE.Vector3(-Math.sin(angle) * off, CROSSING, Math.cos(angle) * off)
                const along = cross.sub(foot).normalize()
                // Wider at both ends, like a sawn branch.
                const rings = [[0, 1.12], [0.3, 0.95], [0.75, 0.94], [1, 1.14]].map(([v, r]) => new THREE.Vector2(r * thick, v * length))
                const g = new THREE.LatheGeometry([...rings, new THREE.Vector2(0, length)], SIDES).toNonIndexed()
                g.computeVertexNormals()
                const normal = g.attributes.normal, lid = []
                for (let i = 0; i < normal.count; i++) lid.push(normal.getY(i) > 0.9)
                const put = new THREE.Matrix4().makeTranslation(x, y, z).scale(new THREE.Vector3(scale, scale, scale))
                    .multiply(new THREE.Matrix4().makeTranslation(foot.x, foot.y, foot.z))
                    .multiply(new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion().setFromUnitVectors(up, along)))
                    .multiply(new THREE.Matrix4().makeRotationY(n * 1.7))
                batch.add(g, put, (name, px, py, pz, i) => {
                    const side = Math.floor(i / 6) % SIDES
                    return [(py - y) / scale, lid[i] ? 1.16 : 0.92 + 0.16 * ((side * 3 + n) % SIDES) / SIDES]
                })
            })
        }
        const look = varying(attribute('look', 'vec2'))
        const material = new THREE.MeshBasicNodeMaterial()
        material.name = 'FireLogs'
        material.fog = false
        const breath = sin(time.mul(2.3).sub(look.x.mul(7))).mul(0.05).add(1)
        material.colorNode = mix(tint('#f0440e'), tint('#ff7414'), smoothstep(0.0, 0.62, look.x)).mul(look.y).mul(breath)
        excludeFromAO(material)
        this.logMesh = new THREE.Mesh(batch.build(), material)
        this.logMesh.name = 'FireLogs'
        this.logMesh.castShadow = true
        this.scene.add(this.logMesh)
    }

    // ───────────────────────────────────────────────────────────── Bed ──

    /**
     * Coals and scorched sand under every fire, in one draw. Without them the
     * flame ended in a rounded edge over clean sand. Built with the fire, so
     * that its shader is ready with the rest; if the atlas is late, update()
     * tries again.
     */
    _buildBed() {
        const map = this.experience.resources.items.tinyAtlas
        if (!map) return
        if (this.bedMesh) {                        // another fire: all of them anew
            this.scene.remove(this.bedMesh)
            this.bedMesh.geometry.dispose()
            this.bedMesh.material.dispose()
        }
        // look: how red a vertex glows, its own time, and how much it covers.
        const batch = new PropBatch({ uv: 2, look: 3 })
        const rand = (n) => { const s = Math.sin(n * 91.7) * 4375.85; return s - Math.floor(s) }
        for (let f = 0; f < this.fireCount; f++) {
            const [x, y, z, scale] = this._flameData.subarray(f * 4, f * 4 + 4)
            const reach = 0.56 * scale
            batch.add(new THREE.RingGeometry(0.001, reach, 28, 4).rotateX(-Math.PI / 2),
                new THREE.Matrix4().makeTranslation(x, y + 0.012, z), (name, px, py, pz) =>
                    name === 'uv' ? ATLAS.black() : [0, 0, 0.62 * Math.max(0, 1 - Math.hypot(px - x, pz - z) / reach) ** 0.8])
            for (let i = 0; i < 20; i++) {
                const a = i * 2.39996, out = 0.3 * scale * Math.sqrt((i + 0.5) / 20)
                const size = (0.042 + 0.034 * rand(i + 1)) * scale * (1.15 - 0.4 * i / 20)
                const turn = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rand(i) * 6, rand(i + 9) * 6, 0))
                const put = new THREE.Matrix4().makeTranslation(x + Math.cos(a) * out, y + size * 0.45 + 0.03 * scale * (1 - i / 20), z + Math.sin(a) * out)
                    .scale(new THREE.Vector3(size, size * 0.72, size)).multiply(turn)
                const beat = rand(i + 4) * 6.28
                batch.add(new THREE.IcosahedronGeometry(1, 0), put, (name, px, py, pz, n) =>
                    name === 'uv' ? ATLAS.black() : [(1 - 0.55 * i / 20) * (0.25 + 0.75 * rand(Math.floor(n / 3) + i * 31)), beat, 1])
            }
        }
        const material = createStylizedPropNodeMaterial({ map })
        material.name = 'FireBed'
        const base = vec4(material.outputNode), look = varying(attribute('look', 'vec3'))
        const breath = sin(time.mul(1.7).add(look.y)).mul(0.25).add(0.75)
        material.outputNode = vec4(base.rgb.add(tint('#ff5210').mul(look.x.mul(look.x)).mul(1.9).mul(breath)), look.z)
        material.transparent = true
        material.polygonOffset = true
        material.polygonOffsetFactor = -1
        material.polygonOffsetUnits = -2
        this.bedMesh = new THREE.Mesh(batch.build(), material)
        this.bedMesh.name = 'FireBed'
        this.bedMesh.renderOrder = 3
        this.scene.add(this.bedMesh)
    }

    // ────────────────────────────────────────────────────────── Embers ──

    _buildEmbers() {
        // Per-ember data: xyz = fire base position (+ jitter), w = fire scale
        const maxEmbers = this.maxFires * this.embersPerFire
        this._emberData = new Float32Array(maxEmbers * 4)
        this._emberBuffer = instancedArray(this._emberData, 'vec4')
        const ember = this._emberBuffer.toAttribute()

        const fireScale = ember.w
        const seed = hash(instanceIndex.add(123))
        const dirAngle = hash(instanceIndex.add(77)).mul(6.2831)
        const speed = hash(instanceIndex.add(45)).mul(0.4).add(0.8)

        // Life cycle 0 → 1
        const c = fract(time.mul(this.uEmberCycleSpeed).mul(speed).add(seed))

        // SHOT upward then decelerating (ease-out) — reference behaviour
        const eased = float(1.0).sub(float(1.0).sub(c).pow(2.4))
        const rise = eased.mul(fireScale.mul(this.uEmberRise)).add(fireScale.mul(0.15))

        // Lateral drift grows over the life → embers wander away sideways
        const driftAmt = c.pow(1.7).mul(fireScale.mul(this.uEmberDrift))
        const driftX = cos(dirAngle).mul(driftAmt)
            .add(sin(c.mul(9.0).add(seed.mul(40.0))).mul(0.04))
        const driftZ = sin(dirAngle).mul(driftAmt)
            .add(cos(c.mul(7.0).add(seed.mul(31.0))).mul(0.04))

        const worldPos = ember.xyz.add(vec3(driftX, rise, driftZ))

        // Bruno Simon glow: 0.05 / d – 0.1
        const d = length(uv().sub(0.5))
        const glow = clamp(float(0.05).div(d).sub(0.1), 0.0, 1.0)

        // Pop in fast, fade out over the second half, shrink while rising
        const fade = smoothstep(0.0, 0.06, c).mul(smoothstep(1.0, 0.55, c))

        const material = new THREE.SpriteNodeMaterial()
        material.positionNode = worldPos
        // A short streak, not a dot: a spark is its own trail.
        material.scaleNode = vec2(0.5, 2.4).mul(this.uEmberSize).mul(fireScale).mul(float(1.0).sub(c.mul(0.55)))
        material.outputNode = vec4(
            this.uEmberColor.mul(glow).mul(this.uEmberBrightness),
            glow.mul(fade).mul(this.uGlowNight)
        )
        material.blending = THREE.AdditiveBlending
        material.transparent = true
        material.depthWrite = false
        // Las ascuas no opinan sobre la oclusion: no escriben profundidad, asi
        // que su normal es la de un cuadrado orientado a camara sobre un suelo
        // del que no saben nada. Sin esto estampan esa normal por TODO su quad
        // y el AO calcula la oclusion del claro contra ella -- el aura oscura
        // alrededor de la hoguera, otra vez, ahora en naranja. Ver aoMask.js.
        ignoreAO(material)

        this.emberMesh = new THREE.Mesh(new THREE.CircleGeometry(1, 8), material)
        this.emberMesh.count = 1
        this.emberMesh.visible = false
        this.emberMesh.frustumCulled = false
        this.emberMesh.renderOrder = 6
        this.scene.add(this.emberMesh)
        this.emberMaterial = material
    }

    // ──────────────────────────────────────────────────────────── Halo ──

    _buildGlow() {
        // Soft additive halo behind each flame — fakes bloom on low quality
        // and reinforces it on high. Per-fire data mirrors the flame buffer.
        this._glowData = new Float32Array(this.maxFires * 4)
        this._glowBuffer = instancedArray(this._glowData, 'vec4')
        const glowAttr = this._glowBuffer.toAttribute()

        const seed = hash(instanceIndex.add(7)).mul(10.0)
        const d = length(uv().sub(0.5))
        const halo = smoothstep(0.5, 0.0, d).pow(2.0)

        // Gentle brightness flicker (layered sines, never strobes)
        const flicker = float(1.0)
            .add(sin(time.mul(7.3).add(seed)).mul(0.12))
            .add(sin(time.mul(13.7).add(seed.mul(2.0))).mul(0.08))

        const material = new THREE.SpriteNodeMaterial()
        material.positionNode = glowAttr.xyz.add(vec3(0.0, glowAttr.w.mul(this.uGlowHeight), 0.0))
        material.scaleNode = glowAttr.w.mul(this.uGlowSize)
        material.outputNode = vec4(
            // El halo se apaga con el sol.
            //
            // Es aditivo, asi que de dia estaba SUMANDO luz calida sobre
            // tierra ya clara: se satura, y despues del tone mapping ACES eso
            // no se lee como mas brillo sino como un disco APAGADO de ocho
            // metros alrededor de la hoguera. Parecia un artefacto de la
            // oclusion ambiental y no lo era en absoluto.
            //
            // Un charco de luz de hoguera solo existe cuando alrededor hay
            // menos luz que en el fuego. De dia no hay nada que iluminar, asi
            // que no debe haber halo. Uniform aparte y no multiplicar sobre
            // uGlowStrength: ese es el valor autorado y lo edita el panel; si
            // update() escribiera encima, cada frame lo iria acercando a cero.
            this.uGlowColor.mul(halo).mul(this.uGlowStrength)
                .mul(this.uGlowNight).mul(flicker),
            halo
        )
        material.blending = THREE.AdditiveBlending
        material.transparent = true
        material.depthWrite = false
        // Igual que las ascuas. Ocultarlo de dia quito el disco apagado, pero
        // de noche sigue dibujandose y su normal seguia entrando: la mitad del
        // aura que quedaba era esta. Ver aoMask.js.
        ignoreAO(material)

        this.glowMesh = new THREE.Mesh(new THREE.CircleGeometry(1, 16), material)
        this.glowMesh.count = 1
        this.glowMesh.visible = false
        this.glowMesh.frustumCulled = false
        this.glowMesh.renderOrder = 4
        this.scene.add(this.glowMesh)
        this.glowMaterial = material
    }

    // ───────────────────────────────────────────────────────────── API ──

    /**
     * Place a fire anywhere in the world.
     * @param {THREE.Vector3} position  Base of the flame (on the ground)
     * @param {number} scale            1 = campfire-sized (~1 unit tall)
     * @returns {number} fire index, or -1 if capacity is full
     */
    addFire(position, scale = 1.0) {
        if (this.fireCount >= this.maxFires) {
            console.warn(`Fire: max capacity reached (${this.maxFires})`)
            return -1
        }

        const i = this.fireCount++
        this._flameData.set([position.x, position.y, position.z, scale], i * 4)
        this._glowData.set([position.x, position.y, position.z, scale], i * 4)

        // Jitter ember spawn points around the flame axis
        for (let e = 0; e < this.embersPerFire; e++) {
            const j = (i * this.embersPerFire + e) * 4
            this._emberData[j + 0] = position.x + (Math.random() - 0.5) * 0.15 * scale
            this._emberData[j + 1] = position.y
            this._emberData[j + 2] = position.z + (Math.random() - 0.5) * 0.15 * scale
            this._emberData[j + 3] = scale
        }

        this._flameBuffer.value.needsUpdate = true
        this._glowBuffer.value.needsUpdate = true
        this._emberBuffer.value.needsUpdate = true

        this.flameMesh.count = this.auraMesh.count = this.trailMesh.count = this.tongueMesh.count = this.fireCount
        this.glowMesh.count = this.fireCount
        this.emberMesh.count = this.fireCount * this.embersPerFire
        this.flameMesh.visible = this.auraMesh.visible = this.trailMesh.visible = this.tongueMesh.visible = true
        this.glowMesh.visible = true
        this.emberMesh.visible = true

        this._buildLogs()
        this._buildBed()

        // Flickering point light — the thing that paints the surroundings
        // warm. Pooled and capped (lights are the only real per-fire cost).
        if (this.lights.length < this.maxLights) {
            const light = new THREE.PointLight(this.uGlowColor.value, 0, this.lightDistance * scale, 2)
            light.position.set(position.x, position.y + 0.7 * scale, position.z)
            light.userData.baseIntensity = this.lightBaseIntensity * scale
            light.userData.seed = Math.random() * 100
            // Evaluated by the lit materials' shaders, not by three -- see
            // scene/DefaultLighting.js. Still flickered by update() below.
            adoptPointLight(light)
            this.lights.push(light)
        }

        return i
    }

    setFireScale(index, newScale) {
        if (index < 0 || index >= this.fireCount) return
        const base = index * 4
        this._flameData[base + 3] = newScale
        this._glowData[base + 3] = newScale
        for (let e = 0; e < this.embersPerFire; e++) {
            this._emberData[(index * this.embersPerFire + e) * 4 + 3] = newScale
        }
        this._flameBuffer.value.needsUpdate = true
        this._glowBuffer.value.needsUpdate = true
        this._emberBuffer.value.needsUpdate = true
        if (this.lights[index]) {
            this.lights[index].userData.baseIntensity = this.lightBaseIntensity * newScale
            this.lights[index].distance = this.lightDistance * newScale
        }
    }

    /** Min XZ distance from (x,z) to any active fire — for proximity audio. */
    nearestFireDistanceXZ(x, z) {
        let min = Infinity
        for (let i = 0; i < this.fireCount; i++) {
            const dx = this._flameData[i * 4] - x
            const dz = this._flameData[i * 4 + 2] - z
            const d = Math.hypot(dx, dz)
            if (d < min) min = d
        }
        return min
    }

    update() {
        if (!this.bedMesh && this.fireCount > 0) this._buildBed()

        // El halo sigue al ciclo dia/noche -- ver el nodo donde se usa.
        // Environment interpola nightFactor entre sus paradas horarias, asi que
        // esto ya viene suavizado; no hace falta amortiguarlo aqui.
        const night = this.experience.world?.environment?.skyNightFactor?.value
        if (night !== undefined) this.uGlowNight.value = night

        // La MISMA curva para la luz real de la hoguera, y por el mismo motivo.
        //
        // Es una PointLight con distance finita, asi que ilumina una esfera y
        // cae a cero de golpe en su radio: sobre suelo plano eso es un CIRCULO
        // de diez metros. De noche es justo lo que se quiere. De dia estaba
        // encendida a plena potencia sumando luz calida sobre tierra que ya
        // esta clara -- satura, y tras el tone mapping ACES sale un disco
        // apagado con un borde circular visible alrededor de la fogata.
        //
        // Aislado apagando solo estas luces sin tocar nada mas: el arco
        // desaparece y el suelo queda uniforme de lado a lado.
        //
        // Se multiplica aqui, sobre el valor que ya calcula el parpadeo, y no
        // sobre baseIntensity: eso lo escribe addFire() a partir de la escala
        // del fuego y pisarlo lo perderia.
        const lightNight = night === undefined ? 1 : night

        // Y el halo se DEJA DE DIBUJAR, no solo se pone a cero.
        //
        // Bajarle el color a cero deja el quad rasterizandose igual, y eso
        // basta para ensuciar: sobre la tierra del claro aparecia una mancha
        // oscura con la forma del sprite, visible de dia, de noche, y mas
        // cuanto mas se subia la intensidad del AO. Con el color ya a cero.
        //
        // Es la misma leccion que el confeti: alpha 0 esconde un fragmento de
        // la imagen, no lo saca del frame. Lo unico que garantiza no aportar
        // nada es no estar.
        if (this.glowMesh) this.glowMesh.visible = lightNight > 0.01
        // By day a spark is a speck of dirt on the sand.
        if (this.emberMesh) this.emberMesh.visible = this.fireCount > 0 && lightNight > 0.01

        // Smooth campfire flicker: three sines at non-harmonic frequencies.
        // Only CPU cost of the whole system (a few Math.sin per frame).
        const t = this.experience.time.elapsed * 0.001
        for (const light of this.lights) {
            const s = light.userData.seed
            light.intensity = light.userData.baseIntensity * lightNight * (
                1.0
                + this.lightFlicker1 * Math.sin(t * 7.3  + s)
                + this.lightFlicker2 * Math.sin(t * 13.1 + s * 2.0)
                + this.lightFlicker3 * Math.sin(t * 23.7 + s * 0.5)
            )
        }
    }

    setDebug() {
        const root = this.debug.ui.addFolder('🔥 Fire')
        root.close()

        const fShape = root.addFolder('Flame')
        fShape.add(this._debugScale, 'value', 0.1, 5.0, 0.05).name('Scale')
            .onChange(v => { for (let i = 0; i < this.fireCount; i++) this.setFireScale(i, v) })
        fShape.add(this.uFlameSize,  'value', 0.5, 2.0, 0.05).name('Size')
        fShape.add(this.uSwayAmt,    'value', 0.0, 3.0, 0.05).name('Sway')
        fShape.add(this.uSpeed,      'value', 0.0, 2.0, 0.05).name('Speed')
        fShape.add(this.uFlameGlow,  'value', 0.5, 2.0, 0.05).name('Brightness')
        ['Body', 'Heart', 'Tongue', 'Tip'].forEach((name, i) => fShape.addColor({ value: this.flameColors[i].value }, 'value').name(name))

        fShape.addColor({ value: this.uAuraColor.value }, 'value').name('Aura')
        fShape.add(this.uAuraAmount, 'value', 0.0, 1.0, 0.02).name('Aura amount')

        fShape.addColor({ value: this.uTrailColor.value }, 'value').name('Trails')
        fShape.add(this.uTrailAmount, 'value', 0.0, 1.0, 0.02).name('Trails amount')

        // ── Embers ─────────────────────────────────────────────────────
        const fEmber = root.addFolder('Embers')
        fEmber.addColor({ value: this.uEmberColor.value }, 'value').name('Color')
            .onChange(v => this.uEmberColor.value.copy(v))
        fEmber.add(this.uEmberSize,       'value', 0.005, 0.2,  0.005).name('Size')
        fEmber.add(this.uEmberBrightness, 'value', 0.1,   6.0,  0.1  ).name('Brightness HDR')
        fEmber.add(this.uEmberRise,       'value', 0.5,   5.0,  0.1  ).name('Rise Height')
        fEmber.add(this.uEmberDrift,      'value', 0.0,   2.0,  0.05 ).name('Lateral Drift')
        fEmber.add(this.uEmberCycleSpeed, 'value', 0.1,   2.0,  0.05 ).name('Cycle Speed')

        // ── Halo ───────────────────────────────────────────────────────
        const fHalo = root.addFolder('Halo')
        fHalo.addColor({ value: this.uGlowColor.value }, 'value').name('Color')
            .onChange(v => {
                this.uGlowColor.value.copy(v)
                for (const light of this.lights) light.color.copy(this.uGlowColor.value)
            })
        fHalo.add(this.uGlowStrength, 'value', 0.0, 1.0,  0.01).name('Strength')
        fHalo.add(this.uGlowSize,     'value', 0.5, 6.0,  0.1 ).name('Size')
        fHalo.add(this.uGlowHeight,   'value', 0.0, 2.0,  0.05).name('Height Offset')

        // ── Point Light ────────────────────────────────────────────────
        const fLight = root.addFolder('Point Light')
        fLight.add(this, 'lightBaseIntensity', 0.0, 15.0, 0.1).name('Intensity')
            .onChange(v => { for (const l of this.lights) l.userData.baseIntensity = v })
        fLight.add(this, 'lightDistance', 1.0, 30.0, 0.5).name('Radius')
            .onChange(v => { for (const l of this.lights) l.distance = v })
        fLight.add(this, 'lightFlicker1', 0.0, 0.5, 0.01).name('Flicker Slow')
        fLight.add(this, 'lightFlicker2', 0.0, 0.5, 0.01).name('Flicker Mid')
        fLight.add(this, 'lightFlicker3', 0.0, 0.5, 0.01).name('Flicker Fast')
    }

    dispose() {
        for (const mesh of [this.flameMesh, this.auraMesh, this.trailMesh, this.tongueMesh, this.logMesh, this.bedMesh, this.emberMesh, this.glowMesh]) {
            if (!mesh) continue
            this.scene.remove(mesh)
            mesh.geometry?.dispose()
            mesh.material?.dispose()
        }
        for (const light of this.lights) {
            this.scene.remove(light)
            light.dispose()
        }
        this.lights = []
        this.flameMesh = null
        this.emberMesh = null
        this.glowMesh = null
    }
}
