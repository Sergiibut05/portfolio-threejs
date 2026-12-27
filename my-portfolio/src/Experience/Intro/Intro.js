import IntroSound from './IntroSound.js'
import { IS_WEBKIT } from '../Utils/DeviceCaps.js'

/**
 * The page's side of the intro: owns the canvas and whoever draws on it, and
 * turns the messages it sends (introPlayer.js) into promises.
 *
 * That is a worker (intro.worker.js), except on WebKit: there a worker's canvas
 * fills the memory while the page is busy, and an iPhone closes the tab (see
 * DeviceCaps: IS_WEBKIT). It draws on this thread instead, `onPage` is true,
 * and whoever loads the island must do it in pieces and not during the flight.
 *
 *   ready     loaded, can start
 *   drawing   the first frame is on its way to the screen
 *   returning the disc is on its way back to the dog
 *   still     after hold(): nothing moves until throwDisc(), so nothing can stutter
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
        this.onPage = IS_WEBKIT
        if (this.onPage) this._playHere()
        else this._playOnWorker()
        host.appendChild(this.canvas)

        this._onResize = () => this._tell({ type: 'resize', ...this._size() })
        window.addEventListener('resize', this._onResize, { passive: true })
    }

    _playOnWorker() {
        this.worker = new Worker(new URL('./intro.worker.js', import.meta.url), { type: 'module' })
        this.worker.onmessage = ({ data }) => this._heard(data)
        this.worker.onerror = () => this._fail()
        this._tell = (message, transfer) => this.worker?.postMessage(message, transfer)

        const canvas = this.canvas.transferControlToOffscreen()
        this._tell({ type: 'init', canvas, ...this._size() }, [canvas])
    }

    _playHere() {
        this._tell = () => {}
        import('./introPlayer.js').then(({ createIntroPlayer }) => {
            if (this.failed) return
            const player = createIntroPlayer((message) => this._heard(message))
            this._tell = (message) => player[message.type]?.(message)
            this._tell({ type: 'init', canvas: this.canvas, ...this._size() })
        }).catch(() => this._fail())
    }

    _heard(message) {
        if (message.name === 'failed') this._fail()
        else this._saw(message)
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
        this._tell({ type: 'start' })
        return this.until('drawing', 1500)
    }

    /** Bring the drawing to a stop; resolves when it is safe to freeze it. */
    hold(limit = 8000) {
        this._tell({ type: 'hold' })
        return this.until('still', limit)
    }

    throwDisc() {
        this._tell({ type: 'release' })
    }

    destroy() {
        window.removeEventListener('resize', this._onResize)
        this._tell({ type: 'stop' })
        this.worker?.terminate()
        this.worker = null
        this.canvas.remove()
        this._fail()
    }
}
