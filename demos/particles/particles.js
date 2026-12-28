// demos/particles/particles.js - ActionParticles on ActionEngine alone.
class Game {
    static WIDTH = 1600;
    static HEIGHT = 900;

    static NOTES = {
        start: { title: "Particles", code: `
fx = new ActionParticles();

// every frame
fx.update(dt);
renderer.render({ camera, renderableObjects, particles: fx });`, text: ["One draw call for all of it, no textures. Then call burst, disc, trail, bolt, beam, glow, light when something happens. Points are Vector3 or [x, y, z]; a pair [a, b] means somewhere between.", "Colours are light and may go far over 1: 1 is lit, 5 glows, 20 blinds. Press a key: this panel shows how it is done. Everything there is: top of actionengine/rendering/particles/actionparticles.js."] },
        1: { title: "Explosion: a few bursts at once", code: `
fx.burst({ position: p, count: 1, kind: "flare", size: 3.2,
           life: 0.16, color: [9, 6, 3] });
fx.burst({ position: p, count: 90, kind: "spark",
           direction: [0, 1, 0], speed: [4, 14], gravity: 11,
           size: [0.02, 0.05], floor: 0.02, color: [9, 4, 1] });
fx.burst({ position: p, count: 24, kind: "smoke",
           size: [0.5, 0.9], grow: 2.6, drag: 1.8 });
fx.light({ position: p, radius: 11, color: [9, 4, 1.4],
           life: 0.9 });`, text: ["An effect is layers: a flash, fire, sparks, smoke, a ring, each with its own life. fx.light lights the scene and shows nothing itself.", "Built-in kinds: spark, ember, glow, flare, shard, smoke. colorEnd is the colour they die in."] },
        2: { title: "Fire: something that burns on", code: `
// every frame, while it burns
fx.burst({ position: p, count: 2, kind: "glow",
           direction: [0, 1, 0], speed: [0.8, 2.2], grow: 0.2,
           color: [6, 2, 0.35], colorEnd: [2, 0.2, 0.02],
           turbulence: 0.3 });
fx.light({ position: p, radius: 8, color: flicker, life: 0 });`, text: ["A few new ones each frame. The light is one call with life: 0, every frame, not a light in every burst.", "renderer.particleLights is how many of them light the scene at once: the strongest 8. They cast no shadows."] },
        3: { title: "Lightning", code: `
fx.bolt([0, 9, -1], [0, 0, 0.5], {
    color: [3, 5, 12], width: 0.05, life: 0.18,
    forks: 4, detail: 6, light: { radius: 12 } });`, text: ["From a to b, with forks. Four quick ones look better than one. light: true, or { radius, strength, color, life }, on burst, disc, bolt, beam and glow: one light for the whole effect, gone when it is."] },
        4: { title: "Beam", code: `
// every frame, while it is on
fx.beam(from, to, { color: [0.9, 2.4, 6], width: 0.28,
                    light: { radius: 6, strength: 2 } });
fx.glow(to, 0.6, [1.6, 4, 8]);`, text: ["beam and glow last one frame: call them for as long as it is on, and it follows whatever moves."] },
        5: { title: "Sword trail", code: `
// every frame of the swing: the two ends of the edge
fx.trail("sword", hilt, tip, { color: [1.4, 3, 7], life: 0.24 });
// and when it is over
fx.endTrail("sword");`, text: ["The name tells one trail from another, so two swords can swing at once."] },
        6: { title: "Shockwave", code: `
fx.disc({ position: p, kind: "ring", radius: [0.3, 5],
          life: 0.7, color: [1.6, 3.4, 7],
          light: { radius: 7 } });`, text: ["A flat picture in the world that grows from one radius to the other. facing: true turns it to the camera. Kinds: ring, glow, flare, or your own."] },
        7: { title: "Smoke", code: `
fx.burst({ position: p, count: 1, kind: "smoke", grow: 3,
           size: [0.3, 0.5], life: [2, 3.4], opacity: 0.7,
           color: [0.35, 0.36, 0.4], turbulence: 0.12 });
fx.ambient = [0.25, 0.27, 0.32];    // the light it is seen by`, text: ["Smoke hides what is behind it, and is sorted for that. It isn't lit by the scene: tell it with ambient how light it is there. Try N: this demo changes it with day and night.", "With renderer.finish on it fades softly where it goes into walls and floor."] },
        8: { title: "Magnet: particles that arrive", code: `
fx.burst({ position: p, count: 160, kind: "ember", radius: 1.4,
           attractor: () => hero.position,
           turbulence: 0.4 });`, text: ["They steer harder and harder and are there when their life ends. A point, or a function for something that moves. For coins, souls, a spell charging up."] },
        9: { title: "Rain", code: `
fx.rain = 0.7;                 // 0 .. 1
fx.rainColor = [1.6, 2, 3];`, text: ["Falls round the camera wherever it goes."] },
        0: { title: "Portal: a look of your own", code: `
ActionParticles.defineKind("vortex", { glsl: \`
    ... light = ...; cover = ...;\` });

fx.glow([-1, 1.7, -2.4], 1.5, [1.4, 0.5, 3], "vortex");`, text: ["A look is a few lines of GLSL painting on a square: uv is -1..1 across it, tint is its colour. You set light (what it adds) and cover (what it hides). VORTEX, CRACKS and HEART in this demo's file are three to copy.", "softness, streak and sorted are options of a kind. A kind with a built-in's name replaces the built-in."] },
        C: { title: "Hearts: a movement of your own", code: `
fx.burst({ position: p, count: 26, kind: "heart",
    move: (p, dt) => {
        p.position[1] += (0.7 + p.seed * 0.8) * dt;
        p.position[0] += Math.cos(p.age * 3) * 0.6 * dt;
        p.rotation = Math.sin(p.age * 3) * 0.35;
    } });`, text: ["Called for each particle every frame, after gravity and drag. Change position, velocity, size, color, rotation. seed is its own number, 0..1; keep things of your own on it if you like."] },
        X: { title: "Shatter: splinters that spin", code: `
fx.burst({ position: p, count: 70, kind: "shard",
           speed: [2, 8], size: [0.05, 0.16], life: [0.8, 1.6],
           rotation: [0, 6.3], spin: [-9, 9],
           gravity: 9, floor: 0.03, color: [1.2, 2.6, 4] });`, text: ["rotation is how they start, spin how fast they turn (any kind takes both; splinters tumble by themselves if you say neither), floor the height they bounce at."] },
        Z: { title: "A line of light along points of your own", code: `
fx.boltAlong(points, { color: [9, 5, 1.2], width: 0.05,
                       life: 0.5 });`, text: ["For a tracer, a wire, a path on the ground. bolt() makes its own jagged line, this one goes just where you say."] },
        finish: { title: "The camera and the film", code: `
renderer.finish = {
    bloom: 0.5,                                // B
    reflections: { ripple: 0.25 },             // M
    depthOfField: { focus: 11, strength: 2 },  // F
    vignette: 0.45, grain: 0.05, fringe: 1,    // G
    saturation: 0.8, contrast: 1.15,
    tint: [1.08, 1, 0.88]
};
renderer.finish = null;                        // all off`, text: ["Take only what you want; what you leave out is off. All of it may change from frame to frame. Only what is really bright glows, so walls and sprites don't.", "Zoom blur, flash, exposure, lift, tone curve and reflections of your own: demos/rendering."] },
        own: { title: "An effect of your own on the whole picture", code: `
const water = { uniforms: { size: 0.004 }, glsl: \`
    vec3 effect(vec2 uv) {
        vec2 q = uv + vec2(sin(uv.y * 26.0 + time * 2.6),
                           0.0) * size;
        return picture(q) * vec3(0.7, 1.0, 1.1);
    }\` };
renderer.finish = { bloom: 0.5, passes: [water] };`, text: ["You say what each point of the picture becomes. picture(uv) is the picture so far, viewDepth(uv) how far away it is there, worldAt(uv, depth) where in the world, time in seconds.", "stage: \"light\" (the default) works on real light, before bloom. stage: \"screen\" on the finished colours: the big pixels do that."] }
    };

    // ---- things this demo adds to the engine: a look for a particle, and effects for the whole picture ----
    static HEART = { sorted: true, glsl: `
        vec2 p = uv * vec2(1.15, 1.25) + vec2(0.0, 0.1);
        p.y -= sqrt(abs(p.x)) * 0.62;
        float inside = smoothstep(0.86, 0.80, length(p));
        cover = inside * tint.a;
        light = tint.rgb * inside * (0.55 + 0.45 * smoothstep(0.8, 0.0, length(p - vec2(-0.25, 0.2))));` };
    static VORTEX = { glsl: `
        float an = atan(uv.y, uv.x), s = fbm(vec3(cos(an + r * 5.0 - time * 2.4) * 2.0, sin(an + r * 5.0 - time * 2.4) * 2.0, r * 3.0 + time * 0.7));
        float m = smoothstep(1.0, 0.55, r + (s - 0.5) * 0.3);
        cover = m * 0.96 * tint.a;
        light = (light * (pow(s, 2.6) * 2.4 * smoothstep(0.0, 0.5, r) + smoothstep(0.2, 0.0, abs(r - 0.82 + (s - 0.5) * 0.25)) * 1.7)) * m;` };          // a dark hole that turns
    static CRACKS = { glsl: `
        float n = fbm2(uv * 2.2 + x.y * 9.0);
        vec3 v = voronoi(vec3(uv * 3.6 + n * 0.8, x.y * 9.0));
        float crack = smoothstep(0.075, 0.0, v.y - v.x) * smoothstep(1.0, 0.25, r + n * 0.3);
        cover = smoothstep(1.0, 0.1, r + (n - 0.5) * 0.5) * 0.55 * tint.a;
        light = light * crack * (1.0 + exp(-r * 2.0));
        fade = 1.0;` };       // broken ground, light coming up through it
    static WATER = { glsl: `
        vec3 effect(vec2 uv) {                          // it sways, and the far away goes blue
            vec2 q = uv + vec2(sin(uv.y * 26.0 + time * 2.6), cos(uv.x * 20.0 + time * 2.1)) * size;
            float far = 1.0 - exp(-min(viewDepth(q), 80.0) * 0.06);
            return mix(picture(q), vec3(0.02, 0.16, 0.24), far) * vec3(0.7, 1.0, 1.1);
        }`, uniforms: { size: 0.004 } };
    static PIXELS = { stage: "screen", glsl: `
        vec3 effect(vec2 uv) {                          // big pixels, few colours, scan lines
            vec2 grid = vec2(320.0, 180.0);
            vec3 c = picture((floor(uv * grid) + 0.5) / grid);
            c = floor(c * 7.0 + 0.5) / 7.0;
            return c * (0.86 + 0.14 * step(0.5, fract(uv.y * grid.y)));
        }` };

    constructor(canvases, input) {
        ActionParticles.defineKind("heart", Game.HEART);
        ActionParticles.defineKind("vortex", Game.VORTEX);
        ActionParticles.defineKind("cracks", Game.CRACKS);
        this.input = input;
        this.gui = canvases.guiCtx;
        this.renderer = new ActionRenderer3D(canvases.gameCanvas);
        this.camera = new ActionCamera(new Vector3(0, 3.2, 11), new Vector3(0, 1.6, 0));
        this.camera.fov = 0.8;
        this.particles = new ActionParticles();
        this.particles.rainColor = [1.6, 2, 3];
        this.time = 0;
        this.running = { fire: 1 };                     // the lasting effects that are on
        this.waiting = [];                              // [seconds, what to do then]
        this.night = true;
        this.finish = { bloom: true, mirror: false, focus: false, film: false };       // B, M, F, G
        this.own = 0;                                   // P: 0 none, 1 water, 2 pixels
        this.setSky();

        const box = (x, y, z, w, h, d, color) => this.box(x, y, z, w, h, d, color);
        // the floor is polished: with reflections on it mirrors
        const polished = new Material({ name: "polished", roughness: 0.12, metallic: 0 });
        this.scene = [
            box(0, -0.5, 0, 60, 1, 60, "#3c4048"),
            box(-4.6, 1.1, -1.5, 1.4, 2.2, 1.4, "#7a5a48"), box(4.6, 1.5, -1.5, 1.4, 3, 1.4, "#48607a"), box(0, 0.4, -3.5, 5, 0.8, 1, "#5c6470")
        ];
        for (const t of this.scene[0].triangles) t.material = polished;

        input.registerAction("Night", ["KeyN"]);
        for (const [name, key] of [["bloom", "KeyB"], ["mirror", "KeyM"], ["focus", "KeyF"], ["film", "KeyG"]]) input.registerAction("Finish_" + name, [key]);
        this.effects = [
            ["1", "Explosion", () => this.explosion([0, 0.8, 0])], ["2", "Fire", () => this.toggle("fire")], ["3", "Lightning", () => this.lightning()],
            ["4", "Beam", () => this.toggle("beam")], ["5", "Sword", () => { this.running.sword = this.time; }], ["6", "Shockwave", () => this.shockwave([0, 0.05, 0])],
            ["7", "Smoke", () => this.toggle("smoke")], ["8", "Magnet", () => this.magnet()], ["9", "Rain", () => { this.particles.rain = this.particles.rain ? 0 : 0.7; }], ["0", "Portal", () => this.toggle("portal")], ["C", "Hearts", () => this.hearts()],
            ["X", "Shatter", () => this.shatter()], ["Z", "Wire", () => this.wire()]
        ];
        for (const [key] of this.effects) input.registerAction("Effect" + key, [/[A-Z]/.test(key) ? "Key" + key : "Digit" + key]);
        this.panel = new DemoNotes(input, this.gui, Game.NOTES, "start");
        input.registerAction("Own", ["KeyP"]);
        window.demo = this;
    }

    box(x, y, z, w, h, d, color) {
        const p = (i) => new Vector3(x + (i & 1 ? w : -w) / 2, y + (i & 2 ? h : -h) / 2, z + (i & 4 ? d : -d) / 2);
        const faces = [[4, 5, 7, 6], [1, 0, 2, 3], [5, 1, 3, 7], [0, 4, 6, 2], [6, 7, 3, 2], [0, 1, 5, 4]];
        const object = new RenderableObject();
        object.isStatic = true;
        object.triangles = faces.flatMap(([a, b, c, e]) => [new Triangle(p(a), p(b), p(c), color), new Triangle(p(a), p(c), p(e), color)]);
        return object;
    }

    setSky() {
        this.particles.ambient = this.night ? [0.25, 0.27, 0.32] : [1, 1, 1.05];
        this.renderer.applyLightingProfile(this.night
            ? { sun: { direction: [-0.5, -0.8, -0.6], intensity: 0.9, color: [0.5, 0.6, 1] }, sky: "night", range: 40 }
            : { sun: { direction: [-0.5, -0.8, -0.6], intensity: 2.4, color: [1, 0.95, 0.85] }, sky: "day", range: 40 });
    }

    // the camera and the film: everything here is off unless it is asked for (FinishRenderer3D)
    setFinish() {
        const on = this.finish;
        this.renderer.finish = !(on.bloom || on.mirror || on.focus || on.film || this.own) ? null : {
            passes: this.own ? [this.own === 1 ? Game.WATER : Game.PIXELS] : [],
            bloom: on.bloom ? 0.5 : 0,
            reflections: on.mirror ? { ripple: 0.25 } : null,
            depthOfField: on.focus ? { focus: 11, strength: 2 } : null,
            ...(on.film ? { vignette: 0.45, grain: 0.05, fringe: 1, saturation: 0.8, contrast: 1.15, tint: [1.08, 1, 0.88] } : {})
        };
    }

    toggle(name) { if (this.running[name]) delete this.running[name]; else this.running[name] = this.time || 0.001; }
    later(seconds, fn) { this.waiting.push([this.time + seconds, fn]); }

    // ---------------------------------------------------------------- effects: each a few calls, one after another
    explosion(p) {
        const fx = this.particles;
        fx.burst({ position: p, count: 1, speed: 0.001, size: 3.2, life: 0.16, color: [9, 6, 3], kind: "flare" });
        fx.light({ position: [p[0], p[1] + 0.9, p[2]], radius: 11, color: [9, 4, 1.4], life: 0.9 });
        fx.burst({ position: p, count: 16, speed: [1, 4], size: [0.5, 1.0], grow: 2, life: [0.35, 0.8], color: [7, 2.4, 0.5], colorEnd: [0.5, 0.08, 0.02], kind: "glow", drag: 3 });
        fx.burst({ position: p, count: 90, direction: [0, 1, 0], speed: [4, 14], size: [0.02, 0.05], life: [0.5, 1.4], color: [9, 4, 1], colorEnd: [3, 0.4, 0.05], kind: "spark", gravity: 11, floor: 0.02, streak: 0.04 });
        fx.burst({ position: p, count: 24, direction: [0, 1, 0], speed: [1, 3.5], size: [0.5, 0.9], grow: 2.6, life: [1.2, 2.4], color: [0.05, 0.045, 0.04], kind: "smoke", drag: 1.8, turbulence: 0.1, opacity: 0.8, delay: 0.12 });
        fx.disc({ position: [p[0], 0.04, p[2]], kind: "cracks", radius: [0.8, 2.4], color: [5, 1.6, 0.3], life: 3, hold: 0.4 });
        this.shockwave([p[0], 0.06, p[2]], [5, 2.4, 0.8]);
    }

    shockwave(p, color = [1.6, 3.4, 7]) {
        this.particles.disc({ position: p, kind: "ring", radius: [0.3, 5], color, life: 0.7, light: { radius: 7 } });
        this.particles.disc({ position: p, kind: "ring", radius: [0.2, 3], color, life: 0.5 });
        this.particles.burst({ position: p, count: 26, direction: [0, 0.3, 0], speed: [2, 5], size: [0.2, 0.4], grow: 2.2, life: [0.5, 1], color: [0.12, 0.12, 0.13], kind: "smoke", drag: 2.6, opacity: 0.6 });
    }

    // a movement of its own: they rise, swaying, each to its own beat
    hearts() {
        this.particles.burst({
            position: [0, 0.4, 1], count: 26, radius: 1.6, speed: 0.1, size: [0.12, 0.26], life: [2.2, 3.6], kind: "heart", color: [3.2, 0.25, 0.7],
            move: (p, dt) => {
                p.position[1] += (0.7 + p.seed * 0.8) * dt;
                p.position[0] += Math.cos(p.age * 3 + p.seed * 9) * 0.6 * dt;
                p.rotation = Math.sin(p.age * 3 + p.seed * 9) * 0.35;
            }
        });
    }

    shatter() {
        this.particles.burst({ position: [0, 1.8, 1], count: 70, kind: "shard", speed: [2, 8], size: [0.05, 0.16], life: [0.8, 1.6], rotation: [0, 6.3], spin: [-9, 9], gravity: 9, floor: 0.03, color: [1.2, 2.6, 4], light: { radius: 5 } });
    }

    wire() {
        const points = Array.from({ length: 60 }, (_, i) => { const u = i / 59, a = u * 12.6; return [Math.cos(a) * (2.4 - u), 0.1 + u * 3.4, Math.sin(a) * (2.4 - u) - 0.5]; });
        this.particles.boltAlong(points, { color: [9, 5, 1.2], width: 0.05, life: 0.9 });
    }

    lightning() {
        for (let i = 0; i < 4; i++) this.later(i * 0.07, () => {
            this.particles.bolt([(Math.random() - 0.5) * 2, 9, -1], [0, 0, 0.5], { color: [3, 5, 12], width: 0.05, life: 0.18, forks: 4, detail: 6, light: { radius: 12 } });
            this.particles.burst({ position: [0, 0.05, 0.5], count: 26, speed: [2, 8], size: [0.012, 0.03], life: [0.2, 0.6], color: [4, 7, 12], kind: "spark", gravity: 9, floor: 0.02 });
        });
        this.particles.disc({ position: [0, 0.04, 0.5], kind: "cracks", radius: [0.5, 1.6], color: [1.5, 3, 7], life: 1.6, hold: 0.4 });
    }

    magnet() {
        const to = () => [4.6 + Math.sin(this.time * 3) * 0.4, 3.6, -1.2];
        this.particles.burst({ position: [-3, 0.3, 1.5], count: 160, radius: 1.4, speed: [0.2, 1.6], size: [0.02, 0.05], life: [1, 2.2], color: [1.2, 7, 3], colorEnd: [7, 7, 2], kind: "ember", attractor: to, turbulence: 0.4 });
        this.later(2.1, () => this.particles.disc({ position: to(), kind: "ring", facing: true, radius: [0.1, 1.5], color: [4, 6, 2], life: 0.5, light: { radius: 6 } }));
    }

    lasting() {
        const fx = this.particles, on = this.running, t = this.time, r = (k) => (Math.random() - 0.5) * k;
        if (on.fire) {
            fx.light({ position: [-4.6, 3.0, -1.5], radius: 8 + Math.sin(t * 13) * 0.5, color: [3.2, 1.3, 0.35].map((c) => c * (0.85 + 0.15 * Math.sin(t * 17) + 0.1 * Math.sin(t * 29))), life: 0 });
            fx.burst({ position: [-4.6 + r(0.5), 2.25, -1.5 + r(0.5)], count: 2, direction: [0, 1, 0], spread: 0.2, speed: [0.8, 2.2], size: [0.18, 0.36], grow: 0.2, life: [0.4, 0.9], color: [6, 2, 0.35], colorEnd: [2, 0.2, 0.02], kind: "glow", turbulence: 0.3 });
            if (Math.random() < 0.4) fx.burst({ position: [-4.6 + r(0.6), 2.5, -1.5 + r(0.6)], count: 1, direction: [0, 1, 0], spread: 0.3, speed: [1, 2.5], size: [0.02, 0.04], life: [1, 2], color: [9, 3.4, 0.6], kind: "ember", turbulence: 0.5 });
            if (Math.random() < 0.2) fx.burst({ position: [-4.6, 3.1, -1.5], count: 1, direction: [0, 1, 0], spread: 0.2, speed: [0.8, 1.3], size: 0.35, grow: 3, life: 2.4, color: [0.03, 0.03, 0.035], kind: "smoke", opacity: 0.5, turbulence: 0.1 });
        }
        if (on.beam) {
            const end = [4.0, 1.6 + Math.sin(t * 2) * 0.7, -0.9];
            fx.beam([-3, 1.5, 2], end, { color: [0.9, 2.4, 6], width: 0.28, light: { radius: 6, strength: 2 } });
            fx.glow(end, 0.6, [1.6, 4, 8]);
            fx.burst({ position: end, count: 3, direction: [-1, 0.4, 0.4], speed: [2, 7], size: [0.012, 0.03], life: [0.2, 0.6], color: [3, 7, 12], gravity: 9, kind: "spark" });
        }
        if (on.smoke) fx.burst({ position: [1.4 + r(0.3), 0.9, -3.4], count: 1, direction: [0.2, 1, 0], spread: 0.2, speed: [0.7, 1.4], size: [0.3, 0.5], grow: 3, life: [2, 3.4], color: [0.35, 0.36, 0.4], kind: "smoke", turbulence: 0.12, opacity: 0.7 });
        if (on.portal) {
            fx.glow([-1, 1.7, -2.4], 1.5, [1.4, 0.5, 3], "vortex", 0, { radius: 5, strength: 1.6 });
            fx.burst({ position: [-1, 1.7, -2.3], count: 2, radius: 2.2, speed: 0.1, size: [0.015, 0.04], life: [0.6, 1.2], color: [5, 2, 9], kind: "ember", attractor: [-1, 1.7, -2.3] });
        }
        if (on.sword) {
            const u = (t - on.sword) / 0.32;
            if (u > 1) { fx.endTrail("sword"); delete on.sword; return; }
            const a = -2.2 + 4.4 * u * u * (3 - 2 * u), at = (k) => [Math.sin(a) * k, 1.5 + Math.cos(a * 0.7) * k * 0.45 - 0.4, 2.4 + Math.cos(a) * k * 0.7];
            fx.trail("sword", at(0.7), at(2.3), { color: [1.4, 3, 7], life: 0.24 });
        }
    }

    // ---------------------------------------------------------------- the frame
    action_update(dt) {
        dt = Math.min(dt, 0.05);
        this.time += dt;
        for (const [key, , run] of this.effects) if (this.input.isKeyJustPressed("Effect" + key)) { this.panel.show(key); run(); }
        this.panel.update();
        if (this.input.isKeyJustPressed("Night")) { this.night = !this.night; this.setSky(); this.panel.show(7); }
        for (const name in this.finish) if (this.input.isKeyJustPressed("Finish_" + name)) { this.finish[name] = !this.finish[name]; this.panel.show("finish"); }
        this.setFinish();
        if (this.input.isKeyJustPressed("Own")) { this.own = (this.own + 1) % 3; this.panel.show("own"); }
        const due = this.waiting.filter((w) => w[0] <= this.time);
        this.waiting = this.waiting.filter((w) => w[0] > this.time);
        for (const [, fn] of due) fn();
        this.lasting();
        this.particles.update(dt);
        const a = Math.sin(this.time * 0.25) * 0.35;
        this.camera.position = new Vector3(Math.sin(a) * 11, 3.2, Math.cos(a) * 11);
    }

    action_draw() {
        this.renderer.render({ camera: this.camera, renderableObjects: this.scene, particles: this.particles });
        const g = this.gui;
        g.clearRect(0, 0, Game.WIDTH, Game.HEIGHT);
        g.font = "600 20px Segoe UI, sans-serif";
        g.textAlign = "left";
        g.fillStyle = "#fff"; g.fillText("Particles and the finish, on ActionEngine alone", 30, 40);
        this.panel.draw();
        const on = this.finish, lasting = { 2: "fire", 4: "beam", 7: "smoke", 0: "portal" };
        this.panel.buttons([...this.effects.map(([key, name]) => [key, name, lasting[key] ? this.running[lasting[key]] : key === "9" && this.particles.rain]),
            ["N", this.night ? "Night" : "Day"], ["B", "Bloom", on.bloom], ["M", "Mirror", on.mirror], ["F", "Focus", on.focus], ["G", "Film", on.film], ["P", "Own pass: " + ["off", "water", "pixels"][this.own], this.own]]);
    }
}
