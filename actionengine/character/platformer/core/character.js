// actionengine/character/platformer/core/character.js — the whole platformer character as one object: controller + camera + rig + shadow + audio.
//
// The game keeps the world, the level and the input. Per frame:
//
//   const pc = new PlatformerCharacter(world, renderer3D, { position, yaw, audio });
//
//   action_fixed_update(dt):                         // fixed rate
//       movers.update(dt); world.fixed_update(dt);   // kinematic platforms first, then physics (the game owns these)
//       pc.fixedUpdate(PlatformerInput.sample(input, pc.camera.inputYaw), dt);
//
//   action_draw(alpha):                              // every frame
//       pc.draw(engineCamera, alpha, frameDt, camInput);
//       scene.push(...pc.getRenderObjects());
//
// Drawing between fixed ticks: fixedUpdate() stores each tick's position (controller.captureRenderState) and draw()
// puts controller.renderPos alpha of the way between the last two. The camera, rig and shadow read renderPos; the
// physics position (controller.pos) is never moved for drawing.
//
// Components (each on unless turned off in options): rig (the painted skinned character; a box stands in until it is
// built), shadow, audio (needs the engine's audio system), camera (camera: false for NPCs and extra characters: draw() then
// leaves the engine camera alone; pass it anyway and the head looks toward it, or null).

class PlatformerCharacter {
    /**
     * @param {ActionPhysicsWorld3D} world
     * @param {ActionRenderer3D} renderer3D
     * @param {Object} o
     * @param {{x,y,z}} o.position      spawn (feet)
     * @param {number}  o.yaw           spawn facing
     * @param {{x,y,z}} o.respawn       where death and falling out of the world put you (default: position)
     * @param {Object}  o.config        overrides for PLATFORMER_DEFAULTS
     * @param {Object}  o.audio         the engine's audio system; omit or false for no sound
     * @param {Object}  o.audioOptions  PlatformerAudio options (default { volume: 0.3 })
     * @param {boolean} o.rig           false: no character model (draw your own from controller state)
     * @param {Object}  o.rigOptions    PlatformerRig options, e.g. { animator: (rig) => yourAnimator }
     * @param {boolean} o.shadow        false: no drop shadow
     * @param {boolean} o.shotFX        false: don't draw shots, muzzle flash and smoke (draw your own from the events)
     * @param {boolean} o.camera        false: no camera (NPCs, extra characters)
     * @param {number}  o.killY         below this height you're put back at respawn (default -30; null: never)
     */
    constructor(world, renderer3D, o = {}) {
        this.world = world;
        const pos = o.position || { x: 0, y: 1, z: 0 };
        this.respawnPoint = o.respawn || { x: pos.x, y: pos.y, z: pos.z };
        this.killY = o.killY === undefined ? -30 : o.killY;

        this.controller = new PlatformerController(world, { position: pos, yaw: o.yaw || 0, respawn: this.respawnPoint, config: o.config });
        const cfg = this.controller.cfg;
        this.camera = null;
        if (o.camera !== false) {
            this.camera = new PlatformerCamera(world, cfg.camera);
        }

        this.shadow = o.shadow === false ? null : new PlatformerShadow(world, cfg.shadow);
        this.sfx = o.audio ? new PlatformerAudio(o.audio, o.audioOptions || { volume: 0.3 }) : null;
        this.shotFX = o.shotFX === false ? null : new PlatformerShotFX();   // balls, muzzle flash and smoke (character/shots.js)
        this.listeners = [];                                  // extra event listeners: fn(event, controller)

        this.rig = null;
        if (o.rig !== false) {
            this.rig = new PlatformerRig(renderer3D, o.rigOptions || {});
            this.rig.whenReady().then(() => { if (this.rig.animator && this.rig.animator.addLayer) this.rig.animator.addLayer("carry", PlatformerCarrying.layer(this.rig)); })
                .catch((e) => console.error("[Platformer] rig failed to build", e));
            // a box with a nose stands in until the rig is built
            const b = cfg.body;
            this._standIn = new ActionPhysicsBox3D(b.width, b.height, b.depth, 0, new Vector3(0, 5, 0), "#d84a3a", { isVisible: true });
            this._standInNose = new ActionPhysicsBox3D(0.16, 0.16, 0.3, 0, new Vector3(0, 5, 0), "#f2d65c", { isVisible: true });
            this._standIn.isStatic = false; this._standInNose.isStatic = false;
        }
    }

    get cfg() { return this.controller.cfg; }

    // Carry a weapon (PlatformerWeapon.musket(), your own definition, or null). Drawn and put away with the weapon button;
    // see weapon.js and ranged.js.
    setWeapon(def) { this.setWeapons(def ? [def] : []); }
    // Carry several: the scroll wheel / gamepad Select step through them, number keys pick one (ranged.js). `index`: the
    // one to start with. Each keeps its own ammo.
    setWeapons(list, index = 0) {
        const c = this.controller;
        c.weapons = (list || []).filter(Boolean);
        c.weaponIndex = c.weapons.length ? Math.min(index, c.weapons.length - 1) : -1;
        c.weapon = c.weaponIndex >= 0 ? c.weapons[c.weaponIndex] : null;
        if (c.ranged) {
            c.ranged.bag = []; c.ranged.pending = -1;
            if (!c.weapon) { c.ranged.out = false; c.ranged.t = 0; }
            PlatformerRanged.arm(c);
        }
        if (this.rig) this.rig.setWeapon(c.weapon);
    }
    // More spare ammo for the carried weapon (it has to have a limit: `ammo` not null)
    addAmmo(n) {
        const r = this.controller.ranged;
        if (r && r.spare !== null) { r.spare += n; this.controller.emit("ammo", { spare: r.spare, added: n }); }
    }

    // One fixed tick: step the controller (after the game has stepped the world), hand its events out, store the
    // position for drawing between ticks.
    fixedUpdate(cmd, dt) {
        const c = this.controller;
        c.step(cmd, dt);
        for (const ev of c.events) {
            if (this.camera) this.camera.onEvent(ev, c);
            if (this.sfx) this.sfx.handle(ev);
            if (this.shotFX) this.shotFX.handle(ev);
            for (const fn of this.listeners) fn(ev, c);
        }
        c.events.length = 0;
        if (this.sfx) this.sfx.update(c, dt);
        if (this.killY !== null && c.pos.y < this.killY) this.teleport(this.respawnPoint.x, this.respawnPoint.y, this.respawnPoint.z);
        c.captureRenderState();
    }

    // Every frame: place the character between its last two ticks, then the camera, rig and shadow.
    // camInput: { stickX, stickY, keyYaw, mouseDX, mouseDY, zoom, angle, look } (PlatformerInput.sampleCamera).
    draw(engineCamera, alpha, frameDt, camInput) {
        const c = this.controller;
        c.updateRenderPos(typeof alpha === "number" ? alpha : 1);
        if (this.camera) {
            this.camera.setContext((c.action && c.action.camera) || null);
            this.camera.update(engineCamera, c, frameDt, camInput || PlatformerCharacter.NO_CAMERA_INPUT);
        }

        c.aimW = this.camera ? this.camera.aimW || 0 : 0;           // for the pose: how far into aiming, and at what
        c.aimPoint = this.camera ? this.camera.aimPoint : null;
        if (this.rig) {
            if (this.rig.ready && this.rig.weapon !== (c.weapon || null)) this.rig.setWeapon(c.weapon);   // switched (ranged.js)
            this.rig.update(c, frameDt);
            if (this.rig.animator) this.rig.animator.lookTarget = c.aiming && c.aimPoint ? c.aimPoint : (engineCamera ? engineCamera.position : null);
            if (!this.rig.ready) {
                const r = c.renderPos, b = c.cfg.body;
                this._standIn.position = new Vector3(r.x, r.y + b.height / 2, r.z);
                this._standInNose.position = new Vector3(r.x + Math.sin(c.yaw) * (b.width / 2 + 0.1), r.y + b.height * 0.7, r.z + Math.cos(c.yaw) * (b.width / 2 + 0.1));
                this._standInNose.rotationY = c.yaw;
            }
        }
        if (this.shadow) this.shadow.update(c, this.rig);
        if (this.shotFX) this.shotFX.update(c, typeof alpha === "number" ? alpha : 1, frameDt || 0);
    }

    // The character's render objects for this frame (nothing in first person).
    getRenderObjects() {
        const out = [];
        if (this.rig && !(this.camera && this.camera.firstPerson)) {
            if (this.rig.ready) out.push(...this.rig.getRenderObjects());
            else out.push(this._standIn, this._standInNose);
        }
        if (this.shadow) out.push(...this.shadow.getRenderObjects());
        if (this.shotFX) out.push(...this.shotFX.getRenderObjects());
        return out;
    }

    // Tint the screen while the camera is under water: call after drawing the scene, with a 2D context over it (the GUI layer).
    drawScreenTint(ctx, width, height) {
        const tint = this.controller.cfg.camera.underwaterTint;
        if (!tint || !this.camera || !this.camera.underwater) return;
        ctx.fillStyle = tint;
        ctx.fillRect(0, 0, width, height);
    }

    // The crosshair in the middle of the screen while aiming (fades in with the aim camera). Call after drawing the scene,
    // with a 2D context over it. Replace it to draw your own; camera.aimW (0..1) is how far into aiming the camera is.
    drawCrosshair(ctx, width, height) {
        const w = this.camera ? this.camera.aimW || 0 : 0;
        if (w < 0.05) return;
        const x = width / 2, y = height / 2, r = 7, gap = 3;
        ctx.save();
        ctx.globalAlpha = w;
        ctx.lineCap = "round";
        for (const [col, lw] of [["rgba(0,0,0,0.6)", 4], ["#ffffff", 2]]) {
            ctx.strokeStyle = col; ctx.lineWidth = lw;
            ctx.beginPath();
            ctx.moveTo(x - r - gap, y); ctx.lineTo(x - gap, y); ctx.moveTo(x + gap, y); ctx.lineTo(x + r + gap, y);
            ctx.moveTo(x, y - r - gap); ctx.lineTo(x, y - gap); ctx.moveTo(x, y + gap); ctx.lineTo(x, y + r + gap);
            ctx.stroke();
        }
        ctx.restore();
    }

    teleport(x, y, z) { this.controller.teleport(x, y, z); }

    // Take the character out of its world (its collision box, so others stop bumping into it). Stop drawing it too.
    destroy() { this.controller.destroy(); }
}

// camera input when the game passes none (nothing pressed)
PlatformerCharacter.NO_CAMERA_INPUT = { stickX: 0, stickY: 0, keyYaw: 0, mouseDX: 0, mouseDY: 0, zoom: false, angle: false, look: false };
