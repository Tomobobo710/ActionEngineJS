// actionengine/character/platformer/core/actions_hang.js — hanging from ceilings.
//
// A ceiling you can hang from is any physics object tagged `hangable` (obj.body.tags = { hangable: true }): a grate, a
// beam, the underside of a bridge. Rising into its underside catches you (cfg.hang.grabFrom: by default only a single or
// double jump does; "rising" lets any upward air move catch it). Then:
//
//   hangGrab   just caught on: hanging still, can't move for cfg.hang.settleTime
//   hang       hanging still
//   hangMove   moving hand over hand: you turn toward the stick and go at up to cfg.hang.speed
//
// Crouch drops you into a ground pound. With cfg.hang.holdToStay you keep holding jump to stay on and let go to drop;
// without it (the default) a jump press drops you. Moving off the hangable part drops you; moving where the floor comes
// too close under the ceiling (cfg.hang.minRoom) stops you instead. A moving hangable body carries you with it.

class PlatformerHangActions {
    static register(reg) {
        const H = PlatformerHangActions;

        const common = {
            camera: "hang",
            staysInWater: true,     // carries on in deep water (no automatic switch to swimming)
            exit(c) { c.attachBody = null; c.hangSpeed = 0; },
        };

        reg.register("hangGrab", {
            ...common,
            enter(c) {
                const h = c._pendingHang; c._pendingHang = null;
                H.attach(c, h);
                c.hangSpeed = 0; c._hangStepAcc = 0; c.hangHand = 0;     // which hand holds on (0 left, 1 right): swaps every step
                c.emit("hangGrab", {});
            },
            update(c, cmd, dt) { H.holdStill(c); },
            next(c, cmd) {
                const leave = H.leaveCheck(c, cmd); if (leave) return leave;
                if (c.actionTime >= c.cfg.hang.settleTime) return PlatformerController.desiredDirection(cmd).mag > 0.05 ? "hangMove" : "hang";
                return null;
            }
        });

        reg.register("hang", {
            ...common,
            enter(c) { c.hangSpeed = 0; },
            update(c, cmd, dt) { H.holdStill(c); },
            next(c, cmd) {
                const leave = H.leaveCheck(c, cmd); if (leave) return leave;
                return PlatformerController.desiredDirection(cmd).mag > 0.05 ? "hangMove" : null;
            }
        });

        reg.register("hangMove", {
            ...common,
            update(c, cmd, dt) {
                const k = c.cfg.hang, want = PlatformerController.desiredDirection(cmd);
                if (want.mag > 0.05) {
                    c.yaw = PlatformerCamera.turn(c.yaw, want.yaw, k.turnRate * dt);
                    c.hangSpeed = Math.min(k.speed * want.mag, c.hangSpeed + k.accel * dt);
                } else c.hangSpeed = Math.max(0, c.hangSpeed - k.accel * dt);
                c.vel.set(0, 0, 0);
                const dx = Math.sin(c.yaw) * c.hangSpeed * dt, dz = Math.cos(c.yaw) * c.hangSpeed * dt;
                if (dx || dz) {
                    const at = H.ceilingAt(c, c.pos.x + dx, c.pos.z + dz);
                    if (at && at.tight) c.hangSpeed = 0;                 // the floor comes too close: stop here
                    else {
                        const x0 = c.pos.x, z0 = c.pos.z;
                        c._slide(dx, 0, dz);                             // walls stop us like anywhere else
                        const moved = Math.hypot(c.pos.x - x0, c.pos.z - z0);
                        c._hangStepAcc += moved;
                        if (c._hangStepAcc >= k.stepLength) { c._hangStepAcc -= k.stepLength; c.hangHand ^= 1; c.emit("hangStep", {}); }
                        if (moved < 1e-5) c.hangSpeed = 0;
                    }
                }
                c._hangLost = false;
                const h = H.ceilingAt(c, c.pos.x, c.pos.z);
                if (h && h.body) H.attach(c, h); else c._hangLost = true;
            },
            next(c, cmd) {
                if (c._hangLost) { c._hangLost = false; return H.drop(c); }    // moved off the hangable part
                const leave = H.leaveCheck(c, cmd); if (leave) return leave;
                if (c.hangSpeed <= 0 && PlatformerController.desiredDirection(cmd).mag <= 0.05) return "hang";
                return null;
            }
        });
    }

    // The hangable ceiling over (x, z) near our current hold height: { body, y (its underside) }, { tight: true } if the
    // floor there is too close under it, or null if there is no hangable ceiling there.
    static ceilingAt(c, x, z) {
        const k = c.cfg.hang, top = c.pos.y + k.hangDrop;
        const up = c.ray(x, c.pos.y + c.cfg.body.height * 0.5, z, x, top + 0.3, z);
        if (!up || up.normal.y > -0.3 || !c.tagsOf(up.body).hangable || up.point.y < top - 0.3) return null;
        const down = c.ray(x, up.point.y - 0.02, z, x, up.point.y - k.minRoom, z);
        if (down) return { tight: true };
        return { body: up.body, y: up.point.y };
    }

    // Caught a hangable ceiling? Called from the air checks. Returns "hangGrab" or null.
    static grabCheck(c) {
        const k = c.cfg.hang;
        if (!c.can("hang") || c.vel.y < 0) return null;                                       // rising (or just stopped by it)
        if (k.grabFrom !== "rising" && c.actionName !== "jump" && c.actionName !== "doubleJump") return null;
        if (c._hangLeftAt !== undefined && c.time - c._hangLeftAt < k.regrabDelay) return null;
        const head = c.pos.y + c.height;
        const up = c.ray(c.pos.x, head - 0.05, c.pos.z, c.pos.x, head + k.grabReach, c.pos.z);
        if (!up || up.normal.y > -0.3 || !c.tagsOf(up.body).hangable) return null;
        if (c.ray(c.pos.x, up.point.y - 0.02, c.pos.z, c.pos.x, up.point.y - k.minRoom, c.pos.z)) return null;   // no room to hang
        c._pendingHang = { body: up.body, y: up.point.y };
        return "hangGrab";
    }

    // Hang from `h`: feet hangDrop below its underside; a moving body carries us.
    static attach(c, h) {
        c.pos.y = h.y - c.cfg.hang.hangDrop - 2 * c.cfg.body.skin;     // a hair under it, so moving doesn't scrape the ceiling
        c.vel.set(0, 0, 0); c.fwdSpeed = 0;
        c.grounded = false; c.groundBody = null;
        c.attachBody = h.body && !h.body.is_static ? h.body : null;
    }

    static holdStill(c) {
        c.vel.set(0, 0, 0);
        const h = PlatformerHangActions.ceilingAt(c, c.pos.x, c.pos.z);
        if (h && h.body) PlatformerHangActions.attach(c, h);
        else c._hangLost = true;
    }

    // Crouch: ground pound. Jump: drop (or, holding on, letting go drops). Losing the ceiling: drop.
    static leaveCheck(c, cmd) {
        if (c._hangLost) { c._hangLost = false; return PlatformerHangActions.drop(c); }
        if (cmd.crouchPressed && c.can("groundPound")) { c._hangLeftAt = c.time; return "groundPound"; }
        const letGo = c.cfg.hang.holdToStay ? !cmd.jumpHeld : cmd.jumpPressed;
        if (letGo) { c.jumpBuffer = 0; return PlatformerHangActions.drop(c); }
        return null;
    }
    static drop(c) { c._hangLeftAt = c.time; c.vel.set(0, 0, 0); return "fall"; }
}
