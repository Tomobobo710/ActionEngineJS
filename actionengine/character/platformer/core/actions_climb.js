// actionengine/character/platformer/core/actions_climb.js — climbing on surfaces tagged `climbable` (obj.body.tags = { climbable: true }).
//
//   climb        on the face: stick up / down climbs, stick sideways moves along it
//   climbOn      the climb down from the top: off the edge, turning round, onto the face (a mantle played backwards)
//
// What can be climbed: any face of a climbable body that is too steep to stand on (steeper than its maxSlopeDeg, else
// ground.maxSlopeDeg) up to straight up and down. Its floors stay floors; faces that overhang are not climbable.
//
// Getting on: walk into a climbable face for cfg.climb.grabDelay, jump or fall into one while moving toward it, land on a
// climbable steep slope, or walk slowly off the top of one (climbOn). Getting off: climb down until your feet are on the
// ground, climb up to a standable top (you pull yourself up: the mantle), jump (a kick straight away from the face) or
// crouch (let go and drop). At the sides of the climbable part, or its bottom where there is no ground, you stop.
// Corners: sideways round an outside corner of a vertical face goes on onto the next face; an inside corner turns onto it.

class PlatformerClimbActions {
    static register(reg) {
        const P = PlatformerClimbActions;

        reg.register("climb", {
            camera: "climb",
            enter(c) {
                const p = c._pendingClimb; c._pendingClimb = null;
                c.climb = { n: p.n, body: p.body };
                c.vel.set(0, 0, 0); c.fwdSpeed = 0;
                c.climbMove = { vert: 0, lat: 0, speed: 0 };
                c._climbLatch = null; c._climbCorner = null;
                c.yaw = P.faceYaw(c.climb.n);
                P.hug(c);
                c.emit("climbGrab", {});
            },
            exit(c) { c.climbMove = null; c._climbCorner = null; c._climbLatch = null; c.visualOffset = null; },
            update(c, cmd, dt) {
                if (c._climbCorner) { P.cornerStep(c, dt); return; }
                const k = c.cfg.climb, n = c.climb.n, nh = P.horiz(n), u = P.upAlong(n), tx = -nh.z, tz = nh.x;
                const { vert, lat } = P.input(c, cmd, nh);
                c.yaw = P.faceYaw(n);
                // close only the gap that's left (pressing in every tick makes the collision shake us back out)
                const gap = c._cast(c.pos.x, c.pos.y, c.pos.z, -n.x * 0.1, -n.y * 0.1, -n.z * 0.1);
                const inward = gap ? Math.max(0, Math.min(0.5, (gap.distance - 0.004) / dt)) : 0.5;
                const sv = vert * k.speed, sl = lat * k.sideSpeed;
                c.vel.x = u.x * sv + tx * sl - n.x * inward;
                c.vel.y = u.y * sv - n.y * inward;
                c.vel.z = u.z * sv + tz * sl - n.z * inward;
                c.fwdSpeed = 0;
                c.climbMove = { vert, lat, speed: Math.hypot(sv, sl) };
                if (lat) c._shimmyDir = Math.sign(lat);
                c._climbPrev = { x: c.pos.x, y: c.pos.y, z: c.pos.z };
                P.hug(c);
            },
            next(c, cmd) {
                if (c._climbCorner) return null;                              // swinging round a corner: committed until it's done
                const mv = c.climbMove;
                if (c.jumpBuffer > 0) {                                       // kick straight off the face
                    const nh = P.horiz(c.climb.n);
                    c.lastWall = { x: nh.x, z: nh.z, body: c.climb.body }; c.sinceWall = 0;
                    c.vel.set(0, 0, 0); c._climbLeftAt = c.time;
                    return "wallKick";
                }
                if (cmd.crouchPressed) { c.vel.set(0, 0, 0); c._climbLeftAt = c.time; return "fall"; }   // let go: straight down
                if (c.grounded && mv.vert < 0) return "ground";             // climbed down to the floor
                if (mv.vert > 0 && c.can("mantle")) {                         // hands at a top we can stand on: pull up
                    const top = P.findTop(c);
                    if (top) { c.ledge = top; return "mantle"; }
                }
                // ran into another climbable face moving sideways (an inside corner): swing round onto it
                if (mv.lat && P.innerCorner(c, cmd)) return null;
                // still on a climbable face?
                const s = P.surface(c, c.climb.n);
                if (s) { c.climb = s; return null; }
                // lost it moving sideways round an outside corner: swing round onto the next face
                if (mv.lat && P.outerCorner(c, cmd)) return null;
                // anywhere else (a side edge, the bottom of a face that ends in mid-air, a top we can't stand on): stop there
                const pr = c._climbPrev;
                if (pr) c.pos.set(pr.x, pr.y, pr.z);
                c.vel.set(0, 0, 0);
                const back = P.surface(c, c.climb.n);
                if (back) { c.climb = back; return null; }
                c._climbLeftAt = c.time;                                      // the face itself went away
                return "fall";
            }
        });

        // From standing on the top, over the edge and down onto the face. Positions are fixed when it starts.
        reg.register("climbOn", {
            camera: "climb",
            enter(c) {
                const o = c._climbOn;
                c.vel.set(0, 0, 0); c.fwdSpeed = 0;
                c.yaw = P.faceYaw(o.n);
                c.climb = { n: o.n, body: o.body };                           // the face, for the camera and the pose
                P.hug(c);
                c.emit("climbDown", {});
            },
            exit(c) { c.visualOffset = null; },
            update(c, cmd, dt) {
                const o = c._climbOn, u = Math.min(1, c.actionTime / c.cfg.climb.onTime), split = 0.4, ease = (t) => t * t * (3 - 2 * t);
                // first back over the edge at the top's height, then down the face
                const A = o.from, M = { x: o.to.x, y: o.from.y, z: o.to.z }, B = o.to;
                const p = u < split ? { t: ease(u / split), a: A, b: M } : { t: ease((u - split) / (1 - split)), a: M, b: B };
                c.pos.set(p.a.x + (p.b.x - p.a.x) * p.t, p.a.y + (p.b.y - p.a.y) * p.t, p.a.z + (p.b.z - p.a.z) * p.t);
                c.vel.set(0, 0, 0);
            },
            next(c) {
                if (c.actionTime < c.cfg.climb.onTime) return null;
                const o = c._climbOn; c._climbOn = null;
                c._pendingClimb = { n: o.n, body: o.body };
                return "climb";
            }
        });
    }

    // ---------------------------------------------------------------- the surface
    // Is this hit a climbable face? Its body is tagged climbable, it's too steep to stand on, and it doesn't overhang.
    static climbable(c, hit) {
        if (!hit || !c.tagsOf(hit.body).climbable) return false;
        return !c.standable(hit) && hit.normal.y >= -c.cfg.climb.maxOverhang;
    }
    static horiz(n) { const h = Math.hypot(n.x, n.z) || 1; return { x: n.x / h, z: n.z / h }; }
    static faceYaw(n) { const h = PlatformerClimbActions.horiz(n); return Math.atan2(-h.x, -h.z); }
    // "up" along the face: world up with the part into the face taken out (straight up on a vertical face)
    static upAlong(n) {
        const x = -n.x * n.y, y = 1 - n.y * n.y, z = -n.z * n.y, l = Math.hypot(x, y, z) || 1;
        return { x: x / l, y: y / l, z: z / l };
    }

    // The climbable face in front of our middle, looking along -n. Our MIDDLE, not the whole box, so we stop when our
    // middle reaches an edge rather than when the last corner of the box slips past it. Returns { n, body } or null.
    static surface(c, n) {
        const nh = PlatformerClimbActions.horiz(n), hl = Math.hypot(n.x, n.z), H = c._h;
        const reach = c.wallExtent(nh.x, nh.z) * hl + H * 0.5 * Math.abs(n.y) + c.cfg.climb.reach;
        const cy = c.pos.y + H * 0.5;
        const hit = c.ray(c.pos.x, cy, c.pos.z, c.pos.x - n.x * reach, cy - n.y * reach, c.pos.z - n.z * reach);
        if (!PlatformerClimbActions.climbable(c, hit)) return null;
        return { n: { x: hit.normal.x, y: hit.normal.y, z: hit.normal.z }, body: hit.body || null };
    }

    // A climbable face along horizontal direction (dx, dz) from our middle (the grab from the ground or the air).
    static faceAhead(c, dx, dz) {
        const l = Math.hypot(dx, dz); if (l < 1e-6) return null;
        dx /= l; dz /= l;
        const H = c._h, cy = c.pos.y + H * 0.5, reach = c.wallExtent(dx, dz) + c.cfg.climb.grabReach;
        const hit = c.ray(c.pos.x, cy, c.pos.z, c.pos.x + dx * reach, cy, c.pos.z + dz * reach);
        if (!PlatformerClimbActions.climbable(c, hit)) return null;
        const nh = PlatformerClimbActions.horiz(hit.normal);
        if (nh.x * dx + nh.z * dz > -0.5) return null;                   // must be moving into it, not along it
        return { n: { x: hit.normal.x, y: hit.normal.y, z: hit.normal.z }, body: hit.body || null };
    }

    // ---------------------------------------------------------------- getting on
    static ready(c) {
        return c.can("climb") && c.time - (c._climbLeftAt || -9) > c.cfg.climb.regrabDelay;
    }
    // On the ground, walking into a climbable face: after grabDelay, climb. Returns "climb" or null.
    static groundGrab(c, want) {
        const P = PlatformerClimbActions;
        if (!P.ready(c) || want.mag < 0.3) { c._climbHold = 0; return null; }
        const f = P.faceAhead(c, want.x, want.z);
        c._climbHold = f ? (c._climbHold || 0) + c.dt : 0;
        if (!f || c._climbHold < c.cfg.climb.grabDelay) return null;
        c._climbHold = 0; c._pendingClimb = f;
        return "climb";
    }
    // In the air: moving (stick or motion) into a climbable face, or landing on a climbable slope. Returns "climb" or null.
    static airGrab(c, cmd) {
        const P = PlatformerClimbActions;
        if (!P.ready(c)) return null;
        if (c.steepNormal && c.steepNormal.body && c.tagsOf(c.steepNormal.body).climbable) {
            const s = P.surface(c, c.steepNormal);
            if (s) { c._pendingClimb = s; return "climb"; }
        }
        const want = PlatformerController.desiredDirection(cmd), sp = Math.hypot(c.vel.x, c.vel.z);
        const dirs = [];
        if (want.mag > 0.3) dirs.push(want);
        if (sp > 0.5) dirs.push({ x: c.vel.x / sp, z: c.vel.z / sp });
        for (const d of dirs) {
            const f = P.faceAhead(c, d.x, d.z);
            if (f) { c._pendingClimb = f; return "climb"; }
        }
        return null;
    }
    // Walking slowly off the top of a climbable face: go over the edge onto it. Once per leaving the ground.
    static climbOnCheck(c) {
        const P = PlatformerClimbActions, k = c.cfg.climb;
        if (!P.ready(c) || c._climbOnTried || c.fwdSpeed > k.climbOnMaxSpeed) return false;
        c._climbOnTried = true;
        if (c.heightAboveGround(k.climbOnMinDrop) !== Infinity) return false;
        const sp = Math.hypot(c.vel.x, c.vel.z);
        const bx = -(sp > 0.1 ? c.vel.x / sp : Math.sin(c.yaw)), bz = -(sp > 0.1 ? c.vel.z / sp : Math.cos(c.yaw));   // back toward the edge
        const from = { x: c.pos.x, y: c.pos.y, z: c.pos.z }, H = c._h, y = from.y - H * k.climbOnDepth;
        // the face, below the edge: look back toward it from where we'll hang
        c.pos.y = y;
        const f = P.faceAhead(c, bx, bz);
        c.pos.set(from.x, from.y, from.z);
        if (!f) return false;
        const nh = P.horiz(f.n), ext = c.wallExtent(nh.x, nh.z), cy = y + H * 0.5;
        const hit = c.ray(from.x, cy, from.z, from.x + bx * 2, cy, from.z + bz * 2);
        if (!hit) return false;
        const to = { x: hit.point.x + nh.x * (ext + k.gap), y, z: hit.point.z + nh.z * (ext + k.gap) };
        if (!c.collider.fits(to.x, to.y, to.z, false)) return false;
        c._climbOn = { from, to, n: f.n, body: f.body };
        return true;
    }

    // ---------------------------------------------------------------- the top
    // Climbing up: is there standable ground just over the top, within hand reach, with room to stand? Returns a ledge record
    // for the mantle ({ nx, nz, ext, ledgeY, hang, stand, body }) or null.
    static findTop(c) {
        const P = PlatformerClimbActions, k = c.cfg.climb, L = c.cfg.ledge, nh = P.horiz(c.climb.n), H = c._h;
        const ext = c.wallExtent(nh.x, nh.z), x = c.pos.x, z = c.pos.z;
        // the face still goes on at head height: no top yet
        const hy = c.pos.y + H * 0.95;
        if (c.ray(x, hy, z, x - nh.x * (ext + k.topReach), hy, z - nh.z * (ext + k.topReach))) return null;
        const topY = c.pos.y + H + L.reachAbove, ix = x - nh.x * (ext + k.topReach), iz = z - nh.z * (ext + k.topReach);
        const down = c.ray(ix, topY, iz, ix, c.pos.y + 0.1, iz);          // down to our feet: on a slope the top comes level with them
        if (!down || !c.standable(down)) return null;
        const sx = x - nh.x * (ext + k.topReach + L.standInset), sz = z - nh.z * (ext + k.topReach + L.standInset);
        const sy = c.collider.rest(sx, down.point.y + 0.6, down.point.y - 0.4, sz);
        if (sy === null) return null;
        return { nx: nh.x, nz: nh.z, ext, ledgeY: down.point.y, hang: { x, z }, stand: { x: sx, y: sy, z: sz }, body: down.body || null };
    }

    // ---------------------------------------------------------------- controls
    // The stick is a direction on screen, through the camera, like walking: pushing toward the face climbs up, away from it
    // climbs down, along it moves sideways that way. Round a corner the face turns but the camera hasn't yet, so the same
    // stick would suddenly mean something else (still moving the way you were going reads as "away from the new face"):
    // after a corner the stick keeps the meaning it had until you move it (more than 30 degrees) or let go.
    static input(c, cmd, nh) {
        const k = c.cfg.climb, m = Math.hypot(cmd.moveX, cmd.moveY), L = c._climbLatch;
        if (L) {
            if (m > 0.3 && (cmd.moveX * L.x + cmd.moveY * L.y) / m > 0.866) return { vert: L.vert * Math.min(1, m), lat: L.lat * Math.min(1, m) };
            c._climbLatch = null;
        }
        const want = PlatformerController.desiredDirection(cmd);
        if (want.mag < k.stick) return { vert: 0, lat: 0 };
        let vert = -(want.x * nh.x + want.z * nh.z), lat = want.x * -nh.z + want.z * nh.x;
        // a direction mostly one way moves only that way (no slow drift sideways while climbing straight up)
        if (Math.abs(vert) < 0.38) vert = 0;
        if (Math.abs(lat) < 0.38) lat = 0;
        return { vert: vert * want.mag, lat: lat * want.mag };
    }
    static latch(c, cmd) {
        const m = Math.hypot(cmd.moveX, cmd.moveY), mv = c.climbMove;
        c._climbLatch = m > 0.3 ? { x: cmd.moveX / m, y: cmd.moveY / m, vert: mv.vert / Math.min(1, m), lat: mv.lat / Math.min(1, m) } : null;
    }

    // ---------------------------------------------------------------- drawing
    // The collision box is wider and deeper than the body, and on a wall that isn't square to the box its corner holds us
    // further out still: draw the body pulled in to the face (only the drawing; the collider stays where it is).
    // On a slope the upright box touches the face higher up than its feet, so the feet (which the leaning pose pivots about)
    // end up nearer the face than on a wall: push the drawing back out until they're as far off it as on a wall.
    static hug(c) {
        const n = c.climb.n, nh = PlatformerClimbActions.horiz(n), hl = Math.hypot(n.x, n.z), ext = c.wallExtent(nh.x, nh.z);
        let d = c.cfg.climb.drawIn + Math.max(0, ext - c.wallMinExtent());
        if (hl < 0.999) {
            const H = c._h, cy = c.pos.y + H * 0.5, reach = ext * hl + H * 0.5 * Math.abs(n.y) + c.cfg.climb.reach;
            const hit = c.ray(c.pos.x, cy, c.pos.z, c.pos.x - n.x * reach, cy - n.y * reach, c.pos.z - n.z * reach);
            if (hit) {
                const fx = c.pos.x - nh.x * d, fz = c.pos.z - nh.z * d;                // the drawn feet
                const now = (fx - hit.point.x) * n.x + (c.pos.y - hit.point.y) * n.y + (fz - hit.point.z) * n.z;
                const want = ext + c.cfg.climb.gap - d;                                // the same feet on a wall
                d -= Math.max(0, want - now) / hl;
            }
        }
        c.visualOffset = { x: -nh.x * d, z: -nh.z * d };
    }

    // ---------------------------------------------------------------- corners
    // Swinging round a corner from face A to face B: along an arc about the corner's vertical edge (outside corners), or
    // straight across (inside corners), turning to face B as we go. Takes arc length / sideSpeed, at least cfg.climb.cornerTime.
    static startCorner(c, cmd, toPos, nB, toClimb) {
        const P = PlatformerClimbActions, nA = P.horiz(c.climb.n), P0 = { x: c.pos.x, z: c.pos.z };
        const d = { x: toPos.x - P0.x, z: toPos.z - P0.z };
        const aRaw = -(d.x * nA.x + d.z * nA.z), bRaw = d.x * nB.x + d.z * nB.z;
        const inside = aRaw < 0.02 || bRaw < 0.02;
        const a = Math.max(0.05, aRaw), b = Math.max(0.05, bRaw);
        const turn = Math.abs(PlatformerController.angleDiff(Math.atan2(nA.x, nA.z), Math.atan2(nB.x, nB.z)));
        const len = inside ? Math.hypot(d.x, d.z) + turn * 0.2 : turn * (a + b) / 2;
        P.latch(c, cmd);
        c._climbCorner = {
            t: 0, dur: Math.max(c.cfg.climb.cornerTime, len / c.cfg.climb.sideSpeed), inside,
            P0, P1: { x: toPos.x, z: toPos.z }, C: { x: P0.x - nA.x * a, z: P0.z - nA.z * a }, nA, nB, a, b, y: c.pos.y, to: toClimb
        };
        c.climbMove = { vert: 0, lat: c._shimmyDir || 1, speed: c.cfg.climb.sideSpeed };
    }
    static cornerStep(c, dt) {
        const P = PlatformerClimbActions, k = c._climbCorner;
        k.t = Math.min(1, k.t + dt / k.dur);
        const s = k.t * k.t * (3 - 2 * k.t);
        const aA = Math.atan2(k.nA.x, k.nA.z), ang = aA + PlatformerController.angleDiff(aA, Math.atan2(k.nB.x, k.nB.z)) * s;
        const nl = { x: Math.sin(ang), z: Math.cos(ang) }, r = k.a + (k.b - k.a) * s;
        const x = k.inside ? k.P0.x + (k.P1.x - k.P0.x) * s : k.C.x + nl.x * r;
        const z = k.inside ? k.P0.z + (k.P1.z - k.P0.z) * s : k.C.z + nl.z * r;
        c.pos.set(x, k.y, z);
        c.vel.set(0, 0, 0);
        c.climb = { n: { x: nl.x, y: 0, z: nl.z }, body: k.to.body };      // the turning face, for the camera, the pose and hug
        c.yaw = P.faceYaw(c.climb.n);
        P.hug(c);
        if (k.t >= 1) { c._climbCorner = null; c.climb = k.to; P.hug(c); }
    }
    // Ran into another climbable face while moving sideways (an inside corner): swing round onto it.
    static innerCorner(c, cmd) {
        const P = PlatformerClimbActions, w = c.wallNormal;
        if (!w || !c.tagsOf(w.body).climbable) return false;
        const nh = P.horiz(c.climb.n), wh = P.horiz(w);
        if (nh.x * wh.x + nh.z * wh.z > 0.5) return false;
        if (!P.climbable(c, { body: w.body, normal: w })) return false;
        // where we'll be on face B: the same spot, pulled off B by our box (we're already touching it)
        const sx = c.pos.x, sz = c.pos.z, ext = c.wallExtent(wh.x, wh.z);
        const hit = c.ray(sx, c.pos.y + c._h * 0.5, sz, sx - wh.x * (ext + 0.5), c.pos.y + c._h * 0.5, sz - wh.z * (ext + 0.5));
        if (!hit) return false;
        const to = { x: hit.point.x + wh.x * (ext + c.cfg.climb.gap), z: hit.point.z + wh.z * (ext + c.cfg.climb.gap) };
        P.startCorner(c, cmd, to, wh, { n: { x: w.x, y: w.y, z: w.z }, body: w.body });
        return true;
    }
    // Moved past an outside corner of a vertical face: is there a climbable face just round it? Swing round onto it.
    static outerCorner(c, cmd) {
        const P = PlatformerClimbActions, nh = P.horiz(c.climb.n), dir = c._shimmyDir || 1;
        if (Math.abs(c.climb.n.y) > c.cfg.wall.maxNormalY) return false;  // corners are only followed on (near) vertical faces
        const w = c.findWrap(nh.x, nh.z, -nh.z * dir, nh.x * dir, c.pos.y + c._h * 0.5);
        if (!w) return false;
        const sx = c.pos.x, sz = c.pos.z;
        c.pos.x = w.x; c.pos.z = w.z;
        const s = P.surface(c, { x: w.nx, y: 0, z: w.nz }), fits = s && c.collider.fits(c.pos.x, c.pos.y, c.pos.z, false);
        c.pos.x = sx; c.pos.z = sz;
        if (!fits) return false;
        // start from where we were before this tick's step took us past the edge
        const pr = c._climbPrev; if (pr) { c.pos.x = pr.x; c.pos.z = pr.z; }
        P.startCorner(c, cmd, { x: w.x, z: w.z }, P.horiz({ x: w.nx, y: 0, z: w.nz }), s);
        return true;
    }
}
