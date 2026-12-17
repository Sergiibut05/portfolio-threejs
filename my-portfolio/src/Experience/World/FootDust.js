import * as THREE from 'three'
import {
    instancedArray, uniform, uv, cameraPosition,
    vec2, vec3, vec4, float,
    length, normalize, dot, sqrt, abs,
    min, max, clamp, mix, smoothstep, select, fwidth
} from 'three/tsl'
import Experience from '../Experience.js'
import { ignoreAO } from './aoMask.js'
import { dayNightTint } from './DayNight.js'

/**
 * FootDust — the little cartoon dust puff that pops out at each footstep
 * (Petit Planet style): a compact round puff of 1-3 lobes sitting on the
 * ground just behind the foot, which pops in, drifts up/back a touch and is
 * then "eaten away" from one side into a crescent before vanishing.
 *
 * Same GPU pattern as Footprints: ONE mesh + instancedArray ring buffer →
 * 1 draw call for every puff in flight. CPU work is a single tiny buffer
 * write per footstep; the whole lifecycle is computed on the GPU from age.
 *
 *   - Per instance: vec4 (x, y, z, birth) + vec4 (backX, backZ, size, alpha)
 *     + vec4 (r, g, b, seed). Empty slots have birth = -1e9 → huge age → the
 *     quad collapses to zero size, so nothing is rasterised for them.
 *   - Shape: camera-facing billboard (SpriteNodeMaterial) with a procedural
 *     SDF puff — one round ball, or a smooth union of two or three, picked
 *     per puff from its seed, with a slightly flat bottom. No texture asset.
 *   - Dissolve: an "eraser" circle sweeps in from one side and is SUBTRACTED
 *     from the cloud SDF, so the puff erodes into a crescent instead of just
 *     fading — that is what makes it read as cartoon dust, not smoke.
 *   - Shading: unlit toon look (each lobe shaded as a tiny sphere lit from
 *     above, two tones) graded by `dayNightTint` like the stylized props, so
 *     it is white at noon and a cool light blue at night instead of glowing.
 *     It is NOT a lit material, so it does not go through applyDefaultLighting.
 *
 * WHO spawns: Character.update() fires World.spawnFootDust() on the same
 * stride event as the footprints (every step, any surface). The colour is
 * decided here at spawn time: white on grass/paving, sand on dirt.
 */
export default class FootDust {
    constructor() {
        this.experience = new Experience()
        this.scene = this.experience.scene
        this.debug = this.experience.debug

        const low = this.experience.quality?.isLow
        // Running spawns ~2.7 puffs/s and each lives < 0.5 s, so even 16 slots
        // never recycle a visible puff; the high tier just has headroom.
        this.capacity = low ? 16 : 32
        this._next = 0

        this.enabled = true

        // Tunables (world units / seconds). Size = quad edge; the puff itself
        // fills from about half to all of the width and ~60 % of the height.
        this.uSize = uniform(0.23)        // running puff quad size (cloud ≈ shoe-sized)
        this.walkScale = 0.7              // walking puff size vs running
        this.walkAlpha = 0.8              // walking puff opacity
        this.uLife = uniform(0.42)        // seconds from pop to gone
        this.uPop = uniform(0.10)         // seconds of the pop-in (with overshoot)
        this.uRise = uniform(0.05)        // metres it lifts over its life
        this.uDrift = uniform(0.10)       // metres it drifts backwards
        this.uErodeStart = uniform(0.32)  // fraction of life when the eraser starts
        this.uCamPush = uniform(0.12)     // pulled toward the camera so grass blades don't clip it
        this.uBrightness = uniform(1.18)  // white has to survive ACES (exposure 1.1)
        this.uSoftness = uniform(0.02)    // edge blur in quad units (the reference is soft, not cut out)
        this.uShadowTint = uniform(new THREE.Color(0.72, 0.77, 0.90)) // cool toon shadow
        this.backOffset = 0.10            // metres behind the stepping foot
        this.sideJitter = 0.03            // random lateral jitter (m)

        // Colours (linear). Sand is derived from the floor's palette at spawn:
        // the orange-brown dirt pulled toward the beach sand (dust is the dry,
        // fine part of the ground, so it reads paler and yellower than the
        // soil) and then lightened toward white. Straight dirt + white came
        // out a greyish pink that read as neither.
        this.whiteColor = new THREE.Color(1, 1, 1)
        this.sandHue = 0.6        // dirt → beach sand
        this.sandLighten = 0.25   // → white
        this._sand = new THREE.Color()

        this.uTime = uniform(0)

        this._build()

        if (this.debug?.active) this._setDebug()
    }

    _build() {
        const cap = this.capacity
        this._aArr = new Float32Array(cap * 4)              // x, y, z, birth
        for (let i = 0; i < cap; i++) this._aArr[i * 4 + 3] = -1e9
        this._bArr = new Float32Array(cap * 4)              // backX, backZ, size, alpha
        this._cArr = new Float32Array(cap * 4)              // r, g, b, seed
        this._aBuf = instancedArray(this._aArr, 'vec4')
        this._bBuf = instancedArray(this._bArr, 'vec4')
        this._cBuf = instancedArray(this._cArr, 'vec4')

        const A = this._aBuf.toAttribute()
        const B = this._bBuf.toAttribute()
        const C = this._cBuf.toAttribute()

        // ── Age & timeline ──
        const age = this.uTime.sub(A.w)
        const a = clamp(age.div(this.uLife), 0.0, 1.0)
        // Dead or empty slot → scale 0 → degenerate quad (no fragments).
        // Negative age is guarded too: the clock can restart below a stored
        // birth (debug time scrubbing), and those slots must not reappear.
        const alive = select(age.lessThan(this.uLife).and(age.greaterThanEqual(0.0)), float(1.0), float(0.0))

        // Pop: easeOutBack from 35 % to 100 % so it "boings" into place.
        const t = clamp(age.div(this.uPop), 0.0, 1.0).sub(1.0)
        const back = float(1.0).add(float(2.70158).mul(t.mul(t).mul(t))).add(float(1.70158).mul(t.mul(t)))
        const pop = mix(float(0.35), float(1.0), back)
        // Ease-out drift: most of the motion right after the step, then hangs.
        const drift = float(1.0).sub(float(1.0).sub(a).mul(float(1.0).sub(a)))

        // ── Vertex: anchor on the ground, drift, pull toward the camera ──
        const anchor = A.xyz.add(vec3(
            B.x.mul(this.uDrift).mul(drift),
            this.uRise.mul(drift),
            B.y.mul(this.uDrift).mul(drift)
        ))
        // A billboard standing on the ground is half-buried from above and
        // poked through by grass blades; a few cm toward the eye fixes both
        // without disabling the depth test (it still hides behind walls).
        const toCam = normalize(cameraPosition.sub(anchor))
        const worldPos = anchor.add(toCam.mul(this.uCamPush))

        // Unit quad with its BOTTOM edge at the anchor: the puff sits on the
        // floor and scales up out of it, never down into it.
        const geo = new THREE.PlaneGeometry(1, 1)
        geo.translate(0, 0.5, 0)

        const material = new THREE.SpriteNodeMaterial({
            transparent: true,
            depthWrite: false
        })
        material.positionNode = worldPos
        material.scaleNode = this.uSize.mul(B.z).mul(pop).mul(mix(float(1.0), float(0.85), a)).mul(alive)
        // No depth write means no say over ambient occlusion. See aoMask.js.
        ignoreAO(material)

        // ── Fragment: SDF puff in quad space (x -0.5..0.5, y 0..1) ──
        // Every puff draws its own shape from its seed, so a run of steps
        // never repeats one silhouette: sometimes a single round ball,
        // sometimes a bean of two, sometimes a soft cluster of three. All of
        // them round -- the lobes melt into each other with a wide smooth
        // join instead of the notched cartoon-cloud outline.
        const seed = C.w                       // 0..1, fixed per puff
        const flip = select(seed.lessThan(0.5), float(-1.0), float(1.0))
        const h2 = seed.mul(7.13).fract()      // more pseudo-randoms from the same seed
        const h3 = seed.mul(13.71).add(0.31).fract()
        const h4 = seed.mul(23.97).add(0.57).fract()
        const h5 = seed.mul(41.3).add(0.11).fract()
        const q = uv()
        // A touch of random squash/stretch so even the single balls differ.
        const sy = mix(float(0.9), float(1.12), h5)
        // ×1.2: the widest three-lobe puff spans ±0.53, so the shape space is
        // ±0.6 across the quad and no lobe is clipped by its edge.
        const p = vec2(q.x.sub(0.5).mul(flip), q.y.mul(sy)).mul(1.2)

        // Main ball: always there, size and offset vary.
        const r1 = mix(float(0.25), float(0.32), h3)
        const c1 = vec2(mix(float(-0.07), float(0.05), h2), r1.add(0.05))
        // Side lobes switch on by seed (about 3 in 4 puffs get the second,
        // half get the third); a switched-off lobe is moved far off the quad
        // so it cannot bulge the join.
        const on2 = smoothstep(0.22, 0.3, h4)
        const on3 = smoothstep(0.45, 0.55, h2)
        const r2 = mix(float(0.15), float(0.21), h5)
        const c2 = vec2(c1.x.add(r1.mul(0.85)), r2.add(0.05)).add(vec2(float(1.0).sub(on2).mul(5.0), 0.0))
        const r3 = mix(float(0.11), float(0.16), h3)
        const c3 = vec2(c1.x.sub(r1.mul(0.9)), r3.add(0.05)).add(vec2(float(1.0).sub(on3).mul(-5.0), 0.0))
        const d1 = length(p.sub(c1)).sub(r1)
        const d2 = length(p.sub(c2)).sub(r2)
        const d3 = length(p.sub(c3)).sub(r3)
        // Polynomial smooth-min, wide: the lobes blend into one rounded mass.
        const smin = (x, y, k) => {
            const h = max(k.sub(abs(x.sub(y))), 0.0).div(k)
            return min(x, y).sub(h.mul(h).mul(k).mul(0.25))
        }
        const k = float(0.14)
        let cloud = smin(smin(d1, d2, k), d3, k)
        // Slightly flattened bottom: it rests ON the ground.
        cloud = max(cloud, float(0.06).sub(p.y))

        // Erosion: an eraser circle enters from the right (in the flipped
        // frame, so the side is random per puff), sweeping toward the lower
        // left while growing. cloud − eraser = crescent, then nothing.
        const er = smoothstep(this.uErodeStart, float(1.0), a)
        const eC = mix(vec2(0.95, 0.62), vec2(-0.18, 0.30), er)
        const eR = mix(float(0.42), float(0.72), er)
        const eraser = length(p.sub(eC)).sub(eR)
        // The cloud also thins a little as it goes, so the last sliver is
        // narrow rather than a fat moon.
        const sdf = max(cloud.add(er.mul(0.03)), eraser.negate())

        const aa = clamp(fwidth(sdf), 0.0005, 0.05).add(this.uSoftness)
        const coverage = smoothstep(aa, aa.negate(), sdf)

        // ── Toon shading: each lobe is a tiny sphere lit from above ──
        // Pick the lobe the pixel is "most inside" (smallest d/r) and build a
        // fake sphere normal from it. Screen-space light from the upper left,
        // two tones with a soft terminator.
        const n1 = length(p.sub(c1)).div(r1)
        const n2 = length(p.sub(c2)).div(r2)
        const n3 = length(p.sub(c3)).div(r3)
        const use2 = n2.lessThan(n1)
        const nA = select(use2, n2, n1)
        const cA = select(use2, c2, c1)
        const rA = select(use2, r2, r1)
        const use3 = n3.lessThan(nA)
        const cS = select(use3, c3, cA)
        const rS = select(use3, r3, rA)
        const local = p.sub(cS).div(rS)
        const nz = sqrt(max(float(1.0).sub(dot(local, local)), 0.0))
        const N = vec3(local, nz)
        const L = normalize(vec3(-0.35, 0.8, 0.55))
        const lambert = dot(N, L)
        const lit = smoothstep(0.05, 0.25, lambert)

        const base = C.xyz
        const shadow = base.mul(this.uShadowTint)
        // Slight darkening where it meets the ground: anchors it visually.
        const ground = mix(float(0.86), float(1.0), smoothstep(0.06, 0.3, p.y))
        const rgb = mix(shadow, base, lit).mul(ground).mul(this.uBrightness).mul(dayNightTint)

        material.outputNode = vec4(rgb, coverage.mul(B.w))

        this.mesh = new THREE.Mesh(geo, material)
        this.mesh.name = 'FootDust'
        this.mesh.count = cap
        this.mesh.frustumCulled = false   // instances are scattered world-wide
        this.mesh.renderOrder = 4         // after footprints (3)
        this.scene.add(this.mesh)
    }

    /**
     * Spawn one puff.
     * @param {number} x,y,z  foot contact point (y = ground height)
     * @param {number} yaw    character facing (rotation.y); the puff goes behind
     * @param {number} intensity 0 = walking … 1 = running
     * @param {boolean} onDirt  sand-coloured on dirt, white elsewhere
     */
    spawn(x, y, z, yaw, intensity = 1, onDirt = false) {
        if (!this.enabled || !this.mesh) return
        const i = this._next
        this._next = (this._next + 1) % this.capacity

        // Forward is (sin yaw, cos yaw); the puff sits/drifts the other way.
        const bx = -Math.sin(yaw)
        const bz = -Math.cos(yaw)
        const j = (Math.random() * 2 - 1) * this.sideJitter
        const k = THREE.MathUtils.clamp(intensity, 0, 1)

        const A = this._aArr, B = this._bArr, C = this._cArr
        A[i * 4 + 0] = x + bx * this.backOffset + bz * j
        A[i * 4 + 1] = y
        A[i * 4 + 2] = z + bz * this.backOffset - bx * j
        A[i * 4 + 3] = this.experience.time.elapsed * 0.001

        B[i * 4 + 0] = bx
        B[i * 4 + 1] = bz
        B[i * 4 + 2] = THREE.MathUtils.lerp(this.walkScale, 1, k) * (0.9 + Math.random() * 0.2)
        B[i * 4 + 3] = THREE.MathUtils.lerp(this.walkAlpha, 1, k)

        const col = onDirt ? this._sandAt(x, z) : this.whiteColor
        C[i * 4 + 0] = col.r
        C[i * 4 + 1] = col.g
        C[i * 4 + 2] = col.b
        C[i * 4 + 3] = Math.random()

        this._aBuf.value.needsUpdate = true
        this._bBuf.value.needsUpdate = true
        this._cBuf.value.needsUpdate = true
    }

    /**
     * Dust colour for dirt at (x,z): the floor's own dirt tone (blended to its
     * beach sand toward the shore, exactly like FloorShader does), pulled
     * toward sand and lightened. Read live so palette tweaks in the debug GUI
     * carry over.
     */
    _sandAt(x, z) {
        const out = this._sand
        const u = this.experience.world?.patioScene?.pieces?.floor?.uniforms
        if (u?.uSandColor1 && u?.uBeachColor1) {
            const t = THREE.MathUtils.smoothstep(z, u.uBeachStartZ.value, u.uBeachEndZ.value) *
                (u.uBeachStrength?.value ?? 1)
            out.copy(u.uSandColor1.value).lerp(u.uBeachColor1.value, t + (1 - t) * this.sandHue)
        } else {
            out.setRGB(0.86, 0.61, 0.35)
        }
        return out.lerp(this.whiteColor, this.sandLighten)
    }

    update() {
        // Single uniform write — the whole lifecycle runs on the GPU.
        this.uTime.value = this.experience.time.elapsed * 0.001
    }

    _setDebug() {
        const f = this.debug.ui.addFolder('Polvo al andar')
        f.close()
        f.add(this, 'enabled').name('Activado')
        f.add(this.uSize, 'value', 0.08, 0.8, 0.01).name('Tamaño (correr)')
        f.add(this, 'walkScale', 0, 1.5, 0.05).name('Tamaño andar (×)')
        f.add(this, 'walkAlpha', 0, 1, 0.05).name('Opacidad andar')
        f.add(this.uLife, 'value', 0.15, 1.5, 0.01).name('Duración (s)')
        f.add(this.uPop, 'value', 0.02, 0.4, 0.01).name('Pop (s)')
        f.add(this.uErodeStart, 'value', 0, 0.95, 0.01).name('Inicio erosión')
        f.add(this.uRise, 'value', 0, 0.3, 0.005).name('Subida (m)')
        f.add(this.uDrift, 'value', 0, 0.4, 0.005).name('Deriva atrás (m)')
        f.add(this, 'backOffset', -0.2, 0.4, 0.01).name('Detrás del pie (m)')
        f.add(this.uCamPush, 'value', 0, 0.4, 0.01).name('Hacia cámara (m)')
        f.add(this.uBrightness, 'value', 0.5, 2, 0.01).name('Brillo')
        f.add(this.uSoftness, 'value', 0, 0.1, 0.005).name('Suavidad borde')
        f.add(this, 'sandHue', 0, 1, 0.01).name('Tierra → arena')
        f.add(this, 'sandLighten', 0, 1, 0.01).name('Arena → blanco')
        f.addColor({ c: '#' + this.whiteColor.getHexString() }, 'c').name('Color (césped)')
            .onChange((v) => this.whiteColor.set(v))
        f.addColor({ c: '#' + this.uShadowTint.value.getHexString() }, 'c').name('Tinte sombra')
            .onChange((v) => this.uShadowTint.value.set(v))
        f.add({
            test: () => {
                const ch = this.experience.world?.character
                if (!ch) return
                const yaw = ch.container.rotation.y
                const onDirt = this.experience.world.isDirtAt?.(ch.position.x, ch.position.z) ?? false
                this.spawn(ch.position.x, ch.groundY, ch.position.z, yaw, 1, onDirt)
            }
        }, 'test').name('Probar (en el personaje)')
    }

    dispose() {
        if (this.mesh) {
            this.scene.remove(this.mesh)
            this.mesh.geometry?.dispose()
            this.mesh.material?.dispose()
            this.mesh = null
        }
    }
}
