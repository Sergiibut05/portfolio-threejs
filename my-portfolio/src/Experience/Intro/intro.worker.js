/**
 * The intro on its own thread. The island is built and its shaders are compiled
 * while it is on screen, and both block the page's thread for whole seconds;
 * from here the frisbee keeps flying.
 */
import { createIntroPlayer } from './introPlayer.js'

const player = createIntroPlayer((message) => postMessage(message))
self.onmessage = ({ data }) => player[data.type]?.(data)
