// actionengine/character/platformer/core/actions_hurt.js — health, getting hurt, dying, and the surfaces that do things to you.
//
// HEALTH (cfg.health): player.health counts down from cfg.health.max. player.hurt(amount, from, opts) is the one way in —
// enemies, scripts and the surface tags below all use it. While cfg.health.invulnTime runs after a hit you can't be hurt
// again (the rig flashes). At 0 you die and, after cfg.health.respawnDelay, come back at player.respawnPoint with full health.
// Turn the whole thing off with cfg.health.enabled = false.
//
// TAGS (on an object's body: obj.body.tags = { ... }, like `water`):
//   damage: n            touching it hurts (n points) and knocks you away from it
//   lava: true           standing on it burns (cfg.health.lavaDamage) and launches you up out of it
//   slippery: 0..1       ice: you keep your momentum and steer slowly (1 = very slippery)
//   bounce: metres       landing on it throws you up this high
//   conveyor: {x, z}     standing on it carries you at this velocity (m/s)
//   damage / lava can also be objects: damage: { amount, knockSpeed, knockHeight }, lava: { damage, height } (the rest from cfg.health)
//   soft: true           landing on it never hurts (no fall damage), like water
//   speed: 0..1+         walk / run speed multiplier on it (mud, deep sand: below 1)
// Other tags (controller.js): maxSlopeDeg, wallKick / wallSlide / ledgeGrab: false, inheritVelocity,
// turnWithPlatform, pushable, pushSpeed.

class PlatformerHurtActions {
    static register(reg) {
        reg.register("hurt", {
            enter(c) {
                const h = c.cfg.health, k = c._knock || { x: 0, z: 0, up: h.knockHeight, speed: h.knockSpeed };
                c.vel.x = k.x * k.speed; c.vel.z = k.z * k.speed;
                c.vel.y = c.heightToSpeed(k.up);
                if (k.x || k.z) c.yaw = Math.atan2(-k.x, -k.z);              // face where it came from
                c.grounded = false; c.groundBody = null; c.coyote = 0; c.jumpBuffer = 0;
                c._leaveRide();
                c.setCrouch(false);
            },
            update(c, cmd, dt) { c.applyGravity(dt); },                     // no control while stunned
            next(c) {
                if (c.water && c.water.depth > c.cfg.swim.enterDepth) return PlatformerSwimActions.enterCheck(c);
                if (c.grounded && c.actionTime > c.cfg.health.hurtMinAir) return c.health <= 0 ? "dead" : (c.actionTime >= c.cfg.health.stunTime ? "ground" : "hurtLand");
                return null;
            }
        });
        reg.register("hurtLand", {
            update(c, cmd, dt) { PlatformerAttackActions.brake(c, dt, 16); },
            next(c) {
                if (!c.grounded) return "fall";
                return c.actionTime >= c.cfg.health.stunTime * 0.5 ? "ground" : null;
            }
        });
        // bonk: the big knockback (a dive / slide kick into a wall, or a very fast air hit) or a slide / skid into a wall:
        // knocked back and a moment on your backside
        reg.register("bonk", {
            enter(c) {
                const b = c.cfg.bonk, n = c._bonkNormal, sp = c._bonkGround ? Math.max(c._bonkInto || 0, b.groundMinSpeed) : b.bigBackSpeed;
                c.vel.x = n.x * sp; c.vel.z = n.z * sp;
                if (c.vel.y > 0) c.vel.y = 0;                                    // a bonk never lifts you
                c.yaw = Math.atan2(-n.x, -n.z);                                 // still facing the wall
                c.fwdSpeed = 0; c.groundBody = null; c.coyote = 0; c.jumpBuffer = 0;
                c._leaveRide(); c.setCrouch(false);
                if (!c._bonkSounded) c.emit("bonk", {});
                c._bonkSounded = false;
                if (b.damage > 0) c.hurt(b.damage, null, { knock: false, keepAction: true });
            },
            update(c, cmd, dt) { if (c.grounded) PlatformerAttackActions.brake(c, dt, 10); else c.applyGravity(dt); },
            next(c) {
                if (c.water && c.water.depth > c.cfg.swim.enterDepth) return PlatformerSwimActions.enterCheck(c);
                return c.grounded && c.actionTime >= c.cfg.bonk.stunTime ? "ground" : null;
            }
        });
        // flat against a wall you just hit in the air: jump now for a wall kick, else bonk off it
        reg.register("airHitWall", {
            enter(c) {
                const n = c._bonkNormal;
                c._hitWallSpeed = c._bonkInto || 0;
                c.vel.x = 0; c.vel.z = 0; if (c.vel.y > 0) c.vel.y = 0;
                c.yaw = Math.atan2(-n.x, -n.z);
                c.lastWall = { x: n.x, z: n.z, body: n.body }; c.sinceWall = 0;
                c.emit("bonk", {});
            },
            update(c, cmd, dt) { c.vel.x = 0; c.vel.z = 0; c.vel.y = Math.min(c.vel.y, 0); },   // held still against it
            next(c) {
                const b = c.cfg.bonk;
                if (c.jumpBuffer > 0 && c.canWallKick()) return "wallKick";
                if (c.grounded) return "ground";
                if (c.actionTime < b.hitWallTime) return null;
                if (c._hitWallSpeed >= b.bigSpeed) { c._bonkGround = false; c._bonkSounded = true; return "bonk"; }
                return "softBonk";
            }
        });
        // soft bonk: knocked back a little off the wall, fall, land normally. A late jump still kicks.
        reg.register("softBonk", {
            enter(c) {
                const b = c.cfg.bonk, n = c._bonkNormal;
                c.vel.x = n.x * b.softBackSpeed; c.vel.z = n.z * b.softBackSpeed;
                if (c.vel.y > 0) c.vel.y = 0;
                c.fwdSpeed = 0; c.jumpBuffer = 0;
            },
            update(c, cmd, dt) { c.applyGravity(dt); },                          // no steering: it's a knockback
            next(c) {
                if (c.water && c.water.depth > c.cfg.swim.enterDepth) return PlatformerSwimActions.enterCheck(c);
                if (c.grounded) return "ground";
                if (c.jumpBuffer > 0 && c.canWallKick() && c.actionTime < c.cfg.bonk.lateKickTime) return "wallKick";
                return null;
            }
        });
        // squished: flat under something (the controller runs this state itself, see squishStep; the rig scales to c.squishY)
        reg.register("squished", {
            staysInWater: true,     // carries on in deep water (no automatic switch to swimming)
            enter(c) { c.vel.set(0, 0, 0); c.fwdSpeed = 0; c._squishRoomT = 0; c._squishHurt = false; c.emit("squish", {}); },
            exit(c) {                                                       // spring back from how flat we were
                c.squishAmount = c.squishSide ? 0.5 * (1 - c.squishSide.ratio) : 1 - (c.squishY || 1);
                c.squishY = undefined; c.squishSide = undefined; c._squishMode = null;
            },
            update() {},
            next() { return null; }
        });

        reg.register("dead", {
            staysInWater: true,     // carries on in deep water (no automatic switch to swimming)
            enter(c) { c.emit("death", {}); c.vel.x = 0; c.vel.z = 0; c.fwdSpeed = 0; },
            update(c, cmd, dt) { if (!c.grounded) c.applyGravity(dt); else c.vel.set(0, 0, 0); },
            next(c) {
                if (c.actionTime < c.cfg.health.respawnDelay) return null;
                const r = c.respawnPoint || { x: 0, y: 1, z: 0 };
                c.teleport(r.x, r.y, r.z);
                c.health = c.cfg.health.max;
                c.invuln = c.cfg.health.invulnTime;
                c.emit("respawn", {});
                return null;                                                    // teleport already put us in "fall"
            }
        });
    }

    // ---- bonk: after moving (on actual contact). v0 = our horizontal velocity before the move. See cfg.bonk.
    static bonkCheck(c, v0) {
        const b = c.cfg.bonk, n = c.wallNormal;
        if (!c.can("bonk") || !n || /^(bonk|airHitWall|softBonk)$/.test(c.actionName)) return false;
        const air = !c.grounded, act = c.actionName;
        const big = air && b.bigActions.includes(act);
        // on the ground, running into a wall never bonks; letting go of the stick at speed and sliding into one does
        const braking = !air && act === "ground" && c.command && PlatformerController.desiredDirection(c.command).mag < 0.1;
        if (!(air ? (big || b.airActions.includes(act)) : (braking || b.groundActions.includes(act)))) return false;
        const h = Math.hypot(n.x, n.z); if (h < 0.5) return false;
        const nx = n.x / h, nz = n.z / h;
        if (c._pushBody || (!air && c.stepAhead(-nx, -nz))) return false;
        // facing the wall (within 45 deg), and the speed that counts is speed along our facing
        const fx = Math.sin(c.yaw), fz = Math.cos(c.yaw);
        const facing = -(fx * nx + fz * nz), fwd = v0.x * fx + v0.z * fz;
        if (facing < b.faceDot) return false;
        if (!big && fwd <= (air ? b.airMinSpeed : b.groundMinSpeed)) return false;
        c._bonkNormal = { x: nx, z: nz, body: n.body || null }; c._bonkInto = fwd; c._bonkGround = !air;
        c.setAction(air && !big ? "airHitWall" : "bonk");
        return true;
    }

    // Fast enough into a wall just ahead that we're about to hit it (an air bonk / hit-wall is coming): the wall slide
    // mustn't take over first. Doesn't act; the hit itself happens on contact in bonkCheck.
    static bonkAhead(c) {
        const b = c.cfg.bonk;
        if (!c.can("bonk") || c.grounded) return false;
        const big = b.bigActions.includes(c.actionName);
        if (!big && !b.airActions.includes(c.actionName)) return false;
        const fx = Math.sin(c.yaw), fz = Math.cos(c.yaw), fwd = c.vel.x * fx + c.vel.z * fz;
        if (!big && fwd <= b.airMinSpeed) return false;
        const w = c.probeWall(fx, fz, Math.max(c.cfg.wall.probeDist, Math.max(0, fwd) / 30));
        if (!w || PlatformerController.pushableBody(w.body, c.cfg, c.tagsOf(w.body))) return false;
        return -(fx * w.nx + fz * w.nz) >= b.faceDot;
    }

    // ---- squish: something comes down on top of you while you're on the ground. You aren't pushed out: you stay
    // where you are and flatten to the gap (height = gap / your height, width = 2 - that, up to 1.8). Once the gap is nearly
    // closed (cfg.squish.crushGap) you take the damage, once. When there's room again (cfg.squish.freeGap) for
    // cfg.squish.releaseTime you spring back up. Runs before anything else each tick; returns true while it's in charge.
    static squishStep(c, dt) {
        const S = c.cfg.squish, H = c.cfg.body.height;
        if (!c.can("squish") || c.actionName === "dead") return false;
        const squished = c.actionName === "squished";
        // pinned from the side (a moving block against a wall)?
        if (squished && c._squishMode === "side") return PlatformerHurtActions.sideSquishStep(c, dt);
        if (!squished) {
            const pin = PlatformerHurtActions.pinch(c);
            if (pin) { c.setAction("squished"); c._squishMode = "side"; c._squishAxis = pin.axis; return PlatformerHurtActions.sideSquishStep(c, dt); }
        }
        if (!squished && !c.grounded) return false;
        // the ceiling straight above our feet (the floor we stand on is ignored by starting just above it)
        const up = c.ray(c.pos.x, c.pos.y + 0.02, c.pos.z, c.pos.x, c.pos.y + H + 0.3, c.pos.z);
        const gap = up && up.normal.y < -0.3 ? up.point.y - c.pos.y : Infinity;
        if (!squished) {
            // a low ceiling isn't a crush (crawling under it is fine): only when something actually overlaps us from above
            if (gap >= c._h - 0.02 || !c._cast(c.pos.x, c.pos.y, c.pos.z, 0, 0, 0)) return false;
            c.setAction("squished"); c._squishMode = "top";
        }
        // flatten to the gap as it closes; once fully crushed, stay a pancake until we're released (then the rig springs back)
        const fit = Math.max(0.05, Math.min(1, gap / H));
        c.squishY = c._squishHurt ? Math.min(c.squishY === undefined ? fit : c.squishY, fit) : fit;
        c.vel.set(0, 0, 0);
        if (gap <= S.crushGap && !c._squishHurt) {
            c._squishHurt = true;
            if (c.cfg.health.enabled && c.invuln <= 0) c.hurt(S.damage, null, { knock: false, keepAction: true });
        }
        if (c.cfg.health.enabled && c.health <= 0 && c.actionTime > c.cfg.health.deathDelay) { c.setAction("dead"); return true; }
        c._squishRoomT = gap >= S.freeGap ? c._squishRoomT + dt : 0;
        if (c._squishRoomT >= S.releaseTime && gap >= H) c.setAction("ground");
        return true;
    }

    // ---- pinned from the side ----
    // Something overlaps us from the side and there isn't our width of room across that direction: we're being pinned. Rays
    // from our middle both ways along the push give the room left. Returns { axis, room, d1, d2 } or null.
    static pinch(c) {
        const ov = c._cast(c.pos.x, c.pos.y, c.pos.z, 0, 0, 0);
        if (!ov) return null;
        const n = ov.normal, h = Math.hypot(n.x, n.z);
        if (h < 0.5) return null;
        const axis = { x: n.x / h, z: n.z / h }, m = PlatformerHurtActions.roomAcross(c, axis);
        return m.room <= c.wallMinExtent() * 2 + c.cfg.body.skin * 2 + 0.02 ? { axis, ...m } : null;   // no more than our own width: pinned
    }
    static roomAcross(c, a) {
        const y = c.pos.y + c.cfg.body.height * 0.5, L = 3;
        const r1 = c.ray(c.pos.x, y, c.pos.z, c.pos.x + a.x * L, y, c.pos.z + a.z * L);
        const r2 = c.ray(c.pos.x, y, c.pos.z, c.pos.x - a.x * L, y, c.pos.z - a.z * L);
        const d = (r) => (r ? Math.hypot(r.point.x - c.pos.x, r.point.z - c.pos.z) : L);
        const d1 = d(r1), d2 = d(r2);
        return { d1, d2, room: d1 + d2 };
    }
    // While pinned: stay centred in the gap, flatten along the push (the rig reads c.squishSide), hurt once when it closes,
    // spring back once there's room again.
    static sideSquishStep(c, dt) {
        const S = c.cfg.squish, a = c._squishAxis, full = c.wallMinExtent() * 2, m = PlatformerHurtActions.roomAcross(c, a);
        const shift = (m.d1 - m.d2) / 2;                                        // to the middle of the gap
        c.pos.x += a.x * shift; c.pos.z += a.z * shift;
        c.vel.set(0, 0, 0); c.fwdSpeed = 0;
        const fit = Math.max(0.05, Math.min(1, m.room / full));
        const prev = c.squishSide ? c.squishSide.ratio : 1;
        c.squishSide = { axis: a, ratio: c._squishHurt ? Math.min(prev, fit) : fit };   // stays flat once crushed, until released
        if (m.room <= S.crushGap && !c._squishHurt) {
            c._squishHurt = true;
            if (c.cfg.health.enabled && c.invuln <= 0) c.hurt(S.damage, null, { knock: false, keepAction: true });
        }
        if (c.cfg.health.enabled && c.health <= 0 && c.actionTime > c.cfg.health.deathDelay) { c.setAction("dead"); return true; }
        // side squish: released on the first tick the gap is our width again (no freeGap margin, no releaseTime wait)
        if (m.room >= full) c.setAction(c.grounded ? "ground" : "fall");
        return true;
    }

    // ---- squish: something we can't get out of has moved into us. Flatten, hurt, and pop out to the nearest place with
    // room (rings round us, out to cfg.squish.escapeRadius). Returns true if it handled it.
    static squish(c) {
        const S = c.cfg.squish;
        if (!c.can("squish") || c.actionName === "dead") return false;
        const y = c.pos.y;
        let best = null;
        for (let r = 0.25; r <= S.escapeRadius && !best; r += 0.25) {
            const n = Math.max(8, Math.round(r * 12));
            for (let i = 0; i < n; i++) {
                const a = i / n * Math.PI * 2, x = c.pos.x + Math.sin(a) * r, z = c.pos.z + Math.cos(a) * r;
                const midY = y + c.cfg.body.height * 0.5;
                if (c.ray(c.pos.x, midY, c.pos.z, x, midY, z)) continue;       // never pop out through a wall
                for (const dy of [0, 0.3, -0.3]) if (c.collider.fits(x, y + dy, z, false)) { best = { x, y: y + dy, z }; break; }
                if (best) break;
            }
        }
        if (!best) return false;                                           // nowhere to go: leave it to the normal push-out
        c.pos.set(best.x, best.y, best.z);
        c.vel.set(0, 0, 0); c.fwdSpeed = 0;
        c.squishAmount = 1;
        if (c.actionName !== "squished") {
            c.emit("squish", {});
            if (c.cfg.health.enabled && c.invuln <= 0) c.hurt(S.damage, null, { knock: false, keepAction: true });
            c.setAction("squished");
        }
        return true;
    }

    // Surfaces we touched this tick: what they do to us. Called by the controller after moving.
    static applySurfaces(c, dt, landed, fallDrop) {
        const H = c.cfg.health;
        c.groundSlip = 0;
        c.groundSpeed = 1;
        // fall damage (not into water, not onto a soft surface)
        if (landed && H.enabled && H.fallDamage && fallDrop > H.fallMinHeight && !(c.water && c.water.depth > 0.3) && !c.tagsOf(c.groundBody).soft) c.hurt(H.fallDamageAmount, null, { knock: false, small: true });
        for (const b of c._touchedTagged()) {
            const s = c.tagsOf(b);
            if (s.damage) {
                const d = s.damage;
                if (typeof d === "number") c.hurt(d, b);
                else c.hurt(d.amount !== undefined ? d.amount : 1, b, { knockSpeed: d.knockSpeed, up: d.knockHeight });
            }
            if (s.lava && b === c.groundBody) {
                const L = typeof s.lava === "object" ? s.lava : {};
                c.hurt(L.damage !== undefined ? L.damage : H.lavaDamage, null, { up: L.height !== undefined ? L.height : H.lavaBoostHeight, lava: true });
            }
        }
        const gs = c.groundBody ? c.tagsOf(c.groundBody) : null;
        if (!gs || gs === PlatformerController.NO_TAGS || !c.grounded) return;
        if (gs.slippery) c.groundSlip = Math.max(0, Math.min(1, gs.slippery));
        if (gs.speed !== undefined) c.groundSpeed = Math.max(0, gs.speed);
        if (gs.bounce && landed && c.actionName !== "dead" && c.actionName !== "hurt") { c._bounceHeight = gs.bounce; c.setAction("stompBounce"); c.emit("bounce", {}); }
        if (gs.conveyor) {
            const v = gs.conveyor, keep = { x: c.vel.x, y: c.vel.y, z: c.vel.z };
            c._slide(v.x * dt, 0, v.z * dt);
            c.vel.set(keep.x, keep.y, keep.z);
        }
    }
}
