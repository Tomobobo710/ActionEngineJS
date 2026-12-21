// demos/platformer/demo.js — the platformer character controller demo: Ember Keep (keep_*.js), and the test arena with
// ?level=arena (arena.js, meshcourse.js; L switches). The controller lives in actionengine/character/platformer (README.md).
//
// Controls: WASD move · Shift run · Space jump · C crouch (in air: ground pound) · G weapon out/away · right mouse / L2 aim · left mouse / R2 fire · R reload · wheel / 1 / 2 / pad Select switch weapon · K respawn · T tuning panel
// Camera: click-and-drag, right stick, or hold Q/E to turn it · Z zoom out/in · F far/near · hold V look around

class Game {
    static WIDTH = 1280;
    static HEIGHT = 720;

    constructor(canvases, input, audio) {
        this.input = input;
        this.audio = audio;
        this.canvases = canvases;
        this.gameCanvas = canvases.gameCanvas;
        this.guiCtx = canvases.guiCtx;

        this.renderer3D = new ActionRenderer3D(this.gameCanvas);
        this.camera = new ActionCamera();
        this.camera.fov = Math.PI * 0.38;
        this.camera.near = 0.1;
        this.renderer3D.applyLightingProfile(new ActionLightingProfile({
            autoFit: true, sun: { direction: [-0.6, -1.0, -0.4], intensity: 2.6 }, range: 120, ambient: 0.55
        }));

        this.world = new ActionPhysicsWorld3D();
        this.movers = new KeepMovers(this.world);
        // which level: Ember Keep by default; ?level=arena is the test arena (L switches and reloads)
        this.levelName = new URLSearchParams(location.search).get("level") === "arena" ? "arena" : "keep";
        let spawnYaw = Math.PI;
        if (this.levelName === "arena") {
            this.arena = PlatformerArena.build(this.world);
            this.meshCourse = PlatformerMeshCourse.build(this.world);   // the same kinds of features, as ONE triangle mesh (east)
            PlatformerArena.addMovers(this.world, this.movers);
            this.spawn = { x: 0, y: 0.5, z: 26 };
        } else {
            this.level = KeepLevel.build(this.world, this.movers);
            this.spawn = this.level.spawn; spawnYaw = this.level.spawnYaw;
            const dbg = new URLSearchParams(location.search);
            if (!dbg.has("nolighting")) this.renderer3D.applyLightingProfile(new ActionLightingProfile(this.level.lighting));
            this.camera.far = 1000;
            if (!dbg.has("nolights")) for (const l of this.level.lights) { try { this.renderer3D.lightManager.createPointLight(new Vector3(l.pos.x, l.pos.y, l.pos.z), new Vector3(l.color[0], l.color[1], l.color[2]), l.intensity, l.radius, false); } catch (e) { console.warn("[Keep] point light", e); } }
            this.levelReady = false;
            this.level.kit.finish(this.renderer3D.gl).then(() => { this.levelReady = true; }).catch((e) => console.error("[Keep] level build failed", e));
        }

        // the character: controller, camera, painted skinned rig, shadow and sound in one object (actionengine/character/platformer/core/character.js)
        this.pc = new PlatformerCharacter(this.world, this.renderer3D, {
            position: this.spawn, yaw: spawnYaw, audio
        });
        this.pc.setWeapons([PlatformerWeapon.musket(), PlatformerWeapon.waterPistol(), PlatformerWeapon.bat(), PlatformerWeapon.dagger(), PlatformerWeapon.swordAndShield(), PlatformerWeapon.trashLidShield()]);   // G / Y draws; wheel, 1-6, Select switch
        // enemies (actionengine/character/platformer/core/enemies.js): the arena's demo set; they come back when you respawn
        this.enemies = new PlatformerEnemies(this.world, { sfx: this.pc.sfx });
        if (this.arena) PlatformerArena.addEnemies(this.enemies);
        this.enemies.attach(this.pc);
        this.player = this.pc.controller;   // short names for the HUD, tuning panel and tests
        this.cam = this.pc.camera;

        this.ui = new ActionUI(canvases, input);
        this.tuning = PlatformerTuning.forCharacter(this.ui, this.pc);
        this._tHeld = false;
        this.rig = this.pc.rig;

        this.camInput = { stickX: 0, stickY: 0, keyYaw: 0, mouseDX: 0, mouseDY: 0, zoom: false, angle: false, look: false };
        this.cmdOverride = null; // tests can drive the character with this
        this._cmd = PlatformerInput.neutral();

        window.__game = this;
    }

    action_update(dt) {
        const ci = PlatformerInput.sampleCamera(this.input, null, (x, y) => this.tuning.capturesPointer(x, y)), c2 = this.camInput;
        c2.zoom = c2.zoom || ci.zoom; c2.angle = c2.angle || ci.angle;
        c2.stickX = ci.stickX; c2.stickY = ci.stickY; c2.keyYaw = ci.keyYaw; c2.look = c2.look || ci.look;
        c2.mouseDX += ci.mouseDX; c2.mouseDY += ci.mouseDY;   // add up across updates until the next draw
        if (this.input.isRawKeyPressed && this.input.isRawKeyPressed("KeyK")) this.player.teleport(this.spawn.x, this.spawn.y, this.spawn.z);
        const t = !!(this.input.isRawKeyPressed && this.input.isRawKeyPressed("KeyT"));
        if (t && !this._tHeld) {                                   // the panel needs the cursor: unlock while it's open
            this.tuning.toggle();
            if (this.tuning.visible) PlatformerInput.unlockPointer(); else PlatformerInput.lockPointer();
        }
        this._tHeld = t;
        this.tuning.update(dt);
        const l = !!(this.input.isRawKeyPressed && this.input.isRawKeyPressed("KeyL"));
        if (l && !this._lHeld) location.search = this.levelName === "arena" ? "" : "?level=arena";
        this._lHeld = l;
    }

    action_fixed_update(dt) {
        this.movers.update(dt);   // kinematic platforms first,
        this.enemies.fixedUpdate(dt, this.pc.controller);   // enemies move like platforms (before the world steps)
        this.world.fixed_update(dt);
        const cmd = this.cmdOverride || PlatformerInput.sample(this.input, this.cam.inputYaw);
        if (this.cmdOverride) cmd.camYaw = this.cam.inputYaw;
        this._cmd = cmd;
        this.pc.fixedUpdate(cmd, dt);
    }

    action_draw(alpha) {
        const now = performance.now(), frameDt = this._lastDraw ? (now - this._lastDraw) / 1000 : 1 / 60;
        this._lastDraw = now;
        const ci = this.camInput;
        this.pc.draw(this.camera, alpha, frameDt, ci);              // character drawn between physics ticks (alpha)
        ci.zoom = false; ci.angle = false; ci.look = false; ci.mouseDX = 0; ci.mouseDY = 0;
        if (this.debugCam) { this.camera.position = new Vector3(this.debugCam.x, this.debugCam.y, this.debugCam.z); this.camera.target = new Vector3(this.debugCam.tx, this.debugCam.ty, this.debugCam.tz); }   // dev: pin the camera

        const scene = Array.from(this.world.objects);
        if (this.level) { this.level.kit.update(); if (this.levelReady) scene.push(...this.level.kit.visibleObjects()); }
        scene.push(...this.pc.getRenderObjects());
        this.enemies.update(alpha, frameDt); scene.push(...this.enemies.getRenderObjects());
        this.renderer3D.render({ renderableObjects: scene, camera: this.camera, clearColor: this.level ? this.level.clearColor : undefined });
        // frame rate: frames counted over each half second (and the worst frame in it, which is what you feel as a hitch)
        const fc = this._fps || (this._fps = { n: 0, t: 0, worst: 0, fps: 0, ms: 0 });
        fc.n++; fc.t += frameDt; fc.worst = Math.max(fc.worst, frameDt);
        if (fc.t >= 0.5) { fc.fps = fc.n / fc.t; fc.ms = fc.worst * 1000; fc.n = 0; fc.t = 0; fc.worst = 0; }
        this._hud();
        this.tuning.draw();
    }

    _hud() {
        const ctx = this.guiCtx, p = this.player;
        ctx.clearRect(0, 0, Game.WIDTH, Game.HEIGHT);
        this.pc.drawScreenTint(ctx, Game.WIDTH, Game.HEIGHT);         // blue while the camera is under water
        this.pc.drawCrosshair(ctx, Game.WIDTH, Game.HEIGHT);          // while aiming
        ctx.fillStyle = "rgba(8,10,16,0.65)"; ctx.fillRect(10, 10, 330, 146);
        ctx.fillStyle = "#e8e8f0"; ctx.font = "13px monospace";
        ctx.fillText("action: " + p.actionName + (p.grounded ? "  (grounded)" : "  (air)"), 20, 30);
        ctx.fillText("speed: " + Math.hypot(p.vel.x, p.vel.z).toFixed(2) + "  vy: " + p.vel.y.toFixed(2), 20, 48);
        ctx.fillText("pos: " + p.pos.x.toFixed(1) + ", " + p.pos.y.toFixed(1) + ", " + p.pos.z.toFixed(1), 20, 66);
        const fc = this._fps || { fps: 0, ms: 0 };
        ctx.fillText("fps: " + fc.fps.toFixed(0) + "  worst frame: " + fc.ms.toFixed(1) + " ms", 20, 84);
        // camera: which way it looks as a compass bearing (north = -z, east = +x), plus its orbit numbers
        const cam = this.cam, lx = Math.sin(cam.inputYaw), lz = Math.cos(cam.inputYaw);
        const brg = (Math.atan2(lx, -lz) * 180 / Math.PI + 360) % 360;
        const card = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(brg / 45) % 8];
        ctx.fillText("cam looking: " + card + " (" + brg.toFixed(0) + "°)", 20, 108);
        ctx.fillText("cam pitch: " + (cam.pitch * 180 / Math.PI).toFixed(0) + "°  dist: " + cam.dist.toFixed(2) + " m", 20, 126);
        ctx.fillText("cam focus: " + cam.focus.x.toFixed(1) + ", " + cam.focus.y.toFixed(1) + ", " + cam.focus.z.toFixed(1), 20, 144);
        if (p.cfg.health.enabled) {                                        // health pips, top right
            const n = p.cfg.health.max, r = 11, x0 = Game.WIDTH - 20 - n * (r * 2 + 6), y = 26;
            for (let i = 0; i < n; i++) {
                ctx.beginPath(); ctx.arc(x0 + i * (r * 2 + 6) + r, y, r, 0, Math.PI * 2);
                ctx.fillStyle = i < p.health ? (p.health <= 2 ? "#e0483a" : "#58c860") : "rgba(20,24,30,0.6)"; ctx.fill();
                ctx.lineWidth = 2; ctx.strokeStyle = "rgba(255,255,255,0.8)"; ctx.stroke();
            }
        }
    }
}
