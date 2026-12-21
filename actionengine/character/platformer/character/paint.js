// actionengine/character/platformer/character/paint.js — painted materials for the character, all generated in code (no image files).
//
// Follows the engine's texture contract (see demos/textures): every material is a HEIGHT FIELD turned into
//   albedo (colour, with baked cavity darkening)  +  normal map (Sobel of the height)  [+ emissive]
// and all layers go into ONE TextureSet (a texture array; a "texture" is a layer index). roughness / metallic
// are per layer. S x S layers; the noise tiles seamlessly so UVs may repeat.

class PlatformerPaint {
    static S = 128;

    // ---- deterministic noise toolkit (tileable) ----
    static rng(seed) {
        let s = seed >>> 0 || 1;
        return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
    }
    static hash(x, y, seed = 0) {
        let h = (x * 374761393 + y * 668265263 + seed * 1442695041) | 0;
        h = Math.imul(h ^ (h >>> 13), 1274126177);
        h ^= h >>> 16;
        return (h >>> 0) / 4294967296;
    }
    static mix(a, b, t) { return a + (b - a) * t; }
    static smooth(a, b, x) { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }
    static rgb(hex) { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }

    static noise(cx, cy = cx, seed = 1) {
        const S = PlatformerPaint.S, out = new Float32Array(S * S), lat = new Float32Array(cx * cy), R = PlatformerPaint.rng(seed * 7919 + cx * 31 + cy);
        for (let i = 0; i < lat.length; i++) lat[i] = R();
        const kx = cx / S, ky = cy / S;
        for (let y = 0; y < S; y++) {
            const fy = y * ky, y0 = Math.floor(fy), ty = fy - y0, ty2 = ty * ty * (3 - 2 * ty), ra = (y0 % cy) * cx, rb = ((y0 + 1) % cy) * cx;
            for (let x = 0; x < S; x++) {
                const fx = x * kx, x0 = Math.floor(fx), tx = fx - x0, tx2 = tx * tx * (3 - 2 * tx), xa = x0 % cx, xb = (x0 + 1) % cx;
                const top = lat[ra + xa] + (lat[ra + xb] - lat[ra + xa]) * tx2, bot = lat[rb + xa] + (lat[rb + xb] - lat[rb + xa]) * tx2;
                out[y * S + x] = top + (bot - top) * ty2;
            }
        }
        return out;
    }
    static fbm(cx, cy = cx, octaves = 4, seed = 1) {
        const S = PlatformerPaint.S, out = new Float32Array(S * S);
        let amp = 1, total = 0;
        for (let o = 0; o < octaves; o++, amp *= 0.5, cx *= 2, cy *= 2) {
            const n = PlatformerPaint.noise(cx, cy, seed + o * 101);
            for (let i = 0; i < out.length; i++) out[i] += n[i] * amp;
            total += amp;
        }
        for (let i = 0; i < out.length; i++) out[i] /= total;
        return out;
    }
    static worley(grid, seed = 1) {
        const S = PlatformerPaint.S, R = PlatformerPaint.rng(seed * 104729), pts = new Float32Array(grid * grid * 2), cell = S / grid;
        for (let i = 0; i < grid * grid; i++) { pts[i * 2] = ((i % grid) + R()) * cell; pts[i * 2 + 1] = (Math.floor(i / grid) + R()) * cell; }
        const f1 = new Float32Array(S * S), f2 = new Float32Array(S * S), id = new Uint16Array(S * S);
        for (let y = 0; y < S; y++) {
            const gy = Math.floor(y / cell);
            for (let x = 0; x < S; x++) {
                const gx = Math.floor(x / cell);
                let d1 = 1e9, d2 = 1e9, who = 0;
                for (let oy = -1; oy <= 1; oy++) {
                    const cyr = gy + oy, cyw = (cyr + grid) % grid;
                    for (let ox = -1; ox <= 1; ox++) {
                        const cxr = gx + ox, cxw = (cxr + grid) % grid, p = (cyw * grid + cxw) * 2;
                        const dx = pts[p] + (cxr - cxw) * cell - x, dy = pts[p + 1] + (cyr - cyw) * cell - y, d = dx * dx + dy * dy;
                        if (d < d1) { d2 = d1; d1 = d; who = cyw * grid + cxw; } else if (d < d2) d2 = d;
                    }
                }
                const i = y * S + x; f1[i] = Math.sqrt(d1) / cell; f2[i] = Math.sqrt(d2) / cell; id[i] = who;
            }
        }
        return { f1, f2, id };
    }
    static field(fn) { const S = PlatformerPaint.S, f = new Float32Array(S * S); for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) f[i] = fn(x, y, i); return f; }
    static image(fn) {
        const S = PlatformerPaint.S, c = document.createElement("canvas");
        c.width = c.height = S;
        const ctx = c.getContext("2d"), img = ctx.createImageData(S, S), d = img.data;
        for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) {
            const p = fn(x, y, i);
            d[i * 4] = p[0]; d[i * 4 + 1] = p[1]; d[i * 4 + 2] = p[2]; d[i * 4 + 3] = 255;
        }
        ctx.putImageData(img, 0, 0);
        return c;
    }
    // Height field -> tangent-space normal map (OpenGL convention: red = +x image right, green = +y image UP).
    static normalMap(height, strength = 3) {
        const S = PlatformerPaint.S, at = (x, y) => height[((y + S) % S) * S + ((x + S) % S)];
        return PlatformerPaint.image((x, y) => {
            const dx = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - (at(x - 1, y - 1) + 2 * at(x - 1, y) + at(x - 1, y + 1));
            const dy = at(x - 1, y - 1) + 2 * at(x, y - 1) + at(x + 1, y - 1) - (at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1));
            const nx = -dx * strength, ny = -dy * strength, l = Math.hypot(nx, ny, 1);
            return [(nx / l * 0.5 + 0.5) * 255, (ny / l * 0.5 + 0.5) * 255, (1 / l * 0.5 + 0.5) * 255];
        });
    }

    // ---- the character's materials ----
    // Each painter returns { albedo, normal, roughness, metallic }. `o` = outfit colours (hex).
    static skin(o) {
        const P = PlatformerPaint, base = P.rgb(o.skin), tone = P.fbm(5, 5, 3, 11), pore = P.fbm(70, 70, 2, 12), blush = P.fbm(3, 3, 2, 13);
        const w = P.worley(40, 14);
        const height = P.field((x, y, i) => 0.5 + 0.05 * (pore[i] - 0.5) + 0.04 * P.smooth(0.0, 0.5, 1 - w.f1[i]));
        const albedo = P.image((x, y, i) => {
            const t = 0.9 + 0.2 * tone[i], r = 1 + 0.06 * (blush[i] - 0.5), cav = 0.93 + 0.07 * height[i];
            return [base[0] * t * r * cav, base[1] * t * cav * (1 - 0.03 * blush[i]), base[2] * t * cav * (1 - 0.05 * blush[i])];
        });
        return { albedo, normal: P.normalMap(height, 0.12), roughness: 0.7, metallic: 0 };
    }
    // Twill weave: diagonal threads. `thread` = thread spacing in px, `contrast` = how strong the weave reads.
    static weave(colorHex, seed, thread, contrast, normalStrength, roughness, twill) {
        const P = PlatformerPaint, base = P.rgb(colorHex), clump = P.fbm(4, 4, 3, seed), fiber = P.fbm(90, 90, 2, seed + 1), slub = P.fbm(2, 60, 2, seed + 2);
        const S = P.S, k = Math.PI * 2 / thread;
        const height = P.field((x, y) => {
            const a = twill ? Math.sin((x + y) * k) : Math.sin(x * k), b = twill ? Math.sin((x - y * 0.5) * k * 0.5) : Math.sin(y * k);
            return 0.5 + contrast * (0.5 * a * (0.6 + 0.4 * b) + 0.25 * b);
        });
        const albedo = P.image((x, y, i) => {
            const t = (0.82 + 0.36 * clump[i]) * (0.94 + 0.12 * fiber[i]) * (0.96 + 0.08 * slub[i]), cav = 0.78 + 0.22 * Math.min(1, height[i] * 1.4);
            return [base[0] * t * cav, base[1] * t * cav, base[2] * t * cav];
        });
        return { albedo, normal: P.normalMap(height, normalStrength), roughness, metallic: 0 };
    }
    static cloth(o) { return PlatformerPaint.weave(o.shirt, 21, 8, 0.12, 0.4, 0.88, true); }
    static denim(o) {
        const P = PlatformerPaint, base = P.rgb(o.jeans), light = P.rgb(o.jeansLight), S = P.S;
        const clump = P.fbm(5, 5, 3, 31), slub = P.fbm(3, 90, 2, 32), fine = P.fbm(120, 120, 1, 33);
        const height = P.field((x, y, i) => {
            const warp = 0.5 + 0.5 * Math.sin(x * Math.PI * 2 / 6), weft = 0.5 + 0.5 * Math.sin(y * Math.PI * 2 / 6);
            return 0.35 + 0.35 * (warp * 0.6 + weft * 0.4) + 0.2 * (slub[i] - 0.5) + 0.1 * (fine[i] - 0.5);
        });
        const albedo = P.image((x, y, i) => {
            // dark warp threads, lighter weft threads (the classic denim face)
            const wt = 0.5 + 0.5 * Math.sin(y * Math.PI * 2 / 6), mixv = 0.2 + 0.18 * wt * (0.6 + 0.4 * slub[i]);
            const t = (0.8 + 0.4 * clump[i]), cav = 0.72 + 0.28 * Math.min(1, height[i] * 1.5);
            return [0, 1, 2].map((k) => P.mix(base[k], light[k], mixv) * t * cav);
        });
        return { albedo, normal: P.normalMap(height, 0.5), roughness: 0.9, metallic: 0 };
    }
    static glove(o) { return PlatformerPaint.weave(o.glove, 41, 8, 0.06, 0.25, 0.9, false); }
    static leather(o) {
        const P = PlatformerPaint, base = P.rgb(o.boots), w = P.worley(22, 51), grain = P.fbm(60, 60, 2, 52), scuff = P.fbm(7, 7, 4, 53), crease = P.fbm(3, 20, 3, 54);
        const height = P.field((x, y, i) => {
            const cell = P.smooth(0.0, 0.35, w.f2[i] - w.f1[i]);
            return 0.5 + 0.28 * cell + 0.1 * (grain[i] - 0.5) - 0.18 * Math.max(0, crease[i] - 0.62) * 3;
        });
        const albedo = P.image((x, y, i) => {
            const t = (0.8 + 0.4 * scuff[i]), wear = P.smooth(0.65, 0.85, scuff[i]) * 0.25, cav = 0.7 + 0.3 * height[i] * 1.3;
            return [0, 1, 2].map((k) => (base[k] * t * cav) * (1 - wear) + 120 * wear);
        });
        return { albedo, normal: P.normalMap(height, 0.6), roughness: 0.5, metallic: 0 };
    }
    // a carried weapon's materials
    static wood(o) {
        const P = PlatformerPaint, base = P.rgb(o.wood), grain = P.fbm(3, 70, 4, 61), fine = P.fbm(8, 160, 2, 62), knot = P.fbm(6, 6, 3, 63);
        const height = P.field((x, y, i) => 0.5 + 0.25 * (grain[i] - 0.5) + 0.1 * (fine[i] - 0.5));
        const albedo = P.image((x, y, i) => {
            const t = 0.72 + 0.5 * grain[i] + 0.12 * (fine[i] - 0.5) - 0.25 * P.smooth(0.7, 0.85, knot[i]);
            return [0, 1, 2].map((k) => base[k] * t);
        });
        return { albedo, normal: P.normalMap(height, 0.5), roughness: 0.55, metallic: 0 };
    }
    static metal(hex, seed, roughness, metallic) {
        const P = PlatformerPaint, base = P.rgb(hex), n = P.fbm(12, 12, 4, seed), scratch = P.fbm(2, 90, 2, seed + 1);
        const height = P.field((x, y, i) => 0.5 + 0.1 * (n[i] - 0.5));
        const albedo = P.image((x, y, i) => {
            const t = 0.85 + 0.3 * (n[i] - 0.5) + 0.2 * P.smooth(0.72, 0.8, scratch[i]);
            return [0, 1, 2].map((k) => base[k] * t);
        });
        return { albedo, normal: P.normalMap(height, 0.3), roughness, metallic };
    }
    static hair(o) {
        const P = PlatformerPaint, base = P.rgb(o.hair), streak = P.fbm(2, 140, 3, 61), clump = P.fbm(6, 6, 2, 62);
        const height = P.field((x, y, i) => 0.5 + 0.5 * (streak[i] - 0.5));
        const albedo = P.image((x, y, i) => { const t = 0.55 + 0.9 * streak[i], c = 0.85 + 0.3 * clump[i]; return [base[0] * t * c, base[1] * t * c, base[2] * t * c]; });
        return { albedo, normal: P.normalMap(height, 0.4), roughness: 0.7, metallic: 0 };
    }
    // An eye drawn flat; the eye mesh maps it planar on its front.
    static eye(o) {
        const P = PlatformerPaint, S = P.S, iris = P.rgb(o.iris);
        const albedo = P.image((x, y) => {
            const u = (x + 0.5) / S - 0.5, v = (y + 0.5) / S - 0.5, r = Math.hypot(u, v);
            let c = [246, 244, 238];                                    // sclera
            const shade = 1 - 0.18 * P.smooth(0.28, 0.5, r); c = c.map((k) => k * shade);
            if (r < 0.30) {                                             // iris
                const a = Math.atan2(v, u), fib = 0.75 + 0.25 * Math.sin(a * 14 + r * 30);
                const ring = P.smooth(0.30, 0.22, r) ;
                c = [0, 1, 2].map((k) => P.mix(c[k], iris[k] * fib * (0.6 + 0.8 * (1 - r / 0.3)), P.smooth(0.31, 0.28, r)));
            }
            if (r < 0.13) c = [10, 10, 14];                              // pupil
            const hl = Math.hypot(u + 0.09, v + 0.09);                   // highlight
            if (hl < 0.055) c = [255, 255, 255];
            return c;
        });
        const flat = P.field(() => 0.5);
        return { albedo, normal: P.normalMap(flat, 1), roughness: 0.15, metallic: 0 };
    }
    // The face, drawn flat, in METRES on the head's front (PlatformerGuy.FACE): u = 0.5 + x / W, v = 0.5 - (y - cy) / W.
    // The guy's face rows: chin ring y 0.99, mouth ~1.045, nose tip ring 1.10, eyes 1.15-1.24, brows just under the cap brim.
    static face(o) {
        const P = PlatformerPaint, S = 256, F = PlatformerGuy.FACE, skin = P.rgb(o.skin), hair = P.rgb(o.hair), iris = P.rgb(o.iris);
        const c = document.createElement("canvas"); c.width = c.height = S;
        const g = c.getContext("2d"), px = (x) => (0.5 + x / F.W) * S, py = (y) => (0.5 - (y - F.cy) / F.W) * S, m = (v) => v / F.W * S;
        g.fillStyle = `rgb(${skin[0]},${skin[1]},${skin[2]})`; g.fillRect(0, 0, S, S);
        const ell = (x, y, rx, ry, fill, rot = 0) => { g.beginPath(); g.ellipse(px(x), py(y), m(rx), m(ry), rot, 0, Math.PI * 2); g.fillStyle = fill; g.fill(); };
        for (const s of [1, -1]) {
            const ex = s * 0.074, ey = 1.168;
            ell(ex, ey, 0.03, 0.04, "rgb(250,248,244)");                                             // white
            ell(ex - s * 0.004, ey - 0.003, 0.021, 0.03, `rgb(${iris[0]},${iris[1]},${iris[2]})`);   // iris, looking a touch inward
            ell(ex - s * 0.004, ey - 0.003, 0.011, 0.017, "rgb(16,14,16)");                          // pupil
            ell(ex - s * 0.011, ey + 0.012, 0.0055, 0.0075, "rgb(255,255,255)");                     // highlight
            g.lineWidth = m(0.007); g.lineCap = "round"; g.strokeStyle = "rgb(40,26,20)";           // upper lid line
            g.beginPath(); g.ellipse(px(ex), py(ey), m(0.031), m(0.041), 0, Math.PI * 1.08, Math.PI * 1.92); g.stroke();
            g.lineWidth = m(0.014); g.strokeStyle = `rgb(${hair[0]},${hair[1]},${hair[2]})`;           // brow: flat, a little low = confident
            g.beginPath(); g.moveTo(px(s * 0.035), py(1.222)); g.lineTo(px(s * 0.108), py(1.228)); g.stroke();
        }
        g.lineWidth = m(0.008); g.strokeStyle = "rgba(150,80,60,0.9)"; g.lineCap = "round";       // a small smirk
        g.beginPath(); g.moveTo(px(-0.04), py(1.04)); g.quadraticCurveTo(px(0.005), py(1.03), px(0.048), py(1.048)); g.stroke();
        const shade = g.createRadialGradient(px(0), py(1.085), 1, px(0), py(1.085), m(0.03));     // soft shadow under the nose
        shade.addColorStop(0, "rgba(120,60,40,0.25)"); shade.addColorStop(1, "rgba(120,60,40,0)"); g.fillStyle = shade; g.fillRect(0, 0, S, S);
        const flat = P.field(() => 0.5);
        // the texture array is S x S; scale the drawing down to it
        const out = document.createElement("canvas"); out.width = out.height = P.S; const og = out.getContext("2d");
        og.imageSmoothingQuality = "high"; og.drawImage(c, 0, 0, P.S, P.S);
        return { albedo: out, normal: P.normalMap(flat, 1), roughness: 0.65, metallic: 0 };
    }
    // shirt = the tee, jeans = the jeans, boots = the sneakers' uppers, glove = the soles, cap = the baseball cap
    static DEFAULT_OUTFIT = {
        skin: "#e2aa82", shirt: "#f1efe9", jeans: "#2f4a78", jeansLight: "#6f8cb8", glove: "#ebe7dd",
        boots: "#c0392f", hair: "#35241a", iris: "#4a3222", cap: "#c0392f",
        wood: "#8a4a22", woodLight: "#c99a5e", steel: "#b4bac3", brass: "#e7a92c", bore: "#2a1c10",   // a carried weapon
        plasticOrange: "#f2592a", plasticRed: "#c81e1e", plasticGreen: "#8dc12f", plasticYellow: "#f9cd0d", plasticLilac: "#b9b4e6",   // toy plastics
        holster: "#6e4024"   // a holster's leather
    };

    // Paint everything and build the TextureSet. Resolves { textureSet, layers: { name: {albedo, normal} } }.
    static async build(gl, outfit) {
        const P = PlatformerPaint, o = { ...P.DEFAULT_OUTFIT, ...(outfit || {}) };
        const list = [
            ["skin", P.skin(o)], ["cloth", P.cloth(o)], ["denim", P.denim(o)], ["glove", P.glove(o)], ["leather", P.leather(o)],
            ["hair", P.hair(o)], ["face", P.face(o)], ["capcloth", P.weave(o.cap, 81, 8, 0.1, 0.35, 0.85, true)],
            ["wood", P.wood(o)], ["woodLight", P.wood({ wood: o.woodLight })], ["steel", P.metal(o.steel, 71, 0.4, 0.8)], ["brass", P.metal(o.brass, 73, 0.35, 0.9)],
            ["bore", P.metal(o.bore, 75, 0.9, 0)],
            ["holster", P.metal(o.holster, 101, 0.75, 0)],
            ...["plasticOrange", "plasticRed", "plasticGreen", "plasticYellow", "plasticLilac"].map((k, i) => [k, P.metal(o[k], 91 + i * 2, 0.3, 0)])
        ];
        const textures = [], meta = [], layers = {};
        for (const [name, m] of list) {
            textures.push(m.albedo); meta.push({ name, mimeType: "image/png", bitmap: true });
            const ai = textures.length - 1;
            textures.push(m.normal); meta.push({ name: name + ":normal", mimeType: "image/png", bitmap: true });
            layers[name] = { albedo: ai, normal: ai + 1 };
        }
        const set = new TextureSet(gl);
        await set.loadFromModel({ textures, textureMetadata: meta, triangles: [] });
        for (const [name, m] of list) set.setMaterialProperties(name, { roughness: m.roughness, metallic: m.metallic, ior: 1.5, transmission: 0 });
        set.updateMaterialPropertiesTexture();
        // The engine allocates the array with ONE mip level and plain LINEAR filtering; fine up close, but fine weaves sparkle
        // and moire at a distance. Mipmaps + anisotropic filtering fix it (as in the texture demo). Restore the binding after.
        const prev = gl.getParameter(gl.TEXTURE_BINDING_2D_ARRAY);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, set.textureArray);
        gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        const aniso = gl.getExtension("EXT_texture_filter_anisotropic");
        if (aniso) gl.texParameterf(gl.TEXTURE_2D_ARRAY, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(16, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, prev);
        return { textureSet: set, layers };
    }
}
