// demos/platformer/keep_kit.js — builds a level out of pieces that are each TWO things: an invisible ActionPhysics shape (what the
// character collides with) and a textured mesh (what you see). Static pieces are batched into one big mesh; moving pieces keep
// their own mesh and follow their physics body every frame.
//
//   const kit = new KeepKit(world, movers);
//   kit.box("wall", {x, y, z}, {w, h, d}, "stone", { top: "grass", rotY, tags, mover, tile })
//   kit.cylinder(...), kit.ramp(...), kit.terrain(...), kit.water(...), kit.decor(...)
//   await kit.finish(gl)          // paints the materials, builds every mesh
//   per frame: kit.update(); scene.push(...kit.renderObjects)
//
// UVs: static pieces are mapped in WORLD space (a texture keeps going from one block to the next with no seam); moving pieces in
// their own space (the texture rides along). Tangents follow the texture's +u, so normal maps light the right way round.

class KeepKit {
    constructor(world, movers) {
        this.world = world;
        this.movers = movers;
        this.staticQuads = [];          // recipes for the batched static mesh: [corners, normal, uAxis, material, opts]
        this.moving = [];               // { object (physics), quads (local), render (made in finish) }
        this.renderObjects = [];
        this.objects = {};              // physics objects by name
    }

    static V(x, y, z) { return new Vector3(x, y, z); }
    static norm(v) { const l = Math.hypot(v.x, v.y, v.z) || 1; return { x: v.x / l, y: v.y / l, z: v.z / l }; }
    static cross(a, b) { return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x }; }
    static dot(a, b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
    // the texture's +u direction on a face with normal n: horizontal along a wall, world +x on floors and ceilings
    static uAxisFor(n) { return Math.abs(n.y) > 0.9 ? { x: 1, y: 0, z: 0 } : KeepKit.norm(KeepKit.cross({ x: 0, y: 1, z: 0 }, n)); }

    // ---- physics ----
    _addPhysics(name, obj, opts = {}) {
        obj.name = name;
        if (opts.tags) obj.body.tags = opts.tags;
        this.world.addObject(obj);
        if (opts.rotY) obj.body.rotation = new Quaternion(0, Math.sin(opts.rotY / 2), 0, Math.cos(opts.rotY / 2));
        if (opts.mover) this.movers.add(obj, opts.mover);
        this.objects[name] = obj;
        return obj;
    }
    _K(opts) { return { isVisible: false, kinematic: !!opts.mover, ...(opts.physics || {}) }; }

    // ---- models ----
    // THE way to add a piece: `faces` (see keep_models.js) in local space, placed at c (turned by opts.rotY). The same triangles
    // are drawn AND collided with. opts: mover (it moves: kinematic), tags (on the body), solid (false = looks only), tile, rotY.
    model(name, c, faces, opts = {}) {
        const V = KeepKit.V, placed = opts.rotY ? KeepModels.move(faces, 0, 0, 0, opts.rotY) : faces;
        let shift = { x: 0, y: 0, z: 0 };
        if (opts.solid !== false) {
            const verts = [], idx = [], world = !opts.mover;
            for (const f of placed) {
                if (f.ghost) continue;
                const q = f.q, tri = (A, B, C) => {
                    const g = KeepKit.cross({ x: B.x - A.x, y: B.y - A.y, z: B.z - A.z }, { x: C.x - A.x, y: C.y - A.y, z: C.z - A.z });
                    if (Math.hypot(g.x, g.y, g.z) < 1e-9) return;
                    if (KeepKit.dot(g, f.n) < 0) { const t = B; B = C; C = t; }
                    for (const P of [A, B, C]) { idx.push(verts.length); verts.push(world ? V(P.x + c.x, P.y + c.y, P.z + c.z) : V(P.x, P.y, P.z)); }
                };
                tri(q[0], q[1], q[2]); if (q[3] !== q[2]) tri(q[0], q[2], q[3]);
            }
            if (opts.mover) {
                // the engine re-centres a mesh body on its vertex centroid: move the pivot to match, so it turns about c
                for (const P of verts) { shift.x += P.x / verts.length; shift.y += P.y / verts.length; shift.z += P.z / verts.length; }
                const motion = opts.mover, s0 = { ...shift };
                const wrapped = (t) => {
                    const m = motion(t), qx = m.qx || 0, qy = m.qy || 0, qz = m.qz || 0, qw = m.qw === undefined ? 1 : m.qw;
                    const r = KeepKit.rotate({ x: qx, y: qy, z: qz, w: qw }, s0);
                    return { ...m, x: m.x + r.x, y: m.y + r.y, z: m.z + r.z, qx, qy, qz, qw };
                };
                const obj = new ActionPhysicsMesh3D(verts, idx, 0, V(c.x, c.y, c.z), null, { isVisible: false, kinematic: true });
                this._addPhysics(name, obj, { ...opts, rotY: 0, mover: wrapped });
            } else {
                this._addPhysics(name, new ActionPhysicsMesh3D(verts, idx, 0, V(0, 0, 0), null, { isVisible: false }), { ...opts, rotY: 0 });
            }
        }
        if (opts.visible === false) return;
        if (opts.mover) {
            const local = KeepModels.move(placed, -shift.x, -shift.y, -shift.z);
            this.moving.push({ name, object: this.objects[name], quads: local, opts });
        } else {
            for (const f of placed) this.staticQuads.push({ ...f, q: f.q.map((p) => ({ x: p.x + c.x, y: p.y + c.y, z: p.z + c.z })), opts: { ...opts, ...(f.opts || {}) } });
        }
    }
    static rotate(q, v) {   // v rotated by quaternion q
        const ix = q.w * v.x + q.y * v.z - q.z * v.y, iy = q.w * v.y + q.z * v.x - q.x * v.z, iz = q.w * v.z + q.x * v.y - q.y * v.x, iw = -q.x * v.x - q.y * v.y - q.z * v.z;
        return { x: ix * q.w + iw * -q.x + iy * -q.z - iz * -q.y, y: iy * q.w + iw * -q.y + iz * -q.x - ix * -q.z, z: iz * q.w + iw * -q.z + ix * -q.y - iy * -q.x };
    }

    // ---- shapes (shorthands for model()) ----
    // A bevelled block centred at c, size s. opts.dynamic: a real rigid body (crates): a physics box + the block drawn on it.
    box(name, c, s, mat, opts = {}) {
        const faces = KeepModels.block(s.w, s.h, s.d, opts.bevel !== undefined ? opts.bevel : 0.06, mat, { top: opts.top, bottom: opts.bottom });
        if (opts.dynamic || opts.breakable) {
            this._addPhysics(name, new ActionPhysicsBox3D(s.w, s.h, s.d, opts.mass || 0, KeepKit.V(c.x, c.y, c.z), "#888888", { isVisible: false, ...(opts.physics || {}) }), opts);
            this.moving.push({ name, object: this.objects[name], quads: faces, opts });
            return;
        }
        this.model(name, c, faces, opts);
    }

    // A climbable pole: base at (x, y0, z), h tall, radius r. Solid like any other geometry (you can't walk through it).
    pole(name, x, y0, z, h, r, mat, opts = {}) {
        this.model(name, { x, y: y0 + h / 2, z }, KeepModels.frustum(r, r, -h / 2, h / 2, opts.segs || 10, mat, { top: true }), { tile: 1, ...opts, tags: { pole: { radius: r, handstand: opts.handstand } } });
    }

    // A pine (KeepModels.pine) whose trunk you can climb.
    pine(name, x, y, z, h, seed, rotY) {
        // the trunk (frustum 0.28 -> 0.1 over -0.4 .. h*0.92) is climbable up into the branches; no handstand on top
        this.model(name, { x, y, z }, KeepArch.pine(h, seed), { tile: 1.5, rotY,
            tags: { pole: { x, z, radius: 0.28, radiusTop: 0.1, taperFrom: y - 0.4, taperTo: y + h * 0.92, bottom: y, top: y + h * 0.8, handstand: false } } });
    }

    // Upright cylinder (centre c, radius r, height h). opts: top (material), segs.
    cylinder(name, c, r, h, mat, opts = {}) {
        this.model(name, c, KeepModels.frustum(r, r, -h / 2, h / 2, opts.segs || 20, mat, { top: opts.top || true, bottom: opts.bottom || true }), opts);
    }

    // A wedge / ramp: footprint x0..x1, z0..z1 from y0, its top rising from yLow at the `from` edge to yHigh at the opposite edge
    // ("+z", "-z", "+x", "-x" = the direction it rises toward). Collision is a triangle mesh.
    ramp(name, x0, z0, x1, z1, y0, yLow, yHigh, mat, opts = {}) {
        const dir = opts.rise || "+z", topY = (x, z) => {
            const t = dir === "+z" ? (z - z0) / (z1 - z0) : dir === "-z" ? (z1 - z) / (z1 - z0) : dir === "+x" ? (x - x0) / (x1 - x0) : (x1 - x) / (x1 - x0);
            return yLow + (yHigh - yLow) * t;
        };
        const b = [{ x: x0, z: z0 }, { x: x1, z: z0 }, { x: x1, z: z1 }, { x: x0, z: z1 }];
        const T = b.map((p) => ({ x: p.x, y: topY(p.x, p.z), z: p.z })), B = b.map((p) => ({ x: p.x, y: y0, z: p.z }));
        this.prismQuads(name, T, B, mat, opts);
    }
    // A general convex solid from a top ring and a bottom ring of points (same count, counter-clockwise from above).
    prismQuads(name, T, B, mat, opts = {}) {
        const quads = [], n = T.length, cx = T.concat(B).reduce((s, p) => ({ x: s.x + p.x / (2 * n), y: s.y + p.y / (2 * n), z: s.z + p.z / (2 * n) }), { x: 0, y: 0, z: 0 });
        const faceN = (q) => { const a = q[0], b = q[1], c = q[2]; let nn = KeepKit.norm(KeepKit.cross({ x: b.x - a.x, y: b.y - a.y, z: b.z - a.z }, { x: c.x - a.x, y: c.y - a.y, z: c.z - a.z })); const m = q.reduce((s, p) => ({ x: s.x + p.x / q.length, y: s.y + p.y / q.length, z: s.z + p.z / q.length }), { x: 0, y: 0, z: 0 }); if (KeepKit.dot(nn, { x: m.x - cx.x, y: m.y - cx.y, z: m.z - cx.z }) < 0) nn = { x: -nn.x, y: -nn.y, z: -nn.z }; return nn; };
        for (let i = 1; i < n - 1; i++) { const q = [T[0], T[i], T[i + 1], T[i + 1]]; quads.push({ q, n: faceN(q), mat: opts.top || mat }); }
        for (let i = 1; i < n - 1; i++) { const q = [B[0], B[i + 1], B[i], B[i]]; quads.push({ q, n: faceN(q), mat }); }
        for (let i = 0; i < n; i++) {
            const j = (i + 1) % n, q = [B[i], B[j], T[j], T[i]];
            if (Math.abs(T[i].y - B[i].y) < 1e-4 && Math.abs(T[j].y - B[j].y) < 1e-4) continue;
            quads.push({ q, n: faceN(q), mat });
        }
        if (opts.solid !== false) {
            const verts = [], idx = [];
            for (const f of quads) {
                const q = f.q, base = verts.length; for (const p of q) verts.push(KeepKit.V(p.x, p.y, p.z));
                const nn = faceN(q), a = q[0], b = q[1], c = q[2], gn = KeepKit.cross({ x: b.x - a.x, y: b.y - a.y, z: b.z - a.z }, { x: c.x - a.x, y: c.y - a.y, z: c.z - a.z });
                const flip = KeepKit.dot(gn, nn) < 0;
                if (flip) idx.push(base, base + 2, base + 1, base, base + 3, base + 2); else idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
            }
            this._addPhysics(name, new ActionPhysicsMesh3D(verts, idx, 0, KeepKit.V(0, 0, 0), null, { isVisible: false }), opts);
        }
        if (opts.visible !== false) for (const f of quads) this.staticQuads.push({ ...f, opts });
    }

    // Terrain: a height field over x0..x1, z0..z1 at `step` metres. mat(x, y, z, slope) picks each cell's material.
    terrain(name, x0, z0, x1, z1, step, height, mat, opts = {}) {
        const nx = Math.round((x1 - x0) / step), nz = Math.round((z1 - z0) / step), H = [];
        for (let j = 0; j <= nz; j++) { H.push([]); for (let i = 0; i <= nx; i++) H[j].push(height(x0 + i * step, z0 + j * step)); }
        const P = (i, j) => ({ x: x0 + i * step, y: H[j][i], z: z0 + j * step });
        const nrm = (i, j) => { const l = H[j][Math.max(0, i - 1)], r = H[j][Math.min(nx, i + 1)], d = H[Math.max(0, j - 1)][i], u = H[Math.min(nz, j + 1)][i]; return KeepKit.norm({ x: (l - r), y: 2 * step, z: (d - u) }); };
        const verts = [], idx = [];
        for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
            const a = P(i, j), b = P(i + 1, j), c = P(i + 1, j + 1), d = P(i, j + 1);
            const base = verts.length; verts.push(KeepKit.V(a.x, a.y, a.z), KeepKit.V(b.x, b.y, b.z), KeepKit.V(c.x, c.y, c.z), KeepKit.V(d.x, d.y, d.z));
            idx.push(base, base + 3, base + 2, base, base + 2, base + 1);           // facing up
            const n = KeepKit.norm({ x: -((b.y - a.y) + (c.y - d.y)) / 2, y: step, z: -((d.y - a.y) + (c.y - b.y)) / 2 });
            const m = { x: (a.x + c.x) / 2, y: (a.y + b.y + c.y + d.y) / 4, z: (a.z + c.z) / 2 };
            const sl = Math.acos(Math.min(1, n.y)) * 180 / Math.PI, mid = mat(m.x, m.y, m.z, sl), to = { tile: opts.tile || 3 };
            const N = { a: nrm(i, j), b: nrm(i + 1, j), c: nrm(i + 1, j + 1), d: nrm(i, j + 1) }, Q = { a, b, c, d };
            // Material at each corner too: where they disagree, split the square on the diagonal that follows the edge and paint
            // each half to match its corners (sloped edges between sand/grass/rock instead of square steps). Looks only.
            const M = { a: mat(a.x, a.y, a.z, sl), b: mat(b.x, b.y, b.z, sl), c: mat(c.x, c.y, c.z, sl), d: mat(d.x, d.y, d.z, sl) };
            if (M.a === M.b && M.b === M.c && M.c === M.d) {
                this.staticQuads.push({ q: [d, c, b, a], n, mat: mid, vn: [N.d, N.c, N.b, N.a], opts: to });
                continue;
            }
            // Walk the square's edges (a b c d); where an edge changes material, find the crossing point on it (bisection on the
            // material rule). Two crossings: cut the square along the line between them, each side its corners' material
            // (a smooth edge running square to square). Otherwise (three materials / a saddle): split on a diagonal.
            const ring = ["a", "b", "c", "d"], lerp = (P1, P2, t) => ({ x: P1.x + (P2.x - P1.x) * t, y: P1.y + (P2.y - P1.y) * t, z: P1.z + (P2.z - P1.z) * t });
            const nl = (n1, n2, t) => KeepKit.norm(lerp(n1, n2, t));
            const pts = [];                                                  // the polygon ring with crossings: { p, vn, m (material after) }
            let crossings = 0;
            for (let e = 0; e < 4; e++) {
                const k1 = ring[e], k2 = ring[(e + 1) % 4];
                pts.push({ p: Q[k1], vn: N[k1], m: M[k1] });
                if (M[k1] !== M[k2]) {
                    let lo = 0, hi = 1;
                    for (let it = 0; it < 8; it++) { const t = (lo + hi) / 2, q2 = lerp(Q[k1], Q[k2], t); if (mat(q2.x, q2.y, q2.z, sl) === M[k1]) lo = t; else hi = t; }
                    const t = (lo + hi) / 2;
                    pts.push({ p: lerp(Q[k1], Q[k2], t), vn: nl(N[k1], N[k2], t), cross: true });
                    crossings++;
                }
            }
            const fan = (poly, m2) => { for (let k = 1; k < poly.length - 1; k++) this.staticQuads.push({ q: [poly[0].p, poly[k].p, poly[k + 1].p, poly[k + 1].p], n, mat: m2, vn: [poly[0].vn, poly[k].vn, poly[k + 1].vn, poly[k + 1].vn], opts: to }); };
            if (crossings === 2) {
                const i0 = pts.findIndex((x) => x.cross), i1 = pts.findIndex((x, k) => x.cross && k > i0);
                const A1 = pts.slice(i0, i1 + 1), A2 = pts.slice(i1).concat(pts.slice(0, i0 + 1));
                fan(A1, A1[1].m); fan(A2, A2[1].m);
                continue;
            }
            const pick = (t) => { const off = t[1], k = t.map((v) => M[v]); const cnt = (x) => k.filter((y) => y === x).length; return cnt(k[0]) >= 2 ? k[0] : cnt(k[2]) >= 2 ? k[2] : M[off]; };
            const cost = (tris) => tris.reduce((sum, t) => { const m2 = pick(t); return sum + t.filter((v) => M[v] !== m2).length; }, 0);
            const ac = [["a", "b", "c"], ["c", "d", "a"]], bd = [["b", "c", "d"], ["d", "a", "b"]];
            const tris = cost(ac) <= cost(bd) ? ac : bd;
            for (const t of tris) this.staticQuads.push({ q: [Q[t[2]], Q[t[1]], Q[t[0]], Q[t[0]]], n, mat: pick(t), vn: [N[t[2]], N[t[1]], N[t[0]], N[t[0]]], opts: to });
        }
        this._addPhysics(name, new ActionPhysicsMesh3D(verts, idx, 0, KeepKit.V(0, 0, 0), null, { isVisible: false }), opts);
        return { height: (x, z) => { const fi = (x - x0) / step, fj = (z - z0) / step, i = Math.max(0, Math.min(nx - 1, Math.floor(fi))), j = Math.max(0, Math.min(nz - 1, Math.floor(fj))); return H[j][i]; } };
    }

    // A water volume (swimmable) with a semi-transparent surface.
    water(name, x0, z0, x1, z1, level, depth, opts = {}) {
        const w = x1 - x0, d = z1 - z0, V = KeepKit.V;
        this._addPhysics(name, new ActionPhysicsBox3D(w, depth, d, 0, V((x0 + x1) / 2, level - depth / 2, (z0 + z1) / 2), "#2a6a8a", { isVisible: false, collisionMask: 0 }), { tags: { water: true, level } });
        const y = level - 0.02;
        this.staticQuads.push({ q: [{ x: x0, y, z: z1 }, { x: x1, y, z: z1 }, { x: x1, y, z: z0 }, { x: x0, y, z: z0 }], n: { x: 0, y: 1, z: 0 }, mat: "water", opts: { tile: opts.tile || 6, alpha: opts.alpha || 0.78, noShadow: true, separate: true } });
        // the underside, seen from below when swimming (same sheet, facing down)
        this.staticQuads.push({ q: [{ x: x0, y, z: z0 }, { x: x1, y, z: z0 }, { x: x1, y, z: z1 }, { x: x0, y, z: z1 }], n: { x: 0, y: -1, z: 0 }, mat: "water", opts: { tile: opts.tile || 6, alpha: opts.alpha || 0.78, noShadow: true, separate: true } });
    }

    // Looks only (no collision): any quads in world space.
    decorQuads(quads, opts = {}) { for (const f of quads) this.staticQuads.push({ ...f, opts: { ...opts, ...(f.opts || {}) } }); }

    _place(name, c, quads, opts) {
        if (opts.mover || opts.dynamic || opts.breakable) { this.moving.push({ name, object: this.objects[name], quads, opts }); return; }
        const cy = Math.cos(opts.rotY || 0), sy = Math.sin(opts.rotY || 0);
        const rot = (p) => ({ x: p.x * cy + p.z * sy, y: p.y, z: -p.x * sy + p.z * cy });
        for (const f of quads) {
            const q = f.q.map((p) => { const r = rot(p); return { x: r.x + c.x, y: r.y + c.y, z: r.z + c.z }; });
            this.staticQuads.push({ ...f, q, n: rot(f.n), opts });
        }
    }

    // ---- triangles ----
    _triangles(list, layers, local) {
        const out = [];
        for (const f of list) {
            const L = layers[f.mat]; if (!L) continue;
            const o = f.opts || {}, tile = o.tile || 2, n = KeepKit.norm(f.n);
            const u = KeepKit.uAxisFor(n), v = KeepKit.cross(u, n);               // v runs DOWN the image
            const uv = (p, k) => {
                if (f.smooth && o.cylR) { const a = Math.atan2(p.z, p.x); return { u: a * o.cylR / tile, v: -p.y / tile }; }
                return { u: KeepKit.dot(p, u) / tile, v: KeepKit.dot(p, v) / tile };
            };
            const vn = (p, k) => {
                if (f.vn) return f.vn[k];
                if (f.smooth) { const l = Math.hypot(p.x, p.z) || 1; return { x: p.x / l, y: 0, z: p.z / l }; }
                return n;
            };
            const tan = (p) => f.smooth ? KeepKit.norm({ x: -p.z, y: 0, z: p.x }) : u;
            const mk = (ia, ib, ic) => {
                const A = f.q[ia], B = f.q[ib], C = f.q[ic];
                const gn = KeepKit.cross({ x: B.x - A.x, y: B.y - A.y, z: B.z - A.z }, { x: C.x - A.x, y: C.y - A.y, z: C.z - A.z });
                if (Math.hypot(gn.x, gn.y, gn.z) < 1e-9) return;
                let P3 = [[A, ia], [B, ib], [C, ic]];
                if (KeepKit.dot(gn, n) < 0) P3 = [P3[0], P3[2], P3[1]];
                const t = new Triangle(new Vector3(P3[0][0].x, P3[0][0].y, P3[0][0].z), new Vector3(P3[1][0].x, P3[1][0].y, P3[1][0].z), new Vector3(P3[2][0].x, P3[2][0].y, P3[2][0].z), o.tint || "#ffffff");
                t.uvs = P3.map(([p, k]) => uv(p, k));
                t.vertexNormals = P3.map(([p, k]) => { const q = vn(p, k); return new Vector3(q.x, q.y, q.z); });
                t.tangents = P3.map(([p]) => { const q = tan(p); return new Vector3(q.x, q.y, q.z); });
                t.material = { useTexture: true, textureIndex: L.albedo, normalMapIndex: L.normal, emissiveMapIndex: L.emissive };
                if (o.alpha !== undefined) t.alpha = o.alpha;
                out.push(t);
            };
            mk(0, 1, 2); mk(0, 2, 3);
        }
        return out;
    }

    _render(name, tris, set, opts = {}) {
        const r = new RenderableObject();
        r.name = name; r.triangles = tris; r.isStatic = true; r._textureSet = set; r._stableMeshId = "keep-" + name;
        if (opts.noShadow) r.castsShadow = false;
        if (opts.opacity !== undefined) r.alpha = opts.opacity;      // the whole mesh see-through (object alpha)
        this.renderObjects.push(r);
        return r;
    }

    // Paint the materials, then build every mesh. Static pieces: one batched mesh (plus a separate one for transparent water).
    async finish(gl) {
        const mats = await KeepPaint.build(gl);
        this.layers = mats.layers; this.textureSet = mats.textureSet;
        // pieces drawn apart from the batch: transparent water (`separate`) and see-through pieces (`opacity`: object alpha)
        const apart = (f) => f.opts && (f.opts.separate || f.opts.opacity !== undefined);
        const solid = this.staticQuads.filter((f) => !apart(f)), sep = this.staticQuads.filter(apart);
        // split the static batch by material so each draw stays a sensible size
        const byMat = new Map(); for (const f of solid) { const k = f.mat; if (!byMat.has(k)) byMat.set(k, []); byMat.get(k).push(f); }
        for (const [k, list] of byMat) this._render("static-" + k, this._triangles(list, this.layers), this.textureSet);
        const sepBy = new Map(); for (const f of sep) { const k = f.mat + "|" + (f.opts.opacity ?? ""); if (!sepBy.has(k)) sepBy.set(k, []); sepBy.get(k).push(f); }
        for (const [k, list] of sepBy) this._render("separate-" + k, this._triangles(list, this.layers), this.textureSet, { noShadow: !!list[0].opts.noShadow, opacity: list[0].opts.opacity });
        for (const m of this.moving) m.render = this._render("moving-" + m.name, this._triangles(m.quads.map((f) => ({ ...f, opts: f.opts || m.opts })), this.layers), this.textureSet);
        this.update();
        return this;
    }

    // Moving pieces follow their physics bodies.
    update() {
        const now = performance.now(), dt = Math.min(0.1, (now - (this._lastUpdate || now)) / 1000);
        this._lastUpdate = now;
        for (const m of this.moving) {
            if (!m.render) continue;
            const b = m.object.body;
            m.render.position = b.position;
            m.render.rotation = new Quaternion(b.rotation.x, b.rotation.y, b.rotation.z, b.rotation.w);
            // a piece taken out of the world (a smashed crate) fades out; when it's put back it fades in
            const inWorld = this.world.objects.has(m.object), a = m.render.alpha === undefined ? 1 : m.render.alpha;
            m.render.alpha = inWorld ? Math.min(1, a + dt / KeepKit.FADE_IN) : Math.max(0, a - dt / KeepKit.FADE_OUT);
            m.render._hidden = m.render.alpha <= 0;
        }
    }
    static get FADE_OUT() { return 0.25; }   // seconds for a smashed piece to fade away
    static get FADE_IN() { return 0.6; }     // ...and to fade back in when it returns
    // what to draw this frame (pieces that were smashed and fully faded out are skipped)
    visibleObjects() { return this.renderObjects.filter((r) => !r._hidden); }
}
