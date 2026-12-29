// demos/rendering/rendering.js - what a game can hand to ActionRenderer3D.render(), and what it can do to the finished picture. ActionEngine alone.
class Game {
    static WIDTH = 1600;
    static HEIGHT = 900;

    static NOTES = {
        start: { title: "Drawing a frame", code: `
renderer = new ActionRenderer3D(canvases.gameCanvas);
renderer.applyLightingProfile({ sun: {...}, sky: "day", range: 120 });

// every frame
renderer.render({ camera, renderableObjects: [...] });`, text: ["Everything on this page is one more thing in that call, or one more line on the renderer. All of it is off until you ask for it.", "Press a key below. This panel then shows how that is done; what it does to the picture you see behind it."] },
        sky: { title: "A sky of your own", code: `
renderer.render({ camera, renderableObjects,
    sky: (gl, camera, aspect) => {
        gl.useProgram(mySky);
        gl.uniform1f(time, seconds);
        gl.bindVertexArray(empty);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
});`, text: ["Your function is called where the engine would draw its sky: after the clear, before any object. Depth test and blending are off. Bring any shader; put back other GL state you change.", "The engine's sun disc goes with the engine's sky. Shiny surfaces still mirror the sky in the lighting profile, so keep the two alike. With renderer.finish on, write light, not screen colours."] },
        shadow: { title: "Shadow detail where you want it", code: `
renderer.render({ camera, renderableObjects,
    shadowFocus: { center: [0, 1, 0], radius: 5 }
});`, text: ["The shadow map is normally stretched over all the camera sees. This puts all of it on one ball: a fight, a room, a character on a pedestal. Look at the shadow of the lattice, on and off.", "Nothing outside the ball gets a shadow. pullback: how far outside it, towards the sun, things may stand and still cast into it. Left out, it is worked out."] },
        lights: { title: "Lights for one frame", code: `
renderer.render({ camera, renderableObjects,
    lights: lanterns.map((l) => ({
        position: l.position, radius: 5,
        color: [4, 1.8, 0.5], intensity: flicker(l)
    }))
});`, text: ["Plain data, on top of the lights in lightManager. For lamps that flicker and lights that come and go: nothing to create, move or remove. They cast no shadows.", "Particles make lights like these by themselves: see demos/particles."] },
        target: { title: "Drawing into a picture of your own", code: `
renderer.render({ camera: securityCamera, renderableObjects,
                  target: myFramebuffer });
renderer.render({ camera, renderableObjects });
// then draw myTexture wherever you like`, text: ["For a screen in the world, a rear mirror, a map, or finishing the picture yourself. You make the framebuffer: the size of the canvas, with colour and depth (DEPTH24_STENCIL8 for the best see-through things).", "renderer.finish works on it too, and may be set differently before each render(): this one is green and grainy, the big picture isn't."] },
        shader: { title: "An object shader of your own", code: `
ShaderRegistry.for("object").register("comic",
    { getVertexShader, getFragmentShader });
renderer.programManager.setObjectShaderVariant("comic");

renderer.render({ camera, renderableObjects,
    objectUniforms: (gl, program) => gl.uniform1f(
        gl.getUniformLocation(program, "uSweep"), sweep)
});

// for one object only: the shader says uniform float uHurt;
box.uniforms = { uHurt: 0.8 };`, text: ["uniforms go to that object only, and are 0 for the rest: here they make the moving box blink. Numbers or lists of numbers, under names of your own. An object that has them is drawn on its own, not in a batch.", "Replaces the look of every object. objectUniforms is called every frame with your program in use, so your own uniforms are always set. More in actionengine/gl/README.md.", "This one writes ordinary depth, not the engine's logarithmic kind. The finish has to know: finish = { linearDepth: true }. Write gl_FragDepth like the built-in shaders do, and you don't need that.", "Alpha: how solid it is. Only while the finish has reflections on (uFinishing && uSolidPass) it is how much of a mirror it is."] },
        far: { title: "How far the camera sees", code: `
camera.far = 24;      // metres. Default 10000
camera.near = 0.02;   // 0 (the default) means 0.1`, text: ["Objects, water, sprites, lines, weather and particles all follow these. Nothing further off than far is drawn.", "near: lower it if your hero is tiny and close things get cut open."] },
        mipmaps: { title: "Mipmapping", code: `
const set = new TextureSet(gl);
await set.loadFromModel({
    textures: [canvas],
    textureMetadata: [{ name: "tiles", bitmap: true }],
    mipmaps: true
});
object._textureSet = set;`, text: ["mipmaps: true builds the mip chain once the textures are uploaded, and samples it trilinear with up to 8x anisotropy. Same picture on both strips, left without, right with. Watch the far end while the camera moves.", "Off by default. It costs a third more texture memory. Textures packed as BC7 bring their own mips and don't need it."] },
        weapon: { title: "Something in the hand, and its flash", code: `
renderer.render({ camera, renderableObjects, particles: smoke,
    viewmodelObjects: [blaster],
    viewmodelOptions: { near: 0.02, fov: 0.75 },
    viewmodelParticles: flash });`, text: ["Viewmodels are drawn over the finished world with a lens of their own, so a weapon never sticks in a wall and close things aren't cut open. Place them in the world, in front of the camera.", "viewmodelParticles belong to them: a flash sits on the muzzle, the barrel hides what is behind it, and their light falls on the world. Ordinary particles are the world's: the weapon covers them, as it does the smoke here."] },
        discard: { title: "Letting go of the triangles", code: `
object.isStatic = true;
object.discardTriangles = true;`, text: ["Each Triangle is a bundle of JavaScript objects, about 1 KB. Once the mesh is on the graphics card nobody reads them again. With this they are let go after the object has been drawn three times. Both rocks have as many; look at what each still holds.", "Not for: a shape you change later, triangles that collision or an export still reads, two objects sharing one array (it is emptied, so both lose it). isStatic means the shape stays the same: it may still move, turn and have bones.", "It saves memory after loading, not during: the triangles are still built first."] },
        mirror: { title: "Reflections, and mixing your own", code: `
renderer.finish = { reflections: { ripple: 0.2 } };

// or your own way of putting the mirrored picture in
renderer.finish = { reflections: { glsl: \`
  vec3 mirrorNormal(vec3 p, vec3 n, float mirror) {...}
  vec3 reflectInto(vec3 color, vec3 seen, float found,
      float mirror, vec3 n, vec3 view, vec3 way) {...}\` } };`, text: ["Shiny materials mirror what is on the screen. What isn't on it they can't: there they show the sky. The key goes through: ripples, one of this demo's own (rings, tinted), off.", "Curved surfaces mirror in facets, and opaque meshes with a transmission material are drawn solid while this is on."] },
        impact: { title: "Hit! Zoom blur and flash", code: `
const k = howFreshTheHitIs;       // 1 .. 0
renderer.finish = {
    radialBlur: { amount: 0.25 * k, center: [0.5, 0.5] },
    flash: [5, 3.6, 2, 0.2 * k],
    fringe: 3 * k
};`, text: ["Everything in finish may change from frame to frame, so an effect is a number you let run out. center is where the streaks come from, 0..1 across the picture, y up.", "flash turns the picture into that light; the fourth number is how much. Go easy: together with bloom it is quickly too much."] },
        grade: { title: "Exposure, dark parts, tone curve", code: `
renderer.finish = { exposure: 0.55, lift: [0.0, 0.02, 0.06],
                    contrast: 1.1, saturation: 0.6 };

renderer.finish = { toneCurve: \`
    vec3 toneCurve(vec3 light) {
        return light / (light + 0.6);
    }\` };`, text: ["exposure is how much light gets in, lift is added to the dark parts: a cold night out of the same day. Then the same day through a tone curve of our own: how bright light becomes a colour the screen can show. The key goes through them.", "Bloom, focus, vignette, grain, tint and effects of your own are in demos/particles."] }
    };

    // the guard's screen: one colour, lines
    static GREEN = { stage: "screen", glsl: `
        vec3 effect(vec2 uv) {
            float l = dot(picture(uv), vec3(0.3, 0.6, 0.1));
            return vec3(0.15, 1.0, 0.4) * l * (0.8 + 0.2 * step(0.5, fract(uv.y * 90.0)));
        }` };

    // ---- a sky of our own: evening, with a slow aurora ----
    static SKY_GLSL = `#version 300 es
        precision highp float;
        in vec2 at; out vec4 color;
        uniform vec3 uForward, uRight, uUp; uniform vec2 uTan; uniform float uTime;
        float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
        void main() {
            vec3 d = normalize(uForward + uRight * at.x * uTan.x + uUp * at.y * uTan.y);
            float h = max(d.y, 0.0);
            vec3 c = mix(vec3(0.42, 0.10, 0.10), vec3(0.008, 0.012, 0.05), smoothstep(0.0, 0.22, h));
            vec2 q = d.xz / (h + 0.25);
            for (int i = 0; i < 3; i++) {
                float k = float(i), line = noise(vec2(q.x * 1.5 + k * 7.0 + uTime * 0.05, uTime * 0.07 + k)) * 2.6 - 1.4 + k * 0.5;
                float band = exp(-abs(q.y - line) * 7.0) * (0.6 + 0.4 * noise(vec2(q.x * 26.0, uTime * 0.8)));
                c += mix(vec3(0.1, 1.5, 0.7), vec3(0.8, 0.2, 1.4), k / 2.0) * band * smoothstep(0.03, 0.16, h);
            }
            vec2 s = floor(d.xz / (h + 0.1) * 90.0);
            c += step(0.9965, hash(s)) * smoothstep(0.05, 0.2, h) * 1.2;
            color = vec4(c, 1.0);
        }`;

    // ---- an object shader of our own: flat steps of light, ink where a surface turns away, a glow that sweeps through ----
    static COMIC = {
        getVertexShader() {
            return `#version 300 es
            in vec3 aPosition, aNormal, aColor;
            uniform mat4 uProjectionMatrix, uViewMatrix;
            uniform vec3 uModelPos, uModelScale;
            uniform vec4 uModelRotation;
            out vec3 vNormal, vColor, vWorld;
            ${this.getMatrixConstructionHelpers()}
            void main() {
                vec4 world = buildModelMatrix(uModelPos, uModelRotation, uModelScale) * vec4(aPosition, 1.0);
                vWorld = world.xyz;
                vNormal = quaternionToMatrix(uModelRotation) * aNormal;
                vColor = aColor;
                gl_Position = uProjectionMatrix * uViewMatrix * world;
            }`;
        },
        getFragmentShader() {
            return `#version 300 es
            precision highp float;
            in vec3 vNormal, vColor, vWorld;
            uniform vec3 uLightDir, uCameraPos;
            uniform float uSweep;
            uniform float uHurt;                    // object.uniforms
            uniform bool uFinishing, uSolidPass;    // (the engine sets these)
            out vec4 fragColor;
            void main() {
                vec3 n = normalize(vNormal), view = normalize(uCameraPos - vWorld);
                float lit = dot(n, normalize(-uLightDir)), steps = lit > 0.45 ? 0.62 : lit > 0.1 ? 0.36 : 0.12;
                vec2 dots = fract(gl_FragCoord.xy / 7.0) - 0.5;
                if (lit <= 0.45 && lit > 0.1 && length(dots) < 0.24) steps = 0.16;
                vec3 c = pow(vColor, vec3(1.6)) * 1.6 * steps;
                c = mix(vec3(0.01, 0.01, 0.03), c, smoothstep(0.06, 0.12, abs(dot(n, view))));
                c += vec3(0.4, 3.5, 6.0) * smoothstep(0.35, 0.0, abs(length(vWorld.xz) - uSweep));
                c = mix(c, vec3(3.0, 2.6, 1.6), uHurt);
                // alpha is how solid it is; but while the finish mirrors things, how much of a mirror it is: not at all
                fragColor = vec4(c, uFinishing && uSolidPass ? 0.0 : 1.0);
            }`;
        }
    };

    static RINGS = `
        vec3 mirrorNormal(vec3 p, vec3 n, float mirror) {       // drops falling in the middle
            float r = length(p.xz);
            vec2 out_ = p.xz / max(r, 0.01);
            return normalize(n + vec3(out_.x, 0.0, out_.y) * sin(r * 9.0 - uTime * 4.0) * 0.07 * exp(-r * 0.12));
        }
        vec3 reflectInto(vec3 color, vec3 seen, float found, float mirror, vec3 n, vec3 view, vec3 way) {
            return color + min(seen, vec3(8.0)) * vec3(0.3, 0.9, 1.0) * found * min(mirror * 6.0, 0.9);
        }`;

    constructor(canvases, input) {
        this.input = input;
        this.gui = canvases.guiCtx;
        ShaderRegistry.for("object").register("comic", Game.COMIC);
        this.renderer = new ActionRenderer3D(canvases.gameCanvas);
        this.renderer.applyLightingProfile({ sun: { direction: [-0.7, -0.6, -0.45], intensity: 2.6, color: [1, 0.93, 0.8] }, sky: "day", range: 120 });
        this.camera = new ActionCamera(new Vector3(0, 4, 12), new Vector3(0, 1.4, 0));
        this.camera.fov = 0.85;
        this.guard = new ActionCamera(new Vector3(-9, 8, -7), new Vector3(0, 0.6, 0));      // looks down from a corner
        this.guard.fov = 0.8;
        this.time = 0;
        this.hit = -9;

        const polished = new Material({ name: "polished", roughness: 0.1, metallic: 0 });
        const floor = this.box(0, -0.25, 0, 26, 0.5, 26, "#59606c");
        for (const t of floor.triangles) t.material = polished;
        this.scene = [this.box(0, -0.8, 0, 260, 0.6, 260, "#5d7a4a"), floor, ...this.lattice()];
        for (let i = 0; i < 26; i++) {      // blocks out to the horizon, for far
            const a = i * 2.4, r = 17 + i * 3.4, h = 2 + (i * 7) % 9;
            this.scene.push(this.box(Math.cos(a) * r, h / 2 - 0.5, Math.sin(a) * r, 2.2, h, 2.2, ["#a8624a", "#4a78a8", "#b89a4a", "#6a5a9a"][i % 4]));
        }
        this.lanterns = Array.from({ length: 10 }, (_, i) => ({ position: [Math.cos(i * 0.628) * 7, 1.1, Math.sin(i * 0.628) * 7], seed: i * 1.7 }));
        for (const { position: [x, y, z] } of this.lanterns) this.scene.push(this.box(x, 0.5, z, 0.12, 1, 0.12, "#2c2a30"), this.box(x, y, z, 0.3, 0.3, 0.3, "#ffd9a0"));
        this.top = this.box(0, 0, 0, 0.9, 0.9, 0.9, "#e0483c");
        this.scene.push(this.top);

        this.on = { sky: false, shadow: false, lights: false, target: false, shader: false, far: false, weapon: false, mipmaps: false };
        this.mirror = 0;                    // 0 off, 1 ripples, 2 our own
        this.grade = 0;                     // 0 off, 1 night, 2 our own curve
        this.keys = { sky: "1", shadow: "2", lights: "3", target: "4", shader: "5", far: "6", discard: "7", mipmaps: "M", mirror: "8", impact: "9", grade: "0", weapon: "V" };
        for (const id in this.keys) input.registerAction("Demo_" + id, [(/\d/.test(this.keys[id]) ? "Digit" : "Key") + this.keys[id]]);
        this.strips = [this.strip(-3.2, false), this.strip(3.2, true)];
        this.blaster = this.makeBlaster();
        this.flash = new ActionParticles();
        this.smoke = new ActionParticles();
        this.shot = 0;
        this.panel = new DemoNotes(input, this.gui, Game.NOTES);
        this.ownGL();
        window.demo = this;
    }

    // ---------------------------------------------------------------- the scene
    box(x, y, z, w, h, d, color) {
        const p = (i) => new Vector3(x + (i & 1 ? w : -w) / 2, y + (i & 2 ? h : -h) / 2, z + (i & 4 ? d : -d) / 2);
        const faces = [[4, 5, 7, 6], [1, 0, 2, 3], [5, 1, 3, 7], [0, 4, 6, 2], [6, 7, 3, 2], [0, 1, 5, 4]];
        const object = new RenderableObject();
        object.isStatic = true;
        object.triangles = faces.flatMap(([a, b, c, e]) => [new Triangle(p(a), p(b), p(c), color), new Triangle(p(a), p(c), p(e), color)]);
        return object;
    }

    // thin bars with thin shadows: what a coarse shadow map can't draw
    lattice() {
        const bars = [];
        for (let i = 0; i <= 10; i++) bars.push(this.box(-1.5 + i * 0.3, 1.6, -1.2, 0.05, 3.2, 0.05, "#d8d4c8"));
        for (let i = 0; i <= 8; i++) bars.push(this.box(0, 0.25 + i * 0.36, -1.2, 3.1, 0.05, 0.05, "#d8d4c8"));
        const all = new RenderableObject();
        all.isStatic = true;
        all.triangles = bars.flatMap((b) => b.triangles);
        return [all];
    }

    // a long strip on the ground, tiled with a fine painted pattern
    strip(x, mipmaps) {
        const canvas = document.createElement("canvas"), S = canvas.width = canvas.height = 512, g = canvas.getContext("2d"), n = 16, k = S / n;
        for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { g.fillStyle = (i + j) % 2 ? "#f2ead8" : "#26324a"; g.fillRect(i * k, j * k, k, k); }
        g.fillStyle = "#d8402c";
        for (let i = 0; i < 4; i++) { g.fillRect(i * S / 4, 0, 5, S); g.fillRect(0, i * S / 4, S, 5); }
        const set = new TextureSet(this.renderer.gl), all = new RenderableObject(), w = 5, triangles = [], uv = (p) => ({ u: (p.x - x) / w + 0.5, v: p.z / w });
        set.loadFromModel({ textures: [canvas], textureMetadata: [{ name: "tiles", bitmap: true }], mipmaps });
        for (let i = 0; i < 24; i++) {
            const z = 7 - i * w, a = new Vector3(x - w / 2, 0.03, z), b = new Vector3(x + w / 2, 0.03, z), c = new Vector3(x + w / 2, 0.03, z - w), d = new Vector3(x - w / 2, 0.03, z - w);
            for (const corners of [[a, b, c], [a, c, d]]) {
                const t = new Triangle(...corners, "#ffffff");
                t.uvs = corners.map(uv);
                t.material = { useTexture: true, textureIndex: 0 };
                triangles.push(t);
            }
        }
        all.isStatic = true;
        all.triangles = triangles;
        all._textureSet = set;
        return all;
    }

    // a chunky toy of a weapon: barrel along +z, muzzle at [0, 0, 0.62]
    makeBlaster() {
        const parts = [this.box(0, 0, 0.12, 0.11, 0.13, 0.42, "#e8e2d2"), this.box(0, 0, 0.44, 0.07, 0.07, 0.30, "#33363e"), this.box(0, 0, 0.60, 0.10, 0.10, 0.05, "#e0483c"), this.box(0, 0.085, 0.10, 0.04, 0.05, 0.24, "#33363e"), this.box(0, 0.125, 0.10, 0.025, 0.03, 0.16, "#4aa8ff"), this.box(0, -0.13, -0.02, 0.075, 0.17, 0.10, "#33363e"), this.box(0, -0.075, 0.13, 0.03, 0.03, 0.12, "#e0483c"), this.box(0.062, 0.0, 0.14, 0.014, 0.05, 0.20, "#e0483c"), this.box(-0.062, 0.0, 0.14, 0.014, 0.05, 0.20, "#e0483c")];
        const all = new RenderableObject();
        all.triangles = parts.flatMap((p) => p.triangles);
        return all;
    }

    // held low on the right, kicking when it fires
    holdBlaster(dt) {
        const v = ActionParticles.viewOf(this.camera, Game.WIDTH / Game.HEIGHT), V = (a) => new Vector3(...a), f = V(v.forward), r = V(v.right), u = V(v.up), eye = this.camera.position;
        this.shot -= dt;
        const kick = Math.max(0, 1 - (0.75 - this.shot) / 0.22), k = kick * kick, at = eye.add(f.mult(0.62 - k * 0.09)).add(r.mult(0.26)).add(u.mult(-0.21 + k * 0.03));
        const way = f.add(r.mult(-0.13)).add(u.mult(0.06 + k * 0.18)).normalize(), side = u.cross(way).normalize(), top = way.cross(side), t = side.x + top.y + way.z, s = Math.sqrt(Math.max(1e-6, 1 + t)) * 2;
        this.blaster.position = at;
        this.blaster.rotation = Quaternion.lookRotation ? Quaternion.lookRotation(way, u) : new Quaternion((top.z - way.y) / s, (way.x - side.z) / s, (side.y - top.x) / s, s / 4);
        const muzzle = at.add(way.mult(0.65));
        if (this.shot <= 0) {
            this.shot = 0.75;
            const fx = this.flash;
            fx.burst({ position: muzzle, count: 1, speed: 0.001, size: 0.34, life: 0.07, color: [14, 7, 2], kind: "flare" });
            fx.burst({ position: muzzle, count: 7, direction: [way.x, way.y, way.z], spread: 0.3, speed: [1.5, 4], size: [0.05, 0.10], grow: 1.5, life: [0.04, 0.10], color: [11, 5, 1.2], colorEnd: [3, 0.5, 0.05], kind: "glow" });
            fx.burst({ position: muzzle, count: 14, direction: [way.x, way.y, way.z], spread: 0.35, speed: [3, 9], size: [0.004, 0.008], life: [0.08, 0.25], color: [12, 6, 1.5], kind: "spark", gravity: 6 });
            fx.light({ position: muzzle, radius: 9, color: [9, 4.5, 1.4], life: 0.12 });
            this.smoke.burst({ position: muzzle, count: 6, direction: [way.x, way.y + 0.3, way.z], spread: 0.3, speed: [0.3, 1.1], size: [0.05, 0.10], grow: 3, life: [0.6, 1.2], color: [0.5, 0.5, 0.52], kind: "smoke", drag: 2, opacity: 0.35 });
        }
        this.flash.update(dt);
        this.smoke.update(dt);
    }

    // a rock of many small triangles
    rock(x, z, discard) {
        const rows = 120, columns = 170, triangles = [];
        const at = (i, j) => {
            const a = i / rows * Math.PI, b = (j % columns) / columns * Math.PI * 2, d = [Math.sin(a) * Math.cos(b), Math.cos(a), Math.sin(a) * Math.sin(b)];
            const r = 1.15 + 0.16 * Math.sin(d[0] * 5 + 1) * Math.sin(d[1] * 4) + 0.06 * Math.sin(d[0] * 13) * Math.sin(d[2] * 11 + d[1] * 9) + 0.02 * Math.sin(d[1] * 40 + d[0] * 31);
            return new Vector3(x + d[0] * r, 1.15 + d[1] * r, z + d[2] * r);
        };
        for (let i = 0; i < rows; i++) for (let j = 0; j < columns; j++) {
            const p = at(i, j), q = at(i, j + 1), s = at(i + 1, j), t = at(i + 1, j + 1), color = discard ? "#7f9a86" : "#a08c78";
            if (i > 0) triangles.push(new Triangle(p, q, s, color));
            if (i < rows - 1) triangles.push(new Triangle(q, t, s, color));
        }
        const rock = new RenderableObject();
        rock.isStatic = true;
        rock.discardTriangles = discard;
        rock.triangles = triangles;
        return rock;
    }

    // ---------------------------------------------------------------- our own bits of WebGL: the sky, and the picture the guard sees
    ownGL() {
        const gl = this.renderer.gl;
        const program = (fragment) => {
            const p = gl.createProgram();
            for (const [type, source] of [[gl.VERTEX_SHADER, `#version 300 es
                out vec2 at;
                void main() { at = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0); gl_Position = vec4(at, 0.0, 1.0); }`], [gl.FRAGMENT_SHADER, fragment]]) {
                const s = gl.createShader(type);
                gl.shaderSource(s, source);
                gl.compileShader(s);
                if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
                gl.attachShader(p, s);
            }
            gl.linkProgram(p);
            return p;
        };
        this.skyProgram = program(Game.SKY_GLSL);
        this.showProgram = program(`#version 300 es
            precision highp float;
            in vec2 at; out vec4 color; uniform sampler2D uPicture;
            void main() { color = vec4(texture(uPicture, at * 0.5 + 0.5).rgb, 1.0); }`);
        this.empty = gl.createVertexArray();

        // the size of the canvas, with colour and depth
        const W = gl.canvas.width, H = gl.canvas.height, texture = (inside, format, type) => {
            const t = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, t);
            gl.texImage2D(gl.TEXTURE_2D, 0, inside, W, H, 0, format, type, null);
            for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, format === gl.RGBA ? gl.LINEAR : gl.NEAREST);
            for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
            return t;
        };
        const before = gl.getParameter(gl.TEXTURE_BINDING_2D);
        this.picture = texture(gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE);
        const depth = texture(gl.DEPTH24_STENCIL8, gl.DEPTH_STENCIL, gl.UNSIGNED_INT_24_8);
        this.framebuffer = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.picture, 0);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.bindTexture(gl.TEXTURE_2D, before);
    }

    drawSky(gl, camera, aspect) {
        const v = ActionParticles.viewOf(camera, aspect), t = Math.tan(camera.fov / 2), at = (name) => gl.getUniformLocation(this.skyProgram, name);
        gl.useProgram(this.skyProgram);
        gl.uniform3fv(at("uForward"), v.forward);
        gl.uniform3fv(at("uRight"), v.right);
        gl.uniform3fv(at("uUp"), v.up);
        gl.uniform2f(at("uTan"), t * aspect, t);
        gl.uniform1f(at("uTime"), this.time);
        gl.bindVertexArray(this.empty);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // the guard's picture, in a corner. Whatever GL state it changes it puts back
    showPicture(x, y, w, h) {
        const gl = this.renderer.gl, was = [gl.BLEND, gl.DEPTH_TEST, gl.CULL_FACE].filter((k) => gl.isEnabled(k)), view = gl.getParameter(gl.VIEWPORT);
        const program = gl.getParameter(gl.CURRENT_PROGRAM), unit = gl.getParameter(gl.ACTIVE_TEXTURE);
        for (const k of was) gl.disable(k);
        gl.activeTexture(gl.TEXTURE0);
        const texture = gl.getParameter(gl.TEXTURE_BINDING_2D);
        gl.bindTexture(gl.TEXTURE_2D, this.picture);
        gl.useProgram(this.showProgram);
        gl.uniform1i(gl.getUniformLocation(this.showProgram, "uPicture"), 0);
        gl.viewport(x, gl.canvas.height - y - h, w, h);
        gl.bindVertexArray(this.empty);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.bindVertexArray(null);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.activeTexture(unit);
        gl.useProgram(program);
        gl.viewport(...view);
        for (const k of was) gl.enable(k);
    }

    // ---------------------------------------------------------------- the frame
    press(id) {
        this.panel.show(id);
        if (id in this.on) this.on[id] = !this.on[id];
        if (id === "mirror") this.mirror = (this.mirror + 1) % 3;
        if (id === "grade") this.grade = (this.grade + 1) % 3;
        if (id === "impact") this.hit = this.time;
        if (id === "discard") this.rocks = this.rocks ? null : [this.rock(-3.4, 2.4, false), this.rock(3.4, 2.4, true)];
        if (id === "shader") this.renderer.programManager.setObjectShaderVariant(this.on.shader ? "comic" : "default");
        this.camera.far = this.on.far ? 24 : ActionCamera.FAR;
    }

    action_update(dt) {
        this.time += Math.min(dt, 0.05);
        for (const id in this.keys) if (this.input.isKeyJustPressed("Demo_" + id)) this.press(id);
        this.panel.update();
        const a = Math.sin(this.time * 0.2) * 0.5 + 0.25, b = this.time * 0.9;
        this.camera.position = new Vector3(Math.sin(a) * 12.5, 4, Math.cos(a) * 12.5);
        this.camera.target = new Vector3(0, this.on.sky ? 3.4 : 1.4, 0);      // (more of the sky, if it is ours)
        this.top.position = new Vector3(Math.sin(b) * 2.4, 1.1 + Math.sin(b * 2) * 0.3, 1.4);
        this.top.rotation = new Quaternion(0, Math.sin(b), 0, Math.cos(b));
        this.top.uniforms = this.on.shader ? { uHurt: Math.max(0, Math.sin(this.time * 6)) * 0.8 } : null;
        if (this.on.weapon) this.holdBlaster(Math.min(dt, 0.05));
    }

    finish() {
        const fresh = Math.max(0, 1 - (this.time - this.hit) / 0.6), k = fresh * fresh;
        return {
            bloom: 0.4,
            linearDepth: this.on.shader,
            reflections: [null, { ripple: 0.2 }, { glsl: Game.RINGS }][this.mirror],
            ...(k > 0 ? { radialBlur: { amount: 0.25 * k }, flash: [5, 3.6, 2, 0.2 * k], fringe: 3 * k } : {}),
            ...[{}, { exposure: 0.55, lift: [0, 0.02, 0.06], contrast: 1.1, saturation: 0.6 }, { toneCurve: "vec3 toneCurve(vec3 light) { return light / (light + 0.6); }" }][this.grade]
        };
    }

    action_draw() {
        const on = this.on, R = this.renderer, renderableObjects = on.mipmaps ? [this.scene[0], ...this.strips] : this.rocks ? [...this.scene, ...this.rocks] : this.scene;
        const frame = {
            camera: this.camera, renderableObjects,
            sky: on.sky ? (gl, camera, aspect) => this.drawSky(gl, camera, aspect) : undefined,
            shadowFocus: on.shadow ? { center: [0, 1, 0], radius: 5 } : undefined,
            lights: on.lights ? this.lanterns.map(({ position, seed }) => ({ position: [position[0], position[1] + 0.3, position[2]], radius: 5, color: [4, 1.8, 0.5], intensity: 1.5 + 0.5 * Math.sin(this.time * 9 + seed * 5) * Math.sin(this.time * 5.3 + seed) })) : undefined,
            objectUniforms: on.shader ? (gl, program) => gl.uniform1f(gl.getUniformLocation(program, "uSweep"), (this.time * 7) % 30) : undefined
        };
        if (on.target) {
            R.finish = { linearDepth: on.shader, grain: 0.1, vignette: 0.6, passes: [Game.GREEN] };
            R.render({ ...frame, camera: this.guard, target: this.framebuffer });
        }
        R.finish = this.finish();
        if (on.weapon) Object.assign(frame, { viewmodelObjects: [this.blaster], viewmodelOptions: { near: 0.02, fov: 0.75 }, viewmodelParticles: this.flash, particles: this.smoke });
        R.render(frame);
        if (on.target) this.showPicture(1090, 60, 480, 270);

        const g = this.gui;
        g.clearRect(0, 0, Game.WIDTH, Game.HEIGHT);
        g.font = "600 20px Segoe UI, sans-serif";
        g.textAlign = "left";
        g.fillStyle = "#fff";
        g.fillText("Rendering, on ActionEngine alone", 30, 40);
        if (on.target) {
            g.strokeStyle = "#101418"; g.lineWidth = 8; g.strokeRect(1086, 56, 488, 278);
            g.fillStyle = "#7dff9a"; g.font = "600 15px Consolas, monospace"; g.fillText("CAM 2   " + this.time.toFixed(1), 1104, 84);
        }
        if (this.rocks) this.rocks.forEach((rock, i) => {
            const held = rock.triangles.filter(Boolean).length;
            g.fillStyle = "rgba(0,0,0,0.6)"; g.fillRect(1090, 350 + i * 40, 480, 34);
            g.font = "600 17px Segoe UI, sans-serif"; g.fillStyle = i ? "#a8d8b4" : "#d8bfa4";
            g.fillText((i ? "Green rock, discardTriangles: " : "Brown rock: ") + "still holds " + held.toLocaleString("en-US") + " of " + rock.triangles.length.toLocaleString("en-US"), 1102, 373 + i * 40);
        });
        if (on.mipmaps) ["without", "with mipmaps"].forEach((name, i) => {
            const v = ActionParticles.viewOf(this.camera, Game.WIDTH / Game.HEIGHT), e = this.camera.position, p = [(i ? 3.2 : -3.2) - e.x, -e.y, 1 - e.z], dot = (a) => a[0] * p[0] + a[1] * p[1] + a[2] * p[2];
            const deep = dot(v.forward), size = Game.HEIGHT / 2 / Math.tan(this.camera.fov / 2) / deep, x = Game.WIDTH / 2 + dot(v.right) * size, y = Game.HEIGHT / 2 - dot(v.up) * size;
            g.font = "600 20px Segoe UI, sans-serif"; g.textAlign = "center";
            g.fillStyle = "rgba(0,0,0,0.75)"; g.fillRect(x - 80, y - 22, 160, 32);
            g.fillStyle = "#fff"; g.fillText(name, x, y + 1); g.textAlign = "left";
        });
        this.panel.draw();
        const K = this.keys;
        this.panel.buttons([[K.sky, "Own sky", on.sky], [K.shadow, "Shadow focus", on.shadow], [K.lights, "Frame lights", on.lights], [K.target, "Own target", on.target], [K.shader, "Own shader", on.shader], [K.far, "Far 24 m", on.far],
            [K.discard, "Discard triangles", !!this.rocks], [K.mirror, "Mirror: " + ["off", "ripples", "own"][this.mirror], this.mirror], [K.impact, "Hit!"], [K.mipmaps, "Mipmaps", on.mipmaps], [K.weapon, "Weapon", on.weapon], [K.grade, "Grade: " + ["off", "night", "own curve"][this.grade], this.grade]]);
    }
}
