/**
 * WorldMap — the map, and fast travel to six places on it.
 *
 * The picture is the island itself, seen from straight above and rendered by
 * tools/render-world-map.mjs. What it frames is written once, in mapFrame.js:
 * a destination is authored as a WORLD coordinate and where its pin sits on
 * the picture is calculated, exactly.
 *
 * Travel itself reuses what the world already does for the house doors and the
 * frisbee round start: close the iris, teleport behind it, open. Same wipe, so
 * arriving somewhere from the map feels like the rest of the game.
 */
import './map.css'
import Modal from './Modal.js'
import { t } from '../../Utils/gameText.js'
import { worldToMap } from './mapFrame.js'

const MAP_IMAGE = '/images/map/world-map.webp'
const YOU_IMAGE = '/images/map/character-face.webp'

/**
 * Where each pin sends you.
 *
 * `y` is the FLOOR height, which teleportTo offsets the capsule from. The
 * playable ground sits at ~0.20 almost everywhere (measured off the scene
 * GLBs: pitch 0.22, beach 0.19, social area 0.20, park things 0.17), and the
 * default settle margin lets physics drop the last few centimetres — so a
 * slightly generous value is safe and a slightly low one is not.
 *
 * Landing spots are placed just OUTSIDE whatever the pin names, looking at it,
 * rather than on top of it — nobody wants to arrive inside a building.
 */
const DESTINATIONS = [
    {
        id: 'casa',
        labelKey: 'map.house',
        // The world's own spawn point, looking at the house. Picked over a
        // hand-placed spot in front of the door because the game already drops
        // you here on load, so it is known-clear ground — the first attempt
        // put you in a corner, clipped through a fence.
        x: 0, y: 0.21, z: 0, yaw: 2.90,
        // The pin marks the house itself, not where you land.
        pin: { x: 1.55, z: -6.31, label: 'up' }
    },
    {
        id: 'frisbee',
        labelKey: 'map.frisbee',
        // Short of the activity anchor, not on it: the anchor is where the DOG
        // waits, so landing exactly there put you inside the dog. 1.8 units
        // back still sits inside the 2.25 activation radius, so the prompt
        // comes up on arrival either way.
        x: 4.9, y: 0.237, z: 5.72696, yaw: Math.PI / 2,
        pin: { x: 6.6989, z: 5.72696, label: 'right' }
    },
    {
        id: 'fuego',
        labelKey: 'map.fire',
        // Beside the fire, facing it. FIRE_POINT_THREE in World.js.
        x: -12.45, y: 0.21, z: 3.11, yaw: -Math.PI / 2,
        pin: { x: -14.158, z: 3.11 }
    },
    {
        id: 'proyectos',
        labelKey: 'map.projects',
        // On the path, looking at the three boards. Two metres and a half
        // back: far enough that none of them lights up on arrival.
        x: -45.85, y: 0.21, z: 4.7, yaw: Math.PI,
        pin: { x: -45.85, z: 2.17 }
    },
    {
        id: 'social',
        labelKey: 'map.social',
        x: -7.5, y: 0.21, z: 21.0, yaw: 2.66,
        // The table everybody sits around.
        pin: { x: -5.49, z: 17.97 }
    },
    {
        id: 'playa',
        labelKey: 'map.beach',
        // On the sand, facing the sea (+Z).
        x: 1.65, y: 0.21, z: 40.0, yaw: 0,
        pin: { x: -0.36, z: 40.00 }
    }
]

export default class WorldMap {
    /** @param {import('../../Experience.js').default} experience */
    constructor(experience) {
        this.experience = experience
        this.modal = null
        this._travelling = false

        this._onKeyDown = (e) => {
            if (e.key !== 'm' && e.key !== 'M') return
            if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return
            const t = e.target
            if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return
            e.preventDefault()
            this.toggle()
        }
        window.addEventListener('keydown', this._onKeyDown)

        // The on-screen button: the key is for people who know it is there,
        // this is for everyone else — and it is the only way in on touch.
        this.fab = document.getElementById('map-fab-btn')
        this._onFabClick = () => this.toggle()
        this.fab?.addEventListener('click', this._onFabClick)
    }

    /**
     * The map is for roaming. Anything that has taken over the character — a
     * minigame, a cutscene, sitting on a bench, another dialog — owns the
     * screen until it gives it back.
     */
    canOpen() {
        const world = this.experience.world
        const character = world?.character
        if (!this.experience.ready || !character) return false
        if (character.movementLocked) return false
        if (world.frisbeeSession?.active || world.beachSession?.active) return false
        if (world.frisbeeSession?.isModalOpen?.()) return false
        if (document.querySelector('.fz-modal-overlay.is-open')) return false
        return true
    }

    toggle() {
        if (this.modal?.isOpen()) this.modal.close()
        else this.open()
    }

    open() {
        if (this._travelling || !this.canOpen()) return
        this._build()
        this._placeYou()
        this.modal.open()
    }

    close() { this.modal?.close() }

    // ─── Build ──────────────────────────────────────────────────────────

    _build() {
        if (this.modal) return

        this.modal = new Modal({
            variant: 'paper',
            size: 'lg',
            align: 'center',
            title: t('map.title'),
            subtitle: t('map.subtitle')
        })

        const stage = document.createElement('div')
        stage.className = 'fz-map'

        const img = document.createElement('img')
        img.className = 'fz-map-img'
        img.src = MAP_IMAGE
        img.alt = ''
        img.draggable = false
        stage.appendChild(img)

        for (const dest of DESTINATIONS) {
            const { u, v } = worldToMap(dest.pin.x, dest.pin.z)
            const pin = document.createElement('button')
            pin.type = 'button'
            pin.className = `fz-map-pin${dest.pin.label ? ` fz-map-pin--${dest.pin.label}` : ''}`
            pin.style.left = `${(u * 100).toFixed(2)}%`
            pin.style.top = `${(v * 100).toFixed(2)}%`
            pin.setAttribute('aria-label', t('map.goTo', { place: t(dest.labelKey) }))
            pin.innerHTML = `<span class="fz-map-dot"></span><span class="fz-map-label">${t(dest.labelKey)}</span>`
            pin.addEventListener('click', () => this._travelTo(dest))
            stage.appendChild(pin)
        }

        // "You are here".
        //
        // Built once and moved on every open, rather than created per open,
        // because _build() only ever runs the first time -- and because a
        // marker that is always in the DOM can be animated by CSS without
        // anything having to restart it.
        //
        // It costs almost nothing: worldToMap() already drives the six pins,
        // so the only new idea here is reading the character's XZ instead of
        // a hardcoded pair.
        this.you = document.createElement('div')
        this.you.className = 'fz-map-you'
        this.you.setAttribute('role', 'img')
        this.you.innerHTML =
            `<img class="fz-map-you-face" src="${YOU_IMAGE}" alt="" draggable="false">`
        stage.appendChild(this.you)

        this.modal.append(stage)
    }

    /**
     * Put the marker where the character is standing.
     *
     * Called on open and not per frame on purpose: the map cannot be opened
     * while anything owns the character (see canOpen), so while it is up the
     * position it was opened with is still the position he is in.
     *
     * Off-map is a real case, not a defensive one -- the world runs past the
     * edges of the picture. Rather than clamp the marker to the border, where
     * it would confidently claim a spot that is not where you are, it hides.
     */
    _placeYou() {
        if (!this.you) return

        const character = this.experience.world?.character
        const position = character?.container?.position
        if (!position) { this.you.hidden = true; return }

        const { u, v } = worldToMap(position.x, position.z)
        const onMap = u >= 0 && u <= 1 && v >= 0 && v <= 1
        this.you.hidden = !onMap
        if (!onMap) return

        this.you.style.left = `${(u * 100).toFixed(2)}%`
        this.you.style.top = `${(v * 100).toFixed(2)}%`
        this.you.setAttribute('aria-label', t('map.you'))
    }

    // ─── Travel ─────────────────────────────────────────────────────────

    async _travelTo(dest) {
        if (this._travelling) return
        const character = this.experience.world?.character
        if (!character) return

        this._travelling = true
        this.modal.close()
        character.movementLocked = true

        const renderer = this.experience.renderer
        try {
            renderer.setIrisTransitionEnabled(true)
            await this.experience.animateValue(1.35, 0.0, 600,
                (value) => renderer.setIrisTransitionSize(value))

            // Get out of whatever you are in FIRST. Fast travel is a second
            // way out of the house and off a seat, and both of those are
            // states with their own teardown — skipping it left the world
            // wearing the interior's sky and light, or left you sitting on
            // nothing. Both no-op when they do not apply.
            const world = this.experience.world
            world?.sitPoints?.forceStand?.()

            // leaveInteriorAround runs the move itself either way, so this is
            // NOT `if (!leave(move)) move()` — that teleports twice outdoors.
            const move = () => character.teleportTo(dest.x, dest.y, dest.z, dest.yaw)
            const house = world?.houseInterior
            if (house) house.leaveInteriorAround(move)
            else move()

            // Snap rather than let the follow camera lerp: without this it
            // sails across the whole world to catch up once the iris opens.
            this.experience.camera.setMode('follow')

            await this.experience.waitMs(200)
            await this.experience.animateValue(0.0, 1.35, 800,
                (value) => renderer.setIrisTransitionSize(value))
        } finally {
            renderer.setIrisTransitionEnabled(false)
            character.movementLocked = false
            this._travelling = false
        }
    }

    destroy() {
        window.removeEventListener('keydown', this._onKeyDown)
        this.fab?.removeEventListener('click', this._onFabClick)
        this.modal?.destroy?.()
        this.modal = null
    }
}
