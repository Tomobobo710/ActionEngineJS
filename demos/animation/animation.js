// demos/animation/animation.js - the engine's shared skeleton: ActionSkeleton and ActionPose. ActionEngine alone, reaching with it (reach, aim, ActionSpot, ActionGrip), playing moves on it (ActionAnimator, ActionClip, ActionBlend), and what hangs on it (ActionChains), and nobody here is a person.
class Game {
    static WIDTH = 1600;
    static HEIGHT = 900;

    static NOTES = {
        start: { title: "A skeleton and its poses", code: `
skeleton = new ActionSkeleton([
    { name: "base", parent: null,   x: 0, y: 0.09, z: 0 },
    { name: "low",  parent: "base", x: 0, y: 0.13, z: 0 }, ...
]);
pose = skeleton.createPose();
object.getBoneMatrices = () => pose.matrices();

// every frame
pose.reset();
pose.rotate(low, pitch, yaw, roll);    // and so on
pose.update();`, text: ["The skeleton is what the bones are: one for all lamps. A pose is how one lamp holds them right now. The pose doesn't care who writes it: code like here, a Blender clip, the platformer, or a driver of your own.", "For the mesh, each triangle says which bones it hangs on: jointData and weightData."] },
        crowd: { title: "One skeleton, many poses", code: `
for (const lamp of lamps) lamp.pose = skeleton.createPose();`, text: ["They share the skeleton and the mesh; only the pose is their own, so none of them can disturb another. A pose is about 2 KB for a rig this size."] },
        bones: { title: "Where the bones are", code: `
pose.position("head")                 // the bone itself
pose.point("bulb", [0, 1.02, 0.55])   // a spot of the rest pose
pose.direction("head", [0, -1, 0])    // which way that points now`, text: ["All after update(). A name or a bone's number both do. Red, green and blue are each bone's own x, y and z.", "point takes a place on the model as it was built and says where it is now: a muzzle, a hand, an eye. The bulbs' light and sparks sit on one."] },
        rest: { title: "The rest pose, and turned bones", code: `
{ name: "low", parent: "base", x: 0, y: 0.13, z: 0,
  rotation: [sin(a / 2), 0, 0, cos(a / 2)] }`, text: ["No rotation in a pose is always the pose the model was built in: a lamp half folded. Press again and it wakes up.", "rotation is how a bone is turned at rest, so that its own axes run along the arm and bending it is always the same axis. Leave it out and it isn't turned. Rigs from Blender nearly always have it: GLBRigLoader fills it in, and ActionClipSampler plays their clips on a pose."] },
        place: { title: "In the world", code: `
pose.place(hero.position, hero.yaw);          // or a quaternion
pose.place(hero.position, hero.yaw, 0.6);     // and smaller
pose.place(null);                             // back`, text: ["Placed, everything a pose says is in the world: what feet, hands on doors and hair in the wind need. Leave the object's own position at 0 then.", "Not placed, it is all in the model's own space and you move the object, as the platformer does."] },
        shift: { title: "Parts that come off", code: `
pose.shift(bulb, 0, -0.3, 0);     // in the parent's axes
pose.translate(neck, 0, 0.1, 0);  // in its own: stretch
pose.size[bulb] = 0;              // gone, or any size`, text: ["For machines: a magazine out of a gun, a slide going back, a drawer. shift moves a bone the way its parent is turned, translate the way it is turned itself.", "size is for what hangs on that one bone and moves nothing below it. setScale is the other kind: it goes on down the chain."] },
        pass: { title: "Reaching", code: `
// after pose.update(): two bones, and the end of them
pose.reach("low", "high", "head", ball, {
    weight: 0.7,              // how much of the way
    pole: [0, 0.3, -1] });    // where the elbow points
// then turn the head to it
pose.aim("head", mouth, ball, { limit: 2 });`, text: ["The target is a point or anything with a position. Too far away, the limb stretches out towards it, and reach tells you by how much it misses. Ease weight in and out and it blends with whatever the pose was doing: here they still breathe.", "rotation: how the end is turned (a hand on a handle). hinge keeps an elbow from twisting; swing with dt keeps it from flipping across in one frame.", "Bones on (2) shows what each is reaching for. E: how the ball is held."] },
        spot: { title: "A place on something", code: `
mouth = lamp.pose.spot("head", [0, 1.1, 0.5]);   // on a bone
knob = new ActionSpot(door, [0.8, 1, 0]);        // on an object

mouth.position      // where it is now
mouth.rotation      // how that thing is turned
mouth.keep(ball.rotation)   // hold it the way it lay`, text: ["It goes wherever that thing goes. And because it has a position, everything that takes one takes a spot: reach, aim, a camera's target, a sound.", "That is how a hand can be on a magazine that is on a gun that is in the other hand."] },
        grip: { title: "From one hold to the next", code: `
ball.grip = new ActionGrip(onTheDesk);
ball.grip.to(red.mouth, 0.2);         // picked up
ball.grip.to(blue.mouth, 0.2);        // handed over
ball.grip.to(onTheDesk, 0.5, { ease: "in", arc: [0, 0.2, 0] });

// every frame
ball.grip.update(dt);
ball.position = ball.grip.position;
ball.rotation = ball.grip.rotation;`, text: ["Both ends may be moving all the while, and once there it doesn't slip. Send it somewhere else halfway and it turns round without a jump.", "It works for the thing that is held and for the hand that holds: each lamp's reach follows a grip as well, going from the ball to the meeting place. grip.there says when it has arrived, onEnd calls you."] },
        dance: { title: "Playing a move, and blending", code: `
anim = new ActionAnimator(pose, { late: { head: 1.6 } });

go = new ActionBlend([[0, sway], [1, jump]]);
anim.play(go);
go.value = nearTheBall;          // any time: stand, walk, run

// every frame, instead of pose.reset() and pose.update()
anim.update(dt);`, text: ["The closer the ball, the wilder they dance. A blend's moves run in step, so half way through a walk is half way through the run.", "A move is anything with sample(pose, seconds): an ActionClip, a clip from Blender (ActionClipSampler), a blend, or a plain function. What these lamps do when they aren't dancing is a function."] },
        sneeze: { title: "From one move into the next", code: `
anim.play(sneeze, { onEnd: () => anim.play(alive) });
anim.play(sneeze, { fade: 0.4 });     // seconds. 0: a hard cut`, text: ["The new move starts at once. What the body was still doing, and how fast, dies away on top of it. So it never jumps, not even when you press this again half way through a sneeze. 0 shows what it would be without.", "late: some parts take longer than others. Hips first, then the head: a body that arrives all at once looks like a machine."] },
        clip: { title: "Writing a move", code: `
sneeze = new ActionClip(skeleton, [
    [0.0, {}],
    [0.6, { low: [0.35, 0, 0], head: [0.6, 0, 0] }],
    [0.9, { head: [0.75, 0, 0] }],
    [1.0, { low: [-0.35, 0, 0], head: [0.4, 0, 0],
            base: { shift: [0, 0, -0.05] } }, "out"],
    [1.9, {}]
], { events: [[0.97, "achoo"]] });`, text: ["Seconds, then what each bone does: pitch, yaw, roll, counted from the rest pose. Or { turn, shift, move, scale, size }.", "A key names only what it sets; the rest goes on to the next key that names it. By default it passes through a key without stopping and never swings past it. The word at the end is how it goes INTO that key: snap, in, out, inOut, overshoot, linear, hold, or a function."] },
        event: { title: "When something happens in a move", code: `
clip.events = [[0.36, "sound", "magOut"], [0.56, "drop"]];

anim.on("sound", (name) => audio.play(name, {
    position: pose.spot("mag") }));
anim.on("drop", (value, track) => ...);`, text: ["Each comes exactly once, in order, however slow the frame; in a loop once a round; and not at all if the move is cut short before it. The thumps, the dust and the sneeze here are events.", "It works on Blender clips too: set events on the ActionClipSampler. A blend sends those of the move it has more of."] },
        nod: { title: "Layers", code: `
anim.layer("nod", nod, { add: true });         // on top of all that
anim.layer("wave", wave, { on: "armR" });      // instead, from there on
anim.layer("aim", aim, { on: ["head", "neck"], weight: 0.5 });
anim.layer("nod", null);                       // off`, text: ["add: true adds the move to whatever is going on: a nod, a flinch, recoil, breath. Without it the layer takes over: on a bone and everything that hangs on it, on a list of bones, or on all.", "They nod while they dance, sneeze or pass the ball. A layer that doesn't loop takes itself off."] },
        fade: { title: "What the fading does", code: `
blue.anim.play(next, { fade: 0 });       // snaps
gold.anim.play(next, { fade: 0.35 });    // flows

anim.fade = 0.35;    // for all that don't say
anim.carry = 0;      // fade, but forget the speed it had
anim.settle();       // after a teleport: forget what was`, text: ["Blue and gold are told to do the same at the same moment, over and over. Blue has no fading: it is in the new pose from one frame to the next. Gold carries what it was doing over into it.", "It only shows when one move takes over from another. While a move just plays there is nothing to fade."] },
        cape: { title: "Cloth", code: `
loose = new ActionChains(cape.pose);
loose.sheet(columns, {            // [["a1", "a2"], ["b1", "b2"], ...]
    stiffness: 0.02, gravity: 6, drag: 0.12,
    hits: [{ from: lamp.pose.spot("head", neck),
             to: lamp.pose.spot("high", elbow), radius: 0.06 }]
});
// every frame, last of all
loose.update(dt);`, text: ["Bones in columns. Each column swings by itself, and a sheet makes neighbours hold on to each other, so it stays one piece of cloth. round: true for a skirt.", "The capes have a skeleton of their own, placed on the lamp's neck every frame. What they can't go through is on the lamp's: a hit may be a spot on anybody."] },
        wind: { title: "Wind", code: `
loose.wind = [9, 0, 3];      // how hard it pulls, by direction
chain.wind = 0.2;            // how much this one cares
loose.calm = 0.7;            // for a run`, text: ["It gusts by itself, and no two bones feel the same.", "calm: how much of the body's own movement the loose parts simply go along with. Running steps come at nearly the rate hair swings by itself, and each one would push it higher, like a child on a swing. About 0.7 stops that."] },
        chain: { title: "Chains, hair, tails", code: `
loose.add(["bead1", "bead2", ...], {
    stiffness: 0, drag: 0.1, gravity: 9.8 });
loose.add(["hair1", "hair2", "hair3"], {
    stiffness: 0.1, settle: 8 });`, text: ["The little pull chain on each neck is one. stiffness: 0 a rope, 0.1 hair, 0.4 an antenna. drag: how much it trails. settle: it comes to rest with the head it hangs on; without it, hair is a slinky.", "The shape they swing about is the pose's, so a move can wag a tail that swings as well."] },
        cord: { title: "Held at both ends", code: `
cord = loose.add(bones, {
    stiffness: 0.004, gravity: 9.8, grip: 0.8,
    end: socket,
    hits: [{ from: ball, radius: 0.17 }] });
loose.floor = 0.012;
cord.end = null;             // pulled out`, text: ["end is a point or anything with a position, so a rope can go from one hand to another. Too far away it is stretched straight, and cord.missed says by how much: time to pull the plug.", "The cords lie on the desk (floor, grip), follow the lamps when they hop, and the ball shoves them about."] }
    };

    static A = { low: -0.55, high: 0.62, head: 2.05 };          // how far each is leaning at rest, radians from straight up, forward +
    static LOW = 0.52;
    static HIGH = 0.5;

    static defs() {
        const A = Game.A, turn = (a) => [Math.sin(a / 2), 0, 0, Math.cos(a / 2)], up = (p, a, l) => ({ x: 0, y: p.y + Math.cos(a) * l, z: p.z + Math.sin(a) * l });
        const low = { x: 0, y: 0.13, z: 0 }, high = up(low, A.low, Game.LOW), head = up(high, A.high, Game.HIGH), bulb = up(head, A.head, 0.17);
        return [
            { name: "base", parent: null, x: 0, y: 0, z: 0 },
            { name: "low", parent: "base", ...low, rotation: turn(A.low) },
            { name: "high", parent: "low", ...high, rotation: turn(A.high) },
            { name: "head", parent: "high", ...head, rotation: turn(A.head) },
            { name: "bulb", parent: "head", ...bulb, rotation: turn(A.head) }
        ];
    }

    constructor(canvases, input, audio) {
        this.input = input;
        this.audio = audio;
        this.gui = canvases.guiCtx;
        this.renderer = new ActionRenderer3D(canvases.gameCanvas);
        this.renderer.applyLightingProfile({ sun: { direction: [0.55, -0.6, -0.5], intensity: 1.1, color: [0.62, 0.68, 1] }, sky: "night", range: 30 });
        this.renderer.finish = { bloom: 0.45, reflections: { ripple: 0.05 }, vignette: 0.35 };
        this.renderer.particleLights = 12;
        this.camera = new ActionCamera(new Vector3(0, 2.1, 6), new Vector3(0, 0.75, 0));
        this.camera.fov = 0.72;
        this.camera.handheld = 0.5;
        this.particles = new ActionParticles();
        this.time = 0;

        this.skeleton = new ActionSkeleton(Game.defs());
        this.writeMoves();
        this.meshes = ["#c8352b", "#2f7f8c", "#d99a2b"].map((color) => this.lampMesh(color));
        this.lamps = [this.lamp(0, [0, 0, 0], 1.35), this.lamp(1, [-1.7, 0, 0.7], 0.72), this.lamp(2, [1.75, 0, 0.5], 0.58)];
        this.few = this.lamps;
        this.on = { crowd: false, bones: false, rest: false, place: false, shift: false, pass: false, dance: false, nod: false, fade: false, cape: false, wind: false };

        const wood = new Material({ name: "desk", roughness: 0.34, metallic: 0 }), desk = new RenderableObject();
        desk.isStatic = true;
        desk.triangles = this.desk(wood);
        this.scene = [desk];
        this.ball = new RenderableObject();
        this.ball.isStatic = true;
        this.ball.triangles = this.ballMesh();
        this.ballTurn = new Quaternion(0, 0, 0, 1);
        this.ball.position = new Vector3(1, 0.16, 1.6);

        this.keys = { crowd: "1", bones: "2", rest: "3", place: "4", shift: "5", pass: "6", dance: "7", sneeze: "8", nod: "9", fade: "0", cape: "C", wind: "W" };
        for (const id in this.keys) input.registerAction("Demo_" + id, [(/\d/.test(this.keys[id]) ? "Digit" : "Key") + this.keys[id]]);
        this.dress();
        this.panel = new DemoNotes(input, this.gui, Game.NOTES);
        window.demo = this;
    }

    // ---------------------------------------------------------------- modelling: everything is turned on a lathe, round a bone
    // profile: [[radius, along]] going up, outside on the right. at: where, tilt: which way the axis leans (as Game.A)
    lathe(out, profile, at, tilt, bone, color, o = {}) {
        const n = o.sides || 28, c = Math.cos(tilt), s = Math.sin(tilt), side = o.side || 0, place = (x, y, z) => new Vector3(at.x + x + side, at.y + y * c - z * s, at.z + y * s + z * c), dir = (x, y, z) => new Vector3(x, y * c - z * s, y * s + z * c);
        // (a corner gets a normal for each side of it, a gentle bend one between them)
        const slope = profile.slice(1).map((p, i) => { const r = p[0] - profile[i][0], y = p[1] - profile[i][1], l = Math.hypot(r, y) || 1; return [y / l, -r / l]; });
        const normal = (i, k) => { const a = slope[i], b = slope[i + k]; if (!b || a[0] * b[0] + a[1] * b[1] < 0.75) return a; const l = Math.hypot(a[0] + b[0], a[1] + b[1]); return [(a[0] + b[0]) / l, (a[1] + b[1]) / l]; };
        const joint = [this.skeleton.boneIndex(bone), 0, 0, 0];
        for (let i = 0; i < slope.length; i++) {
            const lo = normal(i, -1), hi = normal(i, 1);
            for (let j = 0; j < n; j++) {
                const v = [[i, j, lo], [i + 1, j, hi], [i + 1, j + 1, hi], [i, j + 1, lo]].map(([k, q, m]) => { const a = q / n * Math.PI * 2, x = Math.sin(a), z = Math.cos(a); return { p: place(profile[k][0] * x, profile[k][1], profile[k][0] * z), n: dir(m[0] * x, m[1], m[0] * z) }; });
                for (const f of [[0, 2, 1], [0, 3, 2]]) {
                    if (profile[i][0] === 0 && f[1] === 3 || profile[i + 1][0] === 0 && f[1] === 2) continue;
                    const t = new Triangle(v[f[0]].p, v[f[1]].p, v[f[2]].p, color);
                    t.vertexNormals = f.map((k) => v[k].n);
                    t.jointData = [joint, joint, joint];
                    t.weightData = [[1, 0, 0, 0], [1, 0, 0, 0], [1, 0, 0, 0]];
                    if (o.material) t.material = o.material;
                    out.push(t);
                }
            }
        }
    }

    lampMesh(color) {
        const T = [], D = Object.fromEntries(Game.defs().map((d) => [d.name, d])), A = Game.A, steel = "#c9ced6", dark = "#24262b";
        const paint = this.paint || (this.paint = new Material({ name: "paint", roughness: 0.28, metallic: 0 })), metal = this.metal || (this.metal = new Material({ name: "steel", roughness: 0.25, metallic: 1 })), inside = this.inside || (this.inside = new Material({ name: "inside", roughness: 0.6, metallic: 0 }));
        const P = { material: paint, sides: 40 }, M = { material: metal, sides: 20 };
        // the foot: a heavy disc with a rounded rim, a rubber ring under it, a post
        this.lathe(T, [[0.262, 0], [0.262, 0.012], [0.25, 0.014]], D.base, 0, "base", dark, { sides: 40, material: inside });
        this.lathe(T, [[0.27, 0.014], [0.281, 0.020], [0.285, 0.032], [0.279, 0.044], [0.262, 0.052], [0.18, 0.060], [0.09, 0.066], [0.066, 0.072], [0.052, 0.084], [0.046, 0.10], [0.044, 0.118], [0.036, 0.130], [0, 0.132]], D.base, 0, "base", color, P);
        // two arms: a pair of rods each, a spring between them, a round joint at both ends
        for (const [bone, l] of [["low", Game.LOW], ["high", Game.HIGH]]) {
            for (const s of [-1, 1]) this.lathe(T, [[0, 0], [0.0125, 0], [0.0125, l], [0, l]], D[bone], A[bone], bone, steel, { ...M, side: s * 0.032 });
            this.lathe(T, [[0, 0.05], [0.021, 0.05], [0.024, 0.056], [0.024, 0.075], [0.021, 0.081], [0, 0.081]], D[bone], A[bone], bone, dark, { sides: 20, material: inside });
            const coil = [[0, 0.09]];
            for (let i = 0; i <= 34; i++) coil.push([i % 2 ? 0.0175 : 0.0115, 0.09 + i * 0.0068]);
            coil.push([0.005, 0.33], [0.005, l - 0.03], [0, l - 0.03]);
            this.lathe(T, coil, D[bone], A[bone], bone, steel, { ...M, sides: 14 });
        }
        for (const [bone, at] of [["low", D.low], ["high", D.high], ["head", D.head]]) this.knob(T, at, bone, color, steel, paint, metal);
        // the shade: a neck with cooling rings, a cap, the bell, its rolled edge, and white inside
        const h = D.head, a = A.head;
        this.lathe(T, [[0, -0.03], [0.04, -0.03], [0.048, -0.022], [0.048, 0.0], [0.043, 0.004], [0.043, 0.012], [0.05, 0.016], [0.05, 0.026], [0.045, 0.03], [0.045, 0.038], [0.054, 0.042], [0.06, 0.055], [0.078, 0.075], [0.105, 0.105], [0.135, 0.145], [0.165, 0.195], [0.19, 0.25], [0.205, 0.292], [0.213, 0.300], [0.214, 0.308], [0.207, 0.312], [0.200, 0.308]], h, a, "head", color, P);
        this.lathe(T, [[0.200, 0.308], [0.196, 0.29], [0.18, 0.245], [0.155, 0.19], [0.125, 0.14], [0.095, 0.103], [0.06, 0.08], [0, 0.078]], h, a, "head", "#f4efe2", { sides: 40, material: inside });
        // the bulb: a screw and a pear of glass
        const b = D.bulb, screw = [[0, -0.10]];
        for (let i = 0; i <= 10; i++) screw.push([i % 2 ? 0.0255 : 0.0225, -0.098 + i * 0.0045]);
        this.lathe(T, screw.concat([[0.024, -0.05]]), b, a, "bulb", steel, M);
        const pear = [[0.024, -0.05]];
        for (let i = 1; i <= 14; i++) { const u = i / 14 * Math.PI * 0.86 + Math.PI * 0.14; pear.push([Math.max(0, Math.sin(u) * 0.062), 0.03 - Math.cos(u) * 0.062]); }
        pear[14][0] = 0;
        this.lathe(T, pear, b, a, "bulb", "#fff2d0", { sides: 26, material: this.glass || (this.glass = new Material({ name: "glass", roughness: 0.4, metallic: 0, emissive: [1, 0.72, 0.38], emissiveStrength: 7 })) });
        return T;
    }

    // a joint: a drum lying across, with a wing nut's worth of steel on each end
    knob(T, at, bone, color, steel, paint, metal) {
        const ring = (profile, tint, material) => {
            const from = T.length;
            this.lathe(T, profile, { x: 0, y: 0, z: 0 }, 0, bone, tint, { sides: 24, material });
            // (turned on its side: up becomes across)
            for (const t of T.slice(from)) {
                const lay = (v) => new Vector3(v.y, -v.x, v.z);
                const n = t.vertexNormals.map(lay);
                t.vertices = t.vertices.map((v) => { const q = lay(v); return new Vector3(q.x + at.x, q.y + at.y, q.z + at.z); });
                t.vertexNormals = n;
                t.normal = t.calculateNormal();
            }
        };
        ring([[0, -0.046], [0.030, -0.046], [0.036, -0.040], [0.036, 0.040], [0.030, 0.046], [0, 0.046]], color, paint);
        for (const s of [-1, 1]) ring([[0, s * 0.054 - 0.010], [0.014, s * 0.054 - 0.010], [0.017, s * 0.054 - 0.006], [0.017, s * 0.054 + 0.006], [0.014, s * 0.054 + 0.010], [0, s * 0.054 + 0.010]], steel, metal);
    }

    desk(material) {
        const out = [], shades = ["#6b4229", "#74482d", "#633c25", "#704530", "#5e3822"];
        for (let i = -26; i < 26; i++) for (let j = -5; j < 3; j++) {        // planks, their ends staggered
            const x0 = i * 0.7 + 0.004, x1 = i * 0.7 + 0.696, z0 = j * 5 + (i & 1) * 2.1 + 0.004, z1 = z0 + 4.992, p = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]].map(([x, z]) => new Vector3(x, 0, z)), color = shades[(i * 7 + j * 3 + 500) % 5];
            for (const f of [[0, 2, 1], [0, 3, 2]]) { const t = new Triangle(p[f[0]], p[f[1]], p[f[2]], color); t.material = material; out.push(t); }
        }
        const p = [[-30, -30], [30, -30], [30, 30], [-30, 30]].map(([x, z]) => new Vector3(x, -0.02, z));
        out.push(new Triangle(p[0], p[2], p[1], "#1a100a"), new Triangle(p[0], p[3], p[2], "#1a100a"));
        return out;
    }

    ballMesh() {
        const out = [], rubber = new Material({ name: "rubber", roughness: 0.35, metallic: 0 }), at = (i, j) => { const a = i / 24 * Math.PI, b = j / 32 * Math.PI * 2; return new Vector3(Math.sin(a) * Math.sin(b), Math.cos(a), Math.sin(a) * Math.cos(b)); };
        for (let i = 0; i < 24; i++) for (let j = 0; j < 32; j++) {
            const n = [at(i, j), at(i, j + 1), at(i + 1, j + 1), at(i + 1, j)], color = i < 2 || i > 21 ? "#f2ead8" : Math.abs(i - 11.5) < 2 ? "#f2ead8" : j % 16 < 8 ? "#2f6fd0" : "#e8b52c";
            for (const f of [[0, 2, 1], [0, 3, 2]]) { if (i === 0 && f[1] === 2 || i === 23 && f[1] === 3) continue; const t = new Triangle(...f.map((k) => n[k].mult(0.16)), color); t.vertexNormals = f.map((k) => n[k]); t.material = rubber; out.push(t); }
        }
        return out;
    }

    // ---------------------------------------------------------------- the lamps
    lamp(kind, at, scale) {
        const pose = this.skeleton.createPose(), object = new RenderableObject();
        object.isStatic = true;                         // the shape never changes: the bones move it
        object.triangles = this.meshes[kind];
        object._stableMeshId = "lamp-" + kind;
        object.getBoneMatrices = () => pose.matrices();
        const lamp = { pose, object, scale, home: at, at: new Vector3(...at), yaw: 0, seed: at[0] * 3.7 + at[2] * 1.9, hop: null, wait: 1 + Math.random() * 2, look: 0, awake: 1, dip: 0, squash: 0, turn: 0, up: 0 };
        lamp.alive = (pose) => this.alive(lamp, pose);
        lamp.dance = new ActionBlend([[0, this.moves.sway], [1, this.moves.jump]]);
        lamp.anim = new ActionAnimator(pose, { fade: 0.35, late: { high: 1.2, head: 1.6, bulb: 1.6 } });
        lamp.anim.play(lamp.alive);
        this.listenTo(lamp);
        return lamp;
    }

    // what a lamp is up to: where it is, what it looks at
    act(lamp, dt) {
        const { seed } = lamp, ease = (a, b, k) => a + (b - a) * (1 - Math.exp(-k * dt));
        const to = (lamp.face ? lamp.face.at || lamp.face.position : this.ball.position).sub(lamp.at), heading = Math.atan2(to.x, to.z), far = Math.hypot(to.x, to.z) / lamp.scale;
        lamp.awake = ease(lamp.awake, this.on.rest ? 0 : 1, 4);
        const k = lamp.awake;

        // hopping about, if they may
        let up = 0, squash = 0;
        if (lamp.hop) {
            const h = lamp.hop;
            h.t += dt / h.length;
            const u = h.t, air = Math.max(0, Math.min(1, (u - 0.28) / 0.5));
            lamp.at = h.from.lerp(h.to, air);
            up = 4 * air * (1 - air) * 0.42 * lamp.scale;
            squash = u < 0.28 ? Math.sin(u / 0.28 * Math.PI / 2) : u < 0.4 ? 1 - (u - 0.28) / 0.12 * 1.7 : u < 0.78 ? -0.7 + (u - 0.4) / 0.38 * 0.7 : Math.sin((u - 0.78) / 0.22 * Math.PI) * 0.9;
            if (u >= 1) { lamp.hop = null; lamp.wait = 0.15 + Math.random() * 1.1; }
        } else if (this.on.place && k > 0.9 && (lamp.wait -= dt) < 0) {
            const a = heading + (Math.random() - 0.5) * 1.4, d = Math.min(0.9 * lamp.scale, Math.max(0, far * lamp.scale - 0.75 * lamp.scale));
            const goal = new Vector3(lamp.at.x + Math.sin(a) * d, 0, lamp.at.z + Math.cos(a) * d), taken = this.lamps.some((o) => o !== lamp && Math.hypot((o.hop ? o.hop.to : o.at).x - goal.x, (o.hop ? o.hop.to : o.at).z - goal.z) < 0.34 * (o.scale + lamp.scale));
            const tied = lamp.cord && goal.distanceTo(lamp.cord.socket) > Game.CORD - 0.4;       // (as far as the cord goes)
            lamp.hop = { t: 0, length: 0.62 + 0.25 * lamp.scale, from: lamp.at.clone(), to: taken || tied ? lamp.at.clone() : goal };
        } else if (!this.on.place && !lamp.hop && lamp.at.distanceTo(new Vector3(...lamp.home)) > 0.05) lamp.hop = { t: 0, length: 0.9, from: lamp.at.clone(), to: new Vector3(...lamp.home) };

        // it turns to the ball, sinks to look at what is near, stretches after what is far
        const turn = ((heading - lamp.yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
        lamp.yaw += turn * (1 - Math.exp(-3.5 * dt)) * k;
        lamp.dip = ease(lamp.dip, Math.max(-0.5, Math.min(0.55, 1.5 - far * 0.55)), 3);
        const drop = Math.atan2(lamp.scale * 0.9 - this.ball.position.y, Math.max(0.3, far * lamp.scale - 0.3)), aim = Math.PI / 2 + drop;    // from straight up
        lamp.look = ease(lamp.look, Game.A.head - aim, 6);
        Object.assign(lamp, { squash, turn, up });
        lamp.dance.value = ease(lamp.dance.value, Math.max(0.25, Math.min(1, 2.3 - far * 0.55)), 2);

        lamp.lit = this.bulbOut(lamp) ? 1 - this.bulbOut(lamp) : 1;
        lamp.pose.place([lamp.at.x, up, lamp.at.z], lamp.yaw, lamp.scale);
        lamp.anim.update(dt);
    }

    // how far its bulb is out, 0 .. 1
    bulbOut(lamp) {
        if (!this.on.shift) return 0;
        const u = ((this.time * 0.35 + lamp.seed * 0.13) % 1 + 1) % 1, out = u < 0.3 ? 0 : u < 0.5 ? (u - 0.3) / 0.2 : u < 0.72 ? 1 : u < 0.92 ? 1 - (u - 0.72) / 0.2 : 0;
        return out * out * (3 - 2 * out);
    }

    // what that looks like. This is a move like any other: a function that writes a pose
    alive(lamp, pose) {
        const { squash, turn, seed } = lamp, k = lamp.awake, t = this.time + seed, B = (n) => this.skeleton.boneIndex(n);
        const breath = Math.sin(t * 1.7) * 0.03 + Math.sin(t * 0.63) * 0.04, fold = (lamp.dip * 0.5 + squash * 0.55 + breath) * k;

        pose.rotate(B("base"), 0, 0, squash * 0.04 * Math.sin(seed * 9));
        pose.rotate(B("low"), fold * 1.0, 0, 0);                    // (+ pitch leans back)
        pose.rotate(B("high"), -fold * 1.7, 0, 0);
        pose.rotate(B("head"), (lamp.look + fold * 0.7) * k, 0, 0);
        pose.rotate(B("high"), 0, turn * 0.25 * k, 0);
        pose.rotate(B("head"), 0, 0, Math.sin(t * 0.9) * 0.16 * k);

        // the bulb, out and in again
        const s = this.bulbOut(lamp);
        if (s) {
            pose.shift(B("bulb"), 0, 0.30 * s, 0);
            pose.rotate(B("bulb"), 0, s * 14, 0);
            pose.size[B("bulb")] = 1 + 0.35 * s;
        }
    }

    // ---------------------------------------------------------------- moves written as key poses
    writeMoves() {
        const S = this.skeleton, still = {};
        // fold: how far it is folded up. The two arms close, the head stays level
        const F = (fold, yaw, tilt, y = 0) => ({ base: { turn: [0, yaw, 0], shift: [0, y, 0] }, low: [fold, 0, 0], high: [-1.7 * fold, yaw * 0.5, 0], head: [0.7 * fold, 0, tilt] });
        const beats = (names) => names.map((name, i) => [i * 0.5, "beat", name]);
        this.moves = {
            sway: new ActionClip(S, [
                [0, F(0.10, 0.10, 0)], [0.25, F(0.02, 0.2, 0.18)], [0.5, F(0.10, 0.26, 0.26)], [0.75, F(0.02, 0.1, 0.14)], [1, F(0.10, -0.10, 0)], [1.25, F(0.02, -0.2, -0.18)], [1.5, F(0.10, -0.26, -0.26)], [1.75, F(0.02, -0.1, -0.14)], [2, F(0.10, 0.10, 0)]
            ], { loop: true, events: beats([0.25, 0, 0.25, 0]) }),
            jump: new ActionClip(S, [
                [0, F(0.46, 0, 0), "in"], [0.10, F(0.10, 0.1, 0.1, 0.02), "linear"], [0.27, F(-0.26, 0.3, 0.38, 0.20), "out"], [0.44, F(0.05, 0.5, 0.2, 0.03), "in"], [0.5, F(0.46, 0.55, 0), "linear"],
                [0.62, F(0.2, 0.55, -0.3)], [0.74, F(0.42, 0.55, -0.45)], [0.87, F(0.1, 0.4, -0.2)], [1, F(0.46, 0, 0), "in"], [1.10, F(0.10, -0.1, -0.1, 0.02), "linear"], [1.27, F(-0.26, -0.3, -0.38, 0.20), "out"], [1.44, F(0.05, -0.5, -0.2, 0.03), "in"], [1.5, F(0.46, -0.55, 0), "linear"],
                [1.62, F(0.2, -0.55, 0.3)], [1.74, F(0.42, -0.55, 0.45)], [1.87, F(0.1, -0.4, 0.2)], [2, F(0.46, 0, 0), "in"]
            ], { loop: true, events: beats([0.35, 1, 0.35, 1]) }),
            sneeze: new ActionClip(S, [
                [0, still], [0.28, { low: [0.18, 0, 0], high: [0.1, 0, 0], head: [0.35, 0, 0.1] }], [0.42, { low: [0.12, 0, 0], high: [0.05, 0, 0], head: [0.22, 0, 0.1] }],
                [0.72, { low: [0.34, 0, 0], high: [0.22, 0, 0], head: [0.62, 0, 0.16], base: { shift: [0, 0, 0] } }], [0.84, { low: [0.36, 0, 0], high: [0.26, 0, 0], head: [0.60, 0, 0.08] }], [0.92, { low: [0.38, 0, 0], high: [0.28, 0, 0], head: [0.70, 0, 0.16], base: { shift: [0, 0, 0] } }],
                [1.06, { low: [-0.34, 0, 0], high: [-0.42, 0, 0], head: [0.42, 0, 0], base: { shift: [0, 0.035, -0.07] } }, "out"], [1.16, { base: { shift: [0, 0, -0.12] } }],
                [1.36, { low: [-0.12, 0, 0], high: [-0.2, 0, 0], head: [0.1, 0, 0] }], [1.5, { head: [0.05, 0, 0.22] }], [1.62, { head: [0.05, 0, -0.18] }], [1.74, { head: [0.02, 0, 0.1] }], [1.95, still]
            ], { events: [[0.15, "sniff"], [0.55, "sniff"], [0.97, "achoo"]] }),
            // three poses as unlike each other as can be: for snap or flow
            tall: new ActionClip(S, [[0, { low: [0.42, 0, 0], high: [-0.5, 0, 0], head: [0.85, 0, 0] }], [1.5, { low: [0.46, 0, 0], high: [-0.46, 0, 0], head: [0.95, 0, 0] }]]),
            small: new ActionClip(S, [[0, { base: [0, 0.9, 0], low: [0.62, 0, 0], high: [-1.05, 0, 0], head: [0.2, 0, 0.5] }], [1.5, { base: [0, 0.9, 0], low: [0.66, 0, 0], high: [-1.1, 0, 0], head: [0.2, 0, 0.6] }]]),
            far: new ActionClip(S, [[0, { base: [0, -0.9, 0], low: [-0.62, 0, 0], high: [-0.35, 0, 0], head: [0.7, 0, -0.3] }], [1.5, { base: [0, -0.95, 0], low: [-0.66, 0, 0], high: [-0.38, 0, 0], head: [0.75, 0, -0.3] }]]),
            nod: new ActionClip(S, [[0, still], [0.17, { head: [-0.34, 0, 0], high: [-0.05, 0, 0] }], [0.40, { head: [0.16, 0, 0], high: [0.02, 0, 0] }], [0.62, still]], { loop: true })
        };
    }

    listenTo(lamp) {
        const { anim, pose, scale } = lamp, fx = this.particles, play = (name, volume, rate) => { if (this.loud) this.audio.play(name, { position: pose.spot("base", [0, 0.1, 0]), range: 3, volume, rate }); };
        anim.on("beat", (hard) => {
            if (!hard) return;
            play("thump", 0.5 * hard, 1.5 - scale * 0.5);
            if (hard > 0.9) for (let i = 0; i < 10; i++) { const a = i / 10 * 6.28; fx.burst({ position: [lamp.at.x + Math.sin(a) * 0.26 * scale, 0.02, lamp.at.z + Math.cos(a) * 0.26 * scale], count: 1, direction: [Math.sin(a), 0.15, Math.cos(a)], spread: 0.1, speed: [0.3, 0.7], size: 0.05 * scale, grow: 2.2, life: [0.3, 0.6], color: [0.10, 0.07, 0.05], kind: "smoke", drag: 3, opacity: 0.3 }); }
        });
        anim.on("sniff", () => play("sniff", 0.5, 1.5 - scale * 0.4));
        anim.on("achoo", () => {
            play("achoo", 1, 1.55 - scale * 0.45);
            const out = pose.direction("head", [0, Math.cos(Game.A.head), Math.sin(Game.A.head)]), at = pose.position("head").add(out.mult(0.3 * scale));
            fx.burst({ position: at, count: 34, direction: out, spread: 0.35, speed: [1.5, 5], size: [0.006, 0.014], life: [0.3, 0.9], color: [6, 4, 1.6], colorEnd: [2, 0.5, 0.1], kind: "spark", gravity: 5, floor: 0.01 });
            fx.burst({ position: at, count: 8, direction: out, spread: 0.3, speed: [0.8, 2.4], size: 0.08 * scale, grow: 2.5, life: [0.4, 0.9], color: [0.3, 0.3, 0.32], kind: "smoke", drag: 3, opacity: 0.35 });
            if (scale > 1) this.camera.shake(0.12);
        });
    }

    // no files: worked out here (a browser makes no sound before the first key)
    startSound() {
        if (this.loud) return;
        const wave = (seconds, f) => { const d = new Float32Array(Math.round(seconds * 44100)); for (let i = 0; i < d.length; i++) d[i] = f(i / 44100) * Math.min(1, (seconds - i / 44100) * 40); return { samples: d }; }, noise = () => Math.random() * 2 - 1;
        this.audio.unlock();
        let low = 0, at = 0;
        this.audio.createSound("thump", wave(0.3, (t) => { at += (70 + 130 * Math.exp(-t * 40)) / 44100; return Math.sin(at * 6.2832) * Math.exp(-t * 16) * 0.9 + noise() * 0.12 * Math.exp(-t * 90) + Math.sin(t * 6.2832 * 610) * 0.05 * Math.exp(-t * 14); }), "buffer");
        this.audio.createSound("sniff", wave(0.24, (t) => { low += (noise() - low) * 0.55; return (noise() - low) * 0.22 * Math.sin(Math.min(1, t / 0.24) * Math.PI) ** 2; }), "buffer");
        this.audio.createSound("achoo", wave(0.5, (t) => { low += (noise() - low) * (0.15 + 0.6 * Math.exp(-t * 7)); at += (300 - 330 * Math.min(1, t * 2.4)) / 44100; return low * 1.3 * Math.exp(-t * 7) + 0.4 * Math.sin(at * 6.2832 + 1.5 * Math.sin(at * 12.566)) * Math.exp(-t * 9); }), "buffer");
        this.loud = true;
    }

    // ---------------------------------------------------------------- what hangs on them: each a small skeleton of its own
    static CORD = 4.4;
    static LINKS = 40;

    dress() {
        const cloth = (name) => new Material({ name, roughness: 0.75, metallic: 0, doubleSided: true });
        this.fabric = cloth("fabric");
        this.rubber = new Material({ name: "cord", roughness: 0.55, metallic: 0 });
        this.powerStrip();
        this.few.forEach((lamp, i) => {
            lamp.wear = [this.makeCord(lamp, i), this.makePull(lamp, i), this.makeCape(lamp, i)];
            [lamp.cord, lamp.pull, lamp.cape] = lamp.wear;
        });
        // (a few seconds of lying down before anybody looks)
        for (const lamp of this.few) { this.act(lamp, 1 / 60); for (let k = 0; k < 240; k++) this.swingOne(lamp, 1 / 60); }
    }

    // a body of its own: skeleton, pose, chains, mesh
    piece(name, defs, triangles) {
        const skeleton = new ActionSkeleton(defs), pose = skeleton.createPose(), object = new RenderableObject();
        object.isStatic = true;
        object._stableMeshId = name;
        object.getBoneMatrices = () => pose.matrices();
        object.triangles = triangles(skeleton);
        return { skeleton, pose, object, loose: new ActionChains(pose) };
    }

    // a triangle whose corners hang on several bones each: corner = { p, n, w: [[bone, weight], ...] }
    skinned(out, corners, color, material) {
        const t = new Triangle(...corners.map((c) => new Vector3(...c.p)), color), four = (c) => [...c.w, [0, 0], [0, 0], [0, 0], [0, 0]].slice(0, 4);
        t.vertexNormals = corners.map((c) => new Vector3(...c.n));
        t.jointData = corners.map((c) => four(c).map((w) => w[0]));
        t.weightData = corners.map((c) => four(c).map((w) => w[1]));
        t.material = material;
        out.push(t);
    }

    // between two joints of a chain: most of it follows its own bone, near a joint both do
    static share(u, last) {
        const i = Math.min(last, Math.floor(u)), f = u - i;
        if (f < 0.5) return i > 0 ? [[i - 1, 0.5 - f], [i, 0.5 + f]] : [[i, 1]];
        return i < last ? [[i, 1.5 - f], [i + 1, f - 0.5]] : [[i, 1]];
    }

    // three sockets in a bar at the back of the desk
    powerStrip() {
        const box = (x, y, z, w, h, d, color) => { const e = 0.012, p = (i) => new Vector3(x + (i & 1 ? w : -w) / 2 - (i & 2 ? (i & 1 ? e : -e) : 0), y + (i & 2 ? h : 0), z + (i & 4 ? d : -d) / 2 - (i & 2 ? (i & 4 ? e : -e) : 0)); return [[4, 5, 7, 6], [1, 0, 2, 3], [5, 1, 3, 7], [0, 4, 6, 2], [6, 7, 3, 2]].flatMap(([a, b, c, f]) => [new Triangle(p(a), p(b), p(c), color), new Triangle(p(a), p(c), p(f), color)]); };
        const strip = new RenderableObject(), plastic = new Material({ name: "plastic", roughness: 0.35, metallic: 0 });
        strip.isStatic = true;
        strip.triangles = [...box(0, 0, -2.05, 1.5, 0.09, 0.26, "#e9e4d8"), ...[-0.48, 0, 0.48].flatMap((x) => box(x, 0.012, -1.925, 0.17, 0.068, 0.03, "#cfc8b8")), ...box(0.69, 0.085, -2.05, 0.06, 0.02, 0.1, "#d8372a")];
        for (const t of strip.triangles) t.material = plastic;
        this.scene.push(strip);
    }

    // a braided cord, a plug at the end of it
    makeCord(lamp, i) {
        const n = Game.LINKS, l = Game.CORD / n, colors = [["#f1ead9", "#b8322a"], ["#f1ead9", "#256d79"], ["#f1ead9", "#b97f1c"]][i], socket = new Vector3([0, -0.48, 0.48][i], 0.05, -1.815);       // (where the cord goes into its plug)
        const defs = Array.from({ length: n }, (_, k) => ({ name: "c" + k, parent: k ? "c" + (k - 1) : null, x: 0, y: 0, z: -k * l }));
        defs.push({ name: "plug", parent: "c" + (n - 1), x: 0, y: 0, z: -n * l });
        const cord = this.piece("cord-" + i, defs, () => {
            const out = [], r = 0.0125, sides = 8, rings = n * 5, at = (k, j) => { const a = j / sides * Math.PI * 2, x = Math.cos(a), y = Math.sin(a); return { p: [x * r, y * r, -k / rings * n * l], n: [x, y, 0], w: Game.share(k / rings * n, n - 1) }; };
            for (let k = 0; k < rings; k++) for (let j = 0; j < sides; j++) {
                const v = [at(k, j), at(k + 1, j), at(k + 1, j + 1), at(k, j + 1)], color = colors[(k + j) % 4 < 2 ? 0 : 1];
                this.skinned(out, [v[0], v[2], v[1]], color, this.rubber);
                this.skinned(out, [v[0], v[3], v[2]], color, this.rubber);
            }
            return out;
        });
        // (the plug stands in its socket whatever the cord does, so it is a thing by itself)
        const plug = new RenderableObject(), T = [];
        plug.isStatic = true;
        this.lathe(T, [[0.034, -0.10], [0.034, -0.055], [0.030, -0.046], [0.021, -0.036], [0.018, -0.02], [0.0165, 0.0], [0.014, 0.006], [0, 0.006]], socket, Math.PI / 2, "base", "#26282d", { sides: 28, material: this.rubber });
        for (const t of T) t.jointData = t.weightData = null;
        plug.triangles = T;
        this.scene.push(plug);
        cord.socket = socket;
        cord.loose.floor = 0.0125;
        cord.chain = cord.loose.add(defs.slice(0, n).map((d) => d.name), { stiffness: 0.004, drag: 0.22, gravity: 9.8, wind: 0.02, grip: 0.8, end: { position: socket }, tip: [0, 0, -l],
            hits: [{ from: this.ball, radius: 0.172 }, ...this.few.map((o) => ({ from: o.pose.spot("base", [0, 0.02, 0]), radius: 0.27 * o.scale })).filter((_, k) => k !== i)] });
        // it starts laid out in bends, not in a heap
        cord.chain.points = null;
        cord.lay = () => { const a = new Vector3(lamp.at.x, 0.02, lamp.at.z), pts = []; for (let k = 0; k <= n; k++) { const u = k / n, p = a.lerp(socket, u); pts.push([p.x + Math.sin(u * 19 + i) * 0.5 * Math.sin(u * Math.PI), 0.0125, p.z + Math.cos(u * 19 + i) * 0.35 * Math.sin(u * Math.PI)]); } return pts; };
        cord.follow = () => { const back = lamp.pose.point("base", [0, 0.024, -0.275]); cord.pose.place(back, lamp.yaw); };
        cord.fresh = true;
        return cord;
    }

    // beads and a little brass bell, from the neck
    makePull(lamp, i) {
        const n = 6, l = 0.042, defs = Array.from({ length: n }, (_, k) => ({ name: "p" + k, parent: k ? "p" + (k - 1) : null, x: 0, y: -k * l, z: 0 })), brass = new Material({ name: "brass", roughness: 0.22, metallic: 1 });
        const pull = this.piece("pull-" + i, defs, (skeleton) => {
            const out = [], keep = this.skeleton;
            this.skeleton = skeleton;           // (the lathe asks it for the bone)
            const ball = Array.from({ length: 7 }, (_, k) => { const a = k / 6 * Math.PI; return [k % 6 ? Math.sin(a) * 0.0085 : 0, -Math.cos(a) * 0.0085]; });
            for (let k = 0; k < n - 1; k++) for (const u of [0.25, 0.75]) this.lathe(out, ball, { x: 0, y: -(k + u) * l, z: 0 }, 0, "p" + k, "#e0b04a", { sides: 10, material: brass });
            this.lathe(out, [[0.030, -0.052], [0.033, -0.050], [0.026, -0.036], [0.021, -0.018], [0.015, -0.006], [0.006, 0], [0, 0.001]], { x: 0, y: -(n - 1) * l, z: 0 }, 0, "p" + (n - 1), "#e0b04a", { sides: 22, material: brass });
            this.lathe(out, [[0, -0.050], [0.029, -0.050], [0.030, -0.052]].reverse(), { x: 0, y: -(n - 1) * l, z: 0 }, 0, "p" + (n - 1), "#6a4c14", { sides: 22, material: brass });
            this.skeleton = keep;
            return out;
        });
        pull.loose.add(defs.map((d) => d.name), { stiffness: 0, drag: 0.1, settle: 2.5, gravity: 9.8, wind: 0.35, tip: [0, -0.05, 0] });
        const h = Game.defs()[3];       // from the end of the bolt through the neck
        pull.follow = () => pull.pose.place(lamp.pose.point("head", [0.066, h.y - 0.008, h.z]), 0, lamp.scale * 1.15);
        return pull;
    }

    // a cape from a ring round the neck
    makeCape(lamp, i) {
        const cols = 7, rows = 7, long = 0.105, colors = [["#1f3f8f", "#e8c25a"], ["#c2541f", "#f3e6c8"], ["#a01c30", "#f0c64a"]][i], defs = [{ name: "neck", parent: null, x: 0, y: 0, z: 0 }], columns = [];
        // round the back, wider and further out the lower
        const node = (c, r) => { const a = (c / (cols - 1) - 0.5) * 2.9, d = 0.062 + r * 0.024; return [Math.sin(a) * d * (1 + r * 0.12), -0.012 - r * long, -Math.cos(a) * d - r * 0.012]; };
        for (let c = 0; c < cols; c++) { columns.push([]); for (let r = 0; r < rows; r++) { const [x, y, z] = node(c, r), name = "k" + c + "_" + r; defs.push({ name, parent: r ? "k" + c + "_" + (r - 1) : "neck", x, y, z }); columns[c].push(name); } }
        const cape = this.piece("cape-" + i, defs, (skeleton) => {
            const out = [], fine = 4, W = (cols - 1) * fine, H = rows * fine, at = (x, y) => { const c = Math.min(cols - 2, Math.floor(x / fine)), f = x / fine - c, r = Math.min(rows - 1, Math.floor(y / fine)), g = y / fine - r, m = (a, b, t) => a.map((v, k) => v + (b[k] - v) * t); return m(m(node(c, r), node(c + 1, r), f), m(node(c, r + 1), node(c + 1, r + 1), f), g); };
            const vertex = (x, y) => {
                const c = Math.min(cols - 2, Math.floor(x / fine)), f = x / fine - c, w = [];
                for (const [col, k] of [[c, 1 - f], [c + 1, f]]) if (k > 0) for (const [r, q] of Game.share(y / fine, rows - 1)) w.push([skeleton.boneIndex("k" + col + "_" + r), k * q]);
                const a = at(Math.max(0, x - 1), y), b = at(Math.min(W, x + 1), y), d = at(x, Math.max(0, y - 1)), e = at(x, Math.min(H, y + 1)), u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [e[0] - d[0], e[1] - d[1], e[2] - d[2]], n = [v[1] * u[2] - v[2] * u[1], v[2] * u[0] - v[0] * u[2], v[0] * u[1] - v[1] * u[0]], l = Math.hypot(...n);
                return { p: at(x, y), n: n.map((k) => k / l), w };
            };
            const grid = Array.from({ length: W + 1 }, (_, x) => Array.from({ length: H + 1 }, (_, y) => vertex(x, y)));
            for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) {
                const v = [grid[x][y], grid[x + 1][y], grid[x + 1][y + 1], grid[x][y + 1]], color = y > H - 3 && y < H - 0 || x < 1 || x > W - 2 ? colors[1] : colors[0];
                this.skinned(out, [v[0], v[2], v[1]], color, this.fabric);
                this.skinned(out, [v[0], v[3], v[2]], color, this.fabric);
            }
            // the ring it is sewn to
            for (let a = 0; a < 40; a++) for (let b = 0; b < 8; b++) {
                const p = (j, k) => { const u = j / 40 * 6.2832, w = k / 8 * 6.2832, d = 0.06 + Math.cos(w) * 0.011, n = [Math.sin(u) * Math.cos(w), Math.sin(w), Math.cos(u) * Math.cos(w)]; return { p: [Math.sin(u) * d, Math.sin(w) * 0.011 - 0.008, Math.cos(u) * d], n, w: [[0, 1]] }; }, v = [p(a, b), p(a + 1, b), p(a + 1, b + 1), p(a, b + 1)];
                this.skinned(out, [v[0], v[1], v[2]], colors[1], this.fabric);
                this.skinned(out, [v[0], v[2], v[3]], colors[1], this.fabric);
            }
            return out;
        });
        const D = Game.defs(), spot = (bone, d) => lamp.pose.spot(bone, [0, d.y, d.z]), k = lamp.scale;
        cape.sheet = cape.loose.sheet(columns, { stiffness: 0.012, taper: 0.5, drag: 0.13, settle: 4, gravity: 11, wind: 1.3, tip: [0, -long, -0.012], stretch: 1.08, squeeze: 0.82,
            hits: [{ from: spot("head", D[3]), to: spot("high", D[2]), radius: 0.062 * k }, { from: spot("high", D[2]), to: spot("low", D[1]), radius: 0.066 * k }, { from: spot("high", D[2]), radius: 0.09 * k }, { from: lamp.pose.spot("base", [0, -0.12, 0]), radius: 0.30 * k }] });
        cape.loose.floor = 0.008;
        // the ring sits on the upper arm just under the neck, and turns with the lamp, not with every nod
        cape.follow = () => { const p = lamp.pose, up = p.position("head").sub(p.position("high")).normalize(), tilt = ActionPose._arc({ x: 0, y: 1, z: 0 }, new Vector3(up.x * 0.8, Math.max(0.3, up.y), up.z * 0.8)), h = lamp.yaw / 2, q = ActionPose._qmul(tilt.x, tilt.y, tilt.z, tilt.w, 0, Math.sin(h), 0, Math.cos(h), {}); cape.pose.place(p.position("head").sub(up.mult(0.075 * k)), q, k); };
        return cape;
    }

    swingOne(lamp, dt) {
        for (const w of lamp.wear) {
            w.pose.reset();
            w.follow();
            w.pose.update();
            if (w.fresh) { w.loose.update(0); w.chain.points = w.lay(); w.fresh = false; }
            w.loose.update(dt);
        }
    }

    swing(dt) {
        const t = this.time, blow = this.on.wind ? 1 : 0;
        this.blow = (this.blow || 0) + (blow - (this.blow || 0)) * (1 - Math.exp(-3 * dt));
        const wind = [this.blow * (13 + 5 * Math.sin(t * 0.9)), this.blow * 1.5, this.blow * (4 + 5 * Math.sin(t * 0.53))];
        for (const lamp of this.few) {
            for (const w of lamp.wear) w.loose.wind = wind;
            this.swingOne(lamp, dt);
        }
        // dust in the wind, so that you can see it
        if (this.blow > 0.1 && Math.random() < 0.5 * this.blow) this.particles.burst({ position: [-5, 0.1 + Math.random() * 1.8, (Math.random() - 0.6) * 5], count: 1, direction: [1, 0.02, 0.2], spread: 0.05, speed: [4, 6.5], size: [0.006, 0.012], life: [1.4, 2.4], color: [0.9, 0.75, 0.5], kind: "ember", turbulence: 0.5 });
    }

    // ---------------------------------------------------------------- passing the ball
    static R = 0.16;                    // the ball

    // the spot in the shade where the ball sits: small lamps can't take it in as far
    mouthOf(lamp) {
        if (!lamp.mouth) {
            const rim = 0.2, r = Game.R / lamp.scale, along = Math.max(0.27, 0.312 + Math.sqrt(Math.max(0, r * r - rim * rim)) - (r > rim ? 0 : 0.03)), head = Game.defs()[3];
            lamp.reachOut = along * lamp.scale;
            lamp.mouth = lamp.pose.spot("head", [0, head.y + Math.cos(Game.A.head) * along, head.z + Math.sin(Game.A.head) * along]);
        }
        return lamp.mouth;
    }

    // reach so that the mouth is at the target: the head stays behind it, on the lamp's own side and a little above
    grab(lamp, dt) {
        this.mouthOf(lamp);
        lamp.hold = Math.max(0, Math.min(1, (lamp.hold || 0) + (lamp.want ? dt / 0.5 : -dt / 0.7)));
        if (!lamp.hold || !lamp.hand) return;
        lamp.hand.update(dt);
        const w = ActionCamera.EASE.inOut(lamp.hold), t = lamp.hand.position, back = new Vector3(lamp.at.x - t.x, lamp.scale * 0.95 + 0.25 - t.y, lamp.at.z - t.z).normalize(), k = lamp.scale;
        const behind = [-Math.sin(lamp.yaw), 0.35, -Math.cos(lamp.yaw)];
        lamp.pose.reach("low", "high", "head", t.add(back.mult(lamp.reachOut)), { weight: w, pole: behind });
        lamp.pose.aim("head", [0, Math.cos(Game.A.head), Math.sin(Game.A.head)], t, { weight: w });
    }

    // where two of them can both get to
    meeting(a, b) {
        const arm = (l) => (Game.LOW + Game.HIGH) * l.scale * 0.8 + l.reachOut * 0.7, u = arm(a) / (arm(a) + arm(b)), p = a.at.lerp(b.at, u);
        return { position: new Vector3(p.x, 0.62, p.z + 0.12) };
    }

    // who does what when: [seconds after the one before, what]
    startPassing() {
        const [red, blue, gold] = this.few, B = this.ball;
        [red, blue, gold].forEach((l) => { this.mouthOf(l); l.want = false; });
        const here = { position: B.position.clone(), rotation: B.rotation }, front = { position: new Vector3(0.15, Game.R, 1.12) };
        B.grip = new ActionGrip(here);
        const reachFor = (l, spot, s, o) => { l.want = true; if (!l.hand || l.hold < 0.05) l.hand = new ActionGrip({ position: l.mouth.position }); l.hand.to(spot, s, o); };
        const take = (l) => { l.mouth.turned = null; l.mouth.keep(B.grip.rotation); B.grip.to(l.mouth, 0.2); this.holder = l; this.clink(B.grip.position); };
        const letGo = (l) => { l.want = false; };
        const lift = (l, s = 0.95) => reachFor(l, { position: new Vector3(l.at.x + Math.sin(l.yaw) * 0.72 * l.scale, l.scale * 0.74, l.at.z + Math.cos(l.yaw) * 0.72 * l.scale) }, s);
        const desk = (p) => ({ position: p, rotation: new Quaternion(0, 0, 0, 1) });
        const hand = (a, b) => { let m; return [
            [0.8, () => { m = this.meeting(a, b); a.face = b; b.face = B; reachFor(a, m, 1.25, { arc: [0, 0.1, 0.1] }); }],
            [0.5, () => reachFor(b, B, 0.85)],
            [1.05, () => take(b)],
            [0.3, () => { letGo(a); lift(b); }],
            [0.45, () => { a.face = null; }] ]; };
        // it rolls to where the big one can reach it
        const roll = (to, s) => { const p = B.position.clone(); this.rolling = { from: p, to, t: 0, s }; B.grip = new ActionGrip(B); this.holder = null; };
        this.script = { at: 0, i: 0, steps: [
            [0, () => { roll(front.position, 1.3); [red, blue, gold].forEach((l) => { l.face = null; }); }],
            [0.7, () => reachFor(red, B, 0.85)],
            [0.95, () => { this.rolling = null; take(red); }],
            [0.3, () => lift(red)],
            ...hand(red, blue),
            [0.5, () => { blue.nod = 1; }],                     // blue shows it off
            ...hand(blue, red),
            ...hand(red, gold),
            [0.3, () => { gold.face = null; reachFor(gold, desk(new Vector3(1.62, Game.R, 1.08)), 0.9, { arc: [0, 0.1, 0] }); }],
            [1.0, () => { B.grip.to({ position: new Vector3(1.62, Game.R, 1.08), rotation: B.rotation }, 0.1); this.holder = null; letGo(gold); }],
            [0.8, () => {}]
        ] };
    }

    clink(p) {
        this.particles.burst({ position: p, count: 9, speed: [0.5, 1.6], size: [0.004, 0.009], life: [0.15, 0.4], color: [6, 4.5, 2], kind: "spark", gravity: 5, floor: 0.01 });
    }

    direct(dt) {
        const s = this.script;
        s.at += dt;
        while (s.at >= s.steps[s.i][0]) {
            s.at -= s.steps[s.i][0];
            s.steps[s.i][1]();
            s.i = (s.i + 1) % s.steps.length;
        }
        const r = this.rolling;
        if (r) { r.t = Math.min(1, r.t + dt / r.s); this.rollTo(r.from.lerp(r.to, ActionCamera.EASE.inOut(r.t))); }
    }

    carry(dt) {
        const B = this.ball;
        B.grip.update(dt);
        B.position = B.grip.position;
        B.rotation = this.ballTurn = B.grip.rotation;
    }

    // move it over the desk, turning as far as it goes
    rollTo(now) {
        const step = now.sub(this.ball.position), d = Math.hypot(step.x, step.z);
        this.ball.position = now;
        if (d < 1e-5) return;
        const h = d / Game.R / 2, ax = step.z / d, az = -step.x / d, q = this.ballTurn, r = ActionPose._qmul(ax * Math.sin(h), 0, az * Math.sin(h), Math.cos(h), q.x, q.y, q.z, q.w, {});
        this.ball.rotation = this.ballTurn = new Quaternion(r.x, r.y, r.z, r.w);
    }

    press(id) {
        this.panel.show(id);
        if (id !== "sneeze") this.on[id] = !this.on[id];
        this.startSound();
        for (const l of this.lamps) {
            const usual = () => (this.on.dance ? l.dance : l.alive);
            if (id === "fade" && !this.on.fade) l.anim.play(usual());
            if (id === "dance") l.anim.play(usual(), { from: this.on.dance ? (this.lamps.indexOf(l) % 2) * l.dance.duration / 4 : 0 });
            if (id === "sneeze") l.anim.play(this.moves.sneeze, { speed: 0.9 + 0.25 * (1.4 - l.scale), onEnd: () => l.anim.play(usual()) });
            if (id === "nod") l.anim.layer("nod", this.on.nod ? this.moves.nod : null, { add: true, speed: 0.85 + 0.3 * (1.4 - l.scale) });
        }
        // (nobody can hop about while they are passing something)
        if (id === "pass" || id === "place" && this.on.place) {
            this.on.place = id === "place" && this.on.place;
            if (id === "place") this.on.pass = false;
            for (const l of this.few) { l.want = false; l.face = null; }
            this.script = this.rolling = this.holder = null;
        }
        if (id === "crowd") this.lamps = !this.on.crowd ? this.few : this.few.concat(Array.from({ length: 14 }, (_, i) => { const a = i * 0.45 + 0.25, r = 2.7 + (i % 3) * 0.75; const l = this.lamp(i % 3, [Math.cos(a) * r, 0, -Math.abs(Math.sin(a)) * r * 0.8 - 0.4], 0.5 + (i * 7 % 5) * 0.12); if (this.on.dance) l.anim.play(l.dance, { fade: 0, from: (i % 2) * 0.5 }); if (this.on.nod) l.anim.layer("nod", this.moves.nod, { add: true, fade: 0 }); return l; }));
    }

    action_update(dt) {
        dt = Math.min(dt, 0.05);
        this.time += dt;
        for (const id in this.keys) if (this.input.isKeyJustPressed("Demo_" + id)) this.press(id);
        this.panel.update();

        // the ball rolls a wandering round, unless they have it
        const t = this.time * 0.42, path = new Vector3(Math.sin(t) * 2.5, 0.16, 1.75 + Math.sin(t * 2) * 0.55);
        if (this.on.pass) {
            if (!this.script && this.few.every((l) => !l.hop && l.at.distanceTo(new Vector3(...l.home)) < 0.06)) this.startPassing();
            if (this.script) this.direct(dt);
        } else {
            // (caught up with, not jumped to)
            const gap = path.sub(this.ball.position), far = gap.length(), most = 3 * dt;
            this.rollTo(far > most ? this.ball.position.add(gap.mult(most / far)) : path);
        }

        // snap or flow: the same moves at the same moments, one without fading
        if (this.on.fade && (this.next = (this.next || 0) - dt) <= 0) {
            const M = this.moves, list = [M.tall, M.small, M.far];
            this.turnNo = ((this.turnNo || 0) + 1) % 3;
            this.next = 1.0;
            this.few[1].anim.play(list[this.turnNo], { fade: 0 });
            this.few[2].anim.play(list[this.turnNo], { fade: 0.35 });
        }

        // whoever holds the ball moves first, then the ball, then whoever is reaching for it
        for (const lamp of [...this.lamps].sort((a, b) => (b === this.holder) - (a === this.holder))) {
            this.act(lamp, dt);
            this.grab(lamp, dt);
            if (lamp === this.holder) this.carry(dt);
        }
        if (this.script && !this.holder && !this.rolling) this.carry(dt);

        const fx = this.particles, bulb = this.bulbAt || (this.bulbAt = Game.defs().find((b) => b.name === "bulb"));
        for (const lamp of this.lamps) {
            // its light sits on the bulb, wherever that has got to
            const p = lamp.pose.point("bulb", bulb), out = lamp.pose.direction("bulb", [0, Math.cos(Game.A.head), Math.sin(Game.A.head)]), k = lamp.lit * lamp.scale;
            fx.light({ position: p.add(out.mult(0.16 * lamp.scale)), radius: 3.4 * lamp.scale, color: [2.6 * k, 1.7 * k, 0.85 * k], life: 0 });
            fx.glow(p, 0.34 * lamp.scale, [0.9 * k, 0.55 * k, 0.24 * k]);
            if (this.on.shift && lamp.lit < 0.9 && Math.random() < 0.2) fx.burst({ position: p.sub(out.mult(0.1 * lamp.scale)), count: 2, speed: [0.3, 1.4], size: [0.004, 0.01], life: [0.15, 0.5], color: [4, 6, 12], kind: "spark", gravity: 5, floor: 0.01 });
        }
        this.swing(dt);
        fx.update(dt);
        const a = Math.sin(this.time * 0.16) * 0.3, r = this.on.crowd ? 7.6 : 6;
        this.camera.glideTo({ position: [Math.sin(a) * r, this.on.crowd ? 2.9 : 2.1, Math.cos(a) * r], target: [-0.35, this.on.crowd ? 0.5 : 0.75, 0] }, dt, 2.5);
        this.camera.update(dt);
        if (this.loud) this.audio.listen(this.camera);
    }

    action_draw() {
        this.renderer.render({ camera: this.camera, renderableObjects: [...this.scene, this.ball, ...this.lamps.map((l) => l.object), ...this.few.flatMap((l) => l.wear.filter((w) => w !== l.cape || this.on.cape).map((w) => w.object))], particles: this.particles });
        const g = this.gui;
        g.clearRect(0, 0, Game.WIDTH, Game.HEIGHT);
        if (this.on.bones) this.drawBones(g);
        if (this.on.fade) for (const [l, text, color] of [[this.few[1], "SNAPS", "#ff7a6a"], [this.few[2], "FLOWS", "#7dff9a"]]) {
            const [x, y] = this.onScreen(new Vector3(l.at.x, 1.35 * l.scale + 0.35, l.at.z));
            g.font = "800 26px Segoe UI, sans-serif"; g.textAlign = "center";
            g.fillStyle = "rgba(0,0,0,0.6)"; g.fillRect(x - 62, y - 27, 124, 38); g.fillStyle = color; g.fillText(text, x, y);
        }
        g.font = "600 20px Segoe UI, sans-serif";
        g.textAlign = "left";
        g.fillStyle = "#fff";
        g.fillText("Animation: one skeleton under everything, on ActionEngine alone", 30, 40);
        this.panel.draw();
        const K = this.keys, on = this.on;
        this.panel.buttons([[K.crowd, "Crowd", on.crowd], [K.bones, "Bones", on.bones], [K.rest, "Rest pose", on.rest], [K.place, "Hop about", on.place], [K.shift, "Bulbs out", on.shift], [K.pass, "Pass the ball", on.pass], [K.dance, "Dance", on.dance], [K.sneeze, "Sneeze"], [K.nod, "Nod", on.nod], [K.fade, "Snap or flow", on.fade], [K.cape, "Capes", on.cape], [K.wind, "Wind", on.wind]]);
    }

    onScreen(p) {
        const seen = this.camera.seen(), m = ActionParticles.viewOf({ position: seen.position, target: seen.target, up: seen.up, fov: seen.fov }, Game.WIDTH / Game.HEIGHT).viewProjection, w = m[3] * p.x + m[7] * p.y + m[11] * p.z + m[15];
        return [(m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12]) / w * 800 + 800, 450 - (m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13]) / w * 450];
    }

    drawBones(g) {
        const seen = this.camera.seen(), m = ActionParticles.viewOf({ position: seen.position, target: seen.target, up: seen.up, fov: seen.fov }, Game.WIDTH / Game.HEIGHT).viewProjection;
        const at = (p) => { const w = m[3] * p.x + m[7] * p.y + m[11] * p.z + m[15]; return [(m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12]) / w * 800 + 800, 450 - (m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13]) / w * 450]; };
        const line = (a, b, color, width) => { g.strokeStyle = color; g.lineWidth = width; g.beginPath(); g.moveTo(...at(a)); g.lineTo(...at(b)); g.stroke(); };
        for (const { pose, scale } of this.lamps) this.skeleton.bones.forEach((bone, i) => {
            const p = pose.position(i);
            if (bone.parent >= 0) line(pose.position(bone.parent), p, "#ffffff", 3);
            // its own axes: what the rest pose turns, turned on by the pose
            const q = [pose.worldQX[i], pose.worldQY[i], pose.worldQZ[i], pose.worldQW[i]];
            [["#ff5a4a", [1, 0, 0]], ["#6aff6a", [0, 1, 0]], ["#5aa0ff", [0, 0, 1]]].forEach(([color, v]) => line(p, p.add(ActionPose._qrot(...q, ...v, new Vector3()).mult(0.15 * scale)), color, 2.5));
            g.fillStyle = "#ffd24a"; g.beginPath(); g.arc(...at(p), 4.5, 0, 7); g.fill();
        });
        // what hangs on them: each joint of it
        for (const l of this.few) for (const w of l.wear) if (w !== l.cape || this.on.cape) for (const c of w.loose.chains) { g.strokeStyle = "#6affc8"; g.lineWidth = 1.5; g.beginPath(); c.points.forEach((q, i) => { const [x, y] = at({ x: q[0], y: q[1], z: q[2] }); if (i) g.lineTo(x, y); else g.moveTo(x, y); g.rect(x - 1.5, y - 1.5, 3, 3); g.moveTo(x, y); }); g.stroke(); }
        // what each is reaching for
        for (const l of this.few) if (l.hold > 0 && l.hand) { const [x, y] = at(l.hand.position); g.strokeStyle = "#ff5ad0"; g.lineWidth = 3; g.beginPath(); g.arc(x, y, 11, 0, 7); g.moveTo(x - 17, y); g.lineTo(x + 17, y); g.moveTo(x, y - 17); g.lineTo(x, y + 17); g.stroke(); }
    }
}
