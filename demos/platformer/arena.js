// demos/platformer/arena.js — test arena: one of every shape the physics layer can make, plus a water box.
// Used by the probe spike (and later as the character's playground). Tags live on `obj.body.tags`.
const ri2 = () => [0, 2, 1, 1, 2, 3, 0, 4, 2, 1, 3, 5, 0, 1, 5, 0, 5, 4, 2, 4, 5, 2, 5, 3];

class PlatformerArena {
    static build(world) {
        const objs = {};
        const add = (name, obj, tags) => {
            obj.name = name;
            if (tags) obj.body.tags = tags;
            world.addObject(obj);
            objs[name] = obj;
            return obj;
        };
        const V = (x, y, z) => new Vector3(x, y, z);

        // floor, with a pit cut out for the pool (x -4..4, z 7..17)
        add("floorLeft", new ActionPhysicsBox3D(26, 2, 60, 0, V(-17, -1, 0), "#4a5a48", { isVisible: true }));
        add("floorRight", new ActionPhysicsBox3D(26, 2, 60, 0, V(17, -1, 0), "#4a5a48", { isVisible: true }));
        add("floor", new ActionPhysicsBox3D(8, 2, 37, 0, V(0, -1, -11.5), "#4a5a48", { isVisible: true }));
        add("floorBack", new ActionPhysicsBox3D(8, 2, 13, 0, V(0, -1, 23.5), "#4a5a48", { isVisible: true }));
        add("poolBottom", new ActionPhysicsBox3D(8, 1, 10, 0, V(0, -6.5, 12), "#3a6a7a", { isVisible: true }));
        add("wall", new ActionPhysicsBox3D(8, 6, 1, 0, V(0, 3, -10), "#8a7a66", { isVisible: true }));
        add("ledgeBox", new ActionPhysicsBox3D(4, 2, 4, 0, V(-8, 1, -4), "#6a7a96", { isVisible: true }));
        add("tallBox", new ActionPhysicsBox3D(4, 5, 4, 0, V(-14, 2.5, -4), "#96667a", { isVisible: true }));
        add("cylinder", new ActionPhysicsCylinder3D(2, 3, 0, V(8, 1.5, -4), "#7a9666", { isVisible: true }));
        add("capsule", new ActionPhysicsCapsule3D(1, 4, 0, V(14, 2, -4), "#96967a", { isVisible: true }));
        add("cone", new ActionPhysicsCone3D(2, 4, 0, V(8, 2, 6), "#a67a4a", { isVisible: true }));
        add("sphere", new ActionPhysicsSphere3D(2, 0, V(14, 2, 6), "#7a66a6", { isVisible: true }));

        // staircase: 6 steps of 0.2 m rise (walkable by step-up), then a 0.6 m ledge (needs a jump)
        for (let i = 0; i < 6; i++) {
            const h = 0.2 * (i + 1);
            add("stair" + i, new ActionPhysicsBox3D(4, h, 1, 0, V(22, h / 2, 2 + i), "#8a8a96", { isVisible: true }));
        }
        add("tooHigh", new ActionPhysicsBox3D(4, 0.6, 3, 0, V(22, 0.3, -6), "#a05a5a", { isVisible: true }));

        // ledges to hang from: a flat-sided block and a round drum, both 3.4 m high
        add("ledgeMid", new ActionPhysicsBox3D(4, 3.4, 4, 0, V(16, 1.7, -12), "#7a96a6", { isVisible: true }));
        // L-shaped ledge: inside (concave) corners for hanging and wall shimmy
        add("ledgeL1", new ActionPhysicsBox3D(6, 3.4, 2, 0, V(16, 1.7, -20), "#7a96a6", { isVisible: true }));
        add("ledgeL2", new ActionPhysicsBox3D(2, 3.4, 4, 0, V(14, 1.7, -17), "#7a96a6", { isVisible: true }));
        add("ledgeDrum", new ActionPhysicsCylinder3D(2.2, 3.4, 0, V(24, 1.7, 8), "#a68a7a", { isVisible: true }));

        // wall-kick shaft: two tall walls 3 m apart
        add("shaftA", new ActionPhysicsBox3D(0.6, 14, 6, 0, V(-6, 7, -22), "#7a7a8a", { isVisible: true }));
        add("shaftB", new ActionPhysicsBox3D(0.6, 14, 6, 0, V(-9.2, 7, -22), "#8a7a7a", { isVisible: true }));

        // steep ramp (~59 degrees: too steep to stand on)
        const sv = [V(-3, 0, 0), V(3, 0, 0), V(-3, 5, 3), V(3, 5, 3), V(-3, 0, 3), V(3, 0, 3)];
        add("steepRamp", new ActionPhysicsMesh3D(sv, ri2(), 0, V(6, 0.01, 22), null, { isVisible: true }));

        // dynamic crates: one light, one heavy
        add("crateLight", new ActionPhysicsBox3D(1.2, 1.2, 1.2, 5, V(10, 1.0, 26), "#c89a5a", { isVisible: true }));
        add("crateHeavy", new ActionPhysicsBox3D(1.6, 1.6, 1.6, 80, V(14, 1.0, 26), "#8a6a3a", { isVisible: true }));

        // hazard course (west, open floor): every effect is just a tag (see actions_hurt.js)
        add("iceFloor", new ActionPhysicsBox3D(6, 0.06, 5, 0, V(-23, 0.03, 4), "#bfe6f2", { isVisible: true }), { slippery: 0.9 });
        add("conveyor", new ActionPhysicsBox3D(6, 0.06, 2.4, 0, V(-23, 0.03, -1.5), "#5a5a66", { isVisible: true }), { conveyor: { x: 3, z: 0 } });
        add("bouncePad", new ActionPhysicsBox3D(1.6, 0.2, 1.6, 0, V(-27, 0.1, -6.5), "#e0c040", { isVisible: true }), { bounce: 7 });
        add("spikes", new ActionPhysicsBox3D(1.4, 0.5, 1.4, 0, V(-23, 0.25, -6.5), "#8a2a2a", { isVisible: true }), { damage: 1 });
        add("lava", new ActionPhysicsBox3D(5, 0.06, 2.5, 0, V(-21.5, 0.03, -10.5), "#ff5a1a", { isVisible: true }), { lava: true });

        // attack targets. Anything is hittable with `tags: { hittable: true, onHit(object, info) }` (see actions_attack.js).
        // Breakable crates: any attack or a stomp breaks one; it comes back after a few seconds.
        const breakIt = (o) => { world.removeObject(o); setTimeout(() => { o._hitBy = null; world.addObject(o); }, 6000); };
        for (let i = 0; i < 5; i++) add("breakCrate" + i, new ActionPhysicsBox3D(0.9, 0.9, 0.9, 0, V(10 + i * 1.6, 0.45, 12), "#b8823e", { isVisible: true }), { hittable: true, onHit: breakIt });
        // object alpha showcase: one crate see-through, one faded right out (invisible, no shadow, but still solid)
        world.objects.forEach((o) => { if (o.name === "breakCrate1") o.alpha = 0.3; if (o.name === "breakCrate3") o.alpha = 0; });
        // things to carry (see carrying.js): attack picks one up, attack again throws it, crouch puts it down
        for (let i = 0; i < 3; i++) add("carryCrate" + i, new ActionPhysicsBox3D(0.55, 0.55, 0.55, 3, V(9 + i * 1.4, 0.3, 10), "#c9a15a", { isVisible: true }), { carryable: true });
        add("heavyBlock", new ActionPhysicsBox3D(1.1, 1.1, 1.1, 25, V(14.3, 0.55, 10), "#7a7f8a", { isVisible: true }), { carryable: { heavy: true } });
        // A punching dummy: a light dynamic block that gets knocked back (harder hits knock it further).
        add("dummy", new ActionPhysicsBox3D(0.7, 1.4, 0.7, 6, V(-14, 0.7, 18), "#c8c070", { isVisible: true }), {
            hittable: true,
            onHit: (o, h) => { const k = 2.2 * h.strength; o.body.applyImpulse({ x: h.dir.x * k, y: 1.2 + 0.6 * h.strength, z: h.dir.z * k }); }
        });

        // wedge ramp as a mesh: rises along +z from y=0 to y=3 over 8 units, 6 wide
        const rv = [V(-3, 0, 0), V(3, 0, 0), V(-3, 3, 8), V(3, 3, 8), V(-3, 0, 8), V(3, 0, 8)];
        const ri = [0, 2, 1, 1, 2, 3, 0, 4, 2, 1, 3, 5, 0, 1, 5, 0, 5, 4, 2, 4, 5, 2, 5, 3];
        add("meshRamp", new ActionPhysicsMesh3D(rv, ri, 0, V(-8, 0.01, 8), null, { isVisible: true }));

        // water volume: tagged, collides with nothing (so props pass through; the character swims in it)
        const water = add("water", new ActionPhysicsBox3D(8, 5, 10, 0, V(0, -3, 12), "#3a78c8", { isVisible: true, collisionMask: 0 }), { water: true });
        for (const t of water.triangles) t.alpha = 0.45;            // see through it
        for (const t of water._originalTriangles) t.alpha = 0.45;
        // a hangable grate overhead (jump up into it and hang): the west end has a block under it, too close to hang over
        add("hangGrate", new ActionPhysicsBox3D(9, 0.15, 3, 0, V(-21, 3.9, -26), "#5a6a7a", { isVisible: true }), { hangable: true });
        add("hangBlock", new ActionPhysicsBox3D(2, 2.4, 3, 0, V(-24.5, 1.2, -26), "#7a6a5a", { isVisible: true }));
        // climbing gym (north, behind the spawn): faces tagged `climbable` (see actions_climb.js)
        const CL = { climbable: true };
        add("climbFloor", new ActionPhysicsBox3D(56, 2, 28, 0, V(0, -1, 44), "#4a5a48", { isVisible: true }));
        // a sheer 12 m wall with a flat top: climb it, pull up onto the top, walk back off the edge to climb down
        add("climbSheer", new ActionPhysicsBox3D(6, 12, 1.5, 0, V(-18, 6, 40), "#8a6a5a", { isVisible: true }), CL);
        // a 60 degree slab, 8 m high, with a block to stand on behind its top (climbable too, so you can climb down its back)
        const slab = (run, rise) => [V(-3, 0, 0), V(3, 0, 0), V(-3, rise, run), V(3, rise, run), V(-3, 0, run), V(3, 0, run)];
        add("climbSlab60", new ActionPhysicsMesh3D(slab(4.62, 8), ri2(), 0, V(-8, 0.01, 36), null, { isVisible: true }), CL);
        add("climbSlab60Top", new ActionPhysicsBox3D(6, 8, 3, 0, V(-8, 4, 42.12), "#6a7a8a", { isVisible: true }), CL);
        // a 75 degree slab, the same height, nothing behind its top (the ridge isn't standable: you stop at it)
        add("climbSlab75", new ActionPhysicsMesh3D(slab(2.14, 8), ri2(), 0, V(1, 0.01, 36), null, { isVisible: true }), CL);
        // an L of two 9 m walls: outside corners at the ends, an inside corner where they meet
        add("climbCornerA", new ActionPhysicsBox3D(6, 9, 1.2, 0, V(12, 4.5, 44), "#7a8a6a", { isVisible: true }), CL);
        add("climbCornerB", new ActionPhysicsBox3D(1.2, 9, 5.4, 0, V(14.4, 4.5, 40.7), "#7a8a6a", { isVisible: true }), CL);
        // a round 12 m pillar to climb round
        add("climbPillar", new ActionPhysicsCylinder3D(1.4, 12, 0, V(22, 6, 40), "#8a8a6a", { isVisible: true }), CL);
        // a 5 m wall under a roof too steep to stand on (and not climbable): you stop under the roof
        add("climbRoofWall", new ActionPhysicsBox3D(6, 5, 1.5, 0, V(-18, 2.5, 52), "#8a6a5a", { isVisible: true }), CL);
        const rv2 = [V(-3, 0, -0.75), V(3, 0, -0.75), V(-3, 2.2, 0), V(3, 2.2, 0), V(-3, 0, 0.75), V(3, 0, 0.75)];
        add("climbRoof", new ActionPhysicsMesh3D(rv2, ri2(), 0, V(-18, 5, 52), null, { isVisible: true }));
        // a climbable wall next to a plain one: climbing sideways, you stop where the climbable part ends
        add("climbHalf", new ActionPhysicsBox3D(4, 8, 1, 0, V(-6, 4, 52), "#8a6a5a", { isVisible: true }), CL);
        add("plainHalf", new ActionPhysicsBox3D(4, 8, 1, 0, V(-2, 4, 52), "#6b6f7d", { isVisible: true }));
        // a climbable panel 3..8 m up a plain wall: climbing down, you stop at its bottom with your feet in the air
        add("plainBack", new ActionPhysicsBox3D(5, 9, 1, 0, V(8, 4.5, 52), "#6b6f7d", { isVisible: true }));
        add("climbPanel", new ActionPhysicsBox3D(3, 5, 0.3, 0, V(8, 5.5, 51.35), "#8a6a5a", { isVisible: true }), CL);

        // camera zones (examples of both kinds): invisible boxes tagged cameraZone; the box is the volume
        const zone = (name, mn, mx, cameraZone) => add(name, new ActionPhysicsBox3D(mx.x - mn.x, mx.y - mn.y, mx.z - mn.z, 0,
            V((mn.x + mx.x) / 2, (mn.y + mx.y) / 2, (mn.z + mx.z) / 2), "#000000", { isVisible: false, collisionMask: 0 }), { cameraZone });
        // the wall-kick shaft: look along it from its open end, from a little higher, and don't let the camera swing into a wall
        zone("shaft", { x: -9.0, y: -1, z: -25 }, { x: -6.2, y: 20, z: -19 }, { mode: "angle", yaw: 0, pitch: 0.5, dist: 9, lockYaw: true });
        // the hazard course: a fixed camera up high to the north, tracking you
        zone("hazards", { x: -29, y: -1, z: -13 }, { x: -17, y: 12, z: 7 }, { mode: "fixed", position: { x: -23, y: 11, z: 13 } });
        return objs;
    }

    // Enemies (core/enemies.js): one yard of them in the far south-east corner, well away from the start, each kept on a
    // short leash (home) so they stay in it.
    static addEnemies(enemies) {
        enemies.add("stomper", 9, 0, -25, { yaw: Math.PI, home: 3 });
        enemies.add("stomper", 11, 0, -27, { home: 3 });
        enemies.add("stomper", 12.5, 0, -24.5, { yaw: Math.PI / 2, home: 3 });
        enemies.add("bruiser", 16.5, 0, -26, { yaw: Math.PI, home: 3 });
        enemies.add("spitter", 21, 0, -27, { yaw: -Math.PI / 2, home: 3 });
    }

    // Kinematic set pieces. `movers` is a KeepMovers (demos/platformer/keep_movers.js); each body is an ordinary physics object.
    static addMovers(world, movers) {
        const V = (x, y, z) => new Vector3(x, y, z);
        const kin = (obj, name) => { obj.name = name; world.addObject(obj); return obj; };
        const K = { kinematic: true, isVisible: true };

        // carousel: a wide turntable you walk on
        const carousel = kin(new ActionPhysicsCylinder3D(5, 3, 0, V(-20, 1.5, 18), "#c8a24a", K), "carousel");   // as tall as the green cylinder (3 m)
        movers.add(carousel, KeepMover.spin(-20, 1.5, 18, 0.55));

        // spinner: a long 3 m wall sweeping round its hub; ride its top or get out of its way
        const bar = kin(new ActionPhysicsBox3D(13, 3, 0.8, 0, V(20, 1.5, 20), "#b8483a", K), "spinnerBar");   // 3 m, as tall as the carousel
        movers.add(bar, KeepMover.spin(20, 1.5, 20, 1.1));
        const hub = new ActionPhysicsCylinder3D(0.6, 3.5, 0, V(20, 1.75, 20), "#6a3a32", { isVisible: true });
        hub.name = "spinnerHub"; world.addObject(hub);

        // ferris wheel in the XY plane: six upright gondolas orbiting a hub (hangable underneath)
        const cx = -22, cy = 8, cz = -18, R = 5.5, rate = 0.32;
        for (let i = 0; i < 6; i++) {
            const phase = i / 6 * Math.PI * 2;
            const g = kin(new ActionPhysicsBox3D(2.6, 0.3, 2.4, 0, V(cx + R, cy, cz), i % 2 ? "#4a8ac8" : "#c85a8a", K), "gondola" + i);
            g.body.tags = { hangable: true };                  // jump up under one as it comes past and ride it round
            movers.add(g, KeepMover.orbitXY(cx, cy, cz, R, rate, phase));
        }
        const pillar = new ActionPhysicsCylinder3D(0.5, 16, 0, V(cx, cy / 2 - 0.5, cz - 3), "#555a66", { isVisible: true });
        pillar.name = "wheelPillar"; world.addObject(pillar);

        // lift: rises and falls
        const lift = kin(new ActionPhysicsBox3D(4, 0.4, 4, 0, V(26, 4, -20), "#5ac8a0", K), "lift");
        movers.add(lift, KeepMover.oscillate(26, 4, -20, 0, 3.8, 0, 9));

        // magic carpet: a loop round the edge of the arena, all four sides, climbing and dipping. Kept outside x/z = +-28
        // so it clears the lift (east), the slider (south) and, low on the west side, the ferris wheel's gondolas.
        const carpet = kin(new ActionPhysicsBox3D(2, 0.15, 3, 0, V(-29, 1.2, 26), "#7a2e78", K), "magicCarpet");
        movers.add(carpet, KeepMover.path([
            [-29, 1.2, 26], [-26, 1.8, 29],            // NW corner (low: easy to board from the spawn side)
            [0, 4.5, 29],
            [26, 6.5, 29], [29, 7, 26],                // NE
            [29, 9, 0],
            [29, 3, -26], [26, 2.5, -29],              // SE (dives)
            [0, 6, -29],
            [-26, 3, -29], [-29, 2.5, -26],            // SW
            [-29, 2.5, -18],                           // low past the ferris wheel
            [-29, 5, 5]
        ], 4));

        // crusher (west, between the hazard course and the carousel): a block slides into a fixed wall and closes the gap
        // completely, then backs off. Stand between them to get pinned.
        const crushWall = new ActionPhysicsBox3D(0.6, 2.6, 3, 0, V(-28.5, 1.3, 10.5), "#6b6f7d", { isVisible: true });
        crushWall.name = "crushWall"; world.addObject(crushWall);
        const pusher = kin(new ActionPhysicsBox3D(1.5, 2.2, 3, 0, V(-24.2, 1.1, 10.5), "#c8604a", K), "crusher");
        movers.add(pusher, KeepMover.oscillate(-24.225, 1.1, 10.5, 3.225, 0, 0, 5));   // closes to touching the wall (x -27.45)

        // slider: moves side to side
        const slider = kin(new ActionPhysicsBox3D(3.5, 0.4, 3.5, 0, V(8, 0.4, -24), "#a07ac8", K), "slider");
        movers.add(slider, KeepMover.oscillate(8, 0.4, -24, 7, 0, 0, 7));
    }
}
