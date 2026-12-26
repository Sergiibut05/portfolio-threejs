/**
 * What the intro sounds like: the disc going around, the dog catching it, and
 * the throw. Clips made by tools/synth-intro-sfx.py.
 *
 * Straight on Web Audio rather than through playSfx(), for the timing. The
 * catch happens while the page's thread may be stuck building the island, so
 * it cannot wait for a callback: it is put on the audio clock, which does not
 * get stuck, the moment the disc takes off. The worker then says when the disc
 * is really on its way back, and if its frames ran late the clip is moved.
 *
 * Every `at` is absolute milliseconds (performance.timeOrigin + now), the only
 * clock the page and the worker share.
 */
import { Howler } from 'howler'
import { RETURN } from './introScene.js'

const CLIPS = {
    fly: 0.5,
    catch: 1,      // starts with the disc coming in; the jaws close 0.5 s later
    throw: 0.7
}
const now = () => performance.timeOrigin + performance.now()

export default class IntroSound {
    constructor(audio) {
        this.audio = audio
        this.buffers = {}
        this._return = null
        for (const name in CLIPS) this._load(name)
    }

    /** Decoded offline, so that no audio context exists before the click. */
    async _load(name) {
        try {
            const type = Howler.codecs('webm') ? 'webm' : 'm4a'
            const response = await fetch(`/sounds/intro/${name}.${type}`)
            if (!response.ok) return
            this.buffers[name] = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(await response.arrayBuffer())
        } catch { /* then it is a silent intro */ }
    }

    /** Inside the click: browsers only let a context start there. */
    unlock() {
        try {
            Howler.volume()   // creates the shared context if nothing has yet
            if (Howler.ctx?.state !== 'running') Howler.ctx?.resume()
        } catch { /* */ }
    }

    /** Play a clip as if it had started `at`: later if that is to come, from
     *  the middle if it has gone by. */
    _play(name, at) {
        const ctx = Howler.ctx, buffer = this.buffers[name]
        const gain = this.audio.getSfxGain() * CLIPS[name]
        if (!ctx || ctx.state !== 'running' || !buffer || gain <= 0) return null
        const wait = (at - now()) / 1000
        const source = ctx.createBufferSource(), volume = ctx.createGain()
        source.buffer = buffer
        volume.gain.value = gain
        source.connect(volume).connect(Howler.masterGain)
        source.start(ctx.currentTime + Math.max(0, wait), Math.max(0, -wait))
        return { source, at }
    }

    takeOff(at) {
        this._play('fly', at)
        this._return = this._play('catch', at + RETURN * 1000)
    }

    /** The disc is coming back, and this is when it really started to. */
    comingBack(at) {
        const planned = this._return
        // Close enough, or the news itself is too late to act on.
        if (!planned || Math.abs(at - planned.at) < 25 || now() - at > 150) return
        planned.source.stop()
        this._return = this._play('catch', at)
    }

    thrown(at) { this._play('throw', at) }

    /** The picture is gone: do not let a catch be heard without it. */
    cancel() {
        try { this._return?.source.stop() } catch { /* */ }
        this._return = null
    }
}
