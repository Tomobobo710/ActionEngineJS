// actionengine/character/platformer/core/enemies.js — PlatformerEnemies: simple cartoon baddies that walk about, notice the player, and attack.
//
// Every enemy runs the same small brain: wander near home -> notice the player (within `sight`) -> chase -> wind up -> attack
// -> recover. What differs is data: a type is a plain object (see TYPES), and add(type, x, y, z, overrides) places one, so a
// game makes new baddies by copying a type and changing numbers. Nothing here knows about any particular level.
//
//   const enemies = new PlatformerEnemies(world, { sfx: character.sfx });
//   enemies.add("stomper", 4, 0, 8);
//   enemies.attach(character);                      // they come back when the player respawns
//   per fixed tick, BEFORE world.fixed_update:      enemies.fixedUpdate(dt, character.controller)
//   per frame:                                      enemies.update(alpha); scene.push(...enemies.getRenderObjects())
//
// How they touch the rest of the controller (no special cases anywhere else):
//   * each enemy is a kinematic box in the physics world, so the player stands on it, bumps it, and the camera sees past it;
//   * it is tagged `hittable`, so punches, kicks, weapon swings, shots, thrown things and stomps all reach onHit;
//   * attack "touch" uses the ordinary `damage` surface tag (bumping it hurts); "punch" and "spit" call player.hurt(amount,
//     from), so a raised shield blocks them and the player is knocked away from the enemy.
//
// Type fields (metres, seconds, radians unless named "Deg"):
//   height, width             the box (and the drawing is scaled to height)
//   hp                        hits to kill (a hit's damage = its strength, at least 1)
//   walkSpeed, chaseSpeed     m/s; turnSpeed rad/s
//   sight, home               notices the player within sight; never strays further than home from where it was placed
//   wander                    true: ambles about when it hasn't noticed anyone
//   attack                    { kind: "touch" | "punch" | "spit", damage, range, windup, active, recover, knockSpeed, knockHeight,
//                               spit: { speed, gravity, radius, life } }
//   stomp                     what landing on it does: "die" | "hurt" (one hit) | "stun" (stunTime) | "none"
//   look                      parts: [colour, x, y, z, sx, sy, sz, roll, role, shape] in a 1 m tall model, facing +z; s* are
//                             half-sizes; role animates it; shape "box" for a box (default a ball)
//                             ("body", "footL", "footR", "handL", "handR", "mouth", or none)
//   sounds                    { notice, windup, attack, hurt, die, stomp } sound names for the character's audio (null: silent)
class PlatformerEnemies {
    static TYPES = {
        // a little guy, half your height: bumps into you, flattened by a stomp
        stomper: {
            height: 0.75, width: 0.6, hp: 1,
            walkSpeed: 0.8, chaseSpeed: 2.2, turnSpeed: 5, sight: 7, home: 6, wander: true,
            attack: { kind: "touch", damage: 1 },
            stomp: "die",
            sounds: { notice: "e_notice", hurt: "e_hurt", die: "e_pop", stomp: "e_squish" },
            look: [
                ["#4fae4a", 0, 0.47, 0, 0.5, 0.44, 0.46, 0, "body"],
                ["#3d8f39", 0, 0.9, -0.02, 0.06, 0.12, 0.06, 0.3, "body"],            // a tuft
                ["#3d8f39", 0.06, 0.88, -0.04, 0.05, 0.1, 0.05, -0.5, "body"],
                ["#ffffff", 0.15, 0.62, 0.37, 0.12, 0.15, 0.07, 0, "body"],             // eyes
                ["#ffffff", -0.15, 0.62, 0.37, 0.12, 0.15, 0.07, 0, "body"],
                ["#1a1a1a", 0.13, 0.6, 0.42, 0.05, 0.07, 0.03, 0, "body"],
                ["#1a1a1a", -0.13, 0.6, 0.42, 0.05, 0.07, 0.03, 0, "body"],
                ["#1a3a18", 0.15, 0.79, 0.37, 0.13, 0.03, 0.04, 0.45, "body"],          // cross brows
                ["#1a3a18", -0.15, 0.79, 0.37, 0.13, 0.03, 0.04, -0.45, "body"],
                ["#5a1a1a", 0, 0.35, 0.36, 0.26, 0.11, 0.1, 0, "mouth"],
                ["#ffffff", 0.055, 0.387, 0.45, 0.032, 0.04, 0.02, 0, "mouth", "box"],           // two buck teeth
                ["#ffffff", -0.055, 0.387, 0.45, 0.032, 0.04, 0.02, 0, "mouth", "box"],
                ["#f0f0f0", 0.55, 0.4, 0.06, 0.11, 0.11, 0.11, 0, "handL"],
                ["#f0f0f0", -0.55, 0.4, 0.06, 0.11, 0.11, 0.11, 0, "handR"],
                ["#6a4226", 0.18, 0.07, 0.04, 0.15, 0.08, 0.2, 0, "footL"],
                ["#6a4226", -0.18, 0.07, 0.04, 0.15, 0.08, 0.2, 0, "footR"]
            ]
        },
        // your height: keeps its distance, puffs up, and lobs a fireball at you (a shield blocks it); two hits
        spitter: {
            height: 1.5, width: 1.0, hp: 2,
            walkSpeed: 0.7, chaseSpeed: 1.6, turnSpeed: 3, sight: 12, home: 8, wander: true,
            attack: { kind: "spit", damage: 1, range: 9, near: 3.5, windup: 0.7, recover: 1.1, cooldown: 1.2, knockSpeed: 6,
                spit: { speed: 7, gravity: 9, radius: 0.22, life: 4 } },
            stomp: "hurt",
            sounds: { notice: "e_notice", windup: "e_inhale", attack: "e_spit", hurt: "e_hurt", die: "e_pop", stomp: "e_hurt", impact: "e_fizz" },
            look: [
                ["#ef7a2c", 0, 0.5, 0, 0.48, 0.47, 0.45, 0, "body"],
                ["#ffd23a", 0.2, 0.93, -0.02, 0.06, 0.15, 0.06, -0.45, "body"],           // horns
                ["#ffd23a", -0.2, 0.93, -0.02, 0.06, 0.15, 0.06, 0.45, "body"],
                ["#ffffff", 0.15, 0.73, 0.35, 0.12, 0.1, 0.07, 0, "body"],                // squinty eyes
                ["#ffffff", -0.15, 0.73, 0.35, 0.12, 0.1, 0.07, 0, "body"],
                ["#1a1a1a", 0.13, 0.72, 0.415, 0.05, 0.055, 0.03, 0, "body"],
                ["#1a1a1a", -0.13, 0.72, 0.415, 0.05, 0.055, 0.03, 0, "body"],
                ["#6a1e0a", 0.16, 0.84, 0.35, 0.14, 0.035, 0.05, 0.4, "body"],            // brows
                ["#6a1e0a", -0.16, 0.84, 0.35, 0.14, 0.035, 0.05, -0.4, "body"],
                ["#3a0c0a", 0, 0.42, 0.36, 0.3, 0.2, 0.12, 0, "mouth"],                   // the big mouth
                ["#ffae2a", 0, 0.39, 0.45, 0.14, 0.08, 0.03, 0, "mouth"],                 // fire in its throat
                ["#ffffff", 0.18, 0.512, 0.433, 0.025, 0.04, 0.02, 0, "mouth", "box"],       // fangs: two from the top lip...
                ["#ffffff", -0.18, 0.512, 0.433, 0.025, 0.04, 0.02, 0, "mouth", "box"],
                ["#ffffff", 0.21, 0.313, 0.416, 0.022, 0.035, 0.02, 0, "mouth", "box"],     // ...two from the bottom
                ["#ffffff", -0.21, 0.313, 0.416, 0.022, 0.035, 0.02, 0, "mouth", "box"],
                ["#f0f0f0", 0.55, 0.42, 0.06, 0.1, 0.1, 0.1, 0, "handL"],
                ["#f0f0f0", -0.55, 0.42, 0.06, 0.1, 0.1, 0.1, 0, "handR"],
                ["#5a3420", 0.18, 0.06, 0.04, 0.14, 0.07, 0.19, 0, "footL"],
                ["#5a3420", -0.18, 0.06, 0.04, 0.14, 0.07, 0.19, 0, "footR"]
            ]
        },
        // half as tall again as you: walks up, winds up a haymaker and punches hard (a shield blocks it; back off and it
        // whiffs). A stomp only stuns it; four hits
        bruiser: {
            height: 2.25, width: 1.4, hp: 4,
            walkSpeed: 0.6, chaseSpeed: 1.5, turnSpeed: 2.2, sight: 9, home: 8, wander: true,
            attack: { kind: "punch", damage: 2, range: 1.9, windup: 0.75, active: 0.18, recover: 0.9, cooldown: 0.6,
                arcDeg: 70, lunge: 3, knockSpeed: 11, knockHeight: 1.2 },
            stomp: "stun", stunTime: 2,
            sounds: { notice: "e_grunt", windup: "e_grunt", attack: "e_swing", hit: "e_punch", hurt: "e_hurt", die: "e_pop", stomp: "e_bonk" },
            look: [
                ["#7a48c2", 0, 0.5, 0, 0.52, 0.48, 0.46, 0, "body"],
                ["#3a2060", 0, 0.98, -0.02, 0.05, 0.06, 0.16, 0, "body", "box"],       // flat-top mohawk
                ["#ffffff", 0.14, 0.66, 0.38, 0.09, 0.07, 0.06, 0, "body"],             // small mean eyes
                ["#ffffff", -0.14, 0.66, 0.38, 0.09, 0.07, 0.06, 0, "body"],
                ["#1a1a1a", 0.13, 0.655, 0.43, 0.04, 0.045, 0.025, 0, "body"],
                ["#1a1a1a", -0.13, 0.655, 0.43, 0.04, 0.045, 0.025, 0, "body"],
                ["#2a1648", 0, 0.715, 0.4, 0.25, 0.035, 0.05, 0, "body", "box"],       // one big brow
                ["#2a0e1a", 0, 0.36, 0.37, 0.24, 0.07, 0.1, 0, "mouth"],                // a flat grumpy mouth...
                ["#ffffff", 0.13, 0.36, 0.44, 0.028, 0.055, 0.02, 0, "mouth", "box"],    // ...and an underbite: two tusks
                ["#ffffff", -0.13, 0.36, 0.44, 0.028, 0.055, 0.02, 0, "mouth", "box"],
                ["#d8342c", 0.6, 0.5, 0.18, 0.2, 0.2, 0.2, 0, "handL"],                 // boxing gloves
                ["#d8342c", -0.6, 0.5, 0.18, 0.2, 0.2, 0.2, 0, "handR"],
                ["#f0f0f0", 0.6, 0.38, 0.12, 0.13, 0.05, 0.13, 0, "handL"],              // glove cuffs
                ["#f0f0f0", -0.6, 0.38, 0.12, 0.13, 0.05, 0.13, 0, "handR"],
                ["#3a2a22", 0.2, 0.05, 0.04, 0.16, 0.07, 0.2, 0, "footL"],
                ["#3a2a22", -0.2, 0.05, 0.04, 0.16, 0.07, 0.2, 0, "footR"]
            ]
        }
    };

    constructor(world, o = {}) {
        this.world = world;
        this.sfx = o.sfx || null;
        this.list = [];
        this._live = [];
        this._pool = {};
        this.shots = [];
        this.puffs = [];
    }

    // Place an enemy. `type` is a name in TYPES or a type object; `over` changes any of its fields for this one.
    add(type, x, y, z, over = {}) {
        const T = typeof type === "string" ? PlatformerEnemies.TYPES[type] : type;
        const def = { ...T, ...over, attack: { ...(T.attack || {}), ...(over.attack || {}) }, sounds: { ...(T.sounds || {}), ...(over.sounds || {}) } };
        const e = { def, name: over.name || (typeof type === "string" ? type : "enemy") + this.list.length, home: { x, y, z }, yaw: over.yaw || 0 };
        const body = new ActionPhysicsBox3D(def.width, def.height, def.width, 0, new Vector3(x, y + def.height / 2, z), "#000000", { kinematic: true, isVisible: false });
        body.name = e.name;
        body.isStatic = false;
        body.body.tags = { hittable: true, onHit: (o, info) => this._onHit(e, info), cameraSeeThrough: true, enemy: e,
            ledgeGrab: false, wallKick: false, wallSlide: false };   // not something to hang off or kick from
        e.object = body;
        e.parts = def.look.map((p) => ({ p, o: p[9] === "box" ? PlatformerEnemies._box(p[0]) : this._part(p[0]) }));
        this.list.push(e);
        this._reset(e);
        return e;
    }

    // they come back (full health, at home) whenever the player respawns
    attach(character) { character.listeners.push((ev) => { if (ev.type === "respawn") this.resetAll(); }); }
    resetAll() { for (const e of this.list) this._reset(e); this.shots.length = 0; }

    _reset(e) {
        Object.assign(e, { x: e.home.x, y: e.home.y, z: e.home.z, vx: 0, vy: 0, vz: 0, hp: e.def.hp, state: "idle", t: 0, flash: 0,
            dead: false, deadT: 0, stompGuard: false, squash: 1, wanderYaw: e.yaw, wanderT: 0, walkPhase: 0, cooldown: 0 });
        e.px = e.x; e.py = e.y; e.pz = e.z; e.pyaw = e.yaw;
        if (!e.inWorld) { e.object.body._hitBy = null; e.object._hitBy = null; this.world.addObject(e.object); e.inWorld = true; }
        e.object.body.tags.damage = e.def.attack.kind === "touch" ? e.def.attack.damage : 0;
        this._place(e, 1 / 60);
    }

    _say(e, key, vol = 0.8) { const n = e.def.sounds[key]; if (n && this.sfx) this.sfx.play(n, vol); }

    // ---------------------------------------------------------------- one fixed tick
    fixedUpdate(dt, player) {
        for (const e of this.list) {
            e.px = e.x; e.py = e.y; e.pz = e.z; e.pyaw = e.yaw;
            if (e.dead) { e.deadT += dt; continue; }
            this._think(e, dt, player);
            this._move(e, dt);
            this._place(e, dt);
        }
        this._shots(dt, player);
    }

    _think(e, dt, pl) {
        const D = e.def, A = D.attack;
        e.t += dt; e.flash = Math.max(0, e.flash - dt);  e.cooldown = Math.max(0, e.cooldown - dt);
        const alive = pl && pl.actionName !== "dead";
        const dx = alive ? pl.pos.x - e.x : 0, dz = alive ? pl.pos.z - e.z : 0, dist = Math.hypot(dx, dz);
        const fromHome = Math.hypot(e.x - e.home.x, e.z - e.home.z);
        if (e.stompGuard && (!alive || dist > D.width / 2 + 0.5)) e.stompGuard = false;
        const sees = alive && dist < D.sight && Math.abs(pl.pos.y - e.y) < 3 && Math.hypot(pl.pos.x - e.home.x, pl.pos.z - e.home.z) < D.home + D.sight * 0.5;
        let speed = 0, face = null;
        switch (e.state) {
            case "stunned":
            case "hurt":
                if (e.t > (e.state === "stunned" ? (D.stunTime || 2) : 0.4)) this._go(e, "idle");
                break;
            case "idle":
                if (sees) { this._go(e, "chase"); this._say(e, "notice", 0.6); e.vy = 2.2; break; }
                if (fromHome > D.home) { face = Math.atan2(e.home.x - e.x, e.home.z - e.z); speed = D.walkSpeed; }
                else if (D.wander) {
                    e.wanderT -= dt;
                    if (e.wanderT <= 0) { e.wanderT = 1.5 + Math.random() * 2.5; e.wandering = Math.random() < 0.6; e.wanderYaw = e.yaw + (Math.random() - 0.5) * 2.5; }
                    if (e.wandering) { face = e.wanderYaw; speed = D.walkSpeed; }
                }
                break;
            case "chase":
                if (!sees) { this._go(e, "idle"); break; }
                face = Math.atan2(dx, dz);
                if (A.kind === "touch") speed = D.chaseSpeed;
                else if (A.kind === "punch") {                               // walk up; swing once in reach and facing
                    const off = Math.abs(Math.atan2(Math.sin(face - e.yaw), Math.cos(face - e.yaw)));
                    if (dist > A.range * 0.8) speed = D.chaseSpeed;
                    if (dist <= A.range && e.cooldown <= 0 && off < 0.35) { this._go(e, "windup"); this._say(e, "windup", 0.7); }
                }
                else if (A.kind === "spit") {
                    if (dist > A.range) speed = D.chaseSpeed;                 // close in to range; stand and shoot from there
                    const off = Math.abs(Math.atan2(Math.sin(face - e.yaw), Math.cos(face - e.yaw)));
                    if (dist <= A.range && e.cooldown <= 0 && off < 0.25) { this._go(e, "windup"); this._say(e, "windup", 0.7); }
                }
                break;
            case "windup":                                                   // puffing up, still turning to follow you
                face = alive ? Math.atan2(dx, dz) : null;
                if (e.t >= A.windup) {
                    if (A.kind === "spit" && alive) { this._spit(e, pl); this._go(e, "recover"); }
                    else if (A.kind === "punch") { this._go(e, "strike"); e.struck = false; this._say(e, "attack", 0.9);
                        e.vx += Math.sin(e.yaw) * (A.lunge || 0); e.vz += Math.cos(e.yaw) * (A.lunge || 0); }
                    else this._go(e, "recover");
                }
                break;
            case "strike":                                                   // the fist is out: hits once, in front, in reach
                if (!e.struck && alive && dist < A.range + 0.35 && pl.pos.y < e.y + D.height && pl.pos.y + 1.5 > e.y) {
                    const fwd = Math.sin(e.yaw) * dx + Math.cos(e.yaw) * dz;
                    if (fwd > 0 && Math.acos(Math.min(1, fwd / Math.max(1e-4, dist))) < (A.arcDeg || 60) * Math.PI / 180) {
                        e.struck = true;
                        if (pl.hurt(A.damage, e.object, { knockSpeed: A.knockSpeed, up: A.knockHeight })) this._say(e, "hit", 1);
                    }
                }
                if (e.t >= (A.active || 0.15)) this._go(e, "recover");
                break;
            case "recover":
                if (e.t >= A.recover) { e.cooldown = A.cooldown || 0; this._go(e, sees ? "chase" : "idle"); }
                break;
        }
        // bumping into the player: a touch attack hurts (away from us); nobody walks through the player
        if (alive && dist < D.width / 2 + 0.4 && pl.pos.y < e.y + D.height * 0.75 && pl.pos.y + 1.4 > e.y) {
            if (A.kind === "touch" && e.state !== "stunned" && e.state !== "hurt") pl.hurt(A.damage, e.object, { knockSpeed: A.knockSpeed, up: A.knockHeight });
            const f = Math.sin(e.yaw) * dx + Math.cos(e.yaw) * dz;
            if (f > 0) speed = 0;
        }
        if (face !== null) {
            let d = face - e.yaw; d = Math.atan2(Math.sin(d), Math.cos(d));
            e.yaw += Math.max(-D.turnSpeed * dt, Math.min(D.turnSpeed * dt, d));
        }
        // walking: don't walk off ledges or into walls (turn round instead)
        if (speed > 0) {
            const fx = Math.sin(e.yaw), fz = Math.cos(e.yaw), reach = D.width / 2 + 0.25;
            const wall = this._ray(e, e.x, e.y + D.height * 0.5, e.z, e.x + fx * reach, e.y + D.height * 0.5, e.z + fz * reach);
            const ax = e.x + fx * reach, az = e.z + fz * reach;
            const floor = this._ray(e, ax, e.y + 0.4, az, ax, e.y - 0.8, az);
            if (wall || !floor) { speed = 0; e.wanderYaw = e.yaw + Math.PI; e.wanderT = 1; }
        }
        const k = Math.min(1, dt * 10), tx = Math.sin(e.yaw) * speed, tz = Math.cos(e.yaw) * speed;
        if (e.state !== "hurt") { e.vx += (tx - e.vx) * k; e.vz += (tz - e.vz) * k; }
        else { const f = Math.exp(-4 * dt); e.vx *= f; e.vz *= f; }
        e.walkPhase += Math.hypot(e.vx, e.vz) * dt * 9 / Math.max(0.5, D.height);
    }
    _go(e, s) { e.state = s; e.t = 0; }

    // a fireball from the mouth, lobbed to land on the player's chest
    _spit(e, pl) {
        const D = e.def, S = D.attack.spit, H = D.height, fx = Math.sin(e.yaw), fz = Math.cos(e.yaw);
        const x = e.x + fx * (D.width / 2 + 0.1), y = e.y + 0.42 * H, z = e.z + fz * (D.width / 2 + 0.1);
        const tx = pl.pos.x, ty = pl.pos.y + 0.8, tz = pl.pos.z, d = Math.hypot(tx - x, tz - z);
        const T = Math.max(0.3, d / S.speed);
        this.shots.push({ e, x, y, z, px: x, py: y, pz: z, vx: (tx - x) / T, vy: (ty - y + 0.5 * S.gravity * T * T) / T, vz: (tz - z) / T, t: 0, S, A: D.attack });
        this._say(e, "attack", 0.9);
    }
    _shots(dt, pl) {
        for (let i = this.shots.length - 1; i >= 0; i--) {
            const b = this.shots[i], S = b.S;
            b.px = b.x; b.py = b.y; b.pz = b.z;
            b.vy -= S.gravity * dt; b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt; b.t += dt;
            // the player: within reach of the ball anywhere along their height
            let hit = false;
            if (pl && pl.actionName !== "dead" && Math.hypot(pl.pos.x - b.x, pl.pos.z - b.z) < S.radius + 0.35 && b.y > pl.pos.y - S.radius && b.y < pl.pos.y + 1.5 + S.radius) {
                const l = Math.hypot(b.vx, b.vz) || 1;
                pl.hurt(b.A.damage, { x: b.x - b.vx / l, z: b.z - b.vz / l }, { knockSpeed: b.A.knockSpeed });   // knocked along its flight
                hit = true;
            }
            // anything solid
            const w = !hit && this._ray(b.e, b.px, b.py, b.pz, b.x, b.y, b.z);
            if (hit || w || b.t > S.life) {
                const p = w ? w.point : b;
                this._burst(p.x, p.y, p.z, ["#ffe04a", "#ff8a1a", "#e8431a", "#6a6a6a"], 10, 0.22);
                if (this.sfx && b.e.def.sounds.impact) this.sfx.play(b.e.def.sounds.impact, 0.7);
                this.shots.splice(i, 1);
                continue;
            }
            // a smoky trail
            if (Math.random() < 0.7) this.puffs.push({ color: Math.random() < 0.5 ? "#ff8a1a" : "#ffc23a", x: b.x, y: b.y, z: b.z, vx: 0, vy: 0.4, vz: 0, age: 0, life: 0.25 + Math.random() * 0.15, r0: S.radius * 0.8, r1: S.radius * 0.2, a0: 1 });
        }
    }
    _burst(x, y, z, colors, n, size) {
        for (let i = 0; i < n; i++) {
            const a = Math.random() * Math.PI * 2, s = 1 + Math.random() * 2.5;
            this.puffs.push({ color: colors[i % colors.length], x, y, z, vx: Math.cos(a) * s, vy: 0.5 + Math.random() * 2, vz: Math.sin(a) * s,
                age: 0, life: 0.3 + Math.random() * 0.3, r0: size * 0.6, r1: size * 0.15, a0: 1 });
        }
    }

    // gravity and the ground under it
    _move(e, dt) {
        e.vy -= 20 * dt;
        e.x += e.vx * dt; e.z += e.vz * dt; e.y += e.vy * dt;
        const hit = this._ray(e, e.x, e.y + 0.5, e.z, e.x, e.y - 0.3, e.z);
        if (hit && e.vy <= 0 && hit.point.y >= e.y - 0.3) { e.y = hit.point.y; e.vy = 0; e.grounded = true; } else e.grounded = false;
        if (e.y < -30) { e.x = e.home.x; e.y = e.home.y; e.z = e.home.z; e.vy = 0; }
    }
    _ray(e, sx, sy, sz, ex, ey, ez) {
        const ign = [e.object.body.backendBody, ...PlatformerSurfaces.characterBodies(this.world)];
        for (const o of this.list) if (o !== e && o.inWorld) ign.push(o.object.body.backendBody);
        return PlatformerSurfaces.ray(this.world, { x: sx, y: sy, z: sz }, { x: ex, y: ey, z: ez }, ign);
    }
    // put the body where the enemy is, with the velocity that carries it to where it will be (as for moving platforms)
    _place(e, dt) {
        const b = e.object.body, h = e.def.height / 2;
        b.position = { x: e.px, y: e.py + h, z: e.pz };
        b.linearVelocity = { x: (e.x - e.px) / dt, y: (e.y - e.py) / dt, z: (e.z - e.pz) / dt };
    }

    // ---------------------------------------------------------------- getting hit
    _onHit(e, info) {
        if (e.dead) return;
        const D = e.def;
        if (info.type === "stomp") {
            if (e.stompGuard) return;                                      // bouncing on its head counts once: get off and stomp again
            e.stompGuard = true;
            this._say(e, "stomp", 0.9);
            if (D.stomp === "die") return this._die(e, true);
            if (D.stomp === "stun") { this._go(e, "stunned"); e.flash = 0.3; e.squashHit = 1; return; }
            if (D.stomp === "none") return;
        }
        e.hp -= Math.max(1, Math.round(info.strength || 1));
        const k = info.type === "stomp" ? 0 : 2.5 + 1.2 * (info.strength || 1);
        e.vx = info.dir.x * k; e.vz = info.dir.z * k; if (k) e.vy = 3;
        e.flash = 0.35;
        if (e.hp <= 0) return this._die(e, false);
        this._go(e, "hurt"); this._say(e, "hurt");
    }
    _die(e, flat) {
        e.dead = true; e.deadT = 0; e.flat = flat; e.object.body.tags.damage = 0;
        if (e.inWorld) { this.world.removeObject(e.object); e.inWorld = false; }      // gone at once (the drawing plays out)
        if (!flat) this._say(e, "die");
        for (let i = 0; i < 8; i++) {
            const a = Math.random() * Math.PI * 2, s = 1 + Math.random() * 2;
            this.puffs.push({ color: "#e8e4dc", x: e.x, y: e.y + e.def.height * 0.4, z: e.z, vx: Math.cos(a) * s, vy: 1 + Math.random() * 2, vz: Math.sin(a) * s,
                age: 0.2 + Math.random() * 0.1 - (flat ? 0 : 0.2), life: 0.5 + Math.random() * 0.3, r0: 0.05, r1: 0.18 * Math.max(1, e.def.height), a0: 0.8 });
        }
    }

    // ---------------------------------------------------------------- drawing
    // One triangle list per colour and size, shared by every part that uses it: the renderer uploads a list once and draws it
    // many times (a new list under a known mesh is taken as changed geometry and uploaded again, every frame).
    static _sphere(color, n = 24, m = 16) {
        const key = color + "/" + n, cache = PlatformerEnemies._tris || (PlatformerEnemies._tris = {});
        const o = new RenderableObject();
        o.triangles = cache[key] || (cache[key] = PlatformerEnemies._sphereTris(color, n, m));
        o.isStatic = true; o.castsShadow = true;
        o.name = "platformerEnemyPart";
        return o;
    }
    // a box from -1 to 1 on each axis (scaled by the part's half-sizes), flat-shaded, shared per colour like the balls
    static _box(color) {
        const cache = PlatformerEnemies._tris || (PlatformerEnemies._tris = {}), key = color + "/box";
        if (!cache[key]) {
            const tris = [], V = (x, y, z) => new Vector3(x, y, z);
            // each face: normal axis and two in-face axes ordered so (u x v) = normal (counter-clockwise from outside)
            for (const [n, u, v] of [[[1,0,0],[0,1,0],[0,0,1]], [[-1,0,0],[0,0,1],[0,1,0]], [[0,1,0],[0,0,1],[1,0,0]],
                                     [[0,-1,0],[1,0,0],[0,0,1]], [[0,0,1],[1,0,0],[0,1,0]], [[0,0,-1],[0,1,0],[1,0,0]]]) {
                const c = (a, b) => V(n[0] + u[0] * a + v[0] * b, n[1] + u[1] * a + v[1] * b, n[2] + u[2] * a + v[2] * b);
                const q = [c(-1, -1), c(1, -1), c(1, 1), c(-1, 1)], N = V(n[0], n[1], n[2]);
                for (const [i, j, k] of [[0, 1, 2], [0, 2, 3]]) { const t = new Triangle(q[i], q[j], q[k], color); t.vertexNormals = [N, N, N]; tris.push(t); }
            }
            cache[key] = tris;
        }
        const o = new RenderableObject();
        o.triangles = cache[key]; o.isStatic = true; o.castsShadow = true; o.name = "platformerEnemyPart";
        return o;
    }
    // colours that glow (emissive, RGB 0..1): fire, and the fire in a spitter's throat
    static GLOW = { "#ff6a1a": [1, 0.35, 0.05], "#ffd84a": [1, 0.8, 0.25], "#ff8a1a": [1, 0.45, 0.08], "#ffc23a": [1, 0.7, 0.2],
        "#ffe04a": [1, 0.85, 0.3], "#e8431a": [0.8, 0.2, 0.03], "#ffae2a": [1, 0.55, 0.1] };
    static _sphereTris(color, n, m) {
        const tris = [], P = (i, j) => { const a = i / n * Math.PI * 2, b = j / m * Math.PI; return new Vector3(Math.sin(b) * Math.cos(a), Math.cos(b), Math.sin(b) * Math.sin(a)); };
        for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) {
            const a = P(i, j), b = P(i + 1, j), c = P(i + 1, j + 1), d = P(i, j + 1);
            const glow = PlatformerEnemies.GLOW[color];
            const add = (x, y, z) => { const t = new Triangle(x, y, z, color); t.vertexNormals = [x.clone(), y.clone(), z.clone()]; if (glow) t.emissive = glow; tris.push(t); };
            if (j > 0) add(a, b, c);              // wound counter-clockwise seen from outside (front faces out)
            if (j < m - 1) add(a, c, d);
        }
        return tris;
    }
    _part(color) { return PlatformerEnemies._sphere(color); }
    _puff(color, i) {
        const list = this._pool[color] || (this._pool[color] = []);
        while (list.length <= i) { const o = PlatformerEnemies._sphere(color, 8, 6); o.castsShadow = false; list.push(o); }
        return list[i];
    }

    // place every part (between the last two ticks: alpha)
    update(alpha = 1, dt = 1 / 60) {
        const live = this._live; live.length = 0;
        for (const e of this.list) {
            if (e.dead && e.deadT > 0.6) continue;
            const L = (a, b) => a + (b - a) * alpha;
            const x = L(e.px, e.x), y = L(e.py, e.y), z = L(e.pz, e.z);
            let dyaw = e.yaw - e.pyaw; dyaw = Math.atan2(Math.sin(dyaw), Math.cos(dyaw));
            const yaw = e.pyaw + dyaw * alpha, H = e.def.height, cy = Math.cos(yaw), sy = Math.sin(yaw);
            const moving = Math.min(1, Math.hypot(e.vx, e.vz) / Math.max(0.1, e.def.walkSpeed));
            const ph = e.walkPhase, step = Math.sin(ph), bob = Math.abs(Math.cos(ph)) * 0.04 * moving;
            // squash and stretch: flattened when stomped, wobbling when stunned, a bounce in the step
            let sqY = 1 + bob * 1.5, sqX = 1 - bob * 0.8;
            if (e.dead && e.flat) { sqY = Math.max(0.12, 1 - e.deadT * 12); sqX = 1 + (1 - sqY) * 0.6; }
            else if (e.dead) { const k = Math.min(1, e.deadT / 0.25); sqY = sqX = 1 + k * 0.3; }
            if (e.state === "stunned") { sqY *= 0.8 + 0.06 * Math.sin(e.t * 18); sqX *= 1.12; }
            // the windup: swell up (and lean back); just after the attack: a recoil back to size
            let swell = 0, mouthOpen = 0;
            const W = e.def.attack.windup || 0.5;
            if (e.def.attack.kind !== "spit") { /* only the spitter swells */ }
            else if (e.state === "windup") { swell = Math.min(1, e.t / W); mouthOpen = -0.3 * swell; }
            else if (e.state === "recover") { const k = Math.min(1, e.t / 0.25); swell = 1 - k; mouthOpen = 0.5 * (1 - k * k); }
            sqX *= 1 + 0.12 * swell; sqY *= 1 + 0.08 * swell;
            // the punch: right glove drawn back and up in the windup, thrown forward in the strike, eased home in the recovery
            let punch = 0, cock = 0;
            if (e.def.attack.kind === "punch") {
                if (e.state === "windup") cock = Math.min(1, e.t / W);
                else if (e.state === "strike") punch = 1;
                else if (e.state === "recover") punch = Math.max(0, 1 - e.t / 0.45);
            }
            const flash = e.flash > 0 && Math.floor(e.flash * 20) % 2 === 0;
            const q = new Quaternion(0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2));
            for (const { p, o } of e.parts) {
                let [, px, py, pz, sx, sz2, sz, roll, role] = p;
                let sy2 = sz2;
                if (role === "footL" || role === "footR") { const s = role === "footL" ? step : -step; pz += s * 0.12 * moving; py += Math.max(0, s) * 0.06 * moving; }
                else if (role === "handL" || role === "handR") {
                    const s = role === "handL" ? -step : step; pz += s * 0.1 * moving; py += bob;
                    if (role === "handR" && (punch || cock)) { pz += -0.35 * cock + 0.75 * punch; py += 0.12 * cock + 0.05 * punch; px += 0.1 * cock + 0.42 * punch; }
                    if (role === "handL" && (punch || cock)) { pz += 0.08 * cock - 0.1 * punch; }
                }
                else py += bob;
                if (role === "mouth") { const c = 0.4; py = c + (py - c) * (1 + mouthOpen); if (p[9] !== "box") sy2 *= 1 + mouthOpen; }   // teeth ride the lips, unstretched
                if (role !== "footL" && role !== "footR") { py *= sqY; px *= sqX; pz *= sqX; sx *= sqX; sy2 *= sqY; sz *= sqX; }
                else if (e.dead && e.flat) { py *= sqY; sy2 *= Math.max(0.3, sqY); }
                const wx = x + (px * cy + pz * sy) * H, wz = z + (-px * sy + pz * cy) * H, wy = y + py * H;
                o.transform.position.set(wx, wy, wz);
                o.transform.scale = new Vector3(sx * H, sy2 * H, sz * H);
                o.transform.rotation = roll ? PlatformerEnemies._qmul(q, roll) : q;
                o.alpha = e.dead && !e.flat ? Math.max(0, 1 - e.deadT * 4) : 1;
                o.visible = !flash;
                if (!flash) live.push(o);
            }
        }
        // fireballs: a hot core in a flickering shell, drawn between ticks
        const n = {};
        const take = (col) => this._puff(col, (n[col] = (n[col] || 0) + 1) - 1);
        for (const b of this.shots) {
            const r = b.S.radius, bx = b.px + (b.x - b.px) * alpha, by = b.py + (b.y - b.py) * alpha, bz = b.pz + (b.z - b.pz) * alpha;
            const f = 1 + 0.12 * Math.sin(performance.now() * 0.04 + b.t * 7);
            // an orange ball with yellow flames boiling out of it
            const T = performance.now() * 0.001;
            const o = take("#ff6a1a"); o.transform.position.set(bx, by, bz); o.transform.scale = new Vector3(r * f, r * f, r * f); live.push(o);
            for (let j = 0; j < 4; j++) {
                const a = T * (5 + j) + j * 1.7, c = Math.cos(a), sn = Math.sin(a * 1.3), k = r * (0.55 + 0.12 * Math.sin(T * 17 + j * 2));
                const q = take(j % 2 ? "#ffd84a" : "#ff8a1a");
                q.transform.position.set(bx + c * r * 0.55, by + sn * r * 0.55, bz + Math.sin(a) * r * 0.55);
                q.transform.scale = new Vector3(k, k, k); live.push(q);
            }
        }
        // dust puffs (deaths), sparks, the fireballs' trails
        for (let i = this.puffs.length - 1; i >= 0; i--) {
            const p = this.puffs[i];
            p.age += dt;
            if (p.age >= p.life) { this.puffs.splice(i, 1); continue; }
            if (p.age < 0) continue;
            const k = p.age / p.life, drag = Math.exp(-3 * dt);
            p.vx *= drag; p.vy *= drag; p.vz *= drag; p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
            const o = take(p.color), r = p.r0 + (p.r1 - p.r0) * Math.sqrt(k);
            o.transform.position.set(p.x, p.y, p.z); o.transform.scale = new Vector3(r, r, r); o.alpha = p.a0 * (1 - k);
            live.push(o);
        }
    }
    static _qmul(q, roll) {
        const b = { x: 0, y: 0, z: Math.sin(roll / 2), w: Math.cos(roll / 2) };
        return new Quaternion(q.w * b.x + q.x * b.w + q.y * b.z - q.z * b.y, q.w * b.y - q.x * b.z + q.y * b.w + q.z * b.x,
            q.w * b.z + q.x * b.y - q.y * b.x + q.z * b.w, q.w * b.w - q.x * b.x - q.y * b.y - q.z * b.z);
    }
    getRenderObjects() { return this._live; }
}
