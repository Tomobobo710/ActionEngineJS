// actionengine/character/platformer/core/actions_attack.js — attacks: the punch-punch-kick combo, jump kick, dive + belly slide (+ rollout), slide kick,
// sweep kick, plus stomps and the ground pound landing as hits.
//
// HITTING THINGS. An attack action sets `c.attack = { type, x, y, z, r }` on the ticks its hit is live: a sphere whose
// centre is given in the character's own frame (x = left, y = up, z = forward, metres from the feet). The controller tests it
// against every object tagged `body.tags.hittable` (by its bounds) once per tick, and each object can only be hit once per
// attack. A hit calls `body.tags.onHit(object, info)` with info = { type, dir: {x, z} (away from the character), strength,
// by: controller } and emits a "hit" event. Developers make anything hittable with the tag; nothing here knows about crates.
//
// Inputs: X (cmd.attackPressed). On the ground: slow -> the combo, fast -> dive. Crouching: moving -> slide kick, still ->
// sweep. In the air: slow -> jump kick, fast -> dive. Landing on a hittable thing from above is a stomp (and bounces you).

class PlatformerAttackActions {
    static register(reg) {
        const P = PlatformerAttackActions;
        P.registerCombo(reg);
        P.registerAir(reg);
        P.registerSlides(reg);
    }

    // Which attack does an X press start from where we are? (null = none)
    static groundAttack(c) {
        const a = c.cfg.attack;
        if (c.fwdSpeed >= a.dive.minSpeed && c.can("dive")) return "dive";
        return c.can("punch") ? "punch1" : null;
    }
    static crouchAttack(c) {
        const a = c.cfg.attack;
        if (c.fwdSpeed >= a.slideKick.minSpeed && c.can("slideKick")) return "slideKick";
        return c.can("sweep") ? "sweep" : null;
    }
    static airAttack(c) {
        const a = c.cfg.attack, sp = Math.hypot(c.vel.x, c.vel.z);
        if (sp >= a.dive.minAirSpeed && c.can("dive")) return "dive";
        return c.can("jumpKick") ? "jumpKick" : null;
    }

    // ground movement shared by the standing attacks: brake to a stop along our facing
    static brake(c, dt, decel) {
        c.fwdSpeed = Math.max(0, c.fwdSpeed - decel * PlatformerAttackActions.slipStop(c) * dt);
        c.vel.x = Math.sin(c.yaw) * c.fwdSpeed; c.vel.z = Math.cos(c.yaw) * c.fwdSpeed; c.vel.y = 0;
    }
    // Sliding on your belly / in a slide kick. Rates are given per frame at 30 fps and converted to per second here:
    //   - the slope pulls you downhill at 7/4 of gravity, times the slope's
    //     steepness (horizontal length of the floor normal)
    //   - speed bleeds off by x0.92 per frame (0.94 holding the stick along the slide, 0.90 holding against it)
    //   - on slippery ground the pull is stronger and less speed bleeds off (cfg.ground.iceSlidePull / iceSlideKeep)
    //   - the stick sideways turns the slide (0.05 rad per frame at full tilt)
    //   - your facing turns toward the slide direction (about 0.049 rad per frame), or toward sliding backwards if facing uphill
    //   - stopped when on (nearly) flat ground (under 15 deg) and slower than stopSpeed
    // Returns true once stopped.
    // braking scaled for slippery ground: 1 on normal ground, down to cfg.ground.iceStop on full ice
    static slipStop(c) { const s = c.groundSlip || 0; return 1 + (c.cfg.ground.iceStop - 1) * s; }

    static slide(c, cmd, dt, stopSpeed) {
        const n = c.groundNormal, g = c.gravity, F = 30, slip = c.groundSlip || 0, G = c.cfg.ground;
        const want = PlatformerController.desiredDirection(cmd);
        let vx = c.vel.x, vz = c.vel.z, sp = Math.hypot(vx, vz);
        const slideYaw = sp > 1e-4 ? Math.atan2(vx, vz) : c.yaw;
        // steering and the stick's effect on friction
        let fwd = 0, side = 0;
        if (want.mag > 0.05) {
            const d = PlatformerController.angleDiff(slideYaw, want.yaw);
            fwd = Math.cos(d); side = Math.sin(d);
            if (fwd < 0) fwd *= 0.5 + 0.5 * Math.min(1, sp / 28);
            // turn the slide toward the stick (angleDiff(a, b) = b - a, so +side turns toward it)
            const yaw2 = slideYaw + side * want.mag * 0.05 * F * dt;
            vx = Math.sin(yaw2) * sp; vz = Math.cos(yaw2) * sp;
        }
        // slope pull, downhill
        const steep = Math.hypot(n.x, n.z);
        if (steep > 1e-4) { const a = 1.75 * (1 + (G.iceSlidePull - 1) * slip) * g * steep * dt; vx += n.x / steep * a; vz += n.z / steep * a; }
        // friction (per-frame factor -> per second)
        const f = 0.92 + (G.iceSlideKeep - 0.92) * slip + want.mag * fwd * 0.02, k = Math.pow(f, F * dt);
        vx *= k; vz *= k;
        sp = Math.hypot(vx, vz);
        if (sp > 28) { vx *= 28 / sp; vz *= 28 / sp; sp = 28; }
        // facing follows the slide (or slides backwards if we're facing up the slope)
        if (sp > 0.05) {
            const dir = Math.atan2(vx, vz), d = PlatformerController.angleDiff(dir, c.yaw), step = Math.PI / 64 * F * dt;
            const target = Math.abs(d) <= Math.PI / 2 ? 0 : Math.sign(d) * Math.PI;
            const nd = d + Math.max(-step, Math.min(step, target - d));
            c.yaw = dir + nd;
            c._slidingBack = Math.abs(nd) > Math.PI / 2;
        }
        c.vel.x = vx; c.vel.z = vz; c.vel.y = 0;
        c.fwdSpeed = sp;
        const flat = n.y > 0.9659258;
        if (flat && sp < stopSpeed) { c.vel.x = 0; c.vel.z = 0; c.fwdSpeed = 0; return true; }
        return false;
    }
    static live(c, spec) { return c.actionTime >= spec.hitStart && c.actionTime <= spec.hitEnd; }

    // ---------------------------------------------------------------- punch, punch, kick
    static registerCombo(reg) {
        const P = PlatformerAttackActions;
        const step = (name, key, next) => reg.register(name, {
            enter(c) {
                const s = c.cfg.attack[key], want = PlatformerController.desiredDirection(c.command || PlatformerInput.neutral());
                if (want.mag > 0.3) c.yaw = want.yaw;                      // aim with the stick as you throw it
                c.fwdSpeed = Math.min(Math.max(c.fwdSpeed, s.lunge), c.cfg.attack.comboMaxSpeed);
                c.attackId++; c._queued = false;
                c.emit("attack", { kind: name });
            },
            update(c, cmd, dt) {
                const s = c.cfg.attack[key];
                P.brake(c, dt, c.cfg.attack.comboDecel);
                if (c.actionTime > c.cfg.attack.comboQueueAfter && c.attackBuffer > 0) { c._queued = true; c.attackBuffer = 0; }
                if (P.live(c, s)) c.attack = { type: key, x: s.side || 0, y: s.height, z: s.reach, r: s.radius };
            },
            next(c, cmd) {
                const s = c.cfg.attack[key];
                if (!c.grounded) return "fall";
                if (next && c._queued && c.actionTime >= s.hitEnd && c.can(next === "kick" ? "punch" : "punch")) return next;
                if (c.actionTime >= s.hitEnd && c.jumpBuffer > 0) return PlatformerBasicActions.groundJumpAction(c, cmd, PlatformerController.desiredDirection(cmd));
                return c.actionTime >= s.time ? "ground" : null;
            }
        });
        step("punch1", "punch", "punch2");
        step("punch2", "punch", "kick");
        step("kick", "kick", null);

        // sweep: a low spinning leg sweep from a crouch; hits all round
        reg.register("sweep", {
            enter(c) { c.attackId++; c.emit("attack", { kind: "sweep" }); },
            update(c, cmd, dt) {
                const s = c.cfg.attack.sweep;
                P.brake(c, dt, 30);
                if (P.live(c, s)) c.attack = { type: "sweep", x: 0, y: 0.25, z: 0, r: s.radius };
            },
            next(c) {
                if (!c.grounded) return "fall";
                if (c.actionTime < c.cfg.attack.sweep.time) return null;
                return c.hasRoomToStand() ? "ground" : "crouch";
            }
        });
    }

    // ---------------------------------------------------------------- jump kick, dive, rollout, stomp bounce
    static registerAir(reg) {
        const P = PlatformerAttackActions;
        reg.register("jumpKick", {
            enter(c) {
                const s = c.cfg.attack.jumpKick;
                c.vel.y = Math.max(c.vel.y, s.upSpeed);
                c.attackId++; c.emit("attack", { kind: "jumpKick" });
                c._leaveRide();
            },
            update(c, cmd, dt) {
                const s = c.cfg.attack.jumpKick;
                PlatformerBasicActions.airSteer(c, cmd, dt, s.airAccel, c.cfg.air.maxSpeed, false);
                c.applyGravity(dt);
                if (P.live(c, s)) c.attack = { type: "kick", x: 0, y: 0.55, z: s.reach, r: s.radius };
            },
            next(c, cmd) {
                if (c.grounded) return "ground";
                if (PlatformerBasicActions.canStartGroundPound(c, cmd)) return "groundPound";
                const l = PlatformerWallActions.ledgeCheck(c, null);
                return l || null;
            }
        });

        reg.register("dive", {
            enter(c) {
                const s = c.cfg.attack.dive;
                const want = PlatformerController.desiredDirection(c.command || PlatformerInput.neutral());
                if (c.grounded && want.mag > 0.3) c.yaw = want.yaw;
                const sp = Math.max(Math.hypot(c.vel.x, c.vel.z), s.speed);
                c.vel.x = Math.sin(c.yaw) * sp; c.vel.z = Math.cos(c.yaw) * sp;
                c.vel.y = c.grounded ? s.upSpeed : Math.max(c.vel.y, s.airUpSpeed);
                c.fwdSpeed = sp;
                c._leaveRide();
                c.grounded = false; c.groundBody = null; c.coyote = 0; c.jumpBuffer = 0;
                c.attackId++; c.emit("attack", { kind: "dive" });
            },
            update(c, cmd, dt) {
                const s = c.cfg.attack.dive;
                PlatformerBasicActions.airSteer(c, cmd, dt, s.airAccel, Math.max(s.speed, c.fwdSpeed), false);
                c.applyGravity(dt);
                c.attack = { type: "dive", x: 0, y: 0.45, z: 0.55, r: s.radius };
            },
            next(c, cmd) {
                if (c.grounded) return "bellySlide";
                if (c.water && c.water.depth > c.cfg.swim.enterDepth) return PlatformerSwimActions.enterCheck(c);
                return null;
            }
        });

        // rollout: hop up out of a belly slide or slide kick, with a forward roll
        reg.register("rollout", {
            enter(c) {
                const s = c.cfg.attack.rollout;
                c.vel.y = c.heightToSpeed(s.height);
                const sp = Math.min(Math.hypot(c.vel.x, c.vel.z), s.maxSpeed);
                c.vel.x = Math.sin(c.yaw) * sp; c.vel.z = Math.cos(c.yaw) * sp;
                c.grounded = false; c.groundBody = null; c.coyote = 0; c.jumpBuffer = 0; c.attackBuffer = 0;
                c._leaveRide();
                c.emit("jump", { kind: "rollout" });
            },
            update(c, cmd, dt) { PlatformerBasicActions.airSteer(c, cmd, dt); c.applyGravity(dt); },
            next(c, cmd) {
                if (c.grounded) return "ground";
                return PlatformerWallActions.airChecks(c, cmd);
            }
        });

        // bounce off something you stomped
        reg.register("stompBounce", {
            enter(c) { const pad = !!c._bounceHeight; c.vel.y = c.heightToSpeed(c._bounceHeight || c.cfg.attack.stomp.bounceHeight); c._bounceHeight = 0; c._padBounce = pad; c.grounded = false; c.groundBody = null; c.coyote = 0; c._jumpCut = false; c._leaveRide(); },
            update(c, cmd, dt) {
                // a stomp goes higher if you hold jump; a bounce pad always throws you its full height
                if (!c._padBounce && !cmd.jumpHeld && c.vel.y > 0 && !c._jumpCut) { c.vel.y *= c.cfg.jump.releaseCut; c._jumpCut = true; }
                PlatformerBasicActions.airSteer(c, cmd, dt); c.applyGravity(dt);
            },
            next(c, cmd) { if (c.grounded) return "ground"; return PlatformerWallActions.airChecks(c, cmd); }
        });
    }

    // ---------------------------------------------------------------- belly slide, slide kick
    static registerSlides(reg) {
        const P = PlatformerAttackActions;
        reg.register("bellySlide", {
            enter(c) { c.fwdSpeed = Math.hypot(c.vel.x, c.vel.z); c.emit("land", { speed: 4 }); },
            update(c, cmd, dt) {
                const s = c.cfg.attack.dive;
                c._slideStopped = P.slide(c, cmd, dt, s.stopSpeed);
                if (c.fwdSpeed > s.hitMinSpeed) c.attack = { type: "dive", x: 0, y: 0.2, z: 0.5, r: s.radius };
            },
            next(c, cmd) {
                if (!c.grounded) return c.coyote > 0 ? null : "fall";
                if ((c.jumpBuffer > 0 || c.attackBuffer > 0) && c.actionTime > c.cfg.attack.dive.rolloutAfter && c.can("rollout")) return "rollout";
                if (c._slideStopped && c.actionTime > c.cfg.attack.dive.settleTime) return c.hasRoomToStand() ? "ground" : "crouch";
                return null;
            }
        });

        reg.register("slideKick", {
            enter(c) {
                const s = c.cfg.attack.slideKick;
                const sp = Math.max(c.fwdSpeed, s.speed);
                c.vel.x = Math.sin(c.yaw) * sp; c.vel.z = Math.cos(c.yaw) * sp; c.vel.y = s.upSpeed;
                c.fwdSpeed = sp; c.grounded = false; c.groundBody = null; c.coyote = 0; c._leaveRide();
                c.setCrouch(true);
                c.attackId++; c.emit("attack", { kind: "slideKick" });
            },
            exit(c) { c.setCrouch(false); },
            update(c, cmd, dt) {
                PlatformerBasicActions.airSteer(c, cmd, dt, 2, c.fwdSpeed, false);
                c.applyGravity(dt);
                c.attack = { type: "slideKick", x: 0, y: 0.3, z: 0.6, r: c.cfg.attack.slideKick.radius };
            },
            next(c) { return c.grounded ? "slideKickSlide" : null; }
        });

        reg.register("slideKickSlide", {
            enter(c) { c.setCrouch(true); c.fwdSpeed = Math.hypot(c.vel.x, c.vel.z); },
            exit(c) { c.setCrouch(false); },
            update(c, cmd, dt) {
                const s = c.cfg.attack.slideKick;
                c._slideStopped = P.slide(c, cmd, dt, s.stopSpeed);
                if (c.fwdSpeed > s.hitMinSpeed) c.attack = { type: "slideKick", x: 0, y: 0.25, z: 0.6, r: s.radius };
            },
            next(c, cmd) {
                if (!c.grounded) return c.coyote > 0 ? null : "fall";
                if ((c.jumpBuffer > 0 || c.attackBuffer > 0) && c.actionTime > c.cfg.attack.slideKick.rolloutAfter && c.hasRoomToStand() && c.can("rollout")) return "rollout";
                if (c._slideStopped && c.actionTime > c.cfg.attack.slideKick.settleTime) return c.hasRoomToStand() ? "ground" : "crouch";
                return null;
            }
        });
    }

    // ---------------------------------------------------------------- the hit test (called by the controller each tick)
    static hittables(world, cache) {
        if (cache.count === world.objects.size) return cache.list;
        const list = [];
        for (const o of world.objects) if (o.body && o.body.tags && o.body.tags.hittable) list.push(o);
        cache.count = world.objects.size; cache.list = list;
        return list;
    }
    static aabbOf(o) { const b = o.body.backendBody; return b.getAABB ? b.getAABB() : null; }

    // The live attack sphere, in world space.
    static sphere(c) {
        const a = c.attack, sy = Math.sin(c.yaw), cy = Math.cos(c.yaw), sc = 1;
        // character frame: +z forward = (sin yaw, cos yaw); +x left = (cos yaw, -sin yaw)
        return { x: c.pos.x + (a.z * sy + a.x * cy) * sc, y: c.pos.y + a.y * sc, z: c.pos.z + (a.z * cy - a.x * sy) * sc, r: a.r };
    }

    static resolve(c) {
        const list = PlatformerAttackActions.hittables(c.world, c._hitCache);
        if (!list.length) return;
        if (c.attack) {
            const s = PlatformerAttackActions.sphere(c);
            for (const o of list) {
                const bb = PlatformerAttackActions.aabbOf(o); if (!bb) continue;
                const qx = Math.max(bb.min.x, Math.min(s.x, bb.max.x)), qy = Math.max(bb.min.y, Math.min(s.y, bb.max.y)), qz = Math.max(bb.min.z, Math.min(s.z, bb.max.z));
                if ((qx - s.x) ** 2 + (qy - s.y) ** 2 + (qz - s.z) ** 2 > s.r * s.r) continue;
                PlatformerAttackActions.hit(c, o, c.attack.type, c.attackId, c.attack);
            }
        }
    }

    static hit(c, o, type, id, att) {
        if (o._hitBy === id && id !== -1) return;              // once per attack
        o._hitBy = id;
        const bb = PlatformerAttackActions.aabbOf(o);
        let dx = (bb ? (bb.min.x + bb.max.x) / 2 : c.pos.x) - c.pos.x, dz = (bb ? (bb.min.z + bb.max.z) / 2 : c.pos.z) - c.pos.z;
        const l = Math.hypot(dx, dz); if (l > 1e-4) { dx /= l; dz /= l; } else { dx = Math.sin(c.yaw); dz = Math.cos(c.yaw); }
        const strength = att && att.strength !== undefined ? att.strength : (c.cfg.attack.strength[type] !== undefined ? c.cfg.attack.strength[type] : 1);
        const info = { type, dir: { x: dx, z: dz }, strength, by: c };
        if (att && att.weapon !== undefined) { info.weapon = att.weapon; info.swing = att.swing; }   // a melee weapon's swing
        if (o.body.tags.onHit) o.body.tags.onHit(o, info);
        c.emit("hit", { kind: type, name: o.name || "", fx: att && att.fx });
    }
}
