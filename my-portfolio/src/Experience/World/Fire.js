import * as THREE from 'three'
import {
    attribute, cameraPosition, instancedArray, instanceIndex, normalWorld, positionWorld,
    hash, sin, cos, vec3, vec4, float, uniform,
    uv, time, smoothstep, mix, fract, length, clamp, positionGeometry, varying
} from 'three/tsl'
import Experience from '../Experience.js'
import { falloff } from './TSL/NoiseNodes.js'
import { excludeFromAO, ignoreAO } from './aoMask.js'
import { adoptPointLight } from './scene/DefaultLighting.js'
import { PropBatch } from './scene/PropParts.js'

/**
 * Fire — the campfire
 * -------------------
 * Smooth, solid tongues, the same flame as the beach torches: butter yellow
 * at the heart, orange up the sides, deep orange at the tips. Never white and
 * never over 1.0: it does not ask for the bloom, its glow is the halo's.
 * (It used to be one egg eaten by noise, with a white-hot rim pushed into the
 * bloom. Seen by day it was a web of white veins that belonged to another
 * world.)
 *
 * All fires share THREE meshes (flame, embers, halo) through instancedArray +
 * mesh.count: three draws however many there are. Everything moves on the GPU;
 * the only work per frame here is the flicker of the point lights.
 *
 *   - Flame: one geometry with every tongue in it (TONGUES), each a teardrop
 *     from 0 to 1 put in its place, height and sway by the vertex shader.
 *     Opaque: no sorting, and the near tongues overlap the far ones as shapes.
 *     Two of the drops are licks: they come off the top, rise and shrink away.
 *   - Embers: launched fast from the base, slowing down as they drift.
 *   - Light: capped pool of PointLights, flickered in update().
 *
 * Usage:
 *   const fire = new Fire()
 *   fire.addFire(new THREE.Vector3(x, groundY, z), scale)
 */

/**
 * `at`: degrees round the fire and metres from its middle. `h`, `r`: height
 * and half width. `warm`: 0 the orange ones, 1 the yellow ones. The tall ones
 * stand in the middle and the short yellow ones round them, so from any side
 * the light ones are in front and the outline is orange.
 */
const TONGUES = [
    { at: [0, 0.0], h: 0.98, r: 0.2, warm: 0 },
    { at: [70, 0.13], h: 0.72, r: 0.145, warm: 0.05 },
    { at: [195, 0.135], h: 0.8, r: 0.15, warm: 0 },
    { at: [312, 0.13], h: 0.66, r: 0.145, warm: 0.1 },
    { at: [25, 0.2], h: 0.5, r: 0.105, warm: 0.55 },
    { at: [88, 0.215], h: 0.42, r: 0.12, warm: 0.8 },
    { at: [138, 0.2], h: 0.56, r: 0.105, warm: 0.5 },
    { at: [225, 0.2], h: 0.44, r: 0.11, warm: 0.75 },
    { at: [280, 0.205], h: 0.53, r: 0.105, warm: 0.55 },
    { at: [340, 0.2], h: 0.38, r: 0.1, warm: 0.85 }
]
/** What comes off the top: `h`, `r` as it leaves, `phase` of its turn. */
const LICKS = [
    { at: [30, 0.05], h: 0.19, r: 0.045, phase: 0 },
    { at: [215, 0.07], h: 0.15, r: 0.037, phase: 0.5 }
]

export default class Fire {
    constructor(options = {}) {
        this.experience = new Experience()
        this.scene = this.experience.scene
        this.debug = this.experience.debug

        const isLow = this.experience.quality?.isLow

        this.maxFires = options.maxFires ?? 32
        this.embersPerFire = options.embersPerFire ?? (isLow ? 5 : 9)
        this.maxLights = options.maxLights ?? (isLow ? 1 : 3)
        this.fireCount = 0
        this.lights = []

        // ── Flame ──
        this.uElongation = uniform(1.0)    // vertical stretch
        this.uSwayAmt    = uniform(1.0)    // how much the tips sway
        this.uSpeed      = uniform(1.0)
        this.uFlameGlow  = uniform(1.1)
        this.uColorHeart = uniform(new THREE.Color('#ffc53d'))
        this.uColorMid   = uniform(new THREE.Color('#ff8f1f'))
        this.uColorOuter = uniform(new THREE.Color('#ff4d12'))

        // ── Embers ──
        this.uEmberColor       = uniform(new THREE.Color('#ffac4d'))
        this.uEmberSize        = uniform(0.035)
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
        this._buildEmbers()
        this._buildGlow()

        if (this.debug.active) this.setDebug()
    }

    // ─────────────────────────────────────────────────────────── Flame ──

    _createFlameGeometry() {
        const profile = [[0, 0], [0.6, 0.02], [0.88, 0.1], [1, 0.23], [0.93, 0.38], [0.74, 0.54], [0.5, 0.69], [0.27, 0.83], [0.1, 0.94], [0.001, 1]]
            .map(([r, h]) => new THREE.Vector2(r, h))
        // root: where it stands (x, z), its height and half width.
        // tone: warm, phase, and 1 for a lick.
        const batch = new PropBatch({ root: 4, tone: 3 })
        const still = new THREE.Matrix4()
        const add = ({ at: [deg, out], h, r, warm = 0.35, phase }, i, lick) => {
            const a = THREE.MathUtils.degToRad(deg)
            const root = [Math.cos(a) * out, Math.sin(a) * out, h, r]
            const tone = [warm, phase ?? i * 2.39, lick]
            batch.add(new THREE.LatheGeometry(profile, lick ? 8 : 12), still, (name) => name === 'root' ? root : tone)
        }
        TONGUES.forEach((tongue, i) => add(tongue, i, 0))
        LICKS.forEach((lick, i) => add(lick, i, 1))
        return batch.build()
    }

    _buildFlames() {
        // Per-fire data: xyz = base position, w = scale
        this._flameData = new Float32Array(this.maxFires * 4)
        this._flameBuffer = instancedArray(this._flameData, 'vec4')
        const flame = this._flameBuffer.toAttribute()
        const fireScale = flame.w
        const seed = hash(instanceIndex).mul(100.0)

        // positionGeometry, NOT positionLocal, for the shape: by the fragment
        // positionLocal carries the planet bend (CurvedWorld) and "height in
        // the flame" would sink with the distance to the player.
        const P = positionGeometry
        const h = P.y                                   // 0 base → 1 tip of its own tongue
        const root = attribute('root', 'vec4'), tone = attribute('tone', 'vec3')
        const isLick = tone.z, phase = tone.y
        const t = time.mul(this.uSpeed).add(seed)

        // Each tongue reaches up and drops back on its own time; short ones faster.
        const quick = float(1.5).sub(root.z.mul(0.5))
        const reach = sin(t.mul(5.1).mul(quick).add(phase)).mul(0.1)
            .add(sin(t.mul(8.3).mul(quick).add(phase.mul(1.7))).mul(0.06)).add(1)

        // The whole fire leans together a little, and every tongue ripples up
        // its length: the wave travels upwards, as heat does.
        const up = h.mul(h)
        const ripple = root.z.mul(up).mul(this.uSwayAmt)
        const swayX = sin(t.mul(1.9)).mul(0.07)
            .add(sin(h.mul(3.6).sub(t.mul(6.3)).add(phase)).mul(0.085)).mul(ripple)
        const swayZ = cos(t.mul(1.6)).mul(0.05)
            .add(cos(h.mul(3.1).sub(t.mul(5.4)).add(phase.mul(1.3))).mul(0.07)).mul(ripple)
        // The outer ones close in over the middle, so it ends in one point.
        const gather = up.mul(0.45).oneMinus()

        const tongue = vec3(
            root.x.mul(gather).add(P.x.mul(root.w)).add(swayX),
            h.mul(root.z).mul(reach).sub(0.05),      // rooted among the logs
            root.y.mul(gather).add(P.z.mul(root.w)).add(swayZ))

        // A lick: off the top, up, and shrinking to nothing.
        const life = fract(t.mul(0.85).add(phase))
        const size = smoothstep(0, 0.22, life).mul(life.oneMinus())
        const lick = vec3(
            root.x.add(sin(life.mul(5).add(phase.mul(9))).mul(0.07)).add(P.x.mul(root.w).mul(size)),
            float(0.74).add(life.mul(0.66)).add(h.mul(root.z).mul(size)),
            root.y.add(cos(life.mul(4).add(phase.mul(7))).mul(0.05)).add(P.z.mul(root.w).mul(size)))

        const local = mix(tongue, lick, isLick)
        const material = new THREE.MeshBasicNodeMaterial()
        material.name = 'FireFlames'
        material.positionNode = flame.xyz.add(local.mul(vec3(1, this.uElongation, 1)).mul(fireScale))
        material.fog = false

        // Colour: by height, the tongue's own and the fire's. The heart is low
        // and where the surface looks at you, so each tongue is lit from inside.
        const own = varying(h, 'vFireOwn')
        const height = varying(local.y, 'vFireHeight')
        const warm = varying(tone.x, 'vFireWarm')
        const facing = normalWorld.dot(cameraPosition.sub(positionWorld).normalize()).abs().clamp(0, 1)
        const outer = mix(this.uColorMid, this.uColorOuter, smoothstep(0.3, 1.0, height.mul(0.8).add(own.mul(0.3))))
        const light = mix(this.uColorHeart, this.uColorMid, smoothstep(0.2, 0.85, own))
        const heart = facing.mul(facing).mul(falloff(0.75, 0.1, own)).mul(falloff(0.75, 0.15, height))
        const body = mix(mix(outer, light, warm), this.uColorHeart, heart.mul(0.65))
        material.colorNode = body.mul(this.uFlameGlow)

        this.flameMesh = new THREE.Mesh(this._createFlameGeometry(), material)
        this.flameMesh.count = 1
        this.flameMesh.visible = false             // until the first addFire()
        this.flameMesh.frustumCulled = false       // positions live in instance data
        // A fire does not receive shade: it is the light. excludeFromAO and
        // not ignoreAO: it writes depth, so it still states its normal and
        // still occludes what is behind it, like any solid.
        excludeFromAO(material)

        this.scene.add(this.flameMesh)
        this.flameMaterial = material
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
        material.scaleNode = this.uEmberSize.mul(fireScale).mul(float(1.0).sub(c.mul(0.55)))
        material.outputNode = vec4(
            this.uEmberColor.mul(glow).mul(this.uEmberBrightness),
            glow.mul(fade)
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
        this.emberMesh.renderOrder = 5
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

        this.flameMesh.count = this.fireCount
        this.glowMesh.count = this.fireCount
        this.emberMesh.count = this.fireCount * this.embersPerFire
        this.flameMesh.visible = true
        this.glowMesh.visible = true
        this.emberMesh.visible = true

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
        fShape.add(this.uElongation, 'value', 0.5, 2.0, 0.05).name('Elongation')
        fShape.add(this.uSwayAmt,    'value', 0.0, 3.0, 0.05).name('Sway')
        fShape.add(this.uSpeed,      'value', 0.0, 2.0, 0.05).name('Speed')
        fShape.add(this.uFlameGlow,  'value', 0.5, 2.0, 0.05).name('Brightness')
        for (const [name, u] of [['Heart', this.uColorHeart], ['Middle', this.uColorMid], ['Tips', this.uColorOuter]])
            fShape.addColor({ value: u.value }, 'value').name(name)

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
        for (const mesh of [this.flameMesh, this.emberMesh, this.glowMesh]) {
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
