// actionengine/rendering/particles/actionparticles.js

/**
 * ActionParticles — sparks, smoke, trails, lightning, beams, rings, rain: every effect made of light, drawn together
 * in one draw call. Everything is painted by one shader; there are no textures.
 *
 *     const fx = new ActionParticles();
 *
 *     fx.burst({ position: p, count: 40, kind: "spark", color: [8, 3, 0.6], speed: [3, 9], gravity: 9 });
 *     fx.disc({ position: p, kind: "ring", radius: [0.2, 4], color: [2, 4, 8], life: 0.5 });
 *
 *     fx.update(dt);                                                         // once a frame
 *     renderer3D.render({ camera, renderableObjects, particles: fx });       // one, or an array of them
 *
 * Positions and directions are Vector3 or [x, y, z]. A pair [a, b] for speed, size or life means "somewhere between".
 * Colours are linear light, [r, g, b], and may go far over 1: 1 is lit, 5 glows, 20 blinds.
 *
 * What there is:
 *   burst   a handful of particles thrown from a point       kinds: spark, ember, glow, flare, shard, smoke
 *   disc    a flat picture in the world that grows and fades kinds: ring, glow, flare
 *   trail   a ribbon behind something that moves (a blade)   call it every frame with the two ends of the edge
 *   bolt    lightning from a to b, with forks               boltAlong: through points you give
 *   beam    a beam from a to b                               lasts one frame: call it every frame while it is on
 *   glow    one soft light                                   lasts one frame
 *   light   a light on the scene, nothing to see by itself
 *   rain    fx.rain = 0..1, falling round the camera
 *
 * Lighting the scene: burst, disc, bolt, beam and glow take `light`, and the renderer does the rest.
 *
 *     fx.burst({ position: p, count: 90, color: [9, 4, 1], light: { radius: 7 } });
 *
 *   One light for the whole effect, in its colour, gone when it is. light: true, or { radius = 5, strength = 1, color, life }.
 *   Something that burns on (a fire, a lamp) is not a light in every burst: call fx.light({ ..., life: 0 }) every frame.
 *
 * A LOOK OF YOUR OWN. What a particle looks like is a few lines of GLSL, painting on a square:
 *
 *     ActionParticles.defineKind("heart", { glsl: `
 *         vec2 p = uv * 1.2; p.y -= sqrt(abs(p.x)) * 0.6;
 *         light *= smoothstep(0.9, 0.7, length(p));` });
 *     fx.burst({ position: p, count: 12, kind: "heart", size: 0.2, color: [4, 0.6, 1] });
 *
 *   defineKind says what the GLSL may read and change. The built-in kinds at the end of this file are plain ones, made
 *   the same way; a kind with a built-in's name replaces it. More to take from: demos/particles/particles.js.
 *
 * A MOVEMENT OF YOUR OWN. burst({ move: (particle, dt) => { ... } }) is called for each of them every frame, after gravity,
 *   drag and the rest: change particle.position, .velocity ([x, y, z]), .size, .color, .rotation, .life ... It has .age and
 *   .seed (0..1, its own), and may keep things of its own on the particle.
 *
 * The random numbers are seeded and the clock is update()'s, so the same calls give the same effect. new ActionParticles({ seed })
 */
class ActionParticles {
    static LIGHT_SCALE = 1;             // a particle's colour -> the intensity of a point light that looks as bright
    static FLOATS_PER_VERTEX = 13;      // position 3, uv 2, colour 4, kind + two free numbers + one spare 4

    // name -> { id, glsl, softness }. Filled by defineKind at the bottom of this file.
    static kinds = {};
    static _byId = [];
    static _kindsVersion = 0;           // goes up with every new kind, so a compiled shader knows when it is out of date
    static _programs = new WeakMap();   // gl context -> { program, uniforms, version }: shared by every ActionParticles

    /**
     * Add a kind of particle, or replace one.
     * @param {string} name
     * @param {Object} definition
     *   @param {string} definition.glsl - GLSL that paints it. It may read
     *       vec2 uv (-1..1 across it), float r (length of uv), float time,
     *       vec4 tint (its colour and opacity), vec2 x (x.x: how far through its life, x.y: a random number of its own;
     *         for a beam x.y is its length, for a glow() x.x is the number you passed)
     *     and it changes
     *       vec3 light (starts as tint.rgb: what it adds to the picture), float cover (starts at 0: how much of what is
     *         behind it hides; 0 is pure light), bool ownFade (true: it has used tint.a itself), float fade (soft edges
     *         where it meets the scene; 1.0 to have none on the light)
     *     Helpers: hash21, valueNoise, valueNoise2, fbm, fbm2, voronoi, segment(p, a, b), stroke(distance, width).
     *   @param {number} [definition.softness] - metres over which it fades where it goes into something solid
     *   @param {boolean} [definition.streak] - drawn out along the way it flies (burst's `streak`: how long), instead of a square
     *   @param {boolean} [definition.sorted] - it hides what is behind it: drawn first, the farthest ones first
     */
    static defineKind(name, { glsl, softness = 0.02, streak = false, sorted = false }) {
        const old = ActionParticles.kinds[name];
        const id = old ? old.id : Object.keys(ActionParticles.kinds).length;
        ActionParticles.kinds[name] = { id, glsl, softness, streak, sorted };
        ActionParticles._byId[id] = ActionParticles.kinds[name];
        ActionParticles._kindsVersion++;
    }

    static _kindId(name) {
        const kind = ActionParticles.kinds[name];
        if (!kind) throw new Error(`ActionParticles: there is no kind "${name}"`);
        return kind.id;
    }

    /**
     * @param {Object} [options]
     *   @param {number} [options.maxVertices] - the most drawn in a frame, 6 a particle; anything over is left out
     *   @param {number} [options.seed]
     */
    constructor({ maxVertices = 90000, seed = 5 } = {}) {
        this.maxVertices = maxVertices;
        this.vertices = new Float32Array(maxVertices * ActionParticles.FLOATS_PER_VERTEX);
        this.vertexCount = 0;
        this.time = 0;
        this.random = ActionParticles._seededRandom(seed);
        this.rain = 0;                  // 0 none .. 1 a downpour
        this.rainColor = [0.5, 0.62, 0.95];
        this.wind = [0, 0, 0];          // slants the rain
        this.ambient = [0.25, 0.27, 0.32];      // the light smoke is seen by
        this._gpu = null;               // vertex buffer, made at the first draw
        this.clear();
    }

    /** Everything gone at once. */
    clear() {
        this.particles = [];
        this.discs = [];
        this.trails = {};
        this.bolts = [];
        this.flashes = [];
        this.frameShapes = [];          // beams and glows: this frame only
        this.frameLights = [];          // lights with life 0: the same
    }

    // ================================================================ making things

    /**
     * Throw some particles from a point.
     * @param {Object} o
     *   position, count = 10, kind = "spark", color = white, colorEnd (it changes to this over its life), opacity = 1
     *   direction = up, spread = 1 (0: all one way, 1: a wide spray), speed = 1, push (added to every velocity)
     *   radius = 0: start anywhere within this distance        delay = 0: start anywhere within this many seconds
     *   size = 0.05, grow = 1 (how many times its size it ends at), life = 0.5
     *   gravity = 0, drag = 0, turbulence = 0, floor (a height it bounces on), attractor (a point it is drawn to, or a function giving one)
     *   rotation (radians, or [a, b]) and spin (radians a second, or [a, b]): left out, they stay upright (shards tumble)
     *   streak = 0.03: how long a spark is for its speed        light, move: see the top of the file
     */
    burst(o) {
        const count = o.count || 10;
        const main = ActionParticles._normalize(ActionParticles._array(o.direction || [0, 1, 0]));
        const spread = o.spread === undefined ? 1 : o.spread;
        const origin = ActionParticles._array(o.position);
        const push = o.push ? ActionParticles._array(o.push) : [0, 0, 0];
        const kind = ActionParticles._kindId(o.kind || "spark");
        const straight = 1 - Math.min(1, spread) * 0.5;
        if (o.light) this._lightOf(o.light, origin, main, o.color || [1, 1, 1], Array.isArray(o.life) ? o.life[1] : o.life || 0.5);
        const attractor = o.attractor && typeof o.attractor !== "function" ? ActionParticles._array(o.attractor) : o.attractor;

        for (let i = 0; i < count; i++) {
            const any = ActionParticles._normalize([this.random() * 2 - 1, this.random() * 2 - 1, this.random() * 2 - 1]);
            const way = ActionParticles._normalize([main[0] * straight + any[0] * spread, main[1] * straight + any[1] * spread, main[2] * straight + any[2] * spread]);
            const speed = this._between(o.speed || 1);
            const from = (o.radius || 0) * this.random();
            this.particles.push({
                position: [origin[0] + any[0] * from, origin[1] + any[1] * from, origin[2] + any[2] * from],
                velocity: [way[0] * speed + push[0], way[1] * speed + push[1], way[2] * speed + push[2]],
                size: this._between(o.size || 0.05),
                grow: o.grow === undefined ? 1 : o.grow,
                life: this._between(o.life || 0.5),
                age: -(o.delay ? this.random() * o.delay : 0),
                color: o.color || [1, 1, 1],
                colorEnd: o.colorEnd,
                opacity: o.opacity === undefined ? 1 : o.opacity,
                kind,
                gravity: o.gravity || 0,
                drag: o.drag || 0,
                seed: this.random(),
                rotation: o.rotation !== undefined ? this._between(o.rotation) : o.move ? 0 : this.random() * 6.28,
                spin: o.spin === undefined ? 0 : this._between(o.spin),
                turns: o.rotation !== undefined || o.spin !== undefined || !!o.move,
                turbulence: o.turbulence || 0,
                floor: o.floor,
                attractor,
                move: o.move,
                streak: o.streak || 0.03
            });
        }
        return this;
    }

    /**
     * Add one particle exactly as given, for something burst() can't say. Needs position and velocity ([x, y, z], its own).
     */
    add(particle) {
        const kind = ActionParticles._kindId(particle.kind || "glow");
        this.particles.push({
            size: 0.05, grow: 1, life: 0.5, age: 0, color: [1, 1, 1], opacity: 1, gravity: 0, drag: 0,
            seed: this.random(), rotation: 0, turbulence: 0, streak: 0.03, ...particle, kind
        });
        return this;
    }

    /**
     * A flat picture in the world.
     * @param {Object} o
     *   position (or a function giving one: it follows), kind = "ring", color, life = 0.6
     *   radius = [1, 1]: from, to        ease: function 0..1 -> 0..1 for how it grows (left out: fast, then slower)
     *   normal = up: the way it faces, or facing = true: always at the camera
     *   right: which way its uv x runs        rotation = 0, spin = 0 (radians a second)        stretch = 1: taller than wide
     *   hold: 0..1, how far through its life it starts to fade (left out: it fades from the start); fadeIn = 0.15 goes with it
     */
    disc(o) {
        this.discs.push({
            radius: [1, 1], color: [1, 1, 1], life: 0.6, age: 0, seed: this.random(), rotation: 0, spin: 0, facing: false, stretch: 1, fadeIn: 0.15,
            ...o,
            position: typeof o.position === "function" ? o.position : ActionParticles._array(o.position),
            normal: ActionParticles._array(o.normal || [0, 1, 0]),
            right: ActionParticles._array(o.right || [1, 0, 0.001]),
            kind: ActionParticles._kindId(o.kind || "ring")
        });
        if (o.light) {
            const d = this.discs[this.discs.length - 1];
            this._lightOf(o.light, d.position, d.facing ? null : ActionParticles._normalize(d.normal), d.color, d.life);
        }
        return this;
    }

    /**
     * A ribbon behind a moving edge. Call it every frame with the edge's two ends; stop calling, or endTrail(key), and it fades.
     * @param {string} key - which trail this is
     * @param {Object} [o] - color, life = 0.16 (seconds it lasts), kind = "trail", detail = 5 (pieces between two frames)
     */
    trail(key, a, b, o = {}) {
        const trail = this.trails[key] || (this.trails[key] = { edges: [] });
        trail.options = o;
        trail.edges.unshift({ a: ActionParticles._array(a).slice(), b: ActionParticles._array(b).slice(), age: 0 });
        return this;
    }

    /** Cut a trail off: what is there fades, and the next trail() with this key starts a new one. */
    endTrail(key) {
        const trail = this.trails[key];
        if (!trail) return this;
        trail.ended = true;
        this.trails[`${key}~${this.time}`] = trail;
        delete this.trails[key];
        return this;
    }

    /**
     * Lightning.
     * @param {Object} [o] - color, width = 0.05, life = 0.16, jagged = 0.42, detail = 5 (times it is split in two), forks = 3
     */
    bolt(a, b, o = {}) {
        a = ActionParticles._array(a);
        b = ActionParticles._array(b);
        const jagged = o.jagged === undefined ? 0.42 : o.jagged;
        const width = o.width || 0.05, life = o.life || 0.16, color = o.color || [3, 6, 14];
        const main = this._jaggedLine(a, b, o.detail || 5, jagged);
        this.bolts.push({ points: main, width, color, life, age: 0 });
        if (o.light) this._lightOf(o.light, b, ActionParticles._normalize([a[0] - b[0], a[1] - b[1], a[2] - b[2]]), color, life);     // where it strikes

        const forks = o.forks === undefined ? 3 : o.forks;
        const along = ActionParticles._normalize([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
        for (let i = 0; i < forks; i++) {
            const start = main[Math.floor(this.random() * main.length * 0.8)];
            const length = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) * (0.12 + this.random() * 0.25);
            const way = ActionParticles._normalize([along[0] + (this.random() - 0.5) * 2, along[1] + (this.random() - 0.5) * 2, along[2] + (this.random() - 0.5) * 2]);
            const end = [start[0] + way[0] * length, start[1] + way[1] * length, start[2] + way[2] * length];
            this.bolts.push({ points: this._jaggedLine(start, end, 4, jagged), width: width * 0.45, color, life: life * 0.8, age: 0 });
        }
        return this;
    }

    /** The same light along points of your own, as they are: a tracer, a wire. o: color, width = 0.05, life = 0.16 */
    boltAlong(points, o = {}) {
        this.bolts.push({ points: points.map(ActionParticles._array), width: o.width || 0.05, color: o.color || [3, 6, 14], life: o.life || 0.16, age: 0 });
        return this;
    }

    /** A beam, for this frame. o: color, width = 0.5 (metres to its edge), widthEnd, strength = 1, kind = "beam" */
    beam(a, b, o = {}) {
        this.frameShapes.push({
            a: ActionParticles._array(a), b: ActionParticles._array(b),
            color: o.color || [3, 6, 14], width: o.width === undefined ? 0.5 : o.width, widthEnd: o.widthEnd,
            kind: ActionParticles._kindId(o.kind || "beam"), x: o.strength === undefined ? 1 : o.strength
        });
        if (o.light) {                  // where it ends
            const s = this.frameShapes[this.frameShapes.length - 1];
            this._lightOf(o.light, s.b, ActionParticles._normalize([s.a[0] - s.b[0], s.a[1] - s.b[1], s.a[2] - s.b[2]]), s.color, 0);
        }
        return this;
    }

    /** One soft light facing the camera, for this frame. x: a number for the kind's own use. */
    glow(position, size, color, kind = "glow", x = 0, light = null) {
        this.frameShapes.push({ position: ActionParticles._array(position), size, color, kind: ActionParticles._kindId(kind), x });
        if (light) this._lightOf(light, ActionParticles._array(position), null, color, 0);
        return this;
    }

    /** A light on the scene. o: position (or a function: it follows), radius = 6 (nothing beyond it is lit), color = [3, 3, 3], life = 0.25 (0: this frame only) */
    light(o) {
        const life = o.life === undefined ? 0.25 : o.life;
        (life > 0 ? this.flashes : this.frameLights).push({
            radius: o.radius || 6, color: o.color || [3, 3, 3], life, age: 0,
            position: typeof o.position === "function" ? o.position : ActionParticles._array(o.position)
        });
        return this;
    }

    // The light an effect gives off: a little way out from the surface it is on, or that surface would be lit edge-on
    _lightOf(o, position, outward, color, life) {
        if (o === true) o = {};
        const radius = o.radius || 5, strength = o.strength === undefined ? 1 : o.strength, out = outward || [0, 0, 0], step = radius * 0.12;
        const lifted = (p) => [p[0] + out[0] * step, p[1] + out[1] * step, p[2] + out[2] * step];
        this.light({
            position: typeof position === "function" ? () => lifted(ActionParticles._array(position())) : lifted(position),
            radius, color: (o.color || color).map((c) => c * strength), life: o.life === undefined ? life : o.life
        });
    }

    /** The lights as they are now: [{ position, radius, color }]. For a game with lighting of its own; ActionRenderer3D asks sceneLights. */
    lights() {
        const now = (f, k) => ({ position: f.position, radius: f.radius, color: [f.color[0] * k, f.color[1] * k, f.color[2] * k] });
        return [...this.flashes.map((f) => now(f, (1 - f.age / f.life) ** 1.5)), ...this.frameLights.map((f) => now(f, 1))];
    }

    /**
     * The strongest `most` lights of all these particle systems, as LightManager.setFrameLights wants them. Strong = bright and
     * wide, and not far off.
     */
    static sceneLights(systems, camera, most = 8) {
        if (!(most > 0)) return [];
        const eye = camera ? ActionParticles._array(camera.position) : null, found = [];
        for (const system of systems) {
            for (const l of system.lights()) {
                const position = typeof l.position === "function" ? ActionParticles._array(l.position()) : l.position, peak = Math.max(...l.color);
                if (peak < 0.001) continue;
                const near = l.radius * 2, away = eye ? Math.hypot(position[0] - eye[0], position[1] - eye[1], position[2] - eye[2]) : 0;
                found.push({ position, radius: l.radius, color: l.color.map((c) => c / peak), intensity: peak * ActionParticles.LIGHT_SCALE, worth: peak * l.radius * (near / Math.max(near, away)) ** 2 });
            }
        }
        if (found.length > most) found.sort((a, b) => b.worth - a.worth).length = most;
        return found;
    }

    // ================================================================ time

    /** Move everything on by dt seconds. */
    update(dt) {
        this.time += dt;
        for (const p of this.particles) this._moveParticle(p, dt);
        for (const list of [this.discs, this.flashes, this.bolts]) for (const e of list) e.age += dt;
        for (const list of [this.particles, this.discs, this.flashes, this.bolts]) ActionParticles._dropDead(list);

        for (const key in this.trails) {
            const trail = this.trails[key], life = trail.options.life || 0.16;
            for (const edge of trail.edges) edge.age += dt;
            trail.edges = trail.edges.filter((edge) => edge.age < life);
            if (!trail.edges.length && trail.ended) delete this.trails[key];
        }
    }

    _moveParticle(p, dt) {
        p.age += dt;
        if (p.age < 0) return;          // still waiting out its delay
        const v = p.velocity, at = p.position;
        v[1] -= p.gravity * dt;
        if (p.drag) {
            const k = Math.exp(-p.drag * dt);
            v[0] *= k; v[1] *= k; v[2] *= k;
        }
        if (p.turbulence) {             // a slow swirl that everything nearby shares
            const k = p.turbulence * dt, s = 0.9, own = p.seed * 9, t = this.time * 0.7, noise = ActionParticles._noise;
            v[0] += noise(at[1] * s + own, at[2] * s, t) * k * 9;
            v[1] += noise(at[2] * s, at[0] * s + own, t) * k * 9;
            v[2] += noise(at[0] * s, at[1] * s, t + own) * k * 9;
        }
        if (p.attractor) {              // steers harder and harder, and is there when its life ends
            const to = typeof p.attractor === "function" ? ActionParticles._array(p.attractor()) : p.attractor;
            const u = p.age / p.life, k = 1 / Math.max(0.03, p.life - p.age), pull = Math.max(0, Math.min(1, u * u * 0.6));
            for (let i = 0; i < 3; i++) v[i] = v[i] + ((to[i] - at[i]) * k - v[i]) * pull;
        }
        at[0] += v[0] * dt; at[1] += v[1] * dt; at[2] += v[2] * dt;
        if (p.floor !== undefined && at[1] < p.floor) {
            at[1] = p.floor;
            v[1] *= -0.35; v[0] *= 0.6; v[2] *= 0.6;
        }
        if (p.move) p.move(p, dt);
    }

    // ================================================================ drawing

    /**
     * Draw it all. ActionRenderer3D calls this for render({ particles }). Call it yourself to draw into a pass of your own:
     * bind the framebuffer, and set blending to (ONE, ONE_MINUS_SRC_ALPHA) with depth writes and culling off.
     * @param {WebGL2RenderingContext} gl
     * @param {Object} view - { viewProjection, position, right, up, forward, far }: the matrix and the camera's axes as [x, y, z]
     * @param {Object} [o]
     *   @param {boolean} [o.display=true] - the picture goes straight to the screen: brightness is brought into its
     *       range with the colours kept (toDisplay in the shader). false: write linear light as it is, for a game with bloom and tone mapping of its own.
     *   @param {number[]} [o.ambient] - instead of this.ambient
     *   @param {boolean} [o.logDepth=true] - write the engine's logarithmic depth, to be tested against its default shaders
     *   @param {{texture, unit, width, height, near, far, log}} [o.sceneDepth] - the scene's depth as a texture (log: the
     *       engine's logarithmic kind, which needs no near and far), and a free texture unit: particles then fade softly where they go into things, and are hidden
     *       by this rather than by the depth test (which can be off)
     */
    draw(gl, view, o = {}) {
        this._fill(view);
        this.frameShapes = [];
        this.frameLights = [];
        if (!this.vertexCount) return;
        const { program, uniforms } = ActionParticles._program(gl);
        const gpu = this._gpu && this._gpu.gl === gl ? this._gpu : (this._gpu = this._makeBuffer(gl));

        gl.bindVertexArray(gpu.vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, gpu.buffer);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.vertices.subarray(0, this.vertexCount * ActionParticles.FLOATS_PER_VERTEX));

        const depth = o.sceneDepth;
        gl.useProgram(program);
        gl.uniformMatrix4fv(uniforms.uViewProjection, false, view.viewProjection);
        gl.uniform1f(uniforms.uTime, this.time);
        gl.uniform3fv(uniforms.uAmbient, o.ambient || this.ambient);
        gl.uniform1i(uniforms.uDisplay, o.display === false ? 0 : 1);
        gl.uniform1i(uniforms.uLogDepth, o.logDepth === false ? 0 : 1);
        gl.uniform1f(uniforms.uFar, view.far || ActionCamera.FAR);
        gl.uniform1i(uniforms.uHasDepth, depth ? 1 : 0);
        const unit = depth ? depth.unit : 0;
        gl.uniform1i(uniforms.uDepth, unit);
        if (depth) {
            gl.activeTexture(gl.TEXTURE0 + unit);
            gl.bindTexture(gl.TEXTURE_2D, depth.texture);
            gl.uniform2f(uniforms.uSize, depth.width, depth.height);
            gl.uniform2f(uniforms.uNearFar, depth.log ? 0 : depth.near, depth.log ? 0 : depth.far);
        }
        gl.drawArrays(gl.TRIANGLES, 0, this.vertexCount);
        gl.bindVertexArray(null);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
    }

    /** The view draw() needs, from an ActionCamera, with the projection the engine draws the scene with. */
    static viewOf(camera, aspect) {
        const A = ActionParticles, position = A._array(camera.position), target = A._array(camera.target), up = A._array(camera.up);
        const forward = A._normalize([target[0] - position[0], target[1] - position[1], target[2] - position[2]]);
        const right = A._normalize(A._cross(forward, up));
        const projection = Matrix4.create(), look = Matrix4.create(), viewProjection = Matrix4.create();
        ActionCamera.projection(camera, aspect, projection);
        Matrix4.lookAt(look, position, target, up);
        Matrix4.multiply(viewProjection, projection, look);
        return { viewProjection, position, right, up: A._cross(right, forward), forward, far: ActionCamera.farOf(camera) };
    }

    // Turn everything alive into triangles. Order matters: what hides things (smoke) first, far to near; light on top.
    _fill(view) {
        this.vertexCount = 0;
        const smokeKind = ActionParticles._kindId("smoke"), kinds = ActionParticles._byId;
        const smoke = [], bright = [];
        for (const p of this.particles) if (p.age >= 0) (kinds[p.kind].sorted ? smoke : bright).push(p);
        const f = view.forward;
        smoke.sort((a, b) => (b.position[0] - a.position[0]) * f[0] + (b.position[1] - a.position[1]) * f[1] + (b.position[2] - a.position[2]) * f[2]);

        for (const p of smoke) if (p.kind === smokeKind) this._fillSmoke(p, view); else this._fillParticle(p, view);
        for (const d of this.discs) this._fillDisc(d, view);
        for (const key in this.trails) this._fillTrail(this.trails[key]);
        for (const b of this.bolts) this._fillBolt(b, view);
        for (const p of bright) this._fillParticle(p, view);
        for (const s of this.frameShapes) {
            if (s.position) this._sprite(s.position, s.size, 0, s.color, 1, s.kind, s.x, 0, view);
            else this._line(s.a, s.b, s.width, s.widthEnd === undefined ? s.width : s.widthEnd, s.color, 1, s.kind, s.x, Math.hypot(s.a[0] - s.b[0], s.a[1] - s.b[1], s.a[2] - s.b[2]), view);
        }
        if (this.rain > 0) this._fillRain(view);
    }

    _fillSmoke(p, view) {
        const u = p.age / p.life;
        const size = p.size * (1 + (p.grow - 1) * (1 - (1 - u) ** 2));
        const opacity = p.opacity * ActionParticles._smoothstep(0, 0.12, u) * (1 - u);
        this._sprite(p.position, size, p.rotation + p.age * 0.3 * (p.seed - 0.5), ActionParticles._colorNow(p, u), opacity, p.kind, p.seed, u, view);
    }

    _fillParticle(p, view) {
        const K = ActionParticles.kinds, u = p.age / p.life;
        const color = ActionParticles._colorNow(p, u), size = p.size * (1 + (p.grow - 1) * u);
        if (ActionParticles._byId[p.kind].streak) {    // drawn out along the way it flies
            const v = p.velocity, speed = Math.hypot(v[0], v[1], v[2]), length = Math.max(size, Math.min(speed * p.streak, 3));
            const way = ActionParticles._normalize(v), at = p.position;
            this._line([at[0] + way[0] * -length, at[1] + way[1] * -length, at[2] + way[2] * -length], at, size * (1 - u * 0.6), size * (1 - u * 0.6), color, 1 - u * u, p.kind, u, p.seed, view);
            return;
        }
        const rotation = p.turns ? p.rotation + p.age * p.spin : p.kind === K.shard.id ? p.rotation + p.age * 9 * (p.seed - 0.5) : 0;
        const opacity = p.opacity * (1 - u) * (p.kind === K.glow.id ? ActionParticles._smoothstep(0, 0.08, u) : 1);
        this._sprite(p.position, size, rotation, color, opacity, p.kind, u, p.seed, view);
    }

    _fillDisc(d, view) {
        const A = ActionParticles, u = d.age / d.life;
        const radius = d.radius[0] + (d.radius[1] - d.radius[0]) * (d.ease ? d.ease(u) : 1 - (1 - u) ** 3);
        let x0 = view.right, y0 = view.up;
        if (!d.facing) {
            const n = A._normalize(d.normal);
            x0 = A._squareTo(d.right, n);
            y0 = A._cross(n, x0);
        }
        const angle = d.rotation + d.spin * d.age, c = Math.cos(angle), s = Math.sin(angle), tall = radius * d.stretch;
        const X = [0, 1, 2].map((i) => (x0[i] * c + y0[i] * s) * radius), Y = [0, 1, 2].map((i) => (y0[i] * c + x0[i] * -s) * tall);
        const p = typeof d.position === "function" ? A._array(d.position()) : d.position;
        const opacity = d.hold ? A._smoothstep(0, d.fadeIn, u) * (1 - A._smoothstep(d.hold, 1, u)) : 1 - u;
        this._quad(p, X[0], X[1], X[2], Y[0], Y[1], Y[2], d.color, opacity, d.kind, u, d.seed);
    }

    _fillTrail(trail) {
        const edges = trail.edges, o = trail.options;
        if (edges.length < 2) return;
        const life = o.life || 0.16, color = o.color || [2, 4, 9], kind = ActionParticles._kindId(o.kind || "trail"), detail = o.detail || 5;
        const A = edges.map((e) => e.a), B = edges.map((e) => e.b), last = edges.length - 1, ribs = [];
        for (let i = 0; i < last; i++) {
            for (let j = 0; j < detail; j++) {
                const at = (i + j / detail) / last;
                ribs.push([ActionParticles._spline(A, at), ActionParticles._spline(B, at), (edges[i].age + (edges[i + 1].age - edges[i].age) * (j / detail)) / life]);
            }
        }
        ribs.push([edges[last].a, edges[last].b, edges[last].age / life]);
        for (let i = 0; i < ribs.length - 1; i++) {
            const [a, b, u] = ribs[i], [d, e, w] = ribs[i + 1];
            this._vertex(a[0], a[1], a[2], u, 0, color, 1 - u, kind, u, 0);
            this._vertex(b[0], b[1], b[2], u, 1, color, 1 - u, kind, u, 0);
            this._vertex(e[0], e[1], e[2], w, 1, color, 1 - w, kind, w, 0);
            this._vertex(a[0], a[1], a[2], u, 0, color, 1 - u, kind, u, 0);
            this._vertex(e[0], e[1], e[2], w, 1, color, 1 - w, kind, w, 0);
            this._vertex(d[0], d[1], d[2], w, 0, color, 1 - w, kind, w, 0);
        }
    }

    _fillBolt(b, view) {
        const u = b.age / b.life, flicker = (1 - u) * (0.6 + 0.4 * Math.sin(b.age * 190)), n = b.points.length - 1, kind = ActionParticles.kinds.bolt.id;
        for (let i = 0; i < n; i++) {
            const along = i / n, width = b.width * 5 * (1 - along * 0.4);
            this._line(b.points[i], b.points[i + 1], width, width, b.color, flicker, kind, along, 0, view);
        }
    }

    // Rain needs no particles: each drop's place comes from its number and the time, wrapped round the camera
    _fillRain(view) {
        const count = Math.floor(this.rain * 900), half = 9, kind = ActionParticles.kinds.rain.id, color = this.rainColor;
        const at = view.position, f = view.forward, cx = at[0] + f[0] * 6, cz = at[2] + f[2] * 6;
        const wrap = (a, c) => c + ((((a * half * 2 - c) % (half * 2)) + half * 2) % (half * 2)) - half;
        for (let i = 0; i < count; i++) {
            const hash = (k) => { const x = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453; return x - Math.floor(x); };
            const speed = 13 + hash(4) * 5, y = 9 - ((this.time * speed + hash(1) * 11) % 11);
            const x = wrap(hash(2), cx), z = wrap(hash(3), cz);
            this._line([x, y, z], [x + this.wind[0] * 0.03, y + -0.42, z + this.wind[2] * 0.03], 0.0035, 0.0035, color, 0.3, kind, 0, 0, view);
        }
    }

    _vertex(px, py, pz, u, v, color, opacity, kind, x, y) {
        if (this.vertexCount >= this.maxVertices) return;
        const b = this.vertices;
        let i = this.vertexCount++ * ActionParticles.FLOATS_PER_VERTEX;
        b[i++] = px; b[i++] = py; b[i++] = pz;
        b[i++] = u; b[i++] = v;
        b[i++] = color[0]; b[i++] = color[1]; b[i++] = color[2]; b[i++] = opacity;
        b[i++] = kind; b[i++] = x; b[i++] = y; b[i] = 0;
    }

    // Two triangles round p: X and Y reach from its middle to its sides
    _quad(p, Xx, Xy, Xz, Yx, Yy, Yz, color, opacity, kind, x, y) {
        const px = p[0], py = p[1], pz = p[2];
        this._vertex(px - Xx - Yx, py - Xy - Yy, pz - Xz - Yz, -1, -1, color, opacity, kind, x, y);
        this._vertex(px + Xx - Yx, py + Xy - Yy, pz + Xz - Yz, 1, -1, color, opacity, kind, x, y);
        this._vertex(px + Xx + Yx, py + Xy + Yy, pz + Xz + Yz, 1, 1, color, opacity, kind, x, y);
        this._vertex(px - Xx - Yx, py - Xy - Yy, pz - Xz - Yz, -1, -1, color, opacity, kind, x, y);
        this._vertex(px + Xx + Yx, py + Xy + Yy, pz + Xz + Yz, 1, 1, color, opacity, kind, x, y);
        this._vertex(px - Xx + Yx, py - Xy + Yy, pz - Xz + Yz, -1, 1, color, opacity, kind, x, y);
    }

    // A square facing the camera
    _sprite(p, size, rotation, color, opacity, kind, x, y, view) {
        const c = Math.cos(rotation) * size, s = Math.sin(rotation) * size, R = view.right, U = view.up;
        this._quad(p, R[0] * c + U[0] * s, R[1] * c + U[1] * s, R[2] * c + U[2] * s, U[0] * c + R[0] * -s, U[1] * c + R[1] * -s, U[2] * c + R[2] * -s, color, opacity, kind, x, y);
    }

    // A flat strip from a to b, turned about its length to face the camera
    _line(a, b, width, widthEnd, color, opacity, kind, x, y, view) {
        const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], eye = view.position;
        const mx = a[0] + dx * 0.5 - eye[0], my = a[1] + dy * 0.5 - eye[1], mz = a[2] + dz * 0.5 - eye[2];
        let sx = dy * mz - dz * my, sy = dz * mx - dx * mz, sz = dx * my - dy * mx;
        const length = Math.hypot(sx, sy, sz);
        if (length > 1e-9) { sx /= length; sy /= length; sz /= length; } else { sx = view.right[0]; sy = view.right[1]; sz = view.right[2]; }
        const ax = sx * width, ay = sy * width, az = sz * width, bx = sx * widthEnd, by = sy * widthEnd, bz = sz * widthEnd;
        this._vertex(a[0] - ax, a[1] - ay, a[2] - az, -1, -1, color, opacity, kind, x, y);
        this._vertex(b[0] - bx, b[1] - by, b[2] - bz, 1, -1, color, opacity, kind, x, y);
        this._vertex(b[0] + bx, b[1] + by, b[2] + bz, 1, 1, color, opacity, kind, x, y);
        this._vertex(a[0] - ax, a[1] - ay, a[2] - az, -1, -1, color, opacity, kind, x, y);
        this._vertex(b[0] + bx, b[1] + by, b[2] + bz, 1, 1, color, opacity, kind, x, y);
        this._vertex(a[0] + ax, a[1] + ay, a[2] + az, -1, 1, color, opacity, kind, x, y);
    }

    // ================================================================ GPU

    _makeBuffer(gl) {
        const vao = gl.createVertexArray(), buffer = gl.createBuffer(), stride = ActionParticles.FLOATS_PER_VERTEX * 4;
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, this.vertices.byteLength, gl.DYNAMIC_DRAW);
        [[0, 3, 0], [1, 2, 3], [2, 4, 5], [3, 4, 9]].forEach(([location, size, offset]) => {
            gl.enableVertexAttribArray(location);
            gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride, offset * 4);
        });
        return { gl, vao, buffer };
    }

    static _program(gl) {
        const known = ActionParticles._programs.get(gl);
        if (known && known.version === ActionParticles._kindsVersion) return known;
        if (known) gl.deleteProgram(known.program);
        const program = gl.createProgram();
        for (const [type, source] of [[gl.VERTEX_SHADER, ActionParticles._vertexShader()], [gl.FRAGMENT_SHADER, ActionParticles._fragmentShader()]]) {
            const shader = gl.createShader(type);
            gl.shaderSource(shader, source);
            gl.compileShader(shader);
            if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error("ActionParticles shader (a kind's glsl, most likely): " + gl.getShaderInfoLog(shader));
            gl.attachShader(program, shader);
            gl.deleteShader(shader);
        }
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error("ActionParticles link: " + gl.getProgramInfoLog(program));
        const uniforms = {};
        for (const name of ["uViewProjection", "uTime", "uAmbient", "uDisplay", "uLogDepth", "uHasDepth", "uDepth", "uSize", "uNearFar", "uFar"]) uniforms[name] = gl.getUniformLocation(program, name);
        const made = { program, uniforms, version: ActionParticles._kindsVersion };
        ActionParticles._programs.set(gl, made);
        return made;
    }

    static _vertexShader() {
        return `#version 300 es
        layout(location = 0) in vec3 aPosition;
        layout(location = 1) in vec2 aUv;
        layout(location = 2) in vec4 aTint;
        layout(location = 3) in vec4 aKind;
        uniform mat4 uViewProjection;
        out vec2 uv;
        out vec4 tint;
        flat out float vKind;
        out vec2 x;
        out float vDepth;           // metres in front of the camera
        void main() {
            uv = aUv; tint = aTint; vKind = aKind.x; x = aKind.yz;
            gl_Position = uViewProjection * vec4(aPosition, 1.0);
            vDepth = gl_Position.w;
        }`;
    }

    static _fragmentShader() {
        const kinds = Object.values(ActionParticles.kinds), number = (n) => (Number.isInteger(n) ? n + ".0" : String(n));
        const soft = kinds.map((k) => `kind == ${k.id} ? ${number(k.softness)} : `).join("");
        const paint = kinds.map((k) => `if (kind == ${k.id}) { ${k.glsl} }`).join("\n            else ");
        return `#version 300 es
        precision highp float;
        in vec2 uv;
        in vec4 tint;
        flat in float vKind;
        in vec2 x;
        in float vDepth;
        out vec4 fragColor;
        uniform float uTime;
        uniform vec3 uAmbient;
        uniform bool uDisplay, uLogDepth, uHasDepth;
        uniform sampler2D uDepth;
        uniform vec2 uSize, uNearFar;
        uniform float uFar;             // the camera's far: what logarithmic depth is measured against
        #define time uTime
        ${ActionParticles.HELPERS_GLSL}
        // For a screen with no bloom behind it. Adding up light of any brightness there bleaches everything to white, so:
        // each colour is squeezed under 1 by itself (orange runs through yellow to white as it gets hotter), and bright
        // light also hides what is behind it, so many layers settle on their colour instead of climbing past it.
        void toDisplay(inout vec3 light, inout float cover) {
            float peak = max(light.r, max(light.g, light.b));
            if (peak < 1e-5) return;
            if (cover > 0.0 && peak <= cover * 1.5) {       // smoke and the like: a lit surface, seen through its own cover
                light = pow(light / cover, vec3(1.0 / 2.2)) * cover;
                return;
            }
            light = 1.0 - exp(-light * 0.6);
            cover = max(cover, max(light.r, max(light.g, light.b)) * 0.88);
        }
        void main() {
            int kind = int(vKind + 0.5);
            float r = length(uv);
            float fade = smoothstep(0.1, 0.5, vDepth);                  // not in the camera's face
            if (uHasDepth) {
                float z = texture(uDepth, gl_FragCoord.xy / uSize).r;
                float scene = uNearFar.y == 0.0 ? exp2(z * log2(uFar + 1.0)) - 1.0 : 2.0 * uNearFar.x * uNearFar.y / (uNearFar.y + uNearFar.x - (z * 2.0 - 1.0) * (uNearFar.y - uNearFar.x));
                float behind = scene - vDepth;
                if (behind < 0.0) discard;
                float softness = ${soft}0.02;
                fade = clamp(behind / softness, 0.0, 1.0) * fade;
            }
            gl_FragDepth = uLogDepth ? log2(1.0 + vDepth) / log2(uFar + 1.0) : gl_FragCoord.z;

            vec3 light = tint.rgb;
            float cover = 0.0;
            bool ownFade = false;
            float coverFade = fade;
            ${paint}
            light = max(light, 0.0) * (ownFade ? 1.0 : tint.a) * fade;
            cover *= coverFade;
            if (uDisplay) toDisplay(light, cover);
            fragColor = vec4(light, cover);
        }`;
    }

    static HELPERS_GLSL = `
        float hash21(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
        float hash31(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
        vec3 hash33(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.xxy + p.yxx) * p.zyx); }
        float valueNoise(vec3 p) {
            vec3 i = floor(p), f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            return mix(mix(mix(hash31(i), hash31(i + vec3(1, 0, 0)), f.x), mix(hash31(i + vec3(0, 1, 0)), hash31(i + vec3(1, 1, 0)), f.x), f.y),
                       mix(mix(hash31(i + vec3(0, 0, 1)), hash31(i + vec3(1, 0, 1)), f.x), mix(hash31(i + vec3(0, 1, 1)), hash31(i + vec3(1, 1, 1)), f.x), f.y), f.z);
        }
        float valueNoise2(vec2 p) {
            vec2 i = floor(p), f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            return mix(mix(hash21(i), hash21(i + vec2(1, 0)), f.x), mix(hash21(i + vec2(0, 1)), hash21(i + vec2(1, 1)), f.x), f.y);
        }
        float fbm(vec3 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += valueNoise(p) * a; p = p * 2.03 + 7.1; a *= 0.5; } return s; }
        float fbm2(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { s += valueNoise2(p) * a; p = mat2(1.6, 1.2, -1.2, 1.6) * p + 3.7; a *= 0.5; } return s; }
        // distance to the nearest point, to the second nearest, and the nearest one's number: y - x is 0 on the borders between cells
        vec3 voronoi(vec3 p) {
            vec3 i = floor(p), f = fract(p);
            float a = 9.0, b = 9.0, id = 0.0;
            for (int z = -1; z < 2; z++) for (int y = -1; y < 2; y++) for (int x = -1; x < 2; x++) {
                vec3 g = vec3(x, y, z), o = hash33(i + g), r = g + o * 0.85 - f;
                float d = dot(r, r);
                if (d < a) { b = a; a = d; id = o.x; } else if (d < b) b = d;
            }
            return vec3(sqrt(a), sqrt(b), id);
        }
        float segment(vec2 p, vec2 a, vec2 b) { vec2 q = p - a, d = b - a; return length(q - d * clamp(dot(q, d) / dot(d, d), 0.0, 1.0)); }     // distance to a line from a to b
        float stroke(float d, float w) { return smoothstep(w, w * 0.25, abs(d)) + 0.28 * exp(-abs(d) / (w * 3.5)); }                            // a glowing line of that width
    `;

    // ================================================================ small maths, on plain [x, y, z]

    static _array(v) { return Array.isArray(v) ? v : [v.x, v.y, v.z]; }

    static _normalize(v, fallback = [0, 1, 0]) {
        const l = Math.hypot(v[0], v[1], v[2]);
        return l > 1e-9 ? [v[0] / l, v[1] / l, v[2] / l] : fallback.slice();
    }

    static _cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }

    // the part of v at right angles to unit n
    static _squareTo(v, n) {
        const d = v[0] * n[0] + v[1] * n[1] + v[2] * n[2];
        return ActionParticles._normalize([v[0] - n[0] * d, v[1] - n[1] * d, v[2] - n[2] * d], Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]);
    }

    static _smoothstep(a, b, x) { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); }

    static _colorNow(p, u) {
        const a = p.color, b = p.colorEnd;
        return b ? [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u] : a;
    }

    static _dropDead(list) {
        let alive = 0;
        for (const e of list) if (e.age < e.life) list[alive++] = e;
        list.length = alive;
    }

    _between(v) { return Array.isArray(v) ? v[0] + (v[1] - v[0]) * this.random() : v; }

    // Split a line in two again and again, each time pushing the middle aside
    _jaggedLine(a, b, detail, jagged) {
        let points = [a, b];
        for (let k = 0; k < detail; k++) {
            const next = [points[0]];
            for (let i = 0; i < points.length - 1; i++) {
                const p = points[i], q = points[i + 1], at = 0.35 + this.random() * 0.3;
                const aside = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) * jagged;
                const middle = [p[0] + (q[0] - p[0]) * at, p[1] + (q[1] - p[1]) * at, p[2] + (q[2] - p[2]) * at];
                for (let j = 0; j < 3; j++) middle[j] += (this.random() - 0.5) * aside;
                next.push(middle, q);
            }
            points = next;
        }
        return points;
    }

    // A smooth curve through all of `points`, u 0..1 (Catmull-Rom)
    static _spline(points, u) {
        const n = points.length - 1, f = Math.max(0, Math.min(1, u)) * n, i = Math.min(n - 1, Math.floor(f)), t = f - i;
        const a = points[Math.max(0, i - 1)], b = points[i], c = points[i + 1], d = points[Math.min(n, i + 2)];
        return [0, 1, 2].map((k) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t));
    }

    static _seededRandom(seed) {
        let s = (seed * 2654435761) >>> 0 || 1;
        return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
    }

    // Value noise, -1..1
    static _noise(x, y, z) {
        const hash = (a, b, c) => {
            let q = Math.imul(a, 374761393) + Math.imul(b, 668265263) + Math.imul(c, 1440662683);
            q = Math.imul(q ^ (q >>> 13), 1274126177);
            return ((q ^ (q >>> 16)) >>> 0) / 4294967296;
        };
        const a = Math.floor(x), b = Math.floor(y), c = Math.floor(z), smooth = (t) => t * t * (3 - 2 * t), mix = (p, q, t) => p + (q - p) * t;
        const u = smooth(x - a), v = smooth(y - b), w = smooth(z - c);
        return mix(mix(mix(hash(a, b, c), hash(a + 1, b, c), u), mix(hash(a, b + 1, c), hash(a + 1, b + 1, c), u), v),
                   mix(mix(hash(a, b, c + 1), hash(a + 1, b, c + 1), u), mix(hash(a, b + 1, c + 1), hash(a + 1, b + 1, c + 1), u), v), w) * 2 - 1;
    }
}

// ================================================================ the kinds it comes with

// a soft ball of light
ActionParticles.defineKind("glow", { softness: 0.35, glsl: `light *= max(exp(-r * r * 5.0) - 0.0067, 0.0);` });

// a streak, bright at its head
ActionParticles.defineKind("spark", { streak: true, glsl: `float l = uv.x * 0.5 + 0.5; light *= pow(l, 1.6) * smoothstep(1.0, 0.1, abs(uv.y)) * 1.6;` });

// a puff that hides what is behind it, lit by uAmbient. (Smoke and only smoke: x.x is its random number, x.y its age)
ActionParticles.defineKind("smoke", { softness: 0.7, sorted: true, glsl: `
    float n = fbm(vec3(uv * 1.3 + x.x * 30.0, time * 0.25 + x.x * 9.0));
    cover = smoothstep(1.0, 0.15, r + (n - 0.5) * 1.1) * tint.a * 0.75;
    light = (tint.rgb * (0.45 + 0.8 * n) + uAmbient * 0.35 * (uv.y * 0.4 + 0.6)) * cover;
    ownFade = true;` });

// the ribbon behind a blade: uv.x runs back along it, uv.y from its first end to its second
ActionParticles.defineKind("trail", { glsl: `
    float n = fbm2(vec2(uv.x * 5.0 - time * 3.0, uv.y * 7.0)), e = pow(uv.y, 2.4), edge = smoothstep(0.86, 0.98, uv.y) * 2.2;
    light *= (e * (0.35 + n) + edge) * pow(1.0 - uv.x, 1.5) * 1.35;
    light += vec3(1.0) * edge * pow(1.0 - uv.x, 5.0) * dot(tint.rgb, vec3(0.12));` });

ActionParticles.defineKind("bolt", { glsl: `
    float d = abs(uv.y);
    light = light * (exp(-d * 6.0) * 0.5) + (light * 0.5 + dot(light, vec3(0.2))) * smoothstep(0.22, 0.05, d) * 1.7;
    light *= smoothstep(1.0, 0.7, d);` });

// a white-hot core in a boiling skin. x.x: strength, x.y: length
ActionParticles.defineKind("beam", { glsl: `
    float l = (uv.x * 0.5 + 0.5) * x.y, d = abs(uv.y);
    float n = fbm(vec3(l * 0.55 - time * 16.0, uv.y * 2.4, time * 3.0)), n2 = valueNoise(vec3(l * 2.2 - time * 34.0, uv.y * 7.0, time * 6.0)), w = d + (n - 0.5) * 0.34;
    float core = smoothstep(0.34, 0.12, w), body = smoothstep(0.8, 0.25, w), halo = pow(max(0.0, 1.0 - d), 2.4);
    light = light * (halo * 0.3 + body * (0.45 + 1.1 * n2)) + (light * 0.4 + vec3(dot(light, vec3(0.3)))) * core * 1.7;
    light *= smoothstep(0.0, 0.04 * x.y + 0.3, l + 0.15) * x.x;` });

// a shockwave
ActionParticles.defineKind("ring", { glsl: `
    float n = fbm2(vec2(atan(uv.y, uv.x) * 4.0, x.x * 3.0 + x.y * 9.0)), w = 0.04 + 0.10 * x.x, e = r - 0.86 + (n - 0.5) * 0.12;
    light *= (smoothstep(w, 0.0, abs(e)) * 1.3 + smoothstep(0.0, -0.6, e) * 0.12 * smoothstep(0.2, 0.8, r)) * step(r, 1.0);` });

// a splinter
ActionParticles.defineKind("shard", { glsl: `float d = max(abs(uv.x) * 1.7 + abs(uv.y) * 0.8 - 0.55, abs(uv.y) - 0.85); light *= smoothstep(0.05, -0.1, d) * (0.7 + 0.5 * uv.y);` });

ActionParticles.defineKind("rain", { glsl: `light *= smoothstep(1.0, 0.0, abs(uv.y)) * (uv.x * 0.5 + 0.5) * 0.5;` });

// a long thin glint with a hot middle
ActionParticles.defineKind("flare", { glsl: `light *= pow(max(0.0, 1.0 - abs(uv.x)), 3.0) * exp(-abs(uv.y) * 42.0) * 2.0 + exp(-r * r * 40.0);` });

// a small point that flickers
ActionParticles.defineKind("ember", { glsl: `light *= smoothstep(1.0, 0.2, r) * (0.55 + 0.45 * sin(time * 22.0 + x.y * 60.0)) * 1.5;` });
