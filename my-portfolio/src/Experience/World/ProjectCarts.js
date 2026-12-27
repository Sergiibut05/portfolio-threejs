import * as THREE from 'three'
import { dFdx, dFdy, float, floor, fract, mix, texture, uniform, uv, vec2, vec3, vec4 } from 'three/tsl'
import Experience from '../Experience.js'
import i18n from '../Utils/i18n.js'
import { t } from '../Utils/gameText.js'
import { seatOwnsInteract } from './seated.js'
import { blenderTransformToMatrix } from './scene/SceneUtils.js'
import { createStylizedPropNodeMaterial } from './scene/StylizedPropMaterial.js'
import { dayNightTint } from './DayNight.js'
import ProjectLabels from './ProjectLabels.js'
import ProjectModal from './ui/ProjectModal.js'
import { STAND_COLLECTIONS } from './ui/projectsData.js'
import { SOCIALS } from './ui/socialData.js'
import InteractBadge, { anchorAbove } from './ui/InteractBadge.js'

/**
 * How much brighter a cart's picture goes once you are in range of it.
 *
 * A ceiling, not a fixed amount — see headroomLift(). Applied to the day/night
 * tint rather than to the texture, so it grades the picture without ever
 * touching alpha, and so it reads strongest at dusk and at night when that
 * tint is what was dimming the page in the first place.
 */
const LIFT_GAIN = 0.14

/**
 * Never spend more than this share of a picture's REMAINING headroom.
 *
 * The three pages are screenshots of very different websites: page2 averages
 * 231/255 (an almost entirely white page), page1 189, page3 36. A flat +14% is
 * comfortable on the first and the last and blows page2 straight past white —
 * which is exactly what it looked like: one cart flaring while the other two
 * sat right. Capping by headroom leaves the dark pages untouched and only
 * bites on the bright ones, so it self-corrects when a screenshot is
 * re-exported instead of needing a per-cart number kept in sync by hand.
 */
const HEADROOM_SHARE = 0.8

/** Approach speed of that lighting-up, per second. */
const LIFT_LERP = 7

/**
 * The lift `map` can take without clipping, as a 0..LIFT_GAIN amount.
 *
 * Measured from the decoded image itself, once, at 8×8 — 256 pixels is
 * plenty for a mean and costs a single readback on a texture that has just
 * been downloaded anyway. Falls back to the full gain if the image cannot be
 * read back (a tainted canvas, or a compressed format with no decoded pixels),
 * which is the pre-existing behaviour rather than a new failure mode.
 */
function headroomLift(map) {
    const image = map?.image
    if (!image || typeof document === 'undefined') return LIFT_GAIN
    try {
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 8
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        ctx.drawImage(image, 0, 0, 8, 8)
        const d = ctx.getImageData(0, 0, 8, 8).data
        let sum = 0
        for (let i = 0; i < d.length; i += 4) {
            sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]
        }
        const mean = sum / (d.length / 4) / 255
        return Math.min(LIFT_GAIN, HEADROOM_SHARE * (1 - mean))
    } catch {
        return LIFT_GAIN
    }
}

/**
 * ProjectCarts — the three project stands in the west play area.
 *
 * Assets: cart.glb ships the three page PLANES (cart1/cart2/cart3, already
 * world-positioned) plus one stand mesh that cart-references.json instances
 * at the three spots (Tiny atlas, same pipeline as fence/posts).
 *
 * They show one collection of projects at a time (STAND_COLLECTIONS): apps, or
 * AI & Big Data. The picture is cut into vertical slats that turn, as on the
 * old revolving billboards, and the plaque on top of the stand turns over with
 * it. The player changes it at the switch between the stands (ProjectLabels);
 * until he does, it changes by itself now and then while he is not close, so
 * that nobody leaves thinking there were only three.
 *
 * Interaction: when the player approaches, only the NEAREST cart's page plane
 * gets the white outline; interacting opens the project panel (right drawer on
 * desktop / draggable bottom sheet on touch). Mouse hover works per-plane too.
 */
const PLANE_NAMES = ['cart1', 'cart2', 'cart3']
const SLATS = 14
const TURN_TIME = 1.15            // s, for one stand
const TURN_DELAY = 0.2            // s, from one stand to the next
const TURN_ORDER = [1, 0, 2]      // from the bridge inwards
const SLAT_SPREAD = 0.45          // share of the turn between the first slat and the last

/** By itself: how often, and how far the player has to be. */
const AUTO_EVERY = 9
const AUTO_NEAR = 4.4
const AUTO_FAR = 24

const GITHUB = SOCIALS.find((s) => s.node === 'github')

export default class ProjectCarts {
    constructor() {
        this.experience = new Experience()
        this.scene = this.experience.scene
        this.resources = this.experience.resources
        this.renderer = this.experience.renderer

        this.ready = false
        this.carts = []               // { index, plane, position, isNear, isHovered, isHighlighted }
        this.nearestIndex = -1
        this.proximityRadius = 1.9
        this.modal = null

        this.collection = 0           // the one shown, or being turned to
        this._turning = null          // seconds since the turn began
        this._idle = 0
        this._chosen = false          // he has used the switch

        this._prevMobileB = false
        this._prevPadA = false
        this._onKeyDown = (e) => { if (e.key === 'Enter') this._tryInteract() }
        window.addEventListener('keydown', this._onKeyDown)

        this._tryBuild()
        if (!this.ready) {
            this._onSourceLoaded = () => this._tryBuild()
            this.resources.on('sourceLoaded', this._onSourceLoaded)
        }
    }

    _tryBuild() {
        if (this.ready) return
        const r = this.resources.items
        if (!r.cartModel || !r.cartReferences || !r.tinyAtlas || !r.postModel) return
        if (STAND_COLLECTIONS.some((c) => c.slots.some((s) => s.page && !r[s.page]))) return

        this.pages = STAND_COLLECTIONS.map((c) => c.slots.map((s) => {
            const map = s.page ? r[s.page] : this._morePage()
            return { map, gain: 1 + headroomLift(map) }
        }))

        const root = r.cartModel.scene
        root.updateMatrixWorld(true)

        // ── Stands: ONE MESH PER CART, deliberately not an InstancedMesh ──
        // The outline pass takes whole objects, so a single InstancedMesh would
        // light up all three stands at once. Three meshes is three draw calls
        // for three objects — nothing — and it is what lets the nearest cart
        // highlight on its own.
        let standTpl = null
        root.traverse((c) => {
            if (!standTpl && c.isMesh && c.name.toLowerCase().startsWith('cube')) standTpl = c
        })

        this.stands = []
        if (standTpl) {
            // Same material the instancer built, so the stands look untouched.
            const standMat = createStylizedPropNodeMaterial({ map: r.tinyAtlas || null })
            standTpl.material?.dispose?.()

            for (const inst of (r.cartReferences?.instances || [])) {
                const mesh = new THREE.Mesh(standTpl.geometry, standMat)
                // This JSON comes from the newer export script (like trees/rocks):
                // real world rotations → true change-of-basis conversion.
                blenderTransformToMatrix(
                    inst.position, inst.rotation, inst.scale, mesh.matrix, 'conjugate'
                )
                mesh.matrixAutoUpdate = false
                mesh.castShadow = true
                mesh.receiveShadow = true
                mesh.name = `CartStand:${this.stands.length}`
                this.scene.add(mesh)
                this.stands.push(mesh)
            }
            standTpl.parent?.remove(standTpl)
        }

        // ── Page planes: textured screens, one per project ───────────────
        const self = this
        PLANE_NAMES.forEach((name, index) => {
            const node = root.getObjectByName(name)
            if (!node) { console.warn(`ProjectCarts: ${name} not found`); return }
            let plane = node.isMesh ? node : null
            if (!plane) node.traverse((c) => { if (!plane && c.isMesh) plane = c })
            if (!plane) return

            // Unlit screen: the page texture, day/night tinted like the world.
            //
            // `lift` is 0..1 and rides ON the day/night tint, so it never
            // touches alpha — and it stays a uniform, so lighting up costs no
            // shader rebuild and no second material, just one float a frame.
            // How FAR 1 reaches is per-page, measured from the picture.
            const lift = uniform(0)
            const page = this._pageMaterial(this.pages[0][index], this._after(0)[index], lift)
            plane.material?.dispose?.()
            plane.material = page.material
            plane.castShadow = false
            plane.receiveShadow = false

            // World transform is baked in the GLB — detach and add directly.
            const worldMatrix = plane.matrixWorld.clone()
            plane.parent?.remove(plane)
            plane.matrixAutoUpdate = false
            plane.matrix.copy(worldMatrix)
            this.scene.add(plane)

            const position = new THREE.Vector3().setFromMatrixPosition(worldMatrix)
            const cart = {
                index, plane, position, lift, page,
                isNear: false, isHovered: false, isHighlighted: false
            }
            // Mouse hover/click via the shared raycaster.
            plane.userData.interactiveObject = {
                position,
                proximityRadius: self.proximityRadius,
                onHover() {
                    if (cart.isHovered) return
                    cart.isHovered = true
                    self._refreshHighlight(cart)
                    document.body.style.cursor = 'pointer'
                },
                onUnhover() {
                    if (!cart.isHovered) return
                    cart.isHovered = false
                    self._refreshHighlight(cart)
                    document.body.style.cursor = ''
                },
                onClick() { self._open(cart.index, true) }
            }
            // Pair the plane with the stand it sits in, by proximity — the two
            // come from different sources (baked world transform vs. JSON) so
            // there is no shared index to trust.
            let best = null
            let bestDist = Infinity
            const _sp = new THREE.Vector3()
            for (const stand of this.stands) {
                _sp.setFromMatrixPosition(stand.matrix)
                const d = Math.hypot(_sp.x - position.x, _sp.z - position.z)
                if (d < bestDist) { bestDist = d; best = stand }
            }
            cart.stand = best

            // Both surfaces open the panel; only the stand takes the outline.
            this.experience.world?.raycaster?.addInteractiveObject({ mesh: plane })
            if (best && !best.userData.interactiveObject) {
                best.userData.interactiveObject = plane.userData.interactiveObject
                this.experience.world?.raycaster?.addInteractiveObject({ mesh: best })
            }
            this.carts.push(cart)
        })

        if (this.carts.length) {
            this._buildSwitch()
            this.ready = true
            if (this._onSourceLoaded) {
                this.resources.off('sourceLoaded', this._onSourceLoaded)
                this._onSourceLoaded = null
            }
        }
    }

    /**
     * A page that can turn into another: SLATS vertical slats, each going from
     * one picture to the next like a prism seen from the front -- the old face
     * narrows as the new one opens beside it, both darker the more they are
     * turned away.
     *
     * `from` and `to` must never hold the same picture when the shader is
     * built: three knows a texture node by its texture, takes the two for one,
     * and from then on `to` cannot be changed -- the slats turned showing the
     * old picture and the new one popped in at the end. So at rest `to` already
     * waits with the next collection.
     */
    _pageMaterial(now, next, lift) {
        const from = texture(now.map), to = texture(next.map)
        const uFrom = uniform(now.gain), uTo = uniform(next.gain), turn = uniform(0)

        const at = uv()
        const dx = dFdx(at), dy = dFdy(at)      // of the whole picture: a slat's own jump at its edges
        const slat = at.x.mul(SLATS)
        const cell = floor(slat), x = fract(slat)
        const own = turn.mul(1 + SLAT_SPREAD).sub(cell.div(SLATS - 1).mul(SLAT_SPREAD)).clamp(0, 1)
        const angle = own.mul(own).mul(float(3).sub(own.mul(2))).mul(Math.PI / 2)
        const wide = angle.cos().max(0), opening = angle.sin()
        const edge = wide.div(wide.add(opening))

        const face = (node, across, facing, uGain) => node
            .sample(vec2(cell.add(across.clamp(0, 1)).div(SLATS), at.y)).grad(dx, dy).rgb
            .mul(mix(dayNightTint, vec3(uGain), lift))
            .mul(facing.mul(0.6).add(0.4))
        const material = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide })
        material.name = 'ProjectPage'
        // How much of the pixel the new face covers, and not a hard cut: a slat
        // that has barely started is thinner than a pixel and broke into dashes.
        const pixel = dx.x.abs().add(dy.x.abs()).mul(SLATS).clamp(1e-4, 1)
        const covered = (at) => floor(at).mul(edge.oneMinus()).add(fract(at).sub(edge).max(0))
        const blend = covered(x.add(pixel.mul(0.5))).sub(covered(x.sub(pixel.mul(0.5)))).div(pixel).clamp(0, 1)
        material.colorNode = vec4(mix(
            face(from, x.div(edge.max(1e-3)), wide, uFrom),
            face(to, x.sub(edge).div(edge.oneMinus().max(1e-3)), opening, uTo), blend), 1)
        return { material, from, to, uFrom, uTo, turn }
    }

    /** The page of a slot with no project: where the rest of them are. */
    _morePage() {
        const canvas = this._moreCanvas = document.createElement('canvas')
        canvas.width = 960
        canvas.height = 640
        const map = new THREE.CanvasTexture(canvas)
        map.colorSpace = THREE.SRGBColorSpace
        map.flipY = false                       // as the other pages, see sources.js
        const mark = new Path2D(GITHUB.icon.match(/ d="([^"]+)"/)[1])
        const draw = () => {
            const g = canvas.getContext('2d')
            const back = g.createLinearGradient(0, 0, 0, 640)
            back.addColorStop(0, '#fbf5e6')
            back.addColorStop(1, '#efe3ca')
            g.fillStyle = back
            g.fillRect(0, 0, 960, 640)
            g.fillStyle = '#2f2a3a'
            g.save()
            g.translate(480 - 112, 92)
            g.scale(14, 14)
            g.fill(mark)
            g.restore()
            g.textAlign = 'center'
            g.font = '600 88px Fredoka, "Nunito", sans-serif'
            g.fillText(t('project.moreTitle'), 480, 440)
            g.fillStyle = '#7355b8'
            g.font = '500 44px Fredoka, "Nunito", sans-serif'
            g.fillText(GITHUB.url.replace('https://', ''), 480, 520)
            map.needsUpdate = true
        }
        draw()
        i18n.on('change', draw)
        document.fonts?.load('600 100px Fredoka').then(draw).catch(() => {})
        return map
    }

    _moreProject() {
        return {
            id: 'more',
            title: t('project.moreTitle'),
            tagline: t('project.moreText'),
            image: this._moreCanvas.toDataURL('image/webp', 0.9),
            links: [{ label: t('project.moreLink'), url: GITHUB.url }]
        }
    }

    // ── The switch ──────────────────────────────────────────────────────

    _buildSwitch() {
        const bounds = this.carts.map(({ stand, plane }) => {
            const mesh = stand || plane
            mesh.geometry.computeBoundingBox()
            return mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrix)
        })
        this.labels = new ProjectLabels(bounds)
        const planks = this.labels.planks
        const lever = this.lever = {
            stand: planks, position: this.labels.position, badgeAnchor: this.labels.badgeAnchor,
            isNear: false, isHovered: false, isHighlighted: false
        }
        const hover = (on) => () => {
            if (lever.isHovered === on) return
            lever.isHovered = on
            this._refreshHighlight(lever)
            document.body.style.cursor = on ? 'pointer' : ''
        }
        planks.userData.interactiveObject = {
            position: lever.position,
            proximityRadius: this.proximityRadius,
            onHover: hover(true),
            onUnhover: hover(false),
            onClick: () => this._useSwitch()
        }
        this.experience.world?.raycaster?.addInteractiveObject({ mesh: planks })
    }

    _useSwitch() {
        if (this._turning !== null || !this._canInteract(this.lever)) return
        this._chosen = true
        this.experience.audio?.playSfx?.('ui')
        this._turnTo((this.collection + 1) % this.pages.length)
    }

    /** The pages that come after a collection. */
    _after(collection) {
        return this.pages[(collection + 1) % this.pages.length]
    }

    _turnTo(collection) {
        this.collection = collection
        this._turning = 0
        this.labels.show(collection)
        for (const { index, page } of this.carts) {
            const next = this.pages[collection][index]
            page.to.value = next.map
            page.uTo.value = next.gain
        }
    }

    _updateTurn(dt) {
        if (this._turning === null) return
        this._turning += dt
        const before = this._turns || 0
        let done = true
        for (const cart of this.carts) {
            const { page, index } = cart
            const k = Math.min(1, Math.max(0, (this._turning - TURN_ORDER.indexOf(index) * TURN_DELAY) / TURN_TIME))
            if (k < 1) done = false
            page.turn.value = k
            this.labels.turn(index, before + (k < 1 ? k * k * (3 - 2 * k) : 1))
        }
        if (!done) return
        const next = this._after(this.collection)
        for (const { page, index } of this.carts) {
            page.from.value = page.to.value
            page.uFrom.value = page.uTo.value
            page.to.value = next[index].map
            page.uTo.value = next[index].gain
            page.turn.value = 0
        }
        this._turns = before + 1
        this._turning = null
        this._idle = 0
    }

    /** Every so often, while he is around but not looking at one. */
    _updateAuto(dt, character) {
        if (this._chosen || this._turning !== null || this.modal?.isOpen()) return
        let nearest = Infinity
        for (const { position } of this.carts) nearest = Math.min(nearest, position.distanceTo(character.position))
        if (nearest < AUTO_NEAR || nearest > AUTO_FAR) return
        this._idle += dt
        if (this._idle > AUTO_EVERY) this._turnTo((this.collection + 1) % this.pages.length)
    }

    _refreshHighlight(cart) {
        const should = cart.isHovered || cart.isNear
        if (should === cart.isHighlighted) return
        cart.isHighlighted = should
        // The frame around the artwork, not the artwork itself: outlining the
        // image plane traced the picture instead of the object you walk up to.
        const target = cart.stand || cart.plane
        if (should) this.renderer.addOutlinedObject(target)
        else this.renderer.removeOutlinedObject(target)
    }

    _tryInteract() {
        if (this.nearestIndex === -1 && !this.lever?.isNear) return
        // The ball rolls through this area — kicking has priority over opening
        // a project panel when both are in range on the same press.
        if (this.experience.world?.ball?.isNear) return
        if (this.lever.isNear) this._useSwitch()
        else this._open(this.nearestIndex, false)
    }

    /** Nothing else has the character or the key, and it is within reach. */
    _canInteract(target) {
        if (document.querySelector('.fz-modal-overlay.is-open')) return false
        if (seatOwnsInteract(target?.position)) return false  // the seat you are at wins the key
        const mg = this.experience.world?.frisbeeMinigame
        if (mg && mg.state !== 'idle') return false
        if (this.modal?.isOpen()) return false
        const character = this.experience.world?.character
        if (!target || !character) return false
        return target.position.distanceTo(character.position) <= this.proximityRadius * 1.15
    }

    _open(index, fromPointer) {
        // Mid-turn there is no saying which project it is.
        if (this._turning !== null) return
        if (!this._canInteract(this.carts.find((c) => c.index === index))) return
        if (!fromPointer && this.nearestIndex !== index) return

        const { id, slots } = STAND_COLLECTIONS[this.collection]
        const { project } = slots[index]
        if (!this.modal) this.modal = new ProjectModal()
        this.modal.open(project ? () => project : () => this._moreProject(), id)
    }

    update() {
        if (!this.ready) return
        const character = this.experience.world?.character
        if (!character) return

        // ONE badge for all three boards, not one each: only ever a single
        // board is highlighted, so a second badge could never be on screen.
        if (!this._badge) this._badge = new InteractBadge()

        // Nearest cart within radius — ONLY that one highlights by proximity.
        // The switch is one more candidate.
        let best = -1
        let bestD = this.proximityRadius
        for (const cart of this.carts) {
            const d = cart.position.distanceTo(character.position)
            if (d < bestD) { bestD = d; best = cart.index }
        }
        const atSwitch = this.lever.position.distanceTo(character.position) < bestD
        if (atSwitch) best = -1
        if (atSwitch !== this.lever.isNear) { this.lever.isNear = atSwitch; this._refreshHighlight(this.lever) }
        this.nearestIndex = best
        for (const cart of this.carts) {
            const near = cart.index === best
            if (near !== cart.isNear) { cart.isNear = near; this._refreshHighlight(cart) }
        }

        // Ease the page brightness toward the highlight state. Eased, not
        // switched: the outline can snap because it is a hard edge, but a
        // picture that jumps in brightness reads as a flicker rather than as
        // something waking up.
        const dt = Math.min(0.05, (this.experience.time?.delta || 16) * 0.001)
        const k = Math.min(1, dt * LIFT_LERP)
        this._updateTurn(dt)
        this._updateAuto(dt, character)
        for (const cart of this.carts) {
            if (!cart.lift) continue
            const target = cart.isHighlighted ? 1 : 0
            cart.lift.value += (target - cart.lift.value) * k
        }

        // Follow whichever board is lit, and go out with it. The anchor is
        // measured off the sign itself the first time it is needed — the
        // boards never move, so once is enough.
        const lit = this.lever.isHighlighted ? this.lever : this.carts.find((c) => c.isHighlighted)
        if (lit && !lit.badgeAnchor) lit.badgeAnchor = anchorAbove([lit.plane, this.labels.plaques[lit.index]])
        this._badge.update(lit?.badgeAnchor, !!lit)

        // Mobile action button + gamepad A (rising edge).
        const mb = this.experience.mobileControls?.getActions?.().button2 === true
        if (mb && !this._prevMobileB) this._tryInteract()
        this._prevMobileB = mb

        const pa = this.experience.gamepad?.getActions?.().button2 === true
        if (pa && !this._prevPadA) this._tryInteract()
        this._prevPadA = pa
    }

    destroy() {
        window.removeEventListener('keydown', this._onKeyDown)
        this._badge?.destroy()
        for (const cart of this.carts) {
            this.renderer?.removeOutlinedObject?.(cart.stand || cart.plane)
        }
        if (this.lever) this.renderer?.removeOutlinedObject?.(this.lever.stand)
        if (this._onSourceLoaded) this.resources.off('sourceLoaded', this._onSourceLoaded)
        this.modal?.destroy?.()
        this.stands?.dispose?.()
    }
}
