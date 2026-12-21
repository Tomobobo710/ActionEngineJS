// actionengine/character/platformer/core/actions_basic.js — ground and jump actions.
//
//   ground      idle / walk / run
//   skid        hard braking when you push against your motion
//   crouch      crouched; crawls when the stick is held
//   jump, doubleJump, tripleJump, sideFlip, backflip, longJump, cartwheel      (air actions)
//   fall        airborne, no jump in progress
//   groundPound, groundPoundLand
//
// Every action is { enter, update, next, exit } (see controller.js). A game can replace any of them with
// controller.actions.register(name, def), or switch one off with cfg.abilities.<name> = false.

class PlatformerBasicActions {
    static register(reg) {
        PlatformerBasicActions.registerGround(reg);
        PlatformerBasicActions.registerSkidCrouch(reg);
        PlatformerBasicActions.registerCrouchSlide(reg);
        PlatformerBasicActions.registerAirJumps(reg);
        PlatformerBasicActions.registerFallAndPound(reg);
    }

    // ---------------------------------------------------------------- helpers
    static isReversing(c, want) {
        const g = c.cfg.ground;
        if (want.mag < 0.5 || c.fwdSpeed < g.skidMinSpeed) return false;
        return Math.abs(PlatformerController.angleDiff(c.yaw, want.yaw)) > g.skidAngleDeg * Math.PI / 180;
    }

    // Which jump does a buffered jump press on the ground become?
    static groundJumpAction(c, cmd, want) {
        const j = c.cfg.jump;
        if (c.ranged && c.ranged.out) return "jump";                     // weapon out: only the plain jump (it keeps the weapon)
        if (c.holding) return c.holding.heavy ? null : "jump";           // carrying: light, only the plain jump; heavy, none
        if (want.mag > 0.5 && c.can("sideFlip") && c.fwdSpeed < c.cfg.ground.skidMinSpeed &&
            Math.abs(PlatformerController.angleDiff(c.yaw, want.yaw)) > j.sideFlip.angleDeg * Math.PI / 180) return "sideFlip";
        if (c.sinceLand < j.chainWindow && c.fwdSpeed > 2.0) {
            if (c.chainCount === 1 && c.can("doubleJump")) return "doubleJump";
            if (c.chainCount === 2 && c.can("tripleJump") && c.fwdSpeed >= j.tripleMinSpeed) return "tripleJump";
        }
        return "jump";
    }

    // Steer horizontal velocity toward the stick; drag when there is no stick.
    static airSteer(c, cmd, dt, accel, maxSpeed, turn = true) {
        const a = c.cfg.air;
        accel = accel === undefined ? a.accel : accel;
        maxSpeed = maxSpeed === undefined ? a.maxSpeed : maxSpeed;
        const want = PlatformerController.desiredDirection(cmd);
        if (want.mag > 0.05) {
            const wx = want.x * want.mag * maxSpeed, wz = want.z * want.mag * maxSpeed;
            let dx = wx - c.vel.x, dz = wz - c.vel.z;
            const len = Math.sqrt(dx * dx + dz * dz), step = accel * dt;
            if (len > step) { dx *= step / len; dz *= step / len; }
            c.vel.x += dx; c.vel.z += dz;
            if (turn && a.canTurn && !c.aiming) c.yaw = PlatformerController.turnToward(c.yaw, want.yaw, a.turnRate * dt);
        } else {
            const k = Math.max(0, 1 - a.drag * dt);
            c.vel.x *= k; c.vel.z *= k;
        }
        if (c.aiming) c.yaw = PlatformerController.turnToward(c.yaw, PlatformerRanged.aimYaw(cmd), c.cfg.ranged.aimTurnRate * dt);   // aiming: face where you aim
        c.fwdSpeed = Math.sqrt(c.vel.x * c.vel.x + c.vel.z * c.vel.z);
    }

    static canStartGroundPound(c, cmd) {
        return cmd.crouchPressed && c.can("groundPound") &&
            c.heightAboveGround(c.cfg.groundPound.minHeight + 0.05) === Infinity;
    }

    // ---------------------------------------------------------------- ground
    static registerGround(reg) {
        reg.register("ground", {
            canAim: true, canCarry: true, canCarryHeavy: true,
            enter(c) { c.fwdSpeed = Math.max(0, c.vel.x * Math.sin(c.yaw) + c.vel.z * Math.cos(c.yaw)); },
            update(c, cmd, dt) {
                const g = c.cfg.ground;
                const want = PlatformerController.desiredDirection(cmd);
                let top = (cmd.run ? g.runSpeed : g.walkSpeed) * (c.groundSpeed !== undefined ? c.groundSpeed : 1);
                if (c.water && c.water.depth > c.cfg.swim.wadeDepth) top *= c.cfg.swim.wadeSpeedMult;   // wading
                if (c.holding) top *= c.holding.heavy ? c.cfg.carry.heavySpeed : c.cfg.carry.lightSpeed;   // carrying
                if (c.blocking) { const b = c.weapon.offHand.blockSpeed; top *= b !== undefined ? b : 0.5; }   // shield up
                const target = want.mag * top;

                if (c.aiming) {
                    // aiming: face where the camera looks and walk any way without turning (strafe)
                    const k = c.cfg.ranged, aimTop = Math.min(top, k.aimMoveSpeed), yaw = PlatformerRanged.aimYaw(cmd);
                    c.yaw = PlatformerController.turnToward(c.yaw, yaw, k.aimTurnRate * dt);
                    const tx = want.x * want.mag * aimTop, tz = want.z * want.mag * aimTop, a = (want.mag > 0.05 ? g.accel : g.stopFriction) * dt;
                    let ex = tx - c.vel.x, ez = tz - c.vel.z; const el = Math.hypot(ex, ez);
                    if (el > a) { ex *= a / el; ez *= a / el; }
                    c.vel.x += ex; c.vel.z += ez; c.vel.y = 0;
                    c.fwdSpeed = Math.hypot(c.vel.x, c.vel.z);
                    if (c.sinceLand > c.cfg.jump.chainWindow) c.chainCount = 0;
                    return;
                }
                if (c.groundSlip > 0) {
                    // ice: velocity keeps its own direction and only slowly bends toward the stick; facing turns freely
                    const k = 1 - 0.9 * c.groundSlip, a = g.accel * k * dt;
                    let ex = want.x * target - c.vel.x, ez = want.z * target - c.vel.z; const el = Math.hypot(ex, ez);
                    if (el > a) { ex *= a / el; ez *= a / el; }
                    c.vel.x += ex; c.vel.z += ez; c.vel.y = 0;
                    if (want.mag > 0.05) c.yaw = PlatformerController.turnToward(c.yaw, want.yaw, g.turnRateSlow * dt);
                    c.fwdSpeed = Math.hypot(c.vel.x, c.vel.z);
                    if (c.sinceLand > c.cfg.jump.chainWindow) c.chainCount = 0;
                    return;
                }
                if (want.mag > 0.05) {
                    const t = Math.min(1, c.fwdSpeed / g.runSpeed);
                    c.yaw = PlatformerController.turnToward(c.yaw, want.yaw, (g.turnRateSlow + (g.turnRateFast - g.turnRateSlow) * t) * dt);
                    if (c.fwdSpeed < target) c.fwdSpeed = Math.min(target, c.fwdSpeed + g.accel * dt);
                    else c.fwdSpeed = Math.max(target, c.fwdSpeed - g.decel * dt);
                } else {
                    c.fwdSpeed = Math.max(0, c.fwdSpeed - g.stopFriction * dt);
                }
                c.vel.x = Math.sin(c.yaw) * c.fwdSpeed;
                c.vel.z = Math.cos(c.yaw) * c.fwdSpeed;
                c.vel.y = 0;
                if (c.sinceLand > c.cfg.jump.chainWindow) c.chainCount = 0;
            },
            next(c, cmd) {
                if (!c.grounded && !c.holding && PlatformerClimbActions.climbOnCheck(c)) return "climbOn";   // walked slowly off the top of a climbable face: onto it
                if (!c.grounded && !c.holding && c.climbDownCheck()) return "ledgeHang";   // walked slowly off a tall edge: hang from it
                if (!c.grounded && c.coyote <= 0) return "fall";
                const want = PlatformerController.desiredDirection(cmd);
                const sw = PlatformerSwimActions.enterCheck(c);
                if (sw) return sw;
                if (c.jumpBuffer > 0 && (c.grounded || c.coyote > 0)) { const j = PlatformerBasicActions.groundJumpAction(c, cmd, want); if (j) return j; }
                // attack: swing the melee weapon, throw what we carry, pick up what's in front, or attack
                if (c.grounded && c.attackBuffer > 0) { const a = PlatformerMelee.attack(c) || PlatformerCarrying.groundAttack(c) || PlatformerAttackActions.groundAttack(c); if (a) { c.attackBuffer = 0; return a; } }
                // carrying, crouch standing still (or with something heavy) puts it down; moving, the crouch slide drops it
                if (c.grounded && c.holding && cmd.crouchPressed && (c.holding.heavy || c.fwdSpeed <= 1.0)) return "putDown";
                // crouch while moving: a crouch slide; standing still: just crouch
                if (c.grounded && cmd.crouch && c.can("crouch") && !(c.holding && c.holding.heavy)) return c.fwdSpeed > 1.0 ? "crouchSlide" : "crouch";
                if (c.grounded && c.holding) return null;                   // carrying: no wall grabs, pushes or skids
                if (c.grounded) { const cl = PlatformerClimbActions.groundGrab(c, want); if (cl) return cl; }   // walking into a climbable face
                if (c.grounded && c.can("wallPush") && want.mag > 0.3 && c.fwdSpeed < c.cfg.wall.pushMaxSpeed) {
                    const wall = c.probeWall(want.x, want.z, c.cfg.wall.probeDist);
                    // a pushable prop isn't a wall: keep walking and it gets pushed
                    // a pushable prop isn't a wall (keep walking and it gets pushed), and neither is a step (keep walking and you step up)
                    const touching = wall && wall.dist < 0.08 && -(wall.nx * want.x + wall.nz * want.z) > c.cfg.wall.pushEnterDot;
                    c._pushHold = touching ? (c._pushHold || 0) + 1 / 60 : 0;
                    if (touching && c._pushHold > c.cfg.wall.pushDelay && !(c.can("pushProps") && PlatformerController.pushableBody(wall.body, c.cfg, c.tagsOf(wall.body))) && !c.stepAhead(want.x, want.z)) { c.wallContact = { x: wall.nx, z: wall.nz }; return "wallPush"; }
                }
                if (c.grounded && !c.aiming && c.can("skid") && PlatformerBasicActions.isReversing(c, want)) return "skid";
                return null;
            }
        });
    }

    // ---------------------------------------------------------------- skid + crouch/crawl
    static registerSkidCrouch(reg) {
        reg.register("skid", {
            enter(c) { c.emit("skid", {}); },
            update(c, cmd, dt) {
                c.fwdSpeed = Math.max(0, c.fwdSpeed - c.cfg.ground.skidDecel * PlatformerAttackActions.slipStop(c) * dt);   // longer on ice
                c.vel.x = Math.sin(c.yaw) * c.fwdSpeed;
                c.vel.z = Math.cos(c.yaw) * c.fwdSpeed;
                c.vel.y = 0;
            },
            next(c, cmd) {
                if (!c.grounded) return "fall";
                if (c.jumpBuffer > 0 && c.can("sideFlip")) return "sideFlip";        // jumping out of a skid is the side flip
                if (c.jumpBuffer > 0 && c.can("cartwheel")) return "cartwheel";
                if (c.fwdSpeed < 0.6) return "ground";
                return null;
            }
        });

        reg.register("crouch", {
            canAim: true,
            enter(c) { c.setCrouch(true); c.crawling = false; },
            exit(c) { c.setCrouch(false); c.crawling = false; },          // (left set, it switched foot placement off after standing up)
            update(c, cmd, dt) {
                const g = c.cfg.ground;
                const want = PlatformerController.desiredDirection(cmd);
                c.crawling = want.mag > 0.1 && c.can("crouch");
                if (c.crawling) {
                    c.yaw = PlatformerController.turnToward(c.yaw, want.yaw, g.turnRateSlow * dt);
                    const target = want.mag * g.crawlSpeed * (c.groundSpeed !== undefined ? c.groundSpeed : 1);
                    if (c.fwdSpeed < target) c.fwdSpeed = Math.min(target, c.fwdSpeed + g.accel * dt);
                    else c.fwdSpeed = Math.max(target, c.fwdSpeed - g.crouchDecel * dt);
                } else {
                    c.fwdSpeed = Math.max(0, c.fwdSpeed - g.crouchDecel * dt);
                }
                c.vel.x = Math.sin(c.yaw) * c.fwdSpeed;
                c.vel.z = Math.cos(c.yaw) * c.fwdSpeed;
                c.vel.y = 0;
            },
            next(c, cmd) {
                if (!c.grounded) return "fall";
                const want = PlatformerController.desiredDirection(cmd);
                if (c.attackBuffer > 0) { const a = PlatformerAttackActions.crouchAttack(c); if (a) { c.attackBuffer = 0; return a; } }
                // Crouching still, jump = backflip; crawling, jump = a plain jump.
                // The long jump only comes out of a crouch SLIDE (see crouchSlide).
                if (c.jumpBuffer > 0 && c.hasRoomToStand()) {
                    if (want.mag <= 0.3 && c.can("backflip") && !c.ranged.out) return "backflip";
                    return "jump";
                }
                if (!cmd.crouch && c.hasRoomToStand()) return "ground";
                return null;
            }
        });
    }

    // ---------------------------------------------------------------- crouch slide
    // Crouching while moving: a real slide (slope pull, friction, steering: PlatformerAttackActions.slide). In the first
    // second, a jump while still going over 2.8 m/s is a long jump; after that, or slower, it's a plain jump. Attack: slide
    // kick (fast enough) or the crouch attack. Stops on flat ground below 1.1 m/s, into a crouch (or standing, if let go).
    static registerCrouchSlide(reg) {
        reg.register("crouchSlide", {
            enter(c) { c.setCrouch(true); c.crawling = false; c._slideStopped = false; },
            exit(c) { c.setCrouch(false); },
            update(c, cmd, dt) { c._slideStopped = PlatformerAttackActions.slide(c, cmd, dt, c.cfg.crouchSlide.stopSpeed); },
            next(c, cmd) {
                const k = c.cfg.crouchSlide;
                if (!c.grounded) return c.coyote > 0 ? null : "fall";
                if (c.jumpBuffer > 0 && c.hasRoomToStand()) {
                    if (c.actionTime < k.longJumpWindow && c.fwdSpeed > k.longJumpMinSpeed && !c._slidingBack && c.can("longJump")) return "longJump";
                    return "jump";
                }
                if (c.attackBuffer > 0) { const a = PlatformerAttackActions.crouchAttack(c); if (a) { c.attackBuffer = 0; return a; } }
                if (c._slideStopped) return (cmd.crouch || !c.hasRoomToStand()) ? "crouch" : "ground";
                return null;
            }
        });
    }

    // ---------------------------------------------------------------- air jumps
    static registerAirJumps(reg) {
        const J = (name, p) => reg.register(name, {
            canAim: !!p.canAim, canCarry: !!p.canAim,
            enter(c, cmd) {
                c.vel.y = c.heightToSpeed(p.height(c));
                p.launch(c, c.command);
                c.chainCount = p.chain;
                c.jumpBuffer = 0; c.coyote = 0;
                c._leaveRide();
                c.grounded = false; c.groundBody = null;
                c._jumpCut = !p.cut;
                c.emit("jump", { kind: name });
            },
            update(c, cmd, dt) {
                if (p.cut && !cmd.jumpHeld && c.vel.y > 0 && !c._jumpCut) { c.vel.y *= c.cfg.jump.releaseCut; c._jumpCut = true; }
                PlatformerBasicActions.airSteer(c, cmd, dt, p.accel(c), p.maxSpeed(c), p.turn);
                c.applyGravity(dt);
            },
            next(c, cmd) {
                if (c.grounded) return "ground";
                const a = PlatformerWallActions.airChecks(c, cmd);
                if (a) return a;
                if (p.toFall && c.vel.y <= 0) return "fall";
                return null;
            }
        });

        const j = (c) => c.cfg.jump;
        const fwd = (c, k) => { c.vel.x = Math.sin(c.yaw) * k; c.vel.z = Math.cos(c.yaw) * k; };

        J("jump", { height: c => j(c).height, chain: 1, cut: true, toFall: true, turn: true, canAim: true,
            accel: c => c.cfg.air.accel, maxSpeed: c => c.cfg.air.maxSpeed,
            launch: c => fwd(c, c.fwdSpeed * j(c).speedCarry) });
        // Jumping off ground too steep to stand on: a low hop that keeps the slide's downhill speed, loses
        // any speed up the slope, and has weak air control, so you can't hop your way up a slope you can't walk up.
        J("steepJump", { height: c => c.cfg.steep.jumpHeight, chain: 0, cut: false, toFall: true, turn: false,
            accel: c => c.cfg.air.accel * c.cfg.steep.jumpAirControl, maxSpeed: c => c.cfg.air.maxSpeed,
            launch: c => {
                const n = c._lastSteep;
                if (n) {
                    const h = Math.hypot(n.x, n.z) || 1, dx = n.x / h, dz = n.z / h, along = c.vel.x * dx + c.vel.z * dz;
                    if (along < 0) { c.vel.x -= dx * along; c.vel.z -= dz * along; }          // no speed up the slope
                    c.vel.x += dx * c.cfg.steep.jumpPush; c.vel.z += dz * c.cfg.steep.jumpPush;  // and a shove off it
                }
                c.fwdSpeed = Math.hypot(c.vel.x, c.vel.z);
            } });
        J("doubleJump", { height: c => j(c).doubleHeight, chain: 2, cut: true, toFall: false, turn: true,
            accel: c => c.cfg.air.accel, maxSpeed: c => c.cfg.air.maxSpeed,
            launch: c => fwd(c, c.fwdSpeed * j(c).speedCarry) });
        J("tripleJump", { height: c => j(c).tripleHeight, chain: 0, cut: false, toFall: false, turn: true,
            accel: c => c.cfg.air.accel, maxSpeed: c => c.cfg.air.maxSpeed,
            launch: c => fwd(c, c.fwdSpeed * j(c).speedCarry) });
        J("sideFlip", { height: c => j(c).sideFlip.height, chain: 0, cut: false, toFall: false, turn: false,
            accel: c => j(c).sideFlip.airAccel, maxSpeed: c => j(c).sideFlip.speed,
            launch: (c, cmd) => {
                const want = PlatformerController.desiredDirection(cmd);
                c.yaw = want.mag > 0.05 ? want.yaw : c.yaw + Math.PI;   // the flip turns you around (to the stick)
                fwd(c, j(c).sideFlip.speed);
            } });
        J("backflip", { height: c => j(c).backflip.height, chain: 0, cut: false, toFall: false, turn: false,
            accel: c => j(c).backflip.airAccel, maxSpeed: c => j(c).backflip.backSpeed,
            launch: c => fwd(c, -j(c).backflip.backSpeed) });
        J("longJump", { height: c => j(c).longJump.height, chain: 0, cut: false, toFall: false, turn: true,
            accel: c => j(c).longJump.airAccel, maxSpeed: c => Math.max(c._longJumpSpeed || 0, c.cfg.air.maxSpeed),
            launch: (c, cmd) => {
                const want = PlatformerController.desiredDirection(cmd);
                if (want.mag > 0.05) c.yaw = want.yaw;
                // launch at your speed x1.5, capped
                c._longJumpSpeed = Math.min(c.fwdSpeed * j(c).longJump.speedMult, j(c).longJump.speed);
                fwd(c, c._longJumpSpeed);
            } });
        J("cartwheel", { height: c => j(c).cartwheel.height, chain: 0, cut: false, toFall: false, turn: false,
            accel: c => j(c).cartwheel.airAccel, maxSpeed: c => j(c).cartwheel.backSpeed,
            launch: (c, cmd) => {
                c.cartwheelSide = cmd && cmd.moveX < -0.1 ? -1 : 1;  // A / D picks the leading shoulder (rig only)
                fwd(c, -j(c).cartwheel.backSpeed);
            } });
    }

    // ---------------------------------------------------------------- fall + ground pound
    static registerFallAndPound(reg) {
        reg.register("fall", {
            canAim: true, canCarry: true,
            enter(c) { if (c.prevActionName === "ground" || c.prevActionName === "crouch") c.chainCount = 0; },
            update(c, cmd, dt) {
                PlatformerBasicActions.airSteer(c, cmd, dt);
                c.applyGravity(dt);
            },
            next(c, cmd) {
                if (c.grounded) return "ground";
                return PlatformerWallActions.airChecks(c, cmd);
            }
        });

        reg.register("groundPound", {
            enter(c) { c.emit("groundPoundStart", {}); c._gpSlam = false; c.chainCount = 0; },
            update(c, cmd, dt) {
                const gp = c.cfg.groundPound;
                c.vel.x = 0; c.vel.z = 0; c.fwdSpeed = 0;
                if (!c._gpSlam && c.actionTime >= gp.hoverTime) { c._gpSlam = true; c.emit("groundPoundSlam", {}); }
                c.vel.y = c._gpSlam ? -gp.slamSpeed : 0;
            },
            next(c) {
                if (c.grounded) { c.emit("groundPoundImpact", { x: c.pos.x, y: c.pos.y, z: c.pos.z }); return "groundPoundLand"; }
                return null;
            }
        });

        reg.register("groundPoundLand", {
            update(c, cmd, dt) { c.vel.x = 0; c.vel.z = 0; c.vel.y = 0; c.fwdSpeed = 0; },
            next(c) {
                if (!c.grounded) return "fall";
                return c.actionTime >= c.cfg.groundPound.recovery ? "ground" : null;
            }
        });
    }
}
