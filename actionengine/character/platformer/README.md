# Platformer character controller

A third-person 3D platformer character for ActionEngine:

- **Controller:** a kinematic character that moves itself with swept-shape casts through any engine physics world (`ActionPhysicsWorld3D`). Its moves
  live in a state machine of named actions.
- **Camera:** an orbit/chase camera, with camera zones that level designers place.
- **Character:** a procedurally built, painted, skinned model with procedural animation, a drop shadow and synthesized
  sound effects.
- **Tools:** a live tuning panel generated from the config, and a mesh builder for making skinned models in code.

Every number is in `PLATFORMER_DEFAULTS` and can be overridden per character. Surfaces can override many of them per object
with tags. The controller never reads input itself: it takes a plain-data command each tick, so input can come from a
keyboard, a gamepad, an AI, a recording or the network.

Units are metres, seconds and radians. +y is up. A character facing yaw 0 looks along +z.

---

## Contents

1. [Quick start](#quick-start)
2. [Scripts](#scripts)
3. [PlatformerCharacter](#platformercharacter)
4. [The frame loop](#the-frame-loop)
5. [Input](#input)
6. [Configuration](#configuration)
7. [Abilities](#abilities)
8. [Tags](#tags)
9. [Poles](#poles)
10. [Hanging from ceilings](#hanging-from-ceilings)
11. [Climbing](#climbing)
12. [Moving platforms](#moving-platforms)
13. [Other characters](#other-characters)
14. [Health](#health)
15. [Attacks and hittable objects](#attacks-and-hittable-objects)
16. [Carrying things](#carrying-things)
17. [Enemies](#enemies)
18. [Events](#events)
19. [Actions](#actions)
20. [Controller API](#controller-api)
21. [Camera](#camera)
22. [The character model, animation and sound](#the-character-model-animation-and-sound)
23. [Tuning panel](#tuning-panel)
24. [Mesh builder](#mesh-builder)
25. [Files](#files)

---

## Quick start

```js
class Game {
    constructor(canvases, input, audio) {
        this.input = input;
        this.renderer3D = new ActionRenderer3D(canvases.gameCanvas);
        this.camera = new ActionCamera();

        // the world: any engine physics objects
        this.world = new ActionPhysicsWorld3D();
        this.world.addObject(new ActionPhysicsBox3D(60, 2, 60, 0, new Vector3(0, -1, 0), "#4a5a48", { isVisible: true }));

        // the character: controller + camera + model + shadow + sound
        this.pc = new PlatformerCharacter(this.world, this.renderer3D, {
            position: { x: 0, y: 1, z: 0 },
            audio,                                        // the engine's audio system (omit for no sound)
            config: { ground: { runSpeed: 9 } }           // any overrides of PLATFORMER_DEFAULTS
        });
    }

    action_fixed_update(dt) {
        this.world.fixed_update(dt);                      // physics (and anything moving platforms) first
        this.pc.fixedUpdate(PlatformerInput.sample(this.input, this.pc.camera.inputYaw), dt);
    }

    action_draw(alpha, frameDt) {
        const camInput = PlatformerInput.sampleCamera(this.input);
        this.pc.draw(this.camera, alpha, frameDt, camInput);
        this.renderer3D.render({ camera: this.camera, renderableObjects: [...this.sceneObjects, ...this.pc.getRenderObjects()] });
        this.pc.drawScreenTint(guiCtx, Game.WIDTH, Game.HEIGHT);   // optional: blue screen while the camera is under water
    }
}
```

That is a complete, playable character: run, jump chains, flips, long jump, ground pound, crouch slide, wall kicks, ledge
grabs, swimming, poles, ceiling hangs, attacks, health, and a camera that stays out of walls.

---

## Scripts

ActionEngine's `index.html` and the platformer demo's `demos/platformer/demo.html` already load all of this, right after the engine's
first-person character scripts. To load it yourself, use this order, after the engine:

```html
<script src="actionengine/character/platformer/core/constants.js"></script>
<script src="actionengine/character/platformer/core/colliders.js"></script>
<script src="actionengine/character/platformer/core/controller.js"></script>
<script src="actionengine/character/platformer/core/actions_basic.js"></script>
<script src="actionengine/character/platformer/core/actions_wall.js"></script>
<script src="actionengine/character/platformer/core/actions_swim.js"></script>
<script src="actionengine/character/platformer/core/actions_attack.js"></script>
<script src="actionengine/character/platformer/core/actions_hurt.js"></script>
<script src="actionengine/character/platformer/core/actions_pole.js"></script>
<script src="actionengine/character/platformer/core/actions_climb.js"></script>
<script src="actionengine/character/platformer/core/ranged.js"></script>
<script src="actionengine/character/platformer/core/carrying.js"></script>
<script src="actionengine/character/platformer/core/melee.js"></script>
<script src="actionengine/character/platformer/core/enemies.js"></script>
<script src="actionengine/character/platformer/core/actions_hang.js"></script>
<script src="actionengine/character/platformer/core/camera.js"></script>
<script src="actionengine/character/platformer/core/input.js"></script>
<script src="actionengine/character/platformer/character/paint.js"></script>
<script src="actionengine/character/platformer/mesh/meshbuilder.js"></script>
<script src="actionengine/character/platformer/character/guy.js"></script>
<script src="actionengine/character/platformer/character/rig.js"></script>
<script src="actionengine/character/platformer/character/shadow.js"></script>
<script src="actionengine/character/platformer/core/character.js"></script>
<script src="actionengine/character/platformer/character/animator.js"></script>
<script src="actionengine/character/platformer/character/weapon.js"></script>
<script src="actionengine/character/platformer/character/shots.js"></script>
<script src="actionengine/character/platformer/character/audio.js"></script>
<script src="actionengine/character/platformer/tools/tuning.js"></script>         <!-- optional: the tuning panel -->
```

The demo, `demos/platformer/demo.html` (the root `index.html` runs it too), is Ember Keep, a full level built with the
controller, plus a test arena (`?level=arena`, L switches) with one of every surface, hazard, climbable, pole, ledge,
moving platform, carryable crate and enemy. All six weapons are on the character.

`core/` is all you need for a character with no model, for example an invisible player or your own renderer. Use it with
`rig: false`, or use `PlatformerController` directly.

---

## PlatformerCharacter

`new PlatformerCharacter(world, renderer3D, options)` puts the whole character in one object.

| option | default | meaning |
| --- | --- | --- |
| `position` | `{0, 1, 0}` | spawn, feet position |
| `yaw` | `0` | spawn facing |
| `respawn` | `position` | where death and falling out of the world put you |
| `config` | `{}` | overrides for `PLATFORMER_DEFAULTS` (deep merged) |
| `camera` | `true` | `false`: no camera, for NPCs and extra characters |
| `rig` | `true` | `false`: no model; draw your own from the controller's state |
| `rigOptions` | `{}` | `PlatformerRig` options: `outfit`, `scale`, `animator` |
| `shadow` | `true` | `false`: no drop shadow |
| `audio` | none | the engine's audio system; omit or `false` for no sound |
| `audioOptions` | `{ volume: 0.3 }` | `PlatformerAudio` options |
| `killY` | `-30` | below this height you are put back at `respawn` (`null`: never) |

| member | |
| --- | --- |
| `fixedUpdate(cmd, dt)` | one fixed tick: steps the controller, hands its events to the camera, sound and `listeners`, respawns below `killY` |
| `draw(engineCamera, alpha, frameDt, camInput)` | every frame: places the character between its last two ticks, then updates the camera, model and shadow. `camInput` may be omitted |
| `getRenderObjects()` | the model and shadow objects to render this frame |
| `drawScreenTint(ctx, width, height)` | after rendering: fills a 2D context (the GUI layer) with `camera.underwaterTint` while the camera is under water |
| `teleport(x, y, z)` | move instantly (no interpolated slide, no fall damage) |
| `destroy()` | take the character out of its world |
| `listeners` | array of `fn(event, controller)`, called for every [event](#events) |
| `controller`, `camera`, `rig`, `shadow`, `sfx` | the parts (`camera` / `rig` / `shadow` / `sfx` are `null` when turned off) |
| `cfg` | the live config (same object as `controller.cfg`) |

---

## The frame loop

Physics runs at a fixed rate; the screen draws as often as it can.

- **Fixed tick:**
  1. Move your kinematic platforms.
  2. Step the physics world.
  3. Step the character.

  The character must step *after* the world, so the platforms it stands on have already moved.
- **Draw:** `draw()` puts `controller.renderPos` `alpha` of the way between the character's last two tick positions. The
  camera, model and shadow all read `renderPos`. The physics position `controller.pos` is never moved for drawing.
- **Teleports:** a jump of more than `controller.renderSnapDistance` (3 m) in one tick counts as a teleport, so drawing snaps
  to it instead of sliding there.

If you drive `PlatformerController` yourself, call `step(cmd, dt)` and then `captureRenderState()` each tick, and
`updateRenderPos(alpha)` each frame.

---

## Input

The command is plain data:

```js
{ moveX, moveY,            // the move stick, -1..1 (+y = forward, camera-relative)
  camYaw,                  // the camera's input yaw (camera.inputYaw): the frame the stick is read in
  run,                     // held: run (a tilted analog stick runs by how far it's tilted)
  jumpPressed, jumpHeld,
  crouch, crouchPressed,   // crouch in the air = ground pound
  attackPressed }
```

- `PlatformerInput.sample(input, camYaw, bindings)` builds one from the engine's input.
  - `bindings` override `PlatformerInput.DEFAULT_BINDINGS`: `forward`, `back`, `left`, `right`, `jump`, `run`
    (logical engine actions), `crouchKey` (default `"KeyC"`, read raw: its engine action is shared with the gamepad's
    Select), plus `attackKey` (a raw key), `attackPad` (a gamepad button) and `crouchPads` (gamepad buttons that also
    crouch; default `[4, 5]`, the L1 and R1 bumpers), `aimPads` (gamepad buttons held to aim; default `[6]`, L2). The
    right mouse button also aims while the cursor is locked. The command's `aim` is true while aiming is held.
    `weaponKey` (default `"KeyG"`) and `weaponPads` (default `[3]`, Y / Triangle) put the ranged weapon out and away
    (`weaponPressed`). `firePads` (default `[7]`, R2; the left mouse button also fires while the cursor is locked) set
    `firePressed` and `fireHeld`; `reloadKey` (default `"KeyR"`) and `reloadPads` (default none) set `reloadPressed`. With the weapon
    out, the attack button reloads instead of attacking. Weapons (with `setWeapons`): `weaponWheel` (default true: the scroll wheel steps
    through them), `weaponNextPads` (default `[8]`, Select: the next one) set `weaponStep`; `weaponKeys` (default
    `"Digit1"`..`"Digit9"`) pick one directly (`weaponSelect`, 0-based, -1 none).
  - Give each local player their own bindings; their presses never interfere.
- `PlatformerInput.sampleCamera(input, bindings, capturesPointer)` reads the camera controls.
  - Clicking the game locks the cursor, and then the mouse turns the camera; Esc unlocks it (a browser rule).
    `capturesPointer(x, y)` (optional) returns true where your UI takes the click, so clicking a panel doesn't lock.
  - `PlatformerInput.lockPointer()` / `unlockPointer()` / `isPointerLocked()`: unlock when your UI opens, lock again when
    it closes (locking only works from a click or key press). `PlatformerInput.pointerLock = false` never locks on a click.
  - It returns the right stick, the locked mouse, plus Q/E turn, Z zoom, F angle and V or R3 look toggle (defaults
    in `PlatformerInput.CAMERA_BINDINGS`).
  - The camera applies its own stick dead zone (`camera.stickDeadzone`).
- `PlatformerInput.neutral(camYaw)` returns a command that does nothing, for cutscenes, frozen states and tests.

---

## Configuration

`PLATFORMER_DEFAULTS` holds every tunable, grouped into sections.

- **Per character:** pass overrides as `config`. `platformerMergeConfig(PLATFORMER_DEFAULTS, overrides)` deep-merges them
  into a fresh copy.
- **Live:** the controller reads its config every tick, so changing `controller.cfg` takes effect immediately. That's how the
  tuning panel works.
- **Jump heights:** given in metres and converted to launch speeds from gravity, so changing gravity doesn't change how high
  you jump.

| section | what it tunes |
| --- | --- |
| `body` | collider: `collider` (`"box"`, or `"split"`: a wide body for walls plus narrow feet for floors), `width`, `depth`, `height`, `crouchHeight`, `skin`, `split.*`. Changing it rebuilds the collider |
| `abilities` | every move on/off (see [Abilities](#abilities)) |
| `characters` | collision with other characters: `solid`, `collide` |
| `gravity` | `value` (m/s², `null` = the physics world's), `terminalSpeed` |
| `ground` | walk/run speed, acceleration, friction, turning, `maxSlopeDeg`, `stepHeight`, `stepDown`, skid, crawl |
| `jump` | every jump's height and speed: single, double, triple, side flip, backflip, long jump, cartwheel; coyote time, input buffer, chain window |
| `air` | air control and top speed |
| `groundPound` | spin time, fall speed, minimum height |
| `crouchSlide` | the crouch slide and the long jump out of it |
| `wall` | what counts as a wall, wall slide, wall kick, wall push and shimmy |
| `ledge` | grab reach, hang, shimmy, mantle, climb down off edges |
| `steep` | sliding down slopes too steep to stand on, and the steep jump |
| `swim` | float depth, surface and underwater speeds, steering (`"camera"` or `"tank"`), breath, wading |
| `pole` | catching, climbing, sliding, spinning, the handstand on top |
| `hang` | hanging from ceilings: what catches one, hang height, hand-over-hand speed, letting go (see [Hanging from ceilings](#hanging-from-ceilings)) |
| `climb` | climbing `climbable` faces: speeds, grabbing on, climbing down from the top (see [Climbing](#climbing)) |
| `attack` | the punch / kick combo, jump kick, dive and belly slide, slide kick, sweep, ground pound hit, stomps |
| `health` | max health, invulnerability, knockback, fall damage, lava, respawn |
| `bonk` | running or flying into walls at speed |
| `squish` | being crushed by something coming down or closing in |
| `push` | pushing dynamic props |
| `platform` | how much of a moving platform's motion you keep and turn with |
| `shadow` | drop shadow mode (`"drop"`, `"sun"`, `"hybrid"`) and look |
| `animation` | pose easing rates, crossfade times, foot IK, arm hang, pole handstand height, the ceiling-hang pose (`hangLift`, `hangHandDrop`, `hangTilt`) |
| `camera` | everything about the camera, and the underwater screen tint (see [Camera](#camera)) |

Settings that take one of a few words are listed in `PLATFORMER_CHOICES`, so the tuning panel can show them as dropdowns.

---

## Abilities

`config: { abilities: { wallKick: false } }` switches a move off. With every ability off the character still walks, falls
and lands.

`skid`, `crouch`, `backflip`, `longJump`, `cartwheel`, `doubleJump`, `tripleJump`, `sideFlip`, `groundPound`, `wallPush`,
`wallShimmy`, `wallSlide`, `wallKick`, `ledgeGrab`, `mantle`, `steepSlide`, `swim`, `pushProps`, `punch`, `jumpKick`, `dive`,
`rollout`, `slideKick`, `sweep`, `stomp`, `bonk`, `squish`, `pole`, `poleTop`, `hang`, `climb`, `ranged`, `carry`

The jump off a pole belongs to `pole`, not `wallKick`: it reuses the kick's motion and still works with `wallKick: false`.

---

## Tags

Tags go on a physics object's body: `obj.body.tags = { ... }`. Untagged geometry is solid, standable and grabbable. Tags
that mirror a config value override it on that object only; everywhere else the character's config applies.

| tag | meaning |
| --- | --- |
| `water: true` (+ `level`) | a swim volume. The water line is the top of its bounds, or `level`. Give it `collisionMask: 0` so props fall through it |
| `passable: true` | the character walks through it (triggers, decorations) |
| `damage: n` or `{ amount, knockSpeed, knockHeight }` | touching it hurts and knocks you away from its centre |
| `lava: true` or `{ damage, height }` | standing on it burns and launches you up (defaults: `health.lavaDamage`, `health.lavaBoostHeight`) |
| `slippery: 0..1` | ice: you keep your momentum and steer slowly; slides go further and faster downhill, skids and braking take longer (1 = very slippery; `ground.iceSlideKeep`, `iceSlidePull`, `iceStop`) |
| `speed: k` | walk, run and crawl speed multiplier (mud, deep sand: below 1) |
| `bounce: metres` | landing on it throws you up this high |
| `conveyor: { x, z }` | standing on it carries you at this velocity (m/s) |
| `soft: true` | landing on it never hurts (no fall damage), like water |
| `maxSlopeDeg: deg` | how steep it can be and still be stood on (default `ground.maxSlopeDeg`). Lower makes slide-only slopes |
| `wallKick: false` | can't be wall-kicked off |
| `wallSlide: false` | can't be wall-slid down |
| `ledgeGrab: false` | its edges can't be grabbed (set it on the wall or the top) |
| `inheritVelocity: k` | moving bodies: share of its velocity you keep when you leave it (default `platform.inheritVelocity`) |
| `turnWithPlatform: k` | moving bodies: share of its turning applied to your facing (default `platform.turnWithPlatform`) |
| `pushable: true \| false` | props: always pushable whatever the weight, or never (default: up to `push.maxMass`) |
| `pushSpeed: m/s` | props: how fast it goes when pushed (default: `push.speed`, slower the heavier it is) |
| `pole: true` or `{ ... }` | climbable (see [Poles](#poles)) |
| `hangable: true` | its underside can be hung from (see [Hanging from ceilings](#hanging-from-ceilings)) |
| `climbable: true` | its faces too steep to stand on can be climbed (see [Climbing](#climbing)) |
| `cameraZone: { ... }` | an invisible box that steers the camera while you're inside (see [Camera](#camera)) |
| `hittable: true` (+ `onHit`) | attacks hit it (see [Attacks](#attacks-and-hittable-objects)) |

The controller looks tags up through `controller.tagsOf(body)`, which accepts either the engine body or the raw body a physics query returns.

---

## Poles

A pole is any physics object tagged `pole`. Flagpoles, trees and masts are all just poles. Jump or fall into one to catch
it. Once on it:

- stick up climbs;
- stick down slides down, spinning faster the longer you hold it;
- stick sideways turns you round the pole;
- jump kicks off it;
- crouch lets go;
- at the top, push up to do a handstand.

```js
flagpole.body.tags = { pole: true };      // everything read from the object's bounds
tree.body.tags = { pole: { x, z, radius: 0.28, radiusTop: 0.1, top: 11, handstand: false } };
```

`pole: true` reads everything from the object: the axis is the middle of its bounds, it runs from the bottom to the top of
its bounds, and its radius is half its narrower side. Or give any of these:

| option | meaning |
| --- | --- |
| `x`, `z` | the axis, when the object isn't centred on it (a tree whose branches lean) |
| `bottom`, `top` | where the pole starts and ends; the handstand happens at `top` |
| `radius` | its radius |
| `radiusTop`, `taperFrom`, `taperTo` | a tapering trunk: `radius` at height `taperFrom` to `radiusTop` at `taperTo` (default: bottom and top) |
| `handstand` | `false`: no handstand on top (a tree whose top is in its branches) |
| `solid` | `false` for a looks-only pole you can pass through (you hold on closer) |

Poles are read when objects are added to the world, so they shouldn't move.

---

## Hanging from ceilings

Any physics object tagged `hangable` can be hung from by its underside: a grate, a beam, the bottom of a bridge.

```js
grate.body.tags = { hangable: true };
```

Rise into its underside and you catch it. By default only a single or double jump catches it (`hang.grabFrom: "jumps"`);
`"rising"` lets any upward move catch it. Once you're hanging:

- for the first `hang.settleTime` seconds you hang still;
- the stick moves you hand over hand: you turn toward the stick and go at up to `hang.speed`;
- jump lets go (with `hang.holdToStay: true` you hold jump to stay on instead, and letting go of it drops you);
- crouch drops you into a ground pound;
- moving off the edge of the hangable part drops you;
- where the floor comes too close under the ceiling (`hang.minRoom`) you stop instead of going on.

A moving hangable object carries you with it, the same as a moving platform, so a ferris wheel's gondolas or a swinging
beam can be ridden. Letting go drops you straight down; you don't keep its motion.

| setting | default | meaning |
| --- | --- | --- |
| `grabFrom` | `"jumps"` | `"jumps"`: only a single or double jump catches a ceiling; `"rising"`: any upward air move |
| `grabReach` | `0.35` | a hangable underside this close above your head catches you |
| `hangDrop` | `1.5` | your feet hang this far below the ceiling (your height, so your top touches it) |
| `settleTime` | `1.0` | seconds before you can move after catching on |
| `holdToStay` | `false` | hold jump to stay on |
| `speed`, `accel`, `turnRate` | `0.93`, `6.9`, `5.9` | hand-over-hand top speed (m/s), how fast you reach it and stop, turning (rad/s) |
| `stepLength` | `0.45` | metres per hand step (a `hangStep` event each) |
| `minRoom` | `1.55` | the floor must be at least this far below the ceiling |
| `regrabDelay` | `0.35` | after letting go, seconds before you can catch a ceiling again |

The model hangs by one hand with the palm on the ceiling, dangling off it, and swaps hands each step. Its arms are short
for its height, so it is drawn raised in its box (`animation.hangLift`) and its head pokes into the ceiling.

---

## Climbing

Any physics object tagged `climbable` can be climbed on its faces that are too steep to stand on: from just past its
standable slope (its `maxSlopeDeg` tag, else `ground.maxSlopeDeg`) up to straight up and down. Its floors stay floors, and
faces that lean out over you aren't climbable.

```js
cliff.body.tags = { climbable: true };
```

- **Getting on:** walk into a climbable face for `climb.grabDelay`, jump or fall into one while moving toward it, land on a
  climbable steep slope, or walk slowly off the top of one: you go over the edge and climb down onto it.
- **Moving:** stick up and down climbs (up the slope on a slanted face), stick sideways moves along it. Sideways round an
  outside corner of a vertical face carries on onto the next face; into an inside corner turns onto it; round pillars
  and curved walls it follows the surface.
- **Edges:** at the sides of the climbable part, or the bottom of a face that ends in mid-air, you stop.
- **Getting off:** climb down until your feet reach the ground; climb up to a top you can stand on and you pull yourself up
  (the `mantle`); jump to kick straight off the face (a wall kick); crouch to let go and drop.

| setting | default | meaning |
| --- | --- | --- |
| `speed`, `sideSpeed` | `1.4`, `1.1` | climbing up and down, and sideways (m/s, full stick) |
| `grabDelay` | `0.15` | seconds of walking into a face before you start climbing it |
| `grabReach` | `0.35` | a face this far beyond your box can be grabbed |
| `maxOverhang` | `0.05` | faces whose normal points down by more than this aren't climbable |
| `regrabDelay` | `0.35` | after letting go or kicking off, seconds before you can grab again |
| `topReach` | `0.35` | the top must be standable this far in from the face to pull yourself up |
| `climbOnMaxSpeed`, `climbOnMinDrop` | `2.8`, `1.0` | walking off a climbable top slower than this, over a drop at least this deep, climbs down onto it |
| `onTime` | `0.5` | seconds the climb down from the top takes |

The arena has a climbing gym north of the spawn: a sheer 12 m wall, 60 and 75 degree slabs, an L of walls with inside and
outside corners, a round pillar, a wall under a roof too steep to stand on, a climbable wall beside a plain one, and a
climbable panel that ends 3 m above the ground.

---

## Moving platforms

Anything kinematic or dynamic you stand on or hang from (a ledge or a `hangable` ceiling) carries you, however it is moved. Its rotation turns you with it.
When you leave it you keep its velocity (`platform.inheritVelocity`, or the body's `inheritVelocity` tag). Something moving
into you from the side pushes you out of the way. Something closing on you from above or both sides squishes you.

A moving platform is any kinematic physics object (`kinematic: true`). Move it however you like, before
`world.fixed_update` each tick; the character only reads the pose and velocity of what it's on. Setting the body's
velocity to match its motion makes riding it smoothest.

---

## Other characters

Characters bump into each other by default. Each controller keeps an invisible box in the physics world:

- the physics solver ignores it, so props are never shoved by it;
- other characters' movement checks hit it;
- cameras see through it.

Characters block each other, can stand on each other's heads and be carried, and a solid character shoves a non-solid one
that still collides.

| config | meaning |
| --- | --- |
| `characters.solid` | others bump into this character and can stand on it |
| `characters.collide` | this character bumps into others that are solid |

Both can be changed live. Call `destroy()` to remove a character. For an NPC, use `camera: false` and feed `fixedUpdate` a
command from your AI.

---

## Health

`health.enabled` turns the whole system on or off.

- **Getting hurt:** `controller.hurt(amount, from, opts)` damages and knocks the character back from `from` (an object, or
  a point `{ x, z }`). `heal(n)` restores health.
- **Invulnerability:** after a hit the character can't be hurt for `health.invulnTime` seconds, and the model flashes.
- **Fall damage:** falls higher than `health.fallMinHeight` hurt, except into water or onto `soft` surfaces.
- **Death:** at 0 health the character dies. After `health.respawnDelay` it comes back at `controller.respawnPoint` with
  full health.

---

## Attacks and hittable objects

Every attack except the ground pound comes from the attack button:

| situation | attack |
| --- | --- |
| on the ground, slow | the punch, punch, kick combo |
| on the ground, fast | a dive |
| crouching, moving | a slide kick |
| crouching, still | a sweep |
| in the air, slow | a jump kick |
| in the air, fast | a dive |

The ground pound hits around you on landing. Landing on a hittable object from above is a stomp, and it bounces you.

Tag an object `obj.body.tags = { hittable: true, onHit(object, info) { ... } }`. Each attack hits each object at most
once. `info` is:

```js
{ type,          // "punch", "kick", "jumpKick", "dive", "slideKick", "sweep", "groundPound", "stomp"
  dir: { x, z }, // away from the character
  strength,
  by }           // the controller
```

A thrown thing hits too, with `type: "thrown"` (see below).

---

## Carrying things

Tag an object `obj.body.tags = { carryable: true }` for a light thing, or `{ carryable: { heavy: true } }` for a heavy
one. Options on the tag: `heavy`, `mass` (its mass once thrown), `throwSpeed`, `throwUp`, `hold: { y, z }` (where its
middle is held, from the feet, +z forward), and hooks `onPickUp(object, ctrl)`, `onThrow(object, ctrl)`,
`onDrop(object, ctrl)`.

| | light | heavy |
| --- | --- | --- |
| attack, facing it, close | pick it up | pick it up (slower) |
| held | in front, both hands | overhead, hands under it |
| moving | `carry.lightSpeed` of top speed; jump and fall | `carry.heavySpeed`; no jump; falling drops it |
| attack | throw (from the air too) | a slower, shorter throw |
| crouch | standing still: put it down; moving: drop it | put it down |

Any action without `canCarry: true` (or, for a heavy thing, `canCarryHeavy: true`) drops what you hold, so a ledge
grab, swim or dive lets go. Picking something up puts the ranged weapon away, and the weapon can't be drawn while
carrying. While held, the object is static, collides with nothing and is moved to the hold point every tick; thrown, it
is a physics body again, and for `carry.hitTime` it hits hittable things it touches (`onHit` with `type: "thrown"`,
`thrown`: the object, `strength`: `carry.throwStrength` / `heavyThrowStrength`). All timings, speeds and distances are
in `cfg.carry`; the ability is `carry`. `controller.holding` is `{ object, heavy, half, t }` or null.

---

## Enemies

`core/enemies.js` (`PlatformerEnemies`): cartoon baddies that wander, notice the player, chase and attack. Each is a
kinematic box in the physics world tagged `hittable`, so every attack the player has reaches it (punches, kicks, weapon
swings, shots, thrown things, stomps), the player can stand on it, and the camera sees past it (`cameraSeeThrough`).
Their attacks call `controller.hurt(amount, from)`, so a raised shield blocks them and the player is knocked away.

```js
const enemies = new PlatformerEnemies(world, { sfx: character.sfx });
enemies.add("stomper", 4, 0, 8);                       // a type name (or a type object), position, then overrides
enemies.add("bruiser", 10, 0, 8, { hp: 6, yaw: Math.PI });
enemies.attach(character);                             // all come back, at full health, when the player respawns
// every fixed tick, BEFORE world.fixed_update:  enemies.fixedUpdate(dt, character.controller)
// every frame:                                  enemies.update(alpha, frameDt); scene.push(...enemies.getRenderObjects())
```

| type | size | attack | stomp | hits |
| --- | --- | --- | --- | --- |
| `stomper` | half your height | walks into you (1) | flattens it | 1 |
| `spitter` | your height | keeps its distance, puffs up, lobs a fireball (1) | one hit | 2 |
| `bruiser` | 1.5 times your height | walks up, winds up a haymaker (2, big knockback); back off and it whiffs | stuns it | 4 |

A type is plain data (see the comment at the top of the file and `PlatformerEnemies.TYPES`): `height`, `width`, `hp`,
speeds, `sight`, `home` (how far it strays), `attack` (`kind: "touch" | "spit" | "punch"` with its damage, range and
timings), `stomp` (`"die" | "hurt" | "stun" | "none"`), `sounds`, and `look`: a list of balls and boxes, each
`[colour, x, y, z, halfX, halfY, halfZ, roll, role, shape]` in a 1 m tall model facing +z. `role` animates a part
(`body`, `mouth`, `handL`, `handR`, `footL`, `footR`). To make a new baddie, copy a type, change the numbers and colours,
and pass it to `add`. Bouncing on an enemy's head counts as one stomp until you've moved off it. Parts in a colour listed
in `PlatformerEnemies.GLOW` glow.

---

## Events

During each tick the controller adds events to `controller.events`. `PlatformerCharacter` hands them to the camera, the
sound and your `listeners`, then clears the list. Each event is `{ type, ...data }`:

| type | data | when |
| --- | --- | --- |
| `jump` | `kind` (`jump`, `doubleJump`, `tripleJump`, `sideFlip`, `backflip`, `longJump`, `cartwheel`, `steepJump`, `rollout`, `waterJump`, `poleTopJump`) | any jump |
| `land` | `speed` | touching down |
| `step` | `height` | walking up a step |
| `skid` | | a skid starts |
| `wallSlide`, `wallKick` (`count`), `wallPush`, `wallShimmy` | | wall moves |
| `ledgeGrab`, `mantle`, `ledgeClimbDown` | | ledge moves |
| `steepSlide` | | sliding down a steep slope |
| `poleGrab`, `poleTop` | | catching a pole; the handstand |
| `hangGrab`, `hangStep` | | catching a ceiling; each hand step along it |
| `climbGrab`, `climbDown` | | grabbing a climbable face; climbing down onto one from its top |
| `draw`, `holster` | `instant` (holster forced by a move) | the ranged weapon out / away |
| `fire` | `x, y, z, dir` | a shot leaves the muzzle |
| `dryFire`, `reload`, `reloaded` | `reloaded`: `loaded, spare` | fired empty / a reload starts / finishes |
| `shotHit` | `point, normal, name, object, hittable` | a shot hit something (hittable things also get `onHit` with `type: "shot"`) |
| `weaponSwitch` | `index, name` | a different weapon is now the current one |
| `pickUp`, `throw`, `putDown`, `drop` | `name, heavy` | carrying (see Carrying things) |
| `shotEnd` | `x, y, z` | a shot ran out of range |
| `aimStart`, `aimEnd` | | aiming starts / stops |
| `noAmmo` | | tried to reload with no spare ammo |
| `ammo` | `spare, added` | `addAmmo` gave more |
| `groundPoundStart`, `groundPoundSlam`, `groundPoundImpact` (`x`, `y`, `z`) | | the ground pound |
| `attack` | `kind` | any attack starts |
| `hit` | `kind`, `name` | an attack hit a hittable object |
| `bonk`, `bounce` | | hitting a wall at speed; a bounce surface or stomp |
| `splash` | `kind`, `speed`, `x`, `z`, `level` | entering or leaving water |
| `swimStroke` | `surface` | a swim stroke |
| `drown` | | out of breath (repeats) |
| `hurt` | `amount`, `health`, `lava` | damage taken |
| `heal` | `health` | health restored |
| `squish` | | crushed |
| `death`, `respawn` | | |

---

## Actions

Behaviour lives in a registry of named actions. Each one is an object:

```js
{ enter(ctrl),                    // once, on entering
  update(ctrl, cmd, dt),          // before movement: set ctrl.vel / ctrl.yaw, call ctrl.applyGravity(dt)
  next(ctrl, cmd),                // after movement, with fresh ground / wall / water state:
                                  //   return another action's name to switch, or null to stay
  exit(ctrl),                     // once, on leaving
  camera: "hang",                 // optional: a camera context while in this action
  canAim: true,                   // optional: the ranged weapon may stay out (and aim) in this action
  canCarry: true,                 // optional: a carried light thing stays held in this action
  canCarryHeavy: true,            // optional: ...and a heavy one
  staysInWater: true }            // optional: see below
```

**Water.** In water deep enough to swim (`swim.enterDepth`), any action whose `next` returns `null` switches to swimming, so
sliding, crouching or pounding into the sea all end up swimming. An action that should carry on in water sets
`staysInWater: true`. The swim actions do, and so do hanging from a ceiling, poles, ledge hang and mantle, being squished
and being dead.

`controller.actions.register(name, def)` replaces a built-in action or adds a new one. `controller.setAction(name)` switches
from your own code. The built-in actions are:

- **Ground:** `ground`, `skid`, `crouch`, `crouchSlide`
- **Air:** `jump`, `doubleJump`, `tripleJump`, `sideFlip`, `backflip`, `longJump`, `cartwheel`, `fall`, `steepJump`
- **Ground pound:** `groundPound`, `groundPoundLand`
- **Walls and ledges:** `wallSlide`, `wallKick`, `wallPush`, `wallShimmy`, `ledgeHang`, `mantle`, `steepSlide`
- **Water:** `swimSurface`, `swimDive`, `waterJump`
- **Poles:** `poleGrab`, `pole`, `poleTop`, `poleTopJump`
- **Ceilings:** `hangGrab`, `hang`, `hangMove`
- **Climbing:** `climb`, `climbOn`
- **Attacks:** `punch1`, `punch2`, `kick`, `jumpKick`, `dive`, `bellySlide`, `rollout`, `slideKick`, `slideKickSlide`, `sweep`, `stompBounce`
- **Hurt:** `hurt`, `hurtLand`, `bonk`, `airHitWall`, `softBonk`, `squished`, `dead`

---

## Controller API

`new PlatformerController(world, { position, yaw, respawn, config, action })` creates a bare controller.

**Doing things**

| | |
| --- | --- |
| `step(cmd, dt)` | one fixed tick |
| `teleport(x, y, z)` | move instantly |
| `setAction(name)` | switch action |
| `hurt(amount, from, opts)` / `heal(n)` | see [Health](#health) |
| `setCollider("box" \| "split")` | switch collision model |
| `destroy()` | remove from the world |

**State** (read-only; the controller sets these)

| | |
| --- | --- |
| `pos`, `vel`, `yaw`, `fwdSpeed` | feet position, velocity, facing, speed along the facing |
| `renderPos` | where to draw this frame |
| `actionName`, `actionTime`, `action` | the current action and how long it has run |
| `grounded`, `groundNormal`, `groundBody` | standing state |
| `water` | `{ level, depth, headUnder }` while in water, else `null` |
| `health`, `invuln`, `breath` | |
| `height`, `crouching`, `crawling` | |
| `command`, `stickHeld` | the last command, and whether the stick was off centre |
| `slideWall`, `wallContact`, `lastWall` | wall normals while sliding, pushing or shimmying; the last wall touched |
| `pole`, `poleSpin` | the pole being held, and the slide-down spin (0..1) |
| `hangSpeed`, `hangHand` | hand-over-hand speed while hanging from a ceiling, and which hand holds on (0 left, 1 right) |
| `events`, `cfg`, `respawnPoint` | |

**Queries**

| | |
| --- | --- |
| `can(ability)` | is an ability on |
| `ray(sx, sy, sz, ex, ey, ez)` | a world ray that ignores water, passable bodies and this character |
| `tagsOf(body)` | a body's tags |
| `tagAllows(body, what)` | is a wall move allowed against this body |
| `standable(hit)` | could this ray or sweep hit be stood on |
| `heightAboveGround(max)` | distance to the ground below, or `Infinity` beyond `max` |
| `hasRoomToStand()` | is there headroom to stand up |
| `probeWall(dx, dz, dist)` | is there a wall in this direction, and how far |
| `findLedge(dx, dz)` | is there a grabbable ledge in this direction |

---

## Camera

`PlatformerCamera` orbits a focus point near the character:

- **You're in charge:** the right stick, Q/E or the mouse (cursor locked) turns it freely. After that, nothing automatic touches the
  angle until the character has moved `camera.manualMoveDistance` (2 m) across the ground from where it was (jumping in
  place doesn't count) and `camera.manualHold` (2.5 s) has passed; then the automatic behaviours fade back in over
  `camera.manualFade` (1 s). Camera zones don't wait, and collision still pulls the camera in at once.
- **Auto-follow:** while you run it drifts behind your direction of travel, in proportion to how sideways you're moving, so
  running straight at the camera never flips it round.
- **Height:**
  - The focus stays on the floor you jumped from until you rise more than `airRise` above it.
  - Long falls tilt the view down to show where you'll land.
- **Walls:**
  - Against a wall the camera stays on the open side of it.
  - When geometry pulls it in, it stops changing its angle on its own until it has room again (camera zones and low
    ceilings still apply).
  - Collision pulls it in instantly and lets it back out slowly.
- **Stick frame:** while you hold a direction the stick's frame (`inputYaw`) holds still, so the auto-follow never makes you
  run in circles.

**Controls:** Z zooms out and back. F switches between the far and near view. V (or R3 on a gamepad) toggles first-person look. Actions can set a
camera context: for example, a ledge hang uses `camera: "hang"`.

**Aiming:** with the ranged weapon out (G / Y; it takes `ranged.drawTime`), holding aim (right mouse with the cursor
locked, or L2) faces the body where the camera looks, walks any way without turning (`ranged.aimMoveSpeed`), and eases the camera in close behind the right shoulder,
with the character left of centre. Turning is slower and nothing automatic steers it. Settings: `aimDistance`,
`aimShoulder` (negative for the left shoulder), `aimHeight`, `aimFov`, `aimBlend`, `aimTurnScale`, `aimPitchMin`,
`aimPitchMax`, `aimRange`. `camera.aimPoint` is where the middle of the screen hits the world (`null` when not aiming);
`camera.aimW` (0..1) is how far into aiming it is. `PlatformerCharacter.drawCrosshair(ctx, width, height)` draws a
crosshair over the scene; replace it to draw your own.

**Firing:** while aiming, fire shoots a ball from the muzzle at the crosshair; it flies with speed and drop (aimed so it
lands on the crosshair) and anything tagged `hittable` gets `onHit(object, { type: "shot", dir, dir3, point, strength, by })`.
The weapon definition sets the numbers: `capacity` (shots before a reload), `fireRate` (seconds between shots),
`reloadTime`, `autoReload` (reload as soon as it's empty), `ammo` (spare shots besides what's loaded; `null`, the
default, never runs out; `PlatformerCharacter.addAmmo(n)` gives more), `projectile { kind, speed, gravity, range, radius,
strength }` (`kind`: `"ball"` flies with drop, `"ray"` hits at once) and
`kick { time, pitch, back }` (the gun's jump). Its pose settings: `twist` (how far the body turns side-on, rad),
`aimLean` (how much of the aim's up/down angle the body leans into), `palm` (how far the middle of a fist is past the
wrist). Shots in flight are `controller.ranged.shots`; `PlatformerCharacter` draws them (option `shotFX: false` to draw
your own).

**Several weapons:** `PlatformerCharacter.setWeapons([a, b], index)` (or `setWeapon(one)`). Switching with one out
puts it away and draws the next; each keeps its own ammo. A weapon's `holster: "worn"` keeps it on the body while put
away, in its `slot` (on a bone: the back, or `"root"` for the hip), with an optional `buildHolster(M)` for the holster
itself (drawn only while the weapon is worn); `"hidden"` makes it appear in the hand.

**Weapons bundled:** `PlatformerWeapon.musket()` (a long gun at the shoulder, one ball then a reload) and
`PlatformerWeapon.waterPistol()` (one hand at arm's length, a water ball per shot, six then pump to refill; with `holster: "worn"` it sits in a hip holster). How a weapon is
held is its `hold`: `"shoulder"` or `"arm"`; `fore: null` makes it one-handed; `reloadPose` and `reloadHand` set the
reload motion. `auto: true` fires while held, `spread` wobbles each shot. `fx` sets how its shots look and sound
(`ball`, `stretch`, `flash`, `smoke`, `hit`, `hitCount`, `hitSize`, `fireSound`, `hitSound`, `reloadSound`). Shots tell
`onHit` which weapon hit (`info.weapon`), so a level can decide what water does versus a musket ball.

**Melee weapons** (`core/melee.js`): a weapon with `kind: "melee"` is drawn, worn and switched like the others, but never
aims or fires: with it out, the attack button swings it, on the ground or in the air. `swings` is a combo (press attack
again during a swing to go on to the next). Each swing has `time`, `hitStart` / `hitEnd`, a `path` of points the hit
sphere sweeps along (character frame: +x left, +y up, +z forward), `radius`, `strength`, `lunge`, and `keys`: poses
`{ t, pos, fwd, up, twist }` through the swing (0..1), in the chest's frame like `ready`, with an upper-body twist. Hits
call `onHit` with `type: "swing"`, `weapon` and `swing` (its index). Bundled: `PlatformerWeapon.bat()` (two hands:
forehand, backhand, overhead smash), `PlatformerWeapon.dagger()` (one hand: quick stabs) and
`PlatformerWeapon.swordAndShield()`.

**Off-hand pieces and blocking:** a weapon's `offHand` is a second piece held in the left hand (a shield), on its own
bone (`"offhand"`): `build(M, at)`, `grip`, and poses in the chest's frame: `ready`, `block` (raised while blocking) and
`swing` (tucked aside while the main hand swings). With one that has a `block` pose out, holding the aim button blocks:
a hurt from within `blockAngleDeg` (default 70) of your facing does nothing but push you back `blockPush` m/s; from
behind, or with no source (lava, falls), it still lands. You walk at `blockSpeed` (default 0.5) of top speed. Attacking
lowers it for the swing. `controller.blocking`, `controller.blockW`; events `blockStart`, `blockEnd`, `block { amount }`.
`PlatformerWeapon.roundShield()` makes the round wooden shield, `PlatformerWeapon.trashLid()` a big trash-can lid. A
weapon with no `build` has only its off-hand piece (`PlatformerWeapon.trashLidShield()`: block, and bash with it); a
swing's `offKeys` move the off-hand piece through the swing.

**Camera zones** are volumes a level designer places. While the character is inside one, the camera blends to it. A zone
is an invisible box tagged `cameraZone`; the box is the volume:

```js
const zone = new ActionPhysicsBox3D(w, h, d, 0, centre, "#000", { isVisible: false, collisionMask: 0 });
zone.body.tags = { cameraZone: {
    priority: 0, blend: 0.6,                              // seconds to blend in
    mode: "angle", yaw, pitch, dist, lockYaw, lockPitch   // steer the orbit camera
} };
world.addObject(zone);
// or: cameraZone: { mode: "fixed", position: { x, y, z } }   a camera at a set spot, tracking the character
```

The character walks through zone boxes and the camera never collides with them. When zones overlap, the highest
`priority` wins. `camera.zones = false` in the config ignores them all. All the other camera tuning is in the `camera`
config section.

**Under water.** `camera.underwater` is true while the camera itself is below a water surface. Call
`PlatformerCharacter.drawScreenTint(ctx, width, height)` after rendering, with a 2D context over the scene (the GUI layer),
and the screen is tinted `camera.underwaterTint` (a semi-transparent deep blue; `null` turns it off).

---

## The character model, animation and sound

**Model (`PlatformerRig`).** A 21-bone skeleton and a low-poly skinned mesh built in code (`guy.js`). The materials are
painted in code too (`paint.js`), and the GPU does the skinning.

- `rigOptions.outfit` sets colours over `PlatformerPaint.DEFAULT_OUTFIT`: `skin`, `shirt`, `jeans`, `jeansLight`, `glove`,
  `boots`, `hair`, `iris`, `cap`.
- `rigOptions.scale` sizes the model. It is built at 1.5 m, the collider's height.
- `rig.capOn` shows or hides the cap.

A different character model must use the same skeleton: the bone names, rest pose and axes in `PlatformerRig.BONES`, with
the T-pose arm convention described at the top of `animator.js`. Build it the way `guy.js` builds this one, with the
[mesh builder](#mesh-builder).

**Animation (`PlatformerAnimator`).** Procedural animation from the controller's state:

- poses per action, eased and crossfaded;
- stride cycles driven by distance travelled;
- flips driven by action time;
- two-bone hand IK on walls and ledges;
- foot placement on slopes and steps;
- a head that looks toward `animator.lookTarget`.

Change it without editing it:

| hook | |
| --- | --- |
| `setActionPose(action, fn(ctx))` | your target angles for an action; easing, crossfades, IK and layers still apply |
| `setFullPose(action, fn(pose, ctx))` | write the whole `ActionPose` yourself (e.g. play a clip); crossfades, IK and layers still apply |
| `addLayer(name, fn(pose, ctx))` / `removeLayer(name)` | runs every frame after everything else (hold an item, a flinch) |
| `builtins.lookAt` / `armIK` / `footIK` | switch a built-in pass off |
| `rigOptions.animator: (rig) => yourAnimator` | replace it entirely (an object with `update(controller, dt)` that writes `rig.pose`) |

`ctx` has:

- `set(bone, rx, ry, rz)` and `root` (the hip offset);
- `legs`, `arms`, `tuck`, `ikArm(side, target, pole)`, `applyKeys(keys, time)`;
- `time`, `phase`, `speed`, `dt`;
- `controller`, `toWorld`, `toModel`, `bone(name)`.

Angles are in each bone's parent frame. The cheat sheet is at the top of `animator.js`.

**Shadow (`PlatformerShadow`).** A drop shadow under the character, set by the `shadow` config. Modes: a disc straight
down, the scene light's real shadow, or both.

**Sound (`PlatformerAudio`).** Synthesized sound effects (no sample files) played from the controller's [events](#events),
with footsteps timed to distance walked. It is all data, set through the character's `audioOptions`:

| option | default | meaning |
| --- | --- | --- |
| `volume` | `0.3` | master volume |
| `enabled` | `true` | `false`: silent |
| `sounds` | `PlatformerAudio.SOUNDS` | name -> how to synthesize it (see below). Adds sounds or replaces them by name |
| `map` | `PlatformerAudio.MAP` | event type -> what to play. Overrides entries by event type |
| `footsteps` | `["p_step_a", "p_step_b"]` | the two alternating footstep sounds |
| `slide` | `{ sound: "p_slide", volume: 0.125, interval: 0.08, fullSpeed: 8, actions: [...] }` | the scrape that repeats while sliding: a grain every `interval` s, louder up to `fullSpeed` m/s, in the listed actions (steep, crouch, belly, slide-kick and wall slides). `sound: null` turns it off |

A sound is built from the engine audio manager's voices (`"sweep"`, `"noise"`, `"fm"`, `"complex"`, with its options):

- one voice: `["noise", { noiseType, duration, envelope, filterOptions }]`;
- several voices played together, each with its own `gain` and `delay` (s): `[["sweep", {...}, { gain: 0.5 }], ["noise", {...}, { delay: 0.03 }]]`.
  The built-in sounds are layered like this: a landing is a low thud, a noise impact and a little grit;
- `{ variants: [sound, sound, ...] }`: one picked at random each time it plays, so footsteps and punches don't repeat exactly.

`PlatformerAudio.sw`, `nz` and `tones` build single voices, and `E(attack, decay, sustain)` an envelope.

A `map` entry is a sound name, `[name, volume]`, `null` for silence, or a function of the event that returns one of
those (the built-in map uses functions for the jump kind, attack kind, landing and splash speed):

```js
new PlatformerCharacter(world, renderer3D, { audio, audioOptions: {
    sounds: { clank: ["noise", { noiseType: "white", duration: 0.1, filterOptions: { frequency: 2000, type: "bandpass" } }] },
    map: { ledgeGrab: "clank", hangStep: null, land: (ev) => ["p_land", Math.min(1, ev.speed / 15)] }
} });
```

---

## Tuning panel

```js
const tuning = PlatformerTuning.forCharacter(ui, pc);  // every config section, plus model size, sound and the Hat box
tuning.toggle();                                       // show / hide (bind it to a key)
// per frame
tuning.update(dt); tuning.draw();
```

- **Controls:**
  - every number gets a slider;
  - every true/false gets a tick box;
  - word settings get dropdowns.
- **Changes apply live.** "Copy changes" puts only what you changed, as JSON, on the clipboard (and in the console), ready
  to paste into `config`.
- **Your own settings:** `addSource({ name, target, defaults, skip, ranges, labels, choices })` adds them to the same
  panel.
- **Extra tick boxes:** `addToggle(label, get, set)` adds them in the title bar.
- **Clicks:** `capturesPointer(x, y)` says whether the pointer is over the panel, so your game can ignore that click.

---

## Mesh builder

`PlatformerMeshBuilder` builds skinned meshes in code, box-modelling style. Each vertex carries bone weights, and each quad
carries a material name.

```js
const M = new PlatformerMeshBuilder();
const a = M.vert(x, y, z, [["thighL", 1]]);              // a vertex with bone weights
M.quad([a, b, c, d], "jeans");                           // a quad with a material layer
M.loft(ringA, ringB, "jeans");                           // join two rings into a band
M.fanCap(ring, centre, "boots"); M.cap8(ring8, "boots"); // close ring ends
M.ellipsoid(c, r, nu, nv, { layer: "skin", bone: "head" });
M.tube(A, B, rA, rB, nu, nv, { layer: "shirt",
    weights: (p, u, v, f) => PlatformerMeshBuilder.blendAt(f, "armL", "foreL", 0.45, 0.55) });
M.orient();                                              // wind every face outward
const tris = M.toTriangles({
    boneIndex: (name) => rig.bi[name],                   // bone name -> skeleton index
    material: (layer) => ({ useTexture: true, textureIndex: ..., normalMapIndex: ... }),
    uv: (q) => ...                                       // optional; default: the surface's own UVs, else triplanar
});
```

- **Reshaping:** `shapeFn` (set on the builder) reshapes every vertex as it is created, which is handy for proportions. The
  original draft position is kept on the vertex.
- **Split quads:** split a quad on a chosen diagonal, with a different material per half:
  `M.f[i].split = { tris: [[a, b, c], [a, c, d]], layers: [l0, l1] }`.
- **Output:** `toTriangles` makes smooth normals, packs weights to 4 bones per vertex and skips zero-area triangles.
- **Helpers:** `PlatformerMeshBuilder.triplanar(p, n, scale)` and `pack(weights)`.

---

## Files

| file | contents |
| --- | --- |
| `core/constants.js` | `PLATFORMER_DEFAULTS`, `PLATFORMER_CHOICES`, `platformerMergeConfig` |
| `core/controller.js` | `PlatformerController`, `PlatformerSurfaces` (water, poles, rays, the character registry), the action registry |
| `core/colliders.js` | the `"box"` and `"split"` colliders |
| `core/actions_basic.js` | ground, skid, crouch and crawl, the jumps, fall, ground pound |
| `core/actions_wall.js` | wall slide, kick, push and shimmy; ledge hang, shimmy, mantle and climb down; steep slopes |
| `core/actions_swim.js` | swimming, diving, hopping out, breath |
| `core/actions_attack.js` | attacks, slides, rollout, stomp, hits |
| `core/actions_hurt.js` | health, knockback, bonks, squish, surface effects |
| `core/actions_pole.js` | poles |
| `core/actions_hang.js` | hanging from ceilings |
| `core/actions_climb.js` | climbing `climbable` faces |
| `core/melee.js` | `PlatformerMelee`: swinging a melee weapon (`kind: "melee"`): the swing combo, its hits and poses |
| `core/enemies.js` | `PlatformerEnemies`: the stomper, spitter and bruiser, and the data that makes new ones |
| `core/carrying.js` | `PlatformerCarrying`: picking up, carrying, throwing and putting down `carryable` things |
| `core/ranged.js` | `PlatformerRanged`: the ranged weapon out / away, aiming, and the `canAim` rule |
| `core/camera.js` | `PlatformerCamera` |
| `core/input.js` | `PlatformerInput` |
| `core/character.js` | `PlatformerCharacter` |
| `character/rig.js` | `PlatformerRig` |
| `character/guy.js` | the character's mesh |
| `character/paint.js` | `PlatformerPaint`: the painted materials |
| `character/animator.js` | `PlatformerAnimator` |
| `character/weapon.js` | `PlatformerWeapon`: carried weapons (the musket), and the layer that holds them |
| `character/shots.js` | `PlatformerShotFX`: balls in flight, muzzle flash and smoke, dust where shots land |
| `character/shadow.js` | `PlatformerShadow` |
| `character/audio.js` | `PlatformerAudio` |
| `mesh/meshbuilder.js` | `PlatformerMeshBuilder` |
| `tools/tuning.js` | `PlatformerTuning` |
