import * as THREE from 'three'
import { color, mix, texture, uv, vec3 } from 'three/tsl'
import Experience from '../Experience.js'
import i18n from '../Utils/i18n.js'
import { ignoreAO } from './aoMask.js'
import { dayNightTint } from './DayNight.js'
import { ATLAS, PropBatch, addPostCollider, lampPostBeam } from './scene/PropParts.js'
import { createStylizedPropNodeMaterial } from './scene/StylizedPropMaterial.js'

/**
 * SignPost — the finger posts: which way everything is. One by the house and
 * one at the fork before the bridge, three arrows each. Five on a single post
 * was a tall thing nobody read.
 *
 * The street lamps' own beam with wooden arrows on it, in the lamps' and
 * fences' material (see PropParts). The names are painted on a canvas, in the
 * visitor's language, and laid over both faces of each board. Two draws for
 * both posts.
 *
 * `boards` go top to bottom, x and z being the place each one points at. The
 * camera looks north, so a board that pointed straight at a place in the south
 * would be seen edge on: it turns that way up to `turn`, as far as it can
 * still be read. By the house, less to the right: one comes at it from there.
 */
const POSTS = [
    {
        x: -2.35, y: 0.204, z: -1.85, h: 1.66, yaw: 0.12, turn: { left: 0.7, right: 0.15 },
        boards: [
            { label: 'overview.nav.projects', icon: 'star', x: -45.8, z: 2.2 },
            { label: 'game.map.fire', icon: 'flame', x: -14.2, z: 3.1 },
            { label: 'game.map.frisbee', icon: 'disc', x: 6.7, z: 5.7 }
        ]
    },
    {
        x: -28.7, y: 0.204, z: 2.6, h: 1.66, yaw: -0.1, turn: { left: 0.6, right: 0.5 },
        boards: [
            { label: 'overview.nav.projects', icon: 'star', x: -45.8, z: 2.2 },
            { label: 'game.map.social', icon: 'heart', x: -5.0, z: 17.8 },
            { label: 'game.map.beach', icon: 'wave', x: -0.4, z: 40 }
        ]
    }
]
const BOARDS = POSTS.flatMap((post) => post.boards.map((board, row) => ({ ...board, post, row })))

const GIRTH = 0.8                // of the lamps' beam
const TOP = 1.44                 // centre of the first board
const STEP = 0.255
const LENGTH = 0.98              // tail to tip
const HEIGHT = 0.205
const TAIL = 0.21                // how much of it sticks out behind the post
const HEAD = 0.13                // the arrow's point
const THICK = 0.036
const BEVEL = 0.012
const SUNK = 0.2

const ROW = { w: 880, h: 220 }   // canvas pixels a board
const PAINT = '#fff1d6'

const hash = (n) => { const s = Math.sin(n * 91.7 + 4.1) * 43758.5453; return s - Math.floor(s) }

export default class SignPost {
    constructor() {
        this.experience = new Experience()
        this.colliders = []
        this.ready = false
        this._build()
    }

    /** Waits for the lamp's model and the atlas, which arrive late. */
    _build() {
        const { postModel, tinyAtlas } = this.experience.resources.items
        const beam = postModel && tinyAtlas && lampPostBeam(postModel)
        if (!beam) return

        const wood = new PropBatch({ uv: 2 })
        const paint = new PropBatch({ uv: 2 })
        const beamUv = beam.geometry.attributes.uv
        for (const post of POSTS) {
            const stand = new THREE.Matrix4().makeRotationY(post.yaw).setPosition(post.x, post.y - SUNK, post.z)
                .scale(new THREE.Vector3(GIRTH, (post.h + SUNK) / beam.height, GIRTH))
            wood.add(beam.geometry.clone(), stand, (name, x, y, z, i) => [beamUv.getX(i), beamUv.getY(i)])
            const collider = addPostCollider(this.experience.world?.physics, post)
            if (collider) this.colliders.push(collider)
        }
        BOARDS.forEach((board, i) => this._board(wood, paint, board, i, beam.width * GIRTH))

        this.wood = new THREE.Mesh(wood.build(), createStylizedPropNodeMaterial({ map: tinyAtlas }))
        this.wood.name = 'SignPostWood'
        this.wood.castShadow = this.wood.receiveShadow = true
        this.paint = new THREE.Mesh(paint.build(), this._paintMaterial())
        this.paint.name = 'SignPostPaint'
        this.experience.scene.add(this.wood, this.paint)

        this._draw()
        i18n.on('change', () => this._draw())
        // Until the font is in, the canvas falls back to the system's.
        document.fonts?.load(`600 100px Fredoka`).then(() => this._draw()).catch(() => {})
        this.ready = true
    }

    // ── Boards ──────────────────────────────────────────────────────────────

    /** The board's own frame: +x is where it points, y up, centred on the post. */
    _board(wood, paint, { x, z, post, row }, i, postWidth) {
        const right = x > post.x
        const most = right ? post.turn.right : post.turn.left
        const turn = THREE.MathUtils.clamp(Math.atan2(z - post.z, Math.abs(x - post.x)), -most, most)
        const middle = post.y + TOP - row * STEP
        // Which side of the board looks at the camera: its front, pointing
        // right; its back, pointing left. It hangs on that side of the post.
        const facing = right ? 1 : -1
        const yaw = right ? -turn : Math.PI + turn
        const roll = (hash(i) - 0.5) * 0.07
        const lean = post.yaw - yaw
        const out = postWidth / 2 * (Math.abs(Math.cos(lean)) + Math.abs(Math.sin(lean))) + THICK / 2 + BEVEL - 0.01
        const m = new THREE.Matrix4().makeRotationY(yaw)
            .setPosition(post.x, middle, post.z)
            .multiply(new THREE.Matrix4().makeTranslation(0, 0, facing * out))
            .multiply(new THREE.Matrix4().makeRotationZ(roll))

        // Sawn by hand: no two corners quite square.
        const off = (k) => (hash(i * 7 + k) - 0.5) * 0.02
        const x0 = -TAIL, x1 = LENGTH - TAIL - HEAD + off(9) * 3, h = HEIGHT / 2
        const shape = new THREE.Shape()
        shape.moveTo(x0 + off(1), -h + off(2))
        shape.lineTo(x1, -h + off(3))
        shape.lineTo(x1 + HEAD, off(4))
        shape.lineTo(x1, h + off(5))
        shape.lineTo(x0 + off(6), h + off(7))
        shape.lineTo(x0 + 0.035, off(8))      // a notch, like an arrow's feathers
        shape.closePath()
        const board = new THREE.ExtrudeGeometry(shape, {
            depth: THICK, bevelEnabled: true, bevelThickness: BEVEL, bevelSize: BEVEL, bevelOffset: -BEVEL, bevelSegments: 1
        }).translate(0, 0, -THICK / 2)
        const tone = 0.12 * (hash(i + 30) - 0.5)
        wood.add(board, m, (name, x, y) => ATLAS.wood(0.5 + tone + 0.5 * (middle - y) / h))

        // Two nails.
        for (const side of [-1, 1]) {
            const nail = new THREE.CylinderGeometry(0.013, 0.016, 0.012, 7).rotateX(Math.PI / 2 * facing)
                .translate(0, side * h * 0.52, facing * (THICK / 2 + BEVEL + 0.004))
            wood.add(nail, m, () => ATLAS.iron(0.6))
        }

        // The name on both faces, each reading left to right from its side.
        const w = x1 - x0 - 0.05, tall = w * ROW.h / ROW.w
        const v0 = 1 - (i + 1) / BOARDS.length, v1 = 1 - i / BOARDS.length
        for (const face of [1, -1]) {
            const quad = new THREE.PlaneGeometry(w, tall)
            if (face < 0) quad.rotateY(Math.PI)
            const at = quad.attributes.uv.clone()
            quad.translate((x0 + x1) / 2 + 0.03, 0, face * (THICK / 2 + BEVEL + 0.003))
            paint.add(quad, m, (name, x, y, z, k) => [at.getX(k), v0 + (v1 - v0) * at.getY(k)])
        }
    }

    // ── Paint ───────────────────────────────────────────────────────────────

    _paintMaterial() {
        this.canvas = document.createElement('canvas')
        this.canvas.width = ROW.w
        this.canvas.height = ROW.h * BOARDS.length
        this.map = new THREE.CanvasTexture(this.canvas)
        this.map.anisotropy = 8

        // White on black, read as coverage: a transparent canvas would drag
        // the edges of the letters towards black.
        const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 })
        material.name = 'SignPostPaint'
        // A little of its own at night, so it can still be read.
        material.colorNode = color(PAINT).mul(mix(dayNightTint, vec3(1), 0.18))
        material.opacityNode = texture(this.map, uv()).r.mul(0.96)
        ignoreAO(material)
        return material
    }

    _draw() {
        const g = this.canvas.getContext('2d')
        g.fillStyle = '#000'
        g.fillRect(0, 0, this.canvas.width, this.canvas.height)
        g.fillStyle = g.strokeStyle = '#fff'
        g.lineCap = g.lineJoin = 'round'
        g.textBaseline = 'middle'
        BOARDS.forEach(({ label, icon }, i) => {
            const text = i18n.t(label)
            const size = 134, gap = 34
            g.font = `600 ${size}px Fredoka, "Nunito", sans-serif`
            const wide = g.measureText(text).width
            const k = Math.min(1, (ROW.w - 30) / (size + gap + wide))
            g.save()
            g.translate(ROW.w / 2, ROW.h * (i + 0.5))
            g.rotate((hash(i + 50) - 0.5) * 0.03)
            g.scale(k, k)
            g.translate(-(size + gap + wide) / 2, 0)
            g.save()
            g.translate(size / 2, 0)
            g.scale(size / 100, size / 100)
            g.lineWidth = 11
            ICONS[icon](g)
            g.restore()
            g.fillText(text, size + gap, 6)
            g.restore()
        })
        this.map.needsUpdate = true
    }

    update() {
        if (!this.ready) this._build()
    }
}

/** Each in a 100 × 100 box around the origin. */
const ICONS = {
    star(g) {
        g.beginPath()
        for (let i = 0; i < 10; i++) {
            const a = -Math.PI / 2 + i * Math.PI / 5, r = i % 2 ? 20 : 42
            g.lineTo(Math.cos(a) * r, Math.sin(a) * r)
        }
        g.closePath(); g.fill(); g.stroke()
    },
    flame(g) {
        g.beginPath()
        g.moveTo(4, -46)
        g.bezierCurveTo(10, -22, 36, -12, 34, 14)
        g.bezierCurveTo(32, 36, 16, 46, 0, 46)
        g.bezierCurveTo(-18, 46, -34, 34, -34, 13)
        g.bezierCurveTo(-34, -4, -22, -10, -18, -24)
        g.bezierCurveTo(-10, -18, -8, -12, -6, -8)
        g.bezierCurveTo(2, -18, 6, -30, 4, -46)
        g.fill()
    },
    disc(g) {
        g.save(); g.rotate(-0.3)
        g.beginPath(); g.ellipse(0, 0, 46, 24, 0, 0, Math.PI * 2); g.fill()
        g.strokeStyle = '#000'; g.lineWidth = 6
        g.beginPath(); g.ellipse(0, -3, 24, 10, 0, 0, Math.PI * 2); g.stroke()
        g.restore()
    },
    heart(g) {
        g.beginPath()
        g.moveTo(0, 40)
        g.bezierCurveTo(-62, 0, -42, -44, -18, -38)
        g.bezierCurveTo(-8, -36, -2, -28, 0, -20)
        g.bezierCurveTo(2, -28, 8, -36, 18, -38)
        g.bezierCurveTo(42, -44, 62, 0, 0, 40)
        g.fill()
    },
    wave(g) {
        for (const y of [-22, 4, 30]) {
            g.beginPath()
            g.moveTo(-42, y)
            g.bezierCurveTo(-28, y - 20, -14, y - 20, 0, y)
            g.bezierCurveTo(14, y + 20, 28, y + 20, 42, y)
            g.stroke()
        }
    }
}
