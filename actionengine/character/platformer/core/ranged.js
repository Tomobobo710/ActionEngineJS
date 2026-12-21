// actionengine/character/platformer/core/ranged.js — PlatformerRanged: the ranged weapon's state on a controller (not an action, so it carries
// on while you walk and jump). Needs a weapon to carry (PlatformerCharacter.setWeapon). Two layers:
//   weapon out ("ranged mode"): toggled by cmd.weaponPressed (G / gamepad Y); drawing and putting away take
//                               cfg.ranged.drawTime / holsterTime; you can't aim until the draw finishes.
//   aiming:                     cmd.aim held with the weapon fully out. The aim camera frames it (camera.js); on the
//                               ground the body faces where the camera looks and strafes (actions_basic.js).
// One rule ends ranged mode: entering any action without `canAim: true` puts the weapon away at once. Built-in actions that
// allow it: ground, crouch, jump, fall. Your own actions are "no weapon" unless they set canAim.
// Firing (aiming only): cmd.firePressed (or, for an `auto` weapon, cmd.fireHeld) shoots a ball from the muzzle at the aim point. It flies with speed and drop,
// tested with a ray each tick; whatever it hits gets `tags.onHit(object, { type: "shot", dir, dir3, point, strength, by })`
// if tagged hittable, like a punch. The weapon holds `capacity` shots; cmd.reloadPressed (or the attack button while the
// weapon is out) reloads, and firing empty reloads too. See the weapon definition (weapon.js) for the numbers.
// projectile.kind: "ball" (default: flies with speed and drop) or "ray" (hits at once along the line to the aim point).
// Ammo: `ammo` is the spare shots carried besides what's loaded (null: never runs out). A reload takes what it needs
// from it; with none left, reloading does nothing. Give more with PlatformerCharacter.addAmmo(n).
// Events: draw, holster ({ instant } when an action forced it away), aimStart, aimEnd, fire { x, y, z, dir }, dryFire,
// reload, reloaded, noAmmo (tried to reload with none spare),
// shotHit { point, normal, name, object, hittable }, shotEnd { x, y, z } (a shot that ran out of range).
// Several weapons: PlatformerCharacter.setWeapons([a, b, ...]) gives a list; c.weapons / c.weaponIndex, c.weapon is the
// current one. cmd.weaponStep (+1 / -1) steps through the list, cmd.weaponSelect (0-based index, -1 none) picks one. With a
// weapon out it's put away and the new one drawn (the normal holster / draw); put away, the choice is just made. Each
// weapon keeps its own loaded and spare ammo. Event: weaponSwitch { index, name }.
// Shots in flight: c.ranged.shots = [{ x, y, z, vx, vy, vz, px, py, pz }] (px.. = last tick's position, for drawing).

class PlatformerRanged {
    // state on the controller: c.ranged = { out, t } (t: 0 put away .. 1 fully out)
    static init(c) {
        const cap = c.weapon ? PlatformerRanged.spec(c.weapon).capacity : 1;
        c.ranged = { out: false, t: 0, loaded: cap, cool: 0, reload: 0, kick: 0, shots: [], spare: null, bag: [], pending: -1 }; c.aiming = false;
        PlatformerRanged.arm(c);
    }
    // (re)load a newly carried weapon: full, with its spare ammo
    static arm(c) {
        const r = c.ranged; if (!r) return;
        const w = PlatformerRanged.spec(c.weapon);
        r.loaded = w.capacity; r.spare = w.ammo === null || w.ammo === undefined ? null : w.ammo; r.reload = 0; r.shots.length = 0;
    }
    // the weapon's firing numbers, with defaults
    static spec(w) {
        return { capacity: 1, fireRate: 0.4, reloadTime: 0.9, autoReload: true, ammo: null, auto: false, spread: 0, fx: {}, ...(w || {}),
            projectile: { kind: "ball", speed: 45, gravity: 6, range: 150, radius: 0.06, strength: 1.5, ...((w && w.projectile) || {}) },
            kick: { time: 0.3, pitch: 0.35, back: 0.07, ...((w && w.kick) || {}) } };
    }

    // every tick, before the action's update
    static step(c, cmd, dt) {
        const r = c.ranged, k = c.cfg.ranged;
        PlatformerRanged.choose(c, cmd);
        if (cmd.weaponPressed && c.weapon && c.can("ranged") && c.action && c.action.canAim && !c.holding) {   // not while carrying
            r.out = !r.out;
            c.emit(r.out ? "draw" : "holster", {});
        }
        r.t = r.out ? Math.min(1, r.t + dt / Math.max(0.01, k.drawTime)) : Math.max(0, r.t - dt / Math.max(0.01, k.holsterTime));
        // switching with it out: once the old one is away, take the new one and draw it
        if (r.pending >= 0 && r.t <= 0) {
            const i = r.pending; r.pending = -1;
            PlatformerRanged.switchTo(c, i);
            if (c.action && c.action.canAim) { r.out = true; c.emit("draw", {}); }
        }
        const was = c.aiming;
        c.aiming = PlatformerRanged.ready(c) && !!cmd.aim && !PlatformerMelee.is(c.weapon);   // melee weapons don't aim
        if (c.aiming !== was) c.emit(c.aiming ? "aimStart" : "aimEnd", {});
        if (c.weapon && !PlatformerMelee.is(c.weapon)) PlatformerRanged.shoot(c, cmd, dt);
        PlatformerMelee.step(c, cmd, dt);                               // blocking with a shield (melee.js)
        PlatformerRanged.fly(c, dt);
    }

    // picking a weapon from the list (cmd.weaponStep / cmd.weaponSelect)
    static choose(c, cmd) {
        const list = c.weapons, r = c.ranged;
        if (!list || list.length < 2 || !c.can("ranged")) return;
        let want = -1;
        const cur = r.pending >= 0 ? r.pending : c.weaponIndex;
        if (cmd.weaponSelect >= 0 && cmd.weaponSelect < list.length) want = cmd.weaponSelect;
        else if (cmd.weaponStep) want = ((cur + Math.sign(cmd.weaponStep)) % list.length + list.length) % list.length;
        if (want < 0 || want === cur) return;
        if (r.out || r.t > 0) {                                         // put this one away first (step() draws the next)
            if (!(c.action && c.action.canAim)) return;
            r.pending = want;
            if (r.out) { r.out = false; r.reload = 0; c.aiming = false; c.emit("holster", {}); }
        } else PlatformerRanged.switchTo(c, want);
    }
    // make weapon i current: the old one's ammo is kept for when you come back to it
    static switchTo(c, i) {
        const r = c.ranged;
        if (c.weaponIndex >= 0) r.bag[c.weaponIndex] = { loaded: r.loaded, spare: r.spare };
        c.weaponIndex = i; c.weapon = c.weapons[i];
        const kept = r.bag[i];
        if (kept) { r.loaded = kept.loaded; r.spare = kept.spare; r.reload = 0; } else PlatformerRanged.arm(c);
        c.emit("weaponSwitch", { index: i, name: c.weapon.name || "" });
    }

    // firing and reloading
    static shoot(c, cmd, dt) {
        const r = c.ranged, w = PlatformerRanged.spec(c.weapon);
        r.cool = Math.max(0, r.cool - dt);
        r.kick = Math.max(0, r.kick - dt / Math.max(0.01, w.kick.time));
        if (r.reload > 0) {
            if (!r.out) r.reload = 0;                                    // put away: the reload is dropped (it stays empty)
            else if ((r.reload -= dt) <= 0) {
                const take = r.spare === null ? w.capacity - r.loaded : Math.min(w.capacity - r.loaded, r.spare);
                r.reload = 0; r.loaded += take; if (r.spare !== null) r.spare -= take;
                c.emit("reloaded", { loaded: r.loaded, spare: r.spare });
            }
        }
        const ready = PlatformerRanged.ready(c);
        const startReload = () => {
            if (r.spare !== null && r.spare <= 0) { c.emit("noAmmo", {}); return; }
            r.reload = w.reloadTime; c.emit("reload", { fx: w.fx, weapon: w.name });
        };
        if (ready && r.reload <= 0 && r.loaded < w.capacity && (cmd.reloadPressed || cmd.attackPressed)) startReload();
        const trigger = w.auto ? (cmd.fireHeld || cmd.firePressed) : cmd.firePressed;   // auto: keeps firing while held
        if (!(trigger && c.aiming && r.reload <= 0 && r.cool <= 0)) return;
        if (r.loaded <= 0) { if (cmd.firePressed) { c.emit("dryFire", {}); startReload(); } return; }
        // from the muzzle (where the model last drew it; else about where it'd be) toward the aim point
        const m = c.muzzleWorld || { x: c.pos.x + Math.sin(c.yaw) * 0.7, y: c.pos.y + 0.85, z: c.pos.z + Math.cos(c.yaw) * 0.7 };
        const t = c.aimPoint || { x: m.x + Math.sin(c.yaw) * 50, y: m.y, z: m.z + Math.cos(c.yaw) * 50 };
        let dx = t.x - m.x, dy = t.y - m.y, dz = t.z - m.z;
        const l = Math.hypot(dx, dy, dz) || 1; dx /= l; dy /= l; dz /= l;
        if (w.spread > 0) {                                             // a random wobble, up to `spread` radians
            const j = () => (Math.random() * 2 - 1) * w.spread; dx += j(); dy += j(); dz += j();
            const k = Math.hypot(dx, dy, dz); dx /= k; dy /= k; dz /= k;
        }
        const P = w.projectile;
        // the drop over the distance to the target, aimed out: the ball lands on the crosshair (out to the weapon's range)
        const tt = Math.min(l, P.range) / P.speed, lift = 0.5 * P.gravity * tt * tt / Math.max(1, Math.min(l, P.range));
        let vx = dx, vy = dy + lift, vz = dz; const vl = Math.hypot(vx, vy, vz); vx *= P.speed / vl; vy *= P.speed / vl; vz *= P.speed / vl;
        r.loaded--;
        if (P.kind === "ray") {                                         // instant: along the line, out to the range
            const ex = m.x + dx * P.range, ey = m.y + dy * P.range, ez = m.z + dz * P.range, hit = c.ray(m.x, m.y, m.z, ex, ey, ez);
            const s = { vx: dx * P.speed, vy: dy * P.speed, vz: dz * P.speed, P, fx: w.fx, weapon: w.name };
            c.emit("fire", { x: m.x, y: m.y, z: m.z, dir: { x: dx, y: dy, z: dz }, fx: w.fx, weapon: w.name });
            if (hit) PlatformerRanged.impact(c, s, hit); else c.emit("shotEnd", { x: ex, y: ey, z: ez, fx: w.fx });
            r.cool = w.fireRate; r.kick = 1;
            if (r.loaded <= 0 && w.autoReload) startReload();
            return;
        }
        r.shots.push({ x: m.x, y: m.y, z: m.z, px: m.x, py: m.y, pz: m.z, vx, vy, vz, life: P.range / P.speed, P, fx: w.fx, weapon: w.name }); r.cool = w.fireRate; r.kick = 1;
        c.emit("fire", { x: m.x, y: m.y, z: m.z, dir: { x: dx, y: dy, z: dz }, fx: w.fx, weapon: w.name });
        if (r.loaded <= 0 && w.autoReload) startReload();
    }

    // shots in flight: a ray from where each was to where it goes this tick
    static fly(c, dt) {
        const list = c.ranged.shots;
        for (let i = list.length - 1; i >= 0; i--) {
            const s = list[i];
            s.px = s.x; s.py = s.y; s.pz = s.z;
            const nx = s.x + s.vx * dt, ny = s.y + s.vy * dt - 0.5 * s.P.gravity * dt * dt, nz = s.z + s.vz * dt;
            s.vy -= s.P.gravity * dt;
            const hit = c.ray(s.x, s.y, s.z, nx, ny, nz);
            if (hit) { list.splice(i, 1); PlatformerRanged.impact(c, s, hit); continue; }
            s.x = nx; s.y = ny; s.z = nz;
            if ((s.life -= dt) <= 0) { list.splice(i, 1); c.emit("shotEnd", { x: s.x, y: s.y, z: s.z, fx: s.fx }); }
        }
    }
    static impact(c, s, hit) {
        let o = null;
        for (const ob of c.world.objects) if (ob.body && ob.body.backendBody === hit.body) { o = ob; break; }
        const tags = o && o.body.tags, sp = Math.hypot(s.vx, s.vy, s.vz) || 1, h = Math.hypot(s.vx, s.vz) || 1;
        const hittable = !!(tags && tags.hittable);
        if (hittable && tags.onHit) tags.onHit(o, { type: "shot", dir: { x: s.vx / h, z: s.vz / h }, dir3: { x: s.vx / sp, y: s.vy / sp, z: s.vz / sp },
            point: hit.point, strength: s.P.strength, weapon: s.weapon, by: c });
        c.emit("shotHit", { point: { x: hit.point.x, y: hit.point.y, z: hit.point.z }, normal: hit.normal, name: o ? o.name || "" : "", object: o, hittable, fx: s.fx, weapon: s.weapon });
    }
    // weapon fully out, in a move that allows it
    static ready(c) { return c.ranged.out && c.ranged.t >= 1 && !!(c.action && c.action.canAim); }

    // on every action change: a move that doesn't allow the weapon puts it away at once
    static onAction(c) {
        const r = c.ranged;
        if (!r || !(r.out || r.t > 0) || (c.action && c.action.canAim)) return;
        const was = r.out;
        r.out = false; r.t = 0; c.aiming = false; r.reload = 0;
        if (r.pending >= 0) { const i = r.pending; r.pending = -1; PlatformerRanged.switchTo(c, i); }   // a switch under way still happens
        if (was) c.emit("holster", { instant: true });
    }

    // the direction the camera looks across the ground (where an aiming body faces)
    static aimYaw(cmd) { return cmd.camYaw; }
}
