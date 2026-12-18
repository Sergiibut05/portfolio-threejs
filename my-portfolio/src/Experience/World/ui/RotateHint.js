import { t, onLocaleChange } from '../../Utils/gameText.js'

/**
 * "Turn your phone" card. Phones play the island in LANDSCAPE, as Petit
 * Planet does: the orbit camera, the stick and the thumb buttons are all laid
 * out for a wide screen, and held upright he is a sliver between two thumbs.
 *
 * Shown only on a phone (MobileControls' test, marked on <body> as is-phone),
 * only inside the world, and only while the screen is portrait -- all of which
 * is CSS (ui.css, .fz-rotate), so turning the phone hides it with no script
 * in the way. This file only builds it and handles its two buttons:
 *
 * - "Turn": where the browser can lock the orientation (Android Chrome, in
 *   fullscreen only), go fullscreen and lock landscape, so the phone does not
 *   have to be turned with auto-rotate on. iOS cannot lock from a page, so
 *   the button is not offered there; the card just asks.
 * - "Stay upright": dismisses it for the session. Nobody is held hostage by
 *   it -- the game still works upright, only less well.
 */
export default class RotateHint {
    constructor() {
        const canLock = typeof screen !== 'undefined' && !!screen.orientation?.lock
            && !!document.documentElement.requestFullscreen
        this.root = document.createElement('div')
        this.root.className = 'fz-rotate'
        this.root.setAttribute('role', 'dialog')
        this.root.setAttribute('aria-modal', 'false')
        this.root.innerHTML = `
            <div class="fz-rotate-card">
                <svg class="fz-rotate-phone" viewBox="0 0 64 64" aria-hidden="true">
                    <rect x="20" y="8" width="24" height="48" rx="6" fill="#ffffff" stroke="#3f5a4c" stroke-width="3"/>
                    <rect x="24" y="14" width="16" height="34" rx="2" fill="#9ad37a"/>
                    <circle cx="32" cy="52" r="1.8" fill="#3f5a4c"/>
                </svg>
                <svg class="fz-rotate-arrow" viewBox="0 0 64 64" aria-hidden="true">
                    <path d="M48 18a22 22 0 0 1 4 24" fill="none" stroke="#ffffff" stroke-width="3.2" stroke-linecap="round"/>
                    <path d="M47 39l5 4.5 3-6" fill="none" stroke="#ffffff" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>
                </svg>
                <p class="fz-rotate-title"></p>
                <p class="fz-rotate-body"></p>
                <div class="fz-rotate-actions">
                    ${canLock ? '<button type="button" class="fz-rotate-turn"></button>' : ''}
                    <button type="button" class="fz-rotate-stay"></button>
                </div>
            </div>`
        document.body.appendChild(this.root)

        this._paint = () => {
            this.root.querySelector('.fz-rotate-title').textContent = t('rotate.title')
            this.root.querySelector('.fz-rotate-body').textContent = t('rotate.body')
            const turn = this.root.querySelector('.fz-rotate-turn')
            if (turn) turn.textContent = t('rotate.turn')
            this.root.querySelector('.fz-rotate-stay').textContent = t('rotate.stay')
        }
        this._paint()
        this._off = onLocaleChange(this._paint)

        this.root.querySelector('.fz-rotate-turn')?.addEventListener('click', async () => {
            try {
                if (!document.fullscreenElement) {
                    await document.documentElement.requestFullscreen({ navigationUI: 'hide' })
                }
                await screen.orientation.lock('landscape')
            } catch {
                // Refused (desktop-mode browser, a policy): the card stays and
                // turning the phone by hand still works.
            }
        })
        this.root.querySelector('.fz-rotate-stay').addEventListener('click', () => {
            document.body.classList.add('rotate-dismissed')
        })
    }

    destroy() {
        this._off?.()
        this.root?.remove()
    }
}
