// actionengine/character/platformer/character/rig.js — the character: skeleton, procedural skinned mesh, painted materials, GPU skinning.
//
//   const rig = new PlatformerRig(renderer3D, { outfit: {...}, scale: 0.95 });
//   per frame:  rig.update(player, dt);   scene.push(...rig.getRenderObjects());
//
// The mesh is built once (guy.js) in the bind pose and weighted to a 21-bone ActionSkeleton; the renderer skins it
// on the GPU from `getBoneMatrices()` (joint matrix = world pose * inverse bind). The animator (animator.js) writes the
// pose each frame from the controller's state. Model space: metres, origin at the FEET, facing +z, +x = the character's LEFT.

class PlatformerRig {
    // Our own proportions: a big (but not huge) head, longish legs with high hips, moderate shoulders. Metres, 1.5 m tall.
    // Bound in a T-pose (the arms straight out); the animator folds them down.
    static BONES = [
        // name, parent, x, y, z   (absolute rest position in model space)
        ["root", null, 0, 0.55, 0], ["spine", "root", 0, 0.68, 0], ["chest", "spine", 0, 0.82, 0], ["neck", "chest", 0, 0.896, 0],
        ["head", "neck", 0, 0.906, 0],
        ["clavL", "chest", 0.076, 0.81, 0], ["armL", "clavL", 0.175, 0.81, -0.02], ["foreL", "armL", 0.385, 0.81, -0.02], ["handL", "foreL", 0.555, 0.81, -0.02],
        ["clavR", "chest", -0.076, 0.81, 0], ["armR", "clavR", -0.175, 0.81, -0.02], ["foreR", "armR", -0.385, 0.81, -0.02], ["handR", "foreR", -0.555, 0.81, -0.02],
        ["thighL", "root", 0.124, 0.58, -0.02], ["shinL", "thighL", 0.124, 0.32, -0.02], ["footL", "shinL", 0.124, 0.14, -0.02], ["toeL", "footL", 0.124, 0.06, 0.13],
        ["thighR", "root", -0.124, 0.58, -0.02], ["shinR", "thighR", -0.124, 0.32, -0.02], ["footR", "shinR", -0.124, 0.14, -0.02], ["toeR", "footR", -0.124, 0.06, 0.13],
        // a carried weapon rides this bone (no body skin on it): the weapon's pose layer moves it anywhere (weapon.js)
        ["weapon", "chest", 0, 0.82, 0],
        ["offhand", "chest", 0, 0.82, 0]    // ...and an off-hand piece (a shield) this one
    ];

    constructor(renderer3D, options = {}) {
        this.renderer3D = renderer3D;
        this.outfit = options.outfit || {};
        this.animatorFactory = options.animator || null;   // (rig) => an object with update(controller, dt) that writes rig.pose
        this.scale = options.scale !== undefined ? options.scale : 1.0;    // the model is built at 1.5 m, the collider's height
        this.capOn = true;                                 // draw the cap (the tuning panel's Hat box)
        this.ready = false;
        this.skeleton = new ActionSkeleton(PlatformerRig.BONES.map((b) => ({ name: b[0], parent: b[1], x: b[2], y: b[3], z: b[4] })));
        this.pose = this.skeleton.createPose();
        this.bi = {};                                    // bone name -> index
        for (const b of PlatformerRig.BONES) this.bi[b[0]] = this.skeleton.boneIndex(b[0]);

        // rest world positions (the bind pose): cumulative rest offsets
        const rest = this.skeleton.createPose(); rest.update();
        this.restX = Float32Array.from(rest.worldX); this.restY = Float32Array.from(rest.worldY); this.restZ = Float32Array.from(rest.worldZ);

        this.jointMatrices = [];
        for (let i = 0; i < this.skeleton.count; i++) this.jointMatrices.push(Matrix4.create());
        this.object = null;
        this.animator = null;
        this._promise = this._build();
    }

    // Resolves when the textures are painted and the mesh is built.
    whenReady() { return this._promise; }

    async _build() {
        const gl = this.renderer3D.gl;
        const mats = await PlatformerPaint.build(gl, this.outfit);
        this.textureSet = mats.textureSet;
        this.paintLayers = mats.layers;
        const guy = PlatformerGuy.build(this, mats.layers);                    // ONE welded, skinned body mesh + the cap (guy.js)
        const meshes = { body: guy.body, cap: guy.cap };
        const id = (PlatformerRig._count = (PlatformerRig._count || 0) + 1);
        const make = this._make = (name, triangles, suffix) => {
            const obj = new RenderableObject();
            obj.name = name;
            obj.triangles = triangles;
            obj.isStatic = true;                          // the mesh never changes; the GPU skins it from the bone matrices
            obj._textureSet = this.textureSet;
            obj._stableMeshId = "platformer-" + suffix + "-" + id;
            obj.getBoneMatrices = () => this.jointMatrices;
            obj.transform.scale = new Vector3(this.scale, this.scale, this.scale);
            return obj;
        };
        this.object = make("platformerBody", meshes.body, "body");     // one skinned mesh for the whole body
        this.capObject = make("platformerCap", meshes.cap, "cap");      // the cap is separate
        this.triangleCount = meshes.body.length + meshes.cap.length;
        this.animator = this.animatorFactory ? this.animatorFactory(this) : new PlatformerAnimator(this);   // options.animator: (rig) => your animator
        this.update2(0);
        this.ready = true;
        if (this._pendingWeapon !== undefined) this.setWeapon(this._pendingWeapon);
        return this;
    }

    // Carry a weapon (a definition from weapon.js, or null for none). Its mesh is built on the "weapon" bone.
    setWeapon(def) {
        if (!this.ready) { this._pendingWeapon = def; return; }
        this._pendingWeapon = undefined;
        this.weapon = def || null;
        this.weaponObject = null; this.holsterObject = null;
        if (this.animator && this.animator.removeLayer) this.animator.removeLayer("weapon");
        if (!def) return;
        const M = new PlatformerMeshBuilder();
        if (def.build) def.build(M, { x: this.restX[this.bi.weapon], y: this.restY[this.bi.weapon], z: this.restZ[this.bi.weapon] });
        if (def.offHand && def.offHand.build) def.offHand.build(M, { x: this.restX[this.bi.offhand], y: this.restY[this.bi.offhand], z: this.restZ[this.bi.offhand] });
        const tris = PlatformerGuy.triangles(M, this, this.paintLayers);
        this.weaponObject = this._make("platformerWeapon", tris, "weapon-" + def.name);
        this.holsterObject = null;                                     // a holster on the body: drawn only while the weapon is worn
        if (def.buildHolster) {
            const H = new PlatformerMeshBuilder(); def.buildHolster(H);
            this.holsterObject = this._make("platformerHolster", PlatformerGuy.triangles(H, this, this.paintLayers), "holster-" + def.name);
        }
        if (this.animator && this.animator.addLayer) this.animator.addLayer("weapon", PlatformerWeapon.layer(this));
    }

    getRenderObjects() {
        if (!this.ready || this._flashOff) return [];
        const list = this.capOn ? [this.object, this.capObject] : [this.object];
        if (this.weaponObject && this._weaponShown) list.push(this.weaponObject);
        if (this.holsterObject && this._holsterShown) list.push(this.holsterObject);
        return list;
    }

    // Place the object and animate. `player` is a PlatformerController.
    update(player, dt) {
        if (!this.ready) return;
        const vo = player.visualOffset || { x: 0, z: 0 };   // e.g. hanging: the drawn body hugs the wall even where the box collider's corner can't
        // The drawn body turns toward the controller's facing quickly but not instantly (the physics facing is untouched).
        // A teleport (respawn) snaps it.
        const jumped = this._lastPos && Math.hypot(player.renderPos.x - this._lastPos.x, player.renderPos.y - this._lastPos.y, player.renderPos.z - this._lastPos.z) > 3;
        if (this.visYaw === undefined || jumped) this.visYaw = player.yaw;
        else this.visYaw += PlatformerController.angleDiff(this.visYaw, player.yaw) * (1 - Math.exp(-player.cfg.animation.faceRate * Math.min(dt, 0.05)));
        this._lastPos = { x: player.renderPos.x, y: player.renderPos.y, z: player.renderPos.z };
        // squished: flattened and widened, springing back with a little overshoot as squishAmount runs down
        const q = player.squishAmount || 0, wob = q > 0 ? Math.sin((1 - q) * Math.PI * 3) * 0.15 * q : 0;
        let sy = this.scale * Math.max(0.15, 1 - 0.85 * q * q - wob), sxz = this.scale * (1 + 0.45 * q * q + wob * 0.5);
        if (player.squishY !== undefined) { sy = this.scale * player.squishY; sxz = this.scale * Math.min(1.8, 2 - player.squishY); }   // flat under something
        let sx = sxz, sz = sxz;
        if (player.squishSide) {
            // pinned from the side: turn side-on to the push and go thin across it (taller and deeper to make up)
            const sq = player.squishSide, a = sq.axis;
            this.visYaw = Math.atan2(-a.z, a.x);                               // model +x (its left, (cos y, -sin y)) along the push
            sx = this.scale * sq.ratio; sy = this.scale * (1 + 0.25 * (1 - sq.ratio)); sz = this.scale * Math.min(1.7, 2 - sq.ratio);
        }
        for (const o of [this.object, this.capObject, this.weaponObject, this.holsterObject]) {
            if (!o) continue;
            o.transform.position.set(player.renderPos.x + vo.x, player.renderPos.y, player.renderPos.z + vo.z); o.rotationY = this.visYaw;
            o.transform.scale = new Vector3(sx, sy, sz);
        }
        // the weapon: always shown when it's carried on the back, otherwise only while it's out (or coming out / going away)
        this._holsterShown = !!this.weaponObject && PlatformerWeapon.worn(this.weapon, player.cfg);
        this._weaponShown = !!this.weaponObject && (this._holsterShown || !!(player.ranged && player.ranged.t > 0));
        this._flashT = (this._flashT || 0) + dt;
        this._flashOff = player.invuln > 0 && player.actionName !== "dead" && Math.floor(this._flashT / 0.07) % 2 === 1;   // flash while invincible
        if (this.showBind) this.pose.reset();              // dev: look at the authored T-pose
        else this.animator.update(player, dt);
        this.update2(dt);
    }

    // Pose -> joint matrices (world pose * inverse bind).
    update2() {
        const p = this.pose;
        p.update();
        for (let i = 0; i < this.skeleton.count; i++) {
            const q = { x: p.worldQX[i], y: p.worldQY[i], z: p.worldQZ[i], w: p.worldQW[i] };
            // t = worldPos - R * restPos
            const rr = PlatformerRig.qrot(q, this.restX[i], this.restY[i], this.restZ[i]);
            Matrix4.fromRotationTranslation(this.jointMatrices[i], q, { x: p.worldX[i] - rr.x, y: p.worldY[i] - rr.y, z: p.worldZ[i] - rr.z });
        }
    }

    // ---------------------------------------------------------------- quaternion helpers (plain {x,y,z,w})
    static qmul(a, b) {
        return { x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y, y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
                 z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w, w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z };
    }
    static qinv(q) { return { x: -q.x, y: -q.y, z: -q.z, w: q.w }; }
    static qrot(q, x, y, z) {
        const tx = 2 * (q.y * z - q.z * y), ty = 2 * (q.z * x - q.x * z), tz = 2 * (q.x * y - q.y * x);
        return { x: x + q.w * tx + (q.y * tz - q.z * ty), y: y + q.w * ty + (q.z * tx - q.x * tz), z: z + q.w * tz + (q.x * ty - q.y * tx) };
    }
    static qaxis(ax, ay, az, angle) { const s = Math.sin(angle / 2); return { x: ax * s, y: ay * s, z: az * s, w: Math.cos(angle / 2) }; }
    // Rotation by rx about X, then ry about Y, then rz about Z (q = qz * qy * qx).
    static qeuler(rx, ry, rz) {
        const qx = PlatformerRig.qaxis(1, 0, 0, rx), qy = PlatformerRig.qaxis(0, 1, 0, ry), qz = PlatformerRig.qaxis(0, 0, 1, rz);
        return PlatformerRig.qmul(qz, PlatformerRig.qmul(qy, qx));
    }
    // Shortest-arc rotation taking unit vector a to unit vector b.
    static qarc(a, b) {
        const d = a.x * b.x + a.y * b.y + a.z * b.z;
        if (d > 0.999999) return { x: 0, y: 0, z: 0, w: 1 };
        if (d < -0.999999) { const ax = Math.abs(a.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 }; const c = { x: a.y * ax.z - a.z * ax.y, y: a.z * ax.x - a.x * ax.z, z: a.x * ax.y - a.y * ax.x }; const l = Math.hypot(c.x, c.y, c.z); return { x: c.x / l, y: c.y / l, z: c.z / l, w: 0 }; }
        const c = { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x };
        const q = { x: c.x, y: c.y, z: c.z, w: 1 + d }, l = Math.hypot(q.x, q.y, q.z, q.w);
        return { x: q.x / l, y: q.y / l, z: q.z / l, w: q.w / l };
    }

    // Is the BODY really one mesh? Counts connected pieces (triangles sharing a welded vertex) and open edges (an edge used by
    // only one triangle). One piece and zero open edges = one watertight mesh.
    static analyzeMesh(triangles) {
        const key = (v) => Math.round(v.x * 1e4) + "," + Math.round(v.y * 1e4) + "," + Math.round(v.z * 1e4);
        const ids = new Map(), parent = [];
        const id = (v) => { const k = key(v); let i = ids.get(k); if (i === undefined) { i = parent.length; ids.set(k, i); parent.push(i); } return i; };
        const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
        const edges = new Map();
        for (const t of triangles) {
            const a = id(t.vertices[0]), b = id(t.vertices[1]), c = id(t.vertices[2]);
            for (const [p, q] of [[a, b], [b, c], [c, a]]) {
                parent[find(p)] = find(q);
                const e = p < q ? p + "_" + q : q + "_" + p; edges.set(e, (edges.get(e) || 0) + 1);
            }
        }
        const roots = new Set(); for (let i = 0; i < parent.length; i++) roots.add(find(i));
        let open = 0, over = 0; for (const n of edges.values()) { if (n === 1) open++; else if (n > 2) over++; }
        return { pieces: roots.size, vertices: parent.length, triangles: triangles.length, openEdges: open, nonManifoldEdges: over };
    }
}
