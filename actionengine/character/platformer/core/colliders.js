// actionengine/character/platformer/core/colliders.js — the character's collision shape(s). The controller asks a collider questions; it never builds shapes.
//
//   cfg.body.collider = "box"    one upright axis-aligned box for everything (walls, floors, ceilings)
//                     = "split"  a wide BODY box from knee height up keeps walls (and your face, cap and arms) away, and a
//                                small FEET box is what you stand on. Walk off an edge and you drop once your feet are past
//                                it, not once a wide box is.
//
// Interface (positions are the FEET, i.e. the centre of the bottom face):
//   cast(x, y, z, dx, dy, dz)  sweep from the feet position by (dx, dy, dz): the first hit {distance, normal, point, body, part}
//                              or null. A zero vector is an overlap test.
//   extent(nx, nz)             half-width along a horizontal direction (how far walls are kept from the centre)
//   minExtent()                the smallest of those (square-on to a wall)
//   fits(x, y, z, standing)    is there room for the collider here (the standing one if `standing`)
//   rest(x, yFrom, yTo, z)     lower the standing collider from yFrom to yTo at (x, z): the feet height it comes to rest at,
//                              or null (no floor in range, or it doesn't fit there)
//   setHeight(h)               standing / crouched
//   depenetrate()              push out of anything that moved into us; returns true if we're still stuck (crushed)

class PlatformerBoxCollider {
    constructor(ctrl) {
        this.c = ctrl;
        const b = ctrl.cfg.body;
        this.hw = b.width / 2; this.hd = b.depth / 2;
        this._stand = new PhysicsBackend.BoxShape(this.hw, b.height / 2, this.hd);
        this._crouch = new PhysicsBackend.BoxShape(this.hw, b.crouchHeight / 2, this.hd);
        this.setHeight(b.height);
    }
    setHeight(h) { this.h = h; this.shape = h === this.c.cfg.body.height ? this._stand : this._crouch; }
    _sweep(shape, cy, x, y, z, dx, dy, dz) {
        const c = this.c, ign = c._castIgnore();
        return c.world.getWorld().shapeIntersect(shape, { x, y: y + cy, z }, { x: x + dx, y: y + cy + dy, z: z + dz }, null, ign);
    }
    cast(x, y, z, dx, dy, dz) { return this._sweep(this.shape, this.h / 2, x, y, z, dx, dy, dz); }
    extent(nx, nz) { return this.hw * Math.abs(nx) + this.hd * Math.abs(nz); }
    minExtent() { return Math.min(this.hw, this.hd); }
    fits(x, y, z, standing) {
        const h = standing ? this.c.cfg.body.height : this.h;
        return !this._sweep(standing ? this._stand : this.shape, h / 2 + 0.01, x, y, z, 0, 0, 0);
    }
    rest(x, yFrom, yTo, z) {
        const h = this.c.cfg.body.height;
        if (!this.fits(x, yFrom, z, true)) return null;
        const hit = this._sweep(this._stand, h / 2, x, yFrom, z, 0, yTo - yFrom, 0);
        return hit ? yFrom - hit.distance + this.c.cfg.body.skin : null;
    }
    depenetrate() {
        const c = this.c;
        for (let i = 0; i < 6; i++) {
            const hit = this.cast(c.pos.x, c.pos.y, c.pos.z, 0, 0, 0);
            if (!hit) return false;
            const n = hit.normal;
            c.pos.x += n.x * 0.04; c.pos.y += n.y * 0.04; c.pos.z += n.z * 0.04;
        }
        return !!this.cast(c.pos.x, c.pos.y, c.pos.z, 0, 0, 0);            // still overlapping: something is crushing us
    }
}

class PlatformerSplitCollider {
    constructor(ctrl) {
        this.c = ctrl;
        const b = ctrl.cfg.body, s = b.split;
        this.bw = s.bodyWidth / 2; this.fw = s.footWidth / 2; this.knee = s.kneeHeight;
        this._feet = new PhysicsBackend.BoxShape(this.fw, this.knee / 2, this.fw);
        this._bodyStand = new PhysicsBackend.BoxShape(this.bw, (b.height - this.knee) / 2, this.bw);
        this._bodyCrouch = new PhysicsBackend.BoxShape(this.bw, Math.max(0.05, b.crouchHeight - this.knee) / 2, this.bw);
        this.setHeight(b.height);
    }
    setHeight(h) { this.h = h; this.body = h === this.c.cfg.body.height ? this._bodyStand : this._bodyCrouch; }
    _bodyCy(h) { return this.knee + Math.max(0.05, h - this.knee) / 2; }
    _sweep(shape, cy, x, y, z, dx, dy, dz) {
        const c = this.c, ign = c._castIgnore();
        return c.world.getWorld().shapeIntersect(shape, { x, y: y + cy, z }, { x: x + dx, y: y + cy + dy, z: z + dz }, null, ign);
    }
    // The feet always collide. The body takes part in sideways and upward moves, and in overlap tests, but not in moves that
    // are mostly DOWNWARD: floors are the feet's business, so the wide body never "stands" on a lip your feet have left.
    cast(x, y, z, dx, dy, dz) {
        const feet = this._sweep(this._feet, this.knee / 2, x, y, z, dx, dy, dz);
        if (feet) feet.part = "feet";
        const down = dy < 0 && -dy > Math.hypot(dx, dz);
        if (down) return feet;
        const body = this._sweep(this.body, this._bodyCy(this.h), x, y, z, dx, dy, dz);
        if (body) body.part = "body";
        if (!feet) return body;
        if (!body) return feet;
        return body.distance < feet.distance ? body : feet;
    }
    extent(nx, nz) { return this.bw * (Math.abs(nx) + Math.abs(nz)); }      // the square body box's reach along (nx, nz)
    minExtent() { return this.bw; }
    fits(x, y, z, standing) {
        const h = standing ? this.c.cfg.body.height : this.h;
        if (this._sweep(this._feet, this.knee / 2 + 0.01, x, y, z, 0, 0, 0)) return false;
        return !this._sweep(standing ? this._bodyStand : this.body, this._bodyCy(h) + 0.01, x, y, z, 0, 0, 0);
    }
    rest(x, yFrom, yTo, z) {
        const hit = this._sweep(this._feet, this.knee / 2, x, yFrom, z, 0, yTo - yFrom, 0);
        if (!hit) return null;
        const y = yFrom - hit.distance + this.c.cfg.body.skin;
        return this.fits(x, y, z, true) ? y : null;
    }
    // Something overlaps us. The feet are pushed out along the contact normal. The body is pushed out SIDEWAYS only: if your
    // knees dropped past a ledge lip, the ledge pushes you off it (it never lifts you back on top of it).
    depenetrate() {
        const c = this.c;
        for (let i = 0; i < 6; i++) {
            const feet = this._sweep(this._feet, this.knee / 2, c.pos.x, c.pos.y, c.pos.z, 0, 0, 0);
            if (feet) { const n = feet.normal; c.pos.x += n.x * 0.04; c.pos.y += n.y * 0.04; c.pos.z += n.z * 0.04; continue; }
            const body = this._sweep(this.body, this._bodyCy(this.h), c.pos.x, c.pos.y, c.pos.z, 0, 0, 0);
            if (!body) return false;
            let nx = body.normal.x, nz = body.normal.z, l = Math.hypot(nx, nz);
            if (l < 0.3 && body.body) {                                          // a flat contact: push away from the thing's centre
                const bb = body.body.getAABB ? body.body.getAABB() : null;
                if (bb) { nx = c.pos.x - (bb.min.x + bb.max.x) / 2; nz = c.pos.z - (bb.min.z + bb.max.z) / 2; l = Math.hypot(nx, nz); }
            }
            if (l < 1e-6) return true;
            c.pos.x += nx / l * 0.04; c.pos.z += nz / l * 0.04;
        }
        return !!this.cast(c.pos.x, c.pos.y, c.pos.z, 0, 0, 0);
    }
}

PlatformerBoxCollider.make = function (ctrl) {
    return ctrl.cfg.body.collider === "split" ? new PlatformerSplitCollider(ctrl) : new PlatformerBoxCollider(ctrl);
};
