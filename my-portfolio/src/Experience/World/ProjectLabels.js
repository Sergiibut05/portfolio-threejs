import * as THREE from 'three'
import Experience from '../Experience.js'
import i18n from '../Utils/i18n.js'
import { ATLAS, PropBatch, addPostCollider, lampPostBeam } from './scene/PropParts.js'
import { createStylizedPropNodeMaterial } from './scene/StylizedPropMaterial.js'

/**
 * ProjectLabels — what tells the two collections of projects apart, in wood.
 *
 *   - A plaque on top of each stand, painted on both sides: one collection on
 *     the front, the other on the back. It turns over with its picture, held
 *     between two little uprights.
 *   - The switch between the first two stands: a post (the street lamps' beam)
 *     with one plank per collection. The one being shown is painted in its
 *     colour, the other is bare wood.
 *
 * Every painted face is a piece of one canvas, redrawn when the language or
 * the choice changes. ProjectCarts owns the behaviour.
 */
const FACES = [
    { label: 'overview.projects.groupApps', icon: 'window', colour: ['#3fae98', '#2b8f7c'] },
    { label: 'overview.projects.groupAi', icon: 'sparks', colour: ['#8d6fd1', '#7355b8'] }
]

const PLAQUE = { w: 1.12, h: 0.235, lift: 0.155 }        // lift: its centre over the stand's top
const PLANK = { w: 1.16, h: 0.25 }
const SWITCH = { x: -43.65, y: 0.17, z: 2.3, h: 1.42, planks: [1.2, 0.9] }
const THICK = 0.04
const BEVEL = 0.014

// The canvas: a row per face (plaques, then planks) and a strip of bare wood.
const W = 1024, ROW = 228, STRIP = 112
const H = ROW * 4 + STRIP
const WOOD = ['#c98d61', '#b0714e']      // Tiny_Atlas' wood, light to dark
const CREAM = '#fff4dc'

export default class ProjectLabels {
    /** @param {THREE.Box3[]} stands  bounds of each stand, in the order of the pages */
    constructor(stands) {
        this.experience = new Experience()
        this.shown = 0
        this.colliders = []

        this.canvas = document.createElement('canvas')
        this.canvas.width = W
        this.canvas.height = H
        this.map = new THREE.CanvasTexture(this.canvas)
        this.map.colorSpace = THREE.SRGBColorSpace
        this.map.anisotropy = 8
        const material = createStylizedPropNodeMaterial({ map: this.map })

        // At rest it reads the same from both sides, and only while it turns is
        // the other collection on its back (upside down, so that it lands right).
        this.resting = FACES.map((_, i) => this._plaque(i, i))
        this.halfway = FACES.map((_, i) => this._plaque(i, (i + 1) % FACES.length))
        this.plaques = stands.map((box, i) => {
            const mesh = new THREE.Mesh(this.resting[0], material)
            mesh.name = `ProjectPlaque:${i}`
            mesh.position.set((box.min.x + box.max.x) / 2, box.max.y + PLAQUE.lift, (box.min.z + box.max.z) / 2)
            mesh.castShadow = mesh.receiveShadow = true
            this.experience.scene.add(mesh)
            return mesh
        })

        const planks = new PropBatch({ uv: 2 })
        SWITCH.planks.forEach((y, i) => this._board(planks, PLANK, new THREE.Matrix4()
            .makeRotationZ(i ? -0.012 : 0.016).setPosition(SWITCH.x, SWITCH.y + y, SWITCH.z + 0.115), 2 + i, 2 + i))
        this.planks = new THREE.Mesh(planks.build(), material)
        this.planks.name = 'ProjectSwitch'
        this.planks.castShadow = this.planks.receiveShadow = true
        this.experience.scene.add(this.planks)
        this.position = new THREE.Vector3(SWITCH.x, 0.76, SWITCH.z)
        this.badgeAnchor = new THREE.Vector3(SWITCH.x, SWITCH.y + SWITCH.h + 0.18, SWITCH.z)

        this._buildWood()
        this._draw()
        i18n.on('change', () => this._draw())
        document.fonts?.load('600 100px Fredoka').then(() => this._draw()).catch(() => {})
    }

    /** What does not move: the switch's post and the uprights. One draw. */
    _buildWood() {
        const { postModel, tinyAtlas } = this.experience.resources.items
        const beam = lampPostBeam(postModel)
        const sunk = 0.2, girth = 0.75
        const batch = new PropBatch({ uv: 2 })
        const beamUv = beam.geometry.attributes.uv
        batch.add(beam.geometry, new THREE.Matrix4().makeScale(girth, (SWITCH.h + sunk) / beam.height, girth)
            .setPosition(SWITCH.x, SWITCH.y - sunk, SWITCH.z), (name, x, y, z, i) => [beamUv.getX(i), beamUv.getY(i)])

        for (const { position } of this.plaques) {
            const top = position.y + 0.035, foot = position.y - PLAQUE.lift - 0.03
            for (const side of [-1, 1]) {
                const upright = new THREE.CylinderGeometry(0.028, 0.034, top - foot, 6)
                const cap = new THREE.SphereGeometry(0.042, 8, 6)
                const at = new THREE.Matrix4().setPosition(position.x + side * (PLAQUE.w / 2 + 0.03), (top + foot) / 2, position.z)
                batch.add(upright, at, (name, x, y) => ATLAS.wood(0.9 - 0.6 * (y - foot) / (top - foot)))
                batch.add(cap, at.setPosition(position.x + side * (PLAQUE.w / 2 + 0.03), top + 0.015, position.z), () => ATLAS.wood(0.35))
            }
        }
        this.post = new THREE.Mesh(batch.build(), createStylizedPropNodeMaterial({ map: tinyAtlas }))
        this.post.name = 'ProjectSwitchPost'
        this.post.castShadow = this.post.receiveShadow = true
        this.experience.scene.add(this.post)

        const collider = addPostCollider(this.experience.world?.physics, { ...SWITCH, wide: PLANK.w / 2 })
        if (collider) this.colliders.push(collider)
    }

    _plaque(front, back) {
        const batch = new PropBatch({ uv: 2 })
        this._board(batch, PLAQUE, new THREE.Matrix4(), front, back)
        return batch.build()
    }

    /** A rounded board whose front and back are rows of the canvas. */
    _board(batch, { w, h }, matrix, front, back) {
        const r = 0.05, x = w / 2, y = h / 2
        const shape = new THREE.Shape()
        shape.moveTo(-x + r, -y)
        shape.lineTo(x - r, -y).quadraticCurveTo(x, -y, x, -y + r)
        shape.lineTo(x, y - r).quadraticCurveTo(x, y, x - r, y)
        shape.lineTo(-x + r, y).quadraticCurveTo(-x, y, -x, y - r)
        shape.lineTo(-x, -y + r).quadraticCurveTo(-x, -y, -x + r, -y)
        const g = new THREE.ExtrudeGeometry(shape, {
            depth: THICK, bevelEnabled: true, bevelThickness: BEVEL, bevelSize: BEVEL, bevelOffset: -BEVEL,
            bevelSegments: 2, curveSegments: 4
        }).translate(0, 0, -THICK / 2)
        const p = g.attributes.position.clone(), n = g.attributes.normal.clone()
        const flips = front !== back
        batch.add(g, matrix, (name, _x, _y, _z, i) => {
            const u = p.getX(i) / w + 0.5
            // The rim is bare wood.
            if (Math.abs(n.getZ(i)) < 0.95) return [u, (STRIP - 16) / H * (p.getY(i) / h + 0.5) + 8 / H]
            const isFront = n.getZ(i) > 0
            // Turned over its long side, the back has to come out upright. A
            // plank's back is only ever read from behind.
            const v = (isFront || !flips ? p.getY(i) : -p.getY(i)) / h + 0.5
            const row = isFront ? front : back
            return [isFront || flips ? u : 1 - u, 1 - (row + 1 - v) * ROW / H]
        })
    }

    /** Which collection the planks say is being shown. */
    show(index) {
        this.shown = index
        this._draw()
    }

    /** `turns`: collections gone by, with fractions while it turns. */
    turn(stand, turns) {
        const plaque = this.plaques[stand]
        const from = Math.floor(turns + 1e-6), part = turns - from
        const still = Math.abs(part) < 1e-6
        plaque.geometry = (still ? this.resting : this.halfway)[from % FACES.length]
        plaque.rotation.x = still ? 0 : -part * Math.PI
    }

    _draw() {
        const g = this.canvas.getContext('2d')
        const fill = (y, h, [from, to]) => {
            const grad = g.createLinearGradient(0, y, 0, y + h)
            grad.addColorStop(0, from)
            grad.addColorStop(1, to)
            g.fillStyle = grad
            g.fillRect(0, y, W, h)
        }
        fill(H - STRIP, STRIP, WOOD)
        FACES.forEach((face, i) => {
            fill(i * ROW, ROW, face.colour)
            fill((2 + i) * ROW, ROW, i === this.shown ? face.colour : WOOD)
            this._name(g, face, (i + 0.5) * ROW, 1)
            this._name(g, face, (2.5 + i) * ROW, i === this.shown ? 1 : 0.82)
        })
        this.map.needsUpdate = true
    }

    _name(g, { label, icon }, y, alpha) {
        const text = i18n.t(label)
        const size = 126, gap = 32
        g.save()
        g.globalAlpha = alpha
        g.fillStyle = g.strokeStyle = CREAM
        g.lineCap = g.lineJoin = 'round'
        g.textBaseline = 'middle'
        g.font = `600 ${size}px Fredoka, "Nunito", sans-serif`
        const wide = size + gap + g.measureText(text).width
        const k = Math.min(1, (W - 90) / wide)
        g.translate(W / 2, y)
        g.scale(k, k)
        g.translate(-wide / 2, 0)
        g.save()
        g.translate(size / 2, 0)
        g.scale(size / 100, size / 100)
        ICONS[icon](g)
        g.restore()
        g.fillText(text, size + gap, 7)
        g.restore()
    }
}

/** Each in a 100 × 100 box around the origin. */
const ICONS = {
    window(g) {
        g.lineWidth = 9
        g.beginPath(); g.roundRect(-44, -36, 88, 72, 13); g.stroke()
        g.beginPath(); g.moveTo(-44, -13); g.lineTo(44, -13); g.stroke()
        g.beginPath(); g.moveTo(-14, 2); g.lineTo(-25, 12); g.lineTo(-14, 22); g.moveTo(14, 2); g.lineTo(25, 12); g.lineTo(14, 22); g.stroke()
    },
    sparks(g) {
        const spark = (x, y, r) => {
            g.beginPath()
            g.moveTo(x, y - r)
            g.quadraticCurveTo(x + r * 0.16, y - r * 0.16, x + r, y)
            g.quadraticCurveTo(x + r * 0.16, y + r * 0.16, x, y + r)
            g.quadraticCurveTo(x - r * 0.16, y + r * 0.16, x - r, y)
            g.quadraticCurveTo(x - r * 0.16, y - r * 0.16, x, y - r)
            g.fill()
        }
        spark(-10, 8, 42)
        spark(32, -30, 19)
    }
}
