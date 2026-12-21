// demos/platformer/keep_level.js — EMBER KEEP: a ruined fortress on a sea island at dusk.
//
//   THE COVE (south)      sand beach into the sea (swim), slippery wet rocks, a water wheel whose paddles carry you up
//   THE GATE ROAD         cobble ramps and a stair flight from the beach up to the keep gate; braziers at the gate
//   THE COURTYARD         walled, cobbled; a well, crates to push and smash, a training dummy, a turning cog platform
//   THE FORGE (west)      a lava pit crossed on stepping stones under a sweeping iron arm or on a conveyor; a stamping press,
//                         a wall crusher, a bellows that throws you onto the wall walk
//   THE SCAFFOLD (east)   timber platforms, a wall-kick chimney, an iron lift up to the wall walk
//   THE GREAT TOWER       climbed by its stone ledges to the beacon on top
//
// Everything is built with KeepKit (invisible physics + textured meshes). Heights follow the character: a jump reaches ~2.6 m,
// ledges can be grabbed up to ~4.4 m above where you jump from, steps up to 0.35 m are walked.

class KeepLevel {
    static build(world, movers) {
        const kit = new KeepKit(world, movers);
        const P = (x, y, z) => ({ x, y, z }), S = (w, h, d) => ({ w, h, d });
        const A = KeepArch;
        const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
        const FLOOR = 7.2, TOWN_Y = 7.4, HOLLOW = { x: 12, z: -102 };                                                       // courtyard level

        // ---------------- the island ----------------
        const islandBase = (x, z) => {
            const d = Math.hypot(x / (x < 0 ? 140 : 118), (z + 20) / (z < 0 ? 125 : 66));
            let h = -8 + 15.5 * ss(1.0, 0.58, d);                                // plateau ~7.5, sea floor ~-8
            if (z > 2) h = Math.min(h, 6.0 - (z - 2) * 0.2);                     // the beach slopes south into the sea
            h += 2.2 * Math.sin(x * 0.045 + 1) * Math.cos(z * 0.05) * ss(40, 70, Math.hypot(x, z + 14));   // rolling country away from the keep
            h += 0.45 * Math.sin(x * 0.21) * Math.cos(z * 0.17) + 0.25 * Math.sin(x * 0.53 + z * 0.31);
            // under the keep (and its gate road) the ground sits below the built floors, so it never pokes through them
            const inKeep = x > -23 && x < 23 && z > -33 && z < 4, onRoad = Math.abs(x) < 5 && z >= 4 && z < 46;
            if (inKeep) h = Math.min(h, FLOOR - 0.6);
            if (x > -17 && x < -7 && z > -23 && z < -13) h = Math.min(h, FLOOR - 3);   // under the lava pit
            if (onRoad) h = Math.min(h, 0.2 + (46 - z) * 0.08);
            { const dH = Math.hypot(x - HOLLOW.x, z - HOLLOW.z); if (dH < 40) {                               // the forest hollow: a basin, a creek, a pond
                const cz = HOLLOW.z + 7 * Math.sin((x - HOLLOW.x) / 8), creek = Math.abs(z - cz) < 3.5 && dH < 30 ? 1 : 0;
                h = h + (1.4 + 0.3 * Math.sin(x * 0.4) * Math.cos(z * 0.3) - h) * ss(38, 24, dH);
                if (creek || dH < 7) h = Math.min(h, -0.8);
            } }
            { const dI = Math.hypot(x + 104, z - 40); if (dI < 14) h = Math.max(h, -8 + 17 * ss(13, 7, dI)); }   // the lighthouse islet
            { const ox = Math.max(20 - x, x - 99, 0), oz = Math.max(-60 - z, z - 2, 0), o = Math.hypot(ox, oz); if (o < 10 && !inKeep) h = h + (TOWN_Y - 0.05 - h) * ss(10, 0, o); }   // the town's level ground
            return Math.max(-9, h);
        };
        const island = islandBase;
        // ---------------- the mountain massif (far NW): a heightfield sculpted by hand-written rules ----------------
        // A craggy peak with a road winding four times round it. A deep gorge splits its west face: a stream cascades down it to
        // the sea, and every tier of the road crosses it on a rope bridge. Rock arches span the road (real overhangs), one stretch
        // collapsed (jump it), one crumbled to a shelf (creep along it). A ruined watchtower and a beacon crown the summit.
        const TAU = Math.PI * 2;
        const MT = { cx: -98, cz: -104, R: 62, H: 80, x0: -171, x1: -36, z0: -177, z1: -39, th0: 0.81, pitch: 14.5, w: 4.6, y0: 2.0, top: 62,
            gTh: 0.81 + 2.35, gHalf: 8 };
        MT.phiMax = (MT.top - MT.y0) / MT.pitch * TAU;
        const inMt = (x, z) => x > MT.x0 && x < MT.x1 && z > MT.z0 && z < MT.z1;
        const mtR = (th) => MT.R * (1 + 0.11 * Math.sin(th * 3 + 0.7) + 0.06 * Math.sin(th * 7 + 2.1) + 0.03 * Math.sin(th * 13));
        const crag = (r, th) => 1.6 * Math.max(0, Math.sin(th * 17 + r * 0.25)) ** 3 + 0.9 * Math.sin(th * 23 - r * 0.4) * Math.sin(r * 0.9);
        const mtNatural = (r, th) => {
            const R = mtR(th), u = Math.max(0, 1 - r / R);
            if (u <= 0) return -(r - R) * 1.4;
            return MT.H * Math.pow(u, 1.55) + 0.25 * crag(r, th) * Math.min(1, u * 5);
        };
        const angDiff = (a, b) => { let d = (a - b) % TAU; if (d > Math.PI) d -= TAU; if (d < -Math.PI) d += TAU; return d; };
        const gorge = (r, th) => Math.abs(angDiff(th, MT.gTh)) * r - MT.gHalf * (0.6 + 0.4 * r / MT.R);   // < 0 inside the gorge
        const gorgeFloor = (r) => Math.max(-3, Math.min(MT.top - 12, mtNatural(r, MT.gTh) * 0.45 - 4));
        const mtRoad = (phi) => {
            const th = MT.th0 + phi, y = MT.y0 + phi / TAU * MT.pitch, turn = phi / TAU;
            const r = mtR(th) * (1 - Math.pow(Math.max(0, y - 0.6) / MT.H, 1 / 1.55)) - 0.6;
            let w = MT.w;
            if (turn > 1.55 && turn < 1.66) w = 2.2;                            // the crumbled shelf
            const gap = turn > 0.62 && turn < 0.635;                            // the collapse
            return { y, r, w, gap, th };
        };
        const mountain = (x, z, base) => {
            const dx = x - MT.cx, dz = z - MT.cz, r = Math.hypot(dx, dz), th = Math.atan2(dz, dx);
            let h = Math.max(base, mtNatural(r, th));
            if (r < 9) h = Math.min(h, MT.top + 0.2 * Math.sin(x * 1.3) * Math.cos(z * 1.1));
            const rel = ((th - MT.th0) % TAU + TAU) % TAU, g = gorge(r, th);
            let road = null;
            for (let k = 0; k < 5; k++) {
                const phi = rel + k * TAU; if (phi > MT.phiMax) break;
                const R = mtRoad(phi), d = r - R.r;
                if (d > R.w / 2) h = Math.max(h, R.y - 2.2 * (d - R.w / 2) - 0.25);
            }
            if (g < 0 && r > 7) h = Math.min(h, gorgeFloor(r) + 0.8 * Math.sin(r * 0.8) - Math.min(3, -g * 0.5));   // the gorge
            else if (g < 1.2 && r > 7) h = Math.min(h, gorgeFloor(r) + g * 12);   // sheer walls
            for (let k = 0; k < 5; k++) {
                const phi = rel + k * TAU; if (phi > MT.phiMax) break;
                const R = mtRoad(phi), d = r - R.r;
                if (Math.abs(d) <= R.w / 2 && g > 0.3) { h = R.gap ? R.y - 10 : R.y - 0.12 * (d / (R.w / 2)) ** 2 ; road = R; }
            }
            mountain.lastRoad = road; mountain.lastGorge = g < 0 && r > 7;
            return h;
        };
        const mtGround = (x, z) => mountain(x, z, islandBase(x, z));
        kit.debugRoad = { mtRoad, MT };
        kit.terrain("mountain", MT.x0, MT.z0, MT.x1, MT.z1, 1.5, mtGround, (x, y, z, slope) => {
            mountain(x, z, -99);
            if (mountain.lastGorge) return slope > 30 ? "rock" : "slate";
            if (mountain.lastRoad && !mountain.lastRoad.gap && slope < 30) return "dirt";
            return slope > 36 ? "rock" : y > 44 ? "slate" : y < 1.6 ? "sand" : "grass";
        }, { tile: 3.5 });

        {   const R = KeepModels.rng(4242), M = KeepModels;
            const at = (phi, dr = 0) => { const q = mtRoad(phi), rr = q.r + dr; return { x: MT.cx + Math.cos(q.th) * rr, y: q.y, z: MT.cz + Math.sin(q.th) * rr, q }; };
            const gorgeAt = (phi) => { const q = mtRoad(phi); return gorge(q.r, q.th) < 0.6; };
            // boulders on the road's outer lip
            let n = 0;
            for (let phi = 0.3; phi < MT.phiMax - 0.2; phi += (0.22 + R() * 0.2) * 40 / mtRoad(phi).r) {
                const q = mtRoad(phi); if (q.gap || q.w < 3 || gorgeAt(phi) || gorgeAt(phi + 0.05) || gorgeAt(phi - 0.05)) continue;
                if (mtRoad(phi + 0.03).gap || mtRoad(phi - 0.03).gap) continue;
                const p = at(phi, q.w / 2 - 0.1), s = 0.4 + R() * 0.55;
                kit.model("mtRock" + n++, P(p.x, p.y + s * 0.15, p.z), M.rock(s, 900 + n, { sy: 0.55 + R() * 0.3 }), { tile: 1.5, rotY: R() * 6 });
            }
            // rope bridges: wherever a tier of the road meets the gorge
            const relG = ((MT.gTh - MT.th0) % TAU + TAU) % TAU;
            for (let k = 0; k < 5; k++) {
                const pc = relG + k * TAU; if (pc > MT.phiMax) break;
                let a = pc, b = pc; while (gorgeAt(a)) a -= 0.004; while (gorgeAt(b)) b += 0.004;
                a -= 0.012; b += 0.012;
                const A0 = at(a), B0 = at(b), len = Math.hypot(B0.x - A0.x, B0.z - A0.z), N = Math.ceil(len / 0.55), sag = 0.05 * len;
                const ux = (B0.x - A0.x) / len, uz = (B0.z - A0.z) / len, sx = -uz, sz = ux, yAt = (t) => A0.y + (B0.y - A0.y) * t - sag * 4 * t * (1 - t);
                const faces = [], cx = (A0.x + B0.x) / 2, cy = (A0.y + B0.y) / 2, cz = (A0.z + B0.z) / 2, L = (x, y, z) => M.v(x - cx, y - cy, z - cz);
                for (let i = 0; i < N; i++) {
                    const t = (i + 0.5) / N, x = A0.x + (B0.x - A0.x) * t, z = A0.z + (B0.z - A0.z) * t, y = yAt(t), half = 1.15 + (R() - 0.5) * 0.12;
                    const tilt = (yAt(t + 0.5 / N) - yAt(t - 0.5 / N)) / 2;
                    for (const f of M.beam(L(x - sx * half, y - tilt * 0.5, z - sz * half), L(x + sx * half, y + tilt * 0.5 - 0.0, z + sz * half), 0.42, 0.08, "planks")) faces.push(f);
                }
                for (const side of [-1, 1]) for (const hgt of [0.08, 1.0]) {     // ropes: two each side (the low one carries the planks)
                    const pts = []; for (let i = 0; i <= 12; i++) { const t = i / 12; pts.push(L(A0.x + (B0.x - A0.x) * t + sx * side * 1.25, yAt(t) + hgt - (hgt > 0.5 ? -sag * 0.6 * 4 * t * (1 - t) : 0), A0.z + (B0.z - A0.z) * t + sz * side * 1.25)); }
                    for (let i = 0; i < 12; i++) for (const f of M.beam(pts[i], pts[i + 1], 0.07, 0.07, "bark")) faces.push(hgt > 0.5 ? { ...f, ghost: false } : f);
                    for (let i = 1; i < 12; i += 2) for (const f of M.beam(pts[i], M.v(pts[i].x, pts[i].y - (hgt > 0.5 ? 0.92 : 0), pts[i].z), 0.04, 0.04, "bark")) if (hgt > 0.5) faces.push({ ...f, ghost: true });
                }
                for (const E of [A0, B0]) for (const side of [-1, 1]) {   // anchor posts
                    const bx = E.x + sx * side * 1.35, bz = E.z + sz * side * 1.35;
                    for (const f of M.move(M.frustum(0.14, 0.12, -0.6, 1.4, 7, "bark", { top: true }), bx - cx, E.y - cy, bz - cz)) faces.push(f);
                }
                kit.model("mtBridge" + k, P(cx, cy, cz), faces, { tile: 1.2 });
                (kit.debugBridges = kit.debugBridges || []).push({ a: { x: A0.x, y: A0.y, z: A0.z }, b: { x: B0.x, y: B0.y, z: B0.z } });
            }
            // rock arches over the road: real overhangs, boulders stacked into a span
            for (const phi of [1.9, 5.6, 9.6, 13.3, 17.5]) {
                if (phi > MT.phiMax - 0.3 || gorgeAt(phi)) continue;
                const q = mtRoad(phi), faces = [], c = at(phi), ox = Math.cos(q.th), oz = Math.sin(q.th);
                for (let i = 0; i <= 8; i++) {
                    const a = Math.PI * i / 8, rr = -Math.cos(a) * (q.w / 2 + 0.9), up = Math.sin(a) * 4.6 + 0.2, s = 0.95 + R() * 0.45 + (i === 0 || i === 8 ? 0.4 : 0);
                    for (const f of M.move(M.rock(s, 3000 + i + phi * 31, { sy: 0.8 }), ox * rr, up, oz * rr, R() * 6)) faces.push(f);
                }
                kit.model("mtArch" + phi, P(c.x, c.y, c.z), faces, { tile: 1.6 });
            }
            // the cascade: a ribbon of water down the gorge floor, into a pool at the sea
            const fall = [];
            for (let r = 9; r < mtR(MT.gTh) + 4; r += 1.5) {
                const r2 = r + 1.5, w = 1.2 + r * 0.04, ux = Math.cos(MT.gTh), uz = Math.sin(MT.gTh), sx = -uz, sz = ux;
                const y1 = mtGround(MT.cx + ux * r, MT.cz + uz * r) + 0.12, y2 = mtGround(MT.cx + ux * r2, MT.cz + uz * r2) + 0.12;
                if (y1 < 0.05 && y2 < 0.05) break;
                const p = (rr, s, y) => ({ x: MT.cx + ux * rr + sx * s, y, z: MT.cz + uz * rr + sz * s });
                fall.push({ q: [p(r, -w, y1), p(r, w, y1), p(r2, w, y2), p(r2, -w, y2)], n: { x: 0, y: 1, z: 0 }, mat: "water", opts: { tile: 3, alpha: 0.7, noShadow: true, separate: true } });
            }
            kit.decorQuads(fall);
            // pines on the lower slopes
            let pines = 0;
            for (let k = 0; k < 1500 && pines < 60; k++) {
                const th = R() * TAU, r = 20 + R() * 40, x = MT.cx + Math.cos(th) * r, z = MT.cz + Math.sin(th) * r;
                if (!inMt(x, z)) continue;
                const y = mtGround(x, z); mountain(x, z, -99); if (mountain.lastRoad || mountain.lastGorge || y < 2.5) continue;
                const sl = Math.hypot(mtGround(x + 0.6, z) - mtGround(x - 0.6, z), mtGround(x, z + 0.6) - mtGround(x, z - 0.6)) / 1.2;
                if (sl > 0.8) continue;
                kit.pine("mtPine" + pines, x, y - 0.2, z, 4.5 + R() * 4, 500 + pines, R() * 6); pines++;
            }
            kit.model("mtTower", P(MT.cx + 2, MT.top - 0.3, MT.cz - 2), A.tower(2.6, 9, { segs: 14 }), { tile: 2.5 });
            kit.model("mtBeacon", P(MT.cx - 4, MT.top, MT.cz + 3.5), A.brazier(1.4), { tile: 1 });
        }

        kit.terrain("island", -174, -177, 150, 120, 3, (x, z) => (inMt(x, z) ? -9.5 : island(x, z)), (x, y, z, slope) => {
            // rock only on real cliffs: judged over ~8 m (wideSlope), so a single steep 3 m cell in a lawn stays grass
            const w = 4, wideSlope = Math.atan(Math.hypot(island(x + w, z) - island(x - w, z), island(x, z + w) - island(x, z - w)) / (2 * w)) * 180 / Math.PI;
            const cliff = slope > 32 && wideSlope > 30;
            return Math.hypot(x - HOLLOW.x, z - HOLLOW.z) < 38 && y > 0.2 ? (cliff && slope > 34 ? "rock" : "grass") : y < 1.1 && slope < 30 ? "sand" : cliff ? "rock" : y < 2 ? "sand" : "grass";
        }, { tile: 4 });
        kit.box("seaFloor", P(0, -10.5, 0), S(400, 1, 400), "sand", { tile: 6 });

        // ---------------- the rim: steep hills ringing the world, out past the sea ----------------
        // The sea doesn't just stop: a ring of tall, steep grassy hills closes the world in, a
        // bowl of hills. They rise out of the sea floor ~15 m past the island's ground mesh, cover the sea's edge, and stay
        // high on their far side so nothing beyond is ever seen. Four strips around the island's grid; seams sit under water.
        {
            const IN = { x0: -188, x1: 164, z0: -191, z1: 135 };           // where the rise starts (the island grid is -174..150, -177..120)
            const rim = (x, z) => {
                const dx = Math.max(IN.x0 - x, x - IN.x1, 0), dz = Math.max(IN.z0 - z, z - IN.z1, 0);
                const wob = 9 * Math.sin(x * 0.041 + z * 0.013) + 6 * Math.cos(z * 0.057 - x * 0.021) + 3 * Math.sin((x + z) * 0.11);
                const o = Math.hypot(dx, dz) + (dx || dz ? wob : 0);       // distance out past the start line, wobbled so the foot isn't a ruler line
                const lift = ss(0, 46, o);                                  // steep: ~40 m over ~45 m
                const crest = 30 + 9 * Math.sin(x * 0.027 + 0.7) * Math.cos(z * 0.031) + 5 * Math.sin(x * 0.071 - z * 0.053);   // an uneven skyline
                const knobs = 2.5 * Math.sin(x * 0.19) * Math.cos(z * 0.23) * lift;
                return -9.5 + (crest + 9.5) * lift + knobs;
            };
            const mat = () => "grass";                                  // all grass (only these hills: the island picks its own)
            // coarse: 13 m cells (big shapes, few triangles). Every strip edge is on the same 13 m lattice, so the seams line up.
            const E = 260, G = 13;
            kit.terrain("rimN", -E, -E, E, -182, G, rim, mat, { tile: 24 });
            kit.terrain("rimS", -E, 130, E, E, G, rim, mat, { tile: 24 });
            kit.terrain("rimW", -E, -182, -169, 130, G, rim, mat, { tile: 24 });
            kit.terrain("rimE", 156, -182, E, 130, G, rim, mat, { tile: 24 });
        }
        kit.water("sea", -200, -200, 200, 200, 0, 12, { tile: 8 });

        // ---------------- the gate road (beach -> gate) ----------------
        kit.ramp("road1", -3, 30, 3, 44, -1.5, 0.4, 2.0, "cobble", { rise: "-z", tile: 2 });
        kit.box("road1Base", P(0, -0.6, 37), S(6, 1.8, 14), "stone", { visible: false });
        kit.box("landing1", P(0, 0.75, 29), S(6, 2.5, 2), "stone", { top: "cobble" });
        for (let i = 0; i < 8; i++) { const top = 2.0 + 0.3 * (i + 1); kit.box("stair" + i, P(0, (top - 0.4) / 2, 27.5 - i), S(6, top + 0.4, 1), "stone", { top: "cobble", tile: 2 }); }   // 0.3 m steps, 2.0 -> 4.4
        kit.box("landing2", P(0, 2.2, 17), S(6, 4.4, 6), "stone", { top: "cobble" });
        kit.ramp("road2", -3, 2, 3, 14, 0, 4.4, FLOOR, "cobble", { rise: "-z", tile: 2 });
        // road cheek walls with capstones
        for (const sx of [-1, 1]) {
            kit.box("parapetA" + sx, P(sx * 3.3, 3.0, 8), S(0.6, 6.0, 12), "stone", { bevel: 0.08 });
            kit.box("capA" + sx, P(sx * 3.3, 6.06, 8), S(0.78, 0.16, 12.1), "stone", { bevel: 0.05 });
            kit.box("parapetB" + sx, P(sx * 3.3, 3.2, 17), S(0.6, 3.6, 6), "stone", { bevel: 0.08 });
            kit.box("capB" + sx, P(sx * 3.3, 5.06, 17), S(0.78, 0.16, 6.1), "stone", { bevel: 0.05 });
        }

        // ---------------- the keep: foundation, courtyard, walls, towers ----------------
        const X0 = -20, X1 = 20, Z0 = -30, Z1 = 2, WT = 1.4, WALL_TOP = 15.2, WB = FLOOR - 4, WH = WALL_TOP - WB;
        // courtyard floor in pieces, leaving the forge's lava pit open (x -16..-8, z -22..-14)
        const floor = (name, x0, z0, x1, z1) => kit.box(name, P((x0 + x1) / 2, FLOOR - 2.1, (z0 + z1) / 2), S(x1 - x0, 4.2, z1 - z0), "stone", { top: "cobble", tile: 2.5, bevel: 0 });
        floor("floorS", X0, -14, X1, Z1); floor("floorN", X0, Z0, X1, -22); floor("floorW", X0, -22, -16, -14); floor("floorE", -8, -22, X1, -14);
        // curtain walls: battered plinth, string course, corbels, parapet and merlons, all one mesh each
        kit.model("wallN", P(0, WB, Z0 + WT / 2), A.wall(X1 - X0, WH, WT, { band: 8.5 }), { rotY: Math.PI, tile: 2.5 });
        kit.model("wallW", P(X0 + WT / 2, WB, (Z0 + Z1) / 2), A.wall(Z1 - Z0, WH, WT, { band: 8.5 }), { rotY: -Math.PI / 2, tile: 2.5 });
        kit.model("wallE", P(X1 - WT / 2, WB, (Z0 + Z1) / 2), A.wall(Z1 - Z0, WH, WT, { band: 8.5 }), { rotY: Math.PI / 2, tile: 2.5 });
        kit.model("wallSW", P((X0 - 3.5) / 2, WB, Z1 - WT / 2), A.wall(-3.5 - X0, WH, WT, { band: 8.5 }), { tile: 2.5 });
        kit.model("wallSE", P((X1 + 3.5) / 2, WB, Z1 - WT / 2), A.wall(X1 - 3.5, WH, WT, { band: 8.5 }), { tile: 2.5 });
        kit.model("gate", P(0, WB, Z1 - WT / 2), A.wall(7, WH, WT, { arch: { R: 3.5, ys: 5.5 } }), { tile: 2.5 });
        // the portcullis, raised (looks only) and the gate doors, swung open against the inside of the wall
        const port = []; for (let i = -3; i <= 3; i++) for (const f of KeepModels.beam({ x: i * 0.95, y: FLOOR + 4.3, z: Z1 - WT / 2 }, { x: i * 0.95, y: FLOOR + 6, z: Z1 - WT / 2 }, 0.1, 0.1, "iron")) port.push(f);
        kit.model("portcullis", P(0, 0, 0), port, { solid: false });
        for (const sx of [-1, 1]) kit.box("door" + sx, P(sx * 5.25, FLOOR + 2.2, Z1 - WT - 0.1), S(3.4, 4.4, 0.18), "planks", { bevel: 0.03, tile: 1.5 });
        // gate towers and corner towers
        for (const sx of [-1, 1]) kit.model("gateTower" + sx, P(sx * 6.3, WB, Z1 + 0.4), A.tower(2.1, WH + 1.4, { segs: 16 }), { tile: 2 });
        for (const [tx, tz, k] of [[X0 + 0.7, Z1 - 0.7, "SW"], [X1 - 0.7, Z1 - 0.7, "SE"], [X0 + 0.7, Z0 + 0.7, "NW"], [X1 - 0.7, Z0 + 0.7, "NE"]])
            kit.model("tower" + k, P(tx, WB, tz), A.tower(3.2, WH + 2.6, { segs: 20 }), { tile: 2.5 });

        // ---------------- the town (east of the keep, inside its own walls) ----------------
        // Streets of timber houses whose steep roofs make a rooftop route; a plaza with a bell tower you climb by its ledges;
        // a windmill whose sails you ride; a wall walk that joins the keep's. Entered by its own gate from the south beach.
        {
            const TX0 = 20, TX1 = 99, TZ0 = -60, TZ1 = 2, G = TOWN_Y, TB = G - 4, TH = WALL_TOP - TB;
            kit.model("townWallN", P((TX0 + TX1) / 2, TB, TZ0 + WT / 2), A.wall(TX1 - TX0, TH, WT, { band: 8.5 }), { rotY: Math.PI, tile: 2.5 });
            kit.model("townWallE", P(TX1 - WT / 2, TB, (TZ0 + TZ1) / 2), A.wall(TZ1 - TZ0, TH, WT, { band: 8.5 }), { rotY: Math.PI / 2, tile: 2.5 });
            kit.model("townWallW", P(TX0 + WT / 2, TB, (TZ0 - 30) / 2), A.wall(-30 - TZ0, TH, WT, { band: 8.5 }), { rotY: -Math.PI / 2, tile: 2.5 });
            kit.model("townWallSW", P((TX0 + 56) / 2, TB, TZ1 - WT / 2), A.wall(56 - TX0, TH, WT, { band: 8.5 }), { tile: 2.5 });
            kit.model("townWallSE", P((64 + TX1) / 2, TB, TZ1 - WT / 2), A.wall(TX1 - 64, TH, WT, { band: 8.5 }), { tile: 2.5 });
            kit.model("townGate", P(60, TB, TZ1 - WT / 2), A.wall(8, TH, WT, { arch: { R: 3.6, ys: 5.0 } }), { tile: 2.5 });
            for (const sx of [-1, 1]) kit.model("townGateTower" + sx, P(60 + sx * 5.2, TB, TZ1 + 0.4), A.tower(2.2, TH + 1.4, { segs: 16 }), { tile: 2 });
            for (const [tx, tz, k] of [[TX1 - 0.7, TZ0 + 0.7, "NE"], [TX1 - 0.7, TZ1 - 0.7, "SE"], [TX0 + 0.7, TZ0 + 0.7, "NW"]])
                kit.model("townTower" + k, P(tx, TB, tz), A.tower(3.0, TH + 2.4, { segs: 18 }), { tile: 2.5 });
            kit.ramp("townGateRamp", 56, 2, 64, 15, 0, 3.0, G, "cobble", { rise: "-z", tile: 2 });
            // wall-walk stairs inside: stone flights up to the walk on the north and east walls
            kit.ramp("townStairN", 30, TZ0 + WT, 46, TZ0 + WT + 2.6, 0, G, WALL_TOP, "stone", { rise: "-x", tile: 2 });
            kit.ramp("townStairE", TX1 - WT - 2.6, -34, TX1 - WT, -18, 0, G, WALL_TOP, "stone", { rise: "-z", tile: 2 });

            // houses: two blocks either side of the main street (x 56..64), rows facing the cross streets
            const R = KeepModels.rng(1717); let n = 0;
            const rows = [{ z: -10, face: 1 }, { z: -21, face: -1 }, { z: -40, face: 1 }, { z: -51, face: -1 }];
            for (const row of rows) {
                for (let x = TX0 + 6; x < TX1 - 4;) {
                    const w = 5 + R() * 2.5;
                    if (x + w / 2 > 54 && x - w / 2 < 66) { x = 66 + w / 2 + 0.5; continue; }                 // the main street
                    if (row.z < -30 && row.z > -45 && x > 44 && x < 76) { x += 1; continue; }
                    if (x + w / 2 > TX1 - 4) break;
                    const d = 6 + R() * 1.5, h1 = 3, h2 = 2.4 + R() * 2.2;
                    kit.model("house" + n, P(x, G, row.z), A.house(w, d, h1, h2, 50 + n), { rotY: row.face > 0 ? 0 : Math.PI, tile: 2 });
                    n++;
                    x += w + 0.6 + 1.4 + R() * 1.2;                                                             // 2..3 m alleys: jump roof to roof
                }
            }
            // crates stacked against house fronts: the way up onto the roofs
            for (const [x, z] of [[30, -6], [72, -6], [36, -36], [84, -36]]) {
                kit.box("crateA" + x + z, P(x, G + 0.6, z), S(1.2, 1.2, 1.2), "planks", { tile: 1.2 });
                kit.box("crateB" + x + z, P(x + 1.3, G + 0.6, z), S(1.2, 1.2, 1.2), "planks", { tile: 1.2 });
                kit.box("crateC" + x + z, P(x + 1.3, G + 1.8, z - 0.1), S(1.2, 1.2, 1.2), "planks", { tile: 1.2 });
            }
            // the plaza: well, bell tower with a spiral of ledges to its roof walk
            const BX = 60, BZ = -30, BH = 20;
            kit.model("plazaWell", P(BX - 9, G, BZ + 4), A.well(1.3), { tile: 1.5 }); kit.model("plazaWellC", P(BX - 9, G, BZ + 4), A.wellCollider(1.3), { visible: false });
            kit.box("belfry", P(BX, G + BH / 2, BZ), S(5, BH, 5), "stone", { tile: 2.5, bevel: 0.08 });
            kit.box("belfryCap", P(BX, G + BH + 0.2, BZ), S(6.2, 0.4, 6.2), "stone", { tile: 2.5, bevel: 0.08 });
            for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) kit.box("belfryPost" + sx + sz, P(BX + sx * 2.7, G + BH + 1.6, BZ + sz * 2.7), S(0.6, 2.8, 0.6), "stone", { tile: 1.5 });
            kit.box("belfryRoof", P(BX, G + BH + 3.2, BZ), S(6.4, 0.5, 6.4), "slate", { tile: 2 });
            kit.cylinder("bell", P(BX, G + BH + 1.6, BZ), 0.9, 1.4, "iron", { segs: 12 });
            for (let i = 0; i < 16; i++) {           // ledges spiral up the four faces
                const a = i * Math.PI / 2 * 0.5, side = Math.floor(i / 2) % 4, t = (i % 2) ? 0.9 : -0.9;
                const nx = [0, 1, 0, -1][side], nz = [1, 0, -1, 0][side], tx = -nz, tz = nx;
                kit.box("ledge" + i, P(BX + nx * 3.1 + tx * t * 1.2, G + 1.2 + i * 1.18, BZ + nz * 3.1 + tz * t * 1.2), S(nx ? 1.2 : 1.5, 0.4, nz ? 1.2 : 1.5), "stone", { tile: 1.2 });
            }
            // the windmill in the NE corner, its sails turning slowly: ride a sail up and hop onto the gallery
            const MX = 86, MZ = -48, MR = 3.6, MH = 14;
            kit.model("windmill", P(MX, G, MZ), A.windmill(MR, MH), { tile: 2.5 });
            const hub = P(MX, G + MH * 0.9, MZ + MR * 0.8 + 1.2);
            kit.model("sails", hub, A.sails(10), { tile: 1.5, mover: KeepMover.spin(hub.x, hub.y, hub.z, 0.3, 0, 0, 1) });
            (kit.debugTown = { BX, BZ, G, MX, MZ });
        }

        // ---------------- the shipwreck cove (SW shore) ----------------
        // A galleon run aground in the shallows, listing to port. From its stern a line of sea stacks climbs out across the
        // water to a rocky islet, where a lighthouse's outside stair winds up to the lantern gallery.
        {
            const SH = { x: -68, z: 24, yaw: 2.5, roll: 0.17 };
            kit.model("galleon", P(SH.x, 1.25, SH.z), KeepModels.move(KeepArch.galleon(), 0, 0, 0, 0, SH.roll), { rotY: SH.yaw, tile: 1.6 });
            const bow = { x: Math.sin(SH.yaw), z: Math.cos(SH.yaw) }, stern = { x: SH.x - bow.x * 13, z: SH.z - bow.z * 13 };
            const IS = { x: -104, z: 40 }, dl = Math.hypot(IS.x - stern.x, IS.z - stern.z), u = { x: (IS.x - stern.x) / dl, z: (IS.z - stern.z) / dl };
            for (let k = 0; k < 5; k++) {
                const d = 3.6 + 4.3 * k, x = stern.x + u.x * d + (k % 2 ? 0.8 : -0.8) * u.z, z = stern.z + u.z * d - (k % 2 ? 0.8 : -0.8) * u.x, top = 2.6 + 1.2 * k;
                kit.model("stack" + k, P(x, 0, z), KeepModels.frustum(2.3, 1.55, -9, top, 9, "rock", { top: "slate" }), { tile: 2 });
                kit.model("stackFoot" + k, P(x + 0.6, -0.4, z - 0.3), KeepModels.rock(1.7, 70 + k, { sy: 0.5 }), { tile: 1.5 });
            }
            kit.model("lighthouse", P(IS.x, 8.7, IS.z), KeepArch.lighthouse(22), { tile: 2.2 });
            for (let i = 0; i < 7; i++) { const a = i * 0.9 + 0.4, r = 8.5 + (i % 3); kit.model("isleRock" + i, P(IS.x + Math.cos(a) * r, 3 + (i % 2), IS.z + Math.sin(a) * r), KeepModels.rock(1.4 + (i % 3) * 0.5, 120 + i, { sy: 0.7 }), { tile: 1.5 }); }
            (kit.debugCove = { SH, stern, IS });
        }

        // ---------------- the forest hollow (north of the keep) ----------------
        // A sunken wooded basin with a creek and a pond. Three forest giants carry ring decks, climbed by pegs and linked by
        // rope bridges high over the floor; fallen giants make ramps down from the rim and a bridge over the creek; a hollow
        // stump hides a bounce mushroom that throws you onto its rim; more mushrooms dot the floor.
        {
            const FC = HOLLOW, gy = (x, z) => islandBase(x, z);
            const trees = [{ x: FC.x - 14, z: FC.z - 12, H: 22, decks: [7, 14] }, { x: FC.x + 16, z: FC.z + 10, H: 20, decks: [7, 14] }, { x: FC.x + 14, z: FC.z - 18, H: 24, decks: [8, 14] }];
            trees.forEach((t, i) => { t.y = gy(t.x, t.z) - 0.2; kit.model("giant" + i, P(t.x, t.y, t.z), KeepArch.giantTree(t.H, t.decks, 40 + i), { tile: 1.8 }); });
            const rr = (t, dy) => 1.9 + (0.9 - 1.9) * dy / t.H + 2.6;
            for (const [i, j] of [[0, 2], [2, 1]]) {        // bridges between the upper decks
                const a = trees[i], b = trees[j], d = Math.hypot(b.x - a.x, b.z - a.z), ux = (b.x - a.x) / d, uz = (b.z - a.z) / d;
                const A0 = { x: a.x + ux * (rr(a, 14) - 0.4), y: a.y + 14, z: a.z + uz * (rr(a, 14) - 0.4) }, B0 = { x: b.x - ux * (rr(b, 14) - 0.4), y: b.y + 14, z: b.z - uz * (rr(b, 14) - 0.4) };
                const br = KeepArch.ropeBridge(A0, B0, 7 + i); kit.model("forestBridge" + i, P(br.c.x, br.c.y, br.c.z), br.faces, { tile: 1.2 });
            }
            // fallen giants: one a ramp from the west rim down to the floor, one bridging the creek, one a high beam between tree 0's deck and the rim
            const logAt = (name, a, b, r) => {
                const L = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z), yaw = -Math.atan2(b.z - a.z, b.x - a.x), pitch = Math.asin((b.y - a.y) / L);
                kit.model(name, P((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2), KeepModels.move(KeepArch.log(L, r, name.length), 0, 0, 0, yaw, pitch), { tile: 1.6 });
            };
            const rim = (ang, out) => { const x = FC.x + Math.cos(ang) * out, z = FC.z + Math.sin(ang) * out; return { x, z, y: gy(x, z) }; };
            { const a = rim(Math.PI * 0.95, 36), b = rim(Math.PI * 0.95, 14); logAt("logRamp", { x: a.x, y: a.y + 0.4, z: a.z }, { x: b.x, y: b.y + 0.6, z: b.z }, 1.5); }
            { const a = rim(0.3, 10), b = rim(0.3 + Math.PI, 10); logAt("logCreek", { x: a.x, y: a.y + 1.2, z: a.z }, { x: b.x, y: b.y + 1.2, z: b.z }, 1.3); }
            { const t = trees[0], a = { x: t.x - rr(t, 7) - 2.5, y: t.y + 7 - 1.1, z: t.z }, b = rim(Math.PI * 1.08, 38); logAt("logHigh", a, { x: b.x, y: b.y + 0.6, z: b.z }, 1.1); }
            // the hollow stump with its mushroom
            const st = { x: FC.x + 2, z: FC.z + 16 }; st.y = gy(st.x, st.z) - 0.2;
            kit.model("stump", P(st.x, st.y, st.z), KeepArch.stump(3.2, 4.2, 6.5, 1.2, 2.0), { tile: 1.6 });
            const mush = (name, x, z, r, h, bounce) => {
                const y = gy(x, z) - 0.1;
                kit.model(name + "Stem", P(x, y, z), KeepModels.frustum(r * 0.32, r * 0.25, 0, h, 10, "sand", {}), { tile: 1 });
                kit.model(name + "Cap", P(x, y + h, z), KeepModels.frustum(r, r * 0.55, 0, r * 0.45, 14, "ember", { top: true, bottom: "sand" }), { tile: 1, tags: { bounce } });
            };
            mush("mushStump", st.x, st.z, 1.3, 0.8, 11);
            [[-6, 4, 1.6, 1.0, 11], [9, -2, 1.2, 0.7, 10], [-2, -20, 1.8, 1.2, 12.5], [20, -6, 1.4, 0.9, 11]].forEach(([dx, dz, r, h, b], i) => mush("mush" + i, FC.x + dx, FC.z + dz, r, h, b));
            // smaller pines round the rim
            const R = KeepModels.rng(808);
            for (let i = 0; i < 22; i++) { const a = R() * Math.PI * 2, o = 30 + R() * 12, x = FC.x + Math.cos(a) * o, z = FC.z + Math.sin(a) * o; if (Math.abs(Math.atan2(Math.sin(a - Math.PI * 0.95), Math.cos(a - Math.PI * 0.95))) < 0.25) continue; kit.pine("rimPine" + i, x, gy(x, z) - 0.2, z, 6 + R() * 4, 900 + i, R() * 6); }
            kit.debugForest = { FC, trees, st };
        }

        // ---------------- the courtyard ----------------
        kit.model("well", P(0, FLOOR, -8), A.well(1.6), { tile: 1.5 }); kit.model("wellC", P(0, FLOOR, -8), A.wellCollider(1.6), { visible: false });
        kit.decorQuads([{ q: [{ x: -1.2, y: FLOOR + 0.5, z: -6.8 }, { x: 1.2, y: FLOOR + 0.5, z: -6.8 }, { x: 1.2, y: FLOOR + 0.5, z: -9.2 }, { x: -1.2, y: FLOOR + 0.5, z: -9.2 }], n: { x: 0, y: 1, z: 0 }, mat: "water", opts: { tile: 2, alpha: 0.85, noShadow: true, separate: true } }]);
        kit.box("wellWater", P(0, FLOOR + 0.25, -8), S(2.2, 0.5, 2.2), "stone", { visible: false, bevel: 0 });   // the shaft is capped below the water
        // a pushable crate and a heavy one, crates to smash, a training dummy
        const crateBreak = (o) => { world.removeObject(o); setTimeout(() => { o._hitBy = null; world.addObject(o); }, 8000); };
        kit.box("pushCrate", P(-4, FLOOR + 0.61, -2), S(1.2, 1.2, 1.2), "planks", { mass: 5, dynamic: true, tile: 1.2 });
        kit.box("heavyCrate", P(5, FLOOR + 0.81, -2.5), S(1.6, 1.6, 1.6), "planks", { mass: 70, dynamic: true, tile: 1.6 });
        for (let i = 0; i < 4; i++) kit.box("breakCrate" + i, P(-5 + i * 1.3, FLOOR + 0.46, -12.5), S(0.9, 0.9, 0.9), "planks", { tags: { hittable: true, onHit: crateBreak }, breakable: true, tile: 0.9 });
        kit.box("dummy", P(7, FLOOR + 0.71, -9), S(0.7, 1.4, 0.7), "planks", { mass: 6, dynamic: true, tile: 0.7, tags: { hittable: true, onHit: (o, h) => { const k = 2.2 * h.strength; o.body.applyImpulse({ x: h.dir.x * k, y: 1.2 + 0.6 * h.strength, z: h.dir.z * k }); } } });
        // the cog: a turning toothed platform
        kit.model("cog", P(10, FLOOR + 0.25, -4), A.cog(3.0, 0.5, 12), { tile: 1.5, mover: KeepMover.spin(10, FLOOR + 0.25, -4, 0.7) });
        // braziers
        const braziers = [[-4.6, 3.6], [4.6, 3.6], [-16, -2], [16, -2], [-6, -19], [6, -19]];
        braziers.forEach(([x, z], i) => kit.model("brazier" + i, P(x, FLOOR, z), A.brazier(1), { tile: 1 }));

        // ---------------- the forge (west) ----------------
        kit.box("pitFloor", P(-12, FLOOR - 2.0, -18), S(8, 0.4, 8), "stone", { bevel: 0 });
        kit.box("lava", P(-12, FLOOR - 1.75, -18), S(8, 0.1, 8), "lava", { tags: { lava: true }, tile: 3, bevel: 0 });
        for (let i = 0; i < 3; i++) kit.model("steppingStone" + i, P(-14.5 + i * 2.5, FLOOR - 1.8, -18 + (i % 2 ? 1.2 : -1.2)), KeepModels.frustum(0.95, 0.75, 0, 1.8, 9, "rock", { top: "stone", phase: i }), { tile: 1 });
        kit.box("forgeArm", P(-12, FLOOR + 0.8, -18), S(7.5, 0.5, 0.6), "iron", { tile: 1.5, mover: KeepMover.spin(-12, FLOOR + 0.8, -18, 1.2) });
        kit.model("forgeArmHub", P(-12, FLOOR - 1.7, -18), KeepModels.frustum(0.7, 0.45, 0, 2.2, 10, "iron", { top: true }), {});
        // the belt's texture moves with it: KeepPaint.belt's scroll speed matches this conveyor's 2.2 m/s and tile 1
        kit.box("conveyor", P(-12, FLOOR - 0.1, -14.6), S(8, 0.2, 1.2), "iron", { top: "belt", tile: 1, tags: { conveyor: { x: -2.2, z: 0 } }, bevel: 0.03 });
        // the forge hood over the pit and its chimney up through the wall walk
        kit.model("hood", P(-12, FLOOR + 5.6, -18), KeepModels.frustum(6.2, 2.0, 0, 2.6, 4, "stone", { phase: Math.PI / 4, top: true, bottom: true, flat: true }), { tile: 2 });
        kit.box("chimney", P(-12, FLOOR + 10.5, -18), S(1.4, 5.6, 1.4), "stone", { bevel: 0.08, tile: 2 });
        kit.box("bellows", P(-17.6, FLOOR + 0.2, -24.5), S(2, 0.4, 2), "iron", { top: "planks", tags: { bounce: 10.5 }, tile: 1, bevel: 0.05 });
        kit.box("pressAnvil", P(-7.1, FLOOR + 0.15, -25.5), S(3.4, 0.3, 3.4), "iron", { tile: 1 });
        kit.box("press", P(-7.1, FLOOR + 3, -25.5), S(3, 1.2, 3), "iron", { tile: 1.5, bevel: 0.12, mover: KeepMover.oscillate(-7.1, FLOOR + 3.24, -25.5, 0, 2.35, 0, 4.5) });
        for (const sx of [-1, 1]) kit.model("pressGuide" + sx, P(-7.1 + sx * 1.9, FLOOR, -25.5), KeepModels.beam({ x: 0, y: 0, z: 0 }, { x: 0, y: 6.4, z: 0 }, 0.3, 0.3, "iron"), {});
        kit.pole("yardPole", 2, FLOOR - 0.1, -14, 8, 0.1, "iron");          // a climbing pole in the courtyard (actions_pole.js)
        // TEST: a pole running up through a block (the ceiling check stops your climb under it)
        kit.pole("blockPole", 6, FLOOR - 0.1, -10, 8, 0.1, "iron");
        kit.box("poleBlock", P(6, FLOOR + 4.2, -10), S(1.6, 0.6, 1.6), "stone", { tile: 1 });
        kit.box("crusher", P(-14, FLOOR + 1.2, -6), S(2, 2.4, 3), "iron", { tile: 1.2, bevel: 0.12, mover: KeepMover.oscillate(-14.5, FLOOR + 1.2, -6, 3.03, 0, 0, 5) });
        // TEST: a solid box (Goblin BoxShape, a volume, not a triangle skin) inside the crusher's mesh, moving with it.
        // Fully inside a solid still counts as overlapping, so the character always gets pushed out of it.
        kit._addPhysics("crusherCore", new ActionPhysicsBox3D(1.96, 2.36, 2.96, 0, KeepKit.V(-14, FLOOR + 1.2, -6), "#888888", { isVisible: false, kinematic: true }),
            { mover: KeepMover.oscillate(-14.5, FLOOR + 1.2, -6, 3.03, 0, 0, 5) });

        // ---------------- the scaffold (east) ----------------
        kit.box("chimneyWall", P(15.8, (FLOOR + WALL_TOP) / 2, -17), S(0.8, WALL_TOP - FLOOR, 6), "stone", { bevel: 0.08 });   // + the east wall: a 2.8 m wall-kick chimney
        kit.model("deck1", P(9, FLOOR + 2.4, -12), A.deck(3, 3, 2.4), { tile: 1.5 });
        kit.model("deck0", P(14, FLOOR + 1.2, -10.5), A.deck(3, 3, 1.2), { tile: 1.5 });   // a half-height deck east of deck1, clear on all sides
        kit.model("deck2", P(9, FLOOR + 4.8, -17), A.deck(3, 3, 4.8), { tile: 1.5 });
        kit.model("deck3", P(12.5, FLOOR + 7.2, -22), A.deck(3, 3, 7.2), { tile: 1.5 });
        kit.box("lift", P(7, FLOOR + 0.3, -26), S(3, 0.4, 3), "iron", { tile: 1.5, bevel: 0.06, mover: KeepMover.oscillate(7, FLOOR + 4.2, -26, 0, 3.9, 0, 9) });

        // ---------------- the great tower (north) ----------------
        const GT = { x0: -5, x1: 5, z0: Z0 + WT, z1: -20, top: 27 }, gcx = 0, gcz = (GT.z0 + GT.z1) / 2, gw = GT.x1 - GT.x0, gd = GT.z1 - GT.z0;
        {
            const M = KeepModels, f = [], add = (l) => { for (const x of l) f.push(x); }, H = GT.top - FLOOR;
            add(M.move(M.block(gw, H, gd, 0.1, "stone"), 0, H / 2, 0));
            for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {                 // stepped corner buttresses
                add(M.move(M.block(1.6, 9, 1.6, 0.08, "stone", { top: "stone" }), sx * (gw / 2), 4.5, sz * (gd / 2)));
                add(M.move(M.block(1.2, H - 9 + 0.8, 1.2, 0.08, "stone"), sx * (gw / 2), 9 + (H - 9 + 0.8) / 2 - 0.4, sz * (gd / 2)));
            }
            for (const y of [9.6, 17.6]) {                                                  // string courses
                add(M.move(M.block(gw + 0.3, 0.3, 0.3, 0.06, "stone"), 0, y, gd / 2 + 0.05)); add(M.move(M.block(gw + 0.3, 0.3, 0.3, 0.06, "stone"), 0, y, -gd / 2 - 0.05));
                add(M.move(M.block(0.3, 0.3, gd + 0.3, 0.06, "stone"), gw / 2 + 0.05, y, 0)); add(M.move(M.block(0.3, 0.3, gd + 0.3, 0.06, "stone"), -gw / 2 - 0.05, y, 0));
            }
            // parapet and merlons round the roof
            for (const [L, x, z, r] of [[gw + 0.6, 0, gd / 2, 0], [gw + 0.6, 0, -gd / 2, 0], [gd + 0.6, gw / 2, 0, Math.PI / 2], [gd + 0.6, -gw / 2, 0, Math.PI / 2]]) {
                add(M.move(M.block(L, 0.7, 0.55, 0.06, "stone"), x, H + 0.35, z, r));
            }
            // windows on all four faces
            for (const y of [12.0, 19.5]) for (const sx of [-1, 1]) {
                add(M.move(A.window(0.9, 2.0), sx * 3.4, y - FLOOR, gd / 2 + 0.01));
                add(M.move(A.window(0.9, 2.0), sx * 2.6, y - FLOOR, -gd / 2 - 0.01, Math.PI));
            }
            for (const y of [12.0, 19.5]) { add(M.move(A.window(0.9, 2.0), gw / 2 + 0.01, y - FLOOR, 0, Math.PI / 2)); add(M.move(A.window(0.9, 2.0), -gw / 2 - 0.01, y - FLOOR, 0, -Math.PI / 2)); }
            kit.model("greatTower", P(gcx, FLOOR, gcz), f, { tile: 2.5 });
            // merlons (placed separately so each faces the right way)
            const mer = [];
            for (const [L, x, z, r] of [[gw + 0.6, 0, gd / 2, 0], [gw + 0.6, 0, -gd / 2, 0], [gd + 0.6, gw / 2, 0, Math.PI / 2], [gd + 0.6, -gw / 2, 0, Math.PI / 2]]) {
                const m = Math.round(L / 2.2);
                for (let i = 0; i < m; i++) { const t = -L / 2 + (i + 0.5) * L / m; for (const q of M.move(M.block(1.0, 0.8, 0.55, 0.06, "stone"), r ? x : t, H + 1.1, r ? t : z, r)) mer.push(q); }
            }
            kit.model("greatTowerMerlons", P(gcx, FLOOR, gcz), mer, { tile: 2 });
        }
        // its ledges, zig-zagging up the courtyard face (each one grabbable from the one below)
        const ledges = [[-1.7, 10.4], [1.7, 13.6], [-1.7, 16.8], [1.7, 20.0], [-1.7, 23.2]];
        ledges.forEach(([x, top], i) => { const h = i === 0 ? top - FLOOR : 3.0; kit.box("towerLedge" + i, P(x, top - h / 2, GT.z1 + 0.6), S(2.4, h, 1.2), "stone", { tile: 1.2, bevel: 0.05 }); });
        // the beacon: a great iron brazier on the roof
        kit.model("beacon", P(gcx, GT.top, gcz), A.brazier(1.6), { tile: 1 });

        // ---------------- the cove: wet rocks and the water wheel ----------------
        [[-9, 34, 1.4], [-12, 37, 1.1], [-15, 35, 1.6], [-7, 38, 1.0]].forEach(([x, z, r], i) => kit.model("wetRock" + i, P(x, 0.1, z), KeepModels.rock(r * 1.15, 50 + i, { sy: 0.75 }), { tile: 1.2, tags: { slippery: 0.85 } }));
        const WX = 13, WY = 2.0, WZ = 37, WR = 4.4;
        kit.model("wheelAxle", P(WX, WY, WZ - 1.6), KeepModels.move(KeepModels.frustum(0.45, 0.45, -0.6, 0.6, 10, "iron", { top: true, bottom: true }), 0, 0, 0, 0, Math.PI / 2).map((f) => f), { solid: false });
        for (let i = 0; i < 6; i++) kit.box("paddle" + i, P(WX + WR, WY, WZ), S(2.4, 0.3, 2.2), "planks", { tile: 1.2, bevel: 0.05, mover: KeepMover.orbitXY(WX, WY, WZ, WR, 0.28, i / 6 * Math.PI * 2) });

        // ---------------- ice floes (east bay) ----------------
        // A ring of floating floes to hop between, round a tall spire too steep to stand on. See-through ice (object alpha).
        {
            const ICE = { tile: 2.5, opacity: 0.72 };
            [[83, 61, 3.0, 0.8], [90, 59, 2.6, 1.2], [96, 63, 3.2, 1.6], [95, 71, 2.4, 1.0], [88, 73, 2.8, 0.9], [81, 69, 2.2, 0.7]].forEach(([x, z, r, top], i) => {
                const sy = 0.5;                                                       // flat floes, mostly under the water
                kit.model("iceFloe" + i, P(x, top - r * sy, z), KeepModels.rock(r, 900 + i, { sy, mat: "ice" }), { ...ICE, rotY: i * 1.7 });
            });
            // a jagged cone, too steep to stand on anywhere (~75 degrees): you slide off it into the water
            kit.model("iceSpire", P(89, 0, 66), KeepModels.frustum(2.6, 0, -5, 6, 7, "ice"), { ...ICE, rotY: 0.6 });
        }

        // ---------------- rocks and pines over the island ----------------
        {
            const R = KeepModels.rng(777), busy = (x, z) => (x > -28 && x < 28 && z > -38 && z < 8) || (Math.abs(x) < 7 && z > -2 && z < 48) || (Math.hypot(x - WX, z - WZ) < 9) || inMt(x, z) || Math.hypot(x - 12, z + 102) < 44 || (x > -112 && x < -52 && z > 8 && z < 54) || (x > 14 && x < 106 && z > -66 && z < 18);
            const slope = (x, z) => Math.hypot(island(x + 1, z) - island(x - 1, z), island(x, z + 1) - island(x, z - 1)) / 2;
            let rocks = 0, pines = 0;
            for (let k = 0; k < 6000 && (rocks < 90 || pines < 110); k++) {
                const x = -140 + R() * 280, z = -150 + R() * 250, y = island(x, z), sl = slope(x, z);
                if (busy(x, z)) continue;
                if (rocks < 90 && ((sl > 0.45 && y > -2) || (y > -0.8 && y < 1.4)) && R() < 0.5) { const r = 0.6 + R() * R() * 2.4; const foot = Math.min(...[0, 1, 2, 3, 4, 5, 6, 7].map((k) => island(x + Math.cos(k * 0.785) * r * 0.9, z + Math.sin(k * 0.785) * r * 0.9)), y);
                    // How far the ground falls away under the rock's rim. Sink the rock by that much so its downhill side meets the
                    // ground (no floating). Where the ground falls away more than a third of its size it would end up mostly buried
                    // on the uphill side, so no rock goes there (the loop tries another spot).
                    const drop = y - foot; if (drop > 0.3 * r) continue;
                    kit.model("rock" + rocks, P(x, y + r * 0.15 - drop, z), KeepModels.rock(r, 100 + rocks, { sy: 0.6 + R() * 0.3 }), { tile: 1.5, rotY: R() * 6 }); rocks++; continue; }
                if (pines < 110 && y > 2.6 && sl < 0.35) { kit.pine("pine" + pines, x, y, z, 5 + R() * 4, 300 + pines, R() * 6); pines++; }
            }
        }

        // The sky is the engine's (lighting profile "sky" below): drawn behind everything and seen in reflections.

        return {
            kit,
            spawn: { x: 0, y: 1.2, z: 41 },
            spawnYaw: Math.PI,
            lights: [
                { pos: P(-4.6, FLOOR + 2.6, 3.6), color: [1.0, 0.55, 0.2], intensity: 5, radius: 9 },
                { pos: P(4.6, FLOOR + 2.6, 3.6), color: [1.0, 0.55, 0.2], intensity: 5, radius: 9 },
                { pos: P(-16, FLOOR + 2.6, -2), color: [1.0, 0.55, 0.2], intensity: 5, radius: 9 },     // side wall braziers
                { pos: P(16, FLOOR + 2.6, -2), color: [1.0, 0.55, 0.2], intensity: 5, radius: 9 },
                { pos: P(-6, FLOOR + 2.6, -19), color: [1.0, 0.55, 0.2], intensity: 5, radius: 9 },     // braziers by the great tower
                { pos: P(6, FLOOR + 2.6, -19), color: [1.0, 0.55, 0.2], intensity: 5, radius: 9 },
                { pos: P(-12, FLOOR + 0.5, -18), color: [1.0, 0.4, 0.1], intensity: 9, radius: 12 },
                { pos: P(0, GT.top + 4.0, (GT.z0 + GT.z1) / 2), color: [1.0, 0.6, 0.25], intensity: 10, radius: 18 }
            ],
            lighting: {
                autoFit: true, range: 70,
                sun: { elevation: 13, azimuth: 252, intensity: 2.6 },
                ambient: { intensity: 0.55, sky: [0.55, 0.45, 0.7], ground: [0.45, 0.3, 0.22] },
                // dusk: deep blue-violet overhead, warm light along the horizon, glow around the low sun
                sky: { top: [0.03, 0.035, 0.09], horizon: [0.55, 0.3, 0.22], ground: [0.05, 0.045, 0.05], intensity: 1, glow: 1.5 },
                csm: { enabled: false }          // the engine's CSM path blanks these textured meshes; single fitted shadow map instead
            },
            clearColor: { r: 0.16, g: 0.14, b: 0.22, a: 1 }
        };
    }
}
