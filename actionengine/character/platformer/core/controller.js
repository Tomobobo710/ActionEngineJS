// actionengine/character/platformer/core/controller.js
//
// PlatformerController: a kinematic, state-machine character. It is NOT a physics body: it owns a
// position/velocity and moves itself with swept-box casts against whatever is in the physics world
// (world.getWorld().shapeIntersect), so any shape the engine can make is walkable. Surface tags live on
// `obj.body.tags` (see PlatformerSurfaces).
//
// Per fixed tick:   player.step(cmd, dt)      (call AFTER world.fixed_update so platforms have moved)
// Per render frame: read player.pos / yaw / action for the rig + camera.
//
// The command is pure data (see PlatformerInput.sample), so it can be recorded, replayed or networked.
//
// ACTIONS: behaviour lives in a registry of named actions { enter, update, next, exit }:
//   update(ctrl, cmd, dt)  set ctrl.vel / ctrl.yaw and call ctrl.applyGravity(dt) as needed
//   next(ctrl, cmd)        return another action's name to transition (runs after movement, with fresh
//                          ground state), or null/undefined to stay
// A game replaces or adds actions with ctrl.actions.register(name, def).

class PlatformerSurfaces {
    // Bodies the character walks through (water volumes etc.). Cached per world object count.
    static ignoredBodies(world, cache) {
        if (cache.count === world.objects.size) return cache.list;
        const list = [];
        for (const o of world.objects) {
            const s = o.body && o.body.tags;
            if (s && (s.water || s.passable || s.cameraZone) && o.body) list.push(o.body.backendBody);
        }
        cache.count = world.objects.size;
        cache.list = list;
        return list;
    }
}

// Characters: every PlatformerController registers its collision box per world, so others can bump into it and cameras
// can see past it. A box is a kinematic physics body with a zero collision mask: the physics solver never touches it,
// but sweeps and rays (which don't read masks) hit it, like the FPS character in ActionPhysicsJS (the physics library).
PlatformerSurfaces._chars = new WeakMap();      // world -> Set of character bodies
PlatformerSurfaces.characterBodies = function (world) {
    let s = PlatformerSurfaces._chars.get(world);
    if (!s) PlatformerSurfaces._chars.set(world, s = new Set());
    return s;
};

// A world ray. Every ray the platformer casts goes through here (the engine answers it: exact ray tests for meshes,
// boxes, spheres and capsules, with exact face normals).
PlatformerSurfaces.ray = function (world, start, end, ignore) {
    return world.getWorld().rayIntersect(start, end, ignore);
};

// Bodies the camera never moves in for (tag `cameraSeeThrough`: enemies, small moving things). Cached per object count.
PlatformerSurfaces.seeThrough = function (world) {
    let cache = PlatformerSurfaces._wcache.get(world);
    if (!cache) PlatformerSurfaces._wcache.set(world, cache = {});
    if (cache.scount === world.objects.size) return cache.slist;
    const list = [];
    for (const o of world.objects) if (o.body && o.body.tags && o.body.tags.cameraSeeThrough) list.push(o.body.backendBody);
    cache.scount = world.objects.size; cache.slist = list;
    return list;
};

// Camera zones: a body tagged `cameraZone` (an invisible box, collisionMask 0) is a camera zone; its bounds are the volume
// (camera.js). Each entry is the tag's settings plus `object` and `name`, kept the same object while the world's objects
// don't change (the camera blends by zone identity).
PlatformerSurfaces.cameraZones = function (world) {
    let cache = PlatformerSurfaces._wcache.get(world);
    if (!cache) PlatformerSurfaces._wcache.set(world, cache = {});
    if (cache.zcount === world.objects.size) return cache.zlist;
    const list = [];
    for (const o of world.objects) {
        const t = o.body && o.body.tags && o.body.tags.cameraZone;
        if (t) list.push({ name: o.name, ...t, object: o });
    }
    cache.zcount = world.objects.size;
    cache.zlist = list;
    return list;
};

// Water: a body tagged tags.water is a swim volume. Level = the top of its bounds (or tags.level).
PlatformerSurfaces.waterBodies = function (world) {
    let cache = PlatformerSurfaces._wcache.get(world);
    if (!cache) PlatformerSurfaces._wcache.set(world, cache = {});
    if (cache.wcount === world.objects.size) return cache.wlist;
    const list = [];
    for (const o of world.objects) if (o.body && o.body.tags && o.body.tags.water) list.push(o);
    cache.wcount = world.objects.size;
    cache.wlist = list;
    return list;
};
PlatformerSurfaces._wcache = new WeakMap();   // world -> its water list

// Poles: a body tagged `pole` is climbable (actions_pole.js). `pole: true` reads everything from the object: its axis is
// the middle of its bounds, it runs from the bottom to the top of its bounds, and its radius is half its narrower side.
// Or give any of these: pole: { x, z (the axis, when the object isn't centred on it, like a tree), radius, radiusTop (tapers from radius at taperFrom to radiusTop at taperTo; both default
// to the bottom and top), bottom, top, handstand: false (no handstand on top: a tree whose top is in its branches),
// solid: false (looks only: you hold on closer) }. Poles are read when objects are added, so they don't move.
PlatformerSurfaces.poles = function (world) {
    let cache = PlatformerSurfaces._wcache.get(world);
    if (!cache) PlatformerSurfaces._wcache.set(world, cache = {});
    if (cache.pcount === world.objects.size) return cache.plist;
    const list = [];
    for (const o of world.objects) {
        const t = o.body && o.body.tags && o.body.tags.pole;
        if (!t) continue;
        const b = o.body.backendBody, a = b.getAABB ? b.getAABB() : b.aabb;
        const P = t === true ? {} : t, y0 = P.bottom !== undefined ? P.bottom : a.min.y, y1 = P.top !== undefined ? P.top : a.max.y;
        const r = P.radius !== undefined ? P.radius : Math.min(a.max.x - a.min.x, a.max.z - a.min.z) / 2;
        const pole = { name: o.name, x: P.x !== undefined ? P.x : (a.min.x + a.max.x) / 2, z: P.z !== undefined ? P.z : (a.min.z + a.max.z) / 2, y0, y1, r, solid: P.solid !== false, body: b, handstand: P.handstand };
        if (P.radiusTop !== undefined) {
            const yb = P.taperFrom !== undefined ? P.taperFrom : y0, yt = P.taperTo !== undefined ? P.taperTo : y1;
            Object.assign(pole, { rb: r, rt: P.radiusTop, yb, ht: yt - yb });
        }
        list.push(pole);
    }
    cache.pcount = world.objects.size;
    cache.plist = list;
    return list;
};
// Water surface height at (x, z), or null if that column has no water.
PlatformerSurfaces.waterLevel = function (world, x, z, y) {
    const list = PlatformerSurfaces.waterBodies(world);
    for (const o of list) {
        const b = o.body.backendBody;
        const a = b.getAABB ? b.getAABB() : b.aabb;
        if (x >= a.min.x && x <= a.max.x && z >= a.min.z && z <= a.max.z && (y === undefined || (y >= a.min.y && y <= a.max.y + 0.5))) {
            return o.body.tags.level !== undefined ? o.body.tags.level : a.max.y;
        }
    }
    return null;
};

class PlatformerActionRegistry {
    constructor() { this.map = new Map(); }
    register(name, def) { this.map.set(name, def); return this; }
    get(name) {
        const a = this.map.get(name);
        if (!a) throw new Error("[Platformer] unknown action '" + name + "'");
        return a;
    }
    has(name) { return this.map.has(name); }
}

class PlatformerController {
    constructor(world, options = {}) {
        this.world = world; // ActionPhysicsWorld3D
        this.cfg = platformerMergeConfig(PLATFORMER_DEFAULTS, options.config);
        const p = options.position || { x: 0, y: 1, z: 0 };
        this.pos = new Vector3(p.x, p.y, p.z); // feet
        this.renderPos = { x: p.x, y: p.y, z: p.z };   // where to draw (see captureRenderState / updateRenderPos)
        this.renderSnapDistance = 3;           // a move bigger than this in one tick is a teleport: drawing snaps, doesn't slide
        this._renderPrev = this._renderCurr = null;
        this.vel = new Vector3(0, 0, 0);
        this.yaw = options.yaw || 0;           // facing: forward = (sin yaw, 0, cos yaw)
        this.fwdSpeed = 0;                     // signed speed along facing (ground)

        this.grounded = false;
        this.groundNormal = new Vector3(0, 1, 0);
        this.groundBody = null;
        this.wallNormal = null;                // set on ticks that touch a wall
        this.coyote = 0;
        this.jumpBuffer = 0;
        this.time = 0;
        // riding a moving body: our feet position in ITS local space, and its heading when we recorded it
        this._rideBody = null;
        this._rideLocal = { x: 0, y: 0, z: 0 };
        this._rideHeading = 0;

        const b = this.cfg.body;
        // the collision shape(s): one box, or a wide body + small feet (cfg.body.collider, see colliders.js)
        this.collider = PlatformerBoxCollider.make(this);
        this._h = b.height;                    // current collider height
        this.crouching = false;
        this.sinceWall = 99;                   // seconds since we last touched a wall in the air
        this.lastWall = null;                  // that wall's horizontal normal {x, z}
        this.kickCount = 0;                    // consecutive wall kicks
        this.steepNormal = null;               // set on ticks we touch ground too steep to stand on
        this.attachBody = null;                // body we are hanging from (ledge), carried like a floor
        this.water = null;                     // {level, depth, headUnder} while inside a water volume
        this.breath = this.cfg.swim.breath;    // seconds of air left
        this.pitch = 0;                        // swim pitch (tank-style steering / rig)
        this.pushing = 0;                      // seconds left that we count as pushing a prop (rig)
        this.crawling = false;
        this.cartwheelSide = 1;
        this.sinceLand = 99;                   // seconds since we last touched down (jump chaining)
        this.chainCount = 0;                   // 1 after a jump, 2 after a double jump
        this._ignore = { count: -1, list: [] };
        this.attack = null;                    // live hit sphere this tick (set by attack actions), see actions_attack.js
        this.attackId = 0;                     // increments per attack: each object is hit once per attack
        this.attackBuffer = 0;
        this._hitCache = { count: -1, list: [] };
        this.health = this.cfg.health.max;     // see actions_hurt.js
        this.invuln = 0;                       // seconds of invincibility left after a hit
        this.respawnPoint = options.respawn || { x: p.x, y: p.y, z: p.z };
        this.groundSlip = 0;                   // 0..1 while standing on something slippery
        this.groundSpeed = 1;                  // walk / run multiplier from the ground's surface (speed tag)
        this._touch = new Set();               // bodies we touched this tick
        this._airTop = p.y;
        this.events = [];                      // drained by the game: {type, ...}

        this.actions = new PlatformerActionRegistry();
        PlatformerBasicActions.register(this.actions);
        PlatformerWallActions.register(this.actions);
        PlatformerSwimActions.register(this.actions);
        PlatformerAttackActions.register(this.actions);
        PlatformerHurtActions.register(this.actions);
        PlatformerPoleActions.register(this.actions);
        PlatformerHangActions.register(this.actions);
        PlatformerClimbActions.register(this.actions);
        PlatformerCarrying.register(this.actions);
        PlatformerMelee.register(this.actions);
        this.action = null;
        this.actionName = null;
        this.actionTime = 0;
        this.setAction(options.action || "fall");
        this._charBody = null;                 // our box for other characters (see _syncCharBody)
        this._charSolid = false;
        this._syncCharBody();
    }

    // Remove the character from its world (its collision box). The controller isn't usable afterwards.
    destroy() { this._setCharSolid(false); }

    // ---- derived config ----
    get gravity() {
        const g = this.cfg.gravity.value;
        if (g != null) return g;
        const wg = this.world.getWorld().gravity;
        return Math.abs(wg ? wg.y : 9.81);
    }
    heightToSpeed(h) { return Math.sqrt(2 * this.gravity * h); }
    get centerOffset() { return this._h / 2; }

    // ---- read-only state for the camera, animator, shadow and game (set by the controller; don't write these) ----
    //   command      the input command of the last step()
    //   stickHeld    the move stick was off centre on the last step()
    //   height       the collider's current height (crouchHeight while crouched)
    //   slideWall    {x, z} wall normal while wall-sliding
    //   wallContact  {x, z} wall normal while pushing or shimmying along a wall
    //   poleSpin     0..1 how fast we're spinning down a pole (pole slide)
    //   renderPos    {x, y, z} where to draw the character this frame (see captureRenderState)
    //   pole         the pole we're on ({ x, z, y0, y1, r, body }), or null
    //   ray(sx, sy, sz, ex, ey, ez)   a world ray that ignores the character's own pass-through bodies
    get height() { return this._h; }

    // Switch collision model at runtime: "box" or "split" (also re-reads the body sizes from cfg.body).
    setCollider(name) {
        if (name) this.cfg.body.collider = name;
        this.collider = PlatformerBoxCollider.make(this);
        this.collider.setHeight(this._h);
        this.collider.depenetrate();
    }

    // ---- health (see actions_hurt.js) ----
    // Take `amount` damage. `from` = the object that did it (knocked away from its centre), a point {x, z}, or null (no
    // knockback). opts: { knock: false } just a stun, { up: metres } launch straight up (lava). Returns false if it didn't land
    // (health off, invincible, already dead).
    hurt(amount, from, opts = {}) {
        const H = this.cfg.health;
        if (!H.enabled || amount <= 0 || this.invuln > 0 || this.actionName === "dead") return false;
        if (from && this.blocking) {                                          // a shield up, facing it: blocked (melee.js)
            const d = this._awayFrom(from);
            if (PlatformerMelee.blocks(this, d.x, d.z, amount)) return false;
        }
        this.health = Math.max(0, this.health - amount);
        this.invuln = H.invulnTime;
        this.emit("hurt", { amount, health: this.health, lava: !!opts.lava });
        if (opts.keepAction) return true;                                   // the caller (bonk, squish) sets the action
        if (/^swim/.test(this.actionName)) { if (this.health <= 0) this.setAction("dead"); return true; }
        let dx = 0, dz = 0;
        if (from) { const d = this._awayFrom(from); dx = d.x; dz = d.z; }
        if (opts.knock === false && !opts.up) { this.setAction(this.health <= 0 ? "dead" : "hurtLand"); return true; }
        this._knock = { x: dx, z: dz, speed: from ? (opts.knockSpeed !== undefined ? opts.knockSpeed : H.knockSpeed) : 0, up: opts.up !== undefined ? opts.up : H.knockHeight };
        this.setAction("hurt");
        return true;
    }
    // the direction across the ground from a hurt's source to us (a point { x, z }, an object, an engine body, or a raw body)
    _awayFrom(from) {
        let fx = from.x, fz = from.z;
        const b = from.body ? from.body.backendBody : from.backendBody || (from.getAABB ? from : null);
        if (b) { const bb = b.getAABB ? b.getAABB() : null; if (bb) { fx = (bb.min.x + bb.max.x) / 2; fz = (bb.min.z + bb.max.z) / 2; } }
        let dx = this.pos.x - fx, dz = this.pos.z - fz; const l = Math.hypot(dx, dz);
        if (l > 1e-4) { dx /= l; dz /= l; } else { dx = -Math.sin(this.yaw); dz = -Math.cos(this.yaw); }
        return { x: dx, z: dz };
    }
    heal(n) { this.health = Math.min(this.cfg.health.max, this.health + n); this.emit("heal", { health: this.health }); }

    // The surface tags of a physics body ({} if it has none). Tags set on a surface override the character's config there.
    tagsOf(body) { const b = body && (ActionRigidBody3D.wrap(body) || body); return (b && b.tags) || PlatformerController.NO_TAGS; }
    // May we do `what` ("wallKick", "wallSlide", "ledgeGrab") against this body? Off only where its tags say false.
    tagAllows(body, what) { return this.tagsOf(body)[what] !== false; }
    // Can we stand on this hit (its normal is flat enough for its maxSlopeDeg tag, else ground.maxSlopeDeg)?
    standable(hit) {
        const s = this.tagsOf(hit.body), deg = s.maxSlopeDeg !== undefined ? s.maxSlopeDeg : this.cfg.ground.maxSlopeDeg;
        return hit.normal.y >= Math.cos(deg * Math.PI / 180);
    }
    // A wall kick off the wall we last touched (the ability, and that wall's tags).
    canWallKick() { return this.can("wallKick") && (!this.lastWall || this.tagAllows(this.lastWall.body, "wallKick")); }

    // Tagged objects we touched this tick (walls and floors we hit while moving, and what we stand on).
    _touchedTagged() {
        const out = new Set();
        for (const b of this._touch) if (this.tagsOf(b) !== PlatformerController.NO_TAGS) out.add(b);
        if (this.groundBody && this.tagsOf(this.groundBody) !== PlatformerController.NO_TAGS) out.add(this.groundBody);
        return out;
    }

    // Ability toggle: cfg.abilities.<name> === false turns an action off entirely.
    // cfg.body changed (the tuning panel, or a game resizing the character): rebuild the collider to match.
    _checkBody() {
        const b = this.cfg.body, s = b.split || {};
        const key = b.collider + "|" + b.width + "|" + b.depth + "|" + b.height + "|" + b.crouchHeight + "|" + b.skin + "|" + s.bodyWidth + "|" + s.footWidth + "|" + s.kneeHeight;
        if (this._bodyKey === undefined) { this._bodyKey = key; return; }
        if (key === this._bodyKey) return;
        this._bodyKey = key;
        this._h = this.crouching ? b.crouchHeight : b.height;
        this.setCollider();
    }

    can(name) { return this.cfg.abilities[name] !== false; }

    // Swap between the standing and crouched collider (feet stay put).
    setCrouch(on) {
        if (this.crouching === on) return;
        this.crouching = on;
        this._h = on ? this.cfg.body.crouchHeight : this.cfg.body.height;
        this.collider.setHeight(this._h);
    }

    // Is there headroom to stand to full height right now?
    hasRoomToStand() {
        if (!this.crouching) return true;
        return this.collider.fits(this.pos.x, this.pos.y, this.pos.z, true);
    }

    // Distance from our feet to the ground below, up to `max` (Infinity if none within it).
    heightAboveGround(max) {
        const hit = this._cast(this.pos.x, this.pos.y, this.pos.z, 0, -max, 0);
        return hit ? Math.max(0, hit.distance) : Infinity;
    }

    static angleDiff(a, b) { return Math.atan2(Math.sin(b - a), Math.cos(b - a)); }

    emit(type, data) { this.events.push({ type, ...data }); }

    setAction(name) {
        if (this.action && this.action.exit) this.action.exit(this);
        this.prevActionName = this.actionName;
        this.actionName = name;
        this.action = this.actions.get(name);
        this.actionTime = 0;
        if (this.action.enter) this.action.enter(this);
        if (this.ranged) PlatformerRanged.onAction(this);              // a move that doesn't allow the weapon puts it away
        if (this.holding) PlatformerCarrying.onAction(this);           // ...and one that can't carry drops what we hold
    }

    applyGravity(dt, scale = 1) {
        this.vel.y = Math.max(-this.cfg.gravity.terminalSpeed, this.vel.y - this.gravity * scale * dt);
    }

    // ---- the tick ----
    // One fixed tick. renderPos follows pos here; for smooth drawing between ticks call captureRenderState() after each tick
    // and updateRenderPos(alpha) before drawing (PlatformerCharacter does both).
    step(cmd, dt) {
        this._checkBody();
        this._step(cmd, dt);
        this._syncCharBody();
        this.renderPos.x = this.pos.x; this.renderPos.y = this.pos.y; this.renderPos.z = this.pos.z;
    }

    // ---- drawing between fixed ticks ----
    // Physics ticks at a fixed rate; the screen draws more often. renderPos is where to DRAW the character (camera, rig,
    // shadow read it); pos is the physics position and is never moved for drawing. captureRenderState() stores this
    // tick's position (a teleport-sized jump snaps instead of sliding); updateRenderPos(alpha) puts renderPos alpha (0..1)
    // of the way from the previous tick's position to this one's.
    captureRenderState() {
        const p = this.pos, c = this._renderCurr, snap = !c || Math.hypot(p.x - c.x, p.y - c.y, p.z - c.z) > this.renderSnapDistance;
        this._renderPrev = snap ? { x: p.x, y: p.y, z: p.z } : c;
        this._renderCurr = { x: p.x, y: p.y, z: p.z };
    }

    updateRenderPos(alpha) {
        const a = this._renderPrev, b = this._renderCurr, r = this.renderPos;
        if (!a) { r.x = this.pos.x; r.y = this.pos.y; r.z = this.pos.z; return r; }
        const t = Math.min(1, Math.max(0, alpha));
        r.x = a.x + (b.x - a.x) * t; r.y = a.y + (b.y - a.y) * t; r.z = a.z + (b.z - a.z) * t;
        return r;
    }

    _step(cmd, dt) {
        this.command = cmd;
        if (!this.ranged) PlatformerRanged.init(this);
        if (!this.thrown) PlatformerCarrying.init(this);
        PlatformerRanged.step(this, cmd, dt);                         // weapon out / away, aiming (ranged.js)
        this.time += dt;
        this.dt = dt;                          // this tick's length (for timers in next())
        this.actionTime += dt;
        this.sinceLand += dt;
        this.pushing = Math.max(0, this.pushing - dt);
        this.wallNormal = null;
        this.stickHeld = (cmd.moveX * cmd.moveX + cmd.moveY * cmd.moveY) > 0.0025;

        // jump forgiveness timers
        this.coyote = this.grounded ? this.cfg.jump.coyoteTime : Math.max(0, this.coyote - dt);
        this.jumpBuffer = cmd.jumpPressed ? this.cfg.jump.bufferTime : Math.max(0, this.jumpBuffer - dt);
        // (a gun out uses the attack button to reload; a melee weapon swings with it)
        this.attackBuffer = cmd.attackPressed && !(this.ranged.out && !PlatformerMelee.is(this.weapon)) ? this.cfg.jump.bufferTime : Math.max(0, this.attackBuffer - dt);
        this.attack = null;
        this.invuln = Math.max(0, this.invuln - dt);
        this.squishAmount = Math.max(0, (this.squishAmount || 0) - dt / this.cfg.squish.recoverTime);   // the rig flattens by this
        this._touch.clear();

        this._updateWater();
        this._carry();
        // squished (or something coming down on top of us): stay put under it and flatten; see actions_hurt.js
        if (PlatformerHurtActions.squishStep(this, dt)) { this._recordRide(); return; }
        // something moved into us from the side and we can't be pushed out of it: pop out to the nearest room
        if (this._depenetrate() && PlatformerHurtActions.squish(this)) { this._recordRide(); return; }
        this.action.update(this, cmd, dt);
        const fallSpeed = -this.vel.y, wasGrounded = this.grounded, v0 = { x: this.vel.x, z: this.vel.z };
        this._integrate(dt);
        PlatformerCarrying.step(this, dt);                             // what we hold follows us; thrown things can hit (carrying.js)
        if (PlatformerHurtActions.bonkCheck(this, v0)) { this._recordRide(); return; }
        // hits: the live attack sphere; a ground pound landing hits around the feet; landing on a hittable thing is a stomp
        if (this.actionName === "groundPound" && this.grounded) this.attack = { type: "groundPound", x: 0, y: 0.3, z: 0, r: this.cfg.attack.groundPoundRadius };
        PlatformerAttackActions.resolve(this);
        if (!wasGrounded && this.grounded && fallSpeed > 1 && this.actionName !== "groundPound" && this.can("stomp")) {
            const target = PlatformerAttackActions.hittables(this.world, this._hitCache).find((o) => o.body.backendBody === this.groundBody);
            if (target) { PlatformerAttackActions.hit(this, target, "stomp", ++this.attackId); this.setAction("stompBounce"); this._recordRide(); return; }
        }
        // surfaces: damage, lava, bounce pads, conveyors, ice; and fall damage on landing
        const landed = !wasGrounded && this.grounded, fallDrop = this._airTop - this.pos.y;
        if (this.actionName !== "dead") PlatformerHurtActions.applySurfaces(this, dt, landed, fallDrop);
        if (this.grounded || /^swim|ledgeHang|wallSlide|mantle|climb/.test(this.actionName)) this._airTop = this.pos.y;
        else this._airTop = Math.max(this._airTop, this.pos.y);
        this._releasePush(dt);
        this.sinceWall += dt;
        if (this.wallNormal && !this.grounded) {
            const h = Math.hypot(this.wallNormal.x, this.wallNormal.z), nx = this.wallNormal.x / h, nz = this.wallNormal.z / h;
            if (h > 1e-3 && this.facingWall(nx, nz)) { this.sinceWall = 0; this.lastWall = { x: nx, z: nz, body: this.wallNormal.body }; }
        }
        if (this.grounded) this.kickCount = 0;
        this._recordRide();

        let next = this.action.next ? this.action.next(this, cmd) : null;
        // In deep water every action turns into swimming, unless it says it carries on there (swimming itself, hanging, poles...).
        // One rule here, so no action can forget it (sliding down a bank into the sea, a crouch, a belly slide...).
        if (!next && !this.action.staysInWater) next = PlatformerSwimActions.enterCheck(this);
        if (next && next !== this.actionName) this.setAction(next);
        this._recordRide();                   // again: next()/enter() may have moved us (a hang snapping to its ledge, a corner wrap)
    }

    // ---- movement ----
    _integrate(dt) {
        const wasGrounded = this.grounded;
        let dx = this.vel.x * dt, dy = this.vel.y * dt, dz = this.vel.z * dt;

        const follow = wasGrounded && this.vel.y <= 0;
        if (follow) {
            // follow the ground plane so slopes don't launch or float us
            const n = this.groundNormal, d = dx * n.x + dy * n.y + dz * n.z;
            dx -= n.x * d; dy -= n.y * d; dz -= n.z * d;
        }

        const p0x = this.pos.x, p0y = this.pos.y, p0z = this.pos.z;
        const v0x = this.vel.x, v0y = this.vel.y, v0z = this.vel.z;
        this._blockedH = false;
        this._slide(dx, dy, dz);
        // sliding along a walkable slope must not leave us with upward velocity (it would read as a jump)
        if (follow && this.vel.y > 0) this.vel.y = 0;
        // blocked by a wall on the ground: our speed along our facing is whatever is left
        if (follow && this._blockedH) this.fwdSpeed = Math.max(0, this.vel.x * Math.sin(this.yaw) + this.vel.z * Math.cos(this.yaw));

        if (follow && this._blockedH && this.cfg.ground.stepHeight > 0) {
            this._tryStepUp(p0x, p0y, p0z, v0x, v0y, v0z, dx, dz);
        }
        this._probeGround(wasGrounded);
    }

    // Swept-box move-and-slide. Updates pos, and bleeds vel into surfaces it hits.
    _slide(dx, dy, dz) {
        const skin = this.cfg.body.skin;
        for (let iter = 0; iter < 4; iter++) {
            const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
            if (len < 1e-5) return;
            const hit = this._cast(this.pos.x, this.pos.y, this.pos.z, dx, dy, dz);
            if (!hit) { this.pos.x += dx; this.pos.y += dy; this.pos.z += dz; return; }

            const n = hit.normal, ux = dx / len, uy = dy / len, uz = dz / len;
            if (hit.body) this._touch.add(hit.body);
            const travel = Math.max(0, Math.min(len, hit.distance - skin));
            this.pos.x += ux * travel; this.pos.y += uy * travel; this.pos.z += uz * travel;
            // embedded: ease out along the normal
            if (hit.distance < skin) {
                const push = Math.min(0.05, skin - hit.distance);
                this.pos.x += n.x * push; this.pos.y += n.y * push; this.pos.z += n.z * push;
            }

            if (n.y < 0.5 && n.y > -0.7) {
                this.wallNormal = this.wallNormal || { x: n.x, y: n.y, z: n.z, body: hit.body || null };
                this._blockedH = true;
                if (this.can("pushProps")) this._keepInto = this._pushProp(hit, n);
            }

            const rem = len - travel;
            let lx = ux * rem, ly = uy * rem, lz = uz * rem;
            const dn = lx * n.x + ly * n.y + lz * n.z;
            if (dn < 0) { lx -= n.x * dn; ly -= n.y * dn; lz -= n.z * dn; }
            const vn = this.vel.x * n.x + this.vel.y * n.y + this.vel.z * n.z;
            // a wall takes all our speed into it; a prop we're pushing leaves us the push speed, so we keep walking behind it
            const keep = this._keepInto || 0; this._keepInto = 0;
            const vyBefore = this.vel.y;
            if (vn < -keep) { const cut = vn + keep; this.vel.x -= n.x * cut; this.vel.y -= n.y * cut; this.vel.z -= n.z * cut; }
            // airborne and coming down (or barely rising) into a slope: projecting onto it turns speed into the slope into
            // speed UP it, which skipped the ground probe and skated us along it in the fall pose. A floor (or steep floor)
            // is something you land on, not something that lifts you: no upward speed from it.
            if (!this.grounded && n.y > 0.15 && vyBefore <= 0.5 && this.vel.y > 0) this.vel.y = 0;
            dx = lx; dy = ly; dz = lz;
        }
    }

    // Step up a low ledge: we were blocked horizontally. From the pre-move position, lift by up to stepHeight
    // (stopping short of a ceiling), repeat the horizontal move, drop back onto what is there. Kept only if it
    // gets further than the plain slide did and lands on standable ground, so walls and steep faces still block.
    _tryStepUp(p0x, p0y, p0z, v0x, v0y, v0z, dx, dz) {
        const g = this.cfg.ground, skin = this.cfg.body.skin;
        // result of the plain slide, to restore if stepping doesn't pay off
        const s = { x: this.pos.x, y: this.pos.y, z: this.pos.z, vx: this.vel.x, vy: this.vel.y, vz: this.vel.z, wn: this.wallNormal };
        const plain = Math.hypot(s.x - p0x, s.z - p0z);

        this.pos.set(p0x, p0y, p0z);
        this.vel.set(v0x, v0y, v0z);
        const up = this._cast(p0x, p0y, p0z, 0, g.stepHeight, 0);
        const rise = up ? Math.max(0, up.distance - skin) : g.stepHeight;
        let ok = false;
        if (rise > 0.02) {
            this.pos.y += rise;
            // move forward at least a few cm: from a standstill a tick's move is a few mm, too little to get past the step's face
            // (we may be resting a skin's width from it), so the step would never be found and our speed would never build
            const hl = Math.hypot(dx, dz), k = hl > 1e-6 ? Math.max(hl, this.cfg.body.skin + 0.04) / hl : 1;
            this._slide(dx * k, 0, dz * k);
            const moved = Math.hypot(this.pos.x - p0x, this.pos.z - p0z);
            if (moved > plain + 0.002) {                                      // any real progress (from a standstill it's tiny)
                const down = this._cast(this.pos.x, this.pos.y, this.pos.z, 0, -(rise + skin + 0.02), 0);
                if (down && this.standable(down)) {
                    this.pos.y -= Math.max(0, down.distance - skin);
                    ok = this.pos.y > p0y + 0.01;                                   // it only counts if we actually went up
                }
            }
        }
        if (ok) {
            this.vel.y = 0;
            this.fwdSpeed = Math.max(0, this.vel.x * Math.sin(this.yaw) + this.vel.z * Math.cos(this.yaw));   // the step didn't stop us
            this.wallNormal = null; this._blockedH = false;                     // it was a step, not a wall
            this.emit("step", { height: this.pos.y - p0y });
        } else {
            this.pos.set(s.x, s.y, s.z);
            this.vel.set(s.vx, s.vy, s.vz);
            this.wallNormal = s.wn;
        }
    }

    // Is what's in front of us (horizontal direction dx, dz) a step we can walk up onto, rather than a wall? A standable top no
    // higher than ground.stepHeight just past our front, with room to stand on it.
    stepAhead(dx, dz) {
        const g = this.cfg.ground, l = Math.hypot(dx, dz); if (l < 1e-6 || g.stepHeight <= 0) return false;
        dx /= l; dz /= l;
        const r = this.wallExtent(dx, dz) + 0.08, x = this.pos.x + dx * r, z = this.pos.z + dz * r;
        const hit = this.ray(x, this.pos.y + g.stepHeight + 0.02, z, x, this.pos.y - 0.01, z);
        if (!hit || !this.standable(hit)) return false;
        const rise = hit.point.y - this.pos.y;
        return rise > 0.005 && rise <= g.stepHeight && this.collider.fits(this.pos.x + dx * 0.1, hit.point.y + this.cfg.body.skin, this.pos.z + dz * 0.1, !this.crouching);
    }

    // Is there standable ground under us? Snaps down small drops while grounded.
    _probeGround(wasGrounded) {
        const g = this.cfg.ground, skin = this.cfg.body.skin;
        const dist = (wasGrounded && this.vel.y <= 0 ? g.stepDown : g.groundTolerance) + skin;
        let hit = null;
        if (this.vel.y <= 0.001) hit = this._cast(this.pos.x, this.pos.y, this.pos.z, 0, -dist, 0);

        const stand = hit && this.standable(hit);
        this.steepNormal = (hit && !stand && hit.normal.y > 0.15) ? { x: hit.normal.x, y: hit.normal.y, z: hit.normal.z, body: hit.body || null } : null;
        if (stand) {
            const gn = hit.normal;
            const snap = Math.max(0, hit.distance - skin);
            this.pos.y -= snap;
            this.grounded = true;
            this._climbDownTried = false;
            this._climbOnTried = false;
            this.groundNormal.set(gn.x, gn.y, gn.z);
            this.groundBody = hit.body || null;
            if (!wasGrounded) { this.emit("land", { speed: -this.vel.y }); this.sinceLand = 0; }
            if (this.vel.y < 0) this.vel.y = 0;
        } else {
            if (wasGrounded) this._leaveRide();
            this.grounded = false;
            this.groundBody = null;
        }
    }

    // ---- moving platforms ----
    // The character keeps its feet in the local space of the body it stands on and re-applies that body's
    // pose every tick, so carrying is exact for ANY motion (translation, spin, orbit, lift) and needs no
    // velocity bookkeeping. Movement math is automatically platform-relative.
    static _rot(q, x, y, z, inverse) {
        const qx = inverse ? -q.x : q.x, qy = inverse ? -q.y : q.y, qz = inverse ? -q.z : q.z, qw = q.w;
        const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
        return {
            x: x + qw * tx + (qy * tz - qz * ty),
            y: y + qw * ty + (qz * tx - qx * tz),
            z: z + qw * tz + (qx * ty - qy * tx)
        };
    }

    _carry() {
        const b = this._rideBody;
        if (!b) return;
        const q = b.rotation, bp = b.position, L = this._rideLocal;
        const w = PlatformerController._rot(q, L.x, L.y, L.z, false);
        const dx = bp.x + w.x - this.pos.x, dy = bp.y + w.y - this.pos.y, dz = bp.z + w.z - this.pos.z;

        const f = PlatformerController._rot(q, 0, 0, 1, false), h = Math.atan2(f.x, f.z);
        const d = h - this._rideHeading;
        const st = this.tagsOf(b).turnWithPlatform;
        this.yaw += Math.atan2(Math.sin(d), Math.cos(d)) * (st !== undefined ? st : this.cfg.platform.turnWithPlatform);
        this._rideHeading = h;

        if (dx * dx + dy * dy + dz * dz > 1e-10) {
            const vx = this.vel.x, vy = this.vel.y, vz = this.vel.z;
            // Collides with the world (a wall can stop a rider), but NOT with the body doing the carrying: it moved first, so a
            // face swinging toward us (hanging on a spinner's leading side) already overlaps us and would block its own carry.
            this._castSkip = b;
            this._slide(dx, dy, dz);
            this._castSkip = null;
            this.vel.set(vx, vy, vz);         // carrying is not our own motion
        }
    }

    _recordRide() {
        const b = this.grounded ? this.groundBody : this.attachBody;
        if (b && !b.is_static && (this.grounded || this.attachBody)) {
            const q = b.rotation, bp = b.position;
            this._rideLocal = PlatformerController._rot(q, this.pos.x - bp.x, this.pos.y - bp.y, this.pos.z - bp.z, true);
            const f = PlatformerController._rot(q, 0, 0, 1, false);
            if (this._rideBody !== b) this._rideHeading = Math.atan2(f.x, f.z);
            this._rideBody = b;
        } else {
            this._rideBody = null;
        }
    }

    // Surface velocity of the ridden body at our feet: linear + angular x r.
    surfaceVelocity() {
        const b = this._rideBody;
        if (!b) return { x: 0, y: 0, z: 0 };
        const lv = b.linear_velocity, av = b.angular_velocity;
        const rx = this.pos.x - b.position.x, ry = this.pos.y - b.position.y, rz = this.pos.z - b.position.z;
        return {
            x: lv.x + av.y * rz - av.z * ry,
            y: lv.y + av.z * rx - av.x * rz,
            z: lv.z + av.x * ry - av.y * rx
        };
    }

    // Leaving a moving body (jump or walking off): keep a share of its velocity.
    _leaveRide() {
        if (!this._rideBody) return;
        const sk = this.tagsOf(this._rideBody).inheritVelocity, k = sk !== undefined ? sk : this.cfg.platform.inheritVelocity;
        if (k) {
            const v = this.surfaceVelocity();
            this.vel.x += v.x * k; this.vel.y += v.y * k; this.vel.z += v.z * k;
        }
        this._rideBody = null;
    }

    // Something moved into us (spinner arm, gondola, door): push out along the contact normal.
    _depenetrate() { return this.collider.depenetrate(); }

    // One sweep of the collider from feet-position (x,y,z) by (dx,dy,dz). Returns the first hit or null.
    _cast(x, y, z, dx, dy, dz) { return this.collider.cast(x, y, z, dx, dy, dz); }
    // Bodies every sweep ignores (water, passable things, and the body carrying us during the carry), or null.
    _castIgnore() {
        let ign = PlatformerSurfaces.ignoredBodies(this.world, this._ignore);
        if (this._castSkip) ign = ign.concat([this._castSkip]);
        if (this.thrown) { const held = PlatformerCarrying.ignored(this); if (held.length) ign = ign.concat(held); }   // what we carry / just threw
        ign = this._withCharacters(ign);
        // on a pole, its own collision body doesn't push us (the handstand sits right over its top)
        if (this.pole && this.pole.body && this.actionName && this.actionName.startsWith("pole") && (this.actionName !== "poleTopJump" || this.actionTime < this.cfg.pole.topJumpPoleIgnore)) ign = ign.concat([this.pole.body]);
        return ign.length ? ign : null;
    }

    // Our own box always; every character's box when we don't collide with characters.
    _withCharacters(ign) {
        if (!this.cfg.characters.collide) { const all = PlatformerSurfaces.characterBodies(this.world); return all.size ? ign.concat([...all]) : ign; }
        return this._charBody && this._charSolid ? ign.concat([this._charBody]) : ign;
    }

    // Keep our box on the collider (size: standing / crouched; position: after every step and teleport).
    _syncCharBody() {
        const solid = !!this.cfg.characters.solid;
        const hx = this.collider.extent(1, 0), hz = this.collider.extent(0, 1), h = this._h;
        const size = hx + "|" + hz + "|" + h;
        if (solid && (!this._charBody || this._charBody._size !== size)) {
            this._setCharSolid(false);
            const b = new PhysicsBackend.RigidBody(new PhysicsBackend.BoxShape(hx, h / 2, hz), 1, { kinematic: true });
            b.collision_mask = 0; b.collision_groups = 0;
            b.platformerCharacter = this; b._size = size;
            b.isKinematicCharacter = true;     // the physics backend's flag for "a character": FPS characters and their weapons treat us as one
            this._charBody = b;
        }
        this._setCharSolid(solid);
        if (solid) {
            const b = this._charBody;
            b.position.set(this.pos.x, this.pos.y + h / 2, this.pos.z);
            b.linear_velocity.set(0, 0, 0);
            b.updateDerived();
        }
    }
    _setCharSolid(on) {
        if (on === this._charSolid || !this._charBody) { if (!on) this._charSolid = false; return; }
        const W = this.world.getWorld(), set = PlatformerSurfaces.characterBodies(this.world);
        if (on) { W.addRigidBody(this._charBody); set.add(this._charBody); }
        else { W.removeRigidBody(this._charBody); set.delete(this._charBody); }
        this._charSolid = on;
    }

    // Climb-down: walking slowly off an edge with a deep drop turns you round and hangs you from it.
    // Called on the tick we leave the ground. Stashes the ledge for ledgeHang and returns true, or returns false.
    climbDownCheck() {
        const L = this.cfg.ledge;
        if (!L.climbDown || !this.can("ledgeGrab") || this.fwdSpeed > L.climbDownMaxSpeed || this._climbDownTried) return false;
        this._climbDownTried = true;                                       // once per leaving the ground
        if (this.heightAboveGround(L.climbDownMinDrop) !== Infinity) return false;
        const sp = Math.hypot(this.vel.x, this.vel.z);
        const bx = -(sp > 0.1 ? this.vel.x / sp : Math.sin(this.yaw)), bz = -(sp > 0.1 ? this.vel.z / sp : Math.cos(this.yaw));   // back toward the edge
        const sx = this.pos.x, sy = this.pos.y, sz = this.pos.z;
        this.pos.y = sy - L.hangDrop;                                      // where the hang would put us
        const f = this.findLedge(bx, bz);
        if (!f || Math.abs(f.ledgeY - sy) > 0.25) { this.pos.set(sx, sy, sz); return false; }
        this._pendingLedge = f;
        this.emit("ledgeClimbDown", {});
        return true;
    }

    teleport(x, y, z) {
        this.pos.set(x, y, z);
        this.renderPos.x = x; this.renderPos.y = y; this.renderPos.z = z;
        this.vel.set(0, 0, 0);
        this.fwdSpeed = 0;
        this.grounded = false;
        this.groundBody = null;
        this._rideBody = null;
        this.jumpBuffer = 0;              // no input or wall contact carries across a teleport
        this.sinceWall = 99;
        this.wallNormal = this.lastWall = null;
        this._airTop = y;                 // a teleport is not a fall
        this.squishAmount = 0;
        this.setAction("fall");
        this._syncCharBody();
    }

    // ---- helpers actions use ----

    // World-space unit direction (x,z) the stick asks for, camera-relative, plus magnitude 0..1.
    // Which water volume (if any) are we in?
    _updateWater() {
        const lvl = PlatformerSurfaces.waterLevel(this.world, this.pos.x, this.pos.z, this.pos.y + this._h * 0.5);
        if (lvl === null) { this.water = null; return; }
        this.water = { level: lvl, depth: lvl - this.pos.y, headUnder: this.pos.y + this._h * 0.9 < lvl };
    }

    // May the wall with outward normal (nx, nz) be kicked / slid on? With kickRequiresFacing only if we face into it
    // (within 45 degrees).
    facingWall(nx, nz) {
        return !this.cfg.wall.kickRequiresFacing || Math.sin(this.yaw) * nx + Math.cos(this.yaw) * nz < -0.707;
    }

    // ---- walls and ledges ----
    // Half-width of our box measured along the horizontal direction (nx, nz).
    wallExtent(nx, nz) { return this.collider.extent(nx, nz); }
    // ...and the smallest of those (square-on to a wall)
    wallMinExtent() { return this.collider.minExtent(); }

    // A world ray (ignoring water / passable bodies).
    ray(sx, sy, sz, ex, ey, ez) {
        let ign = this._withCharacters(PlatformerSurfaces.ignoredBodies(this.world, this._ignore));
        if (this.thrown) { const held = PlatformerCarrying.ignored(this); if (held.length) ign = ign.concat(held); }
        return PlatformerSurfaces.ray(this.world, { x: sx, y: sy, z: sz }, { x: ex, y: ey, z: ez }, ign.length ? ign : null);
    }

    // Is there a (near-vertical) wall within `dist` along horizontal direction (dx, dz)?
    // Returns { nx, nz } (horizontal normal pointing out of the wall toward us), the contact distance and body.
    probeWall(dx, dz, dist) {
        const len = Math.hypot(dx, dz);
        if (len < 1e-6) return null;
        dx /= len; dz /= len;
        const hit = this._cast(this.pos.x, this.pos.y, this.pos.z, dx * dist, 0, dz * dist);
        if (!hit) return null;
        const n = hit.normal;
        if (Math.abs(n.y) > this.cfg.wall.maxNormalY) return null;
        const h = Math.hypot(n.x, n.z);
        if (h < 1e-3) return null;
        return { nx: n.x / h, nz: n.z / h, dist: hit.distance, dx, dz, body: hit.body || null };
    }

    // Look for a ledge ahead along (dx, dz): a wall whose top is within hand reach, with nothing above it and
    // room to stand on it. Returns the hang pose and the data the ledge actions need, or null.
    findLedge(dx, dz) {
        const L = this.cfg.ledge, b = this.cfg.body, h = b.height;
        const wall = this.probeWall(dx, dz, L.probeDist);
        if (!wall) return null;
        const nx = wall.nx, nz = wall.nz, ext = this.wallExtent(nx, nz);
        // wall plane: where our centre would be at contact, minus the box half-extent along the normal
        const cx = this.pos.x + wall.dx * wall.dist, cz = this.pos.z + wall.dz * wall.dist;
        const planeD = cx * nx + cz * nz - ext;
        const s = this.pos.x * nx + this.pos.z * nz - planeD;                 // our centre's distance to that plane
        const hx = this.pos.x - nx * (s - (ext + L.hangGap)), hz = this.pos.z - nz * (s - (ext + L.hangGap));
        const topY = this.pos.y + h + L.reachAbove + 0.1;
        // nothing tall above reach (a ledge, not a wall that goes on)
        const hi = this.ray(hx, topY, hz, hx - nx * 0.8, topY, hz - nz * 0.8);
        if (hi && Math.abs(hi.normal.y) < 0.5) return null;
        // the top surface, found by a ray down from above the wall footprint
        const inset = ext + L.hangGap + 0.2;                                   // 0.2 m inside the wall, measured from the plane
        const down = this.ray(hx - nx * inset, topY, hz - nz * inset, hx - nx * inset, this.pos.y, hz - nz * inset);   // deep: a steep top falls away fast
        if (!down || down.normal.y < Math.max(0.05, Math.cos(L.maxHangSlopeDeg * Math.PI / 180))) return null;   // how steep a top you can hang from
        if (!this.tagAllows(wall.body, "ledgeGrab") || !this.tagAllows(down.body, "ledgeGrab")) return null;
        // grab height = the EDGE itself: on a sloped top the surface 0.2 m in is well below the lip, so look right at the lip too
        const lip = ext + L.hangGap + 0.03;
        const edge = this.ray(hx - nx * lip, topY, hz - nz * lip, hx - nx * lip, this.pos.y + h * L.reachMin - 0.1, hz - nz * lip);
        const ledgeY = edge && edge.normal.y >= 0.2 ? edge.point.y : down.point.y;
        if (ledgeY < this.pos.y + h * L.reachMin || ledgeY > this.pos.y + h + L.reachAbove) return null;
        // There must be an EDGE: just under the lip the face is still a wall, and the top meets it at an angle. A sphere or a
        // capsule's rounded end has a "wall" and a "top" too, but the surface curves from one into the other with no corner.
        const topN = edge && edge.normal.y >= 0.2 ? edge.normal : down.normal;
        if (L.requireEdge) {
        const under = this.ray(hx + nx * 0.2, ledgeY - L.edgeProbeDepth, hz + nz * 0.2, hx - nx * (ext + 0.6), ledgeY - L.edgeProbeDepth, hz - nz * (ext + 0.6));
        if (!under || Math.abs(under.normal.y) > this.cfg.wall.maxNormalY) return null;
        const crease = Math.acos(Math.max(-1, Math.min(1, under.normal.x * topN.x + under.normal.y * topN.y + under.normal.z * topN.z)));
        if (crease < L.minEdgeDeg * Math.PI / 180) return null;
        }
        // Can we CLIMB it? Only if the top is standable and there is room. Either way we can hang; `stand` is null if not.
        // The top may be sloped, so lower the standing box onto it and take where it comes to rest.
        const stx = hx - nx * (ext + L.standInset), stz = hz - nz * (ext + L.standInset);
        let stand = null;
        if (this.standable(down)) {
            const y = this.collider.rest(stx, ledgeY + 0.6, ledgeY - 0.4, stz);
            if (y !== null) stand = { x: stx, y, z: stz };
        }
        return { nx, nz, ext, ledgeY, hang: { x: hx, z: hz }, stand, body: down.body || wall.body };
    }

    // Convex-corner search while moving along tangent (tx, tz) on a wall with normal (nx, nz): is there an
    // adjoining face just past the corner? Returns the new normal and the centre position to move to.
    findWrap(nx, nz, tx, tz, yProbe) {
        const b = this.cfg.body, extN = this.wallExtent(nx, nz), extT = this.wallExtent(tx, tz);
        const sx = this.pos.x + tx * (extT + 0.1) - nx * (extN + 0.3), sz = this.pos.z + tz * (extT + 0.1) - nz * (extN + 0.3);
        const len = extT + 0.1 + 0.9;
        const hit = this.ray(sx, yProbe, sz, sx - tx * len, yProbe, sz - tz * len);
        if (!hit) return null;
        const hn = hit.normal, hh = Math.hypot(hn.x, hn.z);
        if (hh < 0.5 || Math.abs(hn.y) > 0.35) return null;
        const n2x = hn.x / hh, n2z = hn.z / hh;
        if (n2x * tx + n2z * tz < 0.25) return null;                           // must face (at least partly) the way we were moving: any real corner, not just square ones
        const ext2 = this.wallExtent(n2x, n2z);
        return { nx: n2x, nz: n2z, x: hit.point.x + n2x * (ext2 + this.cfg.ledge.hangGap), z: hit.point.z + n2z * (ext2 + this.cfg.ledge.hangGap) };
    }

    // ---- body-local helpers (for hanging / mantling on a body that moves) ----
    toLocal(body, x, y, z) {
        const bp = body.position;
        return PlatformerController._rot(body.rotation, x - bp.x, y - bp.y, z - bp.z, true);
    }
    toWorld(body, l) {
        const bp = body.position, w = PlatformerController._rot(body.rotation, l.x, l.y, l.z, false);
        return { x: bp.x + w.x, y: bp.y + w.y, z: bp.z + w.z };
    }

    // ---- pushing props ----
    // A dynamic body light enough (cfg.push.maxMass) is pushable. Pushing doesn't add impulses (they pile up and launch light
    // props): while we press into it, the prop is GIVEN the push speed along the push (slower the heavier it is), its sideways
    // drift and spin are removed, and we keep that same speed into it, so we walk along behind it. Let go and it stops.
    static NO_TAGS = Object.freeze({});

    // A prop's tags can say pushable: false (never) or true (whatever it weighs), and pushSpeed (m/s, instead of by mass).
    static pushableBody(body, cfg, tags) {
        if (!body || body.is_static || !(body._mass > 0) || body.bodyType === 1) return false;
        if (tags && tags.pushable !== undefined) return !!tags.pushable;
        return body._mass <= cfg.push.maxMass;
    }
    pushSpeedFor(body) {
        const s = this.tagsOf(body); if (s.pushSpeed !== undefined) return s.pushSpeed;
        const p = this.cfg.push; return p.speed * Math.min(1, Math.sqrt(p.referenceMass / body._mass));
    }

    // Called by the slide when we hit `hit` with normal n. Returns how much speed into it we keep (0 = it's not pushable).
    _pushProp(hit, n) {
        const body = hit.body, p = this.cfg.push;
        if (!PlatformerController.pushableBody(body, this.cfg, this.tagsOf(body)) || !this.grounded) return 0;
        const h = Math.hypot(n.x, n.z); if (h < 0.5) return 0;
        const dx = -n.x / h, dz = -n.z / h, into = this.vel.x * dx + this.vel.z * dz;
        if (into <= 0.05) return 0;
        const speed = Math.min(into, this.pushSpeedFor(body));
        const v = body.linear_velocity;
        v.x = dx * speed; v.z = dz * speed;                                 // exactly the push speed along the push
        if (p.noSpin && body.angular_velocity) body.angular_velocity.set(0, 0, 0);
        if (body.wakeUp) body.wakeUp();
        this.pushing = this.cfg.push.animHold; this._pushBody = body; this._sincePush = 0;
        return speed;
    }
    // Stopped pushing: the prop stops too (cfg.push.stopOnRelease) instead of sliding off on its own. Only after a short grace
    // (cfg.push.releaseGrace): a prop moving ahead of us loses contact for a tick or two while we're still pushing it.
    _releasePush(dt) {
        if (!this._pushBody) return;
        this._sincePush = (this._sincePush || 0) + dt;
        if (this._sincePush < this.cfg.push.releaseGrace) return;
        if (this.cfg.push.stopOnRelease) { const v = this._pushBody.linear_velocity; v.x = 0; v.z = 0; }
        this._pushBody = null;
    }

    static desiredDirection(cmd) {
        const mx = cmd.moveX, my = cmd.moveY;
        let m = Math.sqrt(mx * mx + my * my);
        if (m < 0.001) return { x: 0, z: 0, mag: 0, yaw: 0 };
        const sy = Math.sin(cmd.camYaw), cy = Math.cos(cmd.camYaw);
        // forward = (sy, cy); right = (-cy, sy) because +x is to the LEFT when facing +z
        const wx = (sy * my + -cy * mx) / m, wz = (cy * my + sy * mx) / m;
        return { x: wx, z: wz, mag: Math.min(1, m), yaw: Math.atan2(wx, wz) };
    }

    static turnToward(cur, target, maxStep) {
        let d = target - cur;
        d = Math.atan2(Math.sin(d), Math.cos(d));
        return cur + Math.max(-maxStep, Math.min(maxStep, d));
    }
}
