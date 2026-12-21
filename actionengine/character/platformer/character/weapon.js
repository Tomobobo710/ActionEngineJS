// actionengine/character/platformer/character/weapon.js — carried weapons: what they look like, where they sit, and how they're held.
//
// A weapon is a plain definition object. Hand one to the character and it's built on the rig's "weapon" bone:
//
//   pc.setWeapon(PlatformerWeapon.musket());           // or your own definition, or null to carry nothing
//
// Definition (all positions in the weapon's own frame: origin at the grip, +z along the barrel, +y up, metres at the
// model's 1.5 m build height):
//   name                      used for the mesh's id
//   build(M, at)              add the mesh to a PlatformerMeshBuilder; every vertex is at + a point in the weapon's frame,
//                             skinned to the "weapon" bone (PlatformerWeapon.part helps)
//   hold                      how it's aimed: "shoulder" (default: a long gun, butt in the shoulder, both hands) or
//                             "arm" (a pistol: out at arm's length in the right hand, the barrel along the arm)
//   reach                     "arm" hold: how far the grip is from the shoulder (default 0.37)
//   grip, fore                where the middle of the right and left fists go (fore: null = one-handed, the left arm is free)
//   palm                      how far the middle of a fist is past the wrist (default 0.055)
//   butt                      the end that sits in the shoulder when aiming
//   muzzle                    where shots leave
//   holster                   put away: "hidden" (it appears in the hand when drawn) or "worn" (it sits in its slot);
//                             default: the character's cfg.ranged.holster ("back" there means worn)
//   slot { bone, pos, fwd, up }  worn: where the weapon's origin sits and which way it points, in a bone's frame (default
//                             the chest: on the back; "root" for the hip)
//   buildHolster(M)           optional: a holster on the body, built with model-space points skinned to body bones
//   ready { pos, fwd, up }    out but not aiming: where the weapon's origin sits and which way it points, in the chest's
//                             frame (+x left, +y up, +z forward; the chest is already turned by half the twist)
//   shoulder                  aiming: where the butt sits, in the chest's frame (the barrel points at the aim point)
//   aimLean                   how much of the aim's up/down angle the upper body leans into (default 0.4)
//   twist                     how far the upper body turns side-on while holding it (rad; negative = left shoulder forward)
//   handPoles { R, L }        which way the elbows bend while holding it
//   reloadPose { pos, fwd, up }  reloading: where it's held, in the chest's frame (default: muzzle up in front of the chest)
//   reloadHand { from, to }   reloading: the left hand works between these two points (weapon frame); null = no hand
//   kind                      "melee" for a weapon you swing (see melee.js: swings, and the attack button swings it)
//   offHand { build(M, at), grip, ready, block, swing, slot, handPole, blockSpeed, blockAngleDeg, blockPush }
//                             a second piece in the left hand (a shield), on its own bone ("offhand"): built in its own
//                             frame (origin at the left fist's grip, +z its front), posed in the chest's frame like
//                             `ready`; `block` is where it goes while blocking (the aim button with it out, see melee.js),
//                             `swing` where it's tucked while the main hand swings.
//                             A weapon with no `build` has only the off-hand piece.
//   firing numbers and fx     see ranged.js (capacity, fireRate, reloadTime, auto, spread, ammo, projectile, kick) and
//                             shots.js (fx: how its shots look)
//
// How it's posed is a layer on the animator (PlatformerWeapon.layer): every frame it blends the weapon from the back slot
// to the hands as the draw goes (controller.ranged.t), from "ready" to aimed as the aim camera comes in (controller.aimW),
// and reaches the hands to the grip and fore-grip. Replace the layer for a different way of holding something.

class PlatformerWeapon {
    // A part of a weapon: a tapered tube from A to B in the weapon's frame (see PlatformerMeshBuilder.tube).
    static part(M, at, A, B, rA, rB, layer, o = {}) {
        const P = (p) => ({ x: at.x + p.x, y: at.y + p.y, z: at.z + p.z });
        M.tube(P(A), P(B), rA, rB, o.nu || 8, o.nv || 6, { layer, bone: o.bone || "weapon", sx: o.sx, sz: o.sz, up: o.up });
    }

    // An open-ended flared cone along +z (a bell mouth): outside from radius r0 at z0 to r1 at z1, a rolled lip of thickness
    // `wall`, and the inside running back down into the bore. No end caps: you can see into it.
    static bell(M, at, c, z0, z1, r0, r1, wall, layer = "brass", n = 12) {
        // the profile (radius, z) from the outside at the back, over the lip, back down the inside
        const prof = [[r0, z0], [r0 + (r1 - r0) * 0.35, z0 + (z1 - z0) * 0.55], [r1, z1], [r1 - wall * 0.5, z1 + wall * 0.5],
            [r1 - wall, z1], [r0 - wall + (r1 - r0) * 0.35, z0 + (z1 - z0) * 0.55], [r0 - wall, z0 + 0.01]];
        const ring = (k) => { const out = []; for (let i = 0; i < n; i++) { const t = i / n * Math.PI * 2;
            out.push(M.vert(at.x + c.x + Math.cos(t) * prof[k][0], at.y + c.y + Math.sin(t) * prof[k][0], at.z + prof[k][1], [["weapon", 1]])); } return out; };
        const rings = prof.map((_, k) => ring(k));
        const ax = { x: at.x + c.x, y: at.y + c.y };
        for (let k = 0; k < rings.length - 1; k++) {
            const inside = k >= 3;                                  // the inner wall faces in toward the axis
            for (let i = 0; i < n; i++) {
                const a = rings[k][i], b = rings[k][(i + 1) % n], d = rings[k + 1][(i + 1) % n], e = rings[k + 1][i];
                const fi = M.quad([a, b, d, e], layer), f = M.f[fi], ce = M._centre(f), nn = M._normal(f);
                let hx = ce.x - ax.x, hy = ce.y - ax.y; if (inside) { hx = -hx; hy = -hy; }
                if (k === 2) { hx = 0; hy = 0; }                   // the lip's front faces forward
                const hz = k === 2 ? 1 : 0;
                if (nn.x * hx + nn.y * hy + nn.z * hz < 0) f.ids.reverse();
            }
        }
    }

    // A band round a round part along +z: a straight sleeve from z0 to z1 with flat ends, its outside at radius rOut and its
    // ends running in to rIn (under the surface it wraps, so it reads as a clean ring). Centre c { x, y } across the axis.
    static ring(M, at, c, z0, z1, rIn, rOut, layer = "steel", n = 14) {
        const prof = [[rIn, z0], [rOut, z0], [rOut, z1], [rIn, z1]], want = [[0, 0, -1], null, [0, 0, 1]];   // back face, side, front face
        const rings = prof.map(([r, z]) => { const out = []; for (let i = 0; i < n; i++) { const t = i / n * Math.PI * 2;
            out.push(M.vert(at.x + c.x + Math.cos(t) * r, at.y + c.y + Math.sin(t) * r, at.z + z, [["weapon", 1]])); } return out; });
        for (let k = 0; k < 3; k++) for (let i = 0; i < n; i++) {
            const a = rings[k][i], b = rings[k][(i + 1) % n], d = rings[k + 1][(i + 1) % n], e = rings[k + 1][i];
            const fi = M.quad([a, b, d, e], layer), f = M.f[fi], nn = M._normal(f), ce = M._centre(f);
            const h = want[k] || [ce.x - at.x - c.x, ce.y - at.y - c.y, 0];
            if (nn.x * h[0] + nn.y * h[1] + nn.z * h[2] < 0) f.ids.reverse();
        }
    }

    // A turned (lathe) shape along +z: one smooth surface through a profile of [radius, z, layer] points (the layer colours the
    // band from that point to the next). Centre c { x, y } across the axis. Ends at radius 0 close it.
    static lathe(M, at, c, prof, n = 14, bone = "weapon") {
        const rings = prof.map(([r, z]) => { const out = []; for (let i = 0; i < n; i++) { const t = i / n * Math.PI * 2, rr = Math.max(r, 1e-4);
            out.push(M.vert(at.x + c.x + Math.cos(t) * rr, at.y + c.y + Math.sin(t) * rr, at.z + z, [[bone, 1]])); } return out; });
        for (let k = 0; k < prof.length - 1; k++) {
            const dr = prof[k + 1][0] - prof[k][0], dz = prof[k + 1][1] - prof[k][1];   // outward: (dz radially, -dr along +z)
            for (let i = 0; i < n; i++) {
                const a = rings[k][i], b = rings[k][(i + 1) % n], d = rings[k + 1][(i + 1) % n], e = rings[k + 1][i];
                const fi = M.quad([a, b, d, e], prof[k][2]), f = M.f[fi], nn = M._normal(f), ce = M._centre(f);
                const hx = ce.x - at.x - c.x, hy = ce.y - at.y - c.y, hl = Math.hypot(hx, hy) || 1;
                if ((nn.x * hx + nn.y * hy) / hl * dz - nn.z * dr < 0) f.ids.reverse();
            }
        }
    }

    static musket() {        // a cartoon blunderbuss
        return {
            name: "musket",
            // chunky and cartoony: a short wooden body, a flared brass bell, a big hammer, a wide flat butt
            build(M, at) {
                const T = (A, B, rA, rB, layer, o) => PlatformerWeapon.part(M, at, A, B, rA, rB, layer, o);
                const E = (c, r, layer) => M.ellipsoid({ x: at.x + c.x, y: at.y + c.y, z: at.z + c.z }, r, 8, 6, { layer, bone: "weapon" });
                T({ x: 0, y: -0.075, z: -0.25 }, { x: 0, y: -0.01, z: -0.05 }, 0.058, 0.034, "wood", { sx: 0.5, sz: 1.35 });   // butt
                T({ x: 0, y: 0, z: -0.07 }, { x: 0, y: 0.012, z: 0.47 }, 0.031, 0.038, "wood", { nv: 8 });                     // body
                PlatformerWeapon.bell(M, at, { x: 0, y: 0.012 }, 0.455, 0.57, 0.037, 0.068, 0.009);                         // open bell
                E({ x: 0, y: 0.012, z: 0.49 }, { x: 0.03, y: 0.03, z: 0.006 }, "bore");                                         // the dark bore inside
                T({ x: 0, y: -0.036, z: 0.03 }, { x: 0, y: -0.036, z: 0.34 }, 0.013, 0.005, "brass");                          // rod
                // bands: flat rings sized to the body where they sit (it tapers from r 0.031 at z -0.07 to 0.038 at z 0.47)
                for (const z of [0.13, 0.29]) {
                    const k = (z + 0.07) / 0.54, r = 0.031 + 0.007 * k, y = 0.012 * k;
                    PlatformerWeapon.ring(M, at, { x: 0, y }, z - 0.016, z + 0.016, r - 0.004, r + 0.007, "steel");
                }
                T({ x: -0.036, y: 0.004, z: -0.1 }, { x: -0.036, y: 0.004, z: 0.01 }, 0.024, 0.02, "steel", { sx: 0.35 });   // lock plate
                T({ x: -0.04, y: 0.02, z: -0.065 }, { x: -0.04, y: 0.075, z: -0.09 }, 0.011, 0.009, "steel");                 // hammer
                E({ x: -0.04, y: 0.085, z: -0.095 }, { x: 0.02, y: 0.02, z: 0.02 }, "steel");                                   // hammer knob
                T({ x: -0.04, y: 0.02, z: -0.005 }, { x: -0.04, y: 0.065, z: 0.02 }, 0.009, 0.006, "steel");                  // frizzen
                T({ x: 0, y: -0.035, z: -0.11 }, { x: 0, y: -0.075, z: -0.06 }, 0.008, 0.008, "steel");                       // trigger guard
                T({ x: 0, y: -0.075, z: -0.06 }, { x: 0, y: -0.04, z: 0.0 }, 0.008, 0.008, "steel");
                T({ x: 0, y: -0.03, z: -0.06 }, { x: 0, y: -0.062, z: -0.075 }, 0.006, 0.004, "steel");                       // trigger
            },
            grip: { x: -0.005, y: -0.07, z: -0.12 },      // the right fist round the wrist of the stock
            fore: { x: 0, y: -0.06, z: 0.07 },            // the left fist under the body, cradling it
            butt: { x: 0, y: -0.05, z: -0.25 },
            muzzle: { x: 0, y: 0.012, z: 0.57 },
            slot: { pos: { x: -0.05, y: -0.22, z: -0.2 }, fwd: { x: 0.55, y: 0.83, z: 0 }, up: { x: 0, y: 0, z: -1 } },
            ready: { pos: { x: 0.008, y: -0.135, z: 0.224 }, fwd: { x: 0.7, y: 0.45, z: 0.55 }, up: { x: -0.016, y: 0.85, z: -0.447 } },
            shoulder: { x: -0.13, y: 0.0, z: 0.1 },      // in the chest's frame
            twist: -1.0,                                  // the upper body turns this far side-on while it's out (rad)
            // firing (ranged.js): one ball, then a reload
            capacity: 1, fireRate: 0.4, reloadTime: 0.9, autoReload: true, ammo: null,   // ammo: spare shots (null = unlimited)
            projectile: { kind: "ball", speed: 45, gravity: 6, range: 150, radius: 0.06, strength: 1.5 },
            kick: { time: 0.3, pitch: 0.35, back: 0.07 },
            handPoles: { R: { x: -0.6, y: -0.8, z: -0.2 }, L: { x: 0.3, y: -1, z: 0 } }
        };
    }

    static waterPistol() {   // a toy water pistol: orange body, green tank, shoots water balls
        return {
            name: "waterPistol",
            build(M, at) {
                const T = (A, B, rA, rB, layer, o) => PlatformerWeapon.part(M, at, A, B, rA, rB, layer, o);
                const E = (c, r, layer) => M.ellipsoid({ x: at.x + c.x, y: at.y + c.y, z: at.z + c.z }, r, 10, 8, { layer, bone: "weapon" });
                T({ x: 0, y: -0.01, z: -0.035 }, { x: 0, y: -0.115, z: -0.07 }, 0.023, 0.027, "plasticOrange", { sx: 0.7 });     // handle
                for (const k of [0.25, 0.5, 0.75]) {                                                                              // grip stripes
                    const y = -0.01 - 0.105 * k, z = -0.035 - 0.035 * k - 0.02;
                    T({ x: 0.018, y, z }, { x: -0.018, y: y - 0.008, z: z - 0.004 }, 0.006, 0.006, "plasticYellow");
                }
                T({ x: 0, y: 0.015, z: -0.06 }, { x: 0, y: 0.015, z: 0.1 }, 0.026, 0.026, "plasticOrange");                    // body
                T({ x: 0, y: 0.056, z: -0.1 }, { x: 0, y: 0.056, z: 0.06 }, 0.036, 0.036, "plasticGreen", { nu: 12 });          // tank: a long capsule along the top
                E({ x: 0, y: 0.056, z: -0.142 }, { x: 0.018, y: 0.018, z: 0.014 }, "plasticOrange");                             // tank cap
                T({ x: 0, y: 0.015, z: 0.085 }, { x: 0, y: 0.015, z: 0.135 }, 0.033, 0.033, "plasticOrange", { sx: 0.8 });     // front block
                for (const sx of [1, -1]) E({ x: 0.027 * sx, y: 0.015, z: 0.11 }, { x: 0.008, y: 0.014, z: 0.018 }, "plasticYellow");   // windows
                T({ x: 0, y: 0.015, z: 0.14 }, { x: 0, y: 0.015, z: 0.17 }, 0.013, 0.013, "plasticRed");                       // nozzle
                T({ x: 0, y: 0.015, z: 0.17 }, { x: 0, y: 0.015, z: 0.185 }, 0.007, 0.007, "plasticLilac");                    // tip
                T({ x: 0, y: 0.045, z: 0.1 }, { x: 0, y: 0.07, z: 0.085 }, 0.007, 0.005, "plasticRed");                        // sight fin
                T({ x: 0, y: -0.01, z: 0.04 }, { x: 0, y: -0.055, z: 0.035 }, 0.008, 0.008, "plasticOrange");                  // trigger guard
                T({ x: 0, y: -0.055, z: 0.035 }, { x: 0, y: -0.06, z: -0.03 }, 0.008, 0.008, "plasticOrange");
                T({ x: 0, y: -0.005, z: 0.008 }, { x: 0, y: -0.035, z: 0.012 }, 0.007, 0.006, "plasticGreen");                 // trigger
            },
            hold: "arm", reach: 0.37,
            grip: { x: 0, y: -0.06, z: -0.05 }, fore: null, butt: { x: 0, y: 0.03, z: -0.1 },
            muzzle: { x: 0, y: 0.015, z: 0.19 },
            slot: { bone: "root", pos: { x: -0.2, y: -0.06, z: 0.0 }, fwd: { x: 0, y: -1, z: 0.12 }, up: { x: 0, y: 0, z: 1 } },   // in its holster on the right hip, handle pointing back
            buildHolster(M) {                                                  // a leather pouch on the right hip, on a belt loop
                const O = { layer: "holster", bone: "root" };
                M.tube({ x: -0.2, y: 0.5, z: 0.0 }, { x: -0.2, y: 0.33, z: 0.02 }, 0.04, 0.034, 10, 6, { ...O, sx: 0.65 });
                M.tube({ x: -0.185, y: 0.56, z: -0.03 }, { x: -0.185, y: 0.56, z: 0.03 }, 0.012, 0.012, 6, 4, O);
            },
            ready: { pos: { x: -0.2, y: -0.38, z: 0.17 }, fwd: { x: 0, y: -0.45, z: 1 }, up: { x: 0, y: 1, z: 0.45 } },
            shoulder: { x: -0.13, y: 0, z: 0.1 },
            twist: 0.45,                                  // right shoulder forward, toward the target
            aimLean: 0.3,
            handPoles: { R: { x: -0.5, y: -1, z: -0.3 }, L: { x: 0.5, y: -1, z: -0.2 } },
            reloadPose: { pos: { x: -0.06, y: -0.22, z: 0.22 }, fwd: { x: 0.3, y: 0.3, z: 0.9 }, up: { x: 0, y: 1, z: -0.3 } },
            reloadHand: { from: { x: 0.01, y: 0.095, z: -0.09 }, to: { x: 0.01, y: 0.095, z: 0.02 } },   // pumping the tank
            // one water ball per pull of the trigger
            capacity: 6, fireRate: 0.25, reloadTime: 1.1, autoReload: true, ammo: null,
            projectile: { kind: "ball", speed: 18, gravity: 7, range: 25, radius: 0.055, strength: 0.3 },
            kick: { time: 0.12, pitch: 0.12, back: 0.015 },
            fx: { ball: "#4fc3f7", flash: false, smoke: false, hit: "#8fdcff", hitCount: 5, hitSize: 0.1,
                fireSound: ["p_squirt", 0.6], hitSound: ["p_drip", 0.5], reloadSound: ["p_pump", 0.8] }
        };
    }

    static bat() {           // a wooden baseball bat: two hands, big swings (a melee weapon, see melee.js)
        const K = (t, pos, fwd, twist) => ({ t, pos, fwd, twist });
        return {
            name: "bat", kind: "melee",
            fx: { swingSound: ["p_swing", 0.85], hitSound: ["p_wood_hit", 1] },
            // origin at the right fist on the handle, +z along the bat to the barrel end
            // one turned piece: knob, taped handle, a long smooth taper into the barrel, a rounded end
            build(M, at) {
                const w = "wood", t = "holster";
                PlatformerWeapon.lathe(M, at, { x: 0, y: 0 }, [
                    [0, -0.118, w], [0.016, -0.116, w], [0.027, -0.11, w], [0.03, -0.102, w], [0.026, -0.094, w], [0.017, -0.09, w],
                    [0.017, -0.088, t], [0.0205, -0.088, t], [0.0205, 0.075, t], [0.017, 0.075, w],
                    [0.0175, 0.17, w], [0.021, 0.25, w], [0.029, 0.33, w], [0.037, 0.41, w], [0.0415, 0.48, w], [0.043, 0.56, w],
                    [0.042, 0.59, w], [0.037, 0.608, w], [0.025, 0.618, w], [0, 0.621, w]
                ], 14);
            },
            grip: { x: 0, y: 0, z: 0.02 }, fore: { x: 0, y: 0, z: -0.055 },   // right fist above the left, both on the handle
            butt: { x: 0, y: 0, z: -0.1 }, muzzle: { x: 0, y: 0, z: 0.6 },
            holster: "hidden",                            // appears in the hand when drawn; "worn" puts it on the back (slot)
            slot: { pos: { x: -0.08, y: 0.05, z: -0.2 }, fwd: { x: 0.35, y: -0.94, z: 0 }, up: { x: 0, y: 0, z: -1 } },   // on the back, handle up over the right shoulder
            ready: { pos: { x: -0.2, y: -0.14, z: 0.27 }, fwd: { x: -0.35, y: 0.75, z: -0.55 }, up: { x: 0, y: 0.6, z: 0.8 } },   // resting on the right shoulder
            twist: 0,
            handPoles: { R: { x: -0.6, y: -0.8, z: -0.2 }, L: { x: 0.6, y: -0.8, z: -0.2 } },
            // forehand, backhand, overhead smash
            swings: [
                { time: 0.5, hitStart: 0.14, hitEnd: 0.28, radius: 0.35, strength: 1.5, lunge: 1.2,
                  path: [{ x: -0.8, y: 1.0, z: 0.3 }, { x: -0.5, y: 1.0, z: 0.85 }, { x: 0, y: 1.0, z: 1.05 }, { x: 0.5, y: 1.0, z: 0.85 }, { x: 0.8, y: 1.0, z: 0.3 }],
                  keys: [K(0, { x: -0.2, y: 0.03, z: 0.22 }, { x: -0.6, y: 0.4, z: -0.7 }, -0.5),
                         K(0.28, { x: -0.2, y: -0.1, z: 0.37 }, { x: -1, y: 0.1, z: 0.1 }, -0.3),
                         K(0.42, { x: 0.0, y: -0.14, z: 0.47 }, { x: 0, y: 0.05, z: 1 }, 0.2),
                         K(0.56, { x: 0.18, y: -0.1, z: 0.37 }, { x: 1, y: 0.15, z: 0.1 }, 0.55),
                         K(1, { x: 0.15, y: -0.02, z: 0.27 }, { x: 0.6, y: 0.5, z: -0.6 }, 0.6)] },
                { time: 0.5, hitStart: 0.14, hitEnd: 0.28, radius: 0.35, strength: 1.5, lunge: 1.2,
                  path: [{ x: 0.8, y: 1.0, z: 0.3 }, { x: 0.5, y: 1.0, z: 0.85 }, { x: 0, y: 1.0, z: 1.05 }, { x: -0.5, y: 1.0, z: 0.85 }, { x: -0.8, y: 1.0, z: 0.3 }],
                  keys: [K(0, { x: 0.18, y: 0.03, z: 0.24 }, { x: 0.6, y: 0.4, z: -0.7 }, 0.6),
                         K(0.28, { x: 0.2, y: -0.1, z: 0.37 }, { x: 1, y: 0.1, z: 0.1 }, 0.4),
                         K(0.42, { x: 0.0, y: -0.14, z: 0.47 }, { x: 0, y: 0.05, z: 1 }, -0.1),
                         K(0.56, { x: -0.2, y: -0.1, z: 0.37 }, { x: -1, y: 0.15, z: 0.1 }, -0.5),
                         K(1, { x: -0.17, y: -0.04, z: 0.3 }, { x: -0.4, y: 0.6, z: -0.6 }, -0.3)] },
                { time: 0.65, hitStart: 0.24, hitEnd: 0.36, radius: 0.4, strength: 3, lunge: 1.8, swingSound: ["p_swing_big", 1],
                  path: [{ x: 0, y: 2.0, z: 0.4 }, { x: 0, y: 1.5, z: 0.95 }, { x: 0, y: 0.4, z: 1.0 }],
                  keys: [K(0, { x: -0.26, y: 0.1, z: 0.2 }, { x: -0.6, y: 0.5, z: -0.6 }, -0.35),
                         K(0.3, { x: -0.22, y: 0.18, z: 0.28 }, { x: -0.5, y: 0.85, z: -0.2 }, -0.25),
                         K(0.45, { x: 0.0, y: -0.05, z: 0.5 }, { x: 0, y: 0.2, z: 1 }, 0.1),
                         K(0.56, { x: 0.0, y: -0.3, z: 0.47 }, { x: 0, y: -0.7, z: 0.7 }, 0.1),
                         K(1, { x: 0.0, y: -0.3, z: 0.42 }, { x: 0, y: -0.8, z: 0.5 }, 0)] }
            ]
        };
    }

    static dagger() {        // a wooden dagger: one hand, quick stabs (a melee weapon, see melee.js)
        const K = (t, pos, fwd, twist) => ({ t, pos, fwd, twist, up: { x: 0, y: 1, z: 0 } });
        return {
            name: "dagger", kind: "melee",
            fx: { swingSound: ["p_stab", 0.7], hitSound: ["p_wood_hit", 0.7] },
            // origin in the right fist, +z along the blade; the blade's edges up and down
            build(M, at) {
                const w = "wood";
                PlatformerWeapon.lathe(M, at, { x: 0, y: 0 }, [                                         // pommel and handle
                    [0, -0.082, w], [0.012, -0.08, w], [0.019, -0.072, w], [0.018, -0.062, w], [0.013, -0.057, w],
                    [0.0135, -0.03, w], [0.015, 0.0, w], [0.0135, 0.035, w], [0.016, 0.05, w], [0, 0.052, w]
                ], 12);
                const P = (p) => ({ x: at.x + p.x, y: at.y + p.y, z: at.z + p.z });
                M.tube(P({ x: 0, y: -0.045, z: 0.058 }), P({ x: 0, y: 0.045, z: 0.058 }), 0.012, 0.012, 10, 6,      // cross-guard
                    { layer: w, bone: "weapon", sx: 0.75, up: { x: 0, y: 0, z: 1 } });
                M.tube(P({ x: 0, y: 0, z: 0.075 }), P({ x: 0, y: 0, z: 0.27 }), 0.027, 0.003, 12, 10,                // blade: flat
                    { layer: "woodLight", bone: "weapon", sx: 0.22 });
            },
            grip: { x: 0, y: 0, z: 0 }, fore: null, butt: { x: 0, y: 0, z: -0.08 }, muzzle: { x: 0, y: 0, z: 0.27 },
            holster: "hidden",                            // appears in the hand when drawn; "worn" puts it at the hip (slot)
            slot: { bone: "root", pos: { x: -0.19, y: -0.06, z: 0.02 }, fwd: { x: 0, y: -1, z: 0.1 }, up: { x: 0, y: 0, z: 1 } },
            ready: { pos: { x: -0.2, y: -0.3, z: 0.24 }, fwd: { x: -0.05, y: 0.25, z: 1 }, up: { x: 0, y: 1, z: 0 } },   // low in front, point forward
            twist: 0.2,
            handPoles: { R: { x: -0.6, y: -0.9, z: -0.3 }, L: { x: 0.5, y: -1, z: -0.2 } },
            // stab, slash, lunging stab
            swings: [
                { time: 0.3, hitStart: 0.07, hitEnd: 0.15, radius: 0.28, strength: 0.8, lunge: 1.5,
                  path: [{ x: -0.2, y: 1.05, z: 0.4 }, { x: -0.1, y: 1.05, z: 0.85 }],
                  keys: [K(0, { x: -0.2, y: -0.2, z: 0.18 }, { x: 0, y: 0.15, z: 1 }, -0.2),
                         K(0.3, { x: -0.12, y: -0.12, z: 0.48 }, { x: 0.1, y: 0, z: 1 }, 0.35),
                         K(0.55, { x: -0.12, y: -0.12, z: 0.48 }, { x: 0.1, y: 0, z: 1 }, 0.35),
                         K(1, { x: -0.2, y: -0.28, z: 0.26 }, { x: -0.05, y: 0.25, z: 1 }, 0.2)] },
                { time: 0.34, hitStart: 0.08, hitEnd: 0.18, radius: 0.3, strength: 0.8, lunge: 1.5,
                  path: [{ x: -0.6, y: 1.0, z: 0.5 }, { x: 0, y: 1.0, z: 0.85 }, { x: 0.5, y: 1.0, z: 0.5 }],
                  keys: [K(0, { x: -0.28, y: -0.08, z: 0.3 }, { x: -0.8, y: 0.2, z: 0.6 }, -0.3),
                         K(0.35, { x: -0.02, y: -0.12, z: 0.45 }, { x: 0, y: 0.1, z: 1 }, 0.15),
                         K(0.6, { x: 0.12, y: -0.15, z: 0.38 }, { x: 0.8, y: 0.1, z: 0.5 }, 0.45),
                         K(1, { x: -0.15, y: -0.27, z: 0.27 }, { x: 0, y: 0.25, z: 1 }, 0.2)] },
                { time: 0.45, hitStart: 0.14, hitEnd: 0.25, radius: 0.32, strength: 1.5, lunge: 3,
                  path: [{ x: -0.15, y: 1.0, z: 0.5 }, { x: -0.05, y: 1.0, z: 1.05 }],
                  keys: [K(0, { x: -0.24, y: -0.16, z: 0.08 }, { x: 0, y: 0.15, z: 1 }, -0.5),
                         K(0.32, { x: -0.08, y: -0.1, z: 0.55 }, { x: 0.1, y: 0, z: 1 }, 0.55),
                         K(0.62, { x: -0.08, y: -0.1, z: 0.55 }, { x: 0.1, y: 0, z: 1 }, 0.55),
                         K(1, { x: -0.2, y: -0.28, z: 0.26 }, { x: -0.05, y: 0.25, z: 1 }, 0.2)] }
            ]
        };
    }

    // A round wooden shield, built on the "offhand" bone: origin at the left fist on the handle, +z out the front.
    static roundShield(r = 0.19) {
        return {
            build(M, at) {
                const w = "wood", l = "woodLight";
                PlatformerWeapon.lathe(M, at, { x: 0, y: 0 }, [
                    [0, 0.03, l], [r - 0.02, 0.03, w], [r - 0.005, 0.03, w], [r + 0.005, 0.042, w], [r, 0.056, w], [r - 0.02, 0.06, l],   // back, rim
                    [0.06, 0.06, w], [0.055, 0.063, w], [0.042, 0.08, w], [0.02, 0.088, w], [0, 0.09, w]                                  // face, boss
                ], 22, "offhand");
                const P = (p) => ({ x: at.x + p.x, y: at.y + p.y, z: at.z + p.z });
                M.tube(P({ x: 0, y: -0.045, z: 0.01 }), P({ x: 0, y: 0.045, z: 0.01 }), 0.011, 0.011, 8, 6, { layer: "holster", bone: "offhand" });   // the handle
                for (const y of [-0.05, 0.05]) M.tube(P({ x: 0, y, z: 0.0 }), P({ x: 0, y, z: 0.032 }), 0.008, 0.008, 6, 4, { layer: "holster", bone: "offhand" });
            },
            grip: { x: 0, y: 0, z: 0.0 },
            ready: { pos: { x: 0.22, y: -0.2, z: 0.26 }, fwd: { x: 0.4, y: 0.05, z: 1 }, up: { x: 0, y: 1, z: 0 } },    // at the left side, facing ahead
            block: { pos: { x: 0.06, y: -0.04, z: 0.36 }, fwd: { x: 0, y: 0.05, z: 1 }, up: { x: 0, y: 1, z: 0 } },    // up in front of the chest
            swing: { pos: { x: 0.3, y: -0.22, z: 0.04 }, fwd: { x: 1, y: 0, z: 0.25 }, up: { x: 0, y: 1, z: 0 } },     // while the main hand swings: out at the side
            slot: { pos: { x: 0, y: -0.05, z: -0.17 }, fwd: { x: 0, y: 0, z: -1 }, up: { x: 0, y: 1, z: 0 } },        // worn: on the back
            handPole: { x: 0.7, y: -0.7, z: -0.2 },
            blockSpeed: 0.5, blockAngleDeg: 70, blockPush: 3
        };
    }

    // A trash-can lid, built on the "offhand" bone: big, ridged galvanised metal. The handle is on the domed side, toward
    // you; the open inside faces out (+z).
    static trashLid(r = 0.28) {
        return {
            build(M, at) {
                const s = "steel";
                PlatformerWeapon.lathe(M, at, { x: 0, y: 0 }, [
                    [0, 0.061, s], [0.08, 0.065, s], [0.16, 0.077, s], [0.22, 0.09, s], [r - 0.015, 0.101, s], [r + 0.004, 0.109, s],   // the dome (back)
                    [r + 0.008, 0.119, s], [r - 0.004, 0.125, s], [r - 0.012, 0.115, s],                                                     // the rolled rim
                    [r - 0.04, 0.11, s], [r - 0.055, 0.115, s], [r - 0.07, 0.107, s], [0.17, 0.097, s], [0.155, 0.102, s], [0.14, 0.093, s],   // ridged rings
                    [0.1, 0.085, s], [0.085, 0.09, s], [0.07, 0.082, s], [0, 0.075, s]
                ], 28, "offhand");
                const P = (p) => ({ x: at.x + p.x, y: at.y + p.y, z: at.z + p.z }), O = { layer: s, bone: "offhand" };
                M.tube(P({ x: 0, y: -0.06, z: -0.005 }), P({ x: 0, y: 0.06, z: -0.005 }), 0.011, 0.011, 8, 6, O);   // the handle
                for (const y of [-0.065, 0.065]) M.tube(P({ x: 0, y, z: -0.005 }), P({ x: 0, y, z: 0.065 }), 0.009, 0.009, 6, 4, O);
            },
            grip: { x: 0, y: 0, z: 0 },
            ready: { pos: { x: 0.27, y: -0.17, z: 0.24 }, fwd: { x: 0.55, y: 0, z: 1 }, up: { x: 0, y: 1, z: 0 } },
            block: { pos: { x: 0.04, y: -0.02, z: 0.38 }, fwd: { x: 0, y: 0.05, z: 1 }, up: { x: 0, y: 1, z: 0 } },
            swing: { pos: { x: 0.32, y: -0.22, z: 0.06 }, fwd: { x: 1, y: 0, z: 0.25 }, up: { x: 0, y: 1, z: 0 } },
            slot: { pos: { x: 0, y: -0.05, z: -0.19 }, fwd: { x: 0, y: 0, z: -1 }, up: { x: 0, y: 1, z: 0 } },      // worn: on the back
            handPole: { x: 0.7, y: -0.7, z: -0.2 },
            blockSpeed: 0.5, blockAngleDeg: 75, blockPush: 3
        };
    }

    static trashLidShield() {   // just a trash-can lid: block with it, bash with it (melee.js)
        const off = (t, pos, fwd) => ({ t, pos, fwd, up: { x: 0, y: 1, z: 0 } });
        const tw = (t, twist) => ({ t, pos: { x: -0.22, y: -0.3, z: 0.1 }, fwd: { x: 0, y: 0, z: 1 }, twist });   // no main piece: only the twist counts
        const bash = (strength, lunge, time, reach) => ({
            time, hitStart: time * 0.3, hitEnd: time * 0.55, radius: 0.42, strength, lunge,
            swingSound: strength > 2 ? ["p_swing_big", 0.9] : undefined,
            path: [{ x: 0.15, y: 0.9, z: 0.4 }, { x: 0.05, y: 0.9, z: 0.55 + reach }],
            keys: [tw(0, 0.35), tw(0.3, 0.45), tw(0.5, -0.45), tw(1, -0.1)],
            offKeys: [off(0, { x: 0.3, y: -0.15, z: 0.12 }, { x: 0.7, y: 0, z: 0.7 }), off(0.3, { x: 0.25, y: -0.1, z: 0.08 }, { x: 0.6, y: 0.05, z: 0.8 }),
                      off(0.5, { x: 0.02, y: -0.05, z: 0.4 + reach * 0.4 }, { x: 0, y: 0.05, z: 1 }), off(0.7, { x: 0.02, y: -0.05, z: 0.4 + reach * 0.4 }, { x: 0, y: 0.05, z: 1 }),
                      off(1, { x: 0.27, y: -0.17, z: 0.24 }, { x: 0.55, y: 0, z: 1 })]
        });
        return {
            name: "trashLid", kind: "melee",
            fx: { swingSound: ["p_swing", 0.7], hitSound: ["p_clang", 0.8], blockSound: ["p_clang", 0.9] },
            // no main piece (no build): the right hand stays free. These place the (empty) main bone.
            grip: { x: 0, y: 0, z: 0 }, fore: null, muzzle: { x: 0, y: 0, z: 0 }, butt: { x: 0, y: 0, z: 0 },
            ready: { pos: { x: -0.22, y: -0.3, z: 0.1 }, fwd: { x: 0, y: 0, z: 1 }, up: { x: 0, y: 1, z: 0 } },
            slot: { pos: { x: 0, y: -0.05, z: -0.19 }, fwd: { x: 0, y: 0, z: -1 }, up: { x: 0, y: 1, z: 0 } },
            holster: "hidden",
            twist: -0.15,                                 // left shoulder a little forward, behind the lid
            handPoles: { R: { x: -0.6, y: -0.9, z: -0.3 }, L: { x: 0.7, y: -0.7, z: -0.2 } },
            offHand: PlatformerWeapon.trashLid(),
            // bash, bash, a big shove
            swings: [bash(1.0, 1.4, 0.4, 0.0), bash(1.0, 1.4, 0.4, 0.05), bash(2.5, 2.6, 0.55, 0.12)]
        };
    }

    static swordAndShield() {   // a wooden sword in the right hand, a round wooden shield on the left (melee.js)
        const K = (t, pos, fwd, twist) => ({ t, pos, fwd, twist, up: { x: 0, y: 1, z: 0 } });
        return {
            name: "swordAndShield", kind: "melee",
            fx: { swingSound: ["p_swing", 0.75], hitSound: ["p_wood_hit", 0.85], blockSound: ["p_wood_hit", 1] },
            // origin in the right fist, +z along the blade; its edges up and down
            build(M, at) {
                const w = "wood";
                PlatformerWeapon.lathe(M, at, { x: 0, y: 0 }, [                                         // pommel and handle
                    [0, -0.09, w], [0.013, -0.088, w], [0.021, -0.079, w], [0.02, -0.068, w], [0.014, -0.062, w],
                    [0.0145, -0.03, w], [0.016, 0.0, w], [0.0145, 0.04, w], [0.017, 0.055, w], [0, 0.057, w]
                ], 12);
                const P = (p) => ({ x: at.x + p.x, y: at.y + p.y, z: at.z + p.z });
                M.tube(P({ x: 0, y: -0.07, z: 0.064 }), P({ x: 0, y: 0.07, z: 0.064 }), 0.014, 0.014, 10, 6,       // cross-guard
                    { layer: w, bone: "weapon", sx: 0.75, up: { x: 0, y: 0, z: 1 } });
                M.tube(P({ x: 0, y: 0, z: 0.08 }), P({ x: 0, y: 0, z: 0.5 }), 0.03, 0.022, 12, 12,                   // blade: flat, a rounded tip
                    { layer: "woodLight", bone: "weapon", sx: 0.22 });
            },
            grip: { x: 0, y: 0, z: 0 }, fore: null, butt: { x: 0, y: 0, z: -0.09 }, muzzle: { x: 0, y: 0, z: 0.52 },
            holster: "hidden",                            // appears in the hands when drawn; "worn": sword at the hip, shield on the back
            slot: { bone: "root", pos: { x: -0.2, y: 0.02, z: 0.02 }, fwd: { x: 0, y: -0.756, z: -0.655 }, up: { x: 0, y: 0, z: 1 } },   // in its scabbard on the right hip, angled back
            buildHolster(M) {                                                  // a leather scabbard along the slot, with a throat band
                const O = { layer: "holster", bone: "root" }, o = { x: -0.2, y: 0.57, z: 0.02 }, f = { x: 0, y: -0.756, z: -0.655 };
                const at = (k) => ({ x: o.x + f.x * k, y: o.y + f.y * k, z: o.z + f.z * k });
                M.tube(at(0.066), at(0.545), 0.037, 0.03, 12, 10, { ...O, sx: 0.5, up: { x: 0, y: 0, z: 1 } });
                M.tube(at(0.062), at(0.1), 0.041, 0.041, 12, 4, { ...O, layer: "wood", sx: 0.55, up: { x: 0, y: 0, z: 1 } });
            },
            ready: { pos: { x: -0.22, y: -0.28, z: 0.26 }, fwd: { x: -0.1, y: 0.55, z: 0.85 }, up: { x: 0, y: 0.85, z: -0.55 } },   // low at the right, point up
            twist: 0.15,
            handPoles: { R: { x: -0.6, y: -0.9, z: -0.3 }, L: { x: 0.6, y: -0.8, z: -0.2 } },
            offHand: PlatformerWeapon.roundShield(),
            // slash, backhand slash, overhead chop
            swings: [
                { time: 0.42, hitStart: 0.11, hitEnd: 0.23, radius: 0.33, strength: 1.2, lunge: 1.4,
                  path: [{ x: -0.75, y: 1.0, z: 0.3 }, { x: -0.45, y: 1.0, z: 0.8 }, { x: 0, y: 1.0, z: 0.95 }, { x: 0.45, y: 1.0, z: 0.8 }, { x: 0.7, y: 1.0, z: 0.3 }],
                  keys: [K(0, { x: -0.24, y: 0.0, z: 0.22 }, { x: -0.7, y: 0.4, z: -0.6 }, -0.45),
                         K(0.28, { x: -0.22, y: -0.08, z: 0.36 }, { x: -1, y: 0.1, z: 0.2 }, -0.25),
                         K(0.42, { x: -0.04, y: -0.12, z: 0.45 }, { x: 0, y: 0.05, z: 1 }, 0.2),
                         K(0.58, { x: 0.12, y: -0.12, z: 0.38 }, { x: 0.9, y: 0.1, z: 0.3 }, 0.5),
                         K(1, { x: -0.08, y: -0.22, z: 0.3 }, { x: 0.4, y: 0.3, z: 0.8 }, 0.3)] },
                { time: 0.42, hitStart: 0.11, hitEnd: 0.23, radius: 0.33, strength: 1.2, lunge: 1.4,
                  path: [{ x: 0.7, y: 1.0, z: 0.3 }, { x: 0.45, y: 1.0, z: 0.8 }, { x: 0, y: 1.0, z: 0.95 }, { x: -0.45, y: 1.0, z: 0.8 }, { x: -0.75, y: 1.0, z: 0.3 }],
                  keys: [K(0, { x: 0.06, y: -0.02, z: 0.3 }, { x: 0.8, y: 0.35, z: -0.3 }, 0.5),
                         K(0.28, { x: 0.08, y: -0.08, z: 0.4 }, { x: 1, y: 0.1, z: 0.3 }, 0.4),
                         K(0.42, { x: -0.06, y: -0.12, z: 0.45 }, { x: 0, y: 0.05, z: 1 }, -0.05),
                         K(0.58, { x: -0.22, y: -0.1, z: 0.36 }, { x: -1, y: 0.15, z: 0.2 }, -0.4),
                         K(1, { x: -0.2, y: -0.22, z: 0.28 }, { x: -0.3, y: 0.3, z: 0.9 }, -0.1)] },
                { time: 0.55, hitStart: 0.19, hitEnd: 0.3, radius: 0.35, strength: 2.2, lunge: 1.8, swingSound: ["p_swing_big", 0.9],
                  path: [{ x: -0.1, y: 1.9, z: 0.4 }, { x: -0.1, y: 1.4, z: 0.9 }, { x: -0.1, y: 0.4, z: 0.95 }],
                  keys: [K(0, { x: -0.22, y: 0.1, z: 0.22 }, { x: -0.4, y: 0.6, z: -0.6 }, -0.3),
                         K(0.3, { x: -0.2, y: 0.18, z: 0.3 }, { x: -0.3, y: 0.9, z: -0.2 }, -0.2),
                         K(0.45, { x: -0.1, y: -0.02, z: 0.45 }, { x: 0, y: 0.25, z: 1 }, 0.15),
                         K(0.56, { x: -0.08, y: -0.25, z: 0.42 }, { x: 0, y: -0.6, z: 0.8 }, 0.15),
                         K(1, { x: -0.1, y: -0.28, z: 0.35 }, { x: 0, y: -0.7, z: 0.7 }, 0)] }
            ]
        };
    }

    // ---------------------------------------------------------------- the holding layer
    // Installed by PlatformerCharacter.setWeapon. `rig` has the weapon definition (rig.weapon); `player` is the controller.
    static layer(rig) {
        return (pose, ctx) => {
            const def = rig.weapon, c = ctx.controller;
            if (!def || !c) return;
            const R = PlatformerRig, W = PlatformerWeapon, bi = rig.bi, ci = bi.chest, wi = bi.weapon;
            const r = c.ranged || { t: 0 }, s = r.t * r.t * (3 - 2 * r.t), onBack = W.worn(def, c.cfg), aw = c.aimW || 0;
            // stand side-on to it: the upper body turns (left shoulder forward, so the short left arm reaches the fore-grip),
            // split over the spine and chest; the neck turns back so the head still faces the target
            const sw = PlatformerMelee.pose(c);                               // a melee swing under way (melee.js)
            const tw = (def.twist || 0) * s * (0.5 + 0.5 * aw) + (sw ? sw.twist * sw.w : 0);
            // ...and leans with the aim: forward aiming down, back aiming up (part of the angle; the arms do the rest)
            let lean = 0;
            if (aw > 0.001 && c.aimPoint) {
                const t = ctx.toModel(c.aimPoint), el = Math.atan2(t.y - 0.85, Math.hypot(t.x, t.z));
                lean = -el * (def.aimLean !== undefined ? def.aimLean : 0.4) * aw * s;
            }
            if (Math.abs(tw) > 1e-4 || Math.abs(lean) > 1e-4) {
                const rot = (name, ax, a) => { const i = bi[name], h = Math.sin(a / 2), r = { x: ax === "x" ? h : 0, y: ax === "y" ? h : 0, z: 0, w: Math.cos(a / 2) };
                    const q = R.qmul(r, { x: pose.localQX[i], y: pose.localQY[i], z: pose.localQZ[i], w: pose.localQW[i] }); pose.setQuat(i, q.x, q.y, q.z, q.w); };
                rot("spine", "x", lean * 0.6); rot("chest", "x", lean * 0.4);
                rot("spine", "y", tw * 0.5); rot("chest", "y", tw * 0.5); rot("neck", "y", -tw);
                rot("neck", "x", lean * 0.5);                                 // the head looks down (or up) along the barrel
                pose.update();
            }
            const chestQ = { x: pose.worldQX[ci], y: pose.worldQY[ci], z: pose.worldQZ[ci], w: pose.worldQW[ci] };
            const chestP = { x: pose.worldX[ci], y: pose.worldY[ci], z: pose.worldZ[ci] };
            // carried on the back: in the chest's frame
            const sb = bi[def.slot.bone || "chest"], sbQ = { x: pose.worldQX[sb], y: pose.worldQY[sb], z: pose.worldQZ[sb], w: pose.worldQW[sb] };
            const sq = W.basis(def.slot.fwd, def.slot.up), sp = R.qrot(sbQ, def.slot.pos.x, def.slot.pos.y, def.slot.pos.z);
            const back = { q: R.qmul(sbQ, sq), p: { x: pose.worldX[sb] + sp.x, y: pose.worldY[sb] + sp.y, z: pose.worldZ[sb] + sp.z } };
            // out: ready, or aimed (the butt in the shoulder, the barrel at the aim point)
            // out, not aiming: in the chest's frame, so it rides the body's bob and lean
            const rq = W.basis(def.ready.fwd, def.ready.up), rp = R.qrot(chestQ, def.ready.pos.x, def.ready.pos.y, def.ready.pos.z);
            const ready = { q: R.qmul(chestQ, rq), p: { x: chestP.x + rp.x, y: chestP.y + rp.y, z: chestP.z + rp.z } };
            let held = ready;
            if (sw && sw.w > 0) {                                             // swinging: the swing's pose, in the chest's frame
                const q = W.basis(sw.fwd, sw.up), p = R.qrot(chestQ, sw.pos.x, sw.pos.y, sw.pos.z);
                held = W.mix(ready, { q: R.qmul(chestQ, q), p: { x: chestP.x + p.x, y: chestP.y + p.y, z: chestP.z + p.z } }, sw.w);
            }
            const armHold = def.hold === "arm";
            if (aw > 0.001 && c.aimPoint && armHold) {
                // out at arm's length: the grip on the line from the right shoulder to the target, the barrel along it
                const sh = bi.armR, S = { x: pose.worldX[sh], y: pose.worldY[sh], z: pose.worldZ[sh] }, t = ctx.toModel(c.aimPoint);
                let d = { x: t.x - S.x, y: t.y - S.y, z: t.z - S.z }; const dl = Math.hypot(d.x, d.y, d.z) || 1; d = { x: d.x / dl, y: d.y / dl, z: d.z / dl };
                const reach = def.reach || 0.37, G = { x: S.x + d.x * reach, y: S.y + d.y * reach, z: S.z + d.z * reach };
                const aq = W.basis(d, { x: 0, y: 1, z: 0 }), g = R.qrot(aq, def.grip.x, def.grip.y, def.grip.z);
                held = W.mix(ready, { q: aq, p: { x: G.x - g.x, y: G.y - g.y, z: G.z - g.z } }, aw);
            } else if (aw > 0.001 && c.aimPoint) {
                // the butt's pocket: in front of the right shoulder, in the (turned) chest's frame
                const so = R.qrot(chestQ, def.shoulder.x, def.shoulder.y, def.shoulder.z);
                const S = { x: chestP.x + so.x, y: chestP.y + so.y, z: chestP.z + so.z }, t = ctx.toModel(c.aimPoint);
                const aq = W.basis({ x: t.x - S.x, y: t.y - S.y, z: t.z - S.z }, { x: 0, y: 1, z: 0 });
                const b = R.qrot(aq, def.butt.x, def.butt.y, def.butt.z);
                const aimed = { q: aq, p: { x: S.x - b.x, y: S.y - b.y, z: S.z - b.z } };
                held = W.mix(ready, aimed, aw);
            }
            // reloading: back to the ready pose, muzzle up, while the left hand works at the muzzle
            const rs = PlatformerRanged.spec(def), rl = r.reload > 0 ? r.reload / rs.reloadTime : 0;   // 1 .. 0 as it goes
            const rw = rl > 0 ? Math.min(1, (1 - rl) * 5, rl * 5) : 0;
            if (rw > 0) {
                const RP = def.reloadPose || { pos: { x: 0, y: -0.2, z: 0.2 }, fwd: { x: 0.25, y: 0.75, z: 0.6 }, up: { x: 0, y: 0.6, z: -0.8 } };
                const up = W.basis(RP.fwd, RP.up), uq = R.qmul(chestQ, up), up0 = R.qrot(chestQ, RP.pos.x, RP.pos.y, RP.pos.z);
                held = W.mix(held, { q: uq, p: { x: chestP.x + up0.x, y: chestP.y + up0.y, z: chestP.z + up0.z } }, rw * rw * (3 - 2 * rw));
            }
            // the kick of a shot: the muzzle jumps up and the gun shoves back, about the butt
            if (r.kick > 0) {
                const k = r.kick * r.kick, kq = { x: Math.sin(-rs.kick.pitch * k / 2), y: 0, z: 0, w: Math.cos(-rs.kick.pitch * k / 2) };
                const pv = armHold ? def.grip : def.butt;                      // it pivots about the butt, or a pistol about the hand
                const b0 = R.qrot(held.q, pv.x, pv.y, pv.z), q2 = R.qmul(held.q, kq), b1 = R.qrot(q2, pv.x, pv.y, pv.z);
                const bk = R.qrot(q2, 0, 0, -rs.kick.back * k);
                held = { q: q2, p: { x: held.p.x + b0.x - b1.x + bk.x, y: held.p.y + b0.y - b1.y + bk.y, z: held.p.z + b0.z - b1.z + bk.z } };
            }
            // hidden when away: it appears in the right hand where that hand is, muzzle down, and swings up into place
            let start = back;
            if (!onBack) {
                const h = bi.handR, sq0 = W.basis({ x: 0, y: -0.6, z: 0.8 }, { x: 0, y: 0.8, z: 0.6 }), g0 = R.qrot(sq0, def.grip.x, def.grip.y, def.grip.z);
                start = { q: sq0, p: { x: pose.worldX[h] - g0.x, y: pose.worldY[h] - g0.y, z: pose.worldZ[h] - g0.z } };
            }
            const f = W.mix(start, held, s);
            // into a bone (a child of the chest): its rotation relative to the chest, and the offset that puts its origin at f.p
            const place = (bone, f) => {
                const lq = R.qmul(R.qinv(chestQ), f.q);
                pose.setQuat(bone, lq.x, lq.y, lq.z, lq.w);
                const rest = { x: rig.restX[bone] - rig.restX[ci], y: rig.restY[bone] - rig.restY[ci], z: rig.restZ[bone] - rig.restZ[ci] };
                const rr = R.qrot(chestQ, rest.x, rest.y, rest.z);
                const o = R.qrot(R.qinv(f.q), f.p.x - chestP.x - rr.x, f.p.y - chestP.y - rr.y, f.p.z - chestP.z - rr.z);
                pose.offsetX[bone] = o.x; pose.offsetY[bone] = o.y; pose.offsetZ[bone] = o.z;
            };
            const inChest = (P) => { const q = W.basis(P.fwd, P.up), p = R.qrot(chestQ, P.pos.x, P.pos.y, P.pos.z);
                return { q: R.qmul(chestQ, q), p: { x: chestP.x + p.x, y: chestP.y + p.y, z: chestP.z + p.z } }; };
            place(wi, f);
            // the off-hand piece (a shield): from its slot (or the left hand) to its ready pose, raised to `block` while blocking
            const OH = def.offHand;
            let fo = null;
            if (OH) {
                let startO;
                if (onBack && OH.slot) {
                    const ob = bi[OH.slot.bone || "chest"], obQ = { x: pose.worldQX[ob], y: pose.worldQY[ob], z: pose.worldQZ[ob], w: pose.worldQW[ob] };
                    const op = R.qrot(obQ, OH.slot.pos.x, OH.slot.pos.y, OH.slot.pos.z);
                    startO = { q: R.qmul(obQ, W.basis(OH.slot.fwd, OH.slot.up)), p: { x: pose.worldX[ob] + op.x, y: pose.worldY[ob] + op.y, z: pose.worldZ[ob] + op.z } };
                } else {
                    const h = bi.handL, q0 = W.basis({ x: 0.3, y: -0.3, z: 0.9 }, { x: 0, y: 1, z: 0 }), g0 = R.qrot(q0, OH.grip.x, OH.grip.y, OH.grip.z);
                    startO = { q: q0, p: { x: pose.worldX[h] - g0.x, y: pose.worldY[h] - g0.y, z: pose.worldZ[h] - g0.z } };
                }
                let heldO = OH.block ? W.mix(inChest(OH.ready), inChest(OH.block), c.blockW || 0) : inChest(OH.ready);
                if (sw && sw.w > 0 && (sw.off || OH.swing)) heldO = W.mix(heldO, inChest(sw.off || OH.swing), sw.w);   // the swing's own pose for it, or tucked out of the way
                fo = W.mix(startO, heldO, s);
                place(bi.offhand, fo);
            }
            pose.update();
            const mz = R.qrot(f.q, def.muzzle.x, def.muzzle.y, def.muzzle.z);   // where shots leave (world), for the controller
            c.muzzleWorld = ctx.toWorld({ x: f.p.x + mz.x, y: f.p.y + mz.y, z: f.p.z + mz.z });
            // hands: the right reaches for the grip as soon as the draw starts; the left joins for the second half
            if (r.t <= 0) return;
            const at = (p) => { const q = R.qrot(f.q, p.x, p.y, p.z); return { x: f.p.x + q.x, y: f.p.y + q.y, z: f.p.z + q.z }; };
            // the grip points are where the middle of each fist goes; the IK places the wrist, so it's set back from the
            // point along the forearm (solved twice: the second pass uses the forearm's direction from the first)
            const palm = def.palm !== undefined ? def.palm : 0.055;
            const reach = (side, target, w, pole) => {
                if (w <= 0) return;
                const h = bi["hand" + side], f = bi["fore" + side], now = { x: pose.worldX[h], y: pose.worldY[h], z: pose.worldZ[h] };
                const goal = { x: now.x + (target.x - now.x) * w, y: now.y + (target.y - now.y) * w, z: now.z + (target.z - now.z) * w };
                let wrist = goal;
                for (let pass = 0; pass < 2; pass++) {
                    rig.animator._solveIK({ upper: "arm" + side, lower: "fore" + side, end: "hand" + side, pole, target: wrist });
                    pose.update();
                    const d = { x: pose.worldX[h] - pose.worldX[f], y: pose.worldY[h] - pose.worldY[f], z: pose.worldZ[h] - pose.worldZ[f] }, l = Math.hypot(d.x, d.y, d.z) || 1;
                    wrist = { x: goal.x - d.x / l * palm * w, y: goal.y - d.y / l * palm * w, z: goal.z - d.z / l * palm * w };
                }
                rig.animator._solveIK({ upper: "arm" + side, lower: "fore" + side, end: "hand" + side, pole, target: wrist });
                pose.update();
            };
            const sm = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };
            if (def.build) reach("R", at(def.grip), onBack ? sm(r.t * 2.5) : 1, def.handPoles.R);   // (a weapon with no main piece leaves the right hand be)
            if (fo) {                                                          // the left fist on the off-hand piece's grip
                const q = R.qrot(fo.q, OH.grip.x, OH.grip.y, OH.grip.z);
                reach("L", { x: fo.p.x + q.x, y: fo.p.y + q.y, z: fo.p.z + q.z }, onBack ? sm(r.t * 2.5) : 1, OH.handPole || { x: 0.6, y: -0.8, z: -0.2 });
            }
            // the left hand: on the fore-grip (if it has one), and working the reload (if it has a reload motion)
            const RH = def.reloadHand === undefined ? { from: { x: 0, y: 0.03, z: 0.18 }, to: { x: 0, y: 0.03, z: 0.42 } } : def.reloadHand;
            let fore = def.fore ? at(def.fore) : null, lw = def.fore ? (onBack ? sm((r.t - 0.55) / 0.45) : sm(r.t * 3)) : 0;
            if (rw > 0 && RH) {                                                // back and forth between the two points
                const k = 0.5 - 0.5 * Math.cos((1 - rl) * Math.PI * 4);
                const ram = at({ x: RH.from.x + (RH.to.x - RH.from.x) * k, y: RH.from.y + (RH.to.y - RH.from.y) * k, z: RH.from.z + (RH.to.z - RH.from.z) * k });
                fore = fore ? { x: fore.x + (ram.x - fore.x) * rw, y: fore.y + (ram.y - fore.y) * rw, z: fore.z + (ram.z - fore.z) * rw } : ram;
                lw = Math.max(lw, rw);
            }
            if (fore) reach("L", fore, lw, def.handPoles.L);
            pose.update();
        };
    }

    // is this weapon worn (in its slot) while put away?
    static worn(def, cfg) {
        const h = def && def.holster ? def.holster : cfg && cfg.ranged && cfg.ranged.holster;
        return h === "worn" || h === "back";
    }

    // a rotation taking +z to `fwd` and +y toward `up`
    static basis(fwd, up) {
        const n = (v) => { const l = Math.hypot(v.x, v.y, v.z) || 1; return { x: v.x / l, y: v.y / l, z: v.z / l }; };
        const cr = (a, b) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
        const z = n(fwd); let xr = cr(up, z);
        if (Math.hypot(xr.x, xr.y, xr.z) < 1e-3) xr = cr(Math.abs(z.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 0, y: 0, z: 1 }, z);   // up along fwd: any up will do
        const x = n(xr), y = cr(z, x);
        // matrix [x y z] (columns) -> quaternion
        const m00 = x.x, m01 = y.x, m02 = z.x, m10 = x.y, m11 = y.y, m12 = z.y, m20 = x.z, m21 = y.z, m22 = z.z, tr = m00 + m11 + m22;
        let q;
        if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; q = { w: s / 4, x: (m21 - m12) / s, y: (m02 - m20) / s, z: (m10 - m01) / s }; }
        else if (m00 > m11 && m00 > m22) { const s = Math.sqrt(1 + m00 - m11 - m22) * 2; q = { w: (m21 - m12) / s, x: s / 4, y: (m01 + m10) / s, z: (m02 + m20) / s }; }
        else if (m11 > m22) { const s = Math.sqrt(1 + m11 - m00 - m22) * 2; q = { w: (m02 - m20) / s, x: (m01 + m10) / s, y: s / 4, z: (m12 + m21) / s }; }
        else { const s = Math.sqrt(1 + m22 - m00 - m11) * 2; q = { w: (m10 - m01) / s, x: (m02 + m20) / s, y: (m12 + m21) / s, z: s / 4 }; }
        return q;
    }
    static mix(a, b, t) {
        return { q: PlatformerAnimator.slerp(a.q, b.q, t), p: { x: a.p.x + (b.p.x - a.p.x) * t, y: a.p.y + (b.p.y - a.p.y) * t, z: a.p.z + (b.p.z - a.p.z) * t } };
    }
}
