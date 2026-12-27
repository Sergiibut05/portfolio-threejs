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
                <svg class="fz-rotate-art" viewBox="0 0 140 140" aria-hidden="true">
                    <g class="fz-rotate-arrows" fill="#ffffff" stroke="#ffffff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M86.7 18.6A54 54 0 0 1 119.3 48.0" fill="none"/>
                        <path d="M123.8 60.0L127.1 47.1L113.0 52.2Z" stroke-width="3"/>
                        <path d="M53.3 121.4A54 54 0 0 1 20.7 92.0" fill="none"/>
                        <path d="M16.2 80.0L12.9 92.9L27.0 87.8Z" stroke-width="3"/>
                    </g>
                    <g class="fz-rotate-phone">
                        <rect x="51" y="35" width="38" height="70" rx="9" fill="#ffffff" stroke="#3f5a4c" stroke-width="3.5"/>
                        <rect x="55.5" y="39.5" width="29" height="61" rx="5" fill="#9ad37a"/>
                        <rect x="65" y="42.5" width="10" height="3.4" rx="1.7" fill="#3f5a4c"/>
                    </g>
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
