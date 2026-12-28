// actionengine/character/actionchains.js
/**
 * ActionChains - the loose parts of a body: hair, tails, coats, capes, chains, cords. They hang on bones of an ActionPose and
 * swing by themselves. Not physics bodies: nothing pushes back on what they hang from, and they don't tangle with each other.
 *
 *     const loose = new ActionChains(pose);
 *     loose.add(["hair1", "hair2", "hair3"], { stiffness: 0.1, settle: 8 });
 *     loose.sheet([["c1a", "c1b"], ["c2a", "c2b"], ["c3a", "c3b"]], { stiffness: 0.03 });      // cloth: columns side by side
 *     const cord = loose.add(cordBones, { stiffness: 0.01, end: socket });                     // both ends held
 *
 *     // every frame, last of all: after the move is played and hands have reached
 *     loose.update(dt);
 *
 * The bones of a chain go from the one that is fixed to the loose end, each the child of the one before. What they hang from
 * is the bone above the first. Whatever hangs on them (a bell on a chain) goes along.
 *
 * Their SHAPE is the pose's: the rest pose, or what a move does with those bones, so a tail can wag and swing at once.
 *
 * It needs the pose placed in the world (pose.place), or gravity and wind turn with the body.
 *
 * Few, longer bones calm down sooner than many short ones and cost less: 3 or 4 for a strand of hair, 6 for a little chain.
 *
 * What add() and sheet() take. All of it can be changed later on what they give back:
 *   stiffness   0..1   how hard it wants its shape. 0 a rope, 0.03 cloth, 0.1 hair, 0.4 an antenna, 1 nearly rigid
 *   taper       0..1   how much of that is gone at the loose end
 *   drag        0..1   the air: it trails when the body moves. 0.05 a chain, 0.1 hair, 0.2 a wide skirt
 *   settle      0..    it calms down with the body it hangs from, without trailing more. Hair wants 5 to 10, or it is a slinky
 *   gravity     metres a second, a second. Less than the real 9.8 looks heavier than you would think: hair 5, cloth 6
 *   wind        how much of loose.wind it feels
 *   tip         [x, y, z] in the rest pose: from the last bone to the end of it. Left out: as long as the one before
 *   hits        what it can't go through: [{ bone, a, b, radius }], a capsule between two spots of the rest pose on a bone of this pose
 *               (with between: { bone, a, b } it runs half way between the two: what fills a skirt between the legs);
 *               or { from, to, radius } with anything that has a position (an ActionSpot on somebody else, a ball: leave out `to`)
 *   grip        0..1   how much it sticks to the floor when it lies there
 *   end         holds the loose end: a point, or anything with a `.position`. null lets go. If it is too far away the chain is
 *               stretched out straight, and `missed` says by how much
 */
class ActionChains {
    static DEFAULTS = { stiffness: 0.1, taper: 0, drag: 0.12, settle: 0, gravity: 6, wind: 1, tip: null, hits: [], grip: 0, end: null };
    static STEP = 0.0085;       // seconds: a long frame is cut into steps about as long as this

    constructor(pose) {
        this.pose = pose;
        this.chains = [];
        this.sheets = [];
        this.wind = [0, 0, 0];      // metres a second, a second. It gusts by itself
        this.floor = null;          // a height nothing goes below, or null
        // 0..1: how much of the body's own movement they simply go along with. For what repeats, a run: about 0.7. Steps come at
        // nearly the rate hair swings by itself, and each would push it higher, like a child on a swing
        this.calm = 0;
        this.time = 0;
    }

    add(bones, options = {}) {
        for (const key in options) if (!(key in ActionChains.DEFAULTS)) throw new Error("ActionChains: '" + key + "' is not something a chain has");
        const s = this.pose.skeleton, L = bones.map((b) => this.pose._bone(b)), last = L[L.length - 1];
        L.forEach((b, i) => { if (i && s.bones[b].parent !== L[i - 1]) throw new Error("ActionChains: '" + s.bones[b].name + "' does not hang on '" + s.bones[L[i - 1]].name + "'"); });
        const chain = { ...ActionChains.DEFAULTS, ...options, bones: L, points: null, turns: null, missed: 0, _v: null, _wrote: null, _shape: null, _was: null };
        if (!chain.tip) {
            const p = s.bones[last].parent;
            chain.tip = p < 0 ? [0, -0.1, 0] : [s.restX[last] - s.restX[p], s.restY[last] - s.restY[p], s.restZ[last] - s.restZ[p]];
        }
        this.chains.push(chain);
        return chain;
    }

    /**
     * Cloth: chains side by side that hold on to each other.
     * @param {string[][]} columns   each a chain, in order, all as long as each other
     * @param {Object} [options]     as for add, and
     *   @param {boolean} [options.round=false]   the last holds on to the first: a skirt
     *   @param {number} [options.stretch=1.05]   how far apart two neighbours can get, against the rest pose
     *   @param {number} [options.squeeze=0.55]   and how close
     * @returns {Object} { columns: the chains, round, stretch, squeeze, set(options): the same for all of them }
     */
    sheet(columns, { round, stretch, squeeze, ...options } = {}) {
        return this.join(columns.map((c) => this.add(c, options)), { round, stretch, squeeze });
    }

    /** The same with chains that are there already. */
    join(made, { round = false, stretch = 1.05, squeeze = 0.55 } = {}) {
        if (made.some((c) => c.bones.length !== made[0].bones.length)) throw new Error("ActionChains: the columns of a sheet must be as long as each other");
        const S = this.pose.skeleton;
        // how far apart they are at rest, joint by joint, and at the hem
        const at = (c, i) => { const n = c.bones.length, b = c.bones[Math.min(i, n - 1)], t = i === n ? c.tip : [0, 0, 0]; return [S.restX[b] + t[0], S.restY[b] + t[1], S.restZ[b] + t[2]]; };
        const pairs = made.map((c, i) => [c, made[(i + 1) % made.length]]).slice(0, round ? undefined : -1);
        const sheet = { columns: made, round, stretch, squeeze, set: (o) => { for (const c of made) Object.assign(c, o); return sheet; },
            _pairs: pairs.map(([a, b]) => ({ a, b, apart: Array.from({ length: a.bones.length + 1 }, (_, i) => { const p = at(a, i), q = at(b, i); return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); }) })) };
        this.sheets.push(sheet);
        return sheet;
    }

    /** Take a chain or a sheet off again. */
    remove(what) {
        const gone = what.columns || [what];
        this.chains = this.chains.filter((c) => !gone.includes(c));
        this.sheets = this.sheets.filter((s) => s !== what);
    }

    /** Lay them down as the pose has them, at rest: after a teleport or a cut. */
    settle() {
        for (const c of this.chains) c.points = c._was = null;
        return this;
    }

    update(dt) {
        if (!this.chains.length) return;
        this.swing(dt);
        let first = Infinity;
        for (const c of this.chains) { this._write(c); first = Math.min(first, c.bones[0]); }
        this.pose.update(first);
    }

    /**
     * Work out where everything swings to without touching the pose: chain.points has every joint and the loose end, chain.turns how each
     * bone is turned, as everybody outside sees it. For a rig that keeps its own bones; update() does this and writes it.
     */
    swing(dt) {
        dt = Math.min(dt, 0.05);
        const steps = Math.max(1, Math.round(dt / ActionChains.STEP)), h = dt / steps || 0.001;
        this.time += dt;
        for (const c of this.chains) this._prepare(c, dt);
        for (let k = 1; k <= steps; k++) {
            for (const c of this.chains) this._swing(c, k / steps, h);
            for (const s of this.sheets) this._hold(s);
            for (const c of this.chains) this._speeds(c, h);
        }
        for (const c of this.chains) this._turns(c);
    }

    // ================================================================ inside. Points are [x, y, z] here

    static _rot(q, v) {
        const x = 2 * (q.y * v[2] - q.z * v[1]), y = 2 * (q.z * v[0] - q.x * v[2]), z = 2 * (q.x * v[1] - q.y * v[0]);
        return [v[0] + q.w * x + q.y * z - q.z * y, v[1] + q.w * y + q.z * x - q.x * z, v[2] + q.w * z + q.x * y - q.y * x];
    }
    static _times(a, b) { return ActionPose._qmul(a.x, a.y, a.z, a.w, b.x, b.y, b.z, b.w, {}); }
    static _apart(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); }
    static _unit(v) { const l = Math.hypot(v[0], v[1], v[2]); return l > 1e-9 ? [v[0] / l, v[1] / l, v[2] / l] : [0, -1, 0]; }
    static _arc(a, b) {
        const d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        if (d > 0.999999) return { x: 0, y: 0, z: 0, w: 1 };
        return ActionPose._arc({ x: a[0], y: a[1], z: a[2] }, { x: b[0], y: b[1], z: b[2] });
    }
    static _at(target) { const p = ActionSpot.point(target); return [p.x, p.y, p.z]; }

    // what the pose says about this chain in this frame
    _prepare(c, dt) {
        const pose = this.pose, S = pose.skeleton, A = ActionChains, L = c.bones, n = L.length, above = S.bones[L[0]].parent;
        const q = pose._above(L[0]), p = above >= 0 ? [pose.worldX[above], pose.worldY[above], pose.worldZ[above]] : pose.placed ? [pose.placed.x, pose.placed.y, pose.placed.z] : [0, 0, 0];
        const base = [pose.worldX[L[0]], pose.worldY[L[0]], pose.worldZ[L[0]]], scale = (above >= 0 ? pose.worldScaleX[above] : pose.placed ? pose.placed.scale : 1);

        // the shape it wants: how each bone is turned against the one before. A bone nobody has touched since we turned it keeps the shape it had
        if (!c._shape) { c._shape = L.map(() => null); c._wrote = L.map(() => null); }
        c._turn = L.map((b, i) => {
            const w = c._wrote[i], same = w && pose.localQX[b] === w[0] && pose.localQY[b] === w[1] && pose.localQZ[b] === w[2] && pose.localQW[b] === w[3] && !pose.localPitch[b] && !pose.localYaw[b] && !pose.localRoll[b];
            if (!same) c._shape[i] = pose._local(b);
            const r = S.bones[b].restQ;
            return r ? A._times(r, c._shape[i]) : c._shape[i];
        });
        const t = pose._unturn(L[n - 1], c.tip[0], c.tip[1], c.tip[2]);
        c._rest = L.map((b, i) => {
            const d = i < n - 1 ? S.bones[L[i + 1]] : null, k = L[i + 1];
            return d ? [(d.restX + pose.shiftX[k]) * scale, (d.restY + pose.shiftY[k]) * scale, (d.restZ + pose.shiftZ[k]) * scale] : [t.x * scale, t.y * scale, t.z * scale];
        });
        c._long = c._rest.map((v) => Math.hypot(v[0], v[1], v[2]));

        // how what it hangs from has moved
        const was = c._was, near = was && dt > 0 && A._apart(was.p, p) < 1;
        c._along = null;
        if (near) {
            const turn = A._times(q, { x: -was.q.x, y: -was.q.y, z: -was.q.z, w: was.q.w });
            const carried = (v) => { const r = A._rot(turn, [v[0] - was.p[0], v[1] - was.p[1], v[2] - was.p[2]]); return [p[0] + r[0], p[1] + r[1], p[2] + r[2]]; };
            if (c.settle) c._along = (v) => { const g = carried(v), k = (1 - this.calm) / dt; return [(g[0] - v[0]) * k, (g[1] - v[1]) * k, (g[2] - v[2]) * k]; };
            if (this.calm > 0 && c.points) {
                const k = this.calm, some = ActionPose._slerp({ x: 0, y: 0, z: 0, w: 1 }, turn, k);
                c.points = c.points.map((v) => { const g = carried(v); return [v[0] + (g[0] - v[0]) * k, v[1] + (g[1] - v[1]) * k, v[2] + (g[2] - v[2]) * k]; });
                c._v = c._v.map((v) => A._rot(some, v));
            }
        }
        c._was = { p, q };

        if (!c.points || A._apart(c.points[0], base) > 2.5 * scale) {
            c.points = [base];
            let turn = q;
            for (let i = 0; i < n; i++) { turn = A._times(turn, c._turn[i]); const d = A._rot(turn, c._rest[i]), o = c.points[i]; c.points.push([o[0] + d[0], o[1] + d[1], o[2] + d[2]]); }
            c._v = c.points.map(() => [0, 0, 0]);
        }
        c._from = c.points[0];
        c._base = base;
        c._q = q;
        c._stop = c.hits.map((e) => {
            if (e.bone !== undefined) {
                const a = A._at(pose.point(e.bone, e.a)), b = A._at(pose.point(e.bone, e.b || e.a)), m = e.between;
                if (m) { const p = A._at(pose.point(m.bone, m.a)), q = A._at(pose.point(m.bone, m.b || m.a)); for (let i = 0; i < 3; i++) { a[i] = (a[i] + p[i]) / 2; b[i] = (b[i] + q[i]) / 2; } }
                return { a, b, r: e.radius * scale };
            }
            const a = A._at(e.from);
            return { a, b: e.to ? A._at(e.to) : a, r: e.radius };
        });
        c._end = c.end ? A._at(c.end) : null;
    }

    // one short step: every joint is pulled, and put back at its bone's length from the one before
    _swing(c, share, h) {
        const A = ActionChains, P = c.points, V = c._v, n = c.bones.length, W = this.wind, B = c._base, F = c._from;
        c._old = P.slice();
        P[0] = [F[0] + (B[0] - F[0]) * share, F[1] + (B[1] - F[1]) * share, F[2] + (B[2] - F[2]) * share];
        const settle = c.settle ? 1 - Math.exp(-c.settle * h) : 0;
        let q = c._q;
        for (let i = 0; i < n; i++) {
            q = A._times(q, c._turn[i]);
            const want = A._rot(q, c._rest[i]), o = P[i], p = P[i + 1], v = V[i + 1], pull = c.stiffness * (1 - c.taper * i / n) * 900;
            const t = this.time * 2.3 + i * 0.9 + c.bones[0] * 0.37, gust = (0.65 + 0.35 * Math.sin(t) + 0.3 * Math.sin(t * 2.7)) * c.wind;
            for (let a = 0; a < 3; a++) v[a] += ((o[a] + want[a] - p[a]) * pull + W[a] * gust - (a === 1 ? c.gravity : 0)) * h;
            if (settle && c._along) { const m = c._along(p); for (let a = 0; a < 3; a++) v[a] += (m[a] - v[a]) * settle; }
            const to = this._clear(c, [p[0] + v[0] * h, p[1] + v[1] * h, p[2] + v[2] * h]);
            const d = A._unit([to[0] - o[0], to[1] - o[1], to[2] - o[2]]), l = c._long[i];
            P[i + 1] = c.end || c.grip ? this._along(o, d, l) : [o[0] + d[0] * l, o[1] + d[1] * l, o[2] + d[2] * l];
            q = A._times(A._arc(A._unit(want), A._unit([P[i + 1][0] - o[0], P[i + 1][1] - o[1], P[i + 1][2] - o[2]])), q);
        }
        if (c._end) this._reach(c);
    }

    // out of whatever it can't go through
    _clear(c, p) {
        for (const e of c._stop) {
            const u = [e.b[0] - e.a[0], e.b[1] - e.a[1], e.b[2] - e.a[2]], uu = u[0] * u[0] + u[1] * u[1] + u[2] * u[2];
            const t = uu ? Math.max(0, Math.min(1, ((p[0] - e.a[0]) * u[0] + (p[1] - e.a[1]) * u[1] + (p[2] - e.a[2]) * u[2]) / uu)) : 0;
            const m = [e.a[0] + u[0] * t, e.a[1] + u[1] * t, e.a[2] + u[2] * t], d = ActionChains._apart(p, m);
            if (d < e.r) { const o = ActionChains._unit([p[0] - m[0], p[1] - m[1], p[2] - m[2]]); p = [m[0] + o[0] * e.r, m[1] + o[1] * e.r, m[2] + o[2] * e.r]; }
        }
        if (this.floor !== null && p[1] < this.floor) p[1] = this.floor;
        return p;
    }

    // each joint back to its bone's length, from the fixed end on
    _lengths(c) {
        const P = c.points;
        for (let i = 0; i < c.bones.length; i++) {
            const o = P[i], d = ActionChains._unit([P[i + 1][0] - o[0], P[i + 1][1] - o[1], P[i + 1][2] - o[2]]), l = c._long[i];
            P[i + 1] = this._along(o, d, l);
        }
    }

    // l metres from o that way; or, if that is under the floor, along the floor
    _along(o, d, l) {
        const p = [o[0] + d[0] * l, o[1] + d[1] * l, o[2] + d[2] * l], F = this.floor;
        if (F === null || p[1] >= F || o[1] - F > l) return p;
        const flat = Math.hypot(d[0], d[2]), far = Math.sqrt(Math.max(0, l * l - (F - o[1]) * (F - o[1])));
        return flat < 1e-6 ? [o[0] + far, F, o[2]] : [o[0] + d[0] / flat * far, F, o[2] + d[2] / flat * far];
    }

    // both ends held: pulled through from the one and from the other, by turns
    _reach(c) {
        const P = c.points, n = c.bones.length, E = c._end;
        for (let k = 0; k < 8; k++) {
            P[n] = E.slice();
            for (let i = n - 1; i > 0; i--) {
                const o = P[i + 1], d = ActionChains._unit([P[i][0] - o[0], P[i][1] - o[1], P[i][2] - o[2]]), l = c._long[i];
                P[i] = this._along(o, d, l);
            }
            this._lengths(c);
            if (ActionChains._apart(P[n], E) < 1e-4) break;
        }
        c.missed = ActionChains._apart(P[n], E);
    }

    // cloth: neighbours neither too far apart nor too close
    _hold(s) {
        for (let k = 0; k < 2; k++) {
            for (const { a, b, apart } of s._pairs) for (let i = 1; i < a.points.length; i++) {
                const p = a.points[i], q = b.points[i], scale = this._scaleOf(a), d = ActionChains._apart(p, q), most = apart[i] * scale * s.stretch, least = apart[i] * scale * s.squeeze;
                const want = d > most ? most : d < least ? least : 0;
                if (!want || d < 1e-9) continue;
                const f = (d - want) / d / 2;
                for (let j = 0; j < 3; j++) { const m = (q[j] - p[j]) * f; p[j] += m; q[j] -= m; }
            }
            for (const c of s.columns) { for (let i = 1; i < c.points.length; i++) c.points[i] = this._clear(c, c.points[i]); this._lengths(c); }
        }
    }
    _scaleOf(c) { const p = this.pose.skeleton.bones[c.bones[0]].parent; return p >= 0 ? this.pose.worldScaleX[p] : this.pose.placed ? this.pose.placed.scale : 1; }

    // how fast each has come to move: what the next step starts with
    _speeds(c, h) {
        const slow = Math.exp(-(c.drag * 40 + this.calm * 5.5) * h), P = c.points, stuck = c.grip && this.floor !== null ? Math.exp(-c.grip * 60 * h) : 1;
        for (let i = 1; i < P.length; i++) {
            const v = c._v[i], lies = stuck < 1 && P[i][1] < this.floor + 0.004;
            for (let a = 0; a < 3; a++) v[a] = Math.max(-14, Math.min(14, (P[i][a] - c._old[i][a]) / h)) * slow * (lies ? stuck : 1);
        }
    }

    // the bones turned so that they lie along it
    _turns(c) {
        const A = ActionChains;
        let above = c._q;
        c.turns = c.bones.map((b, i) => {
            const q0 = A._times(above, c._turn[i]), o = c.points[i], to = c.points[i + 1], d = A._unit([to[0] - o[0], to[1] - o[1], to[2] - o[2]]);
            return (above = A._times(A._arc(A._unit(A._rot(q0, c._rest[i])), d), q0));
        });
    }

    _write(c) {
        const pose = this.pose;
        c.bones.forEach((b, i) => {
            pose._setLocal(b, pose._asLocal(b, c.turns[i], i ? c.turns[i - 1] : c._q));
            c._wrote[i] = [pose.localQX[b], pose.localQY[b], pose.localQZ[b], pose.localQW[b]];
        });
    }
}
