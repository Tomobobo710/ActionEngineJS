// actionengine/character/platformer/core/actions_pole.js — pole climbing. A pole is any physics object tagged `pole` (obj.body.tags.pole; see
// PlatformerSurfaces.poles in controller.js for its options).
//
//   poleGrab     caught the pole in the air; fast catches spin round it and slow down
//   pole         holding on: stick up climbs, stick down slides down spinning, stick sideways turns round it
//   poleTop      a handstand on top; stick down climbs back to holding
//   poleTopJump  the jump off the top
//   a jump while holding is a wall kick away from the pole
//
//
// Internally each pole is read into (PlatformerSurfaces.poles):
//   x, z         the axis
//   y0, y1       bottom and top (y1 is where the handstand happens; you hold on up to cfg.pole.topGap under it)
//   r            radius; or for a tapering trunk: rb (radius at height yb) .. rt (at yb + ht)
//   solid        true if the pole has its own collision (then you hold on clear of it); false: a looks-only pole
//   body         its collision body, if solid (ignored by our collider while we're on the pole)
//   handstand    false: no handstand on top (e.g. a tree whose top is in its branches). Default true
// Nothing else is special-cased: any pole-like thing (flagpole, tree, mast) is just a tagged object.

class PlatformerPoleActions {
    static register(reg) {
        const P = PlatformerPoleActions;

        reg.register("poleGrab", {
            staysInWater: true,     // carries on in deep water (no automatic switch to swimming)
            enter(c) { c.vel.set(0, 0, 0); c.fwdSpeed = 0; c.emit("poleGrab", {}); },
            update(c, cmd, dt) {
                c.yaw += c._poleSpin * dt;
                c._poleSpin *= Math.pow(c.cfg.pole.grabSpinDecay, 30 * dt);
                c._poleResult = P.place(c);
            },
            next(c, cmd) {
                if (c._poleResult) return c._poleResult;
                if (c.jumpBuffer > 0) return P.jumpOff(c);
                if (c.actionTime > c.cfg.pole.grabTime && Math.abs(c._poleSpin) < c.cfg.pole.grabSpinEnd) return "pole";
                return null;
            }
        });

        reg.register("pole", {
            staysInWater: true,     // carries on in deep water (no automatic switch to swimming)
            enter(c) { c.vel.set(0, 0, 0); c.fwdSpeed = 0; c.poleSpin = 0; c.poleClimbing = 0; },
            exit(c) { c.poleClimbing = 0; c.poleSpin = 0; },
            update(c, cmd, dt) {
                const k = c.cfg.pole, f = 30 * dt, y = cmd.moveY, top = P.topPos(c);
                c.poleClimbing = 0;
                if (y > k.climbStick && c.polePos < top - 0.004) {
                    // climb
                    c.polePos += y * k.climbSpeed * dt;
                    c.poleClimbing = y;
                    c.poleSpin = 0;
                } else if (y < -k.slideStick) {
                    // slide down, spinning faster and faster
                    c.poleSpin = Math.min(1, c.poleSpin - y * k.spinBuild * f);
                    c.yaw += c.poleSpin * k.slideTurn * dt;
                    c.polePos -= c.poleSpin * k.slideSpeed * dt;
                } else {
                    c.poleSpin = 0;
                    c.yaw -= cmd.moveX * k.orbitRate * dt;
                }
                c._poleResult = P.place(c);
            },
            next(c, cmd) {
                const k = c.cfg.pole;
                if (c._poleResult) return c._poleResult;
                if (c.jumpBuffer > 0) return P.jumpOff(c);
                if (cmd.crouchPressed) return P.letGo(c);
                if (cmd.moveY > k.handstandStick && c.polePos >= P.topPos(c) - 0.004 && P.canHandstand(c)) return "poleTopUp";
                return null;
            }
        });

        // the move between holding and the handstand : over the top and up, or back down
        const T = (name, up) => reg.register(name, {
            enter(c) {
                const p = c.pole, fx = Math.sin(c.yaw), fz = Math.cos(c.yaw), off = P.holdDist(c, p, p.y1 - 0.5);
                const low = { x: p.x - fx * off, y: p.y0 + P.topPos(c), z: p.z - fz * off }, high = { x: p.x, y: p.y1, z: p.z };
                c._poleFrom = up ? low : high; c._poleTo = up ? high : low;
                c.vel.set(0, 0, 0); c.fwdSpeed = 0; c.poleT = 0;
            },
            update(c, cmd, dt) {
                const u = Math.min(1, c.actionTime / c.cfg.pole.handstandTime), e = u * u * (3 - 2 * u), A = c._poleFrom, B = c._poleTo;
                c.poleT = up ? e : 1 - e;                                   // the animator: 0 holding .. 1 handstand
                c.pos.set(A.x + (B.x - A.x) * e, A.y + (B.y - A.y) * e, A.z + (B.z - A.z) * e);
                c.vel.set(0, 0, 0);
            },
            next(c) {
                if (c.actionTime < c.cfg.pole.handstandTime) return null;
                if (!up) c.polePos = P.topPos(c);
                return up ? "poleTop" : "pole";
            }
        });
        T("poleTopUp", true); T("poleTopDown", false);

        reg.register("poleTop", {
            staysInWater: true,     // carries on in deep water (no automatic switch to swimming)
            enter(c) { c.vel.set(0, 0, 0); c.fwdSpeed = 0; c.emit("poleTop", {}); },
            update(c, cmd, dt) {
                c.yaw -= cmd.moveX * c.cfg.pole.orbitRate * dt;
                const p = c.pole;
                c.pos.set(p.x, p.y1, p.z);                                    // hands on the very top
            },
            next(c, cmd) {
                if (c.jumpBuffer > 0) { c.jumpBuffer = 0; return "poleTopJump"; }
                if (cmd.moveY < -c.cfg.pole.slideStick) return "poleTopDown";
                return null;
            }
        });

        // off the top: the same kick as a wall kick, facing where you face
        reg.register("poleTopJump", {
            enter(c) {
                const w = c.cfg.wall;
                c.vel.y = c.heightToSpeed(w.kickHeight);
                c.fwdSpeed = w.kickSpeed;
                c.vel.x = Math.sin(c.yaw) * w.kickSpeed; c.vel.z = Math.cos(c.yaw) * w.kickSpeed;
                P.leave(c);
                c.jumpBuffer = 0; c._jumpCut = true;
                c.emit("jump", { kind: "poleTopJump" });
            },
            update(c, cmd, dt) {
                PlatformerBasicActions.airSteer(c, cmd, dt, c.cfg.wall.kickAirAccel, c.cfg.air.maxSpeed, true);
                c.applyGravity(dt);
            },
            next(c, cmd) {
                if (c.actionTime < c.cfg.pole.topJumpClearTime) return null;   // leave the top first
                if (c.grounded) return "ground";
                return PlatformerWallActions.airChecks(c, cmd);
            }
        });
    }

    // the highest hold: topGap under the pole's top
    static topPos(c) { const p = c.pole; return Math.max(0, p.y1 - p.y0 - c.cfg.pole.topGap); }
    // radius at height y (a tree trunk tapers: rb at yb .. rt at yb + ht; a plain pole is r all the way)
    static radius(p, y) { if (p.rb === undefined) return p.r; const t = Math.max(0, Math.min(1, (y - p.yb) / p.ht)); return p.rb + (p.rt - p.rb) * t; }
    // how far our middle sits from the pole's axis: a solid trunk keeps our collider clear of it
    // (our collider is an upright box that doesn't turn with us: its corners reach 1.42 x its half-width; the trunk is widest
    // at our feet, so measure there)
    static holdDist(c, p, y) { const r = PlatformerPoleActions.radius(p, p.solid ? y - 1 : y); return r + (p.solid ? c.wallMinExtent() * 1.42 + 0.03 : c.cfg.pole.holdOffset); }
    // room for a handstand on top? (no for trees, or something over the top)
    static canHandstand(c) { const p = c.pole; return p.handstand !== false && c.can("poleTop") && !c.ray(p.x, p.y1 + 0.02, p.z, p.x, p.y1 + c.cfg.pole.handstandRoom, p.z); }

    // Caught a pole? Called from the air checks. Returns the action, or null.
    static grabCheck(c) {
        const k = c.cfg.pole;
        if (!c.can("pole")) return null;
        for (const p of PlatformerSurfaces.poles(c.world)) {
            if (c._poleLeft && c._poleLeft.pole === p && c.time - c._poleLeft.t < k.regrabDelay) continue;
            const dx = c.pos.x - p.x, dz = c.pos.z - p.z, d = Math.hypot(dx, dz);
            if (d > PlatformerPoleActions.radius(p, c.pos.y + 1) + (p.solid ? c.wallMinExtent() : 0) + k.reach) continue;
            if (c.pos.y + c.cfg.body.height < p.y0 || c.pos.y > p.y1) continue;
            // speed decides slow or fast (spinning) catch; face the pole
            const speed = Math.hypot(c.vel.x, c.vel.z);
            c.pole = p;
            c.polePos = Math.max(0, Math.min(PlatformerPoleActions.topPos(c), c.pos.y - p.y0));
            if (d > 1e-3) c.yaw = Math.atan2(-dx, -dz);
            // a fast catch spins you round the pole: 3.75 pi rad/s, plus 0.836 pi rad/s per m/s of catch speed
            c._poleSpin = speed > k.fastGrabSpeed ? 3.75 * Math.PI + speed * 0.8359375 * Math.PI : 0;
            return "poleGrab";
        }
        return null;
    }

    // Put us on the pole at polePos, facing c.yaw (body just off the pole). Returns an action if we leave it, else null.
    static place(c) {
        const k = c.cfg.pole, p = c.pole;
        c.polePos = Math.min(c.polePos, PlatformerPoleActions.topPos(c));
        if (c.polePos < 0) {                                                     // slid off the bottom
            c.pos.y = p.y0; PlatformerPoleActions.leave(c); return "fall";
        }
        const fx = Math.sin(c.yaw), fz = Math.cos(c.yaw), off = PlatformerPoleActions.holdDist(c, p, p.y0 + c.polePos + 1);
        const x = p.x - fx * off, z = p.z - fz * off;
        let y = p.y0 + c.polePos;
        // ceiling: keep our head under it 
        const H = c.cfg.body.height, up = c.ray(x, y + 0.1, z, x, y + H + 0.05, z);
        if (up && up.normal.y < -0.3) { y = Math.max(p.y0, up.point.y - H - 0.02); c.polePos = y - p.y0; }
        c.pos.set(x, y, z);
        c.vel.set(0, 0, 0);
        // reached the floor: stand
        const fl = c.ray(x, y + 0.4, z, x, y - 0.02, z);
        // (let go and drop the last bit: on a slope our box can't sit exactly at the centre's floor height)
        if (fl && fl.normal.y > 0.5) { c.pos.y = Math.max(y, fl.point.y + 0.03); PlatformerPoleActions.leave(c); return "fall"; }
        // something else in the way (another trunk next to this one, a wall, sloping ground).
        // Near the floor you just stand; higher up you're knocked off it.
        if (c._cast(x, y, z, 0, 0, 0)) {
            const below = c.ray(x, y + 0.4, z, x, y - 0.25, z);
            PlatformerPoleActions.leave(c);
            if (below && below.normal.y > 0.5) { c.vel.set(0, 0, 0); return "fall"; }
            return PlatformerPoleActions.letGo(c);
        }
        return null;
    }

    static leave(c) { if (c.pole) c._poleLeft = { pole: c.pole, t: c.time }; }

    // jump while holding: turn round and wall-kick away from the pole. This is part of the pole ability (the `pole` switch),
    // not the wallKick one: it reuses the kick motion only, so it works with abilities.wallKick off.
    static jumpOff(c) {
        c.yaw += Math.PI;
        c.lastWall = { x: Math.sin(c.yaw), z: Math.cos(c.yaw) };
        c.vel.set(0, 0, 0);
        PlatformerPoleActions.leave(c);
        return "wallKick";
    }
    // Z: let go, dropping back a little
    static letGo(c) {
        const b = c.cfg.pole.letGoSpeed;
        c.vel.set(-Math.sin(c.yaw) * b, 0, -Math.cos(c.yaw) * b);
        PlatformerPoleActions.leave(c);
        return "fall";
    }
}
