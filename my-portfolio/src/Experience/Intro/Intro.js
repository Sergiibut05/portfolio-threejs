import IntroSound from './IntroSound.js'

/**
 * The page's side of the intro: owns the canvas and the worker that draws on
 * it (intro.worker.js), and turns the worker's messages into promises.
 *
 *   ready     loaded, can start
 *   drawing   the first frame is on its way to the screen
 *   returning the disc is on its way back to the dog
 *   resting   the dog has the disc; nothing big moves until throwDisc()
 *   thrown    it has left his mouth
 *   covered   the disc fills the screen: the world may start drawing again
 *   done      the last ring is out and the canvas is empty
 *
 * Each says when it happened, which is what the sound (IntroSound.js) goes by.
 *
 * Every wait has a limit and gives up quietly: whatever goes wrong here, the
 * worst case is entering the island without the show.
 */
export default class Intro {
    static supported() {
        return typeof Worker !== 'undefined'
            && typeof OffscreenCanvas !== 'undefined'
            && 'transferControlToOffscreen' in HTMLCanvasElement.prototype
            && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    }

    /** null where it cannot run; the boot screen covers the load there. */
    static create(host, audio) {
        if (!host || !Intro.supported()) return null
        try {
            return new Intro(host, audio)
        } catch (err) {
            console.warn('intro:', err)
            return null
        }
    }

    constructor(host, audio) {
        this.sound = new IntroSound(audio)
        this.failed = false
        this._seen = new Set()
        this._waiting = new Map()

        this.canvas = document.createElement('canvas')
        this.canvas.className = 'intro-canvas'
        this.worker = new Worker(new URL('./intro.worker.js', import.meta.url), { type: 'module' })
        this.worker.onmessage = ({ data }) => data.name === 'failed' ? this._fail() : this._saw(data)
        this.worker.onerror = () => this._fail()

        const offscreen = this.canvas.transferControlToOffscreen()
        this.worker.postMessage({ type: 'init', canvas: offscreen, ...this._size() }, [offscreen])
        host.appendChild(this.canvas)

        this._onResize = () => this.worker?.postMessage({ type: 'resize', ...this._size() })
        window.addEventListener('resize', this._onResize, { passive: true })
    }

    /** Flat shapes: past 2560 px across, more of them cannot be seen. */
    _size() {
        const w = window.innerWidth, h = window.innerHeight
        const ratio = Math.min(window.devicePixelRatio || 1, 2, 2560 / Math.max(w, h))
        return { width: Math.max(1, Math.round(w * ratio)), height: Math.max(1, Math.round(h * ratio)) }
    }

    _saw({ name, at }) {
        this._seen.add(name)
        if (name === 'drawing') this.sound.takeOff(at)
        else if (name === 'returning') this.sound.comingBack(at)
        else if (name === 'thrown') this.sound.thrown(at)
        this._waiting.get(name)?.forEach((resolve) => resolve(true))
        this._waiting.delete(name)
    }

    _fail() {
        this.failed = true
        this.sound.cancel()
        for (const list of this._waiting.values()) list.forEach((resolve) => resolve(false))
        this._waiting.clear()
    }

    /** true when it happened, false when it failed or took longer than `limit` ms. */
    until(name, limit) {
        if (this._seen.has(name)) return Promise.resolve(true)
        if (this.failed) return Promise.resolve(false)
        return new Promise((resolve) => {
            if (!this._waiting.has(name)) this._waiting.set(name, [])
            this._waiting.get(name).push(resolve)
            setTimeout(() => resolve(false), limit)
        })
    }

    /** Resolves once it is really on screen; false if it is not going to be. */
    async start() {
        if (!await this.until('ready', 1500)) return false
        this.worker.postMessage({ type: 'start' })
        return this.until('drawing', 1500)
    }

    throwDisc() {
        this.worker?.postMessage({ type: 'release' })
    }

    destroy() {
        window.removeEventListener('resize', this._onResize)
        this.worker?.terminate()
        this.worker = null
        this.canvas.remove()
        this._fail()
    }
}
