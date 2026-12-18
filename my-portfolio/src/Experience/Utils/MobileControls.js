import nipplejs from 'nipplejs'
import { t } from './gameText.js'
import RotateHint from '../World/ui/RotateHint.js'

// Sizes and positions live in style.css (#mobile-controls): the layout is
// Petit Planet's landscape one -- stick bottom-left, a big action button in
// the bottom-right corner and the run button tucked in to its lower left --
// and it has to read the notch's safe-area insets, which only CSS can.

// Thumb-button icons, in the sticker style of the rest of the UI (World/ui/
// icons.js): a coloured fill, an outline in a darker shade of its own hue and
// a white gloss stroke. On the frosted buttons a coloured drawing reads far
// better than a white glyph did over bright grass.

// Run: a coral sneaker with speed lines behind it.
const ICON_RUN = `
<svg viewBox="0 0 48 48" fill="none" width="36" height="36" aria-hidden="true">
  <path d="M2.5 17.5h7M1.5 24h6M3.5 30.5h4" stroke="#ffffff" stroke-width="2.8" stroke-linecap="round"/>
  <path d="M10 31c0-7 2-13 5-17l6 2.2c1 3.4 4 5.2 8 5.6l5 1c5 1 8.6 3.6 9 8.2Z" fill="#ff8a7a" stroke="#b8423f" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M8 31h37v2.6a4.4 4.4 0 0 1-4.4 4.4H12.4A4.4 4.4 0 0 1 8 33.6Z" fill="#ffffff" stroke="#b8423f" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M17 27.4c5-1.2 10.6-.6 15.4 1.8" stroke="#9fe0bf" stroke-width="3" stroke-linecap="round"/>
  <path d="M21.4 19.6l2.6-2.4M25 21.2l2.4-2.6" stroke="#ffffff" stroke-width="2" stroke-linecap="round"/>
  <path d="M13.6 23.6a12 12 0 0 1 2.4-5.6" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" opacity="0.9"/>
</svg>`

// Frisbee: the coral disc of the HUD.
const ICON_DISC = `
<svg viewBox="0 0 48 48" fill="none" width="46" height="46" aria-hidden="true">
  <ellipse cx="24" cy="27.5" rx="18" ry="8" fill="#e5615c" stroke="#a8323a" stroke-width="2.4"/>
  <ellipse cx="24" cy="23.5" rx="18" ry="8" fill="#ff8a7a" stroke="#a8323a" stroke-width="2.4"/>
  <ellipse cx="24" cy="23.5" rx="9" ry="3.6" fill="#ffb3a8" stroke="#a8323a" stroke-width="1.6"/>
  <path d="M11.4 20.6a17 6 0 0 1 8.4-3.6" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" opacity="0.95"/>
</svg>`

// Interact: a pointing hand with little tap marks over the fingertip.
const ICON_INTERACT = `
<svg viewBox="0 0 48 48" fill="none" width="46" height="46" aria-hidden="true">
  <path d="M22 2.8v3.6M14.6 5.6l2.2 2.6M29.4 5.6l-2.2 2.6" stroke="#ffffff" stroke-width="2.8" stroke-linecap="round"/>
  <path d="M19 25V12.6a3 3 0 0 1 6 0V22l1.2-.2a3 3 0 0 1 3.6 2.3 3 3 0 0 1 3.6 2.1 3 3 0 0 1 4 2.6V34c0 6-4.6 10.4-10.4 10.4h-2.6c-3.6 0-6.4-1.6-8.4-4.4l-4.8-6.6a3 3 0 0 1 4.6-3.8Z" fill="#ffd6b8" stroke="#a8643a" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M25 22v5M29.8 24.2v4M34.4 26.6v3.6" stroke="#a8643a" stroke-width="1.8" stroke-linecap="round"/>
  <path d="M21.2 13v8" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" opacity="0.95"/>
</svg>`

const ACTION_ICONS = { interact: ICON_INTERACT, frisbee: ICON_DISC }

export default class MobileControls
{
    constructor()
    {
        this.experience = window.experience
        this.sizes = this.experience.sizes

        // Movement data
        this.movement = {
            x: 0,
            y: 0,
            angle: 0,
            force: 0
        }

        // Action buttons state
        this.actions = {
            button1: false,
            button2: false
        }

        // Check if we're on mobile
        this.isMobile = this.checkIfMobile()

        if(this.isMobile)
        {
            this.createUI()
            this.createJoystick()
            this.createActionButtons()
            this._watchViewport()
        }
    }

    checkIfMobile()
    {
        // Check for touch capability and screen size
        const hasTouch = 'ontouchstart' in window || navigator.maxTouchPoints > 0
        const isSmallScreen = window.innerWidth < 768 || window.innerHeight < 768

        return hasTouch && isSmallScreen
    }

    createUI()
    {
        // A phone: the layout and the "turn your phone" card key off this.
        document.body.classList.add('is-phone')
        this.rotateHint = new RotateHint()

        this.container = document.createElement('div')
        this.container.id = 'mobile-controls'

        // Joystick area (left side)
        this.joystickArea = document.createElement('div')
        this.joystickArea.id = 'joystick-area'
        // Where the stick lives, faintly, until it has been used once.
        const hint = document.createElement('div')
        hint.className = 'mc-stick-hint'
        hint.setAttribute('aria-hidden', 'true')
        this.joystickArea.appendChild(hint)
        // A returning player already knows: no ring at all.
        try {
            if (localStorage.getItem('fz-stick-learned')) this.container.classList.add('stick-learned')
        } catch { /* private mode: just show the ring */ }

        // Action buttons area (right side)
        this.buttonsArea = document.createElement('div')
        this.buttonsArea.id = 'buttons-area'

        this.container.appendChild(this.joystickArea)
        this.container.appendChild(this.buttonsArea)
        document.body.appendChild(this.container)
    }

    /**
     * Build the stick.
     *
     * WHY THIS IS ALSO CALLED AGAIN, LATER, FROM _watchViewport.
     *
     * nipplejs records where the stick's centre is in page coordinates, once,
     * and every drag is measured from that recorded point. It does try to keep
     * it current -- it listens for window resize and recomputes -- but the
     * recompute is not the same calculation as the original.
     *
     * On creation the centre is the point at 50%/50% of the zone: nipplejs
     * drops a zero-size probe div there and takes its rect, which IS a point.
     * On resize it instead takes the rect of the STICK element and keeps
     * `left`/`top`. That element is `size` across and drawn centred on the
     * point, so its top-left corner is half a stick up and to the left of it.
     * The recorded centre therefore jumps by size/2 -- 60 px here -- on every
     * resize, which is further than the stick's own radius.
     *
     * Once the centre sits outside the area you can actually touch, every drag
     * lands on the same side of it, and nipplejs clamps the reading to a
     * 60 px circle around that point. The stick answers, always in about the
     * same direction, no matter which way you pull it.
     *
     * The resize that triggers it is the one you cannot avoid on a phone: the
     * address bar sliding away as you enter the world. Which is exactly when
     * it was reported, and why it never reproduced on the second attempt --
     * the bar is already gone by then.
     *
     * Rebuilding the manager outright is the fix, because creation is the path
     * that computes the centre correctly.
     */
    createJoystick()
    {
        const zone = this.joystickArea
        if (!zone) return

        this.joystick?.destroy?.()
        this.movement.x = 0
        this.movement.y = 0
        this.movement.angle = 0
        this.movement.force = 0
        this._dragging = false
        this._viewportKey = this._readViewportKey()

        // Dynamic, as in most professional mobile games: nothing is drawn at
        // rest; the stick appears under the thumb wherever it lands in the
        // left part of the screen (the whole #joystick-area) and fades out on
        // release. Before the first use a faint ring (.mc-stick-hint) shows
        // where it lives; once the player has used it (remembered in
        // localStorage), that goes too.
        this.joystick = nipplejs.create({
            zone: this.joystickArea,
            mode: 'dynamic',
            color: 'rgba(255, 255, 255, 0.7)',
            size: 110,
            threshold: 0.1,
            fadeTime: 220
        })

        // Handle joystick events
        this.joystick.on('start', () => {
            this._dragging = true
            this.container?.classList.add('is-sticking', 'stick-learned')
            try { localStorage.setItem('fz-stick-learned', '1') } catch { /* ignore */ }
        })

        this.joystick.on('move', (evt, data) => {
            this.movement.x = data.vector.x
            this.movement.y = data.vector.y
            this.movement.angle = data.angle.radian
            this.movement.force = data.force
        })

        this.joystick.on('end', () => {
            this._dragging = false
            this.container?.classList.remove('is-sticking')
            this.movement.x = 0
            this.movement.y = 0
            this.movement.angle = 0
            this.movement.force = 0
        })

        // A resize that arrived mid-drag was held back rather than yanking the
        // stick out from under the finger. Now that the finger is up, take it.
        if (this._rebuildPending) {
            this._rebuildPending = false
            requestAnimationFrame(() => this._rebuildJoystickIfMoved())
        }
    }

    /**
     * The number nipplejs actually depends on: where the zone sits in PAGE
     * coordinates. It stores scroll offset + rect, so a scroll with a fixed
     * element (which does not move) invalidates it just as a resize does.
     */
    _readViewportKey()
    {
        const r = this.joystickArea?.getBoundingClientRect()
        if (!r || r.width < 1) return null
        return [r.left + window.scrollX, r.top + window.scrollY,
                r.width, r.height].map(Math.round).join('|')
    }

    _watchViewport()
    {
        this._rebuildPending = false
        // Deliberately LONGER than the 100 ms nipplejs debounces its own resize
        // handler by. Both fire off the same event, and whichever runs last
        // decides where the centre is -- so this has to be the one that does.
        const schedule = () => {
            clearTimeout(this._rebuildTimer)
            this._rebuildTimer = setTimeout(() => this._rebuildJoystickIfMoved(), 260)
        }

        this.sizes?.on('resize', schedule)
        // window resize does not always fire for the address bar sliding away,
        // which is the specific event that broke the stick. visualViewport does.
        const vv = window.visualViewport
        if (vv) {
            vv.addEventListener('resize', schedule)
            vv.addEventListener('scroll', schedule)
        }
        window.addEventListener('orientationchange', schedule)
    }

    /** Rebuild only if the geometry nipplejs cached is genuinely stale. */
    _rebuildJoystickIfMoved()
    {
        const key = this._readViewportKey()
        if (!key || key === this._viewportKey) return
        // Never mid-drag: destroying the manager under a live touch loses the
        // 'end' event, and the character would keep walking on his own.
        if (this._dragging) { this._rebuildPending = true; return }
        this.createJoystick()
    }

    createActionButtons()
    {
        // Sprint button (secondary, glass-pastel) — a "dash" icon.
        this.button1 = document.createElement('button')
        this.button1.id = 'action-button-1'
        this.button1.className = 'mc-btn mc-btn--ghost'
        this.button1.setAttribute('aria-label', 'Correr')
        this.button1.innerHTML = ICON_RUN

        // Primary action button (filled green). Context-aware icon: a generic
        // "interact" in the world, the frisbee disc inside the minigame.
        this.button2 = document.createElement('button')
        this.button2.id = 'action-button-2'
        this.button2.className = 'mc-btn mc-btn--primary'
        this.button2.setAttribute('aria-label', t('common.action'))
        this.button2.innerHTML = ICON_INTERACT

        // A CLASS, not inline styles. The pressed look is part of the
        // button's material and belongs next to the rest of it -- and an
        // inline transform written here would win against that material's own
        // :active rule, so the two would have been fighting over the same
        // property from different files.
        const press = (btn, key) => {
            btn.addEventListener('touchstart', (e) => {
                e.preventDefault()
                this.actions[key] = true
                btn.classList.add('is-pressed')
            })
            btn.addEventListener('touchend', (e) => {
                e.preventDefault()
                this.actions[key] = false
                btn.classList.remove('is-pressed')
            })
            // A finger that slides off the button never fires touchend on it,
            // and the button stayed lit and stayed DOWN for the rest of the
            // session. Both of these are the same fix.
            btn.addEventListener('touchcancel', () => {
                this.actions[key] = false
                btn.classList.remove('is-pressed')
            })
        }
        press(this.button1, 'button1')
        press(this.button2, 'button2')

        this.buttonsArea.appendChild(this.button1)
        this.buttonsArea.appendChild(this.button2)
    }

    // Get current movement data
    getMovement()
    {
        return { ...this.movement }
    }

    // Get current action states
    getActions()
    {
        return { ...this.actions }
    }

    // Swap the primary action button icon by context ('interact' | 'frisbee').
    setActionIcon(name)
    {
        if (this.button2 && ACTION_ICONS[name]) this.button2.innerHTML = ACTION_ICONS[name]
    }

    // Show/hide the sprint button (useless inside the frisbee minigame).
    setSprintVisible(visible)
    {
        if (this.button1) this.button1.style.display = visible ? '' : 'none'
        // With the sprint hidden (minigame) the action button stays in its
        // corner: it is the big one, and where the thumb already rests.
    }

    // Check if controls are active (mobile mode)
    isActive()
    {
        return this.isMobile
    }

    /**
     * Hide the whole control cluster for a moment -- a cinematic, say, where
     * there is nothing to drive and the stick would just be sitting on top of
     * the shot.
     *
     * A FLAG, not a direct write to style.display. update() runs every frame
     * and decides that property from whether a modal is open, so anything set
     * from outside would be overwritten on the very next frame. This is the
     * second reason it can be hidden; update() now weighs both.
     *
     * Hiding also zeroes the movement, because display:none under a live touch
     * cancels it without nipplejs ever seeing an 'end' -- and a stale vector
     * left behind means the character walks off on his own when the controls
     * come back. Same failure the buttons' touchcancel handler exists for.
     */
    setVisible(visible)
    {
        this._hidden = !visible
        if (!visible) {
            this.movement.x = 0
            this.movement.y = 0
            this.movement.angle = 0
            this.movement.force = 0
            this.actions.button1 = false
            this.actions.button2 = false
        }
    }

    // Update method (called each frame)
    update()
    {
        // On touch, modals are tapped directly — hide the virtual controls while
        // any modal is open so they don't sit under it (plan §2).
        if (this.container) {
            const modalOpen = !!document.querySelector('.fz-modal-overlay.is-open')
            const display = (this._hidden || modalOpen) ? 'none' : ''
            if (this.container.style.display !== display) {
                this.container.style.display = display
            }
        }
    }

    // Cleanup method
    destroy()
    {
        if(this.joystick)
        {
            this.joystick.destroy()
        }

        if(this.container)
        {
            document.body.removeChild(this.container)
        }
        this.rotateHint?.destroy()
        document.body.classList.remove('is-phone')
    }
}