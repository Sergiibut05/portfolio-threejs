/**
 * Plays the intro on its own thread. The island is built and its shaders are
 * compiled while this is on screen, and both block the page's thread for whole
 * seconds; from here the frisbee keeps flying. See Intro.js for the messages.
 */
import { createIntroScene, RETURN, REST, COVERED, OPENED } from './introScene.js'

let scene = null, canvas = null
let time = 0, last = null
const told = new Set()
/** Once each, with the moment it happened: `since` seconds before now. */
const tell = (name, since = 0) => {
    if (told.has(name)) return
    told.add(name)
    postMessage({ name, at: performance.timeOrigin + performance.now() - since * 1000 })
}

const nextFrame = self.requestAnimationFrame
    ? (f) => self.requestAnimationFrame(f)
    : (f) => setTimeout(() => f(performance.now()), 16)

function frame(now) {
    // A long frame is a hitch, not elapsed time: hold, never jump.
    if (last !== null) time += Math.min(Math.max(now - last, 0), 40) / 1000
    last = now
    scene.draw(time)

    tell('drawing', time)
    if (time >= RETURN) tell('returning', time - RETURN)
    if (time >= REST) tell('resting')
    if (time >= scene.throwAt) tell('thrown', time - scene.throwAt)
    if (time >= scene.throwAt + COVERED) tell('covered')
    if (time > scene.throwAt + OPENED) { tell('done'); return }
    nextFrame(frame)
}

async function load(name) {
    const response = await fetch(`/images/dog/${name}.webp`)
    if (!response.ok) throw new Error(`${name}: ${response.status}`)
    return createImageBitmap(await response.blob())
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
    release() { scene.release(time) }
}

self.onmessage = ({ data }) => actions[data.type]?.(data)
