//actionengine/rendering/renderers/actionrenderer3D/skyrenderer3D.js

/**
 * SkyRenderer3D — the scene's sky: one gradient (top, horizon, ground) with a glow around the sun.
 *
 * The same sky is used two ways, so they always agree:
 *   - materials reflect it (smooth surfaces mirror it, rough ones see a blurred average), in the object shader;
 *   - it is drawn as the background, behind everything (see `visible` below).
 *
 * The sky comes from the lighting profile:
 *
 *     sky: { top: [r,g,b], horizon: [r,g,b], ground: [r,g,b], intensity, glow, glowColor: [r,g,b], visible }
 *     sky: "day" | "dusk" | "night"      (a ready-made sky: ActionLightingProfile.SKIES)
 *
 * Colours are linear. Anything left out is filled in from the profile's ambient colours, so a profile with no `sky`
 * at all still gets one that matches its ambient light.
 *
 * Drawn as the background or not:
 *   - the profile sets `sky`:          drawn, unless it says `visible: false`;
 *   - the profile sets no `sky`:       drawn, unless the game passes a `clearColor` to render() (then that flat colour shows).
 * A game that says nothing about its background gets the sky; one that chose a flat colour keeps it. A night scene is just a night profile:
 * dark top, a lighter horizon, and the glow sits around wherever the main light is.
 */
class SkyRenderer3D {
    /**
     * GLSL shared by the object shader and the background pass: the sky's light arriving from direction d.
     * Needs uniforms uSkyTop, uSkyHorizon, uSkyGround, uSkyGlow (linear, already times the intensity) and uSkySunDir
     * (unit, pointing at the sun).
     */
    static GLSL = `
    uniform vec3 uSkyTop;
    uniform vec3 uSkyHorizon;
    uniform vec3 uSkyGround;
    uniform vec3 uSkyGlow;
    uniform vec3 uSkySunDir;
    vec3 skyRadiance(vec3 d) {
        float y = d.y;
        vec3 c = y >= 0.0 ? mix(uSkyHorizon, uSkyTop, pow(clamp(y, 0.0, 1.0), 0.6))
                          : mix(uSkyHorizon, uSkyGround, pow(clamp(-y, 0.0, 1.0), 0.35));
        float s = max(dot(d, uSkySunDir), 0.0);
        return c + uSkyGlow * (pow(s, 64.0) + 0.35 * pow(s, 6.0));
    }
    // What a surface with normal N, mirror direction R and roughness r sees of the sky
    vec3 skyEnvironment(vec3 R, vec3 N, float r) {
        vec3 sharp = skyRadiance(normalize(mix(R, N, r * r)));
        vec3 blurred = mix(uSkyGround, mix(uSkyHorizon, uSkyTop, 0.5), clamp(N.y * 0.5 + 0.5, 0.0, 1.0));
        return mix(sharp, blurred, r * r);
    }
    `;

    /**
     * The sky to use now, from the lighting constants: { top, horizon, ground, glow } (linear, times intensity),
     * sunDir, and visible. Missing pieces come from the ambient colours. flatFill: the game passed a clearColor.
     */
    static resolve(C, flatFill = false) {
        const s = C.SKY || {};
        const col = (o) => (o ? [o.r, o.g, o.b] : null);
        const ambSky = col(C.AMBIENT_SKY_COLOR) || [0.55, 0.65, 0.85];
        const ambGround = col(C.AMBIENT_GROUND_COLOR) || [0.35, 0.3, 0.25];
        const k = s.intensity !== undefined ? s.intensity : C.AMBIENT_INTENSITY !== undefined ? C.AMBIENT_INTENSITY : 0.35;
        const top = s.top || ambSky, horizon = s.horizon || s.top || ambSky, ground = s.ground || ambGround;
        const glow = s.glow !== undefined ? s.glow : 0;
        const d = C.LIGHT_DIRECTION || { x: 0, y: -1, z: 0 };
        const len = Math.hypot(d.x, d.y, d.z) || 1;
        const mul = (c) => [c[0] * k, c[1] * k, c[2] * k];
        return {
            top: mul(top), horizon: mul(horizon), ground: mul(ground),
            glow: (s.glowColor || [1, 0.85, 0.6]).map((c) => c * glow),   // warm unless the sky says otherwise (a cool moon)
            sunDir: [-d.x / len, -d.y / len, -d.z / len],
            visible: C.SKY ? C.SKY.visible !== false : !flatFill
        };
    }

    /** Set the sky uniforms on a program that includes SkyRenderer3D.GLSL. */
    static setUniforms(gl, program, sky) {
        const u = (n) => gl.getUniformLocation(program, n);
        gl.uniform3fv(u("uSkyTop"), sky.top);
        gl.uniform3fv(u("uSkyHorizon"), sky.horizon);
        gl.uniform3fv(u("uSkyGround"), sky.ground);
        gl.uniform3fv(u("uSkyGlow"), sky.glow);
        gl.uniform3fv(u("uSkySunDir"), sky.sunDir);
    }

    constructor(gl, programManager) {
        this.gl = gl;
        this.programManager = programManager;
        this.program = null;
        this.vao = null;
    }

    _build() {
        const gl = this.gl;
        const vs = `#version 300 es
        out vec2 vNdc;
        void main() {
            vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);   // one triangle covering the screen
            vNdc = p;
            gl_Position = vec4(p, 0.0, 1.0);
        }`;
        const fs = `#version 300 es
        precision highp float;
        in vec2 vNdc;
        out vec4 fragColor;
        uniform vec3 uCamRight, uCamUp, uCamForward;
        uniform vec2 uTanHalf;              // tan(fov / 2) * aspect, tan(fov / 2)
        uniform float uExposure;
        uniform bool uTonemapEnabled;
        uniform bool uFinishing;            // write light: FinishRenderer3D does the rest
        ${SkyRenderer3D.GLSL}
        vec3 acesTonemap(vec3 x) {
            const float a = 2.51; const float b = 0.03; const float c = 2.43; const float d = 0.59; const float e = 0.14;
            return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
        }
        void main() {
            vec3 d = normalize(uCamForward + vNdc.x * uTanHalf.x * uCamRight + vNdc.y * uTanHalf.y * uCamUp);
            vec3 color = skyRadiance(d);
            if (uFinishing) { fragColor = vec4(max(color, 0.0), 0.0); return; }     // (alpha: no mirror)
            color *= uExposure;
            if (uTonemapEnabled) color = acesTonemap(color);
            fragColor = vec4(pow(max(color, 0.0), vec3(1.0 / 2.2)), 1.0);
        }`;
        this.program = this.programManager.createShaderProgram(vs, fs, "sky");
        this.vao = gl.createVertexArray();
    }

    /**
     * Draw the sky behind everything (call right after the frame is cleared, before objects).
     * @param {ActionCamera} camera
     * @param {Object} C - lighting constants
     * @param {number} aspect - width / height
     */
    render(camera, C, aspect, flatFill = false) {
        const sky = SkyRenderer3D.resolve(C, flatFill);
        if (!sky.visible) return;
        if (!this.program) this._build();
        if (!this.program) return;
        const gl = this.gl;
        const f = camera.target.sub(camera.position).normalize();
        const r = f.cross(camera.up).normalize();
        const up = r.cross(f).normalize();
        const t = Math.tan(camera.fov / 2);
        gl.useProgram(this.program);
        if (this.programManager.finish) this.programManager.finish.setUniforms(this.program);
        const u = (n) => gl.getUniformLocation(this.program, n);
        gl.uniform3f(u("uCamForward"), f.x, f.y, f.z);
        gl.uniform3f(u("uCamRight"), r.x, r.y, r.z);
        gl.uniform3f(u("uCamUp"), up.x, up.y, up.z);
        gl.uniform2f(u("uTanHalf"), t * aspect, t);
        gl.uniform1f(u("uExposure"), C.EXPOSURE !== undefined ? C.EXPOSURE.value : 1.0);
        gl.uniform1i(u("uTonemapEnabled"), C.TONEMAP ? 1 : 0);
        SkyRenderer3D.setUniforms(gl, this.program, sky);
        gl.bindVertexArray(this.vao);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.bindVertexArray(null);
    }
}
