// actionengine/character/platformer/core/input.js — PlatformerInput: engine input -> the controller's pure-data command.
// Bindings are data (logical engine actions), merged over the defaults; the controller never reads
// input itself. Analog stick magnitude is kept (walk vs run, and slow creeping).

class PlatformerInput {
    static sample(input, camYaw, bindings) {
        PlatformerInput._input = input;
        const b = bindings ? { ...PlatformerInput.DEFAULT_BINDINGS, ...bindings } : PlatformerInput.DEFAULT_BINDINGS;
        let x = 0, y = 0;
        if (input.isKeyPressed(b.right)) x += 1;
        if (input.isKeyPressed(b.left)) x -= 1;
        if (input.isKeyPressed(b.forward)) y += 1;
        if (input.isKeyPressed(b.back)) y -= 1;
        let analog = false;
        if (input.getVector) {
            const v = input.getVector("leftAnalog");
            if (v) { x += v.x; y += -v.y; if (Math.hypot(v.x, v.y) > 0.15) analog = true; }
        }
        const m = Math.sqrt(x * x + y * y);
        if (m > 1) { x /= m; y /= m; }
        const crouchPad = PlatformerInput._padDown(input, b.crouchPads);
        const crouchPadPressed = PlatformerInput._edge("crouchPad", crouchPad);
        // crouch is read from its key itself: its engine action is shared with the gamepad's Select (weapon switching here)
        const crouchKey = !!(input.isRawKeyPressed && input.isRawKeyPressed(b.crouchKey));
        // weapons: the wheel steps through them (a notch at a time), Select steps forward, number keys pick one
        let weaponStep = 0, weaponSelect = -1;
        if (b.weaponWheel && input.consumeWheelSteps) { const w = input.consumeWheelSteps(); if (w && w.y) weaponStep = Math.sign(w.y); }
        if (PlatformerInput._edge("weaponNext", PlatformerInput._padDown(input, b.weaponNextPads))) weaponStep = 1;
        (b.weaponKeys || []).forEach((k, i) => { if (PlatformerInput._edge("weaponKey" + i, !!(input.isRawKeyPressed && input.isRawKeyPressed(k)))) weaponSelect = i; });
        const fireHeld = (PlatformerInput.isPointerLocked() && !!(input.isLeftMouseButtonDown && input.isLeftMouseButtonDown())) || PlatformerInput._padDown(input, b.firePads);
        return {
            moveX: x, moveY: y,
            camYaw,
            jumpPressed: input.isKeyJustPressed(b.jump),
            jumpHeld: input.isKeyPressed(b.jump),
            run: input.isKeyPressed(b.run) || analog,   // a stick runs by tilt: full tilt = run speed, a gentle tilt walks
            crouch: crouchKey || crouchPad,
            crouchPressed: PlatformerInput._edge("crouchKey", crouchKey) || crouchPadPressed,
            weaponStep, weaponSelect,
            weaponPressed: PlatformerInput._edge("weapon", !!(input.isRawKeyPressed && input.isRawKeyPressed(b.weaponKey)) || PlatformerInput._padDown(input, b.weaponPads)),
            aim: (PlatformerInput.isPointerLocked() && !!(input.isRightMouseButtonDown && input.isRightMouseButtonDown())) || PlatformerInput._padDown(input, b.aimPads),
            attackPressed: PlatformerInput._edge("attack_" + b.attackKey + "_" + b.attackPad, PlatformerInput._attackDown(input, b)),
            // fire: the left button while the cursor is locked (the click that locks it doesn't fire), or a gamepad trigger
            fireHeld, firePressed: PlatformerInput._edge("fire", fireHeld),
            reloadPressed: PlatformerInput._edge("reload", !!(input.isRawKeyPressed && input.isRawKeyPressed(b.reloadKey)) || PlatformerInput._padDown(input, b.reloadPads)),
            camPitch: 0
        };
    }

    // Camera controls: right stick, Q/E held, or the mouse while the cursor is locked turn the camera; Z zooms out / back
    // in, F toggles the far and near cameras, V or R3 (right stick click) toggles first-person look. Edges come once per press.
    // Clicking the game locks the cursor (Esc unlocks it: the browser's rule). `capturesPointer(x, y)`: optional, true where
    // your UI takes the click, so clicking a panel doesn't lock.
    static sampleCamera(input, bindings, capturesPointer) {
        const b = bindings ? { ...PlatformerInput.CAMERA_BINDINGS, ...bindings } : PlatformerInput.CAMERA_BINDINGS;
        const raw = (k) => !!(input.isRawKeyPressed && input.isRawKeyPressed(k));
        const edge = (name, down) => { const k = "cam_" + name + "_" + b[name]; const was = PlatformerInput._held[k]; PlatformerInput._held[k] = down; return down && !was; };
        let sx = 0, sy = 0;
        if (input.getVector) { const v = input.getVector("rightAnalog"); if (v) { sx = v.x; sy = v.y; } }
        // a click on the game (not on UI) locks the cursor
        PlatformerInput._input = input;
        if (!PlatformerInput.isPointerLocked() && PlatformerInput.pointerLock && input.isLeftMouseButtonJustPressed && input.isLeftMouseButtonJustPressed()) {
            const p = input.getPointerPosition ? input.getPointerPosition() : null;
            if (!(p && capturesPointer && capturesPointer(p.x, p.y))) PlatformerInput.lockPointer();
        }
        // the mouse's movement while locked (the engine adds it up between reads)
        const m = input.consumeLockedPointerMovement ? input.consumeLockedPointerMovement() : { x: 0, y: 0 };
        // the raw stick: the camera applies its dead zone (cfg.camera.stickDeadzone)
        return {
            stickX: sx, stickY: sy,
            keyYaw: (raw(b.rotateRight) ? 1 : 0) - (raw(b.rotateLeft) ? 1 : 0),
            zoom: edge("zoom", raw(b.zoom)),
            angle: edge("angle", raw(b.angle)),
            look: edge("look", raw(b.look) || PlatformerInput._padDown(input, b.lookPads)),
            mouseDX: m.x || 0, mouseDY: m.y || 0
        };
    }

    // Cursor lock. Locking only works from a click or key press (a browser rule); UI should unlock when it opens and lock
    // again when it closes. Set PlatformerInput.pointerLock = false to never lock on a click.
    static lockPointer() {
        if (PlatformerInput._input) return PlatformerInput._input.lockPointer();
        // before the first frame there is no input handler to ask yet
        if (document.pointerLockElement || !document.body.requestPointerLock) return;
        const r = document.body.requestPointerLock(); if (r && r.catch) r.catch(() => {});
    }
    static unlockPointer() { if (PlatformerInput._input) PlatformerInput._input.unlockPointer(); else if (document.pointerLockElement) document.exitPointerLock(); }
    static isPointerLocked() { return !!document.pointerLockElement; }

    // the attack button: a raw key (X) or gamepad button 2 (X on Xbox / Square on PlayStation)
    static _attackDown(input, b) {
        if (input.isRawKeyPressed && input.isRawKeyPressed(b.attackKey)) return true;
        return !!(input.isGamepadButtonPressed && input.isGamepadButtonPressed(b.attackPad));
    }
    // any of a list of gamepad buttons, read raw (their engine actions are shared with keyboard keys)
    static _padDown(input, pads) {
        if (!pads || !input.isGamepadButtonPressed) return false;
        for (const i of pads) if (input.isGamepadButtonPressed(i)) return true;
        return false;
    }
    static _edge(name, down) { const was = PlatformerInput._held["cmd_" + name]; PlatformerInput._held["cmd_" + name] = down; return down && !was; }

    // A command that does nothing (useful for tests and for frozen/dead states).
    static neutral(camYaw = 0) {
        return { moveX: 0, moveY: 0, camYaw, jumpPressed: false, jumpHeld: false, run: false, crouch: false, crouchPressed: false, weaponPressed: false, weaponStep: 0, weaponSelect: -1, aim: false, attackPressed: false, fireHeld: false, firePressed: false, reloadPressed: false, camPitch: 0 };
    }
}

PlatformerInput.DEFAULT_BINDINGS = {
    forward: "DirUp", back: "DirDown", left: "DirLeft", right: "DirRight",
    jump: "Action1",   // Space
    run: "Action2",    // Shift
    crouchKey: "KeyC", // C (read raw: its engine action is shared with the gamepad's Select)
    crouchPads: [4, 5], // gamepad L1 / R1 (bumpers)
    attackKey: "KeyX", // X
    attackPad: 2,      // gamepad X / Square
    aimPads: [6],      // gamepad L2 (held); with the mouse, the right button aims while the cursor is locked
    weaponKey: "KeyG", // weapon out / away
    weaponPads: [3],   // gamepad Y / Triangle (read raw: its engine action is shared with Q)
    firePads: [7],     // gamepad R2 (with the mouse: the left button, while the cursor is locked)
    reloadKey: "KeyR",
    reloadPads: [],    // with the weapon out, the attack button (X / gamepad X) also reloads
    weaponWheel: true, // the scroll wheel steps through the weapons (PlatformerCharacter.setWeapons)
    weaponNextPads: [8], // gamepad Select / View / Share: the next weapon
    weaponKeys: ["Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "Digit6", "Digit7", "Digit8", "Digit9"]   // pick weapon 1..9
};

PlatformerInput._held = {};
PlatformerInput.pointerLock = true;
PlatformerInput._input = null;         // the engine's input handler, from the first frame on
PlatformerInput.CAMERA_BINDINGS = {
    rotateLeft: "KeyQ", rotateRight: "KeyE", zoom: "KeyZ", angle: "KeyF", look: "KeyV",
    lookPads: [11]     // gamepad R3 (right stick click)
};

