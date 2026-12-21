// actionengine/character/platformer/character/shots.js — PlatformerShotFX: what firing looks like. Balls in flight (from controller.ranged.shots),
// a flash and a puff of smoke at the muzzle when you fire, and a little burst of dust where a shot lands. Driven by the
// controller's events. A weapon can change the look with `fx: { ball, stretch, flash, smoke, hit, hitCount, hitSize }` (colours,
// how long a ball is drawn along its flight, flash on/off, smoke puff count, splash colour / count / size): a water pistol is blue droplets and splashes. Replace it (PlatformerCharacter option `shotFX: false`) to draw your own from the same events.
//
//   per fixed tick:  fx.handle(event)          per frame:  fx.update(controller, alpha, dt);  scene.push(...fx.getRenderObjects())

class PlatformerShotFX {
    constructor(o = {}) {
        this.o = { ball: "#2b2b30", flash: "#ffd34a", smoke: "#d9d4cc", hit: "#b8a98f", smokePuffs: 7, hitCount: 5, hitSize: 0.13, ...o };
        this.balls = []; this.puffs = []; this._live = [];
        this._pool = {};
    }

    // a unit sphere in one colour (shared shape, one object per thing drawn)
    static _sphere(color, n = 8, m = 6) {
        const tris = [], P = (i, j) => { const a = i / n * Math.PI * 2, b = j / m * Math.PI; return new Vector3(Math.sin(b) * Math.cos(a), Math.cos(b), Math.sin(b) * Math.sin(a)); };
        for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) {
            const a = P(i, j), b = P(i + 1, j), c = P(i + 1, j + 1), d = P(i, j + 1);
            const add = (x, y, z) => { const t = new Triangle(x, y, z, color); t.vertexNormals = [x.clone ? x.clone() : x, y.clone ? y.clone() : y, z.clone ? z.clone() : z]; tris.push(t); };
            if (j > 0) add(a, c, b);
            if (j < m - 1) add(a, d, c);
        }
        const o = new RenderableObject();
        o.triangles = tris; o.isStatic = true; o.castsShadow = false;
        o._stableMeshId = "platformer-shotfx-" + color;
        return o;
    }
    // one pooled sphere per colour in use
    _get(color, i) {
        const list = this._pool[color] || (this._pool[color] = []);
        while (list.length <= i) { const o = PlatformerShotFX._sphere(color); o.name = "platformerShot"; list.push(o); }
        return list[i];
    }
    _fx(ev) { return { ...this.o, ...((ev && ev.fx) || {}) }; }

    handle(ev) {
        const f = this._fx(ev);
        if (ev.type === "fire") {
            if (f.flash) this.puffs.push({ color: f.flash, x: ev.x, y: ev.y, z: ev.z, vx: 0, vy: 0, vz: 0, age: 0, life: 0.07, r0: 0.09, r1: 0.16, a0: 1 });
            for (let i = 0; i < (f.smoke === false ? 0 : f.smokePuffs); i++) {
                const s = 0.4 + Math.random() * 1.6, j = () => (Math.random() - 0.5) * 0.5;
                this.puffs.push({ color: f.smoke, x: ev.x, y: ev.y, z: ev.z, vx: (ev.dir.x + j()) * s, vy: (ev.dir.y + j()) * s + 0.3, vz: (ev.dir.z + j()) * s,
                    age: -i * 0.012, life: 0.7 + Math.random() * 0.5, r0: 0.05, r1: 0.2 + Math.random() * 0.12, a0: 0.75 });
            }
        } else if (ev.type === "shotHit" || ev.type === "shotEnd") {
            const p = ev.point || ev, n = ev.normal || { x: 0, y: 1, z: 0 };
            for (let i = 0; i < f.hitCount; i++) {
                const j = () => (Math.random() - 0.5) * 1.2, s = 0.8 + Math.random();
                this.puffs.push({ color: f.hit, x: p.x, y: p.y, z: p.z, vx: (n.x + j()) * s, vy: (n.y + j()) * s + 0.3, vz: (n.z + j()) * s,
                    age: 0, life: 0.35 + Math.random() * 0.25, r0: f.hitSize * 0.3, r1: f.hitSize, a0: 0.8 });
            }
        }
    }

    update(c, alpha, dt) {
        const live = this._live; live.length = 0;
        const shots = (c.ranged && c.ranged.shots) || [], a = typeof alpha === "number" ? alpha : 1;
        const n = {};                                                     // how many of each colour are in use
        const take = (col) => this._get(col, (n[col] = (n[col] || 0) + 1) - 1);
        for (const s of shots) {
            const o = take((s.fx && s.fx.ball) || this.o.ball), r = s.P.radius;
            o.transform.position.set(s.px + (s.x - s.px) * a, s.py + (s.y - s.py) * a, s.pz + (s.z - s.pz) * a);
            // fx.stretch: drawn longer along its flight (droplets join up into a stream)
            const st = (s.fx && s.fx.stretch) || 1;
            if (st !== 1) {
                const q = PlatformerRig.qarc({ x: 0, y: 1, z: 0 }, (() => { const l = Math.hypot(s.vx, s.vy, s.vz) || 1; return { x: s.vx / l, y: s.vy / l, z: s.vz / l }; })());
                o.rotation = new Quaternion(q.x, q.y, q.z, q.w);
            }
            o.transform.scale = new Vector3(r, r * st, r); o.alpha = 1; live.push(o);
        }
        for (let i = this.puffs.length - 1; i >= 0; i--) {
            const p = this.puffs[i];
            p.age += dt;
            if (p.age >= p.life) { this.puffs.splice(i, 1); continue; }
            if (p.age < 0) continue;
            const k = p.age / p.life, drag = Math.exp(-3 * dt);
            p.vx *= drag; p.vy *= drag; p.vz *= drag;
            p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
            const o = take(p.color), r = p.r0 + (p.r1 - p.r0) * Math.sqrt(k);
            o.transform.position.set(p.x, p.y, p.z);
            o.transform.scale = new Vector3(r, r, r);
            o.alpha = p.a0 * (1 - k);
            live.push(o);
        }
    }

    getRenderObjects() { return this._live; }
}
