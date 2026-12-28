// actionengine/character/actionanimator.js
/**
 * ActionAnimator - plays moves on an ActionPose: from one into the next without a jump, several on top of each other,
 * and tells the game when something in them happens. ActionClip and ActionBlend make moves; it plays any.
 *
 *     const anim = new ActionAnimator(pose);
 *     anim.play(walk);
 *     anim.play(jump, { onEnd: () => anim.play(walk) });       // whatever was playing flows into it
 *     anim.layer("wave", wave, { on: "armR" });                // on top, on that arm only
 *     anim.layer("wave", null);                                // and it is over
 *     anim.on("step", (foot) => audio.play("step", { position: pose.spot(foot) }));
 *
 *     anim.update(dt);                                         // once a frame: writes the pose and updates it. pose.place() before, reach() after
 *
 * A MOVE is anything with sample(pose, seconds) that writes a pose, and a `duration` (left out: it has no end):
 *   ActionClip            key poses written in code (below)
 *   ActionClipSampler     a clip from Blender
 *   ActionBlend           several moves as one, by a number: stand, walk, run
 *   a function            (pose, seconds) => { pose.rotate(...) }: for what is worked out live
 * and it may have `events`: [[0.36, "sound", "magOut"], ...], also set on a Blender clip.
 *
 * FROM ONE MOVE INTO THE NEXT. The new move plays from its first moment, at full strength. What the body was still doing, the
 * difference between the two and the speed it had, dies away on top of it over `fade` seconds. So a swing carries on into what
 * comes next instead of stopping dead, and a move that has to hit in time does. The same goes for layers that come and go, and
 * for a move that is cut short by a third.
 */
class ActionAnimator {
    // per bone: rotation 4, offset 3, shift 3, scale 3, size 1
    static SIZE = 14;

    /**
     * @param {ActionPose} pose
     * @param {Object} [o]
     *   @param {number} [o.fade=0.25]    seconds, for a play() or layer() that doesn't say
     *   @param {Object} [o.late]         bone -> how much longer it takes than the rest: { head: 1.6, armR: 1.8 }. A body whose
     *       parts all arrive at once looks like a machine: hips first, then the trunk, then head and arms
     *   @param {number} [o.carry=1]      how much of the old speed goes along. 0: none, it just settles
     */
    constructor(pose, { fade = 0.25, late = {}, carry = 1 } = {}) {
        this.pose = pose;
        this.fade = fade;
        this.late = late;
        this.carry = carry;
        this.current = null;            // what play() gave back: { move, time, speed, weight ... }
        this.layers = new Map();        // name -> the same, with what it is on
        this.speed = 1;
        const n = pose.skeleton.count;
        this._scratch = pose.skeleton.createPose();
        this._now = new Float64Array(n * ActionAnimator.SIZE);
        this._shown = null;             // the last frame as it was shown, and the one before
        this._before = null;
        this._off = new Float64Array(n * 13);           // what is left of the last move: turn 3, offset 3, shift 3, scale 3, size 1
        this._speed = new Float64Array(n * 13);
        this._rate = new Float64Array(n);
        this._cut = null;
        this._listeners = new Map();
        this._dt = 1 / 60;
    }

    /**
     * Play a move instead of the one that is playing.
     * @param {Object|Function} move
     * @param {Object} [o]
     *   @param {number} [o.fade]       seconds. 0: a hard cut
     *   @param {boolean} [o.loop]      left out: as the move says, else not
     *   @param {number} [o.speed=1]    how fast. May be changed while it plays: track.speed
     *   @param {number} [o.from=0]     where in it to begin, seconds
     *   @param {Function} [o.onEnd]    when a move that doesn't loop is over. It holds its last pose until something else is played
     *   @param {boolean} [o.again=true] false: if this very move is playing already, leave it be
     * @returns {Object} the track: { move, time, speed, done }
     */
    play(move, o = {}) {
        if (o.again === false && this.current && this.current.move === move) return this.current;
        this.current = this._track(move, o);
        this._cutTo(o.fade);
        return this.current;
    }

    /**
     * Put a move on top of what is playing, or take it off (null).
     * @param {string} name     one of a name at a time
     * @param {Object|Function|null} move
     * @param {Object} [o]      as for play, and
     *   @param {string|string[]} [o.on]     a bone: that and all that hangs on it. A list: just those. Left out: everything
     *   @param {number} [o.weight=1]        may be changed while it plays: track.weight
     *   @param {boolean} [o.add=false]      true: added to what is below (a nod, a flinch, recoil). The move is then what it differs
     *       from the rest pose by. false: instead of it
     *   @param {boolean} [o.hold=false]     true: when it is over it stays on in its last pose, until it is taken off
     *   A layer that doesn't loop takes itself off when it is over.
     */
    layer(name, move, o = {}) {
        if (!move) {
            if (this.layers.delete(name)) this._cutTo(o.fade);
            return null;
        }
        if (o.again === false && this.layers.has(name) && this.layers.get(name).move === move) return this.layers.get(name);
        const track = this._track(move, o);
        track.weight = o.weight === undefined ? 1 : o.weight;
        track.add = !!o.add;
        track.hold = !!o.hold;
        track.mask = o.on === undefined ? null : this._mask(o.on);
        track.name = name;
        track.fade = o.fade;
        this.layers.set(name, track);
        this._cutTo(o.fade);
        return track;
    }

    /** Be told of events: fn(value, track). "*": of all of them, fn(value, track, name). Gives back a function that stops it. */
    on(name, fn) {
        if (!this._listeners.has(name)) this._listeners.set(name, new Set());
        this._listeners.get(name).add(fn);
        return () => this._listeners.get(name).delete(fn);
    }

    /** Forget what came before: the next frame is shown as it is. After a teleport or a camera cut. */
    settle() {
        this._shown = this._before = this._cut = null;
        this._off.fill(0);
        this._speed.fill(0);
        return this;
    }

    update(dt) {
        const step = dt * this.speed, now = this._now;
        // (an event or an onEnd may play something else: that is looked at, too, before anything is shown)
        if (this.current) this._advance(this.current, step);
        for (const track of [...this.layers.values()]) {
            if (this.layers.get(track.name) !== track) continue;
            this._advance(track, step);
            if (track.done && !track.hold && this.layers.get(track.name) === track) { this.layers.delete(track.name); this._cutTo(track.fade); }
        }
        this._mixAll(now, 0);
        if (this._cut !== null) this._begin(now, dt);
        this._carryOn(now, dt);

        const last = this._before || new Float64Array(now.length);
        this._before = this._shown;
        last.set(now);
        this._shown = last;
        this._dt = Math.max(dt, 1e-4);
        this.pose.reset();
        ActionAnimator._write(now, this.pose);
        this.pose.update();
    }

    // ================================================================ inside

    _track(move, o) {
        if (typeof move === "function") move = { sample: move };
        if (!move || typeof move.sample !== "function") throw new Error("ActionAnimator: a move needs sample(pose, seconds)");
        const loop = o.loop === undefined ? !!move.loop : o.loop, d = ActionAnimator._length(move);
        return { move, loop, speed: o.speed === undefined ? 1 : o.speed, onEnd: o.onEnd || null, done: false, weight: 1, _u: (o.from || 0) / (d === Infinity ? 1 : d), _new: true,
            // (kept as a share of the length: a blend of a walk and a run changes its length while it plays)
            get time() { const l = ActionAnimator._length(move); return this._u * (l === Infinity ? 1 : l); },
            set time(t) { const l = ActionAnimator._length(move); this._u = t / (l === Infinity ? 1 : l); } };
    }

    static _length(move) { return move.duration > 0 ? move.duration : Infinity; }

    _cutTo(fade) {
        const f = fade === undefined ? this.fade : fade;
        this._cut = this._cut === null ? f : Math.min(this._cut, f);
    }

    _mask(on) {
        const s = this.pose.skeleton, mask = new Float32Array(s.count), find = (b) => { const i = s.boneIndex(b); if (i < 0) throw new Error("ActionAnimator: no bone '" + b + "'"); return i; };
        if (Array.isArray(on)) for (const b of on) mask[find(b)] = 1;
        else { mask[find(on)] = 1; s.bones.forEach((b, i) => { if (b.parent >= 0 && mask[b.parent]) mask[i] = 1; }); }
        return mask;
    }

    _advance(track, dt) {
        if (track.done) return;
        const length = ActionAnimator._length(track.move), l = length === Infinity ? 1 : length, from = track._u, events = track.move.events;
        let to = from + dt * track.speed / l;
        const over = length !== Infinity && !track.loop && to >= 1;
        if (over) to = 1;
        const alive = () => (track.name === undefined ? this.current : this.layers.get(track.name)) === track;
        if (events && events.length && to >= from) {
            // everything between then and now, in order; several rounds of it if a frame took that long
            const first = Math.floor(from), last = track.loop ? Math.floor(to) : 0;
            const list = events.map((e) => [e[0] / l, e]).sort((a, b) => a[0] - b[0]);
            for (let round = track.loop ? first : 0; round <= last; round++) for (const [u, e] of list) {
                const at = round + u;
                if ((at > from || track._new && at >= from) && (at <= to)) {
                    track._u = at;
                    this._tell(e[1], e[2], track);
                    if (!alive()) return;       // (it was cut short right there)
                }
            }
        }
        track._new = false;
        track._u = track.loop && length !== Infinity ? to - Math.floor(to) : to;
        if (over) {
            track.done = true;
            if (track.onEnd) { const fn = track.onEnd; track.onEnd = null; fn(track); }
        }
    }

    _tell(name, value, track) {
        for (const fn of this._listeners.get(name) || []) fn(value, track);
        for (const fn of this._listeners.get("*") || []) fn(value, track, name);
    }

    // everything that is playing, into one buffer; `ahead` seconds from now
    _mixAll(out, ahead) {
        this._sample(this.current, out, ahead);
        const top = this._top || (this._top = new Float64Array(out.length));
        for (const track of this.layers.values()) {
            if (track.weight <= 0) continue;
            this._sample(track, top, ahead);
            ActionAnimator._mix(out, top, track.weight, track.mask, track.add);
        }
    }

    _sample(track, out, ahead) {
        const pose = this._scratch;
        pose.reset();
        if (track) {
            const l = ActionAnimator._length(track.move), t = track.time + ahead * track.speed * this.speed;
            track.move.sample(pose, l === Infinity ? t : track.loop ? (t % l + l) % l : Math.max(0, Math.min(l, t)), { loop: false, replace: true });
        }
        ActionAnimator._read(pose, out);
    }

    static _read(pose, out) {
        for (let i = 0, k = 0; i < pose.skeleton.count; i++, k += 14) {
            const q = pose._local(i);
            out[k] = q.x; out[k + 1] = q.y; out[k + 2] = q.z; out[k + 3] = q.w;
            out[k + 4] = pose.offsetX[i]; out[k + 5] = pose.offsetY[i]; out[k + 6] = pose.offsetZ[i];
            out[k + 7] = pose.shiftX[i]; out[k + 8] = pose.shiftY[i]; out[k + 9] = pose.shiftZ[i];
            out[k + 10] = pose.scaleX[i]; out[k + 11] = pose.scaleY[i]; out[k + 12] = pose.scaleZ[i];
            out[k + 13] = pose.size[i];
        }
    }

    static _write(a, pose) {
        for (let i = 0, k = 0; i < pose.skeleton.count; i++, k += 14) {
            pose.setQuat(i, a[k], a[k + 1], a[k + 2], a[k + 3]);
            pose.offsetX[i] = a[k + 4]; pose.offsetY[i] = a[k + 5]; pose.offsetZ[i] = a[k + 6];
            pose.shiftX[i] = a[k + 7]; pose.shiftY[i] = a[k + 8]; pose.shiftZ[i] = a[k + 9];
            pose.setScale(i, a[k + 10], a[k + 11], a[k + 12]);
            pose.size[i] = Math.max(0, a[k + 13]);
        }
    }

    static _mix(out, top, weight, mask, add) {
        const V = ActionPose, none = { x: 0, y: 0, z: 0, w: 1 };
        for (let i = 0, k = 0; k < out.length; i++, k += 14) {
            const w = weight * (mask ? mask[i] : 1);
            if (w <= 0) continue;
            const a = { x: out[k], y: out[k + 1], z: out[k + 2], w: out[k + 3] }, b = { x: top[k], y: top[k + 1], z: top[k + 2], w: top[k + 3] };
            let q;
            if (add) { const s = V._slerp(none, b, w); q = V._qmul(a.x, a.y, a.z, a.w, s.x, s.y, s.z, s.w, {}); } else q = V._slerp(a, b, w);
            out[k] = q.x; out[k + 1] = q.y; out[k + 2] = q.z; out[k + 3] = q.w;
            for (let j = 4; j < 10; j++) out[k + j] = add ? out[k + j] + top[k + j] * w : out[k + j] + (top[k + j] - out[k + j]) * w;
            for (let j = 10; j < 14; j++) out[k + j] = add ? out[k + j] * (1 + (top[k + j] - 1) * w) : out[k + j] + (top[k + j] - out[k + j]) * w;
        }
    }

    // The moves have changed: what was shown last, against what is to be shown now, and how fast that was moving away from it
    _begin(now, dt) {
        const fade = this._cut, n = this.pose.skeleton.count, off = this._off, speed = this._speed, A = ActionAnimator;
        this._cut = null;
        if (!this._shown || fade <= 0) { off.fill(0); speed.fill(0); return; }
        const shown = this._shown, before = this._before, h = 1 / 240, next = this._next || (this._next = new Float64Array(now.length));
        this._mixAll(next, h);
        const turn = {}, was = {}, will = {}, most = 14;
        for (let i = 0; i < n; i++) {
            const k = i * 14, o = i * 13;
            this._rate[i] = 5.5 / (fade * (this.late[this.pose.skeleton.bones[i].name] || 1));
            A._between(now, shown, k, turn);
            if (before) A._between(before, shown, k, was); else was.x = was.y = was.z = 0;
            A._between(now, next, k, will);
            ["x", "y", "z"].forEach((a, j) => { off[o + j] = turn[a]; speed[o + j] = (was[a] / this._dt - will[a] / h) * this.carry; });
            for (let j = 4; j < 14; j++) {
                off[o + j - 1] = shown[k + j] - now[k + j];
                speed[o + j - 1] = ((before ? (shown[k + j] - before[k + j]) / this._dt : 0) - (next[k + j] - now[k + j]) / h) * this.carry;
            }
            const s = Math.hypot(speed[o], speed[o + 1], speed[o + 2]);
            if (s > most) for (let j = 0; j < 3; j++) speed[o + j] *= most / s;
        }
        this._left = true;
    }

    // ... and that dies away: a spring that never swings past, exact for any dt
    _carryOn(now, dt) {
        if (!this._left) return;
        const off = this._off, speed = this._speed, V = ActionPose;
        let left = 0;
        for (let i = 0; i < this._rate.length; i++) {
            const o = i * 13, k = i * 14, w = this._rate[i], e = Math.exp(-w * dt);
            for (let j = o; j < o + 13; j++) {
                const c = speed[j] + off[j] * w;
                off[j] = (off[j] + c * dt) * e;
                speed[j] = (speed[j] - w * c * dt) * e;
                left = Math.max(left, Math.abs(off[j]), Math.abs(speed[j]) * 0.05);
            }
            const angle = Math.hypot(off[o], off[o + 1], off[o + 2]);
            if (angle > 1e-7) {
                const s = Math.sin(angle / 2) / angle, q = V._qmul(off[o] * s, off[o + 1] * s, off[o + 2] * s, Math.cos(angle / 2), now[k], now[k + 1], now[k + 2], now[k + 3], {});
                now[k] = q.x; now[k + 1] = q.y; now[k + 2] = q.z; now[k + 3] = q.w;
            }
            for (let j = 4; j < 14; j++) now[k + j] += off[o + j - 1];
        }
        if (left < 1e-6) { off.fill(0); speed.fill(0); this._left = false; }
    }

    // the turn from a's bone to b's, as an axis times an angle, the short way round
    static _between(a, b, k, out) {
        const q = ActionPose._qmul(b[k], b[k + 1], b[k + 2], b[k + 3], -a[k], -a[k + 1], -a[k + 2], a[k + 3], {}), l = Math.hypot(q.x, q.y, q.z);
        const s = l < 1e-9 ? 0 : (q.w < 0 ? -1 : 1) * 2 * Math.atan2(l, Math.abs(q.w)) / l;
        out.x = q.x * s; out.y = q.y * s; out.z = q.z * s;
        return out;
    }
}

/**
 * ActionClip - a move written as key poses.
 *
 *     const nod = new ActionClip(skeleton, [
 *         [0.0, {}],
 *         [0.2, { head: [-0.4, 0, 0] }],
 *         [0.5, { head: [0.1, 0, 0], base: { shift: [0, 0.1, 0] } }, "snap"],
 *         [0.8, {}]
 *     ], { loop: false, events: [[0.2, "sound", "creak"]] });
 *
 * A key: [seconds, { bone: what }, ease]. What: [pitch, yaw, roll] as for pose.rotate, or { turn: that, shift, move, scale, size }
 * (shift and move: pose.shift and pose.translate; scale a number or [x, y, z]).
 * A key names only what it sets. What it leaves out goes on to the next key that names it; the first and the last key count as the
 * rest pose for what they don't name.
 * ease, INTO that key: "smooth" (the default: through it without stopping), any of ActionCamera.EASE ("inOut" stops at it, "in", "out",
 *   "linear", "overshoot"), "snap" (there at once and settling), "hold" (jumps there when its time comes), or a function of 0..1.
 * loop: the last key should be the first again; the move goes round it without a stop.
 *
 * A MACHINE, whose parts each have their own time: a list for each bone instead of one for all.
 *
 *     const reload = new ActionClip(gun.skeleton, {
 *         mag:   [[0.4, { shift: [0, 0, 0] }], [0.5, { shift: [0, -0.2, 0] }, "in"], [1.2, { shift: [0, 0, 0] }, "snap"]],
 *         slide: [[1.4, { shift: [0, 0, -0.05] }], [1.5, { shift: [0, 0, 0] }, "snap"]]
 *     });
 *
 * Before its first key and after its last a part stays as that key has it. at(bone, what, seconds) reads one of them.
 *
 * A turn may also be a quaternion, [x, y, z, w], in either kind: then it goes the short way round to the next.
 */
class ActionClip {
    static EASE = { snap: (u) => 1 - Math.pow(1 - u, 5), hold: (u) => (u >= 1 ? 1 : 0) };
    static REST = { turn: [0, 0, 0], shift: [0, 0, 0], move: [0, 0, 0], scale: [1, 1, 1], size: [1] };

    constructor(skeleton, keys, { loop = false, events = [], duration } = {}) {
        this.loop = loop;
        this.events = events;
        this.skeleton = skeleton;
        if (!Array.isArray(keys)) { this._machine(skeleton, keys, duration); return; }
        this.duration = duration || keys[keys.length - 1][0];
        const tracks = new Map(), last = keys.length - 1;
        keys.forEach(([t, what, ease = "smooth"], n) => {
            const how = typeof ease === "function" || ease === "smooth" ? ease : ActionClip.EASE[ease] || ActionCamera.EASE[ease];
            if (!how) throw new Error('ActionClip: no ease "' + ease + '"');
            for (const name in what) {
                const bone = skeleton.boneIndex(name), v = what[name];
                if (bone < 0) throw new Error("ActionClip: no bone '" + name + "'");
                const parts = Array.isArray(v) ? { turn: v } : v;
                for (const part in parts) {
                    if (!ActionClip.REST[part]) throw new Error("ActionClip: '" + part + "' is not something a key can set");
                    const id = bone + part, p = parts[part], value = Array.isArray(p) ? p : part === "scale" ? [p, p, p] : [p];
                    if (!tracks.has(id)) tracks.set(id, { bone, part, keys: [] });
                    tracks.get(id).keys.push({ t, v: value, ease: how, n });
                }
            }
        });
        const ends = keys.map((k) => k[2]).map((e) => (typeof e === "function" || !e || e === "smooth" ? e || "smooth" : ActionClip.EASE[e] || ActionCamera.EASE[e]));
        for (const track of tracks.values()) {
            const K = track.keys, rest = ActionClip.REST[track.part];
            if (K[0].n !== 0) K.unshift({ t: keys[0][0], v: rest, ease: "smooth" });
            if (K[K.length - 1].n !== last) K.push({ t: keys[last][0], v: loop && K[0].n === 0 ? K[0].v : rest, ease: ends[last] });
            // how fast it goes through each key: 0 where it turns round, so that it never swings past a pose that was asked for
            K.forEach((key, i) => {
                const a = i ? K[i - 1] : loop ? K[K.length - 2] : null, b = i < K.length - 1 ? K[i + 1] : loop ? K[1] : null;
                key.m = key.v.map((v, j) => {
                    if (!a || !b || K.length < 3) return 0;
                    const da = i ? key.t - a.t : K[K.length - 1].t - a.t, db = i < K.length - 1 ? b.t - key.t : b.t - K[0].t;
                    const p = (v - a.v[j]) / (da || 1), q = (b.v[j] - v) / (db || 1);
                    return p * q <= 0 ? 0 : 2 * p * q / (p + q);
                });
            });
        }
        this.tracks = [...tracks.values()];
    }

    _machine(skeleton, lists, duration) {
        this.tracks = [];
        let end = 0;
        for (const name in lists) {
            const bone = skeleton.boneIndex(name), parts = {};
            if (bone < 0) throw new Error("ActionClip: no bone '" + name + "'");
            for (const [t, v, ease = "smooth"] of lists[name]) {
                const what = Array.isArray(v) ? { turn: v } : v;
                end = Math.max(end, t);
                for (const part in what) {
                    if (!ActionClip.REST[part]) throw new Error("ActionClip: '" + part + "' is not something a key can set");
                    const p = what[part], how = typeof ease === "function" || ease === "smooth" ? ease : ActionClip.EASE[ease] || ActionCamera.EASE[ease];
                    if (!how) throw new Error('ActionClip: no ease "' + ease + '"');
                    (parts[part] = parts[part] || []).push({ t, v: Array.isArray(p) ? p : part === "scale" ? [p, p, p] : [p], ease: how, m: [0, 0, 0] });
                }
            }
            for (const part in parts) this.tracks.push({ bone, part, keys: parts[part] });
        }
        this.duration = duration || end;
    }

    /** What one bone's turn, shift, move, scale or size is at a moment, or null if this clip doesn't set it. */
    at(bone, part, t) {
        const b = typeof bone === "number" ? bone : this.skeleton.boneIndex(bone), track = this.tracks.find((k) => k.bone === b && k.part === part);
        return track ? ActionClip._value(track.keys, t) : null;
    }

    static _value(K, t) {
        let i = 0;
        while (i < K.length - 2 && t >= K[i + 1].t) i++;
        const a = K[i], b = K[i + 1] || a, d = b.t - a.t, u = d > 0 ? Math.max(0, Math.min(1, (t - a.t) / d)) : t >= b.t ? 1 : 0;
        if (a.v.length === 4) {
            const q = (v) => ({ x: v[0], y: v[1], z: v[2], w: v[3] }), s = ActionPose._slerp(q(a.v), q(b.v), b.ease === "smooth" ? u * u * (3 - 2 * u) : b.ease(u));
            return [s.x, s.y, s.z, s.w];
        }
        return a.v.map((p, j) => {
            const q = b.v[j];
            if (b.ease !== "smooth") return p + (q - p) * b.ease(u);
            const u2 = u * u, u3 = u2 * u;
            return p * (2 * u3 - 3 * u2 + 1) + q * (3 * u2 - 2 * u3) + a.m[j] * d * (u3 - 2 * u2 + u) + b.m[j] * d * (u3 - u2);
        });
    }

    sample(pose, t) {
        for (const { bone, part, keys: K } of this.tracks) {
            const v = ActionClip._value(K, t);
            if (part === "turn" && v.length === 4) pose.setQuat(bone, v[0], v[1], v[2], v[3]);
            else if (part === "turn") { const q = ActionPose._eulerToQuat(v[0], v[1], v[2]); pose.setQuat(bone, q.x, q.y, q.z, q.w); }
            else if (part === "shift") pose.shift(bone, v[0], v[1], v[2]);
            else if (part === "move") pose.translate(bone, v[0], v[1], v[2]);
            else if (part === "scale") pose.setScale(bone, v[0], v[1], v[2]);
            else pose.size[bone] = v[0];
        }
    }
}

/**
 * ActionBlend - several moves as one, by a number.
 *
 *     const go = new ActionBlend([[0, stand], [1.5, walk], [5, run]]);
 *     anim.play(go, { loop: true });
 *     go.value = hero.speed;                   // any time
 *
 * They run in step: half way through the walk is half way through the run, so make them start on the same foot.
 */
class ActionBlend {
    constructor(moves, value = 0) {
        this.moves = moves.map(([at, move]) => [at, typeof move === "function" ? { sample: move } : move]).sort((a, b) => a[0] - b[0]);
        this.value = value;
        this.loop = true;
        this._a = this._b = this._pose = null;
    }

    // the two it is between, and how far
    _now() {
        const M = this.moves;
        let i = 0;
        while (i < M.length - 2 && this.value >= M[i + 1][0]) i++;
        const a = M[i], b = M[i + 1] || a, d = b[0] - a[0];
        return [a[1], b[1], d > 0 ? Math.max(0, Math.min(1, (this.value - a[0]) / d)) : 0];
    }

    // (one without an end takes the other's length)
    get duration() {
        const [a, b, u] = this._now(), p = a.duration || b.duration || 1, q = b.duration || p;
        return p + (q - p) * u;
    }

    // those of the one there is more of
    get events() {
        const [a, b, u] = this._now(), m = u < 0.5 ? a : b, k = this.duration / (m.duration || this.duration);
        return (m.events || []).map((e) => [e[0] * k, ...e.slice(1)]);
    }

    sample(pose, t) {
        const [a, b, u] = this._now(), s = t / this.duration, at = (m) => (m.duration ? s * m.duration : t), how = { loop: false, replace: true };
        if (u <= 0 || a === b) return a.sample(pose, at(a), how);
        if (u >= 1) return b.sample(pose, at(b), how);
        if (!this._pose || this._pose.skeleton !== pose.skeleton) {
            this._pose = pose.skeleton.createPose();
            this._a = new Float64Array(pose.skeleton.count * 14);
            this._b = new Float64Array(pose.skeleton.count * 14);
        }
        for (const [m, buffer] of [[a, this._a], [b, this._b]]) { this._pose.reset(); m.sample(this._pose, at(m), how); ActionAnimator._read(this._pose, buffer); }
        ActionAnimator._mix(this._a, this._b, u, null, false);
        ActionAnimator._write(this._a, pose);
    }
}
