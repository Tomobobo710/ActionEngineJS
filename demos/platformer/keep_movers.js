// demos/platformer/keep_movers.js — animate kinematic physics bodies along a closed-form motion.
//
// This is a convenience for building carousels, spinners, ferris wheels, lifts and sliders. The character
// does not depend on it: it only reads the pose of whatever body it stands on, so any kinematic (or
// dynamic) body works however you move it.
//
// motion(t) -> { x, y, z, qx, qy, qz, qw }   (pose at time t, seconds)
// Each tick, BEFORE world.fixed_update, update(dt) stamps the pose for time t and sets the velocities
// to the finite difference to t+dt, so the solver's own integration lands exactly on pose(t+dt) and
// nothing drifts (no accumulated error on circular motion).

class KeepMover {
    constructor(object, motion) {
        this.object = object;
        this.body = object.body;        // the engine body: moved through its position / rotation / velocity setters
        this.motion = motion;
        this.t = 0;
        object.isStatic = false;
    }

    update(world, dt) {
        const a = this.motion(this.t), b = this.motion(this.t + dt), body = this.body;
        const qa = { x: a.qx || 0, y: a.qy || 0, z: a.qz || 0, w: a.qw === undefined ? 1 : a.qw };
        const qb = { x: b.qx || 0, y: b.qy || 0, z: b.qz || 0, w: b.qw === undefined ? 1 : b.qw };
        body.position = { x: a.x, y: a.y, z: a.z };
        body.rotation = qa;

        body.linearVelocity = { x: (b.x - a.x) / dt, y: (b.y - a.y) / dt, z: (b.z - a.z) / dt };

        // world-space angular velocity from dq = qb * conj(qa)
        const cx = -qa.x, cy = -qa.y, cz = -qa.z, cw = qa.w;
        let dx = qb.w * cx + qb.x * cw + qb.y * cz - qb.z * cy;
        let dy = qb.w * cy - qb.x * cz + qb.y * cw + qb.z * cx;
        let dz = qb.w * cz + qb.x * cy - qb.y * cx + qb.z * cw;
        let dw = qb.w * cw - qb.x * cx - qb.y * cy - qb.z * cz;
        if (dw < 0) { dx = -dx; dy = -dy; dz = -dz; dw = -dw; }
        const s = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (s < 1e-9) body.angularVelocity = { x: 0, y: 0, z: 0 };
        else {
            const angle = 2 * Math.atan2(s, dw);
            body.angularVelocity = { x: dx / s * angle / dt, y: dy / s * angle / dt, z: dz / s * angle / dt };
        }
        this.t += dt;
    }

    // ---- motion helpers ----
    static quatAxis(ax, ay, az, angle) {
        const s = Math.sin(angle / 2);
        return { qx: ax * s, qy: ay * s, qz: az * s, qw: Math.cos(angle / 2) };
    }
    static spin(x, y, z, rate, ax = 0, ay = 1, az = 0, phase = 0) {          // fixed position, rotating
        return (t) => ({ x, y, z, ...KeepMover.quatAxis(ax, ay, az, phase + rate * t) });
    }
    static orbitXY(cx, cy, cz, radius, rate, phase) {                         // circles in the XY plane, stays upright
        return (t) => ({ x: cx + Math.cos(phase + rate * t) * radius, y: cy + Math.sin(phase + rate * t) * radius, z: cz });
    }
    // Follows a closed loop through `points` [[x, y, z], ...] at constant `speed` (m/s): a smooth Catmull-Rom curve through
    // every point, re-sampled by arc length so the speed is even. With o.face (default) it turns about +Y to face its
    // direction of travel (local +z forward), banking never; o.phase is a fraction 0..1 of the loop to start at.
    static path(points, speed, o = {}) {
        const P = points.map((p) => ({ x: p[0], y: p[1], z: p[2] })), n = P.length, at = (i) => P[((i % n) + n) % n];
        const cr = (a, b, c, d, t) => { const t2 = t * t, t3 = t2 * t; return 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3); };
        const curve = (u) => {                                    // u in [0, n)
            const i = Math.floor(u), t = u - i, a = at(i - 1), b = at(i), c = at(i + 1), d = at(i + 2);
            return { x: cr(a.x, b.x, c.x, d.x, t), y: cr(a.y, b.y, c.y, d.y, t), z: cr(a.z, b.z, c.z, d.z, t) };
        };
        const N = n * 200, us = [0], lens = [0];
        let prev = curve(0), total = 0;
        for (let k = 1; k <= N; k++) { const u = k / N * n, p = curve(u); total += Math.hypot(p.x - prev.x, p.y - prev.y, p.z - prev.z); us.push(u); lens.push(total); prev = p; }
        const uAt = (s) => {                                       // arc length -> curve parameter (binary search)
            s = ((s % total) + total) % total;
            let lo = 0, hi = N;
            while (hi - lo > 1) { const m = (lo + hi) >> 1; if (lens[m] <= s) lo = m; else hi = m; }
            const f = (s - lens[lo]) / ((lens[hi] - lens[lo]) || 1);
            return us[lo] + (us[hi] - us[lo]) * f;
        };
        const face = o.face !== false, phase = (o.phase || 0) * total;
        const fn = (t) => {
            const s = phase + speed * t, p = curve(uAt(s));
            if (!face) return p;
            const q = curve(uAt(s + 0.05)), yaw = Math.atan2(q.x - p.x, q.z - p.z);
            return { ...p, ...KeepMover.quatAxis(0, 1, 0, yaw) };
        };
        fn.length_m = total;
        return fn;
    }
    static oscillate(x, y, z, dx, dy, dz, period, phase = 0) {                // smooth back and forth
        return (t) => {
            const k = Math.sin((t / period + phase) * Math.PI * 2);
            return { x: x + dx * k, y: y + dy * k, z: z + dz * k };
        };
    }
}

class KeepMovers {
    constructor(world) { this.world = world; this.list = []; }
    add(object, motion) { const m = new KeepMover(object, motion); this.list.push(m); return m; }
    update(dt) { for (const m of this.list) m.update(this.world, dt); }
}
