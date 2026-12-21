// actionengine/character/platformer/character/animator.js — procedural animation: the controller's state in, a skeleton pose out. No authored clips built in;
// a game can replace any action's pose, write whole poses (clips), add layers, or swap the animator (see "hooks").
//
// Each frame: pick target joint angles for the current action (+ cycles driven by distance travelled, flips driven by
// action time), ease the current pose toward them, then run two-bone IK for hands that must touch a wall or a ledge.
//
// Joint angles are Euler (rx, ry, rz) in the bone's parent frame, applied X then Y then Z. Cheat sheet (model space,
// facing +z, +x = the character's left):
//   +rx tilts "up" vectors forward and swings DOWN-pointing limbs BACKWARD  -> leg/arm forward = -rx;  knee bend = +rx on the shin
//   +rz on a LEFT limb swings it outward (abduction), -rz on a RIGHT limb
//   elbow bend = -rx on the forearm

class PlatformerAnimator {

    constructor(rig) {
        this.rig = rig;
        this.pose = rig.pose;
        this.bi = rig.bi;
        this.cur = {};                                  // bone name -> [rx, ry, rz] (smoothed)
        for (const b of PlatformerRig.BONES) this.cur[b[0]] = [0, 0, 0];
        this.curRoot = { x: 0, y: 0, z: 0 };
        this.phase = 0;                                 // locomotion cycle
        this.idleT = 0;
        this.prevYaw = null; this.turn = 0;
        this.ik = [];                                   // IK requests built each frame
        this.lookTarget = null;                         // world point to look at (set by the game)
        this.force = null;                              // {action, time} to pin a pose (debug)
        this.blinkT = 2.0;

        // ---- hooks: change or add animations without editing this file ----
        this.actionPoses = new Map();                   // action -> fn(ctx): target angles for that action (replaces the built-in pose)
        this.fullPoses = new Map();                     // action -> fn(pose, ctx): write the whole ActionPose (e.g. a glTF clip)
        this.layers = [];                               // [{ name, fn(pose, ctx), enabled }]: run after the pose, IK and feet
        this.builtins = { lookAt: true, armIK: true, footIK: true };   // the built-in passes; set false to switch one off
    }

    // ---------------------------------------------------------------- hooks
    // setActionPose(action, fn): fn(ctx) sets TARGET angles for that action; the animator still eases toward them,
    //   crossfades between actions, and runs IK, foot placement, look-at and layers. ctx (see _ctx):
    //   ctx.set(bone, rx, ry, rz), ctx.root {x,y,z} (hip offset), ctx.flip, ctx.legs/arms/tuck, ctx.ikArm(side, target, pole),
    //   ctx.applyKeys(keys, time), ctx.time (seconds in the action), ctx.phase (stride cycle), ctx.speed, ctx.controller.
    // setFullPose(action, fn): fn(pose, ctx) writes the ActionPose itself (setQuat / translate). The crossfade still blends
    //   into and out of it; IK, foot placement and layers still run after it.
    // addLayer(name, fn): fn(pose, ctx) runs every frame after everything else (hold an item, a flinch, ...).
    // Passing null as fn removes the hook. A whole replacement animator: PlatformerRig's `animator` option.
    setActionPose(action, fn) { if (fn) this.actionPoses.set(action, fn); else this.actionPoses.delete(action); return this; }
    setFullPose(action, fn) { if (fn) this.fullPoses.set(action, fn); else this.fullPoses.delete(action); return this; }
    addLayer(name, fn) { this.removeLayer(name); this.layers.push({ name, fn, enabled: true }); return this; }
    removeLayer(name) { this.layers = this.layers.filter((l) => l.name !== name); return this; }

    // Pose helpers shared by the built-in poses and callbacks.
    static helpers(set) {
        const legs = (lt, ls, lf, rt, rs, rf) => { set("thighL", lt); set("shinL", ls); set("footL", lf); set("thighR", rt); set("shinR", rs); set("footR", rf); };
        const arms = (la, lf, lz, ra, rf, rz) => { set("armL", la, 0, lz); set("foreL", lf); set("armR", ra, 0, -rz); set("foreR", rf); };
        const tuck = (k) => { legs(-1.45 * k, 1.8 * k, 0.3 * k, -1.45 * k, 1.8 * k, 0.3 * k); };
        return { legs, arms, tuck };
    }

    _ctx(c, s, dt, set, root, flip) {
        const A = PlatformerAnimator, h = A.helpers(set);
        return {
            animator: this, controller: c, action: s.act, time: s.at, phase: s.phase, speed: s.speed, run: s.t, dt,
            set, root, flip, legs: h.legs, arms: h.arms, tuck: h.tuck,
            ikArm: (side, target, pole) => this._ikArm(side, target, pole),
            applyKeys: (keys, time) => A.applyKeys(keys, time, set, root),
            toWorld: (m) => this._toWorld(c, m), toModel: (p) => this._toModel(c, p), bone: (name) => this.bi[name],
        };
    }

    static clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }
    // Flip progress: half linear, half smoothstep - it still spins through the middle at speed, but winds up and settles
    static flipEase(f) { f = Math.max(0, Math.min(1, f)); return 0.5 * f + 0.5 * f * f * (3 - 2 * f); }
    static slerp(a, b, t) {
        let d = a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w, bx = b.x, by = b.y, bz = b.z, bw = b.w;
        if (d < 0) { d = -d; bx = -bx; by = -by; bz = -bz; bw = -bw; }
        let k0, k1;
        if (d > 0.9995) { k0 = 1 - t; k1 = t; }
        else { const th = Math.acos(d), sn = Math.sin(th); k0 = Math.sin((1 - t) * th) / sn; k1 = Math.sin(t * th) / sn; }
        const q = { x: a.x * k0 + bx * k1, y: a.y * k0 + by * k1, z: a.z * k0 + bz * k1, w: a.w * k0 + bw * k1 }, l = Math.hypot(q.x, q.y, q.z, q.w) || 1;
        return { x: q.x / l, y: q.y / l, z: q.z / l, w: q.w / l };
    }
    // How long to crossfade into `to` from `from` (seconds), from the character's animation config.
    static blendTime(from, to, a) {
        if (/^(punch1|punch2|kick|jumpKick|dive|sweep|slideKick|groundPound|airHitWall)$/.test(to)) return a.blendAttack;
        if (/^(sideFlip|backflip|tripleJump|cartwheel|rollout|longJump|wallKick)$/.test(to)) return a.blendFlip;
        if (to === "ground" && /jump|Jump|fall|flip|Flip|cartwheel|rollout|stomp|Kick|wallSlide|softBonk/.test(from)) return a.blendLand;
        return a.blendDefault;
    }
    // stride keys at quarter-ish points of the cycle: [cycle fraction, thigh, knee, ankle-extra]
    static WALK_KEYS = [[0.0, -0.45, 0.06, 0.15], [0.2, -0.1, 0.2, 0.0], [0.45, 0.35, 0.12, -0.25], [0.62, 0.2, 0.8, -0.15], [0.82, -0.3, 0.55, 0.05]];
    static RUN_KEYS  = [[0.0, -0.8, 0.25, 0.2], [0.12, -0.3, 0.4, 0.05], [0.3, 0.6, 0.18, -0.7], [0.48, 0.55, 1.8, -0.5], [0.68, -0.45, 2.1, -0.2], [0.84, -1.2, 1.55, 0.0], [0.94, -1.0, 0.6, 0.15]];
    // periodic Catmull-Rom through keys (phase in radians)
    // Key-posed clips: [{ t, e, pose }], pose = { bone: [x, y, z], rootY, rootZ }; a bone missing from a key is 0.
    // e: "o" = ease out (a snap: fast off the previous key, settling into this one), else smoothstep. Holds after the last key.
    static applyKeys(K, t, set, root) {
        let i = 0; while (i < K.length - 2 && t >= K[i + 1].t) i++;
        const a = K[i], b = K[i + 1] || a, u0 = b.t > a.t ? Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t))) : 1;
        const u = b.e === "o" ? 1 - Math.pow(1 - u0, 3) : u0 * u0 * (3 - 2 * u0);
        const names = new Set([...Object.keys(a.pose), ...Object.keys(b.pose)]);
        for (const n of names) {
            const pa = a.pose[n], pb = b.pose[n];
            if (n === "rootY" || n === "rootZ") { const v = (pa || 0) + ((pb || 0) - (pa || 0)) * u; root[n === "rootY" ? "y" : "z"] = v; continue; }
            const A3 = pa || [0, 0, 0], B3 = pb || [0, 0, 0];
            set(n, A3[0] + (B3[0] - A3[0]) * u, (A3[1] || 0) + ((B3[1] || 0) - (A3[1] || 0)) * u, (A3[2] || 0) + ((B3[2] || 0) - (A3[2] || 0)) * u);
        }
    }
    // left <-> right copy of a pose (y and z rotations flip)
    static mirrorPose(p) {
        const o = {};
        for (const [n, v] of Object.entries(p)) {
            if (!Array.isArray(v)) { o[n] = v; continue; }
            const m = n.endsWith("L") ? n.slice(0, -1) + "R" : n.endsWith("R") ? n.slice(0, -1) + "L" : n;
            o[m] = [v[0], -(v[1] || 0), -(v[2] || 0)];
        }
        return o;
    }
    static cycleKeys(K, ph) {
        const u = ((ph / (2 * Math.PI)) % 1 + 1) % 1, n = K.length;
        let i = n - 1; for (let j = 0; j < n; j++) if (K[j][0] <= u) i = j;
        const at = (j) => K[(j + n) % n], k1 = at(i), k2 = at(i + 1), k0 = at(i - 1), k3 = at(i + 2);
        const t0 = k1[0], t1 = i + 1 >= n ? k2[0] + 1 : k2[0], f = (u - t0) / (t1 - t0);
        const f2 = f * f, f3 = f2 * f, out = [];
        for (let c = 1; c < 4; c++) out.push(0.5 * (2 * k1[c] + (-k0[c] + k2[c]) * f + (2 * k0[c] - 5 * k1[c] + 4 * k2[c] - k3[c]) * f2 + (-k0[c] + 3 * k1[c] - 3 * k2[c] + k3[c]) * f3));
        return out;
    }
    static smooth(a, b, x) { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }

    update(player, dt) {
        dt = Math.min(dt, 0.05);
        this._dt = dt;
        const A = PlatformerAnimator, rig = this.rig, T = {}, st = this._state(player, dt);
        const set = (b, rx, ry, rz) => { T[b] = [rx || 0, ry || 0, rz || 0]; };
        const root = { x: 0, y: 0, z: 0 }, flip = { ax: 1, ay: 0, az: 0, angle: 0, yaw: 0 };
        this.ik = [];

        const ctx = this._ctx(player, st, dt, set, root, flip), full = this.fullPoses.get(st.act);
        if (!full) this._targets(player, st, set, root, flip, ctx);
        if (this.builtins.lookAt) this._applyLook(player, st, T);

        // ---- ease current angles toward targets ----
        const k = 1 - Math.exp(-st.rate * dt);
        for (const name of Object.keys(this.cur)) {
            const c = this.cur[name], t = T[name] || [0, 0, 0];
            c[0] += (t[0] - c[0]) * k; c[1] += (t[1] - c[1]) * k; c[2] += (t[2] - c[2]) * k;
        }
        const kr = 1 - Math.exp(-(st.rate * 1.2) * dt);
        this.curRoot.x += (root.x - this.curRoot.x) * kr; this.curRoot.y += (root.y - this.curRoot.y) * kr; this.curRoot.z += (root.z - this.curRoot.z) * kr;
        // Cycles (run, walk) are keyed poses that change faster than the easing can follow: easing them halves the stride
        // and smears knee lift and toe-off into a shuffle. So while a cycle plays, it is shown EXACTLY; the easing only
        // blends us into and out of it (locoW ramps over ~0.12 s).
        this.locoW = this.locoW || 0;
        this.locoW += ((st.loco ? 1 : 0) - this.locoW) * (1 - Math.exp(-14 * dt));
        const lw = this.locoW > 0.001 ? this.locoW : 0;
        const shown = {};
        for (const name of Object.keys(this.cur)) {
            const c = this.cur[name], t = T[name] || [0, 0, 0];
            shown[name] = lw ? [c[0] + (t[0] - c[0]) * lw, c[1] + (t[1] - c[1]) * lw, c[2] + (t[2] - c[2]) * lw] : c;
        }
        const rootShown = lw ? { x: this.curRoot.x + (root.x - this.curRoot.x) * lw, y: this.curRoot.y + (root.y - this.curRoot.y) * lw, z: this.curRoot.z + (root.z - this.curRoot.z) * lw } : this.curRoot;

        // ---- crossfade: when the action changes, blend from the last pose shown into the new one ----
        if (st.act !== this._prevAct) {
            if (this._prevAct !== undefined && this.lastQ) this.fade = { from: this.lastQ.map((q) => ({ ...q })), root: { ...this.shownRoot }, t: 0, dur: A.blendTime(this._prevAct, st.act, player.cfg.animation) };
            this._prevAct = st.act;
        }
        const fade = this.fade && this.fade.dur > 0 ? this.fade : null;
        const fw = fade ? A.smooth(0, 1, fade.t / fade.dur) : 1;
        if (fade) { fade.t += dt; if (fade.t >= fade.dur) this.fade = null; }
        if (!this.lastQ) this.lastQ = PlatformerRig.BONES.map(() => ({ x: 0, y: 0, z: 0, w: 1 }));

        // ---- write the pose ----
        const pose = this.pose, bi = this.bi;
        pose.reset();
        if (full) { this._writeFull(full, ctx, fade, fw); this._finish(player, st, dt, ctx); return; }
        for (const b of PlatformerRig.BONES) {
            const n = b[0], c = shown[n];
            let q = PlatformerRig.qeuler(c[0], c[1], c[2]);
            if (n === "root" && flip.angle) q = PlatformerRig.qmul(PlatformerRig.qmul(PlatformerRig.qaxis(0, 1, 0, flip.yaw), PlatformerRig.qaxis(flip.ax, flip.ay, flip.az, flip.angle)), q);   // yaw: turn the body off the travel line before spinning
            // The mesh is bound in a T-pose; every pose here is written for arms HANGING. F folds an arm from T to hanging; the
            // forearm and hand rotations are conjugated into that folded frame, so "bend the elbow" still means the same thing.
            const arm = /^(arm|fore|hand)([LR])$/.exec(n);
            if (arm) {
                const F = PlatformerRig.qaxis(0, 0, 1, arm[2] === "L" ? -player.cfg.animation.armFold : player.cfg.animation.armFold);
                q = arm[1] === "arm" ? PlatformerRig.qmul(q, F) : PlatformerRig.qmul(PlatformerRig.qinv(F), PlatformerRig.qmul(q, F));
            }
            if (fade) q = A.slerp(fade.from[bi[n]], q, fw);
            this.lastQ[bi[n]] = q;
            pose.setQuat(bi[n], q.x, q.y, q.z, q.w);
        }
        const R = rootShown, F = fade ? fade.root : R;
        this.shownRoot = { x: F.x + (R.x - F.x) * fw, y: F.y + (R.y - F.y) * fw, z: F.z + (R.z - F.z) * fw };
        const hipDrop = this.footHip || 0;                                  // foot placement lowers the hips (model units)
        pose.translate(bi.root, this.shownRoot.x, this.shownRoot.y + hipDrop, this.shownRoot.z);
        this._finish(player, st, dt, ctx);
    }

    // A full-pose callback writes the pose; the crossfade blends from the last pose shown into it.
    _writeFull(full, ctx, fade, fw) {
        const A = PlatformerAnimator, pose = this.pose, bi = this.bi;
        full(pose, ctx);
        for (const b of PlatformerRig.BONES) {
            const i = bi[b[0]];
            let q = { x: pose.localQX[i], y: pose.localQY[i], z: pose.localQZ[i], w: pose.localQW[i] };
            if (fade) q = A.slerp(fade.from[i], q, fw);
            this.lastQ[i] = q;
            pose.setQuat(i, q.x, q.y, q.z, q.w);
        }
        const r = bi.root, R = { x: pose.offsetX[r], y: pose.offsetY[r], z: pose.offsetZ[r] }, F = fade ? fade.root : R;
        this.shownRoot = { x: F.x + (R.x - F.x) * fw, y: F.y + (R.y - F.y) * fw, z: F.z + (R.z - F.z) * fw };
        this.curRoot = { ...R };
        pose.offsetX[r] = this.shownRoot.x; pose.offsetY[r] = this.shownRoot.y + (this.footHip || 0); pose.offsetZ[r] = this.shownRoot.z;
    }

    // After the pose is written: arm IK, foot placement, then the game's layers.
    _finish(player, st, dt, ctx) {
        const pose = this.pose;
        pose.update();
        if (this.ik.length && this.builtins.armIK) { for (const r of this.ik) this._solveIK(r); pose.update(); }
        if (this.builtins.footIK) this._footIK(player, st, dt); else this.footHip = 0;
        let any = false;
        for (const l of this.layers) if (l.enabled) { l.fn(pose, ctx); any = true; }
        if (any) pose.update();
    }

    // ---------------------------------------------------------------- derived state
    _state(c, dt) {
        const A = PlatformerAnimator;
        const act = this.force ? this.force.action : c.actionName;
        const at = this.force ? this.force.time : c.actionTime;
        const speed = Math.hypot(c.vel.x, c.vel.z), g = c.cfg.ground;
        const t = A.clamp((c.fwdSpeed || speed) / g.runSpeed, 0, 1.15);
        // locomotion phase advances with distance
        const moving = c.grounded && speed > 0.15 && (act === "ground" || act === "crouch" || act === "wallShimmy" || act === "steepSlide");
        const perCycle = act === "crouch" ? (c.crawling ? 0.85 : 1.0) : 1.3 + 1.7 * t;   // metres per stride cycle (two steps): long bounding strides at a run
        if (moving) this.phase += Math.PI * 2 * (speed / perCycle) * dt;
        else if (act === "swimSurface" || act === "swimDive") this.phase += (2.2 + 4 * A.clamp(speed / 5, 0, 1)) * dt;
        else if (act === "ledgeHang") this.phase += Math.abs((c.hanging && c.hanging.lat) || 0) * 4.5 * dt;
        else if (act === "hangMove") this.phase += Math.PI * ((c.hangSpeed || 0) / c.cfg.hang.stepLength) * dt;   // one hand per step
        else if (act === "climb") this.phase += Math.PI * 2 * ((c.climbMove && c.climbMove.speed) || 0) / 0.9 * dt;   // a hand-and-foot cycle per 0.9 m
        else this.phase += 0.0;
        this.idleT += dt;
        // yaw rate -> banking
        if (this.prevYaw === null) this.prevYaw = c.yaw;
        const dy = PlatformerController.angleDiff(this.prevYaw, c.yaw) / Math.max(dt, 1e-4);
        this.prevYaw = c.yaw;
        this.turn += (A.clamp(dy, -12, 12) - this.turn) * (1 - Math.exp(-10 * dt));
        // base blend rate
        const an = c.cfg.animation;
        let rate = an.baseRate;
        if (/Jump|jump|flip|cartwheel|groundPound|Kick|kick|punch|sweep|dive|Slide|rollout|stomp|Bonk|airHitWall/.test(act)) rate = an.airRate;
        if (/punch|^kick$|^jumpKick$/.test(act)) rate = an.attackRate;
        if (act === "ledgeHang" || act === "mantle" || act === "wallPush" || act === "hangGrab" || act === "hang" || act === "hangMove" || act === "climb" || act === "climbOn") rate = an.hangRate;
        if (act === "poleTopUp" || act === "poleTopDown") rate = 60;                  // the pose is driven by the move itself
        const loco = (act === "ground" && c.grounded && speed >= 0.4 && !(c.sinceLand < 0.16)) || (act === "crouch" && c.crawling && speed > 0.15);
        return { act, at, speed, t, rate, phase: this.phase, moving, loco };
    }

    // ---------------------------------------------------------------- the poses
    _targets(c, s, set, root, flip, ctx) {
        const A = PlatformerAnimator, sin = Math.sin, cos = Math.cos, PI = Math.PI, ph = s.phase, t = s.t;
        const act = s.act, at = s.at;
        const cfg = c.cfg;
        const custom = this.actionPoses.get(act);
        if (custom) { custom(ctx); return; }                // a game's pose for this action replaces the built-in one

        // small helpers to pose both sides
        const { legs, arms, tuck } = A.helpers(set);

        switch (act) {
        case "ground": {
            // landing squash right after touchdown
            const sq = c.sinceLand < 0.16 ? Math.pow(1 - c.sinceLand / 0.16, 2) : 0;
            if (s.speed < 0.4) { this._idle(c, s, set, root, sq); break; }
            // Keyed stride, one cycle per two steps. Each key: [thigh, knee, ankle-extra]; thigh < 0 = forward, knee > 0 = bent,
            // ankle-extra < 0 = toes pointed (down), > 0 = toes up (heel strike). Walk and run keys are blended by speed (t). Right leg runs half a cycle behind.
            const W = PlatformerAnimator.WALK_KEYS, R = PlatformerAnimator.RUN_KEYS;
            const wf = A.clamp(cfg.ground.walkSpeed / cfg.ground.runSpeed, 0.1, 0.95);   // walk speed as a fraction of run speed
            const leg = (p) => {
                // walk -> run blend follows the tuning: pure walk up to 70% of walkSpeed, full run halfway from walkSpeed to runSpeed
                const k = A.cycleKeys(W, p), r = A.cycleKeys(R, p), m = A.smooth(0.7 * wf, wf + 0.5 * (1 - wf), t);
                const th = k[0] + (r[0] - k[0]) * m, kn = k[1] + (r[1] - k[1]) * m, ax = k[2] + (r[2] - k[2]) * m;
                return [th, kn, -(th + kn) - ax];   // foot: -(thigh+knee) keeps it level; then + on the foot bone = toes DOWN
            };
            const L = leg(ph), Rr = leg(ph + PI);
            legs(L[0], L[1], L[2], Rr[0], Rr[1], Rr[2]);
            // arms pump against the legs: elbows bent near 90 deg at a run, swinging from the shoulder
            // Arms swing as one piece from the shoulder with the elbow HELD (~90 deg at a run): a fixed elbow, the motion in
            // the shoulder, and the collarbones rocking forward/back with it (the shoulder girdle moves, not just the joint).
            const pump = 0.35 + 0.85 * t, elbow = 0.35 + 1.2 * t;
            const sw = Math.sin(ph - 0.94);                       // arm + = back; L hand furthest forward as the L foot pushes off behind (opposite)
            const aL = -pump * sw - 0.12 * t, aR = pump * sw - 0.12 * t;   // centred a little forward of hanging
            // forward swing comes ACROSS toward the chest, back swing stays by the hip (+z flares out)
            const tz = (a) => 0.02 - 0.12 * t - 0.08 * t * Math.max(0, -a / pump);   // upper arm held off the body: an open armpit
            arms(aL, -elbow, tz(aL), aR, -elbow, tz(aR));
            // the bent forearm naturally angles the hand OUT past the elbow; twist it in so the fists come toward his centre
            // (less on the back swing, where a full twist would put the hand into his hip)
            const inw = (a) => t * (0.35 + 0.6 * A.clamp(0.5 - a / pump * 0.5, 0, 1));
            set("foreL", -elbow, -inw(aL), 0); set("foreR", -elbow, inw(aR), 0);
            set("clavL", 0, -0.5 * t * sw, 0); set("clavR", 0, -0.5 * t * sw, 0);   // the shoulder rides forward with its arm
            set("handL", 0, 0, 0.2 * t); set("handR", 0, 0, -0.2 * t);              // loose fists, palms in
            // lean into the run, chest counter-twists against the hips, head stays level
            const lean = 0.05 + 0.3 * t;
            set("spine", lean + 0.4 * sq, 0, -this.turn * 0.02 * t);
            set("chest", 0.05 * t, -0.22 * Math.sin(ph) * (0.4 + 0.6 * t), -this.turn * 0.025 * t);
            set("head", -lean * 0.8 - 0.1 * sq, 0.1 * Math.sin(ph) * t);
            // bounce: lowest just after each foot lands, highest mid-flight
            root.y = 0.025 * t - 0.07 * t * Math.cos(2 * (ph - 0.45)) - 0.012 * (1 - t) * Math.cos(2 * ph) - 0.09 * sq;
            set("root", 0.04 * t, 0.16 * Math.sin(ph) * (0.4 + 0.6 * t), 0.04 * Math.sin(ph));
            break;
        }
        case "skid": {
            legs(-0.85, 0.08, 0.25, 0.35, 0.7, 0.2);
            arms(-0.3, -0.5, 0.95, 0.15, -0.3, 0.75);
            set("spine", -0.45); set("chest", -0.15); set("head", 0.25);
            set("root", -0.05, 0.0, -0.1); root.y = -0.1;
            break;
        }
        case "crouch": case "crouchSlide": {
            const crawl = c.crawling && act === "crouch";
            if (!crawl) {
                legs(-1.15, 1.5, 0.15, -1.15, 1.5, 0.15);
                arms(-0.6, -0.8, 0.15, -0.6, -0.8, 0.15);
                set("spine", 0.5); set("chest", 0.2); set("head", -0.35);
                root.y = -0.24 + 0.01 * sin(this.idleT * 2.2); set("root", 0.0);
            } else {
                // Hands and knees, diagonal gait (left hand travels with the right knee). The torso lies nearly level: the
                // root pitches forward R and the thighs swing forward by the same R so they stay vertical under the hips; the
                // knees fold 90 deg so the shins lie flat behind; the arms swing forward by the torso pitch so they stand
                // vertical under the shoulders. The moving hand and knee lift clear; the planted pair sweeps back.
                const R = 1.4, P = R + 0.1;                          // root pitch, total torso pitch (root + spine + chest)
                const a = sin(ph), b = -a;                          // a > 0: left knee / right hand swinging forward
                const kneeL = -R - 0.3 * a, kneeR = -R - 0.3 * b;
                const upL = Math.max(0, cos(ph)), upR = Math.max(0, -cos(ph));   // which knee is in the air (swinging)
                legs(kneeL - 0.15 * upL, 1.6 - 0.25 * upL, 1.35 + 0.2 * upL, kneeR - 0.15 * upR, 1.6 - 0.25 * upR, 1.35 + 0.2 * upR);
                set("thighL", kneeL - 0.15 * upL, 0, 0.08); set("thighR", kneeR - 0.15 * upR, 0, -0.08);
                // hands: the right hand moves with the left knee
                arms(-P - 0.25 - 0.3 * b, -0.15 - 0.6 * upR, 0.05, -P - 0.25 - 0.3 * a, -0.15 - 0.6 * upL, 0.05);   // reaching a little forward
                // hands turned in toward his centre (as in the run): pull the upper arms in and twist the forearms inward
                // (with the arm pitched this far forward it is the Y axis that swings it toward the midline, not Z)
                set("armL", -P - 0.25 - 0.3 * b, -0.6, 0); set("armR", -P - 0.25 - 0.3 * a, 0.6, 0);
                set("foreL", -0.15 - 0.6 * upR, -0.3, 0); set("foreR", -0.15 - 0.6 * upL, 0.3, 0);
                set("handL", 0.6, 0, 0); set("handR", 0.6, 0, 0);
                set("spine", 0.1, 0.06 * a, 0); set("chest", 0, -0.1 * a, 0); set("head", -1.3, 0.12 * a);
                set("root", R, 0.05 * a, 0.06 * a);
                root.y = -0.235 + 0.012 * Math.abs(cos(ph)); root.z = -0.02;
            }
            break;
        }
        case "jump": case "waterJump": case "doubleJump": case "steepJump": case "fall": {
            const rising = A.smooth(-3, 3, c.vel.y);                  // 1 = going up, 0 = falling
            const dbl = act === "doubleJump" ? 1 : 0;
            // rising: one arm punching up, knee up; falling: arms out, legs apart
            const upL = -2.55 - 0.2 * dbl, upR = -0.1 - 2.3 * dbl;
            arms(A.smooth(0, 1, rising) * upL + (1 - rising) * -0.4, -0.2 - 0.3 * rising, 0.35 + 0.9 * (1 - rising) + 0.6 * rising,
                 rising * upR + (1 - rising) * -0.4, -0.2 - 0.3 * rising, 0.35 + 0.9 * (1 - rising) + 0.6 * rising);
            legs(-0.15 - 0.2 * (1 - rising), 0.3 + 0.2 * (1 - rising), 0.3, -0.95 * rising - 0.25 * (1 - rising), 1.35 * rising + 0.55 * (1 - rising), 0.2);
            set("spine", 0.05 + 0.2 * (1 - rising)); set("chest", 0.0, 0.2 * rising); set("head", -0.15 * rising + 0.1 * (1 - rising));
            set("root", 0.0, 0.0, 0.0); root.y = 0.0;
            if (act === "doubleJump") { flip.ax = 0; flip.ay = 1; flip.az = 0; flip.angle = 2 * PI * A.clamp(at / 0.55, 0, 1) * 0 ; }
            break;
        }
        case "tripleJump": {
            const f = A.clamp(at / 0.85, 0, 1);
            tuck(A.smooth(0.05, 0.25, f) * (1 - A.smooth(0.8, 1, f)) * 0.9);
            arms(-1.0, -1.6, 0.2, -1.0, -1.6, 0.2);
            set("spine", 0.3); set("head", -0.2);
            flip.ax = 1; flip.angle = 2 * PI * A.flipEase(f); root.y = 0.1;
            break;
        }
        case "backflip": {
            const f = A.clamp(at / 0.95, 0, 1);
            tuck(A.smooth(0.1, 0.35, f) * (1 - A.smooth(0.8, 1, f)) * 0.85);
            arms(-1.4, -0.8, 0.2, -1.4, -0.8, 0.2);
            set("spine", -0.1); set("head", 0.1);
            flip.ax = 1; flip.angle = -2 * PI * A.flipEase(f); root.y = 0.05;
            break;
        }
        case "sideFlip": {
            const f = A.clamp(at / 0.8, 0, 1);
            tuck(A.smooth(0.1, 0.3, f) * (1 - A.smooth(0.75, 1, f)) * 0.7);
            arms(-0.3, -0.5, 1.2, -0.3, -0.5, 1.2);
            // body turned side-on to the arc, spinning in the arc's plane, head leading (travel is +z)
            const side = c.cartwheelSide || 1;
            // the body starts ~105 deg off the travel line and twists round to face it by the landing, during one spin
            flip.yaw = side * (105 * PI / 180) * (1 - A.smooth(0.05, 0.95, f)); flip.ax = 0; flip.ay = 0; flip.az = 1; flip.angle = 2 * PI * A.flipEase(f) * side;
            break;
        }
        case "cartwheel": {
            const f = A.clamp(at / 0.75, 0, 1), side = c.cartwheelSide || 1;
            arms(-2.4, -0.1, 0.3, -2.4, -0.1, 0.3);
            legs(-0.15, 0.1, 0.1, -0.15, 0.1, 0.1);
            set("spine", 0.05);
            flip.yaw = side * PI / 2; flip.ax = 0; flip.ay = 0; flip.az = 1; flip.angle = -2 * PI * A.flipEase(f) * side; root.y = 0.1;   // side-on, travel is -z
            break;
        }
        case "longJump": {
            // a big committed arc: launch stretched and leaning in with the arms flung back and a heel kicked up behind,
            // then over the top the arms swing through and the legs come forward, knees bent, ready to land
            const up = A.smooth(-3, 5, c.vel.y), down = 1 - up;
            legs(-1.25 * up - 1.35 * down, 1.55 * up + 0.85 * down, 0.35 * up + 0.2 * down,
                 0.35 * up - 1.05 * down, 1.95 * up + 1.15 * down, 0.5 * up + 0.2 * down);
            arms(1.3 * up - 1.1 * down, -0.35 * up - 0.7 * down, 0.4 * up + 0.3 * down, 1.3 * up - 1.1 * down, -0.35 * up - 0.7 * down, 0.4 * up + 0.3 * down);
            set("spine", 0.3 * up + 0.3 * down); set("chest", 0.15 * up + 0.1 * down); set("head", -0.35 * up - 0.3 * down);
            set("root", 0.45 * up + 0.15 * down); root.y = 0.05;
            break;
        }
        // ---------------- attacks ----------------
        case "punch1": case "punch2": case "kick": {
            const K = act === "punch1" ? PlatformerAnimator.JAB_KEYS : act === "punch2" ? PlatformerAnimator.CROSS_KEYS : PlatformerAnimator.KICK_KEYS;
            A.applyKeys(K, at, set, root);
            break;
        }
        case "sweep": {
            const sp = cfg.attack.sweep, f = A.clamp(at / sp.time, 0, 1);
            legs(-1.2, 1.6, 0.15, -0.2, 0.1, 0.0); set("thighR", -0.2, 0, -1.35);             // right leg swung out flat
            arms(-0.6, -0.3, 0.6, -0.6, -0.3, 0.6);                                            // hands down for balance
            set("spine", 0.55); set("head", -0.2);
            root.y = -0.38;
            flip.ax = 0; flip.ay = 1; flip.az = 0; flip.angle = -2 * PI * A.smooth(0.05, 0.85, f);   // the spin
            break;
        }
        case "jumpKick": { A.applyKeys(PlatformerAnimator.JUMP_KICK_KEYS, at, set, root); break; }
        case "dive": {
            arms(-2.95, -0.05, 0.12, -2.95, -0.05, 0.12);                                    // arms out ahead, superman
            legs(0.15, 0.25, 0.4, 0.25, 0.35, 0.4);
            set("spine", 0.05); set("head", -0.6);
            set("root", A.clamp(1.25 - c.vel.y * 0.05, 0.9, 1.6)); root.y = 0.15;
            break;
        }
        case "bellySlide": {
            arms(-2.95, -0.1, 0.25, -2.95, -0.1, 0.25);
            legs(0.2, 0.6, 0.4, 0.3, 0.8, 0.4);
            set("spine", -0.15); set("head", -0.9);
            set("root", 1.5); root.y = -0.32;
            break;
        }
        case "rollout": {
            const f = A.clamp(at / 0.55, 0, 1);
            tuck(A.smooth(0.0, 0.2, f) * (1 - A.smooth(0.8, 1, f)) * 0.9);
            arms(-1.0, -1.5, 0.2, -1.0, -1.5, 0.2); set("spine", 0.4);
            flip.ax = 1; flip.angle = 2 * PI * A.smooth(0, 1, f); root.y = 0.1;
            break;
        }
        case "slideKick": case "slideKickSlide": {
            // on your back, sliding feet first: lead leg straight out, the other tucked, hands behind
            legs(-0.25, 0.05, -0.2, -1.1, 1.5, 0.2);
            arms(0.9, -0.2, 0.5, 0.9, -0.2, 0.5);
            set("spine", 0.35); set("head", 0.55);
            set("root", -1.15); root.y = -0.38;
            break;
        }
        case "hurt": {                                                      // thrown back: arched, arms and legs flung forward
            arms(-1.2, -0.3, 0.9, -1.2, -0.3, 0.9);
            legs(-0.7, 0.6, 0.2, -0.4, 0.9, 0.2);
            set("spine", -0.45); set("chest", -0.15); set("head", 0.35);
            set("root", -0.35); root.y = 0.05;
            break;
        }
        case "bonk": {                                                      // knocked back, landing on your backside
            const sit = c.grounded ? 1 : 0;
            legs(-1.3, 0.4 + 0.6 * (1 - sit), 0.3, -1.1, 0.6, 0.3);
            arms(0.6, -0.5, 0.7, 0.6, -0.5, 0.7);
            set("spine", -0.3 + 0.4 * sit); set("head", 0.3);
            set("root", -0.3 - 0.2 * sit); root.y = -0.35 * sit;
            break;
        }
        case "airHitWall": {                                                // splat: flat against the wall, arms up on it, legs dangling
            arms(-1.65, -0.25, 0.55, -1.65, -0.25, 0.55);
            legs(-0.35, 0.55, 0.25, -0.1, 0.35, 0.25);
            set("spine", -0.12); set("chest", -0.05); set("head", 0.25);
            set("root", -0.08);
            break;
        }
        case "softBonk": {                                                  // knocked back off the wall: leaning back, arms flung forward
            arms(-1.0, -0.45, 0.8, -0.8, -0.35, 0.8);
            legs(-0.55, 0.65, 0.25, -0.2, 0.85, 0.25);
            set("spine", -0.3); set("chest", -0.1); set("head", 0.3);
            set("root", -0.22); root.y = 0.03;
            break;
        }
        case "hurtLand": {
            legs(-0.9, 1.3, 0.2, -0.6, 1.1, 0.2); arms(0.3, -0.6, 0.6, 0.3, -0.6, 0.6);
            set("spine", 0.35); set("head", 0.2); root.y = -0.15;
            break;
        }
        case "dead": {                                                      // flat on your back
            arms(-0.4, -0.3, 1.3, -0.4, -0.3, 1.3); legs(-0.15, 0.2, 0.3, -0.25, 0.35, 0.3);
            set("spine", 0.0); set("head", -0.2);
            set("root", -1.5); root.y = -0.48; root.z = -0.4;
            break;
        }
        case "stompBounce": {
            tuck(0.6); arms(-0.4, -0.6, 1.1, -0.4, -0.6, 1.1); set("spine", 0.15);
            break;
        }
        case "groundPound": {
            const gp = cfg.groundPound;
            if (at < gp.hoverTime) {
                const f = at / gp.hoverTime;
                tuck(0.95); arms(-1.1, -1.9, 0.3, -1.1, -1.9, 0.3); set("spine", 0.45); set("head", -0.3);
                flip.ax = 1; flip.angle = 2 * PI * A.smooth(0, 1, f);
            } else {
                legs(-0.5, 0.3, 0.2, -0.5, 0.3, 0.2); arms(-2.9, -0.2, 0.15, -2.9, -0.2, 0.15);   // fists overhead, slamming down
                set("spine", 0.1); set("head", -0.2); set("root", 0.15);
            }
            break;
        }
        case "groundPoundLand": {
            legs(-1.35, 0.25, 0.3, -1.35, 0.25, 0.3);
            arms(0.55, -0.4, 0.5, 0.55, -0.4, 0.5);
            set("spine", -0.35); set("head", 0.15);
            root.y = -0.3; set("root", -0.1);
            break;
        }
        case "wallSlide": {
            arms(-0.5, -0.4, 1.35, -0.5, -0.4, 1.35);
            legs(-0.2, 0.35, 0.2, -0.45, 0.7, 0.2);
            set("spine", -0.1); set("head", 0.15, 0.0);
            break;
        }
        case "wallKick": case "poleTopJump": {
            const f = A.clamp(at / 0.25, 0, 1);
            legs(-1.0 * (1 - f) - 0.2, 0.15, 0.2, -0.3, 0.6, 0.2);
            arms(-1.6 * (1 - f) - 0.5, -0.4, 0.7, -0.4, -0.4, 0.7);
            set("spine", 0.1); set("chest", 0, 0.5 * (1 - f));
            break;
        }
        case "wallPush": case "wallShimmy": {
            const shim = act === "wallShimmy", a = shim ? sin(ph) : 0;
            const w = c.wallContact || { x: 0, z: 1 };
            legs(-0.15 + 0.3 * a, 0.2, 0.1, -0.15 - 0.3 * a, 0.2, 0.1);
            if (shim) { set("thighL", -0.2, 0, 0.35 * Math.max(0, a)); set("thighR", -0.2, 0, -0.35 * Math.max(0, -a)); }
            set("spine", 0.14); set("head", -0.05);
            this._wallHands(c, w, a, shim);
            break;
        }
        case "ledgeHang": case "mantle": {
            const m = act === "mantle", ld = c.ledge;
            const T = c.cfg.ledge.mantleTime, u = m ? A.clamp(at / T, 0, 1) : 0;
            const sw = !m ? sin(ph) : 0;
            const kick = m ? sin(u * PI * 3.0) * 0.5 * (1 - u) : 0.12 * sin(this.idleT * 1.6);
            legs(0.12 + 0.25 * kick - (m ? 0.7 * A.smooth(0.55, 0.9, u) : 0), 0.25 + 0.2 * Math.max(0, kick), 0.3, 0.12 - 0.25 * kick - (m ? 0.2 : 0), 0.3 + 0.2 * Math.max(0, -kick), 0.3);
            set("spine", m ? 0.2 + 0.6 * A.smooth(0.4, 0.9, u) : -0.04 + 0.04 * sin(this.idleT * 1.3)); set("head", m ? 0.1 : 0.25);
            set("chest", 0, 0.1 * sw);
            root.y = m ? -0.05 : 0.0;
            if (ld) this._ledgeHands(c, ld, sw, m, u);
            break;
        }
        case "hangGrab": case "hang": case "hangMove": {
            // hanging from a ceiling by one hand, dangling from it: the holding hand is pinned to the ceiling, the
            // shoulders tilt (holding side high), the body hangs off to the free side and angles back a little, the
            // head drops toward the free side, the free arm hangs down, the holding-side leg hangs straight and the
            // other knee is bent. Moving goes hand over hand: over each step the free arm swings forward and up to
            // grab ahead while the body swings forward, the hips rise and the legs tuck back; then the hands swap and
            // the tilt flips. The arms are short, so the model is lifted in its box (the head pokes into the ceiling).
            const mv = act === "hangMove" ? A.clamp((c.hangSpeed || 0) / c.cfg.hang.speed, 0, 1) : 0;
            const u = act === "hangMove" ? A.clamp((c._hangStepAcc || 0) / c.cfg.hang.stepLength, 0, 1) : 0;
            const reach = A.smooth(0.1, 0.9, u) * (mv > 0.05 ? 1 : 0), rock = sin(PI * u) * mv;
            const sway = 0.05 * sin(this.idleT * 1.4);
            const sd = (c.hangHand & 1) ? -1 : 1, free = sd > 0 ? "R" : "L";   // sd: +1 holding with the left hand
            const an = c.cfg.animation, tilt = an.hangTilt * (1 - 0.6 * rock);
            // body: tilt (roll toward the free side), angle back, swing forward while moving
            set("root", -0.2 + 0.25 * rock + sway, 0, sd * tilt * 0.4);
            set("spine", 0.05, 0, sd * tilt * 0.35); set("chest", 0, 0, sd * tilt * 0.25);
            set("head", 0.05, 0, sd * 0.3);
            root.x = -sd * 0.1 * (1 - rock); root.y = an.hangLift + 0.06 * rock; root.z = 0.1 * rock;
            // free arm: hangs down, then swings forward and up to grab ahead
            const freeA = 0.1 - 3.2 * reach - 0.5 * rock, freeF = -0.4 * rock - 0.2;
            set("arm" + free, freeA, 0, -sd * tilt * (1 - reach));    // hangs straight down despite the tilt set("fore" + free, freeF);
            // legs: holding side straight, the other knee bent; tuck back while moving
            const st = [0.05 + sway, 0.1, 0.2], bt = [-0.3 + 0.35 * rock, 0.8 + 0.4 * rock, 0.3];
            if (sd > 0) legs(st[0] + 0.2 * rock, st[1] + 0.3 * rock, st[2], bt[0], bt[1], bt[2]);
            else legs(bt[0], bt[1], bt[2], st[0] + 0.2 * rock, st[1] + 0.3 * rock, st[2]);
            // holding hand pinned to the ceiling just over its shoulder
            const lx = Math.cos(c.yaw), lz = -Math.sin(c.yaw), fx = Math.sin(c.yaw), fz = Math.cos(c.yaw);
            const top = c.pos.y + c.cfg.hang.hangDrop + 2 * c.cfg.body.skin - an.hangHandDrop, side = sd * 0.16, fwd = 0.04;
            const wp = { x: c.renderPos.x + lx * side + fx * fwd, y: top, z: c.renderPos.z + lz * side + fz * fwd };
            this._ikArm(sd > 0 ? "L" : "R", this._toModel(c, wp), { x: sd * 0.5, y: 0, z: -0.5 });
            break;
        }
        case "steepSlide": {
            legs(-1.35, 0.15, 0.3, -1.25, 0.25, 0.3);
            arms(0.55, -0.5, 0.55, 0.55, -0.5, 0.55);
            set("spine", -0.5); set("head", 0.2); root.y = -0.22; set("root", -0.15);
            break;
        }
        case "swimSurface": {
            const a = sin(ph), b = sin(ph + PI), mv = A.clamp(s.speed / 4, 0, 1);
            legs(0.2 + 0.4 * a, 0.5 + 0.3 * Math.max(0, a), 0.5, 0.2 + 0.4 * b, 0.5 + 0.3 * Math.max(0, b), 0.5);
            // breaststroke: arms sweep out in front and back in
            const sweep = 0.5 + 0.5 * sin(ph * 0.7);
            arms(-1.2 + 0.5 * sweep, -1.2 + 0.7 * sweep, 0.4 + 0.9 * (1 - sweep) * mv, -1.2 + 0.5 * sweep, -1.2 + 0.7 * sweep, 0.4 + 0.9 * (1 - sweep) * mv);
            set("spine", 0.1 * mv); set("head", -0.1);
            root.y = 0.02 * sin(this.idleT * 2.4);
            break;
        }
        case "swimDive": {
            const a = sin(ph * 1.2), b = sin(ph * 1.2 + PI), pitch = A.clamp(c.pitch || 0, -1.3, 1.3);
            legs(0.25 + 0.35 * a, 0.3 + 0.3 * Math.max(0, a), 0.7, 0.25 + 0.35 * b, 0.3 + 0.3 * Math.max(0, b), 0.7);
            // crawl stroke: alternate arms sweeping overhead
            arms(-2.1 + 1.2 * sin(ph * 0.8), -0.3, 0.2, -2.1 + 1.2 * sin(ph * 0.8 + PI), -0.3, 0.2);
            set("spine", 0.1); set("head", -0.35);
            set("root", 1.3 + pitch * 0.5 + (c.vel.y > 0.5 ? -0.3 : c.vel.y < -0.5 ? 0.2 : 0)); root.y = -0.05;
            break;
        }
        case "climb": case "climbOn": {
            // spread flat on the face: upper arms out to the sides with the forearms up, legs straddled with the knees out
            // and the shins hanging down. Hands and feet move in turn (opposite hand and foot together) as you climb: the
            // reaching arm lifts higher, the stepping knee comes up.
            const a = act === "climb" ? sin(ph) : 0, up = Math.max(0, a), dn = Math.max(0, -a);
            set("armL", -0.2, -2.0, 1.35 + 0.45 * up); set("foreL", 1.25 - 0.2 * up);          // hands on the face
            set("armR", -0.2, 2.0, -1.35 - 0.45 * dn); set("foreR", 1.25 - 0.2 * dn);
            set("thighL", -0.6 - 0.5 * dn, 0.3, 0.3 + 0.3 * dn); set("shinL", 0.75 + 0.5 * dn); set("footL", -0.3, -0.3, -0.3);   // knees to the face, soles down
            set("thighR", -0.6 - 0.5 * up, -0.3, -0.3 - 0.3 * up); set("shinR", 0.75 + 0.5 * up); set("footR", -0.3, 0.3, 0.3);
            set("spine", 0.05); set("head", -0.35);                         // looking up the face
            // lean with the face: on a slope the whole body tips forward onto it, pivoting at the feet (the hips go forward
            // and down by what the tip moves them). Eased, so a change of slope doesn't snap.
            const n = c.climb ? c.climb.n : null, lean = n ? Math.atan2(Math.max(0, n.y), Math.hypot(n.x, n.z)) : 0;
            this.climbLean = (this.climbLean || 0) + (lean - (this.climbLean || 0)) * (1 - Math.exp(-8 * this._dt));
            const L = this.climbLean, hip = c.cfg.animation.climbHipHeight;
            set("root", L);
            root.y = 0.05 - hip * (1 - Math.cos(L)); root.z = hip * Math.sin(L);
            break;
        }
        case "pole": case "poleGrab": {
            // hugging the pole in front of the chest: hands reaching up it, knees up round it. Climbing walks hands and knees
            // up it in turn (the cycle runs off the height on the pole, so it matches the speed).
            const cl = act === "pole" ? Math.abs(c.poleClimbing || 0) > 0 : false, slide = act === "pole" && (c.poleSpin || 0) > 0.05;
            const q = cl ? (c.polePos || 0) * Math.PI * 2 / 0.7 : 0, a = Math.sin(q), b = -a;
            // thicker poles (tree trunks) sit further off: reach more forward, hands wider apart, elbows straighter
            // how far out we hold on (a solid pole or trunk keeps us further off): reach further, lean in
            const gapOut = c.pole ? Math.hypot(c.renderPos.x - c.pole.x, c.renderPos.z - c.pole.z) - PlatformerPoleActions.radius(c.pole, c.renderPos.y + 1.1) : 0.25;
            const th = A.clamp((gapOut - 0.25) / 0.3, 0, 1);
            const reachL = -2.3 + 0.75 * th - 0.35 * a, reachR = -2.3 + 0.75 * th - 0.35 * b, inY = 0.8 - 0.55 * th;
            set("armL", reachL, -inY, 0.15); set("armR", reachR, inY, -0.15);
            set("foreL", -0.55 + 0.5 * th + 0.25 * a); set("foreR", -0.55 + 0.5 * th + 0.25 * b);
            const kL = slide ? 0.2 : 0.35 * Math.max(0, a), kR = slide ? 0.2 : 0.35 * Math.max(0, b);
            legs(-1.05 - kL, 1.45 + kL, 0.4, -1.05 - kR, 1.45 + kR, 0.4);
            set("thighL", -1.05 - kL, 0, -0.25); set("thighR", -1.05 - kR, 0, 0.25);
            set("spine", 0.05 + 0.15 * th); set("head", -0.15 - 0.1 * th);
            root.y = 0.1; root.z = 0.28 * th;                 // a thick trunk: the body leans in to it (our collider stays clear of it)
            break;
        }
        case "poleTopUp": case "poleTopDown": {
            // from hugging the pole, press up and over the top into the handstand (or back): the body pitches forward over
            // the top while the arms go from reaching up to pushing straight down on it
            const e = A.clamp(c.poleT || 0, 0, 1);
            set("root", Math.PI * e); root.y = 0.1 + (c.cfg.animation.poleTopRootY - 0.1) * e; root.z = 0;
            arms(-2.3 - 0.7 * e, -0.55 * (1 - e), 0.15 + 0.3 * e, -2.3 - 0.7 * e, -0.55 * (1 - e), 0.15 + 0.3 * e);
            const k = 1 - e;
            legs(-1.05 * k + 0.05 * e, 1.45 * k + 0.1 * e, 0.4 * k + 0.3 * e, -1.05 * k + 0.05 * e, 1.45 * k + 0.1 * e, 0.4 * k + 0.3 * e);
            set("spine", 0.05 * k - 0.1 * e + 0.35 * Math.sin(Math.PI * e)); set("head", -0.15 * k - 0.4 * e);
            break;
        }
        case "poleTop": {
            // a handstand on the top: upside down, arms straight down to the pole, legs up together
            set("root", Math.PI); root.y = c.cfg.animation.poleTopRootY; root.z = 0;
            arms(-3.0, 0, 0.45, -3.0, 0, 0.45);
            legs(0.05, 0.1 + 0.05 * Math.sin(this.idleT * 2), 0.3, 0.05, 0.1 + 0.05 * Math.sin(this.idleT * 2 + 1), 0.3);
            set("spine", -0.1); set("head", -0.4);
            break;
        }
        default: {
            this._idle(c, s, set, root, 0);
        }
        }

        // pushing a prop: arms out in front, lean in
        if (c.grounded && c.pushing > 0 && act === "ground") { arms(-1.45, -0.2, 0.15, -1.45, -0.2, 0.15); set("spine", 0.3); }
    }

    _idle(c, s, set, root, sq) {
        const sin = Math.sin, T = this.idleT;
        const br = sin(T * 2.1) * 0.5 + 0.5;
        set("thighL", -0.04 - 0.7 * sq, 0, 0.02); set("thighR", -0.04 - 0.7 * sq, 0, -0.02);
        set("shinL", 0.08 + 1.0 * sq); set("shinR", 0.08 + 1.0 * sq);
        set("footL", -0.04 - 0.3 * sq); set("footR", -0.04 - 0.3 * sq);
        set("armL", 0.04 * sin(T * 1.7), 0, 0.01 * br); set("armR", 0.04 * sin(T * 1.7 + 1), 0, -(0.01 * br));
        set("foreL", -0.25 - 0.05 * br); set("foreR", -0.25 - 0.05 * br);
        set("spine", 0.03 + 0.012 * br + 0.35 * sq); set("chest", 0.01 + 0.012 * br);
        set("root", 0, 0.05 * sin(T * 0.6), 0.02 * sin(T * 0.9));
        root.y = -0.01 * br - 0.08 * sq;
    }

    // Head look-at layered on top of whatever the pose set: turns toward `lookTarget` (a world point), limited.
    _applyLook(c, s, T) {
        const A = PlatformerAnimator;
        if (!this.lookTarget || /flip|Flip|cartwheel|groundPound|longJump|swimDive|tripleJump|crouch$|crouchSlide|punch|kick|Kick|sweep|dive|Slide|rollout|hurt|dead|bonk/.test(s.act)) return;
        const m = this._toModel(c, this.lookTarget);
        const ry = A.clamp(Math.atan2(m.x, m.z), -0.9, 0.9), rx = A.clamp(-Math.atan2(m.y - 1.14, Math.hypot(m.x, m.z)), -0.45, 0.45);
        const w = /^(ground|ledgeHang|swimSurface|wallPush)$/.test(s.act) ? (s.speed < 1 ? 0.8 : 0.35) : 0.2;
        const h = T.head || (T.head = [0, 0, 0]), n = T.neck || (T.neck = [0, 0, 0]);
        h[0] += rx * w * 0.6; h[1] += ry * w * 0.65; n[0] += rx * w * 0.4; n[1] += ry * w * 0.35;
    }

    // ---------------------------------------------------------------- foot placement (cfg.animation.footIK)
    // On the ground, each foot is put on the surface under it: a ray down under each ankle gives how much higher / lower the
    // ground is there than under the collider; the hips drop by the lower of the two (so that foot can reach), and two-bone IK
    // on thigh-shin-foot lifts each foot by the rest. Offsets ease in and out, and fade with running speed.
    _footIK(c, s, dt) {
        const a = c.cfg.animation, A = PlatformerAnimator, pose = this.pose, bi = this.bi, sc = this.rig.scale;
        const on = a.footIK && c.grounded && /^(ground|crouch|skid|wallPush|wallShimmy|punch1|punch2|kick|hurtLand|groundPoundLand|sweep)$/.test(s.act) && !c.crawling;
        const w = on ? A.clamp(1 - s.speed / (c.cfg.ground.runSpeed * 1.2), 0.15, 1) : 0;
        const k = 1 - Math.exp(-a.footIKRate * dt);
        this.footOff = this.footOff || { L: 0, R: 0 };
        for (const side of ["L", "R"]) {
            let want = 0;
            if (on) {
                const wp = this._toWorld(c, { x: pose.worldX[bi["foot" + side]], y: pose.worldY[bi["foot" + side]], z: pose.worldZ[bi["foot" + side]] });
                const hit = c.ray(wp.x, c.renderPos.y + a.footIKMaxStep + 0.1, wp.z, wp.x, c.renderPos.y - a.footIKMaxStep - 0.1, wp.z);
                if (hit && hit.normal.y > 0.5) want = A.clamp(hit.point.y - c.renderPos.y, -a.footIKMaxStep, a.footIKMaxStep) * w;
            }
            this.footOff[side] += (want - this.footOff[side]) * k;
        }
        const hip = Math.min(0, this.footOff.L, this.footOff.R);
        this.footHip = hip / sc;                                            // applied to the root next frame
        if (!on && Math.abs(this.footOff.L) < 0.002 && Math.abs(this.footOff.R) < 0.002) return;
        // lift each foot by (its offset - the hip drop), in model space, with the knee bending forward
        for (const side of ["L", "R"]) {
            const lift = (this.footOff[side] - hip) / sc;
            if (lift < 0.002) continue;
            const f = bi["foot" + side];
            this._solveIK({ upper: "thigh" + side, lower: "shin" + side, end: "foot" + side,
                target: { x: pose.worldX[f], y: pose.worldY[f] + lift, z: pose.worldZ[f] }, pole: { x: 0, y: 0, z: 1 } });
        }
        pose.update();
    }
    _toWorld(c, m) {
        const yaw = this.rig.visYaw !== undefined ? this.rig.visYaw : c.yaw, sc = this.rig.scale, cs = Math.cos(yaw), sn = Math.sin(yaw);
        const vo = c.visualOffset || { x: 0, z: 0 }, x = m.x * sc, z = m.z * sc;
        return { x: c.renderPos.x + vo.x + x * cs + z * sn, y: c.renderPos.y + m.y * sc, z: c.renderPos.z + vo.z - x * sn + z * cs };
    }

    // ---------------------------------------------------------------- world <-> model
    _toModel(c, p) {
        const yaw = this.rig.visYaw !== undefined ? this.rig.visYaw : c.yaw, sc = this.rig.scale;
        const dx = p.x - c.renderPos.x, dy = p.y - c.renderPos.y, dz = p.z - c.renderPos.z, cs = Math.cos(yaw), sn = Math.sin(yaw);
        // inverse of rotation about +Y by yaw
        return { x: (dx * cs - dz * sn) / sc, y: dy / sc, z: (dx * sn + dz * cs) / sc };
    }

    // ---------------------------------------------------------------- IK
    _ikArm(side, target, pole) { this.ik.push({ upper: "arm" + side, lower: "fore" + side, end: "hand" + side, target, pole }); }

    _wallHands(c, w, a, shim) {
        // hands flat on the wall at chest height, either side of us; the wall plane is in front (we face it)
        const ext = c.wallExtent(w.x, w.z), gap = ext + 0.03;
        // wall plane point along -n from us at distance gap (world), then to model space
        const base = { x: c.renderPos.x - w.x * (gap + 0.0), y: c.renderPos.y + 1.05, z: c.renderPos.z - w.z * (gap + 0.0) };
        const tx = -w.z, tz = w.x;                              // tangent along the wall
        const sh = shim ? 0.1 * a : 0;
        for (const [side, k] of [["L", 1], ["R", -1]]) {
            // our left is +x in model space; in world, left = (cos yaw, -sin yaw) for facing (sin yaw, cos yaw)
            const lx = Math.cos(c.yaw), lz = -Math.sin(c.yaw);
            const off = 0.2 * k + (side === "L" ? sh : -sh);
            const wp = { x: base.x + lx * 0.2 * k + tx * 0, y: base.y + (side === "L" ? 0.05 : 0) , z: base.z + lz * 0.2 * k };
            if (shim) { wp.x += tx * (side === "L" ? sh : -sh); wp.z += tz * (side === "L" ? sh : -sh); }
            this._ikArm(side, this._toModel(c, wp), { x: k * 0.6, y: -0.2, z: -0.4 });
        }
    }

    _ledgeHands(c, ld, sw, mantle, u) {
        const ext = ld.ext, edge = { x: ld.hang.x - ld.nx * (ext + c.cfg.ledge.hangGap + 0.0), z: ld.hang.z - ld.nz * (ext + c.cfg.ledge.hangGap) };
        const tx = -ld.nz, tz = ld.nx;
        const lx = Math.cos(c.yaw), lz = -Math.sin(c.yaw);
        for (const [side, k] of [["L", 1], ["R", -1]]) {
            let y = ld.ledgeY + 0.0, back = 0.06;
            let sx = k * 0.2, along = side === "L" ? sw : -sw;
            if (mantle) {                                           // pull up, then press down on the top
                const press = PlatformerAnimator.smooth(0.55, 0.85, u);
                y = ld.ledgeY + 0.02 + 0.0 * press; back = 0.06 - 0.28 * press;
            }
            const wp = { x: edge.x - ld.nx * back + lx * sx + tx * 0.09 * along, y: y, z: edge.z - ld.nz * back + lz * sx + tz * 0.09 * along };
            this._ikArm(side, this._toModel(c, wp), { x: k * 0.7, y: -0.3, z: -0.4 });
        }
    }

    // two-bone IK in model space for one arm
    _solveIK(r) {
        const pose = this.pose, bi = this.bi, sk = pose.skeleton, R = PlatformerRig;
        const ui = bi[r.upper], li = bi[r.lower], ei = bi[r.end];
        const Lb = sk.bones[li], Eb = sk.bones[ei];
        const L1 = Math.hypot(Lb.restX, Lb.restY, Lb.restZ), L2 = Math.hypot(Eb.restX, Eb.restY, Eb.restZ);
        const S = { x: pose.worldX[ui], y: pose.worldY[ui], z: pose.worldZ[ui] };
        let d = { x: r.target.x - S.x, y: r.target.y - S.y, z: r.target.z - S.z };
        let dist = Math.hypot(d.x, d.y, d.z);
        if (dist < 1e-5) return;
        const u = { x: d.x / dist, y: d.y / dist, z: d.z / dist };
        dist = Math.min(dist, (L1 + L2) * 0.999); dist = Math.max(dist, Math.abs(L1 - L2) + 1e-3);
        // elbow position: law of cosines, bent toward the pole
        const cosA = (L1 * L1 + dist * dist - L2 * L2) / (2 * L1 * dist), sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
        let pv = { x: r.pole.x, y: r.pole.y, z: r.pole.z }, dp = pv.x * u.x + pv.y * u.y + pv.z * u.z;
        pv = { x: pv.x - u.x * dp, y: pv.y - u.y * dp, z: pv.z - u.z * dp };
        const pl = Math.hypot(pv.x, pv.y, pv.z) || 1; pv = { x: pv.x / pl, y: pv.y / pl, z: pv.z / pl };
        const E = { x: S.x + L1 * (cosA * u.x + sinA * pv.x), y: S.y + L1 * (cosA * u.y + sinA * pv.y), z: S.z + L1 * (cosA * u.z + sinA * pv.z) };
        const T2 = { x: S.x + u.x * dist, y: S.y + u.y * dist, z: S.z + u.z * dist };
        const e1 = { x: (E.x - S.x) / L1, y: (E.y - S.y) / L1, z: (E.z - S.z) / L1 };
        const e2 = { x: (T2.x - E.x) / L2, y: (T2.y - E.y) / L2, z: (T2.z - E.z) / L2 };
        const rd1 = { x: Lb.restX / L1, y: Lb.restY / L1, z: Lb.restZ / L1 };
        const rd2 = { x: Eb.restX / L2, y: Eb.restY / L2, z: Eb.restZ / L2 };
        const Q1 = R.qarc(rd1, e1), Q2 = R.qarc(rd2, e2);
        const pu = sk.bones[ui].parent, PQ = { x: pose.worldQX[pu], y: pose.worldQY[pu], z: pose.worldQZ[pu], w: pose.worldQW[pu] };
        const lu = R.qmul(R.qinv(PQ), Q1), ll = R.qmul(R.qinv(Q1), Q2);
        pose.setQuat(ui, lu.x, lu.y, lu.z, lu.w);
        pose.setQuat(li, ll.x, ll.y, ll.z, ll.w);
    }
}

// ---------------- attack clips (anticipation -> snap -> overshoot -> hold -> recover) ----------------
{
    const P = PlatformerAnimator, M = P.mirrorPose;
    // fighting guard: lead (left) foot forward, fists up by the chin, chin tucked, weight low
    const guard = {
        thighL: [-0.4, 0, 0.05], shinL: [0.45], footL: [-0.05], thighR: [0.25, 0, -0.08], shinR: [0.4], footR: [-0.3],
        armL: [-0.75, 0, 0.25], foreL: [-2.0, 0.3], armR: [-0.6, 0, -0.25], foreR: [-2.1, -0.3],
        spine: [0.15], chest: [0.05, -0.15], head: [-0.1, 0.15], root: [0, -0.15], rootY: -0.07
    };
    const with_ = (base, over) => Object.assign({}, base, over);
    // JAB (left): a small hitch back, then the fist snaps straight out with the shoulder rolling in behind it
    const jabWind = with_(guard, { armL: [-0.55, 0, 0.35], foreL: [-2.2, 0.3], chest: [0.05, 0.35], clavL: [0, 0.15], rootY: -0.09 });
    const jabHit = with_(guard, {
        armL: [-1.55, 0, 0.0], foreL: [-0.05, 0.6], handL: [0, 0, 0.3], clavL: [0, -0.4], chest: [0.05, -0.45], head: [-0.05, 0.3],
        spine: [0.22], root: [0.04, -0.25], thighL: [-0.5, 0, 0.05], shinL: [0.5], rootY: -0.1, rootZ: 0.05,
        armR: [-0.7, 0, -0.15], foreR: [-2.2, -0.3]
    });
    const jabOver = with_(jabHit, { armL: [-1.62, 0, -0.03], chest: [0.07, -0.55], clavL: [0, -0.48], rootZ: 0.07 });
    P.JAB_KEYS = [
        { t: 0, pose: guard }, { t: 0.035, pose: jabWind }, { t: 0.075, e: "o", pose: jabOver }, { t: 0.11, pose: jabHit },
        { t: 0.18, pose: jabHit }, { t: 0.3, pose: guard }
    ];
    // CROSS (right): load the back hip, then the whole body turns through it: rear heel lifts and pivots, hips and chest
    // whip round, the right fist drives across the centre line, the lead hand pulls back to the chin
    const crossWind = with_(guard, { chest: [0.0, -0.5], root: [0, -0.35], armR: [-0.45, 0, -0.35], foreR: [-2.3, -0.3], rootY: -0.1, spine: [0.1] });
    const crossHit = {
        thighL: [-0.55, 0, 0.05], shinL: [0.6], footL: [0.0], thighR: [0.45, 0, -0.05], shinR: [0.55], footR: [0.45],
        armR: [-1.6, 0, 0.1], foreR: [-0.05, -0.6], handR: [0, 0, -0.3], clavR: [0, 0.45],
        armL: [-0.95, 0, 0.35], foreL: [-2.3, 0.4],
        spine: [0.3], chest: [0.08, 0.35], head: [-0.15, -0.5], root: [0.06, 0.45], rootY: -0.14, rootZ: 0.12
    };
    const crossOver = with_(crossHit, { armR: [-1.66, 0, 0.14], chest: [0.1, 0.45], root: [0.08, 0.52], rootZ: 0.15 });
    P.CROSS_KEYS = [
        { t: 0, pose: jabHit }, { t: 0.04, pose: crossWind }, { t: 0.085, e: "o", pose: crossOver }, { t: 0.12, pose: crossHit },
        { t: 0.18, pose: crossHit }, { t: 0.3, pose: with_(guard, { root: [0, 0.05], chest: [0.05, 0.05] }) }
    ];
    // KICK (right front snap kick): sink, knee chambers high, then the shin snaps out with the toes pointed while the body
    // leans back to counter it and the arms fling back for balance; re-chamber, then plant
    const chamber = {
        thighL: [-0.15, 0, 0.05], shinL: [0.55], footL: [-0.1], thighR: [-1.5, 0, -0.05], shinR: [2.2], footR: [0.35],
        armL: [-0.5, 0, 0.8], foreL: [-1.2], armR: [0.1, 0, -0.7], foreR: [-1.0],
        spine: [-0.05], chest: [0, 0.15], head: [0.05, -0.1], root: [-0.05, 0.2], rootY: -0.1
    };
    const kickHit = {
        thighL: [-0.05, 0, 0.05], shinL: [0.25], footL: [-0.25], thighR: [-1.7, 0, -0.05], shinR: [0.05], footR: [-0.6],
        armL: [0.55, 0, 1.0], foreL: [-0.5], armR: [0.7, 0, -0.95], foreR: [-0.45],
        spine: [-0.35], chest: [-0.05, -0.1], head: [0.35, 0], root: [-0.12, 0.1], rootY: 0.0, rootZ: -0.04
    };
    const kickOver = with_(kickHit, { thighR: [-1.82, 0, -0.05], shinR: [-0.03], spine: [-0.42], armL: [0.7, 0, 1.05], armR: [0.85, 0, -1.0] });
    P.KICK_KEYS = [
        { t: 0, pose: crossHit }, { t: 0.08, pose: chamber }, { t: 0.13, e: "o", pose: kickOver }, { t: 0.17, pose: kickHit },
        { t: 0.26, pose: with_(kickHit, { thighR: [-1.6, 0, -0.05], shinR: [0.15] }) },
        { t: 0.34, pose: with_(chamber, { thighR: [-1.2, 0, -0.05], shinR: [1.7] }) },
        { t: 0.45, pose: with_(guard, { thighL: [-0.1, 0, 0.05], thighR: [-0.1, 0, -0.05], shinL: [0.3], shinR: [0.3] }) }
    ];
    // JUMP KICK: tuck tight, then one leg shoots out straight as the other folds under; body lays back, arms flung wide
    const tuck = {
        thighL: [-1.3, 0, 0.1], shinL: [2.1], footL: [0.3], thighR: [-1.1, 0, -0.1], shinR: [2.0], footR: [0.3],
        armL: [-1.0, 0, 0.5], foreL: [-1.6], armR: [-0.9, 0, -0.5], foreR: [-1.6],
        spine: [0.25], chest: [0.1], head: [-0.15], root: [0.1, 0.15]
    };
    const fly = {
        thighL: [-0.35, 0, 0.1], shinL: [2.0], footL: [0.35], thighR: [-1.65, 0, -0.08], shinR: [0.0], footR: [-0.65],
        armL: [0.6, 0, 1.15], foreL: [-0.35], armR: [0.9, 0, -1.0], foreR: [-0.4], handL: [0, 0, 0.3], handR: [0, 0, -0.3],
        spine: [-0.4], chest: [-0.1, -0.15], head: [0.4, 0.05], root: [-0.18, 0.2]
    };
    const flyOver = with_(fly, { thighR: [-1.78, 0, -0.08], shinR: [-0.04], spine: [-0.48], armL: [0.75, 0, 1.2], armR: [1.05, 0, -1.05] });
    P.JUMP_KICK_KEYS = [
        { t: 0, pose: tuck }, { t: 0.05, pose: tuck }, { t: 0.1, e: "o", pose: flyOver }, { t: 0.15, pose: fly },
        { t: 0.32, pose: with_(fly, { thighR: [-1.55, 0, -0.08], shinR: [0.1], spine: [-0.35] }) },
        { t: 0.55, pose: with_(tuck, { thighL: [-0.6, 0, 0.1], shinL: [0.9], thighR: [-0.5, 0, -0.1], shinR: [0.8], armL: [-0.3, 0, 0.9], armR: [-0.3, 0, -0.9], foreL: [-0.6], foreR: [-0.6], spine: [0.05], root: [0, 0] }) }
    ];
}
