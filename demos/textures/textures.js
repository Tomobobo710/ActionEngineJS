/**
 * textures.js - how textures, normal maps and materials work in ActionEngine.
 *
 * RUN IT: serve the repo root with any static server (for example `node serve.js`) and open /demos/textures/index.html.
 * Drag to orbit, wheel to zoom, and switch scenes with the buttons at the bottom. Everything you see is made in code (no image
 * files): painted on the CPU, or computed on the GPU.
 *
 *   TEXTURES scene:  how pixels get onto a surface: painting, the texture set, UVs and tangents, normal maps, moving textures.
 *   MATERIALS scene: everything a surface can do with them: metallic and roughness, clearcoat, sheen, glow, maps, alpha modes,
 *                    double-sided, texture transforms, a second UV set, vertex colours, specular occlusion, sharing a look.
 *
 * THE RECIPE, in the order this file does it:  _boot() paints canvases (section 1) -> _buildTextureSet() packs them into one set
 * (section 2) -> Game.surface() builds triangles that point at the layers (section 3) -> _add() attaches the set to each object ->
 * action_draw() renders the current scene.
 *
 * THE CONTRACT. Every line of this file is an instance of one of these rules:
 *
 *   1. Pixels live in canvases. Paint them in code (section 1), or decode an image: the engine takes either.
 *   2. All layers of a model go into ONE TextureSet: a single GPU TEXTURE_2D_ARRAY. A "texture" is just a LAYER INDEX.
 *      Albedo, normal map and emissive map of one material are three separate layers. All layers share one size: the set takes
 *      the largest image and scales every smaller one up to it. The number of layers is limited by the GPU
 *      (MAX_ARRAY_TEXTURE_LAYERS: 2048 on the machine this was tested on).
 *   3. What a triangle looks like, two ways (both shown in the MATERIALS scene):
 *      a) FIELDS ON THE TRIANGLE: t.textureIndex, t.normalMapIndex, t.emissiveMapIndex (layer numbers, -1 = none), t.roughness,
 *         t.metallic... any Material field. Quick, and right for one-offs. The TEXTURES scene is built this way.
 *      b) A MATERIAL: t.material = new Material({...}). One look many triangles share: change its fields, call
 *         material.changed(), and every triangle using it follows. Right for a look several things share, or that changes
 *         while the game runs. rendering/material.js lists every field.
 *      Either way a textured triangle needs  uvs (3 x {u, v}); with a normal map also  tangents (3 x Vector3): they default to
 *      +x, which is only right where image-right happens to be +x.  vertexNormals (3 x Vector3) give smooth shading (without
 *      them: flat). Its  color  MULTIPLIES the texture: '#ffffff' leaves it unchanged (the default is magenta). A Material has
 *      no colour of its own: the colour is the triangle's.
 *   4. The RenderableObject holding those triangles must point at its set:  object._textureSet = set.
 *   5. The shader has NO height / bump / parallax sampling. A "bump map" is a height field that YOU turn into a
 *      normal map on the CPU (Game.normalMap); only the normal map reaches the GPU. (A procedural material, rule 7, is the
 *      exception: its own GLSL works out its bumps from a height it computes.) How strong it looks: the global slider times
 *      the surface's own normalScale.
 *   6. roughness / metallic / ior for triangles that don't set their own can come from the texture LAYER:
 *      set.setMaterialProperties(layerName, {...}) gives every such triangle drawing that layer those numbers (TEXTURES scene).
 *      A Material carries its own and ignores the layer's. Per PIXEL: a metallic-roughness map (MATERIALS scene).
 *   7. MOVING materials, three ways (each a field, so it works on a Material, a triangle or a layer alike):
 *      - SLIDING (free, on the GPU):  scrollLayers: [[u, v], [u, v]]. Each [u, v] is a speed in texture repeats per second
 *        (up to 3 layers). The shader reads the material's albedo, normal map and emissive map once per layer, each slid by its
 *        own speed over time, and averages them. Two or three layers in different directions read as rippling water, one layer
 *        is a conveyor belt or a drifting cloud. The texture must tile. See WATER (paintWater).
 *      - CHANGING SHAPE (CPU): repaint the pixels and re-upload the layers. Costs a few ms of CPU per repaint, plus the
 *        upload. See LAVA (paintLava, lavaFrame, _updateLava).
 *      - CHANGING SHAPE (GPU): a PROCEDURAL material. Its picture is computed per pixel, every frame, by a small piece of GLSL
 *        you register:  ShaderRegistry.for('material').register(name, { getHelpers, getGLSL })  and point the material at:
 *        procedural: name, proceduralParams: [a, b, c].  The code is compiled into the object shader, so lighting, shadows and
 *        see-through treat it like any texture; only its own pixels run it. The contract (inputs uv, t, p; outputs albedo,
 *        normal, emissive) is in ObjectShader.proceduralGLSL. See LAVA (GPU) (paintMolten, MOLTEN_GLSL).
 *   8. SEE-THROUGH: renderableObject.alpha (0..1, default 1) fades a WHOLE object, whatever its textures say. Below 1 the object
 *      is drawn in the see-through pass, which works out what's in front at every pixel, so see-through things can cross each
 *      other and still look right. At 0 it isn't drawn and casts no shadow. See STEEL: the torus is half see-through.
 *      Per pixel, from the texture's alpha: alphaMode "MASK" (holes), "BLEND" (see-through), "OPAQUE" (ignored): ALPHA MODES.
 *
 * Sections:  1 PAINTING  ->  2 THE TEXTURE SET  ->  3 GEOMETRY WITH UVs + TANGENTS  ->  4 THE SCENES  ->  5 THE GAME
 */

class Game {
    static WIDTH = 1280;
    static HEIGHT = 720;
    static TORCH = 4.5; // the moving point light's intensity
    static S = 512;     // every layer in one TextureSet is S x S

    /* ============================================================================================================================
     * 1. PAINTING - make the pixels
     *
     * Every field is a Float32Array(S * S), row by row, 0..1. Noise and cells WRAP at the tile edge, so a texture repeats with no
     * seam (the sampler is REPEAT: uvs past 1.0 simply tile it). The pipeline for every material below is the same:
     *
     *     height field  --->  albedo   (color, darkened in the crevices: baked ambient occlusion)
     *                   --->  normal   (Sobel slope of the height field, packed as rgb = n * 0.5 + 0.5)
     *                   --->  emissive (optional: glow, added on top of the lighting)
     *
     * The exception is MOLTEN (LAVA (GPU)): its picture isn't painted here at all, the GPU computes it (rule 7).
     * ========================================================================================================================== */

    static MATERIALS = [
        { name: 'brick', title: 'Brick', paint: () => Game.paintBrick() },
        { name: 'cobble', title: 'Cobblestone', paint: () => Game.paintCobble() },
        { name: 'planks', title: 'Wood planks', paint: () => Game.paintPlanks() },
        { name: 'metal', title: 'Riveted steel', paint: () => Game.paintMetal() },
        { name: 'lava', title: 'Lava rock (emissive)', paint: () => Game.paintLava() },
        { name: 'water', title: 'Water (scroll layers)', paint: () => Game.paintWater() },
        { name: 'molten', title: 'Lava (GPU procedural)', paint: () => Game.paintMolten() },
        { name: 'uvgrid', title: 'UV grid (debug)', paint: () => Game.paintUVGrid() }
    ];

    // Deterministic random: the same seed paints the same art on every machine.
    static rng(seed) {
        let s = seed >>> 0 || 1;
        return () => {
            s ^= s << 13; s >>>= 0;
            s ^= s >> 17;
            s ^= s << 5; s >>>= 0;
            return s / 4294967296;
        };
    }
    // Integer lattice hash -> 0..1. Use it for "a random number per brick / per stone / per plank".
    static hash(x, y, seed = 0) {
        let h = (x * 374761393 + y * 668265263 + seed * 1442695041) | 0;
        h = Math.imul(h ^ (h >>> 13), 1274126177);
        h ^= h >>> 16;
        return (h >>> 0) / 4294967296;
    }
    static mix(a, b, t) {
        return a + (b - a) * t;
    }
    static smoothstep(a, b, x) {
        const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
        return t * t * (3 - 2 * t);
    }
    static rgb(hex) {
        const n = parseInt(hex.slice(1), 16);
        return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }

    // Tileable value noise: a cx x cy lattice of random values across the tile, smoothly interpolated, wrapping at the edge.
    // Different cx and cy stretch it (cx = 2, cy = 200 gives long horizontal streaks: brushed metal, wood grain).
    static noise(cx, cy = cx, seed = 1) {
        const S = Game.S;
        const out = new Float32Array(S * S), lattice = new Float32Array(cx * cy), R = Game.rng(seed * 7919 + cx * 31 + cy);
        for (let i = 0; i < lattice.length; i++) lattice[i] = R();
        const kx = cx / S, ky = cy / S;
        for (let y = 0; y < S; y++) {
            const fy = y * ky, y0 = Math.floor(fy), ty = fy - y0, ty2 = ty * ty * (3 - 2 * ty);
            const ra = (y0 % cy) * cx, rb = ((y0 + 1) % cy) * cx;
            for (let x = 0; x < S; x++) {
                const fx = x * kx, x0 = Math.floor(fx), tx = fx - x0, tx2 = tx * tx * (3 - 2 * tx);
                const xa = x0 % cx, xb = (x0 + 1) % cx;
                const top = lattice[ra + xa] + (lattice[ra + xb] - lattice[ra + xa]) * tx2;
                const bottom = lattice[rb + xa] + (lattice[rb + xb] - lattice[rb + xa]) * tx2;
                out[y * S + x] = top + (bottom - top) * ty2;
            }
        }
        return out;
    }
    // Fractal noise: each octave doubles the lattice and halves the weight (big blotches + fine grain in one field).
    static fbm(cx, cy = cx, octaves = 4, seed = 1) {
        const S = Game.S;
        const out = new Float32Array(S * S);
        let amp = 1, total = 0;
        for (let o = 0; o < octaves; o++, amp *= 0.5, cx *= 2, cy *= 2) {
            const n = Game.noise(cx, cy, seed + o * 101);
            for (let i = 0; i < out.length; i++) out[i] += n[i] * amp;
            total += amp;
        }
        for (let i = 0; i < out.length; i++) out[i] /= total;
        return out;
    }
    // Tileable cellular (Worley) noise: one jittered point per cell of a grid x grid lattice. For every pixel:
    //   f1 = distance to the nearest point, f2 = distance to the second nearest (both in cells), id = which point is nearest.
    // f2 - f1 is 0 on the seam between two cells and grows toward a cell's middle: stones, cracks, scales, tiles.
    static worley(grid, seed = 1) {
        const S = Game.S;
        const R = Game.rng(seed * 104729), pts = new Float32Array(grid * grid * 2), cell = S / grid;
        for (let i = 0; i < grid * grid; i++) { pts[i * 2] = ((i % grid) + R()) * cell; pts[i * 2 + 1] = (Math.floor(i / grid) + R()) * cell; }
        const f1 = new Float32Array(S * S), f2 = new Float32Array(S * S), id = new Uint16Array(S * S);
        for (let y = 0; y < S; y++) {
            const gy = Math.floor(y / cell);
            for (let x = 0; x < S; x++) {
                const gx = Math.floor(x / cell);
                let d1 = 1e9, d2 = 1e9, who = 0;
                for (let oy = -1; oy <= 1; oy++) {
                    const cyRaw = gy + oy, cyWrap = (cyRaw + grid) % grid;
                    for (let ox = -1; ox <= 1; ox++) {
                        const cxRaw = gx + ox, cxWrap = (cxRaw + grid) % grid, p = (cyWrap * grid + cxWrap) * 2;
                        const dx = pts[p] + (cxRaw - cxWrap) * cell - x, dy = pts[p + 1] + (cyRaw - cyWrap) * cell - y;
                        const d = dx * dx + dy * dy;
                        if (d < d1) { d2 = d1; d1 = d; who = cyWrap * grid + cxWrap; } else if (d < d2) d2 = d;
                    }
                }
                const i = y * S + x;
                f1[i] = Math.sqrt(d1) / cell; f2[i] = Math.sqrt(d2) / cell; id[i] = who;
            }
        }
        return { f1, f2, id };
    }

    // A field from a per-pixel function fn(x, y, i) -> number.
    static field(fn) {
        const S = Game.S;
        const f = new Float32Array(S * S);
        for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) f[i] = fn(x, y, i);
        return f;
    }
    // A canvas from a per-pixel function fn(x, y, i) -> [r, g, b] (0..255). This canvas is what goes into the TextureSet.
    static canvas() {
        const S = Game.S;
        const c = document.createElement('canvas');
        c.width = c.height = S;
        return c;
    }
    static image(fn) {
        const S = Game.S;
        const c = Game.canvas(), ctx = c.getContext('2d'), img = ctx.createImageData(S, S), d = img.data;
        for (let y = 0, i = 0; y < S; y++) {
            for (let x = 0; x < S; x++, i++) {
                const p = fn(x, y, i);
                d[i * 4] = p[0]; d[i * 4 + 1] = p[1]; d[i * 4 + 2] = p[2]; d[i * 4 + 3] = 255;
            }
        }
        ctx.putImageData(img, 0, 0);
        return c;
    }

    // THE BUMP MAP. Height field -> tangent-space normal map. For each pixel the Sobel filter measures how steeply the height
    // rises toward +x and toward +y; the surface normal leans the opposite way (away from the slope):
    //     n = normalize(-dh/dx * strength, -dh/dy * strength, 1)        stored as  rgb = n * 0.5 + 0.5
    // A perfectly flat pixel is n = (0, 0, 1) = rgb (128, 128, 255): that is why every normal map is mostly blue.
    // Convention (OpenGL / glTF): red = +x = image right, green = +y = image UP, blue = out of the surface.
    // `strength` is how deep the relief looks: bigger = steeper normals. (On the GPU: the global slider times the surface's normalScale.)
    // Sampling wraps, so a tileable height field gives a tileable normal map.
    static normalMap(height, strength = 3) {
        const S = Game.S;
        const at = (x, y) => height[((y + S) % S) * S + ((x + S) % S)];
        return Game.image((x, y) => {
            const dx = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - (at(x - 1, y - 1) + 2 * at(x - 1, y) + at(x - 1, y + 1));
            const dy = at(x - 1, y - 1) + 2 * at(x, y - 1) + at(x + 1, y - 1) - (at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1));
            const nx = -dx * strength, ny = -dy * strength, l = Math.hypot(nx, ny, 1);
            return [(nx / l * 0.5 + 0.5) * 255, (ny / l * 0.5 + 0.5) * 255, (1 / l * 0.5 + 0.5) * 255];
        });
    }
    // For display only: a height field as a grey picture (the GPU never sees this).
    static heightImage(height) {
        return Game.image((x, y, i) => [height[i] * 255, height[i] * 255, height[i] * 255]);
    }
    // Like image(), with alpha: fn(x, y, i) -> [r, g, b, a] (0..255).
    static imageRGBA(fn) {
        const S = Game.S;
        const c = Game.canvas(), ctx = c.getContext('2d'), img = ctx.createImageData(S, S), d = img.data;
        for (let y = 0, i = 0; y < S; y++) {
            for (let x = 0; x < S; x++, i++) {
                const p = fn(x, y, i);
                d[i * 4] = p[0]; d[i * 4 + 1] = p[1]; d[i * 4 + 2] = p[2]; d[i * 4 + 3] = p[3];
            }
        }
        ctx.putImageData(img, 0, 0);
        return c;
    }

    // ---- extra layers for the MATERIALS scene ---------------------------------------------------------------------------------
    static paintExtras(materials) {
        const by = (name) => materials.find((m) => m.name === name);
        // METALLIC-ROUGHNESS MAP for the steel: green = roughness, blue = metallic (red unused), each multiplying the Material's
        // number. Painted from the same noise as paintMetal, so its rust lines up with the rust in the albedo: rust is rough and
        // not metal, bare steel is metal and fairly smooth, and the brushed streaks are smoother still.
        const brush = Game.fbm(2, 220, 2, 41), patina = Game.fbm(5, 5, 4, 43);
        const mr = Game.image((x, y, i) => {
            const rust = Game.smoothstep(0.6, 0.74, patina[i]);
            return [0, Game.mix(0.18 + 0.35 * brush[i], 0.95, rust) * 255, (1 - rust) * 255];
        });
        // OCCLUSION MAP for the brick: red = how much of the surrounding light reaches the pixel. Dark in the sunken mortar.
        const h = by('brick').height;
        const occlusion = Game.image((x, y, i) => { const o = (0.12 + 0.88 * Game.smoothstep(0.12, 0.7, h[i])) * 255; return [o, o, o]; });
        // A LEADED WINDOW, with real alpha: diamond panes of tinted glass (alpha 0.35) between lead bars (alpha 1).
        const P = 128, bar = 7, tints = ['#9cc6e8', '#e8c47a', '#a8d8a0', '#c8a8e0'].map(Game.rgb);
        const window = Game.imageRGBA((x, y) => {
            const a = (x + y) % P, b = (x - y + Game.S) % P, edge = Math.min(x, y, Game.S - 1 - x, Game.S - 1 - y);
            if (Math.min(a, P - a) < bar || Math.min(b, P - b) < bar || edge < 14) return [52, 54, 62, 255];
            const c = tints[Math.floor(Game.hash(Math.floor((x + y) / P), Math.floor((x - y + Game.S) / P), 71) * tints.length)];
            return [c[0], c[1], c[2], 90];
        });
        return { mr, occlusion, window };
    }

    // ---- the materials: each paint method returns { albedo, height, normal, emissive, roughness, metallic } -----------------
    //      plus, where it applies: scrollLayers (WATER), procedural + proceduralParams (MOLTEN), and the CPU lava's animation
    //      state (lava, heightPreview). Missing layers are null.

    static paintBrick() {
        const S = Game.S;
        // Both counts are whole numbers, so the pattern repeats exactly at the tile edge.
        const rows = 8, perRow = 4, rowH = S / rows, brickW = S / perRow, mortar = 10;
        const grain = Game.fbm(64, 64, 3, 11), clump = Game.fbm(6, 6, 3, 12);
        const edge = new Float32Array(S * S), id = new Float32Array(S * S);
        for (let y = 0, i = 0; y < S; y++) {
            const row = Math.floor(y / rowH), dy = Math.min(y - row * rowH, (row + 1) * rowH - y);
            for (let x = 0; x < S; x++, i++) {
                const xs = (x + (row & 1) * brickW / 2) % S, col = Math.floor(xs / brickW), bx = xs - col * brickW; // odd rows shift half a brick
                edge[i] = Math.min(dy, bx, brickW - bx); // pixels to the nearest mortar line
                id[i] = Game.hash(col, row, 5);         // one random number per brick
            }
        }
        const height = Game.field((x, y, i) => {
            const brick = Game.smoothstep(mortar / 2, mortar / 2 + 13, edge[i]); // 0 in the mortar, 1 on the brick, 13 px bevel between
            const top = 0.76 + 0.14 * id[i] + 0.22 * (grain[i] - 0.5);            // some bricks stand proud of their neighbours; the face is pitted
            return Game.mix(0.1 + 0.14 * grain[i], top, brick);                 // sandy, low mortar
        });
        const palette = ['#8e3d2b', '#a14a33', '#7a3025', '#b05c3c', '#6c2c22'].map(Game.rgb), mortarColor = Game.rgb('#b9b2a3');
        const albedo = Game.image((x, y, i) => {
            const brick = Game.smoothstep(mortar / 2, mortar / 2 + 3, edge[i]), c = palette[Math.floor(id[i] * palette.length)];
            const tone = (0.8 + 0.4 * clump[i]) * (0.88 + 0.24 * grain[i]), cavity = 0.74 + 0.26 * height[i]; // cavity = a little baked occlusion; the normal map does the rest
            const m = 0.85 + 0.3 * grain[i];
            return [0, 1, 2].map((k) => Game.mix(mortarColor[k] * m, c[k] * tone, brick) * cavity);
        });
        return { albedo, height, normal: Game.normalMap(height, 4.5), emissive: null, roughness: 0.85, metallic: 0 };
    }

    static paintCobble() {
        const w = Game.worley(6, 21), grain = Game.fbm(48, 48, 3, 22), tone = Game.fbm(5, 5, 2, 23);
        const rim = Game.field((x, y, i) => w.f2[i] - w.f1[i]); // 0 on the seam between two stones, rising toward a stone's middle
        const height = Game.field((x, y, i) => {
            const dome = Math.pow(Game.smoothstep(0, 0.5, rim[i]), 0.6);            // rounded top
            return Game.mix(0.04, 0.55 + 0.45 * Game.hash(w.id[i], 0, 24), dome) + 0.07 * (grain[i] - 0.5);
        });
        const dirt = [64, 52, 40];
        const albedo = Game.image((x, y, i) => {
            const g = (0.34 + 0.34 * Game.hash(w.id[i], 1, 25)) * (0.85 + 0.3 * tone[i]) * (0.88 + 0.24 * grain[i]) * 255;
            const warm = (Game.hash(w.id[i], 2, 26) - 0.5) * 0.16, dome = Game.smoothstep(0, 0.35, rim[i]);
            const stone = [g * (1 + warm), g, g * (1 - warm)], cavity = 0.7 + 0.3 * Math.min(1, height[i] * 1.2);
            return stone.map((v, k) => Game.mix(dirt[k], v, dome) * cavity); // dirt packed into the seams
        });
        return { albedo, height, normal: Game.normalMap(height, 4.5), emissive: null, roughness: 0.9, metallic: 0 };
    }

    static paintPlanks() {
        const S = Game.S;
        const boards = 4, boardH = S / boards, gap = 4;
        const warp = Game.fbm(2, 20, 3, 31), streak = Game.fbm(2, 170, 2, 32), fiber = Game.fbm(3, 320, 1, 33);
        const edge = new Float32Array(S * S), plank = new Float32Array(S * S);
        for (let y = 0, i = 0; y < S; y++) {
            const b = Math.floor(y / boardH), yl = y - b * boardH, joint = Game.hash(b, 0, 34) * S; // one end joint per board, somewhere along it
            for (let x = 0; x < S; x++, i++) {
                const u = (x - joint + S) % S;                       // distance along the board from its joint
                edge[i] = Math.min(yl, boardH - yl, u, S - u);       // pixels to the nearest gap (long edge or end joint)
                plank[i] = b;
            }
        }
        const ring = (x, y, i) => 0.5 + 0.5 * Math.sin(((y % boardH) / boardH * 5 + warp[i] * 3.2 + Game.hash(plank[i], 1, 35) * 9) * Math.PI * 2); // growth rings
        const height = Game.field((x, y, i) => Game.smoothstep(gap / 2, gap / 2 + 4, edge[i]) * (0.85 + 0.07 * ring(x, y, i) + 0.08 * (fiber[i] - 0.5)));
        const dark = Game.rgb('#5e3b1f'), light = Game.rgb('#b98a55');
        const albedo = Game.image((x, y, i) => {
            const t = 0.5 * ring(x, y, i) + 0.35 * streak[i] + 0.15 * fiber[i], tint = 0.88 + 0.24 * Game.hash(plank[i], 2, 36);
            const gapMask = Game.smoothstep(2, 6, edge[i]);
            return [0, 1, 2].map((k) => Game.mix(dark[k], light[k], t) * tint * (0.35 + 0.65 * gapMask) * (0.7 + 0.3 * height[i]));
        });
        return { albedo, height, normal: Game.normalMap(height, 2), emissive: null, roughness: 0.7, metallic: 0 };
    }

    static paintMetal() {
        const S = Game.S;
        const panel = S / 2, inset = 28, bolt = 9;
        const brush = Game.fbm(2, 220, 2, 41), fine = Game.fbm(3, 300, 1, 42), patina = Game.fbm(5, 5, 4, 43);
        const height = Game.field((x, y, i) => {
            const px = x % panel, py = y % panel;
            const seam = Game.smoothstep(0, 10, Math.min(px, panel - px, py, panel - py));  // V-shaped groove between panels
            const rx = Math.min(Math.abs(px - inset), Math.abs(px - (panel - inset))), ry = Math.min(Math.abs(py - inset), Math.abs(py - (panel - inset)));
            const rivet = 1 - Game.smoothstep(bolt * 0.35, bolt, Math.hypot(rx, ry));        // a dome at each corner of each panel
            return 0.05 + 0.62 * seam + 0.3 * rivet + 0.045 * (brush[i] - 0.5) + 0.03 * (fine[i] - 0.5); // + brushed micro scratches
        });
        const steel = Game.rgb('#aab1b8'), rust = Game.rgb('#8a5634');
        const albedo = Game.image((x, y, i) => {
            const rustAmount = Game.smoothstep(0.6, 0.74, patina[i]) * 0.85;
            const t = (0.86 + 0.28 * brush[i]) * (0.94 + 0.12 * fine[i]) * (0.45 + 0.55 * Math.min(1, height[i] * 1.5));
            return [0, 1, 2].map((k) => Game.mix(steel[k], rust[k] * (0.7 + 0.5 * fine[i]), rustAmount) * t);
        });
        return { albedo, height, normal: Game.normalMap(height, 3), emissive: null, roughness: 0.35, metallic: 1 }; // metallic is per LAYER (rule 6)
    }

    // WATER: a MOVING material that costs nothing per frame (rule 7). It is painted ONCE, like brick or steel; what makes it move is
    // its scrollLayers (returned here, passed to setMaterialProperties in _buildTextureSet). The GPU reads it three times, each copy
    // sliding its own way, and averages them: the ripples cross and the sun's highlight shimmers on the normal map. Everything
    // here wraps at the tile edge, which is what lets a slide go on forever without a seam.
    static paintWater() {
        const S = Game.S, TAU = Math.PI * 2, a = Game.fbm(4, 4, 4, 61), b = Game.fbm(8, 3, 3, 62), chop = Game.fbm(8, 8, 3, 63);
        const height = Game.field((x, y, i) => 0.55 * (0.5 + 0.5 * Math.sin((x / S * 6 + a[i] * 3) * TAU) * Math.sin((y / S * 5 + b[i] * 2) * TAU)) + 0.45 * chop[i]);
        const deep = Game.rgb('#0e3a4a'), shallow = Game.rgb('#3a8f96');
        const albedo = Game.image((x, y, i) => [0, 1, 2].map((k) => Game.mix(deep[k], shallow[k], height[i])));
        return { albedo, height, normal: Game.normalMap(height, 2), emissive: null, roughness: 0.08, metallic: 0,
            scrollLayers: [[0.05, 0.02], [-0.07, 0.035], [0.04, -0.08]] };   // texture repeats per second (rule 7)
    }

    // MOLTEN: a PROCEDURAL material (rule 7). Nothing here is the picture: the GPU computes it every frame from MOLTEN_GLSL
    // (registered in _buildTextureSet). The material still needs an albedo layer, because triangles find their material by
    // it; a flat dark stand-in is enough, its pixels are never read.
    static paintMolten() {
        const albedo = Game.image(() => [40, 30, 26]);
        return { albedo, height: null, normal: null, emissive: null, roughness: 0.8, metallic: 0, procedural: 'molten', proceduralParams: [6, 1, 0] };
    }
    // The GLSL. Helpers first (prefixed molten_ to keep their names unique in the shader), then the body that fills albedo,
    // normal (tangent space) and emissive from uv, time t and the parameters p = (plates per tile, speed, unused).
    // Plates are cells around drifting centres; where the nearest and second-nearest centres are about equally far is a
    // border between plates: a glowing crack. Every lookup wraps at the tile edge, so it tiles like a texture. The bumps
    // come from the height at two neighbouring points (the GPU version of Game.normalMap).
    static MOLTEN_HELPERS = `
    float molten_hash(vec2 c) { return fract(sin(dot(c, vec2(127.1, 311.7))) * 43758.5453); }
    vec2 molten_hash2(vec2 c) { return vec2(molten_hash(c), molten_hash(c + 17.31)); }
    float molten_noise(vec2 x, float n) {
        vec2 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
        float a = molten_hash(mod(i, n)), b = molten_hash(mod(i + vec2(1.0, 0.0), n));
        float c = molten_hash(mod(i + vec2(0.0, 1.0), n)), d = molten_hash(mod(i + vec2(1.0, 1.0), n));
        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
    }
    vec3 molten_field(vec2 uv, float t, float n) {        // (crack, turbulence, grain)
        vec2 x = uv * n, cell = floor(x);
        float f1 = 9.0, f2 = 9.0;
        for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
            vec2 g = cell + vec2(float(i), float(j)), h = molten_hash2(mod(g, n));
            vec2 centre = g + 0.5 + 0.38 * sin(t * (0.25 + 0.2 * h) + 6.2831 * h);   // each plate drifts on its own slow orbit
            float d = length(centre - x);
            if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) f2 = d;
        }
        float turb = molten_noise(uv * 4.0 + vec2(t * 0.05, -t * 0.03), 4.0), grain = molten_noise(uv * 40.0, 40.0);
        return vec3(1.0 - smoothstep(0.02, 0.16 + 0.1 * turb, f2 - f1), turb, grain);
    }
    float molten_height(vec3 F) { return (1.0 - F.x) * (0.6 + 0.3 * F.z); }
`;
    static MOLTEN_GLSL = `
        float n = p.x > 0.0 ? p.x : 6.0, tt = t * (p.y > 0.0 ? p.y : 1.0), e = 1.0 / 512.0;
        vec3 F = molten_field(uv, tt, n);
        float h0 = molten_height(F);
        float hx = molten_height(molten_field(uv + vec2(e, 0.0), tt, n)), hy = molten_height(molten_field(uv + vec2(0.0, e), tt, n));
        normal = normalize(vec3(-(hx - h0) * 24.0, (hy - h0) * 24.0, 1.0));
        float hot = min(1.0, F.x * (0.75 + 0.5 * F.y)), c = (25.0 + 30.0 * F.z) / 255.0;
        albedo.rgb = vec3(mix(c, 1.0, hot), mix(c * 0.85, 120.0 / 255.0, hot), mix(c * 0.8, 30.0 / 255.0, hot));
        emissive = vec3(hot, (110.0 + 90.0 * F.y) / 255.0 * hot * hot, 20.0 / 255.0 * hot * hot * hot);
`;

    // LAVA, the REPAINTED moving material (rule 7, CPU): a molten surface under floating crust plates. paintLava() builds what
    // the animation reads (see lavaFrame) and paints frame 0 through it, so the first upload and every later frame are the same
    // picture. Compare MOLTEN above, which gets the same kind of motion with no CPU work.
    static paintLava() {
        const S = Game.S, N = S / 2, G = 5, R = Game.rng(51), cells = G * G;
        // Everything is computed at N x N (a quarter of the pixels) and written out doubled: the crack edges are soft ramps many
        // texels wide, so doubling is invisible, and the work per frame is a quarter.
        const lava = {
            N, G, cell: N / G,
            homeX: new Float32Array(cells), homeY: new Float32Array(cells), rho: new Float32Array(cells), // each plate's center: where it lives, how far it wanders
            wx: new Float32Array(cells), wy: new Float32Array(cells), px: new Float32Array(cells), py: new Float32Array(cells), // and how fast, in what rhythm
            tone: new Float32Array(cells), ptX: new Float32Array(cells), ptY: new Float32Array(cells),
            nbX: new Float32Array(cells * 9), nbY: new Float32Array(cells * 9), nbId: new Uint8Array(cells * 9), // per cell: the 9 plate centers around it (see lavaFrame)
            cloud: Game.fbm(8, 8, 4, 52), grain: Game.fbm(64, 64, 3, 53), flowA: Game.fbm(4, 4, 3, 54), flowB: Game.fbm(5, 5, 3, 55), // static noise the animation scrolls over
            gap: new Float32Array(N * N), id: new Uint8Array(N * N), hgt: new Float32Array(N * N),
            albedoPx: new Uint8Array(S * S * 4), normalPx: new Uint8Array(S * S * 4), emissivePx: new Uint8Array(S * S * 4)
        };
        for (let c = 0; c < cells; c++) {
            // a center stays inside its own cell (0.05..0.95), so looking at the 3 x 3 cells around a pixel always finds its nearest plates
            lava.homeX[c] = ((c % G) + 0.3 + 0.4 * R()) * lava.cell; lava.homeY[c] = (Math.floor(c / G) + 0.3 + 0.4 * R()) * lava.cell;
            lava.rho[c] = (0.12 + 0.13 * R()) * lava.cell;
            lava.wx[c] = 0.25 + 0.35 * R(); lava.wy[c] = 0.25 + 0.35 * R(); lava.px[c] = 6.283 * R(); lava.py[c] = 6.283 * R();
            lava.tone[c] = 0.8 + 0.4 * R();
        }
        Game.lavaFrame(lava, 0);
        const picture = (px) => { const c = Game.canvas(); lava.images.push(new ImageData(new Uint8ClampedArray(px.buffer), S, S)); c.getContext('2d').putImageData(lava.images[lava.images.length - 1], 0, 0); return c; };
        lava.images = [];
        const albedo = picture(lava.albedoPx), normal = picture(lava.normalPx), emissive = picture(lava.emissivePx);
        lava.heightImage = new ImageData(N, N);                       // the CPU-only height field, for the inspector (see _updateLava)
        const heightPreview = document.createElement('canvas');
        heightPreview.width = heightPreview.height = N;
        Game.lavaHeightPicture(lava, heightPreview);
        return { albedo, height: null, heightPreview, normal, emissive, lava, roughness: 0.9, metallic: 0 };
    }

    // The lava at time t (seconds): fills lava.albedoPx, lava.normalPx and lava.emissivePx (RGBA bytes, S x S) and lava.hgt.
    //   1. PLATES. A Voronoi diagram: every pixel finds its nearest and second-nearest plate center. Each center orbits its home
    //      a little (so plates swim, swell and shrink) and the whole sheet drifts. gap = how much nearer the nearest center is than
    //      the second nearest: 0 on a seam between plates, growing toward a plate's middle.
    //   2. CRACKS. Where the gap is small the pixel is molten. The crack width itself changes over time (two noise fields scroll
    //      over the sheet), so cracks open and close.  Rock keeps its own texture, riding along with the drift.
    //   3. RELIEF. The same height recipe as the other materials (plates domed, cracks low), turned into a normal map with
    //      central differences. Wrapping at the edges keeps the texture tileable.
    // S is a power of two, so `& M` wraps an index around the tile edge.
    static lavaFrame(lava, t) {
        const S = Game.S, M = S - 1, N = lava.N, G = lava.G, cell = lava.cell, sm = Game.smoothstep;
        const ptX = lava.ptX, ptY = lava.ptY, gap = lava.gap, id = lava.id, hgt = lava.hgt;
        for (let c = 0; c < G * G; c++) {
            ptX[c] = lava.homeX[c] + lava.rho[c] * Math.cos(lava.wx[c] * t + lava.px[c]);
            ptY[c] = lava.homeY[c] + lava.rho[c] * Math.sin(lava.wy[c] * t + lava.py[c]);
        }
        // The 9 centers around each of the 25 cells, wrapped around the tile edge, are the same for every pixel in a cell: list them once.
        const nbX = lava.nbX, nbY = lava.nbY, nbId = lava.nbId;
        for (let gy = 0, n = 0; gy < G; gy++) {
            for (let gx = 0; gx < G; gx++) {
                for (let j = -1; j <= 1; j++) {
                    const cj = gy + j, wj = (cj + G) % G;
                    for (let k = -1; k <= 1; k++, n++) {
                        const ck = gx + k, wk = (ck + G) % G, c = wj * G + wk;
                        nbX[n] = ptX[c] + (ck - wk) * cell; nbY[n] = ptY[c] + (cj - wj) * cell; nbId[n] = c; // (ck - wk) is a whole tile or 0
                    }
                }
            }
        }
        const ox = t * 9, oy = t * 4, inv = 1 / cell; // the drift of the whole sheet, in N-pixels per second
        for (let y = 0, i = 0; y < N; y++) {
            const v = (y + oy) % N, row = Math.floor(v * inv) * G;
            for (let x = 0; x < N; x++, i++) {
                const u = (x + ox) % N, b = (row + Math.floor(u * inv)) * 9;
                let d1 = 1e9, d2 = 1e9, who = 0;
                for (let n = b; n < b + 9; n++) {
                    const dx = nbX[n] - u, dy = nbY[n] - v, d = dx * dx + dy * dy;
                    if (d < d1) { d2 = d1; d1 = d; who = nbId[n]; } else if (d < d2) d2 = d;
                }
                gap[i] = (Math.sqrt(d2) - Math.sqrt(d1)) / cell;
                id[i] = who;
            }
        }
        const dx0 = Math.floor(ox * 2), dy0 = Math.floor(oy * 2);                                // the drift, in texels of the S x S noise
        const ax = Math.floor(t * 21), ay = Math.floor(t * 8), bx = -Math.floor(t * 14), by = Math.floor(t * 19);
        const breathe = 0.9 + 0.1 * Math.sin(t * 1.3), cloud = lava.cloud, grain = lava.grain, flowA = lava.flowA, flowB = lava.flowB, tone = lava.tone;
        const al = lava.albedoPx, em = lava.emissivePx;
        for (let y = 0, i = 0; y < N; y++) {
            for (let x = 0; x < N; x++, i++) {
                const rock = ((2 * y + dy0) & M) * S + ((2 * x + dx0) & M);                      // this pixel's rock texture: it rides with the plates
                const fa = flowA[((2 * y + ay) & M) * S + ((2 * x + ax) & M)], fb = flowB[((2 * y + by) & M) * S + ((2 * x + bx) & M)];
                const g = gap[i], cl = cloud[rock], gr = grain[rock], flow = 0.5 * (fa + fb);
                const crack = 1 - sm(0.02, 0.09 + 0.22 * flow + 0.05 * (cl - 0.5), g);           // 1 inside a crack, 0 on a plate; the width follows `flow`
                const root = Math.sqrt(crack);
                hgt[i] = (0.4 + 0.4 * sm(0, 0.6, g) + 0.12 * gr) * (1 - root) + 0.05 * root;
                const r = (0.7 + 0.6 * gr) * (0.8 + 0.4 * cl) * tone[id[i]], heat = crack * 0.8;  // dark basalt, reddened beside a crack
                const k = Math.min(1, crack * (0.3 + 1.2 * flow) * breathe), kk = k * k;          // glow: orange when dim, yellow when hot
                const R = 34 * r * (1 - heat) + 110 * heat, Gc = 30 * r * (1 - heat) + 36 * heat, B = 30 * r * (1 - heat) + 14 * heat;
                const eR = 255 * k, eG = (60 + 140 * kk) * k, eB = (8 + 52 * kk) * k;
                const o = (2 * y * S + 2 * x) * 4, o2 = o + S * 4;                              // one N-pixel = a 2 x 2 block of texels
                al[o] = al[o + 4] = al[o2] = al[o2 + 4] = R; al[o + 1] = al[o + 5] = al[o2 + 1] = al[o2 + 5] = Gc; al[o + 2] = al[o + 6] = al[o2 + 2] = al[o2 + 6] = B;
                em[o] = em[o + 4] = em[o2] = em[o2 + 4] = eR; em[o + 1] = em[o + 5] = em[o2 + 1] = em[o2 + 5] = eG; em[o + 2] = em[o + 6] = em[o2 + 2] = em[o2 + 6] = eB;
                al[o + 3] = al[o + 7] = al[o2 + 3] = al[o2 + 7] = em[o + 3] = em[o + 7] = em[o2 + 3] = em[o2 + 7] = 255;
            }
        }
        const nm = lava.normalPx;
        for (let y = 0; y < N; y++) {
            const up = ((y - 1 + N) % N) * N, row = y * N, down = ((y + 1) % N) * N;
            for (let x = 0; x < N; x++) {
                const left = (x - 1 + N) % N, right = (x + 1) % N;
                const nx = -(hgt[row + right] - hgt[row + left]) * 8, ny = (hgt[down + x] - hgt[up + x]) * 8, inv = 0.5 / Math.sqrt(nx * nx + ny * ny + 1);
                const nr = (nx * inv + 0.5) * 255, ng = (ny * inv + 0.5) * 255, nb = (inv + 0.5) * 255;
                const o = (2 * y * S + 2 * x) * 4, o2 = o + S * 4;
                nm[o] = nm[o + 4] = nm[o2] = nm[o2 + 4] = nr; nm[o + 1] = nm[o + 5] = nm[o2 + 1] = nm[o2 + 5] = ng; nm[o + 2] = nm[o + 6] = nm[o2 + 2] = nm[o2 + 6] = nb;
                nm[o + 3] = nm[o + 7] = nm[o2 + 3] = nm[o2 + 7] = 255;
            }
        }
    }

    // The lava's height field as a grey picture (display only; the GPU never sees it).
    static lavaHeightPicture(lava, canvas) {
        const d = lava.heightImage.data;
        for (let i = 0; i < lava.hgt.length; i++) d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = lava.hgt[i] * 255, d[i * 4 + 3] = 255;
        canvas.getContext('2d').putImageData(lava.heightImage, 0, 0);
    }

    // A debug texture: R = u, G = v (a pixel's color is its own texture coordinate), a checker, a border and an "F"
    // (an F cannot be rotated or mirrored without you noticing). Use something like this whenever UVs look wrong.
    static paintUVGrid() {
        const S = Game.S;
        const c = Game.image((x, y) => {
            const dark = ((x >> 5) + (y >> 5)) & 1 ? 0.78 : 1;
            return [(30 + x / S * 200) * dark, (30 + y / S * 200) * dark, 90 * dark];
        });
        const g = c.getContext('2d');
        g.strokeStyle = '#fff'; g.lineWidth = 8; g.strokeRect(4, 4, S - 8, S - 8);
        g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.font = 'bold 320px sans-serif'; g.fillText('F', S / 2, S / 2 + 14);
        g.textAlign = 'left'; g.font = 'bold 34px sans-serif';
        g.fillText('u >', 22, 40); g.fillText('v v', 22, 84);
        return { albedo: c, height: null, normal: null, emissive: null, roughness: 0.8, metallic: 0 };
    }

    /* ========================================================================================================================
     * 2. THE TEXTURE SET - canvases in, one GPU texture array out
     *
     * Layers are numbered in the order you add them. That number (not a name) is what triangles store, so keep a
     * name -> index table (this.layers). Metadata needs { name, mimeType, bitmap: true }: bitmap says "this is a live canvas,
     * skip the PNG encode/decode detour".
     * ====================================================================================================================== */
    async _buildTextureSet() {
        const textures = [], textureMetadata = [];
        this.layers = {};
        const addLayer = (name, canvas) => {
            textures.push(canvas);
            textureMetadata.push({ name, mimeType: 'image/png', bitmap: true });
            return textures.length - 1; // the layer index
        };
        for (const m of this.materials) {
            this.layers[m.name] = {
                albedo: addLayer(m.name, m.albedo),
                normal: m.normal ? addLayer(m.name + ':normal', m.normal) : -1,
                emissive: m.emissive ? addLayer(m.name + ':emissive', m.emissive) : -1
            };
        }
        this.layers.extras = {
            mr: addLayer('steel:metallicRoughness', this.extras.mr),
            occlusion: addLayer('brick:occlusion', this.extras.occlusion),
            window: addLayer('window', this.extras.window)
        };
        this.textureSet = new TextureSet(this.renderer3D.gl);
        // ASYNC: wait for it before building objects that use the set (_boot does). Uploads every canvas as one layer of the array.
        await this.textureSet.loadFromModel({ textures, textureMetadata, triangles: [] });

        // Rule 6: roughness / metallic / ior / transmission per layer. They are keyed by the layer's NAME (not its index) and only the
        // ALBEDO layer matters (triangles point the shader at their albedo layer). Change one later? Call update... again.
        // (setMaterialProperties names its first parameter `textureIndex`, but the lookup is by NAME: pass the name you gave in textureMetadata.)
        // Rule 7: scrollLayers (only WATER has them) make a material slide on the GPU; procedural (only MOLTEN) computes it on the GPU.
        // Register a procedural material's code BEFORE pointing a material at it.
        if (!ShaderRegistry.for('material').has('molten')) ShaderRegistry.for('material').register('molten', { getHelpers: () => Game.MOLTEN_HELPERS, getGLSL: () => Game.MOLTEN_GLSL });
        for (const m of this.materials) this.textureSet.setMaterialProperties(m.name, { roughness: m.roughness, metallic: m.metallic, ior: 1.5, transmission: 0,
            scrollLayers: m.scrollLayers, procedural: m.procedural, proceduralParams: m.proceduralParams });
        this.textureSet.updateMaterialPropertiesTexture();
    }

    // The engine allocates the array with ONE mip level and plain LINEAR filtering. That is fine up close, but a tiling floor
    // shimmers and sparkles toward the horizon. Mipmaps + anisotropic filtering fix it (toggle it in the demo and look at the floor):
    // measured here, the distant floor changes about a third less from frame to frame with them on.
    // Restore the previous binding: the renderer caches what is bound, so never leave it unbound.
    _setFiltering(on) {
        const gl = this.renderer3D.gl, previous = gl.getParameter(gl.TEXTURE_BINDING_2D_ARRAY);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.textureSet.textureArray);
        this.filtering = on;
        if (on) gl.generateMipmap(gl.TEXTURE_2D_ARRAY); // rebuilt on every switch-on: an animated layer (see _updateLava) makes old mips stale
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, on ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
        const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
        if (aniso) gl.texParameterf(gl.TEXTURE_2D_ARRAY, aniso.TEXTURE_MAX_ANISOTROPY_EXT, on ? Math.min(16, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) : 1);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, previous);
    }

    /* ============================================================================================================================
     * 3. GEOMETRY WITH UVs AND TANGENTS
     *
     * The engine has no textured-mesh helpers, so here is the whole idea in one function. A surface is a function (u, v) -> point.
     * Sample it on a grid and everything the shader needs falls out of it:
     *
     *     uv        = (u * uRepeat, v * vRepeat)    texture coordinate. v grows DOWN the image: v = 0 is the image's TOP row.
     *     normal    = which way the surface faces (outward)
     *     tangent   = d(point)/du                   the direction the image's +x axis runs along the surface
     *     bitangent = normal x tangent              built by the shader; it MUST be the direction "image up" runs along the surface
     *
     * That last line is the #1 cause of normal maps that look inverted (bumps look like dents, light seems to come from the wrong
     * side). Game.surface() checks it and flips u when the parametrization is mirrored, so any (u, v) function you hand it comes out right.
     *
     * `look` is what the triangles look like (rule 3), in either of the two ways:
     *     a Material                  every triangle gets  t.material = look  (they all share it)
     *     a plain object of fields    copied onto every triangle:  { textureIndex: 4, normalMapIndex: 5, roughness: 0.3 }
     * ========================================================================================================================== */
    static surface(point, outward, nu, nv, look, { uRepeat = 1, vRepeat = 1, color = '#ffffff' } = {}) {
        const e = 1e-4;
        const probe = (u, v) => {
            const p = point(u, v), vSafe = Math.min(1 - 1e-3, Math.max(1e-3, v)); // a sphere's pole has no tangent: measure just beside it
            return { p, n: outward(p, u, v), t: point(u + e, vSafe).sub(point(u - e, vSafe)).normalize() };
        };
        const c = probe(0.37, 0.41), dv = point(0.37, 0.41 + e).sub(point(0.37, 0.41 - e));
        const mirrored = c.n.cross(c.t).dot(dv) > 0; // does (normal x tangent) point along +v (image DOWN)? then u runs the wrong way

        const grid = [];
        for (let j = 0; j <= nv; j++) {
            grid.push([]);
            for (let i = 0; i <= nu; i++) {
                const u = i / nu, v = j / nv, s = probe(u, v);
                if (mirrored) s.t = s.t.mult(-1);
                s.uv = { u: (mirrored ? 1 - u : u) * uRepeat, v: v * vRepeat };
                grid[j].push(s);
            }
        }
        const triangles = [];
        const push = (A, B, C) => {
            const face = B.p.sub(A.p).cross(C.p.sub(A.p));
            if (face.length() < 1e-9) return;               // a pinched triangle at a pole
            if (face.dot(A.n) < 0) [B, C] = [C, B];         // winding: counter-clockwise seen from outside, or the face is culled
            const t = new Triangle(A.p.clone(), B.p.clone(), C.p.clone(), color); // the color MULTIPLIES the texture: white = unchanged, grey = darker
            t.uvs = [A.uv, B.uv, C.uv];
            t.vertexNormals = [A.n, B.n, C.n];
            t.tangents = [A.t, B.t, C.t];
            if (look instanceof Material) t.material = look;   // rule 3b: share one Material
            else Object.assign(t, look);                       // rule 3a: fields on the triangle itself
            triangles.push(t);
        };
        for (let j = 0; j < nv; j++) {
            for (let i = 0; i < nu; i++) {
                const a = grid[j][i], b = grid[j][i + 1], d = grid[j + 1][i + 1], f = grid[j + 1][i];
                push(a, b, d);
                push(a, d, f);
            }
        }
        return triangles;
    }

    // A flat rectangle facing `normal`; uDir is the way the image's +x runs. `tile` = meters one copy of the texture covers.
    static plane(center, normal, uDir, w, h, look, tile = 1, color = '#ffffff') {
        const vDir = uDir.cross(normal); // v runs down the image, so this is the direction the image's -y runs
        return Game.surface((u, v) => center.add(uDir.mult((u - 0.5) * w)).add(vDir.mult((v - 0.5) * h)), () => normal, 1, 1, look, { uRepeat: w / tile, vRepeat: h / tile, color });
    }
    static box(w, h, d, look, tile = 1, color = '#ffffff') {
        const X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0), Z = new Vector3(0, 0, 1);
        const faces = [ // [outward normal, direction image-right runs, width, height, distance from center]
            [Z, X, w, h, d / 2], [Z.mult(-1), X.mult(-1), w, h, d / 2],
            [X, Z.mult(-1), d, h, w / 2], [X.mult(-1), Z, d, h, w / 2],
            [Y, X, w, d, h / 2], [Y.mult(-1), X, w, d, h / 2]
        ];
        return faces.flatMap(([n, right, fw, fh, dist]) => Game.plane(n.mult(dist), n, right, fw, fh, look, tile, color));
    }
    // A UV sphere maps u around the circumference and v pole to pole, so one full texture covers an area twice as wide as it is
    // tall: it stretches 2:1 (the UV GRID exhibit shows it) and pinches at the poles. Pick uRepeat to fit the circumference
    // (2 * pi * r / tile) and keep it a whole number, or the seam where u wraps shows.
    static sphere(r, look, uRepeat, vRepeat, color = '#ffffff') {
        const P = (u, v) => new Vector3(Math.cos(u * 2 * Math.PI) * Math.sin(v * Math.PI), Math.cos(v * Math.PI), -Math.sin(u * 2 * Math.PI) * Math.sin(v * Math.PI));
        return Game.surface((u, v) => P(u, v).mult(r), (p) => p.normalize(), 64, 40, look, { uRepeat, vRepeat, color });
    }
    static torus(R, r, look, uRepeat, vRepeat, color = '#ffffff') {
        const ring = (u) => new Vector3(Math.cos(u * 2 * Math.PI), 0, -Math.sin(u * 2 * Math.PI));
        return Game.surface(
            (u, v) => ring(u).mult(R + r * Math.cos(v * 2 * Math.PI)).add(new Vector3(0, r * Math.sin(v * 2 * Math.PI), 0)),
            (p, u) => p.sub(ring(u).mult(R)).normalize(), 72, 36, look, { uRepeat, vRepeat, color });
    }

    /* ============================================================================================================================
     * 4 + 5. THE SCENES AND THE GAME
     *
     * Two scenes, switched with the buttons at the bottom: TEXTURES (how pixels get onto a surface) and MATERIALS (everything a
     * surface can do with them). A scene is just { objects, exhibits, camera }: action_draw renders the current one's objects.
     * ========================================================================================================================== */
    // THE BACKGROUND AND THE TIME OF DAY. The engine draws the sky (skyrenderer3D.js) behind everything, and shiny surfaces
    // reflect that same sky, so what you see behind an object always matches what it mirrors. Ways to pick it, easiest first:
    //   1. Say nothing: the engine's sky is drawn, made from the lighting profile's ambient colours (light blue by default).
    //   2. `timeOfDay: "day" | "dusk" | "night"` in the lighting profile: a ready-made look, sun, ambient light and sky that
    //      belong together (at night the sun is a dim, cool moon). Anything else in the same profile overrides its parts:
    //      { timeOfDay: "dusk", sun: { intensity: 3 } } is dusk with a brighter sun. This demo starts at "day"; the MATERIALS
    //      panel's Time of day button switches it live (_nextTimeOfDay).
    //   3. `sky: "day" | "dusk" | "night"`: only the ready-made sky, your own sun and ambient.
    //   4. `sky: { top, horizon, ground, intensity, glow, glowColor }`: your own sky (linear colours; left-out ones come from
    //      the ambient colours). Ember Keep (demos/platformer/keep_level.js) sets its dusk this way.
    //   5. A flat colour instead: pass `clearColor` to render() and set no sky, or set `sky: { visible: false }`. Shiny things
    //      still reflect a sky then; only the backdrop is flat.
    // Here the profile sets a sky (through timeOfDay) AND action_draw passes a clearColor: the sky wins, because a sky the
    // profile sets is always drawn unless it says visible: false. The clearColor only shows when the panel's toggle hides the sky.
    static TIMES_OF_DAY = ['day', 'dusk', 'night'];

    constructor(canvases, input, audio) {
        this.input = input;
        this.canvases = canvases;
        this.ready = false;

        this.renderer3D = new ActionRenderer3D(canvases.gameCanvas);
        this.camera = new ActionCamera();
        this.camera.fov = Math.PI * 0.36;
        this.camera.near = 0.1;
        this.camera.far = 400;
        this.renderer3D.applyLightingProfile({ timeOfDay: 'day', autoFit: true, sun: { elevation: 24, azimuth: 250, intensity: 3.0 }, range: 45, ambient: 0.8 });

        this.sunAzimuth = 250; this.animateSun = true; this.torchOn = true; this.time = 0;
        this.inspected = 0;                                      // index into this.materials
        this.filtering = false;
        this.animateLava = true;
        this.lavaClock = 0;
        this.sharedLook = 0;                                     // index into Game.SHARED_LOOKS

        this.ui = new ActionUI(canvases, input);
        // Let the first frame ("painting...") reach the screen, then paint (about a second of CPU work).
        requestAnimationFrame(() => setTimeout(() => this._boot().catch((e) => console.error('[textures] boot failed', e)), 0));
    }

    async _boot() {
        // 1. paint every material into canvases      2. pack them into one TextureSet      3. build geometry that points at the layers
        this.materials = Game.MATERIALS.map((m) => ({ ...m, ...m.paint() }));
        for (const m of this.materials) if (m.height) m.heightPreview = Game.heightImage(m.height);
        this.lava = this.materials.find((m) => m.name === 'lava');
        this.extras = Game.paintExtras(this.materials);
        await this._buildTextureSet();
        this._setFiltering(true);
        this.scenes = { textures: this._buildTextureScene(), materials: this._buildMaterialScene() };
        this._buildTorch();
        this._buildUI();
        this._setScene('textures');
        this.ready = true;
    }

    // ---- 4a. the TEXTURES scene: every look here is set as fields on the triangles (rule 3a) -----------------------------------
    _buildTextureScene() {
        // textureIndex / normalMapIndex / emissiveMapIndex are LAYER numbers (rule 2); -1 = none. Roughness and metallic come from the
        // layer's setMaterialProperties (rule 6), because these triangles don't set their own.
        const L = (name, withNormalMap = true) => {
            const l = this.layers[name];
            return { textureIndex: l.albedo, normalMapIndex: withNormalMap ? l.normal : -1, emissiveMapIndex: l.emissive };
        };
        const V = (x, y, z) => new Vector3(x, y, z), objects = [];
        const show = (label, x, z, top, name, triangles, y) => ({ label, x, z, top, object: this._add(objects, name, triangles, V(x, y, z)) });

        // The floor reuses the cobble layers; a grey triangle color darkens it (color x texture) so the exhibits stand out.
        this._add(objects, 'floor', Game.plane(V(0, 0, 0), V(0, 1, 0), V(1, 0, 0), 90, 90, L('cobble'), 1, '#8a8a98'), V(0, 0, 0));
        const exhibits = [
            // front row: the same brick wall twice, without and with its normal map (normalMapIndex -1 = none). Same light, same
            // everything else: move the sun or the point light and only the right-hand wall reacts.
            show('BRICK: albedo only', -2.0, 1.6, 1.8, 'brick-flat', Game.box(2.6, 1.8, 0.4, L('brick', false), 1), 0.9),
            show('BRICK: + normal map', 1.2, 1.6, 1.8, 'brick-bump', Game.box(2.6, 1.8, 0.4, L('brick'), 1), 0.9),
            // back row: one material per shape. Repeats are sized so one copy of a texture covers about one meter (uRepeat = size / tile).
            // COBBLE and WOOD PLANKS: tiling. STEEL: metallic is per LAYER, so the Metallic slider changes every steel pixel at once.
            // LAVA: an emissive layer, and the CPU way to animate (rule 7): its crust plates drift and its cracks open and close, so all
            // three layers are repainted and re-uploaded up to 24 times a second (_updateLava). UV GRID: a debug texture, use one whenever UVs look wrong.
            show('COBBLE', -6.0, -3.0, 2.2, 'cobble-ball', Game.sphere(1.1, L('cobble'), 7, 3), 1.1),
            show('WOOD PLANKS', -3.0, -3.0, 1.8, 'crate', Game.box(1.8, 1.8, 1.8, L('planks'), 0.9), 0.9),
            show('STEEL', 0.0, -3.0, 2.5, 'torus', Game.torus(0.95, 0.4, L('metal'), 6, 2), 1.45),
            show('LAVA', 3.0, -3.0, 2.2, 'lava-ball', Game.sphere(1.1, L('lava'), 4, 2), 1.1),
            show('UV GRID', 6.0, -3.0, 2.2, 'uv-ball', Game.sphere(1.1, L('uvgrid'), 1, 1), 1.1),
            // WATER: painted once, moved by its scrollLayers (rule 7): free on the GPU, unlike the lava's repaint.
            show('WATER: scroll layers', -0.4, 4.4, 0.9, 'water-pool', Game.box(2.6, 0.12, 1.8, L('water'), 1), 0.12),
            // LAVA (GPU): computed in the shader every frame (rule 7): its plates drift like LAVA's with no repainting.
            show('LAVA (GPU): procedural', 2.4, 4.0, 1.8, 'molten-ball', Game.sphere(0.8, L('molten'), 2, 1), 0.8)
        ];
        this.torus = exhibits[4].object;
        this.torus.rotationX = 1.0;
        this.torus.alpha = 0.5;        // rule 8: the whole object half see-through (you see the far side of the ring through the near side)
        exhibits[3].object.rotationY = 0.45;
        exhibits[6].object.rotationY = Math.PI / 2; // the texture's center (the F) sits on the sphere's -x side: turn it to face the camera
        return { objects, exhibits, target: V(0, 0.9, -0.6), yaw: 0, pitch: 0.4, dist: 10.5 };
    }

    // ---- 4b. the MATERIALS scene: one exhibit per feature, in a line, most of them as a pair: LEFT without, RIGHT with --------
    // The ◀ ▶ buttons walk the camera from exhibit to exhibit (this.scene.stops).
    // Most looks here are Materials (rule 3b): `new Material({...})` once, handed to every triangle of the shape. A few use fields
    // on the triangles instead (rule 3a), to show the two ways side by side: anything a Material can say, a triangle can say too.
    // A Material has no colour of its own: the colour comes from the triangle (its `color`, or `vertexColors`) times the texture.
    _buildMaterialScene() {
        const V = (x, y, z) => new Vector3(x, y, z), X = this.layers, objects = [], exhibits = [], stops = [];
        const GAP = 5.5;                                          // meters between exhibits
        let c = 0;                                                // the current exhibit's x
        const stop = (title, top) => { c = stops.length * GAP; stops.push({ title, x: c }); exhibits.push({ label: title, x: c, z: 0, top }); };
        const add = (name, triangles, pos) => this._add(objects, name, triangles, pos);
        const tag = (text, x, z, top) => exhibits.push({ label: text, x, z, top, small: true });   // the small "without / with" tags
        const pair = (top, a = 'without', b = 'with') => { tag(a, c - 0.8, 0, top); tag(b, c + 0.8, 0, top); };
        const tex = (name) => ({ textureIndex: X[name].albedo, normalMapIndex: X[name].normal });



        // METALLIC x ROUGHNESS: the two numbers every surface has. Front row plastic (metallic 0), back row metal (metallic 1);
        // roughness 0 (mirror) on the left to 1 (chalk) on the right. What they reflect is the sky (see THE BACKGROUND AND THE TIME OF DAY).
        stop('METALLIC x ROUGHNESS', 1.5);
        [0, 0.25, 0.5, 0.75, 1].forEach((r, i) => {
            add('plastic' + i, Game.sphere(0.45, new Material({ metallic: 0, roughness: r }), 1, 1, '#c8322c'), V(c - 2.2 + i * 1.1, 0.45, 0.7));
            add('gold' + i, Game.sphere(0.45, new Material({ metallic: 1, roughness: r }), 1, 1, '#e8b24a'), V(c - 2.2 + i * 1.1, 0.45, -0.7));
        });
        tag('rough 0', c - 2.2, 0.7, 1.0); tag('rough 1', c + 2.2, 0.7, 1.0); tag('metal (back)', c, -0.7, 1.05);

        // CLEARCOAT: a clear varnish over the surface, with its own roughness: a dull red under a glassy coat (car paint).
        stop('CLEARCOAT', 1.75); pair(1.35);
        const paint = { metallic: 0, roughness: 0.55 };
        this.coat = new Material({ ...paint, clearcoat: { factor: 1, roughnessFactor: 0.04 } });
        add('paint', Game.sphere(0.6, new Material(paint), 1, 1, '#a3161a'), V(c - 0.8, 0.6, 0));
        add('paint-coat', Game.sphere(0.6, this.coat, 1, 1, '#a3161a'), V(c + 0.8, 0.6, 0));

        // SHEEN: a soft glow at grazing angles, the way light catches the fibres of velvet or felt.
        stop('SHEEN', 1.2); pair(0.8);
        this.velvet = new Material({ metallic: 0, roughness: 1, sheen: { colorFactor: [0.9, 0.55, 1], roughnessFactor: 0.35 } });
        add('cloth', Game.torus(0.45, 0.22, new Material({ metallic: 0, roughness: 1 }), 1, 1, '#3a1050'), V(c - 0.8, 0.22, 0));
        add('velvet', Game.torus(0.45, 0.22, this.velvet, 1, 1, '#3a1050'), V(c + 0.8, 0.22, 0));

        // GLOW: emissive is light the surface gives off (linear RGB). emissiveStrength multiplies it, so it can go past 1.
        stop('GLOW', 1.6); pair(1.15, 'strength 1', 'strength 4');
        const glow = (k) => new Material({ roughness: 0.6, emissive: [0.22, 0.07, 0.015], emissiveStrength: k });
        add('glow-1', Game.box(0.8, 0.8, 0.8, glow(1), 1, '#202020'), V(c - 0.8, 0.4, 0));
        add('glow-4', Game.box(0.8, 0.8, 0.8, glow(4), 1, '#202020'), V(c + 0.8, 0.4, 0));

        // VERTEX COLOURS: a colour per corner instead of one per triangle, blended across it. Set as a TRIANGLE field (rule 3a):
        // t.vertexColors = [{ r, g, b }, x 3] (sRGB 0..1). Here each corner is coloured by the way it faces.
        stop('VERTEX COLOURS', 1.75);
        const rainbow = Game.sphere(0.7, { metallic: 0, roughness: 0.45 }, 1, 1);
        for (const t of rainbow) t.vertexColors = t.vertexNormals.map((n) => ({ r: 0.5 + 0.5 * n.x, g: 0.5 + 0.5 * n.y, b: 0.5 + 0.5 * n.z }));
        add('rainbow', rainbow, V(c, 0.7, 0));

        // METALLIC-ROUGHNESS MAP: roughness and metallic per PIXEL, from a texture (green = roughness, blue = metallic; each
        // multiplies the Material's number). The same steel: on the right, the rust is rough and not metal, the bare steel shines.
        stop('METALLIC-ROUGHNESS MAP', 1.95); pair(1.5);
        const steel = { ...tex('metal'), metallic: 1, roughness: 0.35 };
        const steelA = add('steel', Game.box(1.2, 1.2, 1.2, new Material(steel), 1.2), V(c - 0.9, 0.6, 0));
        const steelB = add('steel-mr', Game.box(1.2, 1.2, 1.2, new Material({ ...steel, roughness: 1, metallicRoughnessMapIndex: X.extras.mr }), 1.2), V(c + 0.9, 0.6, 0));
        steelA.rotationY = steelB.rotationY = 0.6;

        // OCCLUSION MAP: how much of the surrounding light reaches each pixel (red channel). It darkens the ambient light and the
        // reflections in the cracks, not the sun: turn the sun and watch the mortar stay dark only where light can't reach.
        stop('OCCLUSION MAP', 1.85); pair(1.4);
        const brick = { ...tex('brick'), metallic: 0, roughness: 0.85 };
        add('brick', Game.box(1.4, 1.1, 0.35, new Material(brick), 1), V(c - 0.8, 0.55, 0));
        add('brick-ao', Game.box(1.4, 1.1, 0.35, new Material({ ...brick, occlusionMapIndex: X.extras.occlusion, occlusionStrength: 1 }), 1), V(c + 0.8, 0.55, 0));

        // ALPHA MODES: one window texture whose glass has alpha 0.35 and whose lead has alpha 1, drawn three ways.
        //   MASK:   below alphaCutoff (0.5) is a hole, in the shadow too.     BLEND: see-through, tinted by the glass.
        //   OPAQUE: alpha is ignored.     All three are doubleSided, so they look the same from behind.
        stop('ALPHA MODES', 2.1);
        ['MASK', 'BLEND', 'OPAQUE'].forEach((mode, i) => {
            const glass = new Material({ textureIndex: X.extras.window, alphaMode: mode, alphaCutoff: 0.5, doubleSided: true, metallic: 0, roughness: 0.2 });
            add('window-' + mode, Game.plane(V(0, 0, 0), V(0, 0, 1), V(1, 0, 0), 1.4, 1.4, glass, 1.4), V(c - 1.6 + i * 1.6, 0.8, 0));
            tag(mode, c - 1.6 + i * 1.6, 0, 1.7);
        });

        // SHADOWS: every surface casts one, and a texture's alpha decides where. A plain pale patch so they read: a solid post,
        // a MASK window (its shadow has the holes of its glass panes) and a BLEND window.
        // They stand at the front of the patch: with the sun behind the camera their shadows fall back across it.
        // Only MASK cuts holes in a shadow. BLEND (and OPAQUE) cast a full, solid one: the engine has no see-through or coloured
        // shadows, so glass shadows like a wall.
        stop('SHADOWS', 2.1);
        add('shadow-patch', Game.plane(V(0, 0, 0), V(0, 1, 0), V(1, 0, 0), 6.4, 5.4, new Material({ metallic: 0, roughness: 0.9 }), 1, '#d9d6cc'), V(c - 0.6, 0.01, -1.3));
        add('post', Game.box(0.35, 1.5, 0.35, new Material({ metallic: 0, roughness: 0.8 }), 1, '#8a6a4a'), V(c - 1.6, 0.75, 1.1));
        ['MASK', 'BLEND'].forEach((mode, i) => {
            const glass = new Material({ textureIndex: X.extras.window, alphaMode: mode, alphaCutoff: 0.5, doubleSided: true, metallic: 0, roughness: 0.2 });
            add('shadow-window-' + mode, Game.plane(V(0, 0, 0), V(0, 0, 1), V(1, 0, 0), 1.4, 1.4, glass, 1.4), V(c + 0.1 + i * 1.7, 0.85, 1.1));
        });
        tag('solid', c - 1.6, 1.1, 1.7); tag('MASK', c + 0.1, 1.1, 1.75); tag('BLEND', c + 1.8, 1.1, 1.75);

        // DOUBLE-SIDED: a single sheet is only drawn from its front. Orbit behind these two: only the right one is still there
        // (and its F reads mirrored, as the back of a sheet should). Triangle fields again: { doubleSided: true }.
        stop('DOUBLE-SIDED (orbit behind)', 2.0); tag('one side', c - 0.7, 0, 1.55); tag('both', c + 0.7, 0, 1.55);
        add('banner', Game.plane(V(0, 0, 0), V(0, 0, 1), V(1, 0, 0), 1.2, 1.2, { textureIndex: X.uvgrid.albedo }, 1.2), V(c - 0.7, 0.75, 0));
        add('banner-2', Game.plane(V(0, 0, 0), V(0, 0, 1), V(1, 0, 0), 1.2, 1.2, { textureIndex: X.uvgrid.albedo, doubleSided: true }, 1.2), V(c + 0.7, 0.75, 0));

        // SPECULAR OCCLUSION: the engine reflects only the sky, never the scenery. Water among hills and trees would mirror mostly
        // dark land, so specularOcclusion (0..1) says how much of the sky the surroundings hide. Same water, 0 and 0.7.
        stop('SPECULAR OCCLUSION', 0.9); tag('0', c - 1, 0, 0.45); tag('0.7', c + 1, 0, 0.45);
        const water = { ...tex('water'), metallic: 0, roughness: 0.08, ior: 1.33, scrollLayers: [[0.05, 0.02], [-0.07, 0.035], [0.04, -0.08]] };
        this.poolOccluded = new Material({ ...water, specularOcclusion: 0.7 });
        add('pool', Game.box(1.8, 0.12, 1.4, new Material(water), 1), V(c - 1, 0.06, 0));
        add('pool-occluded', Game.box(1.8, 0.12, 1.4, this.poolOccluded, 1), V(c + 1, 0.06, 0));

        // TEXTURE TRANSFORMS: move, turn or scale a texture without touching the UVs. Per texture slot (base, normal,
        // metallicRoughness, occlusion, emissive): { offset: [u, v], rotation: radians, scale: [u, v] }.
        stop('TEXTURE TRANSFORMS', 1.95);
        const grid = (tt) => new Material({ textureIndex: X.uvgrid.albedo, metallic: 0, roughness: 0.8, textureTransforms: tt });
        [[null, 'as is'], [{ base: { offset: [0.5, 0] } }, 'offset'], [{ base: { rotation: Math.PI / 4 } }, 'rotation'], [{ base: { scale: [2, 2] } }, 'scale']].forEach(([tt, name], i) => {
            add('tt' + i, Game.plane(V(0, 0, 0), V(0, 0, 1), V(1, 0, 0), 1.2, 1.2, grid(tt), 1.2), V(c - 2.25 + i * 1.5, 0.75, 0));
            tag(name, c - 2.25 + i * 1.5, 0, 1.55);
        });

        // SECOND UV SET: a triangle can carry two sets of UVs (t.uvs and t.uvs1), and each texture picks one with texCoord.
        // Models use it for a separate unwrap, e.g. decals or baked lighting. Both sheets have the same two sets (the second is
        // the first turned a quarter turn); the right one's texture reads set 1.
        stop('SECOND UV SET', 1.95); tag('set 0', c - 0.8, 0, 1.55); tag('set 1', c + 0.8, 0, 1.55);
        const twoSets = (look) => {
            const tris = Game.plane(V(0, 0, 0), V(0, 0, 1), V(1, 0, 0), 1.2, 1.2, look, 1.2);
            for (const t of tris) t.uvs1 = t.uvs.map((p) => ({ u: p.v, v: 1 - p.u }));
            return tris;
        };
        add('uv0', twoSets(new Material({ textureIndex: X.uvgrid.albedo })), V(c - 0.8, 0.75, 0));
        add('uv1', twoSets(new Material({ textureIndex: X.uvgrid.albedo, textureTransforms: { base: { texCoord: 1 } } })), V(c + 0.8, 0.75, 0));

        // SHARED MATERIAL vs TRIANGLE FIELDS: the five orbs on the left share ONE Material. The button changes it, calls
        // material.changed(), and all five follow at once. The orb on the right says the same thing with fields on its own
        // triangles, so it stays as it was. Use a Material for a look several things share or that changes while the game runs;
        // triangle fields for one-offs.
        stop('SHARED MATERIAL vs TRIANGLE FIELDS', 1.3); tag('one Material, 5 orbs', c - 0.6, 0, 0.9); tag('own fields', c + 2, 0, 0.9);
        this.shared = new Material({ metallic: 1, roughness: 0.15 });
        for (let i = 0; i < 5; i++) add('orb' + i, Game.sphere(0.32, this.shared, 2, 1, '#e8b24a'), V(c - 2.2 + i * 0.8, 0.32, 0));
        add('orb-own', Game.sphere(0.32, { metallic: 1, roughness: 0.15 }, 2, 1, '#e8b24a'), V(c + 2, 0.32, 0));

        const len = (stops.length - 1) * GAP;
        add('m-floor', Game.plane(V(0, 0, 0), V(0, 1, 0), V(1, 0, 0), len + 16, 16, tex('cobble'), 1, '#6a6a78'), V(len / 2, 0, 0));
        return { objects, exhibits, stops, stop: 0, target: V(0, 0.7, 0), yaw: 0, pitch: 0.3, dist: 6.5 };
    }

    // What the "Shared material" button cycles through. Changing a Material: set its fields, then call material.changed().
    static SHARED_LOOKS = [
        { name: 'polished metal', metallic: 1, roughness: 0.15 },
        { name: 'brushed metal', metallic: 1, roughness: 0.5 },
        { name: 'glossy paint', metallic: 0, roughness: 0.25 },
        { name: 'cobble texture', metallic: 0, roughness: 0.9, texture: 'cobble' }
    ];
    _nextSharedLook() {
        this.sharedLook = (this.sharedLook + 1) % Game.SHARED_LOOKS.length;
        const look = Game.SHARED_LOOKS[this.sharedLook], layer = look.texture ? this.layers[look.texture] : null;
        Object.assign(this.shared, { metallic: look.metallic, roughness: look.roughness,
            textureIndex: layer ? layer.albedo : -1, normalMapIndex: layer ? layer.normal : -1 });
        this.shared.changed();
        this.sharedButton.text = 'Shared material: ' + look.name;
    }

    // One line switches the whole look: sun height, strength and colour, ambient light and sky. The sun's direction around the
    // compass is kept (the demo still sweeps it). Already-drawn objects need nothing: lighting is read every frame.
    _nextTimeOfDay() {
        const T = Game.TIMES_OF_DAY, name = T[(T.indexOf(this.timeOfDay || 'day') + 1) % T.length];
        this.timeOfDay = name;
        this.renderer3D.applyLightingProfile({ timeOfDay: name, sky: { visible: this.skyVisible !== false } });   // keep the sky toggle's choice
        this.timeButton.text = 'Time of day: ' + name;
    }

    // Walk the MATERIALS scene's camera to exhibit i.
    _goToStop(i) {
        const sc = this.scenes.materials;
        sc.stop = (i + sc.stops.length) % sc.stops.length;
        sc.target = new Vector3(sc.stops[sc.stop].x, 0.7, 0);
        this.yaw = 0; this.pitch = 0.3; this.dist = 6.5;
        this.stopLabel.text = `${sc.stop + 1} / ${sc.stops.length}: ${sc.stops[sc.stop].title}`;
    }

    _add(list, name, triangles, pos) {
        const o = new RenderableObject();
        o.name = name;
        o.triangles = triangles;
        o.isStatic = true;                // geometry is uploaded once; moving/rotating the object is still free
        o._textureSet = this.textureSet;  // rule 4
        o.position = pos;
        list.push(o);
        return o;
    }

    // A point light that wanders past the exhibits: moving light is what makes a normal map visible. The last argument
    // (castsShadows: true) gives it shadows in every direction: the exhibits throw moving shadows as it passes.
    _buildTorch() {
        const V = (x, y, z) => new Vector3(x, y, z);
        this.torch = this.renderer3D.lightManager.createPointLight(V(0, 1.2, 3), V(1.0, 0.62, 0.3), Game.TORCH, 7, true);
        // A light itself is invisible: this ActionSprite3D marks where it is. A billboard (always faces the camera) in the 3D
        // scene, so exhibits hide it when it passes behind them and it shrinks with distance. Its picture is a soft dot painted
        // on a canvas and handed over as base64 PNG; 'additive' blending adds its colour to what's behind it, like a glow.
        const dot = Game.canvas(), g = dot.getContext('2d'), grad = g.createRadialGradient(256, 256, 0, 256, 256, 256);
        grad.addColorStop(0, 'rgba(255,240,200,1)'); grad.addColorStop(0.25, 'rgba(255,170,70,0.9)'); grad.addColorStop(1, 'rgba(255,120,30,0)');
        g.fillStyle = grad; g.fillRect(0, 0, 512, 512);
        this.torchSprite = new ActionSprite3D({ base64Data: dot.toDataURL('image/png').split(',')[1], width: 0.35, height: 0.35, billboard: true, blendMode: 'additive', position: V(0, 1.2, 3) });
        for (const s of Object.values(this.scenes)) s.objects.push(this.torchSprite);
    }

    // ---- 5. the game --------------------------------------------------------------------------------------------------------
    _buildUI() {
        const ui = this.ui, panelW = 262, x = 14;
        const T = this.texturesUI = [], M = this.materialsUI = [];
        const t = (c) => (T.push(c), c), m = (c) => (M.push(c), c);

        // the TEXTURES scene's panels
        t(ui.makePanel({ x: 6, y: 6, width: panelW + 24, height: 592, title: 'Textures', zIndex: 0 }));
        t(ui.makeLabel({ x: x + 6, y: 40, width: panelW, height: 18, text: 'drag to orbit, wheel to zoom', fontSize: 12, color: 'muted', zIndex: 1 }));
        t(ui.makeLabel({ x: x + 6, y: 66, width: panelW, height: 18, text: 'INSPECT A MATERIAL', fontSize: 12, color: 'muted', uppercase: true, zIndex: 1 }));
        this.radio = t(ui.makeRadioGroup({
            x: x + 6, y: 86, width: panelW, height: Game.MATERIALS.length * 26, itemHeight: 26, zIndex: 1, selected: this.inspected,
            options: this.materials.map((mat, i) => ({ label: mat.title, value: i })),
            onChange: (i) => this._inspect(i)
        }));
        // The global normal map strength multiplies every surface's (a Material's own is normalScale).
        this.normalSlider = t(ui.makeSlider({ x: x + 6, y: 304, width: panelW - 12, label: 'Normal map strength (global)', min: 0, max: 2, step: 0.05, value: 1, zIndex: 1,
            onChange: (v) => { lightingConstants.MATERIAL.NORMAL_MAP_STRENGTH.value = v; } }));
        this.roughSlider = t(ui.makeSlider({ x: x + 6, y: 344, width: panelW - 12, label: 'Roughness (selected material)', min: 0, max: 1, step: 0.01, value: 0.85, zIndex: 1,
            onChange: (v) => this._setMaterial({ roughness: v }) }));
        this.metalSlider = t(ui.makeSlider({ x: x + 6, y: 384, width: panelW - 12, label: 'Metallic (selected material)', min: 0, max: 1, step: 0.01, value: 0, zIndex: 1,
            onChange: (v) => this._setMaterial({ metallic: v }) }));
        this.sunSlider = t(ui.makeSlider({ x: x + 6, y: 424, width: panelW - 12, label: 'Sun direction (degrees)', min: 150, max: 330, step: 1, value: this.sunAzimuth, zIndex: 1,
            onChange: (v) => { this.sunAzimuth = v; this.animateSun = false; this.sunToggle.checked = false; } }));
        this.sunToggle = t(ui.makeToggle({ x: x + 6, y: 472, label: 'Animate the sun', checked: this.animateSun, zIndex: 1, clickableLabel: true, onChange: (c) => { this.animateSun = c; } }));
        this.torchToggles = [t(ui.makeToggle({ x: x + 6, y: 500, label: 'Moving point light', checked: this.torchOn, zIndex: 1, clickableLabel: true, onChange: (c) => this._setTorch(c) }))];
        t(ui.makeToggle({ x: x + 6, y: 528, label: 'Mipmaps + anisotropic filtering', checked: true, zIndex: 1, clickableLabel: true,
            onChange: (c) => this._setFiltering(c) }));
        t(ui.makeToggle({ x: x + 6, y: 556, label: 'Animate LAVA (CPU repaint)', checked: this.animateLava, zIndex: 1, clickableLabel: true, onChange: (c) => { this.animateLava = c; } }));
        t(ui.makePanel({ x: Game.WIDTH - 292, y: 6, width: 286, height: 616, title: 'Layers of this material', zIndex: 0 }));

        // the MATERIALS scene's panel
        m(ui.makePanel({ x: 6, y: 6, width: panelW + 24, height: 560, title: 'Materials', zIndex: 0 }));
        [['drag to orbit, wheel to zoom', 40], ['In each pair: left without, right with.', 62], ['Every exhibit is commented in textures.js.', 80]]
            .forEach(([text, y]) => m(ui.makeLabel({ x: x + 6, y, width: panelW, height: 18, text, fontSize: 12, color: 'muted', zIndex: 1 })));
        m(ui.makeButton({ x: x + 6, y: 108, width: 40, height: 30, text: '<', zIndex: 1, onClick: () => this._goToStop(this.scenes.materials.stop - 1) }));
        m(ui.makeButton({ x: x + panelW - 46, y: 108, width: 40, height: 30, text: '>', zIndex: 1, onClick: () => this._goToStop(this.scenes.materials.stop + 1) }));
        this.stopLabel = m(ui.makeLabel({ x: x + 6, y: 144, width: panelW, height: 18, text: '', fontSize: 12, zIndex: 1 }));
        this.sharedButton = m(ui.makeButton({ x: x + 6, y: 168, width: panelW - 12, height: 30, text: 'Shared material: ' + Game.SHARED_LOOKS[0].name, zIndex: 1,
            onClick: () => this._nextSharedLook() }));
        // Live Material edits: change the field, then material.changed().
        m(ui.makeSlider({ x: x + 6, y: 220, width: panelW - 12, label: 'Clearcoat amount (right red ball)', min: 0, max: 1, step: 0.01, value: 1, zIndex: 1,
            onChange: (v) => { this.coat.clearcoat = { factor: v, roughnessFactor: 0.04 }; this.coat.changed(); } }));
        m(ui.makeSlider({ x: x + 6, y: 260, width: panelW - 12, label: 'Sheen amount (right ring)', min: 0, max: 1, step: 0.01, value: 1, zIndex: 1,
            onChange: (v) => { this.velvet.sheen = { colorFactor: [0.9 * v, 0.55 * v, 1 * v], roughnessFactor: 0.35 }; this.velvet.changed(); } }));
        m(ui.makeSlider({ x: x + 6, y: 300, width: panelW - 12, label: 'Specular occlusion (right pool)', min: 0, max: 1, step: 0.01, value: 0.7, zIndex: 1,
            onChange: (v) => { this.poolOccluded.specularOcclusion = v; this.poolOccluded.changed(); } }));
        m(ui.makeSlider({ x: x + 6, y: 340, width: panelW - 12, label: 'Normal map strength (global)', min: 0, max: 2, step: 0.05, value: 1, zIndex: 1,
            onChange: (v) => { lightingConstants.MATERIAL.NORMAL_MAP_STRENGTH.value = v; this.normalSlider.value = v; } }));
        this.sunToggle2 = m(ui.makeToggle({ x: x + 6, y: 390, label: 'Animate the sun', checked: this.animateSun, zIndex: 1, clickableLabel: true,
            onChange: (c) => { this.animateSun = c; this.sunToggle.checked = c; } }));
        this.torchToggles.push(m(ui.makeToggle({ x: x + 6, y: 418, label: 'Moving point light', checked: this.torchOn, zIndex: 1, clickableLabel: true, onChange: (c) => this._setTorch(c) })));
        m(ui.makeToggle({ x: x + 6, y: 446, label: 'Draw the sky behind the scene', checked: true, zIndex: 1, clickableLabel: true,
            onChange: (c) => { this.skyVisible = c; this.renderer3D.applyLightingProfile({ sky: { visible: c } }); } }));   // merges into the current sky
        m(ui.makeLabel({ x: x + 6, y: 474, width: panelW, height: 18, text: 'Off: the flat clearColor shows, but shiny', fontSize: 12, color: 'muted', zIndex: 1 }));
        m(ui.makeLabel({ x: x + 6, y: 492, width: panelW, height: 18, text: 'things still reflect the sky.', fontSize: 12, color: 'muted', zIndex: 1 }));
        this.timeButton = m(ui.makeButton({ x: x + 6, y: 518, width: panelW - 12, height: 30, text: 'Time of day: day', zIndex: 1, onClick: () => this._nextTimeOfDay() }));

        // the scene switch, always shown
        ui.makeButton({ x: Game.WIDTH / 2 - 150, y: Game.HEIGHT - 48, width: 140, height: 34, text: 'Textures scene', zIndex: 1, onClick: () => this._setScene('textures') });
        ui.makeButton({ x: Game.WIDTH / 2 + 10, y: Game.HEIGHT - 48, width: 140, height: 34, text: 'Materials scene', zIndex: 1, onClick: () => this._setScene('materials') });
        this._inspect(this.inspected);
        this._goToStop(0);
    }

    // Switch scenes: each keeps its own camera, and only its own panels are shown.
    _setScene(name) {
        if (this.scene) Object.assign(this.scene, { yaw: this.yaw, pitch: this.pitch, dist: this.dist });
        this.sceneName = name;
        this.scene = this.scenes[name];
        ({ yaw: this.yaw, pitch: this.pitch, dist: this.dist } = this.scene);
        for (const c of this.texturesUI) c.visible = name === 'textures';
        for (const c of this.materialsUI) c.visible = name === 'materials';
    }

    _setTorch(on) {
        this.torchOn = on;
        this.torch.setIntensity(on ? Game.TORCH : 0);
        this.torchSprite.alpha = on ? 1 : 0;
        for (const tg of this.torchToggles) tg.checked = on;
    }

    _inspect(i) {
        this.inspected = i;
        const m = this.materials[i], props = this.textureSet.materialProperties.get(m.name);
        this.roughSlider.value = props.roughness;
        this.metalSlider.value = props.metallic;
    }

    // Rule 6 live: change per-layer properties, then push them to the GPU.
    _setMaterial(change) {
        const name = this.materials[this.inspected].name;
        this.textureSet.setMaterialProperties(name, { ...this.textureSet.materialProperties.get(name), ...change });
        this.textureSet.updateMaterialPropertiesTexture();
    }

    // The CPU-repainted texture (rule 7). The engine has no "update this layer" call, so repaint the pixels (Game.lavaFrame) and upload them into
    // the layers yourself: texSubImage3D into the array at the layer indices you kept (this.layers). The crust moves, so albedo,
    // normal map and emissive map are all new every update. Mip levels are rebuilt after, or the lava would only animate up
    // close. Up to 24 times a second (every third frame at 60 fps) is plenty for slow plates. Restore the binding, as always.
    _updateLava(dt) {
        this.lavaClock += dt;
        if (this.lavaClock < 1 / 24) return;
        this.lavaClock = 0;
        const gl = this.renderer3D.gl, S = Game.S, L = this.layers.lava, lava = this.lava.lava, previous = gl.getParameter(gl.TEXTURE_BINDING_2D_ARRAY);
        Game.lavaFrame(lava, this.time);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.textureSet.textureArray);
        for (const [layer, pixels] of [[L.albedo, lava.albedoPx], [L.normal, lava.normalPx], [L.emissive, lava.emissivePx]]) {
            gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, S, S, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        }
        if (this.filtering) gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, previous);
        if (this.materials[this.inspected] === this.lava && (this.lavaFrames = (this.lavaFrames || 0) + 1) % 2 === 0) { // keep the inspector's pictures live
            this.lava.albedo.getContext('2d').putImageData(lava.images[0], 0, 0);
            this.lava.normal.getContext('2d').putImageData(lava.images[1], 0, 0);
            this.lava.emissive.getContext('2d').putImageData(lava.images[2], 0, 0);
            Game.lavaHeightPicture(lava, this.lava.heightPreview);
        }
    }

    action_update(dt) {
        dt = Math.min(dt || 1 / 60, 0.05);
        if (!this.ready) return;
        this.time += dt;
        if (this.animateLava && this.sceneName === 'textures') this._updateLava(dt);
        this.ui.update(dt);
        this._orbit();

        if (this.animateSun) { this.sunAzimuth = 250 + 45 * Math.sin(this.time * 0.25); this.sunSlider.value = this.sunAzimuth; } // sweep across the lit side
        this.sunToggle2.checked = this.animateSun;
        this.renderer3D.applyLightingProfile({ sun: { azimuth: this.sunAzimuth } });
        if (this.torchOn) {
            const a = this.time * 0.38;
            const tour = this.sceneName === 'materials', cx = tour ? this.scene.target.x : 0, reach = tour ? 2.5 : 7.5;   // in MATERIALS it follows the tour
            this.torch.setPosition(new Vector3(cx + Math.sin(a) * reach, 1.1 + 0.3 * Math.sin(a * 2.3), (tour ? 1.6 : 0.4) + Math.cos(a * 1.4) * 0.6));
            this.torchSprite.position = this.torch.position;
        }
        this.torus.rotationY += dt * 0.5;
    }

    // Left-drag orbits (unless the press started on the UI), the wheel zooms.
    _orbit() {
        const p = this.input.getPointerPosition(), down = this.input.isLeftMouseButtonDown();
        if (down && !this._dragging && !this.ui.capturesPointer(p.x, p.y)) { this._dragging = true; this._last = null; } // start tracking on the NEXT frame: the pointer may have jumped
        if (!down) this._dragging = false;
        if (this._dragging && this._last) {
            this.yaw -= (p.x - this._last.x) * 0.006;
            this.pitch = Math.min(1.45, Math.max(0.03, this.pitch + (p.y - this._last.y) * 0.005));
        }
        this._last = { x: p.x, y: p.y };
        const wheel = this.input.consumeWheel();
        if (wheel.y && !this.ui.capturesPointer(p.x, p.y)) this.dist = Math.min(40, Math.max(4, this.dist * (1 + wheel.y * 0.0012)));
        const target = this.scene.target;
        this.camera.target = target;
        this.camera.position = target.add(new Vector3(Math.sin(this.yaw) * Math.cos(this.pitch), Math.sin(this.pitch), Math.cos(this.yaw) * Math.cos(this.pitch)).mult(this.dist));
    }

    // A pinhole projection of a world point to screen pixels (the engine has none): enough to pin labels onto the scene.
    _toScreen(p) {
        const cam = this.camera, f = cam.target.sub(cam.position).normalize(), r = f.cross(cam.up).normalize(), u = r.cross(f);
        const d = p.sub(cam.position), z = d.dot(f);
        if (z < 0.1) return null;
        const k = 1 / Math.tan(cam.fov / 2);
        return { x: Game.WIDTH / 2 + (d.dot(r) / z) * k * (Game.HEIGHT / 2), y: Game.HEIGHT / 2 - (d.dot(u) / z) * k * (Game.HEIGHT / 2) };
    }

    action_draw(alpha) {
        const ctx = this.canvases.guiCtx;
        ctx.clearRect(0, 0, Game.WIDTH, Game.HEIGHT);
        if (!this.ready) {
            ctx.fillStyle = '#e8e8f0'; ctx.font = '600 22px sans-serif'; ctx.textAlign = 'center';
            ctx.fillText('Painting textures in code...', Game.WIDTH / 2, Game.HEIGHT / 2);
            return;
        }
        // clearColor: the flat backdrop, seen only while the sky is hidden (see THE BACKGROUND AND THE TIME OF DAY, above Game.TIMES_OF_DAY)
        this.renderer3D.render({ renderableObjects: this.scene.objects, camera: this.camera, clearColor: { r: 0.05, g: 0.06, b: 0.09 } });
        this._drawLabels(ctx);   // under the UI, so panels cover them
        this.ui.draw('gui');
        if (this.sceneName === 'textures') this._drawLayers(ctx);   // over the right panel's background
    }

    _drawLabels(ctx) {
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        for (const ex of this.scene.exhibits) {
            if (this.scene.stops && Math.abs(ex.x - this.scene.target.x) > 3.2) continue;   // the tour: only the exhibit you're at
            const s = this._toScreen(new Vector3(ex.x, ex.top + 0.35, ex.z));
            if (!s) continue;
            ctx.font = ex.small ? '11px sans-serif' : '600 13px sans-serif';
            const w = ctx.measureText(ex.label).width + (ex.small ? 10 : 16), h = ex.small ? 18 : 24;
            ctx.fillStyle = ex.small ? 'rgba(8,10,16,0.55)' : 'rgba(8,10,16,0.72)'; ctx.fillRect(s.x - w / 2, s.y - h / 2, w, h);
            ctx.fillStyle = ex.small ? '#d6d6e2' : '#f1f1f6'; ctx.fillText(ex.label, s.x, s.y);
        }
    }

    // The right-hand inspector: the actual canvases that were uploaded, plus the CPU-only height field they were made from.
    _drawLayers(ctx) {
        const m = this.materials[this.inspected], layer = this.layers[m.name], X = Game.WIDTH - 292 + 12, size = 124;
        const entries = [
            { title: 'ALBEDO', note: `layer ${layer.albedo}: base color`, img: m.albedo },
            { title: 'HEIGHT', note: 'CPU only, never uploaded', img: m.heightPreview },
            { title: 'NORMAL', note: layer.normal >= 0 ? `layer ${layer.normal}: rgb = n * 0.5 + 0.5` : 'none', img: m.normal },
            { title: 'EMISSIVE', note: layer.emissive >= 0 ? `layer ${layer.emissive}: added as light` : 'none', img: m.emissive }
        ];
        ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
        entries.forEach((e, i) => {
            const x = X + (i % 2) * (size + 14), y = 52 + Math.floor(i / 2) * (size + 62);
            ctx.fillStyle = '#9898b8'; ctx.font = '600 12px sans-serif'; ctx.fillText(e.title, x, y + 2);
            if (e.img) ctx.drawImage(e.img, x, y + 8, size, size);
            else { ctx.fillStyle = 'rgba(255,255,255,0.06)'; ctx.fillRect(x, y + 8, size, size); }
            ctx.fillStyle = '#c8c8d8'; ctx.font = '11px sans-serif'; ctx.fillText(e.note, x, y + size + 26);
        });
        const lines = m.procedural ? [
            'COMPUTED: the GPU works out its',
            'colour, bumps and glow per pixel,',
            'every frame (MOLTEN_GLSL). The',
            'albedo above is only a stand-in.'
        ] : [
            'Normal map: flat = (128,128,255).',
            'Red = x (right), green = y (UP).',
            'The shader only ever sees the',
            'normal map, never the height.'
        ];
        lines.push('', 'Roughness and metallic belong to', 'the albedo layer, not the pixels.');
        if (m.scrollLayers) lines.push('', 'MOVING: painted once. Its', `${m.scrollLayers.length} scrollLayers slide copies of it`, 'past each other on the GPU and', 'average them (rule 7): free.');
        ctx.fillStyle = '#9898b8'; ctx.font = '12px sans-serif';
        lines.forEach((l, i) => ctx.fillText(l, X, 440 + i * 17));
    }
}
