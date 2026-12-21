// actionengine/character/platformer/core/actions_swim.js — swimming.
//
// A water volume is any body tagged `obj.body.tags = { water: true }` (level = the top of its bounds, or tags.level).
// Give it `collisionMask: 0` so physics props pass through it; the character ignores it automatically.
//
//   swimSurface   floating with the chest at the water line; swims on the surface, strokes camera-relative
//   swimDive      underwater: jump = up, crouch = down (or tank-style pitch/yaw steering: cfg.swim.control = "tank")
//   waterJump     hop out of the water (grabs ledges on the way, like any air action)
//
// Breath drains while the head is under; at zero it emits "drown" events once per cfg.swim.drownInterval for the
// game to handle (damage, respawn...). Splash events fire on entering and leaving the water.

class PlatformerSwimActions {
    static register(reg) {
        PlatformerSwimActions.registerSurface(reg);
        PlatformerSwimActions.registerDive(reg);
        PlatformerSwimActions.registerExit(reg);
    }

    // Should we be swimming? (checked from the ground and air actions)
    static enterCheck(c) {
        if (!c.can("swim") || !c.water) return null;
        if (c.water.depth < c.cfg.swim.enterDepth) return null;
        if (c.time - (c._swimExitTime || -9) < c.cfg.swim.reenterDelay) return null;           // not straight back in after hopping out
        return c.water.headUnder ? "swimDive" : "swimSurface";
    }

    static _splash(c, kind) {
        c.emit("splash", { kind, speed: Math.abs(c.vel.y), x: c.pos.x, z: c.pos.z, level: c.water ? c.water.level : c.pos.y });
    }

    static _enterWater(c) {
        const from = c.prevActionName || "";
        if (from === "swimSurface" || from === "swimDive") return;
        PlatformerSwimActions._splash(c, "enter");
        c.vel.y *= 0.4;
        c.fwdSpeed = Math.hypot(c.vel.x, c.vel.z);
        c.setCrouch(false);
    }

    static _breath(c, dt, headUnder) {
        const s = c.cfg.swim;
        if (headUnder) {
            c.breath = Math.max(0, c.breath - dt);
            if (c.breath <= 0) {
                c._drownTimer = (c._drownTimer || 0) - dt;
                if (c._drownTimer <= 0) { c.emit("drown", {}); c._drownTimer = s.drownInterval; }
            }
        } else {
            c.breath = Math.min(s.breath, c.breath + s.breathRefill * dt);
            c._drownTimer = 0;
        }
    }

    static _leave(c) {
        c._swimExitTime = c.time;
        if (c.water === null || c.water === undefined) PlatformerSwimActions._splash(c, "exit");
        return c.grounded ? "ground" : "fall";
    }

    // ---------------------------------------------------------------- surface
    static registerSurface(reg) {
        reg.register("swimSurface", {
            staysInWater: true,     // carries on in deep water (no automatic switch to swimming)
            enter(c) { PlatformerSwimActions._enterWater(c); c._swimStrokeT = 0; },
            update(c, cmd, dt) {
                const s = c.cfg.swim, want = PlatformerController.desiredDirection(cmd);
                const top = want.mag * (cmd.run ? s.surfaceRunSpeed : s.surfaceSpeed);
                if (want.mag > 0.05) {
                    c.yaw = PlatformerController.turnToward(c.yaw, want.yaw, s.turnRate * dt);
                    if (c.fwdSpeed < top) c.fwdSpeed = Math.min(top, c.fwdSpeed + s.surfaceAccel * dt);
                    else c.fwdSpeed = Math.max(top, c.fwdSpeed - s.drag * dt);
                    c._swimStrokeT += dt;
                    if (c._swimStrokeT > s.strokeInterval) { c._swimStrokeT = 0; c.emit("swimStroke", { surface: true }); }
                } else {
                    c.fwdSpeed = Math.max(0, c.fwdSpeed - s.drag * dt);
                }
                c.vel.x = Math.sin(c.yaw) * c.fwdSpeed;
                c.vel.z = Math.cos(c.yaw) * c.fwdSpeed;
                // buoyancy: a spring that floats the chest at the water line
                if (c.water) {
                    const yT = c.water.level - s.floatDepth;
                    const vy = Math.max(-s.maxBuoyVel, Math.min(s.maxBuoyVel, (yT - c.pos.y) * s.buoyancy));
                    c.vel.y += (vy - c.vel.y) * Math.min(1, 10 * dt);
                }
                PlatformerSwimActions._breath(c, dt, false);
            },
            next(c, cmd) {
                const s = c.cfg.swim;
                if (!c.water || c.water.depth < s.exitDepth) return PlatformerSwimActions._leave(c);
                const want = PlatformerController.desiredDirection(cmd);
                if (want.mag > 0.3) {
                    const lg = PlatformerWallActions.ledgeCheck(c, { x: want.x, z: want.z });
                    if (lg) { c.vel.y = 0; return lg; }                   // swim up to the edge and climb out
                }
                if (cmd.crouchPressed) { c.vel.y = -s.diveSpeed; return "swimDive"; }
                if (c.jumpBuffer > 0) return "waterJump";
                return null;
            }
        });
    }

    // ---------------------------------------------------------------- underwater
    static registerDive(reg) {
        reg.register("swimDive", {
            staysInWater: true,     // carries on in deep water (no automatic switch to swimming)
            enter(c) {
                PlatformerSwimActions._enterWater(c);
                c.pitch = 0; c._stroke = 0; c._swimStrokeT = 0;
            },
            update(c, cmd, dt) {
                const s = c.cfg.swim;
                if (s.control === "tank") PlatformerSwimActions._tank(c, cmd, dt);
                else PlatformerSwimActions._cameraRelative(c, cmd, dt);
                PlatformerSwimActions._breath(c, dt, c.water ? c.water.headUnder : false);
            },
            next(c, cmd) {
                const s = c.cfg.swim;
                if (!c.water || c.water.depth < s.exitDepth) return PlatformerSwimActions._leave(c);
                if (!c.water.headUnder && c.vel.y >= -0.3 && !cmd.crouch) return "swimSurface";
                return null;
            }
        });
    }

    static _cameraRelative(c, cmd, dt) {
        const s = c.cfg.swim, want = PlatformerController.desiredDirection(cmd);
        const top = want.mag * s.underSpeed * (cmd.run ? s.underRunMult : 1);
        if (want.mag > 0.05) {
            c.yaw = PlatformerController.turnToward(c.yaw, want.yaw, s.turnRate * dt);
            if (c.fwdSpeed < top) c.fwdSpeed = Math.min(top, c.fwdSpeed + s.underAccel * dt);
            else c.fwdSpeed = Math.max(top, c.fwdSpeed - s.drag * dt);
            c._swimStrokeT += dt;
            if (c._swimStrokeT > s.diveStrokeInterval) { c._swimStrokeT = 0; c.emit("swimStroke", { surface: false }); }
        } else c.fwdSpeed = Math.max(0, c.fwdSpeed - s.drag * dt);
        c.vel.x = Math.sin(c.yaw) * c.fwdSpeed;
        c.vel.z = Math.cos(c.yaw) * c.fwdSpeed;
        const goal = cmd.jumpHeld ? s.verticalSpeed : (cmd.crouch ? -s.verticalSpeed : -s.sink);
        c.vel.y += (goal - c.vel.y) * Math.min(1, s.vertAccel * dt);
    }

    // Tank-style: stick left/right turns, stick forward/back pitches, jump strokes you forward.
    static _tank(c, cmd, dt) {
        const s = c.cfg.swim;
        c.yaw -= cmd.moveX * s.yawRate * dt;
        c.pitch = Math.max(-s.maxPitch, Math.min(s.maxPitch, c.pitch + cmd.moveY * s.pitchRate * dt * (s.invertPitch ? -1 : 1)));
        if (Math.abs(cmd.moveY) < 0.1) c.pitch *= Math.max(0, 1 - 1.5 * dt);   // levels out when released
        if (cmd.jumpPressed) { c._stroke = s.strokeBoost; c.emit("swimStroke", { surface: false }); }
        c._stroke = Math.max(0, c._stroke - s.strokeDecay * dt);
        const speed = s.underSpeed * Math.min(1, Math.hypot(cmd.moveX, cmd.moveY) + 0.3) + c._stroke;
        c.vel.x = Math.sin(c.yaw) * Math.cos(c.pitch) * speed;
        c.vel.z = Math.cos(c.yaw) * Math.cos(c.pitch) * speed;
        c.vel.y = -Math.sin(c.pitch) * speed - s.sink * (1 - Math.abs(cmd.moveY));
        c.fwdSpeed = Math.hypot(c.vel.x, c.vel.z);
    }

    // ---------------------------------------------------------------- hop out
    static registerExit(reg) {
        reg.register("waterJump", {
            staysInWater: true,     // carries on in deep water (no automatic switch to swimming)
            enter(c) {
                const s = c.cfg.swim;
                c.vel.y = c.heightToSpeed(s.exitJumpHeight);
                c.vel.x = Math.sin(c.yaw) * s.exitJumpSpeed; c.vel.z = Math.cos(c.yaw) * s.exitJumpSpeed;
                c.fwdSpeed = s.exitJumpSpeed;
                c.jumpBuffer = 0; c.coyote = 0; c._jumpCut = true;
                c._swimExitTime = c.time;
                PlatformerSwimActions._splash(c, "exit");
                c.emit("jump", { kind: "waterJump" });
            },
            update(c, cmd, dt) {
                PlatformerBasicActions.airSteer(c, cmd, dt);
                c.applyGravity(dt);
            },
            next(c, cmd) {
                if (c.grounded) return "ground";
                if (c.actionTime < c.cfg.swim.waterJumpChecksAfter) return null;
                return PlatformerWallActions.airChecks(c, cmd);
            }
        });
    }
}
