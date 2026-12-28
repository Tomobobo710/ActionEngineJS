//actionengine/sound/actiontracker.js
//
// ActionTracker — a chiptune tracker you author as plain data.
//
// A song is an object, not a script. There is no DSL and no parser: the grid below
// IS the format, and the engine reads it directly. Playback runs on a real tracker
// tick clock (speed ticks per row, tempo in BPM) against the audio clock via a
// lookahead scheduler, so it is sample-tight instead of drifting.
//
//   const song = {
//     bpm: 125,                       // tempo (Fxx >= 0x20 changes it live)
//     speed: 6,                       // ticks per row   (Fxx < 0x20 changes it live)
//     rowsPerBeat: 4,                 // 4 rows/beat = 16th-note grid
//     instruments: {
//       lead: { wave: "pulse", duty: 0.5, adsr: [0.01, 0.10, 0.6, 0.08], gain: 0.5 },
//       bass: { wave: "triangle", adsr: [0.01, 0.20, 0.8, 0.10], gain: 0.6 },
//       hat:  { wave: "noise", filter: { type: "highpass", frequency: 7000 },
//               adsr: [0.001, 0.04, 0.0, 0.03], gain: 0.3 },
//     },
//     channels: ["lead", "bass", "hat"],   // one column per voice; string = default inst
//     patterns: {
//       A: [                            // array of rows; each row = one cell per channel
//         ["C-5 407", "C-3", "hat"],     // cell: "NOTE [inst] [effect]"
//         [null,      null,   null],     // null/"" = empty (previous note keeps ringing)
//         ["E-5",     null,   "hat"],
//         ["OFF",     null,   null],     // "OFF" = release the ringing note
//       ],
//     },
//     order: ["A", "A"],                // playlist of pattern keys
//     loop: 0,                          // order index to loop back to (false = no loop)
//   };
//   tracker.play(song);
//
// A cell is either a string or an object:
//   string: "C-5", "C-5 lead", "C-5 lead 4A2", "C-5 4A2", "--- A04", "OFF"
//           note tokens: C-5 / C#5 / Db4 / MIDI number / OFF / --- (no note)
//           trailing 3-char hex token = effect column (see below)
//   object: { note: "C-5", inst: "lead", fx: "4A2", vol: 0.8, len: 2, slide: -12,
//             vib: {rate:6,depth:30}, arp: [0,4,7] }
//     note  — note string or MIDI number; "OFF"/"K" releases; null/"" is empty
//     inst  — instrument key (defaults to the channel's instrument)
//     fx    — effect string "XYZ" or array ["A04", "4A2"] (processed in order)
//     vol   — 0..1 note volume (sets the channel volume, like Cxx but normalized)
//     len   — gate length in rows, then auto-release (default: ring until next note/OFF)
//     slide — semitones to glide to over the gate (great for lasers/kicks)
//     vib   — vibrato: rate in Hz, depth in cents (overrides instrument vibrato)
//     arp   — semitone offsets cycled per tick (overrides 0xx and instrument arp)
//
// EFFECT COLUMN — classic ProTracker / FastTracker II hex commands (XYZ):
//   0xy  arpeggio: cycle base/+x/+y semitones each tick
//   1xx  portamento up   (xx/64 semitones per tick)
//   2xx  portamento down
//   3xx  tone portamento: glide to the new note at xx/64 semitones per tick
//   4xy  vibrato: rate x*2 Hz, depth y*12 cents (000 keeps previous settings)
//   5xy  tone porta (3xx target) + volume slide
//   6xy  vibrato + volume slide
//   7xy  tremolo: rate x*2 Hz, depth y/16
//   8xx  set pan: 00=left, 80=center, FF=right
//   Axy  volume slide: +x/64 up or -y/64 down per tick
//   Bxx  position jump: go to order index xx
//   Cxx  set volume: xx/64 (0..1)
//   Dxy  pattern break: next pattern, row x*10+y (decimal digits)
//   E1x  fine portamento up   (x/16 semitone, once)
//   E2x  fine portamento down
//   E6x  pattern loop: x=0 marks loop start; x>0 jumps back x times
//   E9x  retrigger note every x ticks
//   EAx  fine volume slide up   (+x/64, once)
//   EBx  fine volume slide down
//   ECx  note cut at tick x
//   EDx  note delay: trigger the note x ticks into the row
//   EEx  pattern delay: hold the current row for x extra rows
//   Fxx  speed (xx < 0x20) or tempo/BPM (xx >= 0x20)
//   Kxx  key off (release envelope; same as "OFF")
//   Pxy  pan slide: +x right / -y left per tick (64 units = full scale)
//   Rxy  retrigger every y ticks with volume slide x (0 none, 1-8 down, 9-F up)
//   Txy  tremor: x+1 ticks on, y+1 ticks off, repeating
//   9xx  sample offset: soundfont notes start xx*256 samples in (900 = last)
//   E3x  glissando (tone porta in semitones)   E4x / E7x  vibrato / tremolo waveform
//   E5x  finetune (1/8 semitones)             Gxx / Hxy  global volume / global volume slide
//   X1x / X2x  extra-fine portamento up / down (x/64 semitone)
//   Lxx  filter / formant LFO rate: one cycle per xx rows (hex), L00 = the instrument's
//   Wxx  echo time: song.delay repeats every xx rows (hex) from here on
//
// Instruments are where the character lives. Beyond wave/duty/adsr/gain/filter/pan:
//   sf2:      0..127 | "drums"             // play via the attached ActionSoundFont
//             (tracker.setSoundFont) instead of the synth; GM program number,
//             "drums" = percussion kit. gain scales velocity; bank optional.
//             drums default to the Standard kit; kit: n picks another (8 Room,
//             16 Power, 24 Electronic, 25 TR-808, 32 Jazz, 40 Brush, 48 Orchestra).
//             ring: n = cymbal ring-out seconds (default 3, fades immediately).
//             note: ["C-4","E-4","G-4"] chords play polyphonically on sf2 channels.
//   unison:   { voices: 3, detune: 20 }   // stacked detuned oscillators = fat lead/pad
//   drive:    0..1                        // waveshaper grit (acid bass, hot lead)
//   filterEnv:{ amount: 3000, adsr:[a,d,s,r] } // cutoff sweep around filter.frequency
//   pitchEnv: { amount: 24, decay: 0.08 } // start +N semitones, drop to pitch (kicks/lasers)
//   vibrato:  { rate: 6, depth: 25, delay: 0.1 } // auto vibrato (delay before onset)
//   arp:      { notes: [0,4,7], speed: 1 } // auto arpeggio, speed = rows per step
//   tremolo:  { rate: 8, depth: 0.4 }     // amplitude wobble
//   glide:    0.08                        // portamento seconds from the channel's last note
//   nna:      "cut"|"continue"|"off"|"fade" // New Note Action: what the old note does when a new one starts
//   send:     0..1                        // into song.delay (also per channel: { inst, send })
//   volumeEnv:{ points:[[tick,level],...], sustain, loop:[a,b], fadeout } // XM-style,
//             level 0..1, ticks relative to note start; overrides adsr when present
//   panEnv:   { points:[[tick,pan],...], sustain, loop:[a,b] } // panning envelope,
//             pan -1..1, interpolated per tick; adds to channel pan
//   osc:      [{ wave, duty, semi, detune, level, unison, adsr | decay }, ...] // layered oscillators in
//             one voice (any number, noise too); replaces `wave`
//   fm:       { ratio: 2, index: 3, adsr? }   // FM: sine modulator at ratio x pitch
//   pwm:      { rate: 0.4, depth: 0.3 }       // pulse-width modulation on pulse waves
//   color:    "white"|"pink"|"brown"|"nes"|"nes-short" // noise colour; nes = 1-bit hiss, nes-short = pitched metallic loop
//   table:    [..32 numbers..] | "tri4"|"saw8"|"sine4" // wave: "table": a wave you draw (held steps; smooth, bits: 4 optional)
//   tables:   [frame, frame, ...] + morph: { shape: "triangle"|"sine"|"ramp"|"saw"|"once", rate | time } // the wave slides between frames
//   driveType:"soft"|"hard"|"fold"|"asym"     // drive shape
//   velCutoff:2                               // quieter notes darker (octaves at vol 0)
//   filterLfo:{ rows: 4, depth: 3, shape }    // wobble: cutoff LFO, tempo-synced (Lxx)
//   formant:  { vowel } | { from, to, rows | glide } // vowel / talking filter
//   reverb:   0..1                            // into song.reverb (also per channel)
//
// SONG / CHANNEL extras (see tracker-readme.md): song.delay2 + send2, song.reverb,
//   song.limiter, song.automation; channel chorus / flanger / phaser, eq, comp, duck.
// A cell's slide/vib/arp/fx override the instrument's behavior for that note.
//
// VOLUME COLUMN (FT2-style) — a second command slot independent of the effect column:
//   object: { note:"C-5", vcol:"70" }   string: "C-5 V70" or "C-5 V70 432"
//   00-40  set volume (val/64)          50     set panning (val/255 mapped to -1..1)
//   60-6F  volume slide down per tick   70-7F  volume slide up per tick
//   80-8F  fine volume slide down       90-9F  fine volume slide up
//   A0-AF  vibrato speed                B0-BF  vibrato depth
//   C0-CF  pan slide left               D0-DF  pan slide right
//   E0-EF  tone portamento speed
//   Volume column slides stack with effect column slides. Vibrato/porta share state.
//
// MUTE / SOLO — handle.setMute(channelIndex, bool), handle.setSolo(channelIndex, bool).
//   When any channel is soloed, only soloed channels produce sound.

const ACTION_NOTE_OFFSETS = {
    C: 0, "C#": 1, DB: 1, D: 2, "D#": 3, EB: 3, E: 4, F: 5,
    "F#": 6, GB: 6, G: 7, "G#": 8, AB: 8, A: 9, "A#": 10, BB: 10, B: 11
};

class ActionTracker {
    static NOTE_OFFSETS = {
        C: 0, "C#": 1, DB: 1, D: 2, "D#": 3, EB: 3, E: 4, F: 5,
        "F#": 6, GB: 6, G: 7, "G#": 8, AB: 8, A: 9, "A#": 10, BB: 10, B: 11
    };

    constructor(context, destination) {
        this.context = context;
        this.output = context.createGain();
        this.output.gain.value = 1;
        this.output.connect(destination || context.destination);

        this.lookahead = 0.12; // seconds scheduled ahead of the audio clock
        // SF2 noteOn/noteOff are real-time calls, so songs that use sf2 channels
        // keep a tighter horizon; pure-synth songs keep the full lookahead.
        this.sf2Lookahead = 0.12;  // sf2 notes are scheduled on the audio clock now, same horizon as synth
        this.tickMs = 25; // scheduler wake-up interval
        this._noise = null;
        this._pulseCache = new Map();
        this._handles = new Set();
        this.soundFont = null;
        this.worklet = null;           // ActionAudioWorkletHost, see attachWorklet()
        this._wHandles = new Map();
    }

    // Run songs on the audio-thread engine: the sequencer itself then lives in the
    // AudioWorklet (same code, see actionaudioworklet.js), so nothing on the page can make
    // a note late, and no lookahead is needed. The worklet's tracker output feeds
    // this.output, so setVolume() and anything tapping this.output keep working.
    attachWorklet(host) {
        if (!host || this.worklet === host) return;
        this.worklet = host;
        host.onTracker = (m) => this._onWorkletMessage(m);
        host.ready.then(() => {
            if (host.node) host.node.connect(this.output, 1, 0);
            if (this.soundFont) this._workletSoundFont(true);
        }, () => {});
    }

    _useWorklet() {
        return !!(this.worklet && !this.worklet.failed);
    }

    _workletSoundFont(on) {
        const host = this.worklet;
        if (!host || !host._sfLoaded) return;
        host.send({ t: "trk", op: "sf", value: on });
        host.send({ t: "sfBus", value: on });   // the node synth is routed into this.output too
    }

    // Attach an ActionSoundFont player. Instruments with { sf2: program } route
    // their notes to it; everything else stays on the oscillator synth.
    setSoundFont(sf) {
        this.soundFont = sf;
        if (this._useWorklet()) this._workletSoundFont(!!sf);
        // Node routing only for a synth on this tracker's context (an offline render hands
        // the live synth over just for its sample data - leave its wiring alone).
        if (sf && sf.synth && sf.synth.gainMaster && sf.synth.ctx === this.context) {
            try { sf.synth.gainMaster.disconnect(); } catch (e) {}
            sf.synth.gainMaster.connect(this.output);
        }
    }

    static noteToMidi(note) {
        if (typeof note === "number") return note;
        const m = String(note).trim().match(/^([A-Ga-g])([#b]?)[- ]?(\d+)$/);
        if (!m) return null;
        const letter = m[1].toUpperCase();
        const accidental = m[2] === "#" ? "#" : m[2] ? "b" : "";
        const key = (letter + accidental).toUpperCase();
        const offset = ActionTracker.NOTE_OFFSETS[key];
        if (offset === undefined) return null;
        return (parseInt(m[3], 10) + 1) * 12 + offset;
    }

    static midiToFreq(midi) {
        return 440 * Math.pow(2, (midi - 69) / 12);
    }

    static topMidi(midi) {
        return Array.isArray(midi) ? Math.max(...midi) : midi;
    }

    // Strum: a chord's notes one after another, like a pick across strings. The instrument's
    // `strum` (or the cell's, which wins): true, seconds between strings, "down" / "up" / "alt",
    // or { time 0.012, dir "down", soften 0.06, humanize 0.2 }; false / 0-less cell turns it off.
    // Returns Map midi -> { d: seconds late, g: level } or null (no strum: chords as before).
    static _strumPlan(inst, cell, c) {
        if (!Array.isArray(cell.midi) || cell.midi.length < 2) return null;
        const pick = cell.strum !== undefined ? cell.strum : inst.strum;
        if (pick === undefined || pick === null || pick === false) return null;
        const base = typeof inst.strum === "object" && inst.strum ? inst.strum : {};
        const s = { time: 0.012, dir: "down", soften: 0.06, humanize: 0.2, ...base };
        if (typeof pick === "number") s.time = pick;
        else if (typeof pick === "string") s.dir = pick;
        else if (typeof pick === "object") Object.assign(s, pick);
        let up = s.dir === "up";
        if (s.dir === "alt") { c._strumUp = !c._strumUp; up = !c._strumUp; }
        const ms = [...new Set(cell.midi)].sort((a, b) => a - b);
        if (up) ms.reverse();
        const plan = new Map();
        let d = 0;
        ms.forEach((m, k) => {
            if (k) {
                const j = ((((m * 7919 + k * 104729) % 1000) + 1000) % 1000) / 1000 - 0.5;   // steady "human" wobble
                d += Math.max(0, s.time * (1 + 2 * s.humanize * j));
            }
            plan.set(m, { d, g: Math.pow(1 - Math.max(0, Math.min(0.9, s.soften)), k) });
        });
        return plan;
    }

    // A new note damps the strings the last strum left ringing.
    _cutChord(c, time) {
        if (c.pedal) { for (const v of c.bg) if (v.chord) { v.chord = false; v.pedalHeld = true; } return; }
        if (!c.bg.some((v) => v.chord)) return;
        for (const v of c.bg) if (v.chord) this._stopVoice(v, time, 0.02);
        c.bg = c.bg.filter((v) => !v.chord);
    }

    // Play a song object. Returns a transport handle: stop/pause/resume/setVolume.
    play(song, options = {}) {
        ActionTracker.warmStrings(song);
        if (this._useWorklet()) {
            const handle = this._playWorklet(song, options);
            if (handle) return handle;
        }
        const normalized = this._normalize(song);
        const handle = this._createHandle(normalized, options);
        this._handles.add(handle);
        handle._start();
        return handle;
    }

    // One-shot sound effect. Accepts a tiny song, or a single voice spec:
    //   tracker.playSfx({ inst: {wave:"saw", adsr:[0.001,0.1,0,0.05]}, note:"A-5",
    //                     len: 1, slide: -24, vol: 0.6 })
    playSfx(spec, options = {}) {
        if (spec.patterns || spec.order) return this.play(spec, { ...options, loop: false });
        const inst = spec.inst || { wave: "sine", adsr: [0.005, 0.1, 0, 0.05] };
        const song = {
            bpm: options.bpm || 120,
            rowsPerBeat: 1,
            instruments: { sfx: inst },
            channels: ["sfx"],
            patterns: { P: [[{ note: spec.note ?? 69, vol: spec.vol, len: spec.len ?? 1, slide: spec.slide, vib: spec.vib, arp: spec.arp, fx: spec.fx }]] },
            order: ["P"],
            loop: false
        };
        return this.play(song, { ...options, loop: false });
    }

    setVolume(value) {
        this.output.gain.setTargetAtTime(Math.max(0, Math.min(1, value)), this.context.currentTime, 0.02);
    }

    stopAll() {
        for (const handle of [...this._handles]) handle.stop();
    }

    // ---- audio-thread playback: a handle that mirrors the worklet's ----

    _playWorklet(song, options) {
        const host = this.worklet, ctx = this.context, tracker = this;
        const hid = host._nextId++;
        const order = song.order && song.order.length ? song.order : Object.keys(song.patterns || {});
        const startOrder = Math.max(0, Math.min(order.length - 1, options.startOrder | 0));
        const handle = {
            engine: "worklet",
            isPlaying: true,
            isPaused: false,
            _hid: hid,
            _song: song,
            // The worklet owns the channel state; this mirrors mute/solo for UIs that read it.
            _channels: (song.channels || []).map(() => ({ muted: false, solo: false })),
            _posQueue: [],
            _pos: { time: 0, order: startOrder, row: Math.max(0, options.startRow | 0), pattern: order[startOrder], td: 0 },
            onEnd: options.onEnd || null,
            onRow: options.onRow || null
        };
        // Rows arrive from the worklet as they play; `position` is what is heard now.
        Object.defineProperty(handle, "position", {
            get: () => {
                const now = ctx.currentTime;
                const q = handle._posQueue;
                while (q.length && q[0].time <= now) handle._pos = q.shift();
                const p = handle._pos;
                const tick = p.td > 0 ? Math.min(31, Math.max(0, Math.floor((now - p.time) / p.td))) : 0;
                return { order: p.order, row: p.row, pattern: p.pattern, tick };
            }
        });
        Object.defineProperty(handle, "orderIndex", { get: () => handle._pos.order });
        Object.defineProperty(handle, "row", { get: () => handle._pos.row });
        const send = (op, extra) => host.send({ t: "trk", op, hid, ...extra });
        handle.stop = () => {
            if (!handle.isPlaying && !handle.isPaused) return;
            handle.isPlaying = false;
            handle.isPaused = false;
            send("stop");
            tracker._handles.delete(handle);
            tracker._wHandles.delete(hid);
        };
        handle.pause = () => {
            if (!handle.isPlaying || handle.isPaused) return;
            handle.isPaused = true;
            send("pause");
        };
        handle.resume = () => {
            if (!handle.isPaused) return;
            handle.isPaused = false;
            handle._posQueue.length = 0;
            send("resume");
        };
        handle.setVolume = (v) => send("volume", { value: v });
        handle.setMute = (i, muted) => { if (handle._channels[i]) handle._channels[i].muted = !!muted; send("mute", { i, value: !!muted }); };
        handle.setSolo = (i, solo) => { if (handle._channels[i]) handle._channels[i].solo = !!solo; send("solo", { i, value: !!solo }); };
        // lane fader: a live gain on one channel (1 = as written, 0.5 = -6 dB), after its mix chain
        handle.setFader = (i, gain) => { if (handle._channels[i]) handle._channels[i].fader = gain; send("fader", { i, value: gain }); };

        const opts = { volume: options.volume ?? 1, loop: options.loop, startOrder: options.startOrder | 0, startRow: options.startRow | 0 };
        try {
            host.send({ t: "trk", op: "play", hid, song, opts, at: options.at ?? ctx.currentTime + 0.03, strLevels: ActionTracker.warmStrings(song) });
        } catch (e) {
            console.warn("[ActionTracker] song could not be sent to the audio thread, using the node engine:", e && e.message ? e.message : e);
            return null;
        }
        this._handles.add(handle);
        this._wHandles.set(hid, handle);
        return handle;
    }

    _onWorkletMessage(m) {
        const h = this._wHandles.get(m.hid);
        if (!h) return;
        if (m.t === "trkRow") {
            h._posQueue.push({ time: m.time, order: m.order, row: m.row, pattern: m.pattern, td: m.td });
            if (h._posQueue.length > 256) h._posQueue.shift();
            if (h.onRow) h.onRow(m.order, m.row, m.time);
        } else if (m.t === "trkEnd") {
            h.isPlaying = false;
            this._handles.delete(h);
            this._wHandles.delete(m.hid);
            if (h.onEnd) setTimeout(() => h.onEnd(), Math.max(0, m.endTime - this.context.currentTime) * 1000 + 500);
        }
    }

    /**
     * Length of one pass through the song in seconds (tempo/speed changes, jumps, pattern
     * loops and delays included), without playing it. Looping songs count one pass;
     * a song that jumps back forever is capped at `maxSeconds`.
     */
    songDuration(song, options = {}, maxSeconds = 1800) {
        const s = this._normalize(song);
        const state = this._initState(s, options);
        const h = {
            _song: s, _state: state, _nextTime: 0, _done: false,
            _channels: s.channels.map((cfg) => ({ cfg }))
        };
        h._endOfOrder = () => { h._done = true; };
        while (!h._done && h._nextTime < maxSeconds) {
            if (state.tick === 0 && !state.replay) {
                const cells = (s.patterns[s.order[state.orderIndex]] || [])[state.row] || [];
                this._sequencerFx(h._channels.map((c, i) => this._parseCell(cells[i], c.cfg, s.instruments)), state);
            }
            this._advanceTick(h);
        }
        return h._nextTime;
    }

    // ---- internals ----

    _normalize(song) {
        const channels = (song.channels || []).map((c) =>
            typeof c === "string" ? { inst: c, gain: 1, pan: 0 } : { gain: 1, pan: 0, ...c }
        );
        return {
            speed: Math.max(1, song.speed || 6),
            bpm: song.bpm || song.tempo || 125,
            rowsPerBeat: song.rowsPerBeat || 4,
            instruments: song.instruments || {},
            channels,
            patterns: song.patterns || {},
            order: song.order && song.order.length ? song.order : Object.keys(song.patterns || {}),
            loop: song.loop === undefined ? false : song.loop,
            swing: ActionTracker._normalizeSwing(song.swing),
            delay: ActionTracker._normalizeDelay(song.delay),
            delay2: ActionTracker._normalizeDelay(song.delay2),
            reverb: ActionTracker._normalizeReverb(song.reverb),
            limiter: song.limiter || null,
            automation: ActionTracker._normalizeAutomation(song)
        };
    }

    // song.delay: a real tempo-synced echo that channels send into.
    //   time      delay in rows (follows the tempo, Fxx included)        default 3 (dotted 8th)
    //   feedback  0..0.9, how much of each repeat comes back                default 0.35
    //   tone      lowpass (Hz) on every pass, so repeats darken like tape   default 3000
    //   pingpong  repeats alternate left / right: true or "left" (first repeat on
    //             the left), "right" (first on the right), false (each side echoes itself)
    //   level     wet level                                                  default 1
    // Channels choose how much they send: channel { send: 0..1 } (default 0), or an
    // instrument's own `send`, which wins for its notes. Mute/solo apply to the send.
    // song.delay2: an optional second echo (same fields, its own time) for a part that
    // wants a different echo than the rest - e.g. a tight slapback. Sends: `send2`.
    // Wxx re-times only the first echo.
    static _normalizeDelay(d) {
        if (!d) return null;
        const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
        return {
            time: clamp(d.time ?? 3, 0.25, 64),
            feedback: clamp(d.feedback ?? 0.35, 0, 0.9),
            tone: clamp(d.tone ?? 3000, 200, 16000),
            pingpong: d.pingpong === false ? false : d.pingpong === "right" ? "right" : "left",
            level: Math.max(0, d.level ?? 1)
        };
    }

    // song.reverb: a room / hall the channels send into (`reverb` 0..1 per channel or
    // instrument, like `send` for the echo). Freeverb-style: 8 damped combs into 4 allpasses
    // per side. decay = seconds to fade 60 dB, size 0.6..1.6 (room dimensions), damp = Hz
    // of the darkening in the tail, predelay seconds, width 0..1, level = wet level.
    static _normalizeReverb(r) {
        if (!r) return null;
        const cl = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
        return {
            decay: cl(r.decay ?? 1.8, 0.1, 20), size: cl(r.size ?? 1, 0.6, 1.6), damp: cl(r.damp ?? 5000, 500, 16000),
            predelay: cl(r.predelay ?? 0.01, 0, 0.25), width: cl(r.width ?? 1, 0, 1), level: Math.max(0, r.level ?? 1)
        };
    }

    // The reverb's delay lines (frames) and comb feedbacks, shared by both engines.
    static _reverbLayout(rv, sr) {
        const k = (rv.size * sr) / 44100;
        const side = (off) => ({
            combs: [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617].map((d) => Math.round((d + off) * k)),
            aps: [556, 501, 467, 433].map((d) => Math.round((d + off) * k))     // >= 256 frames at size 0.6 (node loops, below)
        });
        const L = side(0), R = side(23);
        const fbOf = (D) => Math.pow(10, (-3 * D) / (rv.decay * sr));
        return {
            L, R, fbL: L.combs.map(fbOf), fbR: R.combs.map(fbOf), pre: Math.round(rv.predelay * sr),
            inGain: 0.015, wet: 3 * rv.level, w1: (1 + rv.width) / 2, w2: (1 - rv.width) / 2
        };
    }

    // Channel inserts (cfg.chorus / flanger / phaser), in that order, after the channel's
    // voices and before the mix (sends tap the channel before them).
    //   chorus  { rate 0.8 Hz, depth 0.004 s, delay 0.015 s, mix 0.5 }  - widened, doubled
    //   flanger { rate 0.25, depth 0.0015, delay 0.002, mix 0.5 }        - jet-plane sweep
    //   phaser  { rate 0.4, stages 4, center 900 Hz, depth 700 Hz, Q 0.7, mix 0.5 } - swirl
    // Their LFOs run from the start of playback, the right side 90 degrees ahead.
    static _insertSpecs(cfg) {
        const out = [];
        if (cfg.amp) {                                 // guitar amp + speaker cabinet, first in the chain
            out.push(ActionTracker._ampSpec(cfg.amp === true ? {} : cfg.amp));
        }
        const mod = (o, d) => ({ kind: "mod", rate: o.rate ?? d.rate, depth: o.depth ?? d.depth, delay: o.delay ?? d.delay, mix: o.mix ?? 0.5 });
        if (cfg.chorus) out.push(mod(cfg.chorus, { rate: 0.8, depth: 0.004, delay: 0.015 }));
        if (cfg.flanger) out.push(mod(cfg.flanger, { rate: 0.25, depth: 0.0015, delay: 0.002 }));
        if (cfg.phaser) {
            const p = cfg.phaser;
            out.push({ kind: "phase", rate: p.rate ?? 0.4, stages: Math.max(1, Math.min(12, p.stages ?? 4)), center: p.center ?? 900,
                       depth: p.depth ?? 700, Q: p.Q ?? 0.7, mix: p.mix ?? 0.5 });
        }
        // ott: three-band upward + downward compression (the modern bass "squash"), last in the chain.
        //   { depth 0.6 (mix), lo 120 Hz, hi 2500 Hz, threshold -30 dB, down 4 (ratio above), up 3 (ratio below),
        //     maxUp 18 dB, gate -70 dB (no lift below), attack 0.004 s, release 0.12 s, gain 0 dB }
        if (cfg.ott) {
            const o = cfg.ott === true ? {} : cfg.ott;
            out.push({ kind: "ott", mix: o.depth ?? o.mix ?? 0.6, lo: o.lo ?? 120, hi: o.hi ?? 2500, thr: o.threshold ?? -30,
                       down: Math.max(1, o.down ?? 4), up: Math.max(1, o.up ?? 3), maxUp: o.maxUp ?? 18, gate: o.gate ?? -70,
                       attack: o.attack ?? 0.004, release: o.release ?? 0.12, out: o.gain ?? 0 });
        }
        for (const s of out) if (s.kind === "mod" || s.kind === "phase") s.delay = s.kind === "mod" ? Math.max(s.depth + 0.0002, s.delay) : s.delay;
        return out.length ? out : null;
    }

    // wave: "string": a plucked string (Karplus-Strong, extended). The whole note is computed once
    // at note-on (and cached), then played like a sample: both engines sound the same, and high
    // notes work in the node engine (Web Audio loops can't be shorter than 128 frames).
    // What makes it sound like a real string rather than a synth pluck:
    //   - two strings per note (the two directions a string swings in), a hair apart in pitch and
    //     fading at different rates: the note blooms, then settles
    //   - low notes ring longer than high ones; a stiff (steel) string's overtones sit a touch sharp
    //   - a hard pluck starts a few cents sharp and settles into tune
    //   - the pluck's brightness follows how hard it's played; every pluck is a little different
    //     (a few takes per note, played in turn)
    //   - an acoustic body (air, top and wood resonances) or an electric pickup
    // spec (instrument `string`): see _stringSpec.
    // Bodies (string.body): what the string is attached to. res = [Hz, Q, level] resonances
    // under the string, dry = the string's own level, pres = [Hz, dB] presence, top = Hz roll-off,
    // decay = how long it rings (x the string's own decay), click = x the pick click; def = the
    // sound's defaults (any `string` field set by hand wins).
    static STRING_BODIES = {
        none:        { res: [], dry: 1, top: 0 },
        acoustic:    { res: [[98, 6, 1.35], [200, 5, 1.05], [410, 4, 0.5], [2600, 2.5, 0.33]], dry: 0.9, pres: [3000, 3], top: 12000,
                       nylon: { res: [[98, 6, 1.35], [200, 5, 1.05], [410, 4, 0.5], [1900, 2.5, 0.18]], top: 8000 } },
        electric:    { res: [], dry: 1, top: 6000, pickup: true, click: 0.4 },
        ukulele:     { res: [[260, 5, 1.1], [520, 4, 0.7], [1500, 3, 0.25]], dry: 0.9, pres: [2500, 2], top: 7500, decay: 0.45,
                       def: { material: "nylon", pick: 0.4, position: 0.25 } },
        mandolin:    { res: [[420, 5, 0.9], [850, 4, 0.6], [3000, 2.5, 0.35]], dry: 0.85, pres: [3500, 3], top: 12000, decay: 0.55,
                       def: { pick: 0.85, position: 0.12, strings: 2, unison: 2.5 } },
        banjo:       { res: [[380, 3, 1.6], [1000, 2.5, 0.9], [2600, 2, 0.7]], dry: 0.6, pres: [3000, 4], top: 11000, decay: 0.35, click: 1.4,
                       def: { pick: 0.85, position: 0.1, bright: 0.7 } },
        harp:        { res: [[110, 4, 1.2], [240, 4, 0.9], [520, 3, 0.4]], dry: 0.9, top: 7000, decay: 1.6, click: 0.5,
                       def: { material: "nylon", pick: 0.35, position: 0.45, bloom: 0.3, settle: 2 } },
        harpsichord: { res: [[200, 4, 0.5], [700, 3, 0.6], [2200, 2, 0.5]], dry: 0.9, pres: [4000, 3], top: 14000, decay: 0.8, click: 1.4,
                       def: { pick: 1, position: 0.08, stiff: 0.2, bright: 0.7, strings: 2, unison: 1.5, settle: 0, stroke: "down" } },
        koto:        { res: [[180, 4, 0.9], [420, 3, 0.7], [1200, 2.5, 0.4]], dry: 0.9, pres: [3000, 2], top: 9000, decay: 0.9, click: 1.2,
                       def: { material: "nylon", pick: 0.85, position: 0.12, bright: 0.5, stiff: 0.1, settle: 4 } },
        // the sitar's gourd; its buzz (`buzz`) is the string rattling on the wide, curved bridge
        sitar:       { res: [[150, 4, 1], [350, 3, 0.8], [900, 3, 0.5], [2500, 3, 0.4]], dry: 0.85, pres: [3000, 3], top: 10000, decay: 1.5, click: 1.2,
                       def: { pick: 0.9, position: 0.08, bright: 0.7, stiff: 0.3, settle: 4, bloom: 0.3, buzz: 0.7 } },
        piano:       { res: [[85, 8, 0.32], [120, 7, 0.3], [180, 6, 0.3], [260, 6, 0.27], [340, 5, 0.24], [480, 5, 0.2], [650, 4, 0.19],
                             [900, 4, 0.17], [1300, 3, 0.14], [1800, 3, 0.1], [2600, 2.5, 0.08], [3500, 2, 0.07]],
                       dry: 0.9, pres: [2500, 1.5], top: 10000, click: 0.6,
                       def: { excite: "hammer", pick: 0.6, position: 0.125, decay: 9, bright: 0.5, bloom: 0, settle: 0, takes: 2, stroke: "down", unison: 0.8 } }
    };

    // The string's settings: the body's defaults, then the instrument's own `string` (or `piano`).
    // wave: "piano" is a string with the piano body (a felt hammer, two or three strings a note).
    static _stringSpec(inst) {
        const s = inst.string || inst.piano || {};
        const bodyName = s.body || (inst.wave === "piano" ? "piano" : "acoustic");
        const B = ActionTracker.STRING_BODIES[bodyName] || ActionTracker.STRING_BODIES.acoustic;
        const d = { ...(B.def || {}), ...s };
        const steel = (d.material || "steel") !== "nylon";
        return {
            body: ActionTracker.STRING_BODIES[bodyName] ? bodyName : "acoustic",
            excite: d.excite || "pluck",
            pick: d.pick ?? 0.5, position: d.position ?? 0.2, mute: d.mute ?? 0, decay: d.decay ?? 3,
            bright: d.bright ?? (steel ? 0.55 : 0.35), stroke: d.stroke || "alt",
            material: steel ? "steel" : "nylon", stiff: d.stiff ?? (steel ? 0.35 : 0.05),
            pickup: d.pickup ?? 0.25, takes: Math.max(1, Math.min(8, d.takes ?? 4)),
            bloom: d.bloom ?? 0.2, settle: d.settle ?? 8, click: d.click ?? 0.5,
            strings: d.strings ?? 0, unison: d.unison ?? 1,         // strings 0 = automatic (1, or a piano's 1-3)
            buzz: d.buzz ?? 0
        };
    }
    static _strokeUp(spec, c) {
        if (spec.stroke === "up") return true;
        if (spec.stroke === "down") return false;
        c._strokeUp = !c._strokeUp;
        return !c._strokeUp;                               // the first note is a down-stroke
    }
    // Which take of a note to play next (per channel, in turn).
    static _stringTake(spec, c) {
        c._strTake = ((c._strTake | 0) + 1) % spec.takes;
        return c._strTake;
    }
    static _stringKey(spec) {
        return [spec.body, spec.excite, spec.pick, spec.position, spec.mute, spec.decay, spec.bright, spec.stiff, spec.material,
                spec.pickup, spec.bloom, spec.settle, spec.click, spec.strings, spec.unison, spec.buzz].join("|");
    }
    // A string note as a generator: `data` fills a chunk at a time as playback reaches it
    // (fill(n) makes sure samples [0, n) exist), so starting a note costs almost nothing - the
    // work is spread over the note like any synth voice. Generators are cached and shared
    // (they're deterministic), so a repeated note replays what's already made.
    static _stringGen(freq, sr, spec, up, vel = 1, take = 0, scratch = false, pedal = false, soft = false) {
        const cache = ActionTracker._strCache || (ActionTracker._strCache = new Map());
        const v4 = Math.max(1, Math.min(4, Math.round(vel * 4)));          // velocity in 4 steps
        const key = [freq.toFixed(3), sr, ActionTracker._stringKey(spec), up ? 1 : 0, v4, take, pedal ? 1 : 0, soft ? 1 : 0].join("|");
        const hit = scratch ? null : cache.get(key);
        if (hit) { cache.delete(key); cache.set(key, hit); return hit; }  // most recently used last
        const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
        const B0 = ActionTracker.STRING_BODIES[spec.body] || ActionTracker.STRING_BODIES.acoustic;
        const B = spec.material === "nylon" && B0.nylon ? { ...B0, ...B0.nylon } : B0;
        const hammer = spec.excite === "hammer";
        const mute = clamp(spec.mute, 0, 1), velN = v4 / 4;
        const midiN = 69 + 12 * Math.log2(freq / 440);
        // low strings ring longer, high ones shorter (relative to G3); a piano's range is wider
        const t60 = Math.max(0.05, spec.decay * (B.decay ?? 1) * (1 - 0.9 * mute) *
                    clamp(Math.pow(196 / freq, hammer ? 0.8 : 0.5), hammer ? 0.12 : 0.35, 2));
        const len = Math.ceil(sr * Math.min(8, t60 * 1.1 + 0.05));
        let seed = (((freq * 1000) | 0) ^ (up ? 0x1e3779b9 : 0x05ebca6b)) + take * 0x2545f491;
        const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296 * 2 - 1; };
        const N = sr / Math.max(20, freq);
        const P = Math.max(2, Math.floor(N));
        // soft (una corda) pedal: the keyboard shifts, the hammer meets the strings with a softer,
        // less-worn part of its felt (darker), and misses one of each note's strings
        const unaCorda = soft && spec.excite === "hammer";
        const hard = clamp(spec.pick, 0, 1) * (unaCorda ? 0.35 : 1);
        // excitation (one period, or the hammer's contact if longer)
        let ex;
        if (hammer) {
            // A felt hammer. Bass hammers are big and heavy and stay on the string ~4 ms; treble
            // hammers are small and quick (~1 ms) - so the bass strike is round and dark, the treble
            // one crisp. Played harder, contact is shorter and the felt stiffer: the force rises
            // more steeply to its peak (a sharper pulse, sin^p), so the tone gets brighter, not just
            // louder. It strikes about 1/8 of the way along the string (nearer 1/12 up top).
            const reg = clamp((midiN - 21) / 87, 0, 1);
            const Tc = 0.0042 * Math.pow(2, -reg * 3) * (1.25 - 0.5 * velN * (0.6 + 0.4 * hard));
            const W = Math.max(2, Math.round(sr * Math.min(Tc, 0.9 / freq)));   // (never longer than one swing of the string)
            const p = 1 + 2.5 * velN * velN * (0.5 + 0.5 * hard);
            const pos = clamp(spec.position - 0.04 * clamp((midiN - 60) / 48, 0, 1), 0.02, 0.5);
            const shift = Math.max(1, Math.round(pos * P));
            ex = new Float32Array(Math.max(P, W + shift));
            for (let n = 0; n < W; n++) { const h = Math.pow(Math.sin(Math.PI * n / W), p); ex[n] += h; ex[n + shift] -= h; }
            let rms = 0;
            for (let n = 0; n < ex.length; n++) rms += ex[n] * ex[n];
            rms = Math.sqrt(rms / Math.max(P, 0.004 * sr)) || 1;           // the same strike energy at every pitch
            for (let n = 0; n < ex.length; n++) ex[n] *= (unaCorda ? 0.6 : 1) * 0.25 / rms;   // una corda: about 4 dB quieter
        } else {
            // a pluck: noise softened by the pick (and by playing softly), combed by the pluck position
            const alpha = clamp((0.08 + 0.92 * hard) * (0.45 + 0.55 * velN) * (up ? 1.15 : 1) * (mute > 0 ? 0.6 : 1), 0.02, 1);
            const exc = new Float32Array(P);
            let lp = 0, mean = 0;
            for (let n = 0; n < P; n++) { lp += alpha * (rnd() - lp); exc[n] = lp; mean += lp; }
            mean /= P;
            const shift = Math.max(1, Math.round(clamp(spec.position, 0.02, 0.5) * P));
            ex = new Float32Array(P);
            let rms = 0;
            for (let n = 0; n < P; n++) { ex[n] = (exc[n] - mean) - (exc[(n - shift + P) % P] - mean); rms += ex[n] * ex[n]; }
            rms = Math.sqrt(rms / P) || 1;
            for (let n = 0; n < P; n++) ex[n] *= 0.25 / rms;
        }
        const EXL = ex.length;
        // one string loop: delay line + damping + stiffness (all-pass dispersion) + fine tuning.
        // A piano's bass strings are much stiffer (wound, thick): their overtones run sharp.
        const S = mute > 0 ? 0.5 : 0.5 - 0.45 * clamp(spec.bright, 0, 1);
        // Stiffness: the overtones of a stiff string run sharp, f_n = n f0 sqrt(1 + B n^2). A piano's
        // B is lowest in the tenor and rises towards both ends (short, thick strings); it's
        // matched here by a chain of all-pass filters in the loop whose coefficient is solved for
        // each note so its 8th (or highest audible) overtone lands where B puts it. Plucked strings
        // keep the simple `stiff` amount.
        const w0 = 2 * Math.PI * freq / sr;
        const apd = (c, w) => {
            const re = c + Math.cos(w), im = -Math.sin(w), dr = 1 + c * Math.cos(w), di = -c * Math.sin(w);
            return -(Math.atan2(im, re) - Math.atan2(di, dr)) / w;
        };
        let K = 2, disp = -clamp(spec.stiff, 0, 0.9) * 0.6;
        if (hammer) {
            const Bpts = [[21, 4e-4], [45, 1.2e-4], [60, 3e-4], [84, 1.2e-3], [108, 6e-3]];
            let lb = Math.log(Bpts[0][1]);
            for (let i = 1; i < Bpts.length; i++) if (midiN >= Bpts[i - 1][0]) {
                const [m0, b0] = Bpts[i - 1], [m1, b1] = Bpts[i];
                lb = Math.log(b0) + (Math.log(b1) - Math.log(b0)) * clamp((midiN - m0) / (m1 - m0), 0, 1);
            }
            const Bc = Math.exp(lb) * (0.5 + clamp(spec.stiff, 0, 1));      // `stiff` 0.5 = a real piano
            K = 4;
            const nRef = clamp(Math.floor(Math.min(8, 4000 / freq)), 2, 8);
            const target = nRef * Math.sqrt(1 + Bc * nRef * nRef) / Math.sqrt(1 + Bc);
            const partial = (c) => {                                        // where the loop puts overtone nRef (in multiples of f0)
                const Nt = sr / freq, base = Nt - K * apd(c, w0);
                let f = freq * nRef;
                for (let it = 0; it < 20; it++) f = nRef * sr / (base + K * apd(c, 2 * Math.PI * f / sr));
                return f / freq;
            };
            // the all-passes can only take so much of the loop: keep their delay under 60% of it
            let lo = -0.95, hi = 0;
            { let a0 = -0.95, a1 = 0; if (K * apd(a0, w0) > 0.6 * (sr / freq)) { for (let it = 0; it < 30; it++) { const m = (a0 + a1) / 2; if (K * apd(m, w0) > 0.6 * (sr / freq)) a0 = m; else a1 = m; } lo = a1; } }
            if (partial(lo) < target) disp = lo;
            else {
                for (let it = 0; it < 30; it++) { const mid = (lo + hi) / 2; if (partial(mid) > target) lo = mid; else hi = mid; }
                disp = (lo + hi) / 2;
            }
        }
        const loop = (detuneCents, life) => {
            const f = freq * Math.pow(2, detuneCents / 1200), Nn = sr / f;
            // its own stiffness: the note's, unless that's more delay than a short string has room for
            let dc = disp;
            while (dc && K * apd(dc, 2 * Math.PI * f / sr) > 0.6 * (Nn - S)) dc = dc > -0.02 ? 0 : dc * 0.7;
            const D = Nn - S - (dc ? K * apd(dc, 2 * Math.PI * f / sr) : 0);   // tuned at its own pitch
            let Di = Math.floor(D), fr = D - Di;
            if (fr < 0.1 && Di > 1) { Di -= 1; fr += 1; }
            const M = Di + 2;
            return { Di, M, dc, C: (1 - fr) / (1 + fr), g: Math.pow(10, -3 / (t60 * life * f)), line: new Float32Array(M), w: 0, prev: 0, ax: new Float64Array(K), ay: new Float64Array(K), tx: 0, ty: 0 };
        };
        const buzz = clamp(spec.buzz, 0, 1), bz = 0.06 * (1 - buzz) + 0.004;
        const step = (L, xin) => {
            const r = L.line[(L.w - L.Di + L.M) % L.M];
            let s = L.g * ((1 - S) * r + S * L.prev);
            L.prev = r;
            const dc = L.dc;
            if (dc) for (let k = 0; k < K; k++) { const o = dc * s + L.ax[k] - dc * L.ay[k]; L.ax[k] = s; L.ay[k] = o; s = o; }
            if (buzz > 0 && s < -bz) s = -bz - (s + bz) * (0.3 + 0.5 * buzz);    // jawari: the string bounces off the bridge
            const ap = L.C * s + L.tx - L.C * L.ty; L.tx = s; L.ty = ap;
            const out = xin + ap;
            L.line[L.w] = out; L.w = L.w + 1 === L.M ? 0 : L.w + 1;
            return out;
        };
        // strings per note: a piano has 1 (deep bass), 2 (low tenor) or 3; a mandolin or
        // harpsichord 2 (`strings`), a hair apart in tuning (`unison` cents) - they beat
        // slowly and fade in two stages. One plucked string instead gets its second direction
        // of swing (`bloom`): a quieter copy a hair sharp that fades sooner.
        const nStr = spec.strings > 0 ? Math.min(3, spec.strings | 0) : hammer ? (midiN <= 33 ? 1 : midiN <= 45 ? 2 : 3) : 1;
        const bloom = nStr > 1 ? 0 : clamp(spec.bloom, 0, 1);
        const loops = [], wts = [];
        if (nStr > 1) {
            const u = spec.unison * (1 + 0.15 * take / 8);
            const offs = nStr === 2 ? [-0.5, 0.5] : [-1, 0, 1];
            offs.forEach((o, i) => { loops.push(loop(o * u, 1 - 0.08 * i)); wts.push(1 / nStr); });
            // una corda: the last string isn't struck - it only rings along, faintly, from the others
            if (unaCorda) { loops[nStr - 1].unstruck = true; }
        } else {
            loops.push(loop(0, 1)); wts.push(1 - 0.5 * bloom);
            if (bloom > 0) { loops.push(loop(1.2 + 0.4 * take / 8, 0.55)); wts.push(0.5 * bloom); }
        }
        // Sustain pedal down: the dampers lift and other strings ring along with this one - its
        // octave, twelfth and double octave (and an octave down) pick up a little of its energy
        // and keep ringing: the open, blooming sound of a pedalled piano.
        const sym = [];
        if (pedal && hammer) for (const [mul, lev] of [[0.5, 0.05], [2, 0.09], [3, 0.06], [4, 0.05]]) {
            const fs2 = freq * mul;
            if (fs2 < 30 || fs2 > sr * 0.4) continue;
            const save = freq;
            sym.push({ L: loop(1200 * Math.log2(mul), 1.4), lev });
            void save;
        }
        // a hard pluck starts sharp and settles into tune: the raw string is read slightly fast at first
        const cents = spec.settle * hard * velN * (mute > 0 ? 0.3 : 1), tau = 0.06 * sr;
        // the body
        const bq = (type, f, Q, gainDb = 0) => {
            const ww = 2 * Math.PI * Math.min(f, sr * 0.45) / sr, cw = Math.cos(ww), sw = Math.sin(ww), al = sw / (2 * Q), A2 = Math.pow(10, gainDb / 40);
            let b0, b1, b2, a0, a1, a2;
            if (type === "bandpass") { b0 = al; b1 = 0; b2 = -al; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; }
            else if (type === "lowpass") { b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = (1 - cw) / 2; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; }
            else { b0 = 1 + al * A2; b1 = -2 * cw; b2 = 1 - al * A2; a0 = 1 + al / A2; a1 = -2 * cw; a2 = 1 - al / A2; }
            const st = { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0, x1: 0, x2: 0, y1: 0, y2: 0 };
            st.run = (x) => { const yy = st.b0 * x + st.b1 * st.x1 + st.b2 * st.x2 - st.a1 * st.y1 - st.a2 * st.y2; st.x2 = st.x1; st.x1 = x; st.y2 = st.y1; st.y1 = yy; return yy; };
            return st;
        };
        let shape;
        if (B.pickup) {
            // an electric pickup hears the string at one point: a comb (bridge = bright and nasal,
            // neck = warm), then the pickup's own resonance and roll-off
            const pd = Math.max(1, Math.round(clamp(spec.pickup, 0.03, 0.5) * N)), hist = new Float32Array(pd + 1);
            const peak = bq("peaking", 3500, 1.2, 4), top = bq("lowpass", B.top, 0.707);
            let hw = 0;
            shape = (x) => { const old = hist[hw]; hist[hw] = x; hw = hw + 1 > pd ? 0 : hw + 1; return top.run(peak.run(x - old)); };
        } else if (B.res.length) {
            const res = B.res.map(([f, Q]) => bq("bandpass", f, Q)), mix = B.res.map((r) => r[2]), dry = B.dry;
            const pres = B.pres ? bq("peaking", B.pres[0], 1, B.pres[1]) : null;
            // a piano played softly is darker: the soundboard's top follows the hammer
            const top = B.top ? bq("lowpass", hammer ? B.top * (0.45 + 0.55 * velN * (0.5 + 0.5 * hard)) : B.top, 0.707) : null;
            shape = (x) => {
                let y = x * dry;
                for (let i = 0; i < res.length; i++) y += res[i].run(x) * mix[i];
                if (pres) y = pres.run(y);
                return top ? top.run(y) : y;
            };
        } else shape = (x) => x;
        // the attack noise: a pick or fingernail (bright), or the hammer's felt knock (dull, short)
        const clickLen = Math.round(sr * (hammer ? 0.006 : 0.004)), click = new Float32Array(clickLen);
        const clickAmt = clamp(spec.click, 0, 1) * (B.click ?? 1) * (0.3 + 0.7 * hard) * (0.5 + 0.5 * velN) * (mute > 0 ? 0.6 : 1) *
                         (hammer ? clamp((96 - midiN) / 36, 0.15, 1) : 1);          // the felt knock fades out up the keyboard
        if (clickAmt > 0) {
            let prevN = 0, lpN = 0;
            for (let n = 0; n < clickLen; n++) {
                const z = rnd(), env = Math.exp(-n / (clickLen * 0.3));
                if (hammer) { lpN += 0.15 * (z - lpN); click[n] = lpN * 0.6 * clickAmt * env; }
                else { click[n] = (z - prevN) * 0.35 * clickAmt * env; prevN = z; }
            }
        }
        // a piano key bottoming out on its keybed: a short, low thud (louder the harder it's played)
        const thumpLen = hammer ? Math.round(sr * 0.025) : 0, thump = new Float32Array(thumpLen);
        if (thumpLen) {
            let l1 = 0, l2 = 0;
            for (let n = 0; n < thumpLen; n++) {
                l1 += 0.02 * (rnd() - l1); l2 += 0.02 * (l1 - l2);
                thump[n] = l2 * 1.6 * (0.3 + 0.7 * velN) * Math.sin(Math.PI * n / thumpLen);
            }
        }
        // the generator
        const raw = new Float32Array(len + 2);
        let rawMade = 0, pos = 0, dx = 0, dy = 0;
        const nL = loops.length;
        // The bass growl: a piano's low strings stretch as they swing, which adds sum-and-difference
        // overtones ("phantom partials") - the metallic growl of a real piano's bass. A small
        // square-law term, stronger low down and when played hard.
        const growl = hammer ? 0.6 * clamp((57 - midiN) / 36, 0, 1) * velN * (0.5 + 0.5 * hard) : 0;
        let gx = 0, gy = 0, uFeed = 0;
        const nS = sym.length;
        const makeRaw = (upTo) => {
            upTo = Math.min(upTo, raw.length);
            for (let n = rawMade; n < upTo; n++) {
                const xin = n < EXL ? ex[n] : 0;
                let y = 0;
                let struck = 0, free = 0;
                for (let i = 0; i < nL; i++) {
                    const L = loops[i];
                    if (L.unstruck) free += step(L, uFeed) * wts[i];       // driven only by the struck strings
                    else struck += step(L, xin) * wts[i];
                }
                uFeed = struck * 0.03;                                     // (through the bridge, one sample later)
                y = struck + free;
                if (nS) { let sy = 0; for (let i = 0; i < nS; i++) sy += step(sym[i].L, y * sym[i].lev * 0.02); y += sy; }
                if (growl) { const q = y * y; gy = q - gx + 0.995 * gy; gx = q; y += growl * gy; }
                raw[n] = y;
            }
            if (upTo > rawMade) rawMade = upTo;
        };
        const gen = { data: new Float32Array(len), made: 0, len };
        gen.fill = (upTo) => {
            upTo = Math.min(len, Math.max(upTo, gen.made + 512));                // in chunks
            const d = gen.data;
            for (let n = gen.made; n < upTo; n++) {
                let x;
                if (cents > 0.05) {
                    const k = pos | 0;
                    if (k + 2 > rawMade) makeRaw(k + 1024);
                    x = k + 1 < len ? raw[k] + (raw[k + 1] - raw[k]) * (pos - k) : 0;
                    pos += Math.pow(2, (cents * Math.exp(-n / tau)) / 1200);
                } else {
                    if (n + 1 > rawMade) makeRaw(n + 1024);
                    x = raw[n];
                }
                const y = shape(x) + (n < clickLen ? click[n] : 0) + (n < thumpLen ? thump[n] : 0);
                dy = y - dx + 0.995 * dy; dx = y;                                // DC blocker
                d[n] = dy * gen.level;
            }
            if (upTo > gen.made) gen.made = upTo;
        };
        if (scratch) gen.level = 1;
        else {                                                               // between the octaves it was measured at
            const lv = ActionTracker._stringLevel(spec), x = clamp((midiN - 24) / 12, 0, 7), i0 = Math.min(6, Math.floor(x));
            gen.level = Math.exp(Math.log(lv[i0]) + (Math.log(lv[i0 + 1]) - Math.log(lv[i0])) * (x - i0));
        }
        if (scratch) return gen;
        // keep the cache's memory bounded (about 32 MB of samples), oldest first
        cache.set(key, gen);
        let total = 0;
        for (const g of cache.values()) total += g.len;
        for (const [k, g] of cache) { if (total <= 8e6 || g === gen) break; total -= g.len; cache.delete(k); }
        return gen;
    }

    // A whole string note at once (offline / tests).
    static _stringWave(freq, sr, spec, up, vel = 1, take = 0) {
        const g = ActionTracker._stringGen(freq, sr, spec, up, vel, take);
        g.fill(g.len);
        return g.data;
    }

    // Output level for a string sound: measured once per sound (a quarter second of a G3 at full
    // velocity) so every body / material comes out about as loud, without measuring each note. Measured on
    // the main thread when a song is registered (createSound) or first played (warmStrings), and
    // sent to the audio thread with the song; only a sound nobody warmed is measured on first use.
    static _stringLevelKey(spec) {
        return ActionTracker._stringKey({ ...spec, decay: 0, settle: 0 });
    }
    static _stringLevel(spec) {
        const cache = ActionTracker._strLevel || (ActionTracker._strLevel = new Map());
        const key = ActionTracker._stringLevelKey(spec);
        if (cache.has(key)) return cache.get(key);
        cache.set(key, [1, 1, 1, 1, 1, 1, 1, 1]);                            // (measure with level 1)
        // By how loud it sounds, not its peak: a string is all attack and fade, so levelled by its
        // peak it sat 10-15 dB under a saw at the same gain. Measured once per octave (C1 .. C8: a
        // piano's treble and bass behave very differently), the average over each note's first
        // quarter second is set to 0.45 (a full-scale saw averages 0.58) - so gain means about the
        // same for a string as for any synth sound - but never so much that its attack peak passes 0.95.
        const sr = 48000, level = new Float64Array(8);
        for (let o = 0; o < 8; o++) {
            const f = 440 * Math.pow(2, (24 + 12 * o - 69) / 12);
            const ref = ActionTracker._stringGen(f, sr, { ...spec, decay: spec.excite === "hammer" ? 9 : 3, settle: 0 }, false, 1, 0, true);
            const n = Math.min(ref.len, Math.round(sr * 0.25));
            ref.fill(n);
            let ss = 0, pk = 0;
            for (let i = 0; i < n; i++) { const v = ref.data[i]; ss += v * v; pk = Math.max(pk, Math.abs(v)); }
            const rms = Math.sqrt(ss / n);
            level[o] = rms > 0 ? Math.min(0.45 / rms, 0.95 / pk) : 1;
        }
        const out = Array.from(level);
        cache.set(key, out);
        return out;
    }
    // Measure the level of every string sound a song uses (cheap after the first time).
    // Returns { key: level } for the audio thread.
    static warmStrings(song) {
        const out = {};
        for (const inst of Object.values((song && song.instruments) || {})) {
            if (!inst || (inst.wave !== "string" && inst.wave !== "piano")) continue;
            const spec = ActionTracker._stringSpec(inst);
            out[ActionTracker._stringLevelKey(spec)] = ActionTracker._stringLevel(spec);
        }
        return out;
    }

    // SoundFont notes: an instrument's adsr (scale 1) or filterEnv (scale = amount in Hz) as a
    // plain envelope, read at seconds since the note started (rel = seconds since release, or -1).
    static _sfEnv(adsr, scale) {
        const [a = 0.01, d = 0.1, s = 1, r = 0.1] = adsr;
        return { a: Math.max(1e-4, a), d: Math.max(1e-4, d), s, r: Math.max(1e-4, r), scale };
    }
    static _sfEnvAt(e, t, rel) {
        const at = (x) => x < e.a ? x / e.a : x < e.a + e.d ? 1 - (1 - e.s) * ((x - e.a) / e.d) : e.s;
        if (rel < 0) return at(t) * e.scale;
        return at(Math.max(0, t - rel)) * Math.max(0, 1 - rel / e.r) * e.scale;
    }

    // The amp follows its input's loudness: distortion squashes everything to about the same
    // level, so left alone the amp's output hardly depends on how loud the guitar going in is
    // (its gain would only change the distortion). Each tick the tracker estimates how loud the
    // channel's notes are going in (their envelope gains x a typical level for their sound) and
    // sets the amp's output so it comes out about as loud as that, times `level`: an instrument's
    // gain stays its volume, `drive` only changes the tone. Short-term squash (the sustain) is
    // kept: the output follows over about 0.3 s. The same estimate drives both engines.
    static _ampOutRms(s, a) {                              // the amp's output for a sine of RMS a (table, cached)
        const tab = s._tab || (s._tab = (() => {
            const out = new Float64Array(64);
            for (let i = 0; i < 64; i++) {
                const A = Math.pow(10, -4 + i * 5 / 63) * Math.SQRT2;
                let ss = 0;
                for (let j = 0; j < 64; j++) { const y = ActionTracker._ampShape2(ActionTracker._ampShape(A * Math.sin(2 * Math.PI * (j + 0.5) / 64), s.k, s.bias), s.k2); ss += y * y; }
                out[i] = Math.sqrt(ss / 64);
            }
            return out;
        })());
        const x = Math.max(0, Math.min(63, (Math.log10(Math.max(a, 1e-4)) + 4) * 63 / 5)), i = Math.min(62, Math.floor(x));
        return tab[i] + (tab[i + 1] - tab[i]) * (x - i);
    }
    // A note's typical loudness for its sound, at envelope gain 1 (strings fade on their own).
    static _voiceRms(v, time) {
        const inst = v.inst || {};
        if (inst.wave === "string" || inst.wave === "piano") {
            const spec = ActionTracker._stringSpec(inst), B = ActionTracker.STRING_BODIES[spec.body] || {};
            const f = v.lastFreq || 196, t60 = Math.max(0.05, spec.decay * (B.decay ?? 1) * Math.max(0.35, Math.min(2, Math.sqrt(196 / f))));
            return 0.45 * Math.exp(-6.91 * Math.max(0, time - (v.start ?? time)) / t60);
        }
        if (inst.wave === "noise") return 0.5;
        if (inst.wave === "sine" || inst.wave === "triangle") return 0.65;
        return 0.6;                                            // saw / square / pulse / layers
    }
    _ampAuto(c, time) {
        const s = c.ampSpec;
        let p = 0;
        const add = (v) => { if (v && !v.stopped && !v.sf2) { const g = (v.lastGain ?? 0) * ActionTracker._voiceRms(v, time); p += g * g; } };
        add(c.voice);
        for (const b of c.bg) add(b);
        if (c.voice && c.voice.sf2) p += Math.pow(0.3 * (c.vol ?? 1), 2);     // soundfont notes: a rough level
        const a = Math.sqrt(p);
        if (a < 1e-4) return;                                  // silence: keep the last setting
        // (the presence lift and the second stage add about 5 dB of perceived loudness; distortion
        // holds fading notes up a little more with drive)
        const trim = Math.pow(10, -(4.5 + 1.5 * s.drive) / 20);
        const target = Math.max(0.02, Math.min(20, trim * a / Math.max(1e-6, ActionTracker._ampOutRms(s, a))));
        this._ampSet(c, target, time);
    }
    // Node engine: ride the amp's output gain (the audio-thread engine overrides this).
    _ampSet(c, g, time) {
        if (c.ampOut) c.ampOut.gain.setTargetAtTime(g * c.ampSpec.level * c.ampSpec.mix, Math.max(time, this.context.currentTime), 0.3);
    }

    // The guitar amp, as a real one is built:
    //   pre:   tighten the lows and push the mids before the distortion (like an overdrive pedal in
    //          front of the amp), so the distortion grips the mids and chords stay clear
    //   stage 1 (preamp): a tube-like soft clip, lopsided (bias) for warmth
    //   between: a gentle low cut (the coupling between the stages)
    //   stage 2 (power amp): a softer, rounder clip on top
    //   cab:   a guitar speaker: a low thump (~110 Hz), the boxy range scooped (~400 Hz), presence
    //          (~2.5 kHz), and a very steep top cut - three stacked lowpasses
    // Both distortion stages run 4x oversampled. Both engines build from these lists.
    static _ampSpec(a) {
        const drive = Math.max(0, Math.min(1, a.drive ?? 0.5));
        const s = { kind: "amp", drive, k: 1 + 40 * drive * drive, k2: 1.5 + 3 * drive, bias: a.bias ?? 0.15,
                    level: a.level ?? 1, mix: a.mix ?? 1, inter: 120 };
        const tone = a.tone ?? 5000;
        s.pre = [{ type: "highpass", f: a.tight ?? 100, Q: -3.01 }, { type: "peaking", f: a.push ?? 720, Q: 0.7, gain: a.pushDb ?? 6 },
                 { type: "lowpass", f: 6500, Q: -3.01 }];
        s.cab = [{ type: "highpass", f: a.low ?? 75, Q: -3.01 }, { type: "peaking", f: 110, Q: 1, gain: a.thump ?? 3 },
                 { type: "peaking", f: 400, Q: 1.2, gain: -(a.scoop ?? 4) }, { type: "peaking", f: a.midFreq ?? 2500, Q: 0.8, gain: a.mid ?? 4 },
                 { type: "lowpass", f: tone, Q: -3.01 }, { type: "lowpass", f: tone, Q: -3.01 }, { type: "lowpass", f: tone * 1.25, Q: -3.01 }];
        return s;
    }
    // The power stage: a rounder clip, normalised so a full input stays full.
    static _ampShape2(x, k2) { return Math.tanh(k2 * x) / Math.tanh(k2); }

    // The amp's distortion: a tube-like soft clip, slightly lopsided (bias) for warmth. k = pre-gain.
    static _ampShape(x, k, bias) {
        return Math.tanh(k * x + bias) - Math.tanh(bias);
    }

    // cfg.eq = { low, mid, high (dB), lowFreq 200, midFreq 1000, midQ 1, highFreq 5000,
    // lowCut, highCut (Hz) }: per-channel tone shaping (shelves, a bell, cut filters).
    static _eqSpec(eq) {
        if (!eq) return null;
        const b = [];
        if (eq.lowCut) b.push({ type: "highpass", f: eq.lowCut, Q: -3.01, gain: 0 });
        if (eq.low) b.push({ type: "lowshelf", f: eq.lowFreq ?? 200, Q: 1, gain: eq.low });
        if (eq.mid) b.push({ type: "peaking", f: eq.midFreq ?? 1000, Q: eq.midQ ?? 1, gain: eq.mid });
        if (eq.high) b.push({ type: "highshelf", f: eq.highFreq ?? 5000, Q: 1, gain: eq.high });
        if (eq.highCut) b.push({ type: "lowpass", f: eq.highCut, Q: -3.01, gain: 0 });
        return b.length ? b : null;
    }

    // cfg.comp = { threshold -18 dB, ratio 4, attack 0.005 s, release 0.15 s, knee 6 dB,
    // makeup 0 dB }: evens the channel's level out, louder parts pulled down.
    static _compSpec(c) {
        if (!c) return null;
        return { threshold: c.threshold ?? -18, ratio: Math.max(1, c.ratio ?? 4), attack: Math.max(0.0005, c.attack ?? 0.005),
                 release: Math.max(0.005, c.release ?? 0.15), knee: Math.max(0, c.knee ?? 6), makeup: c.makeup ?? 0 };
    }

    // cfg.duck = { by: channel index (or [indices]), depth 0.6, attack 0.005, hold 0.02,
    // release 0.15 }: sidechain ducking - each note on a `by` channel dips this channel's
    // level by `depth` (0..1), then lets it swell back.
    static _duckSpec(d) {
        if (!d) return null;
        return { by: [].concat(d.by ?? 0), depth: Math.max(0, Math.min(1, d.depth ?? 0.6)), attack: Math.max(0.001, d.attack ?? 0.005),
                 hold: Math.max(0, d.hold ?? 0.02), release: Math.max(0.005, d.release ?? 0.15) };
    }

    // song.limiter = { ceiling -0.3 dB, release 0.1 s }: a brick wall on the song's synth,
    // echo and reverb output so nothing goes over the ceiling.
    static _limiterSpec(l) {
        if (!l) return null;
        return { ceiling: Math.min(0, l.ceiling ?? -0.3), release: Math.max(0.01, l.release ?? 0.1) };
    }

    // Sidechain: a note starting on channel `c` ducks every channel whose duck.by names it.
    _duckFrom(c, time) {
        const h = c.handle;
        if (!h || !h._duckers) return;
        for (const t of h._duckers) if (t.duck.by.includes(c.idx)) this._duckRamp(t, 1 - t.duck.depth, t.duck, time);
    }

    // song.automation = [{ ch, param, points: [[order, row, value] | [songRow, value], ...] }]:
    // smooth changes over the song, interpolated tick by tick between the points (held before
    // the first and after the last). Per channel `param`:
    //   cutoff  octaves added to the filter (on top of its envelope / LFO)
    //   volume  0..1 x the channel's volume       pan  -1..1 added to the pan
    //   fm      x the FM index    lfo  x the filter LFO depth
    //   send    x the echo send   reverb  x the reverb send
    // Returns per channel { param: [[songRow, value]...] }, songRow = rows from the start.
    static _normalizeAutomation(song) {
        if (!Array.isArray(song.automation) || !song.automation.length) return null;
        const order = song.order && song.order.length ? song.order : Object.keys(song.patterns || {});
        const start = [];
        let acc = 0;
        for (const k of order) { start.push(acc); acc += ((song.patterns || {})[k] || []).length || 0; }
        const byCh = {};
        for (const a of song.automation) {
            if (!a || !Array.isArray(a.points) || !a.points.length) continue;
            const pts = a.points.map((p) => p.length >= 3 ? [(start[p[0]] ?? acc) + p[1], p[2]] : [p[0], p[1]]).sort((x, y) => x[0] - y[0]);
            for (const ch of [].concat(a.ch ?? 0)) (byCh[ch] = byCh[ch] || {})[a.param] = pts;
        }
        return { start, byCh };
    }

    // This channel's automation values at the current tick, or null.
    _autoAt(song, c, state) {
        const au = song.automation, lanes = au && au.byCh[c.idx];
        if (!lanes) return null;
        const pos = (au.start[state.orderIndex] || 0) + state.row + state.tick / state.speed;
        const out = {};
        for (const [param, pts] of Object.entries(lanes)) {
            if (pos <= pts[0][0]) { out[param] = pts[0][1]; continue; }
            const last = pts[pts.length - 1];
            if (pos >= last[0]) { out[param] = last[1]; continue; }
            for (let i = 1; i < pts.length; i++) {
                if (pos <= pts[i][0]) {
                    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
                    out[param] = x1 > x0 ? y0 + ((y1 - y0) * (pos - x0)) / (x1 - x0) : y1;
                    break;
                }
            }
        }
        return out;
    }

    // Send automation: node engine sets the channel's send gains (the worklet overrides).
    _autoSends(c, A, inst, time) {
        if (A.send !== undefined && c.send) c.send.gain.setValueAtTime(this._sendFor(c, inst) * A.send, time);
        if (A.reverb !== undefined && c.rsend) c.rsend.gain.setValueAtTime(this._sendFor(c, inst, "rev") * A.reverb, time);
    }

    _delaySeconds(song, state, which = 1) {
        const rows = which === 2 ? song.delay2.time : (state.delayRows ?? song.delay.time);
        return Math.min(3.9, (rows * 60) / state.tempo / song.rowsPerBeat);
    }

    _sendFor(c, inst, which = 1) {
        const k = which === "rev" ? "reverb" : which === 2 ? "send2" : "send";
        return Math.max(0, Math.min(1, (inst && inst[k]) ?? c.cfg[k] ?? 0));
    }

    // How long the echo keeps ringing after the last note (until repeats fall ~60 dB).
    _delayTail(song) {
        const tail = (d, which) => {
            if (!d) return 0;
            const repeats = Math.log(0.001) / Math.log(Math.max(0.01, d.feedback));
            return Math.min(6, repeats * this._delaySeconds(song, { tempo: song.bpm }, which));
        };
        return Math.max(tail(song.delay, 1), tail(song.delay2, 2), song.reverb ? Math.min(8, song.reverb.decay + song.reverb.predelay) : 0);
    }

    // Node engine: ping-pong delay graph. input -> delay -> tone lowpass -> out, and back
    // round through `feedback` (to the other side when ping-ponging). Mirrors the
    // audio-thread delay in actionaudioworklet.js.
    // Web Audio adds one render quantum (128 frames) to every trip around a feedback loop,
    // so each loop's DelayNode is set 128 frames short and the taps taken off it get those
    // 128 frames back through a plain delay: loop period and output timing exact.
    _makeNodeReverb(song, dest) {
        const ctx = this.context, rv = song.reverb, sr = ctx.sampleRate, lay = ActionTracker._reverbLayout(rv, sr);
        const Q = 128 / sr;
        const input = ctx.createGain();
        const mono = ctx.createGain();                          // (L + R) / 2
        mono.channelCount = 1;
        mono.channelCountMode = "explicit";
        mono.gain.value = lay.inGain;
        input.connect(mono);
        const nodes = [input, mono];
        let pre = mono;
        if (lay.pre > 0) { pre = ctx.createDelay(1); pre.delayTime.value = lay.pre / sr; mono.connect(pre); nodes.push(pre); }
        const side = (S, fbs) => {
            const sum = ctx.createGain(), late = ctx.createDelay(1);
            late.delayTime.value = Q;
            sum.connect(late);
            nodes.push(sum, late);
            S.combs.forEach((D, i) => {                          // comb: delayed out, damped and fed back
                const d = ctx.createDelay(1);
                d.delayTime.value = D / sr - Q;
                const lp = ctx.createBiquadFilter();
                lp.type = "lowpass";
                lp.frequency.value = rv.damp;
                lp.Q.value = -3.01;
                const fb = ctx.createGain();
                fb.gain.value = fbs[i];
                pre.connect(d); d.connect(sum); d.connect(lp); lp.connect(fb); fb.connect(d);
                nodes.push(d, lp, fb);
            });
            let x = late;
            S.aps.forEach((D) => {                               // allpass: out = delayed - in
                const inN = ctx.createGain(), d = ctx.createDelay(1), tap = ctx.createDelay(1), fb = ctx.createGain(), neg = ctx.createGain(), out = ctx.createGain();
                d.delayTime.value = D / sr - Q;
                tap.delayTime.value = Q;
                fb.gain.value = 0.5;
                neg.gain.value = -1;
                x.connect(inN); inN.connect(d); d.connect(fb); fb.connect(inN); d.connect(tap); tap.connect(out); x.connect(neg); neg.connect(out);
                nodes.push(inN, d, tap, fb, neg, out);
                x = out;
            });
            return x;
        };
        const oL = side(lay.L, lay.fbL), oR = side(lay.R, lay.fbR);
        const merger = ctx.createChannelMerger(2);
        [[oL, lay.w1, 0], [oR, lay.w2, 0], [oR, lay.w1, 1], [oL, lay.w2, 1]].forEach(([src, w, ch]) => {
            const g = ctx.createGain();
            g.gain.value = w * lay.wet;
            src.connect(g);
            g.connect(merger, 0, ch);
            nodes.push(g);
        });
        merger.connect(dest);
        nodes.push(merger);
        return { input, disconnect: () => nodes.forEach((n) => { try { n.disconnect(); } catch (e) {} }) };
    }

    // Node engine: a channel's insert chain (chorus / flanger / phaser) from `src` to `dest`.
    _makeNodeInserts(specs, src, t0, c = null) {
        const ctx = this.context;
        let head = src;
        const lfo = (rate, cosine) => {
            const o = ctx.createOscillator();
            if (cosine) o.setPeriodicWave(this._cosWave());
            o.frequency.value = rate;
            o.start(t0);
            return o;
        };
        for (const s of specs) {
            if (s.kind === "amp") { head = this._makeNodeAmp(s, head, c); continue; }
            if (s.kind === "ott") { head = this._makeNodeOtt(s, head); continue; }
            const split = ctx.createChannelSplitter(2), merge = ctx.createChannelMerger(2);
            const dry = ctx.createGain(), wet = ctx.createGain(), out = ctx.createGain();
            dry.gain.value = 1 - s.mix;
            wet.gain.value = s.mix;
            head.connect(dry);
            head.connect(split);
            [0, 1].forEach((side) => {
                const l = lfo(s.rate, side === 1), lg = ctx.createGain();
                l.connect(lg);
                if (s.kind === "mod") {
                    const d = ctx.createDelay(0.2);
                    d.delayTime.value = s.delay;
                    lg.gain.value = s.depth;
                    lg.connect(d.delayTime);
                    split.connect(d, side);
                    d.connect(merge, 0, side);
                } else {
                    let x = null;
                    lg.gain.value = s.depth;
                    for (let k = 0; k < s.stages; k++) {
                        const ap = ctx.createBiquadFilter();
                        ap.type = "allpass";
                        ap.frequency.value = s.center;
                        ap.Q.value = s.Q;
                        lg.connect(ap.frequency);
                        if (x) x.connect(ap); else split.connect(ap, side);
                        x = ap;
                    }
                    x.connect(merge, 0, side);
                }
            });
            merge.connect(wet);
            dry.connect(out);
            wet.connect(out);
            head = out;
        }
        return head;
    }

    // Node engine: OTT. The same three bands as the audio thread (LR4 low and high, mid = the rest),
    // each through Web Audio's compressor (downward only) with a fixed lift standing in for the
    // upward part: close to the audio-thread OTT, not identical.
    _makeNodeOtt(s, head) {
        const ctx = this.context;
        const bq = (type, f) => { const n = ctx.createBiquadFilter(); n.type = type; n.frequency.value = f; n.Q.value = -3.0103; return n; };
        // Linkwitz-Riley crossovers: low | rest, then rest -> mid | high (the bands add back up flat)
        const lr4 = (src, type, f) => { const a = bq(type, f), b = bq(type, f); src.connect(a); a.connect(b); return b; };
        const low = lr4(head, "lowpass", s.lo), rest = lr4(head, "highpass", s.lo);
        const mid = lr4(rest, "lowpass", s.hi), high = lr4(rest, "highpass", s.hi);
        const dry = ctx.createGain(), wet = ctx.createGain(), out = ctx.createGain();
        dry.gain.value = 1 - s.mix; wet.gain.value = s.mix;
        [low, mid, high].forEach((band) => {
            const k = ctx.createDynamicsCompressor();
            k.threshold.value = s.thr; k.ratio.value = Math.min(20, s.down); k.knee.value = 6;
            k.attack.value = s.attack; k.release.value = s.release;
            const mk = ctx.createGain();
            mk.gain.value = Math.pow(10, (s.out + Math.min(s.maxUp, (1 - 1 / s.up) * 9) - ActionTracker._autoMakeup(k)) / 20);
            band.connect(k); k.connect(mk); mk.connect(wet);
        });
        head.connect(dry); dry.connect(out); wet.connect(out);
        return out;
    }

    // Node engine: the guitar amp. tighten (highpass) -> distortion -> speaker cabinet
    // (low cut, a mid bump, a steep top cut) -> level, mixed with the dry signal.
    _makeNodeAmp(s, head, c = null) {
        const ctx = this.context;
        const bq = (b) => { const n = ctx.createBiquadFilter(); n.type = b.type; n.frequency.value = b.f; n.Q.value = b.Q; n.gain.value = b.gain || 0; return n; };
        const dry = ctx.createGain(), wet = ctx.createGain(), out = ctx.createGain();
        dry.gain.value = 1 - s.mix; wet.gain.value = s.mix * s.level / Math.sqrt(s.k);   // until _ampAuto takes over
        if (c) { c.ampSpec = s; c.ampOut = wet; }
        const shaper = (fn, range) => {                       // a curve over inputs -range..range
            const sh = ctx.createWaveShaper(), N = 4096, curve = new Float32Array(N);
            for (let i = 0; i < N; i++) curve[i] = fn((i / (N - 1) * 2 - 1) * range);
            sh.curve = curve; sh.oversample = "4x";
            const inG = ctx.createGain(); inG.gain.value = 1 / range; inG.connect(sh);
            return { input: inG, output: sh };
        };
        const st1 = shaper((x) => ActionTracker._ampShape(x, s.k, s.bias), 4);
        const st2 = shaper((x) => ActionTracker._ampShape2(x, s.k2), 1.5);
        const a = Math.exp(-2 * Math.PI * s.inter / ctx.sampleRate);       // between the stages: a one-pole low cut
        const inter = ctx.createIIRFilter([a, -a], [1, -a]);
        let x = head;
        for (const b of s.pre) { const n = bq(b); x.connect(n); x = n; }
        x.connect(st1.input); st1.output.connect(inter); inter.connect(st2.input); x = st2.output;
        for (const b of s.cab) { const n = bq(b); x.connect(n); x = n; }
        x.connect(wet); wet.connect(out);
        head.connect(dry); dry.connect(out);
        return out;
    }

    // Node engine: a channel's mix chain after its inserts: EQ -> compressor -> duck gain.
    // (The compressor is Web Audio's DynamicsCompressorNode, which adds its own make-up gain:
    // close to the audio-thread compressor, not identical.)
    _makeNodeChannelChain(c, head) {
        const ctx = this.context;
        const eq = ActionTracker._eqSpec(c.cfg.eq);
        if (eq) for (const b of eq) {
            const f = ctx.createBiquadFilter();
            f.type = b.type; f.frequency.value = b.f; f.Q.value = b.Q; f.gain.value = b.gain;
            head.connect(f); head = f;
        }
        const comp = ActionTracker._compSpec(c.cfg.comp);
        if (comp) {
            const k = ctx.createDynamicsCompressor();
            k.threshold.value = comp.threshold; k.ratio.value = Math.min(20, comp.ratio); k.knee.value = Math.min(40, comp.knee);
            k.attack.value = comp.attack; k.release.value = comp.release;
            const mk = ctx.createGain();
            mk.gain.value = Math.pow(10, (comp.makeup - ActionTracker._autoMakeup(k)) / 20);
            head.connect(k); k.connect(mk); head = mk;
        }
        c.duck = ActionTracker._duckSpec(c.cfg.duck);
        if (c.duck) {
            c.duckGain = ctx.createGain();
            c.duckGain.gain.value = 1;
            head.connect(c.duckGain); head = c.duckGain;
        }
        return head;
    }

    // Chrome's DynamicsCompressorNode adds its own make-up gain: 0.6 x the gain reduction a
    // full-scale signal would get (dB). Returned so it can be taken back off.
    static _autoMakeup(k) {
        const T = k.threshold.value, R = Math.max(1, k.ratio.value);
        return -0.6 * T * (1 - 1 / R);
    }

    _duckRamp(t, floor, d, time) {
        const g = t.duckGain.gain;
        g.cancelScheduledValues(time);
        g.setTargetAtTime(floor, time, d.attack / 3);
        g.setTargetAtTime(1, time + d.attack + d.hold, d.release / 3);
    }

    // Each line runs one render quantum (128 frames) short and its output gets them back
    // through a plain delay: Web Audio adds a quantum to every trip around a feedback loop,
    // so this keeps every repeat on time (see _makeNodeReverb).
    _makeNodeDelay(song, dest, d = song.delay) {
        const ctx = this.context;
        const Q = 128 / ctx.sampleRate;
        const nodes = [];
        const mk = (fn) => { const n = fn(); nodes.push(n); return n; };
        const lowpass = () => mk(() => {
            const lp = ctx.createBiquadFilter();
            lp.type = "lowpass";
            lp.frequency.value = d.tone;
            lp.Q.value = -3.01;                      // no resonance bump (Butterworth)
            return lp;
        });
        const gain = (v) => mk(() => { const g = ctx.createGain(); g.gain.value = v; return g; });
        const delay = (max) => mk(() => ctx.createDelay(max));
        const input = gain(1);
        const merger = mk(() => ctx.createChannelMerger(2));
        const late = delay(1);
        late.delayTime.value = Q;
        const wet = gain(d.level);
        merger.connect(late);
        late.connect(wet);
        wet.connect(dest);
        // Every feedback loop is ONE delay line: Web Audio adds a render quantum (128 frames) to
        // each trip around a loop, so loop lines run 128 frames short and every output goes
        // through `late` (128 frames) - all repeats land exactly on time.
        const timed = [];                            // [delayNode, multiple of the echo time, minus]
        const fb = d.feedback;
        if (d.pingpong) {
            // Ping-pong as two independent loops of twice the echo time: the first side repeats
            // at 1, 3, 5... echo times, the other at 2, 4, 6..., each pass through the tone
            // filter and feedback once per echo time, same as the audio-thread version.
            const mono = gain(1);
            mono.channelCount = 1;
            mono.channelCountMode = "explicit";
            input.connect(mono);
            const first = d.pingpong === "right" ? 1 : 0;
            const side = (startMul, filters, startGain, ch) => {
                const head = delay(8);
                timed.push([head, startMul, Q]);
                mono.connect(head);
                let x = head;
                for (let k = 0; k < filters; k++) { const lp = lowpass(); x.connect(lp); x = lp; }
                const g0 = gain(startGain);
                x.connect(g0);
                const node = gain(1);                // this side's repeats
                g0.connect(node);
                const loop = delay(8);
                timed.push([loop, 2, Q]);
                const lp1 = lowpass(), lp2 = lowpass(), g2 = gain(fb * fb);
                node.connect(loop); loop.connect(lp1); lp1.connect(lp2); lp2.connect(g2); g2.connect(node);
                node.connect(merger, 0, ch);
            };
            side(1, 1, 1, first);
            side(2, 2, fb, 1 - first);
        } else {
            const split = mk(() => ctx.createChannelSplitter(2));
            input.connect(split);
            [0, 1].forEach((ch) => {
                const dl = delay(4);
                timed.push([dl, 1, Q]);
                const lp = lowpass(), g = gain(fb);
                split.connect(dl, ch);
                dl.connect(lp); lp.connect(g); g.connect(dl);
                lp.connect(merger, 0, ch);
            });
        }
        return {
            input,
            setTime: (sec, at) => timed.forEach(([dl, mul, minus]) => dl.delayTime.setTargetAtTime(Math.max(Q, sec * mul - minus), at, 0.05)),
            disconnect: () => nodes.forEach((n) => { try { n.disconnect(); } catch (e) {} })
        };
    }

    _setDelayTime(handle, time) {
        const first = !handle._delayTimed;
        const at = first ? Math.max(0, time - 0.2) : time;        // settle before the first note
        if (handle._delay) handle._delay.setTime(this._delaySeconds(handle._song, handle._state), at);
        if (handle._delay2) handle._delay2.setTime(this._delaySeconds(handle._song, handle._state, 2), at);
        handle._delayTimed = true;
    }

    // song.swing: a number (rows of delay on the off-16ths) or { amount, unit }, where
    // unit is the swung step in rows (1 = 16ths, 2 = 8ths at rowsPerBeat 4) and amount
    // is how late the off-beat lands, in rows (0.5 = half a row; 0 = straight).
    static _normalizeSwing(swing) {
        if (!swing) return null;
        const s = typeof swing === "number" ? { amount: swing, unit: 1 } : swing;
        const unit = Math.max(1, Math.round(s.unit || 1));
        const amount = Math.max(0, Math.min(0.95, s.amount || 0));   // one row absorbs it, so < 1 row
        return amount > 0 ? { amount, unit } : null;
    }

    _createHandle(song, options) {
        const tracker = this;
        const ctx = this.context;
        const volume = options.volume ?? 1;
        const songLoop = options.loop === undefined ? song.loop : options.loop;

        const state = tracker._initState(song, options);
        const tickDur = () => tracker._tickDur(song, state);

        const handle = {
            isPlaying: false,
            isPaused: false,
            _state: state,
            _posQueue: [],                    // scheduled rows, {time, order, row, pattern, td}
            _pos: { time: 0, order: state.orderIndex, row: state.row, pattern: song.order[state.orderIndex], td: 0 },
            _sf2Timers: new Set(),            // pending soundfont note on/off timeouts
            _song: song,
            _channels: song.channels.map((cfg) => tracker._newChannelState(cfg)),
            _gain: null,
            _timer: null,
            _nextTime: 0,
            onEnd: options.onEnd || null,
            onRow: options.onRow || null
        };

        // `position` is what is being HEARD now, not what the scheduler has reached:
        // with a long lookahead the scheduler runs ahead of the audio clock.
        Object.defineProperty(handle, "position", {
            get: () => {
                const now = ctx.currentTime;
                const q = handle._posQueue;
                while (q.length && q[0].time <= now) handle._pos = q.shift();
                const p = handle._pos;
                const tick = p.td > 0 ? Math.min(state.speed - 1, Math.max(0, Math.floor((now - p.time) / p.td))) : 0;
                return { order: p.order, row: p.row, pattern: p.pattern, tick };
            }
        });
        Object.defineProperty(handle, "orderIndex", { get: () => state.orderIndex });
        Object.defineProperty(handle, "row", { get: () => state.row });

        handle._start = () => {
            if (handle.isPlaying) return;
            handle._gain = ctx.createGain();
            handle._gain.gain.value = volume;
            const lim = ActionTracker._limiterSpec(song.limiter);
            if (lim) {
                // Web Audio's compressor as a limiter (6 ms look-ahead, hard knee, 20:1).
                handle._limiter = ctx.createDynamicsCompressor();
                handle._limiter.threshold.value = lim.ceiling; handle._limiter.knee.value = 0; handle._limiter.ratio.value = 20;
                handle._limiter.attack.value = 0.001; handle._limiter.release.value = lim.release;
                const undo = ctx.createGain();
                undo.gain.value = Math.pow(10, -ActionTracker._autoMakeup(handle._limiter) / 20);
                // ...and a hard clip at the ceiling, since the compressor lets fast peaks through.
                const clip = ctx.createWaveShaper(), c = Math.pow(10, lim.ceiling / 20);
                clip.curve = Float32Array.from({ length: 4097 }, (_, i) => Math.max(-c, Math.min(c, (i / 2048) - 1)));   // unchanged below the ceiling
                handle._gain.connect(handle._limiter);
                handle._limiter.connect(undo);
                undo.connect(clip);
                clip.connect(tracker.output);
            } else handle._gain.connect(tracker.output);
            // Each channel gets its own bus so mute/solo act instantly, even on notes the
            // scheduler has already queued ahead of the audio clock.
            // song.delay: one echo per playback, after the handle gain's input so stop and
            // setVolume act on the tails too.
            handle._delay = song.delay ? tracker._makeNodeDelay(song, handle._gain) : null;
            handle._delay2 = song.delay2 ? tracker._makeNodeDelay(song, handle._gain, song.delay2) : null;
            handle._reverb = song.reverb ? tracker._makeNodeReverb(song, handle._gain) : null;
            handle._duckers = handle._channels.filter((c) => c.cfg.duck);
            handle._channels.forEach((c) => {
                c.bus = ctx.createGain();
                c.idx = handle._channels.indexOf(c);
                const ins = ActionTracker._insertSpecs(c.cfg);
                // A lane with a mix chain gets an input after its bus: SoundFont notes join there.
                if (ins || c.cfg.eq || c.cfg.comp || c.cfg.duck) { c.chainIn = ctx.createGain(); c.bus.connect(c.chainIn); }
                const head = c.chainIn || c.bus;
                let tail = ins ? tracker._makeNodeInserts(ins, head, ctx.currentTime + 0.06, c) : head;
                tail = tracker._makeNodeChannelChain(c, tail);
                tail.connect(handle._gain);
                c.dest = c.bus;
                c.handle = handle;
                if (handle._delay) {
                    c.send = ctx.createGain();
                    c.send.gain.value = tracker._sendFor(c, song.instruments[c.cfg.inst]);
                    c.bus.connect(c.send);
                    c.send.connect(handle._delay.input);
                }
                if (handle._delay2) {
                    c.send2 = ctx.createGain();
                    c.send2.gain.value = tracker._sendFor(c, song.instruments[c.cfg.inst], 2);
                    c.bus.connect(c.send2);
                    c.send2.connect(handle._delay2.input);
                }
                if (handle._reverb) {
                    c.rsend = ctx.createGain();
                    c.rsend.gain.value = tracker._sendFor(c, song.instruments[c.cfg.inst], "rev");
                    c.bus.connect(c.rsend);
                    c.rsend.connect(handle._reverb.input);
                }
            });
            tracker._allocSf2Channels(handle._channels, song);
            syncAudibility();
            // options.lookahead (seconds) is an OPT-IN for music players: schedule further
            // ahead so main-thread stalls (UI, game logic, GC) can't make notes late.
            // It never delays the start of playback, and stop/mute/volume stay instant.
            // Leave it unset for anything that must react quickly.
            handle._lookahead = options.lookahead !== undefined
                ? Math.max(0.02, options.lookahead)
                : handle._channels.some((c) => c.sf2)
                    ? Math.min(tracker.lookahead, tracker.sf2Lookahead)
                    : tracker.lookahead;
            handle.isPlaying = true;
            handle.isPaused = false;
            handle._nextTime = ctx.currentTime + 0.06;
            handle._timer = setInterval(() => handle._pump(), tracker.tickMs);
            handle._pump();
        };

        handle._pump = () => {
            if (!handle.isPlaying || handle.isPaused) return;
            let guard = 0;
            while (handle._nextTime < ctx.currentTime + handle._lookahead && guard++ < 512) {
                handle._processTick(handle._nextTime);
                handle._advanceTick();
                if (!handle.isPlaying) break;
            }
        };

        handle._processTick = (time) => tracker._processTick(handle, time);
        handle._advanceTick = () => tracker._advanceTick(handle);

        handle._endOfOrder = () => {
            if (songLoop !== false && songLoop !== null && songLoop !== undefined) {
                state.orderIndex = typeof songLoop === "number"
                    ? Math.max(0, Math.min(songLoop, song.order.length - 1))
                    : 0;
                state.row = 0;
                state.loopStart = {};
                state.loopCount = {};
            } else {
                handle._finish();
            }
        };

        handle._finish = () => {
            const endTime = handle._nextTime;
            handle._channels.forEach((c) => {
                if (c.voice && c.voice.sf2) tracker._sf2NoteOff(c, endTime);
                else if (c.voice) tracker._stopVoice(c.voice, endTime, 0.15);
                c.voice = null;
                tracker._stopBackground(c, endTime, 0.15);
            });
            handle.isPlaying = false;
            clearInterval(handle._timer);
            handle._timer = null;
            const g = handle._gain;
            const tail = tracker._delayTail(song);                 // let the echo ring out
            if (g) g.gain.setTargetAtTime(0, endTime + 0.4 + tail, 0.1);
            tracker._handles.delete(handle);
            if (handle._sf2Sends || handle._sf2Routes) {
                const sends = handle._sf2Sends || [];
                setTimeout(() => { sends.forEach((s) => { try { s.disconnect(); } catch (e) {} }); tracker._sf2UnrouteAll(handle); },
                    Math.max(0, endTime - ctx.currentTime + tail + 1) * 1000);
            }
            if (handle.onEnd) {
                const ms = Math.max(0, endTime - ctx.currentTime) * 1000 + 500;
                setTimeout(() => handle.onEnd(), ms);
            }
        };

        handle.stop = () => {
            if (!handle.isPlaying && !handle.isPaused) return;
            handle._halted = true;
            const t = ctx.currentTime;
            handle._sf2Timers.forEach((id) => clearTimeout(id));
            handle._sf2Timers.clear();
            tracker._sf2ReleaseAll(handle);
            handle._channels.forEach((c) => {
                if (c.voice && !c.voice.sf2) tracker._stopVoice(c.voice, t, 0.03);
                c.voice = null;
                tracker._stopBackground(c, t, 0.03);
            });
            handle.isPlaying = false;
            handle.isPaused = false;
            clearInterval(handle._timer);
            handle._timer = null;
            if (handle._gain) handle._gain.gain.setTargetAtTime(0, t, 0.02);
            // The soundfont synth outlives this playback: unhook its channels from our echo.
            if (handle._sf2Sends) handle._sf2Sends.forEach((s) => { try { s.disconnect(); } catch (e) {} });
            tracker._sf2UnrouteAll(handle);
            tracker._handles.delete(handle);
        };

        handle.pause = () => {
            if (!handle.isPlaying || handle.isPaused) return;
            handle.isPaused = true;
            handle._halted = true;
            clearInterval(handle._timer);
            handle._timer = null;
            const t = ctx.currentTime;
            handle._sf2Timers.forEach((id) => clearTimeout(id));
            handle._sf2Timers.clear();
            tracker._sf2ReleaseAll(handle);
            handle._channels.forEach((c) => {
                if (c.voice && !c.voice.sf2) tracker._stopVoice(c.voice, t, 0.03);
                c.voice = null;
                tracker._stopBackground(c, t, 0.03);
            });
            if (handle._gain) handle._gain.gain.setTargetAtTime(0, t, 0.02);
        };

        handle.resume = () => {
            if (!handle.isPaused) return;
            handle.isPaused = false;
            handle._halted = false;
            handle._posQueue.length = 0;
            if (handle._gain) handle._gain.gain.setTargetAtTime(volume, ctx.currentTime, 0.02);
            handle._nextTime = ctx.currentTime + 0.06;
            state.tick = 0;
            handle._timer = setInterval(() => handle._pump(), tracker.tickMs);
            handle._pump();
        };

        handle.setVolume = (v) => {
            if (handle._gain) handle._gain.gain.setTargetAtTime(Math.max(0, Math.min(1, v)), ctx.currentTime, 0.02);
        };

        const syncAudibility = () => {
            const anySolo = handle._channels.some((ch) => ch.solo);
            const now = ctx.currentTime;
            handle._channels.forEach((ch) => {
                const audible = !ch.muted && (!anySolo || ch.solo);
                const fader = ch.fader ?? 1;          // the lane fader (setFader, live only); 1 = as written
                if (ch.sf2) {
                    // Channel gain sits after every note node (release tails,
                    // ring-outs, reverb included), so it silences all of it. A
                    // MIDI channel shared by several tracker channels (drums) stays
                    // open while any of them is audible; the per-note expression
                    // gain in the tick loop silences the muted ones.
                    const shared = handle._channels.filter((o) => o.sf2 && o.sf2.ch === ch.sf2.ch);
                    const open = shared.some((o) => !o.muted && (!anySolo || o.solo));
                    tracker.soundFont.synth.setChannelGain(ch.sf2.ch, open ? (ch.sf2.level ?? 1) * fader : 0);
                }
                // a lane can play samples AND synth notes: gate its synth bus too (not only when it has no samples)
                if (ch.bus) {
                    const g = ch.bus.gain;
                    g.cancelScheduledValues(now);
                    g.setTargetAtTime(audible ? fader : 0, now, 0.004);
                }
            });
        };

        handle.setMute = (i, muted) => {
            if (handle._channels[i]) handle._channels[i].muted = !!muted;
            syncAudibility();
        };

        // lane fader: a live gain on one channel (1 = as written), after its mix chain
        handle.setFader = (i, gain) => {
            if (handle._channels[i]) handle._channels[i].fader = Math.max(0, +gain || 0);
            syncAudibility();
        };

        handle.setSolo = (i, solo) => {
            if (handle._channels[i]) handle._channels[i].solo = !!solo;
            syncAudibility();
        };

        return handle;
    }

    // ---- sequencing (shared with the audio-thread tracker) ----

    _tickDur(song, state) {
        const base = 60 / state.tempo / song.rowsPerBeat / state.speed;
        return song.swing ? base * this._swingFactor(song.swing, state.row) : base;
    }

    // Swing: in every pair of `unit`-row steps, the last row of the first step is
    // stretched and the last row of the second shortened by the same amount, so the
    // off-beat lands `amount` rows late and each pair keeps its length (bar lines and
    // song length don't move). Counted from the start of the pattern.
    _swingFactor(swing, row) {
        const u = swing.unit, pos = row % (2 * u);
        if (pos === u - 1) return 1 + swing.amount;
        if (pos === 2 * u - 1) return 1 - swing.amount;
        return 1;
    }

    // Transport state; options.startOrder / startRow begin mid-song, with the tempo and
    // speed changes (Fxx) before that point replayed so the song is at the right tempo.
    _initState(song, options) {
        const state = {
            tempo: song.bpm,
            speed: song.speed,
            orderIndex: 0,
            row: 0,
            tick: 0,
            patternDelay: 0,
            replay: false,
            loopStart: {},
            loopCount: {},
            loopJump: null,
            jumpTo: null,
            breakTo: null,
            globalVol: 1,            // Gxx (0..1)
            gvSlide: 0,              // Hxy, per tick
            delayRows: null          // Wxx: echo time in rows (null = song.delay.time)
        };
        const startOrder = Math.max(0, Math.min(song.order.length - 1, options.startOrder | 0));
        const startRow = Math.max(0, options.startRow | 0);
        if (startOrder > 0 || startRow > 0) {
            const cfgs = song.channels;
            const scan = (key, rows) => {
                const pattern = song.patterns[key] || [];
                for (let r = 0; r < Math.min(rows, pattern.length); r++) {
                    (pattern[r] || []).forEach((cell, i) => {
                        const parsed = cell ? this._parseCell(cell, cfgs[i] || {}, song.instruments) : null;
                        if (!parsed) return;
                        parsed.fx.forEach((fx) => {
                            if (fx.cmd === "G") { state.globalVol = Math.min(64, fx.val) / 64; return; }
                            if (fx.cmd === "W") { if (fx.val) state.delayRows = fx.val; return; }
                            if (fx.cmd !== "F" || fx.val === 0) return;
                            if (fx.val < 0x20) state.speed = fx.val; else state.tempo = fx.val;
                        });
                    });
                }
            };
            for (let o = 0; o < startOrder; o++) scan(song.order[o], Infinity);
            scan(song.order[startOrder], startRow);
            state.orderIndex = startOrder;
            state.row = Math.min(startRow, Math.max(0, (song.patterns[song.order[startOrder]] || []).length - 1));
        }
        return state;
    }

    _processTick(handle, time) {
        const song = handle._song, state = handle._state;
        const tickDur = () => this._tickDur(song, state);
        const key = song.order[state.orderIndex];
        const pattern = song.patterns[key] || [];
        const cells = pattern[state.row] || [];
        // The echo follows the tempo (first tick, after every Fxx tempo change) and Wxx.
        const delayKey = state.tempo + "/" + state.delayRows;
        if ((handle._delay || handle._delay2) && handle._delayTempo !== delayKey) {
            handle._delayTempo = delayKey;
            this._setDelayTime(handle, time);
        }
        if (state.tick === 0) {
            handle._posQueue.push({ time, order: state.orderIndex, row: state.row, pattern: key, td: tickDur() });
            handle.onRow && handle.onRow(state.orderIndex, state.row, time);
            // EEx replays hold the row without retriggering notes or effects.
            if (!state.replay) {
                const parsed = handle._channels.map((c, i) =>
                    this._parseCell(cells[i], c.cfg, song.instruments)
                );
                this._sequencerFx(parsed, state);
                handle._channels.forEach((c, i) => this._rowTick(c, parsed[i], time, song, state));
            }
        }
        if (state.gvSlide) state.globalVol = Math.max(0, Math.min(1, state.globalVol + state.gvSlide));
        handle._channels.forEach((c) => this._tickChannel(c, time, song, state, tickDur, handle._channels));
        handle._channels.forEach((c) => { if (c.ampSpec) this._ampAuto(c, time); });
    }

    _advanceTick(handle) {
        const song = handle._song, state = handle._state;
        handle._nextTime += this._tickDur(song, state);
        state.tick++;
        if (state.tick < state.speed) return;
        state.tick = 0;

        if (state.patternDelay > 0) {
            state.patternDelay--;
            state.replay = true;
            return;
        }
        if (state.replay) state.replay = false;
        if (state.jumpTo !== null) {
            state.orderIndex = Math.max(0, Math.min(state.jumpTo, song.order.length - 1));
            state.row = 0;
            state.jumpTo = null;
            state.loopStart = {};
            state.loopCount = {};
            return;
        }
        if (state.breakTo !== null) {
            const breakRow = state.breakTo;
            state.breakTo = null;
            state.orderIndex++;
            state.loopStart = {};
            state.loopCount = {};
            if (state.orderIndex >= song.order.length) {
                handle._endOfOrder();
                return;
            }
            state.row = breakRow;
            const p = song.patterns[song.order[state.orderIndex]] || [];
            if (state.row >= p.length) state.row = 0;
            return;
        }
        if (state.loopJump !== null) {
            state.row = state.loopJump;
            state.loopJump = null;
            return;
        }
        state.row++;
        const pattern = song.patterns[song.order[state.orderIndex]] || [];
        if (state.row >= pattern.length) {
            state.row = 0;
            state.orderIndex++;
            state.loopStart = {};
            state.loopCount = {};
            if (state.orderIndex >= song.order.length) handle._endOfOrder();
        }
    }

    _newChannelState(cfg) {
        return {
            cfg,
            dest: null,
            voice: null,
            inst: cfg.inst,
            midi: null,
            baseFreq: 440,
            curFreq: 440,
            vol: 1,
            pan: cfg.pan ?? 0,
            noteTick: 0,
            gateTicks: null,
            portaTarget: null,
            portaSpeed: 0,
            slideUp: 0,
            slideDown: 0,
            vibRate: 0,
            vibDepth: 0,
            vibPos: 0,
            tremRate: 0,
            tremDepth: 0,
            tremPos: 0,
            arpNotes: null,
            arpFromFx: false,
            arpTickEvery: 1,
            volSlideUp: 0,
            volSlideDown: 0,
            panSlide: 0,
            vVolSlideUp: 0,
            vVolSlideDown: 0,
            vPanSlide: 0,
            retrigger: 0,
            retrigVol: 0,
            cutTick: null,
            delayTick: null,
            pendingCell: null,
            tremorOn: 0,
            tremorOff: 0,
            tremorPos: 0,
            glideFreq: null,
            vibWave: 0,              // E4x: 0 sine, 1 ramp down, 2 square, 3 random (+4: keep phase on new notes)
            lfoRows: null,           // Lxx: filter LFO / formant LFO cycle in rows (null = the instrument's)
            lfoShape: null,          // Mxx: LFO shape override (null = the instrument's)
            lfoDepth: null,          // Nxx: filter LFO depth override in octaves (null = the instrument's)
            tremWave: 0,             // E7x: same values
            gliss: false,            // E3x: tone portamento in whole semitones
            lastOffset: 0,           // 9xx memory (900 reuses it)
            noteOffset: 0,           // sample offset for the note being triggered (soundfont notes)
            bg: [],                  // NNA: earlier synth notes still sounding on this channel
            sfBgKeys: [],            // NNA "continue": earlier soundfont keys left ringing
            muted: false,
            solo: false
        };
    }

    // ---- cell & effect parsing ----

    _parseCell(cell, channel, instruments) {
        if (cell === null || cell === undefined || cell === "") return null;
        let note = null, inst = null, vol, len, slide, vib, arp, fxRaw = null, vcolRaw = null;
        let strum, pedal, soft;
        if (typeof cell === "string") {
            const tokens = cell.trim().split(/\s+/);
            let i = 0;
            if (tokens[i] && this._parseEffect(tokens[i])) {
                fxRaw = tokens[i++];
            } else if (tokens[i] !== undefined) {
                note = tokens[i++];
            }
            while (i < tokens.length) {
                const t = tokens[i++];
                // Instrument names win over effects: "pad" is an instrument, not P a d.
                if (instruments[t]) inst = t;
                else if (/^[Vv][0-9A-Fa-f]{2}$/.test(t)) vcolRaw = t.slice(1);
                else if (this._parseEffect(t)) fxRaw = fxRaw ? (Array.isArray(fxRaw) ? [...fxRaw, t] : [fxRaw, t]) : t;
            }
        } else {
            note = cell.note;
            inst = cell.inst;
            vol = cell.vol;
            len = cell.len;
            slide = cell.slide;
            vib = cell.vib;
            arp = cell.arp;
            fxRaw = cell.fx;
            vcolRaw = cell.vcol;
            strum = cell.strum;
            pedal = cell.pedal;
            soft = cell.soft;
        }

        const fx = [];
        if (fxRaw) {
            const list = Array.isArray(fxRaw) ? fxRaw : [fxRaw];
            list.forEach((s) => {
                const p = this._parseEffect(s);
                if (p) fx.push(p);
                else console.warn(`[ActionTracker] bad effect "${s}"`);
            });
        }

        let vcol = null;
        if (vcolRaw !== null && vcolRaw !== undefined) {
            const val = typeof vcolRaw === "number" ? vcolRaw : parseInt(vcolRaw, 16);
            if (!isNaN(val) && val >= 0 && val <= 255) vcol = val;
        }

        let off = false, midi = null;
        if (note !== null && note !== undefined) {
            if (Array.isArray(note)) {
                // Chord: soundfont channels play every note; synth channels take the top.
                const ms = note.map((n) => ActionTracker.noteToMidi(n)).filter((m) => m !== null);
                if (ms.length) midi = ms;
            } else {
                const n = String(note).toUpperCase();
                if (n === "OFF" || n === "==" || n === "K") off = true;
                else if (n !== "---" && n !== "...") midi = ActionTracker.noteToMidi(note);
            }
        }
        if (!off && midi === null && !inst && vol === undefined && !fx.length && vcol === null && strum === undefined && pedal === undefined && soft === undefined &&
            len === undefined && slide === undefined && !vib && !arp) return null;

        return {
            off,
            hasNote: midi !== null,
            midi,
            inst: inst || (midi !== null || off ? channel.inst : null),
            vol, len, slide, vib, arp, fx, vcol, strum, pedal, soft
        };
    }

    _parseEffect(str) {
        if (typeof str !== "string") return null;
        const m = str.trim().match(/^([0-9A-Za-z])([0-9A-Fa-f])([0-9A-Fa-f])$/);
        if (!m) return null;
        const x = parseInt(m[2], 16);
        const y = parseInt(m[3], 16);
        return { cmd: m[1].toUpperCase(), x, y, val: x * 16 + y };
    }

    // ---- sequencer-level effects (B/D/F/E6/EE), processed once per row ----

    _sequencerFx(parsed, state) {
        state.gvSlide = 0;                        // Hxy lasts one row, like the other slides
        parsed.forEach((cell) => {
            if (!cell) return;
            cell.fx.forEach((fx) => {
                switch (fx.cmd) {
                    case "G":                             // global volume 00..40
                        state.globalVol = Math.min(64, fx.val) / 64;
                        break;
                    case "H":                             // global volume slide: x up, y down, per tick
                        state.gvSlide = fx.x ? fx.x / 64 : -fx.y / 64;
                        break;
                    case "W":                             // echo time: xx rows from here on
                        if (fx.val) state.delayRows = fx.val;
                        break;
                    case "B":
                        state.jumpTo = fx.val;
                        break;
                    case "D":
                        state.breakTo = fx.x * 10 + fx.y;
                        break;
                    case "F":
                        if (fx.val === 0) break;
                        if (fx.val < 0x20) state.speed = fx.val;
                        else state.tempo = fx.val;
                        break;
                    case "E":
                        if (fx.x === 6) {
                            const key = state.orderIndex;
                            if (fx.y === 0) {
                                state.loopStart[key] = state.row;
                            } else {
                                if (state.loopCount[key] === undefined) state.loopCount[key] = fx.y;
                                if (state.loopCount[key] > 0) {
                                    state.loopCount[key]--;
                                    state.loopJump = state.loopStart[key] ?? 0;
                                } else {
                                    delete state.loopCount[key];
                                }
                            }
                        } else if (fx.x === 14) {
                            state.patternDelay += fx.y;
                        }
                        break;
                }
            });
        });
    }

    // ---- row tick (tick 0): notes, keyoff, delay, per-row effect setup ----

    _rowTick(c, cell, time, song, state) {
        // Reset per-row modulation state; effects below re-arm it.
        c.slideUp = 0;
        c.slideDown = 0;
        c.volSlideUp = 0;
        c.volSlideDown = 0;
        c.panSlide = 0;
        c.vVolSlideUp = 0;
        c.vVolSlideDown = 0;
        c.vPanSlide = 0;
        c.cutTick = null;
        c.delayTick = null;
        c.pendingCell = null;
        c.retrigger = 0;
        c.retrigVol = 0;
        c.tremorOn = 0;
        c.tremorOff = 0;
        c.tremorPos = 0;
        // 0xx arpeggio only lives while the effect is present; instrument arp persists.
        if (c.arpFromFx && !(cell && cell.fx.some((f) => f.cmd === "0"))) {
            c.arpNotes = null;
            c.arpFromFx = false;
        }

        if (!cell) return;

        // Sustain pedal (cell `pedal: true` down, `false` up): while it's down, letting go of a
        // note (len, OFF, a new note) doesn't stop it - every note rings on until the pedal lifts.
        if (cell.pedal !== undefined) {
            if (cell.pedal) c.pedal = true;
            else if (c.pedal) { c.pedal = false; this._pedalUp(c, time); }
        }
        // Soft pedal (cell `soft: true` / `false`): piano notes started while it's down are quieter,
        // darker and hollower (the hammer hits one string fewer, with softer felt).
        if (cell.soft !== undefined) c.softPedal = !!cell.soft;

        if (cell.off) {
            this._keyOff(c, time);
        } else if (cell.hasNote) {
            const delayed = cell.fx.some((f) => f.cmd === "E" && f.x === 13 && f.y > 0);
            if (delayed) {
                c.pendingCell = cell;
            } else {
                this._triggerNote(c, cell, time, song, state);
            }
        } else if (cell.inst && song.instruments[cell.inst]) {
            c.inst = cell.inst;
        }

        if (cell.vcol !== null) this._applyVolCol(c, cell.vcol, time);
        cell.fx.forEach((fx) => this._applyNoteFx(c, cell, fx, time, song, state));
    }

    _triggerNote(c, cell, time, song, state) {
        this._duckFrom(c, time);
        const inst = song.instruments[cell.inst] || song.instruments[c.inst] || {};
        if (cell.inst) c.inst = cell.inst;
        const prevFreq = c.voice ? c.curFreq : c.glideFreq;
        const noteFreq = ActionTracker.midiToFreq(ActionTracker.topMidi(cell.midi));
        // E5x finetune for this note: 0..7 up, 8..F down, in 1/8 semitones.
        const ft = cell.fx.find((f) => f.cmd === "E" && f.x === 5);
        const fine = ft ? (ft.y < 8 ? ft.y : ft.y - 16) / 8 : 0;
        const freq = fine ? noteFreq * Math.pow(2, fine / 12) : noteFreq;
        // 9xx sample offset (soundfont notes): xx * 256 samples into the sample; 900 = last one.
        const so = cell.fx.find((f) => f.cmd === "9");
        if (so && so.val) c.lastOffset = so.val;
        c.noteOffset = so ? (c.lastOffset || 0) * 256 : 0;

        const tonePorta = cell.fx.find((f) => f.cmd === "3" || f.cmd === "5");
        if (tonePorta && (c.voice || (inst.sf2 !== undefined && c.sf2))) {
            // Tone portamento keeps the current note and glides it to the new one.
            c.midi = cell.midi;
            c.baseFreq = freq;
            if (tonePorta.val > 0) c.portaSpeed = tonePorta.val / 64;
            c.portaTarget = freq;
            if (cell.vol !== undefined) c.vol = Math.max(0, Math.min(1, cell.vol));
            c.gateTicks = cell.len != null ? Math.round(cell.len * state.speed) : null;
            return;
        }

        if (inst.sf2 !== undefined) {
            if (!this.soundFont || !this.soundFont.synth || !c.sf2) return;
            // The old note gets its instrument's New Note Action, whatever kind it is.
            if (c.voice && c.voice.sf2) this._sf2HandOff(c, time);
            else if (c.voice) this._handOff(c, time);      // a synth note: was left sounding before
            c.voice = null;
            c.midi = cell.midi;
            c.baseFreq = noteFreq;                // pitch bend is measured from the key, so finetune shows as bend
            c.curFreq = freq;
            c.glideFreq = freq;
            c.noteTick = 0;
            c.gateTicks = cell.len != null ? Math.round(cell.len * state.speed) : null;
            c.portaTarget = null;
            c.portaSpeed = 0;
            if (cell.vol !== undefined) c.vol = Math.max(0, Math.min(1, cell.vol));
            c.strumPlan = ActionTracker._strumPlan(inst, cell, c);
            this._sf2NoteOn(c, inst, time);
            c.voice = { sf2: true, inst, level: 1, lastGain: null, vol0: Math.max(c.vol, 1 / 127), releasing: false, stopped: false };
        } else {
            if (c.voice && c.voice.sf2) this._sf2HandOff(c, time);
            else if (c.voice) this._handOff(c, time);
            c.midi = cell.midi;
            c.baseFreq = freq;
            c.curFreq = freq;
            c.glideFreq = freq;
            c.noteTick = 0;
            c.gateTicks = cell.len != null ? Math.round(cell.len * state.speed) : null;
            c.portaTarget = null;
            c.portaSpeed = 0;
            if (cell.vol !== undefined) c.vol = Math.max(0, Math.min(1, cell.vol));
            this._cutChord(c, time);
            const plan = ActionTracker._strumPlan(inst, cell, c);
            if (!plan) c.voice = this._createVoice(c, inst, freq, time);
            else {
                // A strummed chord: the top note is the channel's voice (effects follow it), the
                // other strings ring alongside like NNA notes, each a little later and softer.
                const top = ActionTracker.topMidi(cell.midi);
                for (const [m, p] of plan) {
                    if (m === top) { c.voice = this._createVoice(c, inst, freq, time + p.d); continue; }
                    const v = this._createVoice(c, inst, ActionTracker.midiToFreq(m), time + p.d);
                    v.bgVol = c.vol * p.g; v.bgTick = 0; v.gateLeft = c.gateTicks; v.chord = true;
                    c.bg.push(v);
                }
            }
        }

        // Cell slide: glide to an offset over the gate.
        if (cell.slide) {
            const gate = (cell.len ?? song.rowsPerBeat) * state.speed;
            c.portaTarget = freq * Math.pow(2, cell.slide / 12);
            c.portaSpeed = Math.abs(cell.slide) / Math.max(1, gate);
        } else if (inst.glide && prevFreq != null) {
            c.curFreq = prevFreq;
            c.voice.lastFreq = prevFreq;
            c.portaTarget = freq;
            const tickDur = (60 / state.tempo / song.rowsPerBeat) / state.speed;
            c.portaSpeed = Math.abs(Math.log2(freq / prevFreq)) * 12 / Math.max(1, inst.glide / tickDur);
        }

        // Instrument auto-vibrato (cell vib overrides).
        const vib = cell.vib || inst.vibrato;
        if (vib) {
            c.vibRate = vib.rate || 6;
            c.vibDepth = vib.depth || 25;
            const tickDur = (60 / state.tempo / song.rowsPerBeat) / state.speed;
            if (!(c.vibWave & 4)) c.vibPos = -(vib.delay || 0) / tickDur;    // E4x +4 keeps the phase
        } else if (!cell.fx.some((f) => f.cmd === "4" || f.cmd === "6")) {
            c.vibRate = 0;
            c.vibDepth = 0;
            if (!(c.vibWave & 4)) c.vibPos = 0;
        }

        // Instrument auto-arpeggio (cell arp / 0xx override), speed in rows.
        if (cell.arp && cell.arp.length) {
            c.arpNotes = cell.arp;
            c.arpFromFx = false;
            c.arpTickEvery = 1;
        } else if (inst.arp && inst.arp.notes && inst.arp.notes.length && !cell.fx.some((f) => f.cmd === "0")) {
            c.arpNotes = inst.arp.notes;
            c.arpFromFx = false;
            c.arpTickEvery = Math.max(1, Math.round((inst.arp.speed || 1) * state.speed));
        }
    }

    _applyNoteFx(c, cell, fx, time, song, state) {
        const { cmd, x, y, val } = fx;
        switch (cmd) {
            case "0":
                if (val !== 0) {
                    c.arpNotes = [0, x, y];
                    c.arpFromFx = true;
                    c.arpTickEvery = 1;
                }
                break;
            case "1":
                if (val) c.slideUp = val / 64;
                break;
            case "2":
                if (val) c.slideDown = val / 64;
                break;
            case "3":
                if (val) c.portaSpeed = val / 64;
                break;
            case "4":
                if (val !== 0) {
                    if (x) c.vibRate = x * 2;
                    if (y) c.vibDepth = y * 12;
                }
                break;
            case "5":
                this._volSlideFromXY(c, x, y);
                break;
            case "6":
                this._volSlideFromXY(c, x, y);
                break;
            case "7":
                if (val !== 0) {
                    if (x) c.tremRate = x * 2;
                    if (y) c.tremDepth = y / 16;
                }
                break;
            case "8":
                c.pan = (val / 255) * 2 - 1;
                break;
            case "A":
                this._volSlideFromXY(c, x, y);
                break;
            case "C":
                c.vol = Math.max(0, Math.min(1, val / 64));
                break;
            case "K":
                this._keyOff(c, time);
                break;
            case "P":
                c.panSlide = (x - y) / 64;
                break;
            case "L":                                     // filter / formant LFO: one cycle per xx rows (hex), L00 = the instrument's own
                c.lfoRows = fx.val || null;
                break;
            case "M":                                     // LFO shape from here on: 01 sine 02 triangle 03 saw 04 ramp 05 square 06 random 07 drawn; M00 = the instrument's
                c.lfoShape = ActionTracker.LFO_SHAPES[fx.val] || null;
                break;
            case "N":                                     // filter LFO depth from here on: xx/16 octaves (N50 = 5 octaves); N00 = the instrument's
                c.lfoDepth = fx.val ? fx.val / 16 : null;
                break;
            case "R":
                c.retrigger = Math.max(1, y);
                c.retrigVol = x === 0 ? 0 : x <= 8 ? -(x * 8) / 64 : ((x - 8) * 8) / 64;
                break;
            case "T":
                c.tremorOn = x + 1;
                c.tremorOff = y + 1;
                break;
            case "X":                                     // FT2 extra-fine portamento, once
                if (x === 1 && y) c.curFreq *= Math.pow(2, y / 64 / 12);
                else if (x === 2 && y) c.curFreq /= Math.pow(2, y / 64 / 12);
                break;
            case "E":
                this._applyExtendedFx(c, cell, fx, time, song, state);
                break;
        }
    }

    _volSlideFromXY(c, x, y) {
        if (x) c.volSlideUp = x / 64;
        if (y) c.volSlideDown = y / 64;
    }

    _applyVolCol(c, val, time) {
        if (val <= 0x40) { c.vol = val / 64; return; }
        if (val === 0x50) { c.pan = (0x50 / 255) * 2 - 1; return; }
        const group = val >> 4;
        const param = val & 0x0F;
        switch (group) {
            case 6: c.vVolSlideDown = param / 64; break;
            case 7: c.vVolSlideUp = param / 64; break;
            case 8: c.vol = Math.max(0, c.vol - param / 64); break;
            case 9: c.vol = Math.min(1, c.vol + param / 64); break;
            case 10: if (param) c.vibRate = param * 2; break;
            case 11: if (param) c.vibDepth = param * 12; break;
            case 12: c.vPanSlide = -param / 64; break;
            case 13: c.vPanSlide = param / 64; break;
            case 14: if (param) c.portaSpeed = param / 64; break;
        }
    }

    _applyExtendedFx(c, cell, fx, time, song, state) {
        const { x, y } = fx;
        switch (x) {
            case 1:
                if (y) c.curFreq *= Math.pow(2, y / 16 / 12);
                break;
            case 2:
                if (y) c.curFreq /= Math.pow(2, y / 16 / 12);
                break;
            case 3:                                       // glissando on/off
                c.gliss = y > 0;
                break;
            case 4:                                       // vibrato waveform
                c.vibWave = y & 7;
                break;
            case 5:                                       // finetune: applied when the note triggers
                break;
            case 7:                                       // tremolo waveform
                c.tremWave = y & 7;
                break;
            case 9:
                c.retrigger = Math.max(1, y);
                c.retrigVol = 0;
                break;
            case 10:
                c.vol = Math.min(1, c.vol + y / 64);
                break;
            case 11:
                c.vol = Math.max(0, c.vol - y / 64);
                break;
            case 12:
                c.cutTick = y;
                break;
            case 13:
                if (y > 0 && cell.hasNote) {
                    c.delayTick = y;
                    c.pendingCell = cell;
                }
                break;
        }
    }

    // ---- per-tick channel processing: pitch, modulation, amp, filter ----

    _tickChannel(c, time, song, state, tickDur, channels) {
        ActionTracker._rowSec = 60 / state.tempo / song.rowsPerBeat;     // for tempo-synced wavetable morphs
        const dt = tickDur();

        // Delayed note (EDx): trigger when its tick arrives.
        if (c.pendingCell && c.delayTick !== null && state.tick >= c.delayTick) {
            const cell = c.pendingCell;
            c.pendingCell = null;
            c.delayTick = null;
            this._triggerNote(c, cell, time, song, state);
        }

        if (c.bg.length) this._tickBackground(c, time, state, dt);
        if (!c.voice) return;
        if (c.voice.sf2) {
            this._tickSf2Channel(c, time, song, state, tickDur, channels);
            return;
        }
        const v = c.voice;
        const inst = v.inst;
        c.noteTick++;

        // Volume slides (Axy / 5xy / 6xy) and pan slide (Pxy), per tick.
        if (c.volSlideUp) c.vol = Math.min(1, c.vol + c.volSlideUp);
        if (c.volSlideDown) c.vol = Math.max(0, c.vol - c.volSlideDown);
        if (c.panSlide) c.pan = Math.max(-1, Math.min(1, c.pan + c.panSlide));
        // Volume column slides stack with effect column slides.
        if (c.vVolSlideUp) c.vol = Math.min(1, c.vol + c.vVolSlideUp);
        if (c.vVolSlideDown) c.vol = Math.max(0, c.vol - c.vVolSlideDown);
        if (c.vPanSlide) c.pan = Math.max(-1, Math.min(1, c.pan + c.vPanSlide));

        // Note cut (ECx) and fixed gate (len).
        if (c.cutTick !== null && state.tick >= c.cutTick) {
            this._keyOff(c, time);
        }
        if (c.gateTicks !== null && c.noteTick >= c.gateTicks) {
            this._keyOff(c, time);
        }

        // Retrigger (E9x / Rxy).
        if (c.retrigger && c.noteTick > 0 && c.noteTick % c.retrigger === 0) {
            this._retrigger(c, time, song, state);
            if (!c.voice) return;
        }

        // ---- pitch ----
        let freq = c.curFreq;
        const porting = c.portaTarget !== null;
        if (c.portaTarget !== null) {
            const diff = Math.log2(c.portaTarget / freq) * 12;
            const step = c.portaSpeed || Math.abs(diff);
            if (Math.abs(diff) <= step) {
                freq = c.portaTarget;
                c.portaTarget = null;
            } else {
                freq *= Math.pow(2, (Math.sign(diff) * step) / 12);
            }
            c.curFreq = freq;
        } else {
            if (c.slideUp) c.curFreq *= Math.pow(2, c.slideUp / 12);
            if (c.slideDown) c.curFreq /= Math.pow(2, c.slideDown / 12);
            freq = c.curFreq;
        }
        if (porting && c.gliss) freq = ActionTracker._snapSemitone(freq);      // E3x
        freq = Math.max(20, Math.min(12000, freq));

        // Arpeggio: 0xx / cell arp cycle per tick; instrument arp every N ticks.
        let arpOffset = 0;
        if (c.arpNotes && c.arpNotes.length) {
            const every = c.arpTickEvery || 1;
            const idx = Math.floor(Math.max(0, c.noteTick - 1) / every) % c.arpNotes.length;
            arpOffset = c.arpNotes[idx];
        }

        const A = song.automation ? this._autoAt(song, c, state) : null;
        if (A && (A.send !== undefined || A.reverb !== undefined)) this._autoSends(c, A, v.inst, time);

        // Instrument pitch envelope (kicks/lasers): exponential fall to base.
        let envOffset = 0;
        if (v.pitchEnv) {
            const elapsed = time - v.start;
            envOffset = v.pitchEnv.amount * Math.exp(-elapsed / v.pitchEnv.tau);
            if (Math.abs(envOffset) < 0.01) v.pitchEnv = null;
        }

        // Vibrato: instrument auto-vib or 4xy, sine sampled per tick.
        let vibOffset = 0;
        if (c.vibDepth > 0 && c.vibRate > 0) {
            c.vibPos += dt;
            if (c.vibPos >= 0) vibOffset = (c.vibDepth / 100) * ActionTracker._wave(c.vibWave, c.vibRate, c.vibPos);
        }

        // pitchLfo { rows, depth (semitones), shape, ... }: a tempo-synced pitch wobble, +-depth around the note
        let wubPitch = 0;
        if (inst.pitchLfo) {
            const u = ActionTracker._wubLfo(v, "pLfo", { idle: 0.5, ...inst.pitchLfo }, c, 60 / state.tempo / song.rowsPerBeat, time, dt, freq);
            wubPitch = (inst.pitchLfo.depth ?? 1) * (inst.pitchLfo.bipolar === false ? u - 1 : 2 * u - 1);
        }
        const finalFreq = freq * Math.pow(2, (arpOffset + envOffset + vibOffset + wubPitch) / 12);
        const fromFreq = v.lastFreq ?? finalFreq;
        this._rampFreq(v, fromFreq, finalFreq, time, dt);
        v.lastFreq = finalFreq;

        // ---- amplitude: ADSR or XM volume envelope, times channel volume ----
        // The gain ramp written this tick arrives at its END (time + dt), so the ADSR is read
        // there: reading it at `time` made every note silent for its first tick and stretched
        // any attack shorter than a tick over the whole next one (blunt, late drum hits).
        const tEnd = time + dt;
        let level;
        if (v.volumeEnv) {
            level = this._volumeEnvLevel(v, c.noteTick - 1) * v.peak;
            if (v.envDone && !v.releasing) this._keyOff(c, time);
        } else {
            level = this._ampEnv(v, tEnd);
        }
        if (v.releasing) {
            if (v.volumeEnv && v.volumeEnv.fadeout) {
                if (level <= 0.001) {
                    this._stopVoice(v, time, 0);
                    c.voice = null;
                    return;
                }
            } else {
                const rel = Math.max(0.01, v.release);
                const elapsed = time - v.releaseAt;
                level = Math.max(0, v.releaseFrom * (1 - (v.volumeEnv ? elapsed : tEnd - v.releaseAt) / rel));
                if (elapsed >= rel) {
                    this._stopVoice(v, time, 0);
                    c.voice = null;
                    return;
                }
            }
        }
        v.level = level;

        // Tremolo: instrument auto-trem or 7xy. An instrument tremolo with `rows` (tempo-synced),
        // a `shape` or `points` runs on the shared LFO (a volume wobble / gate locked to the beat).
        let trem = 1;
        const tremRate = c.tremRate || inst.tremolo?.rate;
        const tremDepth = c.tremDepth || inst.tremolo?.depth;
        const tl = inst.tremolo;
        if (!c.tremRate && tl && (tl.rows || tl.shape || tl.points)) {
            v.tremSpec = v.tremSpec || ActionTracker._lfoSpec({ ...tl, rate: tl.rate ?? 4 });
            v.tremSt = v.tremSt || { ph: 0 };
            const u = ActionTracker._lfoTick(v.tremSpec, v.tremSt, null, 60 / state.tempo / song.rowsPerBeat, time, dt, time - v.start, v.lastFreq);
            trem = 1 - Math.max(0, Math.min(1, tl.depth ?? 0.5)) * (1 - u);
        } else if (tremRate && tremDepth) {
            c.tremPos += dt;
            trem = 1 - tremDepth / 2 + (tremDepth / 2) * ActionTracker._wave(c.tremWave, tremRate, c.tremPos);
        }
        // Tremor (Txy): hard on/off gating.
        if (c.tremorOn || c.tremorOff) {
            const period = c.tremorOn + c.tremorOff;
            const phase = c.tremorPos % period;
            trem = phase < c.tremorOn ? 1 : 0;
            c.tremorPos++;
        }

        const mul = Math.max(0, c.vol * trem * state.globalVol * (A && A.volume !== undefined ? Math.max(0, A.volume) : 1));
        // Mute/solo is the channel bus (see syncAudibility), so queued notes obey it too.
        const audible = c.bus ? 1 : (!c.muted && (!channels.some((ch) => ch.solo) || c.solo) ? 1 : 0);
        const outGain = level * mul * audible;
        const fromGain = v.lastGain ?? 0;
        // The envelope's corners that fall inside this tick (the attack's peak, the end of the
        // decay) get their own points, so a 1 ms attack peaks at 1 ms and a hit shorter than a
        // tick still sounds (reading only the tick's end would find it already over: silence).
        const knee = v.volumeEnv || v.releasing ? null : ActionTracker._envCorners(v, time, tEnd, mul * audible);
        this._rampGain(v, fromGain, outGain, time, dt, knee);
        v.lastGain = outGain;

        // Panning envelope: interpolate points per tick, add to channel pan.
        let finalPan = c.pan + (A && A.pan !== undefined ? A.pan : 0);
        if (v.panEnv) {
            finalPan += this._panEnvLevel(v, c.noteTick - 1);
        }
        // panLfo { rows, depth 0..1, shape }: the voice swings left / right on the tempo
        if (inst.panLfo) finalPan += (inst.panLfo.depth ?? 0.8) * (2 * ActionTracker._wubLfo(v, "panL", inst.panLfo, c, 60 / state.tempo / song.rowsPerBeat, time, dt, v.lastFreq) - 1);
        this._setPan(v, Math.max(-1, Math.min(1, finalPan)), time);

        // ---- filter envelope ----
        if (v.filter && (v.filterEnv || v.filterLfo || inst.qLfo || inst.filterMorph || (A && A.cutoff !== undefined))) {
            let cutoff = v.cutBase;
            if (v.filterEnv) {
                const fe = v.filterEnv;
                const elapsed = time - v.start;
                const [a = 0.01, d = 0.1, s = 0.5] = fe.adsr;
                let env;
                if (elapsed < a) env = elapsed / Math.max(1e-4, a);
                else if (elapsed < a + d) env = 1 - (1 - s) * ((elapsed - a) / Math.max(1e-4, d));
                else env = s;
                if (v.releasing) {
                    const relElapsed = time - v.releaseAt;
                    env *= Math.max(0, 1 - relElapsed / Math.max(0.01, fe.release));
                }
                cutoff = fe.base + fe.amount * env;
            }
            // Filter LFO (wobble): opens the cutoff by up to `depth` octaves.
            if (v.filterLfo) {
                const rowSec = 60 / state.tempo / song.rowsPerBeat;
                const F = ActionTracker._chanLfo(v.filterLfo, c);
                const u = ActionTracker._lfoTick(F, v.lfoSt, c.lfoRows, rowSec, time, dt, time - v.start, v.lastFreq);
                cutoff *= Math.pow(2, F.depth * (A && A.lfo !== undefined ? Math.max(0, A.lfo) : 1) * u);
            }
            if (A && A.cutoff !== undefined) cutoff *= Math.pow(2, A.cutoff);
            cutoff = Math.max(20, Math.min(20000, cutoff));
            const fromCut = v.lastCut ?? cutoff;
            this._rampCutoff(v, fromCut, cutoff, time, dt);
            v.lastCut = cutoff;
            // filterMorph { rows, shape, from 0, to 1 }: the filter's type slides lowpass (0) -> bandpass (0.5) -> highpass (1)
            if (inst.filterMorph) {
                const fm = inst.filterMorph, u = ActionTracker._wubLfo(v, "fmo", fm, c, 60 / state.tempo / song.rowsPerBeat, time, dt, v.lastFreq);
                this._setFilterMorph(v, (fm.from ?? 0) + ((fm.to ?? 1) - (fm.from ?? 0)) * u, time, dt);
            }
            // qLfo { rows, depth, shape }: the resonance rises by up to `depth` and falls back (the filter "sings")
            if (inst.qLfo) {
                const q0 = inst.filter?.Q ?? inst.filterEnv?.Q ?? 1;
                const q = q0 + (inst.qLfo.depth ?? 8) * ActionTracker._wubLfo(v, "qL", inst.qLfo, c, 60 / state.tempo / song.rowsPerBeat, time, dt, v.lastFreq);
                this._rampQ(v, v.lastQ ?? q0, q, time, dt);
                v.lastQ = q;
            }
        }
        // detuneLfo { rows, depth (cents), shape }: the unison voices spread apart by up to `depth` cents more and close up again
        // drift { cents, rate }: every oscillator (each unison voice and layer) wanders off pitch on its
        // own slow random path, like analog oscillators that are never quite in tune
        const drift = inst.drift ? ActionTracker._driftSpec(inst.drift) : null;
        if (inst.detuneLfo || drift) {
            const k = inst.detuneLfo ? (inst.detuneLfo.depth ?? 25) * ActionTracker._wubLfo(v, "dtL", inst.detuneLfo, c, 60 / state.tempo / song.rowsPerBeat, time, dt, v.lastFreq) : 0;
            this._rampDetune(v, v.lastDt ?? 0, k, time, dt, drift);
            v.lastDt = k;
        }
        // driveLfo { rows, depth (octaves of push), shape }: the distortion pushes harder and backs off
        // on the tempo (the post-filter stage if there is one, else the drive); level-compensated
        if (inst.driveLfo && (inst.drive || inst.postDrive)) {
            const g = Math.pow(2, (inst.driveLfo.depth ?? 2) * ActionTracker._wubLfo(v, "dL", inst.driveLfo, c, 60 / state.tempo / song.rowsPerBeat, time, dt, v.lastFreq));
            this._rampDrive(v, v.lastDg ?? 1, g, time, dt);
            v.lastDg = g;
        }

        // ---- formant (vowel) filter: morph between two vowels ----
        if (v.formant) {
            const fs = v.formant;
            let m = 0;
            if (fs.lfo) m = ActionTracker._lfoTick(ActionTracker._chanLfo(fs.lfo, c, true), v.fmtSt, c.lfoRows, 60 / state.tempo / song.rowsPerBeat, time, dt, time - v.start, v.lastFreq);
            else if (fs.glide > 0) m = Math.min(1, (time - v.start) / fs.glide);
            const f = ActionTracker._formantFreqs(fs, m);
            this._rampFormant(v, v.lastFmt || f, f, time, dt);
            v.lastFmt = f;
        }

        // ---- FM: modulation depth = index x envelope, in Hz of the modulator's pitch ----
        if (v.fm) {
            let dev = ActionTracker._fmDepth(v.fm, finalFreq, time - v.start, v.releasing ? time - v.releaseAt : -1)
                * (A && A.fm !== undefined ? Math.max(0, A.fm) : 1);
            // FM wobble: the index swings between (1 - depth) and full, on the song's tempo
            if (v.fm.lfo) {
                v.fmLfoSt = v.fmLfoSt || { ph: 0 };
                const u = ActionTracker._lfoTick(ActionTracker._chanLfo(v.fm.lfo, c, true), v.fmLfoSt, c.lfoRows, 60 / state.tempo / song.rowsPerBeat, time, dt, time - v.start, finalFreq);
                dev *= 1 - v.fm.lfo.depth * (1 - u);
            }
            this._rampFm(v, v.lastFmDev ?? dev, dev, finalFreq * v.fm.ratio, time, dt);
            v.lastFmDev = dev;
        }
    }

    // inst.fm = { ratio, index, adsr?, feedback? }: a sine modulator at ratio x the note's
    // pitch bends the carrier (the instrument's wave) by index x modulator-pitch Hz.
    // adsr ([a, d, s, r], levels 0..1) shapes the index over the note: bright attacks that
    // mellow (bells, e-pianos), or growls that open up.
    // inst.osc = [{ wave, duty, semi, detune, level, unison }, ...]: several oscillators
    // stacked in one voice (any number), each with its own wave, pitch offset (semi =
    // semitones, detune = cents) and level; `unison` per layer (or the instrument's).
    // Everything after them (drive, filter, envelopes, FM, pan) is shared. Returns one
    // entry per oscillator to create, or null for an ordinary one-wave instrument.
    // Formant band-pass output is quiet; this makes it up (calibrated on a saw).
    static FORMANT_GAIN = 4;

    // drift: number (cents) or { cents: 6, rate: 0.4 } (Hz: how fast the pitch wanders). Each
    // oscillator gets its own smooth random path (value noise, cosine-eased), seeded by the note's
    // start time and the oscillator's index, so both engines play exactly the same drift.
    // filter.overload 0..1: the filter is driven into itself. The input is pushed up to 10x and the
    // filter's output (which is also what feeds its resonance back) is soft-clipped, so loud notes
    // and high resonance growl and squelch instead of ringing clean. `comp` keeps the level near
    // the clean filter's. Same numbers in both engines.
    static _overloadSpec(f) {
        const o = f && f.overload;
        if (!(o > 0)) return null;
        const g = 1 + 9 * Math.min(1, o);
        const k = Math.min(1, o);
        // h = clip headroom. comp / compNodes: level make-up, measured (saw riff, cutoff 400 / 2000 Hz,
        // Q 1 / 8) so the overloaded filter averages the clean filter's loudness in each engine
        return { g, h: 2, comp: 1 / (0.85 + 0.6 * k), compNodes: 1 / (1.95 + 1.5 * k) };
    }

    static _softClip(y) {
        if (y > 3) return 1;
        if (y < -3) return -1;
        return (y * (27 + y * y)) / (27 + 9 * y * y);
    }

    static _driftSpec(d) {
        if (!d) return null;
        if (typeof d === "number") return d > 0 ? { cents: d, rate: 0.4 } : null;
        const cents = d.cents ?? 6;
        return cents > 0 ? { cents, rate: Math.max(0.01, d.rate ?? 0.4) } : null;
    }

    static _driftCents(spec, seed, i, t) {
        const h = (n) => { const x = Math.sin(n * 127.1 + seed * 311.7 + i * 74.7) * 43758.5453; return (x - Math.floor(x)) * 2 - 1; };
        const x = Math.max(0, t) * spec.rate + i * 3.17, n = Math.floor(x), f = x - n;
        const e = (1 - Math.cos(f * Math.PI)) / 2;
        return spec.cents * (h(n) + (h(n + 1) - h(n)) * e);
    }

    static _layerSources(inst) {
        if (!Array.isArray(inst.osc) || !inst.osc.length) return null;
        const out = [];
        for (const L of inst.osc) {
            if (!L) continue;
            const wave = L.wave || "sine", noise = wave === "noise";
            const tinfo = wave === "table" ? ActionTracker._tableInfo(L) : null;
            const uni = L.unison || inst.unison || null;
            const n = noise ? 1 : Math.max(1, uni?.voices || 1);
            const det = uni?.detune || 0, spread = noise || n < 2 ? 0 : Math.max(0, Math.min(1, uni?.spread || 0));
            const level = (L.level ?? 1) / Math.sqrt(n);
            const env = ActionTracker._layerEnv(L);
            for (let i = 0; i < n; i++) {
                const u = n > 1 ? i / (n - 1) - 0.5 : 0;
                out.push({
                    wave, noise, tinfo, duty: L.duty ?? 0.5, level, color: L.color ?? inst.color ?? "white", env,
                    cents: (L.semi || 0) * 100 + (L.detune || 0) + u * 2 * det,
                    pan: spread > 0 ? spread * u * 2 : 0
                });
            }
        }
        return out.length ? out : null;
    }

    // Per-layer envelope: an `osc` layer's own `adsr: [a, d, s, r]` (seconds, sustain 0..1) or
    // just `decay: seconds` (a hit that fades to nothing: [~0, decay, 0, 0.01]). It multiplies
    // that layer's level, on top of the instrument's envelope, so one voice can hold a short
    // click, a quick knock and a long body. Straight-line segments, identical in both engines.
    static _layerEnv(L) {
        if (Array.isArray(L.adsr)) {
            const [a = 0.001, d = 0.1, s = 1, r = 0.05] = L.adsr;
            return { a: Math.max(0.0005, a), d: Math.max(0.001, d), s: Math.max(0, Math.min(1, s)), r: Math.max(0.001, r) };
        }
        if (L.decay > 0) return { a: 0.0005, d: Math.max(0.001, L.decay), s: 0, r: 0.01 };
        return null;
    }

    // That envelope's level (0..1) `t` seconds into the note; `rel` = seconds since key-off, or -1.
    static _layerEnvAt(e, t, rel = -1) {
        if (rel >= 0) return rel >= e.r ? 0 : ActionTracker._layerEnvAt(e, t - rel) * (1 - rel / e.r);
        if (t <= 0) return 0;
        if (t < e.a) return t / e.a;
        if (t < e.a + e.d) return 1 + ((e.s - 1) * (t - e.a)) / e.d;
        return e.s;
    }

    // Key-off for the layer envelopes: the node engine ramps each layer's gain to 0 over its
    // release (the worklet computes them per sample and overrides this with a no-op).
    _layerRelease(v, time) {
        if (!v || !v.layerEnvs) return;
        for (const le of v.layerEnvs) {
            const now = ActionTracker._layerEnvAt(le.e, time - v.start);
            le.g.cancelScheduledValues(time);
            le.g.setValueAtTime(le.level * now, time);
            le.g.linearRampToValueAtTime(0, time + le.e.r);
        }
    }

    // inst.pwm = { rate: Hz, depth: 0..0.48 }: the pulse width of every pulse oscillator
    // swings duty +- depth at `rate` (sine, from the note start).
    static _pwmSpec(inst) {
        if (!inst.pwm) return null;
        return { rate: Math.max(0, inst.pwm.rate ?? 0.5), depth: Math.max(0, Math.min(0.48, inst.pwm.depth ?? 0.3)) };
    }

    // inst.velCutoff = octaves: quieter notes (cell vol) get a darker filter, like a softly
    // played instrument. 2 = a silent note's cutoff is two octaves down.
    static _velCutoff(inst, c, base) {
        return inst.velCutoff ? base * Math.pow(2, -inst.velCutoff * (1 - Math.max(0, Math.min(1, c.vol ?? 1)))) : base;
    }

    // Noise colours from white noise, same loudness (RMS): "pink" (softer highs, -3 dB per
    // octave: rain, air) or "brown" (deep rumble, -6 dB per octave: wind, thunder).
    static _colorNoise(data, color) {
        if (color === "nes" || color === "nes-short") return ActionTracker._nesNoise(data, color === "nes-short");
        let rms0 = 0;
        for (const v of data) rms0 += v * v;
        if (color === "pink") {
            let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;   // Paul Kellet's filter
            for (let i = 0; i < data.length; i++) {
                const w = data[i];
                b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759;
                b2 = 0.969 * b2 + w * 0.153852; b3 = 0.8665 * b3 + w * 0.3104856;
                b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
                data[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
                b6 = w * 0.115926;
            }
        } else if (color === "brown") {
            let last = 0;
            for (let i = 0; i < data.length; i++) { last = (last + 0.02 * data[i]) / 1.02; data[i] = last; }
        } else return data;
        let mean = 0;
        for (const v of data) mean += v;
        mean /= data.length;
        let rms = 0;
        for (let i = 0; i < data.length; i++) { data[i] -= mean; rms += data[i] * data[i]; }
        const k = Math.sqrt(rms0 / Math.max(1e-12, rms));
        for (let i = 0; i < data.length; i++) data[i] *= k;
        return data;
    }

    // ---- NES-style noise: a 15-bit linear feedback shift register, 1-bit output ----
    // color "nes" = long mode (32767 steps, a hard hiss); "nes-short" = short mode, where the
    // register loops after 93 steps and the noise turns into a pitched, metallic buzz (the
    // hats, snares and "tink"s of the NES noise channel). The short table is built so that
    // the loop lands exactly on the note's pitch (the same playbackRate = freq / 440 as every
    // other noise), and its length is a whole number of loops, so it wraps without a click.
    static _nesNoise(data, short) {
        const N = data.length;
        let rms0 = 0;
        for (let i = 0; i < N; i++) rms0 += data[i] * data[i];
        const amp = Math.sqrt(rms0 / N);                           // same loudness as white noise
        let reg = 1;
        const tap = short ? 6 : 1;
        const step = () => {
            const bit = reg & 1;
            reg = (reg >> 1) | (((reg & 1) ^ ((reg >> tap) & 1)) << 14);
            return bit;
        };
        if (!short) {
            for (let i = 0; i < N; i++) data[i] = step() ? -amp : amp;
            return data;
        }
        const seq = [];
        const start = reg;
        do { seq.push(step()); } while (reg !== start && seq.length < 32768);
        const P = seq.length, per = N / 880;                       // N / 880 = sampleRate / 440 samples per loop
        for (let i = 0; i < N; i++) {
            const ph = (i % per) / per;
            data[i] = seq[Math.min(P - 1, Math.floor(ph * P))] ? -amp : amp;
        }
        return data;
    }

    // ---- wavetable oscillators: wave: "table" ----
    // table: [..numbers..] (any length: 32 is classic) or the name of a preset in
    // ActionTracker.TABLES. Each entry is held until the next (hardware stair steps); smooth:
    // true joins them with straight lines instead. bits: 4 quantises the wave to 16 levels.
    // tables: [frame, frame, ...] + morph: { shape, rate | time } slides the wave from frame
    // to frame while the note plays (SCC-style breathing): shape "triangle" (default, back and
    // forth), "sine", "ramp" (0 -> 1, repeating), "saw" (1 -> 0, repeating) at `rate` Hz, or
    // "once": one sweep over `time` seconds, then it holds the last frame.
    // Every frame is band-limited to the note's pitch and scaled to full level, in both engines.
    static TABLES = {
        tri4: Array.from({ length: 32 }, (_, i) => (i < 16 ? 15 - i : i - 16)),            // the NES triangle: 4 bits, 32 steps
        saw8: Array.from({ length: 32 }, (_, i) => i >> 2),                                // an 8-step staircase saw
        sine4: Array.from({ length: 32 }, (_, i) => Math.round(7.5 + 7.5 * Math.sin((2 * Math.PI * i) / 32)))
    };
    static _tableCache = new WeakMap();
    static _rowSec = 60 / 125 / 4;                                       // current row length (set each tick)
    static _frameId = 0;

    static _tableFrame(raw, spec) {
        let a = typeof raw === "string" ? ActionTracker.TABLES[raw] : raw;
        if (!a || a.length < 2) a = [1, -1];
        let v = Array.from(a, (x) => Number(x) || 0);
        if (spec.smooth) {                                         // resample with straight lines
            const R = 256, o = new Array(R);
            for (let i = 0; i < R; i++) {
                const z = (i / R) * v.length, i0 = Math.floor(z), fr = z - i0;
                o[i] = v[i0 % v.length] + (v[(i0 + 1) % v.length] - v[i0 % v.length]) * fr;
            }
            v = o;
        }
        if (spec.bits > 0) {                                       // quantise: min..max -> 2^bits levels
            let lo = Infinity, hi = -Infinity;
            for (const x of v) { lo = Math.min(lo, x); hi = Math.max(hi, x); }
            const q = Math.pow(2, Math.min(16, spec.bits | 0)) - 1, span = hi - lo || 1;
            v = v.map((x) => (Math.round(((x - lo) / span) * q) / q) * 2 - 1);
        }
        return { id: ++ActionTracker._frameId, vals: Float64Array.from(v), coefs: new Map() };
    }

    // Everything a table voice needs, built once per instrument (or osc layer).
    static _tableInfo(spec) {
        let t = ActionTracker._tableCache.get(spec);
        if (t) return t;
        let raw = Array.isArray(spec.tables) && spec.tables.length ? spec.tables : [spec.table ?? "tri4"];
        if (raw.length === 1 && spec.morph && spec.morph.to) raw = [raw[0], spec.morph.to];
        const frames = raw.map((r) => ActionTracker._tableFrame(r, spec));
        const m = spec.morph || {};
        t = {
            frames,
            morph: frames.length > 1
                ? { shape: m.shape || "triangle", rate: Math.max(0.01, m.rate ?? 1), time: Math.max(0.01, m.time ?? 1), rows: m.rows ?? null }
                : null
        };
        ActionTracker._tableCache.set(spec, t);
        return t;
    }

    // Harmonics a table may keep at this pitch: up to Nyquist for the top of its octave.
    static _tableHarmonics(freq, sr) {
        const octave = Math.max(0, Math.floor(Math.log2(Math.max(freq, 20) / 20)));
        return Math.max(2, Math.min(128, Math.floor(sr / 2 / (20 * Math.pow(2, octave + 1)))));
    }

    // Fourier coefficients (x = sum a cos + b sin) of a held-step table, harmonics 1..n.
    static _tableCoefs(frame, n) {
        let c = frame.coefs.get(n);
        if (c) return c;
        const v = frame.vals, M = v.length, a = new Float64Array(n + 1), b = new Float64Array(n + 1);
        for (let h = 1; h <= n; h++) {
            let sa = 0, sb = 0;
            for (let k = 0; k < M; k++) {
                const w0 = (2 * Math.PI * h * k) / M, w1 = (2 * Math.PI * h * (k + 1)) / M;
                sa += v[k] * (Math.sin(w1) - Math.sin(w0));
                sb += v[k] * (Math.cos(w0) - Math.cos(w1));
            }
            a[h] = sa / (Math.PI * h); b[h] = sb / (Math.PI * h);
        }
        frame.coefs.set(n, c = { a, b });
        return c;
    }

    // Where a morph is (0 = first frame, 1 = last) `t` seconds into the note.
    // morph.rows = tempo-synced: one cycle (or the "once" sweep) every `rows` rows.
    static _morphHz(m) { return m.rows ? 1 / (m.rows * ActionTracker._rowSec) : m.rate; }
    static _morphPos(m, t) {
        if (m.shape === "once") return Math.max(0, Math.min(1, t / (m.rows ? m.rows * ActionTracker._rowSec : m.time)));
        const p0 = t * ActionTracker._morphHz(m), p = p0 - Math.floor(p0);
        switch (m.shape) {
            case "ramp": return p;
            case "saw": return 1 - p;
            case "sine": return 0.5 - 0.5 * Math.cos(2 * Math.PI * p);
            default: return p < 0.5 ? 2 * p : 2 - 2 * p;
        }
    }

    // LFO spec shared by filterLfo and the formant morph: { rows | rate, depth, shape, retrig }.
    // rows = one cycle in tracker rows (tempo-synced: 4 = a quarter note at 4 rows/beat);
    // rate = Hz instead. shape: "sine" | "triangle" | "saw" (down) | "ramp" (up) | "square" |
    // "random" (sample & hold, a new level each cycle). retrig (default true): restart on
    // each note; false = free-running on the song clock.
    static LFO_SHAPES = [null, "sine", "triangle", "saw", "ramp", "square", "random", "points"];
    // The channel's Mxx / Nxx overrides on an LFO spec (keepDepth: depth means something else there).
    static _chanLfo(spec, c, keepDepth) {
        if (!spec || (c.lfoShape == null && (keepDepth || c.lfoDepth == null))) return spec;
        let shape = c.lfoShape ?? spec.shape;
        if (shape === "points" && !spec.points) shape = "sine";
        return { ...spec, shape, depth: keepDepth ? spec.depth : (c.lfoDepth ?? spec.depth) };
    }
    // An extra wub LFO on the voice (pitchLfo / panLfo / qLfo / driveLfo): its 0..1 value this tick.
    static _wubLfo(v, key, l, c, rowSec, time, dt, freq) {
        const sk = key + "Spec", st = key + "St";
        v[sk] = v[sk] || ActionTracker._lfoSpec(l);
        v[st] = v[st] || { ph: 0 };
        return ActionTracker._lfoTick(ActionTracker._chanLfo(v[sk], c, true), v[st], null, rowSec, time, dt, time - v.start, freq);
    }

    // Wub extras (all optional): delay / delayRows (the note starts plain, held at `idle` 0..1,
    // default 1 = open, then the wobble starts), fade (seconds for the depth to grow in),
    // accel { to, time | rows } (the rate multiplies up to `to` while the note is held),
    // phase 0..1 (where each note's cycle starts), points [..] (a hand-drawn shape: levels 0..1
    // per step, joined by lines, or held with step: true), keyTrack (rate x (freq / C4)^keyTrack).
    static _lfoSpec(l) {
        if (!l) return null;
        const pts = Array.isArray(l.points) && l.points.length ? l.points.map((x) => Math.max(0, Math.min(1, +x || 0))) : null;
        return {
            rows: l.rows ?? null, rate: l.rate ?? null, depth: l.depth ?? 2,
            shape: pts ? "points" : (l.shape || "sine"), retrig: l.retrig !== false,
            delay: l.delay ?? null, delayRows: l.delayRows ?? null, idle: l.idle ?? 1, fade: l.fade ?? 0,
            accel: l.accel ? { to: l.accel.to ?? 2, time: l.accel.time ?? null, rows: l.accel.rows ?? null } : null,
            phase: l.phase ?? 0, points: pts, step: !!l.step, keyTrack: l.keyTrack ?? 0
        };
    }

    // Advance an LFO by one tick and return its unipolar value 0..1. `st` holds the phase
    // (cycles) and the sample & hold level. rowsOverride: the channel's Lxx rate.
    static _lfoTick(spec, st, rowsOverride, rowSec, time, dt, elapsed, freq) {
        const rows = rowsOverride || spec.rows;
        let hz = rows ? 1 / (rows * rowSec) : spec.rate || 1;
        const el = elapsed ?? 0;
        // delay: hold at `idle` until the wobble starts (the cycle starts from there)
        const delay = spec.delayRows ? spec.delayRows * rowSec : spec.delay || 0;
        if (delay > 0 && elapsed !== undefined && el < delay) return spec.idle;
        const run = el - delay;
        if (spec.keyTrack && freq) hz *= Math.pow(Math.max(20, freq) / 261.63, spec.keyTrack);
        if (spec.accel && elapsed !== undefined) {
            const T = spec.accel.rows ? spec.accel.rows * rowSec : spec.accel.time || 1;
            hz *= 1 + (spec.accel.to - 1) * Math.min(1, Math.max(0, run) / T);
        }
        const prev = st.ph;
        st.ph = spec.retrig ? st.ph + hz * dt : time * hz;
        const ph = st.ph + (spec.phase || 0);
        const p = ph - Math.floor(ph);
        const fade = spec.fade > 0 && elapsed !== undefined ? Math.min(1, Math.max(0, run) / spec.fade) : 1;
        const u = ActionTracker._lfoShape(spec, st, p, prev);
        return fade < 1 ? spec.idle + (u - spec.idle) * fade : u;
    }

    // The LFO's level 0..1 at cycle position p.
    static _lfoShape(spec, st, p, prev) {
        switch (spec.shape) {
            case "points": {
                const P = spec.points, n = P.length, x = p * n, i = Math.floor(x) % n;
                return spec.step ? P[i] : P[i] + (P[(i + 1) % n] - P[i]) * (x - Math.floor(x));
            }
            case "triangle": return p < 0.5 ? p * 2 : 2 - p * 2;
            case "saw": return 1 - p;
            case "ramp": return p;
            case "square": return p < 0.5 ? 1 : 0;
            case "random":
                if (st.hold === undefined || Math.floor(st.ph) !== Math.floor(prev)) st.hold = Math.random();
                return st.hold;
            default: return 0.5 - 0.5 * Math.cos(2 * Math.PI * p);       // sine, starting closed
        }
    }

    // Vowel formants (F1-F3: Hz, bandwidth Hz, level), adult-voice averages.
    static _vowel(name) {
        const V = {
            a: [[730, 90, 1], [1090, 110, 0.5], [2440, 170, 0.25]],
            e: [[530, 80, 1], [1840, 100, 0.45], [2480, 160, 0.3]],
            i: [[270, 60, 1], [2290, 100, 0.3], [3010, 170, 0.2]],
            o: [[570, 80, 1], [840, 90, 0.55], [2410, 160, 0.15]],
            u: [[300, 60, 1], [870, 90, 0.4], [2240, 150, 0.1]]
        };
        return V[name] || V.a;
    }

    // inst.formant = { vowel } | { from, to, glide } | { from, to, rows | rate, shape }:
    // three resonant band filters shaped like a voice saying a vowel; with from / to it
    // morphs between two vowels, once over `glide` seconds or back and forth by an LFO.
    static _formantSpec(f) {
        if (!f) return null;
        // vowels: ["a", "e", "i", "o"]: a sequence the LFO / glide walks through (the talking bass)
        const seq = Array.isArray(f.vowels) && f.vowels.length > 1 ? f.vowels.map((x) => ActionTracker._vowel(x)) : null;
        const from = seq ? seq[0] : ActionTracker._vowel(f.from || f.vowel || "a"), to = seq ? seq[seq.length - 1] : ActionTracker._vowel(f.to || f.from || f.vowel || "a");
        const lfo = f.rows || f.rate ? ActionTracker._lfoSpec(f) : null;
        return { from, to, seq, lfo, glide: f.glide || 0, mix: f.mix ?? 1 };
    }

    // Formant frequencies [F1, F2, F3] at morph amount m (0 = from, 1 = to).
    static _formantFreqs(spec, m) {
        if (spec.seq) {
            const n = spec.seq.length - 1, x = Math.max(0, Math.min(1, m)) * n, i = Math.min(n - 1, Math.floor(x)), t = x - i;
            return spec.seq[i].map((a, k) => a[0] + (spec.seq[i + 1][k][0] - a[0]) * t);
        }
        return spec.from.map((a, i) => a[0] + (spec.to[i][0] - a[0]) * m);
    }

    static _fmSpec(fm) {
        if (!fm) return null;
        return {
            ratio: Math.max(0, fm.ratio ?? 1),
            index: Math.max(0, fm.index ?? 1),
            lfo: fm.lfo ? { ...ActionTracker._lfoSpec(fm.lfo), depth: Math.max(0, Math.min(1, fm.lfo.depth ?? 1)) } : null,
            adsr: Array.isArray(fm.adsr) ? fm.adsr : null,
            release: Array.isArray(fm.adsr) ? fm.adsr[3] ?? 0.1 : 0.1
        };
    }

    static _fmDepth(fm, freq, elapsed, relElapsed) {
        let env = 1;
        if (fm.adsr) {
            const [a = 0.01, d = 0.1, s = 0.5] = fm.adsr;
            if (elapsed < a) env = elapsed / Math.max(1e-4, a);
            else if (elapsed < a + d) env = 1 - (1 - s) * ((elapsed - a) / Math.max(1e-4, d));
            else env = s;
            if (relElapsed >= 0) env *= Math.max(0, 1 - relElapsed / Math.max(0.01, fm.release));
        }
        return fm.index * env * fm.ratio * freq;
    }

    // ADSR corners inside (time, tEnd): the attack's peak and the end of the decay, as gain
    // values (level x mul). Returns { T, v } or { T, v, T2, v2 } for _rampGain, or null.
    static _envCorners(v, time, tEnd, mul) {
        const pts = [];
        const kA = v.start + v.attack, kD = kA + v.decay;
        if (kA > time + 1e-6 && kA < tEnd - 1e-6) pts.push([kA, v.peak * mul]);
        if (kD > time + 1e-6 && kD < tEnd - 1e-6) pts.push([kD, v.peak * v.sustain * mul]);
        if (!pts.length) return null;
        const k = { T: pts[0][0], v: pts[0][1] };
        if (pts[1]) { k.T2 = pts[1][0]; k.v2 = pts[1][1]; }
        return k;
    }

    _ampEnv(v, time) {
        const elapsed = time - v.start;
        const { attack, decay, sustain, peak } = v;
        if (elapsed <= 0) return 0;                       // not started yet (a strummed string)
        if (elapsed < attack) return peak * (elapsed / Math.max(1e-4, attack));
        if (elapsed < attack + decay) {
            const t = (elapsed - attack) / Math.max(1e-4, decay);
            return peak * (1 - (1 - sustain) * t);
        }
        return peak * sustain;
    }

    // XM volume envelope: points [[tick, level], ...], sustain point index, loop
    // point indices, fadeout in ticks after keyoff.
    _volumeEnvLevel(v, tick) {
        const env = v.volumeEnv;
        const pts = env.points;
        if (!pts || !pts.length) return 1;
        let t = tick;
        if (env.loop && t > pts[pts.length - 1][0]) {
            const [a, b] = env.loop;
            const start = pts[a][0];
            const end = pts[b][0];
            if (end > start) t = start + ((t - start) % (end - start));
        }
        let level = pts[pts.length - 1][1];
        for (let i = 0; i < pts.length; i++) {
            if (t <= pts[i][0]) {
                if (i === 0) level = pts[0][1];
                else {
                    const [t0, l0] = pts[i - 1];
                    const [t1, l1] = pts[i];
                    const f = (t - t0) / Math.max(1e-4, t1 - t0);
                    level = l0 + (l1 - l0) * f;
                }
                break;
            }
        }
        if (env.sustain !== undefined && !v.releasing && tick >= pts[env.sustain][0]) {
            level = pts[env.sustain][1];
        }
        if (env.fadeout && v.releasing) {
            level *= Math.max(0, 1 - (tick - (v.releaseTick ?? tick)) / env.fadeout);
        }
        if (!env.loop && env.sustain === undefined && tick >= pts[pts.length - 1][0]) {
            if (pts[pts.length - 1][1] <= 0.001) v.envDone = true;
        }
        return Math.max(0, Math.min(1, level));
    }

    _panEnvLevel(v, tick) {
        const env = v.panEnv;
        const pts = env.points;
        if (!pts || !pts.length) return 0;
        let t = tick;
        if (env.loop && t > pts[pts.length - 1][0]) {
            const [a, b] = env.loop;
            const start = pts[a][0];
            const end = pts[b][0];
            if (end > start) t = start + ((t - start) % (end - start));
        }
        let pan = pts[pts.length - 1][1];
        for (let i = 0; i < pts.length; i++) {
            if (t <= pts[i][0]) {
                if (i === 0) pan = pts[0][1];
                else {
                    const [t0, p0] = pts[i - 1];
                    const [t1, p1] = pts[i];
                    const f = (t - t0) / Math.max(1e-4, t1 - t0);
                    pan = p0 + (p1 - p0) * f;
                }
                break;
            }
        }
        if (env.sustain !== undefined && !v.releasing && tick >= pts[env.sustain][0]) {
            pan = pts[env.sustain][1];
        }
        return Math.max(-1, Math.min(1, pan));
    }

    // ---- voice lifecycle ----

    _retrigger(c, time, song, state) {
        if (!c.voice || c.midi === null) return;
        this._duckFrom(c, time);
        if (c.retrigVol) c.vol = Math.max(0, Math.min(1, c.vol + c.retrigVol));
        const inst = song.instruments[c.inst] || {};
        const freq = ActionTracker.midiToFreq(ActionTracker.topMidi(c.midi));
        if (c.voice.sf2) {
            this._sf2NoteOff(c, time);
            this._sf2NoteOn(c, inst, time);
            c.voice = { sf2: true, inst, level: 1, lastGain: null, vol0: Math.max(c.vol, 1 / 127), releasing: false, stopped: false };
        } else {
            this._stopVoice(c.voice, time, 0.005);
            c.voice = this._createVoice(c, inst, freq, time);
        }
        c.curFreq = freq;
        c.baseFreq = freq;
        c.noteTick = 0;
        c.portaTarget = null;
    }

    _keyOff(c, time) {
        if (c.pedal) { c.pedalHeld = true; return; }          // the pedal holds it; released when it lifts
        // An OFF also releases notes an NNA left sounding on this channel.
        for (const b of c.bg) this._keyOffVoice(b, time, b.bgTick);
        if (c.sfBgKeys.length) { this._sf2KeysOff(c, c.sfBgKeys, time); c.sfBgKeys = []; }
        const v = c.voice;
        if (!v || v.releasing) return;
        v.releasing = true;
        v.releaseAt = time;
        v.releaseTick = c.noteTick;
        v.releaseFrom = v.level || 0;
        if (v.sf2) this._sf2NoteOff(c, time);
        else this._layerRelease(v, time);
    }

    // ---- effect helpers ----

    // Vibrato / tremolo LFO (E4x / E7x waveform), -1..1. Sine stays exactly the old formula.
    static _wave(type, rate, pos) {
        const t = type & 3;
        if (t === 0) return Math.sin(2 * Math.PI * rate * pos);
        const x = rate * pos, ph = x - Math.floor(x);
        if (t === 1) return 1 - 2 * ph;                   // ramp down
        if (t === 2) return ph < 0.5 ? 1 : -1;           // square
        return Math.random() * 2 - 1;                     // random
    }

    static _snapSemitone(freq) {
        return 440 * Math.pow(2, Math.round(12 * Math.log2(freq / 440)) / 12);
    }

    // ---- New Note Actions (instrument `nna`) ----
    // What happens to a synth channel's sounding note when a new one starts:
    //   "cut" (default) stop it, "continue" let it play on, "off" release it,
    //   "fade" release it (XM volume envelopes run their fadeout).
    // Notes left sounding play out their own envelope (no channel effects reach them),
    // honour their `len`, release on the channel's next OFF, and at most MAX_BACKGROUND
    // per channel are kept (the oldest is cut).
    static MAX_BACKGROUND = 4;

    static MAX_PEDAL = 24;                                     // notes the pedal can hold per channel

    _handOff(c, time) {
        const v = c.voice;
        const nna = c.pedal && !v.releasing ? "continue" : (v.inst && v.inst.nna) || "cut";
        if (c.pedal && !v.releasing) { v.pedalHeld = true; c.pedalHeld = false; }
        if (nna === "cut" || v.releasing && v.level <= 0.001) { this._stopVoice(v, time, 0.02); return; }
        v.bgVol = c.vol;
        v.bgTick = c.noteTick;
        v.gateLeft = c.gateTicks !== null ? c.gateTicks - c.noteTick : null;
        if (nna === "off" || nna === "fade") this._keyOffVoice(v, time, c.noteTick);
        c.bg.push(v);
        const max = c.pedal ? ActionTracker.MAX_PEDAL : ActionTracker.MAX_BACKGROUND;
        while (c.bg.length > max) this._stopVoice(c.bg.shift(), time, 0.02);
    }

    // The soundfont version: "continue" leaves the old keys ringing (the channel's next
    // OFF releases them); anything else releases them - their own release - at the new
    // note's time (not now: with a lookahead the old note may still be queued).
    _sf2HandOff(c, time) {
        const oldInst = c.voice.inst || {};
        if ((oldInst.nna === "continue" || c.pedal) && c.midi !== null) {   // (the sustain pedal holds them too)
            c.sfBgKeys.push(...(Array.isArray(c.midi) ? c.midi : [c.midi]));
            while (c.sfBgKeys.length > ActionTracker.MAX_BACKGROUND * 4) this._sf2KeysOff(c, [c.sfBgKeys.shift()], time);
        } else this._sf2NoteOff(c, time);
    }

    // The pedal lifts: everything it was holding on this channel is released.
    _pedalUp(c, time) {
        for (const b of c.bg) if (b.pedalHeld) { b.pedalHeld = false; this._keyOffVoice(b, time, b.bgTick); }
        if (c.pedalHeld) { c.pedalHeld = false; this._keyOff(c, time); }
    }

    _keyOffVoice(v, time, tick) {
        if (!v || v.releasing) return;
        v.releasing = true;
        v.releaseAt = time;
        v.releaseTick = tick;
        v.releaseFrom = v.level || 0;
        if (!v.sf2) this._layerRelease(v, time);
    }

    // Envelope level for a background voice (same rules as the foreground voice).
    _voiceAmp(v, time, tick, dt = 0) {
        let level = v.volumeEnv ? this._volumeEnvLevel(v, tick) * v.peak : this._ampEnv(v, time + dt);
        if (v.volumeEnv && v.envDone && !v.releasing) this._keyOffVoice(v, time, tick);
        if (v.releasing) {
            if (v.volumeEnv && v.volumeEnv.fadeout) {
                if (level <= 0.001) return -1;
            } else {
                const rel = Math.max(0.01, v.release);
                const elapsed = time - v.releaseAt;
                if (elapsed >= rel) return -1;
                level = Math.max(0, v.releaseFrom * (1 - (v.volumeEnv ? elapsed : elapsed + dt) / rel));
            }
        }
        return level;
    }

    _tickBackground(c, time, state, dt) {
        for (let i = c.bg.length - 1; i >= 0; i--) {
            const v = c.bg[i];
            v.bgTick++;
            if (v.gateLeft !== null && !v.releasing && --v.gateLeft <= 0) {
                if (c.pedal) v.pedalHeld = true; else this._keyOffVoice(v, time, v.bgTick);
            }
            if (v.chord && time + dt <= v.start) continue;    // a strummed string that hasn't started yet
            const level = this._voiceAmp(v, time, v.bgTick - 1, dt);
            if (level < 0) { this._stopVoice(v, time, 0); c.bg.splice(i, 1); continue; }
            v.level = level;
            const mul = Math.max(0, v.bgVol * state.globalVol);
            const out = level * mul;
            this._rampGain(v, v.lastGain ?? 0, out, time, dt, v.volumeEnv || v.releasing ? null : ActionTracker._envCorners(v, time, time + dt, mul));
            v.lastGain = out;
        }
    }

    // Stop / pause / end of song: silence notes an NNA left sounding.
    _stopBackground(c, time, quick) {
        for (const v of c.bg) this._stopVoice(v, time, quick);
        c.bg = [];
        if (c.sfBgKeys.length) { this._sf2KeysOff(c, c.sfBgKeys, time); c.sfBgKeys = []; }
    }

    // ---- soundfont (SF2) channels ----
    // Instruments with { sf2: program } play through the attached ActionSoundFont
    // instead of the oscillator synth. Each gets a dedicated MIDI channel;
    // { sf2: "drums" } uses the GM percussion kit on channel 9. Pitch modulation
    // (porta/slides/arp/vibrato) rides the MIDI pitch bend, volume/mute rides the
    // per-note expression gain, and the soundfont's own ADSR shapes the note.

    // The soundfont instrument a tracker channel needs a MIDI channel for: its own, or
    // else the first soundfont instrument any of its notes switches to (a channel can
    // start on a synth and change to a soundfont instrument mid-song).
    _sf2InstFor(c, i, song) {
        const own = song.instruments[c.cfg.inst];
        if (own && own.sf2 !== undefined) return own;
        const names = Object.keys(song.instruments).filter((k) => song.instruments[k] && song.instruments[k].sf2 !== undefined);
        if (!names.length) return null;
        const isSf2 = new Set(names);
        for (const k of song.order) {
            for (const row of song.patterns[k] || []) {
                const cell = row && row[i];
                if (!cell) continue;
                const name = typeof cell === "object" ? cell.inst
                    : String(cell).trim().split(/\s+/).find((t) => isSf2.has(t));
                if (name && isSf2.has(name)) return song.instruments[name];
            }
        }
        return null;
    }

    // A note whose soundfont instrument isn't the program its MIDI channel is set to
    // (the channel switched instruments): change program / bank at that note.
    _sf2Program(c, inst, at) {
        if (!c.sf2 || c.sf2.ch === 9 || inst.sf2 === "drums" || inst.percussion) return;
        const bank = inst.bank ?? 0;
        if (c.sf2.prog === inst.sf2 && c.sf2.bank === bank) return;
        this._sf2SetProgram(c.sf2.ch, inst.sf2, bank, at);
        c.sf2.prog = inst.sf2;
        c.sf2.bank = bank;
    }

    _sf2SetProgram(ch, program, bank) {
        const synth = this.soundFont.synth;
        synth.bankChange(ch, bank);
        synth.programChange(ch, program);
    }

    _allocSf2Channels(channels, song) {
        const sf = this.soundFont;
        if (!sf || !sf.synth) return;
        let next = 0;
        channels.forEach((c, i) => {
            const inst = this._sf2InstFor(c, i, song);
            if (!inst) return;
            let ch;
            if (inst.sf2 === "drums" || inst.percussion) {
                ch = 9;
                sf.synth.setPercussionPart(9, true);
                sf.synth.programChange(9, inst.kit ?? 0);
                sf.synth.setPercussionRing(9, inst.ring ?? 3);
            } else {
                while (next === 9) next++;
                if (next > 15) return;
                ch = next++;
                sf.synth.setPercussionPart(ch, false);
                sf.synth.bankChange(ch, inst.bank ?? 0);
                sf.synth.programChange(ch, inst.sf2);
            }
            sf.synth.pitchBendSensitivity(ch, 12);
            sf.synth.pitchBend(ch, 0, 0x40);
            sf.synth.volumeChange(ch, ch === 9 ? 127 : 100);
            sf.synth.panpotChange(ch, 64);
            // `level` is a linear channel gain after velocity (may exceed 1), for
            // soundfont samples recorded much quieter or louder than their neighbours.
            const level = inst.level ?? 1;
            sf.synth.setChannelGain(ch, level);
            c.sf2 = { ch, level, prog: inst.sf2, bank: inst.bank ?? 0 };
            this._sf2Route(c, ch);
            // Echo sends from the soundfont channel (one per MIDI channel; drums share 9).
            const h = c.handle;
            [[h && h._delay, 1, "_sf2SendByCh"], [h && h._delay2, 2, "_sf2Send2ByCh"], [h && h._reverb, "rev", "_sf2RevByCh"]].forEach(([dl, which, byCh]) => {
                const amount = dl ? this._sendFor(c, inst, which) : 0;
                if (!(amount > 0 && sf.synth.channelGain && sf.synth.channelGain[ch])) return;
                h._sf2Sends = h._sf2Sends || [];
                h[byCh] = h[byCh] || {};
                let g = h[byCh][ch];
                if (!g) {
                    g = this.context.createGain();
                    g.gain.value = 0;
                    sf.synth.channelGain[ch].connect(g);
                    g.connect(dl.input);
                    h[byCh][ch] = g;
                    h._sf2Sends.push(g);
                }
                // The synth's channels still carry raw 16-bit sample values; its master gain
                // scales them (1/65535). Tapping before it, the send has to apply that too.
                const scale = sf.synth.gainMaster ? sf.synth.gainMaster.gain.value : 1;
                g.gain.value = Math.max(g.gain.value, amount * scale);
            });
        });
    }

    // Node engine: a SoundFont channel plays through the lane that owns it - its mix chain
    // when it has one, else the song's volume and limiter - like the lane's synth notes.
    // Drum lanes share MIDI channel 9: the first one routes it.
    _sf2Route(c, ch) {
        const sf = this.soundFont, syn = sf.synth, h = c.handle;
        if (!h || !syn.channelGain || !syn.gainMaster || syn.ctx !== this.context) return;
        const routes = syn._routes || (syn._routes = []);
        if (routes[ch] && routes[ch].h === h) return;
        if (routes[ch]) this._sf2Unroute(syn, ch, routes[ch].h);
        const g = this.context.createGain();
        g.gain.value = syn.gainMaster.gain.value;        // the synth's channels carry raw 16-bit values
        try { syn.channelGain[ch].disconnect(syn.gainMaster); } catch (e) {}
        syn.channelGain[ch].connect(g);
        g.connect(c.chainIn || h._gain);
        routes[ch] = { h, g, chain: !!c.chainIn };
        (h._sf2Routes || (h._sf2Routes = [])).push(ch);
    }
    _sf2Unroute(syn, ch, h) {
        const r = syn._routes && syn._routes[ch];
        if (!r || r.h !== h) return;
        try { syn.channelGain[ch].disconnect(r.g); } catch (e) {}
        try { r.g.disconnect(); } catch (e) {}
        syn.channelGain[ch].connect(syn.gainMaster);
        syn._routes[ch] = null;
    }
    _sf2UnrouteAll(h) {
        const syn = this.soundFont && this.soundFont.synth;
        if (syn && h._sf2Routes) h._sf2Routes.forEach((ch) => this._sf2Unroute(syn, ch, h));
    }

    // An instrument's own filter / filterEnv / drive / adsr for each SoundFont note (the same
    // shapes the audio-thread engine applies). null when it sets none of them.
    _sfFx(inst) {
        const cache = this._sfFxCache || (this._sfFxCache = new WeakMap());
        if (cache.has(inst)) return cache.get(inst);
        let fx = null;
        if (inst.filter || inst.filterEnv || inst.drive || inst.adsr) {
            fx = {
                filter: inst.filter || inst.filterEnv ? { type: inst.filter?.type || "lowpass", f: inst.filter?.frequency ?? 1000, Q: inst.filter?.Q ?? inst.filterEnv?.Q ?? 1 } : null,
                fenv: inst.filterEnv ? ActionTracker._sfEnv(inst.filterEnv.adsr || [0.01, 0.1, 0.5, 0.1], inst.filterEnv.amount ?? 2000) : null,
                curve: inst.drive ? this._driveCurve(inst.drive, inst.driveType) : null,
                amp: inst.adsr ? ActionTracker._sfEnv(inst.adsr, 1) : null
            };
        }
        cache.set(inst, fx);
        return fx;
    }

    _sf2Notes(c) {
        const sf = this.soundFont;
        if (!sf || !sf.synth || !c.sf2) return [];
        const notes = sf.synth.currentNoteOn[c.sf2.ch] || [];
        // Several tracker channels can share one MIDI channel (every drums
        // instrument lands on ch 9), so only touch the keys this channel played.
        const keys = Array.isArray(c.midi) ? c.midi : [c.midi];
        return notes.filter((n) => keys.includes(n.key));
    }

    _sf2NoteOn(c, inst, time) {
        const sf = this.soundFont;
        const vel = Math.max(1, Math.min(127, Math.round(c.vol * (inst.gain ?? 1) * 127)));
        const notes = Array.isArray(c.midi) ? c.midi.slice() : [c.midi];
        const ch = c.sf2.ch;
        // Scheduled on the audio clock, sample-accurate like oscillator voices.
        // (Timers used to fire these; they drifted by milliseconds per note.)
        const at = Math.max(time ?? this.context.currentTime, this.context.currentTime);
        this._sf2Program(c, inst, at);
        sf.synth.pitchBend(ch, 0, 0x40, at);
        const fx = this._sfFx(inst), plan = c.strumPlan;
        notes.forEach((m) => {
            const p = plan && plan.get(m);
            sf.noteOn(m, p ? Math.max(1, Math.round(vel * p.g)) : vel, ch, at + (p ? p.d : 0), c.noteOffset || 0, fx);
        });
    }

    // Release specific keys on a channel's MIDI channel (NNA background keys).
    _sf2KeysOff(c, keys, time) {
        const sf = this.soundFont;
        if (!sf || !sf.synth || !c.sf2) return;
        const at = time === undefined ? undefined : Math.max(time, this.context.currentTime);
        keys.forEach((m) => sf.noteOff(m, 127, c.sf2.ch, at));
    }

    // Stop/pause: release every note actually sounding on the handle's MIDI channels.
    // With a lookahead the channel's current keys (c.midi) belong to the latest QUEUED
    // note, not necessarily to what is ringing, so key-by-key offs could miss notes.
    _sf2ReleaseAll(handle) {
        const sf = this.soundFont;
        if (!sf || !sf.synth) return;
        const chans = new Set(handle._channels.filter((c) => c.sf2).map((c) => c.sf2.ch));
        chans.forEach((ch) => {
            const keys = new Set((sf.synth.currentNoteOn[ch] || []).map((n) => n.key));
            keys.forEach((k) => sf.noteOff(k, 127, ch));
        });
    }

    _sf2NoteOff(c, time) {
        const sf = this.soundFont;
        if (!sf || !sf.synth || !c.sf2 || c.midi === null) return;
        const notes = Array.isArray(c.midi) ? c.midi.slice() : [c.midi];
        const ch = c.sf2.ch;
        const at = time === undefined ? undefined : Math.max(time, this.context.currentTime);
        notes.forEach((m) => sf.noteOff(m, 127, ch, at));
    }

    _tickSf2Channel(c, time, song, state, tickDur, channels) {
        const dt = tickDur();
        const v = c.voice;
        const inst = v.inst;
        c.noteTick++;

        if (c.volSlideUp) c.vol = Math.min(1, c.vol + c.volSlideUp);
        if (c.volSlideDown) c.vol = Math.max(0, c.vol - c.volSlideDown);
        if (c.panSlide) c.pan = Math.max(-1, Math.min(1, c.pan + c.panSlide));
        if (c.vVolSlideUp) c.vol = Math.min(1, c.vol + c.vVolSlideUp);
        if (c.vVolSlideDown) c.vol = Math.max(0, c.vol - c.vVolSlideDown);
        if (c.vPanSlide) c.pan = Math.max(-1, Math.min(1, c.pan + c.vPanSlide));

        if (c.cutTick !== null && state.tick >= c.cutTick) this._keyOff(c, time);
        if (c.gateTicks !== null && c.noteTick >= c.gateTicks) this._keyOff(c, time);
        if (c.retrigger && c.noteTick > 0 && c.noteTick % c.retrigger === 0) {
            this._retrigger(c, time, song, state);
            if (!c.voice) return;
        }

        // Pitch: same modulation math as the synth path, applied as pitch bend
        // relative to the triggered note.
        let freq = c.curFreq;
        const porting = c.portaTarget !== null;
        if (c.portaTarget !== null) {
            const diff = Math.log2(c.portaTarget / freq) * 12;
            const step = c.portaSpeed || Math.abs(diff);
            if (Math.abs(diff) <= step) {
                freq = c.portaTarget;
                c.portaTarget = null;
            } else {
                freq *= Math.pow(2, (Math.sign(diff) * step) / 12);
            }
            c.curFreq = freq;
        } else {
            if (c.slideUp) c.curFreq *= Math.pow(2, c.slideUp / 12);
            if (c.slideDown) c.curFreq /= Math.pow(2, c.slideDown / 12);
            freq = c.curFreq;
        }
        if (porting && c.gliss) freq = ActionTracker._snapSemitone(freq);      // E3x
        let arpOffset = 0;
        if (c.arpNotes && c.arpNotes.length) {
            const every = c.arpTickEvery || 1;
            const idx = Math.floor(Math.max(0, c.noteTick - 1) / every) % c.arpNotes.length;
            arpOffset = c.arpNotes[idx];
        }
        let vibOffset = 0;
        if (c.vibDepth > 0 && c.vibRate > 0) {
            c.vibPos += dt;
            if (c.vibPos >= 0) vibOffset = (c.vibDepth / 100) * ActionTracker._wave(c.vibWave, c.vibRate, c.vibPos);
        }
        const finalFreq = freq * Math.pow(2, (arpOffset + vibOffset) / 12);
        const semis = Math.max(-12, Math.min(12, 12 * Math.log2(finalFreq / c.baseFreq)));
        const bend = Math.max(0, Math.min(16383, Math.round(8192 + (semis / 12) * 8191)));
        this._sf2Bend(c, bend, time);

        // The soundfont's release envelope runs on its own; drop the voice when done.
        if (v.releasing) {
            v.level = 0;
            const rel = (inst.release ?? 0.4) + 0.1;
            if (time - v.releaseAt >= rel) c.voice = null;
            return;
        }

        let trem = 1;
        const tremRate = c.tremRate || inst.tremolo?.rate;
        const tremDepth = c.tremDepth || inst.tremolo?.depth;
        if (tremRate && tremDepth) {
            c.tremPos += dt;
            trem = 1 - tremDepth / 2 + (tremDepth / 2) * ActionTracker._wave(c.tremWave, tremRate, c.tremPos);
        }
        if (c.tremorOn || c.tremorOff) {
            const period = c.tremorOn + c.tremorOff;
            trem = (c.tremorPos % period) < c.tremorOn ? 1 : 0;
            c.tremorPos++;
        }

        const anySolo = channels.some((ch) => ch.solo);
        const audible = !c.muted && (!anySolo || c.solo);
        // The note's starting volume is already in its MIDI velocity, so the expression
        // gain only carries changes since note-on (slides, tremolo, mute). Applying c.vol
        // here again stepped every note down a few ticks after its attack - the click
        // between notes - and made soundfont parts quieter than written.
        const outGain = audible ? Math.max(0, (c.vol / (v.vol0 || 1)) * trem * state.globalVol) : 0;
        // A new note's expression gain starts at the soundfont default (1).
        const fromGain = v.lastGain ?? (audible ? 1 : 0);
        this._sf2Expr(c, fromGain, outGain, Math.max(-1, Math.min(1, c.pan)), time, dt);
        v.lastGain = outGain;
        v.level = c.vol * trem;
    }

    // ---- voice parameter writes (the audio-thread tracker overrides these) ----

    _rampFreq(v, from, to, time, dt) {
        if (v.strStream) v.strStream.ramps.push({ T: time, dt, from, to });
        (v.pwmUnits || []).forEach((u) => {
            const f0 = Math.max(1, from * u.mul), f1 = Math.max(1, to * u.mul);
            u.dl.delayTime.setValueAtTime(u.duty / f0, time);
            u.dl.delayTime.linearRampToValueAtTime(u.duty / f1, time + dt);
            u.lg.gain.setValueAtTime(u.depth / f0, time);
            u.lg.gain.linearRampToValueAtTime(u.depth / f1, time + dt);
        });
        v.sources.forEach((src) => {
            if (v.isNoise || src._noise) {
                const m = src._mul || 1;
                src.playbackRate.setValueAtTime(Math.max(0.05, (from * m) / 440), time);
                src.playbackRate.linearRampToValueAtTime(Math.max(0.05, (to * m) / 440), time + dt);
            } else {
                src.frequency.setValueAtTime(from, time);
                src.frequency.linearRampToValueAtTime(to, time + dt);
            }
        });
    }

    // wave: "sample": { sample: Float32Array (mono), sampleRate, root (note the sample was made at), start (s), loop }
    static _sampleSpec(inst) {
        const root = typeof inst.root === "string" ? ActionTracker.noteToMidi(inst.root) : (inst.root ?? 60);
        let data = inst.sample || new Float32Array(1);
        if (inst.reverse) {                              // reverse: the recording played backwards (cached)
            const cache = ActionTracker._revCache || (ActionTracker._revCache = new WeakMap());
            if (!cache.has(data)) cache.set(data, Float32Array.from(data).reverse());
            data = cache.get(data);
        }
        return { data, sr: inst.sampleRate || 48000, rootHz: 440 * Math.pow(2, (root - 69) / 12), start: inst.start || 0, loop: !!inst.loop };
    }
    _sampleBuffer(inst, sm) {
        this._smpBufs = this._smpBufs || new WeakMap();
        let b = this._smpBufs.get(sm.data);
        if (!b) { b = this.context.createBuffer(1, sm.data.length, sm.sr); b.copyToChannel(sm.data, 0); this._smpBufs.set(sm.data, b); }
        return b;
    }

    _cosWave() {
        if (!this._cos) this._cos = this.context.createPeriodicWave(new Float32Array([0, 1]), new Float32Array([0, 0]), { disableNormalization: true });
        return this._cos;
    }

    // FM depth (Hz) and the modulators' pitch (the note's pitch x ratio).
    _rampFm(v, from, to, modFreq, time, dt) {
        v.fmGains.forEach((g) => {
            g.gain.setValueAtTime(from, time);
            g.gain.linearRampToValueAtTime(to, time + dt);
        });
        v.fmMods.forEach((m) => m.frequency.setValueAtTime(modFreq, time));
    }

    // PWM pulse = saw minus the same saw delayed by duty x period: the delay (and the LFO's
    // swing of it) has to follow the note's pitch.
    _pwmSource(freq, cents, duty, pwm, time) {
        const ctx = this.context, mul = Math.pow(2, cents / 1200), f = Math.max(1, freq * mul);
        const oscs = [ctx.createOscillator(), ctx.createOscillator()], grp = {};
        oscs.forEach((o) => {
            o._grp = grp;                                // drift moves the pair together (or the pulse breaks)
            o.type = "sawtooth";
            o.frequency.setValueAtTime(freq, time);
            o.detune.setValueAtTime(cents, time);
            o._cents = cents;
            o.start(time);
        });
        const dl = ctx.createDelay(0.25);
        dl.delayTime.value = duty / f;
        dl.delayTime.setValueAtTime(duty / f, time);
        const lfo = ctx.createOscillator();
        lfo.frequency.value = pwm.rate;
        const lg = ctx.createGain();
        lg.gain.value = 0;
        lg.gain.setValueAtTime(pwm.depth / f, time);
        lfo.connect(lg);
        lg.connect(dl.delayTime);
        lfo.start(time);
        const inv = ctx.createGain();
        inv.gain.value = -1;
        const sum = ctx.createGain();
        sum.gain.value = 0.5;
        oscs[0].connect(sum);
        oscs[1].connect(dl);
        dl.connect(inv);
        inv.connect(sum);
        return { out: sum, oscs, lfo, unit: { dl, lg, duty, depth: pwm.depth, mul }, nodes: [dl, lg, inv, sum] };
    }

    // A wavetable voice: one oscillator per frame, each with its band-limited PeriodicWave. With
    // several frames, a control signal (a looping or one-shot ramp, -1..1) runs through one
    // wave shaper per frame whose curve is that frame's weight (a triangle peaking at its place
    // in the sweep); the weights drive the oscillators' gains, so they crossfade.
    _tableSource(info, freq, cents, time) {
        const ctx = this.context, sr = ctx.sampleRate;
        const n = info.frames.length, nh = ActionTracker._tableHarmonics(freq * Math.pow(2, cents / 1200), sr);
        this._tableWaves = this._tableWaves || new Map();
        const oscs = info.frames.map((fr) => {
            const key = fr.id + ":" + nh;
            let w = this._tableWaves.get(key);
            if (!w) {
                const c = ActionTracker._tableCoefs(fr, nh);
                w = ctx.createPeriodicWave(Float32Array.from(c.a), Float32Array.from(c.b), { disableNormalization: false });
                this._tableWaves.set(key, w);
            }
            const o = ctx.createOscillator();
            o.setPeriodicWave(w);
            o.frequency.setValueAtTime(freq, time);
            o.detune.setValueAtTime(cents, time);
            o._cents = cents;
            o.start(time);
            return o;
        });
        const grp = {};
        oscs.forEach((o) => { o._grp = grp; });          // the frames drift together, as one oscillator
        if (n < 2) return { out: oscs[0], oscs, ctl: null, nodes: [] };
        const m = info.morph, sum = ctx.createGain(), nodes = [sum];
        sum.gain.value = 1;
        let ctl;
        if (m.shape === "once") {
            ctl = ctx.createConstantSource();
            ctl.offset.setValueAtTime(-1, time);
            ctl.offset.linearRampToValueAtTime(1, time + (m.rows ? m.rows * ActionTracker._rowSec : m.time));
        } else {
            const L = 2048, buf = ctx.createBuffer(1, L, sr), d = buf.getChannelData(0);
            for (let i = 0; i < L; i++) d[i] = ActionTracker._morphPos({ shape: m.shape, rate: 1, time: 1 }, i / L) * 2 - 1;
            ctl = ctx.createBufferSource();
            ctl.buffer = buf;
            ctl.loop = true;
            ctl.playbackRate.setValueAtTime((ActionTracker._morphHz(m) * L) / sr, time);
        }
        ctl.start(time);
        const len = (n - 1) * 64 + 1;
        oscs.forEach((o, k) => {
            const curve = new Float32Array(len);
            for (let j = 0; j < len; j++) curve[j] = Math.max(0, 1 - Math.abs(((j / (len - 1)) * (n - 1)) - k));
            const sh = ctx.createWaveShaper(), g = ctx.createGain();
            sh.curve = curve;
            g.gain.value = 0;
            ctl.connect(sh);
            sh.connect(g.gain);
            o.connect(g);
            g.connect(sum);
            nodes.push(sh, g);
        });
        return { out: sum, oscs, ctl, nodes };
    }

    _rampQ(v, from, to, time, dt) {
        if (!v.filter || !v.filter.Q) return;
        for (const f of v.morphF ? v.morphF.map((m) => m.f) : [v.filter]) {
            f.Q.setValueAtTime(from, time);
            f.Q.linearRampToValueAtTime(to, time + dt);
        }
    }
    // the drive wobble: more signal into the shaper, the output pulled back (^0.25 keeps the level close: a clipped signal barely gets louder)
    _rampDrive(v, from, to, time, dt) {
        if (!v.dIn) return;
        v.dIn.gain.setValueAtTime(from, time);
        v.dIn.gain.linearRampToValueAtTime(to, time + dt);
        v.dOut.gain.setValueAtTime(1 / Math.pow(from, 0.25), time);
        v.dOut.gain.linearRampToValueAtTime(1 / Math.pow(to, 0.25), time + dt);
    }

    // knee = { T, v }: an extra corner inside the ramp (a short attack's peak)
    _rampGain(v, from, to, time, dt, knee) {
        v.gain.gain.setValueAtTime(from, time);
        if (knee) v.gain.gain.linearRampToValueAtTime(knee.v, knee.T);
        if (knee && knee.T2 !== undefined) v.gain.gain.linearRampToValueAtTime(knee.v2, knee.T2);
        v.gain.gain.linearRampToValueAtTime(to, time + dt);
    }

    _setPan(v, pan, time) {
        v.panner.pan.setValueAtTime(pan, time);
    }

    _rampCutoff(v, from, to, time, dt) {
        for (const f of v.morphF ? v.morphF.map((m) => m.f) : [v.filter]) {
            f.frequency.setValueAtTime(from, time);
            f.frequency.linearRampToValueAtTime(to, time + dt);
        }
    }
    // filter type morph weights: lowpass / bandpass / highpass, equal-power
    static _morphW(u) {
        u = Math.max(0, Math.min(1, u));
        return [Math.sqrt(Math.max(0, 1 - 2 * u)), Math.sqrt(1 - Math.abs(2 * u - 1)), Math.sqrt(Math.max(0, 2 * u - 1))];
    }
    _setFilterMorph(v, u, time, dt) {
        if (!v.morphF) return;
        const w = ActionTracker._morphW(u);
        v.morphF.forEach((m, i) => { m.g.gain.setValueAtTime(m.last, time); m.g.gain.linearRampToValueAtTime(w[i], time + dt); m.last = w[i]; });
    }
    _rampDetune(v, from, to, time, dt, drift) {
        let j = -1, last = null;                         // j = the logical oscillator (a PWM pair or a wavetable's frames count once)
        v.sources.forEach((s) => {
            const g = s._grp || s;
            if (g !== last) { j++; last = g; }
            if (!s.detune || (s._pos === undefined && !drift)) return;
            const pos = s._pos || 0, d0 = s._drift || 0;
            const d1 = drift ? ActionTracker._driftCents(drift, v.start, j, time + dt - v.start) : 0;
            s.detune.setValueAtTime((s._cents || 0) + pos * from + d0, time);
            s.detune.linearRampToValueAtTime((s._cents || 0) + pos * to + d1, time + dt);
            s._drift = d1;
        });
    }

    _rampFormant(v, from, to, time, dt) {
        v.fmtFilters.forEach((bp, i) => {
            bp.frequency.setValueAtTime(from[i], time);
            bp.frequency.linearRampToValueAtTime(to[i], time + dt);
            bp.Q.setValueAtTime(from[i] / bp._bw, time);
            bp.Q.linearRampToValueAtTime(to[i] / bp._bw, time + dt);
        });
    }

    _sf2Bend(c, bend, time) {
        this.soundFont.synth.pitchBend(c.sf2.ch, bend & 0x7f, (bend >> 7) & 0x7f, time);
    }

    _sf2Expr(c, from, to, pan, time, dt) {
        this._sf2Notes(c).forEach((n) => {
            const g = n.expressionGainNode.gain;
            g.setValueAtTime(from, time);
            g.linearRampToValueAtTime(to, time + dt);
            n.panner.setPosition(Math.sin((pan * Math.PI) / 2), 0, Math.cos((pan * Math.PI) / 2));
        });
    }

    _createVoice(c, inst, freq, time) {
        const ctx = this.context;
        const layers = ActionTracker._layerSources(inst);
        const wave = inst.wave || "sine";
        const isNoise = layers ? layers.every((l) => l.noise) : wave === "noise";
        const voices = layers ? layers.length : isNoise || wave === "string" || wave === "piano" || wave === "sample" ? 1 : Math.max(1, inst.unison?.voices || 1);
        const detune = inst.unison?.detune || 0;
        const peak = (inst.gain ?? 0.5) * (c.cfg.gain ?? 1) / (layers ? 1 : Math.sqrt(voices));
        // Under load a tick can be processed after its time has passed. Scheduling a
        // voice in the past let its first samples play before the envelope existed
        // (amp at the GainNode default of 1) - a one-sample click. Never start earlier
        // than now.
        time = Math.max(time, ctx.currentTime);
        // FM and layered oscillators: Web Audio keeps oscillators of different pitches in
        // step (and a modulator with its carrier) only when they start on a 128-frame render
        // block; off it their relative phase drifts, changing how they add up. Start such
        // voices on the next block (at most ~3 ms later). The worklet needs no such snap.
        if (inst.fm || layers || (wave === "table" && inst.tables)) { const q = 128 / ctx.sampleRate; time = Math.ceil(time / q - 1e-9) * q; }

        const sources = [];
        const extras = [];
        const layerOut = [];                          // layered: what each source feeds into head
        const layerEnvs = [];                         // layers with their own envelope
        const outs = [];                              // one-wave: what each unison voice feeds into head
        const pwm = ActionTracker._pwmSpec(inst), pwmUnits = [], pwmLfos = [];
        let strStream = null;
        if (layers) for (const L of layers) {
            let src;
            let srcOut = null;
            if (L.noise) {
                src = ctx.createBufferSource();
                src.buffer = this._noiseBuffer(L.color);
                src.loop = true;
                src._noise = true;
                src._mul = Math.pow(2, L.cents / 1200);
                src.playbackRate.setValueAtTime(Math.max(0.05, (freq * src._mul) / 440), time);
            } else if (L.wave === "table") {
                const u = this._tableSource(L.tinfo, freq, L.cents, time);
                sources.push(...u.oscs); extras.push(...u.nodes); if (u.ctl) pwmLfos.push(u.ctl);
                srcOut = u.out;
            } else if (L.wave === "pulse" && pwm) {
                const u = this._pwmSource(freq, L.cents, L.duty, pwm, time);
                sources.push(...u.oscs); pwmUnits.push(u.unit); pwmLfos.push(u.lfo); extras.push(...u.nodes);
                srcOut = u.out;
            } else {
                src = ctx.createOscillator();
                if (L.wave === "pulse") src.setPeriodicWave(this._pulseWave(L.duty, freq * Math.pow(2, L.cents / 1200)));
                else src.type = L.wave === "saw" ? "sawtooth" : L.wave;
                src.detune.setValueAtTime(L.cents, time);
                src.frequency.setValueAtTime(freq, time);
                src._cents = L.cents;
            }
            if (!srcOut) { src.start(time); sources.push(src); srcOut = src; }
            const lg = ctx.createGain();
            lg.gain.value = L.level;
            if (L.env) {
                const e = L.env, g = lg.gain;
                g.value = 0;
                g.setValueAtTime(0, time);
                g.linearRampToValueAtTime(L.level, time + e.a);
                g.linearRampToValueAtTime(L.level * e.s, time + e.a + e.d);
                layerEnvs.push({ g, e, level: L.level });
            }
            srcOut.connect(lg);
            extras.push(lg);
            let out = lg;
            if (layers.some((x) => x.pan)) { const sp = ctx.createStereoPanner(); sp.pan.value = L.pan; lg.connect(sp); extras.push(sp); out = sp; }
            layerOut.push(out);
        }
        if (!layers) for (let i = 0; i < voices; i++) {
            let src;
            const spread = voices > 1 ? (i / (voices - 1) - 0.5) * 2 * detune : 0;
            if (wave === "sample") {                  // a resampled sound (see resample): played back at the note's pitch
                const sm = ActionTracker._sampleSpec(inst);
                src = ctx.createBufferSource();
                src.buffer = this._sampleBuffer(inst, sm);
                src.loop = !!sm.loop;
                src._noise = true; src._mul = 440 / sm.rootHz;          // _rampFreq: playbackRate = freq / root
                src.playbackRate.setValueAtTime(Math.max(0.05, freq / sm.rootHz), time);
                src.start(time, sm.start);
                sources.push(src);
                outs.push(src);
                continue;
            } else if (isNoise) {
                src = ctx.createBufferSource();
                src.buffer = this._noiseBuffer(inst.color);
                src.loop = true;
                src.playbackRate.setValueAtTime(Math.max(0.05, freq / 440), time);
            } else if (wave === "string" || wave === "piano") {   // plucked / hammered string: streamed in pieces (see _stringPump)
                strStream = this._stringStream(freq, inst, c, time);
                outs.push(strStream.sum);
                continue;
            } else if (wave === "table") {
                const u = this._tableSource(ActionTracker._tableInfo(inst), freq, spread, time);
                sources.push(...u.oscs); extras.push(...u.nodes); if (u.ctl) pwmLfos.push(u.ctl);
                outs.push(u.out);
                continue;
            } else if (wave === "pulse" && pwm) {
                const u = this._pwmSource(freq, spread, inst.duty ?? 0.5, pwm, time);
                sources.push(...u.oscs); pwmUnits.push(u.unit); pwmLfos.push(u.lfo); extras.push(...u.nodes);
                outs.push(u.out);
                continue;
            } else {
                src = ctx.createOscillator();
                if (wave === "pulse") src.setPeriodicWave(this._pulseWave(inst.duty ?? 0.5, freq));
                else src.type = wave === "saw" ? "sawtooth" : wave;
                src.detune.setValueAtTime(spread, time);
                src.frequency.setValueAtTime(freq, time);
                src._cents = spread;
                src._pos = voices > 1 ? (i / (voices - 1) - 0.5) * 2 : 0;
            }
            src.start(time);
            sources.push(src);
            outs.push(src);
        }
        // FM: one sine modulator per carrier oscillator, into its frequency.
        const fm = !isNoise ? ActionTracker._fmSpec(inst.fm) : null;
        const fmMods = [], fmGains = [];
        if (fm) {
            const dev0 = ActionTracker._fmDepth(fm, freq, 0, -1);
            sources.forEach((src) => {
                if (src._noise) return;
                const mod = ctx.createOscillator();
                mod.setPeriodicWave(this._cosWave());              // DX7-style: cosine FM = sine phase modulation
                mod.frequency.setValueAtTime(freq * fm.ratio, time);
                mod.detune.setValueAtTime(src._cents || 0, time);     // ratio of this oscillator's own pitch
                const mg = ctx.createGain();
                mg.gain.value = 0;
                mg.gain.setValueAtTime(dev0, time);
                mod.connect(mg);
                mg.connect(src.frequency);
                mod.start(time);
                fmMods.push(mod);
                fmGains.push(mg);
            });
        }

        // Graph: sources -> [drive] -> [filter] -> amp -> panner -> dest.
        let head = ctx.createGain();
        head.gain.value = 1;
        // unison.spread (0..1): place the detuned voices across the stereo field. Each
        // source gets its own panner; the drive/filter/amp nodes after it process the
        // two channels independently, so the width survives the whole chain.
        const spreadAmt = !layers && !isNoise && voices > 1 ? Math.max(0, Math.min(1, inst.unison?.spread || 0)) : 0;
        if (layers) layerOut.forEach((o) => o.connect(head));
        else outs.forEach((s, i) => {
            if (spreadAmt > 0) {
                const sp = ctx.createStereoPanner();
                sp.pan.value = spreadAmt * ((i / (voices - 1)) * 2 - 1);
                s.connect(sp);
                sp.connect(head);
                extras.push(sp);
            } else s.connect(head);
        });
        extras.push(head);

        // drive (before the filter) and postDrive (after it: the wobble itself gets crunched, the
        // modern way); driveLfo pushes one of them (the post stage if there is one)
        let dIn = null, dOut = null;
        const dWob = inst.driveLfo ? (inst.postDrive ? "post" : inst.drive ? "pre" : null) : null;
        const addShaper = (amount, type, wob) => {
            if (wob) { dIn = ctx.createGain(); dIn.gain.value = 1; head.connect(dIn); head = dIn; extras.push(dIn); }
            const shaper = ctx.createWaveShaper();
            shaper.curve = this._driveCurve(amount, type);
            shaper.oversample = "2x";
            head.connect(shaper);
            head = shaper;
            extras.push(shaper);
            if (wob) { dOut = ctx.createGain(); dOut.gain.value = 1; head.connect(dOut); head = dOut; extras.push(dOut); }
        };
        if (inst.drive) addShaper(inst.drive, inst.driveType, dWob === "pre");

        // Formant: three band-pass resonances in parallel (after drive, before the filter).
        const formant = ActionTracker._formantSpec(inst.formant);
        const fmtFilters = [];
        if (formant) {
            const sum = ctx.createGain();
            sum.gain.value = 1;
            const f0 = ActionTracker._formantFreqs(formant, 0);
            formant.from.forEach(([, bw, lvl], i) => {
                const bp = ctx.createBiquadFilter();
                bp.type = "bandpass";
                bp.frequency.value = f0[i];
                bp.frequency.setValueAtTime(f0[i], time);
                bp.Q.value = f0[i] / bw;
                bp._bw = bw;                              // constant bandwidth: Q follows the frequency
                const g = ctx.createGain();
                g.gain.value = lvl * ActionTracker.FORMANT_GAIN * formant.mix;
                head.connect(bp);
                bp.connect(g);
                g.connect(sum);
                fmtFilters.push(bp);
                extras.push(bp, g);
            });
            if (formant.mix < 1) {
                const dry = ctx.createGain();
                dry.gain.value = 1 - formant.mix;
                head.connect(dry);
                dry.connect(sum);
                extras.push(dry);
            }
            head = sum;
            extras.push(sum);
        }

        let filter = null;
        let filterEnv = null;
        let cutBase = 0;
        let morphF = null;
        if (inst.filter || inst.filterEnv || inst.filterLfo || inst.filterMorph) {
            filter = ctx.createBiquadFilter();
            filter.type = inst.filter?.type || "lowpass";
            filter.Q.value = inst.filter?.Q ?? inst.filterEnv?.Q ?? 1;
            const base = ActionTracker._velCutoff(inst, c, inst.filter?.frequency ?? 1000);
            filter.frequency.value = base;            // not the 350 Hz default before `time`
            filter.frequency.setValueAtTime(base, time);
            cutBase = base;
            if (inst.filterMorph) {                    // three filters side by side, crossfaded
                const sum = ctx.createGain(), w = ActionTracker._morphW(inst.filterMorph.from ?? 0);
                filter.type = "lowpass";
                morphF = ["lowpass", "bandpass", "highpass"].map((type, i) => {
                    const f = i === 0 ? filter : ctx.createBiquadFilter();
                    if (i) { f.type = type; f.Q.value = filter.Q.value; f.frequency.value = base; f.frequency.setValueAtTime(base, time); }
                    const g = ctx.createGain(); g.gain.value = w[i];
                    head.connect(f); f.connect(g); g.connect(sum); extras.push(f, g);
                    return { f, g, last: w[i] };
                });
                head = sum; extras.push(sum);
            } else {
                const ovl = ActionTracker._overloadSpec(inst.filter);
                if (ovl) {                                // node engine: push in, filter, soft-clip out
                    const pre = ctx.createGain(); pre.gain.value = ovl.g;
                    head.connect(pre); head = pre; extras.push(pre);
                }
                head.connect(filter);
                head = filter;
                extras.push(filter);
                if (ovl) {
                    const sh = ctx.createWaveShaper(), N = 4096, curve = new Float32Array(N);
                    for (let k = 0; k < N; k++) curve[k] = ActionTracker._softClip(((k / (N - 1)) * 2 - 1) * 4);
                    sh.curve = curve; sh.oversample = "2x";
                    const post = ctx.createGain(); post.gain.value = ovl.h * ovl.compNodes;
                    const pin = ctx.createGain(); pin.gain.value = 0.25 / ovl.h;   // the curve spans +-4: h x softClip(y / h)
                    head.connect(pin); pin.connect(sh); sh.connect(post);
                    head = post; extras.push(pin, sh, post);
                }
            }
            if (inst.filterEnv) {
                filterEnv = {
                    base,
                    amount: inst.filterEnv.amount ?? 2000,
                    adsr: inst.filterEnv.adsr || [0.01, 0.1, 0.5],
                    release: (inst.filterEnv.adsr || [])[3] ?? 0.1
                };
            }
        }

        if (inst.postDrive) addShaper(inst.postDrive, inst.postDriveType || "hard", dWob === "post");

        // bandDrive: low / mid / high split by Butterworth crossovers; the mid and high bands are
        // distorted on their own, the low stays clean (multiband distortion)
        if (inst.bandDrive) {
            const bd = inst.bandDrive, [f1, f2] = bd.split || [200, 2000], sum = ctx.createGain();
            const lp = (f, src) => { const b = ctx.createBiquadFilter(); b.type = "lowpass"; b.frequency.value = f; b.Q.value = -3.01; src.connect(b); extras.push(b); return b; };
            const neg = (src) => { const g = ctx.createGain(); g.gain.value = -1; src.connect(g); extras.push(g); return g; };
            const lo = lp(f1, head), below = lp(f2, head);
            const loG = ctx.createGain(); loG.gain.value = bd.low ?? 1; lo.connect(loG); loG.connect(sum);
            // mid = below - lo, high = in - below
            const mid = ctx.createGain(), hi = ctx.createGain();
            below.connect(mid); neg(lo).connect(mid);
            head.connect(hi); neg(below).connect(hi);
            [[mid, bd.mid], [hi, bd.high]].forEach(([band, amt]) => {
                if (!amt) { band.connect(sum); return; }
                const sh = ctx.createWaveShaper(); sh.curve = this._driveCurve(amt, bd.type || "soft"); sh.oversample = "2x";
                band.connect(sh); sh.connect(sum); extras.push(sh);
            });
            extras.push(sum, loG, mid, hi);
            head = sum;
        }
        // crush: bit depth (a staircase curve) + sample rate. The node engine has no per-sample hold, so
        // the rate is approximated with a lowpass at rate / 2 (the worklet engine does real sample-and-hold)
        if (inst.crush) {
            const bits = Math.max(1, inst.crush.bits ?? 16), lv = Math.pow(2, bits - 1), mix = inst.crush.mix ?? 1;
            const out = ctx.createGain(), wet = ctx.createGain(), dry = ctx.createGain();
            wet.gain.value = mix; dry.gain.value = 1 - mix;
            let src = head;
            if (inst.crush.rate) { const f = ctx.createBiquadFilter(); f.type = "lowpass"; f.frequency.value = inst.crush.rate / 2; head.connect(f); src = f; extras.push(f); }
            const sh = ctx.createWaveShaper(), N = 4096, curve = new Float32Array(N);
            for (let i = 0; i < N; i++) { const x = (i / (N - 1)) * 2 - 1; curve[i] = Math.round(x * lv) / lv; }
            sh.curve = curve; src.connect(sh); sh.connect(wet); wet.connect(out);
            head.connect(dry); dry.connect(out);
            extras.push(sh, wet, dry, out);
            head = out;
        }

        const gain = ctx.createGain();
        gain.gain.value = 0;                          // silent from creation, not the default 1
        gain.gain.setValueAtTime(0, time);
        head.connect(gain);
        head = gain;
        // Echo send level for this note's instrument (the channel's send bus).
        if (c.send) c.send.gain.setValueAtTime(this._sendFor(c, inst), time);
        if (c.send2) c.send2.gain.setValueAtTime(this._sendFor(c, inst, 2), time);
        if (c.rsend) c.rsend.gain.setValueAtTime(this._sendFor(c, inst, "rev"), time);

        const panner = ctx.createStereoPanner();
        panner.pan.value = c.pan;
        head.connect(panner);
        panner.connect(c.dest || this.output);

        const [a = 0.01, d = 0.1, s = 0.6, r = 0.08] = inst.adsr || [];
        return {
            sources, gain, panner, extras, filter, filterEnv, inst, strStream, dIn, dOut, morphF,
            isNoise, peak, fm, fmMods, fmGains, pwmUnits, pwmLfos,
            cutBase, filterLfo: ActionTracker._lfoSpec(inst.filterLfo), lfoSt: { ph: 0 },
            formant, fmtFilters, fmtSt: { ph: 0 },
            layerEnvs: layerEnvs.length ? layerEnvs : null,
            attack: a, decay: d, sustain: s, release: r,
            level: 0, lastFreq: freq, lastGain: 0, lastCut: null,
            start: time,
            releasing: false, releaseAt: 0, releaseTick: 0, releaseFrom: 0,
            pitchEnv: inst.pitchEnv
                ? { amount: inst.pitchEnv.amount || 0, tau: Math.max(0.005, (inst.pitchEnv.decay || 0.1) / 3) }
                : null,
            volumeEnv: inst.volumeEnv || null,
            panEnv: inst.panEnv || null,
            envDone: false,
            stopped: false
        };
    }

    _stopVoice(voice, time, quick) {
        if (!voice || voice.stopped) return;
        voice.stopped = true;
        const ctx = this.context;
        const at = Math.max(time, ctx.currentTime);
        const r = Math.max(0.005, quick ?? 0.02);
        const g = voice.gain.gain;
        g.cancelScheduledValues(at);
        // Ramp from the last written output gain, not the raw envelope level:
        // the level ignores mute/solo, so restarting it here blips muted channels.
        g.setValueAtTime(voice.lastGain ?? 0, at);
        g.linearRampToValueAtTime(0, at + r);
        const stopAt = at + r + 0.02;
        voice.sources.forEach((src) => {
            try { src.stop(stopAt); } catch (e) {}
        });
        if (voice.strStream) this._stringEnd(voice.strStream, stopAt);
        (voice.fmMods || []).concat(voice.pwmLfos || []).forEach((m) => {
            try { m.stop(stopAt); } catch (e) {}
        });
    }

    // inst.driveType: "soft" (tanh, the default), "hard" (clipping: buzzy, square-ish),
    // "fold" (wavefolding: the wave folds back on itself, more folds as drive rises - metallic,
    // vocal-ish growl) or "asym" (lopsided, tube-like: adds even harmonics, warm grit).
    _driveCurve(amount, type) {
        const a = Math.max(0, Math.min(1, amount));
        const k = 1 + a * 30;
        const n = 512;
        const curve = new Float32Array(n);
        if (!type || type === "soft") {
            const norm = Math.tanh(k);
            for (let i = 0; i < n; i++) {
                const x = (i / (n - 1)) * 2 - 1;
                curve[i] = Math.tanh(k * x) / norm;
            }
            return curve;
        }
        for (let i = 0; i < n; i++) {
            const x = (i / (n - 1)) * 2 - 1;
            if (type === "hard") curve[i] = Math.max(-1, Math.min(1, x * (1 + a * 12)));
            else if (type === "fold") curve[i] = Math.sin((Math.PI / 2) * x * (1 + a * 6));
            else curve[i] = Math.tanh(k * x + a * 1.5) - Math.tanh(a * 1.5);              // asym
        }
        let peak = 0;
        for (const v of curve) peak = Math.max(peak, Math.abs(v));
        for (let i = 0; i < n; i++) curve[i] /= peak || 1;
        return curve;
    }

    // ---- node engine: plucked strings, streamed in pieces ----
    // Web Audio can't add to a sample once it plays, so a string note is a relay of short
    // AudioBuffers, each starting exactly where the last one ends, all cut from one continuous
    // generator (_stringGen). A piece is made only up to what the scheduler has already decided
    // (its horizon), so pitch moves inside it are known; notes still ringing after their song or
    // sound has stopped keep going on the tracker's own timer. Starting a note costs one short
    // piece, never the whole note.
    _stringStream(freq, inst, c, time) {
        const ctx = this.context, sr = ctx.sampleRate;
        const spec = ActionTracker._stringSpec(inst);
        const gen = ActionTracker._stringGen(freq, sr, spec, ActionTracker._strokeUp(spec, c), c.vol ?? 1, ActionTracker._stringTake(spec, c), false, !!c.pedal, !!c.softPedal);
        const sum = ctx.createGain();
        const s = { gen, sum, f0: freq, pos: 0, frame: Math.round(time * sr), endFrame: Infinity, handle: c.handle || null,
                    ramps: [{ T: time, dt: 0, from: freq, to: freq }], ri: 0, srcs: [], done: false };
        (this._streams || (this._streams = new Set())).add(s);
        this._stringChunk(s, Math.max(time + 0.03, s.handle && s.handle.isPlaying ? s.handle._nextTime : 0));
        if (!this._strTimer && !this._offline()) this._strTimer = setInterval(() => this._stringPump(), 20);
        return s;
    }
    _offline() { return typeof OfflineAudioContext !== "undefined" && this.context instanceof OfflineAudioContext; }
    // Keep every stream fed up to its horizon: what its song has scheduled, or 0.2 s ahead.
    _stringPump(horizon) {
        const now = this.context.currentTime;
        for (const s of this._streams || []) {
            const h = s.handle, live = h && h.isPlaying && !h.isPaused && h._nextTime !== undefined;
            this._stringChunk(s, horizon ?? (live ? h._nextTime : now + 0.2));
            if (s.done) this._streams.delete(s);
        }
        if (this._strTimer && !(this._streams && this._streams.size)) { clearInterval(this._strTimer); this._strTimer = null; }
    }
    // Everything left, at once (offline render, after the whole song is scheduled).
    _stringFlush() { this._stringPump(Infinity); }
    _stringEnd(s, stopAt) {
        s.endFrame = Math.min(s.endFrame, Math.ceil(stopAt * this.context.sampleRate));
        for (const src of s.srcs) { try { src.stop(stopAt); } catch (e) {} }
        this._stringChunk(s, stopAt);
    }
    _stringChunk(s, horizon) {
        if (s.done) return;
        const ctx = this.context, sr = ctx.sampleRate, g = s.gen;
        let end = Math.min(s.endFrame, horizon === Infinity ? Infinity : Math.ceil(horizon * sr));
        if (!this._offline()) end = Math.min(end, s.frame + sr);            // at most a second per piece live
        const k0 = s.pos | 0;
        if (k0 + 1 >= g.len) { s.done = true; return; }
        // never past the note's end (at the slowest likely pitch, a generous bound)
        end = Math.min(end, s.frame + Math.ceil((g.len - s.pos) * 4));
        const n = end - s.frame;
        if (n < 128 && end < s.endFrame) return;
        if (n <= 0) { if (s.frame >= s.endFrame) s.done = true; return; }
        const buf = ctx.createBuffer(1, n, sr), out = buf.getChannelData(0);
        const rs = s.ramps;
        for (let i = 0; i < n; i++) {
            const tt = (s.frame + i) / sr;
            while (s.ri + 1 < rs.length && rs[s.ri + 1].T <= tt) s.ri++;
            const r = rs[s.ri];
            const f = r.dt > 0 ? r.from + (r.to - r.from) * Math.min(1, Math.max(0, (tt - r.T) / r.dt)) : r.to;
            const k = s.pos | 0;
            if (k + 2 > g.made && g.made < g.len) g.fill(k + 2);
            out[i] = k + 1 < g.made ? g.data[k] + (g.data[k + 1] - g.data[k]) * (s.pos - k) : 0;
            s.pos += f / s.f0;
        }
        if (s.ri > 0) { rs.splice(0, s.ri); s.ri = 0; }
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(s.sum);
        src.start(s.frame / sr);
        src.onended = () => { const i = s.srcs.indexOf(src); if (i >= 0) s.srcs.splice(i, 1); };
        s.srcs.push(src);
        s.frame = end;
        if (s.frame >= s.endFrame || (s.pos | 0) + 1 >= g.len) s.done = true;
    }

    _noiseBuffer(color) {
        const key = color === "pink" || color === "brown" || color === "nes" || color === "nes-short" ? color : "white";
        this._noises = this._noises || {};
        if (key === "white" && this._noise) return this._noise;
        if (this._noises[key]) return this._noises[key];
        const ctx = this.context;
        const buffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
        const data = buffer.getChannelData(0);
        for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
        ActionTracker._colorNoise(data, key);
        if (key === "white") this._noise = buffer;
        else this._noises[key] = buffer;
        return buffer;
    }

    // Band-limited pulse wave via its Fourier series, so duty cycles don't alias.
    // The harmonic count depends on pitch, so cache one wave per duty per octave,
    // sized for the top of that octave (plus slide headroom) so nothing aliases.
    _pulseWave(duty, freq) {
        const octave = Math.max(0, Math.floor(Math.log2(Math.max(freq, 20) / 20)));
        const key = duty.toFixed(3) + ":" + octave;
        if (this._pulseCache.has(key)) return this._pulseCache.get(key);
        const ctx = this.context;
        const topFreq = 20 * Math.pow(2, octave + 1);
        const n = Math.max(2, Math.min(48, Math.floor(ctx.sampleRate / 2 / topFreq)));
        const real = new Float32Array(n + 1);
        const imag = new Float32Array(n + 1);
        for (let h = 1; h <= n; h++) {
            real[h] = (2 * Math.sin(2 * Math.PI * h * duty)) / (Math.PI * h);
            imag[h] = (2 * (1 - Math.cos(2 * Math.PI * h * duty))) / (Math.PI * h);
        }
        const wave = ctx.createPeriodicWave(real, imag, { disableNormalization: false });
        this._pulseCache.set(key, wave);
        return wave;
    }
}
