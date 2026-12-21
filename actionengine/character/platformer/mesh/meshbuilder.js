// actionengine/character/platformer/mesh/meshbuilder.js — a box-modelling builder for skinned, textured meshes: welded vertices, quads, loops.
//
// Build the way a modeller box-models a low-poly character: rings (edge loops) of vertices joined into bands of quads,
// holes left where limbs grow out, ends closed with caps. Every vertex carries its skin weights; every quad carries a
// material layer name. Then toTriangles() turns it into engine Triangles: smooth normals per welded vertex, UVs, the
// layer's material, and joint indices/weights packed to 4 per vertex (GPU skinning).
//
//   const M = new PlatformerMeshBuilder();
//   M.shapeFn = (x, y, z, data) => ({ x, y, z });   // optional: move every vertex as it's made (proportions); the draft
//                                                   // position stays on the vertex as ox, oy, oz (e.g. for planar UVs)
//   const a = M.vert(x, y, z, [["spine", 0.7], ["hips", 0.3]], data);   // -> vertex id
//   M.quad([a, b, c, d], "shirt");                  // ids, material layer
//   M.loft(ringA, ringB, "shirt");                  // join two closed loops of equal length (B is lined up with A)
//   M.fanCap(ring, centreId, "shirt"); M.cap8(ring8, "shirt");
//   M.ellipsoid(c, r, nu, nv, { layer, bone }); M.tube(A, B, rA, rB, nu, nv, { layer, weights });   // parametric surfaces
//   M.orient();                                     // closed mesh: consistent winding, outward
//   const tris = M.toTriangles({
//       boneIndex: (name) => skeleton.boneIndex(name),
//       material: (layer) => ({ useTexture: true, textureIndex: layers[layer].albedo, normalMapIndex: -1, emissiveMapIndex: -1 }),
//       uv: (q) => PlatformerMeshBuilder.triplanar(q.p, q.normal, 2.4),   // optional; this is the default (scale 1)
//   });
//
// A quad can be split on a chosen diagonal with a different layer per half: quad.split = { tris: [[a,b,c],[a,c,d]], layers: [l0, l1] }.

class PlatformerMeshBuilder {
    constructor() { this.v = []; this.f = []; this.shapeFn = null; }

    // A vertex at the draft position (x, y, z). weights: [[bone, w], ...] (bone = name or index). data goes to shapeFn.
    vert(x, y, z, weights, data) {
        const f = this.shapeFn ? this.shapeFn(x, y, z, data) : { x, y, z };
        this.v.push({ x: f.x, y: f.y, z: f.z, ox: x, oy: y, oz: z, w: weights || [] }); return this.v.length - 1;
    }
    quad(ids, layer, hint) { this.f.push({ ids, layer, hint }); return this.f.length - 1; }

    // Join two closed loops of equal length with a band of quads. B is re-ordered (rotation + direction) to line up with A.
    // `layer` is a name or j -> name; `keep(j)` can leave quads out (holes).
    loft(A, B, layer, keep) {
        B = this.align(A, B);
        const n = A.length;
        for (let j = 0; j < n; j++) {
            if (keep && !keep(j)) continue;
            const L = typeof layer === "function" ? layer(j) : layer;
            this.quad([A[j], A[(j + 1) % n], B[(j + 1) % n], B[j]], L);
        }
    }
    align(A, B) {
        const n = A.length, cen = (L) => { const c = { x: 0, y: 0, z: 0 }; for (const i of L) { c.x += this.v[i].x / n; c.y += this.v[i].y / n; c.z += this.v[i].z / n; } return c; };
        const ca = cen(A), cb = cen(B), dir = (i, c) => { const p = this.v[i], d = { x: p.x - c.x, y: p.y - c.y, z: p.z - c.z }, l = Math.hypot(d.x, d.y, d.z) || 1; return { x: d.x / l, y: d.y / l, z: d.z / l }; };
        const da = A.map((i) => dir(i, ca)), db = B.map((i) => dir(i, cb));
        let best = null, bc = Infinity;
        for (const d of [1, -1]) for (let s = 0; s < n; s++) {
            let cost = 0;
            for (let j = 0; j < n; j++) { const b = db[((s + d * j) % n + n) % n], a = da[j]; cost += (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2; }
            if (cost < bc) { bc = cost; best = [s, d]; }
        }
        return A.map((_, j) => B[((best[0] + best[1] * j) % n + n) % n]);
    }
    // close an even loop with quads fanned to a centre vertex
    fanCap(R, c, layer) { for (let i = 0; i < R.length; i += 2) this.quad([c, R[i], R[(i + 1) % R.length], R[(i + 2) % R.length]], layer); }
    // close an 8-loop with three quads (no centre vertex)
    cap8(R, layer) { this.quad([R[0], R[1], R[2], R[3]], layer); this.quad([R[3], R[4], R[7], R[0]], layer); this.quad([R[4], R[5], R[6], R[7]], layer); }

    _centre(f) { const c = { x: 0, y: 0, z: 0 }; for (const i of f.ids) { c.x += this.v[i].x / 4; c.y += this.v[i].y / 4; c.z += this.v[i].z / 4; } return c; }
    _normal(f) {   // Newell normal of the quad
        const n = { x: 0, y: 0, z: 0 };
        for (let k = 0; k < 4; k++) { const a = this.v[f.ids[k]], b = this.v[f.ids[(k + 1) % 4]]; n.x += (a.y - b.y) * (a.z + b.z); n.y += (a.z - b.z) * (a.x + b.x); n.z += (a.x - b.x) * (a.y + b.y); }
        return n;
    }
    // Closed mesh: make neighbouring quads agree (shared edges run opposite ways), then flip all if the volume is negative.
    orient() {
        const F = this.f, edge = new Map(), key = (a, b) => a < b ? a + "_" + b : b + "_" + a;
        F.forEach((f, fi) => { for (let k = 0; k < 4; k++) { const e = key(f.ids[k], f.ids[(k + 1) % 4]); (edge.get(e) || edge.set(e, []).get(e)).push(fi); } });
        const seen = new Uint8Array(F.length), dirOf = (f, a, b) => { for (let k = 0; k < 4; k++) if (f.ids[k] === a && f.ids[(k + 1) % 4] === b) return 1; return -1; };
        for (let s = 0; s < F.length; s++) {
            if (seen[s]) continue; seen[s] = 1; const st = [s];
            while (st.length) {
                const fi = st.pop(), f = F[fi];
                for (let k = 0; k < 4; k++) {
                    const a = f.ids[k], b = f.ids[(k + 1) % 4];
                    for (const gi of edge.get(key(a, b))) {
                        if (seen[gi]) continue;
                        if (dirOf(F[gi], a, b) === 1) F[gi].ids.reverse();      // neighbour must run b -> a
                        seen[gi] = 1; st.push(gi);
                    }
                }
            }
        }
        let vol = 0;
        for (const f of F) { const c = this._centre(f), n = this._normal(f); vol += c.x * n.x + c.y * n.y + c.z * n.z; }
        if (vol < 0) for (const f of F) f.ids.reverse();
    }
    // Open mesh: face every quad along a hint (its own `hint` or fn(quad) -> direction it should face).
    orientByHint(fn) { for (const f of this.f) { f.c = this._centre(f); const h = (f.hint || fn)(f), n = this._normal(f); if (n.x * h.x + n.y * h.y + n.z * h.z < 0) f.ids.reverse(); } }

    // ---- parametric surfaces: a grid of vertices + quads, sampled from point(u, v) with u, v in 0..1 ----
    // o.layer: material name.  o.bone: one bone for every vertex, or o.weights(p, u, v) -> [[bone, w], ...].
    // o.uRepeat / o.vRepeat: the grid's UVs (stored on the vertex; toTriangles' default uv uses them).
    // o.outward(p) -> a direction pointing out of the surface at p (each quad is wound to face it).
    // Returns the grid of vertex ids, grid[j][i] (j along v, i along u). The u = 0 and u = 1 columns are separate
    // vertices (a UV seam), so smooth normals don't cross the seam.
    surface(point, nu, nv, o) {
        const grid = [];
        for (let j = 0; j <= nv; j++) {
            grid.push([]);
            for (let i = 0; i <= nu; i++) {
                const u = i / nu, v = j / nv, p = point(u, v);
                const w = o.weights ? o.weights(p, u, v) : [[o.bone, 1]];
                const id = this.vert(p.x, p.y, p.z, w);
                this.v[id].uv = { u: u * (o.uRepeat || 1), v: v * (o.vRepeat || 1) };
                grid[j].push(id);
            }
        }
        for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
            const fi = this.quad([grid[j][i], grid[j][i + 1], grid[j + 1][i + 1], grid[j + 1][i]], o.layer), f = this.f[fi];
            if (o.outward) { const c = this._centre(f), h = o.outward(c), n = this._normal(f); if (n.x * h.x + n.y * h.y + n.z * h.z < 0) f.ids.reverse(); }
        }
        return grid;
    }

    // Ellipsoid centred at c with radii r {x, y, z}. u goes round (seam at the BACK, -z), v from the top pole (v = 0) to
    // the bottom (v = 1). Partial shells: o.vMin / o.vMax (fractions pole to pole: vMax 0.4 = the top cap only),
    // o.uMin / o.uMax (fractions of the way round). o.tilt shears the rim higher at the front, lower at the back.
    ellipsoid(c, r, nu, nv, o = {}) {
        const v0 = o.vMin || 0, v1 = o.vMax === undefined ? 1 : o.vMax, u0 = o.uMin || 0, u1 = o.uMax === undefined ? 1 : o.uMax, tilt = o.tilt || 0;
        const P = (u, v) => {
            const th = (u0 + u * (u1 - u0)) * Math.PI * 2, ph = (v0 + v * (v1 - v0)) * Math.PI;
            const sx = Math.sin(ph) * Math.sin(th), sy = Math.cos(ph), sz = -Math.sin(ph) * Math.cos(th);
            return { x: c.x + r.x * sx, y: c.y + r.y * sy + tilt * r.z * sz, z: c.z + r.z * sz };
        };
        return this.surface(P, nu, nv, { outward: (p) => ({ x: (p.x - c.x) / (r.x * r.x), y: (p.y - c.y) / (r.y * r.y), z: (p.z - c.z) / (r.z * r.z) }), ...o });
    }

    // Tapered capsule from A to B (radius rA at A, rB at B) with round ends. o.sx / o.sz squash the section along the two
    // directions across the axis (o.up picks that frame). o.weights(p, u, v, frac) also gets frac = how far along A -> B
    // the point is (below 0 / above 1 on the end caps), e.g. weights: (p, u, v, f) => PlatformerMeshBuilder.blendAt(f, "thigh", "shin", 0.4, 0.6).
    // Returns { grid, frac(p) }.
    tube(A, B, rA, rB, nu, nv, o = {}) {
        const n3 = (x, y, z) => { const l = Math.hypot(x, y, z) || 1; return { x: x / l, y: y / l, z: z / l }; };
        const cr = (a, b) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
        const d = Math.hypot(B.x - A.x, B.y - A.y, B.z - A.z), w = n3(B.x - A.x, B.y - A.y, B.z - A.z);
        const up = o.up || (Math.abs(w.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 0, y: 0, z: 1 });
        const t1 = cr(up, w), e1 = n3(t1.x, t1.y, t1.z), t2 = cr(w, e1), e2 = n3(t2.x, t2.y, t2.z);
        const sx = o.sx || 1, sz = o.sz || 1, half = Math.PI / 2, Ltot = rA * half + d + rB * half;
        const prof = (v) => {
            const s = v * Ltot;
            if (s < rA * half) { const a = s / rA; return { r: rA * Math.sin(a), axial: -rA * Math.cos(a) }; }
            if (s < rA * half + d) { const t = (s - rA * half) / d; return { r: rA + (rB - rA) * t, axial: d * t }; }
            const b = (s - rA * half - d) / rB; return { r: rB * Math.cos(b), axial: d + rB * Math.sin(b) };
        };
        const P = (u, v) => {
            const q = prof(v), th = u * Math.PI * 2, cx = Math.sin(th) * q.r * sx, cz = -Math.cos(th) * q.r * sz;
            return { x: A.x + w.x * q.axial + e1.x * cx + e2.x * cz, y: A.y + w.y * q.axial + e1.y * cx + e2.y * cz, z: A.z + w.z * q.axial + e1.z * cx + e2.z * cz };
        };
        const along = (p) => (p.x - A.x) * w.x + (p.y - A.y) * w.y + (p.z - A.z) * w.z;
        const outward = (p) => { const k = along(p); return { x: p.x - (A.x + w.x * k), y: p.y - (A.y + w.y * k), z: p.z - (A.z + w.z * k) }; };
        const frac = (p) => along(p) / Math.max(d, 1e-6);
        const grid = this.surface(P, nu, nv, { outward, ...o, weights: o.weights ? (p, u, v) => o.weights(p, u, v, frac(p)) : undefined });
        return { grid, frac };
    }

    // Weight helper for tube(): bone a -> bone b by smoothstep over [from, to] of the fraction along the tube.
    static blendAt(t, a, b, from, to) { const k = Math.min(1, Math.max(0, (t - from) / (to - from))), s = k * k * (3 - 2 * k); return [[a, 1 - s], [b, s]]; }

    // Planar UVs picked by which axis the face points along (the tiling hides the seams). p: a vertex, n: unit face normal.
    static triplanar(p, n, scale = 1) {
        const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z), K = scale;
        return ay >= ax && ay >= az ? { u: p.x * K, v: p.z * K } : ax >= az ? { u: p.z * K, v: -p.y * K } : { u: p.x * K, v: -p.y * K };
    }

    // Skin weights: normalise [[boneIndex, w], ...] to at most 4 entries summing to 1 -> [joints[4], weights[4]].
    static pack(list) {
        list = list.filter((e) => e[1] > 1e-4).sort((a, b) => b[1] - a[1]).slice(0, 4);
        let s = 0; for (const e of list) s += e[1];
        const j = [0, 0, 0, 0], w = [0, 0, 0, 0];
        list.forEach((e, i) => { j[i] = e[0]; w[i] = e[1] / s; });
        if (!list.length) w[0] = 1;
        return [j, w];
    }

    // -> engine Triangles. opts.boneIndex(name) -> index (numbers pass through); opts.material(layer) -> material object;
    // opts.uv({ p, normal, layer, quadLayer }) -> {u, v} per vertex (default: the vertex's own uv from a surface, else
// triplanar at scale opts.uvScale || 1). Zero-area triangles (a surface's poles) are left out.
    toTriangles(opts) {
        const B = PlatformerMeshBuilder, boneIndex = (b) => (typeof b === "number" ? b : opts.boneIndex(b));
        const uvOf = opts.uv || ((q) => q.p.uv || B.triplanar(q.p, q.normal, opts.uvScale || 1));
        const vn = this.v.map(() => ({ x: 0, y: 0, z: 0 }));
        for (const f of this.f) { const n = this._normal(f); for (const i of f.ids) { vn[i].x += n.x; vn[i].y += n.y; vn[i].z += n.z; } }
        for (const n of vn) { const l = Math.hypot(n.x, n.y, n.z) || 1; n.x /= l; n.y /= l; n.z /= l; }
        const packed = this.v.map((p) => B.pack(p.w.map(([b, w]) => [boneIndex(b), w])));
        const out = [];
        for (const f of this.f) {
            const [a, b, c, d] = f.ids, P = this.v, dist = (i, j) => Math.hypot(P[i].x - P[j].x, P[i].y - P[j].y, P[i].z - P[j].z);
            const fn = this._normal(f), fl = Math.hypot(fn.x, fn.y, fn.z) || 1, nU = { x: fn.x / fl, y: fn.y / fl, z: fn.z / fl };
            let tris = dist(a, c) <= dist(b, d) ? [[a, b, c], [a, c, d]] : [[a, b, d], [b, c, d]];
            if (f.split) tris = f.split.tris.map((t) => {                          // a forced diagonal: wind each half like the quad
                const p0 = P[t[0]], p1 = P[t[1]], p2 = P[t[2]], ux = p1.x - p0.x, uy = p1.y - p0.y, uz = p1.z - p0.z, vx = p2.x - p0.x, vy = p2.y - p0.y, vz = p2.z - p0.z;
                const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
                return nx * fn.x + ny * fn.y + nz * fn.z < 0 ? [t[0], t[2], t[1]] : t;
            });
            for (let ti = 0; ti < tris.length; ti++) {
                const t = tris[ti], layer = f.split ? f.split.layers[ti] : f.layer;
                const q = t.map((i) => P[i]);
                const ex = q[1].x - q[0].x, ey = q[1].y - q[0].y, ez = q[1].z - q[0].z, fx = q[2].x - q[0].x, fy = q[2].y - q[0].y, fz = q[2].z - q[0].z;
                if (Math.hypot(ey * fz - ez * fy, ez * fx - ex * fz, ex * fy - ey * fx) < 1e-12) continue;   // zero area (a surface's pole)
                const tri = new Triangle(new Vector3(q[0].x, q[0].y, q[0].z), new Vector3(q[1].x, q[1].y, q[1].z), new Vector3(q[2].x, q[2].y, q[2].z), "#ffffff");
                tri.vertexNormals = t.map((i) => new Vector3(vn[i].x, vn[i].y, vn[i].z));
                tri.uvs = q.map((p) => uvOf({ p, normal: nU, layer, quadLayer: f.layer }));
                tri.material = opts.material(layer);
                tri.jointData = t.map((i) => packed[i][0].slice()); tri.weightData = t.map((i) => packed[i][1].slice());
                out.push(tri);
            }
        }
        return out;
    }
}
