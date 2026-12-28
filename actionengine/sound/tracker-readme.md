# ActionTracker

A music tracker you write as **plain JS data**: a song is an object, its patterns are grids of
cells, and the engine plays it on a real tracker tick clock (ProTracker / FT2 semantics) locked
to the audio clock. No DSL, no parser, no build step.

Sounds come from three places, freely mixed in one song:
- **Synth instruments**: oscillators, noise, layers, FM, filters, envelopes (no assets at all).
- **Modelled instruments**: a physically modelled plucked string (guitars, bass, harp,
  harpsichord, koto, sitar and more) and a modelled piano, also built from nothing.
- **SoundFont instruments**: General MIDI samples from a bundled soundfont (`sf2`).

Engine: `actionengine/sound/actiontracker.js` (vanilla JS, no dependencies), played by the
audio-thread engine in `actionaudioworklet.js` (or a Web Audio node fallback).

**Contents**
1. [Overview](#1-overview): the shape of a song, a first example, timing
2. [Quick reference](#2-quick-reference): every field in one place
3. [How loudness works](#3-how-loudness-works)
4. [Synth instruments](#4-synth-instruments)
5. [Plucked strings](#5-plucked-strings-wave-string)
6. [Piano](#6-piano-wave-piano)
7. [Chords, held notes and pedals](#7-chords-held-notes-and-pedals)
8. [SoundFont instruments](#8-soundfont-instruments)
9. [The mix](#9-the-mix): sends, inserts, EQ, compressor, ducking, limiter, automation, swing
10. [Playback and API](#10-playback-and-api)
11. [The two engines](#11-the-two-engines)
12. [Gotchas](#12-gotchas)
13. [File map](#13-file-map)

---

## 1. Overview

A song has **instruments** (named sounds), **channels** (the grid's columns, each with a default
instrument and its own mix settings), **patterns** (grids: rows of one cell per channel) and an
**order** (the playlist of patterns).

```js
const song = {
    bpm: 125, speed: 6, rowsPerBeat: 4,
    instruments: {
        lead: { wave: "pulse", duty: 0.5, adsr: [0.01, 0.08, 0.6, 0.06], gain: 0.4 },
        bass: { wave: "triangle", adsr: [0.01, 0.15, 0.7, 0.08], gain: 0.55 },
        hat:  { wave: "noise", filter: { type: "highpass", frequency: 7500 }, adsr: [0.001, 0.03, 0, 0.02], gain: 0.2 }
    },
    channels: ["lead", "bass", "hat"],
    patterns: {
        A: [
            ["C-5", "C-3", "C-6"],
            [null,  null,  null ],
            ["E-5", null,  "C-6"],
            ["OFF", "G-2", null ]
        ]
    },
    order: ["A", "A"],
    loop: 0
};

const tracker = new ActionTracker(audioContext, destinationNode);
const handle = tracker.play(song);
// later: handle.stop() / handle.pause() / handle.resume()
```

In a browser the AudioContext must be unlocked by a user gesture first (`audio.unlock()` with the
AudioManager, or `context.resume()`). Most code goes through the AudioManager
([section 10](#audiomanager)), which also chooses the engine.

### Timing

```
rowDuration  = 60 / bpm / rowsPerBeat     // one grid row (a 16th note at rowsPerBeat 4)
tickDuration = rowDuration / speed        // the atomic processing step
```

- **Tick 0 of each row**: the sequencer reads the grid. Notes trigger, effects are parsed and
  armed, sequencer commands (jump, break, loop, speed) resolve.
- **Every tick**: modulation runs (vibrato, portamento, arpeggio, volume / pan slides,
  envelopes, tremolo, retrigger, cuts) as ramps that start exactly at the tick.

At 125 BPM / speed 6 / rowsPerBeat 4: a row is 0.12 s, a tick 0.02 s, 6 ticks per row. Patterns
can be any length (16 rows = one 4/4 bar at rowsPerBeat 4). Where the clock runs depends on the
engine: see [section 11](#11-the-two-engines).

---

## 2. Quick reference

### Song

| field | meaning | default |
|-------|---------|---------|
| `bpm` | tempo, beats per minute | 125 |
| `speed` | ticks per row | 6 |
| `rowsPerBeat` | rows per beat (4 = a 16th-note grid) | 4 |
| `instruments` | map of name → instrument | `{}` |
| `channels` | one entry per grid column: `"instName"` or a channel object (below) | required |
| `patterns` | map of key → array of rows; each row = one cell per channel | `{}` |
| `order` | playlist of pattern keys | all keys |
| `loop` | order index to loop back to; `false` = play once | `false` |
| `swing` | groove, see [Swing](#swing) | none |
| `delay` / `delay2` | echoes the channels send into, see [Echo](#echo-delay-delay2) | none |
| `reverb` | a room / hall the channels send into, see [Reverb](#reverb) | none |
| `limiter` | brick-wall ceiling on the whole output, see [Limiter](#limiter) | none |
| `automation` | smooth parameter sweeps over many bars, see [Automation](#automation) | none |

### Channel

`channels: ["lead", { inst: "bass", pan: -0.2, gain: 0.8, eq: {...} }, ...]`

| field | meaning |
|-------|---------|
| `inst` | default instrument for cells that don't name one |
| `gain` | volume of everything this channel plays (multiplies the instrument's `gain`) |
| `pan` | -1 (left) .. 1 (right) |
| `send` / `send2` / `reverb` | 0..1 into the echo / second echo / reverb (an instrument's own value wins for its notes) |
| `amp` / `chorus` / `flanger` / `phaser` / `ott` | inserts, see [Inserts](#inserts-amp-chorus-flanger-phaser) |
| `eq` / `comp` / `duck` | EQ, compressor, sidechain ducking, see [EQ, compressor, ducking](#eq-compressor-ducking) |

### Cell

A cell is a **string**, an **object**, or `null` / `""` (empty). Extra or missing cells in a row
count as empty.

String form:

```
"C-5"              note
"C-5 lead"         note + instrument override
"C-5 432"          note + effect column (vibrato)
"C-5 lead 432"     all three
"C-5 V70 432"      volume column (V-prefixed token) and effect column
"--- A04"          no note, effect only (the previous note keeps ringing and slides down)
"OFF"              key off (release). Also "==" and "K".
```

Notes: `C-5`, `C#5`, `Db4`, `Bb-1`: a letter, optional `#` / `b`, optional dash, and the octave
digit (required). MIDI numbers work too (`69` = A-4). `---` / `...` = no note.

Object form: `{ note: "C-5", inst: "lead", vol: 0.8, len: 4, fx: ["432", "A04"], vcol: "71" }`

| field | meaning |
|-------|---------|
| `note` | note string, MIDI number, an **array** (a chord, see [section 7](#7-chords-held-notes-and-pedals)), `"OFF"`, or `null` (effects only) |
| `inst` | instrument override |
| `vol` | 0..1 note volume (velocity: also brightens strings, the piano and `velCutoff` filters) |
| `len` | gate length **in rows**, then key off. Omitted = ring until the next note or OFF |
| `slide` | semitones to glide to over the gate (negative = down) |
| `vib` | `{ rate: Hz, depth: cents }`, overrides the instrument's vibrato |
| `arp` | `[0, 3, 7]` semitone offsets cycled **per tick** |
| `fx` | effect `"XYZ"` or array `["A04", "432"]`, applied in order |
| `vcol` | volume column, hex string `"71"` or number `0x71` |
| `strum` | strum this chord: `"down"` / `"up"` / seconds / `false` |
| `pedal` | sustain pedal on this channel: `true` down, `false` up |
| `soft` | soft (una corda) pedal on this channel: `true` down, `false` up |

### Instrument fields

| field | applies to | see |
|-------|-----------|-----|
| `wave` | synth: `"sine"`, `"square"`, `"triangle"`, `"saw"`, `"pulse"`, `"table"`, `"noise"`; modelled: `"string"`, `"piano"` | [4](#4-synth-instruments), [5](#5-plucked-strings-wave-string), [6](#6-piano-wave-piano) |
| `gain` | all: the instrument's volume | [3](#3-how-loudness-works) |
| `adsr` | all (on SoundFont notes, on top of the sample's own envelope) | [4](#4-synth-instruments) |
| `filter`, `filterEnv`, `drive`, `driveType` | synth, strings, piano, SoundFont | [4](#4-synth-instruments), [8](#8-soundfont-instruments) |
| `duty`, `table`, `tables`, `morph`, `unison`, `osc`, `fm`, `pwm`, `color`, `formant`, `filterLfo`, `velCutoff`, `pitchEnv`, `volumeEnv`, `panEnv` | synth | [4](#4-synth-instruments) |
| `vibrato`, `tremolo`, `arp`, `glide` | synth, strings, piano (pitch and volume effects also on SoundFont) | [4](#4-synth-instruments) |
| `string` / `piano` | the string or piano model's settings | [5](#5-plucked-strings-wave-string), [6](#6-piano-wave-piano) |
| `strum` | chords played string by string (synth, modelled, SoundFont) | [7](#7-chords-held-notes-and-pedals) |
| `nna` | what a ringing note does when the channel plays a new one | [7](#7-chords-held-notes-and-pedals) |
| `send`, `send2`, `reverb` | how much of this instrument goes into the echoes / reverb | [9](#9-the-mix) |
| `sf2`, `bank`, `kit`, `ring`, `level` | SoundFont | [8](#8-soundfont-instruments) |

### Effect column (ProTracker / FT2)

Three characters: a command and two hex digits. `x` = first digit, `y` = second, `xx` = both.
Several per cell: `fx: ["432", "A04"]` or `"C-5 432 A04"`. Letters are case-insensitive.

| cmd | action |
|-----|--------|
| `0xy` | arpeggio: base / +x / +y semitones, cycling each tick |
| `1xx` / `2xx` | portamento up / down, xx/64 semitones per tick |
| `3xx` | tone portamento: glide the ringing note to this cell's note at xx/64 semitones per tick (no retrigger) |
| `4xy` | vibrato: rate x·2 Hz, depth y·12 cents. `400` keeps the previous settings |
| `5xy` | tone portamento (last `3xx`) + volume slide |
| `6xy` | vibrato + volume slide |
| `7xy` | tremolo: rate x·2 Hz, depth y/16 |
| `8xx` | pan: `00` hard left, `80` centre, `FF` hard right |
| `9xx` | sample offset: start a **SoundFont** note xx·256 samples in (`900` = the last offset). No effect on synths |
| `Axy` | volume slide per tick: **x/64 up, y/64 down** (`A04` = down, `A40` = up) |
| `Bxx` | jump to order index xx (**hex**) |
| `Cxx` | volume xx/64 |
| `Dxy` | pattern break: next order entry, row x·10+y (**decimal digits**, max 99) |
| `E1x` / `E2x` | fine portamento up / down x/16 semitone, once |
| `E3x` | glissando: x > 0 makes tone portamento step in whole semitones; `E30` = smooth |
| `E4x` | vibrato waveform: 0 sine, 1 ramp down, 2 square, 3 random; +4 keeps the phase on new notes |
| `E5x` | finetune for this row's note: 0–7 = +0..7/8 semitone, 8–F = −8..−1/8 |
| `E6x` | pattern loop: `E60` marks the start; `E6y` jumps back y times |
| `E7x` | tremolo waveform (as `E4x`) |
| `E9x` | retrigger every x ticks (**resets each row**: repeat it on every row) |
| `EAx` / `EBx` | fine volume up / down x/64, once |
| `ECx` | cut the note at tick x |
| `EDx` | delay the note x ticks into the row |
| `EEx` | hold this row x extra rows (notes don't retrigger during the hold) |
| `Fxx` | xx < 0x20: speed (ticks per row); xx ≥ 0x20: tempo in **decimal** BPM (`F7D` = 125) |
| `Gxx` | global volume xx/64 (00–40), whole song |
| `Hxy` | global volume slide per tick: x/64 up or y/64 down (lasts the row) |
| `Kxx` | key off (same as OFF) |
| `Mxx` | LFO shape on this channel from here on (filter, formant, FM and the wub LFOs): `01` sine, `02` triangle, `03` saw, `04` ramp, `05` square, `06` random, `07` the instrument's drawn `points`; `M00` = the instrument's own |
| `Nxx` | filter LFO depth on this channel from here on: xx/16 octaves (`N50` = 5 octaves, `N18` = 1.5); `N00` = the instrument's own |
| `Lxx` | filter / formant LFO: one cycle per xx rows (**hex**: `L04` quarter, `L02` 8th, `L08` half) on this channel from here on; `L00` = the instrument's own rate |
| `Pxy` | pan slide per tick: (x−y)/64 |
| `Rxy` | retrigger every y ticks with volume change x (0 none, 1–8 down, 9–F up) |
| `Txy` | tremor: x+1 ticks on, y+1 off, repeating (a hard gate) |
| `Wxx` | echo time: the song's [delay](#echo-delay-delay2) repeats every xx rows (**hex**) from here on; repeats still ringing glide to the new time |
| `X1x` / `X2x` | extra-fine portamento up / down x/64 semitone, once |

### Volume column (FT2)

`Vxx` in strings, `vcol` in objects: one byte, hex. Independent of the effect column (slides in
both stack; vibrato and portamento share state with it).

| value | action |
|-------|--------|
| `00–40` | volume (val/64) |
| `50` | pan preset (use `8xx` for an exact pan) |
| `60–6F` / `70–7F` | volume slide down / up, param/64 per tick |
| `80–8F` / `90–9F` | fine volume down / up, once |
| `A0–AF` / `B0–BF` | vibrato speed (param·2 Hz) / depth (param·12 cents) |
| `C0–CF` / `D0–DF` | pan slide left / right, param/64 per tick |
| `E0–EF` | tone portamento speed, param/64 |

Classic use: an arpeggio in the effect column and a pan slide in the volume column,
`"C-4 VD2 037"` = `{ note: "C-4", vcol: "D2", fx: "037" }`.

---

## 3. How loudness works

What you hear is a chain of multiplications, and nothing in it turns things down for you:

```
note volume (cell vol, Cxx, slides)  x  instrument gain  x  channel gain
  -> channel inserts (the amp follows its input, below) -> EQ -> compressor -> ducking
  -> song volume (play option / setVolume, global volume Gxx)  -> limiter (if the song has one)
```

- **`gain` means about the same for every kind of instrument.** A saw lead at `gain: 0.4` and a
  string or piano at `gain: 0.4` sit at about the same loudness. Strings and the piano are
  levelled by how loud they *sound* (their average over the first quarter second, measured once
  per octave), not by their attack peak; without that, their spiky attacks would make them sit
  10–15 dB under synths. Their attacks still peak higher than a saw's: leave headroom.
- **Channels add up.** Ten channels at 0.5 will clip. Leave headroom in the gains, or give the
  song a `limiter`, which catches the peaks that get through (it's a safety net: set the mix
  with the gains, not with the limiter).
- **The amp follows its input.** Distortion squashes everything to about the same level, so the
  `amp` insert estimates how loud its channel's notes are going in and comes out about as loud
  (times its `level`). Instrument gain and cell `vol` stay the volume; `drive` is the tone.
- **The compressor answers back.** Lowering a channel's level also lowers how hard its
  compressor works; to make a compressed channel quieter, lower its `threshold` by the same
  amount as the gain (or the `makeup`).
- **Export renders at the song's own level** (volume 1 unless the render's `volume` option says
  otherwise), not at the AudioManager's master volume, which applies to live playback only.
  Doubling the export `volume` drives the limiter (or clips without one); it isn't twice as loud.
- **Velocity is more than volume** on strings, the piano and `velCutoff` filters: a softer note
  is darker as well as quieter.

---

## 4. Synth instruments

```js
{ wave: "pulse", duty: 0.25, gain: 0.4, adsr: [0.01, 0.1, 0.6, 0.08], filter: { type: "lowpass", frequency: 2400, Q: 1 } }
```

- `wave`: `"sine"`, `"square"`, `"triangle"`, `"saw"` (or `"sawtooth"`), `"pulse"` (band-limited,
  `duty` 0..1), `"table"` (a wavetable you draw: see below), `"noise"` (pitched by playback rate).
- `adsr`: `[attack, decay, sustain, release]`: times in seconds, sustain a level 0..1. Attacks
  are sample-accurate: `adsr: [0.001, ...]` peaks at 1 ms.
- `gain`: the instrument's volume (see [section 3](#3-how-loudness-works)).
- `filter`: `{ type: "lowpass" | "highpass" | "bandpass", frequency: Hz, Q, overload }`.
  `overload` 0..1 drives the filter into itself (after LOOK MUM NO COMPUTER's Filter Grr): the input is
  pushed up to 10x and the filter's output, which is also what feeds its resonance back, is soft-clipped.
  Loud notes and high `Q` growl and squelch instead of ringing clean; peaks get squashed and the tone
  gets grittier. The level is made up automatically to about the clean filter's. In the node engine it
  is approximated (drive into the filter, soft clip after it; the resonance feedback itself stays clean).
  Not with `filterMorph`.

| field | spec | what it does |
|-------|------|--------------|
| `osc` | `[{wave: "saw"}, {wave: "square", semi: -12, level: 0.6}, {wave: "saw", detune: 9}]` | **layers**: any number of oscillators in one voice, each with its own `wave` (noise too), `duty`, `semi`, `detune` (cents), `level`, `unison`, `color`, and optionally its **own envelope** (`adsr` or just `decay`: a hit that fades to nothing). Drive, filter, the main envelopes, FM and pan are shared. Whole kicks and snares fit in one voice (see the recipes) |
| `unison` | `{voices: 3, detune: 20, spread: 0.8}` | stacked detuned copies (cents); `spread` 0..1 fans them across the stereo field |
| `fm` | `{ratio: 2, index: 3, adsr: [...]}` | FM: a sine modulator at `ratio` x the pitch bends the carrier. `index` 1–3 warm / bell, 5+ bright / metallic / growly; `adsr` shapes the index. `lfo: {rows: 2, depth: 0.8, shape}` = **FM wobble**: the index swings between `1 - depth` and full on the tempo (takes every LFO option below). Not on noise |
| `drive` | 0..1 | waveshaper grit |
| `driveType` | `"soft"` \| `"hard"` \| `"fold"` \| `"asym"` | tanh (default), clipping (buzzy), wavefolding (metallic / vocal), lopsided tube warmth |
| `color` | `"white"` \| `"pink"` \| `"brown"` \| `"nes"` \| `"nes-short"` | noise colour (also per layer): pink = soft, air; brown = deep rumble; `"nes"` = the NES noise channel's hard, 1-bit hiss; `"nes-short"` = its short mode, a pitched metallic buzz that plays the note you give it (tinks, hats, snares, robot hits). Same loudness |
| `table` / `tables` / `morph` | `{wave: "table", table: "tri4"}` \| `{wave: "table", tables: [a, b, c], morph: {shape: "triangle", rate: 2}}` | **wavetable** (`wave: "table"`, also as an `osc` layer): you draw the wave as a list of numbers, any length (32 is classic). Each number is held until the next, like hardware; `smooth: true` joins them with lines, `bits: 4` quantises to 16 levels. A preset name works too: `"tri4"` (the NES 4-bit triangle), `"saw8"` (an 8-step staircase saw), `"sine4"`. With `tables` (two or more frames) and `morph`, the wave slides from frame to frame during the note (the MSX SCC's breathing, animated timbre): `shape` `"triangle"` (back and forth, default), `"sine"`, `"ramp"`, `"saw"` at `rate` Hz (or `rows`: one cycle every `rows` rows, on the tempo), or `"once"`: one sweep over `time` seconds (or `rows`), then it holds the last frame. Frames are band-limited to the pitch and scaled to full level, identical in both engines |
| `pwm` | `{rate: 0.4, depth: 0.3}` | pulse-width modulation: the analog "moving" pulse |
| `drift` | `6` \| `{cents: 6, rate: 0.4}` | **analog drift**: every oscillator (each `unison` voice and each `osc` layer) wanders off pitch by up to `cents` on its own slow random path (`rate` Hz), like analog oscillators that are never quite in tune. On a unison pad the voices beat and move; on a single oscillator it's a gentle pitch wander. 3-8 cents warms things up, 15+ is seasick. Works with `detuneLfo`. Seeded by the note's start, so both engines play the same drift |
| `filterEnv` | `{amount: 3000, adsr: [...]}` | cutoff sweep around `filter.frequency` (Hz) |
| `filterLfo` | `{rows: 4, depth: 3, shape: "sine"}` | **wobble**: the cutoff opens up to `depth` octaves and back, `rows` per cycle (tempo-synced) or `rate` Hz. Shapes: sine, triangle, saw, ramp, square, random. Restarts each note (`retrig: false` = free-running); `Lxx` changes the rate. Adds a 1 kHz lowpass if there's no `filter`. **Wub options** (also on `formant`, `fm.lfo`, `tremolo`): `delay` s / `delayRows` (the note starts plain, held at `idle` 0..1, default 1 = open, then wobbles), `fade` s (the wobble grows in), `accel: {to: 4, time \| rows}` (the wobble speeds up while held), `phase` 0..1 (where each note's cycle starts), `points: [0, 1, 0.3, ...]` (a hand-drawn shape, lines between points; `step: true` holds them), `keyTrack` (higher notes wobble faster: rate x (freq / C4)^keyTrack) |
| `velCutoff` | octaves | quieter notes get a darker filter, this many octaves down at vol 0 (needs a `filter`) |
| `formant` | `{vowel: "a"}` \| `{from: "o", to: "a", rows: 4}` \| `{from: "u", to: "i", glide: 0.3}` | **vowel filter** (a / e / i / o / u); `from`/`to` morph by an LFO ("yoi-yoi" talking bass) or once per note over `glide`; `mix` 0..1. Runs a few dB under the dry sound. **Talking:** `vowels: ["u", "o", "a", "e"]` (any length) replaces from/to with a sequence the LFO (or `glide`) walks through, so one note can say several vowels |
| `pitchEnv` | `{amount: 12, decay: 0.03}` | start +N semitones and fall to pitch. Keep it small on drums: a big, fast sweep is heard as a "bloop" |
| `vibrato` | `{rate: 6, depth: 25, delay: 0.1}` | auto vibrato (Hz, cents, seconds before it starts) |
| `postDrive`, `postDriveType` | `0..1`, `"hard"` (default) | a second distortion **after** the filter, so the wobble itself gets crunched (the modern bass chain: two moderate stages beat one huge one) |
| `pitchLfo` | `{rows: 2, depth: 2, shape: "saw"}` | tempo-synced **pitch wobble**, +-`depth` semitones around the note (`bipolar: false` = only down); every wub option works (`delay` holds it at the note) |
| `panLfo` | `{rows: 8, depth: 0.8}` | the voice swings left / right on the tempo |
| `qLfo` | `{rows: 4, depth: 8}` | **resonance wobble**: the filter's Q rises by up to `depth` and back (the filter sings / whistles) |
| `filterMorph` | `{rows: 4, shape: "triangle", from: 0, to: 1}` | the filter's **type** slides lowpass (0) -> bandpass (0.5) -> highpass (1) and back: hollow, talky. Uses `filter.frequency` / `Q` |
| `detuneLfo` | `{rows: 8, depth: 40}` | the `unison` voices spread up to `depth` cents further apart and close up again: the stack breathes |
| `wave: "sample"` | `sample` (Float32Array, mono), `sampleRate`, `root` (note it was made at), `start` (s), `loop` | plays a recording at the note's pitch, through the usual filter / drive / LFOs |
| `reverse` | `true` | plays a `wave: "sample"` (or `resample`) recording **backwards**: reverse cymbals, reverse swells into a downbeat |
| `bandDrive` | `{split: [200, 2000], low: 1, mid: 0.6, high: 0.3, type: "soft"}` | **multiband distortion** (after the filter and `postDrive`): the sound is split into low / mid / high with crossovers at `split` Hz; `mid` and `high` are driven on their own (`type` as `driveType`), the low band stays clean at level `low` - grit on the growl without muddying the sub |
| `crush` | `{bits: 6, rate: 8000, mix: 1}` | **bitcrusher** (the last stage of the voice): `bits` quantises the level (16 = clean, 4 = harsh), `rate` holds each sample for sampleRate / rate (aliasing, lo-fi crunch), `mix` dry/wet. The node engine approximates `rate` with a lowpass at rate / 2; the worklet engine does real sample-and-hold |
| `resample` | `{inst: "growl", note: "F-2", rows: 16, channel: {ott: {}}}` | **resampling**: the source instrument (a name in the song, or an object) holding `note` for `rows` rows is rendered once, then this instrument plays that recording (`wave: "sample"`). Its other fields (filter, filterLfo, drive, adsr...) process it again. Rendered before play by the DAW and `render()`; elsewhere call `await audio.prepareResamples(song)` first |
| `driveLfo` | `{rows: 2, depth: 2}` | **distortion wobble**: the signal into the drive (the `postDrive` stage if there is one) pushes up to 2^depth times harder and backs off, level-compensated - grit that pulses |
| `tremolo` | `{rate: 8, depth: 0.4}` \| `{rows: 2, depth: 0.9, shape: "square"}` | volume wobble. With `rows`, `shape` or `points` it runs on the tempo-synced LFO (volume gating that locks to the beat, every wub option works); `7xy` overrides it |
| `arp` | `{notes: [0, 4, 7], speed: 1}` | auto arpeggio, `speed` rows per step |
| `glide` | seconds | portamento from the channel's previous note |
| `volumeEnv` | `{points: [[tick, level], ...], sustain, loop: [a, b], fadeout}` | XM-style envelope; replaces the ADSR while active |
| `panEnv` | `{points: [[tick, pan], ...], sustain, loop}` | pan envelope, added to the channel's pan |

Cell `slide` / `vib` / `arp` / `fx` override the instrument for that note.

**Recipes**
- **Kick** (one voice, punchy, no bloop): `osc: [{wave: "sine"}, {wave: "triangle", semi: 12, level: 0.5, decay: 0.045}, {wave: "noise", color: "pink", semi: 28, level: 0.23, decay: 0.008}]`, `pitchEnv: {amount: 12, decay: 0.025}`, `adsr: [0.001, 0.3, 0, 0.04]`, played on F1: a body, a knock an octave up, a soft click.
- **Snare** (no whoop): `osc: [{wave: "triangle", level: 0.8, decay: 0.04}, {wave: "noise", semi: 16, level: 1}]`, `drive: 0.3`, lowpass 10 kHz, `adsr: [0.001, 0.2, 0, 0.12]`, on A3. No `pitchEnv`: any sweep on the tone reads as a "whoop". For fast rolls, the same with `adsr: [0.001, 0.09, 0, 0.05]`.
- **Reese bass**: saw, unison 2 detune 30, drive 0.3, lowpass 180 Hz Q 5 + filterEnv.
- **NES triangle bass**: `wave: "table", table: "tri4"`, `adsr: [0.001, 0.05, 0.9, 0.02]`: the 4-bit stair-stepped triangle (grittier than a smooth one).
- **VRC6-style saw**: `wave: "table", table: "saw8"` (an 8-step staircase), a delayed `vibrato`; stack it a third below the lead.
- **SCC-style breathing pad**: `wave: "table", tables: [reed, organ, buzz], bits: 8, morph: {shape: "triangle", rate: 1.2}`, three 32-sample frames drawn with `Math.sin` sums; play chords on it (each voice morphs in step), add a slow `chorus` on the channel.
- **NES kick**: `osc: [{wave: "table", table: "tri4", decay: 0.14}, {wave: "noise", color: "nes", semi: 40, level: 0.45, decay: 0.012}]`, a small `pitchEnv: {amount: 9, decay: 0.04}`, played on E-2.
- **NES snare**: `osc: [{wave: "noise", color: "nes", semi: 20, level: 0.8, decay: 0.12}, {wave: "noise", color: "nes-short", level: 0.55, decay: 0.06}]`, highpass 700 Hz, on A-3: hiss plus a pitched metallic bite. Hats: `color: "nes"`, highpass 7 kHz, decay 20 ms. "Tink" / rim: `color: "nes-short"` on a high note (A-6).
- **Supersaw lead**: saw, unison 4 detune 22, drive 0.35, vibrato with a delay, glide.
- **FM e-piano**: sine, `fm: {ratio: 1, index: 2.5, adsr: [0.001, 0.6, 0.15, 0.3]}`, `adsr: [0.002, 1.2, 0.3, 0.3]`.
- **FM bell**: sine, `fm: {ratio: 3.5, index: 4, adsr: [0.001, 1.5, 0, 0.5]}`, `adsr: [0.001, 2, 0, 0.8]`.
- **Wobble bass**: `osc: [{wave: "saw"}, {wave: "square", semi: -12, level: 0.5}]`, drive 0.3, lowpass 150 Q 6, `filterLfo: {rows: 4, depth: 5}`; change speed with `Lxx`.
- **Talking bass**: saw, drive 0.35, `formant: {from: "o", to: "i", rows: 4, shape: "triangle"}`.
- **Analog pad**: pulse, `pwm: {rate: 0.4, depth: 0.35}`, lowpass 2600, slow attack.
- **Drawbar organ**: `osc: [{wave: "sine"}, {wave: "sine", semi: 12, level: 0.5}, {wave: "sine", semi: 19, level: 0.3}, {wave: "sine", semi: 24, level: 0.25}]` with a fast `chorus` on its channel.

---

## 5. Plucked strings (`wave: "string"`)

```js
nylon: { wave: "string", string: { material: "nylon", pick: 0.3, position: 0.25 }, adsr: [0.001, 4, 0, 0.15], gain: 0.5 },
chug:  { wave: "string", string: { body: "electric", pickup: 0.1, pick: 0.9, mute: 0.8 }, adsr: [0.001, 0.4, 0, 0.05], gain: 0.5 }   // into an amp
```

A physically modelled string (an extended Karplus-Strong model): a burst of noise rings in a
tuned loop and dulls as it fades. Built in, so it sounds like a string rather than a synth
pluck: two strings per note (the two directions a string swings in: the note blooms, then
settles); low notes ringing longer than high ones; a hard pluck starting a few cents sharp and
settling; brightness following how hard it's played (cell `vol`); a few different takes of each
note played in turn (no machine-gun repeats); a stiff string's slightly sharp overtones; the
pick's click; and a body (or an electric pickup).

Pitch effects (slides, portamento, vibrato, arpeggio) work. The `adsr` shapes the note on top:
use sustain 0 and a long decay to let it ring. `unison`, `osc` and `fm` don't apply.
Notes are made as they play, so starting one costs almost nothing (see [section 11](#11-the-two-engines)).

| field | default | meaning |
|-------|---------|---------|
| `body` | `"acoustic"` | what the string is attached to (table below) |
| `material` | `"steel"` | `"steel"` (bright, a little stiff) or `"nylon"` (round, soft): sets the `bright` / `stiff` defaults and the body's tone |
| `pick` | 0.5 | 0 = soft fingertip (round) .. 1 = hard pick (bright attack, more pitch settle) |
| `position` | 0.2 | where it's plucked, 0.02..0.5: low = near the bridge (thin, twangy), 0.5 = mid-string (hollow, round) |
| `mute` | 0 | palm mute 0..1: damped, short, thuddy (the rock "chug") |
| `decay` | 3 | seconds for a G3 to fade 60 dB (lower notes ring longer, higher ones shorter) |
| `bright` | 0.55 steel, 0.35 nylon | how long the top end rings: 0 dulls fast (old strings), 1 stays bright |
| `stiff` | 0.35 steel, 0.05 nylon | stiffness: overtones a touch sharp (the steel edge) |
| `bloom` | 0.2 | the second swing direction: 0 = one plain decay, 1 = strong bloom and shimmer (a lot sounds blurred and distant) |
| `click` | 0.5 | the pick or nail hitting the string: a few ms of bright noise (harder picks and louder notes click more). What makes a guitar sound close |
| `settle` | 8 | cents a hard pluck starts sharp before it settles |
| `takes` | 4 | different versions of each note, played in turn (1 = every repeat identical) |
| `stroke` | `"alt"` | `"down"`, `"up"` or `"alt"` (alternate picking, flipping each note); up-strokes are a touch brighter |
| `pickup` | 0.25 | electric only: where the pickup sits, 0.03..0.5. Low = bridge (bright, nasal), 0.45 = neck (warm) |
| `excite` | `"pluck"` | `"pluck"` or `"hammer"` (a felt hammer: what the piano uses) |
| `strings` | 0 (auto) | strings per note, 1–3, a hair apart in tuning (they beat and fade in two stages) |
| `unison` | 1 | cents between those strings |
| `buzz` | 0 | 0..1: the string rattles on a wide, curved bridge (a sitar's jawari): a bright, buzzing shimmer that changes as it rings |

**Bodies.** Each sets its own resonances, tone and decay, and the defaults that make it sound
like that instrument (anything you set in `string` wins):

| body | sounds like | its defaults |
|------|-------------|--------------|
| `acoustic` | a steel or nylon guitar, heard up close | - |
| `electric` | an electric guitar's pickup, no body; a quieter pick click. Feed it an `amp` | - |
| `none` | the bare string: a plucked string bass (add a lowpass `filter`), pizzicato | - |
| `ukulele` | a small, bright, short box | nylon, softer pick, short decay |
| `mandolin` | bright and punchy, pairs of strings (fast repeats = tremolo picking) | 2 strings, hard pick near the bridge |
| `banjo` | a drum skin for a top: bright, twangy, quick to die | hard pick at the bridge, strong click |
| `harp` | a big soundboard, long and round | nylon, plucked mid-string, long decay |
| `harpsichord` | a plucked keyboard: bright, crisp, two strings a note | hard quill near the end, 2 strings |
| `koto` | a long wooden body plucked hard with picks; bend into notes with `slide` | nylon (silk), hard pick near the end |
| `sitar` | a gourd body and the buzzing bridge | `buzz` 0.7, a wire pick near the bridge, some bloom |
| `piano` | see [section 6](#6-piano-wave-piano) | hammer, 1–3 strings, soundboard |

---

## 6. Piano (`wave: "piano"`)

```js
piano: { wave: "piano", strum: { time: 0.004, humanize: 0.5 }, adsr: [0.001, 10, 0, 0.35], gain: 0.45, reverb: 0.2 }
{ note: ["A-3", "C-4", "E-4"], inst: "piano", vol: 0.8, pedal: true }      // a chord, pedal down
```

A modelled piano: strings struck by felt hammers over a soundboard, built from the string model
and set up note by note like a real one.

- **Hammers by register.** Bass hammers are heavy and stay on the string about 4 ms (a round,
  dark strike); treble hammers are small and quick (about 0.5 ms). Played harder, contact is
  shorter and the felt stiffer: brighter, not just louder. The hammer strikes about 1/8 of the
  way along the string (nearer 1/12 up top).
- **Strings per note.** One heavy string in the deep bass, two in the low tenor, three above, a
  hair out of tune with each other: the note blooms and fades in two stages.
- **Stiffness.** A piano string's overtones run sharp, more so at both ends of the keyboard; each
  note is tuned so they land where a real piano's do (`stiff` 0.5 = a real piano; more = a
  harder, more metallic "upright" stretch).
- **The bass growl.** Low strings stretch as they swing, adding the metallic growl of a real
  piano's bass, stronger when played hard.
- **Soundboard.** A dozen resonances from 85 Hz to 3.5 kHz, and a top that darkens when played softly.
- **The key.** Each note starts with the hammer's felt knock and the key's low thud on its keybed.
- **Even across the keyboard.** Every octave is levelled by how loud it sounds; the very top
  octave stays thinner, like a real one.
- **Pedals.** Sustain and soft pedal, per channel: see [section 7](#7-chords-held-notes-and-pedals).
  The `adsr` release is the damper landing when a note is let go.

`piano: {...}` takes the same fields as `string` (`pick` = felt hardness, `position` = strike
point, `decay` = a G3's 60 dB fade, default 9 s, `unison` = cents between a note's strings).

---

## 7. Chords, held notes and pedals

### Chords and strum

A cell's `note` can be an **array**: a chord. On SoundFont channels every note plays. On synth,
string and piano channels a chord plays only its top note **unless the instrument (or cell) has
`strum`**:

```js
gtr: { wave: "string", strum: { time: 0.012, dir: "alt" }, adsr: [0.001, 3, 0, 0.2], gain: 0.4 }
{ note: ["E-3", "B-3", "E-4", "G#4", "B-4"], inst: "gtr" }      // one cell, five strings
{ note: [...], strum: "up" }                                    // per cell: "up", "down", seconds, false
```

`strum` is `true`, seconds per string, `"down"` / `"up"` / `"alt"`, or
`{ time 0.012, dir "down", soften 0.06, humanize 0.2 }`: `dir` down = lowest string first (`alt`
flips each chord), `soften` = each later string this much quieter, `humanize` = how unevenly
they're spaced (the same every play). `time: 0` plays the chord all at once (a pad or organ
chord on one channel). The top note is the channel's voice (effects and pitch moves follow it);
the others ring on their own, honour `len` and OFF, and are damped by the channel's next note.

### New Note Action (`nna`)

What an instrument's ringing note does when its channel plays a new one: `"cut"` (default) stops
it; `"continue"` lets it ring on; `"off"` releases it; `"fade"` releases it with the XM fadeout.
Notes left ringing play out their own envelope (channel effects no longer reach them), honour
their `len`, release on the channel's next OFF; at most 4 per channel (24 while the sustain pedal
is down). On SoundFont instruments `continue` leaves the old keys ringing; anything else releases them.

### Sustain pedal (`pedal`)

Cell `pedal: true` (down) / `false` (up), per channel. While it's down, letting go of a note
(`len`, OFF, the channel's next note) doesn't stop it: every note rings on until the pedal
lifts, which releases them all. Piano notes started with the pedal down also set their octave,
twelfth and double octave ringing in sympathy (the open, blooming pedalled sound). It holds any
instrument's notes, SoundFont included (those get no sympathetic strings). A piano split over
several channels needs the pedal on each. A cell can carry a note and the pedal together; the
pedal is read first.

### Soft pedal (`soft`)

Cell `soft: true` / `false`, per channel. Piano notes started while it's down are about 3 dB
quieter and darker: the hammer hits one string fewer, with softer felt, and the string it misses
only rings along faintly.

---

## 8. SoundFont instruments

```js
instruments: {
    piano: { sf2: 0,  gain: 0.8 },                         // GM program number
    vibes: { sf2: 11, vibrato: { rate: 5, depth: 12, delay: 0.25 } },
    kit:   { sf2: "drums", kit: 25, ring: 2 }              // percussion
}
```

| field | meaning |
|-------|---------|
| `sf2` | GM program 0..127, or `"drums"` for the percussion kit |
| `bank` | bank number |
| `kit` | drum kit: 0 Standard, 8 Room, 16 Power, 24 Electronic, 25 TR-808, 32 Jazz, 40 Brush, 48 Orchestra |
| `ring` | cymbal ring-out in seconds (default 3) |
| `gain` | scales the note velocity |
| `level` | channel gain after velocity (may exceed 1): evens out samples recorded at very different levels |

The bundled soundfont (TimGM6mb) loads with `await audio.initializeMIDI()`; the AudioManager
starts loading it as soon as a registered song needs it, and `render()` loads it when needed.
To attach it by hand: `audio.tracker.setSoundFont(audio.sf2Player)`.

- **Channels.** Each tracker channel playing sf2 instruments gets its own MIDI channel (15
  melodic + drums), including one that starts on a synth and switches to sf2 mid-song. A channel
  can change sf2 programs freely (at the note); it can't switch between melodic programs and
  the drum kit (drums live on MIDI channel 9, shared by all drum channels).
- **Expression.** Pitch effects (portamento, slides, arpeggio, vibrato) ride pitch bend (±12
  semitones); volume, tremolo and mute ride per-note expression; the sample's own envelope
  shapes the note. `9xx` starts a note partway into its sample.
- **Synth fields on samples.** `filter`, `filterEnv`, `drive` (+ `driveType`) and `adsr` apply to
  each note on top of the sample's own envelope and filter
  (`{ sf2: 25, filter: { frequency: 1200 }, filterEnv: { amount: 3000, adsr: [...] } }` = a plucky,
  filtered steel guitar). `strum` and both pedals work. Oscillator fields (`unison`, `osc`, `fm`) don't.
- **The mix.** SoundFont notes play through their channel like synth notes: its inserts, EQ,
  compressor and ducking, then the song volume and limiter. On a channel with any of those the
  soundfont's built-in room reverb is left off (use the song `reverb`); channels without keep it.

---

## 9. The mix

Each channel's sound goes through, in order:

```
notes -> inserts: amp -> chorus -> flanger -> phaser -> ott -> eq -> comp -> duck -> song volume -> limiter
           \-> echo / reverb sends (taken before the inserts; mute / solo apply)
```

### Inserts: amp, chorus, flanger, phaser

```js
channels: [{ inst: "gtr", amp: { drive: 0.7 } }, { inst: "pad", chorus: { rate: 0.8, depth: 0.004, mix: 0.5 } },
           { inst: "lead", flanger: {} }, { inst: "keys", phaser: { rate: 0.3, stages: 6 } }]
```

- `amp` { drive 0.5, level 1, mix 1, tone 5000 Hz, mid 4 dB, midFreq 2500, scoop 4 dB, thump 3 dB, low 75 Hz,
  tight 100 Hz, push 720 Hz, pushDb 6, bias 0.15 } (or `amp: true`): a **guitar amp and speaker
  cabinet**, built like a real one: the lows tightened (`tight`) and the mids pushed (`pushDb` at
  `push`, like an overdrive pedal in front) so the distortion grips the mids and chords stay
  clear; a preamp stage (a tube-like soft clip, `bias` = lopsided warmth) and a rounder power-amp
  stage, both 4x oversampled (`drive` 0 clean-ish .. 1 high gain); then a guitar speaker: low cut
  at `low`, a thump at 110 Hz, the boxy 400 Hz range scooped (`scoop` dB), presence (`mid` dB at
  `midFreq`), and a very steep top cut at `tone`. **Its loudness follows its input**: each tick it
  estimates how loud the channel's notes are going in and sets its output to about that, times
  `level` (the master volume: 1 = about as loud as the dry sound), following over about 0.3 s so
  the squash that gives distortion its sustain stays. Feed it a `body: "electric"` string (a
  bridge `pickup` for bite, the neck for warmth), a saw, or a SoundFont guitar.
- `chorus` { rate 0.8 Hz, depth 0.004 s, delay 0.015 s, mix 0.5 }: doubled, wider, shimmering.
- `flanger` { rate 0.25, depth 0.0015, delay 0.002, mix 0.5 }: the sweeping "jet".
- `phaser` { rate 0.4, stages 4, center 900 Hz, depth 700 Hz, Q 0.7, mix 0.5 }: moving notches, a swirl.
- `ott` { depth 0.6, lo 120, hi 2500, threshold -30, down 4, up 3, maxUp 18, gate -70, attack 0.004, release 0.12, gain 0 }: three-band **upward + downward** compression (quiet detail lifted, loud parts squashed, per band), the modern bass "squash". `ott: true` = the defaults. Runs after the phaser. The audio-thread engine does the real upward part; the node engine approximates it with a fixed lift.

Their LFOs run from the start of playback; the right side runs a quarter cycle ahead (width).

### EQ, compressor, ducking

```js
{ inst: "bass", duck: { by: 0, depth: 0.7, release: 0.18 }, eq: { lowCut: 35, low: 2 } },
{ inst: "lead", eq: { lowCut: 180, mid: -3, midFreq: 400, high: 2 }, comp: { threshold: -20, ratio: 4 } }
```

- `eq` { `low` / `mid` / `high` dB, `lowFreq` 200, `midFreq` 1000, `midQ` 1, `highFreq` 5000,
  `lowCut` / `highCut` Hz }: shelves, a bell and cut filters.
- `comp` { `threshold` -18 dB, `ratio` 4, `attack` 0.005 s, `release` 0.15 s, `knee` 6 dB,
  `makeup` 0 dB }: evens the level out (punchier drums, steadier bass).
- `duck` { `by` channel index (or array), `depth` 0..1 (0.6), `attack` 0.005, `hold` 0.02,
  `release` 0.15 }: **sidechain**: each note starting on a `by` channel dips this channel by
  `depth` and lets it swell back (kick and bass stop fighting; the mix "pumps").

### Limiter

`limiter: { ceiling: -0.3, release: 0.1 }`: a brick wall on the song's whole output (all
channels, echo and reverb), with a 3 ms look-ahead. A safety net for peaks, not a volume control
(see [section 3](#3-how-loudness-works)).

### Echo (`delay`, `delay2`)

```js
delay: { time: 3, feedback: 0.35, tone: 3000, pingpong: "right", level: 1 },
channels: [{ inst: "lead", send: 0.4 }, ...],          // or an instrument's own `send`
```

A tempo-synced echo on a send. Channels (or instruments) choose how much they send (`send`
0..1, default 0).

| field | meaning | default |
|-------|---------|---------|
| `time` | delay in rows (3 = dotted 8th at rowsPerBeat 4, 4 = quarter); follows tempo changes | 3 |
| `feedback` | 0..0.9: how much of each repeat comes back | 0.35 |
| `tone` | lowpass (Hz) on every pass: repeats darken like tape | 3000 |
| `pingpong` | `"left"` / `true`: repeats alternate, first on the left; `"right"`; `false`: each side echoes itself | `"left"` |
| `level` | wet level | 1 |

`delay2` is a second echo with its own timing (fed by `send2`), e.g. a tight slapback on an arp
while the lead keeps a long echo. `Wxx` re-times only the first. With a swung groove, a
quarter-note `time` (4) keeps every repeat on the same spot in the beat. The echo runs after the
playback volume, so `stop()` and `setVolume()` act on the tails, and a finished song lets its
echo ring out.

### Reverb

```js
reverb: { decay: 1.8, size: 1, damp: 5000, predelay: 0.01, width: 1, level: 1 },
channels: [{ inst: "lead", reverb: 0.3 }, ...],        // or an instrument's own `reverb`
```

A room / hall on a send: `reverb` 0..1 per channel or instrument (the instrument's wins for its
notes). `decay` = seconds for the tail to fade 60 dB, `size` 0.6..1.6 (bigger = sparser, roomier),
`damp` = Hz the tail darkens above, `predelay` seconds, `width` 0..1, `level` wet level. Reverb is
the strongest "distance" cue: a lot of it pushes an instrument far away.

### Automation

```js
automation: [
    { ch: 0, param: "cutoff", points: [[8, 0, -3], [15, 15, 2]] },   // [order, row, value]
    { ch: 2, param: "volume", points: [[0, 0, 0], [4, 0, 1]] },      // fade in over 4 patterns
    { ch: [3, 4], param: "reverb", points: [[0, 1], [64, 0]] }        // [songRow, value]
],
```

Smooth changes over many bars, interpolated tick by tick (the first value holds before the
first point, the last after the last). Per channel (`ch`: index or array):

| param | value |
|-------|-------|
| `cutoff` | octaves added to the channel's filter (needs a filter) |
| `volume` | 0..1, times the channel's volume |
| `pan` | -1..1, added to the channel's pan |
| `fm` | times the FM index |
| `lfo` | times the filter LFO depth |
| `send` / `reverb` | times the echo / reverb send |

It acts on the channel's synth voices (SoundFont notes and notes left ringing keep their own).

### Swing

```js
swing: 0.5                          // off-16ths land half a row late
swing: { amount: 0.5, unit: 2 }     // swung 8ths
```

Applied to every channel at once (notes, effects, echo), so the whole band swings together. In
each pair of `unit`-row steps the off-beat lands `amount` rows late (0 straight .. 0.95); beats
stay put and the song's length doesn't change. Prefer it to delaying notes with `EDx`.

---

## 10. Playback and API

### Transport

```js
const handle = tracker.play(song, { volume: 0.9, loop: false, onEnd, onRow, startOrder, startRow, lookahead });
handle.stop();  handle.pause();  handle.resume();
handle.setVolume(0.5);
handle.setMute(channelIndex, true);
handle.setSolo(channelIndex, true);   // while any solo is on, only soloed channels sound
handle.isPlaying;  handle.isPaused;
handle.position;   // { order, row, tick, pattern }: what is being heard now
handle.orderIndex; handle.row;
```

- `onRow(orderIndex, row, audioTime)` fires per row (to drive visuals): on the audio-thread
  engine as the row plays, on the node engine when it's scheduled (ahead of it).
- `onEnd()` fires when a non-looping song finishes.
- `tracker.setVolume(0..1)` (master), `tracker.stopAll()`, `tracker.songDuration(song)` (one
  pass, in seconds, without playing).

**Starting mid-song.** `startOrder` (order index) and `startRow` start anywhere. Every `Fxx`
tempo / speed change before that point is replayed first, so the song comes in at the right
tempo; pattern loops and jumps before it are not simulated.

**One-shot sound effects.**

```js
tracker.playSfx({ inst: { wave: "saw", adsr: [0.001, 0.12, 0, 0.04], gain: 0.5 }, note: "A-5", len: 1, slide: -30, vol: 0.6 });
// or a tiny song object ({ patterns, order }) for multi-note SFX (a coin, a jingle)
```

### AudioManager

```js
audio.createSound("song", songData, "tracker");   // register (at load time)
audio.unlock();                                  // on the first user gesture
const instance = audio.play("song");             // a wrapper
instance.trackerHandle;                          // the real handle (mute / solo / position)
audio.stopSound("song");
```

The tracker is created lazily at `audio.tracker`. Load `actiontracker.js` after
`audiomanager.js` and before your game script. `ActionAudioManager.engine` (set before
`unlock()`): `"auto"` (the audio-thread engine, falling back to nodes), `"worklet"` (same), or
`"nodes"`.

**Warm-up.** Registering a song with `createSound` prepares what its first play would otherwise
do on the spot: SoundFont loading starts, and every string / piano sound's level is measured
(about 1 ms each, on the main thread). A song played without being registered does this on its
first play. `ActionTracker.warmStrings(song)` does the string part by hand.

### Offline render / WAV export

```js
const buffer = await audio.render("song", { mute: [false, true], onProgress: (p) => {} });
const blob = ActionAudioManager.encodeWav(buffer);     // 16-bit stereo WAV
```

Renders one pass of a registered sound (by name) or a song object, much faster than real time,
ending on the song's last tick. Same output as live playback, at the song's own level (not the
AudioManager's master volume). Options: `startOrder`, `startRow`, `volume` (1), `sampleRate`,
`mute` / `solo` (arrays by channel), `onProgress(0..1)`. Loads the soundfont if the song needs it.

---

## 11. The two engines

**The audio-thread engine** (the default, `engine = "auto"`) runs the whole tracker inside an
AudioWorklet: the same sequencer code, one tick at a time at its exact sample frame. Nothing on
the page (UI, game logic, garbage collection, a dropped frame) can make a note late, and there is
no lookahead. Exports use it too.

**The node engine** (`engine = "nodes"`, or when the worklet can't load) runs the sequencer on
the main thread: a 25 ms timer schedules Web Audio nodes a little ahead on the audio clock
(0.12 s, or 0.1 s with SoundFont channels). A main-thread stall longer than that makes notes late.
For music that must shrug off long stalls, `play(song, { lookahead: 0.5 })` raises it for that
playback only: the start isn't delayed, stop / pause / volume / mute / solo stay instant,
`position` reports what's audible, `onRow` fires up to `lookahead` early. Don't use it for music
that must react to gameplay mid-song (queued rows are committed).

**What's the same:** every feature, and the sound, closely. Strings and the piano play the same
generated samples in both; the amp's loudness estimate, strum, pedals and levels are computed by
the shared sequencer code.

**What differs:**
- **Strings and the piano** are made as they play in both, differently. The audio-thread engine
  makes a chunk at a time as it reads. The node engine can't add to a sample once it's playing,
  so it plays each note as a relay of short buffers, each made just before it's due and starting
  exactly where the last ends: made up to what the song has already scheduled (so pitch moves are
  known), and kept fed about 0.2 s ahead by a timer for notes still ringing after their song
  stops. A main thread frozen longer than that can run a ringing string dry.
- **Compressor and limiter**: computed exactly on the audio thread; the node engine uses Web
  Audio's DynamicsCompressorNode (close, not identical).
- **SoundFont drum channels** share MIDI channel 9: on the audio thread each drum channel's notes
  go through its own mix; in the node engine the first drum channel's mix carries all of them.
- **Offline render** with the node engine schedules the whole song first, then renders; slower
  than the audio-thread render, same result.
- Web Audio quirks the node engine works around: every trip round a feedback loop gains an extra
  128 frames, so echo / reverb loops are set 128 frames short; oscillators that must stay in
  phase (FM, `osc` layers) start on a 128-frame block (at most ~3 ms late); and Chrome's
  DynamicsCompressorNode adds its own make-up gain, which is taken back off.

---

## 12. Gotchas

- `A04` slides **down** (x = up, y = down). Same for `Pxy` (x right, y left).
- Wavetables (`wave: "table"`) are band-limited for the pitch the note **starts** at, so a slide of several octaves keeps that note's brightness. A morph restarts with every note (it runs on the note's own clock). `"nes-short"` noise is pitched: the note you play is the tone you hear; `"nes"` only gets brighter or duller with the note.
- `Bxx` is **hex**; `Dxy`'s row is **decimal digits** (x·10+y).
- `Fxx`: below 0x20 it's speed, from 0x20 it's decimal BPM (`F03` = half-time feel, `F7D` = 125).
- `E9x` / `Rxy` reset every row: put them on **each row** you want retriggered.
- `0xy` arpeggio stops when the next row doesn't repeat it; the instrument's `arp` persists. Cell
  `arp: [...]` cycles per tick, the instrument's per N rows.
- `3xx` needs a note in the cell and a ringing voice: it glides the old voice, no retrigger.
- `---` = effect-only row (the note keeps ringing). `null` = empty (per-row effects reset).
  `OFF` = release. `ECx` = hard cut.
- `E6x`: `E60` marks the loop start; `E62` later jumps back twice, then falls through.
- In string cells, instrument names win over effects: `"C-4 pad"` works, but an instrument named
  like an effect (`"A04"`) hides that effect; use object cells then.
- Note strings need the octave: `"C-5"`, not `"C"`. `Bb-1` is valid.
- `volumeEnv` replaces the ADSR while the voice lives; `fadeout` applies after key-off.
- Chords play only their top note on synth / string / piano channels unless `strum` is set.
- The pedals are **per channel**: a piano spread over three channels needs the pedal on all three.
- Automation holds its first value **before** its first point: an automated lane that also plays
  elsewhere is affected there too. Give automated parts their own channel.
- A big, fast `pitchEnv` on a drum is heard as a "bloop", and any sweep on a snare's tone as a
  "whoop": keep sweeps small and get the attack from short layers (see the recipes).
- `formant` runs a few dB under the dry sound: raise the instrument's `gain`.
- Testing without a browser: mock the AudioContext with Proxy-based no-op nodes
  (`createGain / Oscillator / BufferSource / BiquadFilter / WaveShaper / StereoPanner / PeriodicWave`;
  params need `setValueAtTime / linearRampToValueAtTime / setTargetAtTime / cancelScheduledValues`;
  oscillators need `detune`). The node pump guards 512 ticks per wake-up: when simulating time
  jumps, advance `context.currentTime` in small steps and call `handle._pump()`.

---

## 13. File map

```
actionengine/sound/actiontracker.js       the tracker: sequencer, node engine, shared sound models (strings, piano, amp)
actionengine/sound/actionaudioworklet.js  the audio-thread engine; runs the tracker's code (load actiontracker.js before unlock())
actionengine/sound/audiomanager.js        the "tracker" sound type, getTracker(), render(), unlock(), engine choice
actionengine/sound/soundfont/             ActionSoundFont player + the bundled TimGM6mb soundfont
```
