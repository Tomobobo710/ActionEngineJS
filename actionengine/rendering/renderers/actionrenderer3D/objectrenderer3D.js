//actionengine/rendering/renderers/actionrenderer3D/objectrenderer3D.js
class ObjectRenderer3D {
    /**
     * Merge duplicate vertex records at buffer-build time so the GPU gets indexed geometry instead
     * of the one-vertex-per-triangle-corner expansion this renderer used to upload unconditionally.
     * See the big comment in registerStaticMesh().
     *
     * Measured on the FPS single-player scene: 95,148 -> 48,254 vertex records (1.97x), verified
     * pixel-equivalent against the unmerged path (the only diff was the live fps counter and
     * in-flight physics between captures).
     *
     * NOTE the 1.97x: earlier estimates of ~6x came from hashing position+normal+colour only. The
     * real key must include tangent, uv, alpha, texture/material indices and bone indices+weights —
     * everything the shader reads per vertex — and those splits cost most of the theoretical win.
     *
     * Set to false to fall back to the original unmerged upload. Toggle it BEFORE meshes are baked;
     * meshes are cached on first sight and only re-baked when their triangle array reference
     * changes.
     *
     * Affects registerStaticMesh() only. updateStaticMesh() (the geometry-swap path) does NOT merge:
     * it writes with bufferSubData into buffers sized by the original bake, so a merged mesh is
     * fully rebuilt there instead (see the guard at the top of that method).
     */
    static MERGE_VERTICES = true;

    constructor(renderer, gl, programManager, lightManager) {
        this.renderer = renderer;
        this.gl = gl;
        this.programManager = programManager;
        this.lightManager = lightManager;
        this.materialTable = new MaterialTable(gl);   // every Material drawn: one row each (rendering/material.js)

        this.indexType = this.gl.UNSIGNED_INT;

        // UBO manager for animated objects
        this.uboManager = new UniformBufferManager(gl);

        // Cache for pre-computed uniform values
        this._uniformCache = {
            frame: -1,
            shaderProgram: null,
            camera: null,
            lightConfig: null,
            normalMapStrength: 1.0,
            matrices: {
                projection: Matrix4.create(),
                view: Matrix4.create(),
                model: Matrix4.create(),
                lightSpace: null
            }
        };

        this.stats = {
            objectsTotal: 0,
            objectsCulled: 0,
            uniformSetCount: 0
        };

        this._scratchVec3 = new Float32Array(3);
        this._scratchVec4 = new Float32Array(4);

        // Persistent geometry library (FAST PATH ONLY)
        this._meshLibrary = new Map();
        this._drawQueue = [];

        // Map triangle arrays to meshIds for automatic deduplication
        this._trianglesMap = new WeakMap(); // triangles array -> meshId
        this._meshIdCounter = 0;
        this._lastTriangles = new Map(); // meshId -> last triangle reference
    }

    /**
     * Get or assign a meshId based on triangle array reference
     * Automatically deduplicates identical triangle arrays
     * For objects with _stableMeshId (animated characters), uses that instead
     */
    getMeshIdForTriangles(triangles, stableMeshId = null) {
        if (!triangles) return null;

        // Use stable ID if provided (for animated objects like characters)
        if (stableMeshId) {
            return stableMeshId;
        }

        if (!this._trianglesMap.has(triangles)) {
            // First time seeing this triangle array, assign it a meshId
            const meshId = `mesh_${this._meshIdCounter++}`;
            this._trianglesMap.set(triangles, meshId);
            this._lastTriangles.set(meshId, triangles);
        }
        return this._trianglesMap.get(triangles);
    }

    queue(object, camera, currentTime) {
        if (!object) return;

        if (!this._frameInitialized) {
            this.stats.objectsTotal = 0;
            this.stats.objectsCulled = 0;
            this.stats.uniformSetCount = 0;
            this.stats.instancedDraws = 0;
            this.stats.instancedObjects = 0;

            this._drawQueue = [];
            this._frameInitialized = true;
            this._currentFrameTime = performance.now();
            this._camera = camera;

            if (!this._textureCache) this._textureCache = new Map();
            this._frameCount = (this._frameCount || 0) + 1;
        }

        const triangles = object.triangles;
        if (!triangles || triangles.length === 0) return;

        // Get meshId based on triangle array reference (automatic deduplication)
        // For animated objects, use their stable mesh ID instead
        const meshId = this.getMeshIdForTriangles(triangles, object._stableMeshId);
        if (!meshId) return;

        // AUTO-REGISTER: First time we see this meshId, bake it to GPU
        if (!this._meshLibrary.has(meshId)) {
            this.registerStaticMesh(meshId, triangles, object.isStatic, object._textureSet || null);
        } else {
            // Check if triangle reference changed (handles geometry swaps like bomb detonation)
            const lastTriangles = this._lastTriangles.get(meshId);
            if (lastTriangles !== triangles) {
                this.updateStaticMesh(meshId, triangles, object._textureSet || null);
                this._lastTriangles.set(meshId, triangles);
            }
        }

        const transform = object.transform;
        const queueEntry = {
            meshId: meshId,
            position: transform ? transform.position : { x: 0, y: 0, z: 0 },
            rotation: transform ? transform.rotation : { x: 0, y: 0, z: 0, w: 1 },
            scale: transform ? transform.scale || 1.0 : 1.0,
            alpha: object.alpha !== undefined ? object.alpha : 1.0,
            isStatic: object.isStatic,
            object: object // Store reference to object for bone matrix retrieval
        };

        this._drawQueue.push(queueEntry);

        this.stats.objectsTotal++;
    }

    /**
     * Register an object's mesh in the GPU library WITHOUT enqueueing it for the color pass. The
     * shadow pass looks meshes up by id (it assumes queue() already baked them), so a shadow-ONLY
     * caster — e.g. the first-person player body, which should cast/self-shadow but never be drawn
     * from inside our own head — must still get its mesh registered here. Mirrors the auto-register
     * half of queue() (mesh bake + geometry-swap refresh); skips the draw-queue push.
     */
    ensureMeshRegistered(object) {
        if (!object) return;
        const triangles = object.triangles;
        if (!triangles || triangles.length === 0) return;
        const meshId = this.getMeshIdForTriangles(triangles, object._stableMeshId);
        if (!meshId) return;
        if (!this._meshLibrary.has(meshId)) {
            this.registerStaticMesh(meshId, triangles, object.isStatic, object._textureSet || null);
        } else {
            const lastTriangles = this._lastTriangles.get(meshId);
            if (lastTriangles !== triangles) {
                this.updateStaticMesh(meshId, triangles, object._textureSet || null);
                this._lastTriangles.set(meshId, triangles);
            }
        }
    }

    /**
     * Register a mesh with the renderer for persistent GPU storage.
     */
    /**
     * One vertex record per triangle corner, for registerStaticMesh / updateStaticMesh. Each triangle's look reaches
     * the GPU as ONE material id (Material.of + this.materialTable): its row holds the texture layers and surface
     * numbers the shader reads.
     */
    _fillMesh(triangles, textureSet) {
        // A double-sided triangle is uploaded twice: as drawn, and mirrored (reversed winding, flipped normals) so its
        // back is a real front face. Culling, shadows, instancing and the see-through pass then need nothing special.
        const table = this.materialTable;
        const recTri = [], recMat = [], recFlip = [];
        for (let i = 0; i < triangles.length; i++) {
            const mat = Material.of(triangles[i], textureSet);
            recTri.push(triangles[i]); recMat.push(mat); recFlip.push(false);
            if (mat.doubleSided) { recTri.push(triangles[i]); recMat.push(mat); recFlip.push(true); }
        }
        const count = recTri.length;
        const positions = new Float32Array(count * 9);
        const normals = new Float32Array(count * 9);
        const tangents = new Float32Array(count * 12);   // xyz + handedness (w): bitangent = cross(normal, tangent) * w
        const colors = new Float32Array(count * 9);
        const alphas = new Float32Array(count * 3);
        const uvs = new Float32Array(count * 6);
        const uvs1 = new Float32Array(count * 6);         // second UV set (triangle.uvs1); a copy of the first when absent
        const materials = new Float32Array(count * 3);
        const boneIndices = new Int32Array(count * 12);   // 4 per vertex; zero weights skip skinning in the shader
        const boneWeights = new Float32Array(count * 12);

        // Game-defined custom attributes (CustomAttributeRegistry) - one Float32Array per registered
        // name, filled from triangle.custom[name] (or that attribute's default). Empty object/loop
        // when nothing is registered, so this costs nothing for scenes that never use it.
        const customNames = CustomAttributeRegistry.names();
        const customArrays = {};
        for (const name of customNames) customArrays[name] = new Float32Array(count * 3);

        let hasTextures = false;
        const materialSet = new Set();
        const opaqueIndices = [];
        const transparentIndices = [];
        const ORDER = [0, 1, 2], MIRROR = [0, 2, 1];

        for (let i = 0; i < count; i++) {
            const triangle = recTri[i];
            const flip = recFlip[i], ord = flip ? MIRROR : ORDER, sgn = flip ? -1 : 1;
            const base = i * 9;
            const baseInd = i * 3;
            const baseUV = i * 6;

            const color = triangle.color || "#FFFFFF";
            const triAlpha = triangle.alpha !== undefined ? triangle.alpha : 1.0;
            const hexColor = parseInt(color.substring(1), 16);
            const r = ((hexColor >> 16) & 255) / 255;
            const g = ((hexColor >> 8) & 255) / 255;
            const b = (hexColor & 255) / 255;
            const perVertexColor = triangle.vertexColors; // optional [{r,g,b}]x3 override per corner

            for (let v = 0; v < 3; v++) {
                const c = ord[v];
                const vert = triangle.vertices[c];
                const off = base + v * 3;
                positions[off] = vert.x;
                positions[off + 1] = vert.y;
                positions[off + 2] = vert.z;

                // smooth vertex normal when the triangle has them, else the face normal
                const vertexNormal =
                    triangle.vertexNormals && triangle.vertexNormals[c] ? triangle.vertexNormals[c] : triangle.normal;
                normals[off] = sgn * vertexNormal.x;
                normals[off + 1] = sgn * vertexNormal.y;
                normals[off + 2] = sgn * vertexNormal.z;

                const t4 = (i * 3 + v) * 4;
                if (triangle.tangents && triangle.tangents[c]) {
                    const tang = triangle.tangents[c];
                    tangents[t4] = tang.x;
                    tangents[t4 + 1] = tang.y;
                    tangents[t4 + 2] = tang.z;
                    tangents[t4 + 3] = (tang.w === undefined ? 1 : tang.w) * sgn;   // a mirrored back face keeps its bitangent
                } else {
                    tangents[t4] = 1;
                    tangents[t4 + 1] = 0;
                    tangents[t4 + 2] = 0;
                    tangents[t4 + 3] = sgn;
                }

                if (perVertexColor && perVertexColor[c]) {
                    colors[off] = perVertexColor[c].r;
                    colors[off + 1] = perVertexColor[c].g;
                    colors[off + 2] = perVertexColor[c].b;
                } else {
                    colors[off] = r;
                    colors[off + 1] = g;
                    colors[off + 2] = b;
                }

                alphas[baseInd + v] = triAlpha;
            }

            const mat = recMat[i];
            const matId = table.idOf(mat);
            materialSet.add(mat);
            if (mat.textureIndex >= 0) hasTextures = true;

            const uvsToUse = triangle.uvs || (triangle.material ? triangle.material.texCoords : null);
            if (uvsToUse) {
                for (let j = 0; j < 3; j++) {
                    const uv = uvsToUse[ord[j]];
                    uvs[baseUV + j * 2] = uv.u || uv.x || 0;
                    uvs[baseUV + j * 2 + 1] = uv.v || uv.y || 0;
                }
            } else {
                uvs[baseUV] = 0;
                uvs[baseUV + 1] = 0;
                uvs[baseUV + 2] = 1;
                uvs[baseUV + 3] = 0;
                uvs[baseUV + 4] = 0.5;
                uvs[baseUV + 5] = 1;
            }
            if (triangle.uvs1) {
                for (let j = 0; j < 3; j++) {
                    const uv = triangle.uvs1[ord[j]];
                    uvs1[baseUV + j * 2] = uv.u || uv.x || 0;
                    uvs1[baseUV + j * 2 + 1] = uv.v || uv.y || 0;
                }
            } else for (let j = 0; j < 6; j++) uvs1[baseUV + j] = uvs[baseUV + j];

            for (let j = 0; j < 3; j++) {
                materials[baseInd + j] = matId;
                for (const name of customNames) {
                    const def = CustomAttributeRegistry.get(name);
                    const v = triangle.custom && triangle.custom[name] !== undefined
                        ? triangle.custom[name] : def.defaultValue;
                    customArrays[name][baseInd + j] = v;
                }
            }

            if (triangle.jointData) {
                for (let v = 0; v < 3; v++) {
                    const joints = triangle.jointData[ord[v]], weights = triangle.weightData && triangle.weightData[ord[v]];
                    if (!joints) continue;
                    for (let j = 0; j < 4; j++) {
                        boneIndices[i * 12 + v * 4 + j] = joints[j] || 0;
                        boneWeights[i * 12 + v * 4 + j] = (weights && weights[j]) || 0;
                    }
                }
            }

            // Opaque and see-through triangles are indexed apart. See-through: alpha mode BLEND, or a triangle alpha below 1
            // (0 included) unless the mode is MASK or OPAQUE, which never blend.
            const mode = mat.alphaMode;
            const seeThrough = mode === "BLEND" || (triAlpha < 1.0 && mode !== "MASK" && mode !== "OPAQUE");
            if (seeThrough) transparentIndices.push(baseInd, baseInd + 1, baseInd + 2);
            else opaqueIndices.push(baseInd, baseInd + 1, baseInd + 2);
        }

        return { count, positions, normals, tangents, colors, alphas, uvs, uvs1, materials, boneIndices, boneWeights,
                 customNames, customArrays, opaqueIndices, transparentIndices, hasTextures, materialList: [...materialSet] };
    }

    registerStaticMesh(meshId, triangles, isStatic = true, textureSet = null) {
        if (this._meshLibrary.has(meshId)) return;

        const gl = this.gl;
        const usage = isStatic ? gl.STATIC_DRAW : gl.DYNAMIC_DRAW;

        const F = this._fillMesh(triangles, textureSet);
        const count = F.count;           // triangles uploaded: double-sided ones count twice
        const { positions, normals, tangents, colors, alphas, uvs, uvs1, materials, boneIndices, boneWeights,
                customNames, customArrays, opaqueIndices, transparentIndices } = F;
        const meshHasTextures = F.hasTextures;

        // ---------------------------------------------------------------------------------------
        // OPTIONAL VERTEX MERGE (ObjectRenderer3D.MERGE_VERTICES, default off).
        //
        // Everything above wrote ONE vertex record per triangle corner — 3 per triangle, nothing
        // shared, because Triangle owns its three Vector3s outright and has no index concept. On
        // smooth geometry that's ~5.5-6.2x more vertex records than there are distinct ones
        // (measured live: 97,260 -> 17,578 across a whole FPS frame).
        //
        // This pass leaves the attribute-filling loops above completely untouched and instead
        // COMPACTS their output: hash every corner on the full attribute tuple the shader reads,
        // keep the first occurrence, and rewrite the index buffer to point at it.
        //
        // Two invariants this must not break:
        //  1. The index buffer is also the OPAQUE/TRANSPARENT SORT. _drawTransparentList seeks with
        //     `transparentOffset = opaqueCount * 4`, so opaque indices must stay first and the
        //     counts must stay exact. Remapping indices in place preserves both (we rewrite what
        //     each index POINTS AT, never the order or the length of the index list).
        //  2. The merge key must include every per-vertex attribute, or two corners that differ in
        //     something the shader reads would collapse into one. Colour/alpha/texture/material
        //     indices are per-TRIANGLE here and replicated to corners, so they're part of the key —
        //     which is exactly why a two-tone sphere merges 3.09x instead of 6.18x.
        // ---------------------------------------------------------------------------------------
        let vertexCount = count * 3;
        let mergedFrom = 0;
        if (ObjectRenderer3D.MERGE_VERTICES && count > 0) {
            const n = count * 3;
            const remap = new Uint32Array(n); // old corner -> new vertex slot
            const seen = new Map();
            let next = 0;
            // Quantize floats so bit-noise doesn't defeat the hash. 1e-6 with a `+ 0` to collapse
            // -0 into 0 — the same trick ActionPhysicsSphere3D uses to weld the UV-sphere seam,
            // where sin(2*PI) = -2.4e-16 made the wrap column hash differently from the seam column.
            const q = (x) => Math.round(x * 1e6) / 1e6 + 0;
            for (let v = 0; v < n; v++) {
                const p3 = v * 3, p2 = v * 2, p4 = v * 4;
                const key =
                    q(positions[p3]) + "," + q(positions[p3 + 1]) + "," + q(positions[p3 + 2]) + "|" +
                    q(normals[p3]) + "," + q(normals[p3 + 1]) + "," + q(normals[p3 + 2]) + "|" +
                    q(tangents[p4]) + "," + q(tangents[p4 + 1]) + "," + q(tangents[p4 + 2]) + "," + tangents[p4 + 3] + "|" +
                    q(colors[p3]) + "," + q(colors[p3 + 1]) + "," + q(colors[p3 + 2]) + "|" +
                    alphas[v] + "|" + q(uvs[p2]) + "," + q(uvs[p2 + 1]) + "," + q(uvs1[p2]) + "," + q(uvs1[p2 + 1]) + "|" +
                    materials[v] + "|" +
                    boneIndices[p4] + "," + boneIndices[p4 + 1] + "," + boneIndices[p4 + 2] + "," + boneIndices[p4 + 3] + "|" +
                    boneWeights[p4] + "," + boneWeights[p4 + 1] + "," + boneWeights[p4 + 2] + "," + boneWeights[p4 + 3] +
                    (customNames.length ? "|" + customNames.map((n) => customArrays[n][v]).join(",") : "");
                let slot = seen.get(key);
                if (slot === undefined) {
                    slot = next++;
                    seen.set(key, slot);
                    // Compact in place: slot <= v always, so this never overwrites unread data.
                    const d3 = slot * 3, d2 = slot * 2, d4 = slot * 4;
                    positions[d3] = positions[p3]; positions[d3 + 1] = positions[p3 + 1]; positions[d3 + 2] = positions[p3 + 2];
                    normals[d3] = normals[p3]; normals[d3 + 1] = normals[p3 + 1]; normals[d3 + 2] = normals[p3 + 2];
                    tangents[d4] = tangents[p4]; tangents[d4 + 1] = tangents[p4 + 1]; tangents[d4 + 2] = tangents[p4 + 2]; tangents[d4 + 3] = tangents[p4 + 3];
                    colors[d3] = colors[p3]; colors[d3 + 1] = colors[p3 + 1]; colors[d3 + 2] = colors[p3 + 2];
                    alphas[slot] = alphas[v];
                    uvs[d2] = uvs[p2]; uvs[d2 + 1] = uvs[p2 + 1];
                    uvs1[d2] = uvs1[p2]; uvs1[d2 + 1] = uvs1[p2 + 1];
                    materials[slot] = materials[v];
                    for (let j = 0; j < 4; j++) {
                        boneIndices[d4 + j] = boneIndices[p4 + j];
                        boneWeights[d4 + j] = boneWeights[p4 + j];
                    }
                    for (const name of customNames) customArrays[name][slot] = customArrays[name][v];
                }
                remap[v] = slot;
            }
            // Point the existing indices at their merged slots. Order and length are untouched, so
            // the opaque-then-transparent partition and both counts survive exactly.
            for (let i = 0; i < opaqueIndices.length; i++) opaqueIndices[i] = remap[opaqueIndices[i]];
            for (let i = 0; i < transparentIndices.length; i++) transparentIndices[i] = remap[transparentIndices[i]];
            mergedFrom = n;
            vertexCount = next;
        }
        // Views trimmed to the live vertex count (no-op when merging is off).
        const sub = (arr, per) => (vertexCount * per === arr.length ? arr : arr.subarray(0, vertexCount * per));

        const mesh = {
            buffers: {
                position: gl.createBuffer(),
                normal: gl.createBuffer(),
                tangent: gl.createBuffer(),
                color: gl.createBuffer(),
                alpha: gl.createBuffer(),
                uv: gl.createBuffer(),
                uv1: gl.createBuffer(),
                material: gl.createBuffer(),
                boneIndices: gl.createBuffer(),
                boneWeights: gl.createBuffer(),
                indices: gl.createBuffer(),
                custom: Object.fromEntries(customNames.map((name) => [name, gl.createBuffer()]))
            },
            vaos: new Map(), // VAO per object shader program (keyed by WebGL program object)
            shadowVaos: new Map(), // VAO per shadow program (keyed by WebGL program object)
            // NOTE: `count` is the INDEX count (what the shadow pass hands to drawElements), which
            // is 3 per triangle whether or not vertices were merged — merging changes how many
            // vertex RECORDS exist, never how many indices are drawn.
            count: count * 3,
            vertexCount: vertexCount,
            mergedFrom: mergedFrom,
            hasTextures: meshHasTextures,
            materialList: F.materialList,     // every Material this mesh draws with (cutout check for the shadow pass)
            opaqueIndices: opaqueIndices,
            transparentIndices: transparentIndices,
            opaqueCount: opaqueIndices.length,
            transparentCount: transparentIndices.length
        };

        // Upload all buffer data
        const upload = (buf, data) => {
            gl.bindBuffer(gl.ARRAY_BUFFER, buf);
            gl.bufferData(gl.ARRAY_BUFFER, data, usage);
        };

        upload(mesh.buffers.position, sub(positions, 3));
        upload(mesh.buffers.normal, sub(normals, 3));
        upload(mesh.buffers.tangent, sub(tangents, 4));
        upload(mesh.buffers.color, sub(colors, 3));
        upload(mesh.buffers.alpha, sub(alphas, 1));
        upload(mesh.buffers.uv, sub(uvs, 2));
        upload(mesh.buffers.uv1, sub(uvs1, 2));
        upload(mesh.buffers.material, sub(materials, 1));
        upload(mesh.buffers.boneIndices, sub(boneIndices, 4));
        upload(mesh.buffers.boneWeights, sub(boneWeights, 4));
        for (const name of customNames) upload(mesh.buffers.custom[name], sub(customArrays[name], 1));

        // Build reordered index buffer: opaque indices first, then transparent
        const reorderedIndices = new Uint32Array(opaqueIndices.length + transparentIndices.length);
        let indexPos = 0;
        for (let i = 0; i < opaqueIndices.length; i++) {
            reorderedIndices[indexPos++] = opaqueIndices[i];
        }
        for (let i = 0; i < transparentIndices.length; i++) {
            reorderedIndices[indexPos++] = transparentIndices[i];
        }

        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.buffers.indices);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, reorderedIndices, gl.STATIC_DRAW);

        // VAO will be built lazily per-program when first needed
        // (in _drawEntryList, keyed by shader program to support variant switching)

        this._meshLibrary.set(meshId, mesh);
        // remember which triangles this is, or a mesh with a _stableMeshId looks changed on its second draw and uploads again
        this._lastTriangles.set(meshId, triangles);
    }

    /**
     * Build a VAO that captures all vertex attribute state for a mesh.
     * @param {Object} mesh - The mesh with its buffers
     * @param {Object} locs - Attribute location object from programManager
     * @returns {WebGLVertexArrayObject}
     */
    _buildVAO(mesh, locs, prog) {
        const gl = this.gl;
        const vao = gl.createVertexArray();
        gl.bindVertexArray(vao);

        // Bind all ARRAY_BUFFER attributes inside the VAO
        const bindAttr = (buf, loc, size, type, normalized) => {
            if (loc === -1 || loc === null || loc === undefined) return;
            gl.bindBuffer(gl.ARRAY_BUFFER, buf);
            if (type === gl.INT) {
                gl.vertexAttribIPointer(loc, size, type, 0, 0);
            } else {
                gl.vertexAttribPointer(loc, size, type, normalized, 0, 0);
            }
            gl.enableVertexAttribArray(loc);
        };

        bindAttr(mesh.buffers.position, locs.position, 3, gl.FLOAT, false);
        bindAttr(mesh.buffers.normal, locs.normal, 3, gl.FLOAT, false);
        bindAttr(mesh.buffers.tangent, locs.tangent, 4, gl.FLOAT, false);
        bindAttr(mesh.buffers.color, locs.color, 3, gl.FLOAT, false);
        bindAttr(mesh.buffers.alpha, locs.alpha, 1, gl.FLOAT, false);
        bindAttr(mesh.buffers.uv, locs.texCoord, 2, gl.FLOAT, false);
        if (mesh.buffers.uv1) bindAttr(mesh.buffers.uv1, locs.texCoord1, 2, gl.FLOAT, false);
        bindAttr(mesh.buffers.material, locs.material, 1, gl.FLOAT, false);
        bindAttr(mesh.buffers.boneIndices, locs.boneIndices, 4, gl.INT, false);
        bindAttr(mesh.buffers.boneWeights, locs.boneWeights, 4, gl.FLOAT, false);

        // Game-defined custom attributes (CustomAttributeRegistry). Only bound if the ACTIVE program
        // declares the matching `aCustom_<name>` attribute - bindAttr's loc===-1 guard makes this a
        // no-op for any program (like default/virtualboy) that doesn't know about a given name, so
        // adding a new custom attribute never affects shaders that don't use it.
        if (mesh.buffers.custom && prog) {
            for (const name of Object.keys(mesh.buffers.custom)) {
                const def = CustomAttributeRegistry.get(name);
                const loc = def ? gl.getAttribLocation(prog, def.glName) : -1;
                bindAttr(mesh.buffers.custom[name], loc, 1, gl.FLOAT, false);
            }
        }

        // Bind the index buffer inside the VAO so it's also captured
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.buffers.indices);

        gl.bindVertexArray(null);
        return vao;
    }

    /**
     * Build (or lazily rebuild) a shadow VAO for a given mesh + shadow program.
     * Shadow shaders only need position + boneIndices + boneWeights.
     * @param {Object} mesh
     * @param {Object} shadowLocs  - { position, boneIndices, boneWeights }
     * @param {WebGLProgram} program - shadow program (used as cache key)
     * @returns {WebGLVertexArrayObject}
     */
    buildShadowVAO(mesh, shadowLocs, program) {
        if (mesh.shadowVaos.has(program)) {
            return mesh.shadowVaos.get(program);
        }

        const gl = this.gl;
        const vao = gl.createVertexArray();
        gl.bindVertexArray(vao);

        // Position (always needed)
        if (shadowLocs.position !== -1 && shadowLocs.position !== null) {
            gl.bindBuffer(gl.ARRAY_BUFFER, mesh.buffers.position);
            gl.vertexAttribPointer(shadowLocs.position, 3, gl.FLOAT, false, 0, 0);
            gl.enableVertexAttribArray(shadowLocs.position);
        }

        // Bone attributes (skeletal animation support)
        if (shadowLocs.boneIndices !== -1 && shadowLocs.boneIndices !== null && mesh.buffers.boneIndices) {
            gl.bindBuffer(gl.ARRAY_BUFFER, mesh.buffers.boneIndices);
            gl.vertexAttribIPointer(shadowLocs.boneIndices, 4, gl.INT, 0, 0);
            gl.enableVertexAttribArray(shadowLocs.boneIndices);
        }
        if (shadowLocs.boneWeights !== -1 && shadowLocs.boneWeights !== null && mesh.buffers.boneWeights) {
            gl.bindBuffer(gl.ARRAY_BUFFER, mesh.buffers.boneWeights);
            gl.vertexAttribPointer(shadowLocs.boneWeights, 4, gl.FLOAT, false, 0, 0);
            gl.enableVertexAttribArray(shadowLocs.boneWeights);
        }

        // UVs and material id, for cutout materials (the shadow shader reads them only when uMasked is set)
        if (shadowLocs.maskUV !== -1 && shadowLocs.maskUV != null) {
            gl.bindBuffer(gl.ARRAY_BUFFER, mesh.buffers.uv);
            gl.vertexAttribPointer(shadowLocs.maskUV, 2, gl.FLOAT, false, 0, 0);
            gl.enableVertexAttribArray(shadowLocs.maskUV);
        }
        if (shadowLocs.maskUV1 !== -1 && shadowLocs.maskUV1 != null && mesh.buffers.uv1) {
            gl.bindBuffer(gl.ARRAY_BUFFER, mesh.buffers.uv1);
            gl.vertexAttribPointer(shadowLocs.maskUV1, 2, gl.FLOAT, false, 0, 0);
            gl.enableVertexAttribArray(shadowLocs.maskUV1);
        }
        if (shadowLocs.maskMaterial !== -1 && shadowLocs.maskMaterial != null) {
            gl.bindBuffer(gl.ARRAY_BUFFER, mesh.buffers.material);
            gl.vertexAttribPointer(shadowLocs.maskMaterial, 1, gl.FLOAT, false, 0, 0);
            gl.enableVertexAttribArray(shadowLocs.maskMaterial);
        }

        // Index buffer
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.buffers.indices);

        gl.bindVertexArray(null);
        mesh.shadowVaos.set(program, vao);
        return vao;
    }

    /**
     * Shadow passes: before drawing a mesh, say whether it has cutout (alpha MASK) materials, and if so bind what the
     * shadow shader needs to cut the holes: the MaterialTable and the drawing object's texture array.
     */
    bindShadowMask(mesh, textureSet, shadowLocs, program) {
        if (shadowLocs.masked == null) return;
        const on = !!(textureSet && textureSet.textureArray && mesh.materialList && mesh.materialList.some((m) => m.alphaMode === "MASK"));
        this.gl.uniform1i(shadowLocs.masked, on ? 1 : 0);
        if (!on) return;
        this.materialTable.sync();
        const gsm = this.renderer.glStateManager;
        gsm.bindTextureWithUniform("materialProperties", this.materialTable.texture, "TEXTURE_2D", program, "uMaterialPropertiesTexture");
        gsm.bindTextureWithUniform("textureArray", textureSet.textureArray, "TEXTURE_2D_ARRAY", program, "uTextureArray");
    }

    /**
     * Update an existing mesh's vertex data (Dynamic Path)
     */
    updateStaticMesh(meshId, triangles, textureSet = null) {
        const mesh = this._meshLibrary.get(meshId);
        if (!mesh) return;

        const gl = this.gl;
        const count = triangles.length;

        // A merged mesh, or any mesh whose triangle count changed, can't be updated in place via
        // bufferSubData (buffer is the wrong size / indices point at stale slots) — rebuild instead.
        if (mesh.mergedFrom || (mesh.count | 0) !== count * 3) {
            for (const b of Object.values(mesh.buffers)) {
                if (b instanceof WebGLBuffer) gl.deleteBuffer(b);
                else if (b && typeof b === 'object') for (const cb of Object.values(b)) gl.deleteBuffer(cb);
            }
            for (const v of mesh.vaos.values()) gl.deleteVertexArray(v);
            for (const v of mesh.shadowVaos.values()) gl.deleteVertexArray(v);
            this._meshLibrary.delete(meshId);
            this.registerStaticMesh(meshId, triangles, false, textureSet);
            return;
        }

        const F = this._fillMesh(triangles, textureSet);
        const { positions, normals, tangents, colors, alphas, uvs, uvs1, materials, boneIndices, boneWeights,
                customNames, customArrays, opaqueIndices, transparentIndices } = F;
        mesh.materialList = F.materialList;

        // Update mesh transparency tracking
        mesh.opaqueIndices = opaqueIndices;
        mesh.transparentIndices = transparentIndices;
        mesh.opaqueCount = opaqueIndices.length;
        mesh.transparentCount = transparentIndices.length;

        const update = (buf, data) => {
            gl.bindBuffer(gl.ARRAY_BUFFER, buf);
            gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
        };

        update(mesh.buffers.position, positions);
        update(mesh.buffers.normal, normals);
        update(mesh.buffers.tangent, tangents);
        update(mesh.buffers.color, colors);
        update(mesh.buffers.alpha, alphas);
        update(mesh.buffers.uv, uvs);
        if (mesh.buffers.uv1) update(mesh.buffers.uv1, uvs1);
        update(mesh.buffers.material, materials);
        update(mesh.buffers.boneIndices, boneIndices);
        update(mesh.buffers.boneWeights, boneWeights);
        if (mesh.buffers.custom) {
            for (const name of customNames) {
                if (mesh.buffers.custom[name]) update(mesh.buffers.custom[name], customArrays[name]);
            }
        }

        // Rebuild reordered index buffer: opaque indices first, then transparent
        const reorderedIndices = new Uint32Array(opaqueIndices.length + transparentIndices.length);
        let indexPos = 0;
        for (let i = 0; i < opaqueIndices.length; i++) {
            reorderedIndices[indexPos++] = opaqueIndices[i];
        }
        for (let i = 0; i < transparentIndices.length; i++) {
            reorderedIndices[indexPos++] = transparentIndices[i];
        }

        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.buffers.indices);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, reorderedIndices, gl.DYNAMIC_DRAW);

        // Rebuild the main VAO now that buffer data has changed.
        // Any shadow VAOs are also stale — delete and clear them so they're
        // rebuilt on next use with the updated index buffer.
        if (mesh.vaos) {
            for (const v of mesh.vaos.values()) gl.deleteVertexArray(v);
            mesh.vaos.clear();
        }
        if (mesh.shadowVaos) {
            for (const v of mesh.shadowVaos.values()) gl.deleteVertexArray(v);
            mesh.shadowVaos.clear();
        }

        // Clear VAOs so they're rebuilt with updated data on next draw
        // (keyed by shader program to support variant switching)
        if (mesh.vaos) {
            for (const v of mesh.vaos.values()) this.gl.deleteVertexArray(v);
            mesh.vaos.clear();
        }
    }

    render() {
        if (this._drawQueue.length > 0) {
            this.drawObjects(this._camera);
        }
    }

    drawObjects(camera) {
        const gl = this.gl;
        const ARRAY_BUFFER = gl.ARRAY_BUFFER;

        this.updateUniformCache(camera);
        const prog = this.programManager.getObjectProgram();
        const locs = this.programManager.getObjectLocations();
        gl.useProgram(prog);

        // Other passes (shadow maps, lights) rebind texture units between our passes, so the "already bound" memory of
        // setupObjectShader starts empty for each pass.
        this._boundTextureArray = null;

        this._setFrameConstantUniforms(locs, prog, camera);
        if (this.renderer.finishRenderer) this.renderer.finishRenderer.setSolid(prog, true);

        // Draw all opaque triangles from all objects first
        this._drawEntryList(this._drawQueue, locs, camera);

        // Store all objects for transparent pass (we'll filter by mesh transparency)
        this._transparentQueue = this._drawQueue;
    }

    // ================================================================================================================
    // AUTOMATIC GPU INSTANCING
    //
    // Objects that share a mesh (same `triangles` array, which is already how meshes are de-duplicated) and the same TextureSet are
    // drawn with ONE drawElementsInstanced call instead of one drawElements + uniform upload each. Nothing is asked of the game:
    // the engine finds the groups itself every frame, in the colour pass, the transparent pass and every shadow pass.
    //
    // An object is batched when it is not skeletally animated (no getBoneMatrices) and its scale is uniform. Everything else, and
    // any shader program that does not declare the uInstanced / uInstanceData uniforms (a custom variant), is drawn one at a time
    // exactly as before, so this can only ever make a frame cheaper.
    //
    // Per-instance data (position + uniform scale, rotation quaternion) is packed into a small float texture once per pass and read
    // in the vertex shader with gl_InstanceID, so it costs no vertex attribute slots (a shader with 16 attributes can still batch).
    // ================================================================================================================

    static get INSTANCE_FLOATS() { return 8; }      // (pos.xyz, uniform scale) + rotation quaternion = 2 RGBA32F texels
    static get INSTANCE_TEX_W() { return 1024; }    // texels per row of the instance-data texture (matches the shader)

    /**
     * RenderableObject.uniforms: sets this object's, and puts what an earlier object set and this one doesn't back to 0. Call it with
     * null after the last one. What a program has is asked once.
     */
    _setOwnUniforms(program, own) {
        const set = this._ownSet || (this._ownSet = new Map());
        for (const [name, u] of set) if (!own || own[name] == null) { u.data.fill(0); u.send(); set.delete(name); }
        if (!own) return;
        const known = this._ownUniforms || (this._ownUniforms = new WeakMap());
        let all = known.get(program);
        if (!all) known.set(program, (all = this._uniformsOf(program)));
        for (const name in own) {
            const u = all.get(name), value = own[name];
            if (value == null) continue;
            if (!u) {
                console.warn(`[ObjectRenderer3D] object.uniforms: the object shader has no uniform "${name}" for numbers, or doesn't use it`);
                all.set(name, { data: [], send() {} });         // said once
                continue;
            }
            if (typeof value === "number" || typeof value === "boolean") { u.data.fill(0); u.data[0] = value; }
            else for (let i = 0; i < u.data.length; i++) u.data[i] = value[i] || 0;
            u.send();
            set.set(name, u);
        }
    }

    /** name -> { data, send() } for every uniform of the program that takes numbers. */
    _uniformsOf(program) {
        const gl = this.gl, all = new Map();
        const kinds = {
            [gl.FLOAT]: [1, "uniform1fv"], [gl.FLOAT_VEC2]: [2, "uniform2fv"], [gl.FLOAT_VEC3]: [3, "uniform3fv"], [gl.FLOAT_VEC4]: [4, "uniform4fv"],
            [gl.INT]: [1, "uniform1iv"], [gl.INT_VEC2]: [2, "uniform2iv"], [gl.INT_VEC3]: [3, "uniform3iv"], [gl.INT_VEC4]: [4, "uniform4iv"],
            [gl.BOOL]: [1, "uniform1iv"], [gl.FLOAT_MAT3]: [9, "uniformMatrix3fv", true], [gl.FLOAT_MAT4]: [16, "uniformMatrix4fv", true]
        };
        for (let i = 0, n = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i < n; i++) {
            const info = gl.getActiveUniform(program, i), kind = kinds[info.type], at = kind && gl.getUniformLocation(program, info.name);
            if (!at) continue;                               // (a texture, or part of a block)
            const [size, call, matrix] = kind, data = new (call.endsWith("iv") ? Int32Array : Float32Array)(size * info.size);
            all.set(info.name.replace("[0]", ""), { data, send: matrix ? () => gl[call](at, false, data) : () => gl[call](at, data) });
        }
        return all;
    }

    /** Uniform scale of a queued transform, or -1 when it is non-uniform (not batchable). */
    _uniformScaleOf(scale) {
        if (scale === undefined || scale === null) return 1;
        if (typeof scale === "number") return scale;
        const x = scale.x, y = scale.y, z = scale.z;
        if (x === undefined) return 1;
        return x === y && y === z ? x : -1;
    }

    _canInstanceProgram(locs) {
        return !!locs && !!locs.instanced && !!locs.instData && !!locs.instBase && this.instancingEnabled !== false;
    }

    _instanceStore(name) {
        if (!this._instStores) this._instStores = {};
        let st = this._instStores[name];
        if (!st) st = this._instStores[name] = { tex: this.gl.createTexture(), data: new Float32Array(ObjectRenderer3D.INSTANCE_TEX_W * 4), n: 0, texRows: 0 };
        return st;
    }

    /** Make room for `count` more instances in the store (keeps what is already packed). */
    _instReserve(st, count) {
        const rowFloats = ObjectRenderer3D.INSTANCE_TEX_W * 4;
        const need = Math.ceil(((st.n + count) * ObjectRenderer3D.INSTANCE_FLOATS) / rowFloats) * rowFloats;
        if (need > st.data.length) {
            const grown = new Float32Array(Math.max(need, st.data.length * 2));
            grown.set(st.data.subarray(0, st.n * ObjectRenderer3D.INSTANCE_FLOATS));
            st.data = grown;
        }
    }

    _instPush(st, pos, rot, uniformScale) {
        const d = st.data, o = st.n * ObjectRenderer3D.INSTANCE_FLOATS;
        if (pos) { d[o] = pos.x; d[o + 1] = pos.y; d[o + 2] = pos.z; } else { d[o] = 0; d[o + 1] = 0; d[o + 2] = 0; }
        d[o + 3] = uniformScale;
        if (rot) { d[o + 4] = rot.x; d[o + 5] = rot.y; d[o + 6] = rot.z; d[o + 7] = rot.w; } else { d[o + 4] = 0; d[o + 5] = 0; d[o + 6] = 0; d[o + 7] = 1; }
        st.n++;
    }

    _instUpload(st) {
        if (st.n === 0) return;
        const gl = this.gl, W = ObjectRenderer3D.INSTANCE_TEX_W;
        const rows = Math.ceil((st.n * 2) / W);
        const gm = this.renderer.glStateManager;
        gl.activeTexture(gl.TEXTURE0 + gm.getTextureUnit("instanceData"));
        gl.bindTexture(gl.TEXTURE_2D, st.tex);
        if (rows > st.texRows) {
            // (re)allocate with headroom so a growing crowd does not reallocate every frame
            const alloc = Math.max(rows, st.texRows * 2, 4);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, W, alloc, 0, gl.RGBA, gl.FLOAT, null);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            st.texRows = alloc;
        }
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, W, rows, gl.RGBA, gl.FLOAT, st.data.subarray(0, rows * W * 4));
    }

    /** Make the store's texture the one the CURRENT program samples (once per pass; the unit is reserved for it). */
    _instAttach(locs, st, program) {
        this.renderer.glStateManager.bindTextureWithUniform("instanceData", st.tex, "TEXTURE_2D", program, "uInstanceData");
    }

    /** The instancing uniform on / off for the current program (once around a batch of runs, not per run). */
    _instMode(locs, on) {
        this.gl.uniform1i(locs.instanced, on ? 1 : 0);
    }

    /** Upload new or changed Materials and bind the table every object-shader pass reads. */
    _bindMaterialTable(locs, program) {
        this.materialTable.sync();
        if (locs.materialPropertiesTexture === -1 || locs.materialPropertiesTexture === null) return;
        this.renderer.glStateManager.bindTextureWithUniform("materialProperties", this.materialTable.texture, "TEXTURE_2D", program, "uMaterialPropertiesTexture");
    }

    /** Bind a TextureSet's texture array if it is not what this pass already has bound. */
    _bindMaterialSet(textureSet, locs, program) {
        if (!textureSet) return;
        if (textureSet.textureArray && textureSet.textureArray !== this._boundTextureArray && locs.textureArray !== -1 && locs.textureArray !== null) {
            this._boundTextureArray = textureSet.textureArray;
            this.renderer.glStateManager.bindTextureWithUniform("textureArray", textureSet.textureArray, "TEXTURE_2D_ARRAY", program, "uTextureArray");
        }
    }

    /** Switch the current program into instanced mode, reading from `firstInstance` of the store. Undo with _instUnbind. */
    _instBind(locs, firstInstance) {
        const gl = this.gl;
        gl.uniform1i(locs.instBase, firstInstance);
        gl.uniform1i(locs.instanced, 1);
    }

    _instUnbind(locs) {
        this.gl.uniform1i(locs.instanced, 0);
    }

    /**
     * Draw one pass over the queue (opaque or transparent indices of every mesh), instancing wherever the engine can.
     */
    _drawMeshGroups(list, locs, camera, transparentPass) {
        const gl = this.gl;
        const prog = this.programManager.getObjectProgram();
        const canInstance = this._canInstanceProgram(locs);

        // OBJECT ALPHA (RenderableObject.alpha): an object below 1 is "faded". It skips the opaque pass and is drawn WHOLE (every
        // triangle) in the transparent pass, with uObjectAlpha multiplying each triangle's own alpha. Faded objects are always
        // drawn singly (never instanced). An object at alpha 0 is not drawn.
        const faded = (e) => e.alpha < 1;

        // Group entries by meshId so each mesh's VAO is bound only once
        const entriesByMeshId = new Map();
        for (const entry of list) {
            if (entry.alpha <= 0) continue;
            if (transparentPass) {
                const m = this._meshLibrary.get(entry.meshId);
                if (!m || (m.transparentCount === 0 && !faded(entry))) continue;
            } else if (faded(entry)) continue;
            let g = entriesByMeshId.get(entry.meshId);
            if (!g) entriesByMeshId.set(entry.meshId, (g = []));
            g.push(entry);
        }

        // Plan: per mesh, runs of >= 2 batchable entries sharing a TextureSet become one instanced draw; the rest stay single.
        const st = canInstance ? this._instanceStore("color") : null;
        if (st) st.n = 0;
        const plan = [];
        for (const [meshId, entries] of entriesByMeshId) {
            const mesh = this._meshLibrary.get(meshId);
            if (!mesh || entries.length === 0) continue;
            let singles = entries, runs = null;
            if (canInstance && entries.length > 1) {
                const bySet = new Map();
                singles = [];
                for (const e of entries) {
                    const o = e.object;
                    const us = o && typeof o.getBoneMatrices !== "function" && !o.uniforms && !faded(e) ? this._uniformScaleOf(e.scale) : -1;
                    if (us < 0) { singles.push(e); continue; }
                    const key = o._textureSet || null;
                    let r = bySet.get(key);
                    if (!r) bySet.set(key, (r = []));
                    r.push(e);
                }
                for (const r of bySet.values()) {
                    if (r.length < 2) { singles.push(r[0]); continue; }
                    this._instReserve(st, r.length);
                    const first = st.n;
                    for (const e of r) this._instPush(st, e.position, e.rotation, this._uniformScaleOf(e.scale));
                    (runs || (runs = [])).push({ entries: r, first });
                }
            }
            plan.push({ mesh, singles, runs });
        }
        if (st) { this._instUpload(st); if (st.n > 0) this._instAttach(locs, st, prog); }

        // The program is known for the whole pass: setupObjectShader reads it from here instead of asking the driver per object.
        this._activeProgram = prog;
        const vaoOf = (mesh) => {
            let vao = mesh.vaos.get(prog);
            if (!vao) { vao = this._buildVAO(mesh, locs, prog); mesh.vaos.set(prog, vao); }
            return vao;
        };
        const countOf = (mesh) => (transparentPass ? mesh.transparentCount : mesh.opaqueCount);
        const offsetOf = (mesh) => (transparentPass ? mesh.opaqueCount * 4 : 0);     // transparent triangles are packed after the opaque ones (uint32)

        // sweep 1: single draws (the instancing uniform is off)
        let anyRuns = false, alphaSet = false, ownSet = false;
        for (const { mesh, singles, runs } of plan) {
            if (runs) anyRuns = true;
            if (!singles.length) continue;
            // ONE call instead of ~26 bindBuffer/vertexAttribPointer/enableVertexAttribArray calls
            gl.bindVertexArray(vaoOf(mesh));
            for (const entry of singles) {
                const f = transparentPass && faded(entry);
                // a faded object draws all its triangles (opaque ones first in the index buffer, then the transparent ones)
                const count = f ? mesh.opaqueCount + mesh.transparentCount : countOf(mesh), byteOffset = f ? 0 : offsetOf(mesh);
                this.setupObjectShader(locs, camera, -1, entry.position, entry.rotation, entry.scale, entry.object);
                if (locs.objectAlpha && (f || alphaSet)) { gl.uniform1f(locs.objectAlpha, f ? entry.alpha : 1.0); alphaSet = f; }
                const own = (entry.object && entry.object.uniforms) || null;
                if (own || ownSet) { this._setOwnUniforms(prog, own); ownSet = !!own; }
                if (count > 0) gl.drawElements(gl.TRIANGLES, count, this.indexType, byteOffset);
            }
        }
        if (alphaSet) gl.uniform1f(locs.objectAlpha, 1.0);
        if (ownSet) this._setOwnUniforms(prog, null);

        // sweep 2: every instanced run back to back. The instancing uniform goes on ONCE, the default (non-animated) bone block is bound once,
        // a run only needs its material textures (cached) and where its instances start; none of the per-object transform uniforms.
        if (anyRuns) {
            this._instMode(locs, true);
            this.uboManager.bindDefaultUBO(prog);
            for (const { mesh, runs } of plan) {
                if (!runs) continue;
                const count = countOf(mesh);
                if (!(count > 0)) continue;
                const byteOffset = offsetOf(mesh);
                gl.bindVertexArray(vaoOf(mesh));
                for (const run of runs) {
                    this._bindMaterialSet(run.entries[0].object._textureSet, locs, prog);
                    gl.uniform1i(locs.instBase, run.first);
                    gl.drawElementsInstanced(gl.TRIANGLES, count, this.indexType, byteOffset, run.entries.length);
                    this.stats.instancedDraws = (this.stats.instancedDraws | 0) + 1;
                    this.stats.instancedObjects = (this.stats.instancedObjects | 0) + run.entries.length;
                }
            }
            this._instMode(locs, false);
        }
        this._activeProgram = null;

        gl.bindVertexArray(null);
    }

    _drawEntryList(list, locs, camera) {
        this._drawMeshGroups(list, locs, camera, false);
    }

    _drawTransparentList(list, locs, camera) {
        this._drawMeshGroups(list, locs, camera, true);
    }

    /**
     * SHADOW PASSES. Called once per frame by ShadowRenderer3D with every shadow caster: finds the batchable groups (same mesh,
     * not animated, uniform scale), packs their transforms into one buffer and returns a plan the shadow passes reuse for every
     * cascade / cube face. `singles` are the casters that still draw one at a time.
     */
    planShadowInstancing(objects) {
        if (this.instancingEnabled === false) return null;
        const st = this._instanceStore("shadow");
        st.n = 0;
        const groups = new Map(), singles = [];
        for (let i = 0; i < objects.length; i++) {
            const o = objects[i];
            const tr = o.transform;
            const us = typeof o.getBoneMatrices !== "function" ? this._uniformScaleOf(tr ? tr.scale : 1) : -1;
            if (us < 0) { singles.push(o); continue; }
            const meshId = this.getMeshIdForTriangles(o.triangles, o._stableMeshId);
            const mesh = meshId ? this._meshLibrary.get(meshId) : null;
            if (!mesh) { singles.push(o); continue; }
            let g = groups.get(meshId);
            if (!g) groups.set(meshId, (g = []));
            g.push(o);
        }
        const batches = [];
        for (const [meshId, g] of groups) {
            if (g.length < 2) { singles.push(g[0]); continue; }
            this._instReserve(st, g.length);
            const first = st.n;
            for (const o of g) {
                const tr = o.transform;
                this._instPush(st, tr ? tr.position : null, tr ? tr.rotation : null, this._uniformScaleOf(tr ? tr.scale : 1));
            }
            batches.push({ meshId, objects: g, first, count: g.length });
        }
        if (batches.length === 0) return null;
        this._instUpload(st);
        return { batches, singles, store: st };
    }

    /**
     * Draw a shadow plan's batches with the light's CURRENT shadow program. Returns false (drawing nothing) when that program
     * does not support instancing, so the caller draws the batched objects individually instead.
     */
    drawShadowBatches(plan, shadowLocs, shadowProgram) {
        if (!plan || !this._canInstanceProgram(shadowLocs)) return false;
        const gl = this.gl;
        this._instAttach(shadowLocs, plan.store, shadowProgram);
        this._instMode(shadowLocs, true);
        for (const batch of plan.batches) {
            const mesh = this._meshLibrary.get(batch.meshId);
            if (!mesh) continue;
            gl.bindVertexArray(this.buildShadowVAO(mesh, shadowLocs, shadowProgram));
            this.bindShadowMask(mesh, batch.objects[0]._textureSet || null, shadowLocs, shadowProgram);
            gl.uniform1i(shadowLocs.instBase, batch.first);
            gl.drawElementsInstanced(gl.TRIANGLES, mesh.count, gl.UNSIGNED_INT, 0, batch.count);
        }
        this._instMode(shadowLocs, false);
        gl.bindVertexArray(null);
        return true;
    }

    _finalizeFrame() {
        this._frameInitialized = false;
        this._drawQueue = [];
        this._transparentQueue = [];
    }

    updateUniformCache(camera) {
        const program = this.programManager.getObjectProgram();

        // ADDITIVE (FPS viewmodel): when a projection override is active we must always
        // rebuild the cache so the override is applied, never serve a cached projection.
        const usingProjectionOverride = !!this._projectionOverride;

        if (
            !usingProjectionOverride &&
            this._uniformCache.frame === this._frameCount &&
            this._uniformCache.shaderProgram === program &&
            this._uniformCache.camera === camera
        ) {
            return;
        }

        this._uniformCache.frame = this._frameCount;
        this._uniformCache.shaderProgram = program;
        this._uniformCache.camera = camera;

        if (usingProjectionOverride) {
            const src = this._projectionOverride;
            const dst = this._uniformCache.matrices.projection;
            for (let i = 0; i < 16; i++) dst[i] = src[i];
        } else {
            // near defaults to 0.1 (a sane absolute distance at player scale 1) but is NOT itself scale-
            // aware — a caller with a scaled-down character (see Game.action_draw) sets camera.near from
            // the live scale each frame, same idea as viewmodelOptions.near, so nearby geometry isn't
            // clipped away by a near plane sized for a full-scale player.
            ActionCamera.projection(camera, Game.WIDTH / Game.HEIGHT, this._uniformCache.matrices.projection);
        }
        // _viewOverride mirrors _projectionOverride (used by the viewmodel pass): when set, the
        // caller supplies the exact view matrix instead of us rebuilding it from position/target.
        // WebXR uses this to feed each eye's world-to-eye matrix (XRView.transform.inverse.matrix)
        // verbatim, since a stereo view can't be reconstructed from a single lookAt. Null = unchanged.
        if (this._viewOverride) {
            const src = this._viewOverride;
            const dst = this._uniformCache.matrices.view;
            for (let i = 0; i < 16; i++) dst[i] = src[i];
        } else {
            Matrix4.lookAt(
                this._uniformCache.matrices.view,
                camera.position.toArray(),
                camera.target.toArray(),
                camera.up.toArray()
            );
        }
        Matrix4.identity(this._uniformCache.matrices.model);

        if (this.lightManager.isMainDirectionalLightEnabled() && this.lightManager.getMainDirectionalLight()) {
            this._uniformCache.lightConfig = this.lightManager.getLightConfig();
            this._uniformCache.lightDir = this.lightManager.getLightDir();
            this._uniformCache.matrices.lightSpace = this.lightManager.getLightSpaceMatrix();
        } else {
            this._uniformCache.lightConfig = null;
            this._uniformCache.lightDir = null;
            this._uniformCache.matrices.lightSpace = null;
        }

        const materialConfig = this.lightManager.constants.MATERIAL;
        this._uniformCache.roughness = materialConfig.ROUGHNESS.value;
        this._uniformCache.metallic = materialConfig.METALLIC.value;
        this._uniformCache.ior = materialConfig.IOR.value;
        this._uniformCache.transmission = materialConfig.TRANSMISSION.value;
    }

    _setFrameConstantUniforms(locations, program, camera) {
        const gl = this.gl;
        if (locations.objectAlpha) gl.uniform1f(locations.objectAlpha, 1.0);   // per-object alpha: opaque unless a draw says otherwise
        if (locations.peelMode) gl.uniform1i(locations.peelMode, 0);           // depth peeling only inside drawTransparent
        if (locations.time) gl.uniform1f(locations.time, performance.now() / 1000);   // material scroll layers
        gl.uniformMatrix4fv(locations.projectionMatrix, false, this._uniformCache.matrices.projection);
        gl.uniformMatrix4fv(locations.viewMatrix, false, this._uniformCache.matrices.view);

        if (locations.cameraPos !== -1 && locations.cameraPos !== null) {
            gl.uniform3fv(locations.cameraPos, camera.position.toArray());
        }
        if (locations.farPlane !== -1 && locations.farPlane !== null) {
            gl.uniform1f(locations.farPlane, ActionCamera.farOf(camera));
        }
        if (locations.time !== -1 && locations.time !== null) {
            gl.uniform1f(locations.time, this.renderer ? this.renderer.currentTime : 0);
        }
        // NOTE: uPointShadowFarPlane{0..3} is set PER-LIGHT by each ActionOmnidirectionalShadowLight
        // (= its radius, matching the far its cube map was rendered with). Do NOT hardcode it here —
        // a fixed 500 made the receiver disagree with the per-light cube depth and broke point shadows.

        const config = this._uniformCache.lightConfig;
        const mainLightEnabled =
            this.lightManager.isMainDirectionalLightEnabled() && this.lightManager.getMainDirectionalLight() !== null;

        if (locations.shadowsEnabled !== -1 && locations.shadowsEnabled !== null) {
            gl.uniform1i(locations.shadowsEnabled, mainLightEnabled && this.renderer.shadowsEnabled ? 1 : 0);
        }
        const dirLightEnabledLoc = gl.getUniformLocation(this.programManager.getObjectProgram(), "uDirectionalLightEnabled");
        if (dirLightEnabledLoc !== null) {
            gl.uniform1i(dirLightEnabledLoc, mainLightEnabled ? 1 : 0);
        }
        if (
            locations.lightDir !== -1 &&
            locations.lightDir !== null &&
            mainLightEnabled &&
            this._uniformCache.lightDir
        ) {
            gl.uniform3fv(locations.lightDir, this._uniformCache.lightDir.toArray());
        }
        if (
            locations.lightIntensity !== -1 &&
            locations.lightIntensity !== null &&
            mainLightEnabled &&
            config &&
            config.INTENSITY !== undefined
        ) {
            gl.uniform1f(locations.lightIntensity, config.INTENSITY);
        }
        if (
            locations.lightColor !== -1 &&
            locations.lightColor !== null &&
            mainLightEnabled &&
            config &&
            config.COLOR
        ) {
            gl.uniform3fv(locations.lightColor, [config.COLOR.x, config.COLOR.y, config.COLOR.z]);
        }

        if (locations.roughness !== -1 && locations.roughness !== null)
            gl.uniform1f(locations.roughness, this._uniformCache.roughness);
        if (locations.metallic !== -1 && locations.metallic !== null)
            gl.uniform1f(locations.metallic, this._uniformCache.metallic);
        if (locations.ior !== -1 && locations.ior !== null) gl.uniform1f(locations.ior, this._uniformCache.ior);
        if (locations.transmission !== -1 && locations.transmission !== null)
            gl.uniform1f(locations.transmission, this._uniformCache.transmission);
        if (locations.normalMapStrength !== -1 && locations.normalMapStrength !== null)
            gl.uniform1f(locations.normalMapStrength, lightingConstants.MATERIAL.NORMAL_MAP_STRENGTH.value);

        if (locations.directionalLightAttenuation !== -1 && locations.directionalLightAttenuation !== null) {
            gl.uniform1i(
                locations.directionalLightAttenuation,
                this.lightManager.constants.DEBUG.DIRECTIONAL_LIGHT_ATTENUATION ? 1 : 0
            );
        }

        if (locations.ambientIntensity !== -1 && locations.ambientIntensity !== null) {
            const ambientIntensity =
                this.lightManager.constants.AMBIENT_INTENSITY !== undefined
                    ? this.lightManager.constants.AMBIENT_INTENSITY
                    : 0.3;
            gl.uniform1f(locations.ambientIntensity, ambientIntensity);
        }

        // Hemisphere ambient tints + tonemap/exposure (new linear-HDR color pipeline)
        const C = this.lightManager.constants;
        if (locations.ambientSkyColor !== -1 && locations.ambientSkyColor !== null) {
            const s = C.AMBIENT_SKY_COLOR || { r: 0.55, g: 0.65, b: 0.85 };
            gl.uniform3f(locations.ambientSkyColor, s.r, s.g, s.b);
        }
        if (locations.ambientGroundColor !== -1 && locations.ambientGroundColor !== null) {
            const g2 = C.AMBIENT_GROUND_COLOR || { r: 0.35, g: 0.30, b: 0.25 };
            gl.uniform3f(locations.ambientGroundColor, g2.r, g2.g, g2.b);
        }
        SkyRenderer3D.setUniforms(gl, program, SkyRenderer3D.resolve(C));   // the sky surfaces reflect
        if (locations.exposure !== -1 && locations.exposure !== null) {
            gl.uniform1f(locations.exposure, C.EXPOSURE !== undefined ? C.EXPOSURE.value : 1.0);
        }
        if (locations.tonemapEnabled !== -1 && locations.tonemapEnabled !== null) {
            gl.uniform1i(locations.tonemapEnabled, C.TONEMAP ? 1 : 0);
        }
        if (this.renderer.finishRenderer) this.renderer.finishRenderer.setUniforms(program);

        if (locations.shadowDarkness !== -1 && locations.shadowDarkness !== null) {
            const shadowDarkness =
                this.lightManager.constants.SHADOW_DARKNESS !== undefined
                    ? this.lightManager.constants.SHADOW_DARKNESS
                    : 0.8;
            gl.uniform1f(locations.shadowDarkness, shadowDarkness);
        }

        this._setShadowUniforms();

        this._bindMaterialTable(locations, program);

        if (
            this.lightManager.directionalLightDataTexture &&
            locations.directionalLightData !== -1 &&
            locations.directionalLightData !== null
        ) {
            this.renderer.glStateManager.bindTextureWithUniform(
                "directionalLightData",
                this.lightManager.directionalLightDataTexture,
                "TEXTURE_2D",
                program,
                "uDirectionalLightData"
            );
        }

        if (
            this.lightManager.pointLightDataTexture &&
            locations.pointLightData !== -1 &&
            locations.pointLightData !== null
        ) {
            this.renderer.glStateManager.bindTextureWithUniform(
                "pointLightData",
                this.lightManager.pointLightDataTexture,
                "TEXTURE_2D",
                program,
                "uPointLightData"
            );
        }

        const texArray = this.renderer.textureManager.textureArray || this.renderer.textureArray;
        if (texArray && locations.textureArray !== -1 && locations.textureArray !== null) {
            this.renderer.glStateManager.bindTextureWithUniform(
                "textureArray",
                texArray,
                "TEXTURE_2D_ARRAY",
                program,
                "uTextureArray"
            );
        }
    }

    setupObjectShader(
        locations,
        camera,
        unused_idx = -1,
        posOverride = null,
        rotOverride = null,
        scaleOverride = null,
        object = null
    ) {
        const gl = this.gl;
        const pos = posOverride;
        const rot = rotOverride;
        const scale = scaleOverride;

        if (locations.modelPos !== -1 && locations.modelPos !== null) {
            const v = this._scratchVec3;
            if (pos) {
                v[0] = pos.x;
                v[1] = pos.y;
                v[2] = pos.z;
            } else {
                v[0] = 0;
                v[1] = 0;
                v[2] = 0;
            }
            gl.uniform3fv(locations.modelPos, v);
        }
        if (locations.modelRotation !== -1 && locations.modelRotation !== null) {
            const v = this._scratchVec4;
            if (rot) {
                v[0] = rot.x;
                v[1] = rot.y;
                v[2] = rot.z;
                v[3] = rot.w;
            } else {
                v[0] = 0;
                v[1] = 0;
                v[2] = 0;
                v[3] = 1;
            }
            gl.uniform4fv(locations.modelRotation, v);
        }
        if (locations.modelScale !== -1 && locations.modelScale !== null) {
            const v = this._scratchVec3;
            if (scale) {
                v[0] = scale.x !== undefined ? scale.x : scale;
                v[1] = scale.y !== undefined ? scale.y : scale;
                v[2] = scale.z !== undefined ? scale.z : scale;
            } else {
                v[0] = 1;
                v[1] = 1;
                v[2] = 1;
            }
            gl.uniform3fv(locations.modelScale, v);
        }

        // Handle bone matrices for animated objects
        const currentProgram = this._activeProgram || gl.getParameter(gl.CURRENT_PROGRAM);

        // Use object's TextureSet if available
        const textureSet = object && object._textureSet ? object._textureSet : null;
        const locs = this.programManager.getObjectLocations();
        const program = currentProgram || this.programManager.getObjectProgram();

        // Bind texture array from TextureSet (same rule)
        if (
            textureSet &&
            textureSet.textureArray &&
            textureSet.textureArray !== this._boundTextureArray &&
            locs.textureArray !== -1 &&
            locs.textureArray !== null
        ) {
            this._boundTextureArray = textureSet.textureArray;
            this.renderer.glStateManager.bindTextureWithUniform(
                "textureArray",
                textureSet.textureArray,
                "TEXTURE_2D_ARRAY",
                program,
                "uTextureArray"
            );
        }

        if (object && typeof object.getBoneMatrices === "function") {
            const objectId = object._stableMeshId;

            // Create UBO for this animated object if it doesn't exist
            if (!this.uboManager.getUBOInfo(objectId)) {
                this.uboManager.createAnimatedObjectUBO(objectId);
            }

            // Update UBO with current bone matrices
            const boneMatrices = object.getBoneMatrices();
            this.uboManager.updateAnimatedObjectMatrices(objectId, this._flattenMatrices(boneMatrices));

            // Bind UBO to shader
            this.uboManager.bindAnimatedObjectUBO(objectId, currentProgram);
        } else {
            // Bind default UBO for non-animated objects
            this.uboManager.bindDefaultUBO(currentProgram);
        }

        this.stats.uniformSetCount++;
    }

    // Helper to flatten array of Matrix4 objects to flat Float32Array for GL upload
    _flattenMatrices(matrices) {
        const flat = new Float32Array(256 * 16); // 256 matrices * 16 floats per matrix
        for (let i = 0; i < Math.min(matrices.length, 256); i++) {
            const m = matrices[i];
            const offset = i * 16;
            if (m) {
                for (let j = 0; j < 16; j++) {
                    // Identity where there is nothing. A 0 is something: a bone turned by 90 degrees has them on the diagonal
                    const v = m[j];
                    flat[offset + j] = v === undefined || v !== v ? (j % 5 === 0 ? 1 : 0) : v;
                }
            } else {
                // Identity matrix
                for (let j = 0; j < 16; j++) {
                    flat[offset + j] = j % 5 === 0 ? 1 : 0;
                }
            }
        }
        return flat;
    }

    _setShadowUniforms() {
        const gl = this.gl;
        const locs = this.programManager.getShadowUniformLocations();
        const constants = this.lightManager.constants;

        if (locs.shadowSoftness !== null) gl.uniform1f(locs.shadowSoftness, constants.SHADOW_FILTERING.SOFTNESS.value);
        if (locs.pcfSize !== null) gl.uniform1i(locs.pcfSize, constants.SHADOW_FILTERING.PCF.SIZE.value);
        if (locs.pcfEnabled !== null) gl.uniform1i(locs.pcfEnabled, constants.SHADOW_FILTERING.PCF.ENABLED ? 1 : 0);
        // NOTE: uShadowSlopeScaleBias (the slope bias BASE) is now uploaded per-frame by the
        // directional light's applyToShader from the fit (slope slack texels × texel/far), so it's
        // geometry-derived like the flat bias — not a static constant. Here we only push the clamp.
        if (locs.shadowSlopeClamp !== null)
            gl.uniform1f(locs.shadowSlopeClamp, constants.SHADOW_MAP.SLOPE_CLAMP.value);
        if (locs.shadowPcssMax !== null)
            gl.uniform1f(locs.shadowPcssMax, constants.SHADOW_FILTERING.PCSS_MAX_TEXELS.value);
    }

    drawObject(locations, indexCount, offset = 0) {
        const gl = this.gl;
        gl.drawElements(gl.TRIANGLES, indexCount, this.indexType, offset);
    }

    drawTransparent(camera) {
        if (!this._transparentQueue || this._transparentQueue.length === 0) return;
        const gl = this.gl;
        const prog = this.programManager.getObjectProgram();
        const locs = this.programManager.getObjectLocations();
        gl.useProgram(prog);
        this._boundTextureArray = null;
        this.updateUniformCache(camera);
        this._setFrameConstantUniforms(locs, prog, camera);
        if (this.renderer.finishRenderer) this.renderer.finishRenderer.setSolid(prog, false);
        // Only meshes with see-through triangles, and faded objects, take part.
        const list = this._transparentQueue.filter((e) => {
            if (e.alpha <= 0) return false;
            const m = this._meshLibrary.get(e.meshId);
            return m && (m.transparentCount > 0 || e.alpha < 1);
        });
        if (list.length > 0 && !(ObjectRenderer3D.DEPTH_PEELING && this._peel(list, locs, camera))) this._drawSorted(list, locs, camera);
        this._finalizeFrame();
    }

    // ================================================================================================================
    // SEE-THROUGH PASS: DEPTH PEELING
    //
    // See-through surfaces have to be blended nearest-last at EVERY PIXEL. Sorting whole objects can't do that when they
    // cross (an iceberg through a water surface is in front of the water in one place and behind it in another), so the
    // pass is drawn PEEL_LAYERS times, each time keeping only the nearest see-through surface not yet taken at each pixel:
    //   1. the solid pass's depth is copied once (solid things still hide see-through ones);
    //   2. per layer: start from the solid depth, draw every see-through object with depth testing, discarding anything
    //      at or in front of the previous layer. What's left at each pixel is the next-nearest surface. Its colour goes to
    //      a layer texture, its depth becomes the "previous layer" for the next round;
    //   3. each layer is blended UNDER the ones before it (front to back) into an accumulation texture;
    //   4. the accumulation is blended over the frame.
    // Exact for up to PEEL_LAYERS surfaces stacked at one pixel; deeper ones are left out. Costs nothing when nothing
    // see-through is queued; the solid pass is untouched. Off (or unsupported): sorted fallback, _drawSorted.
    // ================================================================================================================
    static DEPTH_PEELING = true;
    static PEEL_LAYERS = 4;

    _peel(list, locs, camera) {
        const gl = this.gl;
        if (!locs.peelMode || !locs.peelPrevDepth) return false;    // a shader variant without peeling
        const P = this._peelTargets();
        const target = this.renderer.canvasManager.renderTarget;      // render({ target }), or null: the canvas
        if (!P) {
            if (target) gl.bindFramebuffer(gl.FRAMEBUFFER, target);       // (trying to make them unbound it)
            return false;
        }
        if (target && !this._peelCanCopy(target, P)) return false;
        const gm = this.renderer.glStateManager;
        const W = P.w, H = P.h;

        // 1. the solid pass's depth
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, target);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, P.solidFb);
        gl.blitFramebuffer(0, 0, W, H, 0, 0, W, H, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
        // accumulation starts empty (the frame's clear colour is put back at the end: the state manager remembers it)
        const clearWas = gl.getParameter(gl.COLOR_CLEAR_VALUE);
        gl.bindFramebuffer(gl.FRAMEBUFFER, P.accumFb);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);

        const peelUnit = gm.getTextureUnit("peelDepth"), colorUnit = gm.getTextureUnit("peelColor");
        gl.uniform1i(locs.peelPrevDepth, peelUnit);
        for (let layer = 0; layer < ObjectRenderer3D.PEEL_LAYERS; layer++) {
            const cur = P.layers[layer & 1], prev = P.layers[(layer + 1) & 1];
            // 2. this layer: solid depth, empty colour, keep the nearest surface behind the previous layer
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, P.solidFb);
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, cur.fb);
            gl.blitFramebuffer(0, 0, W, H, 0, 0, W, H, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
            gl.bindFramebuffer(gl.FRAMEBUFFER, cur.fb);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.disable(gl.BLEND);
            gl.enable(gl.DEPTH_TEST);
            gl.depthFunc(gl.LESS);
            gl.depthMask(true);
            gl.useProgram(this.programManager.getObjectProgram());
            gl.uniform1i(locs.peelMode, layer === 0 ? 1 : 2);
            gl.activeTexture(gl.TEXTURE0 + peelUnit);
            gl.bindTexture(gl.TEXTURE_2D, layer === 0 ? null : prev.depth);
            this._drawTransparentList(list, locs, camera);
            // 3. under the layers so far
            gl.bindFramebuffer(gl.FRAMEBUFFER, P.accumFb);
            gl.disable(gl.DEPTH_TEST);
            gl.enable(gl.BLEND);
            gl.blendFuncSeparate(gl.ONE_MINUS_DST_ALPHA, gl.ONE, gl.ONE_MINUS_DST_ALPHA, gl.ONE);
            this._peelComposite(cur.color, colorUnit);
        }
        // 4. over the frame
        gl.bindFramebuffer(gl.FRAMEBUFFER, target);
        gm.forgetBlendFunc();
        gm.setBlendFunc("ONE", "ONE_MINUS_SRC_ALPHA");
        this._peelComposite(P.accumColor, colorUnit);

        // leave the context as the "transparent" state config describes it
        gl.useProgram(this.programManager.getObjectProgram());
        gl.uniform1i(locs.peelMode, 0);
        gl.activeTexture(gl.TEXTURE0 + peelUnit);
        gl.bindTexture(gl.TEXTURE_2D, null);
        gm.setBlendFunc("SRC_ALPHA", "ONE_MINUS_SRC_ALPHA");
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LEQUAL);
        gl.depthMask(true);
        gl.clearColor(clearWas[0], clearWas[1], clearWas[2], clearWas[3]);
        return true;
    }

    // The off-screen targets, (re)made at the drawing buffer's size. null if this context can't copy the frame's depth.
    _peelTargets() {
        const gl = this.gl, W = gl.drawingBufferWidth, H = gl.drawingBufferHeight;
        let P = this._peelState;
        if (P && P.failed) return null;
        // (while the picture is being finished its colours are light, and may be far over 1)
        const light = !!(this.renderer.finishRenderer && this.renderer.finishRenderer.active);
        if (P && P.w === W && P.h === H && P.light === light) return P;
        if (P) this._peelFree(P);
        // Making the textures binds each one to the ACTIVE unit. Put that unit's binding back afterwards: the state manager
        // still thinks its own texture is there (e.g. the point-light data), and a draw sampling a leftover target that is
        // also attached to the framebuffer being drawn is a feedback loop (an INVALID_OPERATION, and the draw is dropped).
        const unitWas = gl.getParameter(gl.TEXTURE_BINDING_2D);
        const depthTex = () => {        // DEPTH24_STENCIL8: the format a default framebuffer's depth copies into
            const t = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, t);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH24_STENCIL8, W, H, 0, gl.DEPTH_STENCIL, gl.UNSIGNED_INT_24_8, null);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            return t;
        };
        const colorTex = () => {
            const t = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, t);
            if (light) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, W, H, 0, gl.RGBA, gl.HALF_FLOAT, null);
            else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            return t;
        };
        const fb = (color, depth) => {
            const f = gl.createFramebuffer();
            gl.bindFramebuffer(gl.FRAMEBUFFER, f);
            if (color) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, color, 0);
            if (depth) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
            return f;
        };
        P = { w: W, h: H, light, solidDepth: depthTex(), accumColor: colorTex(), layers: [] };
        P.solidFb = fb(null, P.solidDepth);
        P.accumFb = fb(P.accumColor, null);
        for (let i = 0; i < 2; i++) { const color = colorTex(), depth = depthTex(); P.layers.push({ color, depth, fb: fb(color, depth) }); }
        // can this context copy its frame's depth here?
        while (gl.getError() !== gl.NO_ERROR) { /* clear */ }
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, P.solidFb);
        gl.blitFramebuffer(0, 0, W, H, 0, 0, W, H, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
        const ok = gl.getError() === gl.NO_ERROR && gl.checkFramebufferStatus(gl.DRAW_FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.bindTexture(gl.TEXTURE_2D, unitWas);
        if (!ok) {
            console.warn("[ObjectRenderer3D] depth peeling unavailable here (can't copy the frame's depth): sorted see-through pass");
            this._peelFree(P);
            this._peelState = { failed: true };
            return null;
        }
        if (!this._peelProgram) {
            const vs = `#version 300 es
            void main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;
            const fs = `#version 300 es
            precision highp float;
            uniform sampler2D uTex;
            out vec4 fragColor;
            void main() { fragColor = texelFetch(uTex, ivec2(gl_FragCoord.xy), 0); }`;
            const sh = (type, src) => { const x = gl.createShader(type); gl.shaderSource(x, src); gl.compileShader(x); return x; };
            const prog = gl.createProgram();
            gl.attachShader(prog, sh(gl.VERTEX_SHADER, vs));
            gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, fs));
            gl.linkProgram(prog);
            this._peelProgram = { prog, tex: gl.getUniformLocation(prog, "uTex"), vao: gl.createVertexArray() };
        }
        this._peelState = P;
        return P;
    }

    // Can this target's depth be copied for peeling? Its format has to be DEPTH24_STENCIL8, like a canvas's. Asked once
    // per target. If not, see-through things in it are drawn sorted (_drawSorted).
    _peelCanCopy(target, P) {
        const known = this._peelTargetsOk || (this._peelTargetsOk = new WeakMap());
        if (known.has(target)) return known.get(target);
        const gl = this.gl;
        while (gl.getError() !== gl.NO_ERROR) { /* clear */ }
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, target);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, P.solidFb);
        gl.blitFramebuffer(0, 0, P.w, P.h, 0, 0, P.w, P.h, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
        const ok = gl.getError() === gl.NO_ERROR;
        gl.bindFramebuffer(gl.FRAMEBUFFER, target);
        known.set(target, ok);
        return ok;
    }

    _peelFree(P) {
        const gl = this.gl;
        for (const t of [P.solidDepth, P.accumColor, ...P.layers.flatMap((l) => [l.color, l.depth])]) if (t) gl.deleteTexture(t);
        for (const f of [P.solidFb, P.accumFb, ...P.layers.map((l) => l.fb)]) if (f) gl.deleteFramebuffer(f);
    }

    // Draw a full-screen texture into the bound framebuffer with the current blending.
    _peelComposite(tex, unit) {
        const gl = this.gl, C = this._peelProgram;
        gl.useProgram(C.prog);
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.uniform1i(C.tex, unit);
        gl.bindVertexArray(C.vao);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.bindVertexArray(null);
    }

    // Fallback see-through pass: whole objects farthest first, no depth writes (right unless see-through objects cross).
    _drawSorted(list, locs, camera) {
        const gl = this.gl, cam = camera && camera.position;
        if (cam) {
            list = list.slice();
            for (const e of list) e._seeDist = this._entryDistanceSq(e, cam);
            list.sort((a, b) => b._seeDist - a._seeDist);
        }
        gl.depthMask(false);
        this._drawTransparentList(list, locs, camera);
        gl.depthMask(true);     // the state manager's cached value for this pass is true: leave the context matching it
    }

    // Centre of a mesh's bounds, in the mesh's own space (cached per triangle array).
    _meshCentre(triangles) {
        if (!this._meshCentres) this._meshCentres = new WeakMap();
        let m = this._meshCentres.get(triangles);
        if (m) return m;
        let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
        for (const t of triangles) for (const v of t.vertices) {
            if (v.x < x0) x0 = v.x; if (v.x > x1) x1 = v.x;
            if (v.y < y0) y0 = v.y; if (v.y > y1) y1 = v.y;
            if (v.z < z0) z0 = v.z; if (v.z > z1) z1 = v.z;
        }
        m = x0 === Infinity ? { x: 0, y: 0, z: 0 } : { x: (x0 + x1) / 2, y: (y0 + y1) / 2, z: (z0 + z1) / 2 };
        this._meshCentres.set(triangles, m);
        return m;
    }

    // Squared distance from the camera to a queued object's mesh-bounds centre in the world.
    _entryDistanceSq(e, cam) {
        const tri = e.object && e.object.triangles;
        const c = tri ? this._meshCentre(tri) : { x: 0, y: 0, z: 0 };
        const sc = e.scale, sx = typeof sc === "number" ? sc : (sc && sc.x) || 1, sy = typeof sc === "number" ? sc : (sc && sc.y) || 1, sz = typeof sc === "number" ? sc : (sc && sc.z) || 1;
        let x = c.x * sx, y = c.y * sy, z = c.z * sz;
        const q = e.rotation;
        if (q && (q.x || q.y || q.z)) {         // rotate by the quaternion: v + 2w(q x v) + 2 q x (q x v)
            const tx = 2 * (q.y * z - q.z * y), ty = 2 * (q.z * x - q.x * z), tz = 2 * (q.x * y - q.y * x);
            x += q.w * tx + (q.y * tz - q.z * ty); y += q.w * ty + (q.z * tx - q.x * tz); z += q.w * tz + (q.x * ty - q.y * tx);
        }
        const p = e.position || { x: 0, y: 0, z: 0 };
        const dx = p.x + x - cam.x, dy = p.y + y - cam.y, dz = p.z + z - cam.z;
        return dx * dx + dy * dy + dz * dz;
    }

    /**
     * ADDITIVE (FPS viewmodel pass).
     *
     * Render a set of objects as a first-person "viewmodel" (e.g. a held weapon) in an
     * isolated pass AFTER the main scene. The depth buffer is cleared first so the
     * viewmodel always draws on top of the world (never clips into walls), and a
     * dedicated projection with a much closer near plane (and optional narrower FOV) is
     * used so geometry held right in front of the camera doesn't get near-clipped.
     *
     * This reuses the normal object shader/lighting path, so viewmodels are lit exactly
     * like world objects. It is only ever invoked when a caller opts in by passing
     * viewmodelObjects to ActionRenderer3D.render(); existing scenes are unaffected.
     *
     * @param {RenderableObject[]} objects - viewmodel objects (already positioned in world space)
     * @param {ActionCamera} camera
     * @param {Object} [options]
     * @param {number} [options.near=0.05] - near plane for the viewmodel projection
     * @param {number} [options.far=1000]  - far plane for the viewmodel projection
     * @param {number} [options.fov]       - override FOV (defaults to camera.fov)
     */
    renderViewmodels(objects, camera, options = {}) {
        if (!objects || objects.length === 0) return;
        const gl = this.gl;

        const near = options.near !== undefined ? options.near : 0.05;
        const far = options.far !== undefined ? options.far : 1000.0;
        const fov = options.fov !== undefined ? options.fov : camera.fov;

        // Start a clean, isolated queue for this pass (the main pass already finalized).
        this._frameInitialized = false;
        this._drawQueue = [];
        const t = this.renderer ? this.renderer.currentTime : 0;
        for (const obj of objects) this.queue(obj, camera, t);

        // Build the dedicated viewmodel projection and install it as an override.
        if (!this._viewmodelProjection) this._viewmodelProjection = Matrix4.create();
        Matrix4.perspective(this._viewmodelProjection, fov, Game.WIDTH / Game.HEIGHT, near, far);
        this._projectionOverride = this._viewmodelProjection;

        // Clear depth only: keep the rendered color scene, but let the viewmodel own a
        // fresh depth range so it composites on top of everything.
        gl.clear(gl.DEPTH_BUFFER_BIT);

        this.drawObjects(camera); // opaque viewmodel triangles
        if (this.renderer.finishRenderer && this.renderer.finishRenderer.active) this.renderer.glStateManager.setupState("transparent");
        this.drawTransparent(camera); // transparent + _finalizeFrame()

        this._projectionOverride = null;
    }
}
