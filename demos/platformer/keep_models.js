// demos/platformer/keep_models.js — modelling helpers for Ember Keep. Every function returns a list of faces
//   { q: [a, b, c, d], n, mat, opts? }      (a triangle repeats its last corner: [a, b, c, c])
// in LOCAL space (around the origin). The kit turns a face list into ONE thing: the mesh you see and the mesh you collide
// with are the same triangles. Faces are wound counter-clockwise seen from outside; n points outward.
//
// Pieces compose: KeepModels.move(faces, dx, dy, dz, rotY) places a sub-model inside a bigger one.

class KeepModels {
    static v(x, y, z) { return { x, y, z }; }
    static sub(a, b) { return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }; }
    static add(a, b) { return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z }; }
    static scale(a, s) { return { x: a.x * s, y: a.y * s, z: a.z * s }; }
    static cross(a, b) { return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x }; }
    static dot(a, b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
    static norm(a) { const l = Math.hypot(a.x, a.y, a.z) || 1; return { x: a.x / l, y: a.y / l, z: a.z / l }; }
    static rng(seed) { let s = (seed * 2654435761) >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }

    // Newell normal of a polygon (robust for quads and triangles)
    static polyNormal(q) {
        const n = { x: 0, y: 0, z: 0 };
        for (let i = 0; i < q.length; i++) { const a = q[i], b = q[(i + 1) % q.length]; n.x += (a.y - b.y) * (a.z + b.z); n.y += (a.z - b.z) * (a.x + b.x); n.z += (a.x - b.x) * (a.y + b.y); }
        return KeepModels.norm(n);
    }
    // A face; its normal is turned to point AWAY from `inside` (a point inside the solid), and its winding to match.
    static face(out, q, mat, inside, extra) {
        const M = KeepModels;
        if (q.length === 3) q = [q[0], q[1], q[2], q[2]];
        const uniq = q[2] === q[3] ? [q[0], q[1], q[2]] : q;
        let n = M.polyNormal(uniq);
        if (!isFinite(n.x) || (n.x === 0 && n.y === 0 && n.z === 0)) return;
        if (inside) {
            const m = uniq.reduce((s, p) => M.add(s, M.scale(p, 1 / uniq.length)), M.v(0, 0, 0));
            if (M.dot(n, M.sub(m, inside)) < 0) { n = M.scale(n, -1); q = uniq.length === 3 ? [q[0], q[2], q[1], q[1]] : [q[0], q[3], q[2], q[1]]; }
        }
        out.push({ q, n, mat, ...(extra || {}) });
    }

    // Move (and turn about +Y, then about +Z first if rotZ) a face list.
    static move(faces, dx = 0, dy = 0, dz = 0, rotY = 0, rotZ = 0) {
        const cy = Math.cos(rotY), sy = Math.sin(rotY), cz = Math.cos(rotZ), sz = Math.sin(rotZ);
        const r = (p) => { const x1 = p.x * cz - p.y * sz, y1 = p.x * sz + p.y * cz; return { x: x1 * cy + p.z * sy, y: y1, z: -x1 * sy + p.z * cy }; };
        return faces.map((f) => ({ ...f, q: f.q.map((p) => { const t = r(p); return { x: t.x + dx, y: t.y + dy, z: t.z + dz }; }), n: r(f.n), vn: f.vn ? f.vn.map(r) : undefined }));
    }

    // ---------------------------------------------------------------- primitives
    // A block with chamfered edges (bevel b). Its top face can use another material.
    static block(w, h, d, b, mat, o = {}) {
        const M = KeepModels, out = [], H = [w / 2, h / 2, d / 2];
        b = Math.min(b, H[0] * 0.45, H[1] * 0.45, H[2] * 0.45);
        const C = (sg, k) => { const c = [0, 1, 2].map((i) => sg[i] * (H[i] - b)); c[k] = sg[k] * H[k]; return M.v(c[0], c[1], c[2]); };
        const O = M.v(0, 0, 0);
        for (let k = 0; k < 3; k++) for (const s of [-1, 1]) {
            const a = (k + 1) % 3, c = (k + 2) % 3, pts = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => { const sg = [0, 0, 0]; sg[k] = s; sg[a] = i; sg[c] = j; return C(sg, k); });
            M.face(out, pts, k === 1 && s > 0 && o.top ? o.top : k === 1 && s < 0 && o.bottom ? o.bottom : mat, O);
        }
        if (b > 1e-4) {
            for (const [k1, k2] of [[0, 1], [0, 2], [1, 2]]) for (const s1 of [-1, 1]) for (const s2 of [-1, 1]) {
                const k3 = 3 - k1 - k2, sg = (s3) => { const g = [0, 0, 0]; g[k1] = s1; g[k2] = s2; g[k3] = s3; return g; };
                M.face(out, [C(sg(-1), k1), C(sg(-1), k2), C(sg(1), k2), C(sg(1), k1)], (k1 === 1 || k2 === 1) && (k1 === 1 ? s1 : s2) > 0 && o.top ? (o.edgeTop || mat) : mat, O);
            }
            for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) { const g = [sx, sy, sz]; M.face(out, [C(g, 0), C(g, 1), C(g, 2)], mat, O); }
        }
        return out;
    }

    // Frustum (cone when r1 = 0) around +Y from y0 to y1, smooth-shaded sides. caps: o.top / o.bottom (true or a material).
    static frustum(r0, r1, y0, y1, segs, mat, o = {}) {
        const M = KeepModels, out = [], h = y1 - y0, a0 = o.phase || 0;
        const ring = (r, y, i) => { const a = a0 + i / segs * Math.PI * 2; return M.v(Math.cos(a) * r, y, Math.sin(a) * r); };
        const sn = (i) => { const a = a0 + i / segs * Math.PI * 2; return M.norm(M.v(Math.cos(a) * h, r0 - r1, Math.sin(a) * h)); };
        const inside = M.v(0, (y0 + y1) / 2, 0);
        for (let i = 0; i < segs; i++) {
            const q = r1 > 1e-4 ? [ring(r0, y0, i), ring(r0, y0, i + 1), ring(r1, y1, i + 1), ring(r1, y1, i)] : [ring(r0, y0, i), ring(r0, y0, i + 1), M.v(0, y1, 0), M.v(0, y1, 0)];
            const before = out.length;
            M.face(out, q, mat, r0 > 1e-4 || r1 > 1e-4 ? M.v(0, q[0].y + (q[2].y - q[0].y) / 2, 0) : inside);
            if (out.length > before && !o.flat) { const f = out[out.length - 1]; f.vn = f.q.map((p) => { const a = Math.atan2(p.z, p.x); const n = M.norm(M.v(Math.cos(a) * h, r0 - r1, Math.sin(a) * h)); return (Math.hypot(p.x, p.z) < 1e-4) ? sn(i + 0.5) : n; }); }
        }
        if (o.top && r1 > 1e-4) for (let i = 0; i < segs; i++) M.face(out, [M.v(0, y1, 0), ring(r1, y1, i), ring(r1, y1, i + 1)], o.top === true ? mat : o.top, M.v(0, y1 - 1, 0));
        if (o.bottom && r0 > 1e-4) for (let i = 0; i < segs; i++) M.face(out, [M.v(0, y0, 0), ring(r0, y0, i), ring(r0, y0, i + 1)], o.bottom === true ? mat : o.bottom, M.v(0, y0 + 1, 0));
        return out;
    }

    // A squared beam from a to b (width w across, height h up).
    static beam(a, b, w, h, mat) {
        const M = KeepModels, d = M.norm(M.sub(b, a));
        let side = M.cross(d, M.v(0, 1, 0)); if (Math.hypot(side.x, side.y, side.z) < 1e-3) side = M.v(1, 0, 0);
        side = M.norm(side); const up = M.norm(M.cross(side, d));
        const S = M.scale(side, w / 2), U = M.scale(up, h / 2);
        const corner = (p, i, j) => M.add(M.add(p, M.scale(S, i)), M.scale(U, j));
        const A = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => corner(a, i, j)), B = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => corner(b, i, j));
        const out = [], mid = M.scale(M.add(a, b), 0.5);
        for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; M.face(out, [A[i], A[j], B[j], B[i]], mat, mid); }
        M.face(out, A, mat, mid); M.face(out, B, mat, mid);
        return out;
    }

    // A boulder: a subdivided icosahedron pushed about by noise, flattened underneath. Faceted on purpose.
    static rock(r, seed, o = {}) {
        const M = KeepModels, t = (1 + Math.sqrt(5)) / 2;
        let V = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map(([x, y, z]) => M.norm(M.v(x, y, z)));
        let F = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
        for (let s = 0; s < (o.detail || 1); s++) {
            const cache = new Map(), mid = (a, b) => { const k = a < b ? a + "_" + b : b + "_" + a; if (!cache.has(k)) { V.push(M.norm(M.scale(M.add(V[a], V[b]), 0.5))); cache.set(k, V.length - 1); } return cache.get(k); };
            const nf = []; for (const [a, b, c] of F) { const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a); nf.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]); } F = nf;
        }
        const R = M.rng(seed), k = [R() * 6, R() * 6, R() * 6], sy = o.sy || 0.7, sx = 0.8 + R() * 0.5, sz = 0.8 + R() * 0.5;
        const P = V.map((p) => {
            const n = 0.22 * Math.sin(p.x * 2.3 + k[0]) * Math.cos(p.z * 2.1 + k[1]) + 0.14 * Math.sin(p.y * 3.7 + p.x * 1.3 + k[2]) + 0.08 * Math.sin(p.z * 6.1 + p.y * 5.3);
            const rr = r * (1 + n); let y = p.y * rr * sy; if (y < -r * sy * 0.45) y = -r * sy * 0.45 - (y + r * sy * 0.45) * 0.15;   // flat-ish bottom
            return M.v(p.x * rr * sx, y, p.z * rr * sz);
        });
        const out = []; for (const [a, b, c] of F) M.face(out, [P[a], P[b], P[c]], o.mat || "rock", M.v(0, 0, 0));
        return out;
    }

    // A semicircular arch through a wall: the wall face plane is z = ±t/2 (local), opening centred on x = 0, springing at ys,
    // radius R, filling up to yTop. Returns the two face fills, the soffit (underside of the arch) and the jambs' voussoir ring.
    static archFill(R, ys, yTop, t, segs, mat) {
        const M = KeepModels, out = [];
        const P = (i, z) => { const a = Math.PI * i / segs; return M.v(Math.cos(a) * R, ys + Math.sin(a) * R, z); };
        for (let i = 0; i < segs; i++) for (const z of [t / 2, -t / 2]) {
            const a = P(i, z), b = P(i + 1, z);
            M.face(out, [a, b, M.v(b.x, yTop, z), M.v(a.x, yTop, z)], mat, null);
            const f = out[out.length - 1]; if (Math.sign(f.n.z) !== Math.sign(z)) { f.n = M.scale(f.n, -1); f.q = [f.q[0], f.q[3], f.q[2], f.q[1]]; }
        }
        for (let i = 0; i < segs; i++) { const a = Math.PI * (i + 0.5) / segs; M.face(out, [P(i, t / 2), P(i + 1, t / 2), P(i + 1, -t / 2), P(i, -t / 2)], mat, M.v(Math.cos(a) * (R + 1), ys + Math.sin(a) * (R + 1), 0)); }
        return out;
    }
}

// ---------------------------------------------------------------- architecture & props, built from the primitives above
class KeepArch {
    // A curtain wall along local x (length L), from y = 0 to the walk at y = h, thickness t; the OUTER face is +z.
    // Battered plinth, a string course, corbels carrying an overhanging parapet, and merlons. o.arch = { R, ys } cuts a gate.
    static wall(L, h, t, o = {}) {
        const M = KeepModels, out = [], add = (f) => { for (const x of f) out.push(x); };
        const st = o.mat || "stone", pb = o.plinth !== undefined ? o.plinth : 2.4;
        if (o.arch) {
            const { R, ys } = o.arch, yTop = ys + R;
            add(M.move(M.block(L, h - yTop, t, 0.05, st), 0, (h + yTop) / 2, 0));
            add(M.archFill(R, ys, yTop, t, 14, st));
            for (let i = 0; i <= 8; i++) { const a = Math.PI * i / 8; add(M.move(M.block(0.55, 0.5, t + 0.16, 0.06, st), Math.cos(a) * (R + 0.25), ys + Math.sin(a) * (R + 0.25), 0, 0, a - Math.PI / 2)); }
        } else {
            add(M.move(M.block(L, h, t, 0.05, st), 0, h / 2, 0));
            if (pb > 0) {   // battered plinth on the outer face
                const a = M.v(-L / 2, 0, t / 2 + 0.5), b = M.v(L / 2, 0, t / 2 + 0.5), c = M.v(L / 2, pb, t / 2), d = M.v(-L / 2, pb, t / 2), ins = M.v(0, pb * 0.3, t / 2 + 0.12);
                M.face(out, [a, b, c, d], st, ins);
                M.face(out, [M.v(-L / 2, 0, t / 2), a, d], st, ins); M.face(out, [M.v(L / 2, 0, t / 2), b, c], st, ins);
            }
            if (o.band) add(M.move(M.block(L, 0.3, 0.3, 0.06, st), 0, o.band, t / 2 + 0.08));
        }
        // corbels + parapet + merlons on the outer edge of the walk
        const n = Math.max(1, Math.round(L / 1.1));
        for (let i = 0; i < n; i++) add(M.move(M.block(0.34, 0.5, 0.5, 0.05, st), -L / 2 + (i + 0.5) * L / n, h - 0.6, t / 2 + 0.05));
        add(M.move(M.block(L, 0.85, 0.62, 0.06, st), 0, h + 0.12, t / 2 - 0.08));          // parapet: y h-0.3 .. h+0.55
        const m = Math.max(1, Math.round(L / 2.4));
        for (let i = 0; i < m; i++) add(M.move(M.block(Math.min(1.3, L / m - 0.4), 0.85, 0.62, 0.06, st), -L / 2 + (i + 0.5) * L / m, h + 0.97, t / 2 - 0.08));
        return out;
    }

    // A round tower from y = 0 to its parapet at y = H, radius r: batter, string course, corbel ring, parapet, slate roof, finial.
    static tower(r, H, o = {}) {
        const M = KeepModels, out = [], add = (f) => { for (const x of f) out.push(x); }, seg = o.segs || 20;
        add(M.frustum(r + 0.7, r, 0, 2.4, seg, "stone", { bottom: true }));
        add(M.frustum(r, r, 2.4, H - 1.0, seg, "stone"));
        add(M.frustum(r + 0.12, r + 0.12, H * 0.5, H * 0.5 + 0.3, seg, "stone", { top: true, bottom: true }));
        for (let i = 0; i < seg; i++) { const a = (i + 0.5) / seg * Math.PI * 2; add(M.move(M.block(0.4, 0.6, 0.6, 0.05, "stone"), Math.cos(a) * (r + 0.1), H - 1.0, Math.sin(a) * (r + 0.1), -a + Math.PI / 2)); }
        add(M.frustum(r + 0.4, r + 0.4, H - 0.7, H + 1.2, seg, "stone", { bottom: true }));
        const R = o.roof !== false;
        if (R) {
            add(M.frustum(r + 1.0, r + 0.3, H + 1.2, H + 2.1, seg, "slate", { bottom: true }));
            add(M.frustum(r + 0.3, 0, H + 2.1, H + 2.1 + r * 1.9, seg, "slate"));
            for (const f of M.move(M.beam(M.v(0, H + 1.9 + r * 1.9, 0), M.v(0, H + 3.2 + r * 1.9, 0), 0.14, 0.14, "iron"), 0, 0, 0)) { f.ghost = true; out.push(f); }
        } else add(M.frustum(r + 0.4, 0, H + 1.2, H + 1.2, seg, "stone", { top: true }));
        // arrow slits (looks only)
        for (let k = 0; k < 4; k++) for (const y of [H * 0.35, H * 0.7]) {
            const a = (k + 0.5) / 4 * Math.PI * 2 + (o.slitPhase || 0), slit = [];
            M.face(slit, [M.v(-0.12, -0.6, 0), M.v(0.12, -0.6, 0), M.v(0.12, 0.6, 0), M.v(-0.12, 0.6, 0)], "iron", M.v(0, 0, -1));
            for (const f of M.move(slit, Math.cos(a) * (r + 0.02), y, Math.sin(a) * (r + 0.02), -a + Math.PI / 2)) { f.ghost = true; out.push(f); }
        }
        return out;
    }

    // An arched window recess (looks only), facing +z at z = 0, sill at y = 0.
    static window(w, h) {
        const M = KeepModels, out = [], hw = w / 2, ins = M.v(0, h / 2, -1);
        M.face(out, [M.v(-hw, 0, 0), M.v(hw, 0, 0), M.v(hw, h - hw, 0), M.v(-hw, h - hw, 0)], "iron", ins);
        for (let i = 0; i < 6; i++) { const a0 = Math.PI * i / 6, a1 = Math.PI * (i + 1) / 6; M.face(out, [M.v(0, h - hw, 0), M.v(Math.cos(a0) * hw, h - hw + Math.sin(a0) * hw, 0), M.v(Math.cos(a1) * hw, h - hw + Math.sin(a1) * hw, 0)], "iron", ins); }
        const sill = M.move(M.block(w + 0.3, 0.16, 0.3, 0.03, "stone"), 0, -0.08, 0.1);
        for (const f of out) f.ghost = true;
        return out.concat(sill);
    }

    // A pine: bark trunk, tiers of boughs (boughs don't collide).
    static pine(h, seed) {
        const M = KeepModels, R = M.rng(seed), out = [], seg = 7;
        for (const f of M.frustum(0.28, 0.1, -0.4, h * 0.92, seg, "bark", { phase: R() * 6 })) out.push(f);
        const tiers = 4, base = h * 0.22;
        for (let i = 0; i < tiers; i++) {
            const t = i / tiers, y0 = base + (h - base) * t * 0.85, rr = (1.9 - t * 1.25) * (0.85 + R() * 0.3), top = y0 + (h - base) * 0.42;
            for (const f of M.frustum(rr, 0, y0, top, 8, "pine", { phase: R() * 6, bottom: true })) { f.ghost = true; out.push(f); }
        }
        return out;
    }

    // A brazier on three legs, coals glowing.
    static brazier(s = 1) {
        const M = KeepModels, out = [], add = (f) => { for (const x of f) out.push(x); };
        for (let i = 0; i < 3; i++) { const a = i / 3 * Math.PI * 2; add(M.beam(M.v(Math.cos(a) * 0.55 * s, 0, Math.sin(a) * 0.55 * s), M.v(Math.cos(a) * 0.3 * s, 1.35 * s, Math.sin(a) * 0.3 * s), 0.08 * s, 0.08 * s, "iron")); }
        add(M.frustum(0.25 * s, 0.6 * s, 1.3 * s, 1.75 * s, 10, "iron", { bottom: true }));
        add(M.frustum(0.56 * s, 0.56 * s, 1.68 * s, 1.72 * s, 10, "ember", { top: true }));
        const flame = M.frustum(0.42 * s, 0, 1.72 * s, 2.5 * s, 7, "ember"); for (const f of flame) f.ghost = true; add(flame);
        return out;
    }

    // A timber deck: boards over joists on four posts with braces; its walk surface is y = 0 (posts go down `legH`).
    static deck(w, d, legH) {
        const M = KeepModels, out = [], add = (f) => { for (const x of f) out.push(x); };
        const nb = Math.max(3, Math.round(d / 0.32));
        for (let i = 0; i < nb; i++) { const z = -d / 2 + (i + 0.5) * d / nb; add(M.move(M.block(w + (i % 2 ? 0.1 : -0.06), 0.08, d / nb - 0.03, 0, "planks"), 0, -0.04, z)); }   // boards: plain boxes (a bevel is ~40 triangles a board, for nothing)
        for (const x of [-w / 2 + 0.2, w / 2 - 0.2]) add(M.beam(M.v(x, -0.16, -d / 2), M.v(x, -0.16, d / 2), 0.18, 0.16, "planks"));
        const px = w / 2 - 0.2, pz = d / 2 - 0.2;
        for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) add(M.beam(M.v(sx * px, -legH, sz * pz), M.v(sx * px, -0.24, sz * pz), 0.22, 0.22, "planks"));
        for (const sx of [-1, 1]) { add(M.beam(M.v(sx * px, -legH + 0.3, -pz), M.v(sx * px, -0.4, pz), 0.12, 0.08, "planks")); }
        return out;
    }

    // A stone well with a timber roof and a crank.
    static well(r) {
        const M = KeepModels, out = [], add = (f) => { for (const x of f) out.push(x); }, n = 14;
        for (let i = 0; i < n; i++) { const a = (i + 0.5) / n * Math.PI * 2; add(M.move(M.block(2 * Math.PI * r / n * 1.02, 0.9, 0.42, 0, "stone"), Math.cos(a) * (r - 0.21), 0.45, Math.sin(a) * (r - 0.21), -a + Math.PI / 2)); }
        for (let i = 0; i < n; i++) { const a = (i + 0.5) / n * Math.PI * 2; add(M.move(M.block(2 * Math.PI * r / n * 1.04, 0.14, 0.5, 0, "stone"), Math.cos(a) * (r - 0.21), 0.97, Math.sin(a) * (r - 0.21), -a + Math.PI / 2)); }
        for (const sx of [-1, 1]) add(M.beam(M.v(sx * (r - 0.2), 1.0, 0), M.v(sx * (r - 0.2), 2.9, 0), 0.18, 0.18, "planks"));
        add(M.beam(M.v(-r - 0.3, 2.5, 0), M.v(r + 0.3, 2.5, 0), 0.12, 0.12, "iron"));
        const roof = [], ry = 2.9;
        M.face(roof, [M.v(-r - 0.4, ry, -r * 0.75), M.v(r + 0.4, ry, -r * 0.75), M.v(r + 0.4, ry + 1.0, 0), M.v(-r - 0.4, ry + 1.0, 0)], "planks", M.v(0, ry - 1, 0));
        M.face(roof, [M.v(-r - 0.4, ry, r * 0.75), M.v(r + 0.4, ry, r * 0.75), M.v(r + 0.4, ry + 1.0, 0), M.v(-r - 0.4, ry + 1.0, 0)], "planks", M.v(0, ry - 1, 0));
        for (const sx of [-1, 1]) M.face(roof, [M.v(sx * (r + 0.4), ry, -r * 0.75), M.v(sx * (r + 0.4), ry, r * 0.75), M.v(sx * (r + 0.4), ry + 1.0, 0)], "planks", M.v(0, ry + 0.3, 0));
        M.face(roof, [M.v(-r - 0.4, ry, -r * 0.75), M.v(r + 0.4, ry, -r * 0.75), M.v(r + 0.4, ry, r * 0.75), M.v(-r - 0.4, ry, r * 0.75)], "planks", M.v(0, ry + 0.5, 0));
        add(roof);
        // the stone ring collides as one smooth 14-sided wall (the stones are 400+ triangles: too many to sweep against)
        for (let i = 0; i < out.length; i++) if (out[i].mat === "stone") out[i] = { ...out[i], ghost: true };
        return out;
    }
    static wellCollider(r) { return KeepModels.frustum(r, r, 0, 1.04, 14, "stone", { top: true }); }

    // A cog: a timber disc with teeth, walk surface at y = h/2.
    static cog(r, h, teeth) {
        const M = KeepModels, out = [], add = (f) => { for (const x of f) out.push(x); };
        add(M.frustum(r, r, -h / 2, h / 2, teeth * 2, "planks", { top: true, bottom: true }));
        for (let i = 0; i < teeth; i++) { const a = i / teeth * Math.PI * 2; add(M.move(M.block(0.5, h * 0.9, 0.6, 0.06, "iron"), Math.cos(a) * (r + 0.2), 0, Math.sin(a) * (r + 0.2), -a + Math.PI / 2)); }
        add(M.frustum(0.5, 0.5, h / 2, h / 2 + 0.12, 10, "iron", { top: true }));
        return out;
    }

    // A town house: stone ground floor, a timber upper floor that juts out over the street, a steep slate gable roof you can
    // run along (42 deg: walkable), a chimney, a door and windows. Origin on the ground at its centre, front faces +z.
    static house(w, d, h1, h2, seed = 1) {
        const M = KeepModels, out = [], add = (f) => { for (const x of f) out.push(x); }, R = M.rng(seed);
        const j = 0.3, H = h1 + h2, rise = (d + 2 * j) * 0.45, oh = 0.45;
        add(M.move(M.block(w, h1, d, 0.06, "stone"), 0, h1 / 2, 0));
        add(M.move(M.block(w + 2 * j, h2, d + 2 * j, 0.04, "planks"), 0, h1 + h2 / 2, 0));
        add(M.move(M.block(w + 2 * j + 0.1, 0.25, d + 2 * j + 0.1, 0.04, "bark"), 0, h1 + 0.12, 0));       // jetty beam
        for (const sx of [-1, 1]) for (const sz of [-1, 1]) add(M.move(M.block(0.22, h2, 0.22, 0.03, "bark"), sx * (w / 2 + j), h1 + h2 / 2, sz * (d / 2 + j)));
        // the roof: a solid prism (eaves overhang every side), slate on the slopes
        const x0 = -w / 2 - j - oh, x1 = w / 2 + j + oh, z0 = -d / 2 - j - oh, z1 = d / 2 + j + oh, yE = H - 0.15, yR = H + rise, ins = M.v(0, H + rise * 0.3, 0);
        M.face(out, [M.v(x0, yE, z1), M.v(x1, yE, z1), M.v(x1, yR, 0), M.v(x0, yR, 0)], "slate", ins);
        M.face(out, [M.v(x0, yE, z0), M.v(x1, yE, z0), M.v(x1, yR, 0), M.v(x0, yR, 0)], "slate", ins);
        for (const x of [x0, x1]) M.face(out, [M.v(x, yE, z0), M.v(x, yE, z1), M.v(x, yR, 0)], "planks", ins);
        M.face(out, [M.v(x0, yE, z0), M.v(x1, yE, z0), M.v(x1, yE, z1), M.v(x0, yE, z1)], "planks", ins);
        add(M.move(M.block(w + 2 * j + 2 * oh + 0.1, 0.22, 0.4, 0.05, "slate"), 0, yR + 0.05, 0));             // ridge cap
        const cx = (R() - 0.5) * w * 0.6;
        add(M.move(M.block(0.9, rise + 1.4, 0.9, 0.05, "stone"), cx, H + (rise + 1.4) / 2 - 0.2, -d * 0.15));      // chimney
        add(M.move(M.block(1.1, 0.2, 1.1, 0.04, "stone"), cx, H + rise + 1.25, -d * 0.15));
        // front: door + windows, back: windows
        add(M.move(M.block(1.2, 2.2, 0.12, 0.03, "planks"), (R() - 0.5) * (w - 2), 1.1, d / 2 + 0.05));
        const nw = Math.max(1, Math.floor(w / 2.4));
        for (let i = 0; i < nw; i++) for (const sz of [1, -1]) {
            const wx = -w / 2 + (i + 0.5) * w / nw, win = M.move(KeepArch.window(0.8, 1.3), wx, h1 + 0.6, (d / 2 + j + 0.02) * sz, sz > 0 ? 0 : Math.PI);
            add(win);
        }
        return out;
    }

    // A windmill tower: a tapered stone body, a cap, a gallery ring you can stand on. (The sails are a separate, spinning model.)
    static windmill(r, H) {
        const M = KeepModels, out = [], add = (f) => { for (const x of f) out.push(x); };
        add(M.frustum(r, r * 0.72, 0, H, 16, "stone", { top: true }));
        add(M.frustum(r * 0.72 + 1.6, r * 0.72 + 1.6, H * 0.55, H * 0.55 + 0.3, 16, "planks", { top: true, bottom: true }));   // gallery
        add(M.frustum(r * 0.8, 0.3, H, H + r * 1.1, 16, "slate", { bottom: true }));
        add(M.move(M.block(1.3, 2.3, 0.15, 0.03, "planks"), 0, 1.15, r - 0.05));
        add(M.move(M.block(1.1, 2.0, 0.15, 0.03, "planks"), 0, H * 0.55 + 1.3, r * 0.82));
        return out;
    }
    // Four lattice sails on a hub, in the XY plane, around the origin; each sail carries plank slats you can ride.
    static sails(L) {
        const M = KeepModels, out = [], add = (f) => { for (const x of f) out.push(x); };
        add(M.move(M.frustum(0.6, 0.6, -0.6, 0.6, 10, "iron", { top: true, bottom: true }), 0, 0, 0, 0, Math.PI / 2));
        for (let k = 0; k < 4; k++) {
            const a = k * Math.PI / 2, ca = Math.cos(a), sa = Math.sin(a), px = -sa, py = ca;
            add(M.beam(M.v(0, 0, 0.3), M.v(ca * L, sa * L, 0.3), 0.3, 0.3, "bark"));
            for (let i = 1; i <= 5; i++) {
                const t = 0.2 + i * 0.15, cx = ca * L * t, cy = sa * L * t;
                add(M.beam(M.v(cx, cy, 0.5), M.v(cx + px * 2.2, cy + py * 2.2, 0.5), 0.5, 0.12, "planks"));
            }
            add(M.beam(M.v(ca * L * 0.3 + px * 2.2, sa * L * 0.3 + py * 2.2, 0.45), M.v(ca * L + px * 2.2, sa * L + py * 2.2, 0.45), 0.14, 0.14, "bark"));
        }
        return out;
    }

    // A galleon's hull, lofted from cross-sections along +z (bow at +z): curved sides, a keel, a sheer that rises fore and aft,
    // a flat transom, bulwarks with a rail, a planked deck, a raised stern castle with a stair, two masts (the main snapped),
    // yards, a crow's nest, and pegs up the foremast. Origin: deck level amidships.
    static galleon(L = 26, B = 7.2, D = 5) {
        const M = KeepModels, out = [], add = (f) => { for (const x of f) out.push(x); };
        const N = 14, rail = 1.0;
        const half = (t) => t < 0.12 ? B / 2 * (0.86 + t) : B / 2 * Math.pow(Math.max(0.02, 1 - Math.pow((t - 0.12) / 0.88, 2.2)), 0.55);
        const deckY = (t) => 1.1 * Math.pow(2 * t - 1, 2) + (t < 0.2 ? 0.4 : 0);
        const sec = (i) => {
            const t = i / N, z = -L / 2 + t * L, w = half(t), y0 = deckY(t), keel = -D * (0.55 + 0.45 * Math.sin(Math.PI * Math.min(1, t * 1.1)));
            const prof = [[w, y0 + rail], [w * 1.04, y0 - D * 0.3], [w * 0.8, keel * 0.75], [w * 0.35, keel * 0.98], [0, keel]];
            return { z, w, y0, pts: prof.map(([x, y]) => M.v(x, y, z)).concat(prof.slice(0, -1).reverse().map(([x, y]) => M.v(-x, y, z))) };
        };
        const S = []; for (let i = 0; i <= N; i++) S.push(sec(i));
        for (let i = 0; i < N; i++) {
            const a = S[i], b = S[i + 1], ins = M.v(0, (a.y0 - D * 0.5), (a.z + b.z) / 2);
            for (let k = 0; k < a.pts.length - 1; k++) M.face(out, [a.pts[k], a.pts[k + 1], b.pts[k + 1], b.pts[k]], "planks", ins);
            // deck, bulwark inner faces, rail cap
            M.face(out, [M.v(-a.w + 0.15, a.y0, a.z), M.v(a.w - 0.15, a.y0, a.z), M.v(b.w - 0.15, b.y0, b.z), M.v(-b.w + 0.15, b.y0, b.z)], "planks", M.v(0, a.y0 - 1, (a.z + b.z) / 2));
            for (const sx of [-1, 1]) {
                M.face(out, [M.v(sx * (a.w - 0.15), a.y0, a.z), M.v(sx * (b.w - 0.15), b.y0, b.z), M.v(sx * (b.w - 0.15), b.y0 + rail, b.z), M.v(sx * (a.w - 0.15), a.y0 + rail, a.z)], "bark", M.v(sx * (a.w + 3), a.y0 + 0.5, (a.z + b.z) / 2));
                M.face(out, [M.v(sx * (a.w - 0.15), a.y0 + rail, a.z), M.v(sx * a.w, a.y0 + rail, a.z), M.v(sx * b.w, b.y0 + rail, b.z), M.v(sx * (b.w - 0.15), b.y0 + rail, b.z)], "bark", M.v(0, a.y0 - 1, (a.z + b.z) / 2));
            }
        }
        // transom (stern) and the bow's stem
        const t0 = S[0], ctr = M.v(0, t0.y0 - D * 0.3, t0.z);
        for (let k = 0; k < t0.pts.length - 1; k++) M.face(out, [ctr, t0.pts[k], t0.pts[k + 1]], "planks", M.v(0, t0.y0 - 1, t0.z + 2));
        M.face(out, [M.v(-t0.w + 0.15, t0.y0, t0.z), M.v(t0.w - 0.15, t0.y0, t0.z), M.v(t0.w - 0.15, t0.y0 + rail, t0.z), M.v(-t0.w + 0.15, t0.y0 + rail, t0.z)], "planks", M.v(0, t0.y0, t0.z + 2));
        add(M.beam(M.v(0, deckY(1) + 0.5, L / 2), M.v(0, deckY(1) + 2.6, L / 2 + 5), 0.35, 0.35, "bark"));     // bowsprit
        // stern castle: a raised deck you reach by a stair
        const cz0 = -L / 2 + 0.6, cz1 = -L / 2 + 6.5, cy = deckY(0.13) + 2.4, cw = half(0.15) - 0.4;
        add(M.move(M.block(cw * 2, 2.6, cz1 - cz0, 0.04, "planks"), 0, cy - 1.3, (cz0 + cz1) / 2));
        add(M.move(M.block(cw * 2 + 0.2, 0.7, 0.2, 0.03, "bark"), 0, cy + 0.35, cz1 - 0.1));
        for (let i = 0; i < 7; i++) add(M.move(M.block(1.6, 0.34, 0.5, 0.03, "planks"), cw - 1.2, deckY(0.25) + 0.17 + i * 0.34, cz1 + 3.2 - i * 0.48));
        add(M.move(M.block(1.6, deckY(0.25) + 2.4 - deckY(0.3), 3.4, 0.03, "planks"), cw - 1.2, (deckY(0.25) + cy) / 2 - 0.6, cz1 + 1.5));
        // masts: the fore stands (yards, crow's nest, pegs to climb), the main snapped halfway
        const fz = L * 0.22, fy = deckY(0.72), mz = -L * 0.06, my = deckY(0.44);
        add(M.move(M.frustum(0.38, 0.26, -1, 17, 10, "bark", { top: true }), 0, fy, fz));
        add(M.move(M.frustum(0.45, 0.4, -1, 7.5, 10, "bark", { top: true }), 0, my, mz));
        add(M.beam(M.v(0, my + 7.3, mz), M.v(0.9, my + 3.2, mz - 5.5), 0.5, 0.45, "bark"));       // the fallen top, leaning on the deck
        for (const [h, len] of [[7.5, 5.5], [13.5, 4]]) add(M.beam(M.v(-len, fy + h, fz), M.v(len, fy + h, fz), 0.24, 0.24, "bark"));
        add(M.move(M.frustum(1.6, 1.6, 11.8, 12.1, 12, "planks", { top: true, bottom: true }), 0, fy, fz));          // crow's nest floor
        for (let i = 0; i < 10; i++) { const a = i * 2 * Math.PI / 10; add(M.beam(M.v(Math.cos(a) * 1.55, fy + 12.1, fz + Math.sin(a) * 1.55), M.v(Math.cos(a) * 1.55, fy + 12.9, fz + Math.sin(a) * 1.55), 0.1, 0.1, "bark")); }
        for (let i = 0; i < 10; i++) { const a = i * Math.PI * 0.62; add(M.move(M.block(0.9, 0.16, 0.9, 0.02, "planks"), Math.cos(a) * 0.75, fy + 1.4 + i * 1.08, fz + Math.sin(a) * 0.75)); }
        return out;
    }

    // A lighthouse: tapered stone tower, a stair winding up its outside (one solid flight), a gallery ring, a glowing lantern.
    static lighthouse(H = 22) {
        const M = KeepModels, out = [], add = (f) => { for (const x of f) out.push(x); };
        const r0 = 3.8, r1 = 2.7, rAt = (y) => r0 + (r1 - r0) * y / H;
        add(M.frustum(r0 + 0.6, r0, 0, 1.2, 18, "stone", { top: true }));
        add(M.frustum(r0, r1, 0, H, 18, "stone", { top: true }));
        const steps = Math.ceil((H + 0.35) / 0.33), aTop = (steps - 1) * Math.PI / 12, SW = 1.5;
        // the gallery: a ring round the lamp room, with a stairwell cut where the last flight comes up through it
        const inHole = (a) => { const d = Math.atan2(Math.sin(a - aTop), Math.cos(a - aTop)); return d > -1.75 && d < 0.12; };
        add(M.frustum(r1, r1, H, H + 0.35, 18, "planks", { top: true }));
        const G = 36, ro = r1 + SW + 0.25;
        for (let i = 0; i < G; i++) {
            const a0 = i / G * Math.PI * 2, a1 = (i + 1) / G * Math.PI * 2; if (inHole((a0 + a1) / 2)) continue;
            const P = (r, a, y) => M.v(Math.cos(a) * r, y, Math.sin(a) * r), ins = P((r1 + ro) / 2, (a0 + a1) / 2, H + 0.17);
            M.face(out, [P(r1, a0, H + 0.35), P(r1, a1, H + 0.35), P(ro, a1, H + 0.35), P(ro, a0, H + 0.35)], "planks", ins);
            M.face(out, [P(r1, a0, H), P(r1, a1, H), P(ro, a1, H), P(ro, a0, H)], "planks", ins);
            M.face(out, [P(ro, a0, H), P(ro, a1, H), P(ro, a1, H + 0.35), P(ro, a0, H + 0.35)], "planks", ins);
            if (inHole(a1 + 0.01)) M.face(out, [P(r1, a1, H), P(ro, a1, H), P(ro, a1, H + 0.35), P(r1, a1, H + 0.35)], "planks", ins);
            if (inHole(a0 - 0.01)) M.face(out, [P(r1, a0, H), P(ro, a0, H), P(ro, a0, H + 0.35), P(r1, a0, H + 0.35)], "planks", ins);
            if (i % 2 === 0) add(M.beam(P(ro - 0.08, a0, H + 0.35), P(ro - 0.08, a0, H + 1.3), 0.09, 0.09, "iron"));
        }
        add(M.frustum(1.7, 1.7, H + 0.35, H + 2.8, 10, "ember", { top: false }));
        for (let i = 0; i < 6; i++) { const a = i * Math.PI / 3; add(M.beam(M.v(Math.cos(a) * 1.8, H + 0.35, Math.sin(a) * 1.8), M.v(Math.cos(a) * 1.8, H + 2.9, Math.sin(a) * 1.8), 0.14, 0.14, "iron")); }
        add(M.frustum(2.3, 0.2, H + 2.8, H + 4.8, 12, "slate", { bottom: true }));
        // the outside stair: 0.33 m rises (walkable), 15 deg apart, hugging the taper
        for (let i = 0; i < steps; i++) {
            const y = (i + 1) * 0.33, a = i * Math.PI / 12, r = rAt(y) + SW / 2 + 0.17;
            add(M.move(M.block(SW, 0.33, 1.3, 0.02, "stone"), Math.cos(a) * r, y + 0.165 - 0.33, Math.sin(a) * r, -a));
            if (i % 6 === 3) add(M.move(M.block(0.12, 1.0, 0.12, 0.02, "iron"), Math.cos(a) * (r + SW / 2 - 0.08), y + 0.5, Math.sin(a) * (r + SW / 2 - 0.08)));
        }
        return out;
    }

    // A sagging rope bridge from A to B (world points); returns { c, faces } with faces relative to c.
    static ropeBridge(A0, B0, seed = 1) {
        const M = KeepModels, R = M.rng(seed), faces = [];
        const len = Math.hypot(B0.x - A0.x, B0.z - A0.z), N = Math.ceil(len / 0.55), sag = 0.05 * len;
        const ux = (B0.x - A0.x) / len, uz = (B0.z - A0.z) / len, sx = -uz, sz = ux, yAt = (t) => A0.y + (B0.y - A0.y) * t - sag * 4 * t * (1 - t);
        const c = { x: (A0.x + B0.x) / 2, y: (A0.y + B0.y) / 2, z: (A0.z + B0.z) / 2 }, L = (x, y, z) => M.v(x - c.x, y - c.y, z - c.z);
        for (let i = 0; i < N; i++) {
            const t = (i + 0.5) / N, x = A0.x + (B0.x - A0.x) * t, z = A0.z + (B0.z - A0.z) * t, y = yAt(t), half = 1.15 + (R() - 0.5) * 0.12;
            for (const f of M.beam(L(x - sx * half, y, z - sz * half), L(x + sx * half, y, z + sz * half), 0.42, 0.08, "planks")) faces.push(f);
        }
        for (const side of [-1, 1]) {
            const pts = []; for (let i = 0; i <= 12; i++) { const t = i / 12; pts.push(L(A0.x + (B0.x - A0.x) * t + sx * side * 1.25, yAt(t) + 1.0 + sag * 0.6 * 4 * t * (1 - t), A0.z + (B0.z - A0.z) * t + sz * side * 1.25)); }
            for (let i = 0; i < 12; i++) for (const f of M.beam(pts[i], pts[i + 1], 0.07, 0.07, "bark")) faces.push(f);
            for (let i = 1; i < 12; i += 2) for (const f of M.beam(pts[i], M.v(pts[i].x, pts[i].y - 0.92, pts[i].z), 0.04, 0.04, "bark")) faces.push({ ...f, ghost: true });
        }
        for (const E of [A0, B0]) for (const side of [-1, 1]) for (const f of M.move(M.frustum(0.14, 0.12, -0.6, 1.4, 7, "bark", { top: true }), E.x + sx * side * 1.35 - c.x, E.y - c.y, E.z + sz * side * 1.35 - c.z)) faces.push(f);
        return { c, faces };
    }

    // A fallen giant: a log along +x (length L, radius r), bark sides, cut-wood ends, a few snapped branch stubs.
    static log(L, r, seed = 1) {
        const M = KeepModels, out = [], add = (f) => { for (const x of f) out.push(x); }, R = M.rng(seed);
        add(M.move(M.frustum(r, r * 0.85, -L / 2, L / 2, 14, "bark", { top: "planks", bottom: "planks" }), 0, 0, 0, 0, -Math.PI / 2));
        for (let i = 0; i < 4; i++) {
            const x = -L * 0.35 + i * L * 0.22, a = R() * Math.PI * 2, d = M.v(0.3 * (R() - 0.5), Math.cos(a), Math.sin(a));
            add(M.beam(M.v(x, d.y * r * 0.8, d.z * r * 0.8), M.v(x + d.x * 2, d.y * (r + 1.6), d.z * (r + 1.6)), 0.35, 0.35, "bark"));
        }
        return out;
    }

    // A hollow stump: a ring wall (open at the gap), a rim you can walk, roots flaring at its foot.
    static stump(rIn, rOut, h, gapA0, gapA1, segs = 16) {
        const M = KeepModels, out = [];
        for (let i = 0; i < segs; i++) {
            const a0 = i / segs * Math.PI * 2, a1 = (i + 1) / segs * Math.PI * 2, am = (a0 + a1) / 2;
            if (am > gapA0 && am < gapA1) continue;
            const P = (r, a, y) => M.v(Math.cos(a) * r, y, Math.sin(a) * r), hh = h * (0.85 + 0.15 * Math.sin(i * 2.3));
            const inside = P((rIn + rOut) / 2, am, hh / 2);
            M.face(out, [P(rOut, a0, 0), P(rOut, a1, 0), P(rOut, a1, hh), P(rOut, a0, hh)], "bark", inside);
            M.face(out, [P(rIn, a0, 0), P(rIn, a1, 0), P(rIn, a1, hh), P(rIn, a0, hh)], "bark", inside);
            M.face(out, [P(rIn, a0, hh), P(rIn, a1, hh), P(rOut, a1, hh), P(rOut, a0, hh)], "planks", inside);
            const prev = (i - 0.5) / segs * Math.PI * 2, next = (i + 1.5) / segs * Math.PI * 2;
            if (prev > gapA0 && prev < gapA1 || i === 0 && gapA1 > Math.PI * 2 - 0.01) M.face(out, [P(rIn, a0, 0), P(rOut, a0, 0), P(rOut, a0, hh), P(rIn, a0, hh)], "planks", inside);
            if (next > gapA0 && next < gapA1) M.face(out, [P(rIn, a1, 0), P(rOut, a1, 0), P(rOut, a1, hh), P(rIn, a1, hh)], "planks", inside);
        }
        for (let i = 0; i < 6; i++) { const a = i * Math.PI / 3 + 0.3; if (a > gapA0 - 0.2 && a < gapA1 + 0.2) continue; for (const f of M.beam(M.v(Math.cos(a) * rOut * 0.9, 1.2, Math.sin(a) * rOut * 0.9), M.v(Math.cos(a) * (rOut + 2.2), -0.3, Math.sin(a) * (rOut + 2.2)), 0.7, 0.7, "bark")) out.push(f); }
        return out;
    }

    // A forest giant: a tapering trunk, two ring decks with rails, pegs spiralling up between them, and a canopy of big
    // solid leaf masses you can stand on. decks: heights. Origin on the ground at the trunk.
    static giantTree(H, decks, seed = 1) {
        const M = KeepModels, out = [], add = (f) => { for (const x of f) out.push(x); }, R = M.rng(seed);
        const r0 = 1.9, r1 = 0.9, rAt = (y) => r0 + (r1 - r0) * y / H;
        add(M.frustum(r0 * 1.5, r0, -0.3, 1.0, 12, "bark", {}));
        add(M.frustum(r0, r1, 0, H, 12, "bark", { top: true }));
        let y0 = 0, a = R() * 6;
        for (const dy of decks) {
            const rr = rAt(dy) + 2.6;
            add(M.frustum(rr, rr, dy - 0.3, dy, 16, "planks", { top: true, bottom: true }));
            for (let i = 0; i < 16; i++) { const b = i * Math.PI / 8; if (Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a))) < 0.5) continue; add(M.beam(M.v(Math.cos(b) * (rr - 0.1), dy, Math.sin(b) * (rr - 0.1)), M.v(Math.cos(b) * (rr - 0.1), dy + 0.95, Math.sin(b) * (rr - 0.1)), 0.1, 0.1, "bark")); }
            for (let i = 0; i < 8; i++) { const b = i * Math.PI / 4; add(M.beam(M.v(Math.cos(b) * rAt(dy - 1.6) * 0.9, dy - 1.6, Math.sin(b) * rAt(dy - 1.6) * 0.9), M.v(Math.cos(b) * (rr - 0.3), dy - 0.3, Math.sin(b) * (rr - 0.3)), 0.16, 0.16, "bark")); }
            // pegs up to this deck from the one below: 1.05 m rises, spiralling, ending at the deck's gap
            const n = Math.ceil((dy - y0 - 0.3) / 1.05);
            for (let i = 1; i < n; i++) { const yy = y0 + i * (dy - y0) / n, ang = a - (n - i) * 0.75, rp = rAt(yy) + 0.75; add(M.move(M.block(1.3, 0.2, 1.0, 0.03, "planks"), Math.cos(ang) * rp, yy - 0.1, Math.sin(ang) * rp, -ang)); }
            y0 = dy; a += 2.2;
        }
        for (let i = 0; i < 6; i++) {        // canopy: big leaf masses
            const b = i / 6 * Math.PI * 2 + R(), rr = i === 0 ? 0 : 3.5 + R() * 2, yy = H - 1 + (i === 0 ? 3 : R() * 2.5);
            add(M.move(M.rock(3.6 + R() * 1.4, seed * 13 + i, { sy: 0.55 }).map((f) => ({ ...f, mat: "pine" })), Math.cos(b) * rr, yy, Math.sin(b) * rr));
        }
        return out;
    }
}
