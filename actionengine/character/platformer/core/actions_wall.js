// actionengine/character/platformer/core/actions_wall.js — wall, ledge and steep-slope actions.
//
//   wallSlide    falling against a wall (slowed, back to the wall)
//   wallKick     jump off a wall
//   wallPush     on the ground, pinned against a wall you are pushing into
//   wallShimmy   sliding sideways along a wall, wrapping convex corners and following curved walls
//   ledgeHang    hanging by the hands from a ledge top
//   mantle       climbing up onto the ledge
//   steepSlide   sliding down ground too steep to stand on
//
// All of it works from probes against whatever geometry is in the physics world (controller.probeWall / findLedge /
// findWrap), so any shape that has a wall and a top can be slid on, kicked off, hung from and climbed.

class PlatformerWallActions {
    static register(reg) {
        PlatformerWallActions.registerWallAir(reg);
        PlatformerWallActions.registerWallGround(reg);
        PlatformerWallActions.registerLedge(reg);
        PlatformerWallActions.registerSteep(reg);
    }

    // ---------------------------------------------------------------- shared checks (used by the air actions)
    // Called from every air action's next(): returns the action to switch to, or null.
    static airChecks(c, cmd) {
        const sw = PlatformerSwimActions.enterCheck(c);
        if (sw) return sw;
        const pole = PlatformerPoleActions.grabCheck(c);
        if (pole) return pole;
        const hang = PlatformerHangActions.grabCheck(c);
        if (hang) return hang;
        if (PlatformerBasicActions.canStartGroundPound(c, cmd)) return "groundPound";
        if (c.attackBuffer > 0) { const m = PlatformerMelee.attack(c); if (m) { c.attackBuffer = 0; return m; } }   // a melee weapon out: swing it
        if (c.attackBuffer > 0 && c.holding) { c.attackBuffer = 0; PlatformerCarrying.release(c, "throw"); }   // carrying: throw it from the air
        if (c.attackBuffer > 0) { const a = PlatformerAttackActions.airAttack(c); if (a) { c.attackBuffer = 0; return a; } }
        const bonking = PlatformerHurtActions.bonkAhead(c);      // about to hit a wall fast: let the hit happen (no wall slide)
        const w = c.cfg.wall;

        const climb = PlatformerClimbActions.airGrab(c, cmd);    // into a climbable face (before ledges and wall slides)
        if (climb) return climb;

        const ledge = PlatformerWallActions.ledgeCheck(c, null);
        if (ledge) return ledge;

        // wall kick: a jump press right after touching a wall in the air
        if (c.jumpBuffer > 0 && c.sinceWall < w.kickWindow && c.lastWall && c.canWallKick()) return "wallKick";

        // wall slide: falling while pushing into a wall
        if (c.can("wallSlide") && !bonking && c.vel.y < w.slideMinFall) {
            const want = PlatformerController.desiredDirection(cmd);
            if (want.mag > 0.3) {
                const wall = c.probeWall(want.x, want.z, w.probeDist);
                if (wall && wall.nx * want.x + wall.nz * want.z < -0.3 && c.facingWall(wall.nx, wall.nz) && c.tagAllows(wall.body, "wallSlide")) {
                    c.slideWall = { x: wall.nx, z: wall.nz, body: wall.body };
                    c.lastWall = { x: wall.nx, z: wall.nz, body: wall.body }; c.sinceWall = 0;
                    return "wallSlide";
                }
            }
        }

        // steep slope under us
        if (c.can("steepSlide") && c.steepNormal && c.vel.y <= 0.5 && c.actionName !== "steepSlide") return "steepSlide";
        return null;
    }

    // Falling past a ledge top that is within reach of the hands? `dir` = horizontal direction to look, or null for
    // our motion / facing. Returns "ledgeHang" (and stashes the ledge) or null.
    static ledgeCheck(c, dir) {
        if (!c.can("ledgeGrab") || c.actionTime <= c.cfg.ledge.grabDelay || c.vel.y > 0.5 || c.time - (c._dropTime || -9) <= c.cfg.ledge.grabCooldown) return null;
        let dx, dz;
        if (dir) { dx = dir.x; dz = dir.z; }
        else {
            const sp = Math.hypot(c.vel.x, c.vel.z);
            dx = sp > 0.3 ? c.vel.x : Math.sin(c.yaw); dz = sp > 0.3 ? c.vel.z : Math.cos(c.yaw);
        }
        const ledge = c.findLedge(dx, dz);
        if (!ledge) return null;
        c._pendingLedge = ledge;
        return "ledgeHang";
    }

    // ---------------------------------------------------------------- wall slide + kick
    static registerWallAir(reg) {
        reg.register("wallSlide", {
            enter(c) {
                c.wallLostTimer = 0;
                c.emit("wallSlide", {});
            },
            update(c, cmd, dt) {
                const w = c.cfg.wall, n = c.slideWall;
                c.yaw = Math.atan2(n.x, n.z);                       // back to the wall
                c.vel.x = -n.x * 1.2; c.vel.z = -n.z * 1.2;         // keep pressing in so we stay in contact
                c.fwdSpeed = 0;
                c.applyGravity(dt);
                if (c.vel.y < -w.slideMaxSpeed) c.vel.y = -w.slideMaxSpeed;
            },
            next(c, cmd) {
                const w = c.cfg.wall, n = c.slideWall;
                if (c.grounded) return "ground";
                const lg = PlatformerWallActions.ledgeCheck(c, { x: -n.x, z: -n.z });
                if (lg) return lg;
                if (c.jumpBuffer > 0) { c.lastWall = n; c.sinceWall = 0; if (c.canWallKick()) return "wallKick"; }
                const wall = c.probeWall(-n.x, -n.z, w.probeDist + 0.05);
                if (wall && !c.tagAllows(wall.body, "wallSlide")) return "fall";            // slid onto a wall you can't slide on
                if (wall) { c.slideWall = { x: wall.nx, z: wall.nz, body: wall.body }; c.wallLostTimer = 0; }
                else if ((c.wallLostTimer += c.dt) > w.slideLoseTime) return "fall";
                const want = PlatformerController.desiredDirection(cmd);
                if (want.mag > 0.3 && want.x * n.x + want.z * n.z > 0.5) return "fall";   // stick away from the wall
                if (PlatformerBasicActions.canStartGroundPound(c, cmd)) return "groundPound";
                return null;
            }
        });

        reg.register("wallKick", {
            enter(c) {
                const w = c.cfg.wall, n = c.lastWall;
                c.kickCount++;
                c.vel.y = c.heightToSpeed(w.kickHeight);
                // push away from the wall, keeping some of the speed along it
                const along = { x: c.vel.x - n.x * (c.vel.x * n.x + c.vel.z * n.z), z: c.vel.z - n.z * (c.vel.x * n.x + c.vel.z * n.z) };
                c.vel.x = n.x * w.kickSpeed + along.x * w.kickTangentKeep;
                c.vel.z = n.z * w.kickSpeed + along.z * w.kickTangentKeep;
                c.yaw = Math.atan2(c.vel.x, c.vel.z);
                c.fwdSpeed = Math.hypot(c.vel.x, c.vel.z);
                c.jumpBuffer = 0; c.sinceWall = 99; c._jumpCut = true;
                c.emit("wallKick", { count: c.kickCount });
            },
            update(c, cmd, dt) {
                PlatformerBasicActions.airSteer(c, cmd, dt, c.cfg.wall.kickAirAccel, c.cfg.air.maxSpeed, true);
                c.applyGravity(dt);
            },
            next(c, cmd) {
                if (c.grounded) return "ground";
                if (c.actionTime < c.cfg.wall.kickClearTime) return null;   // let the kick leave the wall first
                return PlatformerWallActions.airChecks(c, cmd);
            }
        });
    }

    // ---------------------------------------------------------------- wall push + shimmy (on the ground)
    // Shimmying is latched to the STICK, not to a world direction: on a curved wall, round a corner, or while the camera turns,
    // the direction you hold stops matching the wall's tangent (and can even read as "away from the wall"). So once you start
    // shimmying you keep going the same way for as long as the stick stays put; move it (>30 degrees) or let go to take over.
    static keepGoing(c, cmd) {
        const k = c._holdStick, m = Math.hypot(cmd.moveX, cmd.moveY);
        if (!k) return false;
        if (m < 0.3 || (cmd.moveX * k.x + cmd.moveY * k.y) / m < 0.866) { c._holdStick = null; return false; }
        return true;
    }
    // The shimmy input this tick (-1..1 along the wall), latching when a new one starts.
    static shimmyInput(c, cmd, n) {
        if (PlatformerWallActions.keepGoing(c, cmd)) return c._shimmyDir;
        const lat = PlatformerWallActions.lateral(n, PlatformerController.desiredDirection(cmd));
        if (Math.abs(lat) > 0.35) {
            const m = Math.hypot(cmd.moveX, cmd.moveY);
            c._holdStick = { x: cmd.moveX / m, y: cmd.moveY / m };
            c._shimmyDir = Math.sign(lat);
        }
        return lat;
    }

    // Lateral stick component relative to a wall: positive = along tangent t = (-nz, nx).
    static lateral(n, want) { return (want.x * -n.z + want.z * n.x) * want.mag; }

    static registerWallGround(reg) {
        reg.register("wallPush", {
            enter(c) { c.fwdSpeed = 0; c.emit("wallPush", {}); },
            update(c, cmd, dt) {
                const n = c.wallContact;
                c.yaw = Math.atan2(-n.x, -n.z);                      // face the wall
                // close only the remaining gap to the wall: pushing into it every tick made the collision shove us back out every
                // tick, a visible shake that everything following the character (the camera) inherited
                const w = c.probeWall(-n.x, -n.z, 0.1), inward = w ? Math.max(0, Math.min(0.5, (w.dist - 0.004) / dt)) : 0.5;
                c.vel.x = -n.x * inward; c.vel.z = -n.z * inward; c.vel.y = 0; c.fwdSpeed = 0;
            },
            next(c, cmd) {
                if (!c.grounded) return "fall";
                const want = PlatformerController.desiredDirection(cmd);
                const n = c.wallContact;
                const wall = c.probeWall(-n.x, -n.z, 0.2);
                if (!wall) return "ground";
                c.wallContact = { x: wall.nx, z: wall.nz };
                if (c.jumpBuffer > 0) return "jump";
                if (cmd.crouch && c.can("crouch")) return "crouch";
                if (want.mag < 0.3 || -(want.x * n.x + want.z * n.z) < c.cfg.wall.pushExitDot) return "ground";   // not pushing in any more
                if (c.stepAhead(want.x, want.z)) return "ground";                                       // it's a step: walk up it
                // shimmy only when the stick is well off straight-in (pushAngleDeg); between the two angles you keep doing what you were doing
                if (c.can("wallShimmy") && Math.abs(PlatformerWallActions.lateral(n, want)) > Math.sin(c.cfg.wall.pushAngleDeg * Math.PI / 180) * Math.max(0.3, want.mag)) return "wallShimmy";
                return null;
            }
        });

        reg.register("wallShimmy", {
            enter(c) { c._wrap = null; c._holdStick = null; c.emit("wallShimmy", {}); },
            update(c, cmd, dt) {
                const w = c.cfg.wall, want = PlatformerController.desiredDirection(cmd);
                let n = c.wallContact;
                if (c._wrap) {                                        // sliding round a convex corner toward the next face
                    const W = c._wrap, dx = W.x - c.pos.x, dz = W.z - c.pos.z, d = Math.hypot(dx, dz);
                    const step = w.wrapSpeed * dt;
                    if (d <= step + 0.02) { c.wallContact = { x: W.nx, z: W.nz }; c._wrap = null; c.vel.set(0, 0, 0); }
                    else { c.vel.x = dx / d * w.wrapSpeed; c.vel.z = dz / d * w.wrapSpeed; }
                    c.vel.y = 0; c.yaw = Math.atan2(-n.x, -n.z);
                    return;
                }
                // just came round a corner: keep going the same way for a moment while the player re-aims
                const lat = PlatformerWallActions.shimmyInput(c, cmd, n);
                const tx = -n.z, tz = n.x;
                c.yaw = Math.atan2(-n.x, -n.z);
                c.fwdSpeed = 0;
                const gap = c.probeWall(-n.x, -n.z, 0.1), inward = gap ? Math.max(0, Math.min(0.5, (gap.dist - 0.004) / dt)) : 0.5;   // see wallPush
                c.vel.x = tx * Math.sign(lat) * w.shimmySpeed * Math.min(1, Math.abs(lat)) - n.x * inward;
                c.vel.z = tz * Math.sign(lat) * w.shimmySpeed * Math.min(1, Math.abs(lat)) - n.z * inward;
                c.vel.y = 0;
                c._shimmyDir = Math.sign(lat) || c._shimmyDir || 1;
            },
            next(c, cmd) {
                if (!c.grounded) return "fall";
                const want = PlatformerController.desiredDirection(cmd), n = c.wallContact, w = c.cfg.wall;
                if (c._wrap) return null;
                if (c.jumpBuffer > 0) return "jump";
                // concave corner: we ran into a second wall while sliding
                if (c.wallNormal) {
                    const h = Math.hypot(c.wallNormal.x, c.wallNormal.z);
                    if (h > 0.5) {
                        const nx = c.wallNormal.x / h, nz = c.wallNormal.z / h;
                        if (nx * n.x + nz * n.z < 0.5) { c.wallContact = { x: nx, z: nz }; return null; }
                    }
                }
                const wall = c.probeWall(-n.x, -n.z, 0.25);
                if (wall) { c.wallContact = { x: wall.nx, z: wall.nz }; }
                else {
                    // lost the wall: a convex corner? look for the face just around it
                    const td = { x: -n.z * (c._shimmyDir || 1), z: n.x * (c._shimmyDir || 1) };
                    const wrap = c.findWrap(n.x, n.z, td.x, td.z, c.pos.y + c.cfg.body.height * 0.5);
                    if (wrap) { c._wrap = wrap; return null; }
                    return "ground";
                }
                if (PlatformerWallActions.keepGoing(c, cmd)) return null;             // still holding the shimmy
                if (want.mag < 0.3 || -(want.x * n.x + want.z * n.z) < 0.15) return "ground";
                if (Math.abs(PlatformerWallActions.lateral(n, want)) < Math.sin((c.cfg.wall.pushAngleDeg - c.cfg.wall.pushHysteresisDeg) * Math.PI / 180) * Math.max(0.3, want.mag)) return "wallPush";
                return null;
            }
        });
    }

    // ---------------------------------------------------------------- ledge corners
    // Going round a convex corner while hanging: from the end of face A (where we are) to the start of face B (`to`), along a
    // circular arc about the corner's vertical edge, turning to face B as we go. Worked out in the ledge body's local space so
    // it rides along with a moving / spinning platform. Duration = arc length / shimmy speed.
    static startCorner(c, from, to) {
        const b = to.body && !to.body.is_static ? to.body : null, h = c.cfg.ledge.hangDrop;
        const L = (x, y, z) => (b ? c.toLocal(b, x, y, z) : { x, y, z });
        const Ld = (x, z) => (b ? PlatformerController._rot(b.rotation, x, 0, z, true) : { x, y: 0, z });
        const P0 = { x: c.pos.x, z: c.pos.z }, P1 = { x: to.hang.x, z: to.hang.z }, nA = { x: from.nx, z: from.nz }, nB = { x: to.nx, z: to.nz };
        // corner edge C: P0 = C + nA * a, P1 = C + nB * b (horizontal)
        const d = { x: P1.x - P0.x, z: P1.z - P0.z };
        const aRaw = -(d.x * nA.x + d.z * nA.z), bRaw = d.x * nB.x + d.z * nB.z;
        const inside = aRaw < 0.02 || bRaw < 0.02;                            // an inside corner: no arc, just blend across
        const a = Math.max(0.05, aRaw), bb = Math.max(0.05, bRaw);
        const C = { x: P0.x - nA.x * a, z: P0.z - nA.z * a };
        const turn = Math.abs(PlatformerController.angleDiff(Math.atan2(nA.x, nA.z), Math.atan2(nB.x, nB.z)));
        const len = turn * (a + bb) / 2;
        c._corner = {
            body: b, t: 0, dur: inside ? 0.18 : Math.max(0.15, len / Math.max(0.5, c.cfg.ledge.shimmySpeed)), inside,
            P0: L(P0.x, 0, P0.z), P1: L(P1.x, 0, P1.z),
            C: L(C.x, 0, C.z), nA: Ld(nA.x, nA.z), nB: Ld(nB.x, nB.z), a, b: bb,
            yA: from.ledgeY - h, yB: to.ledgeY - h,
            extA: from.ext, extB: to.ext, to
        };
        PlatformerWallActions.cornerStep(c, 0);
    }
    // The ledge's facing in its body's frame, so a ledge we keep without re-finding (blocked at a hub) turns with the body.
    static keepLocal(c) {
        const b = c.attachBody, ld = c.ledge;
        c._ledgeLocalN = b ? PlatformerController._rot(b.rotation, ld.nx, 0, ld.nz, true) : null;
    }
    static turnWithBody(c) {
        const b = c.attachBody, n = c._ledgeLocalN;
        if (!b || !n) return;
        const w = PlatformerController._rot(b.rotation, n.x, 0, n.z, false), h = Math.hypot(w.x, w.z) || 1;
        c.ledge = { ...c.ledge, nx: w.x / h, nz: w.z / h };
    }
    static cornerStep(c, dt) {
        const k = c._corner, b = k.body;
        k.t = Math.min(1, k.t + dt / k.dur);
        const s = k.t * k.t * (3 - 2 * k.t);                                // ease in and out
        // direction from the corner edge: rotate nA toward nB
        const aA = Math.atan2(k.nA.x, k.nA.z), aB = Math.atan2(k.nB.x, k.nB.z), ang = aA + PlatformerController.angleDiff(aA, aB) * s;
        const r = k.a + (k.b - k.a) * s, nl = { x: Math.sin(ang), z: Math.cos(ang) };
        let wx = k.C.x + nl.x * r, wz = k.C.z + nl.z * r, nx = nl.x, nz = nl.z, wy = k.yA + (k.yB - k.yA) * s;
        if (k.inside) { wx = k.P0.x + (k.P1.x - k.P0.x) * s; wz = k.P0.z + (k.P1.z - k.P0.z) * s; }
        if (b) {
            const W = c.toWorld(b, { x: wx, y: 0, z: wz }), n = PlatformerController._rot(b.rotation, nl.x, 0, nl.z, false);
            wx = W.x; wz = W.z; nx = n.x; nz = n.z;                         // height: the carry already moves us with the body
        }
        const hn = Math.hypot(nx, nz) || 1; nx /= hn; nz /= hn;
        c.pos.x = wx; c.pos.z = wz; if (!b) c.pos.y = wy;
        c.vel.set(0, 0, 0);
        c.yaw = Math.atan2(-nx, -nz);
        const ext = k.extA + (k.extB - k.extA) * s, sq = c.wallMinExtent(), extra = Math.max(0, ext - sq);
        c.visualOffset = { x: -nx * extra, z: -nz * extra };
        // a ledge record for everything that reads it while we swing (hands, camera)
        c.ledge = { ...k.to, nx, nz, ext, hang: { x: wx, z: wz }, ledgeY: c.pos.y + c.cfg.ledge.hangDrop };
        c.hanging = { lat: c._shimmyDir || 1 };
        if (k.t >= 1) {
            c._corner = null;
            const f = c.findLedge(-nx, -nz);                                  // arrive: settle on the real ledge of face B
            if (f) {
                // where the body is DRAWN now (collider + offset), and where it will be drawn on face B: ease over the gap
                const vo = c.visualOffset || { x: 0, z: 0 }, ox = c.pos.x + vo.x, oz = c.pos.z + vo.z;
                c.ledge = f; c.pos.x = f.hang.x; c.pos.z = f.hang.z; c.pos.y = f.ledgeY - c.cfg.ledge.hangDrop; if (f.body && !f.body.is_static) c.attachBody = f.body;
                const sq = c.wallMinExtent(), ex = Math.max(0, f.ext - sq);
                c._settle = { x: ox - (c.pos.x - f.nx * ex), z: oz - (c.pos.z - f.nz * ex) };
                PlatformerWallActions.keepLocal(c);
            }
        }
    }

    // ---------------------------------------------------------------- ledges
    static registerLedge(reg) {
        const L = (c) => c.cfg.ledge;

        reg.register("ledgeHang", {
            staysInWater: true,     // carries on in deep water (no automatic switch to swimming)
            camera: "hang",                                           // the camera context while in this action
            enter(c) {
                const ld = c._pendingLedge; c._pendingLedge = null;
                c.ledge = ld;
                c.attachBody = ld.body && !ld.body.is_static ? ld.body : null;
                c.pos.set(ld.hang.x, ld.ledgeY - L(c).hangDrop, ld.hang.z);
                c.vel.set(0, 0, 0); c.fwdSpeed = 0;
                c.grounded = false; c.groundBody = null;
                c.yaw = Math.atan2(-ld.nx, -ld.nz);
                c._shimmyAccum = 0; c._holdStick = null; c._corner = null;
                PlatformerWallActions.keepLocal(c);
                c.emit("ledgeGrab", {});
            },
            exit(c) { c.attachBody = null; c.visualOffset = null; c._corner = null; c._settle = null; },
            update(c, cmd, dt) {
                if (c._corner) { PlatformerWallActions.cornerStep(c, dt); return; }
                const ld = c.ledge, want = PlatformerController.desiredDirection(cmd);
                // The collider is an axis-aligned box: against a wall that isn't axis-aligned its corner keeps us further out
                // (up to ~40%). Draw the body at the square-on distance so it hugs the wall at every angle, e.g. on a spinner.
                { const sq = c.wallMinExtent(), extra = Math.max(0, ld.ext - sq); c.visualOffset = { x: -ld.nx * extra, z: -ld.nz * extra }; }
                if (c._settle) {                                                   // after a corner: ease out the last small correction
                    c.visualOffset.x += c._settle.x; c.visualOffset.z += c._settle.z;
                    const k = Math.exp(-dt / 0.06); c._settle.x *= k; c._settle.z *= k;
                    if (Math.hypot(c._settle.x, c._settle.z) < 0.002) c._settle = null;
                }
                c.yaw = Math.atan2(-ld.nx, -ld.nz);
                // sideways input along the ledge
                const lat = PlatformerWallActions.shimmyInput(c, cmd, { x: ld.nx, z: ld.nz });
                c.vel.set(0, 0, 0);
                c.hanging = { lat };
                c._shimmyStep = null;
                if (Math.abs(lat) > 0.2) {
                    const tx = -ld.nz, tz = ld.nx, sp = L(c).shimmySpeed * Math.sign(lat) * Math.min(1, Math.abs(lat));
                    const mx = tx * sp * dt, mz = tz * sp * dt;
                    c.pos.x += mx; c.pos.z += mz;
                    c._shimmyStep = { x: mx, z: mz };                       // undone if it took us past the end of the ledge
                    c._shimmyDir = Math.sign(lat);
                }
            },
            next(c, cmd) {
                if (c._corner) return null;                                 // swinging round a corner: committed until it's done
                const ld = c.ledge, want = PlatformerController.desiredDirection(cmd);
                // keep the ledge fresh: follows curved walls and updates the grab height. A ledge that is suddenly at another
                // height is a different ledge (the bar of a spinner running into its taller hub): treat that as the end.
                const same = (q) => q && Math.abs(q.ledgeY - ld.ledgeY) <= L(c).maxStepWhileHanging;
                let f = c.findLedge(-ld.nx, -ld.nz);
                if (!same(f)) f = null;
                if (!f && Math.abs(c.hanging.lat) > 0.2) {
                    // went past the end moving sideways: a convex corner? go round it onto the next face
                    const dir = c._shimmyDir || 1, tdx = -ld.nz * dir, tdz = ld.nx * dir;
                    // probe just under the lip first: thin ledges (a gondola floor is 0.3 m) have no face 0.3 m down
                    const w = c.findWrap(ld.nx, ld.nz, tdx, tdz, ld.ledgeY - 0.06) || c.findWrap(ld.nx, ld.nz, tdx, tdz, ld.ledgeY - 0.3);
                    if (w) {
                        const sx = c.pos.x, sz = c.pos.z;
                        c.pos.x = w.x; c.pos.z = w.z;
                        let f2 = c.findLedge(-w.nx, -w.nz);
                        if (!same(f2)) f2 = null;
                        c.pos.x = sx; c.pos.z = sz;
                        // found the next face: swing round to it over a short arc instead of jumping there
                        if (f2) { PlatformerWallActions.startCorner(c, ld, f2); return null; }
                    }
                }
                if (f && Math.abs(PlatformerController.angleDiff(Math.atan2(ld.nx, ld.nz), Math.atan2(f.nx, f.nz))) > 0.5) {
                    PlatformerWallActions.startCorner(c, ld, f);                   // an inside corner: swing round it too
                    return null;
                }
                if (f) {
                    c.ledge = f;
                    if (f.body && !f.body.is_static) c.attachBody = f.body;
                    c.pos.x = f.hang.x; c.pos.z = f.hang.z; c.pos.y = f.ledgeY - L(c).hangDrop;
                    PlatformerWallActions.keepLocal(c);
                } else if (c._shimmyStep) {
                    // end of the ledge, or blocked (a spinner's hub): undo this tick's sideways step and stay on the ledge we
                    // were on. We are carried with its body, so it can't leave us hanging in the air; on a body that turns,
                    // the ledge's facing turns with it.
                    c.pos.x -= c._shimmyStep.x; c.pos.z -= c._shimmyStep.z;
                    const back = c.findLedge(-ld.nx, -ld.nz);
                    if (same(back)) { c.ledge = back; c.pos.x = back.hang.x; c.pos.z = back.hang.z; c.pos.y = back.ledgeY - L(c).hangDrop; PlatformerWallActions.keepLocal(c); }
                    else PlatformerWallActions.turnWithBody(c);
                } else {
                    c._dropTime = c.time;                                  // the ledge is gone
                    return "fall";
                }
                if (c.jumpBuffer > 0 && c.can("mantle") && c.ledge.stand) { c.jumpBuffer = 0; return "mantle"; }
                // drop: stick away from the wall, or crouch
                if (cmd.crouch || (!PlatformerWallActions.keepGoing(c, cmd) && want.mag > 0.5 && want.x * c.ledge.nx + want.z * c.ledge.nz > 0.6)) {
                    c._dropTime = c.time;
                    c.vel.set(c.ledge.nx * 1.0, 0, c.ledge.nz * 1.0);
                    return "fall";
                }
                return null;
            }
        });

        reg.register("mantle", {
            staysInWater: true,     // carries on in deep water (no automatic switch to swimming)
            camera: "hang",                                           // the camera context while in this action
            enter(c) {
                const ld = c.ledge, b = ld.body && !ld.body.is_static ? ld.body : null;
                c._mantleBody = b;
                // endpoints are kept in the ledge body's local space so a moving platform carries us through the climb
                const sx = c.pos.x, sy = c.pos.y, sz = c.pos.z;
                const ex = ld.stand.x, ey = ld.stand.y, ez = ld.stand.z;
                c._mS = b ? c.toLocal(b, sx, sy, sz) : { x: sx, y: sy, z: sz };
                c._mE = b ? c.toLocal(b, ex, ey, ez) : { x: ex, y: ey, z: ez };
                c._mRise = { x: sx, y: ey, z: sz };
                c._mRiseL = b ? c.toLocal(b, sx, ey, sz) : c._mRise;
                c.vel.set(0, 0, 0);
                c.emit("mantle", {});
            },
            exit(c) { c.attachBody = null; c._mantleBody = null; },
            update(c, cmd, dt) {
                const T = L(c).mantleTime, u = Math.min(1, c.actionTime / T);
                const rise = 0.6, ease = (t) => t * t * (3 - 2 * t);
                const S = c._mS, R = c._mRiseL, E = c._mE;
                const p = u < rise ? { t: ease(u / rise), a: S, b: R } : { t: ease((u - rise) / (1 - rise)), a: R, b: E };
                const l = { x: p.a.x + (p.b.x - p.a.x) * p.t, y: p.a.y + (p.b.y - p.a.y) * p.t, z: p.a.z + (p.b.z - p.a.z) * p.t };
                const w = c._mantleBody ? c.toWorld(c._mantleBody, l) : l;
                c.pos.set(w.x, w.y, w.z);
                c.vel.set(0, 0, 0);
            },
            next(c) {
                if (c.actionTime >= L(c).mantleTime) {
                    c.grounded = true; c.groundBody = c._mantleBody || c.groundBody;
                    c.groundNormal.set(0, 1, 0);
                    c.coyote = c.cfg.jump.coyoteTime;
                    return "ground";
                }
                return null;
            }
        });
    }

    // ---------------------------------------------------------------- steep slope slide
    static registerSteep(reg) {
        reg.register("steepSlide", {
            enter(c) { c._steepLost = 0; c.emit("steepSlide", {}); },
            update(c, cmd, dt) {
                const s = c.cfg.steep, n = c.steepNormal || c._lastSteep;
                if (c.steepNormal) c._lastSteep = c.steepNormal;
                if (n) {
                    // gravity along the slope: the move-and-slide projects us onto it, this adds the downhill push
                    const h = Math.hypot(n.x, n.z) || 1;
                    c.vel.x += n.x / h * s.accel * dt; c.vel.z += n.z / h * s.accel * dt;
                }
                const sp = Math.hypot(c.vel.x, c.vel.z);
                if (sp > s.maxSpeed) { c.vel.x *= s.maxSpeed / sp; c.vel.z *= s.maxSpeed / sp; }
                const want = PlatformerController.desiredDirection(cmd);
                if (want.mag > 0.1) { c.vel.x += want.x * s.steerAccel * dt; c.vel.z += want.z * s.steerAccel * dt; }
                c.fwdSpeed = Math.hypot(c.vel.x, c.vel.z);
                if (c.fwdSpeed > 0.3) c.yaw = Math.atan2(c.vel.x, c.vel.z);
                c.applyGravity(dt);
            },
            next(c, cmd) {
                if (c.grounded) return "ground";
                const climb = PlatformerClimbActions.airGrab(c, cmd);     // a climbable slope: hold on instead of sliding
                if (climb) return climb;
                if (c.jumpBuffer > 0) return "steepJump";
                if (c.steepNormal) c._steepLost = 0;
                else if ((c._steepLost += c.dt) > c.cfg.steep.loseTime) return "fall";
                if (PlatformerBasicActions.canStartGroundPound(c, cmd)) return "groundPound";
                return null;
            }
        });
    }
}
