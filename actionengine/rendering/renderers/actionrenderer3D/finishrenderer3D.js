//actionengine/rendering/renderers/actionrenderer3D/finishrenderer3D.js

/**
 * FinishRenderer3D — finishes the picture: the scene is drawn with its real brightness, everything a camera and a film lab
 * would do is done to it, and only then is it brought into what a screen can show.
 *
 *     renderer3D.finish = { bloom: 0.5, depthOfField: { focus: 6 }, vignette: 0.3 };      // on, with these
 *     renderer3D.finish = null;                                                           // off (the default): everything as it was
 *
 * Every part is off unless it is asked for, and may be changed from frame to frame. In the order they happen:
 *
 *   reflections   true, or { ripple = 0, ... }: shiny surfaces mirror what is on the screen (what is not on it, they
 *                 can't: there they show the sky, as always). ripple 0..1: uneven, like a wet street. See REFLECTIONS below
 *   (particles)   render({ particles }) is drawn here, over the reflections
 *   depthOfField  { focus, strength = 1 }: sharp at `focus` metres from the camera, soft before and behind it
 *   radialBlur    { amount, center = [0.5, 0.5] }: everything streaks out from a point (0..1 across the picture, y up)
 *   fringe        colours come apart towards the corners, like a cheap lens. 0.6 is a little
 *   bloom         how much glow is added
 *     threshold   [from, full]: how bright something must be to glow. Default [3, 6.5]: brighter than a white wall in the
 *                 sun, so lit surfaces and sprites don't glow; particles, the sun and strong emissive colours do
 *     spread      0..1, how far the glow reaches. Default 0.85
 *   exposure, tint    brightness and colour of the light, on top of the lighting profile's exposure
 *   flash         [r, g, b, amount]: the picture turns into this light
 *   saturation, contrast    1: as it is        lift    [r, g, b] added to the dark parts
 *   vignette      dark corners        grain    film grain, 0.03 is a little
 *   passes        [ ... ]: effects of your own. See PASSES below
 *
 *   samples       smoothing of edges (MSAA). Default 4
 *   time          seconds, for the grain and the ripples. Default: the renderer's own
 *   toneCurve     GLSL, `vec3 toneCurve(vec3 light) { ... }`: instead of the lighting profile's tone mapping
 *   linearDepth   true: the object shader is a variant of the game's own that writes ordinary depth, not the engine's logarithmic kind
 *
 * PASSES. A pass is a function that says what each point of the picture becomes:
 *
 *     const wobble = {
 *         glsl: `vec3 effect(vec2 uv) { return picture(uv + vec2(sin(uv.y * 30.0 + time * 3.0) * size, 0.0)); }`,
 *         uniforms: { size: 0.004 }                       // yours: numbers and [x, y], [x, y, z], [x, y, z, w]; change them any time
 *     };
 *     renderer3D.finish = { bloom: 0.5, passes: [wobble] };
 *
 *   It may use  picture(uv)     the picture as it is so far
 *               time, pixel     seconds; the size of a pixel in uv
 *               viewDepth(uv)   metres to what is there (over 4990: the sky)        worldAt(uv, depth)   where that is in the world
 *   stage: "light"  (the default) before depth of field and bloom: real light, may be over 1, and what you make bright glows
 *          "screen" after everything: the colours the screen shows, 0..1. For pixels, scan lines, a comic look
 *   They run in the order given. Each is compiled once, by its glsl: change uniforms, not the text.
 *
 * REFLECTIONS. The object shader says how much of a mirror each surface is in the picture's alpha (its reflectance, fading
 * out as it gets rough). What is found in the mirror takes the place of the sky it showed there. Two things to know: an
 * opaque mesh with a `transmission` material is drawn solid while they are on; and curved surfaces mirror in facets.
 * A game with its own object shader writes that alpha itself, and may bring its own mixing:
 *     reflections: { glsl, uniforms: { name: number | [x, y] | [x, y, z] } }
 *   where glsl has   vec3 mirrorNormal(vec3 position, vec3 normal, float mirror)
 *                    vec3 reflectInto(vec3 color, vec3 seen, float found, float mirror, vec3 normal, vec3 view, vec3 mirrored)
 *
 * Normally each shader squeezes its colours for the screen as it draws (exposure, ACES, gamma). A white wall and an
 * explosion are then both just white, and nothing can tell which one should glow. While finishing, shaders write linear
 * light instead (`uFinishing`) and this does the squeezing once, at the end, with the same exposure and tone mapping from
 * the lighting profile. Without bloom a solid scene looks the same either way. See-through things blend as light rather
 * than as screen colours, which is closer to the real thing and slightly different.
 *
 * Shaders that only know screen colours (sprites, water, lines) turn them back into light with DISPLAY_GLSL.
 */
class FinishRenderer3D {
    static BLOOM_LEVELS = 6;

    /**
     * For a shader that makes screen colours: `color = toOutput(color)`. Outside finishing it changes nothing. While
     * finishing it gives the light that the finish will turn back into that colour (white a hair short of full, or it
     * would have to be brighter than anything in the scene). Needs FinishRenderer3D.setUniforms after useProgram.
     */
    static DISPLAY_GLSL = `
        uniform bool uFinishing, uFinishTonemap;
        uniform float uFinishExposure;
        vec3 toOutput(vec3 c) {
            if (!uFinishing) return c;
            vec3 y = pow(clamp(c, 0.0, 1.0), vec3(2.2));
            if (uFinishTonemap) {       // ACES backwards
                y = min(y, 0.95);
                vec3 a = 2.43 * y - 2.51, b = 0.59 * y - 0.03, d = 0.14 * y;
                y = (-b - sqrt(max(b * b - 4.0 * a * d, 0.0))) / (2.0 * a);
            }
            return y / max(uFinishExposure, 1e-4);
        }`;

    // The same for one colour, on the CPU (the clear colour)
    static toLight(color, exposure, tonemap) {
        return color.map((c) => {
            let y = Math.max(0, Math.min(1, c)) ** 2.2;
            if (tonemap) {
                y = Math.min(y, 0.95);
                const a = 2.43 * y - 2.51, b = 0.59 * y - 0.03, d = 0.14 * y;
                y = (-b - Math.sqrt(Math.max(b * b - 4 * a * d, 0))) / (2 * a);
            }
            return y / Math.max(exposure, 1e-4);
        });
    }

    constructor(gl, glStateManager, lightManager) {
        this.gl = gl;
        this.glStateManager = glStateManager;
        this.lightManager = lightManager;
        this.active = false;            // between begin() and end()
        this._uniforms = new WeakMap(); // program -> its finishing uniforms
        this._targets = null;
        this._impossible = false;
        this._reflecting = new Map();   // glsl -> program
        this._tones = new Map();        // tone curve -> the last program
        this._passes = new Map();       // glsl -> program
    }

    get exposure() { const e = this.lightManager.constants.EXPOSURE; return e === undefined ? 1 : e.value; }
    get tonemap() { return !!this.lightManager.constants.TONEMAP; }

    /** Tell a program (in use) whether it is drawing for the finish. */
    setUniforms(program) {
        const gl = this.gl;
        let u = this._uniforms.get(program);
        if (!u) {
            u = { on: gl.getUniformLocation(program, "uFinishing"), exposure: gl.getUniformLocation(program, "uFinishExposure"), tonemap: gl.getUniformLocation(program, "uFinishTonemap") };
            this._uniforms.set(program, u);
        }
        if (u.on) gl.uniform1i(u.on, this.active ? 1 : 0);
        if (u.exposure) gl.uniform1f(u.exposure, this.exposure);
        if (u.tonemap) gl.uniform1i(u.tonemap, this.tonemap ? 1 : 0);
    }

    /** Solid things say how much of a mirror they are in their alpha; see-through ones need it for themselves. */
    setSolid(program, solid) {
        const u = this._uniforms.get(program);
        if (!u) return;
        if (u.solid === undefined) u.solid = this.gl.getUniformLocation(program, "uSolidPass");
        if (u.solid) this.gl.uniform1i(u.solid, solid && this.active && this.reflecting ? 1 : 0);
    }

    /** Can this context do it? (It needs to draw into floating-point targets.) */
    available() {
        if (this._impossible) return false;
        if (this._checked) return true;
        const gl = this.gl;
        if (!gl.getExtension("EXT_color_buffer_float") && !gl.getExtension("EXT_color_buffer_half_float")) {
            console.warn("[FinishRenderer3D] no floating-point targets here: the picture is drawn without a finish");
            this._impossible = true;
            return false;
        }
        return (this._checked = true);
    }

    /** Start a frame: what to draw the scene into. */
    begin(options, camera = null) {
        this.options = options;
        this.near = ActionCamera.nearOf(camera);
        this.far = ActionCamera.farOf(camera);
        this._makeTargets(options.samples === undefined ? 4 : options.samples);
        this.active = true;
        this.reflecting = !!options.reflections;
        this.hasFront = false;
        this._gm(true);
        return this._targets.scene;
    }

    // The picture's alpha carries how much of a mirror each surface is: nothing blended over it may add to that, only cover it up
    _gm(on) {
        const gm = this.glStateManager;
        gm.alphaIsMirror = on;
        gm.solidIsSolid = on && this.reflecting;
        gm.forgetBlendFunc();
    }

    /** The scene's depth so far, as a texture. Leaves the scene bound. */
    copyDepth() {
        const T = this._targets;
        this._blit(T.scene, T.resolved.framebuffer, this.gl.DEPTH_BUFFER_BIT);
        this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, T.scene);
        return this._sceneDepth();
    }

    _sceneDepth() {
        const T = this._targets;
        return { texture: T.depth, unit: this.glStateManager.getTextureUnit("finishDepth"), width: T.width, height: T.height, near: this.near, far: this.far, log: !this.options.linearDepth };
    }

    /** A viewmodel is about to be drawn on top with a depth buffer of its own: keep the world's. */
    keepWorldDepth() {
        this.copyDepth();
        this.hasFront = true;
    }

    _blit(from, to, what) {
        const gl = this.gl, T = this._targets;
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, from);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, to);
        gl.blitFramebuffer(0, 0, T.width, T.height, 0, 0, T.width, T.height, what, gl.NEAREST);
    }

    /**
     * The scene is drawn: finish it into `output` (a framebuffer, or null for the canvas).
     * @param {Object} frame - { view (ActionParticles.viewOf), tan: [x, y] half the picture's width and height at 1 m, particles, time }
     */
    end(output, frame) {
        const gl = this.gl, T = this._targets, o = this.options, gm = this.glStateManager;
        this.active = false;
        this._gm(false);
        const unitWas = gl.getParameter(gl.ACTIVE_TEXTURE), color = gm.getTextureUnit("finishColor"), glow = gm.getTextureUnit("finishBloom"), blur = gm.getTextureUnit("finishBlur");
        this.frame = frame;
        this.time = o.time === undefined ? frame.time : o.time;

        this._blit(T.scene, T.resolved.framebuffer, this.hasFront ? gl.COLOR_BUFFER_BIT : gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        if (this.hasFront) this._blit(T.scene, this._frontTarget().framebuffer, gl.DEPTH_BUFFER_BIT);

        gm.setupState("finish");
        gl.bindVertexArray(this._vao);
        let picture = T.resolved;
        if (o.reflections) picture = this._reflect(color);

        if (frame.particles && frame.particles.length) {
            // (into the colour alone: they read the depth)
            gl.bindFramebuffer(gl.FRAMEBUFFER, picture.colorOnly || picture.framebuffer);
            gl.viewport(0, 0, T.width, T.height);
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
            for (const p of frame.particles) p.draw(gl, frame.view, { display: false, logDepth: false, sceneDepth: this._sceneDepth() });
            gl.disable(gl.BLEND);
            gl.bindVertexArray(this._vao);
        }

        const passes = o.passes || [], ofLight = passes.filter((p) => p.stage !== "screen"), ofScreen = passes.filter((p) => p.stage === "screen");
        for (const p of ofLight) picture = this._pass(p, picture, null, color);

        const dof = o.depthOfField, soft = dof && dof.focus > 0 && dof.strength !== 0;
        if (soft) this._depthOfField(color, picture, dof);
        const bloom = o.bloom || 0;
        if (bloom > 0) this._bloom(color, picture, o);

        // the last pass: everything that is done to a pixel by itself, or nearly
        const P = this._lastProgram(o.toneCurve), radial = o.radialBlur || {}, one = [1, 1, 1], none = [0, 0, 0];
        const shown = ofScreen.length ? this._spare(picture) : null;
        gl.bindFramebuffer(gl.FRAMEBUFFER, shown ? shown.framebuffer : output);
        gl.viewport(0, 0, T.width, T.height);
        gl.useProgram(P.program);
        this._bind(color, picture.texture);
        this._bind(glow, T.bloom[0].texture);
        this._bind(blur, soft ? T.blurred.texture : null);
        gl.uniform1i(P.uScene, color);
        gl.uniform1i(P.uGlow, glow);
        gl.uniform1i(P.uBlurred, blur);
        gl.uniform1i(P.uSoft, soft ? 1 : 0);
        gl.uniform1f(P.uBloom, bloom);
        gl.uniform1f(P.uProfileExposure, this.exposure);
        gl.uniform1i(P.uTonemap, this.tonemap ? 1 : 0);
        gl.uniform3fv(P.uTint, (o.tint || one).map((c) => c * (o.exposure === undefined ? 1 : o.exposure)));
        gl.uniform4fv(P.uFlash, o.flash || [0, 0, 0, 0]);
        gl.uniform3f(P.uRadial, radial.amount || 0, ...(radial.center || [0.5, 0.5]));
        gl.uniform1f(P.uFringe, o.fringe || 0);
        gl.uniform2f(P.uGrade, o.saturation === undefined ? 1 : o.saturation, o.contrast === undefined ? 1 : o.contrast);
        gl.uniform3fv(P.uLift, o.lift || none);
        gl.uniform1f(P.uVignette, o.vignette || 0);
        gl.uniform1f(P.uGrain, o.grain || 0);
        gl.uniform1f(P.uTime, this.time || 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        ofScreen.reduce((from, p, i) => this._pass(p, from, i === ofScreen.length - 1 ? { framebuffer: output } : null, color), shown);

        // nothing of ours may stay bound where the next frame draws into it
        for (const unit of [color, glow, blur, gm.getTextureUnit("finishDepth"), gm.getTextureUnit("finishFront")]) this._bind(unit, null);
        gl.activeTexture(unitWas);
        gl.bindVertexArray(null);
        gm.forgetBlendFunc();
        gm.setupState("object");        // (depth writes on again: the next clear needs them)
    }

    /** The frame went wrong: leave things as if it had never begun. */
    cancel() {
        this.active = false;
        this._gm(false);
    }

    // What every pass that looks at the scene's depth needs (SCENE_GLSL)
    _sceneUniforms(P) {
        const gl = this.gl, { view, tan } = this.frame, gm = this.glStateManager, depth = gm.getTextureUnit("finishDepth"), front = gm.getTextureUnit("finishFront");
        this._bind(depth, this._targets.depth);
        this._bind(front, this.hasFront ? this._frontTarget().depth : null);
        gl.uniform1i(P.uDepth, depth);
        gl.uniform1i(P.uFront, front);
        gl.uniform1i(P.uHasFront, this.hasFront ? 1 : 0);
        gl.uniform1i(P.uLogDepth, this.options.linearDepth ? 0 : 1);
        gl.uniform3fv(P.uEye, view.position);
        gl.uniform3fv(P.uForward, view.forward);
        gl.uniform3fv(P.uRight, view.right);
        gl.uniform3fv(P.uUp, view.up);
        gl.uniform2fv(P.uTan, tan);
        gl.uniform2f(P.uPlanes, this.near, this.far);
    }

    _reflect(unit) {
        const gl = this.gl, T = this._targets, o = this.options.reflections === true ? {} : this.options.reflections, glsl = o.glsl || FinishRenderer3D.REFLECT_GLSL;
        let P = this._reflecting.get(glsl);
        if (!P) {
            P = this._make(FinishRenderer3D._reflectShader(glsl), ["uScene", "uViewProjection", "uRipple", "uTime", ...FinishRenderer3D.SCENE_UNIFORMS, ...Object.keys(o.uniforms || {})]);
            this._reflecting.set(glsl, P);
        }
        const to = T.mirrored || (T.mirrored = this._colorTarget(T.width, T.height));
        gl.bindFramebuffer(gl.FRAMEBUFFER, to.framebuffer);
        gl.viewport(0, 0, T.width, T.height);
        gl.useProgram(P.program);
        this._bind(unit, T.resolved.texture);
        gl.uniform1i(P.uScene, unit);
        gl.uniformMatrix4fv(P.uViewProjection, false, this.frame.view.viewProjection);
        gl.uniform1f(P.uRipple, o.ripple || 0);
        gl.uniform1f(P.uTime, this.time || 0);
        this._sceneUniforms(P);
        this._own(P, o.uniforms);
        if (!o.glsl) SkyRenderer3D.setUniforms(gl, P.program, SkyRenderer3D.resolve(this.lightManager.constants));
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        return to;
    }

    // uniforms of the game's own
    _own(P, uniforms) {
        const gl = this.gl;
        for (const name in uniforms) {
            const v = uniforms[name];
            if (typeof v === "number") gl.uniform1f(P[name], v);
            else gl["uniform" + v.length + "fv"](P[name], v);
        }
    }

    // One of two pictures to work in: the one that isn't being read
    _spare(busy) {
        const T = this._targets, S = T.spare || (T.spare = [null, null]), i = S[0] && busy === S[0] ? 1 : 0;
        return S[i] || (S[i] = this._colorTarget(T.width, T.height));
    }

    // An effect of the game's own: from one picture to another
    _pass(pass, from, to, unit) {
        const gl = this.gl, T = this._targets, uniforms = pass.uniforms || {};
        let P = this._passes.get(pass.glsl);
        if (!P) {
            const type = (v) => typeof v === "number" ? "float" : "vec" + v.length;
            const own = Object.keys(uniforms).map((n) => `uniform ${type(uniforms[n])} ${n};`).join("\n");
            P = this._make(FinishRenderer3D.SCENE_GLSL + `
                uniform sampler2D uScene;
                uniform float uTime;
                #define time uTime
                #define pixel (1.0 / vec2(textureSize(uScene, 0)))
                vec3 picture(vec2 q) { return max(texture(uScene, q).rgb, 0.0); }
                ${own}
                ${pass.glsl}
                void main() { fragColor = vec4(effect(uv), 1.0); }`, ["uScene", "uTime", ...FinishRenderer3D.SCENE_UNIFORMS, ...Object.keys(uniforms)]);
            this._passes.set(pass.glsl, P);
        }
        to = to || this._spare(from);
        gl.bindFramebuffer(gl.FRAMEBUFFER, to.framebuffer);
        gl.viewport(0, 0, T.width, T.height);
        gl.useProgram(P.program);
        this._bind(unit, from.texture);
        gl.uniform1i(P.uScene, unit);
        gl.uniform1f(P.uTime, this.time || 0);
        this._sceneUniforms(P);
        this._own(P, uniforms);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        return to;
    }

    _depthOfField(unit, picture, dof) {
        const gl = this.gl, T = this._targets, P = this._depthProgram || (this._depthProgram = this._make(FinishRenderer3D._depthShader(), ["uScene", "uFocus", "uAspect", ...FinishRenderer3D.SCENE_UNIFORMS]));
        const to = T.blurred || (T.blurred = this._colorTarget(T.width >> 1, T.height >> 1));
        gl.bindFramebuffer(gl.FRAMEBUFFER, to.framebuffer);
        gl.viewport(0, 0, to.width, to.height);
        gl.useProgram(P.program);
        this._bind(unit, picture.texture);
        gl.uniform1i(P.uScene, unit);
        gl.uniform2f(P.uFocus, dof.focus, dof.strength === undefined ? 1 : dof.strength);
        gl.uniform1f(P.uAspect, T.width / T.height);
        this._sceneUniforms(P);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // Halve the picture again and again, keeping only what glows; then add the small ones back up, each a wider, softer glow
    _bloom(unit, picture, o) {
        const gl = this.gl, T = this._targets, [from, full] = o.threshold || [3, 6.5], levels = T.bloom;
        const down = this._down || (this._down = this._make(FinishRenderer3D._downShader(), ["uSource", "uTexel", "uThreshold", "uExposure"]));
        const up = this._up || (this._up = this._make(FinishRenderer3D._upShader(), ["uSource", "uTexel", "uAmount"]));
        gl.useProgram(down.program);
        gl.uniform1i(down.uSource, unit);
        gl.uniform1f(down.uExposure, this.exposure);
        let source = picture;
        levels.forEach((level, i) => {
            gl.bindFramebuffer(gl.FRAMEBUFFER, level.framebuffer);
            gl.viewport(0, 0, level.width, level.height);
            this._bind(unit, source.texture);
            gl.uniform2f(down.uTexel, 1 / source.width, 1 / source.height);
            gl.uniform3f(down.uThreshold, i === 0 ? 1 : 0, from, Math.max(full, from + 1e-3));
            gl.drawArrays(gl.TRIANGLES, 0, 3);
            source = level;
        });

        gl.useProgram(up.program);
        gl.uniform1i(up.uSource, unit);
        gl.uniform1f(up.uAmount, o.spread === undefined ? 0.85 : o.spread);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE);
        for (let i = levels.length - 1; i > 0; i--) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, levels[i - 1].framebuffer);
            gl.viewport(0, 0, levels[i - 1].width, levels[i - 1].height);
            this._bind(unit, levels[i].texture);
            gl.uniform2f(up.uTexel, 1 / levels[i].width, 1 / levels[i].height);
            gl.drawArrays(gl.TRIANGLES, 0, 3);
        }
        gl.disable(gl.BLEND);
    }

    _bind(unit, texture) {
        this.gl.activeTexture(this.gl.TEXTURE0 + unit);
        this.gl.bindTexture(this.gl.TEXTURE_2D, texture);
    }

    _makeTargets(samples) {
        const gl = this.gl, width = gl.drawingBufferWidth, height = gl.drawingBufferHeight, T = this._targets;
        if (T && T.width === width && T.height === height && T.samples === samples) return;
        if (T) this._freeTargets();
        const unitWas = gl.getParameter(gl.ACTIVE_TEXTURE);
        gl.activeTexture(gl.TEXTURE0 + this.glStateManager.getTextureUnit("finishColor"));

        // what the scene is drawn into: many samples a pixel. (Depth in the format a canvas has, for the see-through pass)
        const scene = gl.createFramebuffer(), buffers = [], many = Math.min(samples, gl.getParameter(gl.MAX_SAMPLES));
        gl.bindFramebuffer(gl.FRAMEBUFFER, scene);
        for (const [format, attachment] of [[gl.RGBA16F, gl.COLOR_ATTACHMENT0], [gl.DEPTH24_STENCIL8, gl.DEPTH_STENCIL_ATTACHMENT]]) {
            const buffer = gl.createRenderbuffer();
            gl.bindRenderbuffer(gl.RENDERBUFFER, buffer);
            gl.renderbufferStorageMultisample(gl.RENDERBUFFER, many, format, width, height);
            gl.framebufferRenderbuffer(gl.FRAMEBUFFER, attachment, gl.RENDERBUFFER, buffer);
            buffers.push(buffer);
        }
        const depth = this._depthTexture(width, height);
        const resolved = this._colorTarget(width, height, depth), bloom = [];
        resolved.colorOnly = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, resolved.colorOnly);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, resolved.texture, 0);
        for (let i = 0, w = width, h = height; i < FinishRenderer3D.BLOOM_LEVELS; i++) {
            w = Math.max(2, w >> 1); h = Math.max(2, h >> 1);
            bloom.push(this._colorTarget(w, h));
        }
        this._targets = { width, height, samples, scene, buffers, depth, resolved, bloom };
        if (!this._vao) this._vao = gl.createVertexArray();
        gl.bindTexture(gl.TEXTURE_2D, null);
        gl.bindRenderbuffer(gl.RENDERBUFFER, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.activeTexture(unitWas);
    }

    // (these leave their texture unbound and the framebuffer they were called with unbound: call them before binding one)
    _texture(w, h, internal, format, type, filter) {
        const gl = this.gl, t = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, null);
        for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, filter);
        for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE);
        gl.bindTexture(gl.TEXTURE_2D, null);
        return t;
    }

    // (DEPTH24_STENCIL8: the format a canvas has, which the see-through pass copies)
    _depthTexture(w, h) { return this._texture(w, h, this.gl.DEPTH24_STENCIL8, this.gl.DEPTH_STENCIL, this.gl.UNSIGNED_INT_24_8, this.gl.NEAREST); }

    _colorTarget(w, h, depth = null) {
        const gl = this.gl, texture = this._texture(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR), framebuffer = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        if (depth) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
        return { texture, framebuffer, width: w, height: h };
    }

    _frontTarget() {
        const gl = this.gl, T = this._targets;
        if (T.front) return T.front;
        const depth = this._depthTexture(T.width, T.height), framebuffer = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
        return (T.front = { depth, framebuffer });
    }

    _freeTargets() {
        const gl = this.gl, T = this._targets;
        gl.deleteFramebuffer(T.scene);
        gl.deleteFramebuffer(T.resolved.colorOnly);
        for (const b of T.buffers) gl.deleteRenderbuffer(b);
        for (const t of [T.depth, T.front && T.front.depth]) if (t) gl.deleteTexture(t);
        if (T.front) gl.deleteFramebuffer(T.front.framebuffer);
        for (const t of [T.resolved, T.mirrored, T.blurred, ...(T.spare || []), ...T.bloom]) if (t) { gl.deleteFramebuffer(t.framebuffer); gl.deleteTexture(t.texture); }
        this._targets = null;
    }

    _make(fragment, names) {
        const gl = this.gl, program = gl.createProgram();
        for (const [type, source] of [[gl.VERTEX_SHADER, FinishRenderer3D.VERTEX_GLSL], [gl.FRAGMENT_SHADER, FinishRenderer3D.HEAD_GLSL + fragment]]) {
            const shader = gl.createShader(type);
            gl.shaderSource(shader, source);
            gl.compileShader(shader);
            if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error("FinishRenderer3D shader: " + gl.getShaderInfoLog(shader));
            gl.attachShader(program, shader);
            gl.deleteShader(shader);
        }
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error("FinishRenderer3D link: " + gl.getProgramInfoLog(program));
        return Object.fromEntries([["program", program], ...names.map((n) => [n, gl.getUniformLocation(program, n)])]);
    }

    _lastProgram(curve) {
        let P = this._tones.get(curve);
        if (!P) {
            P = this._make(FinishRenderer3D._lastShader(curve), ["uScene", "uGlow", "uBlurred", "uSoft", "uBloom", "uProfileExposure", "uTonemap", "uTint", "uFlash", "uRadial", "uFringe", "uGrade", "uLift", "uVignette", "uGrain", "uTime"]);
            this._tones.set(curve, P);
        }
        return P;
    }

    // ================================================================ the shaders
    static VERTEX_GLSL = `#version 300 es
        out vec2 uv;
        void main() {
            vec2 p = vec2(gl_VertexID == 1 ? 2.0 : 0.0, gl_VertexID == 2 ? 2.0 : 0.0);     // one triangle covering the screen
            uv = p;
            gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
        }`;

    static HEAD_GLSL = `#version 300 es
        precision highp float;
        in vec2 uv;
        out vec4 fragColor;
        float hash21(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
        `;

    static SCENE_UNIFORMS = ["uDepth", "uFront", "uHasFront", "uLogDepth", "uPlanes", "uEye", "uForward", "uRight", "uUp", "uTan"];
    static SCENE_GLSL = `
        uniform sampler2D uDepth, uFront;
        uniform bool uHasFront, uLogDepth;
        uniform vec3 uEye, uForward, uRight, uUp;
        uniform vec2 uTan, uPlanes;     // (uPlanes: the camera's near and far)
        #define SKY (uPlanes.y * (uPlanes.y < 10000.0 ? 0.998 : 0.499))       // (what is as far as this is the sky)
        float viewDepth(vec2 q) {       // metres in front of the camera
            float z = texture(uDepth, q).r;
            float n = uPlanes.x, f = uPlanes.y;
            return uLogDepth ? exp2(z * log2(f + 1.0)) - 1.0 : 2.0 * n * f / (f + n - (z * 2.0 - 1.0) * (f - n));
        }
        vec3 worldAt(vec2 q, float d) { vec2 s = q * 2.0 - 1.0; return uEye + (uForward + uRight * s.x * uTan.x + uUp * s.y * uTan.y) * d; }
        bool inFront(vec2 q) { return uHasFront && texture(uFront, q).r < 1.0; }                    // a viewmodel is over it
        `;

    // How the engine's own surfaces take their reflection
    static get REFLECT_GLSL() {
        return SkyRenderer3D.GLSL + `
        float ripples(vec2 p) {
            vec2 i = floor(p), f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            return mix(mix(hash21(i), hash21(i + vec2(1, 0)), f.x), mix(hash21(i + vec2(0, 1)), hash21(i + vec2(1, 1)), f.x), f.y) - 0.5;
        }
        vec3 mirrorNormal(vec3 p, vec3 n, float mirror) {
            if (uRipple <= 0.0) return n;
            vec2 a = p.xz + p.yy * 0.7;
            vec3 r = vec3(ripples(a * 5.0 + uTime * 0.2) + 0.5 * ripples(a * 11.0 - uTime * 0.3), 0.0, ripples(a.yx * 5.0 + 9.0 - uTime * 0.2) + 0.5 * ripples(a.yx * 11.0 + uTime * 0.3));
            float calm = 1.0 - smoothstep(12.0, 45.0, viewDepth(uv));      // (smaller than a pixel out there: it would only sparkle)
            return normalize(n + (r - n * dot(r, n)) * uRipple * 0.25 * calm);
        }
        vec3 reflectInto(vec3 color, vec3 seen, float found, float mirror, vec3 n, vec3 view, vec3 mirrored) {
            // a surface that is mostly mirror (metal) colours what it mirrors
            found *= 1.0 - smoothstep(35.0, 90.0, viewDepth(uv));      // (too far off to tell which way it faces)
            float brightest = max(color.r, max(color.g, color.b));
            vec3 tint = brightest > 1e-4 ? mix(vec3(1.0), color / brightest, smoothstep(0.25, 0.6, mirror) * 0.7) : vec3(1.0);
            return max(color + (min(seen, vec3(16.0)) - skyRadiance(mirrored)) * tint * mirror * found, 0.0);
        }`;
    }

    static _reflectShader(glsl) {
        return FinishRenderer3D.SCENE_GLSL + `
        uniform sampler2D uScene;
        uniform mat4 uViewProjection;
        uniform float uRipple, uTime;
        ${glsl}
        vec3 flatNormal(vec3 p, float d) {                              // from the depth around it, each time from the nearer neighbour
            vec2 t = 1.0 / vec2(textureSize(uDepth, 0));
            float l = viewDepth(uv - vec2(t.x, 0.0)), r = viewDepth(uv + vec2(t.x, 0.0)), b = viewDepth(uv - vec2(0.0, t.y)), a = viewDepth(uv + vec2(0.0, t.y));
            vec3 x = abs(l - d) < abs(r - d) ? p - worldAt(uv - vec2(t.x, 0.0), l) : worldAt(uv + vec2(t.x, 0.0), r) - p;
            vec3 y = abs(b - d) < abs(a - d) ? p - worldAt(uv - vec2(0.0, t.y), b) : worldAt(uv + vec2(0.0, t.y), a) - p;
            return normalize(cross(x, y));
        }
        void main() {
            vec4 c = texture(uScene, uv);
            float d = viewDepth(uv), mirror = c.a;
            if (mirror < 0.02 || d > SKY || inFront(uv)) { fragColor = vec4(c.rgb, 1.0); return; }
            vec3 p = worldAt(uv, d), view = normalize(p - uEye), n = mirrorNormal(p, flatNormal(p, d), mirror), way = reflect(view, n);

            // walk along the mirrored ray, further each step, until it goes behind something that is on the screen
            float stride = 0.12, along = stride * (0.3 + hash21(gl_FragCoord.xy)), found = 0.0;
            vec3 seen = vec3(0.0);
            for (int i = 0; i < 44; i++) {
                vec3 q = p + way * along;
                vec4 s = uViewProjection * vec4(q, 1.0);
                if (s.w < 0.0) break;
                vec2 e = s.xy / s.w * 0.5 + 0.5;
                if (e.x < 0.0 || e.x > 1.0 || e.y < 0.0 || e.y > 1.0) break;
                float there = viewDepth(e), behind = distance(q, uEye) - distance(worldAt(e, there), uEye);
                if (behind > 0.0 && behind < stride * 2.5 + 0.25 && there < SKY) {
                    seen = texture(uScene, e).rgb;
                    if (mirror < 0.7) seen = (seen + texture(uScene, e + vec2(0.0, 0.02)).rgb + texture(uScene, e - vec2(0.0, 0.02)).rgb) / 3.0;
                    vec2 edge = smoothstep(vec2(0.0), vec2(0.1), e) * smoothstep(vec2(1.0), vec2(0.9), e);
                    found = edge.x * edge.y;
                    break;
                }
                stride *= 1.11;
                along += stride;
            }
            fragColor = vec4(reflectInto(c.rgb, seen, found, mirror, n, view, way), 1.0);
        }`;
    }

    static _depthShader() {
        return FinishRenderer3D.SCENE_GLSL + `
        uniform sampler2D uScene;
        uniform vec2 uFocus;            // metres, strength
        uniform float uAspect;
        float softness(vec2 q) {        // -1 far in front of the focus .. 0 sharp .. 1 far behind it
            if (inFront(q)) return 0.0;
            float d = distance(worldAt(q, viewDepth(q)), uEye);
            return clamp((d - uFocus.x) / max(d, 0.1) * uFocus.y, -1.0, 1.0);
        }
        void main() {
            float own = softness(uv);
            vec3 sum = texture(uScene, uv).rgb;
            float weight = 1.0, most = abs(own);
            for (int i = 0; i < 40; i++) {                              // a disc of taps, evenly spread
                float r = sqrt((float(i) + 0.5) / 40.0), a = float(i) * 2.39996;
                vec2 q = uv + vec2(cos(a) / uAspect, sin(a)) * r * 0.013;
                float c = softness(q), k = smoothstep(r - 0.12, r + 0.05, abs(c)) * (c > own + 0.1 ? smoothstep(0.0, 0.3, abs(own)) : 1.0);
                vec3 t = min(texture(uScene, q).rgb, vec3(14.0));
                float l = 1.0 + dot(t, vec3(0.3)) * 0.35;               // (bright points become discs of light)
                sum += t * k * l;
                weight += k * l;
                if (c < 0.0) most = max(most, -c * k);                  // what is close and soft spills over what is behind it
            }
            fragColor = vec4(sum / weight, most);
        }`;
    }

    static _downShader() {
        return `
        uniform sampler2D uSource;
        uniform vec2 uTexel;
        uniform vec3 uThreshold;        // x: 1 on the first step (keep only what glows), then from, full
        uniform float uExposure;
        vec3 take(vec2 offset) {
            vec3 c = texture(uSource, uv + offset * uTexel).rgb;
            if (uThreshold.x > 0.5) {
                c = min(c * uExposure, vec3(16.0));                     // (one blinding pixel must not flicker over half the screen)
                c *= smoothstep(uThreshold.y, uThreshold.z, max(c.r, max(c.g, c.b)));
                c /= 1.0 + max(c.r, max(c.g, c.b)) * 0.05;
            }
            return c;
        }
        void main() {                   // 13 taps in overlapping squares: no shimmer when small bright things move
            vec3 c = take(vec2(0.0)) * 0.125;
            for (int i = 0; i < 4; i++) {
                vec2 corner = vec2(i & 1, i >> 1) * 2.0 - 1.0;
                c += take(corner) * 0.125 + take(corner * 2.0) * 0.03125;
            }
            c += (take(vec2(2.0, 0.0)) + take(vec2(-2.0, 0.0)) + take(vec2(0.0, 2.0)) + take(vec2(0.0, -2.0))) * 0.0625;
            fragColor = vec4(c, 1.0);
        }`;
    }

    static _upShader() {
        return `
        uniform sampler2D uSource;
        uniform vec2 uTexel;
        uniform float uAmount;
        void main() {                   // a 3 x 3 tent
            vec3 c = texture(uSource, uv).rgb * 4.0;
            for (int i = 0; i < 4; i++) c += texture(uSource, uv + (vec2(i & 1, i >> 1) * 2.0 - 1.0) * uTexel).rgb;
            c += (texture(uSource, uv + vec2(uTexel.x, 0.0)).rgb + texture(uSource, uv - vec2(uTexel.x, 0.0)).rgb
                + texture(uSource, uv + vec2(0.0, uTexel.y)).rgb + texture(uSource, uv - vec2(0.0, uTexel.y)).rgb) * 2.0;
            fragColor = vec4(c / 16.0 * uAmount, 1.0);
        }`;
    }

    static _lastShader(curve) {
        return `
        uniform sampler2D uScene, uGlow, uBlurred;
        uniform bool uSoft, uTonemap;
        uniform float uBloom, uProfileExposure, uFringe, uVignette, uGrain, uTime;
        uniform vec3 uTint, uLift, uRadial;
        uniform vec4 uFlash;
        uniform vec2 uGrade;
        ${curve || `vec3 toneCurve(vec3 x) {                            // the object shader's
            return uTonemap ? clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0) : x;
        }`}
        vec3 picture(vec2 q) {
            vec3 c = max(texture(uScene, q).rgb, 0.0);
            if (uSoft) { vec4 b = texture(uBlurred, q); c = mix(c, b.rgb, smoothstep(0.06, 0.32, b.a)); }
            return c;
        }
        void main() {
            vec2 out_ = uv - 0.5;
            float r2 = dot(out_, out_);
            vec3 c = picture(uv);
            if (uFringe > 0.0) { vec2 apart = out_ * r2 * 0.012 * uFringe; c.r = picture(uv + apart).r; c.b = picture(uv - apart).b; }
            if (uRadial.x > 0.001) {
                vec2 way = (uRadial.yz - uv) * uRadial.x * 0.16;
                float j = hash21(gl_FragCoord.xy);
                for (int i = 1; i < 12; i++) c += picture(uv + way * (float(i) - j) / 12.0);
                c /= 12.0;
            }
            c *= uProfileExposure;
            if (uBloom > 0.0) c += texture(uGlow, uv).rgb * uBloom;
            c *= uTint;
            c = mix(c, uFlash.rgb, uFlash.a);
            c = pow(max(toneCurve(c), 0.0), vec3(1.0 / 2.2));
            // from here on it is what the screen shows
            float grey = dot(c, vec3(0.3, 0.59, 0.11));
            c = mix(vec3(grey), c, uGrade.x);
            c = (c - 0.5) * uGrade.y + 0.5 + uLift * (1.0 - grey);
            c *= 1.0 - uVignette * smoothstep(0.12, 0.62, r2 * 1.25);
            c += (hash21(gl_FragCoord.xy + fract(uTime) * 99.0) - 0.5) * uGrain;
            fragColor = vec4(c, 1.0);
        }`;
    }
}
