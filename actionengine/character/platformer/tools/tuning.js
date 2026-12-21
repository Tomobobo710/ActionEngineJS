// actionengine/character/platformer/tools/tuning.js — a live tuning panel GENERATED from config objects: every number and true/false in them gets a
// slider or a tick box without anyone writing UI for it. Pick a section, drag a slider, and whatever reads that config
// changes instantly. "Copy changes" puts only what you changed (vs the defaults) on the clipboard as JSON, ready to paste
// as overrides.
//
//   const tuning = new PlatformerTuning(ui, pc.cfg);                 // the character's config (PLATFORMER_DEFAULTS)
//   tuning.addSource({ name: "weather", target: weather.cfg,          // anything else: a game's own settings
//                      ranges: { "rain.density": { min: 0, max: 1, step: 0.01 } }, labels: { "rain.density": "rain" } });
//   tuning.addToggle("Hat", () => rig.capOn, (v) => { rig.capOn = v; });   // extra tick boxes in the title bar
//   per frame:  tuning.update(dt);  tuning.draw();                   // toggle() shows / hides it
//
//   PlatformerTuning.forCharacter(ui, pc)   // all of a PlatformerCharacter: its config plus model size and sound
//
// A source: { name, target (the live object), defaults (what "changed" and Reset compare to; default: a copy of target
// when added), skip: [top-level keys to leave out], ranges: { "path.to.value": { min, max, step } }, labels: { path: text },
// choices: { "path.to.value": ["word", ...] } }. Numbers get sliders, true/false tick boxes, words listed in choices
// drop-downs; other words and lists are left out.
// Paths in ranges / labels are dotted, starting at the section (the top-level key). Values without a range get one
// guessed from their default.

class PlatformerTuning {
    constructor(ui, cfg, options = {}) {
        this.ui = ui;
        this.x = options.x !== undefined ? options.x : 8;
        this.y = options.y !== undefined ? options.y : 8;
        this.w = options.width || 330;
        this.h = options.height || 640;
        this.perPage = options.perPage || 11;
        this.visible = false;
        this.sources = [];
        this.sections = [];                              // [{ src, key }]
        this.toggles = [];                               // extra title-bar tick boxes
        this.section = 0;
        this.page = 0;
        this.controls = [];
        // the character's config: body sizes objects built at construction, so it can't change live
        if (cfg) this.addSource({ name: "character", target: cfg, defaults: platformerMergeConfig(PLATFORMER_DEFAULTS, {}), choices: PLATFORMER_CHOICES, ranges: options.ranges, labels: options.labels });
        this._build();
        const g = this.sections.findIndex((s) => s.key === "ground");
        if (g >= 0) { this.section = g; this._rebuildDropdown(); this._rebuildRows(); }
        this.setVisible(false);
    }

    // ---- extension ----
    addSource(src) {
        const s = { name: src.name || "settings" + this.sources.length, target: src.target, skip: src.skip || [], ranges: src.ranges || {}, labels: src.labels || {}, choices: src.choices || {} };
        s.defaults = src.defaults || JSON.parse(JSON.stringify(src.target));
        this.sources.push(s);
        for (const key of Object.keys(s.defaults)) {
            const v = s.defaults[key];
            if (s.skip.includes(key) || !v || typeof v !== "object" || Array.isArray(v)) continue;
            this.sections.push({ src: s, key });
        }
        if (this.dropdown) { this._rebuildDropdown(); this._rebuildRows(); }
        return this;
    }

    addToggle(label, get, set) {
        const i = this.toggles.length, ui = this.ui;
        const t = ui.makeToggle({ x: this.x + this.w - 90 - i * 80, y: this.y + 12, label, checked: !!get(), zIndex: 60, clickableLabel: true, onChange: (v) => set(!!v) });
        this.toggles.push(t);
        this._applyVisibility();
        return this;
    }

    // ---- values ----
    // number / true-false leaves under obj: [{ path: ["jump","backflip","height"], value }], plus words listed in choices
    static leaves(obj, path = [], choices = {}) {
        const out = [];
        for (const k of Object.keys(obj)) {
            const v = obj[k];
            if (typeof v === "number" || typeof v === "boolean" || (typeof v === "string" && choices[path.concat(k).join(".")])) out.push({ path: path.concat(k), value: v });
            else if (v && typeof v === "object" && !Array.isArray(v)) out.push(...PlatformerTuning.leaves(v, path.concat(k), choices));
        }
        return out;
    }
    static get(obj, path) { let o = obj; for (const k of path) o = o[k]; return o; }
    static set(obj, path, v) { let o = obj; for (let i = 0; i < path.length - 1; i++) o = o[path[i]]; o[path[path.length - 1]] = v; }
    // a slider range from the default value (used when the source gives none)
    static guessRange(d) {
        const big = Math.abs(d), max = big === 0 ? 1 : (big <= 1 ? Math.max(1, big * 2) : big * 2.5);
        return { min: d < 0 ? d * 2.5 : 0, max: d < 0 ? 0 : max, step: big === 0 ? 0.01 : (big < 1 ? 0.01 : big < 10 ? 0.05 : 0.1) };
    }

    _sectionLabel(sec) { return this.sources.length > 1 ? sec.src.name + ": " + sec.key : sec.key; }
    _leaves() { const sec = this.sections[this.section]; return sec ? PlatformerTuning.leaves(sec.src.defaults[sec.key], [sec.key], sec.src.choices) : []; }

    // ---- UI ----
    _build() {
        const ui = this.ui, x = this.x, y = this.y, w = this.w;
        this.panel = ui.makePanel({ x, y, width: w, height: this.h, title: "Tuning (T)", zIndex: 50 });
        this._rebuildDropdown();
        this._rebuildRows();
        const by = y + this.h - 46;
        this.prev = ui.makeButton({ x: x + 12, y: by, width: 60, height: 30, text: "<", zIndex: 60, onClick: () => { if (this.page > 0) { this.page--; this._rebuildRows(); } } });
        this.next = ui.makeButton({ x: x + 78, y: by, width: 60, height: 30, text: ">", zIndex: 60, onClick: () => { if ((this.page + 1) * this.perPage < this._leaves().length) { this.page++; this._rebuildRows(); } } });
        this.reset = ui.makeButton({ x: x + 146, y: by, width: 80, height: 30, text: "Reset", zIndex: 60, onClick: () => this.resetSection() });
        this.copy = ui.makeButton({ x: x + 232, y: by, width: 86, height: 30, text: "Copy changes", zIndex: 60, onClick: () => this.copyChanges() });
        this.pageLabel = ui.makeLabel({ x: x + 12, y: by - 22, width: w - 24, height: 18, text: "", fontSize: 12, color: "muted", zIndex: 60 });
        this._rebuildRows();
    }

    _rebuildDropdown() {
        if (this.dropdown) this.ui.remove(this.dropdown.id);
        this.dropdown = this.ui.makeDropdown({
            x: this.x + 12, y: this.y + 44, width: this.w - 24, label: "Section", zIndex: 60,
            options: this.sections.map((s, i) => ({ label: this._sectionLabel(s), value: i })), selected: this.section,
            onChange: (i) => { this.section = typeof i === "number" ? i : this.sections.findIndex((s) => this._sectionLabel(s) === i); this.page = 0; this._rebuildRows(); }
        });
        this._applyVisibility();
    }

    _rebuildRows() {
        for (const c of this.controls) this.ui.remove(c.id);
        this.controls = [];
        const sec = this.sections[this.section], all = this._leaves(), start = this.page * this.perPage, rows = all.slice(start, start + this.perPage);
        const x = this.x + 12, w = this.w - 24;
        let y = this.y + 96;
        for (const leaf of rows) {
            const key = leaf.path.join("."), label = sec.src.labels[key] || leaf.path.slice(1).join(".") || leaf.path[0];
            const cur = PlatformerTuning.get(sec.src.target, leaf.path), set = (v) => PlatformerTuning.set(sec.src.target, leaf.path, v);
            let c;
            if (typeof leaf.value === "string") {
                const words = sec.src.choices[key];
                c = this.ui.makeDropdown({ x, y, width: w, label, zIndex: 56, options: words.map((v) => ({ label: v, value: v })), selected: Math.max(0, words.indexOf(cur)),
                    onChange: (i) => set(typeof i === "number" ? words[i] : i) });
                y += 50;
            } else if (typeof leaf.value === "boolean") {
                c = this.ui.makeToggle({ x, y, label, checked: !!cur, zIndex: 55, clickableLabel: true, onChange: (v) => set(!!v) });
                y += 34;
            } else {
                const r = sec.src.ranges[key] || PlatformerTuning.guessRange(leaf.value);
                c = this.ui.makeSlider({ x, y, width: w, label, min: r.min, max: r.max, step: r.step || 0.01, value: cur, zIndex: 55, onChange: (v) => set(v) });
                y += 42;
            }
            this.controls.push(c);
        }
        if (this.pageLabel) this.pageLabel.text = (all.length ? (start + 1) + "-" + (start + rows.length) + " of " + all.length : "nothing here") + (sec ? "   (section " + this._sectionLabel(sec) + ")" : "");
        this._applyVisibility();
    }

    resetSection() {
        const sec = this.sections[this.section];
        if (!sec) return;
        for (const leaf of this._leaves()) PlatformerTuning.set(sec.src.target, leaf.path, leaf.value);
        this._rebuildRows();
    }

    // Only the values that differ from the defaults, as a nested object. One source: its overrides directly;
    // several: { sourceName: overrides, ... }.
    changes() {
        const all = {};
        for (const src of this.sources) {
            const out = {};
            for (const sec of this.sections) if (sec.src === src) for (const leaf of PlatformerTuning.leaves(src.defaults[sec.key], [sec.key], src.choices)) {
                const now = PlatformerTuning.get(src.target, leaf.path);
                if (now !== leaf.value) {
                    let o = out;
                    for (let i = 0; i < leaf.path.length - 1; i++) o = o[leaf.path[i]] || (o[leaf.path[i]] = {});
                    o[leaf.path[leaf.path.length - 1]] = typeof now === "number" ? +now.toFixed(4) : now;
                }
            }
            if (Object.keys(out).length) all[src.name] = out;
        }
        return this.sources.length === 1 ? (all[this.sources[0].name] || {}) : all;
    }

    copyChanges() {
        const json = JSON.stringify(this.changes(), null, 2);
        try { navigator.clipboard.writeText(json); } catch (e) { /* clipboard may be unavailable */ }
        console.log("[PlatformerTuning] overrides:\n" + json);
        return json;
    }

    // A panel for a whole PlatformerCharacter: its config (every section, body included: the collider rebuilds to match),
    // the hat, the model's size and sound.
    static forCharacter(ui, pc, options) {
        const t = new PlatformerTuning(ui, pc.cfg, options);
        const rig = pc.rig;
        if (rig) {
            t.addToggle("Hat", () => rig.capOn, (v) => { rig.capOn = v; });
            t.addSource({ name: "model", target: { model: rig }, defaults: { model: { scale: rig.scale } }, ranges: { "model.scale": { min: 0.5, max: 2, step: 0.01 } } });
        }
        if (pc.sfx) t.addSource({ name: "sound", target: { sound: pc.sfx }, defaults: { sound: { volume: pc.sfx.volume, enabled: pc.sfx.enabled } }, ranges: { "sound.volume": { min: 0, max: 1, step: 0.01 } } });
        return t;
    }

    setVisible(v) { this.visible = v; this._applyVisibility(); }
    toggle() { this.setVisible(!this.visible); }
    _applyVisibility() {
        const all = [this.panel, this.dropdown, this.prev, this.next, this.reset, this.copy, this.pageLabel, ...this.toggles, ...this.controls];
        for (const c of all) if (c) { if (this.visible) c.show(); else c.hide(); }
    }

    // true while the pointer is over the panel (so the game can ignore that click)
    capturesPointer(x, y) { return this.visible && this.ui.capturesPointer(x, y); }
    update(dt) { if (this.visible) this.ui.update(dt); }
    draw() { if (this.visible) this.ui.draw("gui"); }
}
