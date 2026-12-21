// actionengine/character/platformer/character/guy.js — the character, box-modelled by hand (meshbuilder.js): ONE welded body mesh + a separate cap.
//
// Built the way a modeller box-models a low-poly character: rings (edge loops) of vertices joined by quads. The torso is a
// 12-sided loft; the legs grow out of the torso's bottom ring (each leg takes half the ring plus a shared crotch vertex), the
// arms grow out of 8-vertex holes left in the torso's sides. Nothing is a separate shape, so the body is one watertight mesh.
//
// Because every quad is placed by hand we know exactly what it is:
//   * materials change only along edge loops (sleeve hem, collar, waist, jeans hem, shoe collar) — clean colour borders;
//   * the face texture is mapped planar onto the four front columns of the head between known rings, so the eyes land
//     where they are drawn (FACE below is shared with paint.js);
//   * bone weights are given per ring, not guessed from distances.
// Model space: metres, feet at y = 0, facing +z, +x = the character's LEFT, bound in a T-pose (see rig.js BONES).

class PlatformerGuy {
    // the face chart: planar u = 0.5 + x / W, v = 0.5 - (y - cy) / W   (paint.js draws the face in the same metres)
    static FACE = { cy: 1.12, W: 0.5 };          // in DRAFT space (see shape()): the face UVs use a vertex's draft position
    static HEAD = { cx: 0, cy: 1.12, cz: 0.02 };  // draft head centre

    // The rings below are drafted in one set of proportions; shape() moves every vertex to the character's final proportions
    // (rig.js BONES): head scaled by HEAD_SCALE about its centre and raised, the body stretched by piecewise-linear landmark
    // tables (longer legs, higher hips and shoulders), arms lengthened, hips narrowed. Topology, materials and face UVs are
    // unchanged by it, which keeps proportions a separate, cheap thing to edit.
    static HEAD_SCALE = 0.88;
    static HEAD_FINAL = { cy: 1.175, cz: 0.02 };
    static Y_MAP = [[0, 0], [0.07, 0.06], [0.166, 0.14], [0.324, 0.32], [0.45, 0.50], [0.50, 0.55], [0.534, 0.58], [0.64, 0.68], [0.78, 0.82], [0.885, 0.92], [0.95, 0.975], [1.0, 1.02]];
    static ARM_X_MAP = [[0.19, 0.175], [0.25, 0.245], [0.31, 0.32], [0.365, 0.385], [0.49, 0.53], [0.515, 0.555], [0.525, 0.565], [0.585, 0.625], [0.628, 0.665], [0.7, 0.74]];
    static ARM_RAISE = 0.04;
    static HIP_SCALE = 0.92;
    static lerpTable(t, v) {
        for (let i = 0; i < t.length - 1; i++) if (v <= t[i + 1][0] || i === t.length - 2) { const [a, A] = t[i], [b, B] = t[i + 1]; return A + (B - A) * (v - a) / (b - a); }
    }
    static shape(x, y, z, head) {
        const G = PlatformerGuy;
        if (head) { const s = G.HEAD_SCALE; return { x: x * s, y: G.HEAD_FINAL.cy + (y - G.HEAD.cy) * s, z: G.HEAD_FINAL.cz + (z - G.HEAD.cz) * s }; }
        if (Math.abs(x) > 0.2 && y > 0.6 && y < 0.95) return { x: Math.sign(x) * G.lerpTable(G.ARM_X_MAP, Math.abs(x)), y: y + G.ARM_RAISE, z };
        const hs = y <= 0.5 ? G.HIP_SCALE : y >= 0.62 ? 1 : G.HIP_SCALE + (y - 0.5) / 0.12 * (1 - G.HIP_SCALE);
        return { x: x * hs, y: G.lerpTable(G.Y_MAP, y), z };
    }

    // Our mesh -> engine Triangles: our bone names, our painted layers, the face chart on "face" quads (planar, from the
    // DRAFT position so the eyes land where paint.js draws them), triplanar elsewhere (the tiling cloth hides the seams).
    static triangles(M, rig, layers) {
        const G = PlatformerGuy, FACE = G.FACE;
        return M.toTriangles({
            boneIndex: (name) => rig.bi[name],
            material: (layer) => ({ useTexture: true, textureIndex: layers[layer].albedo, normalMapIndex: -1, emissiveMapIndex: -1 }),
            uv: (q) => (q.quadLayer === "face" ? { u: 0.5 + q.p.ox / FACE.W, v: 0.5 - (q.p.oy - FACE.cy) / FACE.W } : PlatformerMeshBuilder.triplanar(q.p, q.normal, 2.4)),
        });
    }

    static build(rig, layers) {
        const G = PlatformerGuy, M = new PlatformerMeshBuilder();
        M.shapeFn = G.shape;
        let headMode = false;                       // vertices made while true belong to the head
        const V = (x, y, z, w) => M.vert(x, y, z, w, headMode);
        const W = (...pairs) => { const o = []; for (let i = 0; i < pairs.length; i += 2) o.push([pairs[i], pairs[i + 1]]); return o; };

        // horizontal ring of n vertices: i = 0 at the front (+z), increasing toward +x (the left side)
        const ring = (n, cy, rx, rz, cz, w, cx = 0, tweak) => {
            const r = [];
            for (let i = 0; i < n; i++) {
                const t = i / n * Math.PI * 2;
                const p = { x: cx + rx * Math.sin(t), y: cy, z: cz + rz * Math.cos(t) };
                if (tweak) tweak(i, p, t);
                r.push(V(p.x, p.y, p.z, w));
            }
            return r;
        };
        // ring around the x axis (arms in the T-pose): 8 vertices in the y-z plane
        const xring = (x, cy, ry, rz, cz, w) => {
            const r = [];
            for (let i = 0; i < 8; i++) { const t = i / 8 * Math.PI * 2; r.push(V(x, cy + ry * Math.sin(t), cz + rz * Math.cos(t), w)); }
            return r;
        };

        // ---------------- torso (12 around) ----------------
        const T0 = ring(12, 0.50, 0.19, 0.13, 0, W("root", 1));
        const T1 = ring(12, 0.58, 0.178, 0.122, 0, W("root", 0.5, "spine", 0.5));              // waist: jeans | shirt
        const T2 = ring(12, 0.65, 0.18, 0.124, 0, W("spine", 1));
        const T3 = ring(12, 0.70, 0.188, 0.128, 0, W("spine", 0.3, "chest", 0.7));             // armpits
        const Tm = ring(12, 0.765, 0.198, 0.128, 0, W("chest", 1));
        const T4 = ring(12, 0.83, 0.172, 0.112, 0, W("chest", 1));                             // shoulder tops
        const T5 = ring(12, 0.885, 0.078, 0.07, -0.005, W("chest", 0.4, "neck", 0.6));         // collar
        // the arm sockets: quads between T3-Tm-T4 at columns 2..4 (left) and 8..10 (right) are left open
        for (const s of [[2, 3, 4], [8, 9, 10]]) for (const R of [T3, Tm, T4]) for (const i of s) {
            const v = M.v[R[i]];
            v.w = R === T3 ? W("chest", 0.7, i === s[1] ? (s[0] === 2 ? "clavL" : "clavR") : "spine", 0.3) : W("chest", 0.6, s[0] === 2 ? "clavL" : "clavR", 0.4);
        }
        const skip = new Set(["L2", "L3", "R8", "R9"]);
        M.loft(T0, T1, "denim");
        M.loft(T1, T2, "cloth"); M.loft(T2, T3, "cloth");
        M.loft(T3, Tm, "cloth", (j) => !(j === 2 || j === 3 || j === 8 || j === 9));
        M.loft(Tm, T4, "cloth", (j) => !(j === 2 || j === 3 || j === 8 || j === 9));
        M.loft(T4, T5, "cloth");
        void skip;

        // ---------------- head (12 around) ----------------
        const hc = G.HEAD, head = W("head", 1);
        headMode = false;
        const H0 = ring(12, 0.95, 0.088, 0.084, 0.0, W("neck", 0.4, "head", 0.6));
        headMode = true;
        const H1 = ring(12, 0.99, 0.19, 0.175, hc.cz, head, 0, (i, p) => { if (i === 0 || i === 1 || i === 11) p.z += 0.025; });   // chin
        const H2 = ring(12, 1.045, 0.218, 0.207, hc.cz, head);
        const H3 = ring(12, 1.10, 0.226, 0.214, hc.cz, head, 0, (i, p) => {
            if (i === 0) p.z += 0.034;                                                       // nose (below the eyes)
            if (i === 3 || i === 9) p.x += Math.sign(p.x) * 0.022;                           // ears
        });
        const H4 = ring(12, 1.17, 0.226, 0.222, hc.cz, head, 0, (i, p) => { if (i === 3 || i === 9) p.x += Math.sign(p.x) * 0.018; });
        const H5 = ring(12, 1.24, 0.214, 0.212, hc.cz, head);
        const H6 = ring(12, 1.31, 0.182, 0.184, hc.cz, head);
        const H7 = ring(12, 1.37, 0.12, 0.118, hc.cz, head);
        const Htop = V(0, 1.395, hc.cz, head);
        headMode = false;
        M.loft(T5, H0, "skin"); M.loft(H0, H1, "skin");
        const front = (j) => j === 10 || j === 11 || j === 0 || j === 1;                     // the four front columns (-60..+60 deg)
        const hairCols = (j) => j >= 3 && j <= 8;                                            // sides and back
        const faceRow = (j) => front(j) ? "face" : "skin";
        const f12 = M.f.length;
        M.loft(H1, H2, (j) => front(j) ? "face" : (j === 5 || j === 6 ? "hair" : "skin"));       // nape
        const f23 = M.f.length;
        M.loft(H2, H3, (j) => front(j) ? "face" : (j >= 4 && j <= 7 ? "hair" : "skin"));
        // the hairline's stair corners: split those quads on the diagonal, hair above it, skin below (a sloped fade, not steps).
        // A quad is [A[j], A[j+1], B[j+1], B[j]] (A the lower ring); hair lies toward the next column (+1) or the previous (-1).
        const slope = (fi, toward) => {
            const [a, b, c, d] = M.f[fi].ids;
            M.f[fi].split = toward > 0 ? { tris: [[b, c, d], [a, b, d]], layers: ["hair", "skin"] } : { tris: [[a, c, d], [a, b, c]], layers: ["hair", "skin"] };
        };
        slope(f12 + 4, 1); slope(f12 + 7, -1); slope(f23 + 3, 1); slope(f23 + 8, -1);
        M.loft(H3, H4, (j) => front(j) ? "face" : (j >= 3 && j <= 8 ? "hair" : "skin"));
        void faceRow;
        M.loft(H4, H5, (j) => front(j) ? "face" : hairCols(j) ? "hair" : "skin");
        M.loft(H5, H6, "hair"); M.loft(H6, H7, "hair");
        M.fanCap(H7, Htop, "hair");

        // ---------------- legs (8 around), grown from the torso's bottom ring + a crotch vertex ----------------
        const C = V(0, 0.45, 0, W("root", 1));
        for (const side of [1, -1]) {
            const k = side > 0 ? "L" : "R", cx = 0.122 * side, cz = -0.02;
            const top = side > 0 ? [0, 1, 2, 3, 4, 5, 6].map((i) => T0[i]).concat([C]) : [6, 7, 8, 9, 10, 11, 0].map((i) => T0[i]).concat([C]);
            const lr = (cy, rx, rz, zc, w) => ring(8, cy, rx, rz, zc, w, cx);
            const L1 = lr(0.43, 0.104, 0.108, cz, W("thigh" + k, 0.8, "root", 0.2));
            const L3 = lr(0.30, 0.086, 0.09, cz + 0.005, W("thigh" + k, 0.5, "shin" + k, 0.5));    // knee
            const L5 = lr(0.17, 0.09, 0.094, cz, W("shin" + k, 1));                                // jeans hem
            const S0 = lr(0.162, 0.07, 0.074, cz, W("shin" + k, 0.4, "foot" + k, 0.6));            // shoe collar
            const S1 = lr(0.11, 0.08, 0.11, cz + 0.03, W("foot" + k, 1));
            const S2 = lr(0.05, 0.086, 0.145, cz + 0.05, W("foot" + k, 1));
            const S3 = lr(0.0, 0.086, 0.15, cz + 0.05, W("foot" + k, 1));
            for (const R of [S2, S3]) for (const id of R) if (M.v[id].z > 0.08) M.v[id].w = W("toe" + k, 1);
            M.loft(top, L1, "denim"); M.loft(L1, L3, "denim"); M.loft(L3, L5, "denim"); M.loft(L5, S0, "denim");
            M.loft(S0, S1, "leather"); M.loft(S1, S2, "leather"); M.loft(S2, S3, "glove");
            M.cap8(S3, "glove");
        }

        // ---------------- arms (8 around, along x in the T-pose), grown from the side sockets ----------------
        for (const side of [1, -1]) {
            const k = side > 0 ? "L" : "R", s = side > 0 ? [2, 3, 4] : [10, 9, 8], cy = 0.77, cz = -0.02;
            const hole = [T3[s[0]], T3[s[1]], T3[s[2]], Tm[s[2]], T4[s[2]], T4[s[1]], T4[s[0]], Tm[s[0]]];
            const xr = (x, ry, rz, w) => xring(x * side, cy, ry, rz, cz, w);
            const A1 = xr(0.25, 0.06, 0.062, W("arm" + k, 0.7, "clav" + k, 0.3));
            const A2 = xr(0.31, 0.064, 0.064, W("arm" + k, 1));                                  // sleeve hem
            const A2s = xr(0.312, 0.046, 0.046, W("arm" + k, 1));
            const A3 = xr(0.365, 0.043, 0.043, W("arm" + k, 0.5, "fore" + k, 0.5));              // elbow
            const A5 = xr(0.49, 0.035, 0.037, W("fore" + k, 0.5, "hand" + k, 0.5));              // wrist
            const F1 = xr(0.525, 0.046, 0.052, W("hand" + k, 1));
            const F2 = xr(0.585, 0.05, 0.056, W("hand" + k, 1));
            const F3 = xr(0.628, 0.034, 0.04, W("hand" + k, 1));
            M.loft(hole, A1, "cloth"); M.loft(A1, A2, "cloth"); M.loft(A2, A2s, "cloth");
            M.loft(A2s, A3, "skin"); M.loft(A3, A5, "skin"); M.loft(A5, F1, "skin"); M.loft(F1, F2, "skin"); M.loft(F2, F3, "skin");
            M.cap8(F3, "skin");
        }

        M.orient();
        const body = G.triangles(M, rig, layers);

        // ---------------- cap: its own mesh. The dome is the head's top rings pushed out from the head centre, so it can
        // never cut into the head; the rim rides at H5 in front and drops toward H4 at the back. ----------------
        const K = new PlatformerMeshBuilder(), capW = W("head", 1), S = 1.075, hcF = { cx: 0, cy: G.HEAD_FINAL.cy, cz: G.HEAD_FINAL.cz };
        const out = (id, dy = 0) => { const p = M.v[id]; return K.vert(hcF.cx + (p.x - hcF.cx) * S, hcF.cy + (p.y + dy - hcF.cy) * S, hcF.cz + (p.z - hcF.cz) * S, capW); };
        const rim = H5.map((id, i) => {
            const back = (1 - Math.cos(i / 12 * Math.PI * 2)) / 2;                              // 0 front .. 1 back
            const a = M.v[id], b = M.v[H4[i]], t = back * 0.75;
            const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t };
            return K.vert(hcF.cx + (p.x - hcF.cx) * S, hcF.cy + (p.y - hcF.cy) * S, hcF.cz + (p.z - hcF.cz) * S, capW);
        });
        const C6 = H6.map((id) => out(id)), C7 = H7.map((id) => out(id)), Ct = out(Htop);
        const hint = (f) => { const c = f.c; return { x: c.x - hcF.cx, y: c.y - hcF.cy + 0.05, z: c.z - hcF.cz }; };
        K.loft(rim, C6, "capcloth"); K.loft(C6, C7, "capcloth"); K.fanCap(C7, Ct, "capcloth");
        // brim: a thick plate out of the three front rim vertices (-30..+30 deg)
        // its sides root a little further round the rim than the -30/+30 deg vertices: BW of the way on toward -60/+60 deg
        // (a point on the rim's straight edge, so it still sits on the cap)
        const BW = 0.35, rimAt = (i, j) => { const a = K.v[rim[i]], b = K.v[rim[j]]; return K.vert(a.x + (b.x - a.x) * BW, a.y + (b.y - a.y) * BW, a.z + (b.z - a.z) * BW, capW); };
        const bi = [11, 0, 1], topIn = [rimAt(11, 10), rim[0], rimAt(1, 2)];
        const topOut = [], botIn = [], botOut = [];
        for (let k = 0; k < 3; k++) {
            // the bill sticks STRAIGHT forward (its sides parallel seen from above), the middle a little longer: a rounded front
            const i = bi[k], p = K.v[topIn[k]], t = Math.atan2(p.x - hcF.cx, p.z - hcF.cz), zEnd = K.v[rim[0]].z + (i === 0 ? 0.17 : 0.145);
            const dx = Math.sin(t), dz = Math.cos(t), drop = i === 0 ? 0.012 : 0.008;
            topOut.push(K.vert(p.x, p.y - drop, zEnd, capW));
            botIn.push(K.vert(p.x - dx * 0.01, p.y - 0.016, p.z - dz * 0.01, capW));
            botOut.push(K.vert(p.x, p.y - drop - 0.016, zEnd, capW));
        }
        const strip = (A, B, layer, up) => { for (let j = 0; j < A.length - 1; j++) K.quad([A[j], A[j + 1], B[j + 1], B[j]], layer, up); };
        strip(topIn, topOut, "capcloth", (f) => ({ x: 0, y: 1, z: 0.2 }));
        strip(botIn, botOut, "capcloth", (f) => ({ x: 0, y: -1, z: 0 }));
        strip(topOut, botOut, "capcloth", (f) => { const c = f.c; return { x: c.x - hcF.cx, y: 0, z: c.z - hcF.cz }; });
        for (const e of [0, 2]) K.quad([topIn[e], topOut[e], botOut[e], botIn[e]], "capcloth", (f) => ({ x: e ? 1 : -1, y: 0, z: 0 }));
        K.orientByHint(hint);
        const cap = G.triangles(K, rig, layers);
        return { body, cap };
    }
}
