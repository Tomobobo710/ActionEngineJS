// demos/notes/notes.js - the panel of the demos: how the thing you just pressed is done. Only the demos need it, the engine doesn't.
//   notes = { id: { title, code, text } }      code: as you would write it in a game      text: what to know (an array of paragraphs)
class DemoNotes {
    constructor(input, gui, notes, first) {
        this.input = input;
        this.gui = gui;
        this.notes = notes;
        this.ids = Object.keys(notes);
        this.id = first || this.ids[0];
        this.open = true;
        for (const [name, key] of [["Hide", "KeyI"], ["Before", "KeyQ"], ["After", "KeyE"]]) input.registerAction("Notes" + name, [key]);
    }

    show(id) { if (!this.notes[id]) throw new Error("no note " + id); this.id = id; }

    update() {
        const pressed = (name) => this.input.isKeyJustPressed("Notes" + name), n = this.ids.length;
        if (pressed("Hide")) this.open = !this.open;
        for (const [name, step] of [["Before", -1], ["After", 1]]) if (pressed(name)) { this.open = true; this.id = this.ids[(this.ids.indexOf(this.id) + step + n) % n]; }
    }

    draw() {
        const g = this.gui, x = 30, y = 60, w = 600, note = this.notes[this.id];
        g.textAlign = "left";
        g.font = "600 16px Segoe UI, sans-serif";
        if (!this.open) { this._text("I: how it's done", x, y + 20, "#ffd24a"); return; }
        // laid out first, so that the panel is as high as it has to be
        const lines = [];
        for (const line of note.code.replace(/^\n+|\s+$/g, "").split("\n")) lines.push(["14px Consolas, monospace", /^\s*\/\//.test(line) ? "#7fa08a" : "#bfe6ff", line, 19]);
        lines.push(["", "", "", 8]);
        g.font = "15px Segoe UI, sans-serif";
        for (const paragraph of [].concat(note.text)) {
            let line = "";
            for (const word of paragraph.split(" ")) {
                if (line && g.measureText(line + " " + word).width > w - 32) { lines.push(["15px Segoe UI, sans-serif", "#e8e8ee", line, 20]); line = word; } else line = line ? line + " " + word : word;
            }
            lines.push(["15px Segoe UI, sans-serif", "#e8e8ee", line, 27]);
        }
        const h = 50 + lines.reduce((sum, l) => sum + l[3], 0);
        g.fillStyle = "rgba(8,10,18,0.78)";
        g.fillRect(x, y, w, h);
        g.fillStyle = "#ffd24a";
        g.fillRect(x, y, 3, h);
        g.font = "600 18px Segoe UI, sans-serif";
        this._text(note.title, x + 16, y + 27, "#ffd24a");
        g.font = "13px Segoe UI, sans-serif";
        g.textAlign = "right";
        this._text("Q E: all " + this.ids.length + "    I: hide", x + w - 14, y + 26, "#9a9aa8");
        g.textAlign = "left";
        let at = y + 56;
        for (const [font, color, text, height] of lines) { if (text) { g.font = font; this._text(text, x + 16, at, color); } at += height; }
    }

    /** [[key, name, on]] along the bottom, in as many rows as they need. */
    buttons(list) {
        const g = this.gui, rows = [[]];
        g.font = "600 17px Segoe UI, sans-serif";
        g.textAlign = "left";
        let x = 30;
        for (const [key, name, on] of list) {
            const w = g.measureText(key + name).width + 30;
            if (x + w > 1570) { rows.push([]); x = 30; }
            rows[rows.length - 1].push([x, w, key, name, on]);
            x += w + 8;
        }
        rows.forEach((row, i) => {
            const y = 884 - (rows.length - i) * 40;
            for (const [x, w, key, name, on] of row) {
                g.fillStyle = on ? "rgba(120,84,0,0.85)" : "rgba(0,0,0,0.55)";
                g.fillRect(x, y, w, 34);
                this._text(key, x + 10, y + 23, "#ffd24a");
                this._text(name, x + 18 + g.measureText(key).width, y + 23, "#fff");
            }
        });
    }

    _text(text, x, y, color) { this.gui.fillStyle = color; this.gui.fillText(text, x, y); }
}
