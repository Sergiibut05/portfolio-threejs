/**
 * DynamicResolution — trades pixels for frame rate when a device falls short.
 *
 * Every full-screen pass in the pipeline (the scene, ambient occlusion, the
 * tilt-shift, the grade) scales with the pixel count, so the pixel ratio is
 * the one knob that moves all of them at once. A phone renders at 2x; the
 * difference between 2x and 1.4x is hard to see under the tilt-shift and the
 * soft art style, and it is half the pixels.
 *
 * Decisions use the MEDIAN frame time over the last ~1.5 s, not the mean, so a
 * shader compile or a GC pause cannot trigger a step on its own.
 *
 *   down  median under 45 fps  -> one step lower, then hold 2 s to measure
 *   up    median over ~57 fps  -> one step higher, at most every 5 s, and
 *         not until a while after the last step down: 20 s at first, doubled
 *         (up to 5 min) each time a step up is followed within 15 s by a step
 *         back down. A device that only manages 45 fps at the higher level
 *         would otherwise flip between the two forever; this lets it retry
 *         now and then -- the scene may have got lighter -- without
 *         oscillating.
 *
 * Steps that do not help are undone. If the lowest step -- a third of the
 * pixels -- has not improved the frame time by at least 15 % over where it
 * started, resolution was never the bottleneck: the CPU is, or the display is
 * locked to 30 Hz (iOS Low Power Mode), and blurring the picture buys nothing.
 * Full resolution comes back and the next attempt waits a minute, doubling
 * each time (up to ten). This is judged over the whole descent rather than per
 * step because a single step's gain is small enough to drown in frame-to-frame
 * noise; the whole range is not.
 *
 * Never goes below a pixel ratio of 1, so a 1x desktop monitor is never
 * touched: this exists for high-density screens.
 */

/** Fractions of the device pixel ratio (itself capped at 2). */
const LEVELS = [1, 0.8, 0.65, 0.55]

const DOWN_MS = 1000 / 45
const UP_MS = 1000 / 57
const WINDOW = 90
const HOLD_AFTER_DOWN = 2000
const HOLD_AFTER_UP = 5000
const NO_UP_AFTER_DOWN = 20000
const NO_UP_MAX = 300000
const FAILED_UP_WINDOW = 15000
const NO_DOWN_AFTER_FUTILE = 60000
const MIN_GAIN = 0.15
const NO_DOWN_MAX = 600000

export default class DynamicResolution {
    /**
     * @param {import('./Quality.js').default} quality
     */
    constructor(quality) {
        this.quality = quality
        this.level = 0
        this._samples = new Float32Array(WINDOW)
        this._count = 0
        this._index = 0
        this._holdUntil = 0
        this._noUpUntil = 0
        this._noDownUntil = 0
        this._upBackoff = NO_UP_AFTER_DOWN
        this._lastUpAt = -Infinity
        this._noDownBackoff = NO_DOWN_AFTER_FUTILE
        this._startMedian = null  // frame time when the descent began
        // The last few decisions, newest last -- for the console:
        // experience.renderer._dynRes.history
        this.history = []
    }

    _record(reason, from, median) {
        this.history.push({ t: Math.round(performance.now()), reason, from, to: this.level, median: +median.toFixed(1) })
        if (this.history.length > 20) this.history.shift()
    }

    get scale() { return LEVELS[this.level] }

    /** Back to full resolution and forget everything measured. */
    reset() {
        this.level = 0
        this._clear()
        this._holdUntil = this._noUpUntil = this._noDownUntil = 0
        this._upBackoff = NO_UP_AFTER_DOWN
        this._lastUpAt = -Infinity
        this._noDownBackoff = NO_DOWN_AFTER_FUTILE
        this._startMedian = null
    }

    _clear() {
        this._count = 0
        this._index = 0
    }

    _median() {
        const a = Array.from(this._samples.subarray(0, this._count)).sort((x, y) => x - y)
        return a[a.length >> 1]
    }

    /** Would one more step down still leave a pixel ratio above 1? */
    _canGoDown() {
        if (this.level >= LEVELS.length - 1) return false
        return this.quality.devicePixelRatio * LEVELS[this.level] > 1.001
    }

    /**
     * Feed one frame. Returns true when the scale changed and the renderer's
     * pixel ratio needs re-applying.
     *
     * @param {number} deltaMs  this frame's duration
     * @param {number} now      performance.now()
     */
    update(deltaMs, now) {
        this._samples[this._index] = deltaMs
        this._index = (this._index + 1) % WINDOW
        if (this._count < WINDOW) this._count++
        if (this._count < WINDOW || now < this._holdUntil) return false

        const median = this._median()

        const tooSlow = median > DOWN_MS

        // At the bottom and still too slow: did the descent buy anything?
        if (tooSlow && this.level > 0 && !this._canGoDown() && this._startMedian !== null) {
            if (median > this._startMedian * (1 - MIN_GAIN)) {
                const was = this.level
                this.level = 0
                this._record('revert (no gain)', was, median)
                this._noDownUntil = now + this._noDownBackoff
                this._noDownBackoff = Math.min(this._noDownBackoff * 2, NO_DOWN_MAX)
                this._startMedian = null
                this._holdUntil = now + HOLD_AFTER_UP
                this._clear()
                return true
            }
            // It did help, just not enough: stay at the bottom.
            this._startMedian = null
        }

        if (tooSlow && now >= this._noDownUntil && this._canGoDown()) {
            if (this.level === 0) this._startMedian = median
            this.level++
            this._record('down', this.level - 1, median)
            // Coming straight back down means the last step up did not hold.
            this._upBackoff = (now - this._lastUpAt < FAILED_UP_WINDOW)
                ? Math.min(this._upBackoff * 2, NO_UP_MAX)
                : NO_UP_AFTER_DOWN
            this._noUpUntil = now + this._upBackoff
            this._holdUntil = now + HOLD_AFTER_DOWN
            this._clear()
            return true
        }

        if (median < UP_MS && this.level > 0 && now >= this._noUpUntil) {
            this.level--
            if (this.level === 0) this._startMedian = null
            this._record('up', this.level + 1, median)
            this._lastUpAt = now
            this._holdUntil = now + HOLD_AFTER_UP
            this._clear()
            return true
        }

        return false
    }
}
