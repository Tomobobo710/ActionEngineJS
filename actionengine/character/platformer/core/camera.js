// actionengine/character/platformer/core/camera.js — PlatformerCamera: a modern 3D-platformer orbit camera.
//
// The camera orbits a FOCUS point near the character at (yaw, pitch, distance):
//   • You are in charge: the right stick, Q/E, or the mouse (cursor locked) turn it freely (yaw and pitch). After you
//     turn it, nothing automatic touches the angle until the character has travelled `manualMoveDistance` across the
//     ground (jumping in place doesn't count) AND `manualHold` seconds have passed; then the automatic behaviours fade
//     back in over `manualFade` seconds. Camera zones are exempt; collision still pulls the camera in at once.
//   • Auto-follow: while you run it drifts behind your direction of travel, in proportion to how sideways you're moving
//     (sin of the angle), so running straight at the camera never flips it round.
//   • Height: the focus is floor-locked. A jump does not lift the view until you rise more than `airRise` above the floor
//     you left; it settles when you land somewhere new, and it follows at once if you drop below. Falling from a height
//     tilts the camera down to show where you'll land.
//   • Lookahead: the focus leads you in the direction you are moving.
//   • Walls (the generic fix for "the camera ends up inside the character"): whenever the character is against a wall
//     (wall push, slide, kick, shimmy, ledge hang — or any wall contact), the camera is kept on the OPEN side of that wall:
//     its direction from the character must stay within `wallMaxAngleDeg` of the wall's outward normal. Whenever geometry
//     pulls the camera in (by more than `blockedMargin`), it gives up changing its angle on its own until it has room
//     again; only this wall rule, zones and low ceilings still turn it. Collision pulls it in at once and lets it out slowly.
//   • The stick-to-world frame (inputYaw) holds still while you hold a direction and the camera turns on its own, so the
//     auto behaviours never make you run in circles; it follows the camera when you turn it yourself or let go.
// Convention: yaw is the direction FROM the focus TO the camera: offset = (sin yaw, 0, cos yaw). The view looks the other way.

class PlatformerCamera {
    constructor(world, config) {
        this.world = world;
        this.cfg = config;
        this.angle = config.startAngle;      // "far" | "near"
        this.zoomedOut = false;
        this.yaw = 0; this.pitch = config.angles[this.angle].pitch;
        this.dist = 0;                        // collision-limited distance actually used
        this.focus = new Vector3(0, 0, 0);
        this.lookAhead = { x: 0, z: 0 };
        this.floorY = 0;                      // floor the focus is locked to
        this.viewYaw = 0;
        this.inputYaw = 0;
        this.sinceManual = 99;
        this.autoW = 1;                       // how much say the automatic behaviours have over the angle (0 after you turn it)
        this._manualAt = null;                // where the character stood when you last turned it (x, z)
        this.shake = 0;
        this.boost = { dist: 0, height: 0 };
        this.looking = false; this.firstPerson = false;
        this.lookYaw = 0; this.lookPitch = 0;
        this._init = false;
        this._context = null;
        this._sphere = new PhysicsBackend.SphereShape(config.collisionRadius);
        this._thin = new PhysicsBackend.SphereShape(Math.min(0.1, config.collisionRadius));   // for sweeps that start grazing a wall
        this._ignore = { count: -1, list: [] };
        this.debug = {};
        this.zone = null; this.zoneW = 0;     // the zone in effect and how far we've blended into it (0..1)
    }

    // ---- camera zones: volumes a level designer places. While the player is inside one, the camera blends to it.
    // A zone is any physics object (an invisible box, collisionMask 0) tagged `cameraZone`; its bounds are the volume:
    //   obj.body.tags = { cameraZone: { priority: 0, blend: seconds,
    //     mode: "angle", yaw, pitch, dist, lockYaw: bool, lockPitch: bool }  the orbit camera, steered to this direction
    //                                                                        (yaw = direction from the player TO the camera)
    //     mode: "fixed", position: {x,y,z} } }                               a camera at a set spot, tracking the player
    // The character walks through zone boxes and the camera never collides with them. cfg.camera.zones = false ignores them all.
    _zoneAt(p) {
        let best = null;
        for (const z of PlatformerSurfaces.cameraZones(this.world)) {
            const bb = z.object.body.backendBody.getAABB(), mn = bb.min, mx = bb.max;
            if (p.x < mn.x || p.x > mx.x || p.y < mn.y || p.y > mx.y || p.z < mn.z || p.z > mx.z) continue;
            if (!best || (z.priority || 0) > (best.priority || 0)) best = z;
        }
        return best;
    }

    toggleZoom() { this.zoomedOut = !this.zoomedOut; }
    toggleAngle() { this.angle = this.angle === "far" ? "near" : "far"; }
    setContext(name) { this._context = name || null; }   // "hang" | "climb" | null

    onEvent(ev) {
        const c = this.cfg;
        if (ev.type === "groundPoundImpact") this.shake = c.shake.groundPound;
        else if (ev.type === "land" && ev.speed > 16) this.shake = Math.max(this.shake, c.shake.hardLand);
        else if (ev.type === "jump" && ev.kind === "longJump") this.boost.dist = c.nudge.longJumpDist;
        else if (ev.type === "jump" && ev.kind === "tripleJump") this.boost.height = c.nudge.tripleHeight;
    }

    // ---- helpers ----
    // Radial dead zone on the right stick, rescaled so the stick still starts from 0: worn sticks rest well off centre (a
    // PS4 pad here rests at 0.26), and a resting stick read as camera input keeps the camera in "manual" forever.
    static deadzone(input, dz) {
        const m = Math.hypot(input.stickX, input.stickY), k = m > dz ? (m - dz) / (1 - dz) / m : 0;
        return k === 1 ? input : { ...input, stickX: input.stickX * k, stickY: input.stickY * k };
    }
    static approach(cur, goal, rate, dt) { return cur + (goal - cur) * (1 - Math.exp(-rate * dt)); }
    static turn(cur, goal, step) { return cur + Math.max(-step, Math.min(step, PlatformerController.angleDiff(cur, goal))); }
    _ign() {
        let l = PlatformerSurfaces.ignoredBodies(this.world, this._ignore);
        // the pole the character is on never pushes the camera in
        const p = this._player;
        if (p && p.pole && p.pole.body && p.actionName && p.actionName.startsWith("pole")) l = l.concat([p.pole.body]);   // (a copy: the list is cached)
        const chars = PlatformerSurfaces.characterBodies(this.world);   // characters never push the camera in
        if (chars.size) l = l.concat([...chars]);
        const see = PlatformerSurfaces.seeThrough(this.world);           // bodies tagged cameraSeeThrough (enemies)
        if (see.length) l = l.concat(see);
        if (p && p.thrown) { const held = PlatformerCarrying.ignored(p); if (held.length) l = l.concat(held); }   // what it carries / just let go of
        return l.length ? l : null;
    }
    // The camera's "sphere sweep": collisionProbe "sphere" (default) sweeps a real sphere of collisionRadius; "rays" casts a
    // bundle of rays from `s` fanning out to the corners of a disc of collisionRadius round `e` instead (a cone, so no ray
    // starts inside the wall the focus is beside). Returns { distance } along s->e, or null.
    _probe(s, e, thin) {
        const c = this.cfg;
        if (c.collisionProbe === "sphere") return this.world.getWorld().shapeIntersect(thin ? this._thin : this._sphere, s, e, null, this._ign());
        let dx = e.x - s.x, dy = e.y - s.y, dz = e.z - s.z; const L = Math.hypot(dx, dy, dz);
        if (L < 1e-4) return null;
        dx /= L; dy /= L; dz /= L;
        let ux = Math.abs(dy) < 0.9 ? -dz : 0, uy = Math.abs(dy) < 0.9 ? 0 : dz, uz = Math.abs(dy) < 0.9 ? dx : -dy;
        const ul = Math.hypot(ux, uy, uz) || 1; ux /= ul; uy /= ul; uz /= ul;
        const vx = dy * uz - dz * uy, vy = dz * ux - dx * uz, vz = dx * uy - dy * ux;
        const r = thin ? Math.min(0.1, c.collisionRadius) : c.collisionRadius, n = c.collisionRays || 8, W = this.world.getWorld(), ign = this._ign();
        let best = null;
        const cast = (ox, oy, oz) => {
            const tx = e.x + ox, ty = e.y + oy, tz = e.z + oz, h = PlatformerSurfaces.ray(this.world, s, { x: tx, y: ty, z: tz }, ign);
            if (!h) return;
            // distance along the main direction, less the radius (the camera's near plane must stay out of the wall)
            const ex = tx - s.x, ey = ty - s.y, ez = tz - s.z, el = Math.hypot(ex, ey, ez);
            const along = h.distance * ((ex * dx + ey * dy + ez * dz) / el);
            const d = Math.max(0, along - (ox || oy || oz ? 0 : r));
            if (!best || d < best.distance) best = { distance: d, point: h.point, body: h.body };
        };
        cast(0, 0, 0);
        for (let k = 0; k < n; k++) { const a = k / n * Math.PI * 2, cu = Math.cos(a) * r, cv = Math.sin(a) * r; cast(ux * cu + vx * cv, uy * cu + vy * cv, uz * cu + vz * cv); }
        return best;
    }
    floorAt(x, z, fromY) {
        const hit = PlatformerSurfaces.ray(this.world, { x, y: fromY, z }, { x, y: fromY - 120, z }, this._ign());
        return hit && hit.normal.y > 0.3 ? hit.point.y : null;
    }
    _offset(yaw, pitch, d) { const cp = Math.cos(pitch); return { x: Math.sin(yaw) * cp * d, y: Math.sin(pitch) * d, z: Math.cos(yaw) * cp * d }; }
    // how far the camera can sit from `f` at this angle before geometry gets in the way
    // The focus often hugs a wall (wall kick, hang); a sphere swept from there starts touching it and reports 0 even when
    // the camera is heading away. So the first `lead` metres are checked with a thin ray and the sphere starts from there.
    room(f, yaw, pitch, d) {
        const o = this._offset(yaw, pitch, d), ux = o.x / d, uy = o.y / d, uz = o.z / d, lead = Math.min(0.4, d * 0.5);
        const s = { x: f.x + ux * lead, y: f.y + uy * lead, z: f.z + uz * lead };
        const ray = PlatformerSurfaces.ray(this.world, { x: f.x, y: f.y, z: f.z }, s, this._ign());
        if (ray) return Math.max(0, Math.hypot(ray.point.x - f.x, ray.point.y - f.y, ray.point.z - f.z) - this.cfg.collisionRadius);
        const end = { x: f.x + o.x, y: f.y + o.y, z: f.z + o.z };
        let hit = this._probe(s, end);
        // starting in contact (the focus is closer to a wall than the sphere's radius) while the sweep only grazes along it:
        // judge with a thin sphere instead, or every sweep from beside a wall would report no room at all
        if (hit && hit.normal && hit.distance < 0.02 && (hit.normal.x * ux + hit.normal.y * uy + hit.normal.z * uz) > -0.5) hit = this._probe(s, end, true);
        return hit ? Math.max(0, lead + hit.distance - 0.05) : d;
    }

    // The wall the character is up against, as a horizontal outward normal {x, z}, or null.
    static wallOf(p) {
        let n = null;
        const a = p.actionName;
        if ((a === "ledgeHang" || a === "mantle") && p.ledge) n = { x: p.ledge.nx, z: p.ledge.nz };
        else if (a === "wallSlide" && p.slideWall) n = p.slideWall;
        else if ((a === "wallPush" || a === "wallShimmy") && p.wallContact) n = p.wallContact;
        else if (a === "wallKick" && p.lastWall) n = p.lastWall;
        else if ((a === "climb" || a === "climbOn") && p.climb) { const h = Math.hypot(p.climb.n.x, p.climb.n.z) || 1; n = { x: p.climb.n.x / h, z: p.climb.n.z / h }; }
        else if (p.wallNormal && !p.grounded) n = p.wallNormal;
        if (!n) return null;
        const h = Math.hypot(n.x, n.z);
        return h > 1e-3 ? { x: n.x / h, z: n.z / h } : null;
    }

    // input: { stickX, stickY (-1..1), keyYaw (-1|0|1), mouseDX, mouseDY (pixels of locked mouse movement), zoom, angle, look (edges) }
    update(engineCamera, player, dt, input) {
        this._player = player;
        const c = this.cfg, pp = player.renderPos, A = PlatformerCamera;
        input = A.deadzone(input, c.stickDeadzone);
        dt = Math.min(dt, 0.05);
        if (input.zoom) this.toggleZoom();
        if (input.angle) this.toggleAngle();
        this.boost.dist *= Math.exp(-c.nudge.decay * dt);
        this.boost.height *= Math.exp(-c.nudge.decay * dt);
        this.shake *= Math.exp(-c.shake.decay * dt);

        const hanging = this._context === "hang", climbing = this._context === "climb";
        const preset = c.angles[this.angle];
        let want = preset.dist + (this.zoomedOut ? preset.zoomOutDist : 0) + this.boost.dist;
        if (hanging) want *= c.hangDistScale;
        if (climbing) want += c.climbExtraDist;                             // further back on a wall: see where you're going
        // aiming: eased in and out over aimBlend
        this.aimW = A.approach(this.aimW || 0, player.aiming && !this.looking ? 1 : 0, 1 / Math.max(0.01, c.aimBlend), dt);
        const aw = this.aimW * this.aimW * (3 - 2 * this.aimW);

        if (!this._init) {
            this.yaw = player.yaw + Math.PI; this.pitch = preset.pitch;
            this.floorY = pp.y; this.focus.set(pp.x, pp.y + c.focusHeight, pp.z);
            this.dist = want; this.viewYaw = this.inputYaw = player.yaw;
            this._init = true;
        }

        // ---------- camera zones: pick the one we're in; blend out of the old one before into a new one ----------
        const inZone = c.zones ? this._zoneAt(pp) : null;
        const blendT = (z) => Math.max(0.05, (z && z.blend !== undefined) ? z.blend : c.zoneBlend);
        if (inZone !== this.zone) {
            this.zoneW = Math.max(0, this.zoneW - dt / blendT(this.zone));
            if (this.zoneW <= 0) this.zone = inZone;
        } else if (this.zone) this.zoneW = Math.min(1, this.zoneW + dt / blendT(this.zone));
        const Z = this.zone, zw = Z ? this.zoneW * this.zoneW * (3 - 2 * this.zoneW) : 0;
        if (Z && Z.mode === "angle" && Z.dist !== undefined) want += (Z.dist - want) * zw;

        // ---------- low ceiling (crawl spaces, tunnels): come in low and look along it, never up over the roof ----------
        // checked where we are and a moment ahead (T.lookAhead seconds of travel), so the camera is already coming down as we go in
        const T = c.tight, ceilAt = (x, z) => { const r = T.enabled ? player.ray(x, pp.y + 0.3, z, x, pp.y + T.ceilingBelow, z) : null; return r && r.normal.y < -0.3 ? r.point.y - pp.y : Infinity; };
        const ceilGap = Math.min(ceilAt(pp.x, pp.z), ceilAt(pp.x + player.vel.x * T.lookAhead, pp.z + player.vel.z * T.lookAhead));
        this.tightW = A.approach(this.tightW || 0, ceilGap < T.ceilingBelow ? 1 : 0, T.blendRate, dt);
        const tw = this.tightW;
        if (tw > 0.001) want += (Math.min(want, T.dist) - want) * tw;
        want += (c.aimDistance - want) * aw;

        // ---------- manual control: stick, Q/E, mouse ----------
        const sx = (c.invertX ? -1 : 1) * (1 + (c.aimTurnScale - 1) * aw), sy = (c.invertY ? -1 : 1) * (1 + (c.aimTurnScale - 1) * aw);
        const pMin = c.pitchMin + (c.aimPitchMin - c.pitchMin) * aw, pMax = c.pitchMax + (c.aimPitchMax - c.pitchMax) * aw;
        const dYaw = -(input.stickX * c.stickYawRate * dt + input.keyYaw * c.keyYawRate * dt + input.mouseDX * c.mouseSensitivity) * sx;
        const dPitch = (input.stickY * c.stickPitchRate * dt + input.mouseDY * c.mouseSensitivity) * sy;
        const manual = !this.looking && (Math.abs(dYaw) > 1e-6 || Math.abs(dPitch) > 1e-6);
        const lockYaw = Z && zw > 0.5 && (Z.mode === "fixed" || (Z.mode === "angle" && Z.lockYaw));
        const lockPitch = Z && zw > 0.5 && (Z.mode === "fixed" || (Z.mode === "angle" && Z.lockPitch));
        if (manual) { if (!lockYaw) this.yaw += dYaw; if (!lockPitch) this.pitch = Math.max(pMin, Math.min(pMax, this.pitch + dPitch)); this.sinceManual = 0; this._manualAt = { x: pp.x, y: pp.y, z: pp.z }; }
        else this.sinceManual += dt;
        // your angle stands until you've moved away across the ground and waited; then the automatic behaviours fade back in
        // (across the ground; on a wall, climbing up or down counts too)
        if (this._manualAt && Math.hypot(pp.x - this._manualAt.x, climbing ? pp.y - this._manualAt.y : 0, pp.z - this._manualAt.z) >= c.manualMoveDistance) this._manualAt = null;
        const released = !manual && !this._manualAt && this.sinceManual >= c.manualHold;
        this.autoW = released ? Math.min(1, this.autoW + dt / Math.max(1e-3, c.manualFade)) : 0;
        const autoW = this.autoW * (1 - aw);                               // aiming: you steer, nothing automatic

        // ---------- focus: floor-locked height, lookahead ----------
        const swimming = /^swim/.test(player.actionName);
        const onPole = /^pole(Grab|TopUp|TopDown|Top)?$/.test(player.actionName);   // climbing: follow the height like standing
        if (player.grounded || hanging || climbing || swimming || onPole || pp.y < this.floorY) this.floorY = pp.y;
        let fy = this.floorY;
        if (pp.y > this.floorY + c.airRise) fy = pp.y - c.airRise;            // rising well above the floor you left
        let fyGoal = fy + c.focusHeight;
        if (tw > 0.001 && ceilGap < Infinity) fyGoal += (pp.y + ceilGap * T.focusFrac - fyGoal) * tw;   // aim mid-way up the gap
        this.focus.y = A.approach(this.focus.y, fyGoal, fyGoal < this.focus.y ? c.focusFallRate : c.focusRiseRate, dt);
        // lookahead from a FILTERED velocity: a velocity that flickers frame to frame (pressing into a wall, a contact that
        // keeps resolving) must not become a camera that flickers frame to frame
        if (!this.velF) this.velF = { x: 0, z: 0 };
        this.velF.x = A.approach(this.velF.x, player.vel.x, c.lookAheadVelRate, dt);
        this.velF.z = A.approach(this.velF.z, player.vel.z, c.lookAheadVelRate, dt);
        const vx = this.velF.x, vz = this.velF.z, sp = Math.hypot(player.vel.x, player.vel.z);
        let lx = vx * c.lookAheadTime, lz = vz * c.lookAheadTime; const ll = Math.hypot(lx, lz);
        if (ll > c.lookAheadMax) { lx *= c.lookAheadMax / ll; lz *= c.lookAheadMax / ll; }
        if (hanging) { lx = 0; lz = 0; }
        // lookahead only makes sense with room: a camera pulled in close behind you while the focus leads 1.8 m ahead would
        // sit on top of you. Scale it by how much of its distance the camera actually has.
        const roomShare = Math.max(0, Math.min(1, (this.dist - c.minDistance) / Math.max(0.1, want - c.minDistance)));
        lx *= roomShare; lz *= roomShare;
        this.lookAhead.x = A.approach(this.lookAhead.x, lx, c.lookAheadRate, dt);
        this.lookAhead.z = A.approach(this.lookAhead.z, lz, c.lookAheadRate, dt);
        // the lookahead stops at walls BEFORE smoothing (clamping the smoothed focus afterwards made it pop on and off)
        {
            const ch = { x: pp.x, y: pp.y + Math.min(c.focusHeight, player.height * 0.5), z: pp.z };
            const ll2 = Math.hypot(this.lookAhead.x, this.lookAhead.z);
            if (ll2 > 0.02) {
                const hit = this._probe(ch, { x: ch.x + this.lookAhead.x, y: ch.y, z: ch.z + this.lookAhead.z });
                if (hit) { const k = Math.max(0, hit.distance - 0.05) / ll2; this.lookAhead.x *= k; this.lookAhead.z *= k; }
            }
        }
        this.focus.x = A.approach(this.focus.x, pp.x + this.lookAhead.x, c.focusHRate, dt);
        this.focus.z = A.approach(this.focus.z, pp.z + this.lookAhead.z, c.focusHRate, dt);
        // The focus must never be inside geometry (lookahead into a wall you're pushing on, a ceiling above a hang, a lag
        // behind a moving platform): everything below measures room FROM the focus, and from inside a wall there is none,
        // which is what used to drop the camera into the character. Keep it on the open side of a cast from the chest.
        {
            const ch = { x: pp.x, y: pp.y + Math.min(c.focusHeight, player.height * 0.5), z: pp.z };
            const dx = this.focus.x - ch.x, dy = this.focus.y - ch.y, dz = this.focus.z - ch.z, dl = Math.hypot(dx, dy, dz);
            if (dl > 1e-3) {
                const hit = this._probe(ch, { x: this.focus.x, y: this.focus.y, z: this.focus.z });
                if (hit) { const k = Math.max(0, hit.distance - 0.05) / dl; this.focus.set(ch.x + dx * k, ch.y + dy * k, ch.z + dz * k); }
            }
        }

        // ---------- automatic yaw / pitch ----------
        // Blocked by geometry (pulled in from its distance): the camera gives up positioning itself until it's clear again.
        // Collision still pulls it in; only the automatic angle changes stop. Trying to steer round geometry is what made it
        // flicker back and forth.
        const blocked = this.room(this.focus, this.yaw, this.pitch, want) < want - c.blockedMargin;
        this.debug.blocked = blocked;
        const steerW = blocked ? 0 : autoW;
        let pitchGoal = preset.pitch + (this.boost.height / Math.max(1, want));
        if (hanging) pitchGoal += c.hangPitch;
        if (!player.grounded && !hanging && !swimming && player.vel.y < 0 && player.heightAboveGround(c.airLookDownHeight) === Infinity) pitchGoal += c.airLookDown;
        if (steerW > 0 && sp > c.followMinSpeed && !hanging && !climbing) {
            const behind = Math.atan2(-vx, -vz), d = PlatformerController.angleDiff(this.yaw, behind);
            this.yaw += Math.sin(d) * c.followRate * Math.min(1, sp / player.cfg.ground.runSpeed) * steerW * dt;
        }

        // standing still (no forward speed: idle, or on a pole): swing round behind the character, slowly while the move
        // stick is held, faster once it's let go
        // climbing: swing round behind you, square to the face (it turns with you round corners)
        if (climbing && steerW > 0 && player.climb) {
            const n = player.climb.n, h = Math.hypot(n.x, n.z);
            if (h > 0.1) this.yaw = A.turn(this.yaw, Math.atan2(n.x / h, n.z / h), c.climbTurnRate * steerW * dt);
        }
        if (c.stillBehind && !climbing && steerW > 0 && !this.looking && !swimming && Math.hypot(player.vel.x, player.vel.z) < 0.05) {
            const rate = player.stickHeld ? c.stillBehindRateStick : c.stillBehindRate;
            // on a pole the camera can swing round to the FRONT instead (poleView "face"): you see the face, and a jump off
            // (away from the pole) goes straight into the view, so you can see where it lands
            const front = onPole && c.poleView === "face";
            this.yaw = A.turn(this.yaw, player.yaw + (front ? 0 : Math.PI), rate * steerW * dt);
        }

        // an "angle" zone steers the orbit to its direction. Zones are the level designer's call: they don't wait for you
        let zonePitchW = 0;
        if (Z && Z.mode === "angle" && zw > 0) {
            const rate = c.zoneTurnRate * zw * (1 - aw) * dt;
            if (Z.yaw !== undefined) this.yaw = A.turn(this.yaw, Z.yaw, rate);
            if (Z.pitch !== undefined) { pitchGoal = pitchGoal + (Z.pitch - pitchGoal) * zw; zonePitchW = zw; }
        }

        // walls: stay on the open side of a wall the character is against
        const wall = A.wallOf(player);
        this.debug.wall = wall;
        if (wall) {
            const minDot = Math.cos(c.wallMaxAngleDeg * Math.PI / 180), wy = Math.atan2(wall.x, wall.z);
            const dot = Math.sin(this.yaw) * wall.x + Math.cos(this.yaw) * wall.z;
            if (dot < minDot) {
                // nearest allowed edge of the cone, approached at wallTurnRate
                const side = PlatformerController.angleDiff(wy, this.yaw) >= 0 ? 1 : -1, edge = wy + side * Math.acos(minDot);
                this.yaw = A.turn(this.yaw, edge, c.wallTurnRate * autoW * dt);   // not stopped by being blocked: it turns toward one fixed edge, so it can't flicker
            }
        }

        if (tw > 0.001) pitchGoal += (T.pitch - pitchGoal) * tw;              // low ceiling: low and level, whatever else wanted
        // pitch: a low ceiling always wins (it's geometry); otherwise only as much as the automatic behaviours (or a zone) have say
        const pitchW = (tw > 0.5 ? 1 : Math.max(steerW, zonePitchW)) * (1 - aw);   // aiming: the pitch is yours
        if (pitchW > 0) this.pitch = A.approach(this.pitch, Math.max(c.pitchMin, Math.min(c.pitchMax, pitchGoal)), (tw > 0.5 ? T.pitchRate : c.pitchReturnRate) * pitchW, dt);

        // ---------- distance: pulled in at once by geometry, eased back out ----------
        // minDistance is a preference, not a reason to sit inside geometry: with less room than that, come closer still
        const roomNow = this.room(this.focus, this.yaw, this.pitch, want), allowed = Math.max(Math.min(c.minDistance, Math.max(0.25, roomNow)), roomNow);
        // pulled in fast (but not in a single frame: a collision test that flickers must not make the camera flicker), let out slowly
        this.dist = allowed < this.dist ? Math.max(allowed, A.approach(this.dist, allowed, c.pullInRate, dt)) : Math.min(allowed, this.dist + c.collisionRecover * dt);
        const o = this._offset(this.yaw, this.pitch, this.dist);
        let cx = this.focus.x + o.x, cy = this.focus.y + o.y, cz = this.focus.z + o.z;
        const fl = this.floorAt(cx, cz, cy + 0.3);                         // from just above the camera: from higher up, a roof over it reads as "floor"
        if (fl !== null && cy < fl + c.minHeightAboveFloor) cy = fl + c.minHeightAboveFloor;
        const water = PlatformerSurfaces.waterLevel(this.world, cx, cz);
        if (!swimming && water !== null && cy < water + 0.3 && pp.y > water - 0.5) cy = water + 0.3;

        if (Z && Z.mode === "fixed" && zw > 0) {
            cx += (Z.position.x - cx) * zw; cy += (Z.position.y - cy) * zw; cz += (Z.position.z - cz) * zw;
        }
        this.debug.zone = Z ? (Z.name || Z.mode) + " " + zw.toFixed(2) : null;

        this.viewYaw = Math.atan2(this.focus.x - cx, this.focus.z - cz);
        // the stick frame: follows your own camera turns at once; holds while you hold a direction and the camera turns itself
        // ...but only while the direction you hold stays the same: change it (another key, or the stick moved more than
        // stickResyncDeg) and it re-syncs to the camera at once, so a new direction always means "that way on screen".
        const cmd = player.command, held = player.stickHeld && cmd;
        const stickAng = held ? Math.atan2(cmd.moveX, cmd.moveY) : null;
        if (manual) { this.inputYaw = this.viewYaw; this._syncStick = stickAng; }
        else if (!held) { this.inputYaw = A.turn(this.inputYaw, this.viewYaw, c.inputYawRate * dt); this._syncStick = null; }
        else if (this._syncStick === null || this._syncStick === undefined || Math.abs(PlatformerController.angleDiff(this._syncStick, stickAng)) > c.stickResyncDeg * Math.PI / 180) {
            this.inputYaw = this.viewYaw; this._syncStick = stickAng;
        }

        let tgx = this.focus.x, tgy = this.focus.y, tgz = this.focus.z;

        // ---------- aiming: shift the view up and over the shoulder (the character ends up left of centre) ----------
        if (aw > 0.001) {
            const rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw), side = c.aimShoulder * aw, up = c.aimHeight * aw;
            // kept out of walls: only as far sideways / up as there's room from the focus
            const hit = player.ray(tgx, tgy, tgz, tgx + rx * side, tgy + up, tgz + rz * side);
            const k = hit ? Math.max(0, Math.hypot(hit.point.x - tgx, hit.point.y - tgy, hit.point.z - tgz) / Math.hypot(side, up) - 0.15) : 1;
            cx += rx * side * k; cy += up * k; cz += rz * side * k;
            tgx += rx * side * k; tgy += up * k; tgz += rz * side * k;
        }

        // ---------- first-person look-around (toggled by V / R3): stick / mouse aim ----------
        if (input.look) this.looking = !this.looking;
        if (this.looking) {
            if (!this._wasLooking) { this.lookYaw = this.viewYaw; this.lookPitch = 0; }
            this.lookYaw -= (input.mouseDX * c.lookSensitivity + input.stickX * c.stickYawRate * dt) * sx;
            this.lookPitch = Math.max(-c.lookMaxPitch, Math.min(c.lookMaxPitch, this.lookPitch + (input.mouseDY * c.lookSensitivity + input.stickY * c.stickPitchRate * dt) * sy));
            const ex = pp.x, ey = pp.y + player.cfg.body.height * 0.9, ez = pp.z, cp = Math.cos(this.lookPitch);
            cx = ex; cy = ey; cz = ez;
            tgx = ex + Math.sin(this.lookYaw) * cp; tgy = ey - Math.sin(this.lookPitch); tgz = ez + Math.cos(this.lookYaw) * cp;
            this.inputYaw = this.lookYaw;
        }
        this._wasLooking = this.looking;
        this.firstPerson = this.looking;

        if (this.shake > 0.001) {
            const s = this.shake, t = performance.now() * 0.05;
            cx += Math.sin(t * 1.7) * s; cy += Math.cos(t * 2.3) * s; cz += Math.sin(t * 2.9) * s;
        }
        this.debug.dist = this.dist; this.debug.want = want; this.debug.room = roomNow;
        // Final light filter on what is shown: removes single-frame noise from any source. Snaps on a big jump (respawn) and
        // is skipped for first-person look.
        if (!this.out || this.looking || Math.hypot(cx - this.out.x, cy - this.out.y, cz - this.out.z) > 6) this.out = { x: cx, y: cy, z: cz, tx: tgx, ty: tgy, tz: tgz };
        else {
            const k = 1 - Math.exp(-c.outputSmooth * dt), o = this.out;
            o.x += (cx - o.x) * k; o.y += (cy - o.y) * k; o.z += (cz - o.z) * k; o.tx += (tgx - o.tx) * k; o.ty += (tgy - o.ty) * k; o.tz += (tgz - o.tz) * k;
            cx = o.x; cy = o.y; cz = o.z; tgx = o.tx; tgy = o.ty; tgz = o.tz;
        }
        engineCamera.position = new Vector3(cx, cy, cz);
        engineCamera.target = new Vector3(tgx, tgy, tgz);
        engineCamera.fov = c.fov + (c.aimFov - c.fov) * (this.aimW ? this.aimW * this.aimW * (3 - 2 * this.aimW) : 0);
        // the aim point: where the middle of the screen hits the world
        if (this.aimW > 0) {
            const dx = tgx - cx, dy = tgy - cy, dz = tgz - cz, l = Math.hypot(dx, dy, dz) || 1, R = c.aimRange;
            // only count what's past the character: the ray starts level with him (where it passes closest), so the
            // ground or a wall between the lens and his back can't pull the aim point behind him
            const pp = player.renderPos || player.pos, s0 = Math.max(0, ((pp.x - cx) * dx + (pp.y + 0.8 - cy) * dy + (pp.z - cz) * dz) / l);
            const sx = cx + dx / l * s0, sy = cy + dy / l * s0, sz = cz + dz / l * s0;
            const hit = player.ray(sx, sy, sz, cx + dx / l * R, cy + dy / l * R, cz + dz / l * R);
            this.aimPoint = hit ? { x: hit.point.x, y: hit.point.y, z: hit.point.z } : { x: cx + dx / l * R, y: cy + dy / l * R, z: cz + dz / l * R };
        } else this.aimPoint = null;
        // is the lens under the water's surface? (PlatformerCharacter.drawScreenTint tints the screen)
        const wl = PlatformerSurfaces.waterLevel(this.world, cx, cz, cy);
        this.underwater = wl !== null && cy < wl;
    }
}
