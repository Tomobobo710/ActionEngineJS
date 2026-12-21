// actionengine/character/platformer/core/carrying.js — PlatformerCarrying: picking things up, carrying them, throwing and putting them down.
//
// Anything is carryable with a tag on its body:
//   tags.carryable = true                     a light thing (held in front with both hands)
//   tags.carryable = { heavy: true, ... }     a heavy thing (held overhead: slow, no jumping, dropped if you fall)
// Options on the tag (all optional): heavy, mass (when it's thrown: default its own mass, or 3 / 20 if it had none),
// throwSpeed, throwUp (m/s: forward / up when thrown), hold { y, z } (where its middle is held, in the character's frame:
// +z forward, metres above the feet), onPickUp(object, controller), onThrow(object, controller), onDrop(object, controller).
//
// Controls: the attack button next to a carryable thing in front of you picks it up instead of punching. Carrying,
// attack throws it (in the air too, for a light thing), crouch standing still puts it down, crouch while moving
// drops it. A light thing lets you walk (cfg.carry.lightSpeed), jump and fall; a heavy one only walks, slowly.
// One rule drops it: entering any action without `canCarry: true` (or, for a heavy thing, `canCarryHeavy: true`).
//
// While held the body is static and collides with nothing (the character's own sweeps and rays ignore it); it's moved to
// the hold point every tick. Thrown, it's a normal physics body again with a push; while it flies, anything tagged
// hittable that it touches gets onHit(object, { type: "thrown", dir, strength, by, thrown }) once.
// Events: pickUp, throw, putDown, drop ({ name } each), and hit (as for punches) when something thrown hits.
// State: c.holding = { object, heavy, half { x, y, z }, t } or null; c.thrown = things in flight.

class PlatformerCarrying {
    static init(c) { c.holding = null; c.thrown = []; c._carryCache = { count: -1, list: [] }; c._throwId = 0; }

    static carryables(world, cache) {
        if (cache.count === world.objects.size) return cache.list;
        const list = [];
        for (const o of world.objects) if (o.body && o.body.tags && o.body.tags.carryable) list.push(o);
        cache.count = world.objects.size; cache.list = list;
        return list;
    }
    static tag(o) { const t = o.body.tags.carryable; return t === true ? {} : t; }
    static aabb(o) { const b = o.body.backendBody; return b.getAABB ? b.getAABB() : b.aabb; }

    // the nearest carryable thing in reach, in front of us (within cfg.carry.angleDeg of our facing), or null
    static find(c) {
        const k = c.cfg.carry, list = PlatformerCarrying.carryables(c.world, c._carryCache);
        let best = null, bestD = Infinity;
        const fx = Math.sin(c.yaw), fz = Math.cos(c.yaw), cosMax = Math.cos(k.angleDeg * Math.PI / 180);
        for (const o of list) {
            if (c.holding && c.holding.object === o) continue;
            const bb = PlatformerCarrying.aabb(o); if (!bb) continue;
            if (bb.min.y > c.pos.y + k.maxHeight || bb.max.y < c.pos.y - 0.2) continue;
            // the nearest point of its bounds across the ground, and the direction to its middle
            const qx = Math.max(bb.min.x, Math.min(c.pos.x, bb.max.x)), qz = Math.max(bb.min.z, Math.min(c.pos.z, bb.max.z));
            const d = Math.hypot(qx - c.pos.x, qz - c.pos.z);
            if (d > k.reach) continue;
            const mx = (bb.min.x + bb.max.x) / 2 - c.pos.x, mz = (bb.min.z + bb.max.z) / 2 - c.pos.z, ml = Math.hypot(mx, mz);
            if (ml > 1e-4 && (mx * fx + mz * fz) / ml < cosMax) continue;
            if (d < bestD) { bestD = d; best = o; }
        }
        return best;
    }

    // take hold of it: it stops being a physics object until it's let go
    static grab(c, o) {
        const body = o.body, bb = PlatformerCarrying.aabb(o), t = PlatformerCarrying.tag(o);
        if (c.ranged && (c.ranged.out || c.ranged.t > 0)) { c.ranged.out = false; c.ranged.t = 0; c.aiming = false; c.emit("holster", { instant: true }); }
        const was = { mass: body.mass, groups: body.collisionGroups, mask: body.collisionMask };
        body.collisionGroups = 0; body.collisionMask = 0; body.mass = Infinity;
        body.linearVelocity = { x: 0, y: 0, z: 0 }; body.angularVelocity = { x: 0, y: 0, z: 0 };
        // its own size, whichever way it's turned: a box shape's half sizes, else its bounds (which grow when it's turned)
        const sh = body.backendBody && body.backendBody.shape;
        const half = sh && sh.halfWidth !== undefined ? { x: sh.halfWidth, y: sh.halfHeight, z: sh.halfDepth }
            : bb ? { x: (bb.max.x - bb.min.x) / 2, y: (bb.max.y - bb.min.y) / 2, z: (bb.max.z - bb.min.z) / 2 } : { x: 0.3, y: 0.3, z: 0.3 };
        const p = body.position;
        c.holding = { object: o, tag: t, heavy: !!t.heavy, half, was, t: 0, from: { x: p.x, y: p.y, z: p.z } };
        if (t.onPickUp) t.onPickUp(o, c);
        c.emit("pickUp", { name: o.name || "", heavy: !!t.heavy });
    }

    // where its middle is held, in the world (the lift from the ground eases into this)
    static holdPoint(c, h) {
        const k = c.cfg.carry, t = h.tag, hold = t.hold || (h.heavy ? { y: k.heavyHoldHeight + h.half.y, z: k.heavyHoldDist } : { y: k.holdHeight, z: k.holdDist + h.half.z });
        const sy = Math.sin(c.yaw), cy = Math.cos(c.yaw), sw = PlatformerCarrying.swing(c, h);
        const hz = hold.z + sw.z, hy = hold.y + sw.y;
        return { x: c.pos.x + sy * hz, y: c.pos.y + hy, z: c.pos.z + cy * hz };
    }

    // the throw's swing, as an offset from the hold point (forward z, up y) and a body lean: drawn back and up for the
    // first part of the windup, then pushed forward and out until it leaves the hands
    static swing(c, h) {
        if (c.actionName !== "throw") return { z: 0, y: 0, lean: 0 };
        const k = c.cfg.carry, at = h.heavy ? k.heavyThrowAt : k.throwAt, u = Math.min(1, c.actionTime / Math.max(0.01, at));
        const back = h.heavy ? { z: -0.3, y: 0.15, lean: -0.3 } : { z: -0.2, y: 0.2, lean: -0.25 };
        const out = h.heavy ? { z: 0.45, y: 0.1, lean: 0.35 } : { z: 0.4, y: 0.15, lean: 0.35 };
        const e = (a) => a * a * (3 - 2 * a);
        if (u < 0.6) { const w = e(u / 0.6); return { z: back.z * w, y: back.y * w, lean: back.lean * w }; }
        const w = e((u - 0.6) / 0.4);
        return { z: back.z + (out.z - back.z) * w, y: back.y + (out.y - back.y) * w, lean: back.lean + (out.lean - back.lean) * w };
    }

    // where a put-down thing ends up: in front of us, resting on whatever is under that spot (found while it's still held,
    // so the ray skips it)
    static placeSpot(c, h) {
        // far enough out to clear our own body (an unturned box: it reaches further out on a diagonal), plus a small gap,
        // or once it's solid again it shoves us back
        const B = c.cfg.body, sx = Math.abs(Math.sin(c.yaw)), sz = Math.abs(Math.cos(c.yaw));
        const d = (B.width / 2) * sx + (B.depth / 2) * sz + h.half.z + 0.05, x = c.pos.x + Math.sin(c.yaw) * d, z = c.pos.z + Math.cos(c.yaw) * d;
        // the highest thing under any part of it (its middle and its corners), so it rests on top of whatever is there
        const fx = Math.sin(c.yaw), fz = Math.cos(c.yaw), top = c.pos.y + h.half.y * 2 + 0.5;
        let gy = -Infinity;
        for (const [u, v] of [[0, 0], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
            const ox = u * h.half.x * 0.95, oz = v * h.half.z * 0.95;              // across (right) and along (forward) our facing
            const px = x + fz * ox + fx * oz, pz = z - fx * ox + fz * oz;
            const hit = c.ray(px, top, pz, px, c.pos.y - 1.0, pz);
            if (hit && hit.point.y > gy) gy = hit.point.y;
        }
        return { x, y: (isFinite(gy) ? gy : c.pos.y) + h.half.y + 0.005, z };
    }

    // every tick (after the action's update and the move): the held thing follows; things in flight can hit
    static step(c, dt) {
        const h = c.holding;
        if (h) {
            h.t += dt;
            const goal = PlatformerCarrying.holdPoint(c, h), lift = h.heavy ? c.cfg.carry.heavyLiftTime : c.cfg.carry.liftTime;
            let u = Math.min(1, h.t / Math.max(0.01, lift)); u = u * u * (3 - 2 * u);
            let p = { x: h.from.x + (goal.x - h.from.x) * u, y: h.from.y + (goal.y - h.from.y) * u, z: h.from.z + (goal.z - h.from.z) * u };
            if (h.place) {                                              // putting it down: lowered all the way to where it rests
                let w = Math.min(1, c.actionTime / Math.max(0.01, c.cfg.carry.placeAt)); w = w * w * (3 - 2 * w);
                p = { x: p.x + (h.place.x - p.x) * w, y: p.y + (h.place.y - p.y) * w, z: p.z + (h.place.z - p.z) * w };
            }
            const b = h.object.body;
            b.position = p;
            b.rotation = { x: 0, y: Math.sin(c.yaw / 2), z: 0, w: Math.cos(c.yaw / 2) };
            b.linearVelocity = { x: 0, y: 0, z: 0 }; b.angularVelocity = { x: 0, y: 0, z: 0 };
        }
        PlatformerCarrying.fly(c, dt);
    }

    // let go: "throw" (forward and up), "place" (set down in front, on the ground) or "drop" (falls with our speed)
    static release(c, how) {
        const h = c.holding; if (!h) return;
        const o = h.object, b = o.body, t = h.tag, k = c.cfg.carry;
        c.holding = null;
        const mass = t.mass || (isFinite(h.was.mass) && h.was.mass > 0 ? h.was.mass : (h.heavy ? 20 : 3));
        b.mass = mass; b.collisionGroups = h.was.groups; b.collisionMask = h.was.mask;
        const fx = Math.sin(c.yaw), fz = Math.cos(c.yaw);
        if (how === "place") {
            b.position = h.place || PlatformerCarrying.placeSpot(c, h);   // already lowered there: it just stays
            b.linearVelocity = { x: 0, y: 0, z: 0 }; b.angularVelocity = { x: 0, y: 0, z: 0 };
        } else if (how === "throw") {
            const sp = t.throwSpeed !== undefined ? t.throwSpeed : (h.heavy ? k.heavyThrowSpeed : k.throwSpeed);
            const up = t.throwUp !== undefined ? t.throwUp : (h.heavy ? k.heavyThrowUp : k.throwUp);
            // start it clear of us, a little further forward
            const p = b.position, push = 0.15;
            b.position = { x: p.x + fx * push, y: p.y, z: p.z + fz * push };
            b.linearVelocity = { x: fx * sp + c.vel.x * 0.5, y: up + Math.max(0, c.vel.y) * 0.5, z: fz * sp + c.vel.z * 0.5 };
        } else {
            b.linearVelocity = { x: c.vel.x, y: Math.min(0, c.vel.y), z: c.vel.z };
        }
        c.thrown.push({ object: o, t: 0, id: --c._throwId, hits: how === "throw", strength: h.heavy ? k.heavyThrowStrength : k.throwStrength });
        const hook = how === "throw" ? t.onThrow : t.onDrop;
        if (hook) hook(o, c);
        c.emit(how === "throw" ? "throw" : how === "place" ? "putDown" : "drop", { name: o.name || "", heavy: h.heavy });
    }

    // things we let go of: ignored by our sweeps for a moment (so they don't knock us), and thrown ones hit hittables
    static fly(c, dt) {
        const list = c.thrown;
        if (!list.length) return;
        const hitList = PlatformerAttackActions.hittables(c.world, c._hitCache);
        for (let i = list.length - 1; i >= 0; i--) {
            const f = list[i];
            f.t += dt;
            if (f.hits && f.t < c.cfg.carry.hitTime) {
                const a = PlatformerCarrying.aabb(f.object);
                const v = f.object.body.linearVelocity, sp = Math.hypot(v.x, v.z);
                if (a && sp > 1) for (const o of hitList) {
                    if (o === f.object) continue;
                    const bb = PlatformerAttackActions.aabbOf(o); if (!bb) continue;
                    const m = 0.05;
                    if (a.max.x + m < bb.min.x || a.min.x - m > bb.max.x || a.max.y + m < bb.min.y || a.min.y - m > bb.max.y || a.max.z + m < bb.min.z || a.min.z - m > bb.max.z) continue;
                    if (o._hitBy === f.id) continue;
                    o._hitBy = f.id;
                    const info = { type: "thrown", dir: { x: v.x / sp, z: v.z / sp }, strength: f.strength, by: c, thrown: f.object };
                    if (o.body.tags.onHit) o.body.tags.onHit(o, info);
                    c.emit("hit", { kind: "thrown", name: o.name || "" });
                }
            }
            if (f.t > Math.max(c.cfg.carry.hitTime, c.cfg.carry.ignoreTime)) list.splice(i, 1);
        }
    }

    // bodies our own sweeps and rays skip: what we hold, and what we just let go of
    static ignored(c) {
        const out = [];
        if (c.holding) out.push(c.holding.object.body.backendBody);
        for (const f of c.thrown || []) if (f.t < c.cfg.carry.ignoreTime) out.push(f.object.body.backendBody);
        return out;
    }

    // on every action change: a move that can't carry it drops it
    static onAction(c) {
        const h = c.holding; if (!h || !c.action) return;
        if (h.heavy ? c.action.canCarryHeavy : c.action.canCarry) return;
        PlatformerCarrying.release(c, "drop");
    }

    // ---------------------------------------------------------------- the actions
    static register(reg) {
        const brake = (c, dt) => { if (c.grounded) PlatformerAttackActions.brake(c, dt, c.cfg.carry.brake); else c.applyGravity(dt); };
        const back = (c) => (c.grounded ? "ground" : "fall");
        // picking up: stop, bend, lift it into the hold
        reg.register("pickUp", {
            canCarry: true, canCarryHeavy: true,
            enter(c) { const o = c._pickTarget; c._pickTarget = null; if (o) PlatformerCarrying.grab(c, o); },
            update(c, cmd, dt) { brake(c, dt); },
            next(c) {
                if (!c.holding) return back(c);
                if (!c.grounded) return "fall";
                return c.actionTime >= (c.holding.heavy ? c.cfg.carry.heavyLiftTime : c.cfg.carry.liftTime) ? "ground" : null;
            }
        });
        // throwing: a windup, then it leaves the hands
        reg.register("throw", {
            canCarry: true, canCarryHeavy: true,
            enter(c) { c._throwHeavy = !!(c.holding && c.holding.heavy); },
            update(c, cmd, dt) {
                brake(c, dt);
                const k = c.cfg.carry;
                if (c.holding && c.actionTime >= (c._throwHeavy ? k.heavyThrowAt : k.throwAt)) PlatformerCarrying.release(c, "throw");
            },
            next(c) {
                if (!c.grounded) return "fall";
                return c.actionTime >= (c._throwHeavy ? c.cfg.carry.heavyThrowTime : c.cfg.carry.throwTime) ? "ground" : null;
            }
        });
        // putting it down gently in front
        reg.register("putDown", {
            canCarry: true, canCarryHeavy: true,
            enter(c) { if (c.holding) c.holding.place = PlatformerCarrying.placeSpot(c, c.holding); },
            update(c, cmd, dt) { brake(c, dt); if (c.holding && c.actionTime >= c.cfg.carry.placeAt) PlatformerCarrying.release(c, "place"); },
            next(c) {
                if (!c.grounded) return "fall";
                return c.actionTime >= c.cfg.carry.placeTime ? "ground" : null;
            }
        });
    }

    // the ground action's attack: throw what we hold, or pick up what's in front (null: neither, attack as usual)
    static groundAttack(c) {
        if (c.holding) return "throw";
        if (!c.can("carry")) return null;
        const o = PlatformerCarrying.find(c);
        if (!o) return null;
        c._pickTarget = o;
        return "pickUp";
    }

    // ---------------------------------------------------------------- the pose (an animator layer)
    // Both hands on the held thing's sides in front, or up under a heavy one's bottom edges overhead. While lifting, the
    // body bends down to it first.
    static layer(rig) {
        return (pose, ctx) => {
            const c = ctx.controller, bi = rig.bi;
            if (!c) return;
            const h = c.holding;
            const rot = (name, a) => { const i = bi[name], s = Math.sin(a / 2), q = PlatformerRig.qmul({ x: s, y: 0, z: 0, w: Math.cos(a / 2) },
                { x: pose.localQX[i], y: pose.localQY[i], z: pose.localQZ[i], w: pose.localQW[i] }); pose.setQuat(i, q.x, q.y, q.z, q.w); };
            if (!h) {
                // just thrown: the arms follow through, reaching out where it left, and settle back over the rest of the move
                const f = c._throwPose;
                if (c.actionName !== "throw" || !f) { c._throwPose = null; return; }
                const k = c.cfg.carry, at = f.heavy ? k.heavyThrowAt : k.throwAt, end = f.heavy ? k.heavyThrowTime : k.throwTime;
                const w = 1 - Math.min(1, (c.actionTime - at) / Math.max(0.01, end - at)), e = w * w * (3 - 2 * w);
                if (e <= 0) return;
                rot("spine", f.lean * e); pose.update();
                for (const [side, sx, pole] of [["L", 1, { x: 0.8, y: -0.6, z: -0.3 }], ["R", -1, { x: -0.8, y: -0.6, z: -0.3 }]]) {
                    const rest = { x: sx * 0.22, y: 0.75, z: 0.08 }, out = { x: f.m.x + sx * f.hx, y: f.yT, z: f.m.z + 0.1 };   // by the hips / where it left
                    const t = { x: rest.x + (out.x - rest.x) * e, y: rest.y + (out.y - rest.y) * e, z: rest.z + (out.z - rest.z) * e };
                    if (e < 0.15) break;                                      // nearly settled: let the normal pose take over
                    rig.animator._solveIK({ upper: "arm" + side, lower: "fore" + side, end: "hand" + side, pole, target: t });
                    pose.update();
                }
                return;
            }
            const o = h.object, p = o.transform ? o.transform.position : o.body.position;
            const m = ctx.toModel({ x: p.x, y: p.y, z: p.z }), hx = h.half.x, hy = h.half.y;
            const k = c.cfg.carry, lift = h.heavy ? k.heavyLiftTime : k.liftTime;
            const bend = c.actionName === "pickUp" ? Math.max(0, 1 - h.t / lift) : 0;
            const lean = PlatformerCarrying.swing(c, h).lean;
            if (lean) { rot("spine", lean); pose.update(); }            // throwing: lean back into the windup, then forward
            if (bend > 0) {                                             // stoop toward it while lifting
                rot("spine", 0.6 * bend); rot("chest", 0.3 * bend);
                pose.update();
            }
            // hands: the middle of each side, or under it overhead
            const yT = h.heavy ? m.y - hy * 0.9 : m.y, inset = h.heavy ? 0.8 : 1.0;   // heavy: up under its bottom edges
            c._throwPose = { m, hx: hx * inset, yT, heavy: h.heavy, lean };             // where the hands were, for the follow-through
            const sides = [["L", m.x + hx * inset, { x: 0.8, y: -0.6, z: -0.3 }], ["R", m.x - hx * inset, { x: -0.8, y: -0.6, z: -0.3 }]];
            for (const [side, x, pole] of sides) {
                rig.animator._solveIK({ upper: "arm" + side, lower: "fore" + side, end: "hand" + side, pole, target: { x, y: yT, z: m.z } });
                pose.update();
            }
        };
    }
}
