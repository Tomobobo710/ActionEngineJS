// demos/camera_sound/camera_sound.js - ActionCamera's moves and sounds that are somewhere, on ActionEngine alone.
class Game {
    static WIDTH = 1600;
    static HEIGHT = 900;

    static NOTES = {
        start: { title: "A camera", code: `
camera = new ActionCamera(position, target);

// every frame
camera.position = ...;  camera.target = ...;    // yours
camera.update(dt);                 // only for what is below
renderer.render({ camera, renderableObjects });`, text: ["Set it yourself every frame, and ignore the rest if you like. Shake, sway and tilt only show in the picture: camera.position stays what you set. camera.seen() says where the picture is really taken from.", "Press a key: this panel shows how it is done. Walking about, listen: that is the other half of this page."] },
        Shake: { title: "Shake", code: `
camera.shake(0.5);          // 0.1 a tap, 1 an earthquake
camera.shakeDecay = 6.5;    // the higher, the sooner it is over
camera.shakeSpeed = 23;     // how fast it goes to and fro`, text: ["A blow that dies away. A weaker one during a stronger one changes nothing. For a blast further off, shake less: the cannon does 0.7 / (1 + distance / 9)."] },
        Rumble: { title: "Rumble", code: `
camera.rumble = 0.07;       // until you set it to 0`, text: ["A shake that stays: an engine, a waterfall, something huge walking."] },
        Hand: { title: "Held by hand", code: `
camera.handheld = 1;        // 0 is a tripod`, text: ["A slow sway, as if somebody is holding it. Even a little makes a still shot feel alive."] },
        Roll: { title: "Tilt", code: `
camera.roll = 0.25;         // radians`, text: ["Any pose given to glideTo, moveTo or play may have a roll as well, so it can lean into a curve or out of a cut."] },
        Boat: { title: "A movement of your own", code: `
camera.motion = (time, dt, camera) => ({
    position: [0, Math.sin(time * 1.3) * 0.35, 0],
    roll: Math.sin(time * 0.9) * 0.07
});`, text: ["Added like the shake: only the picture moves. Give back any of position, target, roll and fov, as differences. null turns it off."] },
        Ride: { title: "A camera that follows", code: `
// every frame
camera.glideTo({ position: behind(wasp), target: wasp,
                 fov: 1.05 }, dt, 6);`, text: ["Some of the way there each frame, so it lags a little and never jumps. The last number is how eager it is: 2 lazy, 6 close, Infinity there at once. The same at any frame rate."] },
        Look: { title: "One move", code: `
camera.moveTo({ target: cannon, fov: 0.35 },
    { duration: 0.9, ease: "overshoot", onEnd: () => {...} });`, text: ["What you leave out stays. ease: inOut, in, out, linear, overshoot, or a function of 0..1. ActionCamera.EASE is the list; add your own names to it.", "camera.playing is true until it is over: don't set the camera yourself meanwhile."] },
        Film: { title: "A cutscene", code: `
camera.play([
    { duration: 2.6, from: { position: a, target: generator },
                     to: { position: b, target: generator } },
    { duration: 3.4, from: { position: c, target: wasp } },
    { duration: 3, onStart: fireTheCannon,
      view: (u, seconds) => ({ position: circle(u) }) },
    { duration: 2.2, to: eyes }
], { onEnd });
camera.stop({ finish: true });       // skipped`, text: ["A shot with from is a cut; without, it goes on from where the camera is. A target may be a thing with a position or a function: it is followed as it moves. view works the shot out itself, u goes 0..1.", "stop({ finish: true }) jumps to how it ends. C again does that."] },
        Fire: { title: "A sound that is somewhere", code: `
audio.listen(camera);              // every frame

audio.play("boom", { position: [26, 1, -30], range: 22 });

// or once, when you make it: every play() goes by it
audio.createSound("boom", { samples, range: 22 }, "buffer");
audio.play("boom", { position });`, text: ["Quieter and duller from further off, and from its side. range is the distance at which it is half as loud: set it by how loud the thing is, a footstep 3, a cannon 40.", "createSound() takes range, echo and max. What play() says goes first. Several of one name play at once when they have a position (max: 8). audio.spatial holds all the numbers: rolloff, reach, width, near, muffle, doppler."] },
        Sound: { title: "Sounds that go on, and move", code: `
audio.createSound("wasp", { samples: data, loop: true },
                  "buffer");
const buzz = audio.play("wasp", { position: wasp, range: 2.5,
                                  doppler: 1 });
buzz.setVolume(0);  buzz.stop();`, text: ["position may be a Vector3 you move, a thing with a .position, or a function: the sound goes with it. doppler bends the pitch as it rushes past: 0 off, 1 real, more is more. Stand still and let the wasp go by.", "samples is a Float32Array you worked out, or [left, right]; buffer: an AudioBuffer works too. loop has no gap. rate changes the speed."] },
        Beacon: { title: "Any kind of sound, a few times", code: `
audio.createSound("beacon", { frequency: 880,
    envelope: { attack: 0.01, decay: 0.1,
                sustain: 0.3, release: 0.35 } });
audio.play("beacon", { position: generator, range: 6,
                       repeat: 3, onEnd: () => {...} });`, text: ["Every kind can be placed: simple, FM, complex, noise, sweep, SonicPi, tracker songs. Only SoundFont instruments can't yet: they all share one synth."] },
        Echo: { title: "Through something of your own", code: `
const echo = context.createDelay();   // any Web Audio nodes
// ... wired up, ending in audio.masterGain

audio.play("boom", { position: cannon, output: echo });`, text: ["output sends a sound into your own node instead of straight out: an echo, a radio voice, a bus you can turn down. With a position or without. While this is on, the cannon goes through one; fire it with Space."] },
        Wall: { title: "Your own idea of distance", code: `
audio.play("hum", { position: generator,
    model: ({ distance, side }) => ({
        volume: distance < 8 ? 1 : 0.08,
        pan: side,
        lowpass: distance < 8 ? 20000 : 400
    }) });`, text: ["Replaces how distance sounds, for one sound or for all: audio.spatial.model. Here everything further than 8 m is behind a wall: dull and faint, then suddenly there. side is -1 left .. 1 right."] },
        Song: { title: "Music, and getting it out of the way", code: `
audio.bus("music").volume = 0.7;      // the options menu
audio.duck(0.15, 1.6);                // down to 0.15 for 1.6 s

audio.play("hello", { bus: "voices" });
audio.duck(0.3, 2, { bus: ["music", "sounds"] });`, text: ["Songs go through the bus \"music\", everything else through \"sounds\"; name another and it is there. With the music on, fire the cannon: the tune steps back for it.", "Both come together in audio.mix. A limiter of your own over the lot goes between that and audio.masterGain."] },
        Hush: { title: "The breath before the blow", code: `
audio.hush(0.45);
// and 0.45 s later: the blast`, text: ["Everything drops away and is back at once. Half a second of nothing makes the bang twice as big."] },
        Slow: { title: "Slow motion", code: `
audio.slowMotion(0.35);      // the time scale of the game
audio.slowMotion(1);`, text: ["What is playing sinks, new sounds start lower, and all of it goes dull, as if under water. It only changes the sound: slow your own clock by the same number, as this page does."] },
        Room: { title: "The room we are in", code: `
audio.setRoom({ decay: 3.5, damp: 3000, send: 0.5 });
audio.setRoom(null);                    // out in the open
audio.play("drop", { echo: 1 });        // for one: how much`, text: ["The reverb is the tracker's, with the same settings: decay in seconds, damp: how dark the tail is, size, predelay, level.", "Placed sounds go into it by themselves, more of them from further off, as in a real hall. Fire the cannon in here."] },
        Radio: { title: "A song from a place", code: `
audio.createSound("tune", song, "tracker");
audio.play("tune", { position: radio, range: 3 });`, text: ["A tracker song is a sound like any other: a radio, a bard, a jukebox behind a door. This one is two guitars out of the tracker's string model: no samples at all.", "SoundFont instruments can be placed too. Each placed song plays them for itself, so the background music keeps its own."] },
        Steps: { title: "Loops that end by themselves, and variations", code: `
// every frame, for as long as it goes on
if (drilling) audio.loop("drill", { position: hand,
                                    rate: 0.8 + pressure });

audio.createSound("step", { variations: [a, b, c, d],
                            vary: 0.08 }, "buffer");`, text: ["Hold F: a loop is called every frame, follows what you give it, and fades out when you stop calling. Nothing to switch off, nothing left running.", "variations: never the same one twice running. vary: a little higher or lower each time; it works for every kind of sound. Walk, and hear your own steps."] }
    };

    // ---- the sounds, worked out here: no files. Each is a list of numbers at 44100 a second ----
    static wave(seconds, f) {
        const data = new Float32Array(Math.round(seconds * 44100));
        for (let i = 0; i < data.length; i++) data[i] = f(i / 44100, i);
        return data;
    }
    // (whole waves in two seconds, so that the loop has no seam)
    static HUM() {
        return Game.wave(2, (t) => {
            let v = 0;
            for (const [f, a] of [[55, 0.5], [110, 0.35], [165, 0.2], [220, 0.12], [330, 0.08], [880, 0.02]]) v += a * Math.sin(t * f * Math.PI * 2);
            return v * (0.55 + 0.12 * Math.sin(t * Math.PI * 2 * 7));
        });
    }
    static WASP() {
        return Game.wave(1, (t) => {
            let v = 0;
            for (let k = 1; k < 14; k++) v += Math.sin(t * 190 * k * Math.PI * 2 + 0.5 * Math.sin(t * 22 * Math.PI * 2)) / k;
            return v * 0.28 * (0.8 + 0.2 * Math.sin(t * 34 * Math.PI * 2));
        });
    }
    static FIRE() {
        const pops = Array.from({ length: 46 }, () => [Math.random() * 3.9, 0.15 + Math.random() * 0.6, 200 + Math.random() * 900]);
        let low = 0;
        const data = Game.wave(4, (t) => { low += (Math.random() * 2 - 1 - low) * 0.05; return low * 0.9; });
        for (const [at, loud, fade] of pops) for (let i = 0; i < 3000; i++) data[Math.floor(at * 44100) + i] += (Math.random() * 2 - 1) * loud * Math.exp(-i / 44100 * fade);
        for (let i = 0; i < 2000; i++) { const k = i / 2000; data[data.length - 1 - i] *= k; data[i] *= k; }
        return data;
    }
    static BOOM() {
        let low = 0, phase = 0;
        return Game.wave(2.6, (t) => {
            low += (Math.random() * 2 - 1 - low) * (0.02 + 0.5 * Math.exp(-t * 9));
            phase += (34 + 90 * Math.exp(-t * 14)) * Math.PI * 2 / 44100;
            return Math.max(-1, Math.min(1, 1.6 * low * Math.exp(-t * 2.4) + 0.9 * Math.sin(phase) * Math.exp(-t * 3.2))) * Math.min(1, (2.6 - t) * 4);
        });
    }

    static STEP(k) {
        let low = 0;
        return Game.wave(0.22, (t) => { low += (Math.random() * 2 - 1 - low) * (0.12 + k * 0.02); return low * 1.5 * Math.exp(-t * (26 + k * 3)) + 0.5 * Math.sin(t * (95 + k * 7) * 6.2832) * Math.exp(-t * 34) + (t > 0.035 ? low * 0.5 * Math.exp(-(t - 0.035) * 40) : 0); });
    }
    static DRILL() { return Game.wave(1, (t) => 0.35 * Math.tanh(3 * (Math.sin(t * 120 * 6.2832) + 0.6 * Math.sin(t * 243 * 6.2832) + 0.4 * Math.sin(t * 1210 * 6.2832) * Math.sin(t * 60 * 6.2832))) + (Math.random() - 0.5) * 0.12); }

    // ---- two songs for the tracker. A row is an eighth
    static GUITARS = (() => {
        const chords = [["A-2", "E-3", "A-3", "C-4", "E-4"], ["F-2", "C-3", "A-3", "C-4", "F-4"], ["C-3", "G-3", "C-4", "E-4", "G-4"], ["G-2", "D-3", "B-3", "D-4", "G-4"]], tune = [["E-5", null, "D-5", "C-5", null, "A-4", null, "C-5"], ["C-5", null, "A-4", null, "F-4", null, "A-4", null], ["G-4", null, "C-5", null, "E-5", null, "D-5", "C-5"], ["D-5", null, null, "B-4", null, "G-4", null, null]], patterns = {};
        chords.forEach((c, i) => { patterns["c" + i] = [0, 2, 3, 4, 1, 4, 3, 2].map((s, r) => [{ note: c[s], vol: r % 4 ? 0.62 : 0.9 }, tune[i][r] ? { note: tune[i][r], vol: 0.8 } : null]); patterns["d" + i] = patterns["c" + i].map(([a]) => [a, null]); });
        return { bpm: 104, speed: 6, rowsPerBeat: 2, loop: 0, instruments: { low: { wave: "string", gain: 0.8 }, high: { wave: "string", gain: 0.6 } }, channels: ["low", "high"], patterns, order: ["d0", "d1", "d2", "d3", "c0", "c1", "c2", "c3", "c0", "c1", "c2", "c3"] };
    })();
    static MUSIC = (() => {
        const bars = [["D-3", ["D-4", "F-4", "A-4"]], ["A#2", ["D-4", "F-4", "A#4"]], ["F-2", ["C-4", "F-4", "A-4"]], ["C-3", ["C-4", "E-4", "G-4"]]], patterns = {};
        bars.forEach(([bass, notes], i) => { patterns["p" + i] = Array.from({ length: 16 }, (_, r) => [r % 4 === 0 || r === 14 ? { note: bass, len: 2 } : null, r === 0 ? { note: notes, len: 15 } : null, { note: notes[[0, 1, 2, 1][r % 4]].replace(/\d/, (d) => +d + 1), len: 1, vol: r % 4 ? 0.5 : 0.8 }, r % 4 === 2 ? "C-6" : null]); });
        return { bpm: 112, speed: 6, rowsPerBeat: 4, loop: 0, reverb: { decay: 2.2 }, instruments: { bass: { wave: "triangle", gain: 0.5, adsr: [0.005, 0.1, 0.7, 0.1] }, pad: { wave: "saw", unison: { voices: 4, detune: 14, spread: 0.8 }, gain: 0.14, adsr: [0.25, 0.3, 0.8, 0.5], filter: { type: "lowpass", frequency: 1300 } }, pluck: { wave: "square", gain: 0.12, adsr: [0.002, 0.12, 0.1, 0.1], filter: { type: "lowpass", frequency: 3200 } }, hat: { wave: "noise", filter: { type: "highpass", frequency: 8000 }, adsr: [0.001, 0.03, 0, 0.02], gain: 0.10 } }, channels: ["bass", { inst: "pad", reverb: 0.4 }, { inst: "pluck", reverb: 0.35, pan: 0.2 }, "hat"], patterns, order: ["p0", "p1", "p2", "p3"] };
    })();

    constructor(canvases, input, audio) {
        this.input = input;
        this.audio = audio;
        this.gui = canvases.guiCtx;
        this.renderer = new ActionRenderer3D(canvases.gameCanvas);
        this.renderer.applyLightingProfile({ sun: { direction: [-0.5, -0.8, -0.6], intensity: 0.9, color: [0.5, 0.6, 1] }, sky: "night", range: 40 });
        this.renderer.finish = { bloom: 0.5 };
        this.particles = new ActionParticles();

        this.time = 0;
        this.at = [0, 1.7, 9];                          // whoever is walking: eyes and heading
        this.yaw = 0;
        this.camera = new ActionCamera(new Vector3(...this.at), new Vector3(0, 1.5, 0));
        this.camera.fov = 0.95;
        this.camera.handheld = 0.6;
        this.riding = false;                            // V: behind the wasp
        this.cannon = [26, 1.2, -30];
        this.fireAt = 6;

        // what makes a noise: `position` is all the sound needs, so the wasp takes its buzz along
        this.things = {
            generator: { position: new Vector3(-9, 1, -4), color: "#4aa8ff", label: "generator" },
            fire: { position: new Vector3(7, 0.4, -3), color: "#ff9a3c", label: "campfire" },
            wasp: { position: new Vector3(0, 2, 0), color: "#ffe14a", label: "wasp" }
        };
        this.scene = [
            this.box(0, -0.5, 0, 120, 1, 120, "#30343c"),
            this.box(-9, 0.9, -4, 2.4, 1.8, 1.6, "#3a5a78"), this.box(-9, 2, -4, 0.5, 0.5, 0.5, "#8fb4d0"),
            // the radio, on its crate
            this.box(-4.2, 0.3, 4.4, 0.9, 0.6, 0.6, "#6a4a30"), this.box(-4.2, 0.79, 4.4, 0.66, 0.38, 0.2, "#b8402e"), this.box(-4.36, 0.78, 4.505, 0.26, 0.26, 0.02, "#241c18"), this.box(-4.04, 0.86, 4.505, 0.24, 0.09, 0.02, "#f2dfa8"), this.box(-4.10, 0.72, 4.51, 0.07, 0.07, 0.03, "#e8e2d2"), this.box(-3.98, 0.72, 4.51, 0.07, 0.07, 0.03, "#e8e2d2"), this.box(-3.92, 1.2, 4.4, 0.012, 0.5, 0.012, "#d8d8dc"),
            this.box(26, 0.7, -30, 1.4, 1.4, 1.4, "#5a4a3c"), this.box(25.3, 1.7, -29.1, 0.6, 0.6, 2.4, "#26282c"),
            this.box(7, 0.12, -3, 1.3, 0.24, 0.3, "#4a3020"), this.box(7, 0.13, -3, 0.3, 0.26, 1.3, "#4a3020"),
            ...[[-16, -16], [-5, -20], [8, -17], [18, -8], [-18, 6], [16, 9]].map(([x, z], i) => this.box(x, 1.5 + i % 3, z, 1.6, 3 + i % 3 * 2, 1.6, "#4a4654"))
        ];
        // the wasp: head, waist, a striped tail that thins to the sting, legs; the wings beat on their own
        const parts = [this.box(0, 0, 0.36, 0.22, 0.2, 0.18, "#1c1a18"), this.box(0.09, 0.03, 0.43, 0.07, 0.11, 0.08, "#a03018"), this.box(-0.09, 0.03, 0.43, 0.07, 0.11, 0.08, "#a03018"), this.box(0, 0.02, 0.13, 0.26, 0.25, 0.26, "#2a2620"), this.box(0, 0.01, -0.03, 0.09, 0.09, 0.08, "#1c1a18")];
        [0.24, 0.29, 0.27, 0.22, 0.15].forEach((w, i) => parts.push(this.box(0, -0.02 - i * 0.025, -0.11 - i * 0.1, w, w, 0.1, i % 2 ? "#1c1a18" : "#ffc81a")));
        parts.push(this.box(0, -0.13, -0.6, 0.03, 0.03, 0.12, "#1c1a18"));
        for (const s of [-1, 1]) for (let i = 0; i < 3; i++) parts.push(this.box(s * (0.12 + i * 0.02), -0.2, 0.2 - i * 0.09, 0.025, 0.2, 0.025, "#c08a18"));
        for (const s of [-1, 1]) parts.push(this.box(s * 0.06, 0.13, 0.5, 0.02, 0.02, 0.18, "#1c1a18"));
        this.body = new RenderableObject();
        this.body.triangles = parts.flatMap((part) => part.triangles);
        this.wings = [-1, 1].map((s) => { const wing = this.box(s * 0.36, 0, 0, 0.66, 0.012, 0.2, "#cfe4f0"); wing.isStatic = false; for (const t of wing.triangles) t.alpha = 0.45; return wing; });

        this.keys = { Shake: "Digit1", Rumble: "Digit2", Hand: "Digit3", Roll: "Digit4", Boat: "Digit5", Ride: "KeyV", Look: "KeyL", Film: "KeyC", Fire: "Space", Sound: "KeyP", Beacon: "KeyB", Echo: "KeyO", Wall: "KeyM", Song: "KeyT", Hush: "KeyH", Slow: "KeyN", Room: "KeyU", Radio: "KeyG", Steps: "KeyF" };
        this.panel = new DemoNotes(input, this.gui, Game.NOTES);
        for (const name in this.keys) input.registerAction("Demo" + name, [this.keys[name]]);
        for (const [name, keys] of [["Ahead", ["KeyW", "ArrowUp"]], ["Back", ["KeyS", "ArrowDown"]], ["TurnLeft", ["KeyA", "ArrowLeft"]], ["TurnRight", ["KeyD", "ArrowRight"]]]) input.registerAction("Demo" + name, keys);
        window.demo = this;
    }

    box(x, y, z, w, h, d, color) {
        const p = (i) => new Vector3(x + (i & 1 ? w : -w) / 2, y + (i & 2 ? h : -h) / 2, z + (i & 4 ? d : -d) / 2);
        const faces = [[4, 5, 7, 6], [1, 0, 2, 3], [5, 1, 3, 7], [0, 4, 6, 2], [6, 7, 3, 2], [0, 1, 5, 4]];
        const object = new RenderableObject();
        object.isStatic = true;
        object.triangles = faces.flatMap(([a, b, c, e]) => [new Triangle(p(a), p(b), p(c), color), new Triangle(p(a), p(c), p(e), color)]);
        return object;
    }

    // A browser lets no page make a sound before the first key or click
    startSound() {
        if (this.sounds) return;
        const audio = this.audio, T = this.things;
        audio.unlock();
        audio.createSound("hum", { samples: Game.HUM(), loop: true }, "buffer");
        audio.createSound("wasp", { samples: Game.WASP(), loop: true, volume: 0.7 }, "buffer");
        audio.createSound("fire", { samples: Game.FIRE(), loop: true }, "buffer");
        audio.createSound("boom", { samples: Game.BOOM(), range: 22 }, "buffer");
        audio.createSound("beacon", { frequency: 880, envelope: { attack: 0.01, decay: 0.1, sustain: 0.3, release: 0.35 } });
        audio.createSound("step", { variations: [0, 1, 2, 3, 4].map(Game.STEP), vary: 0.08, volume: 0.7 }, "buffer");
        audio.createSound("drill", { samples: Game.DRILL(), volume: 0.5 }, "buffer");
        audio.createSound("tune", Game.GUITARS, "tracker");
        audio.createSound("music", Game.MUSIC, "tracker");
        audio.listen(this.camera);
        this.playHums();

        // an echo of our own: what goes in comes out, and again, and again, each time weaker
        const c = audio.context, delay = c.createDelay(1), again = c.createGain();
        this.echo = c.createGain();
        delay.delayTime.value = 0.38;
        again.gain.value = 0.55;
        this.echo.connect(audio.masterGain);
        this.echo.connect(delay).connect(again).connect(delay);
        again.connect(audio.masterGain);
    }

    playHums() {
        const audio = this.audio, T = this.things, model = this.wall ? Game.WALL : null;
        for (const k in this.sounds || {}) this.sounds[k].stop();
        this.sounds = {
            generator: audio.play("hum", { position: T.generator, range: 3, model }),
            fire: audio.play("fire", { position: T.fire, range: 3, model }),
            wasp: audio.play("wasp", { position: T.wasp, range: 2.5, doppler: 1, model })
        };
        if (this.quiet) for (const k in this.sounds) this.sounds[k].setVolume(0);
    }

    static WALL = ({ distance, side }) => ({ volume: distance < 8 ? 1 : 0.08, pan: side, lowpass: distance < 8 ? 20000 : 400 });

    boom(p) {
        this.audio.duck(0.15, 1.6);         // (the music steps back for it)
        this.audio.play("boom", { position: p, output: this.echoing ? this.echo : undefined });
        // the nearer, the harder it shakes
        const d = Math.hypot(p[0] - this.camera.position.x, p[2] - this.camera.position.z);
        this.camera.shake(0.7 / (1 + d / 9));
        const fx = this.particles;
        fx.light({ position: [p[0], p[1] + 1, p[2]], radius: 14, color: [9, 4, 1.4], life: 0.7 });
        fx.burst({ position: p, count: 16, speed: [1, 5], size: [0.5, 1.1], grow: 2, life: [0.3, 0.8], color: [7, 2.4, 0.5], colorEnd: [0.5, 0.08, 0.02], kind: "glow", drag: 3 });
        fx.burst({ position: p, count: 60, direction: [0, 1, 0], speed: [4, 12], size: [0.02, 0.05], life: [0.5, 1.4], color: [9, 4, 1], colorEnd: [3, 0.4, 0.05], kind: "spark", gravity: 11, floor: 0.02 });
        fx.burst({ position: p, count: 22, direction: [0, 1, 0], speed: [1, 3.5], size: [0.5, 1], grow: 2.6, life: [1.2, 2.6], color: [0.05, 0.045, 0.04], kind: "smoke", drag: 1.8 });
    }

    // a small cutscene: cuts, one long move, a camera that follows something, and one worked out by hand
    film() {
        const T = this.things;
        this.riding = false;
        this.camera.play([
            { duration: 2.6, from: { position: [-14, 0.6, 1], target: T.generator, fov: 0.6, roll: 0.12 }, to: { position: [-11, 2.4, 2], target: T.generator, roll: 0 } },
            { duration: 2.6, from: { position: [4, 0.35, 1], target: T.fire, fov: 0.7 }, to: { position: [5.5, 0.9, -0.6], target: T.fire }, ease: "out" },
            { duration: 3.4, from: { position: [0, 5, 7], target: T.wasp, fov: 0.45 }, to: { position: [0, 3, 6], target: T.wasp } },
            { duration: 3, onStart: () => { this.fireAt = this.time + 0.9; }, view: (u) => ({ position: [26 + Math.sin(2 + u) * 7, 1 + u * 3, -30 + Math.cos(2 + u) * 7], target: this.cannon, fov: 0.8, roll: 0 }) },
            { duration: 2.2, to: this.eyes(), ease: "inOut" }
        ]);
    }

    eyes() { return { position: this.at.slice(), target: [this.at[0] - Math.sin(this.yaw) * 10, this.at[1] - 0.3, this.at[2] - Math.cos(this.yaw) * 10], fov: 0.95, roll: this.tilt || 0 }; }

    action_update(dt) {
        dt *= this.slow ? 0.35 : 1;         // (the game's clock and the sound's, by the same number)
        const input = this.input, camera = this.camera, pressed = (name) => input.isKeyJustPressed("Demo" + name), held = (name) => input.isKeyPressed("Demo" + name);
        const any = [...Object.keys(this.keys), "Ahead", "Back", "TurnLeft", "TurnRight"].some(pressed);
        if (any) this.startSound();
        for (const name in this.keys) if (pressed(name)) this.panel.show(name);
        this.panel.update();
        this.time += dt;

        const w = this.things.wasp.position, a = this.time * 1.5, before = [w.x, w.z];
        w.set(Math.sin(a) * 9, 2 + Math.sin(this.time * 3.1) * 0.7, 1 + Math.cos(a) * 8);
        this.heading = Math.atan2(w.x - before[0], w.z - before[1]);
        const c = Math.cos(this.heading / 2), s = Math.sin(this.heading / 2);
        this.body.position = w;
        this.body.rotation = new Quaternion(0, s, 0, c);
        this.wings.forEach((wing, i) => {
            const beat = (i ? 1 : -1) * (0.25 + 0.7 * Math.sin(this.time * 95)) / 2, bc = Math.cos(beat), bs = Math.sin(beat);
            wing.position = new Vector3(w.x + Math.sin(this.heading) * 0.13, w.y + 0.14, w.z + Math.cos(this.heading) * 0.13);
            wing.rotation = new Quaternion(s * bs, s * bc, c * bs, c * bc);      // heading, then the beat round the body's own length
        });

        if (pressed("Shake")) camera.shake(0.5);
        if (pressed("Rumble")) camera.rumble = camera.rumble ? 0 : 0.07;
        if (pressed("Hand")) camera.handheld = camera.handheld ? 0 : 1.6;
        if (pressed("Roll")) this.tilt = this.tilt ? 0 : 0.25;
        if (pressed("Boat")) camera.motion = camera.motion ? null : (time) => ({ position: [0, Math.sin(time * 1.3) * 0.35, 0], roll: Math.sin(time * 0.9) * 0.07 });
        if (pressed("Look") && !camera.playing) {
            this.riding = false;
            camera.moveTo({ target: this.cannon, fov: 0.35 }, { duration: 0.9, ease: "overshoot", onEnd: () => camera.play([{ duration: 1 }, { duration: 0.7, to: this.eyes() }]) });
        }
        if (pressed("Beacon")) this.audio.play("beacon", { position: this.things.generator, range: 6, repeat: 3 });
        if (pressed("Echo")) { this.echoing = !this.echoing; this.fireAt = this.time + 0.2; }
        if (pressed("Wall")) { this.wall = !this.wall; this.playHums(); }
        if (pressed("Ride")) this.riding = !this.riding;
        if (pressed("Film")) { if (camera.playing) camera.stop({ finish: true }); else this.film(); }
        if (pressed("Fire")) this.fireAt = this.time;
        if (pressed("Sound")) { this.quiet = !this.quiet; for (const k in this.sounds) this.sounds[k].setVolume(this.quiet ? 0 : 1); }
        if (pressed("Song")) { this.song = !this.song; if (this.song) this.audio.play("music", { volume: 0.55 }); else this.audio.stopSound("music"); }
        if (pressed("Hush")) { this.audio.hush(0.45); this.fireAt = this.time + 0.45; }
        if (pressed("Slow")) { this.slow = !this.slow; this.audio.slowMotion(this.slow ? 0.35 : 1); }
        if (pressed("Room")) { this.room = !this.room; this.audio.setRoom(this.room ? { decay: 3.5, damp: 3000, send: 0.5 } : null); }
        if (pressed("Radio")) { this.radio = !this.radio; if (this.radio) this.audio.play("tune", { position: [-4.2, 0.8, 4.4], range: 2.5, volume: 0.9 }); else this.audio.stopSound("tune"); }
        this.drilling = held("Steps") && !!this.sounds;
        if (this.drilling) { this.press = Math.min(1, (this.press || 0) + dt * 0.7); this.audio.loop("drill", { position: [this.at[0] + 0.5, 1.2, this.at[2]], range: 3, rate: 0.75 + this.press * 0.6, volume: 0.4 + this.press * 0.4 }); camera.rumble = 0.012 + this.press * 0.02; } else if (this.press) { this.press = 0; camera.rumble = 0; }
        if (this.time >= this.fireAt) { this.boom(this.cannon); this.fireAt = this.time + 9; }

        if (!camera.playing) {
            if (held("TurnLeft")) this.yaw += dt * 1.9;
            if (held("TurnRight")) this.yaw -= dt * 1.9;
            const go = (held("Ahead") ? 1 : 0) - (held("Back") ? 1 : 0);
            this.at[0] -= Math.sin(this.yaw) * go * dt * 6;
            this.at[2] -= Math.cos(this.yaw) * go * dt * 6;
            if (go && this.sounds && (this.stride = (this.stride || 0) + dt * 6) > 1.9) { this.stride = 0; this.audio.play("step", { position: [this.at[0] + Math.random() * 0.3 - 0.15, 0, this.at[2]], range: 2.5 }); }
            const behind = { position: [w.x - Math.sin(this.heading) * 3.2, w.y + 1, w.z - Math.cos(this.heading) * 3.2], target: w, fov: 1.05, roll: this.tilt || 0 };
            camera.glideTo(this.riding ? behind : this.eyes(), dt, this.riding ? 6 : 14);
        }
        camera.update(dt);
        this.audio.listen(camera);

        const fx = this.particles, f = this.things.fire.position;
        this.flames = (this.flames || 0) + dt * 34;
        for (; this.flames > 1; this.flames--) fx.burst({ position: [f.x, f.y - 0.1, f.z], radius: 0.35, count: 1, direction: [0, 1, 0], speed: [0.8, 1.8], size: [0.3, 0.55], life: [0.35, 0.8], color: [5, 1.7, 0.35], colorEnd: [0.7, 0.08, 0.02], kind: "glow", turbulence: 0.2 });
        fx.light({ position: [f.x, 1.2, f.z], radius: 9, color: [5 + Math.random(), 2.2, 0.7], life: 0.03 });
        fx.update(dt);
    }

    action_draw() {
        this.renderer.render({ camera: this.camera, renderableObjects: [...this.scene, this.body, ...this.wings], particles: this.particles });
        const g = this.gui, W = Game.WIDTH, text = (s, x, y, color = "#fff") => { g.fillStyle = color; g.fillText(s, x, y); };
        g.clearRect(0, 0, W, Game.HEIGHT);
        g.font = "600 20px Segoe UI, sans-serif";
        g.textAlign = "left";
        text("ActionCamera and sound in the world, on ActionEngine alone.   Walk: W S, turn: A D (or the arrows)", 30, 40);
        if (!this.sounds) { g.textAlign = "center"; text("press any of the keys below: the sound starts", 1000, 440, "#ffd24a"); g.textAlign = "left"; }
        const cam = this.camera;
        this.panel.draw();
        this.panel.buttons([["1", "Shake"], ["2", "Rumble", cam.rumble], ["3", "By hand", cam.handheld], ["4", "Tilt", this.tilt], ["5", "Boat", cam.motion], ["V", "Follow wasp", this.riding], ["L", "Look there"], ["C", cam.playing ? "Skip" : "Cutscene", cam.playing],
            ["Space", "Cannon"], ["P", "Hums", !this.quiet], ["B", "Beacon"], ["O", "Echo", this.echoing], ["M", "Behind a wall", this.wall],
            ["T", "Music", this.song], ["H", "Hush, boom"], ["N", "Slow motion", this.slow], ["U", "In a hall", this.room], ["G", "Radio", this.radio], ["F", "Drill: hold", this.drilling]]);
        this.drawEars(g, text);
    }

    // seen from above, ahead is up: what makes a noise, and how loud each is in the left and in the right ear
    drawEars(g, text) {
        const cx = 1440, cy = 190, R = 130, cam = this.camera, f = cam.target.sub(cam.position), yaw = Math.atan2(f.x, f.z), ear = { position: cam.position.toArray(), right: [-Math.cos(yaw), 0, Math.sin(yaw)] };
        g.fillStyle = "rgba(0,0,0,0.5)"; g.beginPath(); g.arc(cx, cy, R, 0, 7); g.fill();
        g.fillStyle = "#fff"; g.beginPath(); g.moveTo(cx, cy - 11); g.lineTo(cx + 8, cy + 8); g.lineTo(cx - 8, cy + 8); g.fill();
        Object.values({ ...this.things, cannon: { position: this.cannon, color: "#c8a080", label: "cannon" } }).forEach((t, i) => {
            const p = Array.isArray(t.position) ? t.position : t.position.toArray(), dx = p[0] - ear.position[0], dz = p[2] - ear.position[2];
            const side = dx * ear.right[0] + dz * ear.right[2], ahead = dx * Math.sin(yaw) + dz * Math.cos(yaw), d = Math.hypot(side, ahead), k = Math.min(R - 8, d * 5) / Math.max(d, 0.01);
            g.fillStyle = t.color; g.beginPath(); g.arc(cx + side * k, cy - ahead * k, 7, 0, 7); g.fill();
            const h = ActionAudioManager.hear(ear, p, { ...this.audio.spatial, range: [3, 3, 2.5, 22][i], model: this.wall && i < 3 ? Game.WALL : null }), y = 350 + i * 30, turn = (h.pan + 1) * Math.PI / 4;
            g.textAlign = "center"; text(t.label, cx, y, t.color); g.textAlign = "left";
            g.fillRect(cx - 62, y - 12, -80 * h.volume * Math.cos(turn), 10);
            g.fillRect(cx + 62, y - 12, 80 * h.volume * Math.sin(turn), 10);
        });
    }
}
