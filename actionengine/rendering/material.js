//actionengine/rendering/material.js
/**
 * Material — how a surface looks, shared by every triangle that points at it.
 *
 *   const stone = new Material({ textureIndex: layers.stone, normalMapIndex: layers.stoneNormal, roughness: 0.9 });
 *   for (const t of wallTriangles) t.material = stone;
 *
 * A triangle with no Material still renders exactly as before: Material.of() builds (and caches) one from its plain
 * fields — triangle.material = { useTexture, textureIndex, normalMapIndex, emissiveMapIndex }, plus the texture set's
 * per-layer properties (TextureSet.setMaterialProperties). That function is the ONLY place the old way is read; past it,
 * the renderer and shader see Materials and nothing else.
 *
 * Texture fields are LAYER indices in the drawing object's TextureSet (-1 = none). metallic / roughness / ior /
 * transmission left at null use the renderer's global material settings.
 *
 * Change a Material after it has been drawn: set the fields, then call material.changed().
 */
class Material {
    constructor(o = {}) {
        this.name = o.name || "";

        // texture layers (-1 = none)
        this.textureIndex = o.textureIndex ?? -1;                       // base colour
        this.normalMapIndex = o.normalMapIndex ?? -1;
        this.normalScale = o.normalScale ?? 1;
        this.metallicRoughnessMapIndex = o.metallicRoughnessMapIndex ?? -1;
        this.occlusionMapIndex = o.occlusionMapIndex ?? -1;
        this.occlusionStrength = o.occlusionStrength ?? 1;
        this.emissiveMapIndex = o.emissiveMapIndex ?? -1;
        // Per-texture UV placement, optional: { base, normal, metallicRoughness, occlusion, emissive }, each
        // { offset: [u, v], rotation: radians, scale: [u, v], texCoord: 0 | 1 } (texCoord 1 = the triangle's uvs1).
        // Applied as scale, then rotation, then offset. Missing entries or fields mean "as the UVs are".
        this.textureTransforms = o.textureTransforms || null;

        // surface (null = the renderer's global value)
        this.metallic = o.metallic ?? null;
        this.roughness = o.roughness ?? null;
        this.ior = o.ior ?? null;
        this.transmission = o.transmission ?? null;
        this.emissive = o.emissive || [0, 0, 0];                        // linear RGB glow; multiplies the emissive map when there is one
        this.emissiveStrength = o.emissiveStrength ?? 1;
        this.volume = o.volume || null;                                 // { thicknessFactor, attenuationDistance, attenuationColor }
        // How much of the sky the surroundings hide from this surface's reflection: 0 = none (reflects the whole sky),
        // 1 = all (no sky reflection). For shiny things among scenery, e.g. a lake ringed by shore and trees.
        this.specularOcclusion = o.specularOcclusion ?? 0;

        // coverage
        // "OPAQUE" (alpha ignored) | "MASK" (below alphaCutoff is a hole) | "BLEND" (see-through) | null (as painted:
        // texture alpha passes through unchanged, the way plain triangles have always drawn)
        this.alphaMode = o.alphaMode === undefined ? "OPAQUE" : o.alphaMode;
        this.alphaCutoff = o.alphaCutoff ?? 0.5;
        this.doubleSided = !!o.doubleSided;                             // both faces drawn, lit and shadowing

        // animated / computed surfaces (see TextureSet notes)
        this.scrollLayers = o.scrollLayers || null;                     // [[u, v], ...] up to 3
        this.procedural = o.procedural || null;                         // ShaderRegistry.for("material") name
        this.proceduralParams = o.proceduralParams || null;

        // layers on top of the surface (drawn from their factors; their texture maps are not used yet)
        this.sheen = o.sheen || null;                                   // { colorFactor: [r, g, b] linear, roughnessFactor }: cloth-like rim glow
        this.clearcoat = o.clearcoat || null;                           // { factor, roughnessFactor }: a clear varnish over the surface
        // stored for export / future use, not drawn yet
        this.anisotropy = o.anisotropy || null;
        this.iridescence = o.iridescence || null;
        this.dispersion = o.dispersion ?? 0;

        this.version = 0;
    }

    /** The texture slots, in the order the material table stores their UV transforms. */
    static TEXTURE_SLOTS = ["base", "normal", "metallicRoughness", "occlusion", "emissive"];

    /** True when the base colour comes from a texture layer. */
    get useTexture() { return this.textureIndex >= 0; }

    /** Call after changing fields of a Material that has already been drawn. */
    changed() { this.version++; }

    /**
     * The Material a triangle draws with. A triangle that has one gets it back; otherwise one is built from its plain
     * fields and cached, so triangles that look alike share it. textureSet: the drawing object's set (for the
     * per-layer properties TextureSet.setMaterialProperties keeps).
     *
     * Every Material field can be set straight on a triangle (triangle.sheen = {...}, triangle.normalMapIndex = 3,
     * triangle.textureTransforms = {...}); only fields the triangle set itself count, the shared defaults mean "not
     * chosen". Order, last wins: renderer / layer defaults, then the texture layer's setMaterialProperties, then the
     * triangle's own fields.
     */
    static of(t, textureSet) {
        const m = t.material;
        if (m instanceof Material) return m;
        const has = (k) => Object.prototype.hasOwnProperty.call(t, k);
        // texture layers: the triangle's own index, else the older t.material / t.texture way of saying it
        const layer = (k) => has(k) ? t[k] : (m && m[k] >= 0 ? m[k] : -1);
        const tex = has("textureIndex") ? t.textureIndex
            : ((m && m.useTexture) || !!t.texture) ? (m && m.useTexture && m.textureIndex >= 0 ? m.textureIndex : 0) : -1;
        const nrm = layer("normalMapIndex"), mr = layer("metallicRoughnessMapIndex"),
            occ = layer("occlusionMapIndex"), em = layer("emissiveMapIndex");
        const e = t.emissive || Material._black, es = t.emissiveStrength ?? 1;
        const glows = e[0] > 0 || e[1] > 0 || e[2] > 0;
        const own = {};
        for (const k of Material._OWN) if (has(k)) own[k] = t[k];
        const key = tex + "," + nrm + "," + mr + "," + occ + "," + em + (glows ? "|" + e[0] + "," + e[1] + "," + e[2] + "," + es : "") +
            "|" + t.alphaMode + "," + t.alphaCutoff + "," + t.doubleSided + "|" + JSON.stringify(own);
        let cache;
        if (tex >= 0 && textureSet) cache = textureSet._derivedMaterials || (textureSet._derivedMaterials = new Map());
        else cache = Material._plain;
        let mat = cache.get(key);
        if (!mat) {
            mat = new Material({ textureIndex: tex, normalMapIndex: nrm, metallicRoughnessMapIndex: mr, occlusionMapIndex: occ,
                emissiveMapIndex: em, alphaMode: t.alphaMode, alphaCutoff: t.alphaCutoff, doubleSided: t.doubleSided });
            mat._own = own;
            // the glow: triangle.emissive (times emissiveStrength); an emissive layer with no colour set glows as painted
            if (glows) { mat.emissive = [e[0], e[1], e[2]]; mat.emissiveStrength = es; }
            else if (em >= 0) mat.emissive = [1, 1, 1];
            if (tex >= 0) Material._applyLayerProps(mat, textureSet);
            else Object.assign(mat, own);           // untextured: what the triangle chose, the renderer's global values otherwise
            cache.set(key, mat);
        }
        return mat;
    }

    // A textured plain triangle takes its numbers from the set's properties for its base layer (defaults when none).
    static _applyLayerProps(mat, textureSet) {
        const name = textureSet ? (textureSet.textureMetadata[mat.textureIndex]?.name || `texture_${mat.textureIndex}`) : null;
        const p = (textureSet && textureSet.materialProperties.get(name)) || {};
        mat.roughness = p.roughness ?? 0.8;
        mat.metallic = p.metallic ?? 0.0;
        mat.ior = p.ior ?? 1.5;
        mat.transmission = p.transmission ?? 0.0;
        mat.specularOcclusion = p.specularOcclusion ?? 0;
        mat.volume = p.volume || null;
        mat.scrollLayers = p.scrollLayers || null;
        mat.procedural = p.procedural || null;
        mat.proceduralParams = p.proceduralParams || null;
        Object.assign(mat, mat._own);               // what the triangle chose itself wins over the layer's numbers
    }

    /** TextureSet.updateMaterialPropertiesTexture calls this: re-read the set's per-layer properties. */
    static refreshFromSet(textureSet) {
        if (!textureSet._derivedMaterials) return;
        for (const mat of textureSet._derivedMaterials.values()) { Material._applyLayerProps(mat, textureSet); mat.changed(); }
    }

    static _plain = new Map();
    // Material fields a triangle can set on itself (besides the texture layers, emissive and alpha, handled in of()).
    static _OWN = ["metallic", "roughness", "ior", "transmission", "specularOcclusion", "volume", "normalScale",
        "occlusionStrength", "textureTransforms", "scrollLayers", "procedural", "proceduralParams", "sheen", "clearcoat",
        "anisotropy", "iridescence", "dispersion"];
    static _black = [0, 0, 0];
}

/**
 * MaterialTable — every Material the renderer has seen, one row each in a float texture the object shader reads by the
 * vertex's material id. Rows are packed when a Material is first seen and again when its version changes.
 *
 * Row layout, Material.SLOTS RGBA32F texels (keep in step with objectshader.js, "MATERIAL ROW"):
 *   0: roughness, metallic, ior, transmission
 *   1: volume thickness, attenuation distance, attenuation colour r, g
 *   2: attenuation colour b, scroll layer count, layer 0 u, v
 *   3: layer 1 u, v, layer 2 u, v
 *   4: procedural id (0 = none), its three parameters
 *   5: base colour layer, normal layer, metallic-roughness layer, emissive layer (-1 = none)
 *   6: emissive r, g, b (times strength), occlusion layer
 *   7: alpha mode (0 as painted, 1 mask, 2 blend, 3 opaque), alpha cutoff, normal scale, flags (1 roughness, 2 metallic, 4 ior,
 *      8 transmission: use the renderer's global value)
 *   8: occlusion strength, specular occlusion, 0, 0
 *   9-18: UV transform per texture (base, normal, metallic-roughness, occlusion, emissive), two rows each:
 *      (a, b, c, uv set) and (d, e, f, 0): u' = a*u + b*v + c, v' = d*u + e*v + f (see _packTransform)
 *   19: sheen colour r, g, b (linear), sheen roughness
 *   20: clearcoat amount, clearcoat roughness, 0, 0
 *   21-23: reserved
 */
class MaterialTable {
    static SLOTS = 24;
    static WIDTH = 1024;                     // texels per texture row

    constructor(gl) {
        this.gl = gl;
        this.list = [];                      // id -> Material
        this.ids = new Map();                // Material -> id
        this.versions = [];                  // id -> version packed
        this.capacity = 0;                   // materials the texture holds
        this.data = new Float32Array(0);
        this.texture = null;
        this.dirty = true;
        this.idOf(new Material({ alphaMode: null }));   // id 0: a plain untextured surface
    }

    idOf(mat) {
        let id = this.ids.get(mat);
        if (id === undefined) {
            id = this.list.length;
            this.list.push(mat);
            this.ids.set(mat, id);
            this.versions.push(-1);
            this.dirty = true;
        }
        return id;
    }

    /** Pack new or changed rows and upload them. Call once before drawing. */
    sync() {
        const gl = this.gl, n = this.list.length, S = MaterialTable.SLOTS, W = MaterialTable.WIDTH;
        for (let i = 0; i < n; i++) if (this.versions[i] !== this.list[i].version) { this.dirty = true; break; }
        if (!this.dirty && this.texture) return;
        if (n > this.capacity || !this.texture) {
            this.capacity = Math.max(64, this.capacity * 2, n);
            const rows = Math.ceil(this.capacity * S / W);
            const grown = new Float32Array(rows * W * 4);
            grown.set(this.data.subarray(0, Math.min(this.data.length, grown.length)));
            this.data = grown;
            this.versions.fill(-1);
            if (this.texture) gl.deleteTexture(this.texture);
            this.texture = gl.createTexture();
            const was = gl.getParameter(gl.TEXTURE_BINDING_2D);
            gl.bindTexture(gl.TEXTURE_2D, this.texture);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, W, rows, 0, gl.RGBA, gl.FLOAT, null);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.bindTexture(gl.TEXTURE_2D, was);
        }
        for (let i = 0; i < n; i++) {
            if (this.versions[i] === this.list[i].version) continue;
            this._pack(this.list[i], i * S * 4);
            this.versions[i] = this.list[i].version;
        }
        const rows = Math.ceil(n * S / W);
        const was = gl.getParameter(gl.TEXTURE_BINDING_2D);
        gl.bindTexture(gl.TEXTURE_2D, this.texture);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, W, rows, gl.RGBA, gl.FLOAT, this.data.subarray(0, rows * W * 4));
        gl.bindTexture(gl.TEXTURE_2D, was);
        this.dirty = false;
    }

    _pack(m, o) {
        const d = this.data;
        d.fill(0, o, o + MaterialTable.SLOTS * 4);
        const flags = (m.roughness == null ? 1 : 0) | (m.metallic == null ? 2 : 0) | (m.ior == null ? 4 : 0) | (m.transmission == null ? 8 : 0);
        d[o + 0] = m.roughness ?? 0; d[o + 1] = m.metallic ?? 0; d[o + 2] = m.ior ?? 1.5; d[o + 3] = m.transmission ?? 0;
        const v = m.volume || {}, ac = v.attenuationColor || [1, 1, 1];
        d[o + 4] = v.thicknessFactor ?? 0; d[o + 5] = v.attenuationDistance ?? 1; d[o + 6] = ac[0] ?? 1; d[o + 7] = ac[1] ?? 1;
        d[o + 8] = ac[2] ?? 1;
        const layers = (m.scrollLayers || []).slice(0, 3);
        d[o + 9] = layers.length;
        layers.forEach((l, k) => { d[o + 10 + k * 2] = l[0] || 0; d[o + 11 + k * 2] = l[1] || 0; });
        if (m.procedural) {
            const id = ShaderRegistry.for("material").names().indexOf(m.procedural) + 1;
            if (id === 0) console.warn(`[Material] procedural material "${m.procedural}" is not registered (ShaderRegistry.for("material").register)`);
            const pp = m.proceduralParams || [];
            d[o + 16] = id; d[o + 17] = pp[0] || 0; d[o + 18] = pp[1] || 0; d[o + 19] = pp[2] || 0;
        }
        d[o + 20] = m.textureIndex; d[o + 21] = m.normalMapIndex; d[o + 22] = m.metallicRoughnessMapIndex; d[o + 23] = m.emissiveMapIndex;
        const e = m.emissive || [0, 0, 0], s = m.emissiveStrength ?? 1;
        d[o + 24] = e[0] * s; d[o + 25] = e[1] * s; d[o + 26] = e[2] * s; d[o + 27] = m.occlusionMapIndex;
        d[o + 28] = m.alphaMode === "MASK" ? 1 : m.alphaMode === "BLEND" ? 2 : m.alphaMode === "OPAQUE" ? 3 : 0; d[o + 29] = m.alphaCutoff; d[o + 30] = m.normalScale; d[o + 31] = flags;
        d[o + 32] = m.occlusionStrength ?? 1; d[o + 33] = m.specularOcclusion ?? 0;
        const tt = m.textureTransforms || {};
        Material.TEXTURE_SLOTS.forEach((name, k) => MaterialTable._packTransform(d, o + 36 + k * 8, tt[name]));
        const sh = m.sheen, sc = (sh && sh.colorFactor) || [0, 0, 0];
        d[o + 76] = sc[0]; d[o + 77] = sc[1]; d[o + 78] = sc[2]; d[o + 79] = (sh && sh.roughnessFactor) || 0;
        const cc = m.clearcoat;
        d[o + 80] = (cc && cc.factor) || 0; d[o + 81] = (cc && cc.roughnessFactor) || 0;
    }

    // Scale, then rotate, then offset, as one 2x3 matrix: row (a, b, c, uvSet) then (d, e, f, 0)
    static _packTransform(d, o, t) {
        t = t || {};
        const off = t.offset || [0, 0], sc = t.scale || [1, 1], r = t.rotation || 0, c = Math.cos(r), s = Math.sin(r);
        d[o] = c * sc[0]; d[o + 1] = s * sc[1]; d[o + 2] = off[0]; d[o + 3] = t.texCoord || 0;
        d[o + 4] = -s * sc[0]; d[o + 5] = c * sc[1]; d[o + 6] = off[1]; d[o + 7] = 0;
    }

    destroy() { if (this.texture) this.gl.deleteTexture(this.texture); this.texture = null; }
}
