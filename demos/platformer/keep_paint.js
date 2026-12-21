// demos/platformer/keep_paint.js — every material of Ember Keep, painted in code (the texture demo's recipe: a tileable height
// field -> albedo with baked cavity + a Sobel normal map, an emissive layer where things glow, roughness / metallic per layer).
//
//   const mats = await KeepPaint.build(gl);   // { textureSet, layers: { stone: {albedo, normal, emissive}, ... } }
//
// One palette for the whole island at dusk: warm weathered stone, dark iron, old timber, ember lava, moss-green grass, pale sand,
// grey cliff rock, deep sea water.

class KeepPaint {
    static S = 512;

    // ---- toolkit (tileable noise, cells, fields, canvases) ----
    static rng(seed) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }
    static hash(x, y, seed = 0) { let h = (x * 374761393 + y * 668265263 + seed * 1442695041) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16; return (h >>> 0) / 4294967296; }
    static mix(a, b, t) { return a + (b - a) * t; }
    static ss(a, b, x) { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }
    static rgb(hex) { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
    static noise(cx, cy = cx, seed = 1) {
        const S = KeepPaint.S, out = new Float32Array(S * S), lat = new Float32Array(cx * cy), R = KeepPaint.rng(seed * 7919 + cx * 31 + cy);
        for (let i = 0; i < lat.length; i++) lat[i] = R();
        const kx = cx / S, ky = cy / S;
        for (let y = 0; y < S; y++) {
            const fy = y * ky, y0 = Math.floor(fy), ty = fy - y0, t2 = ty * ty * (3 - 2 * ty), ra = (y0 % cy) * cx, rb = ((y0 + 1) % cy) * cx;
            for (let x = 0; x < S; x++) {
                const fx = x * kx, x0 = Math.floor(fx), tx = fx - x0, s2 = tx * tx * (3 - 2 * tx), xa = x0 % cx, xb = (x0 + 1) % cx;
                const top = lat[ra + xa] + (lat[ra + xb] - lat[ra + xa]) * s2, bot = lat[rb + xa] + (lat[rb + xb] - lat[rb + xa]) * s2;
                out[y * S + x] = top + (bot - top) * t2;
            }
        }
        return out;
    }
    static fbm(cx, cy = cx, oct = 4, seed = 1) {
        const S = KeepPaint.S, out = new Float32Array(S * S); let amp = 1, tot = 0;
        for (let o = 0; o < oct; o++, amp *= 0.5, cx *= 2, cy *= 2) { const n = KeepPaint.noise(cx, cy, seed + o * 101); for (let i = 0; i < out.length; i++) out[i] += n[i] * amp; tot += amp; }
        for (let i = 0; i < out.length; i++) out[i] /= tot;
        return out;
    }
    static worley(grid, seed = 1) {
        const S = KeepPaint.S, R = KeepPaint.rng(seed * 104729), pts = new Float32Array(grid * grid * 2), cell = S / grid;
        for (let i = 0; i < grid * grid; i++) { pts[i * 2] = ((i % grid) + R()) * cell; pts[i * 2 + 1] = (Math.floor(i / grid) + R()) * cell; }
        const f1 = new Float32Array(S * S), f2 = new Float32Array(S * S), id = new Uint16Array(S * S);
        for (let y = 0; y < S; y++) {
            const gy = Math.floor(y / cell);
            for (let x = 0; x < S; x++) {
                const gx = Math.floor(x / cell); let d1 = 1e9, d2 = 1e9, who = 0;
                for (let oy = -1; oy <= 1; oy++) {
                    const cr = gy + oy, cw = (cr + grid) % grid;
                    for (let ox = -1; ox <= 1; ox++) {
                        const xr = gx + ox, xw = (xr + grid) % grid, p = (cw * grid + xw) * 2;
                        const dx = pts[p] + (xr - xw) * cell - x, dy = pts[p + 1] + (cr - cw) * cell - y, d = dx * dx + dy * dy;
                        if (d < d1) { d2 = d1; d1 = d; who = cw * grid + xw; } else if (d < d2) d2 = d;
                    }
                }
                const i = y * S + x; f1[i] = Math.sqrt(d1) / cell; f2[i] = Math.sqrt(d2) / cell; id[i] = who;
            }
        }
        return { f1, f2, id };
    }
    static field(fn) { const S = KeepPaint.S, f = new Float32Array(S * S); for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) f[i] = fn(x, y, i); return f; }
    static image(fn) {
        const S = KeepPaint.S, c = document.createElement("canvas"); c.width = c.height = S;
        const ctx = c.getContext("2d"), img = ctx.createImageData(S, S), d = img.data;
        for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) { const p = fn(x, y, i); d[i * 4] = p[0]; d[i * 4 + 1] = p[1]; d[i * 4 + 2] = p[2]; d[i * 4 + 3] = 255; }
        ctx.putImageData(img, 0, 0);
        return c;
    }
    static normalMap(h, strength = 3) {
        const S = KeepPaint.S, at = (x, y) => h[((y + S) % S) * S + ((x + S) % S)];
        return KeepPaint.image((x, y) => {
            const dx = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - (at(x - 1, y - 1) + 2 * at(x - 1, y) + at(x - 1, y + 1));
            const dy = at(x - 1, y - 1) + 2 * at(x, y - 1) + at(x + 1, y - 1) - (at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1));
            const nx = -dx * strength, ny = -dy * strength, l = Math.hypot(nx, ny, 1);
            return [(nx / l * 0.5 + 0.5) * 255, (ny / l * 0.5 + 0.5) * 255, (1 / l * 0.5 + 0.5) * 255];
        });
    }

    // ---- the materials: each returns { albedo, normal, emissive, roughness, metallic } ----

    // Castle masonry: big dressed blocks in uneven courses, warm grey-ochre, lichen and soot, deep mortar joints.
    static stone() {
        const P = KeepPaint, S = P.S, rows = 4, rowH = S / rows, grain = P.fbm(48, 48, 3, 101), clump = P.fbm(5, 5, 3, 102), lichen = P.fbm(6, 6, 4, 103), chip = P.fbm(24, 24, 2, 104);
        const edge = new Float32Array(S * S), id = new Float32Array(S * S);
        for (let y = 0, i = 0; y < S; y++) {
            const r = Math.floor(y / rowH), dy = Math.min(y - r * rowH, (r + 1) * rowH - y), per = 2 + (r % 2), bw = S / per, off = P.hash(r, 9, 105) * bw;
            for (let x = 0; x < S; x++, i++) { const xs = (x + off) % S, c = Math.floor(xs / bw), bx = xs - c * bw; edge[i] = Math.min(dy, bx, bw - bx); id[i] = P.hash(c, r, 106); }
        }
        const height = P.field((x, y, i) => {
            const b = P.ss(5, 22, edge[i] + (chip[i] - 0.5) * 14);
            return P.mix(0.08 + 0.1 * grain[i], 0.72 + 0.16 * id[i] + 0.18 * (grain[i] - 0.5) - 0.12 * P.ss(0.62, 0.8, chip[i]), b);
        });
        const pal = ["#8f8577", "#9c9080", "#7f766a", "#a39886", "#8a7f6f"].map(P.rgb), mortar = P.rgb("#5b544b"), moss = P.rgb("#5f6a3a"), soot = [42, 36, 32];
        const albedo = P.image((x, y, i) => {
            const b = P.ss(5, 9, edge[i] + (chip[i] - 0.5) * 14), c = pal[Math.floor(id[i] * pal.length)], tone = (0.78 + 0.4 * clump[i]) * (0.88 + 0.24 * grain[i]);
            const m = P.ss(0.6, 0.78, lichen[i]) * 0.7, s = P.ss(0.7, 0.9, 1 - clump[i]) * 0.35, cav = 0.68 + 0.32 * height[i];
            return [0, 1, 2].map((k) => { let v = P.mix(mortar[k], c[k] * tone, b); v = P.mix(v, moss[k], m * b); v = P.mix(v, soot[k], s); return v * cav; });
        });
        return { albedo, normal: P.normalMap(height, 5), roughness: 0.9, metallic: 0 };
    }
    // Courtyard cobbles (rounded, dirt in the seams).
    static cobble() {
        const P = KeepPaint, w = P.worley(9, 111), grain = P.fbm(48, 48, 3, 112), tone = P.fbm(5, 5, 2, 113);
        const rim = P.field((x, y, i) => w.f2[i] - w.f1[i]);
        const height = P.field((x, y, i) => P.mix(0.04, 0.55 + 0.45 * P.hash(w.id[i], 0, 114), Math.pow(P.ss(0, 0.5, rim[i]), 0.6)) + 0.07 * (grain[i] - 0.5));
        const dirt = [58, 48, 38];
        const albedo = P.image((x, y, i) => {
            const g = (0.36 + 0.3 * P.hash(w.id[i], 1, 115)) * (0.85 + 0.3 * tone[i]) * (0.88 + 0.24 * grain[i]) * 255, warm = 0.05 + (P.hash(w.id[i], 2, 116) - 0.5) * 0.14;
            const dome = P.ss(0, 0.35, rim[i]), cav = 0.68 + 0.32 * Math.min(1, height[i] * 1.2);
            return [g * (1 + warm), g * (1 + warm * 0.3), g * (1 - warm)].map((v, k) => P.mix(dirt[k], v, dome) * cav);
        });
        return { albedo, normal: P.normalMap(height, 4.5), roughness: 0.92, metallic: 0 };
    }
    // Old timber planks (scaffolds, bridges, crates).
    static planks() {
        const P = KeepPaint, S = P.S, boards = 4, bh = S / boards, gap = 4, warp = P.fbm(2, 20, 3, 121), streak = P.fbm(2, 170, 2, 122), fiber = P.fbm(3, 320, 1, 123), weather = P.fbm(6, 6, 3, 124);
        const edge = new Float32Array(S * S), plank = new Float32Array(S * S);
        for (let y = 0, i = 0; y < S; y++) { const b = Math.floor(y / bh), yl = y - b * bh, joint = P.hash(b, 0, 125) * S; for (let x = 0; x < S; x++, i++) { const u = (x - joint + S) % S; edge[i] = Math.min(yl, bh - yl, u, S - u); plank[i] = b; } }
        const ring = (i, y) => 0.5 + 0.5 * Math.sin(((y % bh) / bh * 5 + warp[i] * 3.2 + P.hash(plank[i], 1, 126) * 9) * Math.PI * 2);
        const height = P.field((x, y, i) => P.ss(gap / 2, gap / 2 + 4, edge[i]) * (0.85 + 0.07 * ring(i, y) + 0.08 * (fiber[i] - 0.5)));
        const dark = P.rgb("#4a2f1b"), light = P.rgb("#9a7046"), grey = P.rgb("#7d7468");
        const albedo = P.image((x, y, i) => {
            const t = 0.5 * ring(i, y) + 0.35 * streak[i] + 0.15 * fiber[i], tint = 0.86 + 0.24 * P.hash(plank[i], 2, 127), g = P.ss(2, 6, edge[i]), wth = P.ss(0.5, 0.8, weather[i]) * 0.45;
            return [0, 1, 2].map((k) => P.mix(P.mix(dark[k], light[k], t), grey[k], wth) * tint * (0.35 + 0.65 * g) * (0.7 + 0.3 * height[i]));
        });
        return { albedo, normal: P.normalMap(height, 2.2), roughness: 0.75, metallic: 0 };
    }
    // Forge iron: dark riveted plates, rust bleeding from the seams, a little heat bluing.
    static iron() {
        const P = KeepPaint, S = P.S, panel = S / 2, inset = 28, bolt = 10, brush = P.fbm(2, 220, 2, 131), fine = P.fbm(3, 300, 1, 132), patina = P.fbm(5, 5, 4, 133);
        const height = P.field((x, y, i) => {
            const px = x % panel, py = y % panel, seam = P.ss(0, 10, Math.min(px, panel - px, py, panel - py));
            const rx = Math.min(Math.abs(px - inset), Math.abs(px - (panel - inset))), ry = Math.min(Math.abs(py - inset), Math.abs(py - (panel - inset)));
            return 0.05 + 0.62 * seam + 0.3 * (1 - P.ss(bolt * 0.35, bolt, Math.hypot(rx, ry))) + 0.045 * (brush[i] - 0.5) + 0.03 * (fine[i] - 0.5);
        });
        const steel = P.rgb("#4c4f54"), rust = P.rgb("#7a3f22"), blue = P.rgb("#3b4660");
        const albedo = P.image((x, y, i) => {
            const r = P.ss(0.55, 0.72, patina[i]) * 0.9 + (1 - P.ss(0, 0.3, height[i])) * 0.4, b = P.ss(0.3, 0.1, patina[i]) * 0.5;
            const t = (0.86 + 0.28 * brush[i]) * (0.94 + 0.12 * fine[i]) * (0.45 + 0.55 * Math.min(1, height[i] * 1.5));
            return [0, 1, 2].map((k) => P.mix(P.mix(steel[k], blue[k], b), rust[k] * (0.7 + 0.5 * fine[i]), Math.min(1, r)) * t);
        });
        return { albedo, normal: P.normalMap(height, 3), roughness: 0.45, metallic: 0.85 };
    }
    // Lava: cooling black crust plates over a molten glow (the glow is the emissive layer).
    static lava() {
        const P = KeepPaint, w = P.worley(7, 141), turb = P.fbm(4, 4, 4, 142), grain = P.fbm(40, 40, 2, 143);
        const crack = P.field((x, y, i) => 1 - P.ss(0.02, 0.16 + 0.1 * turb[i], w.f2[i] - w.f1[i]));
        const height = P.field((x, y, i) => (1 - crack[i]) * (0.6 + 0.3 * grain[i]));
        const hot = (i) => Math.min(1, crack[i] * (0.75 + 0.5 * turb[i]));
        const albedo = P.image((x, y, i) => { const c = 25 + 30 * grain[i]; const h = hot(i); return [P.mix(c, 255, h), P.mix(c * 0.85, 120, h), P.mix(c * 0.8, 30, h)]; });
        const emissive = P.image((x, y, i) => { const h = hot(i); return [255 * h, (110 + 90 * turb[i]) * h * h, 20 * h * h * h]; });
        // In the level it's PROCEDURAL (KeepPaint.LAVA_GLSL): the GPU computes the same picture every frame with the plates
        // drifting, so the cracks open, close and shift. These painted layers are only its stand-in (and the albedo layer is
        // how triangles find the material).
        return { albedo, normal: P.normalMap(height, 3), emissive, roughness: 0.8, metallic: 0, procedural: "lava", proceduralParams: [7, 1, 0] };
    }
    // Grass: a soft lawn seen from standing height. Everything is isotropic (no stretched noise, so no woven cross-hatch):
    // broad light/dark patches, mid-size clumps, a fine speckle of blade tips, and a few dry and bare spots.
    static grass() {
        const P = KeepPaint, patch = P.fbm(3, 3, 4, 151), clump = P.fbm(14, 14, 3, 152), fine = P.fbm(110, 110, 2, 153), soil = P.fbm(9, 9, 3, 154);
        const height = P.field((x, y, i) => 0.4 + 0.3 * clump[i] + 0.25 * (fine[i] - 0.5));
        const a = P.rgb("#3f5f25"), b = P.rgb("#6e8f36"), dry = P.rgb("#8c8445"), dirt = P.rgb("#4e3f2a");
        const albedo = P.image((x, y, i) => {
            const t = Math.min(1, Math.max(0, 0.15 + 0.55 * clump[i] + 0.5 * (fine[i] - 0.5) + 0.35 * (patch[i] - 0.5)));
            const d = P.ss(0.6, 0.78, patch[i]) * 0.35, s = P.ss(0.74, 0.86, soil[i]) * 0.45;
            return [0, 1, 2].map((k) => P.mix(P.mix(P.mix(a[k], b[k], t), dry[k], d), dirt[k], s) * (0.85 + 0.25 * fine[i]));
        });
        return { albedo, normal: P.normalMap(height, 1.2), roughness: 0.95, metallic: 0 };
    }
    // Beach sand: fine grain and wind ripples.
    static sand() {
        const P = KeepPaint, S = P.S, grain = P.fbm(120, 120, 2, 161), warp = P.fbm(3, 3, 3, 162), tone = P.fbm(5, 5, 3, 163);
        const height = P.field((x, y, i) => 0.5 + 0.18 * Math.sin((y / S * 14 + warp[i] * 2.5) * Math.PI * 2) + 0.15 * (grain[i] - 0.5));
        const c = P.rgb("#cbb48a"), w = P.rgb("#a8906a");
        const albedo = P.image((x, y, i) => [0, 1, 2].map((k) => P.mix(w[k], c[k], 0.5 + 0.5 * tone[i]) * (0.82 + 0.22 * grain[i]) * (0.85 + 0.15 * height[i])));
        return { albedo, normal: P.normalMap(height, 1.6), roughness: 0.95, metallic: 0 };
    }
    // Cliff rock: fractured strata, grey with warm iron staining.
    static rock() {
        const P = KeepPaint, S = P.S, w = P.worley(5, 171), strata = P.fbm(2, 24, 4, 172), grain = P.fbm(64, 64, 2, 173), stain = P.fbm(4, 4, 3, 174);
        const height = P.field((x, y, i) => 0.25 + 0.4 * P.ss(0, 0.45, w.f2[i] - w.f1[i]) + 0.25 * strata[i] + 0.12 * (grain[i] - 0.5));
        const g = P.rgb("#6d6862"), d = P.rgb("#3e3a36"), st = P.rgb("#8a6a4a");
        const albedo = P.image((x, y, i) => [0, 1, 2].map((k) => P.mix(P.mix(d[k], g[k], height[i] * 1.2), st[k], P.ss(0.6, 0.85, stain[i]) * 0.5) * (0.85 + 0.25 * grain[i])));
        return { albedo, normal: P.normalMap(height, 5.5), roughness: 0.92, metallic: 0 };
    }
    // Glacier ice: pale blue-white, cracked into facets, glossy (drawn see-through with the kit's `opacity`).
    static ice() {
        const P = KeepPaint, w = P.worley(6, 241), frost = P.fbm(16, 16, 3, 242), depth = P.fbm(3, 3, 3, 243);
        const height = P.field((x, y, i) => 0.55 + 0.35 * P.ss(0, 0.12, w.f2[i] - w.f1[i]) + 0.1 * (frost[i] - 0.5));
        const deep = P.rgb("#5fa6c8"), pale = P.rgb("#dff3fb"), crack = P.rgb("#3f88b0");
        const albedo = P.image((x, y, i) => [0, 1, 2].map((k) => P.mix(P.mix(deep[k], pale[k], 0.45 + 0.5 * depth[i] + 0.15 * frost[i]), crack[k], (1 - P.ss(0, 0.05, w.f2[i] - w.f1[i])) * 0.6)));
        return { albedo, normal: P.normalMap(height, 3), roughness: 0.15, metallic: 0 };
    }
    // Sea water: deep teal waves (drawn semi-transparent), painted once from three tileable wave layers (long swells, chop, fine
    // ripples). It MOVES on the GPU: the material's scrollLayers (build) slide copies of it past each other.
    static water() {
        const P = KeepPaint, S = P.S, TAU = Math.PI * 2;
        const a = P.fbm(4, 4, 4, 181), b = P.fbm(8, 3, 3, 182), chop = P.fbm(8, 8, 3, 183), fine = P.fbm(24, 24, 2, 184);
        const swell = P.field((x, y, i) => 0.5 + 0.5 * Math.sin((x / S * 6 + a[i] * 3) * TAU) * Math.sin((y / S * 5 + b[i] * 2) * TAU));
        const layer = (h, weight, vx, vy) => {             // vx, vy: texels per second
            const gx = new Float32Array(S * S), gy = new Float32Array(S * S);
            for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) {
                gx[i] = (h[y * S + (x + 1) % S] - h[y * S + (x + S - 1) % S]) * 0.5 * weight;
                gy[i] = (h[((y + 1) % S) * S + x] - h[((y + S - 1) % S) * S + x]) * 0.5 * weight;
            }
            const hw = new Float32Array(S * S);
            for (let i = 0; i < hw.length; i++) hw[i] = h[i] * weight;
            return { h: hw, gx, gy, vx, vy };
        };
        const anim = {
            layers: [layer(swell, 0.55, 9, 4), layer(chop, 0.3, -14, 7), layer(fine, 0.15, 11, -19)],
            deep: P.rgb("#0e3a4a"), shallow: P.rgb("#2f7f86"), crest: P.rgb("#8fc9c4"), strength: 26,
            albedoPx: new Uint8Array(S * S * 4).fill(255), normalPx: new Uint8Array(S * S * 4).fill(255)    // alpha set once
        };
        P.waterFrame(anim, 0);
        const toCanvas = (px) => { const c = document.createElement("canvas"); c.width = c.height = S; const ctx = c.getContext("2d"), img = ctx.createImageData(S, S); img.data.set(px); ctx.putImageData(img, 0, 0); return c; };
        // ior 1.33: water. specularOcclusion: the lake is ringed by shore, trees and the keep, which hide most of the sky
        // it would otherwise mirror (the engine reflects only the sky, not the scenery).
        return { albedo: toCanvas(anim.albedoPx), normal: toCanvas(anim.normalPx), roughness: 0.08, metallic: 0, ior: 1.33, specularOcclusion: 0.7,
            scrollLayers: [[0.018, 0.008], [-0.027, 0.014], [0.021, -0.037]] };    // texture repeats per second
    }

    // Paint the water (its three layers summed, each slid by its speed x t) into anim.albedoPx / anim.normalPx (RGBA, S x S).
    static waterFrame(anim, t) {
        const P = KeepPaint, S = P.S, M = S - 1, [L0, L1, L2] = anim.layers;
        const off = (v) => ((Math.round(v * t) % S) + S) % S;
        const x0 = off(L0.vx), y0 = off(L0.vy), x1 = off(L1.vx), y1 = off(L1.vy), x2 = off(L2.vx), y2 = off(L2.vy);
        const h0 = L0.h, h1 = L1.h, h2 = L2.h, a0 = L0.gx, a1 = L1.gx, a2 = L2.gx, b0 = L0.gy, b1 = L1.gy, b2 = L2.gy;
        if (!anim.lut) {                    // height (0..1 in 256 steps) -> colour, crests catching a little pale foam
            const dp = anim.deep, sh = anim.shallow, cr = anim.crest, lut = (anim.lut = new Uint8Array(257 * 3));
            for (let q = 0; q <= 256; q++) {
                const h = q / 256, m = h * 0.9, f = P.ss(0.68, 0.85, h) * 0.35;
                for (let k = 0; k < 3; k++) lut[q * 3 + k] = (dp[k] + (sh[k] - dp[k]) * m) * (1 - f) + cr[k] * f;
            }
        }
        const lut = anim.lut, k = anim.strength, A = anim.albedoPx, N = anim.normalPx;
        for (let y = 0, o = 0; y < S; y++) {
            const r0 = ((y + y0) & M) * S, r1 = ((y + y1) & M) * S, r2 = ((y + y2) & M) * S;
            for (let x = 0; x < S; x++, o += 4) {
                const i0 = r0 + ((x + x0) & M), i1 = r1 + ((x + x1) & M), i2 = r2 + ((x + x2) & M);
                const h = h0[i0] + h1[i1] + h2[i2];
                const q = (h <= 0 ? 0 : h >= 1 ? 256 : (h * 256) | 0) * 3;
                A[o] = lut[q]; A[o + 1] = lut[q + 1]; A[o + 2] = lut[q + 2];
                const nx = -(a0[i0] + a1[i1] + a2[i2]) * k, ny = -(b0[i0] + b1[i1] + b2[i2]) * k, il = 1 / Math.sqrt(nx * nx + ny * ny + 1);
                N[o] = (nx * il + 1) * 127.5; N[o + 1] = (ny * il + 1) * 127.5; N[o + 2] = (il + 1) * 127.5;
            }
        }
    }

    // The forge conveyor's belt: dark rubber with raised cross ribs, four per tile. It MOVES on the GPU (scrollLayers): one layer
    // at the belt's speed, so the ribs travel exactly as fast as the belt carries you. The forge belt is laid with tile 1 (one
    // repeat per metre) and carries you along -x at 2.2 m/s; on a top face the texture's u runs along +x, and sliding the
    // texture by +u moves the picture toward -u: so +2.2 repeats a second along u.
    static belt() {
        const P = KeepPaint, S = P.S, ribs = 4, grain = P.fbm(64, 64, 2, 261), wear = P.fbm(3, 6, 3, 262);
        const height = P.field((x, y, i) => { const r = (x / S * ribs) % 1; return 0.15 + 0.6 * P.ss(0.12, 0.2, r) * (1 - P.ss(0.3, 0.38, r)) + 0.05 * grain[i]; });
        const a = P.rgb("#1c1c20"), b = P.rgb("#3a3a40");
        const albedo = P.image((x, y, i) => [0, 1, 2].map((k) => P.mix(a[k], b[k], height[i]) * (0.85 + 0.3 * wear[i])));
        return { albedo, normal: P.normalMap(height, 4), roughness: 0.85, metallic: 0, scrollLayers: [[2.2, 0]] };
    }
    // Roof slate / dark tiles for the keep's caps.
    static slate() {
        const P = KeepPaint, S = P.S, rows = 8, rh = S / rows, grain = P.fbm(48, 48, 2, 191);
        const height = P.field((x, y, i) => { const r = Math.floor(y / rh), off = (r % 2) * S / 16, xs = (x + off) % (S / 8), yl = (y % rh) / rh; return P.ss(0, 2, Math.min(xs, S / 8 - xs)) * (0.4 + 0.6 * yl) + 0.06 * grain[i]; });
        const c = P.rgb("#3b3f48");
        const albedo = P.image((x, y, i) => c.map((v) => v * (0.7 + 0.5 * height[i]) * (0.9 + 0.2 * grain[i])));
        return { albedo, normal: P.normalMap(height, 3), roughness: 0.6, metallic: 0 };
    }
    // Glowing beacon / brazier fire (emissive), also used for torches.
    static ember() {
        const P = KeepPaint, n = P.fbm(4, 4, 4, 201);
        const albedo = P.image((x, y, i) => [255, 140 + 80 * n[i], 40]);
        const emissive = P.image((x, y, i) => [255, 150 + 90 * n[i], 50 + 60 * n[i]]);
        return { albedo, normal: null, emissive, roughness: 1, metallic: 0 };
    }
    // A trodden dirt path: packed earth, pebbles, a few roots of grass.
    static dirt() {
        const P = KeepPaint, w = P.worley(22, 251), grain = P.fbm(60, 60, 2, 252), tone = P.fbm(4, 4, 4, 253), ruts = P.fbm(2, 14, 3, 254);
        const peb = P.field((x, y, i) => P.ss(0.32, 0.18, w.f1[i]) * (P.hash(w.id[i], 3, 255) > 0.55 ? 1 : 0));
        const height = P.field((x, y, i) => 0.35 + 0.15 * grain[i] + 0.12 * (ruts[i] - 0.5) + 0.4 * peb[i]);
        const a = P.rgb("#5e4a36"), b = P.rgb("#8a6f50"), stone = P.rgb("#8d8478");
        const albedo = P.image((x, y, i) => [0, 1, 2].map((k) => P.mix(P.mix(a[k], b[k], 0.35 + 0.5 * tone[i]) * (0.85 + 0.25 * grain[i]), stone[k] * (0.8 + 0.4 * P.hash(w.id[i], 4, 256)), peb[i]) * (0.75 + 0.3 * height[i])));
        return { albedo, normal: P.normalMap(height, 3.5), roughness: 0.95, metallic: 0 };
    }
    // Pine boughs: dark needles in layered fans.
    static pine() {
        const P = KeepPaint, n1 = P.fbm(90, 12, 2, 231), n2 = P.fbm(12, 90, 2, 232), clump = P.fbm(5, 5, 4, 233);
        const height = P.field((x, y, i) => 0.3 + 0.5 * Math.max(n1[i], n2[i]) + 0.25 * clump[i]);
        const a = P.rgb("#16301c"), b = P.rgb("#3b5f2c"), tip = P.rgb("#6d8a3a");
        const albedo = P.image((x, y, i) => [0, 1, 2].map((k) => P.mix(P.mix(a[k], b[k], height[i]), tip[k], P.ss(0.75, 0.95, n1[i]) * 0.5) * (0.7 + 0.4 * clump[i])));
        return { albedo, normal: P.normalMap(height, 3), roughness: 0.9, metallic: 0 };
    }
    // Bark: deep vertical furrows.
    static bark() {
        const P = KeepPaint, f = P.fbm(16, 3, 4, 241), d = P.fbm(40, 8, 2, 242);
        const height = P.field((x, y, i) => P.ss(0.3, 0.7, f[i]) * 0.8 + d[i] * 0.2);
        const a = P.rgb("#2a1d14"), b = P.rgb("#6a5040");
        const albedo = P.image((x, y, i) => [0, 1, 2].map((k) => P.mix(a[k], b[k], height[i])));
        return { albedo, normal: P.normalMap(height, 4), roughness: 0.95, metallic: 0 };
    }
    static LIST = ["stone", "cobble", "planks", "iron", "lava", "grass", "sand", "rock", "water", "slate", "ember", "pine", "bark", "dirt", "ice", "belt"];

    // ---- the procedural lava (ObjectShader.proceduralGLSL): the same recipe as lava() above, computed per pixel on the GPU ----
    // Crust plates are cells around drifting centres (each orbits slowly on its own); where the nearest and second-nearest
    // centres are about equally far is a border: a glowing crack. p = (cells per tile, speed, unused). Everything wraps at
    // the tile edge, so it tiles like a texture.
    static LAVA_HELPERS = `
    float lava_hash(vec2 c) { return fract(sin(dot(c, vec2(127.1, 311.7))) * 43758.5453); }
    vec2 lava_hash2(vec2 c) { return vec2(lava_hash(c), lava_hash(c + 17.31)); }
    float lava_noise(vec2 x, float n) {        // value noise with n lattice cells per tile (wraps)
        vec2 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
        float a = lava_hash(mod(i, n)), b = lava_hash(mod(i + vec2(1.0, 0.0), n));
        float c = lava_hash(mod(i + vec2(0.0, 1.0), n)), d = lava_hash(mod(i + vec2(1.0, 1.0), n));
        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
    }
    // (crack 0..1, turbulence, grain) at uv
    vec3 lava_field(vec2 uv, float t, float n) {
        vec2 x = uv * n, cell = floor(x);
        float f1 = 9.0, f2 = 9.0;
        for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
            vec2 g = cell + vec2(float(i), float(j)), h = lava_hash2(mod(g, n));
            vec2 centre = g + 0.5 + 0.38 * sin(t * (0.25 + 0.2 * h) + 6.2831 * h);
            float d = length(centre - x);
            if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) f2 = d;
        }
        float turb = lava_noise(uv * 4.0 + vec2(t * 0.05, -t * 0.03), 4.0);
        float grain = lava_noise(uv * 40.0, 40.0);
        return vec3(1.0 - smoothstep(0.02, 0.16 + 0.1 * turb, f2 - f1), turb, grain);
    }
    float lava_height(vec3 F) { return (1.0 - F.x) * (0.6 + 0.3 * F.z); }
`;
    static LAVA_GLSL = `
        float n = p.x > 0.0 ? p.x : 7.0, tt = t * (p.y > 0.0 ? p.y : 1.0), e = 1.0 / 512.0;
        vec3 F = lava_field(uv, tt, n);
        float h0 = lava_height(F);
        float hx = lava_height(lava_field(uv + vec2(e, 0.0), tt, n)), hy = lava_height(lava_field(uv + vec2(0.0, e), tt, n));
        normal = normalize(vec3(-(hx - h0) * 24.0, (hy - h0) * 24.0, 1.0));
        float hot = min(1.0, F.x * (0.75 + 0.5 * F.y)), c = (25.0 + 30.0 * F.z) / 255.0;
        albedo.rgb = vec3(mix(c, 1.0, hot), mix(c * 0.85, 120.0 / 255.0, hot), mix(c * 0.8, 30.0 / 255.0, hot));
        emissive = vec3(hot, (110.0 + 90.0 * F.y) / 255.0 * hot * hot, 20.0 / 255.0 * hot * hot * hot);
`;

    // Paint everything (a second or two of CPU) and pack it into one TextureSet.
    static async build(gl) {
        const P = KeepPaint, textures = [], meta = [], layers = {}, mats = {};
        const add = (name, canvas) => { textures.push(canvas); meta.push({ name, mimeType: "image/png", bitmap: true }); return textures.length - 1; };
        for (const name of P.LIST) {
            const m = P[name](); mats[name] = m;
            layers[name] = { albedo: add(name, m.albedo), normal: m.normal ? add(name + ":normal", m.normal) : -1, emissive: m.emissive ? add(name + ":emissive", m.emissive) : -1 };
            await new Promise((r) => setTimeout(r, 0));                   // let a frame through between materials
        }
        const set = new TextureSet(gl);
        await set.loadFromModel({ textures, textureMetadata: meta, triangles: [] });
        if (!ShaderRegistry.for("material").has("lava")) ShaderRegistry.for("material").register("lava", { getHelpers: () => P.LAVA_HELPERS, getGLSL: () => P.LAVA_GLSL });
        for (const name of P.LIST) {
            const m = mats[name];
            set.setMaterialProperties(name, { roughness: m.roughness, metallic: m.metallic, ior: m.ior || 1.5, transmission: 0, specularOcclusion: m.specularOcclusion || 0, scrollLayers: m.scrollLayers, procedural: m.procedural, proceduralParams: m.proceduralParams });
        }
        set.updateMaterialPropertiesTexture();
        const prev = gl.getParameter(gl.TEXTURE_BINDING_2D_ARRAY);           // mipmaps + anisotropy: tiled floors don't shimmer far away
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, set.textureArray);
        gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        const an = gl.getExtension("EXT_texture_filter_anisotropic");
        if (an) gl.texParameterf(gl.TEXTURE_2D_ARRAY, an.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(16, gl.getParameter(an.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, prev);
        return { textureSet: set, layers };
    }
}
