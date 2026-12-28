// actionengine/character/actionskeleton.js
/**
 * ActionSkeleton / ActionPose — the bone hierarchy and the pose buffer.
 *
 * THE SPLIT THAT MATTERS:
 *   ActionSkeleton = the RIG. Immutable, shared by every character using this model: bone names,
 *                    parents, and rest (bind) offsets. One instance per model, ever.
 *   ActionPose     = one character's CURRENT pose. Per-bone local rotations and offsets, plus the
 *                    world transforms computed from them. One instance PER ENTITY.
 *
 * That split is the whole point. The GLB path mutates node TRS in place on the shared model
 * (glbloader's Animation.update writes straight into Node.translation/rotation), which is fine for
 * one character and corrupts immediately with N players on one rig. Keeping the rig immutable and the
 * pose per-entity is what makes N players — and server-side rewind, where several poses of the same
 * rig must be alive at once — possible at all.
 *
 * WHY A FLAT ARRAY, NOT AN OBJECT TREE: bones are stored topologically sorted (parents always before
 * children), so computing world transforms is one forward pass — no recursion, no allocation. At 60Hz
 * × N players × 25 bones that matters, and it's also what lets a pose be cheaply copied or cached.
 *
 * LAYERING: a pose is just a buffer things write into, which is what makes an animation stack
 * possible — a base clip writes local rotations, an additive aim layer adds to them, an IK pass reads
 * the resulting world transforms and writes corrections back. Nothing here knows about clips, time, or
 * IK; it is only the substrate they share.
 */

/** One bone: a name, a parent index, and a rest offset (and turn) relative to that parent. */
class ActionBone {
    constructor(name, parentIndex, restX, restY, restZ, restQ = null) {
        this.name = name;
        this.parent = parentIndex; // -1 for a root; ALWAYS < this bone's own index
        this.restX = restX;
        this.restY = restY;
        this.restZ = restZ;
        this.restQ = restQ; // {x,y,z,w} against the parent's, or null: not turned at rest
    }
}

class ActionSkeleton {
    /**
     * @param {Array} defs - [{ name, parent: <name|null>, x, y, z }] where x/y/z is the bone's rest
     *                       position in MODEL space (not parent-relative — this converts).
     *                       Optional `rotation`: how the bone is turned at rest, in MODEL space, as
     *                       { x, y, z, w } or [x, y, z, w]. Most Blender rigs have these. Left out: not turned.
     *                       Either way "no rotation" in a pose is always the rest pose, and a rotation is
     *                       about the bone's own axes.
     */
    constructor(defs) {
        this.bones = [];
        this.index = {}; // name -> bone index
        // Where each bone is at rest, in MODEL space, by bone index: what a mesh is bound to.
        this.restX = new Float64Array(defs.length);
        this.restY = new Float64Array(defs.length);
        this.restZ = new Float64Array(defs.length);
        this.restQ = []; // {x,y,z,w}, or null when a bone is not turned at rest

        const byName = {};
        for (const d of defs) byName[d.name] = d;
        // Topological sort: emit a bone only once its parent has been emitted, so the world pass can be
        // a single forward loop. Also catches cycles and dangling parents at build time rather than as
        // a mystery at runtime.
        const emitted = {};
        const visit = (d, stack) => {
            if (emitted[d.name]) return;
            if (stack[d.name]) throw new Error("ActionSkeleton: cycle at bone '" + d.name + "'");
            stack[d.name] = true;
            let parentIndex = -1;
            if (d.parent) {
                const p = byName[d.parent];
                if (!p) throw new Error("ActionSkeleton: bone '" + d.name + "' has unknown parent '" + d.parent + "'");
                visit(p, stack);
                parentIndex = this.index[d.parent];
            }
            stack[d.name] = false;
            const px = parentIndex >= 0 ? byName[d.parent].x : 0;
            const py = parentIndex >= 0 ? byName[d.parent].y : 0;
            const pz = parentIndex >= 0 ? byName[d.parent].z : 0;
            const i = (this.index[d.name] = this.bones.length);
            const turned = ActionSkeleton._turn(d.rotation), above = parentIndex >= 0 ? this.restQ[parentIndex] : null;
            let offset = { x: d.x - px, y: d.y - py, z: d.z - pz }, local = turned;
            if (above) {
                // as the parent sees it, which is itself turned
                offset = ActionPose._qrot(-above.x, -above.y, -above.z, above.w, offset.x, offset.y, offset.z, {});
                const q = turned || { x: 0, y: 0, z: 0, w: 1 };
                local = ActionPose._qmul(-above.x, -above.y, -above.z, above.w, q.x, q.y, q.z, q.w, {});
            }
            this.restX[i] = d.x; this.restY[i] = d.y; this.restZ[i] = d.z;
            this.restQ.push(turned);
            this.bones.push(new ActionBone(d.name, parentIndex, offset.x, offset.y, offset.z, local));
            emitted[d.name] = true;
        };
        for (const d of defs) visit(d, {});
        /** Is any bone turned at rest? */
        this.turned = this.restQ.some((q) => q !== null);
    }

    // { x, y, z, w } or [x, y, z, w] -> a unit quaternion, null for none
    static _turn(q) {
        if (!q) return null;
        const [x, y, z, w] = Array.isArray(q) ? q : [q.x, q.y, q.z, q.w], n = Math.hypot(x, y, z, w) || 1;
        if (Math.abs(w) / n > 1 - 1e-12) return null;
        return { x: x / n, y: y / n, z: z / n, w: w / n };
    }

    get count() { return this.bones.length; }

    /** Bone index by name, or -1. */
    boneIndex(name) {
        const i = this.index[name];
        return i === undefined ? -1 : i;
    }

    /** A fresh pose for this skeleton, sitting at rest. */
    createPose() { return new ActionPose(this); }
}

/**
 * One character's pose. Layers write into `localPitch` and `offsetX/Y/Z`; `update()` composes the
 * chain into world transforms. Everything is a preallocated typed array — a pose is rebuilt every
 * tick per player, so it must not allocate.
 *
 * IN THE WORLD, OR NOT. Left alone, everything comes out in the model's own space and whoever draws it
 * moves the object. After `place(position, rotation, scale)` it comes out in the world instead, which is
 * what anything that touches the world wants (feet on the ground, a hand on a door, hair in the wind):
 *
 *     pose.reset();                                   // then clips, layers: rotate, setQuat, translate ...
 *     pose.place(hero.position, hero.yaw);            // optional
 *     pose.update();
 *     pose.point("handR", [0.4, 1.1, 0]);             // where that spot of the rest pose is now
 *     object.getBoneMatrices = () => pose.matrices(); // what the renderer asks for. A placed pose: leave object.position at 0
 */
class ActionPose {
    constructor(skeleton) {
        this.skeleton = skeleton;
        const n = skeleton.count;
        this.localPitch = new Float32Array(n);
        this.localYaw = new Float32Array(n);
        this.localRoll = new Float32Array(n);
        // QUATERNION channel, alongside the Euler one.
        //
        // The Euler channels are additive and read well for hand-authored layers ("pitch the spine by
        // 0.5"), but they cannot represent an arbitrary rotation without gimbal loss — a clip bone
        // carrying a genuine 3-axis quaternion round-trips to Euler and back wrong. That is not
        // hypothetical: an authored crouch was the first clip to expose it, and it came out as a
        // standing figure with scattered limbs.
        //
        // So a bone has BOTH. `setQuat` writes an exact rotation (clips, IK); `rotate` keeps adding
        // Euler on top (aim layer, weapon hold). `update` multiplies the quaternion by the Euler part,
        // so the two compose instead of competing.
        this.localQX = new Float32Array(n);
        this.localQY = new Float32Array(n);
        this.localQZ = new Float32Array(n);
        this.localQW = new Float32Array(n);
        this.offsetX = new Float32Array(n);
        this.offsetY = new Float32Array(n);
        this.offsetZ = new Float32Array(n);
        // SCALE, per bone. An artist squashing a limb in Blender exports as bone scale, not as a
        // rotation — so without this channel that limb simply stays full length in game, which is
        // exactly what a hand-squashed crouch looked like.
        //
        // Scale affects the CHILD's placement (a half-length thigh puts the knee half as far down) and
        // the part's own geometry. It accumulates down the chain like rotation does.
        this.scaleX = new Float32Array(n);
        this.scaleY = new Float32Array(n);
        this.scaleZ = new Float32Array(n);
        this.worldScaleX = new Float32Array(n);
        this.worldScaleY = new Float32Array(n);
        this.worldScaleZ = new Float32Array(n);
        this.scaleX.fill(1); this.scaleY.fill(1); this.scaleZ.fill(1);
        this.worldScaleX.fill(1); this.worldScaleY.fill(1); this.worldScaleZ.fill(1);
        this.worldX = new Float32Array(n);
        this.worldY = new Float32Array(n);
        this.worldZ = new Float32Array(n);
        this.worldPitch = new Float32Array(n);
        this.worldYaw = new Float32Array(n);
        this.worldRoll = new Float32Array(n);
        // World-space rotation as a quaternion — what the mesh and hit volumes should read once they
        // need more than pitch.
        this.worldQX = new Float32Array(n);
        this.worldQY = new Float32Array(n);
        this.worldQZ = new Float32Array(n);
        this.worldQW = new Float32Array(n);
        this.localQW.fill(1);
        this.worldQW.fill(1);
        // SHIFT: moves a bone in its PARENT's axes (a magazine out of a gun, a slide back). `offset` moves it in its own.
        this.shiftX = new Float32Array(n);
        this.shiftY = new Float32Array(n);
        this.shiftZ = new Float32Array(n);
        // SIZE of what hangs on this bone alone. Unlike scale it moves nothing below it. 0 hides it.
        this.size = new Float32Array(n).fill(1);
        this.placed = null; // { x, y, z, q, scale }: see place()
        this._matrices = null;
    }

    /**
     * Where the whole body is. Stays until it is changed; `place(null)` goes back to the model's own space.
     * @param {Vector3|number[]|null} position
     * @param {Quaternion|number[]|number} [rotation]  a quaternion, or just a heading in radians
     * @param {number} [scale=1]
     */
    place(position, rotation = 0, scale = 1) {
        if (!position) { this.placed = null; return this; }
        const p = ActionPose._xyz(position);
        const q = typeof rotation === "number" ? { x: 0, y: Math.sin(rotation / 2), z: 0, w: Math.cos(rotation / 2) }
            : ActionSkeleton._turn(rotation) || { x: 0, y: 0, z: 0, w: 1 };
        this.placed = { x: p.x, y: p.y, z: p.z, q, scale };
        return this;
    }

    /** Zero every layer contribution — call before rebuilding a pose from its layers. */
    reset() {
        this.localPitch.fill(0);
        this.localYaw.fill(0);
        this.localRoll.fill(0);
        this.localQX.fill(0);
        this.localQY.fill(0);
        this.localQZ.fill(0);
        this.localQW.fill(1); // identity, not zero — a zero quaternion is not a rotation
        this.offsetX.fill(0);
        this.offsetY.fill(0);
        this.offsetZ.fill(0);
        this.scaleX.fill(1); // 1, not 0 — an unscaled bone is unit scale
        this.scaleY.fill(1);
        this.scaleZ.fill(1);
        this.shiftX.fill(0);
        this.shiftY.fill(0);
        this.shiftZ.fill(0);
        this.size.fill(1);
    }

    /** Set a bone's local scale. Replaces, like `setQuat` — a clip states what the scale IS. */
    setScale(boneIndex, x, y, z) {
        if (boneIndex < 0) return;
        this.scaleX[boneIndex] = x;
        this.scaleY[boneIndex] = y;
        this.scaleZ[boneIndex] = z;
    }

    /**
     * Set a bone's local rotation EXACTLY, from a quaternion. Replaces rather than accumulates — a clip
     * states what the rotation IS, unlike a layer that nudges it.
     */
    setQuat(boneIndex, x, y, z, w) {
        if (boneIndex < 0) return;
        this.localQX[boneIndex] = x;
        this.localQY[boneIndex] = y;
        this.localQZ[boneIndex] = z;
        this.localQW[boneIndex] = w;
    }

    /** Add a local rotation to one bone (additive, so layers compose). No-op for an unknown bone. */
    rotate(boneIndex, pitch, yaw, roll) {
        if (boneIndex < 0) return;
        this.localPitch[boneIndex] += pitch || 0;
        this.localYaw[boneIndex] += yaw || 0;
        this.localRoll[boneIndex] += roll || 0;
    }

    /**
     * Add a local translation to one bone — the squash/stretch channel. Moves the bone away from its
     * parent, carrying its descendants, so it lengthens the gap the bone spans.
     *
     * Applied in the bone's OWN rotated frame (after this bone's rotation, before its children's), so
     * a stretch runs along the axis this bone points down — not along the parent's. That distinction
     * matters on a chain: stretching the neck should follow where the neck is pointing, not where the
     * spine below it is.
     */
    translate(boneIndex, x, y, z) {
        if (boneIndex < 0) return;
        this.offsetX[boneIndex] += x || 0;
        this.offsetY[boneIndex] += y || 0;
        this.offsetZ[boneIndex] += z || 0;
    }

    /** Move a bone in its PARENT's axes, whatever way it is turned itself. Adds up, like `translate`. */
    shift(boneIndex, x, y, z) {
        if (boneIndex < 0) return;
        this.shiftX[boneIndex] += x || 0;
        this.shiftY[boneIndex] += y || 0;
        this.shiftZ[boneIndex] += z || 0;
    }

    /**
     * Compose local transforms into world transforms — one forward pass, parents before children
     * (guaranteed by the skeleton's topological order). This is what a hierarchy buys: rotating one
     * bone moves everything below it with no membership list.
     * `from`: only that bone and those after it, when nothing before it has changed.
     */
    update(from = 0) {
        const bones = this.skeleton.bones, placed = this.placed;
        for (let i = from; i < bones.length; i++) {
            const b = bones[i];
            const p = b.parent;

            // LOCAL rotation = the exact quaternion (a clip) composed with the Euler layers stacked on
            // top (aim, weapon hold). Multiplying rather than choosing is what lets a clip and a layer
            // both drive one bone — the crouch bends the knee, the aim layer still pitches the spine.
            const q = ActionPose._eulerToQuat(this.localPitch[i], this.localYaw[i], this.localRoll[i]);
            const lq = ActionPose._qmul(
                this.localQX[i], this.localQY[i], this.localQZ[i], this.localQW[i],
                q.x, q.y, q.z, q.w, ActionPose._q1
            );
            // (turned at rest: that comes first, and the pose is about the axes it leaves the bone with)
            if (b.restQ) ActionPose._qmul(b.restQ.x, b.restQ.y, b.restQ.z, b.restQ.w, lq.x, lq.y, lq.z, lq.w, lq);
            if (p < 0 && placed) ActionPose._qmul(placed.q.x, placed.q.y, placed.q.z, placed.q.w, lq.x, lq.y, lq.z, lq.w, lq);

            // WORLD rotation accumulates down the chain by quaternion multiply. Euler addition (what
            // this used to do) is only correct when every rotation shares an axis; a real clip does not.
            if (p < 0) {
                this.worldQX[i] = lq.x; this.worldQY[i] = lq.y;
                this.worldQZ[i] = lq.z; this.worldQW[i] = lq.w;
            } else {
                const w = ActionPose._qmul(
                    this.worldQX[p], this.worldQY[p], this.worldQZ[p], this.worldQW[p],
                    lq.x, lq.y, lq.z, lq.w, ActionPose._q2
                );
                this.worldQX[i] = w.x; this.worldQY[i] = w.y;
                this.worldQZ[i] = w.z; this.worldQW[i] = w.w;
            }
            // Euler world channels stay populated: the mesh and the hit volumes still read `worldPitch`
            // to tip a limb, and the aim layer is pitch-only, so this remains exact for them.
            this.worldPitch[i] = (p >= 0 ? this.worldPitch[p] : 0) + this.localPitch[i];
            this.worldYaw[i] = (p >= 0 ? this.worldYaw[p] : 0) + this.localYaw[i];
            this.worldRoll[i] = (p >= 0 ? this.worldRoll[p] : 0) + this.localRoll[i];

            // Scale accumulates down the chain, same as rotation: a half-length thigh also halves how
            // far everything below it reaches.
            this.worldScaleX[i] = (p >= 0 ? this.worldScaleX[p] : 1) * this.scaleX[i];
            this.worldScaleY[i] = (p >= 0 ? this.worldScaleY[p] : 1) * this.scaleY[i];
            this.worldScaleZ[i] = (p >= 0 ? this.worldScaleZ[p] : 1) * this.scaleZ[i];

            if (p < 0) {
                this.worldX[i] = b.restX + this.offsetX[i];
                this.worldY[i] = b.restY + this.offsetY[i];
                this.worldZ[i] = b.restZ + this.offsetZ[i];
                if (this.shiftX[i] || this.shiftY[i] || this.shiftZ[i]) {
                    this.worldX[i] += this.shiftX[i]; this.worldY[i] += this.shiftY[i]; this.worldZ[i] += this.shiftZ[i];
                }
                if (placed) {
                    const k = placed.scale, w = ActionPose._qrot(placed.q.x, placed.q.y, placed.q.z, placed.q.w,
                        this.worldX[i] * k, this.worldY[i] * k, this.worldZ[i] * k, ActionPose._v1);
                    this.worldX[i] = placed.x + w.x; this.worldY[i] = placed.y + w.y; this.worldZ[i] = placed.z + w.z;
                    this.worldScaleX[i] *= k; this.worldScaleY[i] *= k; this.worldScaleZ[i] *= k;
                }
                continue;
            }
            // The bone's REST offset is SCALED by the parent's accumulated scale, then rotated by the
            // parent's accumulated rotation — that is what places the bone. Scaling before rotating is
            // what makes a squashed thigh actually pull the knee up rather than just squashing pixels.
            const r = ActionPose._qrot(
                this.worldQX[p], this.worldQY[p], this.worldQZ[p], this.worldQW[p],
                (b.restX + this.shiftX[i]) * this.worldScaleX[p],
                (b.restY + this.shiftY[i]) * this.worldScaleY[p],
                (b.restZ + this.shiftZ[i]) * this.worldScaleZ[p],
                ActionPose._v1
            );
            // The STRETCH offset rotates by THIS bone's accumulated rotation instead, so it runs along
            // the axis this bone points down (see translate()).
            //
            const o = ActionPose._qrot(
                this.worldQX[i], this.worldQY[i], this.worldQZ[i], this.worldQW[i],
                this.offsetX[i], this.offsetY[i], this.offsetZ[i], ActionPose._v2
            );
            if (placed) { o.x *= placed.scale; o.y *= placed.scale; o.z *= placed.scale; }
            this.worldX[i] = this.worldX[p] + r.x + o.x;
            this.worldY[i] = this.worldY[p] + r.y + o.y;
            this.worldZ[i] = this.worldZ[p] + r.z + o.z;
        }
    }

    // ================================================================ what the pose says, after update()

    /** Where a spot of the REST pose (model space) is now, if it hangs on this bone (a name or an index). */
    point(bone, p) {
        const i = this._bone(bone), s = this.skeleton, v = ActionPose._xyz(p);
        const u = this._unturn(i, v.x - s.restX[i], v.y - s.restY[i], v.z - s.restZ[i]);
        const r = ActionPose._qrot(this.worldQX[i], this.worldQY[i], this.worldQZ[i], this.worldQW[i],
            u.x * this.worldScaleX[i], u.y * this.worldScaleY[i], u.z * this.worldScaleZ[i], {});
        return new Vector3(this.worldX[i] + r.x, this.worldY[i] + r.y, this.worldZ[i] + r.z);
    }

    /** Where a direction of the REST pose points now, for something on this bone. */
    direction(bone, d) {
        const i = this._bone(bone), v = ActionPose._xyz(d), u = this._unturn(i, v.x, v.y, v.z);
        const r = ActionPose._qrot(this.worldQX[i], this.worldQY[i], this.worldQZ[i], this.worldQW[i], u.x, u.y, u.z, {});
        return new Vector3(r.x, r.y, r.z);
    }

    /** Where the bone itself is now. */
    position(bone) {
        const i = this._bone(bone);
        return new Vector3(this.worldX[i], this.worldY[i], this.worldZ[i]);
    }

    /**
     * One matrix for each bone, taking the mesh from the rest pose to this one: what `getBoneMatrices` on a RenderableObject
     * gives the renderer. The same array every time, filled anew. `into`: fill that one instead.
     */
    matrices(into) {
        const s = this.skeleton, n = s.count;
        const all = into || this._matrices || (this._matrices = Array.from({ length: n }, () => new Float32Array(16)));
        for (let i = 0; i < n; i++) {
            const m = all[i], k = this.size[i];
            const x = this.worldQX[i], y = this.worldQY[i], z = this.worldQZ[i], w = this.worldQW[i];
            const sx = this.worldScaleX[i] * k, sy = this.worldScaleY[i] * k, sz = this.worldScaleZ[i] * k;
            m[0] = (1 - 2 * (y * y + z * z)) * sx; m[1] = 2 * (x * y + w * z) * sx; m[2] = 2 * (x * z - w * y) * sx; m[3] = 0;
            m[4] = 2 * (x * y - w * z) * sy; m[5] = (1 - 2 * (x * x + z * z)) * sy; m[6] = 2 * (y * z + w * x) * sy; m[7] = 0;
            m[8] = 2 * (x * z + w * y) * sz; m[9] = 2 * (y * z - w * x) * sz; m[10] = (1 - 2 * (x * x + y * y)) * sz; m[11] = 0;
            const q = s.restQ[i];
            if (q) {
                // the mesh was bound to a bone that was already turned: that is undone first
                const a = 2 * (q.x * q.y + q.w * q.z), b = 2 * (q.x * q.z - q.w * q.y), c = 2 * (q.x * q.y - q.w * q.z);
                const d = 2 * (q.y * q.z + q.w * q.x), e = 2 * (q.x * q.z + q.w * q.y), f = 2 * (q.y * q.z - q.w * q.x);
                const xx = 1 - 2 * (q.y * q.y + q.z * q.z), yy = 1 - 2 * (q.x * q.x + q.z * q.z), zz = 1 - 2 * (q.x * q.x + q.y * q.y);
                for (let r = 0; r < 3; r++) {
                    const A = m[r], B = m[4 + r], C = m[8 + r];
                    m[r] = A * xx + B * c + C * e;
                    m[4 + r] = A * a + B * yy + C * f;
                    m[8 + r] = A * b + B * d + C * zz;
                }
            }
            const X = s.restX[i], Y = s.restY[i], Z = s.restZ[i];
            m[12] = this.worldX[i] - (m[0] * X + m[4] * Y + m[8] * Z);
            m[13] = this.worldY[i] - (m[1] * X + m[5] * Y + m[9] * Z);
            m[14] = this.worldZ[i] - (m[2] * X + m[6] * Y + m[10] * Z);
            m[15] = 1;
        }
        return all;
    }

    // ================================================================ reaching. After update(); what hangs on the bones comes along at once
    //
    //   pose.reach("armR", "foreR", "handR", door.handle, { pole: [0, -1, -0.5] });     // two bones, and the end of them
    //   pose.aim("head", [0, 0, 1], enemy, { limit: 1.2 });                              // turn a bone to look at something
    //
    // A target is a point ([x, y, z] or a Vector3), or anything with a `.position`: an object, an ActionSpot (a place ON
    // something, another pose for instance), an ActionGrip (goes from one to the next). In the world if the pose is placed,
    // else in the model's own space.

    /**
     * Bend a limb so that its end is at the target. `a` and `b` are the bones that turn (upper arm, forearm), `c` the one that gets there.
     * @param {Object} [o]
     *   @param {number} [o.weight=1]     how much of the way: 0 leaves the pose, ease it in and out
     *   @param {number[]|Vector3} [o.pole]   the way the elbow or knee points. Left out: the way it is bent already
     *   @param {Quaternion} [o.rotation] how `c` is turned then. Left out: it goes along with the limb. An ActionSpot has one to give
     *   @param {number[]} [o.hinge]      the axis the elbow turns about, in the rest pose: keeps the limb from twisting
     *   @param {number} [o.swing]        how fast the elbow may go round, radians a second (16 is good), with `dt`: it can't flip across in one frame
     * @returns {number} how far from the target the end still is, at full weight
     */
    reach(a, b, c, target, o = {}) {
        const w = o.weight === undefined ? 1 : o.weight, turns = this.reachTurns(a, b, c, target, o);
        if (w <= 0 || !turns.a) return turns.missed;
        const A = this._bone(a), B = this._bone(b), C = this._bone(c), V = ActionPose;
        const la = this._asLocal(A, turns.a, this._above(A)), lb = this._asLocal(B, turns.b, turns.a), lc = turns.c ? this._asLocal(C, turns.c, this._under(C, B, turns.b)) : null;
        const oldA = this._local(A), oldB = this._local(B), oldC = this._local(C);
        this._setLocal(A, V._slerp(oldA, la, w));
        this._setLocal(B, V._slerp(oldB, lb, w));
        if (lc) this._setLocal(C, w >= 1 ? lc : V._slerp(oldC, lc, w));
        this.update(A);
        return turns.missed;
    }

    /**
     * What reach() would turn the bones to, without doing it: { a, b, c, missed }, rotations as everybody outside sees them (c only
     * with `rotation`). It looks at where the three bones are now and at nothing else, so a rig that keeps its own bones can use it.
     */
    reachTurns(a, b, c, target, o = {}) {
        const A = this._bone(a), B = this._bone(b), C = this._bone(c), V = ActionPose;
        const t = ActionSpot.point(target), pa = this.position(A), pb = this.position(B), pc = this.position(C);
        const upper = pb.sub(pa), lower = pc.sub(pb), l1 = upper.length(), l2 = lower.length(), far = new Vector3(t.x - pa.x, t.y - pa.y, t.z - pa.z);
        const direct = pc.sub(pa), way = far.length() > 1e-6 ? far.normalize() : direct.length() > 1e-6 ? direct.normalize() : new Vector3(0, -1, 0);
        const L = Math.max(Math.abs(l1 - l2) * 1.05 + 1e-4, Math.min((l1 + l2) * 0.9985, far.length()));
        const missed = Math.abs(far.length() - L);
        if (l1 < 1e-6 || l2 < 1e-6) return { missed };

        // which way it bends
        let pole = o.pole ? V._xyz(o.pole) : upper.sub(direct.mult(upper.dot(direct) / Math.max(direct.dot(direct), 1e-9)));
        if (!o.pole && pole.length() < 1e-4 * l1) pole = o.hinge ? this.direction(A, o.hinge).cross(way) : V._square(new Vector3(0, 1, 0), way);
        let bend = V._square(pole, way);
        if (o.swing && o.dt !== undefined) {
            // (remembered as the body sees it, so a somersault doesn't count)
            const q = this.placed ? this.placed.q : { x: 0, y: 0, z: 0, w: 1 }, memory = this._bends || (this._bends = {}), was = memory[A];
            if (was) {
                const from = V._square(V._qrot(q.x, q.y, q.z, q.w, was.x, was.y, was.z, {}), way), across = way.cross(from), most = o.swing * o.dt;
                const angle = Math.max(-most, Math.min(most, Math.atan2(from.cross(bend).dot(way), from.dot(bend))));
                bend = from.mult(Math.cos(angle)).add(across.mult(Math.sin(angle)));
            }
            memory[A] = V._qrot(-q.x, -q.y, -q.z, q.w, bend.x, bend.y, bend.z, {});
        }

        const cos = Math.max(-1, Math.min(1, (l1 * l1 + L * L - l2 * l2) / (2 * l1 * L)));
        const elbow = way.mult(l1 * cos).add(bend.mult(l1 * Math.sqrt(1 - cos * cos))), end = way.mult(L);      // (from the shoulder)
        const wa = this._world(A), wb = this._world(B);
        let turnA = V._arc(upper, elbow);
        if (o.hinge) {
            const axis = elbow.normalize(), h = this.direction(A, o.hinge), now = V._square(V._qrot(turnA.x, turnA.y, turnA.z, turnA.w, h.x, h.y, h.z, {}), axis), want = V._square(way.cross(bend), axis);
            const half = Math.atan2(now.cross(want).dot(axis), now.dot(want)) / 2, s = Math.sin(half);
            turnA = V._qmul(axis.x * s, axis.y * s, axis.z * s, Math.cos(half), turnA.x, turnA.y, turnA.z, turnA.w, {});
        }
        const carried = V._qrot(turnA.x, turnA.y, turnA.z, turnA.w, lower.x, lower.y, lower.z, {}), turnB = V._arc(carried, end.sub(elbow)), times = (p, q) => V._qmul(p.x, p.y, p.z, p.w, q.x, q.y, q.z, q.w, {});
        const qa = times(turnA, wa), qb = times(turnB, times(turnA, wb));
        return { a: qa, b: qb, c: o.rotation ? V._unit(o.rotation) : null, missed };
    }

    /**
     * Turn a bone so that `forward` (a direction of the REST pose: a face's [0, 0, 1], a barrel) points at the target.
     * @param {Object} [o]
     *   @param {number} [o.weight=1]
     *   @param {number} [o.limit]      radians it may turn from where the pose has it: a neck only goes so far
     *   @param {number[]} [o.from]     the spot of the rest pose that does the looking. Left out: the bone itself
     * @returns {number} the angle that was asked for, so you can tell when it is too much
     */
    aim(bone, forward, target, o = {}) {
        const i = this._bone(bone), V = ActionPose, t = ActionSpot.point(target), p = o.from ? this.point(i, o.from) : this.position(i);
        const now = this.direction(i, forward).normalize(), to = new Vector3(t.x - p.x, t.y - p.y, t.z - p.z);
        if (to.length() < 1e-6) return 0;
        const angle = Math.acos(Math.max(-1, Math.min(1, now.dot(to.normalize()))));
        const share = (o.weight === undefined ? 1 : o.weight) * (o.limit !== undefined && angle > o.limit ? o.limit / angle : 1);
        if (share <= 0) return angle;
        const turn = V._slerp({ x: 0, y: 0, z: 0, w: 1 }, V._arc(now, to), share), w = this._world(i);
        this.turnTo(i, V._qmul(turn.x, turn.y, turn.z, turn.w, w.x, w.y, w.z, w.w, {}));
        return angle;
    }

    /** Turn a bone to exactly this, as everybody outside sees it. What hangs on it comes along. */
    turnTo(bone, rotation) {
        const i = this._bone(bone);
        this._setLocal(i, this._asLocal(i, ActionPose._unit(rotation), this._above(i)));
        this.update(i);
    }

    /** A place on this pose: see ActionSpot. */
    spot(bone, point) { return new ActionSpot(this, point, bone); }

    /** Forget which way the elbows were (after a teleport or a cut). */
    settle() { this._bends = null; }

    // ---- rotations of one bone: in the world, and as the pose stores them
    _world(i) { return { x: this.worldQX[i], y: this.worldQY[i], z: this.worldQZ[i], w: this.worldQW[i] }; }
    _above(i) {
        const p = this.skeleton.bones[i].parent;
        return p >= 0 ? this._world(p) : this.placed ? this.placed.q : { x: 0, y: 0, z: 0, w: 1 };
    }
    // what is above `i` once `moved` has been turned to `q` (a wrist may have a bone between it and the elbow)
    _under(i, moved, q) {
        const p = this.skeleton.bones[i].parent;
        if (p === moved) return q;
        const w = this._world(moved), v = this._world(p), V = ActionPose, back = V._qmul(-w.x, -w.y, -w.z, w.w, v.x, v.y, v.z, v.w, {});
        return V._qmul(q.x, q.y, q.z, q.w, back.x, back.y, back.z, back.w, {});
    }
    _asLocal(i, q, above) {
        const V = ActionPose, l = V._qmul(-above.x, -above.y, -above.z, above.w, q.x, q.y, q.z, q.w, {}), r = this.skeleton.bones[i].restQ;
        return r ? V._qmul(-r.x, -r.y, -r.z, r.w, l.x, l.y, l.z, l.w, l) : l;
    }
    _local(i) {
        const e = ActionPose._eulerToQuat(this.localPitch[i], this.localYaw[i], this.localRoll[i]);
        return ActionPose._qmul(this.localQX[i], this.localQY[i], this.localQZ[i], this.localQW[i], e.x, e.y, e.z, e.w, {});
    }
    _setLocal(i, q) {
        this.localPitch[i] = this.localYaw[i] = this.localRoll[i] = 0;
        this.setQuat(i, q.x, q.y, q.z, q.w);
    }

    _bone(bone) {
        const i = typeof bone === "number" ? bone : this.skeleton.boneIndex(bone);
        if (!(i >= 0)) throw new Error("ActionPose: no bone '" + bone + "'");
        return i;
    }

    _unturn(i, x, y, z) {
        const q = this.skeleton.restQ[i];
        return q ? ActionPose._qrot(-q.x, -q.y, -q.z, q.w, x, y, z, {}) : { x, y, z };
    }

    static _xyz(p) { return Array.isArray(p) ? { x: p[0], y: p[1], z: p[2] } : p; }

    static _unit(q) { return ActionSkeleton._turn(q) || { x: 0, y: 0, z: 0, w: 1 }; }

    // the part of v that is square to the unit vector n, one long
    static _square(v, n) {
        const d = v.x * n.x + v.y * n.y + v.z * n.z, r = new Vector3(v.x - n.x * d, v.y - n.y * d, v.z - n.z * d), l = r.length();
        if (l > 1e-6) return r.mult(1 / l);
        return ActionPose._square(Math.abs(n.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 }, n);
    }

    // the shortest turn from one direction to another
    static _arc(from, to) {
        const a = new Vector3(from.x, from.y, from.z).normalize(), b = new Vector3(to.x, to.y, to.z).normalize(), d = a.dot(b);
        if (d < -0.999999) { const s = ActionPose._square({ x: 1, y: 0.2, z: 0.1 }, a); return { x: s.x, y: s.y, z: s.z, w: 0 }; }
        const c = a.cross(b), n = Math.hypot(c.x, c.y, c.z, 1 + d);
        return { x: c.x / n, y: c.y / n, z: c.z / n, w: (1 + d) / n };
    }

    static _slerp(a, b, t) {
        if (t >= 1) return b;
        let d = a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w;
        const s = d < 0 ? -1 : 1;
        d = Math.min(1, d * s);
        const angle = Math.acos(d), k = Math.sin(angle), p = k < 1e-5 ? 1 - t : Math.sin((1 - t) * angle) / k, q = (k < 1e-5 ? t : Math.sin(t * angle) / k) * s;
        const x = a.x * p + b.x * q, y = a.y * p + b.y * q, z = a.z * p + b.z * q, w = a.w * p + b.w * q, n = Math.hypot(x, y, z, w) || 1;
        return { x: x / n, y: y / n, z: z / n, w: w / n };
    }
}

/**
 * ActionSpot - a place ON something, that goes wherever that goes: a handle on a door, the magazine of a gun, the palm of a hand.
 *
 *     const grip = gun.pose.spot("mag", [0, -0.08, -0.02]);       // on a bone; the point is where it is in the rest pose
 *     const knob = new ActionSpot(door, [0.8, 1, 0.05]);          // on any object with a position (and a rotation and scale)
 *
 *     spot.position      where it is now      spot.rotation      how that thing has been turned
 *
 * Whatever takes a `.position` takes a spot: pose.reach and pose.aim, a camera's target, a sound's position.
 */
class ActionSpot {
    /** @param {Object} on   an ActionPose (with `bone`) or anything with a `.position` */
    constructor(on, point = [0, 0, 0], bone = null) {
        this.on = on;
        this.at = point;
        this.bone = bone === null ? null : on._bone(bone);
        this.turned = null;             // turned against what it is on: see keep()
    }

    get position() {
        if (this.bone !== null) return this.on.point(this.bone, ActionPose._xyz(this.at));
        const p = ActionSpot.point(this.on), a = ActionPose._xyz(this.at), q = this.on.rotation, s = this.on.scale, k = s === undefined ? 1 : s, x = (n) => (typeof k === "number" ? k : k[n]);
        const v = { x: a.x * x("x"), y: a.y * x("y"), z: a.z * x("z") }, r = q ? ActionPose._qrot(q.x, q.y, q.z, q.w, v.x, v.y, v.z, {}) : v;
        return new Vector3(p.x + r.x, p.y + r.y, p.z + r.z);
    }

    get rotation() {
        const q = this._base(), t = this.turned, r = t ? ActionPose._qmul(q.x, q.y, q.z, q.w, t.x, t.y, t.z, t.w, {}) : q;
        return new Quaternion(r.x, r.y, r.z, r.w);
    }

    /** From here on `rotation` is this, and turns along: for a thing that is picked up as it lies. */
    keep(rotation) {
        const b = this._base(), q = ActionPose._unit(rotation);
        this.turned = ActionPose._qmul(-b.x, -b.y, -b.z, b.w, q.x, q.y, q.z, q.w, {});
        return this;
    }

    _base() {
        if (this.bone === null) return ActionPose._unit(this.on.rotation);
        const w = this.on._world(this.bone), r = this.on.skeleton.restQ[this.bone];
        return r ? ActionPose._qmul(w.x, w.y, w.z, w.w, -r.x, -r.y, -r.z, r.w, {}) : w;
    }

    /** Where any kind of target is: a point, something with a position, or a function giving either. */
    static point(target) {
        if (typeof target === "function") target = target();
        if (target.position) target = target.position;
        return ActionPose._xyz(target);
    }
}

/**
 * ActionGrip - goes from one spot to the next, and stays on it: a hand that lets go of the gun, takes the magazine and moves with it;
 * or the thing that is handed over. Both spots may be moving all the while.
 *
 *     const hand = new ActionGrip(gun.pose.spot("gun", foregrip));
 *     hand.to(gun.pose.spot("mag", under), 0.3);                    // there in 0.3 s
 *     hand.to(pouch, 0.4, { ease: "out", arc: [0, 0.1, 0] });       // by way of a bow
 *     hand.update(dt);                                              // once a frame
 *     arms.reach("armL", "foreL", "handL", hand, { rotation: hand.rotation });
 *
 *     hand.position, hand.rotation      hand.there: has it arrived?      hand.on: the spot it is on or going to
 */
class ActionGrip {
    constructor(spot) {
        this.on = spot;
        this.from = null;
        this.time = 0;
        this.length = 0;
    }

    /**
     * @param {ActionSpot|Object} spot      where to
     * @param {number} [seconds=0]
     * @param {Object} [o]   ease: a name from ActionCamera.EASE or a function of 0..1 ("inOut"), arc: [x, y, z] the bow it makes, or a function giving it, onEnd: when it is there
     */
    to(spot, seconds = 0, { ease = "inOut", arc = null, onEnd = null } = {}) {
        // (turned round halfway: it sets out from where it is, and that goes on moving with what it was between)
        const between = this.from ? Object.assign(new ActionGrip(this.on), { from: this.from, time: this.time, length: this.length, ease: this.ease, arc: this.arc }) : this.on;
        let deep = 0;
        for (let g = between; g && g.from; g = g.from) deep++;
        this.from = seconds > 0 ? (deep > 4 ? { position: this.position, rotation: this.rotation } : between) : null;
        this.on = spot;
        this.time = 0;
        this.length = seconds;
        this.ease = typeof ease === "function" ? ease : ActionCamera.EASE[ease];
        if (!this.ease) throw new Error('ActionGrip: no ease "' + ease + '"');
        this.arc = arc;
        this.onEnd = onEnd;
        if (!this.from && onEnd) { this.onEnd = null; onEnd(this); }
        return this;
    }

    update(dt) {
        if (!this.from) return this;
        this.time += dt;
        if (this.time >= this.length) {
            const done = this.onEnd;
            this.from = this.onEnd = null;
            if (done) done(this);
        }
        return this;
    }

    get there() { return !this.from; }

    get position() {
        const b = ActionSpot.point(this.on);
        if (!this.from) return new Vector3(b.x, b.y, b.z);
        const a = ActionSpot.point(this.from), s = this.time / this.length, u = this.ease(s), k = this.arc ? Math.sin(Math.PI * s) : 0, c = this.arc ? ActionPose._xyz(typeof this.arc === "function" ? this.arc() : this.arc) : b;
        return new Vector3(a.x + (b.x - a.x) * u + c.x * k, a.y + (b.y - a.y) * u + c.y * k, a.z + (b.z - a.z) * u + c.z * k);
    }

    /**
     * Anything else the spots have (how the fingers lie, how wide it is open), on its way from one to the other as the grip is.
     * @param {Function} get   (spot) => value
     * @param {Function} mix   (a, b, u) => what is u of the way from a to b
     */
    between(get, mix) {
        const of = (s) => (s instanceof ActionGrip ? s.between(get, mix) : get(s));
        return this.from ? mix(of(this.from), of(this.on), this.ease(Math.min(1, this.time / this.length))) : of(this.on);
    }

    get rotation() {
        const b = ActionPose._unit(this.on.rotation), q = this.from ? ActionPose._slerp(ActionPose._unit(this.from.rotation), b, this.ease(this.time / this.length)) : b;
        return new Quaternion(q.x, q.y, q.z, q.w);
    }
}

// Scratch objects — `update()` runs per bone per entity per tick and must not allocate.
ActionPose._q1 = { x: 0, y: 0, z: 0, w: 1 };
ActionPose._q2 = { x: 0, y: 0, z: 0, w: 1 };
ActionPose._qe = { x: 0, y: 0, z: 0, w: 1 };
ActionPose._q3 = { x: 0, y: 0, z: 0, w: 1 };
ActionPose._v1 = { x: 0, y: 0, z: 0 };
ActionPose._v2 = { x: 0, y: 0, z: 0 };

/** Quaternion product a*b, into `out`. */
ActionPose._qmul = function (ax, ay, az, aw, bx, by, bz, bw, out) {
    out.x = aw * bx + ax * bw + ay * bz - az * by;
    out.y = aw * by - ax * bz + ay * bw + az * bx;
    out.z = aw * bz + ax * by - ay * bx + az * bw;
    out.w = aw * bw - ax * bx - ay * by - az * bz;
    return out;
};

/**
 * Euler -> quaternion in the SAME order `_rot` applied: roll (Z), then pitch (X), then yaw (Y).
 * Keeping the order identical is what makes the aim layer and the weapon hold land exactly where they
 * did before the quaternion channel existed.
 */
ActionPose._eulerToQuat = function (pitch, yaw, roll) {
    const out = ActionPose._qe;
    if (!pitch && !yaw && !roll) {
        out.x = out.y = out.z = 0;
        out.w = 1;
        return out;
    }
    // PITCH IS NEGATED; yaw and roll are not. Measured against `_rot`, one axis at a time — this is not
    // a fudge factor. The pose's +pitch means "looking up", which swings a bone's children BACKWARD
    // (-z), the opposite of a right-handed rotation about +X. Yaw and roll already agree.
    pitch = -pitch;
    const cp = Math.cos(pitch * 0.5), sp = Math.sin(pitch * 0.5);
    const cy = Math.cos(yaw * 0.5), sy = Math.sin(yaw * 0.5);
    const cr = Math.cos(roll * 0.5), sr = Math.sin(roll * 0.5);
    // q = yaw * pitch * roll, so applying it runs right-to-left: roll first, then pitch, then yaw —
    // the same order `_rot` used. Built as two plain quaternion products rather than an expanded
    // closed form, because the expanded version is easy to get subtly wrong and impossible to read.
    const a = ActionPose._qmul(sp, 0, 0, cp, 0, 0, sr, cr, ActionPose._q3); // pitch * roll
    return ActionPose._qmul(0, sy, 0, cy, a.x, a.y, a.z, a.w, out); // yaw * (pitch * roll)
};

/** Rotate a vector by a quaternion, into `out`. */
ActionPose._qrot = function (qx, qy, qz, qw, x, y, z, out) {
    // t = 2 * (q.xyz x v);  v' = v + q.w * t + q.xyz x t
    const tx = 2 * (qy * z - qz * y);
    const ty = 2 * (qz * x - qx * z);
    const tz = 2 * (qx * y - qy * x);
    out.x = x + qw * tx + qy * tz - qz * ty;
    out.y = y + qw * ty + qz * tx - qx * tz;
    out.z = z + qw * tz + qx * ty - qy * tx;
    return out;
};

/**
 * Rotate (x,y,z) by roll (Z), then pitch (X), then yaw (Y). Writes into a shared scratch object and
 * returns it — `update()` runs per bone per entity per tick, so this must not allocate.
 *
 * Order matters and this one is chosen to match how a limb reads: roll lifts the arm away from the
 * body, pitch swings it forward/back, yaw turns it about the body's vertical.
 */
ActionPose._scratch = { x: 0, y: 0, z: 0 };
ActionPose._rot = function (x, y, z, pitch, yaw, roll) {
    const out = ActionPose._scratch;
    if (roll) {
        const c = Math.cos(roll), s = Math.sin(roll);
        const nx = x * c - y * s;
        y = x * s + y * c;
        x = nx;
    }
    if (pitch) {
        const c = Math.cos(pitch), s = Math.sin(pitch);
        const ny = y * c + z * s;
        z = -y * s + z * c;
        y = ny;
    }
    if (yaw) {
        const c = Math.cos(yaw), s = Math.sin(yaw);
        const nx = x * c + z * s;
        z = -x * s + z * c;
        x = nx;
    }
    out.x = x; out.y = y; out.z = z;
    return out;
};
