import { t, onLocaleChange } from '../../Utils/gameText.js'

/**
 * Labels under the illustrated top-right icons (index.html, `.hud-icon`).
 *
 * The drawings are static markup; only the word under each one comes from the
 * catalog (`data-label` is a `game.*` key), repainted when the language
 * changes. Until the catalog has loaded t() hands the key back, and a label
 * reading "settings.title" is worse than none, so that case stays empty.
 */
export default class HudIcons {
    constructor() {
        this.labels = [...document.querySelectorAll('.hud-icon-label[data-label]')]
        this._paint = () => {
            for (const el of this.labels) {
                const key = el.dataset.label
                const text = t(key)
                el.textContent = text === `game.${key}` ? '' : text
            }
        }
        this._paint()
        this._off = onLocaleChange(this._paint)
    }

    destroy() {
        this._off?.()
    }
}
