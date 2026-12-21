// actionengine/character/platformer/character/shadow.js — where the character's shadow comes from. cfg.shadow.mode:
//   "drop"    a soft dark disc on the ground straight under the character (the classic platformer landing marker). The model
//             casts no sun shadow. Default.
//   "sun"     the model casts the scene light's shadow like everything else (it lands off to the side with the light angle).
//   "hybrid"  both: the sun shadow, plus the disc while you're in the air (above hybridMinHeight), so you always know where
//             you'll land.
// The disc is laid on the first surface under you (water counts), tilted to that surface, and shrinks / fades with height.
//
//   const shadow = new PlatformerShadow(world, player.cfg.shadow);
//   per frame:  shadow.update(player, rig);   scene.push(...shadow.getRenderObjects());

class PlatformerShadow {
    constructor(world, cfg) {
        this.world = world;
        this.cfg = cfg;
        this.object = PlatformerShadow._makeDisc(cfg);
        this.visible = false;
    }

    // A unit disc in the XZ plane: an opaque-ish core and a fainter rim ring (a cheap soft edge). Never casts a shadow itself.
    static _makeDisc(cfg) {
        const tris = [], N = 20, rIn = 0.72;
        const ring = (r, i) => { const a = i / N * Math.PI * 2; return new Vector3(Math.cos(a) * r, 0, Math.sin(a) * r); };
        const up = () => [new Vector3(0, 1, 0), new Vector3(0, 1, 0), new Vector3(0, 1, 0)];
        const mk = (a, b, c, alpha) => {
            const t = new Triangle(a, c, b, "#000000");                // wound to face +y
            t.vertexNormals = up(); t.alpha = alpha;
            tris.push(t);
        };
        for (let i = 0; i < N; i++) {
            mk(new Vector3(0, 0, 0), ring(rIn, i), ring(rIn, i + 1), 1);
            mk(ring(rIn, i), ring(1, i), ring(1, i + 1), 0.45);
            mk(ring(rIn, i), ring(1, i + 1), ring(rIn, i + 1), 0.45);
        }
        const o = new RenderableObject();
        o.name = "platformerDropShadow";
        o.triangles = tris;
        o.isStatic = true;
        o.castsShadow = false;
        o._stableMeshId = "platformer-drop-shadow";
        return o;
    }

    update(player, rig) {
        const c = this.cfg, mode = c.mode;
        // the model's own sun shadow
        if (rig && rig.ready) for (const o of [rig.object, rig.capObject, rig.weaponObject, rig.holsterObject]) if (o) o.castsShadow = mode !== "drop";   // the body and anything it carries
        this.visible = false;
        if (mode === "sun") return;
        if (player.actionName === "climb" || player.actionName === "climbOn") return;   // on a wall: no disc (it'd sit on the ground far below)
        // the surface straight under us (from chest height, so the disc never ends up under a floor we're standing in)
        const top = player.renderPos.y + player.cfg.body.height * 0.5;
        const hit = player.ray(player.renderPos.x, top, player.renderPos.z, player.renderPos.x, top - c.maxDistance, player.renderPos.z);
        if (!hit) return;
        let gy = hit.point.y, n = hit.normal;
        const water = PlatformerSurfaces.waterLevel(this.world, player.renderPos.x, player.renderPos.z);
        if (water !== null && water > gy && water <= top) { gy = water; n = { x: 0, y: 1, z: 0 }; }   // lands on the water surface
        const height = Math.max(0, player.renderPos.y - gy);
        if (mode === "hybrid" && height < c.hybridMinHeight) return;      // grounded: the sun shadow is enough
        const k = Math.min(1, height / c.fadeHeight);
        const scale = c.radius * (1 - k * (1 - c.minScale));
        const alpha = c.opacity * (1 - k * (1 - c.minOpacity)) * (mode === "hybrid" ? c.hybridOpacity : 1);
        const o = this.object;
        o.alpha = alpha;
        o.transform.position.set(player.renderPos.x + n.x * c.lift, gy + n.y * c.lift, player.renderPos.z + n.z * c.lift);
        o.transform.scale = new Vector3(scale, 1, scale);
        // tilt the disc onto the surface: the shortest rotation taking +y to the normal
        const q = PlatformerRig.qarc({ x: 0, y: 1, z: 0 }, { x: n.x, y: n.y, z: n.z });
        o.rotation = new Quaternion(q.x, q.y, q.z, q.w);
        this.visible = true;
    }

    getRenderObjects() { return this.visible ? [this.object] : []; }
}
