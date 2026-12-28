//actionengine/rendering/renderers/actionrenderer3D/actionrenderer3D.js
class ActionRenderer3D {
    constructor(canvas) {
        // Initialize canvas manager
        this.canvasManager = new CanvasManager3D(canvas);

        // Get GL context from canvas manager
        this.gl = this.canvasManager.getContext();

        // Initialize all managers and renderers
        this.programManager = new ProgramManager(this.gl);

        // Initialize object renderer first (needed for shadow mesh library)
        this.objectRenderer = new ObjectRenderer3D(this, this.gl, this.programManager, null); // Will set lightManager after

        // Initialize LightManager with object renderer reference for shadow optimization
        this.lightManager = new LightManager(this.gl, this.programManager, this.objectRenderer);

        // Initialize texture manager
        this.textureManager = new TextureManager(this.gl);
        this.textureArray = this.textureManager.textureArray;

        // Initialize GL state manager
        this.glStateManager = new GLStateManager(this.gl, this.lightManager, this.textureManager);

        // Initialize shadow renderer
        this.shadowRenderer = new ShadowRenderer3D(this.gl, this.lightManager, this.glStateManager);

        this.debugRenderer = new DebugRenderer3D(this.gl, this.programManager, this.lightManager, this.glStateManager);
        this.weatherRenderer = new WeatherRenderer3D(this.gl, this.programManager);
        this.finish = null;         // { bloom, threshold, spread, samples } to finish the picture (see FinishRenderer3D). null: straight to the screen
        this.finishRenderer = new FinishRenderer3D(this.gl, this.glStateManager, this.lightManager);
        this.glStateManager.finish = this.programManager.finish = this.finishRenderer;      // (for the renderers that only have one of these)
        this.particleLights = 8;    // how many lights particles may put on the scene at once. Each costs something on every pixel it reaches. 0: none
        this._sunSprite = this._createSunSprite();
        this.skyRenderer = new SkyRenderer3D(this.gl, this.programManager);

        // ObjectRenderer3D already created above - just update the lightManager reference now
        this.objectRenderer.lightManager = this.lightManager;

        this.transparentRenderer = new TransparentObjectRenderer3D(this.objectRenderer);
        this.waterRenderer = new WaterRenderer3D(this.gl, this.programManager);
        this.spriteRenderer = new SpriteRenderer3D(this.gl, this.programManager, this.glStateManager);

        // Time tracking
        this.startTime = performance.now();
        this.currentTime = 0;

        // Shadow settings
        this.shadowsEnabled = true; // Enable shadows by default
    }

    _createSunSprite() {
        const size = 64;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
        g.addColorStop(0.0, "rgba(255, 255, 220, 1.0)");
        g.addColorStop(0.3, "rgba(255, 230, 100, 0.9)");
        g.addColorStop(0.7, "rgba(255, 160, 30, 0.4)");
        g.addColorStop(1.0, "rgba(255, 120, 0, 0.0)");
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, size, size);
        const base64 = canvas.toDataURL("image/png").split(",")[1];
        return new ActionSprite3D({
            base64Data: base64,
            width: 80,
            height: 80,
            billboard: true,
            position: new Vector3(0, 500, 0)
        });
    }

    /**
     * Apply a lighting/auto-shadow profile to this renderer and re-sync the sun. The engine ships the
     * mechanism; the GAME owns its profiles (no built-in scene presets). Accepts an ActionLightingProfile
     * instance or a plain options object.
     *   renderer3D.applyLightingProfile(new ActionLightingProfile({ ... }));
     *   renderer3D.applyLightingProfile({ autoFit:true, range:250, ... }); // convenience: wrapped for you
     * @param {ActionLightingProfile|Object} profile
     * @returns {boolean} true if applied
     */
    applyLightingProfile(profile) {
        if (typeof ActionLightingProfile === "undefined") {
            console.warn("[ActionRenderer3D] ActionLightingProfile not loaded — cannot apply lighting profile.");
            return false;
        }
        const p = profile instanceof ActionLightingProfile ? profile : new ActionLightingProfile(profile);
        return p.applyTo(this);
    }

    /**
     * Draw one frame.
     * @param {Object} renderData - { camera, renderableObjects, ... }
     * @param {WebGLFramebuffer} [renderData.target] - draw into this instead of the canvas, for a game that finishes
     *   the picture itself (bloom, grading, a screen inside the scene). It must be the size of the canvas and have
     *   colour and depth. The game makes it and owns it. Left out: the canvas, as always.
     * @param {Function} [renderData.sky] - sky(gl, camera, aspect): the game's own background, drawn instead of the
     *   engine's, right after the clear and before any object, with depth test, blending and culling off. It is always
     *   called, whatever the profile or clearColor say. With renderer.finish on it writes light, not screen colours. It may bind its own program, vertex array and textures; any
     *   other GL state it changes it must put back. The engine's sun disc goes with the engine's sky. (Surfaces still reflect the profile's sky: keep the two alike.)
     * @param {Function} [renderData.objectUniforms] - (gl, program): set the uniforms of an object shader of the game's own
     *   (programManager.setObjectShaderVariant). Called every frame with its program in use, before anything is drawn with it.
     * @param {Object} [renderData.shadowFocus] - { center: Vector3 | [x, y, z], radius, pullback? }: put all of the main
     *   light's shadow map on this ball (a fight, a room) instead of on what the camera sees. Nothing outside it gets a
     *   shadow. One map, so no cascades this frame. pullback: how far beyond the ball, towards the light, things still
     *   cast into it (left out: worked out from what is there, up to about a third of the radius).
     * @param {Object[]} [renderData.lights] - point lights for this frame only, on top of lightManager's: [{ position: [x, y, z],
     *   radius, color: [r, g, b], intensity = 1 }]. No shadows. For lamps that flicker and lights that come and go: nothing
     *   to create, move or remove.
     * @param {ActionParticles|ActionParticles[]} [renderData.particles] - drawn over the scene, hidden by what is in front. Those made with
     *   `light` light the scene too: the strongest renderer.particleLights (8) of them.
     * @param {ActionParticles|ActionParticles[]} [renderData.viewmodelParticles] - what comes out of a viewmodel: a muzzle flash, smoke from the
     *   barrel. Drawn after it and through its own lens (viewmodelOptions), so it sits right on the muzzle and is hidden by the weapon
     *   where the weapon is in front. Positions in the world, like the viewmodel's. (`particles` are the world's: a viewmodel covers them.)
     */
    render(renderData) {
        // A camera that shakes, sways or rolls is drawn from there and put back: the game never finds the shake in camera.position.
        // (Not in a headset: whoever wears it is the one who moves.)
        const camera = renderData.camera;
        if (!camera || !camera.moved || !camera.moved() || this.canvasManager.xrFramebuffer) return this._render(renderData);
        const putBack = camera.applyMotion();
        try { this._render(renderData); } finally { putBack(); }
    }

    _render(renderData) {
        const canvas = this.canvasManager;
        // (not in a headset, which draws both eyes into one picture, nor for the variant that has no colours to finish)
        const finishing = this.finish && !canvas.xrFramebuffer && this.programManager.getCurrentVariant() !== "virtualboy" && this.finishRenderer.available();
        if (!renderData.target && !finishing) {
            this._renderFrame(renderData);
            this._discardTriangles(renderData.renderableObjects);
            return;
        }
        canvas.renderTarget = finishing ? this.finishRenderer.begin(this.finish, renderData.camera) : renderData.target;
        let drawn = false;
        try {
            this._renderFrame(renderData);
            drawn = true;
        } finally {
            // whatever is drawn next goes to the canvas again, even if this frame threw
            canvas.renderTarget = null;
            if (finishing) {
                if (drawn) this.finishRenderer.end(renderData.target || null, this._finishFrame(renderData));
                else this.finishRenderer.cancel();
            }
            canvas.resetToDefaultFramebuffer();
        }
        this._discardTriangles(renderData.renderableObjects);
        // on top of the finished picture, not part of it
        if (finishing && !renderData.target) this._drawShadowMapDebug(renderData.camera);
    }

    // What finishing needs to know about the frame besides its picture
    _finishFrame(renderData) {
        const camera = renderData.camera, aspect = Game.WIDTH / Game.HEIGHT, t = camera ? Math.tan(camera.fov / 2) : 1;
        return {
            view: camera ? ActionParticles.viewOf(camera, aspect) : { viewProjection: Matrix4.create(), position: [0, 0, 0], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, -1] },
            tan: [t * aspect, t],
            time: this.currentTime,
            particles: camera && renderData.particles && !this._hasViewmodels(renderData) ? [].concat(renderData.particles) : []
        };
    }

    _hasViewmodels(renderData) {
        return !!(renderData.viewmodelObjects && renderData.viewmodelObjects.length);
    }

    _drawShadowMapDebug(camera) {
        if (!lightingConstants.DEBUG.VISUALIZE_SHADOW_MAP || !camera) return;
        this.glStateManager.setupState("shadowMapDebug");
        this.debugRenderer.drawShadowMapDebug(camera);
    }

    // A mesh that has been drawn a few times is on the graphics card: an object that said so lets its triangles go, which for a
    // detailed model are hundreds of megabytes. The array keeps its length and identity; the renderer knows the mesh by it.
    _discardTriangles(objects) {
        for (const o of objects || []) {
            if (!o || !o.discardTriangles || !o.isStatic || o._trianglesDiscarded || !o.triangles) continue;
            o._timesDrawn = (o._timesDrawn || 0) + 1;
            if (o._timesDrawn > 2) {
                o._trianglesDiscarded = true;
                o.triangles.fill(null);
            }
        }
    }

    _renderFrame(renderData) {
        const { camera, renderableObjects, showDebugPanel, weatherSystem } = renderData;

        // Initialize the shadow textures before first use
        if (!this._initializedShadows) {
            try {
                // Initialize shadows for all shader types
                this._initShadowsForAllShaders();
                this._initializedShadows = true;
            } catch (error) {
                console.error("Error initializing shadows:", error);
            }
        }

        // Update lights through the light manager
        const lightingChanged = this.lightManager.update();

        // If lighting changed, we need to reinitialize shadows to ensure textures are properly bound
        if (lightingChanged) {
            try {
                this._initShadowsForAllShaders();
            } catch (error) {
                console.error("Error reinitializing shadows after lighting change:", error);
            }
        }

        // No need to update shadow mapping separately - it's now handled by the light manager

        // Where the main light's shadows go: round renderData.shadowFocus if the game chose, else over what the camera
        // sees. With AUTO_FIT off they stay over the area they had last (a first frame still needs one).
        if (camera && this.lightManager.isMainDirectionalLightEnabled()) {
            const mainLight = this.lightManager.getMainDirectionalLight();
            if (mainLight && mainLight.castsShadows && typeof ActionShadowFit !== "undefined") {
                const csm = lightingConstants.AUTO_SHADOW.CSM;
                const held = !lightingConstants.SHADOW_PROJECTION.AUTO_FIT;
                const focus = renderData.shadowFocus || (held && mainLight.shadowArea) || null;
                const fitOpts = {
                    distance: lightingConstants.SHADOW_PROJECTION.AUTO_FIT_DISTANCE.value,
                    near: camera.near || 1, // start the fit slice at the camera's actual near plane
                    aspect: (this.gl.canvas.width / this.gl.canvas.height) || (Game.WIDTH / Game.HEIGHT), // live canvas, not static constants
                    mapSize: mainLight.shadowMapSize,
                    pullback: lightingConstants.SHADOW_PROJECTION.AUTO_FIT_PULLBACK.value,
                    autoPullback: lightingConstants.SHADOW_PROJECTION.AUTO_PULLBACK,
                    casters: renderableObjects,
                    // auto-shadow fit knobs (single source: lightingConstants.AUTO_SHADOW)
                    depthSlack: lightingConstants.AUTO_SHADOW.DEPTH_SLACK_TEXELS,
                    slopeSlack: lightingConstants.AUTO_SHADOW.SLOPE_SLACK_TEXELS,
                    snap: lightingConstants.AUTO_SHADOW.TEXEL_SNAP,
                    quant: lightingConstants.AUTO_SHADOW.RADIUS_QUANT,
                    padding: lightingConstants.AUTO_SHADOW.PADDING,
                    maxPullback: lightingConstants.AUTO_SHADOW.MAX_AUTO_PULLBACK
                };

                if (csm && csm.ENABLED && !focus) {
                    // CSM path: split [near, distance] into cascades, fit each. The light builds a
                    // matrix + per-cascade bias for every slice; the shader picks one by view depth.
                    // CSM has its OWN range (decoupled from the single-map AUTO_FIT_DISTANCE); fall back
                    // to the single-map distance only if it isn't set.
                    if (csm.RANGE) fitOpts.distance = csm.RANGE.value;
                    fitOpts.count = Math.min(csm.COUNT.value, csm.MAX);
                    fitOpts.lambda = csm.LAMBDA.value;
                    // Manual split override (Unity-style): fractions of the range where each cascade ends.
                    fitOpts.manualSplits = csm.MANUAL_SPLITS;
                    if (csm.SPLITS) fitOpts.splits = csm.SPLITS.map((s) => s.value);
                    const result = ActionShadowFit.fitCascades(camera, mainLight.getDirection(), fitOpts);
                    if (result) {
                        mainLight.csmEnabled = true;
                        mainLight.updateCascades(result);
                    } else {
                        mainLight.csmEnabled = false; // degenerate fit — don't render with stale cascades
                    }
                } else {
                    // Single-map path (CSM off): one fitted box, as before.
                    mainLight.csmEnabled = false;
                    fitOpts.focus = focus;
                    const fit = ActionShadowFit.fitDirectional(camera, mainLight.getDirection(), fitOpts);
                    if (fit) {
                        mainLight.updateLightSpaceMatrix(fit);
                        mainLight.shadowBias = fit.bias; // flat bias auto-scaled to the fitted depth range
                        mainLight.shadowSlopeBias = fit.slopeBias; // slope bias base, same currency
                        mainLight.shadowNormalOffset = fit.texel * lightingConstants.AUTO_SHADOW.NORMAL_SLACK_TEXELS; // world normal-offset
                    }
                }
            }
        }

        this.currentTime = (performance.now() - this.startTime) / 1000.0;

        // Set clear color from render data or use defaults
        if (renderData.clearColor) {
            this.glStateManager.setClearColor(
                renderData.clearColor.r,
                renderData.clearColor.g,
                renderData.clearColor.b,
                renderData.clearColor.a
            );
        } else {
            // Cache current variant name
            if (!this._cachedVariant) {
                this._cachedVariant = this.programManager.getCurrentVariant();

                // Set clear color based on current variant
                if (this._cachedVariant === "virtualboy") {
                    this.glStateManager.setClearColor(0.0, 0.0, 0.0, 1.0); // Black
                } else {
                    this.glStateManager.setClearColor(0.529, 0.808, 0.922, 1.0); // Original blue
                }
            }

            // Check if shader variant changed
            const currentVariant = this.programManager.getCurrentVariant();
            if (currentVariant !== this._cachedVariant) {
                this._cachedVariant = currentVariant;

                // Update clear color if variant changed
                if (this._cachedVariant === "virtualboy") {
                    this.glStateManager.setClearColor(0.0, 0.0, 0.0, 1.0); // Black
                } else {
                    this.glStateManager.setClearColor(0.529, 0.808, 0.922, 1.0); // Original blue
                }
            }
        }

        // Create empty arrays for different object types
        let waterObjects = [];
        let spriteObjects = [];
        let nonWaterObjects = [];

        // Fast pre-sorting of objects for better performance
        if (renderableObjects?.length) {
            for (const object of renderableObjects) {
                if (typeof Ocean !== "undefined" && object instanceof Ocean) {
                    waterObjects.push(object);
                } else if (object && object.constructor.name === "ActionSprite3D") {
                    // All ActionSprite3D objects go to sprite renderer (billboard and non-billboard)
                    spriteObjects.push(object);
                } else if (object) {
                    nonWaterObjects.push(object);
                }
            }
        }

        // SHADOW-ONLY CASTERS (opt-in). Objects that should cast into the shadow maps but NOT be
        // drawn in the color pass — e.g. the first-person player model: we want it to self-shadow the
        // arms/weapon and drop a ground shadow exactly like the third-person body does, without
        // rendering the body from inside our own head. They're appended to the shadow caster list
        // only; their triangles are refreshed here since they skip the color-pass queue that
        // normally does it.
        const shadowCasters = renderData.shadowCasters && renderData.shadowCasters.length ? renderData.shadowCasters : null;
        if (shadowCasters) {
            // Register each caster's mesh in the GPU library so the shadow pass (which looks meshes up
            // by id) can find it — WITHOUT queuing it for the color pass, so it never draws.
            for (const o of shadowCasters) this.objectRenderer.ensureMeshRegistered(o);
        }

        // MAIN RENDER PASS
        this.canvasManager.resetToDefaultFramebuffer();
        if (this.finishRenderer.active) {       // the clear colour is a screen colour, and this picture holds light
            const finish = this.finishRenderer, c = this.glStateManager.clearColor;
            this.gl.clearColor(...FinishRenderer3D.toLight(c.slice(0, 3), finish.exposure, finish.tonemap), 0);
        }
        this.canvasManager.clear();

        // Collect all objects into batch first
        // This will call updateVisual() on each object, ensuring triangles are up-to-date
        for (const object of nonWaterObjects) {
            this.objectRenderer.queue(object, camera, this.currentTime);
        }

        // SHADOW MAP PASS (only if shadows are enabled)
        // Now that objects have been queued and their triangles updated,
        // we can render accurate shadows
        if (this.shadowsEnabled && (nonWaterObjects.length > 0 || shadowCasters)) {
            // Render all objects to shadow maps for all lights
            // ShadowRenderer3D handles GL state setup internally. Shadow-only casters ride along here
            // (cast) but were never queued for color (not drawn).
            this.shadowRenderer.render(shadowCasters ? nonWaterObjects.concat(shadowCasters) : nonWaterObjects);

            // Ensure we're back to the default framebuffer after shadow rendering
            this.canvasManager.resetToDefaultFramebuffer();

            // Restore the main scene clear color (shadow rendering may have changed it)
            if (renderData.clearColor) {
                this.glStateManager.setClearColor(
                    renderData.clearColor.r,
                    renderData.clearColor.g,
                    renderData.clearColor.b,
                    renderData.clearColor.a
                );
            } else {
                // Use the variant-based default
                if (this._cachedVariant === "virtualboy") {
                    this.glStateManager.setClearColor(0.0, 0.0, 0.0, 1.0); // Black
                } else {
                    this.glStateManager.setClearColor(0.529, 0.808, 0.922, 1.0); // Original blue
                }
            }
        }

        // Prepare for main rendering with shadows
        // Note: Shadow uniform values are now set in ObjectRenderer3D.setupObjectShader()
        // This eliminates redundant getUniformLocation() calls
        try {
            // Compile the point-shadow lookups into the object shader only while one of the four shadow slots
            // would actually be sampled: the same condition LightManager uses to set uPointShadowsEnabledN.
            const pls = this.lightManager.pointLights;
            let pointShadowsLive = false;
            for (let i = 0; i < pls.length && i < 4; i++) {
                if (pls[i] && pls[i].castsShadows && pls[i].shadowTexture) { pointShadowsLive = true; break; }
            }
            this.programManager.setPointShadowsCompiled(pointShadowsLive);
            this.programManager.syncProceduralMaterials();     // a procedural material registered since the last build

            const particles = [].concat(renderData.particles || [], renderData.viewmodelParticles && this._hasViewmodels(renderData) ? renderData.viewmodelParticles : []);
            const frameLights = particles.length ? ActionParticles.sceneLights(particles, camera, this.particleLights) : [];
            this.lightManager.setFrameLights(renderData.lights ? frameLights.concat(renderData.lights) : frameLights);

            const program = this.programManager.getObjectProgram();
            if (program) {
                this.gl.useProgram(program);
                this.lightManager.applyLightsToShader(program, this.glStateManager);
                if (renderData.objectUniforms) renderData.objectUniforms(this.gl, program);
            }
        } catch (error) {
            console.error("Error setting up lights:", error);
        }

        // The game's own sky, if it brought one
        if (camera && renderData.sky) {
            this.glStateManager.setupState("sky");
            const canvas = this.gl.canvas;
            renderData.sky(this.gl, camera, canvas.width / canvas.height);
            this.gl.bindVertexArray(null);
        }
        // Otherwise the sky behind everything (SkyRenderer3D: drawn unless the profile hides it, or the game chose a flat clearColor
        // and the profile sets no sky of its own)
        else if (camera && this.programManager.getCurrentVariant() !== "virtualboy") {
            this.glStateManager.setupState("sky");
            const canvas = this.gl.canvas;
            this.skyRenderer.render(camera, this.lightManager.constants, canvas.width / canvas.height, !!renderData.clearColor);
        }

        // Render objects (shadow uniform values now set internally in ObjectRenderer3D)
        this.glStateManager.setupState("object");
        this.objectRenderer.render();

        // Debug visualization if enabled (render before transparent pass)
        if (showDebugPanel && camera) {
            this.glStateManager.setupState("debug");
            const character = renderableObjects?.find(
                (obj) =>
                    obj.constructor.name === "ThirdPersonActionCharacter" || obj.constructor.name === "ActionCharacter"
            );
            this.debugRenderer.drawDebugLines(camera, character, this.currentTime);
        }

        // Caller-supplied debug segments (e.g. physics AABB wireframes). Drawn with the line shader,
        // independent of the shadow debug panel so a game can toggle it on its own key.
        if (camera && renderData.debugLines && renderData.debugLines.length) {
            this.glStateManager.setupState("debug");
            this.debugRenderer.drawSegments(renderData.debugLines, camera, this.currentTime);
        }

        // Render transparent objects (after debug lines)
        this.glStateManager.setupState("transparent");
        this.transparentRenderer.render(camera);

        // Render water objects
        if (waterObjects.length > 0) {
            this.glStateManager.setupState("water");
            for (const object of waterObjects) {
                this.waterRenderer.render(camera, this.currentTime, object);
            }
        }

        // Render weather if it exists
        if (weatherSystem) {
            this.glStateManager.setupState("weather");
            this.weatherRenderer.render(weatherSystem, camera);
        }

        // Draw the sun (only if directional light is enabled)
        if (this.lightManager.isMainDirectionalLightEnabled() && this._sunSprite && !renderData.sky) {
            const d = lightingConstants.LIGHT_DIRECTION;
            const len = Math.sqrt(d.x*d.x + d.y*d.y + d.z*d.z) || 1;
            // Direction-only: place sun at fixed distance from origin (no camera offset) so it
            // never clips and has no parallax. View matrix strips translation to match.
            const SUN_DIST = 500;
            this._sunSprite.transform.position = new Vector3(
                (-d.x / len) * SUN_DIST,
                (-d.y / len) * SUN_DIST,
                (-d.z / len) * SUN_DIST
            );
            this._sunSprite.color = this._cachedVariant === "virtualboy" ? [1, 0, 0] : [1.0, 0.95, 0.6];

            const sunProj = Matrix4.create();
            Matrix4.perspective(sunProj, camera.fov, Game.WIDTH / Game.HEIGHT, 0.1, 1000.0);
            const camTarget = camera.target.toArray();
            const camPos = camera.position.toArray();
            const sunView = Matrix4.create();
            Matrix4.lookAt(sunView, [0, 0, 0], [
                camTarget[0] - camPos[0],
                camTarget[1] - camPos[1],
                camTarget[2] - camPos[2]
            ], camera.up.toArray());

            this.glStateManager.setupState("sun");
            // (it stays behind everything, also for a camera that sees less far than the sun hangs)
            this.spriteRenderer.render([this._sunSprite], camera, sunProj, sunView, Math.max(ActionCamera.farOf(camera), SUN_DIST * 1.01));
        }

        // Render sprites (ActionSprite3D objects - both billboard and non-billboard)
        if (spriteObjects.length > 0) {
            this.glStateManager.setupState("sprite");
            // Get matrices for sprite rendering
            const projectionMatrix = Matrix4.create();
            const viewMatrix = Matrix4.create();

            // Create projection matrix using same parameters as ObjectRenderer3D for consistent depth values
            const aspectRatio = Game.WIDTH / Game.HEIGHT;
            ActionCamera.projection(camera, aspectRatio, projectionMatrix);

            // Create view matrix
            Matrix4.lookAt(viewMatrix, camera.position.toArray(), camera.target.toArray(), camera.up.toArray());

            // Render sprites
            this.spriteRenderer.render(spriteObjects, camera, projectionMatrix, viewMatrix);
        }

        // Particles: after everything solid, see-through or wet
        // (While the picture is being finished they come after its reflections, in FinishRenderer3D.end. Unless there is a
        // viewmodel, which has to go on top of them)
        if (camera && renderData.particles && !(this.finishRenderer.active && !this._hasViewmodels(renderData))) {
            this.glStateManager.setupState("particles");
            const view = ActionParticles.viewOf(camera, Game.WIDTH / Game.HEIGHT);
            const how = this.finishRenderer.active ? { display: false, logDepth: !this.finish.linearDepth, sceneDepth: this.finishRenderer.copyDepth() } : {};
            for (const particles of [].concat(renderData.particles)) particles.draw(this.gl, view, how);
            this.glStateManager.setupState("object");      // (depth writes back on: the next clear needs them)
        }

        // Shadow map visualization (render last so it's always on top)
        if (!this.finishRenderer.active) this._drawShadowMapDebug(camera);

        // FPS VIEWMODEL PASS (ADDITIVE / OPT-IN).
        // Only runs when a caller passes renderData.viewmodelObjects. Draws those objects
        // on top of the scene with a cleared depth buffer and a closer near plane so a
        // held weapon never clips into world geometry. Scenes that don't pass viewmodel
        // objects are completely unaffected.
        if (camera && renderData.viewmodelObjects && renderData.viewmodelObjects.length > 0) {
            this.glStateManager.setupState("object");
            if (this.finishRenderer.active) this.finishRenderer.keepWorldDepth();
            const lens = renderData.viewmodelOptions || {};
            this.objectRenderer.renderViewmodels(renderData.viewmodelObjects, camera, lens);
            if (renderData.viewmodelParticles) {
                // through the viewmodel's projection, tested against the viewmodel's own depth
                const finishing = this.finishRenderer.active, linear = finishing && !!this.finish.linearDepth;
                const eye = { position: camera.position, target: camera.target, up: camera.up, fov: lens.fov ?? camera.fov, near: lens.near ?? 0.05, far: lens.far ?? 1000 };
                const view = ActionParticles.viewOf(eye, Game.WIDTH / Game.HEIGHT);
                view.far = ActionCamera.farOf(camera);          // (what the object shader measures its depth against)
                this.glStateManager.setupState("particles");
                for (const p of [].concat(renderData.viewmodelParticles)) p.draw(this.gl, view, { display: !finishing, logDepth: !linear });
                this.glStateManager.setupState("object");
            }
        }
    }

    /**
     * Toggle directional light on or off
     * @param {boolean} [enabled] - If provided, explicitly sets directional light on/off
     * @returns {boolean} - Current state of directional light
     */
    toggleDirectionalLight(enabled) {
        // If enabled parameter is provided, use it, otherwise toggle
        if (enabled !== undefined) {
            this.lightManager.setMainDirectionalLightEnabled(enabled);
        } else {
            const currentState = this.lightManager.isMainDirectionalLightEnabled();
            this.lightManager.setMainDirectionalLightEnabled(!currentState);
        }

        // The state may have changed, so ensure shader is updated
        const program = this.programManager.getObjectProgram();
        if (program) {
            // Get current directional light state
            const isEnabled = this.lightManager.isMainDirectionalLightEnabled();
            const hasLight = this.lightManager.getMainDirectionalLight() !== null;

            // Use the shader program
            this.gl.useProgram(program);

            // Set shadows enabled flag based on light status
            const shadowsEnabledLoc = this.gl.getUniformLocation(program, "uShadowsEnabled");
            if (shadowsEnabledLoc !== null) {
                this.gl.uniform1i(shadowsEnabledLoc, isEnabled && hasLight ? 1 : 0);
            }

            // If directional light was just enabled, initialize all shadow-related uniforms
            if (isEnabled && hasLight) {
                this._initShadowsForAllShaders();
            }
        }

        // Return the new state
        return this.lightManager.isMainDirectionalLightEnabled();
    }

    /**
     * Toggle shadows on or off
     */
    toggleShadows() {
        this.shadowsEnabled = !this.shadowsEnabled;
        console.log(`Shadows ${this.shadowsEnabled ? "enabled" : "disabled"}`);

        // Update the current shader program with the new shadow state
        const program = this.programManager.getObjectProgram();
        const variant = this.programManager.getCurrentVariant();

        if (program) {
            // Use the shader program
            this.gl.useProgram(program);

            // Set shadows enabled flag based on current state
            const shadowEnabledLoc = this.gl.getUniformLocation(program, "uShadowsEnabled");
            if (shadowEnabledLoc !== null) {
                this.gl.uniform1i(shadowEnabledLoc, this.shadowsEnabled ? 1 : 0);
                console.log(`Set uShadowsEnabled=${this.shadowsEnabled ? 1 : 0} for ${variant} shader variant`);
            }
        }

        // If re-enabling shadows, make sure the settings are properly reinitialized
        if (this.shadowsEnabled) {
            this._initShadowsForAllShaders();
        }

        return this.shadowsEnabled;
    }

    /**
     * Set shadow quality using presets from constants
     * @param {number} quality - Shadow quality preset index (0-3: low, medium, high, ultra)
     */
    setShadowQuality(quality) {
        const maxPreset = lightingConstants.SHADOW_QUALITY_PRESETS.length - 1;
        if (quality < 0 || quality > maxPreset) {
            console.warn(`Shadow quality must be between 0 and ${maxPreset}`);
            return;
        }

        // Apply the quality preset through the light manager
        this.lightManager.setShadowQuality(quality);

        const presetName = lightingConstants.SHADOW_QUALITY_PRESETS[quality].name;
        console.log(`Shadow quality set to ${presetName}`);
    }

    /**
     * Initialize shadow maps for all shader types
     */
    _initShadowsForAllShaders() {
        const mainLight = this.lightManager.getMainDirectionalLight();
        const pointLight = this.lightManager.pointLights.length > 0 ? this.lightManager.pointLights[0] : null;

        if (mainLight) {
            if (!mainLight.shadowTexture) {
                mainLight.setupShadowMap();
            }
        }

        if (pointLight && pointLight.castsShadows) {
            if (!pointLight.shadowTexture) {
                pointLight.setupShadowMap();
            }
        }
    }

    /**
     * Debug shadow uniform locations in all shaders
     */
    debugShadowUniforms() {
        // Make sure GL context exists
        if (!this.gl) {
            console.warn("GL context not available for shadow uniform debugging");
            return;
        }
        const gl = this.gl;

        // Get current object shader program
        const program = this.programManager.getObjectProgram();
        const variant = this.programManager.getCurrentVariant();

        if (!program) {
            console.warn("Object shader program not available for debugging");
            return;
        }

        // Check current shader program
        try {
            console.log(`\nChecking shadow uniforms for current shader variant '${variant}':\n`);

            if (program) {
                // Check uniform locations directly
                const shadowMapLoc = gl.getUniformLocation(program, "uShadowMap");
                const lightSpaceMatrixLoc = gl.getUniformLocation(program, "uLightSpaceMatrix");
                const shadowsEnabledLoc = gl.getUniformLocation(program, "uShadowsEnabled");
                const shadowBiasLoc = gl.getUniformLocation(program, "uShadowBias");
                const shadowMapSizeLoc = gl.getUniformLocation(program, "uShadowMapSize");
                const shadowSoftnessLoc = gl.getUniformLocation(program, "uShadowSoftness");
                const pcfSizeLoc = gl.getUniformLocation(program, "uPCFSize");
                const pcfEnabledLoc = gl.getUniformLocation(program, "uPCFEnabled");

                console.log(`Direct check for shader variant '${variant}':\n`);
                console.log("uShadowMap:", shadowMapLoc);
                console.log("uLightSpaceMatrix:", lightSpaceMatrixLoc);
                console.log("uShadowsEnabled:", shadowsEnabledLoc);
                console.log("uShadowBias:", shadowBiasLoc);
                console.log("uShadowMapSize:", shadowMapSizeLoc);
                console.log("uShadowSoftness:", shadowSoftnessLoc);
                console.log("uPCFSize:", pcfSizeLoc);
                console.log("uPCFEnabled:", pcfEnabledLoc);

                // Get active uniforms
                const numUniforms = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
                console.log(`\nActive uniforms for shader variant '${variant}' (${numUniforms} total):\n`);

                for (let i = 0; i < numUniforms; i++) {
                    const uniformInfo = gl.getActiveUniform(program, i);
                    console.log(`${i}: ${uniformInfo.name} (${this.getGLTypeString(uniformInfo.type)})`);
                }
            } else {
                console.log(`Program not available for shader variant '${variant}'`);
            }
        } catch (error) {
            console.error("Error in shadow uniform debugging:", error);
        }
    }

    /**
     * Helper to convert WebGL type enum to string
     */
    getGLTypeString(type) {
        const gl = this.gl;
        const types = {
            [gl.FLOAT]: "FLOAT",
            [gl.FLOAT_VEC2]: "FLOAT_VEC2",
            [gl.FLOAT_VEC3]: "FLOAT_VEC3",
            [gl.FLOAT_VEC4]: "FLOAT_VEC4",
            [gl.INT]: "INT",
            [gl.INT_VEC2]: "INT_VEC2",
            [gl.INT_VEC3]: "INT_VEC3",
            [gl.INT_VEC4]: "INT_VEC4",
            [gl.BOOL]: "BOOL",
            [gl.BOOL_VEC2]: "BOOL_VEC2",
            [gl.BOOL_VEC3]: "BOOL_VEC3",
            [gl.BOOL_VEC4]: "BOOL_VEC4",
            [gl.FLOAT_MAT2]: "FLOAT_MAT2",
            [gl.FLOAT_MAT3]: "FLOAT_MAT3",
            [gl.FLOAT_MAT4]: "FLOAT_MAT4",
            [gl.SAMPLER_2D]: "SAMPLER_2D",
            [gl.SAMPLER_CUBE]: "SAMPLER_CUBE"
        };

        return types[type] || `UNKNOWN_TYPE(${type})`;
    }

    /**
     * Toggle shadow map visualization
     * @param {boolean} [enable] - If provided, explicitly sets visualization on/off
     * @returns {boolean} The new state of shadow map visualization
     */
    toggleShadowMapVisualization(enable) {
        // If enable parameter is provided, use it, otherwise toggle
        if (enable !== undefined) {
            lightingConstants.DEBUG.VISUALIZE_SHADOW_MAP = enable;
        } else {
            lightingConstants.DEBUG.VISUALIZE_SHADOW_MAP = !lightingConstants.DEBUG.VISUALIZE_SHADOW_MAP;
        }

        // When shadow map visualization is enabled, also enable frustum visualization for clarity
        if (lightingConstants.DEBUG.VISUALIZE_SHADOW_MAP) {
            lightingConstants.DEBUG.VISUALIZE_FRUSTUM = true;
        }

        // Reset debug state when enabling shadow map visualization
        if (lightingConstants.DEBUG.VISUALIZE_SHADOW_MAP && this.lightManager) {
            const mainLight = this.lightManager.getMainDirectionalLight();
            if (mainLight) {
                // Reset debug state if needed
            }
        }

        console.log(
            `Shadow map visualization ${lightingConstants.DEBUG.VISUALIZE_SHADOW_MAP ? "enabled" : "disabled"}`
        );
        return lightingConstants.DEBUG.VISUALIZE_SHADOW_MAP;
    }
}
