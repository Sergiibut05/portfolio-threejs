/**
 * StatsOverlay — the frame's cost in four numbers, behind `#stats`.
 *
 * For checking a change on the device that matters rather than the one it was
 * written on: draw calls and triangles for the whole frame (every pass, shadow
 * and post included), the smoothed frame time, and the dynamic-resolution
 * scale with the pixel ratio it produces.
 *
 * Off without the hash, and then it costs nothing: no DOM, and the renderer's
 * counters keep their default per-render reset.
 */
export default class StatsOverlay {
    static get requested() {
        return window.location.hash === '#stats'
    }

    constructor() {
        this.el = document.createElement('div')
        this.el.setAttribute('aria-hidden', 'true')
        Object.assign(this.el.style, {
            position: 'fixed', left: '8px', bottom: '8px', zIndex: 99999,
            padding: '6px 9px', borderRadius: '6px',
            background: 'rgba(20, 24, 32, 0.72)', color: '#e8f0d8',
            font: '11px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace',
            pointerEvents: 'none', whiteSpace: 'pre'
        })
        document.body.appendChild(this.el)
        this._next = 0
    }

    /**
     * Called once a frame, after the frame was rendered.
     *
     * @param {object} s
     * @param {number} s.draws      draw calls this frame
     * @param {number} s.triangles  triangles this frame
     * @param {number} s.frameMs    smoothed frame time
     * @param {number} s.scale      dynamic-resolution scale (1 = full)
     * @param {number} s.pixelRatio pixel ratio actually rendered
     */
    update(s) {
        // Text twice a second: readable, and no layout work every frame.
        const now = performance.now()
        if (now < this._next) return
        this._next = now + 500
        this.el.textContent =
            `${s.frameMs.toFixed(1)} ms  ${(1000 / s.frameMs).toFixed(0)} fps\n` +
            `draws ${s.draws}  tris ${(s.triangles / 1000).toFixed(0)}k\n` +
            `res ${(s.scale * 100).toFixed(0)}%  pr ${s.pixelRatio.toFixed(2)}`
    }
}
