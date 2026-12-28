//actionengine/sound/actionaudioworklet.js
/**
 * ActionAudioWorklet - the sound engine on the audio thread.
 *
 * Every sound is rendered inside ONE AudioWorkletNode, so nothing on the page (UI,
 * game logic, GC, a busy frame) can delay or glitch playback. The main thread only
 * sends small messages ("start this voice", "stop that one").
 *
 * LOADING: browsers block worklet modules loaded from files or blob: URLs on file://
 * pages (tested: Chromium blocks both, Firefox blocks files). data: URLs work on both
 * file:// and http(s)://, so the module is shipped as a data: URL built from the
 * source text of ActionAudioWorkletModule below (Function.prototype.toString). That
 * function must therefore be COMPLETELY SELF-CONTAINED: no references to anything
 * outside its own body, no imports.
 *
 * Message protocol (main -> worklet), all plain data:
 *   { t: "voice", id, at, prio, ...voice }   start a voice
 *       at     : AudioContext time to start (<= currentTime means "now"), sample-accurate
 *       prio   : 0 music, 1 sfx (sfx voices are stolen last)
 *       osc    : "sine" | "square" | "sawtooth" | "triangle" | "noise"
 *       noise  : "white" | "pink" | "brown"                  (osc "noise")
 *       freq   : Hz
 *       sweep  : { to, dur }      exponential glide freq -> to over dur s, then hold
 *       fm     : { freq, index }  sine modulator: frequency += index * sin(2 pi freq t)
 *       filter : { type, frequency, Q, gain }   BiquadFilterNode-compatible
 *       env    : [[seconds, level], ...] breakpoints, linear between them; the voice ends
 *                after the last breakpoint
 *       pan, gain
 *   { t: "stop", id, fade }       fade out over `fade` seconds, then free
 *   { t: "gain", id, value }      change a voice's gain (smoothed)
 *   { t: "stopAll", fade }
 *   { t: "ping", n }              replied to with { t: "pong", n } once everything sent
 *                                 before it has been applied (used to sync offline renders)
 *   { t: "sfLoad", samples, banks }   SoundFont: Int16 sample arrays + zone tables
 *                                     banks[bank][program][key] = zone (see startSample)
 *   { t: "midi", op, ch, ... , at }   MIDI channel events, sample-accurate when `at` is set:
 *       op "on" {key, vel} | "off" {key} | "allOff" | "program" {value} | "bank" {value}
 *          | "volume" {value} | "pan" {value} | "bend" {value: 0..16383} | "sens" {value}
 *          | "expr" {value} | "perc" {value: bool} | "ring" {value: s} | "gain" {value}
 * Worklet -> main:
 *   { t: "ended", id }            a voice finished (envelope done or faded out)
 *   { t: "stats", voices, peak, steals }   roughly twice a second
 */
function ActionAudioWorkletModule() {
    const MAX_VOICES = 128;
    const TWO_PI = Math.PI * 2;

    // ------------------------------------------------------------ wavetables
    // Band-limited square / sawtooth / triangle built like Web Audio's own oscillators:
    // the Fourier series from the Web Audio spec, one table per pitch range holding only
    // the partials below Nyquist, all scaled by the peak of the full-band table (Web Audio
    // normalises its built-in waves the same way).
    const TABLE_SIZE = 4096, TABLE_MASK = TABLE_SIZE - 1, MAX_PARTIALS = TABLE_SIZE / 2 - 1;
    const LADDER = [];                               // partial counts, ~1/4 octave apart
    for (let n = 1; n <= MAX_PARTIALS; n = Math.max(n + 1, Math.floor(n * 1.1892))) LADDER.push(n);
    const PICK = new Int16Array(MAX_PARTIALS + 1);   // allowed partials -> ladder index
    for (let a = 0, k = 0; a <= MAX_PARTIALS; a++) { while (k + 1 < LADDER.length && LADDER[k + 1] <= a) k++; PICK[a] = k; }

    // In-place radix-2 FFT (used inverse, once, to build tables).
    function fft(re, im, inverse) {
        const n = re.length;
        for (let i = 1, j = 0; i < n; i++) {
            let bit = n >> 1;
            for (; j & bit; bit >>= 1) j ^= bit;
            j ^= bit;
            if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
        }
        for (let len = 2; len <= n; len <<= 1) {
            const ang = (inverse ? 2 : -2) * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
            for (let i = 0; i < n; i += len) {
                let cr = 1, ci = 0;
                for (let k = 0; k < len / 2; k++) {
                    const a = i + k, b = a + len / 2;
                    const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
                    re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
                    const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
                }
            }
        }
    }
    const COEF = {
        square:   (n) => (n % 2 ? 4 / (n * Math.PI) : 0),
        sawtooth: (n) => (2 * (n % 2 ? 1 : -1)) / (n * Math.PI),
        triangle: (n) => (8 * Math.sin((n * Math.PI) / 2)) / ((Math.PI * n) * (Math.PI * n))
    };
    function buildTables(coef) {
        const tables = [];
        let scale = 1;
        for (let k = LADDER.length - 1; k >= 0; k--) {           // full band first: it sets the scale
            const re = new Float64Array(TABLE_SIZE), im = new Float64Array(TABLE_SIZE);
            // x[t] = sum b_n sin(2 pi n t / N): put -b/2 j at +n and +b/2 j at -n, then inverse FFT.
            for (let n = 1; n <= LADDER[k]; n++) { const b = coef(n); im[n] = -b / 2; im[TABLE_SIZE - n] = b / 2; }
            fft(re, im, true);
            const t = new Float32Array(TABLE_SIZE + 1);
            if (k === LADDER.length - 1) { let peak = 0; for (let i = 0; i < TABLE_SIZE; i++) peak = Math.max(peak, Math.abs(re[i])); scale = peak > 0 ? 1 / peak : 1; }
            for (let i = 0; i < TABLE_SIZE; i++) t[i] = re[i] * scale;
            t[TABLE_SIZE] = t[0];                                  // guard sample for interpolation
            tables[k] = t;
        }
        return tables;
    }
    const WAVES = [null, buildTables(COEF.square), buildTables(COEF.sawtooth), buildTables(COEF.triangle)];
    const OSC = { sine: 0, square: 1, sawtooth: 2, saw: 2, triangle: 3, noise: 4 };
    const NOISE = { white: 0, pink: 1, brown: 2 };

    // One table for a PeriodicWave (x = sum a_n cos + b_n sin), normalised to peak 1 as
    // Web Audio does by default. Used for the tracker's pulse waves.
    function periodicTable(a, b) {
        const re = new Float64Array(TABLE_SIZE), im = new Float64Array(TABLE_SIZE);
        for (let n = 1; n < a.length && n < TABLE_SIZE / 2; n++) {
            re[n] = a[n] / 2; re[TABLE_SIZE - n] = a[n] / 2; im[n] = -b[n] / 2; im[TABLE_SIZE - n] = b[n] / 2;
        }
        fft(re, im, true);
        let peak = 0; for (let i = 0; i < TABLE_SIZE; i++) peak = Math.max(peak, Math.abs(re[i]));
        const k = peak > 0 ? 1 / peak : 1, t = new Float32Array(TABLE_SIZE + 1);
        for (let i = 0; i < TABLE_SIZE; i++) t[i] = re[i] * k;
        t[TABLE_SIZE] = t[0];
        return t;
    }

    // One sample of a wavetable voice: tbls = band-limited tables (one per frame), pos = where
    // the morph is (0..1, first frame to last), ph = phase (cycles).
    function tableY(tbls, ph, pos) {
        const z = ph * TABLE_SIZE, i0 = z | 0, j = i0 & TABLE_MASK, fr = z - i0;
        const A = tbls[0];
        if (tbls.length === 1) return A[j] + (A[j + 1] - A[j]) * fr;
        const q = pos * (tbls.length - 1), k = Math.min(tbls.length - 2, q | 0), w = q - k;
        const P = tbls[k], Q = tbls[k + 1];
        const ya = P[j] + (P[j + 1] - P[j]) * fr, yb = Q[j] + (Q[j + 1] - Q[j]) * fr;
        return ya + (yb - ya) * w;
    }

    // AudioParam-style linear ramp { T, dt, from, to } (seconds); before T it holds `pre`
    // (or `from`), after T + dt it holds `to`.
    function rampAt(r, t) {
        if (t < r.T) return r.pre !== undefined ? r.pre : r.from;
        if (!(r.dt > 0)) return r.to;
        if (r.kT !== undefined) {                     // corners: from -> kv at kT [-> k2v at k2T] -> to at T + dt
            if (t < r.kT) return r.from + ((r.kv - r.from) * (t - r.T)) / (r.kT - r.T);
            const e = r.T + r.dt;
            if (r.k2T !== undefined) {
                if (t < r.k2T) return r.kv + ((r.k2v - r.kv) * (t - r.kT)) / (r.k2T - r.kT);
                return t >= e ? r.to : r.k2v + ((r.to - r.k2v) * (t - r.k2T)) / (e - r.k2T);
            }
            return t >= e ? r.to : r.kv + ((r.to - r.kv) * (t - r.kT)) / (e - r.kT);
        }
        const f = (t - r.T) / r.dt;
        return f >= 1 ? r.to : r.from + (r.to - r.from) * f;
    }

    // WaveShaperNode with oversample "2x": windowed-sinc half-band interpolation and
    // decimation (16 taps per phase) around the curve lookup.
    const HB = (() => {
        const w = new Float64Array(16); let sum = 0;
        for (let m = 0; m < 16; m++) {
            const d = m - 7.5, x = Math.PI * d;
            const win = 0.42 + 0.5 * Math.cos((Math.PI * d) / 8.5) + 0.08 * Math.cos((2 * Math.PI * d) / 8.5);
            w[m] = (Math.sin(x) / x) * win; sum += w[m];
        }
        for (let m = 0; m < 16; m++) w[m] /= sum;
        return w;
    })();
    // PWM: a pulse as the difference of two band-limited saws, the second `duty` of a cycle
    // behind (same as the node engine's saw minus delayed saw).
    function pwmY(ph, fs, duty) {
        const d = duty < 0.02 ? 0.02 : duty > 0.98 ? 0.98 : duty;
        const af = Math.abs(fs);
        const tb = WAVES[2][PICK[Math.max(1, af > 0 ? Math.min(MAX_PARTIALS, Math.floor(sampleRate / 2 / af)) : MAX_PARTIALS)]];
        let p2 = ph - d;
        if (p2 < 0) p2 += 1;
        const z1 = ph * TABLE_SIZE, i1 = z1 | 0, j1 = i1 & TABLE_MASK;
        const z2 = p2 * TABLE_SIZE, i2 = z2 | 0, j2 = i2 & TABLE_MASK;
        return 0.5 * ((tb[j1] + (tb[j1 + 1] - tb[j1]) * (z1 - i1)) - (tb[j2] + (tb[j2 + 1] - tb[j2]) * (z2 - i2)));
    }

    function makeOS() { return { x: new Float64Array(16), o: new Float64Array(16), e: new Float64Array(8) }; }
    function shapeCurve(c, x) {
        const N = c.length, v = ((N - 1) / 2) * (x + 1);
        if (v <= 0) return c[0];
        if (v >= N - 1) return c[N - 1];
        const k = v | 0;
        return c[k] + (c[k + 1] - c[k]) * (v - k);
    }
    function shapeOS(st, x, curve) {
        const X = st.x, O = st.o, Ev = st.e;
        for (let m = 0; m < 15; m++) X[m] = X[m + 1];
        X[15] = x;
        let mid = 0;
        for (let m = 0; m < 16; m++) mid += HB[m] * X[m];             // halfway between X[7] and X[8]
        for (let m = 0; m < 15; m++) O[m] = O[m + 1];
        O[15] = shapeCurve(curve, mid);
        for (let m = 0; m < 7; m++) Ev[m] = Ev[m + 1];
        Ev[7] = shapeCurve(curve, X[7]);
        let acc = 0;
        for (let m = 0; m < 16; m++) acc += HB[m] * O[m];
        return 0.5 * Ev[0] + 0.5 * acc;
    }

    // ------------------------------------------------------------ tracker (audio thread)
    // The real ActionTracker sequencer runs here (its class source is prepended to this
    // module by the host), one tick at a time exactly at its frame: process() splits every
    // block at tick boundaries. Only the voice layer is replaced - voices render straight
    // to samples instead of building node graphs - so every effect, envelope and
    // sequencing rule is literally the same code as the node tracker.
    // Tracker echo (song.delay): stereo delay line with the tone lowpass on every pass and
    // ping-pong feedback - the same routing as ActionTracker._makeNodeDelay (node engine).
    function makeDelay(cfg) {
        const max = Math.ceil(sampleRate * 4);
        const d = { cfg, L: new Float32Array(max), R: new Float32Array(max), w: 0, max, frames: 0, target: 0, timed: false,
                    fL: { fb0: 1, fb1: 0, fb2: 0, fa1: 0, fa2: 0, fx1: 0, fx2: 0, fy1: 0, fy2: 0 } };
        biquad(d.fL, "lowpass", cfg.tone, -3.01, 0);
        d.fR = { ...d.fL };
        return d;
    }
    // bandDrive: split into low / mid / high (Butterworth crossovers), distort the mid and high bands
    // separately, keep the low clean (a multiband distortion, like Ohmicide)
    function bandStep(B, ch, x) {
        const S = B.st[ch];
        const lo = bqStep(S.lo, x), below = bqStep(S.hi, x), hi = x - below, mid = below - lo;
        let out = lo * B.low;
        out += B.midC ? shapeOS(S.mOS, mid, B.midC) : mid;
        out += B.highC ? shapeOS(S.hOS, hi, B.highC) : hi;
        return out;
    }
    function bqStep(f, x) {
        const y = f.fb0 * x + f.fb1 * f.fx1 + f.fb2 * f.fx2 - f.fa1 * f.fy1 - f.fa2 * f.fy2;
        f.fx2 = f.fx1; f.fx1 = x; f.fy2 = f.fy1; f.fy1 = y;
        return y;
    }
    const DELAY_GLIDE = 1 - Math.exp(-1 / (0.05 * sampleRate));        // retime like setTargetAtTime(.., 0.05)
    function runDelay(d, inL, inR, TL, TR, hg, r0, r1) {
        const fb = d.cfg.feedback, lvl = d.cfg.level, pp = d.cfg.pingpong, L = d.L, R = d.R, max = d.max;
        for (let i = r0; i < r1; i++) {
            d.frames += (d.target - d.frames) * DELAY_GLIDE;
            let rp = d.w - d.frames;
            if (rp < 0) rp += max;
            if (rp >= max) rp -= max;          // -1e-13 + max rounds to max exactly: wrap it, or buf[max] reads undefined (NaN)
            const k = rp | 0, f = rp - k, k1 = k + 1 < max ? k + 1 : 0;
            const yl = bqStep(d.fL, L[k] + (L[k1] - L[k]) * f);
            const yr = bqStep(d.fR, R[k] + (R[k1] - R[k]) * f);
            if (pp === "right") { R[d.w] = (inL[i] + inR[i]) * 0.5 + yl * fb; L[d.w] = yr * fb; }
            else if (pp) { L[d.w] = (inL[i] + inR[i]) * 0.5 + yr * fb; R[d.w] = yl * fb; }
            else { L[d.w] = inL[i] + yl * fb; R[d.w] = inR[i] + yr * fb; }
            if (++d.w >= max) d.w = 0;
            TL[i] += yl * lvl * hg[i];
            TR[i] += yr * lvl * hg[i];
        }
    }

    // Tracker reverb (song.reverb): the same comb / allpass network as the node engine's
    // _makeNodeReverb, sample by sample.
    function makeTrkReverb(rv) {
        const lay = ActionTracker._reverbLayout(rv, sampleRate);
        const lp = () => { const f = { fb0: 1, fb1: 0, fb2: 0, fa1: 0, fa2: 0, fx1: 0, fx2: 0, fy1: 0, fy2: 0 }; biquad(f, "lowpass", rv.damp, -3.01, 0); return f; };
        const side = (S, fbs) => ({
            combs: S.combs.map((D, i) => ({ b: new Float32Array(D), i: 0, fb: fbs[i], f: lp() })),
            aps: S.aps.map((D) => ({ b: new Float32Array(D), i: 0 }))
        });
        return { lay, L: side(lay.L, lay.fbL), R: side(lay.R, lay.fbR), pre: lay.pre ? { b: new Float32Array(lay.pre), i: 0 } : null };
    }
    function revSide(S, x) {
        let s = 0;
        for (const c of S.combs) {
            const out = c.b[c.i];
            c.b[c.i] = x + c.fb * bqStep(c.f, out);
            if (++c.i >= c.b.length) c.i = 0;
            s += out;
        }
        for (const a of S.aps) {
            const bo = a.b[a.i];
            a.b[a.i] = s + 0.5 * bo;
            if (++a.i >= a.b.length) a.i = 0;
            s = bo - s;
        }
        return s;
    }
    function runTrkReverb(r, inL, inR, TL, TR, hg, r0, r1) {
        const { inGain, wet, w1, w2 } = r.lay, P = r.pre;
        for (let i = r0; i < r1; i++) {
            let x = (inL[i] + inR[i]) * 0.5 * inGain;
            if (P) { const y = P.b[P.i]; P.b[P.i] = x; if (++P.i >= P.b.length) P.i = 0; x = y; }
            const l = revSide(r.L, x), rr = revSide(r.R, x);
            TL[i] += (w1 * l + w2 * rr) * wet * hg[i];
            TR[i] += (w1 * rr + w2 * l) * wet * hg[i];
        }
    }

    // Channel inserts (chorus / flanger / phaser): node engine's _makeNodeInserts, per sample.
    function makeChain(cfg, t0) {
        const specs = ActionTracker._insertSpecs(cfg) || [], eq = ActionTracker._eqSpec(cfg.eq), comp = ActionTracker._compSpec(cfg.comp);
        const duck = ActionTracker._duckSpec(cfg.duck);
        if (!specs.length && !eq && !comp && !duck) return null;
        const bq = (b) => { const f = { fb0: 1, fb1: 0, fb2: 0, fa1: 0, fa2: 0, fx1: 0, fx2: 0, fy1: 0, fy2: 0 }; biquad(f, b.type, b.f, b.Q, b.gain); return f; };
        return {
            t0, L: new Float32Array(128), R: new Float32Array(128),
            eq: eq ? eq.map((b) => [bq(b), bq(b)]) : null,
            comp: comp ? { ...comp, env: 0, aA: Math.exp(-1 / (comp.attack * sampleRate)), aR: Math.exp(-1 / (comp.release * sampleRate)) } : null,
            duck: duck ? { g: 1, ev: [] } : null,
            fx: specs.map((s) => s.kind === "amp"
                ? { s, g: 1 / Math.sqrt(s.k), gT: 1 / Math.sqrt(s.k), gK: Math.exp(-1 / (0.3 * sampleRate)),
                    pre: [0, 1].map(() => s.pre.map(bq)), cab: [0, 1].map(() => s.cab.map(bq)),
                    prev: [0, 0], ix: [0, 0], iy: [0, 0], ia: Math.exp(-2 * Math.PI * s.inter / (4 * sampleRate)) }
                : s.kind === "ott"
                ? { s, mk: 0.3 * (1 - 1 / s.down) * -s.thr, env: [0, 0, 0], aA: Math.exp(-1 / (s.attack * sampleRate)), aR: Math.exp(-1 / (s.release * sampleRate)),
                    sides: [0, 1].map(() => { const ch = (type, f) => [0, 1].map(() => bq({ type, f, Q: -3.0103 })); return { lp: ch("lowpass", s.lo), rs: ch("highpass", s.lo), mp: ch("lowpass", s.hi), hp: ch("highpass", s.hi) }; }) }
                : s.kind === "mod"
                ? { s, buf: [new Float32Array(Math.ceil(0.2 * sampleRate)), new Float32Array(Math.ceil(0.2 * sampleRate))], w: 0 }
                : { s, ap: [0, 1].map(() => Array.from({ length: s.stages }, () => ({ fb0: 1, fb1: 0, fb2: 0, fa1: 0, fa2: 0, fx1: 0, fx2: 0, fy1: 0, fy2: 0 }))), cur: [-1, -1] })
        };
    }
    function runInserts(ins, TL, TR, hg, r0, r1, blockStart) {
        const sr = sampleRate;
        for (let i = r0; i < r1; i++) {
            const t = (blockStart + i) / sr - ins.t0;
            let l = ins.L[i], r = ins.R[i];
            for (const f of ins.fx) {
                const s = f.s;
                if (s.kind === "amp") {                    // guitar amp: pre -> preamp -> power amp (4x oversampled) -> cabinet
                    f.g = f.gT + (f.g - f.gT) * f.gK;           // the output level _ampAuto asks for, smoothed
                    const io = [l, r];
                    for (let side = 0; side < 2; side++) {
                        let x = io[side];
                        for (const q of f.pre[side]) x = bqStep(q, x);
                        // 4x: four points from the last sample to this one, each through both stages
                        // (with the one-pole low cut between them), averaged back down
                        const p = f.prev[side];
                        let acc = 0, ix = f.ix[side], iy = f.iy[side];
                        for (let k = 1; k <= 4; k++) {
                            const u = ActionTracker._ampShape(p + (x - p) * k * 0.25, s.k, s.bias);
                            iy = f.ia * (iy + u - ix); ix = u;
                            acc += ActionTracker._ampShape2(iy, s.k2);
                        }
                        f.ix[side] = ix; f.iy[side] = iy; f.prev[side] = x;
                        let y = acc * 0.25;
                        for (const q of f.cab[side]) y = bqStep(q, y);
                        io[side] = io[side] * (1 - s.mix) + y * f.g * s.level * s.mix;
                    }
                    l = io[0]; r = io[1];
                    continue;
                }
                if (s.kind === "ott") {                    // three bands, each lifted when quiet and squashed when loud
                    const xs = [l, r], B = [null, null];
                    for (let side = 0; side < 2; side++) {
                        const x = xs[side], st = f.sides[side];
                        const lo = bqStep(st.lp[1], bqStep(st.lp[0], x)), rest = bqStep(st.rs[1], bqStep(st.rs[0], x));
                        B[side] = [lo, bqStep(st.mp[1], bqStep(st.mp[0], rest)), bqStep(st.hp[1], bqStep(st.hp[0], rest))];
                    }
                    let wl = 0, wr = 0;
                    for (let k = 0; k < 3; k++) {
                        const pk = Math.max(Math.abs(B[0][k]), Math.abs(B[1][k]));
                        f.env[k] = pk > f.env[k] ? f.aA * f.env[k] + (1 - f.aA) * pk : f.aR * f.env[k] + (1 - f.aR) * pk;
                        const lv = 20 * Math.log10(f.env[k] + 1e-9);
                        let gdb = 0;
                        if (lv > s.thr) gdb = (1 / s.down - 1) * (lv - s.thr);
                        else if (lv > s.gate) gdb = Math.min(s.maxUp, (1 - 1 / s.up) * (s.thr - lv));
                        const gg = Math.pow(10, (gdb + s.out + f.mk) / 20);
                        wl += B[0][k] * gg; wr += B[1][k] * gg;
                    }
                    l = l * (1 - s.mix) + wl * s.mix; r = r * (1 - s.mix) + wr * s.mix;
                    continue;
                }
                const ph = TWO_PI * s.rate * (t < 0 ? 0 : t), lfo = [Math.sin(ph), Math.cos(ph)];
                const io = [l, r];
                for (let side = 0; side < 2; side++) {
                    const x = io[side];
                    let y;
                    if (s.kind === "mod") {
                        const B = f.buf[side], N = B.length;
                        B[f.w] = x;
                        const dly = (s.delay + s.depth * lfo[side]) * sr;
                        let rp = f.w - dly;
                        while (rp < 0) rp += N;
                        if (rp >= N) rp -= N;          // a hair below zero + N rounds to N: wrap, or B[N] is undefined (NaN)
                        const k = rp | 0, fr = rp - k, k1 = k + 1 < N ? k + 1 : 0;
                        y = B[k] + (B[k1] - B[k]) * fr;
                    } else {
                        const fc = Math.max(20, s.center + s.depth * lfo[side]);
                        const st = f.ap[side];
                        if (((blockStart + i) & 7) === 0 || f.cur[side] < 0) {
                            f.cur[side] = fc;
                            biquadCoef(st[0], "allpass", fc, s.Q, 0);
                            for (let k = 1; k < st.length; k++) { st[k].fb0 = st[0].fb0; st[k].fb1 = st[0].fb1; st[k].fb2 = st[0].fb2; st[k].fa1 = st[0].fa1; st[k].fa2 = st[0].fa2; }
                        }
                        y = x;
                        for (const q of st) y = bqStep(q, y);
                    }
                    io[side] = x * (1 - s.mix) + y * s.mix;
                }
                for (const ff of ins.fx) if (ff.s.kind === "mod" && ff === f) ff.w = ff.w + 1 >= ff.buf[0].length ? 0 : ff.w + 1;
                l = io[0]; r = io[1];
            }
            if (ins.eq) for (const [fl, fr] of ins.eq) { l = bqStep(fl, l); r = bqStep(fr, r); }
            if (ins.comp) {
                const k = ins.comp, lv = 20 * Math.log10(Math.max(Math.abs(l), Math.abs(r)) + 1e-9), over = lv - k.threshold;
                let gr = 0;                                                    // gain change wanted (dB, <= 0)
                if (2 * over > k.knee) gr = (1 / k.ratio - 1) * over;
                else if (2 * over > -k.knee && k.knee > 0) gr = ((1 / k.ratio - 1) * (over + k.knee / 2) ** 2) / (2 * k.knee);
                k.env = gr < k.env ? k.aA * k.env + (1 - k.aA) * gr : k.aR * k.env + (1 - k.aR) * gr;
                const g = Math.pow(10, (k.env + k.makeup) / 20);
                l *= g; r *= g;
            }
            if (ins.duck) {
                const d = ins.duck, now = (blockStart + i) / sr;
                while (d.ev.length > 1 && d.ev[1].T <= now) d.ev.shift();
                const e = d.ev[0];
                if (e && e.T <= now) d.g = e.target + (d.g - e.target) * e.k;
                l *= d.g; r *= d.g;
            }
            // the lane fader sits last (after the compressor and ducking), like a mixer fader
            if (ins.faderT !== undefined) { ins.fader = ins.faderT + ((ins.fader ?? 1) - ins.faderT) * BUS_K; l *= ins.fader; r *= ins.fader; }
            TL[i] += l * hg[i];
            TR[i] += r * hg[i];
        }
    }

    // Brick-wall limiter on one playback's output: 3 ms look-ahead, the gain drops ahead of
    // a peak and recovers over `release`; a final clip guards the ceiling.
    function makeLimiter(spec) {
        const la = Math.max(8, Math.round(0.003 * sampleRate));
        return { c: Math.pow(10, spec.ceiling / 20), la, bL: new Float32Array(la), bR: new Float32Array(la), req: new Float32Array(la).fill(1), w: 0, g: 1,     // req: 1 = "no reduction needed"
                 aA: Math.exp(-1 / (la / 3)), aR: Math.exp(-1 / (spec.release * sampleRate)), L: new Float32Array(128), R: new Float32Array(128) };
    }
    function runLimiter(m, TL, TR, r0, r1) {
        for (let i = r0; i < r1; i++) {
            const l = m.L[i], r = m.R[i], pk = Math.max(Math.abs(l), Math.abs(r));
            m.req[m.w] = pk > m.c ? m.c / pk : 1;
            let need = 1;
            for (let k = 0; k < m.la; k++) if (m.req[k] < need) need = m.req[k];
            m.g = need < m.g ? m.aA * m.g + (1 - m.aA) * need : m.aR * m.g + (1 - m.aR) * need;
            const ol = m.bL[m.w], or = m.bR[m.w];
            m.bL[m.w] = l; m.bR[m.w] = r;
            if (++m.w >= m.la) m.w = 0;
            TL[i] += Math.max(-m.c, Math.min(m.c, ol * m.g));
            TR[i] += Math.max(-m.c, Math.min(m.c, or * m.g));
        }
    }

    const HAS_TRACKER = typeof ActionTracker !== "undefined";
    const PULSE = new Map();
    const TABLES = new Map();
    const BUS_K = Math.exp(-1 / (0.004 * sampleRate));               // mute/solo bus: setTargetAtTime 4 ms
    const WTracker = HAS_TRACKER ? class extends ActionTracker {
        constructor(engine) {
            super({ createGain: () => ({ gain: { value: 1 }, connect() {} }) }, null);
            const E = engine;
            this.engine = E;
            this.context = { get currentTime() { return E.clockFrame / sampleRate; } };
            this.soundFont = null;
            this.handles = new Map();     // hid -> handle (playing or paused)
            this.live = new Set();        // handles that still have sound (fading included)
        }

        frameOf(time) { return Math.max(this.engine.clockFrame, Math.ceil(time * sampleRate - 1e-6)); }

        // ---- transport (messages from the main thread) ----
        msg(m) {
            if (m.op === "play") return this.play(m);
            if (m.op === "sf") {
                this.soundFont = m.value ? { synth: true } : null;
                for (const h of this.handles.values()) if (h.isPlaying) this._allocSf2Channels(h._channels, h._song);
                return;
            }
            const h = this.handles.get(m.hid);
            if (!h) return;
            const now = this.context.currentTime;
            switch (m.op) {
                case "stop":
                case "pause": {
                    if (!h.isPlaying && !h.isPaused) return;
                    if (m.op === "pause" && (!h.isPlaying || h.isPaused)) return;
                    this._sf2ReleaseAll(h);
                    h._channels.forEach((c) => {
                        if (c.voice && !c.voice.sf2) this._stopVoice(c.voice, now, 0.03);
                        c.voice = null;
                        this._stopBackground(c, now, 0.03);
                    });
                    this._target(h, 0, now, 0.02);
                    if (m.op === "stop") { h.isPlaying = false; h.isPaused = false; this.handles.delete(h.hid); }
                    else h.isPaused = true;
                    break;
                }
                case "resume":
                    if (!h.isPaused) return;
                    h.isPaused = false;
                    this._target(h, h._volume, now, 0.02);
                    h._nextTime = now + 0.06;
                    h._state.tick = 0;
                    break;
                case "volume": this._target(h, Math.max(0, Math.min(1, m.value)), now, 0.02); break;
                case "mute": if (h._channels[m.i]) h._channels[m.i].muted = !!m.value; this._sync(h); break;
                case "solo": if (h._channels[m.i]) h._channels[m.i].solo = !!m.value; this._sync(h); break;
                case "fader": if (h._channels[m.i]) h._channels[m.i].fader = Math.max(0, +m.value || 0); this._sync(h); break;
            }
        }

        play(m) {
            const E = this.engine, tracker = this;
            if (m.strLevels) {                          // string levels measured on the main thread
                const lv = ActionTracker._strLevel || (ActionTracker._strLevel = new Map());
                for (const k in m.strLevels) lv.set(k, m.strLevels[k]);
            }
            const song = this._normalize(m.song);
            const opts = m.opts || {};
            const volume = opts.volume ?? 1;
            const songLoop = opts.loop === undefined ? song.loop : opts.loop;
            const hid = m.hid;
            const h = {
                hid, isPlaying: true, isPaused: false, _volume: volume,
                _state: this._initState(song, opts), _song: song,
                _channels: song.channels.map((cfg) => this._newChannelState(cfg)),
                // Rows are reported to the main thread as they play (position / onRow).
                _posQueue: { push: (q) => E.port.postMessage({ t: "trkRow", hid, order: q.order, row: q.row, pattern: q.pattern, time: q.time, td: q.td }) },
                onRow: null,
                g: volume, gT: volume, gK: 0, pend: null, hg: new Float32Array(128),
                sfL: new Float32Array(128), sfR: new Float32Array(128),     // SoundFont notes (lanes without a mix chain)
                _nextTime: Math.max(m.at || 0, this.context.currentTime)
            };
            h._channels.forEach((c) => {
                c.bus = { g: 1, gT: 1, arr: new Float32Array(128) };
                c.dest = c.bus;
                c.handle = h;
                c.idx = h._channels.indexOf(c);
                c.ins = makeChain(c.cfg, h._nextTime);
                const ampFx = c.ins && c.ins.fx.find((f) => f.s.kind === "amp");
                if (ampFx) { c.ampSpec = ampFx.s; c.ampFx = ampFx; }
                c.duck = ActionTracker._duckSpec(c.cfg.duck);
            });
            h._duckers = h._channels.filter((c) => c.duck);
            const lim = ActionTracker._limiterSpec(song.limiter);
            h._lim = lim ? makeLimiter(lim) : null;
            if (song.reverb) {                      // the reverb, fed by sends into rL / rR
                h._rev = makeTrkReverb(song.reverb);
                h.rL = new Float32Array(128);
                h.rR = new Float32Array(128);
            }
            if (song.delay) {                       // the echo, fed by sends into dL / dR
                h._delay = makeDelay(song.delay);
                h.dL = new Float32Array(128);
                h.dR = new Float32Array(128);
            }
            if (song.delay2) {                      // the second echo, fed into dL2 / dR2
                h._delay2 = makeDelay(song.delay2);
                h.dL2 = new Float32Array(128);
                h.dR2 = new Float32Array(128);
            }
            h._endOfOrder = () => {
                const st = h._state;
                if (songLoop !== false && songLoop !== null && songLoop !== undefined) {
                    st.orderIndex = typeof songLoop === "number" ? Math.max(0, Math.min(songLoop, song.order.length - 1)) : 0;
                    st.row = 0;
                    st.loopStart = {};
                    st.loopCount = {};
                } else h._finish();
            };
            h._finish = () => {
                const endTime = h._nextTime;
                h._channels.forEach((c) => {
                    if (c.voice && c.voice.sf2) tracker._sf2NoteOff(c, endTime);
                    else if (c.voice) tracker._stopVoice(c.voice, endTime, 0.15);
                    c.voice = null;
                    tracker._stopBackground(c, endTime, 0.15);
                });
                h.isPlaying = false;
                tracker._target(h, 0, endTime + 0.4 + tracker._delayTail(song), 0.1);   // let the echo ring out
                tracker.handles.delete(hid);
                E.port.postMessage({ t: "trkEnd", hid, endTime });
            };
            this.handles.set(hid, h);
            this.live.add(h);
            this._allocSf2Channels(h._channels, song);
            this._sync(h);
        }

        _setDelayTime(h) {
            [[h._delay, 1], [h._delay2, 2]].forEach(([d, which]) => {
                if (!d) return;
                d.target = this._delaySeconds(h._song, h._state, which) * sampleRate;
                if (!d.timed) { d.frames = d.target; d.timed = true; }
            });
        }

        // New block: clear the echo inputs the sends add into.
        beginBlock() {
            for (const h of this.live) {
                if (h._delay) { h.dL.fill(0); h.dR.fill(0); }
                if (h._delay2) { h.dL2.fill(0); h.dR2.fill(0); }
                if (h._rev) { h.rL.fill(0); h.rR.fill(0); }
                for (const c of h._channels) if (c.ins) { c.ins.L.fill(0); c.ins.R.fill(0); }
                h.sfL.fill(0); h.sfR.fill(0);
                if (h._lim) { h._lim.L.fill(0); h._lim.R.fill(0); }
            }
        }

        // GainNode.setTargetAtTime on the handle gain (one pending event, like the node path uses).
        _target(h, value, at, tau) {
            const k = Math.exp(-1 / (Math.max(1e-4, tau) * sampleRate));
            if (at <= this.context.currentTime + 1e-9) { h.gT = value; h.gK = k; h.pend = null; }
            else h.pend = { F: Math.ceil(at * sampleRate), target: value, k };
        }

        _sync(h) {
            const anySolo = h._channels.some((ch) => ch.solo);
            h._channels.forEach((ch) => {
                const audible = !ch.muted && (!anySolo || ch.solo);
                const fader = ch.fader ?? 1;          // the lane fader (setFader, live only); 1 = as written
                if (ch.sf2) {
                    const shared = h._channels.filter((o) => o.sf2 && o.sf2.ch === ch.sf2.ch);
                    const open = shared.some((o) => !o.muted && (!anySolo || o.solo));
                    this.engine.midi({ op: "gain", ch: ch.sf2.ch, value: open ? (ch.sf2.level ?? 1) * (ch.ins ? 1 : fader) : 0 }, this.engine.clockFrame);
                }
                // a lane can play samples AND synth notes: gate its synth bus too (not only when it has no samples)
                // a lane with a mix chain takes its fader after the chain; a plain lane takes it on its bus
                if (ch.ins) ch.ins.faderT = fader;
                if (ch.bus) ch.bus.gT = audible ? (ch.ins ? 1 : fader) : 0;
            });
        }

        // ---- clock: called by process() ----
        nextFrame(blockStart, r0, n) {
            let next = n;
            for (const h of this.handles.values()) {
                if (!h.isPlaying || h.isPaused) continue;
                const f = Math.ceil(h._nextTime * sampleRate - 1e-6) - blockStart;
                if (f < next) next = f;
            }
            return Math.max(r0, next);
        }

        runTicks(frame) {
            for (const h of this.handles.values()) {
                let guard = 0;
                while (h.isPlaying && !h.isPaused && Math.ceil(h._nextTime * sampleRate - 1e-6) <= frame && guard++ < 64) {
                    this._processTick(h, h._nextTime);
                    this._advanceTick(h);
                }
            }
        }

        prune() {
            if (!this.live.size) return;
            for (const h of this.live) {
                if (h.isPlaying || h.isPaused) continue;
                if (this.engine.tvoices.some((v) => v.handle === h)) continue;
                if ((h._delay || h._delay2 || h._rev) && (h.g > 1e-5 || h.pend)) continue;   // echo / reverb still ringing
                for (const c of this.engine.channels) if (c.sendH === h) c.sendH = null;
                this.live.delete(h);
            }
        }

        // Handle gain + channel bus gain curves for frames [r0, r1), then the voices.
        render(TL, TR, r0, r1, blockStart) {
            for (const h of this.live) {
                const hg = h.hg;
                for (let i = r0; i < r1; i++) {
                    if (h.pend && blockStart + i >= h.pend.F) { h.gT = h.pend.target; h.gK = h.pend.k; h.pend = null; }
                    h.g = h.gT + (h.g - h.gT) * h.gK;
                    hg[i] = h.g;
                }
                for (const c of h._channels) {
                    const b = c.bus, arr = b.arr;
                    for (let i = r0; i < r1; i++) { b.g = b.gT + (b.g - b.gT) * BUS_K; arr[i] = b.g; }
                }
            }
            const list = this.engine.tvoices;
            for (let k = list.length - 1; k >= 0; k--) {
                const v = list[k];
                const lm = v.handle._lim;
                this.renderVoice(v, lm ? lm.L : TL, lm ? lm.R : TR, r0, r1, blockStart);
                if (!v.active) { list[k] = list[list.length - 1]; list.pop(); }
            }
            for (const h of this.live) {
                const OL = h._lim ? h._lim.L : TL, OR = h._lim ? h._lim.R : TR;
                const sL = h.sfL, sR = h.sfR, hg = h.hg;
                for (let i = r0; i < r1; i++) { OL[i] += sL[i] * hg[i]; OR[i] += sR[i] * hg[i]; }
                for (const c of h._channels) if (c.ins) runInserts(c.ins, OL, OR, h.hg, r0, r1, blockStart);
                if (h._delay) runDelay(h._delay, h.dL, h.dR, OL, OR, h.hg, r0, r1);
                if (h._delay2) runDelay(h._delay2, h.dL2, h.dR2, OL, OR, h.hg, r0, r1);
                if (h._rev) runTrkReverb(h._rev, h.rL, h.rR, OL, OR, h.hg, r0, r1);
                if (h._lim) runLimiter(h._lim, TL, TR, r0, r1);
            }
        }

        // ---- synth voices ----
        pulseTable(duty, freq) {
            const octave = Math.max(0, Math.floor(Math.log2(Math.max(freq, 20) / 20)));
            const key = duty.toFixed(3) + ":" + octave;
            let t = PULSE.get(key);
            if (t) return t;
            const topFreq = 20 * Math.pow(2, octave + 1);
            const n = Math.max(2, Math.min(48, Math.floor(sampleRate / 2 / topFreq)));
            const a = new Float64Array(n + 1), b = new Float64Array(n + 1);
            for (let k = 1; k <= n; k++) {
                a[k] = (2 * Math.sin(2 * Math.PI * k * duty)) / (Math.PI * k);
                b[k] = (2 * (1 - Math.cos(2 * Math.PI * k * duty))) / (Math.PI * k);
            }
            t = periodicTable(a, b);
            PULSE.set(key, t);
            return t;
        }

        // Wavetable frames, band-limited for this pitch and cached per frame and harmonic count.
        tableTables(info, freq) {
            const nh = ActionTracker._tableHarmonics(freq, sampleRate);
            return info.frames.map((fr) => {
                const key = fr.id + ":" + nh;
                let t = TABLES.get(key);
                if (!t) { const c = ActionTracker._tableCoefs(fr, nh); t = periodicTable(c.a, c.b); TABLES.set(key, t); }
                return t;
            });
        }

        // Layer envelopes are computed per sample in renderVoice: nothing to schedule.
        _layerRelease() {}

        _createVoice(c, inst, freq, time) {
            const layers = ActionTracker._layerSources(inst);
            const wave = inst.wave || "sine";
            const isNoise = layers ? layers.every((l) => l.noise) : wave === "noise";
            const voices = layers ? layers.length : isNoise || wave === "string" || wave === "piano" ? 1 : Math.max(1, inst.unison?.voices || 1);
            const detune = inst.unison?.detune || 0;
            const peak = (inst.gain ?? 0.5) * (c.cfg.gain ?? 1) / (layers ? 1 : Math.sqrt(voices));
            time = Math.max(time, this.context.currentTime);
            const spreadAmt = !layers && !isNoise && voices > 1 ? Math.max(0, Math.min(1, inst.unison?.spread || 0)) : 0;
            const srcs = [];
            // Layered: each source carries its own wave (lo: 0 sine, 1-3 tables, 4 noise,
            // 5 pulse table), pitch ratio and level.
            if (layers) for (const L of layers) {
                const mul = Math.pow(2, L.cents / 1200), x = ((L.pan + 1) / 2) * (Math.PI / 2);
                const lo = L.noise ? 4 : L.wave === "pulse" ? 5 : L.wave === "table" ? 7 : OSC[L.wave === "saw" ? "sawtooth" : L.wave] ?? 0;
                srcs.push({ det: mul, det0: mul, ph: 0, pl: Math.cos(x), pr: Math.sin(x), lo, lvl: L.level, env: L.env, npos: Math.random() * (this.engine.noise.length - 1),
                            tbls: lo === 7 ? this.tableTables(L.tinfo, freq * mul) : null, morph: lo === 7 ? L.tinfo.morph : null,
                            tbl: lo === 5 ? this.pulseTable(L.duty, freq * mul) : null, duty: L.duty, ntab: L.noise ? this._noiseTable(L.color) : null });
            }
            if (!layers) for (let i = 0; i < voices; i++) {
                const cents = voices > 1 ? (i / (voices - 1) - 0.5) * 2 * detune : 0;
                const sp = spreadAmt > 0 ? spreadAmt * ((i / (voices - 1)) * 2 - 1) : 0;
                const x = ((sp + 1) / 2) * (Math.PI / 2);
                srcs.push({ det: Math.pow(2, cents / 1200), det0: Math.pow(2, cents / 1200), pos: voices > 1 ? (i / (voices - 1) - 0.5) * 2 : 0, ph: 0, pl: Math.cos(x), pr: Math.sin(x) });
            }
            let osc = 0, table = null, tinfo = null;
            if (isNoise) osc = 4;
            else if (wave === "pulse") { osc = 5; table = this.pulseTable(inst.duty ?? 0.5, freq); }
            else if (wave === "table") { osc = 7; tinfo = ActionTracker._tableInfo(inst); }
            else if (wave === "string" || wave === "piano" || wave === "sample") osc = 6;          // plucked string: a precomputed note, played back
            else osc = OSC[wave === "saw" ? "sawtooth" : wave] ?? 0;

            let fl = null, fr = null, filterEnv = null, base = 0;
            const ftype = inst.filter?.type || "lowpass";
            const fQ = inst.filter?.Q ?? inst.filterEnv?.Q ?? 1;
            if (inst.filter || inst.filterEnv || inst.filterLfo || inst.filterMorph) {
                base = ActionTracker._velCutoff(inst, c, inst.filter?.frequency ?? 1000);
                fl = { fb0: 1, fb1: 0, fb2: 0, fa1: 0, fa2: 0, fx1: 0, fx2: 0, fy1: 0, fy2: 0 };
                biquad(fl, ftype, base, fQ, 0);
                fr = { ...fl };
                if (inst.filterEnv) {
                    filterEnv = {
                        base,
                        amount: inst.filterEnv.amount ?? 2000,
                        adsr: inst.filterEnv.adsr || [0.01, 0.1, 0.5],
                        release: (inst.filterEnv.adsr || [])[3] ?? 0.1
                    };
                }
            }
            const [a = 0.01, d = 0.1, s = 0.6, r = 0.08] = inst.adsr || [];
            const v = {
                active: true, owner: c, handle: c.handle,
                startF: Math.ceil(time * sampleRate - 1e-6), stopF: -1,
                osc, table, tbls: tinfo ? this.tableTables(tinfo, freq) : null, morph: tinfo ? tinfo.morph : null, srcs, stereo: layers ? layers.some((l) => l.pan) : spreadAmt > 0, npos: 0, layers: !!layers,
                drive: inst.drive ? { curve: this._driveCurve(inst.drive, inst.driveType), L: makeOS(), R: makeOS() } : null,
                pdrive: inst.postDrive ? { curve: this._driveCurve(inst.postDrive, inst.postDriveType || "hard"), L: makeOS(), R: makeOS() } : null,
                band: inst.bandDrive ? (() => {
                    const bd = inst.bandDrive, [f1, f2] = bd.split || [200, 2000];
                    const mk = () => { const lo = {}, hi = {}; biquad(lo, "lowpass", f1, -3.01, 0); biquad(hi, "lowpass", f2, -3.01, 0); return { lo, hi, mOS: makeOS(), hOS: makeOS() }; };
                    return { low: bd.low ?? 1, midC: bd.mid ? this._driveCurve(bd.mid, bd.type || "soft") : null, highC: bd.high ? this._driveCurve(bd.high, bd.type || "soft") : null, st: [mk(), mk()] };
                })() : null,
                crush: inst.crush ? { hold: Math.max(1, sampleRate / (inst.crush.rate || sampleRate)), lv: Math.pow(2, Math.max(1, inst.crush.bits ?? 16) - 1), mix: inst.crush.mix ?? 1, c: 1e9, a: 0, b: 0 } : null,
                dWob: inst.driveLfo ? (inst.postDrive ? 2 : inst.drive ? 1 : 0) : 0, dR: { T: time, dt: 0, from: 1, to: 1 },
                ntab: isNoise && !layers ? this._noiseTable(inst.color) : null,
                cutBase: base, filterLfo: ActionTracker._lfoSpec(inst.filterLfo), lfoSt: { ph: 0 },
                formant: null, fmtSt: { ph: 0 },
                pwm: (() => { const p = ActionTracker._pwmSpec(inst); return p ? { ...p, duty: inst.duty ?? 0.5, t0: time } : null; })(),
                fl, fr, ftype, fQ, cutCur: base, ovl: inst.filterMorph ? null : ActionTracker._overloadSpec(inst.filter),
                fR: { T: time, dt: 0, from: freq, to: freq },
                gR: { T: time, dt: 0, from: 0, to: 0 },
                cR: fl ? { T: time, dt: 0, from: base, to: base } : null,
                pan: c.pan,
                send: c.handle && c.handle._delay ? this._sendFor(c, inst) : 0,
                send2: c.handle && c.handle._delay2 ? this._sendFor(c, inst, 2) : 0,
                rsend: c.handle && c.handle._rev ? this._sendFor(c, inst, "rev") : 0,
                // fields the shared tracker logic reads and writes
                filter: !!fl, filterEnv, inst, isNoise, peak,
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
            // FM: a sine modulator per carrier (src.mph), depth ramp fmR in Hz.
            v.fm = !isNoise ? ActionTracker._fmSpec(inst.fm) : null;
            if (v.fm) {
                const dev0 = ActionTracker._fmDepth(v.fm, freq, 0, -1);
                v.fmR = { T: time, dt: 0, from: dev0, to: dev0 };
                for (const s of srcs) s.mph = 0;
            }
            // Formant: three band-passes per side, coefficients follow fmR ramps.
            const formant = ActionTracker._formantSpec(inst.formant);
            if (formant) {
                const f0 = ActionTracker._formantFreqs(formant, 0);
                v.formant = formant;
                v.fmtB = formant.from.map(([, bw, lvl], i) => {
                    const L = { fb0: 1, fb1: 0, fb2: 0, fa1: 0, fa2: 0, fx1: 0, fx2: 0, fy1: 0, fy2: 0 };
                    biquad(L, "bandpass", f0[i], f0[i] / bw, 0);
                    return { L, R: { ...L }, bw, g: lvl * ActionTracker.FORMANT_GAIN * formant.mix, cur: f0[i], r: { T: time, dt: 0, from: f0[i], to: f0[i] } };
                });
                v.fmtDry = 1 - formant.mix;
            }
            if (osc === 6 && wave === "sample") {
                const sm = ActionTracker._sampleSpec(inst), d = sm.data;
                v.ks = { data: d, made: d.length, len: d.length, fill() {}, loop: sm.loop };
                v.ksF0 = sm.rootHz * sampleRate / sm.sr; v.kpos = sm.start * sm.sr;
            } else if (osc === 6) {
                const spec = ActionTracker._stringSpec(inst);
                v.ks = ActionTracker._stringGen(freq, sampleRate, spec, ActionTracker._strokeUp(spec, c), c.vol ?? 1, ActionTracker._stringTake(spec, c), false, !!c.pedal, !!c.softPedal);
                v.ksF0 = freq; v.kpos = 0;
            }
            this.engine.tvoices.push(v);
            return v;
        }

        _stopVoice(voice, time, quick) {
            if (!voice || voice.stopped) return;
            voice.stopped = true;
            const at = Math.max(time, this.context.currentTime);
            const r = Math.max(0.005, quick ?? 0.02);
            // cancelScheduledValues(at) drops a ramp that ends at `at`: that tick then holds
            // its start value. Then setValueAtTime(lastGain, at) and a ramp to 0.
            const g = voice.gR;
            const pre = g.dt > 0 && g.T < at && g.T + g.dt >= at - 1e-9 ? g.from : rampAt(g, at);
            voice.gR = { T: at, dt: r, from: voice.lastGain ?? 0, to: 0, pre };
            voice.stopF = Math.ceil((at + r + 0.02) * sampleRate - 1e-6);
        }

        _rampFreq(v, from, to, time, dt) { v.fR = { T: time, dt, from, to }; }
        _rampGain(v, from, to, time, dt, knee) {
            v.gR = knee ? { T: time, dt, from, to, kT: knee.T, kv: knee.v, k2T: knee.T2, k2v: knee.v2 } : { T: time, dt, from, to };
        }
        _setPan(v, pan) { v.pan = pan; }
        _rampCutoff(v, from, to, time, dt) { v.cR = { T: time, dt, from, to }; }
        _rampFm(v, from, to, modFreq, time, dt) { v.fmR = { T: time, dt, from, to }; }
        _rampDrive(v, from, to, time, dt) { v.dR = { T: time, dt, from, to }; }
        _rampDetune(v, from, to, time, dt, drift) {
            v.srcs.forEach((s, j) => {
                if (s.det0 === undefined || (s.pos === undefined && !drift)) return;
                const d = drift ? ActionTracker._driftCents(drift, v.start, j, time + dt - v.start) : 0;
                s.det = s.det0 * Math.pow(2, ((s.pos || 0) * to + d) / 1200);
            });
        }
        _setFilterMorph(v, u, time, dt) { if (v.fl) { v.mw = ActionTracker._morphW(u); if (!v.fl2) this._morphInit(v); } }
        _morphInit(v) {
            const mk = (type) => { const f = { fb0: 1, fb1: 0, fb2: 0, fa1: 0, fa2: 0, fx1: 0, fx2: 0, fy1: 0, fy2: 0 }; biquad(f, type, v.cutCur > 0 ? v.cutCur : v.cutBase, v.fQ, 0); return f; };
            v.fl2 = mk("bandpass"); v.fr2 = mk("bandpass"); v.fl3 = mk("highpass"); v.fr3 = mk("highpass"); v.ftype = "lowpass"; v.cutCur = -1;
        }
        _rampQ(v, from, to, time, dt) { if (!v.fl) return; v.fQ = to; v.cutCur = -1; }     // the coefficients follow at the next block
        // Send automation: multipliers the channel's voices read per block.
        _autoSends(c, A) {
            if (A.send !== undefined) c.autoSend = Math.max(0, A.send);
            if (A.reverb !== undefined) c.autoRev = Math.max(0, A.reverb);
        }

        // Duck: setTargetAtTime-style events, like the node engine's duck GainNode.
        _duckRamp(t, floor, d, time) {
            const ev = t.ins.duck.ev.filter((e) => e.T < time);
            const k = (tau) => Math.exp(-1 / (tau * sampleRate));
            ev.push({ T: time, target: floor, k: k(d.attack / 3) }, { T: time + d.attack + d.hold, target: 1, k: k(d.release / 3) });
            t.ins.duck.ev = ev;
        }
        _rampFormant(v, from, to, time, dt) { v.fmtB.forEach((b, i) => { b.r = { T: time, dt, from: from[i], to: to[i] }; }); }

        // Coloured noise tables (same length as the engine's white one), built once.
        _noiseTable(color) {
            if (color !== "pink" && color !== "brown" && color !== "nes" && color !== "nes-short") return null;
            this._noiseTabs = this._noiseTabs || {};
            if (!this._noiseTabs[color]) {
                const t = new Float32Array(this.engine.noise.length);
                for (let i = 0; i < t.length; i++) t[i] = Math.random() * 2 - 1;
                this._noiseTabs[color] = ActionTracker._colorNoise(t, color);
            }
            return this._noiseTabs[color];
        }

        renderVoice(v, TL, TR, r0, r1, blockStart) {
            const E = this.engine, sr = sampleRate, nyq = sr / 2;
            const start = Math.max(r0, v.startF - blockStart);
            if (start >= r1) return;
            const srcs = v.srcs, ns = srcs.length, stereo = v.stereo;
            const hg = v.handle.hg, bg = v.owner.bus.arr;
            const own = v.owner, send = v.send * (own.autoSend ?? 1), dL = v.handle.dL, dR = v.handle.dR;
            const send2 = v.send2, dL2 = v.handle.dL2, dR2 = v.handle.dR2;
            const rsend = v.rsend * (own.autoRev ?? 1), rL = v.handle.rL, rR = v.handle.rR, ins = v.owner.ins;
            // StereoPannerNode: equal-power for a mono input; a stereo input folds one side in.
            const p = Math.max(-1, Math.min(1, v.pan));
            const x = !stereo ? ((p + 1) / 2) * (Math.PI / 2) : p <= 0 ? ((p + 1) * Math.PI) / 2 : (p * Math.PI) / 2;
            const pmL = Math.cos(x), pmR = Math.sin(x);
            // AudioBufferSourceNode.playbackRate is k-rate: one value per render quantum.
            const nRate = v.osc === 4 ? Math.max(0.05, rampAt(v.fR, blockStart / sr) / 440) : 0;
            const noise = v.ntab || E.noise, NN = noise.length;
            const pw = v.pwm, pwT = pw ? Math.sin(TWO_PI * pw.rate * (blockStart / sr - pw.t0)) : 0;
            const fl = v.fl, fr = v.fr, cr = v.cR;
            const cutMoving = fl && cr && cr.dt > 0 && cr.from !== cr.to;
            const drive = v.drive, pdrive = v.pdrive, dW = v.dWob;
            const waves = v.osc >= 1 && v.osc <= 3 ? WAVES[v.osc] : null;
            for (let i = start; i < r1; i++) {
                const g = blockStart + i;
                if (v.stopF >= 0 && g >= v.stopF) { v.active = false; return; }
                const t = g / sr;
                let a = 0, b = 0;
                if (v.layers) {
                    // Layered voice: every source its own wave and level.
                    const f = rampAt(v.fR, t);
                    const fm = v.fm, dev = fm ? rampAt(v.fmR, t) : 0;
                    for (let q = 0; q < ns; q++) {
                        const src = srcs[q], fs = f * src.det;
                        let y;
                        if (src.lo === 4) {
                            const nt = src.ntab || noise, k = src.npos | 0;
                            y = nt[k] + (nt[k + 1 < NN ? k + 1 : 0] - nt[k]) * (src.npos - k);
                            src.npos += Math.max(0.05, fs / 440);
                            if (src.npos >= NN) src.npos -= NN;
                        } else {
                            const ph = src.ph;
                            if (pw && src.lo === 5) y = pwmY(ph, fs, src.duty + pw.depth * Math.sin(TWO_PI * pw.rate * (t - pw.t0)));
                            else if (src.lo === 7) y = tableY(src.tbls, ph, src.morph ? ActionTracker._morphPos(src.morph, t - v.start) : 0);
                            else if (src.lo === 0) y = Math.sin(TWO_PI * ph);
                            else {
                                let tb = src.tbl;
                                if (!tb) { const af = Math.abs(fs); tb = WAVES[src.lo][PICK[Math.max(1, af > 0 ? Math.min(MAX_PARTIALS, Math.floor(nyq / af)) : MAX_PARTIALS)]]; }
                                const z = ph * TABLE_SIZE, i0 = z | 0, j = i0 & TABLE_MASK;
                                y = tb[j] + (tb[j + 1] - tb[j]) * (z - i0);
                            }
                            let inc = fs;
                            if (fm) {
                                inc += dev * src.det * Math.cos(TWO_PI * src.mph);   // DX7-style: cosine FM = sine phase modulation
                                src.mph += (fs * fm.ratio) / sr;
                                src.mph -= Math.floor(src.mph);
                            }
                            let np = ph + inc / sr;
                            np -= Math.floor(np);
                            src.ph = np;
                        }
                        y *= src.env ? src.lvl * ActionTracker._layerEnvAt(src.env, t - v.start, v.releasing && t >= v.releaseAt ? t - v.releaseAt : -1) : src.lvl;
                        if (stereo) { a += y * src.pl; b += y * src.pr; } else a += y;
                    }
                } else if (v.osc === 4) {
                    const k = v.npos | 0;
                    a = noise[k] + (noise[k + 1 < NN ? k + 1 : 0] - noise[k]) * (v.npos - k);
                    v.npos += nRate;
                    if (v.npos >= NN) v.npos -= NN;
                } else if (v.osc === 6) {
                    const s = v.ks, k = v.kpos | 0;                     // a string: made as it's played
                    if (k + 2 > s.made && s.made < s.len) s.fill(k + 2);
                    const d = s.data;
                    a = k + 1 < s.made ? d[k] + (d[k + 1] - d[k]) * (v.kpos - k) : 0;
                    v.kpos += rampAt(v.fR, t) / v.ksF0;
                    if (s.loop && v.kpos >= s.len - 1) v.kpos -= s.len - 1;
                } else {
                    const f = rampAt(v.fR, t);
                    const fm = v.fm, dev = fm ? rampAt(v.fmR, t) : 0;
                    for (let q = 0; q < ns; q++) {
                        const src = srcs[q], fs = f * src.det, ph = src.ph;
                        let y;
                        if (pw && v.osc === 5) y = pwmY(ph, fs, pw.duty + pw.depth * Math.sin(TWO_PI * pw.rate * (t - pw.t0)));
                        else if (v.osc === 7) y = tableY(v.tbls, ph, v.morph ? ActionTracker._morphPos(v.morph, t - v.start) : 0);
                        else if (v.osc === 0) y = Math.sin(TWO_PI * ph);
                        else {
                            let tb = v.table;
                            if (!tb) { const af = Math.abs(fs); tb = waves[PICK[Math.max(1, af > 0 ? Math.min(MAX_PARTIALS, Math.floor(nyq / af)) : MAX_PARTIALS)]]; }
                            const z = ph * TABLE_SIZE, i0 = z | 0, j = i0 & TABLE_MASK;
                            y = tb[j] + (tb[j + 1] - tb[j]) * (z - i0);
                        }
                        let inc = fs;
                        if (fm) {
                            inc += dev * src.det * Math.cos(TWO_PI * src.mph);   // DX7-style: cosine FM = sine phase modulation
                            src.mph += (fs * fm.ratio) / sr;
                            src.mph -= Math.floor(src.mph);
                        }
                        let np = ph + inc / sr;
                        np -= Math.floor(np);
                        src.ph = np;
                        if (stereo) { a += y * src.pl; b += y * src.pr; } else a += y;
                    }
                }
                const dg = dW ? rampAt(v.dR, t) : 1, dc = dg !== 1 ? 1 / Math.pow(dg, 0.25) : 1;
                if (drive) {
                    if (dW === 1) { a *= dg; b *= dg; }
                    a = shapeOS(drive.L, a, drive.curve); if (stereo) b = shapeOS(drive.R, b, drive.curve);
                    if (dW === 1) { a *= dc; b *= dc; }
                }
                if (v.fmtB) {
                    let fa = a * v.fmtDry, fb = b * v.fmtDry;
                    for (const q of v.fmtB) {
                        const r = q.r;
                        if (i === start || (r.dt > 0 && r.from !== r.to && (g & 7) === 0)) {
                            const fc = rampAt(r, t);
                            if (fc !== q.cur) {
                                q.cur = fc;
                                biquadCoef(q.L, "bandpass", fc, fc / q.bw, 0);
                                q.R.fb0 = q.L.fb0; q.R.fb1 = q.L.fb1; q.R.fb2 = q.L.fb2; q.R.fa1 = q.L.fa1; q.R.fa2 = q.L.fa2;
                            }
                        }
                        const L = q.L;
                        let y = L.fb0 * a + L.fb1 * L.fx1 + L.fb2 * L.fx2 - L.fa1 * L.fy1 - L.fa2 * L.fy2;
                        L.fx2 = L.fx1; L.fx1 = a; L.fy2 = L.fy1; L.fy1 = y;
                        fa += y * q.g;
                        if (stereo) {
                            const R = q.R;
                            y = R.fb0 * b + R.fb1 * R.fx1 + R.fb2 * R.fx2 - R.fa1 * R.fy1 - R.fa2 * R.fy2;
                            R.fx2 = R.fx1; R.fx1 = b; R.fy2 = R.fy1; R.fy1 = y;
                            fb += y * q.g;
                        }
                    }
                    a = fa; b = fb;
                }
                if (fl) {
                    if (cr && (i === start || (cutMoving && (g & 7) === 0))) {
                        const fc = rampAt(cr, t);
                        if (fc !== v.cutCur) {
                            v.cutCur = fc;
                            biquadCoef(fl, v.ftype, fc, v.fQ, 0);
                            fr.fb0 = fl.fb0; fr.fb1 = fl.fb1; fr.fb2 = fl.fb2; fr.fa1 = fl.fa1; fr.fa2 = fl.fa2;
                            if (v.fl2) { biquadCoef(v.fl2, "bandpass", fc, v.fQ, 0); biquadCoef(v.fr2, "bandpass", fc, v.fQ, 0); biquadCoef(v.fl3, "highpass", fc, v.fQ, 0); biquadCoef(v.fr3, "highpass", fc, v.fQ, 0); }
                        }
                    }
                    const a0 = a, b0 = b;
                    const ov = v.ovl;
                    if (ov) {                                       // overload: driven in, the output (and the resonance feedback) soft-clipped
                        a *= ov.g;
                        let y = ov.h * ActionTracker._softClip((fl.fb0 * a + fl.fb1 * fl.fx1 + fl.fb2 * fl.fx2 - fl.fa1 * fl.fy1 - fl.fa2 * fl.fy2) / ov.h);
                        fl.fx2 = fl.fx1; fl.fx1 = a; fl.fy2 = fl.fy1; fl.fy1 = y; a = y * ov.comp;
                        if (stereo) {
                            b *= ov.g;
                            y = ov.h * ActionTracker._softClip((fr.fb0 * b + fr.fb1 * fr.fx1 + fr.fb2 * fr.fx2 - fr.fa1 * fr.fy1 - fr.fa2 * fr.fy2) / ov.h);
                            fr.fx2 = fr.fx1; fr.fx1 = b; fr.fy2 = fr.fy1; fr.fy1 = y; b = y * ov.comp;
                        }
                    } else {
                    let y = fl.fb0 * a + fl.fb1 * fl.fx1 + fl.fb2 * fl.fx2 - fl.fa1 * fl.fy1 - fl.fa2 * fl.fy2;
                    fl.fx2 = fl.fx1; fl.fx1 = a; fl.fy2 = fl.fy1; fl.fy1 = y; a = y;
                    if (stereo) {
                        y = fr.fb0 * b + fr.fb1 * fr.fx1 + fr.fb2 * fr.fx2 - fr.fa1 * fr.fy1 - fr.fa2 * fr.fy2;
                        fr.fx2 = fr.fx1; fr.fx1 = b; fr.fy2 = fr.fy1; fr.fy1 = y; b = y;
                    }
                    }
                    if (v.fl2) {                                    // filterMorph: lowpass / bandpass / highpass crossfaded
                        const w = v.mw;
                        a = a * w[0] + bqStep(v.fl2, a0) * w[1] + bqStep(v.fl3, a0) * w[2];
                        if (stereo) b = b * w[0] + bqStep(v.fr2, b0) * w[1] + bqStep(v.fr3, b0) * w[2];
                    }
                }
                if (pdrive) {                                       // postDrive: after the filter
                    if (dW === 2) { a *= dg; b *= dg; }
                    a = shapeOS(pdrive.L, a, pdrive.curve); if (stereo) b = shapeOS(pdrive.R, b, pdrive.curve);
                    if (dW === 2) { a *= dc; b *= dc; }
                }
                if (v.band) { a = bandStep(v.band, 0, a); if (stereo) b = bandStep(v.band, 1, b); }
                if (v.crush) {                                      // crush: sample-and-hold (rate) + bit depth
                    const K = v.crush;
                    if (++K.c >= K.hold) { K.c -= K.hold; if (K.c >= K.hold) K.c = 0; K.a = Math.round(a * K.lv) / K.lv; K.b = Math.round(b * K.lv) / K.lv; }
                    a += (K.a - a) * K.mix; b += (K.b - b) * K.mix;
                }
                const pre = rampAt(v.gR, t) * bg[i];                 // mute/solo applies to the send too
                a *= pre; b *= pre;
                let oL, oR;
                if (!stereo) { oL = a * pmL; oR = a * pmR; }
                else if (p <= 0) { oL = a + b * pmL; oR = b * pmR; }
                else { oL = a * pmL; oR = b + a * pmR; }
                if (ins) { ins.L[i] += oL; ins.R[i] += oR; } else { TL[i] += oL * hg[i]; TR[i] += oR * hg[i]; }
                if (send) { dL[i] += oL * send; dR[i] += oR * send; }
                if (send2) { dL2[i] += oL * send2; dR2[i] += oR * send2; }
                if (rsend) { rL[i] += oL * rsend; rR[i] += oR * rsend; }
            }
        }

        // ---- SoundFont channels: the engine's own SoundFont player ----
        _allocSf2Channels(channels, song) {
            if (!this.soundFont) return;
            const E = this.engine, F = E.clockFrame;
            const set = (ch, op, value) => E.midi({ op, ch, value }, F);
            let next = 0;
            channels.forEach((c, i) => {
                const inst = this._sf2InstFor(c, i, song);
                if (!inst) return;
                let ch;
                if (inst.sf2 === "drums" || inst.percussion) {
                    ch = 9;
                    set(9, "perc", true);
                    set(9, "program", inst.kit ?? 0);
                    set(9, "ring", inst.ring ?? 3);
                } else {
                    while (next === 9) next++;
                    if (next > 15) return;
                    ch = next++;
                    set(ch, "perc", false);
                    set(ch, "bank", inst.bank ?? 0);
                    set(ch, "program", inst.sf2);
                }
                set(ch, "sens", 12);
                this._bend(ch, 8192, F);
                set(ch, "volume", ch === 9 ? 127 : 100);
                set(ch, "pan", 64);
                const level = inst.level ?? 1;
                set(ch, "gain", level);
                c.sf2 = { ch, level, prog: inst.sf2, bank: inst.bank ?? 0 };
                const ec = E.channels[ch], h = c.handle;      // echo send (one per MIDI channel)
                if (h && (h._delay || h._delay2 || h._rev)) {
                    const amount = h._delay ? this._sendFor(c, inst) : 0;
                    const amount2 = h._delay2 ? this._sendFor(c, inst, 2) : 0;
                    const amountR = h._rev ? this._sendFor(c, inst, "rev") : 0;
                    if (ec.sendH !== h) { ec.sendH = h; ec.sendAmt = amount; ec.send2Amt = amount2; ec.revAmt = amountR; }
                    else { ec.sendAmt = Math.max(ec.sendAmt, amount); ec.send2Amt = Math.max(ec.send2Amt || 0, amount2); ec.revAmt = Math.max(ec.revAmt || 0, amountR); }
                } else if (ec.sendH === h) ec.sendH = null;
            });
        }

        // Pitch bend for the notes still held on a channel (the node synth bends only the
        // notes it has not released; release tails keep their pitch).
        _bend(ch, value, frame) {
            const E = this.engine, c = E.channels[ch];
            c.bend = value;
            const d = value - 8192, mul = Math.pow(2, ((d / (d < 0 ? 8192 : 8191)) * c.sens) / 12);
            for (const v of E.voices) if (v.active && v.kind === 1 && v.ch === ch && (v.relAt < 0 || v.relAt > frame)) v.bendMul = mul;
        }

        _sf2NoteOn(c, inst, time) {
            const E = this.engine;
            const vel = Math.max(1, Math.min(127, Math.round(c.vol * (inst.gain ?? 1) * 127)));
            const notes = Array.isArray(c.midi) ? c.midi : [c.midi];
            const f = this.frameOf(time ?? this.context.currentTime);
            this._sf2Program(c, inst, f);
            this._bend(c.sf2.ch, 8192, f);
            const x = { lane: c, fx: this._sfFx(inst) }, plan = c.strumPlan;
            notes.forEach((m) => {
                const p = plan && plan.get(m);
                E.startSample(c.sf2.ch, m, p ? Math.max(1, Math.round(vel * p.g)) : vel, f + (p ? Math.round(p.d * sampleRate) : 0), c.noteOffset || 0, x);
            });
        }

        // An instrument's own filter / filterEnv / drive / adsr, applied to each SoundFont note
        // (on top of the soundfont's own envelope and filter). null when it sets none of them.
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

        // The amp's output level (_ampAuto): the insert eases towards it, sample by sample.
        _ampSet(c, g) { if (c.ampFx) c.ampFx.gT = g; }

        _sf2SetProgram(ch, program, bank, frame) {
            this.engine.midi({ op: "bank", ch, value: bank }, frame);
            this.engine.midi({ op: "program", ch, value: program }, frame);
        }

        _sf2KeysOff(c, keys, time) {
            if (!this.soundFont || !c.sf2) return;
            const f = this.frameOf(time ?? this.context.currentTime);
            keys.forEach((m) => this.engine.releaseKey(c.sf2.ch, m, f));
        }

        _sf2NoteOff(c, time) {
            if (!this.soundFont || !c.sf2 || c.midi === null) return;
            const notes = Array.isArray(c.midi) ? c.midi : [c.midi];
            const f = this.frameOf(time ?? this.context.currentTime);
            notes.forEach((m) => this.engine.releaseKey(c.sf2.ch, m, f));
        }

        _sf2ReleaseAll(h) {
            const chans = new Set(h._channels.filter((c) => c.sf2).map((c) => c.sf2.ch));
            const F = this.engine.clockFrame;
            for (const v of this.engine.voices) if (v.active && v.kind === 1 && chans.has(v.ch) && v.relAt < 0) v.relAt = F;
        }

        _sf2Bend(c, bend, time) { this._bend(c.sf2.ch, bend, this.frameOf(time)); }

        // Per-note expression gain ramp + pan, for the keys this tracker channel played.
        _sf2Expr(c, from, to, pan, time, dt) {
            const keys = Array.isArray(c.midi) ? c.midi : [c.midi];
            const ch = c.sf2.ch;
            const x = ((pan + 1) / 2) * (Math.PI / 2), pl = Math.cos(x), pr = Math.sin(x);
            for (const v of this.engine.voices) {
                if (!v.active || v.kind !== 1 || v.ch !== ch || v.relAt >= 0 || !keys.includes(v.key)) continue;
                v.exprR = { T: time, dt, from, to };
                v.panL = pl; v.panR = pr;
            }
        }
    } : null;

    // ------------------------------------------------------------ biquad (Web Audio formulas)
    function biquad(v, type, f, Q, gainDb) {
        biquadCoef(v, type, f, Q, gainDb);
        v.fx1 = v.fx2 = v.fy1 = v.fy2 = 0;
    }
    function biquadCoef(v, type, f, Q, gainDb) {
        const w0 = TWO_PI * Math.min(f, sampleRate / 2 * 0.9999) / sampleRate;
        const cw = Math.cos(w0), sw = Math.sin(w0);
        const A = Math.pow(10, (gainDb || 0) / 40);
        let b0, b1, b2, a0, a1, a2;
        if (type === "lowpass" || type === "highpass") {
            const alpha = sw / (2 * Math.pow(10, Q / 20));        // Web Audio: Q in dB here
            if (type === "lowpass") { b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = (1 - cw) / 2; }
            else { b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = (1 + cw) / 2; }
            a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha;
        } else if (type === "lowshelf" || type === "highshelf") {
            const alpha = (sw / 2) * Math.sqrt(2), sA = 2 * Math.sqrt(A) * alpha;
            if (type === "lowshelf") {
                b0 = A * ((A + 1) - (A - 1) * cw + sA); b1 = 2 * A * ((A - 1) - (A + 1) * cw); b2 = A * ((A + 1) - (A - 1) * cw - sA);
                a0 = (A + 1) + (A - 1) * cw + sA; a1 = -2 * ((A - 1) + (A + 1) * cw); a2 = (A + 1) + (A - 1) * cw - sA;
            } else {
                b0 = A * ((A + 1) + (A - 1) * cw + sA); b1 = -2 * A * ((A - 1) + (A + 1) * cw); b2 = A * ((A + 1) + (A - 1) * cw - sA);
                a0 = (A + 1) - (A - 1) * cw + sA; a1 = 2 * ((A - 1) - (A + 1) * cw); a2 = (A + 1) - (A - 1) * cw - sA;
            }
        } else {
            const alpha = sw / (2 * Math.max(1e-4, Q));
            if (type === "bandpass") { b0 = alpha; b1 = 0; b2 = -alpha; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; }
            else if (type === "notch") { b0 = 1; b1 = -2 * cw; b2 = 1; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; }
            else if (type === "allpass") { b0 = 1 - alpha; b1 = -2 * cw; b2 = 1 + alpha; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; }
            else { b0 = 1 + alpha * A; b1 = -2 * cw; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a1 = -2 * cw; a2 = 1 - alpha / A; }  // peaking
        }
        v.fb0 = b0 / a0; v.fb1 = b1 / a0; v.fb2 = b2 / a0; v.fa1 = a1 / a0; v.fa2 = a2 / a0;
    }

    function makeVoice() {
        return {
            active: false, id: 0, prio: 0, age: 0,
            startFrame: 0, started: false,
            osc: 0, phase: 0, freq: 440,
            sweepMul: 1, sweepLeft: 0,
            fmFreq: 0, fmIndex: 0, fmPhase: 0,
            noise: 0, n0: 0, n1: 0, n2: 0, n3: 0, n4: 0, n5: 0, n6: 0, nLast: 0,
            filter: false, fb0: 1, fb1: 0, fb2: 0, fa1: 0, fa2: 0, fx1: 0, fx2: 0, fy1: 0, fy2: 0,
            envF: new Float64Array(16), envV: new Float32Array(16), envN: 0, seg: 0, frame: 0,
            // SoundFont sample voice (kind 1)
            kind: 0, smp: null, smpEnd: 0, pos: 0, inc: 0, bendMul: 1, loop: false, ls: 0, le: 0,
            ch: 0, key: 0, vol: 0, tauF: 1, attF: 0, decF: 0, sus: 0, ringF: -1, expr: 1,
            relAt: -1, relStart: 0, relFrom: 0, relF: 1, released: false, level: 0,
            gain: 1, gainTarget: 1,
            panL: 0.7071, panR: 0.7071,
            fading: false, fadeLeft: 0, fadeStep: 0, fadeMul: 1
        };
    }

    // ------------------------------------------------------------ SoundFont state
    // Samples are raw 16-bit integers (as the parser stores them); the node synth's master
    // gain scales them by 1/65535 * 16383/16384, so do the same.
    const SF_SCALE = (1 / 0xffff) * (16383 / 16384);
    const REVERB_MIX = 0.315;
    function makeChannel(i) {
        return { program: 0, bank: i === 9 ? 128 : 0, volume: 100, pan: 64, bend: 8192, sens: 2, expr: 127,
                 perc: i === 9, ring: 3, gain: 1, gainTarget: 1, gainStep: 0, g0: 1, g1: 1 };
    }

    // ------------------------------------------------------------ reverb
    // Shared algorithmic reverb standing in for the node synth's 3 s noise-impulse
    // convolver (too heavy for the audio thread): eight damped feedback combs + four
    // allpasses per side (Freeverb topology), each comb's feedback set for the same ~2.25 s
    // decay, then the same 2.2 kHz lowpass, at the same 0.315 mix.
    function makeReverb() {
        const k = sampleRate / 44100;
        const COMBS = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617], ALLP = [556, 441, 341, 225], SPREAD = 23;
        const T60 = 2.8;
        const side = (off) => ({
            combs: COMBS.map((d) => { const n = Math.round((d + off) * k); return { buf: new Float32Array(n), i: 0, store: 0, fb: Math.pow(10, (-3 * n) / (T60 * sampleRate)) }; }),
            allp: ALLP.map((d) => ({ buf: new Float32Array(Math.round((d + off) * k)), i: 0 })),
            lp: { fb0: 1, fb1: 0, fb2: 0, fa1: 0, fa2: 0, fx1: 0, fx2: 0, fy1: 0, fy2: 0 }
        });
        const r = { L: side(0), R: side(SPREAD), input: new Float32Array(128), active: 0 };
        biquad(r.L.lp, "lowpass", 2200, 1, 0); biquad(r.R.lp, "lowpass", 2200, 1, 0);
        return r;
    }
    let REVERB_GAIN = 0.0127;       // calibrated against the node convolver (see tests)
    const DAMP = 0.25;
    function reverbSide(sd, x) {
        let out = 0;
        for (let c = 0; c < 8; c++) {
            const cb = sd.combs[c];
            const y = cb.buf[cb.i];
            cb.store = y * (1 - DAMP) + cb.store * DAMP;
            cb.buf[cb.i] = x + cb.store * cb.fb;
            if (++cb.i >= cb.buf.length) cb.i = 0;
            out += y;
        }
        for (let a = 0; a < 4; a++) {
            const ap = sd.allp[a];
            const b = ap.buf[ap.i];
            ap.buf[ap.i] = out + b * 0.5;
            out = b - out;
            if (++ap.i >= ap.buf.length) ap.i = 0;
        }
        const f = sd.lp;
        const y = f.fb0 * out + f.fb1 * f.fx1 + f.fb2 * f.fx2 - f.fa1 * f.fy1 - f.fa2 * f.fy2;
        f.fx2 = f.fx1; f.fx1 = out; f.fy2 = f.fy1; f.fy1 = y;
        return y;
    }

    class ActionAudioEngine extends AudioWorkletProcessor {
        constructor() {
            super();
            this.voices = Array.from({ length: MAX_VOICES }, makeVoice);
            this.ageCounter = 0;
            this.steals = 0;
            this.peak = 0;
            this.statFrames = 0;
            this.endedQueue = [];
            this.sf = null;                                    // { samples, banks }
            this.pcm = new Map();                              // id -> { data, rate } (uploaded AudioBuffers)
            this.channels = Array.from({ length: 16 }, (_, i) => makeChannel(i));
            this.pending = [];                                 // future-timed MIDI events, by frame
            this.reverb = makeReverb();
            this.clockFrame = 0;                               // audio time the tracker sees (frames)
            this.sfBus = false;                                // SoundFont notes -> output 1 (tracker)
            this.tvoices = [];                                 // tracker synth voices
            this.noise = new Float32Array(Math.round(sampleRate * 2) || 96000);
            for (let i = 0; i < this.noise.length; i++) this.noise[i] = Math.random() * 2 - 1;
            this.trk = WTracker ? new WTracker(this) : null;
            this.port.onmessage = (e) => this.onMessage(e.data);
        }

        onMessage(m) {
            if (m.t === "voice") this.startVoice(m);
            else if (m.t === "stop") { const v = this.find(m.id); if (v) this.fade(v, m.fade ?? 0.05); }
            else if (m.t === "gain") { const v = this.find(m.id); if (v) v.gainTarget = m.value; }
            else if (m.t === "stopAll") { for (const v of this.voices) if (v.active) this.fade(v, m.fade ?? 0.05); }
            else if (m.t === "ping") this.port.postMessage({ t: "pong", n: m.n });
            else if (m.t === "pcmLoad") this.pcm.set(m.id, { data: m.data, rate: m.rate });
            else if (m.t === "pcmFree") this.pcm.delete(m.id);
            else if (m.t === "sfLoad") this.sf = { samples: m.samples, banks: m.banks };
            else if (m.t === "reverbGain") REVERB_GAIN = m.value;          // calibration hook
            else if (m.t === "trk") { if (this.trk) { this.clockFrame = currentFrame; this.trk.msg(m); } }
            else if (m.t === "sfBus") this.sfBus = !!m.value;
            else if (m.t === "midi") {
                const frame = Math.round((m.at || 0) * sampleRate);
                if (frame > currentFrame + 128) { this.pending.push({ frame, m }); this.pending.sort((a, b) => a.frame - b.frame); }
                else this.midi(m, Math.max(frame, currentFrame));
            }
        }

        // ---------------------------------------------------------------- MIDI channels
        // Same rules as ActionSynthesizer (programChange / bankChange / noteOn lookup).
        bankChange(ch, bank) {
            const c = this.channels[ch];
            const banks = this.sf ? this.sf.banks : [];
            if (banks[bank]) c.bank = bank; else c.bank = c.perc ? 128 : 0;
        }

        midi(m, frame) {
            const ch = m.ch | 0, c = this.channels[ch];
            switch (m.op) {
                case "on": if ((m.vel | 0) > 0) this.startSample(ch, m.key | 0, m.vel | 0, frame); else this.releaseKey(ch, m.key | 0, frame); break;
                case "off": this.releaseKey(ch, m.key | 0, frame); break;
                case "allOff": for (const v of this.voices) if (v.active && v.kind === 1 && v.ch === ch && v.relAt < 0) v.relAt = frame; break;
                case "program": c.program = m.value | 0; this.bankChange(ch, c.bank); break;
                case "bank": this.bankChange(ch, m.value | 0); break;
                case "volume": c.volume = m.value; break;
                case "pan": c.pan = m.value; break;
                case "sens": c.sens = m.value; break;
                case "expr": c.expr = m.value; break;
                case "perc": c.bank = 128; c.perc = !!m.value; break;
                case "ring": c.ring = Math.max(0.1, m.value); break;
                case "gain": c.gainTarget = Math.max(0, m.value); c.gainStep = (c.gainTarget - c.gain) / Math.max(1, Math.round(0.02 * sampleRate)); break;
                case "bend": {
                    c.bend = m.value;
                    const d = m.value - 8192, semis = (d / (d < 0 ? 8192 : 8191)) * c.sens;
                    const mul = Math.pow(2, semis / 12);
                    for (const v of this.voices) if (v.active && v.kind === 1 && v.ch === ch) v.bendMul = mul;
                    break;
                }
            }
        }

        releaseKey(ch, key, frame) {
            for (const v of this.voices) {
                if (v.active && v.kind === 1 && v.ch === ch && v.key === key && v.relAt < 0 && v.startFrame <= frame + 1) v.relAt = frame;
            }
        }

        // A SoundFont note: zone lookup, envelope and filter as ActionSynthesizerNote.
        startSample(ch, key, vel, frame, offset = 0, from = null) {
            if (!this.sf) return;
            const c = this.channels[ch];
            const banks = this.sf.banks;
            const bank = banks[c.bank] || banks[0];
            if (!bank) return;
            let inst = bank[c.program];
            if (!inst) inst = c.perc ? ((banks[128] && banks[128][0]) || (banks[0] && banks[0][0])) : (banks[0] && banks[0][c.program]);
            const z = inst && inst[key];
            if (!z) return;
            const v = this.allocate(0);
            if (!v) return;
            v.active = true; v.kind = 1; v.id = -1; v.prio = 0; v.age = ++this.ageCounter;
            v.startFrame = frame; v.started = false;
            v.ch = ch; v.key = key;
            v.smp = this.sf.samples[z.s];
            v.smpEnd = Math.min(v.smp.length, v.smp.length + (z.end || 0));
            v.pos = Math.min((z.start || 0) + (offset || 0), Math.max(0, v.smpEnd - 2));   // 9xx sample offset
            v.inc = (z.base * z.rate) / sampleRate;
            v.bendMul = 1;
            v.loop = (z.modes & 1) !== 0;
            v.ls = z.ls || 0; v.le = z.le > v.ls ? Math.min(z.le, v.smpEnd) : v.smpEnd;
            v.vol = Math.max(0, (c.volume / 127) * (vel / 127) * (1 - (z.atten || 0) / 1000));
            const tau = z.att || 0.01;
            v.tauF = Math.max(1e-6, tau * sampleRate);
            v.attF = Math.round(tau * 3 * sampleRate);
            if (c.perc && v.loop) { v.ringF = Math.round(c.ring * sampleRate); v.decF = 0; v.sus = 0; }
            else { v.ringF = -1; v.decF = v.attF + Math.round((z.dec || 0.1) * sampleRate); v.sus = v.vol * (z.sus || 0.7); }
            v.relAt = -1; v.released = false; v.relF = Math.max(1, Math.round((z.rel || 0.3) * sampleRate)); v.level = 0;
            v.expr = (c.expr || 127) / 127; v.exprR = null;
            v.filter = true; biquad(v, "lowpass", Math.pow(2, ((z.fc ?? 13500) - 6900) / 1200) * 440, Math.pow(10, (z.q || 0) / 200), 0);
            let pan;
            if (z.pan !== undefined && z.pan !== null) pan = z.pan;
            else { const p = c.pan === 0 ? (Math.random() * 127) | 0 : c.pan - 64; pan = p / (p < 0 ? 64 : 63); }
            const x = ((Math.max(-1, Math.min(1, pan)) + 1) / 2) * (Math.PI / 2);
            v.panL = Math.cos(x); v.panR = Math.sin(x);
            v.gain = v.gainTarget = 1; v.fading = false; v.fadeMul = 1;
            v.lane = from ? from.lane : null;
            const fx = v.fx = from ? from.fx : null;
            if (fx) {
                if (fx.filter) { v.xf = { fb0: 1, fb1: 0, fb2: 0, fa1: 0, fa2: 0, fx1: 0, fx2: 0, fy1: 0, fy2: 0 }; biquad(v.xf, fx.filter.type, fx.filter.f, fx.filter.Q, 0); }
                else v.xf = null;
                v.xos = fx.curve ? makeOS() : null;
            }
        }

        // Render one SoundFont voice into L/R (and the reverb send) for frames [i, n).
        renderSample(v, L, R, rin, i, n, blockStart, bn) {
            const c = this.channels[v.ch];
            const smp = v.smp, end = v.smpEnd;
            const g0 = c.g0, gd = (c.g1 - c.g0) / (bn || n);
            const exR = v.exprR;
            const sh = c.sendH && c.sendH._delay && c.sendAmt > 0 ? c.sendH : null, sAmt = c.sendAmt;
            const sh2 = c.sendH && c.sendH._delay2 && c.send2Amt > 0 ? c.sendH : null, sAmt2 = c.send2Amt;
            const shR = c.sendH && c.sendH._rev && c.revAmt > 0 ? c.sendH : null, rAmt = c.revAmt;
            // Played by a tracker lane: through that lane's mix chain (inserts, EQ, compressor,
            // duck) when it has one, else with the song's volume into its limiter.
            const lane = v.lane, lh = lane && this.sfBus && this.trk && this.trk.live.has(lane.handle) ? lane.handle : null;
            const chain = lh && lane.ins ? lane.ins : null;
            if (lh) { if (chain) { L = chain.L; R = chain.R; } else { L = lh.sfL; R = lh.sfR; } }
            const fx = v.fx, sr = sampleRate;
            for (; i < n; i++) {
                const g = blockStart + i, t = g - v.startFrame;
                let level;
                if (v.relAt >= 0 && g >= v.relAt) {
                    if (!v.released) { v.released = true; v.relFrom = v.level; v.relStart = g; }
                    level = v.relFrom * (1 - (g - v.relStart) / v.relF);
                    if (level <= 0) { this.free(v); return; }
                } else if (t < v.attF) level = v.vol * (1 - Math.exp(-t / v.tauF));
                else if (v.ringF >= 0) { if (t >= v.ringF) { this.free(v); return; } level = v.vol * (1 - (t - v.attF) / Math.max(1, v.ringF - v.attF)); }
                else if (t < v.decF) level = v.vol + (v.sus - v.vol) * ((t - v.attF) / Math.max(1, v.decF - v.attF));
                else level = v.sus;
                v.level = level;
                if (v.loop && v.pos >= v.le) v.pos -= v.le - v.ls;
                const idx = v.pos | 0;
                if (idx >= end - 1) { this.free(v); return; }
                const fr = v.pos - idx;
                const s = smp[idx] + (smp[idx + 1] - smp[idx]) * fr;
                v.pos += v.inc * v.bendMul;
                let y = v.fb0 * s + v.fb1 * v.fx1 + v.fb2 * v.fx2 - v.fa1 * v.fy1 - v.fa2 * v.fy2;
                v.fx2 = v.fx1; v.fx1 = s; v.fy2 = v.fy1; v.fy1 = y;
                if (fx) {
                    const ts = t / sr, rel = v.relAt >= 0 && g >= v.relAt ? (g - v.relAt) / sr : -1;
                    const xf = v.xf;
                    if (xf) {
                        if (fx.fenv && (t & 7) === 0) biquadCoef(xf, fx.filter.type, Math.max(20, fx.filter.f + ActionTracker._sfEnvAt(fx.fenv, ts, rel)), fx.filter.Q, 0);
                        const z = xf.fb0 * y + xf.fb1 * xf.fx1 + xf.fb2 * xf.fx2 - xf.fa1 * xf.fy1 - xf.fa2 * xf.fy2;
                        xf.fx2 = xf.fx1; xf.fx1 = y; xf.fy2 = xf.fy1; xf.fy1 = z; y = z;
                    }
                    if (v.xos) y = shapeOS(v.xos, y * SF_SCALE, fx.curve) * 0.5 / SF_SCALE;   // back near the sample's own level
                    if (fx.amp) y *= ActionTracker._sfEnvAt(fx.amp, ts, rel);
                }
                const out = y * level * (exR ? rampAt(exR, g / sampleRate) : v.expr) * (g0 + gd * i) * SF_SCALE;
                const oL = out * v.panL, oR = out * v.panR;
                L[i] += oL; R[i] += oR;
                if (!chain) rin[i] += (oL + oR) * 0.5;          // the soundfont's own room (not on mixed lanes)
                if (sh) { sh.dL[i] += oL * sAmt; sh.dR[i] += oR * sAmt; }
                if (sh2) { sh2.dL2[i] += oL * sAmt2; sh2.dR2[i] += oR * sAmt2; }
                if (shR) { shR.rL[i] += oL * rAmt; shR.rR[i] += oR * rAmt; }
            }
        }

        find(id) {
            for (const v of this.voices) if (v.active && v.id === id) return v;
            return null;
        }

        // Free voice, else steal: lowest priority first, then the oldest.
        allocate(prio) {
            let best = null;
            for (const v of this.voices) if (!v.active) return v;
            for (const v of this.voices) {
                if (v.prio > prio) continue;
                if (!best || v.prio < best.prio || (v.prio === best.prio && v.age < best.age)) best = v;
            }
            if (best) { this.steals++; if (best.kind !== 1) this.endedQueue.push(best.id); best.kind = 0; best.smp = null; }
            return best;
        }

        startVoice(m) {
            const v = this.allocate(m.prio | 0);
            if (!v) return;                                   // everything is higher priority: drop it
            v.active = true; v.kind = 0; v.smp = null; v.id = m.id; v.prio = m.prio | 0; v.age = ++this.ageCounter;
            const startFrame = Math.round((m.at || 0) * sampleRate);
            v.startFrame = Math.max(startFrame, currentFrame);
            v.started = false;
            v.osc = OSC[m.osc] ?? 0;
            v.phase = 0;
            v.freq = m.freq || 440;
            // Exponential sweep: multiply the frequency by a constant factor each sample.
            if (m.sweep && m.sweep.dur > 0 && m.sweep.to > 0 && v.freq > 0) {
                const frames = Math.max(1, Math.round(m.sweep.dur * sampleRate));
                v.sweepMul = Math.pow(m.sweep.to / v.freq, 1 / frames); v.sweepLeft = frames;
            } else { v.sweepMul = 1; v.sweepLeft = 0; }
            if (m.fm) { v.fmFreq = m.fm.freq || 0; v.fmIndex = m.fm.index || 0; } else { v.fmFreq = 0; v.fmIndex = 0; }
            v.fmPhase = 0;
            v.noise = NOISE[m.noise] ?? 0;
            // PCM playback of an uploaded buffer (osc 5), linear interpolation, `rate` = playbackRate.
            const pcm = m.pcm ? this.pcm.get(m.pcm) : null;
            if (m.pcm) {
                if (!pcm) { v.active = false; this.endedQueue.push(v.id); return; }
                v.osc = 5; v.smp = pcm.data; v.pos = 0; v.inc = (pcm.rate / sampleRate) * (m.rate || 1);
            }
            v.n0 = v.n1 = v.n2 = v.n3 = v.n4 = v.n5 = v.n6 = v.nLast = 0;
            if (m.filter && m.filter.type) { v.filter = true; biquad(v, m.filter.type, m.filter.frequency ?? 350, m.filter.Q ?? 1, m.filter.gain ?? 0); }
            else v.filter = false;
            const env = m.env && m.env.length ? m.env : [[0, 0], [0.01, 1], [0.3, 0]];
            v.envN = Math.min(16, env.length);
            for (let i = 0; i < v.envN; i++) { v.envF[i] = Math.round(env[i][0] * sampleRate); v.envV[i] = env[i][1]; }
            v.seg = 0; v.frame = 0;
            v.gain = v.gainTarget = m.gain ?? 1;
            // Equal-power pan, the same law as StereoPannerNode for a mono source.
            const x = ((Math.max(-1, Math.min(1, m.pan || 0)) + 1) / 2) * (Math.PI / 2);
            v.panL = Math.cos(x); v.panR = Math.sin(x);
            if (m.lr) { v.panL = m.lr[0]; v.panR = m.lr[1]; }       // explicit left/right gains
            v.fading = false; v.fadeMul = 1;
        }

        fade(v, seconds) {
            const n = Math.max(1, Math.round(seconds * sampleRate));
            v.fading = true; v.fadeLeft = n; v.fadeStep = v.fadeMul / n;
        }

        free(v) {
            v.active = false;
            if (v.kind === 1) { v.kind = 0; v.smp = null; return; }    // MIDI notes have no listener
            this.endedQueue.push(v.id);
        }

        process(inputs, outputs) {
            const out = outputs[0];
            const L = out[0], R = out[1] || out[0];
            const n = L.length;
            L.fill(0); if (R !== L) R.fill(0);
            // Output 1 = the tracker bus (connected to ActionTracker.output by the host).
            const tout = outputs[1];
            const TL = tout && tout[0] ? tout[0] : L, TR = tout && tout[0] ? (tout[1] || tout[0]) : R;
            if (TL !== L) { TL.fill(0); if (TR !== TL) TR.fill(0); }
            const blockStart = currentFrame;
            this.clockFrame = blockStart;
            if (this.trk) this.trk.beginBlock();
            // Future-timed MIDI events that fall in this block.
            while (this.pending.length && this.pending[0].frame < blockStart + n) { const e = this.pending.shift(); this.midi(e.m, Math.max(e.frame, blockStart)); }
            // Channel gain ramps (20 ms, like setChannelGain), interpolated across the block.
            for (const c of this.channels) {
                c.g0 = c.gain;
                if (c.gainStep) { c.gain += c.gainStep * n; if ((c.gainStep > 0 && c.gain >= c.gainTarget) || (c.gainStep < 0 && c.gain <= c.gainTarget)) { c.gain = c.gainTarget; c.gainStep = 0; } }
                c.g1 = c.gain;
            }
            const rin = this.reverb.input; rin.fill(0);
            this.anySample = false;
            // SoundFont notes (and their reverb) go to the tracker bus while a tracker owns the
            // soundfont - the node synth's output is routed into the tracker the same way.
            const SL = this.sfBus ? TL : L, SR = this.sfBus ? TR : R;

            // Render in segments split at tracker tick frames, running each tick exactly
            // at its frame (no lookahead: the sequencer lives on this thread).
            const trk = this.trk;
            let r0 = 0;
            for (;;) {
                const r1 = trk ? trk.nextFrame(blockStart, r0, n) : n;
                if (r1 > r0) {
                    this.renderRange(L, R, SL, SR, rin, r0, r1, blockStart, n);
                    if (trk && (this.tvoices.length || trk.live.size)) trk.render(TL, TR, r0, r1, blockStart);
                }
                if (r1 >= n) break;
                this.clockFrame = blockStart + r1;
                trk.runTicks(blockStart + r1);
                r0 = r1;
            }
            this.clockFrame = blockStart + n;
            if (trk) trk.prune();
            const anySample = this.anySample;
            this.finishBlock(L, R, SL, SR, TL, rin, n, anySample);
            return true;
        }

        renderRange(L, R, SL, SR, rin, r0, r1, blockStart, n) {
            const gainSmooth = 1 - Math.exp(-1 / (0.005 * sampleRate));     // ~5 ms
            const nyquist = sampleRate / 2;
            for (const v of this.voices) {
                if (!v.active) continue;
                let i = r0;
                if (!v.started) {
                    if (v.startFrame >= blockStart + r1) continue;           // starts later
                    i = Math.max(r0, v.startFrame - blockStart);             // sample-accurate start
                    v.started = true;
                }
                if (v.kind === 1) { this.anySample = true; this.renderSample(v, SL, SR, rin, i, r1, blockStart, n); continue; }
                // Wavetable: a steady pitch picks one table per block; a moving pitch (FM, sweep)
                // picks per sample from the instantaneous frequency, like Web Audio does.
                let table = null;
                const waves = v.osc >= 1 && v.osc <= 3 ? WAVES[v.osc] : null;
                const moving = waves && (v.fmIndex !== 0 || v.sweepLeft > 0);
                if (waves && !moving) {
                    const f = Math.abs(v.freq);
                    table = waves[PICK[Math.max(1, f > 0 ? Math.min(MAX_PARTIALS, Math.floor(nyquist / f)) : MAX_PARTIALS)]];
                }
                for (; i < r1; i++) {
                    // Envelope (linear between breakpoints).
                    while (v.seg < v.envN - 1 && v.frame >= v.envF[v.seg + 1]) v.seg++;
                    if (v.seg >= v.envN - 1) { this.free(v); break; }
                    const f0 = v.envF[v.seg], f1 = v.envF[v.seg + 1];
                    const span = f1 - f0;
                    const env = span > 0 ? v.envV[v.seg] + (v.envV[v.seg + 1] - v.envV[v.seg]) * ((v.frame - f0) / span) : v.envV[v.seg + 1];
                    v.frame++;

                    // Source.
                    let s;
                    if (v.osc === 5) {
                        const idx = v.pos | 0, d = v.smp;
                        if (idx >= d.length - 1) { this.free(v); break; }
                        s = d[idx] + (d[idx + 1] - d[idx]) * (v.pos - idx);
                        v.pos += v.inc;
                    } else if (v.osc === 4) {
                        const white = Math.random() * 2 - 1;
                        if (v.noise === 0) s = white;
                        else if (v.noise === 1) {                         // Paul Kellet's pink (same as the node engine)
                            v.n0 = 0.99886 * v.n0 + white * 0.0555179; v.n1 = 0.99332 * v.n1 + white * 0.0750759;
                            v.n2 = 0.969 * v.n2 + white * 0.153852;    v.n3 = 0.8665 * v.n3 + white * 0.3104856;
                            v.n4 = 0.55 * v.n4 + white * 0.5329522;    v.n5 = -0.7616 * v.n5 - white * 0.016898;
                            s = v.n0 + v.n1 + v.n2 + v.n3 + v.n4 + v.n5;
                        } else { s = (v.nLast + 0.02 * white) / 1.02; v.nLast = s; }   // brown
                    } else {
                        let f = v.freq;
                        if (v.fmIndex) { f += v.fmIndex * Math.sin(TWO_PI * v.fmPhase); v.fmPhase += v.fmFreq / sampleRate; if (v.fmPhase >= 1) v.fmPhase -= 1; }
                        const t = v.phase;
                        if (v.osc === 0) s = Math.sin(TWO_PI * t);
                        else {
                            if (moving) { const af = Math.abs(f); table = waves[PICK[Math.max(1, af > 0 ? Math.min(MAX_PARTIALS, Math.floor(nyquist / af)) : MAX_PARTIALS)]]; }
                            const x = t * TABLE_SIZE, i0 = x | 0, fr = x - i0;
                            s = table[i0 & TABLE_MASK] + (table[(i0 & TABLE_MASK) + 1] - table[i0 & TABLE_MASK]) * fr;
                        }
                        let ph = t + f / sampleRate;
                        ph -= Math.floor(ph);
                        v.phase = ph;
                        if (v.sweepLeft > 0) { v.freq *= v.sweepMul; v.sweepLeft--; }
                    }
                    if (v.filter) {
                        const y = v.fb0 * s + v.fb1 * v.fx1 + v.fb2 * v.fx2 - v.fa1 * v.fy1 - v.fa2 * v.fy2;
                        v.fx2 = v.fx1; v.fx1 = s; v.fy2 = v.fy1; v.fy1 = y; s = y;
                    }

                    v.gain += (v.gainTarget - v.gain) * gainSmooth;
                    if (v.fading) {
                        v.fadeMul -= v.fadeStep;
                        if (--v.fadeLeft <= 0 || v.fadeMul <= 0) { this.free(v); break; }
                    }
                    const y = s * env * v.gain * v.fadeMul;
                    L[i] += y * v.panL;
                    R[i] += y * v.panR;
                }
            }
        }

        finishBlock(L, R, SL, SR, TL, rin, n, anySample) {
            // Reverb: runs while SoundFont voices feed it, then for its tail (~3 s).
            if (anySample) this.reverb.active = Math.round(3 * sampleRate);
            if (this.reverb.active > 0) {
                this.reverb.active -= n;
                const rv = this.reverb, wet = REVERB_MIX * REVERB_GAIN;
                for (let i = 0; i < n; i++) {
                    const x = rin[i];
                    SL[i] += reverbSide(rv.L, x) * wet;
                    SR[i] += reverbSide(rv.R, x) * wet;
                }
            }

            // Lightweight stats + ended notifications (outside the per-sample loop).
            for (let i = 0; i < n; i++) { const a = Math.abs(L[i]); if (a > this.peak) this.peak = a; }
            if (TL !== L) for (let i = 0; i < n; i++) { const a = Math.abs(TL[i]); if (a > this.peak) this.peak = a; }
            if (this.endedQueue.length) {
                for (const id of this.endedQueue) this.port.postMessage({ t: "ended", id });
                this.endedQueue.length = 0;
            }
            this.statFrames += n;
            if (this.statFrames >= sampleRate / 2) {
                let count = 0; for (const v of this.voices) if (v.active) count++;
                this.port.postMessage({ t: "stats", voices: count, peak: this.peak, steals: this.steals });
                this.statFrames = 0; this.peak = 0;
            }
        }
    }

    registerProcessor("action-audio-engine", ActionAudioEngine);
}

/**
 * ActionAudioWorkletHost - main-thread side. Loads the module as a data: URL, creates
 * the node, queues messages until it is ready, and reports voice endings.
 */
class ActionAudioWorkletHost {
    constructor(context, destination) {
        this.context = context;
        this.node = null;
        this.failed = false;
        this.stats = { voices: 0, peak: 0, steals: 0 };
        this._queue = [];
        this._nextId = 1;
        this._onEnded = new Map();       // id -> callback
        this._pings = new Map();         // n -> resolve
        this._pingN = 0;
        this.ready = this._load(destination);
    }

    static moduleURL() {
        // The tracker's sequencer runs on the audio thread too: its class source goes in
        // first, so the module can subclass it (see WTracker).
        const tracker = typeof ActionTracker !== "undefined" ? ActionTracker.toString() + ";\n" : "";
        const source = tracker + "(" + ActionAudioWorkletModule.toString() + ")();";
        // UTF-8 safe base64 (the source may contain non-ASCII characters in comments).
        const bytes = new TextEncoder().encode(source);
        let bin = "";
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        return "data:text/javascript;base64," + btoa(bin);
    }

    async _load(destination) {
        try {
            if (!this.context.audioWorklet) throw new Error("AudioWorklet not supported");
            await this.context.audioWorklet.addModule(ActionAudioWorkletHost.moduleURL());
            this.node = new AudioWorkletNode(this.context, "action-audio-engine", {
                numberOfInputs: 0, numberOfOutputs: 2, outputChannelCount: [2, 2]   // 0 main, 1 tracker
            });
            this.node.connect(destination);
            this.node.port.onmessage = (e) => this._onMessage(e.data);
            this.node.onprocessorerror = (e) => {
                console.error("[ActionAudioWorklet] processor crashed - sound engine stopped", e);
                this.failed = true;
                if (this.onFailure) this.onFailure(e);
            };
            for (const m of this._queue) this.node.port.postMessage(m);
            this._queue.length = 0;
            return true;
        } catch (e) {
            console.warn("[ActionAudioWorklet] could not start the audio-thread engine:", e && e.message ? e.message : e);
            this.failed = true;
            this._queue.length = 0;
            throw e;
        }
    }

    _onMessage(m) {
        if (m.t === "ended") {
            const cb = this._onEnded.get(m.id);
            if (cb) { this._onEnded.delete(m.id); try { cb(); } catch (e) { console.error(e); } }
        } else if (m.t === "pong") {
            const done = this._pings.get(m.n);
            if (done) { this._pings.delete(m.n); done(); }
        } else if (m.t === "trkRow" || m.t === "trkEnd") {
            if (this.onTracker) this.onTracker(m);
        } else if (m.t === "stats") {
            this.stats = { voices: m.voices, peak: m.peak, steals: m.steals };
        }
    }

    send(msg) {
        if (this.failed) return;
        if (this.node) this.node.port.postMessage(msg);
        else this._queue.push(msg);
    }

    /**
     * Upload an AudioBuffer (channel 0) once; returns the id a voice's `pcm` field takes.
     * The same buffer object is only sent the first time.
     */
    pcm(buffer) {
        if (!this._pcmIds) this._pcmIds = new WeakMap();
        let id = this._pcmIds.get(buffer);
        if (!id) {
            id = this._nextId++;
            this._pcmIds.set(buffer, id);
            this.send({ t: "pcmLoad", id, data: buffer.getChannelData(0).slice(), rate: buffer.sampleRate });
        }
        return id;
    }

    /** Start a voice; returns its id. `onEnded` fires when it finishes. */
    voice(spec, onEnded) {
        const id = this._nextId++;
        if (onEnded) this._onEnded.set(id, onEnded);
        this.send({ t: "voice", id, ...spec });
        return id;
    }

    /**
     * Resolves once the worklet has applied every message sent before this call.
     * Needed for OfflineAudioContext renders, which otherwise finish before messages land:
     * suspend the context at 0, send, `await host.sync()`, then resume.
     */
    sync() {
        return this.ready.then(() => new Promise((resolve) => {
            const n = ++this._pingN;
            this._pings.set(n, resolve);
            this.send({ t: "ping", n });
        }));
    }

    /**
     * Send a parsed SoundFont (ActionSynthesizer after init()) to the worklet: the Int16
     * sample arrays (copied, the node synth keeps its own) and compact zone tables.
     */
    loadSoundFont(synth) {
        const samples = synth.parser.sample;
        const index = new Map(samples.map((smp, i) => [smp, i]));
        const banks = [];
        synth.bankSet.forEach((bank, b) => {
            if (!bank) return;
            banks[b] = [];
            bank.forEach((preset, p) => {
                if (!preset) return;
                const keys = [];
                for (let k = 0; k < 128; k++) {
                    const z = preset[k];
                    if (!z || !z.sample) continue;
                    keys[k] = { s: index.get(z.sample), rate: z.sampleRate, modes: z.sampleModes, base: z.basePlaybackRate,
                                start: z.start, end: z.end, ls: z.loopStart, le: z.loopEnd,
                                att: z.volAttack, dec: z.volDecay, sus: z.volSustain, rel: z.volRelease,
                                atten: z.initialAttenuation, fc: z.initialFilterFc, q: z.initialFilterQ, pan: z.pan };
                }
                banks[b][p] = keys;
            });
        });
        this.send({ t: "sfLoad", samples, banks });
        this._sfLoaded = true;
    }

    /** MIDI channel event: op "on" | "off" | "program" | "bank" | "volume" | ... (see protocol). */
    midi(op, ch, fields = {}, at = 0) { this.send({ t: "midi", op, ch, at, ...fields }); }

    stop(id, fade = 0.05) { this.send({ t: "stop", id, fade }); }
    setGain(id, value) { this.send({ t: "gain", id, value }); }
    stopAll(fade = 0.05) { this.send({ t: "stopAll", fade }); }
}

window.ActionAudioWorkletModule = ActionAudioWorkletModule;
window.ActionAudioWorkletHost = ActionAudioWorkletHost;
