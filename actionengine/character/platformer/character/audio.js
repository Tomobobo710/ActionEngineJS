// actionengine/character/platformer/character/audio.js — the character's sound effects, synthesized with the engine's audio API (no sample files).
//
//   const sfx = new PlatformerAudio(audio, { volume: 0.3 });
//   per fixed tick:  for (const ev of player.events) sfx.handle(ev);   sfx.update(player, dt);
//
// All data, nothing to subclass:
//   SOUNDS     name -> how to synthesize it. options.sounds adds sounds or replaces them by name. A sound is one voice
//              [kind, options] (kind: "sweep", "noise", "fm" or "complex", the engine audio manager's options), a list of
//              voices played together ([[kind, options, { gain, delay }], ...]: a thud + a crack + grit), or
//              { variants: [sound, sound, ...] }: one picked at random each time, so repeats don't sound identical.
//   MAP        controller event type -> what to play. options.map overrides entries by event type. An entry is a sound
//              name, [name, volume], a function (event) -> either of those (or null for silence), or null (silent).
//   footsteps  the two alternating footstep sounds (options.footsteps), played per stride of ground covered.
//   slide      the scrape while sliding (options.slide: { sound, volume, interval, fullSpeed, actions }), louder the faster you go.
//
//   new PlatformerAudio(audio, { map: { ledgeGrab: "myClank", hangStep: null }, sounds: { myClank: ["noise", {...}] } })

class PlatformerAudio {
    // envelope shorthand: attack, decay (s), sustain level; the voice fades to silence at its duration
    static E(a, d, s) { return { attack: a, decay: d, sustain: s, release: 0.05 }; }
    // one voice of each kind
    static sw(from, to, type, dur, env, layer) { return ["sweep", { startFreq: from, endFreq: to, type, duration: dur, envelope: env }, layer]; }
    // noise voices (white, pink, brown) sit at half the gain they're given: noise reads much louder than tones
    static NOISE_GAIN = 0.5;
    static nz(noise, filter, freq, q, dur, env, layer) {
        const gain = (layer && layer.gain !== undefined ? layer.gain : 1) * PlatformerAudio.NOISE_GAIN;
        return ["noise", { noiseType: noise, duration: dur, envelope: env, filterOptions: { type: filter, frequency: freq, Q: q } }, { ...(layer || {}), gain }];
    }
    static tones(freqs, types, mix, dur, env, layer) { return ["complex", { frequencies: freqs, types, mix, duration: dur, envelope: env }, layer]; }

    static SOUNDS = (() => {
        const A = PlatformerAudio, E = A.E, sw = A.sw, nz = A.nz, tones = A.tones;
        // building blocks
        const whoosh = (f, dur, gain, delay = 0) => nz("pink", "bandpass", f, 0.9, dur, E(dur * 0.35, dur * 0.4, 0.4), { gain, delay });
        const thud = (f0, f1, dur, gain, delay = 0) => sw(f0, f1, "sine", dur, E(0.002, dur * 0.4, 0.3), { gain, delay });
        const body = (f, dur, gain, delay = 0) => nz("brown", "lowpass", f, 0.9, dur, E(0.002, dur * 0.35, 0.25), { gain, delay });
        const grit = (f, dur, gain, delay = 0) => nz("white", "bandpass", f, 1.6, dur, E(0.001, dur * 0.4, 0.15), { gain, delay });
        const bubble = (f0, f1, dur, gain, delay) => sw(f0, f1, "sine", dur, E(0.004, dur * 0.5, 0.3), { gain, delay });
        const step = (low, high) => [body(low, 0.055, 1), grit(high, 0.035, 0.3), thud(150, 80, 0.04, 0.35)];
        const slap = (f, gain = 1) => [body(f, 0.05, gain), grit(2600, 0.035, 0.45 * gain)];
        return {
            // ---- jumps: a push-off thump, a rising voice, air rushing past ----
            p_jump:     [thud(150, 85, 0.05, 0.5), sw(230, 520, "triangle", 0.14, E(0.004, 0.05, 0.35)), whoosh(1700, 0.11, 0.3)],
            p_jump2:    [thud(160, 90, 0.05, 0.5), sw(300, 700, "triangle", 0.15, E(0.004, 0.05, 0.35)), sw(450, 1050, "sine", 0.12, E(0.004, 0.04, 0.3), { gain: 0.25, delay: 0.035 }), whoosh(2000, 0.12, 0.3)],
            p_jump3:    [thud(170, 90, 0.06, 0.6), sw(380, 900, "square", 0.22, E(0.004, 0.08, 0.3), { gain: 0.45 }), sw(570, 1350, "triangle", 0.22, E(0.004, 0.08, 0.3), { gain: 0.35, delay: 0.045 }),
                         sw(760, 1800, "sine", 0.2, E(0.004, 0.06, 0.3), { gain: 0.2, delay: 0.09 }), whoosh(2400, 0.28, 0.4)],
            p_flip:     [thud(150, 85, 0.05, 0.4), sw(500, 260, "triangle", 0.2, E(0.006, 0.08, 0.2), { gain: 0.45 }), whoosh(1200, 0.14, 0.45), whoosh(2100, 0.16, 0.35, 0.09)],
            p_longjump: [thud(140, 75, 0.06, 0.5), sw(180, 560, "sawtooth", 0.24, E(0.01, 0.06, 0.3), { gain: 0.3 }), sw(360, 1120, "triangle", 0.2, E(0.01, 0.05, 0.3), { gain: 0.25, delay: 0.05 }), whoosh(900, 0.32, 0.55)],
            p_steep:    [thud(140, 80, 0.05, 0.5), whoosh(1400, 0.12, 0.35)],
            // ---- feet ----
            p_land:     [thud(130, 48, 0.13, 1), body(380, 0.13, 0.8), grit(3000, 0.03, 0.18)],
            p_step_a:   { variants: [step(300, 2000), step(340, 2300), step(270, 1800)] },
            p_step_b:   { variants: [step(260, 1700), step(310, 2100), step(240, 1600)] },
            p_step_up:  [...step(330, 2200), sw(300, 380, "sine", 0.05, E(0.002, 0.02, 0.2), { gain: 0.2 })],
            p_skid:     [nz("white", "bandpass", 1500, 2, 0.3, E(0.01, 0.1, 0.45)), nz("pink", "bandpass", 3200, 3, 0.26, E(0.01, 0.1, 0.35), { gain: 0.4 }), sw(1400, 1050, "sine", 0.26, E(0.02, 0.1, 0.4), { gain: 0.1 })],
            p_crouch:   [body(300, 0.07, 0.6), nz("pink", "bandpass", 1400, 1, 0.08, E(0.01, 0.03, 0.3), { gain: 0.3 })],
            // ---- walls, ledges, ceilings, poles ----
            p_wallkick: [body(320, 0.07, 1), sw(260, 760, "square", 0.12, E(0.004, 0.04, 0.3), { gain: 0.35 }), whoosh(2000, 0.12, 0.3, 0.02)],
            // four identical grains, each three times as long as the repeat interval and faded in and out, played in turn so
            // they overlap into one steady hiss (the engine cuts a sound short if the same one is started again)
            p_slide:    { variants: [0, 1, 2, 3].map(() => [nz("white", "bandpass", 2600, 0.6, 0.24, E(0.1, 0.03, 1)), nz("pink", "highpass", 1200, 0.7, 0.24, E(0.1, 0.03, 1), { gain: 0.5 })]) },
            p_wallslide:[nz("pink", "bandpass", 1100, 1, 0.32, E(0.03, 0.1, 0.5)), nz("white", "highpass", 4200, 0.7, 0.3, E(0.03, 0.1, 0.4), { gain: 0.15 })],
            p_ledge:    slap(480),
            p_hang_step:{ variants: [slap(520, 0.8), slap(460, 0.8), slap(560, 0.8)] },
            p_mantle:   [...slap(480, 0.6), nz("pink", "bandpass", 900, 0.8, 0.22, E(0.03, 0.08, 0.4), { gain: 0.35, delay: 0.05 }), sw(170, 400, "triangle", 0.24, E(0.02, 0.08, 0.3), { gain: 0.35, delay: 0.04 }), body(340, 0.06, 0.7, 0.3)],
            p_pole:     [...slap(520, 0.8), tones([1180, 2950, 5100], ["sine", "sine", "sine"], [0.5, 0.25, 0.1], 0.5, E(0.002, 0.15, 0.25), { gain: 0.25 })],
            // ---- ground pound ----
            p_pound_go: [sw(760, 140, "sawtooth", 0.3, E(0.01, 0.1, 0.3), { gain: 0.3 }), sw(1520, 280, "triangle", 0.3, E(0.01, 0.1, 0.3), { gain: 0.15 }), whoosh(1500, 0.3, 0.4)],
            p_pound_hit:[sw(95, 32, "sine", 0.45, E(0.002, 0.15, 0.4)), body(220, 0.55, 1), nz("white", "highpass", 2500, 0.7, 0.08, E(0.001, 0.03, 0.15), { gain: 0.35 }), body(700, 0.25, 0.4, 0.05)],
            // ---- water ----
            p_splash:   [nz("white", "lowpass", 1400, 0.7, 0.45, E(0.005, 0.12, 0.35)), nz("pink", "bandpass", 600, 0.7, 0.35, E(0.01, 0.1, 0.35), { gain: 0.6 }),
                         bubble(500, 900, 0.06, 0.25, 0.08), bubble(700, 1200, 0.05, 0.2, 0.16), bubble(420, 760, 0.07, 0.15, 0.24)],
            p_stroke:   [nz("pink", "lowpass", 700, 0.8, 0.22, E(0.03, 0.07, 0.35)), nz("white", "bandpass", 1800, 1, 0.12, E(0.01, 0.04, 0.3), { gain: 0.2, delay: 0.03 }), bubble(600, 1000, 0.05, 0.12, 0.1)],
            p_drown:    [sw(330, 160, "sine", 0.35, E(0.01, 0.1, 0.35)), bubble(400, 700, 0.06, 0.3, 0.05), bubble(300, 520, 0.07, 0.25, 0.15), bubble(500, 820, 0.05, 0.2, 0.25)],
            // ---- attacks ----
            p_punch:    { variants: [[whoosh(1400, 0.08, 0.8), grit(2400, 0.03, 0.2)], [whoosh(1600, 0.08, 0.8), grit(2700, 0.03, 0.2)], [whoosh(1250, 0.09, 0.8), grit(2200, 0.03, 0.2)]] },
            p_kick:     { variants: [[whoosh(900, 0.13, 0.9), whoosh(1500, 0.08, 0.3, 0.03)], [whoosh(800, 0.14, 0.9), whoosh(1350, 0.08, 0.3, 0.03)]] },
            p_dive:     [whoosh(700, 0.26, 0.8), sw(420, 220, "triangle", 0.2, E(0.006, 0.07, 0.3), { gain: 0.35 })],
            p_hit:      [thud(180, 60, 0.12, 0.9), body(650, 0.16, 1), grit(3000, 0.04, 0.5)],
            // ---- getting hurt ----
            p_hurt:     [sw(520, 180, "square", 0.22, E(0.004, 0.08, 0.3), { gain: 0.35 }), sw(545, 190, "sawtooth", 0.22, E(0.004, 0.08, 0.3), { gain: 0.2, delay: 0.01 }), thud(160, 60, 0.1, 0.7), grit(2600, 0.04, 0.35)],
            p_death:    [sw(440, 70, "triangle", 0.9, E(0.01, 0.3, 0.35)), sw(220, 35, "sine", 0.9, E(0.01, 0.3, 0.35), { gain: 0.5 }), nz("pink", "lowpass", 500, 0.8, 0.7, E(0.05, 0.3, 0.3), { gain: 0.25 })],
            p_bounce:   [sw(180, 900, "sine", 0.22, E(0.004, 0.06, 0.35)), sw(360, 1800, "triangle", 0.18, E(0.004, 0.05, 0.3), { gain: 0.25, delay: 0.02 }), body(300, 0.06, 0.6)],
            p_bonk:     [thud(240, 110, 0.12, 0.9), nz("brown", "bandpass", 500, 2, 0.2, E(0.002, 0.07, 0.25)), grit(2500, 0.03, 0.4)],
            p_squish:   [sw(300, 60, "sawtooth", 0.35, E(0.003, 0.12, 0.3), { gain: 0.45 }), body(400, 0.3, 0.9), nz("pink", "bandpass", 900, 1, 0.25, E(0.01, 0.1, 0.3), { gain: 0.3 })],
            p_heal:     [tones([660, 990, 1320], ["sine", "sine", "triangle"], [0.5, 0.35, 0.15], 0.5, E(0.01, 0.2, 0.3)), tones([880, 1320, 1760], ["sine", "sine", "triangle"], [0.4, 0.3, 0.12], 0.5, E(0.01, 0.2, 0.3), { gain: 0.8, delay: 0.09 })],
            // ---- the ranged weapon ----
            p_fire:     [nz("white", "lowpass", 2200, 0.7, 0.35, E(0.001, 0.1, 0.3), { gain: 1 }), thud(140, 40, 0.3, 1), body(500, 0.4, 0.8), grit(3800, 0.05, 0.6)],
            p_reload:   [grit(3200, 0.03, 0.5), body(900, 0.05, 0.5, 0.12), grit(2800, 0.03, 0.4, 0.3), thud(300, 200, 0.05, 0.5, 0.3)],
            p_reloaded: [grit(3400, 0.025, 0.6), sw(1500, 1100, "square", 0.04, E(0.001, 0.02, 0.2), { gain: 0.25, delay: 0.03 })],
            p_dry:      [grit(4000, 0.02, 0.6)],
            p_squirt:   { variants: [[nz("white", "bandpass", 3200, 1.2, 0.05, E(0.002, 0.02, 0.3), { gain: 0.5 })], [nz("white", "bandpass", 3600, 1.2, 0.05, E(0.002, 0.02, 0.3), { gain: 0.5 })]] },
            p_drip:     { variants: [[bubble(900, 1500, 0.06, 0.5, 0)], [bubble(1100, 1800, 0.05, 0.5, 0)], [bubble(800, 1300, 0.06, 0.5, 0)]] },
            p_pump:     [body(700, 0.08, 0.7), grit(1800, 0.05, 0.3), body(700, 0.08, 0.7, 0.28), grit(1800, 0.05, 0.3, 0.28), body(700, 0.08, 0.7, 0.56)],
            p_shot_hit: [thud(200, 70, 0.1, 0.7), body(800, 0.1, 0.8), grit(2600, 0.04, 0.4)],
            // ---- weapons out and away, melee, shields ----
            p_draw:     [whoosh(2200, 0.12, 0.4), grit(3000, 0.03, 0.4, 0.1)],
            p_holster:  [whoosh(1800, 0.1, 0.35), body(600, 0.05, 0.5, 0.08)],
            p_swing:    { variants: [[whoosh(950, 0.16, 0.9), whoosh(1600, 0.1, 0.3, 0.04)], [whoosh(850, 0.17, 0.9), whoosh(1450, 0.1, 0.3, 0.04)]] },
            p_swing_big:[whoosh(650, 0.26, 1), whoosh(1200, 0.16, 0.4, 0.06), body(250, 0.08, 0.3, 0.12)],
            p_stab:     { variants: [[whoosh(1900, 0.07, 0.7), grit(3200, 0.02, 0.2)], [whoosh(2200, 0.07, 0.7), grit(3500, 0.02, 0.2)]] },
            p_wood_hit: [thud(220, 90, 0.1, 0.9), body(520, 0.12, 1), grit(2000, 0.04, 0.45), sw(700, 500, "triangle", 0.06, E(0.001, 0.02, 0.2), { gain: 0.2 })],
            p_clang:    [tones([520, 1270, 2310], ["sine", "sine", "sine"], [0.5, 0.3, 0.2], 0.55, E(0.001, 0.15, 0.2)), thud(260, 120, 0.06, 0.5), grit(3600, 0.04, 0.6)],
            p_raise:    [nz("pink", "bandpass", 1200, 1, 0.08, E(0.01, 0.03, 0.3), { gain: 0.4 }), body(450, 0.04, 0.3, 0.04)],
            // ---- carrying ----
            p_lift:     [body(260, 0.1, 0.8), thud(120, 70, 0.08, 0.4), nz("pink", "bandpass", 900, 1, 0.08, E(0.01, 0.03, 0.3), { gain: 0.25 })],
            p_toss:     [whoosh(1000, 0.18, 0.8), thud(150, 90, 0.05, 0.3)],
            // ---- enemies ----
            e_notice:   [sw(500, 900, "square", 0.09, E(0.003, 0.03, 0.3), { gain: 0.25 }), sw(700, 1200, "square", 0.08, E(0.003, 0.03, 0.3), { gain: 0.2, delay: 0.07 })],
            e_hurt:     [sw(700, 300, "square", 0.14, E(0.003, 0.05, 0.3), { gain: 0.3 }), body(500, 0.08, 0.6)],
            e_squish:   [sw(260, 70, "sawtooth", 0.22, E(0.002, 0.08, 0.3), { gain: 0.4 }), body(350, 0.18, 1), thud(200, 60, 0.1, 0.6)],
            e_pop:      [sw(900, 200, "square", 0.2, E(0.002, 0.06, 0.3), { gain: 0.3 }), nz("white", "bandpass", 1800, 1, 0.18, E(0.002, 0.06, 0.3), { gain: 0.6 }), body(400, 0.12, 0.7)],
            e_inhale:   [nz("pink", "bandpass", 900, 1.2, 0.6, E(0.4, 0.15, 0.5), { gain: 0.5 }), sw(200, 420, "triangle", 0.6, E(0.4, 0.1, 0.4), { gain: 0.2 })],
            e_spit:     [nz("brown", "lowpass", 700, 0.8, 0.4, E(0.005, 0.15, 0.4), { gain: 1 }), whoosh(900, 0.3, 0.7), sw(260, 120, "sawtooth", 0.18, E(0.003, 0.06, 0.3), { gain: 0.3 })],
            e_fizz:     [nz("white", "highpass", 2500, 0.7, 0.4, E(0.003, 0.15, 0.3), { gain: 0.5 }), body(400, 0.15, 0.8), thud(160, 60, 0.1, 0.4)],
            e_grunt:    [sw(160, 110, "sawtooth", 0.22, E(0.01, 0.08, 0.35), { gain: 0.35 }), sw(165, 112, "square", 0.22, E(0.01, 0.08, 0.35), { gain: 0.15 }), body(300, 0.15, 0.5)],
            e_swing:    [whoosh(600, 0.3, 1), whoosh(1100, 0.2, 0.4, 0.06)],
            e_punch:    [thud(140, 45, 0.2, 1), body(500, 0.2, 1), grit(2200, 0.05, 0.6)],
            e_bonk:     [thud(300, 120, 0.15, 0.9), nz("brown", "bandpass", 500, 2, 0.2, E(0.002, 0.07, 0.25)), sw(900, 1400, "triangle", 0.2, E(0.005, 0.05, 0.3), { gain: 0.2, delay: 0.05 })],
            p_respawn:  [sw(220, 880, "triangle", 0.35, E(0.02, 0.1, 0.35), { gain: 0.5 }), sw(330, 1320, "sine", 0.3, E(0.02, 0.1, 0.3), { gain: 0.3, delay: 0.06 })]
        };
    })();

    // controller event -> sound (see the header). Functions read the event's data (jump kind, landing speed...).
    static MAP = {
        jump: (ev) => { const k = ev.kind;
            return k === "steepJump" ? "p_steep" : k === "doubleJump" ? "p_jump2" : k === "tripleJump" ? "p_jump3" : k === "longJump" ? "p_longjump"
                : (k === "backflip" || k === "sideFlip" || k === "cartwheel" || k === "rollout") ? "p_flip" : "p_jump"; },
        attack: (ev) => ev.kind === "swing" ? PlatformerAudio._pick(ev, "swingSound", "p_swing", 0.8)        // a melee weapon picks its own
            : [ev.kind === "punch1" || ev.kind === "punch2" ? "p_punch" : ev.kind === "dive" ? "p_dive" : "p_kick", 0.7],
        hit: (ev) => ev.kind === "swing" ? PlatformerAudio._pick(ev, "hitSound", "p_wood_hit", 0.9) : "p_hit",
        block: (ev) => PlatformerAudio._pick(ev, "blockSound", "p_wood_hit", 0.9),
        blockStart: ["p_raise", 0.5],
        draw: ["p_draw", 0.6],
        holster: ["p_holster", 0.6],
        pickUp: ["p_lift", 0.7],
        throw: ["p_toss", 0.8],
        putDown: ["p_land", 0.35],
        hurt: "p_hurt",
        death: "p_death",
        bounce: "p_bounce",
        bonk: "p_bonk",
        squish: "p_squish",
        land: (ev) => ["p_land", Math.min(1, 0.3 + (ev.speed || 0) / 20)],
        skid: ["p_skid", 0.8],
        wallKick: "p_wallkick",
        wallSlide: ["p_wallslide", 0.7],      // the start of it; the scrape while sliding is the slide loop (options.slide)
        ledgeGrab: "p_ledge",
        hangGrab: "p_ledge",
        hangStep: ["p_hang_step", 0.5],
        poleGrab: "p_pole",
        poleTop: ["p_mantle", 0.6],
        mantle: "p_mantle",
        groundPoundStart: ["p_pound_go", 0.7],
        groundPoundImpact: "p_pound_hit",
        splash: (ev) => ["p_splash", Math.min(1, 0.4 + (ev.speed || 0) / 10)],
        swimStroke: (ev) => ["p_stroke", ev.surface ? 0.5 : 0.35],
        drown: "p_drown",
        heal: "p_heal",
        respawn: "p_respawn",
        step: ["p_step_up", 0.6],
        // a weapon can pick its own: fx { fireSound, hitSound, reloadSound } (null: silent); a melee weapon
        // fx { swingSound, hitSound, blockSound }, and each swing its own swingSound
        fire: (ev) => PlatformerAudio._pick(ev, "fireSound", "p_fire", 1),
        reload: (ev) => PlatformerAudio._pick(ev, "reloadSound", "p_reload", 0.8),
        reloaded: ["p_reloaded", 0.7],
        dryFire: ["p_dry", 0.7],
        noAmmo: ["p_dry", 0.7],
        shotHit: (ev) => PlatformerAudio._pick(ev, "hitSound", "p_shot_hit", 0.8)
    };

    static _pick(ev, key, def, vol) {
        const fx = ev.fx || {};
        if (!(key in fx)) return [def, vol];
        const s = fx[key]; if (!s) return null;
        return typeof s === "string" ? [s, vol] : s;
    }

    constructor(audio, options = {}) {
        this.audio = audio;
        this.volume = options.volume !== undefined ? options.volume : 0.3;
        this.enabled = options.enabled !== false;
        this.sounds = { ...PlatformerAudio.SOUNDS, ...(options.sounds || {}) };
        this.map = { ...PlatformerAudio.MAP, ...(options.map || {}) };
        this.footsteps = options.footsteps || ["p_step_a", "p_step_b"];
        // the scrape that keeps playing while you slide: short grains back to back, louder the faster you go
        this.slide = { sound: "p_slide", volume: 0.125, interval: 0.08, fullSpeed: 8, actions: ["steepSlide", "crouchSlide", "bellySlide", "slideKickSlide", "wallSlide"], ...(options.slide || {}) };
        this._slideT = 0;
        this.stride = { walk: 1.3, run: 1.8 };          // metres per footfall
        this._acc = 0; this._foot = 0;
        this._create();
    }

    // Register every voice of every sound with the engine (each voice is its own engine sound: "name/variant/layer").
    _create() {
        this._voices = {};
        const a = this.audio;
        if (!a) return;
        for (const [name, def] of Object.entries(this.sounds)) {
            const variants = def && def.variants ? def.variants : [def];
            this._voices[name] = variants.map((v, vi) => (typeof v[0] === "string" ? [v] : v).map(([kind, opts, layer], li) => {
                const id = name + "/" + vi + "/" + li;
                try {
                    if (kind === "sweep") a.createSweepSound(id, opts);
                    else if (kind === "noise") a.createNoiseSound(id, opts);
                    else if (kind === "fm" && a.createFMSound) a.createFMSound(id, opts);
                    else if (kind === "complex" && a.createComplexSound) a.createComplexSound(id, opts);
                } catch (e) { console.warn("[PlatformerAudio] could not create " + id, e); }
                return { id, gain: layer && layer.gain !== undefined ? layer.gain : 1, delay: (layer && layer.delay) || 0 };
            }));
        }
    }

    // Play a sound: every voice of one of its variants (picked at random), each at its own gain and delay.
    play(name, vol = 1, variant) {
        if (!this.enabled || !this.audio) return;
        const vs = this._voices[name];
        if (!vs) return;
        const voices = vs[variant !== undefined ? variant % vs.length : Math.floor(Math.random() * vs.length)];
        for (const v of voices) {
            const go = () => { try { this.audio.play(v.id, { volume: this.volume * vol * v.gain }); } catch (e) { /* audio can be locked until a gesture */ } };
            if (v.delay > 0) setTimeout(go, v.delay * 1000); else go();
        }
    }

    // controller event -> sound, through the map
    handle(ev) {
        let e = this.map[ev.type];
        if (typeof e === "function") e = e(ev);
        if (!e) return;
        if (typeof e === "string") this.play(e);
        else this.play(e[0], e[1] === undefined ? 1 : e[1]);
    }

    // sliding: a scrape grain every `slide.interval` while in a sliding action and moving, its volume from the speed
    _slideStep(player, dt) {
        const S = this.slide;
        if (!S || !S.sound || !S.actions.includes(player.actionName)) { this._slideT = 0; return; }
        const v = player.vel, sp = Math.hypot(v.x, v.y, v.z);
        if (sp < 0.5) return;
        this._slideT -= dt;
        if (this._slideT > 0) return;
        this._slideT += S.interval;
        if (this._slideT < 0) this._slideT = 0;
        this._slideN = (this._slideN || 0) + 1;      // grains in turn, so each overlaps the previous one
        this.play(S.sound, S.volume * (0.35 + 0.65 * Math.min(1, sp / S.fullSpeed)), this._slideN);
    }

    // footsteps: one per stride of ground covered while walking / running on the ground
    update(player, dt) {
        this._slideStep(player, dt);
        if (player.actionName !== "ground" && player.actionName !== "crouch") { this._acc = 0; return; }
        const sp = Math.hypot(player.vel.x, player.vel.z);
        if (!player.grounded || sp < 0.8) { this._acc = Math.min(this._acc, 0.5); return; }
        const stride = player.actionName === "crouch" ? 1.0 : (sp > player.cfg.ground.walkSpeed + 0.5 ? this.stride.run : this.stride.walk);
        this._acc += sp * dt;
        if (this._acc >= stride) {
            this._acc -= stride;
            this._foot ^= 1;
            this.play(this.footsteps[1 - this._foot], player.actionName === "crouch" ? 0.35 : 0.55 + 0.25 * Math.min(1, sp / 7.4));
        }
    }
}
