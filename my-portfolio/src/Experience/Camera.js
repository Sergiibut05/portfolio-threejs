import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import Experience from './Experience.js'
import { t as tr, onLocaleChange } from './Utils/gameText.js'
import { bendPoint } from './World/scene/CurvedWorld.js'

// Camera far plane, in world units. There is no scene fog and nothing else
// clips by distance, so this alone decides how far you can see.
const DEFAULT_RENDER_DISTANCE = 100

// One 60 fps frame, in seconds. Follow factors below are written as
// "fraction of the gap closed in one 60 fps frame", and this converts them
// into the time constant that actually governs the filter.
const FRAME60 = 1 / 60

// Module scratch for the follow lead -- read and discarded within one frame.
const _v = new THREE.Vector3()
const _lead = new THREE.Vector3()

// Orbit spring arm: a fixed collider whose footprint is narrower than this
// (metres, at its narrowest) is a fence or a post, not a wall. See
// Camera._orbitFilter().
const THIN_COLLIDER_WIDTH = 0.6

/**
 * Handles of the colliders whose horizontal footprint is thin.
 *
 * Narrowest width of the convex hull of the collider mesh's vertices,
 * projected on XZ (rotating calipers over the hull edges), so a fence
 * segment laid diagonally is as thin as one laid along an axis. Runs once,
 * over a few hundred vertices.
 *
 * @param {{collider: object, mesh: THREE.Mesh}[]} bodies PatioScene.colliderBodies
 * @returns {Set<number>}
 */
function thinColliderHandles(bodies) {
    const out = new Set()
    const p = new THREE.Vector3()
    for (const { collider, mesh } of bodies) {
        const pos = mesh?.geometry?.attributes?.position
        if (!pos || !collider) continue
        mesh.updateWorldMatrix(true, false)
        const pts = []
        for (let i = 0; i < pos.count; i++) {
            p.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld)
            pts.push([p.x, p.z])
        }
        if (minHullWidth(pts) < THIN_COLLIDER_WIDTH) out.add(collider.handle)
    }
    return out
}

/** Narrowest width of the 2D convex hull of `pts` ([x, y] pairs). */
function minHullWidth(pts) {
    if (pts.length < 3) return 0
    // Monotone chain hull.
    pts.sort((a, b) => a[0] - b[0] || a[1] - b[1])
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
    const lower = []
    for (const q of pts) {
        while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop()
        lower.push(q)
    }
    const upper = []
    for (let i = pts.length - 1; i >= 0; i--) {
        const q = pts[i]
        while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop()
        upper.push(q)
    }
    const hull = lower.slice(0, -1).concat(upper.slice(0, -1))
    if (hull.length < 3) return 0
    let best = Infinity
    for (let i = 0; i < hull.length; i++) {
        const a = hull[i]
        const b = hull[(i + 1) % hull.length]
        const len = Math.hypot(b[0] - a[0], b[1] - a[1])
        if (len < 1e-6) continue
        let far = 0
        for (const q of hull) far = Math.max(far, Math.abs(cross(a, b, q)) / len)
        best = Math.min(best, far)
    }
    return best
}

export default class Camera {
    constructor() {
        this.experience = new Experience()
        this.sizes = this.experience.sizes
        this.scene = this.experience.scene
        this.canvas = this.experience.canvas
        this.debug = this.experience.debug

        // Two FOVs (hand-tuned on device): the world keeps a tight lens; the
        // minigames have their own, by screen shape (_frameMinigames).
        this.isMobile = this.checkIfMobile()
        this.baseFov = this.isMobile ? 30 : 35        // world / follow
        // Follow-mode FOV offset (e.g. SocialArea's subtle zoom-in sets −4);
        // lerped toward baseFov + offset every follow frame.
        this.zoomFovOffset = 0

        this.setInstance()
        this.setOrbitControls()

        this.mode = 'follow'
        this.frisbeeTarget = null
        this._throwYaw = 0
        // Bumped whenever a cinematic starts; running cinematics bail if their
        // captured token is stale (lets one shot cancel a previous one cleanly).
        this._cineToken = 0

        // Frisbee and beach framing: minigameFov, aim*, flight*, focusFov.
        this._frameMinigames()
        this.aimLerp = 0.15

        // frisbeeFlight camera tuning — camera stays near character
        // The forward nudge eases in after a short delay: on a fast release the
        // camera must NOT overtake the disc (it forced an ugly look-back flip).
        this.flightNudgeDelay = 0.25
        this.flightNudgeRamp = 0.6
        this.flightPosLerp = 0.06
        this.flightLookLerp = 0.1
        this.flightFovMin = 22
        this.flightZoomDist = 30
        this.flightExtraZoomTime = 2.0
        this.flightExtraZoomFov = 14
        this._flightTimer = 0
        this._catchSmoothLook = false

        // focus — fixed side-on framing for the beach minigame. Targets are
        // pushed in by BeachMinigame each frame; the lerp does the rest, so the
        // entry/exit transition is free.
        this.focusLerp = 0.09
        this._focusPos = new THREE.Vector3()
        this._focusLook = new THREE.Vector3()
        this._hasFocusTarget = false

        // Smooth hand-back from a focused view (see beginSmoothReturn).
        this.returnLerp = 0.05
        this._returnT = 0
        this._returnDur = 1

        // ── Free-roam zoom (wheel / pinch) ──
        //
        // A SCALE on cameraOffset, not a separate distance: the camera dollies
        // along the line it already sits on, so the framing angle never
        // changes and there is no second pose to keep in sync with the first.
        //
        // 1 is the shipped framing and also the CEILING — the world is
        // composed at that distance, and letting players pull further out
        // shows the edges of it. So the wheel only ever brings you closer, and
        // not by much: minZoom 0.72 is about a quarter of the way in, enough to
        // get a proper look at the character without leaving the shot the game
        // was built around.
        this.zoom = 1
        this.zoomTarget = 1
        this.minZoom = 0.72
        this.zoomLerp = 0.14
        this.wheelZoomStep = 0.0012   // per unit of wheel deltaY (~0.12 a notch)
        this.pinchZoomGain = 0.9
        this._pinchStart = 0
        this._pinchZoom = 1
        this._setupZoomInput()

        // ── Orbit camera (debug toggle, OFF by default) ──
        //
        // A third-person camera the player turns, in the manner of Petit
        // Planet and most mobile third-person games: closer than the shipped
        // framing, orbited by a mouse drag, a one-finger drag or the right
        // stick, with movement input turning to follow it. Off, the follow
        // camera above is exactly what it was; nothing below runs.
        //
        // Distance, FOV and the height of the look target are CURVES of the
        // pitch rather than independent settings: down near the ground the
        // camera comes in close, the lens narrows and the target rises so the
        // horizon sits well in the frame; up high it backs off and widens to
        // show the ground around him. The wheel/pinch zoom scales the distance
        // on top, as it does the fixed offset.
        this.orbitEnabled = false
        this.orbitAutoFollow = false
        // Below zero the view tilts UP past the character at the sky, as in
        // Petit Planet -- the only way to see the stars and the moon.
        //
        // Three framings, blended by pitch (see _orbitCurves): LOW at
        // orbitPitchMin, MID at orbitPitchMid, HIGH at orbitPitchMax. From
        // MID down the lens comes in close and drops to the grass, so at the
        // bottom he fills about three quarters of the screen height, feet to
        // hair, with the sky over his head. It used to stay the full distance
        // back with the lens pinned at hip height: he never got past 42 % of
        // the frame, and the arm's cast against a rise in the ground behind
        // him pulled the lens into his legs in one frame (the "jump").
        this.orbitPitchMin = -15          // degrees above the horizontal
        this.orbitPitchMid = 8            // below this the low framing takes over
        // Never straight down on him: 50 degrees still shows the ground around
        // him and the horizon, like Petit Planet's highest framing.
        this.orbitPitchMax = 50
        this.orbitPitchDefault = 17
        // Lowest the lens goes over the ground UNDER IT (a ray down at the
        // lens, not the character's feet, so a slope behind him lifts it).
        // Approached softly: orbitFloorSoftness rounds the corner where the
        // floor takes over, so the descent eases into it instead of stopping.
        this.orbitMinHeight = this.isMobile ? 0.28 : 0.3
        this.orbitFloorSoftness = 0.12
        // Share of the pitch the floor eats that turns into looking up. Low,
        // because the lens is already right by him: any more and his feet
        // leave the bottom of the frame.
        this.orbitLookUpGain = this.isMobile ? 0.5 : 0.15
        // Phones are played in LANDSCAPE (portrait gets a "turn your phone"
        // card, see ui/RotateHint.js), so their numbers are measured off
        // Petit Planet's own landscape phone shots: from the grass he fills
        // ~62 % of the height with the sky over him and his feet near the
        // bottom edge; from the top ~20 %. The desktop low shot is closer
        // (~75 %), as asked on PC.
        this.orbitDistLow = this.isMobile ? 2.0 : 1.68    // at orbitPitchMin
        this.orbitDistMid = this.isMobile ? 3.6 : 3.4     // at orbitPitchMid
        this.orbitDistHigh = this.isMobile ? 4.4 : 5.3    // at orbitPitchMax
        // Held upright anyway, a phone is barely half as wide as it is tall:
        // back off so he is not cropped at the sides.
        this.orbitPortraitScale = 1.3
        this.orbitDistCurve = 1.0         // exponent on the pitch fraction (mid -> high)
        // Low down the lens widens: from the grass, close up, a long lens
        // cannot hold him whole and the sky too.
        this.orbitFovLow = this.isMobile ? 43 : 42
        this.orbitFovMid = this.baseFov + 4
        this.orbitFovHigh = this.baseFov + 8
        // Look target above the capsule centre (which is 0.82 m up).
        this.orbitLookLow = this.isMobile ? -0.27 : -0.36
        this.orbitLookMid = -0.25
        this.orbitLookHigh = -0.2
        this.orbitDamping = 0.07          // s, yaw/pitch smoothing time constant
        this.orbitMouseSens = 0.0045      // rad per CSS px
        // Desktop: the mouse turns the camera without a button held. A click
        // on the game captures the pointer (Pointer Lock); Alt shows the
        // cursor while held, Esc releases it.
        this.orbitMouseLook = true
        this.orbitLockSens = 0.0028       // rad per raw mouse count while captured
        this.orbitTouchSens = 0.0075
        this.orbitPadYawRate = 2.8        // rad/s at full right-stick deflection
        this.orbitPadPitchRate = 1.6
        this.orbitInvertX = false
        this.orbitInvertY = false
        this.orbitDragThreshold = 6       // px before a press becomes a drag
        this.orbitAutoDelay = 1.6         // s without camera input before auto-follow
        this.orbitAutoRate = 1.1          // 1/s, how fast auto-follow swings behind
        this.orbitCollision = true
        this.orbitCollideTrees = false    // thin trunks: a pop in and out, not worth it
        this.orbitCollideThin = false     // fences/posts: see _orbitFilter()
        this.orbitProbeRadius = 0.2
        this.orbitMinArm = 0.7
        this.orbitArmRecover = 0.2        // s, easing back out once a wall clears

        const p0 = THREE.MathUtils.degToRad(this.orbitPitchDefault)
        this._orbit = {
            yaw: 0, pitch: p0, tYaw: 0, tPitch: p0,
            arm: null,          // collision-limited distance (null = unobstructed)
            lastInput: -Infinity,
            blend: 1,           // 0..1, eases position in after a switch
            wasActive: false,
            dragging: false,
            hit: false,
        }
        this._orbitDir = new THREE.Vector3()
        this._setupOrbitInput()

        if (this.debug.active) {
            this.setDebug()
        }
    }

    setInstance() {
        this.instance = new THREE.PerspectiveCamera(
            this.baseFov, this.sizes.width / this.sizes.height, 0.1, DEFAULT_RENDER_DISTANCE
        )
        this.instance.position.set(0, 8, 8)
        this.instance.lookAt(0, 0, 0)
        this.scene.add(this.instance)

        this.cameraOffset = this.isMobile
            ? new THREE.Vector3(0, 2.5, 9)
            : new THREE.Vector3(0, 2.5, 7)
        this.smoothPosition = this.instance.position.clone()
        this.smoothLookAt = new THREE.Vector3(0, 0, 0)

        // WHY THIS IS NO LONGER 0.78 ON MOBILE.
        //
        // Exponential smoothing only behaves like a filter while its time
        // constant is comfortably LONGER than a frame. 0.78 per 60 fps frame is
        // a time constant of 11 ms -- shorter than the frame that samples it --
        // and in that regime the maths stops filtering anything.
        //
        // The camera settles a fixed distance behind the character, and that
        // distance works out as speed x frametime / alpha. Keep the time
        // constant long and it reduces to speed x tau: the same lag every frame,
        // whatever the frame rate. Let it go short and the two stop cancelling,
        // so the lag itself starts tracking the frame time -- at 0.78 it swings
        // by about 60% between a 16 ms frame and a 33 ms one, and the camera
        // reaches each new value within a single frame because that is what a
        // factor of 0.78 does.
        //
        // So on a phone whose frame times wander, the character slides back and
        // forth on screen at frame rate. That is the trembling: not noise in
        // anything being measured, but a smoother running faster than the clock
        // driving it. A steady 60 fps desktop hides it, which is why it read as
        // a mobile problem.
        //
        // 0.30 puts the time constant at 46 ms -- longer than a frame at 30 fps,
        // let alone 60 -- and the velocity lead below pays back the lag that
        // buys, so it still sits glued behind a running character.
        this.lerpFactor = this.isMobile ? 0.30 : 0.12

        // Velocity lead. A gentle follow lags behind by speed x tau, which is
        // what made a snappy factor tempting in the first place. Aiming the
        // camera where the character is ABOUT to be cancels that lag directly,
        // so the framing no longer has to be bought with a filter too fast to
        // filter. Heavily smoothed and clamped: it is a framing hint, and a
        // teleport (respawn, leaving a minigame) must not fling the camera.
        // Mobile only. It is here to pay back the lag that dropping 0.78 to
        // 0.30 introduced, and desktop's 0.12 was never changed, so applying it
        // there would tighten a framing nobody asked to have tightened.
        this._followVel = new THREE.Vector3()
        this._prevCharPos = null
        this._leadScale = this.isMobile ? 0.85 : 0
        this._maxLeadSpeed = 8

        // Per-frame scratch vectors — no allocations inside update() (per-frame
        // `new Vector3()` churn caused recurring GC hitches).
        this._scratchPos = new THREE.Vector3()
        this._scratchLook = new THREE.Vector3()
        this._flightLook = new THREE.Vector3()
    }

    /**
     * Frame-rate-corrected lerp factor: `f` is the per-frame factor tuned at
     * 60 fps; this returns the equivalent for the CURRENT frame time, so the
     * smoothing speed is identical at 30, 60 or 120 fps (fixed per-frame
     * factors smooth twice as hard at 120 Hz and half at 30 → jitter).
     */
    /**
     * Wheel on desktop, two fingers on a phone. Bound to the CANVAS rather than
     * the window on purpose: a wheel over an open modal has to scroll that
     * modal, and a canvas listener simply never sees those events.
     */
    _setupZoomInput() {
        const canvas = this.canvas
        if (!canvas) return

        // Follow mode only. Every other mode is a composed shot — an aim view,
        // a cinematic, the beach framing — and none of them are the player's to
        // reframe.
        const canZoom = () => this.mode === 'follow'
        const clampZoom = (v) => THREE.MathUtils.clamp(v, this.minZoom, 1)
        const spread = (t) => Math.hypot(
            t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY)

        this._onWheel = (e) => {
            if (!canZoom()) return
            e.preventDefault()
            // deltaY < 0 is a scroll up, which everywhere else means "closer".
            this.zoomTarget = clampZoom(this.zoomTarget + e.deltaY * this.wheelZoomStep)
        }
        canvas.addEventListener('wheel', this._onWheel, { passive: false })

        // targetTouches, not touches: `touches` is every finger on the glass,
        // so a thumb resting on the joystick plus one finger on the world
        // counted as a pinch, and moving that finger zoomed the camera.
        // targetTouches is only the fingers that went down on the canvas.
        this._onTouchStart = (e) => {
            if (e.targetTouches.length !== 2 || !canZoom()) { this._pinchStart = 0; return }
            this._pinchStart = spread(e.targetTouches)
            this._pinchZoom = this.zoomTarget
        }
        this._onTouchMove = (e) => {
            if (!this._pinchStart || e.targetTouches.length !== 2 || !canZoom()) return
            e.preventDefault()
            // Fingers apart = ratio above 1 = the camera comes in, which is why
            // the ratio DIVIDES: zoom is a distance scale, not a magnification.
            const ratio = spread(e.targetTouches) / this._pinchStart
            this.zoomTarget = clampZoom(this._pinchZoom / Math.pow(ratio, this.pinchZoomGain))
        }
        this._onTouchEnd = (e) => { if (e.targetTouches.length < 2) this._pinchStart = 0 }

        canvas.addEventListener('touchstart', this._onTouchStart, { passive: true })
        canvas.addEventListener('touchmove', this._onTouchMove, { passive: false })
        canvas.addEventListener('touchend', this._onTouchEnd, { passive: true })
        canvas.addEventListener('touchcancel', this._onTouchEnd, { passive: true })
    }

    // ─── Orbit camera ───────────────────────────────────────────────────

    /**
     * Is the orbit camera driving the shot right now?
     *
     * Only in free-walk follow. Every other mode is a composed shot that owns
     * the camera outright, and the house interior is a set built to be seen
     * from one side: orbiting in there would put the lens behind its walls.
     * Indoors the fixed follow framing simply takes over, and the orbit picks
     * up where it left off on the way out.
     */
    orbitActive() {
        return this.orbitEnabled && this.mode === 'follow'
            && !this.experience.world?.houseInterior?.isInside
    }

    /**
     * Yaw that movement input should be turned by, so "up" is away from the
     * camera -- or null, meaning world space as always (the fixed camera sits
     * on +Z looking down −Z, which is the frame the input was written for).
     */
    getInputYaw() {
        return this.orbitActive() ? this._orbit.yaw : null
    }

    /** Add a drag / stick delta to the orbit's target angles. */
    _orbitInput(dYaw, dPitch) {
        const o = this._orbit
        o.tYaw += dYaw * (this.orbitInvertX ? -1 : 1)
        o.tPitch += dPitch * (this.orbitInvertY ? -1 : 1)
        o.lastInput = this.experience.time.elapsed
    }

    /**
     * Mouse drag on desktop, one-finger drag on touch.
     *
     * Clicks on the world are taken on PRESS (see Raycaster), so a drag
     * cannot cancel them after the fact; instead a press that lands on
     * something clickable never starts a drag. Anything else needs to travel
     * orbitDragThreshold pixels before it counts, which keeps a click a click.
     * The right and middle buttons have no other job on the canvas, so those
     * orbit straight away.
     *
     * Touch goes through touch events, like the pinch, and counts only the
     * fingers that came down on the canvas: the joystick and the buttons are
     * DOM elements over it, so a thumb on the stick is never mistaken for a
     * camera drag.
     */
    _setupOrbitInput() {
        const canvas = this.canvas
        if (!canvas) return

        const modalOpen = () =>
            !!document.querySelector('.fz-modal-overlay.is-open, .fz-proj.is-open')
        const canOrbit = () => this.orbitActive() && !modalOpen()
        const o = this._orbit
        let drag = null

        this._onOrbitContextMenu = (e) => { if (this.orbitEnabled) e.preventDefault() }
        canvas.addEventListener('contextmenu', this._onOrbitContextMenu)

        // ── Mouse look (Pointer Lock) ──
        //
        // Captured, the cursor is gone and every mouse movement turns the
        // camera, as in any third-person game on PC. The capture needs a user
        // gesture, so it starts on a click on the game (or on the debug
        // toggle that turns the orbit on); the browser releases it on Esc.
        // Alt shows the cursor while held, to reach the HUD, and captures
        // again on release where the browser allows it (otherwise: click).
        const lockSupported = typeof canvas.requestPointerLock === 'function'
        this._isLocked = () => document.pointerLockElement === canvas
        this._requestLock = () => {
            if (!lockSupported || !this.orbitMouseLook || !canOrbit() || this._isLocked()) return
            if ((this.experience.input?.device || 'keyboard') === 'touch') return
            // A phone never captures: it has no cursor to hide, and a stray
            // mouse-type pointer event (some browsers send those for taps)
            // must not lock it.
            if (this.experience.mobileControls?.isActive?.()) return
            try {
                const r = canvas.requestPointerLock({ unadjustedMovement: true })
                // Not every browser takes the option (or returns a promise).
                r?.catch?.(() => { try { canvas.requestPointerLock()?.catch?.(() => {}) } catch { /* refused */ } })
            } catch { /* refused: a click will try again */ }
        }
        this._exitLock = () => { if (this._isLocked()) document.exitPointerLock() }

        this._onLockMove = (e) => {
            if (!this._isLocked()) return
            if (!canOrbit()) { this._exitLock(); return }
            // Chrome now and then reports one huge jump on capture: drop it.
            if (Math.abs(e.movementX) > 400 || Math.abs(e.movementY) > 400) return
            const s = this.orbitLockSens
            this._orbitInput(-e.movementX * s, e.movementY * s)
        }
        this._onLockChange = () => {
            const locked = this._isLocked()
            o.dragging = false
            // Whatever had the focus keeps it under the capture -- and when
            // that is a lil-gui control (the debug toggle that turned this
            // on), lil-gui swallows every keydown and keyup on its panel, so
            // WASD never reached the character until Esc and a click moved
            // the focus. Nothing can be typed into with the cursor captured,
            // so let go of the focus outright.
            if (locked) {
                const el = document.activeElement
                if (el && el !== document.body && typeof el.blur === 'function') el.blur()
            }
            this._updateCamHint()
            // Nothing is hovered by a cursor nobody can see.
            if (locked) this.experience.world?.raycaster?.clearHover?.()
        }
        this._onAltDown = (e) => {
            if (e.key !== 'Alt') return
            if (this.orbitActive()) e.preventDefault()   // no browser menu bar
            this._altHeld = true
            this._exitLock()
        }
        this._onAltUp = (e) => {
            if (e.key !== 'Alt' || !this._altHeld) return
            this._altHeld = false
            if (this.orbitActive()) e.preventDefault()
            this._requestLock()
        }
        document.addEventListener('mousemove', this._onLockMove)
        document.addEventListener('pointerlockchange', this._onLockChange)
        window.addEventListener('keydown', this._onAltDown)
        window.addEventListener('keyup', this._onAltUp)

        this._onOrbitPointerDown = (e) => {
            if (e.pointerType !== 'mouse' || !canOrbit()) return
            if (e.button === 0 && this.experience.world?.raycaster?.hoveredObject) return
            // A plain left click on the game captures the mouse for looking.
            if (e.button === 0 && this.orbitMouseLook && lockSupported && !this._altHeld) {
                if (!this._isLocked()) this._requestLock()
                return
            }
            drag = { id: e.pointerId, x: e.clientX, y: e.clientY,
                sx: e.clientX, sy: e.clientY, active: e.button !== 0 }
        }
        this._onOrbitPointerMove = (e) => {
            if (!drag || e.pointerId !== drag.id) return
            if (!canOrbit()) { drag = null; return }
            if (!drag.active) {
                const moved = Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy)
                if (moved < this.orbitDragThreshold) return
                drag.active = true
                o.dragging = true
                canvas.style.cursor = 'grabbing'
            }
            const s = this.orbitMouseSens
            this._orbitInput(-(e.clientX - drag.x) * s, (e.clientY - drag.y) * s)
            drag.x = e.clientX
            drag.y = e.clientY
        }
        this._onOrbitPointerUp = (e) => {
            if (!drag || e.pointerId !== drag.id) return
            drag = null
            o.dragging = false
            canvas.style.cursor = ''
        }
        canvas.addEventListener('pointerdown', this._onOrbitPointerDown)
        window.addEventListener('pointermove', this._onOrbitPointerMove)
        window.addEventListener('pointerup', this._onOrbitPointerUp)
        window.addEventListener('pointercancel', this._onOrbitPointerUp)

        let touch = null
        const find = (list, id) => {
            for (let i = 0; i < list.length; i++) if (list[i].identifier === id) return list[i]
            return null
        }
        this._onOrbitTouchStart = (e) => {
            // A second finger on the canvas is the pinch's, not ours.
            if (e.targetTouches.length !== 1 || !canOrbit()) { touch = null; return }
            const t = e.targetTouches[0]
            touch = { id: t.identifier, x: t.clientX, y: t.clientY,
                sx: t.clientX, sy: t.clientY, active: false }
        }
        this._onOrbitTouchMove = (e) => {
            if (!touch) return
            if (e.targetTouches.length !== 1 || !canOrbit()) { touch = null; o.dragging = false; return }
            const t = find(e.targetTouches, touch.id)
            if (!t) return
            if (!touch.active) {
                if (Math.hypot(t.clientX - touch.sx, t.clientY - touch.sy) < this.orbitDragThreshold) return
                touch.active = true
                o.dragging = true
                touch.x = t.clientX
                touch.y = t.clientY
            }
            e.preventDefault()
            const s = this.orbitTouchSens
            this._orbitInput(-(t.clientX - touch.x) * s, (t.clientY - touch.y) * s)
            touch.x = t.clientX
            touch.y = t.clientY
        }
        this._onOrbitTouchEnd = (e) => {
            if (touch && !find(e.targetTouches, touch.id)) { touch = null; o.dragging = false }
        }
        canvas.addEventListener('touchstart', this._onOrbitTouchStart, { passive: true })
        canvas.addEventListener('touchmove', this._onOrbitTouchMove, { passive: false })
        canvas.addEventListener('touchend', this._onOrbitTouchEnd, { passive: true })
        canvas.addEventListener('touchcancel', this._onOrbitTouchEnd, { passive: true })
    }

    /**
     * One quiet line at the bottom-left, while the orbit camera is on with a
     * mouse: how to take the camera (click) or get the cursor back (Alt/Esc).
     */
    _updateCamHint() {
        const want = this.orbitActive() && this.orbitMouseLook
            && (this.experience.input?.device || 'keyboard') !== 'touch'
            && !this.experience.mobileControls?.isActive?.()
            && typeof this.canvas?.requestPointerLock === 'function'
        if (!want) {
            this._camHint?.classList.remove('is-visible')
            return
        }
        if (!this._camHint) {
            this._camHint = document.createElement('div')
            this._camHint.className = 'fz-camhint'
            this._camHint.setAttribute('aria-hidden', 'true')
            document.body.appendChild(this._camHint)
            onLocaleChange(() => this._updateCamHint())
        }
        this._camHint.textContent = tr(this._isLocked?.() ? 'hint.cameraCursor' : 'hint.cameraLook')
        this._camHint.classList.add('is-visible')
    }

    /**
     * Where the lens goes and where it aims, for the orbit's pitch.
     *
     * Above the ground this is the plain sphere: lens at `pitch`, aim at the
     * target. Near it the lens would sink into the grass, so its height is
     * held over orbitMinHeight above the ground under it, eased in, and part
     * of the pitch it loses goes into the AIM, so the view still tilts up at
     * the sky past him, as in Petit Planet.
     *
     * @returns {number} how far (m) the aim is raised above `target`
     */
    _orbitPlace(target, dist, dirOut) {
        const o = this._orbit
        let pitch = o.pitch
        const character = this.experience.world?.character
        if (character && dist > 1e-3) {
            // Ground under where the lens would go, never below his feet.
            const cp0 = Math.cos(o.pitch)
            const g = this._groundAt(
                target.x + Math.sin(o.yaw) * cp0 * dist,
                target.z + Math.cos(o.yaw) * cp0 * dist,
                target.y + 0.3)
            const floorY = Math.max(character.groundY, g ?? -Infinity) + this.orbitMinHeight
            const rawY = target.y + dist * Math.sin(o.pitch)
            // Soft max (softplus): equal to rawY well above the floor, the
            // floor well below it, and a smooth curve between -- so the lens
            // eases onto the grass rather than stopping dead on it.
            const w = this.orbitFloorSoftness
            const x = (rawY - floorY) / Math.max(w, 1e-4)
            const y = w > 1e-3 && x < 30 ? floorY + w * Math.log1p(Math.exp(x)) : Math.max(rawY, floorY)
            pitch = Math.asin(THREE.MathUtils.clamp((y - target.y) / dist, -1, 1))
        }
        const cp = Math.cos(pitch)
        dirOut.set(Math.sin(o.yaw) * cp, Math.sin(pitch), Math.cos(o.yaw) * cp)
        const lift = Math.min((pitch - o.pitch) * this.orbitLookUpGain, THREE.MathUtils.degToRad(30))
        return lift > 0 ? Math.tan(lift) * dist * cp : 0
    }

    /**
     * Height of the ground at (x, z): one ray down through the fixed
     * colliders, from `fromY`. Trees and fences are skipped as for the arm.
     * Null when nothing is under it (off the edge of the island).
     */
    _groundAt(x, z, fromY) {
        const physics = this.experience.world?.physics
        const RAPIER = physics?.RAPIER
        if (!RAPIER || !physics.world) return null
        if (!this._groundRay) this._groundRay = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 })
        const r = this._groundRay
        r.origin.x = x; r.origin.y = fromY; r.origin.z = z
        const flags = RAPIER.QueryFilterFlags.ONLY_FIXED | RAPIER.QueryFilterFlags.EXCLUDE_SENSORS
        const hit = physics.world.castRay(r, 8, true, flags, undefined, undefined, undefined, this._orbitFilter())
        return hit ? fromY - hit.timeOfImpact : null
    }

    /**
     * The pitch curves, for a pitch in radians: distance (before zoom and
     * collision), FOV and look-target height.
     */
    _orbitCurves(pitch, out) {
        const deg = THREE.MathUtils.degToRad
        const pMin = deg(this.orbitPitchMin)
        const pMid = Math.max(deg(this.orbitPitchMid), pMin + 1e-3)
        const pMax = Math.max(deg(this.orbitPitchMax), pMid + 1e-3)
        const lerp = THREE.MathUtils.lerp
        if (pitch >= pMid) {
            const t = Math.pow(THREE.MathUtils.clamp((pitch - pMid) / (pMax - pMid), 0, 1), this.orbitDistCurve)
            out.dist = lerp(this.orbitDistMid, this.orbitDistHigh, t)
            out.fov = lerp(this.orbitFovMid, this.orbitFovHigh, t)
            out.look = lerp(this.orbitLookMid, this.orbitLookHigh, t)
        } else {
            // Eased at both ends: no kink where it leaves the mid framing,
            // and it settles into the low one instead of hitting a stop.
            const u = THREE.MathUtils.smoothstep((pMid - pitch) / (pMid - pMin), 0, 1)
            out.dist = lerp(this.orbitDistMid, this.orbitDistLow, u)
            out.fov = lerp(this.orbitFovMid, this.orbitFovLow, u)
            out.look = lerp(this.orbitLookMid, this.orbitLookLow, u)
        }
        if (this.sizes.width < this.sizes.height) out.dist *= this.orbitPortraitScale
        return out
    }

    /**
     * Spring arm: how far out along `dir` from `pivot` the camera can sit
     * before something solid gets between it and the character.
     *
     * One sphere cast a frame through Rapier's BVH, fixed colliders only --
     * the character is kinematic, the balls are dynamic, so neither can pull
     * the camera in. Pulling in is immediate (a lens inside a wall for even a
     * frame shows the inside of the wall); going back out eases, so the shot
     * does not spring back the instant a corner clears.
     *
     * @returns {number} the distance to use, <= dist
     */
    _orbitArm(pivot, dir, dist, dt) {
        const o = this._orbit
        const physics = this.experience.world?.physics
        const RAPIER = physics?.RAPIER
        let allowed = dist
        o.hit = false

        if (this.orbitCollision && RAPIER && physics.world) {
            if (!this._probe || this._probeRadius !== this.orbitProbeRadius) {
                this._probe = new RAPIER.Ball(this.orbitProbeRadius)
                this._probeRadius = this.orbitProbeRadius
            }
            if (!this._orbitRot) this._orbitRot = { x: 0, y: 0, z: 0, w: 1 }
            const flags = RAPIER.QueryFilterFlags.ONLY_FIXED | RAPIER.QueryFilterFlags.EXCLUDE_SENSORS
            // The GROUND does not pull the lens in: _orbitPlace already keeps
            // it over the ground under it. A hit whose face looks up (the
            // probe touched it from above) is ground; that collider is left
            // out and the cast run again, so a wall beyond it still counts.
            // Up to three passes: the island's ground is a few big pieces.
            const base = this._orbitFilter()
            const skipped = this._armSkip || (this._armSkip = new Set())
            skipped.clear()
            const pred = (c) => !skipped.has(c.handle) && (!base || base(c))
            for (let pass = 0; pass < 3; pass++) {
                const hit = physics.world.castShape(
                    pivot, this._orbitRot, dir, this._probe, 0, dist, false,
                    flags, undefined, undefined, undefined, pred)
                if (!hit) break
                // normal2 is on the probe (a ball, so its local frame is the
                // world's), pointing at what it touched: down means a floor.
                if (hit.time_of_impact > 0.05 && hit.normal2.y < -0.7) {
                    skipped.add(hit.collider.handle)
                    continue
                }
                o.hit = true
                allowed = Math.max(this.orbitMinArm, hit.time_of_impact - 0.05)
                break
            }
        }

        // `arm` is only held while recovering from a hit; unobstructed, the
        // camera tracks the curve distance directly (so a pitch drag dollies
        // with no lag).
        if (allowed < dist || o.arm !== null) {
            if (o.arm === null || allowed <= o.arm) {
                o.arm = allowed
            } else {
                o.arm += (allowed - o.arm) * (1 - Math.exp(-dt / Math.max(1e-3, this.orbitArmRecover)))
            }
            if (o.arm >= dist - 1e-3) o.arm = null
        }
        return o.arm === null ? dist : Math.min(o.arm, dist)
    }

    /**
     * Collider predicate for the spring arm.
     *
     * Two kinds of fixed collider are left out by default, both because they
     * pull the camera in for something the player can see straight past:
     *
     * - Tree trunks: a 5 m cylinder per tree, so walking through a wood the
     *   lens popped in and out on every trunk that crossed behind him.
     * - THIN colliders: the fences and posts. Their blockers are 2.5 m tall
     *   boxes over rails about a metre high (Cube031-033 by the spawn are
     *   one fence corner), so they read as a wall to the camera even though
     *   it sits well above the real fence. "Thin" is measured, not named:
     *   the narrowest width of the collider's footprint, under
     *   THIN_COLLIDER_WIDTH. The house, the rocks and the ground are all far
     *   wider than that and still collide.
     */
    _orbitFilter() {
        const world = this.experience.world
        const trees = world?.trees
        const bodies = world?.patioScene?.colliderBodies
        const poles = [...world?.stringLights?.colliders ?? [], ...world?.signPost?.colliders ?? [], ...world?.projectCarts?.labels?.colliders ?? [], ...world?.beachTorches?.colliders ?? [], ...world?.housePlants?.colliders ?? []]
        const key = `${this.orbitCollideTrees}|${this.orbitCollideThin}|${trees?.length ?? 0}|${bodies?.length ?? 0}|${poles.length}`
        if (this._orbitFilterKey === key) return this._orbitFilterFn
        this._orbitFilterKey = key

        const skip = new Set()
        if (!this.orbitCollideTrees && trees) {
            for (const tree of trees) for (const c of tree.colliders || []) skip.add(c.collider.handle)
        }
        if (!this.orbitCollideThin && bodies) {
            if (!this._thinHandles || this._thinFor !== bodies.length) {
                this._thinHandles = thinColliderHandles(bodies)
                this._thinFor = bodies.length
            }
            for (const h of this._thinHandles) skip.add(h)
        }
        // The garlands' poles, the sign's and the torches': thin too, but not the patio's.
        if (!this.orbitCollideThin) for (const c of poles) skip.add(c.handle)
        this._orbitFilterFn = skip.size ? (c) => !skip.has(c.handle) : undefined
        return this._orbitFilterFn
    }

    /** Right stick, auto-follow, clamping and smoothing of yaw/pitch. */
    _stepOrbitAngles(dt) {
        const o = this._orbit

        const pad = this.experience.gamepad
        if (pad?.isActive?.() && pad.getLook) {
            const l = pad.getLook()
            if (l.x !== 0 || l.y !== 0) {
                // Stick right turns the view right; stick up looks up, which
                // lowers the camera.
                this._orbitInput(-l.x * this.orbitPadYawRate * dt, -l.y * this.orbitPadPitchRate * dt)
            }
        }

        // Gentle swing round behind him after a while without camera input.
        // Not when he is running AT the camera: swinging half a turn to get
        // behind him is the camera taking over, not helping.
        const character = this.experience.world?.character
        const idleFor = (this.experience.time.elapsed - o.lastInput) * 0.001
        if (this.orbitAutoFollow && character && !o.dragging && idleFor > this.orbitAutoDelay) {
            const sp = character.speed ?? 0
            if (sp > 0.3) {
                const behind = character.container.rotation.y + Math.PI
                const diff = Math.atan2(Math.sin(behind - o.tYaw), Math.cos(behind - o.tYaw))
                const w = 1 - THREE.MathUtils.smoothstep(Math.abs(diff), 2.2, 2.9)
                const rate = this.orbitAutoRate * Math.min(1, sp / (character.walkSpeed || 1.65)) * w
                o.tYaw += diff * (1 - Math.exp(-dt * rate))
            }
        }

        const min = THREE.MathUtils.degToRad(this.orbitPitchMin)
        const max = THREE.MathUtils.degToRad(this.orbitPitchMax)
        o.tPitch = THREE.MathUtils.clamp(o.tPitch, min, max)

        const k = 1 - Math.exp(-dt / Math.max(1e-3, this.orbitDamping))
        o.yaw += (o.tYaw - o.yaw) * k
        o.pitch += (o.tPitch - o.pitch) * k
        o.pitch = THREE.MathUtils.clamp(o.pitch, min, max)
    }

    /** Unit vector from the look target out to the camera. */
    _orbitDirection(out) {
        const o = this._orbit
        const cp = Math.cos(o.pitch)
        return out.set(Math.sin(o.yaw) * cp, Math.sin(o.pitch), Math.cos(o.yaw) * cp)
    }

    /**
     * Follow mode with the orbit camera. Same target filter and lead as the
     * fixed follow (so the character sits as steadily on screen); the lens is
     * then placed rigidly on the sphere around that target, which is what
     * keeps a drag free of the swim a second positional lerp would add.
     */
    _updateOrbitFollow(characterPosition) {
        const dt = Math.min(this.experience.time.delta * 0.001, 0.1)
        const o = this._orbit

        if (!o.wasActive) {
            // Coming from the fixed follow (toggle, leaving the house without
            // a snap): ease the position over instead of jumping.
            o.blend = 0
            o.wasActive = true
        }

        this._stepOrbitAngles(dt)
        const curves = this._orbitCurves(o.pitch, this._curves || (this._curves = {}))

        const lead = this._updateFollowLead(characterPosition)
        const followTarget = this._scratchLook.copy(characterPosition).add(lead)
        followTarget.y += curves.look

        let follow = this.lerpFactor
        if (this._returnT > 0) {
            this._returnT = Math.max(0, this._returnT - dt)
            const k = 1 - this._returnT / this._returnDur
            follow = THREE.MathUtils.lerp(this.returnLerp, this.lerpFactor, k * k)
        }
        const a = this._alpha(follow)
        this.smoothLookAt.lerp(followTarget, a)

        const dist = curves.dist * this.zoom
        const dir = this._orbitDir
        const lift = this._orbitPlace(this.smoothLookAt, dist, dir)
        const arm = this._orbitArm(this.smoothLookAt, dir, dist, dt)
        const desired = this._scratchPos.copy(this.smoothLookAt).addScaledVector(dir, arm)
        // Last line of defence under the feet; _orbitPlace already keeps the
        // lens over the ground under it.
        const character = this.experience.world?.character
        if (character) desired.y = Math.max(desired.y, character.groundY + 0.12)

        o.blend = Math.min(1, o.blend + dt / 0.6)
        const posAlpha = a + (1 - a) * o.blend * o.blend
        this.smoothPosition.lerp(desired, posAlpha)
        this.instance.position.copy(this.smoothPosition)
        // smoothLookAt stays the target on the character (the grass window
        // and others follow it); only the lens aims above it when looking up.
        this._orbitAim = (this._orbitAim || new THREE.Vector3()).copy(this.smoothLookAt)
        this._orbitAim.y += lift
        this.instance.lookAt(this._orbitAim)

        const targetFov = curves.fov + this.zoomFovOffset
        if (Math.abs(this.instance.fov - targetFov) > 0.02) {
            this.instance.fov += (targetFov - this.instance.fov) * this._alpha(0.2)
            this.instance.updateProjectionMatrix()
        }
    }

    /** Land the orbit shot outright (behind a closed iris, mode switches). */
    _snapOrbit(characterPosition) {
        const o = this._orbit
        o.yaw = o.tYaw
        o.pitch = THREE.MathUtils.clamp(o.tPitch,
            THREE.MathUtils.degToRad(this.orbitPitchMin), THREE.MathUtils.degToRad(this.orbitPitchMax))
        o.tPitch = o.pitch
        o.arm = null
        o.blend = 1
        o.wasActive = true
        const curves = this._orbitCurves(o.pitch, this._curves || (this._curves = {}))
        this.smoothLookAt.copy(characterPosition)
        this.smoothLookAt.y += curves.look
        const dir = this._orbitDir
        this._orbitPlace(this.smoothLookAt, curves.dist * this.zoom, dir)
        const arm = this._orbitArm(this.smoothLookAt, dir, curves.dist * this.zoom, 0)
        this.smoothPosition.copy(this.smoothLookAt).addScaledVector(dir, arm)
        this.instance.fov = curves.fov + this.zoomFovOffset
        this.instance.updateProjectionMatrix()
    }

    /** Debug: switch the orbit camera on or off without a jump. */
    setOrbitEnabled(on) {
        this.orbitEnabled = on
        if (on) {
            // Start from where the fixed camera is, so turning it on is a
            // glide rather than a cut.
            const o = this._orbit
            const look = this.smoothLookAt
            const p = this.instance.position
            o.tYaw = o.yaw = Math.atan2(p.x - look.x, p.z - look.z)
            o.tPitch = o.pitch = THREE.MathUtils.degToRad(this.orbitPitchDefault)
            o.arm = null
            o.wasActive = false
            // Called from a click (the debug toggle): the gesture the capture
            // needs. Refused otherwise, and the next click on the game does it.
            this._requestLock?.()
            // And out of the debug panel: lil-gui eats the keys of whatever
            // control has the focus (see _onLockChange).
            const el = document.activeElement
            if (el && el !== document.body && el.closest?.('.lil-gui')) el.blur()
        } else {
            this._orbit.wasActive = false
            this._orbit.dragging = false
            this.canvas && (this.canvas.style.cursor = '')
            this._exitLock?.()
        }
        this._updateCamHint()
    }

    _alpha(f) {
        const dt = Math.min(this.experience.time.delta * 0.001, 0.1)
        return 1 - Math.pow(1 - f, dt * 60)
    }

    /**
     * Where the character will be in one time constant, as an offset.
     *
     * Differentiating a position by frame time is a noisy business, so the
     * result is put through a filter far slower than the one it feeds: real
     * speed changes over a few tenths of a second when you start or stop, while
     * the noise is per-frame, and this keeps the first and drops the second.
     *
     * Clamped, because the character does not only walk -- it also gets moved
     * outright (respawn, exiting a minigame), and one frame of that read as
     * velocity would be hundreds of metres per second.
     */
    _updateFollowLead(characterPosition) {
        const dt = Math.min(this.experience.time.delta * 0.001, 0.1)
        if (!this._prevCharPos) {
            this._prevCharPos = characterPosition.clone()
            return this._followVel.set(0, 0, 0)
        }

        _v.subVectors(characterPosition, this._prevCharPos).divideScalar(Math.max(dt, 1e-4))
        this._prevCharPos.copy(characterPosition)
        // Vertical is deliberately dropped: slopes and the controller's own
        // ground correction make it the noisiest axis, and leading the camera
        // up and down a hill is not wanted anyway.
        _v.y = 0
        if (_v.lengthSq() > this._maxLeadSpeed * this._maxLeadSpeed) {
            _v.setLength(this._maxLeadSpeed)
        }
        this._followVel.lerp(_v, 1 - Math.pow(1 - 0.10, dt * 60))

        // tau for the follow factor in use, so the lead matches the lag it is
        // there to cancel: alpha = 1 - exp(-frame/tau)  =>  tau = -frame/ln(1-f)
        const tau = -FRAME60 / Math.log(1 - this.lerpFactor)
        return _lead.copy(this._followVel).multiplyScalar(tau * this._leadScale)
    }

    /** Forget the last sampled position, so a teleport is not read as speed. */
    resetFollowLead() {
        this._prevCharPos = null
        this._followVel.set(0, 0, 0)
    }

    setOrbitControls() {
        this.controls = new OrbitControls(this.instance, this.canvas)
        this.controls.enableDamping = true
        this.controls.dampingFactor = 0.05
        this.controls.target.set(0, 0, 0)
        this.controls.enabled = false
    }

    /**
     * The minigames' framing depends on the SHAPE of the screen, not on it
     * being a phone. Upright, the frisbee needs a wide lens or the narrow
     * screen loses the sides of the field; on its side the same lens showed
     * 100 degrees across and made everybody tiny. Between the two shapes the
     * values blend, so turning the phone mid-game never lands on a bad one.
     */
    _frameMinigames() {
        const wide = this.isMobile
            ? THREE.MathUtils.smoothstep(this.sizes.width / this.sizes.height, 0.75, 1.5) : 1
        const pick = (upright, landscape) => THREE.MathUtils.lerp(upright, landscape, wide)
        this.minigameFov = pick(59, 35)          // aim, flight and cinematics
        this.aimBehindDist = pick(3.9, 4.6)
        this.aimHeight = pick(0.65, 0.2)
        this.aimLookHeight = pick(0.4, 0.1)
        this.flightForwardNudge = pick(3.0, 2.0)
        this.flightHeight = pick(1.15, 1.6)
        this.flightFovMax = this.minigameFov
        this.focusFov = pick(52, 40)             // beach, side on
    }

    resize() {
        this._frameMinigames()
        // Aim and cinematics set the lens once; the other modes ease to it.
        if (this.mode === 'frisbeeAim' || this.mode === 'cinematic') this.instance.fov = this.minigameFov
        this.instance.aspect = this.sizes.width / this.sizes.height
        this.instance.updateProjectionMatrix()
    }

    checkIfMobile() {
        // Check for touch capability and screen size
        const hasTouch = 'ontouchstart' in window || navigator.maxTouchPoints > 0
        const isSmallScreen = window.innerWidth < 768 || window.innerHeight < 768

        return hasTouch && isSmallScreen
    }



    update() {
        // Cinematic shots drive instance.position/lookAt directly (round-start
        // descend, entry pan…), so update() yields the camera entirely.
        if (this.mode === 'cinematic') return

        if (this.mode === 'free') {
            this.controls.update()
            return
        }

        if (this.mode === 'frisbeeAim') {
            this.updateFrisbeeAim()
            return
        }

        if (this.mode === 'frisbeeFlight') {
            this.updateFrisbeeFlight()
            return
        }

        if (this.mode === 'focus') {
            this.updateFocusView()
            return
        }

        if (this.experience.world.character) {
            const characterPosition = this.experience.world.character.position
            // Ease the zoom here rather than on input, so a wheel notch glides
            // in instead of stepping.
            this.zoom += (this.zoomTarget - this.zoom) * this._alpha(this.zoomLerp)

            // The capture and its hint follow the orbit in and out (house,
            // minigame shots, a modal): never a hidden cursor the orbit is
            // not using.
            const orbitLive = this.orbitActive()
                && !document.querySelector('.fz-modal-overlay.is-open, .fz-proj.is-open')
            // A touch on the screen also lets go: no hidden cursor and no
            // "Alt / Esc" hint on a phone (the device can change mid-session).
            const touch = this.experience.input?.device === 'touch'
            if (orbitLive !== this._orbitLiveWas || touch !== this._orbitTouchWas) {
                this._orbitLiveWas = orbitLive
                this._orbitTouchWas = touch
                if (!orbitLive || touch) this._exitLock?.()
                this._updateCamHint()
            }

            if (this.orbitActive()) {
                this._updateOrbitFollow(characterPosition)
                return
            }
            // Fixed follow again (toggle off, or indoors): the next time the
            // orbit takes over it eases in rather than cutting.
            this._orbit.wasActive = false
            const lead = this._updateFollowLead(characterPosition)
            const followTarget = this._scratchLook
                .copy(characterPosition)
                .add(lead)
            const desiredPosition = this._scratchPos
                .copy(followTarget)
                .addScaledVector(this.cameraOffset, this.zoom)

            // Handing back from a focused view: ease in from a gentle factor to
            // the normal one. Follow is deliberately snappy (0.78 on mobile) so
            // it stays glued while you run — dropping straight into that from a
            // distant framing reads as a cut, however the mode was switched.
            let follow = this.lerpFactor
            if (this._returnT > 0) {
                const dt = Math.min(this.experience.time.delta * 0.001, 0.1)
                this._returnT = Math.max(0, this._returnT - dt)
                const k = 1 - this._returnT / this._returnDur
                follow = THREE.MathUtils.lerp(this.returnLerp, this.lerpFactor, k * k)
            }
            const a = this._alpha(follow)
            this.smoothPosition.lerp(desiredPosition, a)
            this.smoothLookAt.lerp(followTarget, a)
            this.instance.position.copy(this.smoothPosition)
            this.instance.lookAt(this.smoothLookAt)

            const targetFov = this.baseFov + this.zoomFovOffset
            if (Math.abs(this.instance.fov - targetFov) > 0.02) {
                this.instance.fov += (targetFov - this.instance.fov) * this._alpha(0.08)
                this.instance.updateProjectionMatrix()
            }
        }
    }

    /** Give the camera back to follow mode gradually instead of cutting. */
    releaseFocus(duration = 0.9) {
        this._returnDur = Math.max(0.05, duration)
        this._returnT = this._returnDur
        this._orbit.wasActive = false
        this.setMode('follow', { snap: false })
    }

    /**
     * Jump to the focus framing instead of easing into it.
     *
     * updateFocusView() eases, which is right while the activity is running
     * and wrong at the moment of arrival: behind a closed iris there is
     * nothing to ease FROM that anyone can see, so the ease just spends its
     * first second after the iris opens sliding into place. Called once, in
     * the dark, so the shot is already correct on the first visible frame.
     */
    snapFocus() {
        if (!this._hasFocusTarget) return
        this.smoothPosition.copy(this._focusPos)
        this.smoothLookAt.copy(this._focusLook)
        this.instance.position.copy(this.smoothPosition)
        this.instance.lookAt(this.smoothLookAt)
        this.instance.fov = this.focusFov
        this.instance.updateProjectionMatrix()
    }

    /** Where the beach camera should sit / look (world space). */
    setFocusView(pos, look) {
        this._focusPos.copy(pos)
        this._focusLook.copy(look)
        this._hasFocusTarget = true
    }

    updateFocusView() {
        if (!this._hasFocusTarget) return
        const a = this._alpha(this.focusLerp)
        this.smoothPosition.lerp(this._focusPos, a)
        this.smoothLookAt.lerp(this._focusLook, a)
        this.instance.position.copy(this.smoothPosition)
        this.instance.lookAt(this.smoothLookAt)

        if (Math.abs(this.instance.fov - this.focusFov) > 0.02) {
            this.instance.fov += (this.focusFov - this.instance.fov) * this._alpha(0.08)
            this.instance.updateProjectionMatrix()
        }
    }

    updateFrisbeeAim() {
        const character = this.experience.world?.character
        if (!character) return

        const yaw = character.container.rotation.y
        const pos = this._scratchPos.copy(character.position)
        pos.x -= Math.sin(yaw) * this.aimBehindDist
        pos.y += this.aimHeight
        pos.z -= Math.cos(yaw) * this.aimBehindDist

        const lookTarget = this._scratchLook.copy(character.position)
        lookTarget.y += this.aimLookHeight

        const a = this._alpha(this.aimLerp)
        this.smoothPosition.lerp(pos, a)
        this.smoothLookAt.lerp(lookTarget, a)
        this.instance.position.copy(this.smoothPosition)
        this.instance.lookAt(this.smoothLookAt)
    }

    updateFrisbeeFlight() {
        const frisbeePos = this.frisbeeTarget
        const character = this.experience.world?.character
        if (!frisbeePos || !character) return

        const dt = this.experience.time.delta * 0.001
        this._flightTimer += dt

        // Delayed, eased forward nudge (see constructor note).
        const nudgeT = THREE.MathUtils.clamp(
            (this._flightTimer - this.flightNudgeDelay) / this.flightNudgeRamp, 0, 1
        )
        const nudge = this.flightForwardNudge * nudgeT * nudgeT * (3 - 2 * nudgeT)

        const yaw = this._throwYaw
        const desiredPos = this._scratchPos.copy(character.position)
        desiredPos.x += Math.sin(yaw) * nudge
        desiredPos.y += this.flightHeight
        desiredPos.z += Math.cos(yaw) * nudge

        this.smoothPosition.lerp(desiredPos, this._alpha(this.flightPosLerp))

        // Look where the disc / dog is DRAWN: the planet bend lowers them by
        // k·d² from the player, so aiming at their flat position left them
        // near the bottom of the frame once they were far.
        const lookLerp = this._catchSmoothLook ? 0.035 : this.flightLookLerp
        this.smoothLookAt.lerp(bendPoint(this._flightLook.copy(frisbeePos)), this._alpha(lookLerp))

        this.instance.position.copy(this.smoothPosition)
        this.instance.lookAt(this.smoothLookAt)

        // Auto-zoom: narrow FOV as frisbee gets farther away
        const dist = this.smoothPosition.distanceTo(frisbeePos)
        const t = THREE.MathUtils.clamp(dist / this.flightZoomDist, 0, 1)
        let targetFov = THREE.MathUtils.lerp(this.flightFovMax, this.flightFovMin, t)

        if (this._flightTimer >= this.flightExtraZoomTime) {
            targetFov = Math.min(targetFov, this.flightExtraZoomFov)
        }

        this.instance.fov += (targetFov - this.instance.fov) * this._alpha(0.08)
        this.instance.updateProjectionMatrix()
    }

    // Resolve the frisbeeAim framing (pos + lookAt) for the current character.
    _aimPose(posOut, lookOut) {
        const c = this.experience.world?.character
        if (!c) return false
        const yaw = c.container.rotation.y
        posOut.set(
            c.position.x - Math.sin(yaw) * this.aimBehindDist,
            c.position.y + this.aimHeight,
            c.position.z - Math.cos(yaw) * this.aimBehindDist
        )
        lookOut.set(c.position.x, c.position.y + this.aimLookHeight, c.position.z)
        return true
    }

    // Compute the elevated/back start pose for the round-start descend.
    _descendStartPose(posOut, lookOut) {
        const c = this.experience.world?.character
        if (!c) return false
        const yaw = c.container.rotation.y
        posOut.set(
            c.position.x - Math.sin(yaw) * this.aimBehindDist * 1.5,
            c.position.y + this.aimHeight + 3.4,
            c.position.z - Math.cos(yaw) * this.aimBehindDist * 1.5
        )
        lookOut.set(c.position.x, c.position.y + this.aimLookHeight + 0.6, c.position.z)
        return true
    }

    /**
     * Snap the camera to the elevated start pose (cinematic mode) WITHOUT
     * animating. Called when arming a throw so the iris/reveal already shows the
     * high shot — the later descend then has nothing to teleport from.
     */
    primeRoundStartDescend() {
        const startPos = new THREE.Vector3()
        const startLook = new THREE.Vector3()
        if (!this._descendStartPose(startPos, startLook)) return
        ++this._cineToken // invalidate any in-flight cinematic (e.g. the pan)
        this._cineStartPos = startPos
        this._cineStartLook = startLook
        this.setMode('cinematic')
        this.instance.fov = this.minigameFov
        this.instance.updateProjectionMatrix()
        this.instance.position.copy(startPos)
        this.instance.lookAt(startLook)
    }

    /**
     * Round-start cinematic (plan §4.E): descend from the elevated pose (set by
     * primeRoundStartDescend, or computed now) into the aim framing, then hand
     * over to frisbeeAim. Yields if a throw switches the camera mode mid-descend.
     */
    async playRoundStartDescend(durationMs = 1700) {
        const c = this.experience.world?.character
        if (!c) return

        const token = ++this._cineToken
        const aimPos = new THREE.Vector3()
        const aimLook = new THREE.Vector3()
        this._aimPose(aimPos, aimLook)

        const startPos = this._cineStartPos || this.instance.position.clone()
        const startLook = this._cineStartLook || aimLook.clone().setY(aimLook.y + 0.6)
        this._cineStartPos = null
        this._cineStartLook = null

        this.setMode('cinematic')
        this.instance.fov = this.minigameFov
        this.instance.updateProjectionMatrix()

        const _p = new THREE.Vector3()
        const _l = new THREE.Vector3()
        await this.experience.animateValue(0, 1, durationMs, (t) => {
            if (this._cineToken !== token || this.mode !== 'cinematic') return // bailed
            const e = 1 - Math.pow(1 - t, 3) // easeOutCubic
            _p.lerpVectors(startPos, aimPos, e)
            _l.lerpVectors(startLook, aimLook, e)
            this.instance.position.copy(_p)
            this.instance.lookAt(_l)
        })

        if (this._cineToken === token && this.mode === 'cinematic') {
            this.smoothPosition.copy(aimPos)
            this.smoothLookAt.copy(aimLook)
            this.setMode('frisbeeAim')
        }
    }

    /**
     * Where the entry pan runs from and to. Shared with primeEntryPan so the
     * camera can be parked on the first frame of the pan behind a closed iris
     * — recomputing it in two places is how the two silently drift apart.
     */
    _entryPanPose() {
        const world = this.experience.world
        const c = world?.character
        if (!c) return null

        // Face the pitch so "from the front" is well-defined.
        let yaw = c.container.rotation.y
        const bbox = world.getPitchBBox?.()
        if (bbox) {
            const ctr = new THREE.Vector3()
            bbox.getCenter(ctr)
            yaw = Math.atan2(ctr.x - c.position.x, ctr.z - c.position.z)
        }
        const fwd = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw))
        const right = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw))

        const target = c.position.clone()
        const dog = world.frisbeeMinigame?.dog
        if (dog?.container?.visible) target.lerp(dog.position, 0.4)
        target.y += 0.66   // look at the pair's chests, not over their heads

        // Closer and lower than the first pass: at 5.5 back and 1.0 up the
        // shot read as "here is a field", and the pair it is actually
        // introducing sat small in the middle of it. Down at eye level and in
        // close, the same move reads as "here are you and your dog".
        const frontDist = 4.2
        const height = 0.6 // just under eye level
        const side = 2.9
        const startPos = target.clone().addScaledVector(fwd, frontDist).addScaledVector(right, side)
        startPos.y += height
        const endPos = target.clone().addScaledVector(fwd, frontDist).addScaledVector(right, -side)
        endPos.y += height - 0.15

        return { target, fwd, startPos, endPos }
    }

    /**
     * Park the camera on the entry pan's opening frame without moving it there
     * on screen. Called while the iris is shut, so the cut from gameplay to
     * cinematic happens in the dark instead of as a jump.
     */
    primeEntryPan() {
        const pose = this._entryPanPose()
        if (!pose) return
        this.setMode('cinematic')
        this.instance.fov = this.minigameFov
        this.instance.updateProjectionMatrix()
        this.instance.position.copy(pose.startPos)
        this.instance.lookAt(pose.target)
    }

    /**
     * Entry cinematic (plan §4.E.1): a slow pan in FRONT of the character + dog
     * (right → left) with a gentle push-in. Leaves the camera held at the end
     * pose (cinematic mode) for the caller to wait on a "continue" press.
     */
    async playEntryPan(durationMs = 8000) {
        const pose = this._entryPanPose()
        if (!pose) return
        const { target, fwd, startPos, endPos } = pose

        const token = ++this._cineToken
        this.setMode('cinematic')
        this.instance.fov = this.minigameFov
        this.instance.updateProjectionMatrix()

        const _p = new THREE.Vector3()
        await this.experience.animateValue(0, 1, durationMs, (t) => {
            if (this._cineToken !== token || this.mode !== 'cinematic') return
            const e = t * t * (3 - 2 * t) // smoothstep
            _p.lerpVectors(startPos, endPos, e)
            _p.addScaledVector(fwd, -Math.sin(e * Math.PI) * 0.7) // gentle push-in
            this.instance.position.copy(_p)
            this.instance.lookAt(target)
        })
    }


    /**
     * @param {string} mode
     * @param {object} [o]
     * @param {boolean} [o.snap=true] Jump straight to the new framing. Pass
     *   false to hand over from wherever the camera currently is, so the mode's
     *   own lerp eases it back — that's what makes LEAVING a focused view look
     *   like entering it, instead of cutting.
     */
    setMode(mode, { snap = true } = {}) {
        this.mode = mode
        this.controls.enabled = this.mode === 'free'
        // The character is usually put somewhere else across a mode change, and
        // the first follow frame after would otherwise read that jump as speed.
        this.resetFollowLead()

        if (!snap) return

        if (this.mode === 'free') {
            this.controls.target.copy(this.smoothLookAt)
            this.controls.update()
        }

        if (this.mode === 'follow') {
            this._catchSmoothLook = false
            this.instance.fov = this.baseFov
            this.instance.updateProjectionMatrix()
            if (this.experience.world?.character) {
                const cp = this.experience.world.character.position
                this.smoothLookAt.copy(cp)
                // Land on the zoom the player chose, not on the eased value
                // left over from wherever the camera was before.
                this.zoom = this.zoomTarget
                if (this.orbitActive()) this._snapOrbit(cp)
                else this.smoothPosition.copy(cp).addScaledVector(this.cameraOffset, this.zoom)
            }
        }

        if (this.mode === 'frisbeeAim') {
            // frisbeeFlight narrows the FOV (auto-zoom); reset it so re-arming a
            // throw (next round) frames the character like the first round
            // instead of staying zoomed-in/"glued" to it.
            this._catchSmoothLook = false
            this.instance.fov = this.minigameFov
            this.instance.updateProjectionMatrix()
        }

        if (this.mode === 'frisbeeFlight') {
            this._throwYaw = this.experience.world?.character?.container?.rotation.y ?? 0
            this._flightTimer = 0
        }
    }

    /**
     * How far the camera can see, in world units.
     *
     * Every other place that touches the lens changes `fov` and calls
     * updateProjectionMatrix, which leaves `far` alone — so this survives the
     * minigame FOV switches, the auto-zoom and resize without needing to be
     * re-applied.
     *
     * @param {number} far world units; clamped to stay in front of `near`.
     */
    setRenderDistance(far) {
        this.instance.far = Math.max(this.instance.near + 1, far)
        this.instance.updateProjectionMatrix()
    }

    setDebug() {
        const folder = this.debug.ui.addFolder('Camera')
        folder.close()

        const params = { mode: this.mode, renderDistance: this.instance.far }
        folder.add(params, 'mode', ['follow', 'free']).name('Mode').onChange((v) => {
            this.setMode(v)
        })

        // Depth buffer precision is a ratio of near to far, so pushing this a
        // long way out will eventually bring z-fighting with it. That is the
        // trade being made on purpose here, not a bug to go chasing.
        folder.add(params, 'renderDistance', 20, 5000, 10)
            .name('Render distance')
            .onChange((v) => this.setRenderDistance(v))

        // Orbit camera. Nothing persists yet: it is a prototype to play with.
        const orbit = this.debug.ui.addFolder('Orbit camera')
        orbit.close()
        orbit.add(this, 'orbitEnabled').name('Orbit camera')
            .onChange((v) => this.setOrbitEnabled(v))
        orbit.add(this, 'orbitAutoFollow').name('Auto-seguir detrás')
        orbit.add(this, 'orbitAutoDelay', 0, 6, 0.1).name('Auto-seguir tras (s)')
        orbit.add(this, 'orbitAutoRate', 0.1, 4, 0.05).name('Auto-seguir velocidad')
        orbit.add(this, 'orbitPitchMin', -45, 40, 1).name('Pitch mín (°)')
        orbit.add(this, 'orbitPitchMid', -20, 40, 1).name('Pitch medio (°)')
        orbit.add(this, 'orbitPitchMax', 20, 85, 1).name('Pitch máx (°)')
        orbit.add(this, 'orbitDistLow', 0.8, 10, 0.05).name('Distancia a pitch mín')
        orbit.add(this, 'orbitDistMid', 1, 12, 0.05).name('Distancia a pitch medio')
        orbit.add(this, 'orbitDistHigh', 2, 16, 0.05).name('Distancia a pitch máx')
        orbit.add(this, 'orbitDistCurve', 0.3, 3, 0.05).name('Curva distancia (exp)')
        orbit.add(this, 'orbitFovLow', 15, 70, 0.5).name('FOV a pitch mín')
        orbit.add(this, 'orbitFovMid', 15, 70, 0.5).name('FOV a pitch medio')
        orbit.add(this, 'orbitFovHigh', 15, 80, 0.5).name('FOV a pitch máx')
        orbit.add(this, 'orbitLookLow', -1, 1.5, 0.01).name('Altura mirada pitch mín')
        orbit.add(this, 'orbitLookMid', -1, 1.5, 0.01).name('Altura mirada pitch medio')
        orbit.add(this, 'orbitLookHigh', -1, 1.5, 0.01).name('Altura mirada pitch máx')
        orbit.add(this, 'orbitDamping', 0.0, 0.4, 0.005).name('Suavizado giro (s)')
        orbit.add(this, 'orbitMouseLook').name('Ratón sin clic (PC)')
            .onChange((v) => { if (!v) this._exitLock?.(); this._updateCamHint() })
        orbit.add(this, 'orbitLockSens', 0.0005, 0.01, 0.0001).name('Sensib. ratón capturado')
        orbit.add(this, 'orbitMinHeight', 0.05, 1.5, 0.01).name('Altura mín. de la cámara (m)')
        orbit.add(this, 'orbitFloorSoftness', 0, 0.5, 0.01).name('Suavizado del suelo (m)')
        orbit.add(this, 'orbitPortraitScale', 1, 2, 0.05).name('Distancia extra en vertical (×)')
        orbit.add(this, 'orbitLookUpGain', 0, 1, 0.05).name('Mirar arriba (ganancia)')
        orbit.add(this, 'orbitMouseSens', 0.001, 0.015, 0.0005).name('Sensib. ratón (arrastre)')
        orbit.add(this, 'orbitTouchSens', 0.001, 0.02, 0.0005).name('Sensib. táctil')
        orbit.add(this, 'orbitPadYawRate', 0.5, 6, 0.1).name('Stick dcho. giro (rad/s)')
        orbit.add(this, 'orbitPadPitchRate', 0.5, 4, 0.1).name('Stick dcho. pitch (rad/s)')
        orbit.add(this, 'orbitInvertX').name('Invertir X')
        orbit.add(this, 'orbitInvertY').name('Invertir Y')
        orbit.add(this, 'orbitCollision').name('Colisión de cámara')
        orbit.add(this, 'orbitCollideTrees').name('Colisión con árboles')
        orbit.add(this, 'orbitCollideThin').name('Colisión con vallas/finos')
        orbit.add(this, 'orbitProbeRadius', 0.05, 0.6, 0.01).name('Radio sonda colisión')
        orbit.add(this, 'orbitMinArm', 0.2, 3, 0.05).name('Distancia mín. colisión')
        orbit.add(this, 'orbitArmRecover', 0, 1.5, 0.05).name('Recuperación tras pared (s)')
    }
}
