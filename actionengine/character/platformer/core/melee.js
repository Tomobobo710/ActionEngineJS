// actionengine/character/platformer/core/melee.js — PlatformerMelee: swinging a melee weapon (a weapon definition with kind: "melee").
//
// A melee weapon is drawn, put away, switched and worn like any weapon (ranged.js / weapon.js). While it's out the attack
// button swings it instead of punching: a combo through the weapon's `swings`, on the ground or in the air. It never aims
// or fires.
//
// Each swing (weapon.swings[i]) is:
//   time                  how long the swing lasts (s)
//   hitStart, hitEnd      when it can hit (s into the swing)
//   path [p, p, ...]      the hit sphere's centre sweeps along these points (character frame: +x left, +y up from the
//                         feet, +z forward) between hitStart and hitEnd
//   radius                the hit sphere's radius
//   strength              onHit's info.strength
//   lunge                 a step forward as it starts (m/s, on the ground)
//   offKeys [{ t, pos, fwd, up }]  optional: the off-hand piece's pose through the swing (else offHand.swing)
//   keys [{ t, pos, fwd, up, twist }]   the pose: where the weapon is held through the swing, as in `ready` (the chest's
//                         frame), at t = 0..1 of the swing; twist turns the upper body (rad, + = right shoulder forward)
// Press attack again after cfg.attack.comboQueueAfter into a swing to go on to the next one once it has hit.
// Hits: onHit(object, { type: "swing", weapon, swing (index), dir, strength, by }). Events: attack { kind: "swing",
// weapon, swing }, hit as for punches. Sounds: weapon.fx { swingSound, hitSound, blockSound } (a name, [name, volume],
// or null for silence), and a swing's own swingSound.
//
// BLOCKING. A weapon with an off-hand piece that has a `block` pose (a shield) blocks while the aim button is held with it
// out (not mid-swing). Anything that hurts you from within offHand.blockAngleDeg (default 70) of your facing does no damage
// and no knockback: you're pushed back a little (offHand.blockPush m/s, default 3) instead. Hurts from behind, and ones
// with no source (lava, falls), still land. You walk at offHand.blockSpeed (default 0.5) of top speed.
// State: c.blocking, c.blockW (0..1, the shield coming up). Events: blockStart, blockEnd, block { amount }.

class PlatformerMelee {
    static is(w) { return !!(w && w.kind === "melee"); }
    // the weapon's sound picks for a swing (a swing's own swingSound wins)
    static fx(w, s) { const fx = { ...(w.fx || {}) }; if (s && s.swingSound !== undefined) fx.swingSound = s.swingSound; return fx; }

    // every tick (from PlatformerRanged.step): blocking with a shield
    static step(c, cmd, dt) {
        const OH = c.weapon && c.weapon.offHand;
        const can = PlatformerMelee.is(c.weapon) && !!(OH && OH.block) && PlatformerRanged.ready(c) && c.actionName !== "swing";
        const was = !!c.blocking;
        c.blocking = can && !!cmd.aim;
        if (c.blocking !== was) c.emit(c.blocking ? "blockStart" : "blockEnd", {});
        c.blockW = Math.max(0, Math.min(1, (c.blockW || 0) + (c.blocking ? 1 : -1) * dt / 0.1));
    }
    // a hurt coming from `from` (its direction away from it: dx, dz): blocked? Pushes us back and says so.
    static blocks(c, dx, dz, amount) {
        if (!c.blocking) return false;
        const OH = c.weapon.offHand, deg = OH.blockAngleDeg !== undefined ? OH.blockAngleDeg : 70;
        if (-(dx * Math.sin(c.yaw) + dz * Math.cos(c.yaw)) < Math.cos(deg * Math.PI / 180)) return false;   // not from in front
        const push = OH.blockPush !== undefined ? OH.blockPush : 3;
        c.vel.x += dx * push; c.vel.z += dz * push;
        c.emit("block", { amount, fx: c.weapon.fx });
        return true;
    }
    // a melee weapon fully out, in a move that allows it
    static ready(c) { return PlatformerMelee.is(c.weapon) && c.ranged && PlatformerRanged.ready(c); }

    // the attack button with a melee weapon out: the first swing (null: not ready)
    static attack(c) {
        if (!PlatformerMelee.ready(c) || !(c.weapon.swings && c.weapon.swings.length)) return null;
        c._swingIndex = 0;
        return "swing";
    }

    static register(reg) {
        const P = PlatformerAttackActions;
        const swingOf = (c) => c.weapon && c.weapon.swings ? c.weapon.swings[c._swingIndex || 0] : null;
        reg.register("swing", {
            canAim: true,                                            // keeps the weapon out
            enter(c) {
                const s = swingOf(c); if (!s) return;
                const want = PlatformerController.desiredDirection(c.command || PlatformerInput.neutral());
                if (want.mag > 0.3) c.yaw = want.yaw;                    // aim the swing with the stick
                if (c.grounded) c.fwdSpeed = Math.min(Math.max(c.fwdSpeed, s.lunge || 0), c.cfg.attack.comboMaxSpeed);
                c.attackId++; c._queued = false; c._swingT = 0;
                c.emit("attack", { kind: "swing", weapon: c.weapon.name || "", swing: c._swingIndex || 0, fx: PlatformerMelee.fx(c.weapon, s) });
            },
            update(c, cmd, dt) {
                const s = swingOf(c); if (!s) return;
                if (c.grounded) P.brake(c, dt, c.cfg.attack.comboDecel);
                else { PlatformerBasicActions.airSteer(c, cmd, dt); c.applyGravity(dt); }
                if (c.actionTime > c.cfg.attack.comboQueueAfter && c.attackBuffer > 0) { c._queued = true; c.attackBuffer = 0; }
                if (c.actionTime >= s.hitStart && c.actionTime <= s.hitEnd) {
                    const u = (c.actionTime - s.hitStart) / Math.max(0.001, s.hitEnd - s.hitStart), p = PlatformerMelee.along(s.path, u);
                    c.attack = { type: "swing", x: p.x, y: p.y, z: p.z, r: s.radius, strength: s.strength, weapon: c.weapon.name || "", swing: c._swingIndex || 0, fx: c.weapon.fx };
                }
            },
            next(c, cmd) {
                const s = swingOf(c);
                if (!s || !PlatformerMelee.is(c.weapon)) return c.grounded ? "ground" : "fall";
                const list = c.weapon.swings, i = c._swingIndex || 0;
                if (c._queued && c.actionTime >= s.hitEnd && i + 1 < list.length) {
                    c._swingIndex = i + 1;
                    c.setAction("swing");                                // the same action again, from the start
                    return null;
                }
                if (c.grounded && c.actionTime >= s.hitEnd && c.jumpBuffer > 0) return PlatformerBasicActions.groundJumpAction(c, cmd, PlatformerController.desiredDirection(cmd));
                if (c.actionTime >= s.time) return c.grounded ? "ground" : "fall";
                return null;
            }
        });
    }

    // a point along a path of points, u = 0..1 (evenly by segment)
    static along(path, u) {
        if (!path || !path.length) return { x: 0, y: 1, z: 0.6 };
        if (path.length === 1) return path[0];
        const f = Math.max(0, Math.min(1, u)) * (path.length - 1), i = Math.min(path.length - 2, Math.floor(f)), k = f - i, a = path[i], b = path[i + 1];
        return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k };
    }

    // the swing's pose now: { pos, fwd, up, twist, w } (w: how much it takes over from the ready pose), or null
    static pose(c) {
        if (c.actionName !== "swing" || !PlatformerMelee.is(c.weapon)) return null;
        const s = c.weapon.swings && c.weapon.swings[c._swingIndex || 0];
        if (!s || !s.keys || !s.keys.length) return null;
        const t = Math.min(1, c.actionTime / s.time), K = s.keys;
        let a = K[0], b = K[K.length - 1], k = 0;
        if (t <= K[0].t) { a = b = K[0]; }
        else if (t >= b.t) { a = b; }
        else for (let i = 0; i < K.length - 1; i++) if (t <= K[i + 1].t) { a = K[i]; b = K[i + 1]; k = (t - a.t) / Math.max(1e-4, b.t - a.t); break; }
        k = k * k * (3 - 2 * k);
        const L = (p, q) => ({ x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k, z: p.z + (q.z - p.z) * k });
        const off = s.offKeys ? PlatformerMelee.keyAt(s.offKeys, t) : null;   // the off-hand piece's own pose through the swing
        const up = (key) => key.up || { x: 0, y: 1, z: 0 };
        // eased in from the ready pose at the start and back to it at the end
        const tin = 0.06, tout = 0.12, w = Math.min(1, c.actionTime / tin, Math.max(0, (s.time - c.actionTime) / tout));
        return { pos: L(a.pos, b.pos), fwd: L(a.fwd, b.fwd), up: L(up(a), up(b)), twist: (a.twist || 0) + ((b.twist || 0) - (a.twist || 0)) * k, w: w * w * (3 - 2 * w), off };
    }
    // a pose { pos, fwd, up } from keys [{ t, pos, fwd, up }] at t (0..1)
    static keyAt(K, t) {
        let a = K[0], b = K[K.length - 1], k = 0;
        if (t <= K[0].t) b = a; else if (t >= b.t) a = b;
        else for (let i = 0; i < K.length - 1; i++) if (t <= K[i + 1].t) { a = K[i]; b = K[i + 1]; k = (t - a.t) / Math.max(1e-4, b.t - a.t); break; }
        k = k * k * (3 - 2 * k);
        const L = (p, q) => ({ x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k, z: p.z + (q.z - p.z) * k }), U = { x: 0, y: 1, z: 0 };
        return { pos: L(a.pos, b.pos), fwd: L(a.fwd, b.fwd), up: L(a.up || U, b.up || U) };
    }
}
