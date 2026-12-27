import { createIntroScene, RETURN, COVERED, OPENED } from './introScene.js'

const nextFrame = globalThis.requestAnimationFrame
    ? (f) => globalThis.requestAnimationFrame(f)
    : (f) => setTimeout(() => f(performance.now()), 16)

async function load(name) {
    const response = await fetch(`/images/dog/${name}.webp`)
    if (!response.ok) throw new Error(`${name}: ${response.status}`)
    return createImageBitmap(await response.blob())
}

/**
 * Plays the intro on the canvas it is given and says how it goes (the messages
 * are in Intro.js). It does not know where it runs: on a worker
 * (intro.worker.js), or on the page itself where workers cannot be trusted
 * with a canvas.
 *
 * @param {(message: object) => void} post
 * @returns the actions it takes: init, resize, start, hold, release, stop
 */
export function createIntroPlayer(post) {
    let scene = null, canvas = null
    let time = 0, last = null, stopped = false
    const told = new Set()
    /** Once each, with the moment it happened: `since` seconds before now. */
    const tell = (name, since = 0) => {
        if (told.has(name)) return
        told.add(name)
        post({ name, at: performance.timeOrigin + performance.now() - since * 1000 })
    }

    function frame(now) {
        if (stopped) return
        // A long frame is a hitch, not elapsed time: hold, never jump.
        if (last !== null) time += Math.min(Math.max(now - last, 0), 40) / 1000
        last = now
        // Still: the picture is already up, and the GPU has work to do.
        const still = time >= scene.stillAt && time < scene.throwAt - 1
        if (!still || !told.has('still')) scene.draw(time)

        tell('drawing', time)
        if (time >= RETURN) tell('returning', time - RETURN)
        // A few frames in, so that the still picture has reached the screen.
        if (time >= scene.stillAt + 0.05) tell('still')
        if (time >= scene.throwAt) tell('thrown', time - scene.throwAt)
        if (time >= scene.throwAt + COVERED) tell('covered')
        if (time > scene.throwAt + OPENED) { tell('done'); return }
        nextFrame(frame)
    }

    const actions = {
        async init({ canvas: target, width, height }) {
            try {
                canvas = target
                const ctx = canvas.getContext('2d')
                const [body, head, eye] = await Promise.all(['body', 'head', 'eye'].map(load))
                scene = createIntroScene(ctx, { body, head, eye })
                actions.resize({ width, height })
                tell('ready')
            } catch (err) {
                console.warn('intro:', err)
                tell('failed')
            }
        },
        resize({ width, height }) {
            if (!scene) return
            canvas.width = width
            canvas.height = height
            scene.resize(width, height)
            if (last !== null) scene.draw(time)
        },
        start() { nextFrame(frame) },
        hold() { scene.hold(time) },
        release() { scene.release(time) },
        stop() { stopped = true }
    }

    return actions
}
