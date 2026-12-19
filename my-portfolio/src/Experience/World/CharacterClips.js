import * as THREE from 'three'

/**
 * Idle clips derived at load time from the Mixamo "happy" idle, so no new
 * asset ships for them.
 *
 * "happy" has two problems as an idle you stare at: it sways a lot, and its
 * head sits ~20 degrees up, which from a low camera reads as staring at the
 * sky. Two derivations fix that while keeping the motion:
 *
 * - `calm`:  every mixamorig bone's motion scaled ×0.5 around its average
 *   pose (hips bob too), then the head levelled to look 2° down. The everyday
 *   idle: alive, but not dancing.
 * - `level`: the full "happy", head levelled the same way. Blended against the
 *   original while humming, by how low the camera is.
 *
 * Only mixamorig tracks are touched (they are the only weighted bones). The
 * Ctrl_* tracks and Hips.position stay in the clip: a clip that does not
 * animate a property makes the mixer blend that property toward the node's
 * rest value, and the clips' Hips.position frame (y ≈ 0.3) is nowhere near
 * the node's, so dropping it would pop the body on every crossfade.
 */

const RIG = /^mixamorig[^.]*\.quaternion$/
const HIPS_POS = 'mixamorigHips.position'

const _q = new THREE.Quaternion()
const _d = new THREE.Quaternion()
const _axis = new THREE.Vector3()

function meanQuat(values) {
    const ref = new THREE.Quaternion().fromArray(values, 0)
    const acc = new THREE.Vector4()
    for (let i = 0; i < values.length; i += 4) {
        _q.fromArray(values, i)
        const s = _q.dot(ref) < 0 ? -1 : 1
        acc.x += _q.x * s; acc.y += _q.y * s; acc.z += _q.z * s; acc.w += _q.w * s
    }
    acc.normalize()
    return new THREE.Quaternion(acc.x, acc.y, acc.z, acc.w)
}

/** Scale the rig's motion around its average pose by k (1 = untouched). */
export function scaleMotion(clip, k, name = clip.name) {
    const out = clip.clone()
    out.name = name
    for (const t of out.tracks) {
        const v = t.values
        if (RIG.test(t.name)) {
            const m = meanQuat(v)
            const mi = m.clone().invert()
            for (let i = 0; i < v.length; i += 4) {
                _d.copy(mi).multiply(_q.fromArray(v, i))
                if (_d.w < 0) _d.set(-_d.x, -_d.y, -_d.z, -_d.w)
                const ang = 2 * Math.acos(Math.min(1, _d.w))
                if (ang < 1e-6) continue
                _axis.set(_d.x, _d.y, _d.z).normalize()
                _d.setFromAxisAngle(_axis, ang * k)
                _q.copy(m).multiply(_d).toArray(v, i)
            }
        } else if (t.name === HIPS_POS) {
            const n = v.length / 3, mean = [0, 0, 0]
            for (let i = 0; i < v.length; i++) mean[i % 3] += v[i] / n
            for (let i = 0; i < v.length; i++) v[i] = mean[i % 3] + (v[i] - mean[i % 3]) * k
        }
    }
    return out
}

/**
 * Plays the clip on the model frame by frame and returns, per frame, the world
 * quaternions of the head, the neck and the neck's parent. The bones' own TRS
 * is saved and restored around it, so the model is left exactly as found
 * (skeleton.pose() would not do: the clips' rest frame is not the bind pose).
 */
function sampleHead(clip, model, bones, fps = 30) {
    const saved = []
    model.traverse((o) => { if (o.isBone) saved.push([o, o.position.clone(), o.quaternion.clone(), o.scale.clone()]) })

    const mixer = new THREE.AnimationMixer(model)
    const action = mixer.clipAction(clip)
    action.play()
    const n = Math.max(2, Math.round(clip.duration * fps) + 1)
    const times = new Float32Array(n)
    const frames = []
    for (let i = 0; i < n; i++) {
        const t = Math.min(clip.duration, i / fps)
        times[i] = t
        action.time = t
        mixer.update(0)
        model.updateMatrixWorld(true)
        frames.push({
            head: bones.head.getWorldQuaternion(new THREE.Quaternion()),
            neck: bones.neck.getWorldQuaternion(new THREE.Quaternion()),
            neckParent: bones.neck.parent.getWorldQuaternion(new THREE.Quaternion()),
        })
    }
    action.stop()
    mixer.uncacheRoot(model)

    for (const [o, p, q, s] of saved) { o.position.copy(p); o.quaternion.copy(q); o.scale.copy(s) }
    model.updateMatrixWorld(true)
    return { times, frames }
}

/**
 * Turn the head's average orientation so it looks `targetPitch` degrees up
 * (negative = slightly down). The neck takes `neckShare` of the turn so it
 * does not all hinge at the skull. The motion around the average is kept.
 */
export function levelHead(clip, model, { targetPitch = -2, neckShare = 0.4, name = clip.name } = {}) {
    const bones = {
        head: model.getObjectByName('mixamorigHead'),
        neck: model.getObjectByName('mixamorigNeck'),
        hips: model.getObjectByName('mixamorigHips'),
        armL: model.getObjectByName('mixamorigLeftArm'),
        armR: model.getObjectByName('mixamorigRightArm'),
    }
    if (Object.values(bones).some((b) => !b)) return clip

    // Body axes from the rest pose, in world space (the samples are too).
    model.updateMatrixWorld(true)
    const p = (b) => b.getWorldPosition(new THREE.Vector3())
    const left = p(bones.armL).sub(p(bones.armR)).normalize()
    const up = p(bones.head).sub(p(bones.hips))
    const fwd = new THREE.Vector3().crossVectors(left, up).normalize()
    const restInv = bones.head.getWorldQuaternion(new THREE.Quaternion()).invert()
    const fwdInHead = fwd.clone().applyQuaternion(restInv)

    const { times, frames } = sampleHead(clip, model, bones)

    const v = new THREE.Vector3()
    let pitch = 0
    for (const f of frames) pitch += Math.asin(THREE.MathUtils.clamp(v.copy(fwdInHead).applyQuaternion(f.head).y, -1, 1))
    pitch /= frames.length

    const corr = pitch - THREE.MathUtils.degToRad(targetPitch)   // + turns the face down
    const neckTurn = new THREE.Quaternion().setFromAxisAngle(left, corr * neckShare)
    const headTurn = new THREE.Quaternion().setFromAxisAngle(left, corr)
    const neckV = new Float32Array(frames.length * 4)
    const headV = new Float32Array(frames.length * 4)
    const nw = new THREE.Quaternion(), local = new THREE.Quaternion()
    frames.forEach((f, i) => {
        nw.copy(neckTurn).multiply(f.neck)
        local.copy(f.neckParent).invert().multiply(nw).toArray(neckV, i * 4)
        local.copy(nw).invert().multiply(_q.copy(headTurn).multiply(f.head)).toArray(headV, i * 4)
    })

    const out = clip.clone()
    out.name = name
    out.tracks = out.tracks.filter((t) => t.name !== 'mixamorigHead.quaternion' && t.name !== 'mixamorigNeck.quaternion')
    out.tracks.push(new THREE.QuaternionKeyframeTrack('mixamorigHead.quaternion', times, headV))
    out.tracks.push(new THREE.QuaternionKeyframeTrack('mixamorigNeck.quaternion', times, neckV))
    return out
}

/** The two derived idles. `happy` is the GLB's clip, `model` the character's root. */
export function deriveIdleClips(happy, model) {
    return {
        calm: levelHead(scaleMotion(happy, 0.5), model, { name: 'idle-calm' }),
        level: levelHead(happy, model, { name: 'happy-level' }),
    }
}
