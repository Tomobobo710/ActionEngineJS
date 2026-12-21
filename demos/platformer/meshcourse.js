// demos/platformer/meshcourse.js — a test course that is ONE static triangle mesh (ActionPhysicsMesh3D): floor, steps, ramps, a
// ledge block, an L ledge, an octagonal tower, a wall-kick shaft, a crawl tunnel and bumpy ground, all welded into a single
// collision shape. The character only ever asks the physics world "what's here" (sweeps and rays), so it should behave on
// arbitrary geometry exactly as on the primitive shapes; this is where that's checked. East of the arena, its floor continues
// the arena floor at x = 30.

class PlatformerMeshCourse {
    static build(world, origin = { x: 42, y: 0, z: 0 }) {
        const verts = [], idx = [];
        const V = (x, y, z) => new Vector3(x, y, z);
        // one triangle, wound so its normal points along `out` (a direction away from the solid)
        const tri = (a, b, c, out) => {
            const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z, vx = c.x - a.x, vy = c.y - a.y, vz = c.z - a.z;
            const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
            const i = verts.length;
            verts.push(V(a.x, a.y, a.z), V(b.x, b.y, b.z), V(c.x, c.y, c.z));
            if (nx * out.x + ny * out.y + nz * out.z >= 0) idx.push(i, i + 1, i + 2); else idx.push(i, i + 2, i + 1);
        };
        const quad = (a, b, c, d, out) => { tri(a, b, c, out); tri(a, c, d, out); };
        const centre = (pts) => { const c = { x: 0, y: 0, z: 0 }; for (const p of pts) { c.x += p.x / pts.length; c.y += p.y / pts.length; c.z += p.z / pts.length; } return c; };
        const away = (face, solid) => ({ x: face.x - solid.x, y: face.y - solid.y, z: face.z - solid.z });
        // a convex prism: a bottom polygon (counter-clockwise from above, at y0) extruded to y1, top optionally sloped by topY(p)
        const prism = (poly, y0, y1, topY) => {
            const top = poly.map((p) => V(p.x, topY ? topY(p) : y1, p.z)), bot = poly.map((p) => V(p.x, y0, p.z));
            const c = centre(top.concat(bot));
            for (let i = 1; i < poly.length - 1; i++) { tri(top[0], top[i], top[i + 1], { x: 0, y: 1, z: 0 }); tri(bot[0], bot[i], bot[i + 1], { x: 0, y: -1, z: 0 }); }
            for (let i = 0; i < poly.length; i++) {
                const j = (i + 1) % poly.length, f = [bot[i], bot[j], top[j], top[i]];
                if (top[i].y - bot[i].y < 1e-4 && top[j].y - bot[j].y < 1e-4) continue;   // zero-height side (a ramp's low edge)
                quad(f[0], f[1], f[2], f[3], away(centre(f), c));
            }
        };
        const rect = (x0, z0, x1, z1) => [{ x: x0, z: z0 }, { x: x1, z: z0 }, { x: x1, z: z1 }, { x: x0, z: z1 }];
        const box = (x0, z0, x1, z1, y0, y1) => prism(rect(x0, z0, x1, z1), y0, y1);

        // floor (local x -12..12 => world 30..54)
        box(-12, -12, 12, 12, -0.5, 0);
        // steps: 5 x 0.22 m, rising toward +z
        for (let i = 0; i < 5; i++) box(-11, -9 + i, -7, -8 + i, 0, 0.22 * (i + 1));
        // walkable ramp (about 20 deg) and a too-steep slope (about 58 deg), rising toward +z
        prism(rect(-11, 1, -8, 8), 0, 2.5, (p) => (p.z - 1) / 7 * 2.5);
        prism(rect(-7, 4, -4, 7), 0, 4.8, (p) => (p.z - 4) / 3 * 4.8);
        // ledge block (grab, shimmy round its corners, climb)
        box(-3, -10, 1, -7, 0, 3.2);
        // L ledge: two boxes meeting in an inside corner
        box(3, -11, 9, -9, 0, 3.2); box(3, -9, 5, -5, 0, 3.2);
        // octagonal tower: eight faces, 135-degree corners
        const oct = []; for (let i = 0; i < 8; i++) { const a = (i + 0.5) / 8 * Math.PI * 2; oct.push({ x: 7 + Math.cos(a) * 1.8, z: 2 + Math.sin(a) * 1.8 }); }
        prism(oct.reverse(), 0, 3.2);
        // wall-kick shaft: two tall walls 2.8 m apart, open along z
        box(-1.2, 5, -0.6, 11, 0, 12); box(2.2, 5, 2.8, 11, 0, 12);
        // crawl tunnel: a slab 0.95 m up on two side walls
        box(5, 7, 5.4, 11, 0, 0.95); box(8.6, 7, 9, 11, 0, 0.95); box(5, 7, 9, 11, 0.95, 1.4);
        // bumpy ground: a small height field of hills and dips (up to about 0.3 m)
        const N = 8, s = 0.75, hx = -2, hz = -4, H = (i, j) => 0.18 * Math.sin(i * 1.3) * Math.cos(j * 1.1) + 0.12 * Math.sin(i * 0.7 + j * 0.9);
        for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
            const p = (a, b) => V(hx + a * s, Math.max(0.005, H(a, b) + 0.12), hz + b * s);
            quad(p(i, j), p(i + 1, j), p(i + 1, j + 1), p(i, j + 1), { x: 0, y: 1, z: 0 });
        }
        const mesh = new ActionPhysicsMesh3D(verts, idx, 0, V(origin.x, origin.y + 0.0, origin.z), "#9aa6b8", { isVisible: true });
        mesh.name = "meshCourse";
        world.addObject(mesh);
        return { object: mesh, origin, triangles: idx.length / 3 };
    }
}
