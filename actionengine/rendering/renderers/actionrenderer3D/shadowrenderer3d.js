//actionengine/rendering/renderers/actionrenderer3D/shadowrenderer3d.js

class ShadowRenderer3D {
    constructor(gl, lightManager, glStateManager) {
        this.gl = gl;
        this.lightManager = lightManager;
        this.glStateManager = glStateManager;

        // Pre-allocated scratch array for valid objects — reused every frame
        // to avoid the per-frame allocation from objects.filter().
        this._validObjects = [];
    }

    /**
     * Render shadow maps for all shadow-casting lights
     * @param {Array} objects - Objects to render to shadow maps
     */
    render(objects) {
        // Early exit if no objects
        if (!objects || objects.length === 0) {
            return;
        }

        // Populate reusable scratch array instead of allocating a new one via filter().
        // This avoids a per-frame heap allocation (and eventual GC) in the shadow pass.
        const validObjects = this._validObjects;
        validObjects.length = 0;
        for (let i = 0; i < objects.length; i++) {
            const obj = objects[i];
            // castsShadow === false opts an object out (water surfaces, rain: a flat translucent sheet must not shade what it covers).
            // An object faded all the way out (alpha 0) is invisible and casts nothing either.
            if (obj && obj.castsShadow !== false && !(obj.alpha <= 0) && obj.triangles && obj.triangles.length > 0) {
                validObjects.push(obj);
            }
        }

        if (validObjects.length === 0) {
            return;
        }

        // Set up GL state for shadow rendering (no blending, depth writes enabled)
        this.glStateManager.setupState("shadow");

        // Find the casters that can share one instanced draw (same mesh, not animated) once for the whole frame; every cascade and
        // cube face below reuses the plan.
        this._plan = null;
        const anyLight = this.lightManager.directionalLights[0] || this.lightManager.pointLights[0];
        const objectRenderer = anyLight && anyLight.objectRenderer;
        if (objectRenderer && typeof objectRenderer.planShadowInstancing === "function") {
            this._plan = objectRenderer.planShadowInstancing(validObjects);
        }

        // Render directional light shadow maps
        this._renderDirectionalLightShadows(validObjects);

        // Render point light shadow maps
        this._renderPointLightShadows(validObjects);
        this._plan = null;

        // Reset state after shadow rendering
        this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null);
        this.gl.useProgram(null);
    }

    /**
     * Draw every caster into the light's current shadow target: batchable groups as instanced draws (when the light's shadow
     * program supports it), everything else one object at a time.
     * @private
     */
    _drawCasters(light, objects) {
        const plan = this._plan;
        if (plan && light.objectRenderer.drawShadowBatches(plan, light.shadowLocations, light.shadowProgram)) {
            const singles = plan.singles;
            for (let i = 0; i < singles.length; i++) light.renderObjectToShadowMap(singles[i]);
            return;
        }
        for (const object of objects) light.renderObjectToShadowMap(object);
    }

    /**
     * Render shadow maps for all directional lights
     * @private
     */
    _renderDirectionalLightShadows(objects) {
        for (const light of this.lightManager.directionalLights) {
            if (!light.getShadowsEnabled()) {
                continue;
            }

            // CSM: render each cascade into its own array layer. cascadeCount > 0 only when CSM is on
            // and a fit produced cascades this frame; otherwise fall through to the single-map pass.
            const cascadeCount = typeof light.getCascadeCount === "function" ? light.getCascadeCount() : 0;
            if (cascadeCount > 0) {
                for (let c = 0; c < cascadeCount; c++) {
                    light.beginCascadePass(c);
                    this._drawCasters(light, objects);
                    light.endShadowPass();
                }
                continue;
            }

            light.beginShadowPass();

            // Render objects to shadow map
            this._drawCasters(light, objects);

            light.endShadowPass();
        }
    }

    /**
     * Render shadow maps for all point lights (omnidirectional)
     * @private
     */
    _renderPointLightShadows(objects) {
        for (let lightIndex = 0; lightIndex < this.lightManager.pointLights.length; lightIndex++) {
            const light = this.lightManager.pointLights[lightIndex];

            if (!light.getShadowsEnabled()) {
                continue;
            }

            // For omnidirectional lights, render the shadow map for each face (6 faces for cubemap)
            for (let faceIndex = 0; faceIndex < 6; faceIndex++) {
                light.beginShadowPass(faceIndex, lightIndex);

                // Render objects to shadow map for this face
                this._drawCasters(light, objects);

                light.endShadowPass();
            }
        }
    }
}
