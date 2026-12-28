//actionengine/camera/actioncamera.js
/**
 * Where the picture is taken from: position, target, up, fov. Set them yourself every frame and that is all there is to it.
 *
 * Everything below is there to be used or left alone. It needs camera.update(dt) once a frame.
 *
 *   camera.shake(0.5)                               a blow: shakes, and dies away. 0.1 a tap, 1 an earthquake
 *   camera.rumble = 0.1                             shakes for as long as it is set (an engine, a waterfall)
 *   camera.handheld = 1                             somebody is holding it: a slow sway
 *   camera.roll = 0.1                               tilted, in radians
 *   camera.glideTo({ position, target }, dt, 5)     call every frame: gets there smoothly, wherever it goes (a follow camera)
 *   camera.moveTo({ position, target, fov }, { duration: 2, ease: "inOut" })
 *   camera.play([shot, shot ...], { onEnd })        a cutscene; camera.playing is true until it is over
 *   camera.stop({ finish: true })                   skip it: straight to how it ends
 *   camera.motion = (time, dt, camera) => ({ position: [x, y, z], target, roll, fov })      a movement of your own, added like the shake
 *
 * A shot: { duration, to, from, ease, onStart }, or { duration, view: (u, seconds, camera) => pose } to work it out yourself.
 *   from, to   poses: any of { position, target, fov, roll }. With `from` it is a cut to there; without, it goes on from where the camera is.
 *   A point is a Vector3, [x, y, z], something with a .position, or a function giving one of those: those last two are followed as they move.
 *   ease       "inOut", "in", "out", "linear", "overshoot", or a function of 0 .. 1. ActionCamera.EASE is the list: add to it.
 *
 * Shake, sway, roll and `motion` only show in the picture. camera.position and camera.target stay what the game set.
 * seen() says where the picture is really taken from.
 */
class ActionCamera {
    // What near and far are for a camera that doesn't say
    static NEAR = 0.1;
    static FAR = 10000;
    static nearOf(camera) { return (camera && camera.near) || ActionCamera.NEAR; }
    static farOf(camera) { return (camera && camera.far) || ActionCamera.FAR; }

    /** The projection everything in the scene is drawn with. */
    static projection(camera, aspect, out = Matrix4.create()) {
        return Matrix4.perspective(out, camera.fov, aspect, ActionCamera.nearOf(camera), ActionCamera.farOf(camera));
    }

    static EASE = {
        linear: (u) => u,
        in: (u) => u * u * u,
        out: (u) => 1 - Math.pow(1 - u, 3),
        inOut: (u) => u * u * (3 - 2 * u),
        overshoot: (u) => 1 + 2.7 * Math.pow(u - 1, 3) + 1.7 * Math.pow(u - 1, 2)
    };

    constructor(position, target) {
        this.position = position || new Vector3(0, 1, -2);
        this.target = target || new Vector3();
        this.up = new Vector3(0, 1, 0);
        this.yaw = 0;
        this.pitch = Math.PI / 6;
        this.fov = Math.PI * 0.35;
        this.near = 0;                  // 0: ActionCamera.NEAR
        this.far = ActionCamera.FAR;    // nothing further away than this is drawn
        // Add new camera control properties
        this.movementSpeed = 4;
        this.pitchSpeed = Math.PI;
        this.isDetached = false;

        this.roll = 0;
        this.rumble = 0;
        this.handheld = 0;
        this.motion = null;
        this.shakeDecay = 6.5;          // how fast a shake dies away: the higher, the sooner
        this.shakeSpeed = 23;           // how fast it goes to and fro
        this._shake = 0;
        this._time = 0;
        this._offset = null;            // what update() worked out: { position, target, roll, fov }
        this._play = null;
    }

    // ================================================================ moves

    /** Once a frame, after the game has put the camera where it wants it. */
    update(dt) {
        this._time += dt;
        if (this._play) this._advance(dt);
        this._shake *= Math.exp(-dt * this.shakeDecay);
        if (this._shake < 1e-4) this._shake = 0;
        this._offset = this._worksOut(dt);
    }

    /** A blow. While a stronger one is still shaking, a weaker one changes nothing. */
    shake(strength = 0.5) { this._shake = Math.max(this._shake, strength); return this; }

    /** Every frame: some of the way to that pose, more the higher `rate` is (Infinity: there at once). The same at any frame rate. */
    glideTo(pose, dt, rate = 5) {
        this._mix(this._pose(this), pose, rate === Infinity ? 1 : 1 - Math.exp(-rate * dt));
        return this;
    }

    moveTo(pose, { duration = 1, ease = "inOut", onEnd } = {}) { return this.play([{ to: pose, duration, ease }], { onEnd }); }

    play(shots, { onEnd } = {}) {
        this._play = { shots: [].concat(shots), index: -1, time: 0, onEnd };
        this._next();
        if (this._play) this._advance(0);
        return this;
    }

    get playing() { return !!this._play; }

    /** End what play() or moveTo() began: where the camera is, or with `finish` where it would have ended up. */
    stop({ finish = false } = {}) {
        const play = this._play;
        if (!play) return this;
        while (finish && this._play === play) {
            this._show(play.shots[play.index], 1);
            this._next();
        }
        if (this._play === play) this._over();
        return this;
    }

    _over() {
        const { onEnd } = this._play;
        this._play = null;
        if (onEnd) onEnd(this);
    }

    _next() {
        const play = this._play;
        play.index++;
        const shot = play.shots[play.index];
        if (!shot) return this._over();
        if (shot.from) this._mix(this._pose(this), shot.from, 1);
        play.from = this._pose(this);
        if (shot.onStart) shot.onStart(this);
    }

    _advance(dt) {
        const play = this._play;
        play.time += dt;
        // (what is left over from one shot belongs to the next; an onEnd or onStart may have begun something else)
        while (this._play === play) {
            const shot = play.shots[play.index], length = shot.duration === undefined ? 1 : shot.duration;
            if (play.time < length) return this._show(shot, play.time / length);
            this._show(shot, 1);
            play.time -= length;
            this._next();
        }
    }

    _show(shot, u) {
        const length = shot.duration === undefined ? 1 : shot.duration;
        if (shot.view) return this._mix(this._pose(this), shot.view(u, u * length, this), 1);
        const ease = typeof shot.ease === "function" ? shot.ease : ActionCamera.EASE[shot.ease || "inOut"];
        if (!ease) throw new Error('ActionCamera: no ease "' + shot.ease + '"');
        // (a `from` that moves is followed as well)
        const from = shot.from ? Object.assign({}, this._play.from, shot.from) : this._play.from;
        this._mix(from, shot.to || shot.from || {}, ease(u));
    }

    _pose(from) { return { position: from.position.clone(), target: from.target.clone(), fov: from.fov, roll: from.roll }; }

    // (new vectors, never the old ones changed: the game may have given us its hero's own position)
    _mix(a, b, k) {
        for (const key of ["position", "target"]) {
            const p = ActionCamera._point(a[key]);
            if (b[key] === undefined) { this[key] = p; continue; }
            const q = ActionCamera._point(b[key]);
            this[key] = new Vector3(p.x + (q.x - p.x) * k, p.y + (q.y - p.y) * k, p.z + (q.z - p.z) * k);
        }
        for (const key of ["fov", "roll"]) this[key] = b[key] === undefined ? a[key] : a[key] + (b[key] - a[key]) * k;
    }

    static _point(p) {
        if (typeof p === "function") p = p();
        if (p.position) p = p.position;
        return Array.isArray(p) ? new Vector3(p[0], p[1], p[2]) : new Vector3(p.x, p.y, p.z);
    }

    // ================================================================ what only the picture sees

    _worksOut(dt) {
        const own = this.motion ? this.motion(this._time, dt, this) : null, s = this._shake + this.rumble, hand = this.handheld;
        if (!own && !s && !hand) return null;
        // by how far away it looks: a shake is as big on the screen from near as from far
        const t = this._time, distance = this.position.distanceTo(this.target), noise = (k, speed) => ActionCamera._noise(t * speed, k * 7.3);
        const axis = (k) => noise(k, 0.55) * 0.0035 * hand * distance + noise(k + 9, this.shakeSpeed) * s * distance * 0.12;
        const position = [axis(1) * 0.7, axis(2) * 0.7, axis(3) * 0.7], target = [axis(4), axis(5), axis(6)];
        let roll = noise(7, 0.4) * 0.006 * hand + noise(8, this.shakeSpeed * 19 / 23) * s * 0.12;
        if (own) {
            for (const [sum, key] of [[position, "position"], [target, "target"]]) {
                if (!own[key]) continue;
                const p = ActionCamera._point(own[key]);
                sum[0] += p.x; sum[1] += p.y; sum[2] += p.z;
            }
            roll += own.roll || 0;
        }
        return { position, target, roll, fov: (own && own.fov) || 0 };
    }

    /** Does the picture differ from what position, target and up say? */
    moved() { return !!(this._offset || this.roll); }

    /** Where the picture is taken from, with everything on top: { position, target, up, fov, roll }. */
    seen() {
        const o = this._offset, add = (p, d) => new Vector3(p.x + d[0], p.y + d[1], p.z + d[2]);
        const position = o ? add(this.position, o.position) : this.position.clone(), target = o ? add(this.target, o.target) : this.target.clone();
        const roll = this.roll + (o ? o.roll : 0);
        let up = this.up.clone();
        if (roll) {
            const forward = target.sub(position).normalize(), right = forward.cross(this.up).normalize();
            up = right.cross(forward).mult(Math.cos(roll)).add(right.mult(Math.sin(roll)));
        }
        return { position, target, up, fov: this.fov + (o ? o.fov : 0), roll };
    }

    /** Put the camera where seen() says until the function this gives back is called. The renderer does it round every picture. */
    applyMotion() {
        const { position, target, up, fov } = this;
        const seen = this.seen();
        Object.assign(this, { position: seen.position, target: seen.target, up: seen.up, fov: seen.fov });
        return () => { Object.assign(this, { position, target, up, fov }); };
    }

    // a smooth wander, -1 .. 1: x is time, y tells one from another
    static _noise(x, y) {
        const hash = (a, b, c) => {
            let q = Math.imul(a, 374761393) + Math.imul(b, 668265263) + Math.imul(c, 1440662683);
            q = Math.imul(q ^ (q >>> 13), 1274126177);
            return ((q ^ (q >>> 16)) >>> 0) / 4294967296;
        };
        const a = Math.floor(x), b = Math.floor(y), smooth = (t) => t * t * (3 - 2 * t), mix = (p, q, t) => p + (q - p) * t;
        const u = smooth(x - a), v = smooth(y - b), row = (c) => mix(mix(hash(a, b, c), hash(a + 1, b, c), u), mix(hash(a, b + 1, c), hash(a + 1, b + 1, c), u), v);
        return mix(row(1), row(2), 0.5) * 2 - 1;
    }

    handleDetachedInput(input, deltaTime) {
        const forward = this.target.sub(this.position).normalize();
        const right = new Vector3(forward.z, 0, -forward.x).normalize();
        const MAX_PITCH = (89.9 * Math.PI) / 180;
        const speedMultiplier = 8;
        const moveSpeed = this.movementSpeed * speedMultiplier * deltaTime;
        const rotateSpeed = Math.PI * deltaTime;
        const verticalSpeed = this.movementSpeed * speedMultiplier * deltaTime;

        // Vertical movement
        if (input.isKeyPressed("NumpadAdd")) {
            const upMove = new Vector3(0, verticalSpeed, 0);
            this.position = this.position.add(upMove);
            this.target = this.target.add(upMove);
        }
        if (input.isKeyPressed("NumpadEnter")) {
            const downMove = new Vector3(0, -verticalSpeed, 0);
            this.position = this.position.add(downMove);
            this.target = this.target.add(downMove);
        }

        // Forward/Backward & Strafe movement
        let moveDir = new Vector3(0, 0, 0);
        if (input.isKeyPressed("Numpad8")) moveDir = moveDir.add(forward);
        if (input.isKeyPressed("Numpad2")) moveDir = moveDir.add(forward.mult(-1));
        if (input.isKeyPressed("Numpad6")) moveDir = moveDir.add(right.mult(-1));
        if (input.isKeyPressed("Numpad4")) moveDir = moveDir.add(right);

        if (moveDir.length() > 0) {
            const movement = moveDir.normalize().mult(moveSpeed);
            this.position = this.position.add(movement);
            this.target = this.target.add(movement);
        }

        // Yaw rotation
        if (input.isKeyPressed("Numpad7") || input.isKeyPressed("Numpad9")) {
            const targetToCamera = this.position.sub(this.target);
            const rotationAngle = (input.isKeyPressed("Numpad7") ? 1 : -1) * rotateSpeed;
            const rotated = targetToCamera.rotateY(rotationAngle);
            this.position = this.target.add(rotated);
        }

        // Pitch control
        if (input.isKeyPressed("Numpad1") || input.isKeyPressed("Numpad3")) {
            const targetToCamera = this.position.sub(this.target);
            const distance = targetToCamera.length();
            const currentPitch = Math.asin(targetToCamera.y / distance);
            const pitchDelta = this.pitchSpeed * deltaTime * (input.isKeyPressed("Numpad1") ? 1 : -1);
            const newPitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, currentPitch + pitchDelta));

            const horizontalDistance = distance * Math.cos(newPitch);
            const verticalDistance = distance * Math.sin(newPitch);
            const horizontalDir = targetToCamera.horizontalNormalize();

            this.position = this.target.add(
                horizontalDir.mult(horizontalDistance).add(new Vector3(0, verticalDistance, 0))
            );
        }
    }

    getViewMatrix() {
        const forward = this.target.sub(this.position).normalize();
        const right = forward.cross(this.up).normalize();
        const up = right.cross(forward);

        return {
            forward,
            right,
            up,
            position: this.position
        };
    }
}
