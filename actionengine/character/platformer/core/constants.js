// actionengine/character/platformer/core/constants.js
//
// Every tunable for the platformer character, in ONE place, grouped by subsystem. Defaults are
// Classic-platformer defaults, nothing is locked in: pass `config: { ground: { runSpeed: 9 } }` to the controller and
// it is deep-merged over this. All distances are metres, speeds m/s, times seconds, angles radians
// unless a name says "Deg". Heights (jump.height) are heights, not launch speeds: the controller
// derives speeds from gravity, so retuning gravity does not silently change how high you jump.
//
// Loaded as a plain <script> before controller.js (globals, no bundler).

const PLATFORMER_DEFAULTS = {
    // ---- collision body: an upright axis-aligned box, origin at the FEET (centre of the bottom face).
    // Facing (yaw) is visual only; the box never rotates, so contacts are always clean flat faces. ----
    body: {
        collider: "box",  // "box": one box for everything. "split": a wide body for walls + small feet for floors (see colliders.js)
        width: 0.7,       // x   (box)
        depth: 0.7,       // z   (box)
        height: 1.5,
        crouchHeight: 0.85,
        skin: 0.02,       // gap kept between the box and surfaces
        split: {
            bodyWidth: 0.7,   // the wall box, from kneeHeight up: keeps walls off your face, cap and arms
            footWidth: 0.3,   // what you stand on: about your stance, so past an edge you drop
            kneeHeight: 0.4   // below this only the feet collide (low things you walk onto rather than into)
        }
    },

    // ---- ability toggles: set any to false to remove that action from the character ----
    // ---- ranged weapon (ranged.js) ----
    ranged: {
        holster: "hidden",      // put away, the weapon is "hidden" (it appears in the hands when drawn) or on your "back"
        drawTime: 0.35,         // seconds to draw the weapon (can't aim until it's out)
        holsterTime: 0.3,       // seconds to put it away
        aimMoveSpeed: 2.0,      // top speed while aiming (m/s): a walk, any direction, facing where you aim
        aimTurnRate: 14         // how fast the body turns to face where you aim (rad/s)
    },

    // ---- carrying things (carrying.js) ----
    carry: {
        reach: 0.55,            // how close a carryable thing has to be to pick it up (m, from you to its nearest side)
        angleDeg: 60,           // ...and how far off your facing it can be
        maxHeight: 1.0,         // its bottom can be at most this far above your feet
        lightSpeed: 0.8,        // carrying something light: top ground speed times this
        heavySpeed: 0.3,        // ...something heavy
        holdHeight: 0.75,       // light: its middle this high, in front of you by holdDist plus its half depth
        holdDist: 0.38,
        heavyHoldHeight: 1.2,   // heavy: overhead, its bottom this high (where the hands reach), its middle this far forward
        heavyHoldDist: 0.05,
        liftTime: 0.3,          // picking up: seconds to lift it into your hands
        heavyLiftTime: 0.6,
        throwAt: 0.23,          // throwing: it leaves your hands this far into the throw (s), which lasts throwTime
        throwTime: 0.45,
        heavyThrowAt: 0.43,
        heavyThrowTime: 0.75,
        throwSpeed: 7,          // thrown: m/s forward and up
        throwUp: 3.5,
        heavyThrowSpeed: 4,
        heavyThrowUp: 3,
        throwStrength: 1.5,     // the hit strength a thrown thing carries (onHit's info.strength)
        heavyThrowStrength: 3,
        placeAt: 0.27,          // putting down: it's set down this far in, the move lasts placeTime
        placeTime: 0.45,
        brake: 20,              // how fast you stop while picking up / throwing / putting down (m/s per s)
        hitTime: 1.2,           // a thrown thing can hit hittable things for this long
        ignoreTime: 0.35        // your own moves ignore something you just let go of for this long
    },

    abilities: {
        skid: true, crouch: true, backflip: true, longJump: true, cartwheel: true,
        doubleJump: true, tripleJump: true, sideFlip: true, groundPound: true,
        wallPush: true, wallShimmy: true, wallSlide: true, wallKick: true,
        ledgeGrab: true, mantle: true, steepSlide: true, swim: true, pushProps: true,
        punch: true, jumpKick: true, dive: true, rollout: true, slideKick: true, sweep: true, stomp: true,
        bonk: true, squish: true, pole: true, poleTop: true, hang: true, climb: true, ranged: true, carry: true
    },

    // ---- other characters (every PlatformerController in the same world) ----
    characters: {
        solid: true,            // others bump into this character (and can stand on it)
        collide: true           // this character bumps into others that are solid
    },

    // ---- health and getting hurt (see actions_hurt.js) ----
    health: {
        hurtMinAir: 0.1,        // knocked back: in the air at least this long before a landing ends it (s)
        deathDelay: 0.3,        // crushed or squished to 0 health: this long before you die (s)
        enabled: true,
        max: 8,
        invulnTime: 1.6,        // seconds you can't be hurt again after a hit (you flash)
        stunTime: 0.5,          // no control for this long after a hit
        knockSpeed: 5.5,        // knocked away from what hit you (m/s)...
        knockHeight: 1.2,       // ...and up this high
        respawnDelay: 1.6,      // seconds lying there before you respawn
        fallDamage: true,
        fallMinHeight: 9,       // falls bigger than this (m) hurt (not into water)
        fallDamageAmount: 3,
        lavaDamage: 3,
        lavaBoostHeight: 4.5    // lava throws you this high
    },

    // ---- pole climbing (see actions_pole.js) ----
    pole: {
        topJumpClearTime: 0.12, // the jump off the top: this long before you can grab or land again (s)
        topJumpPoleIgnore: 0.3, // ...and the pole's own collision is ignored this long (s)
        reach: 0.4,             // catch a pole when your middle passes this close to its surface (m)
        holdOffset: 0.25,       // your middle sits this far off the pole's surface while holding
        topGap: 0.93,           // the highest hold is this far under the top
        climbStick: 0.25,       // stick up past this climbs...
        climbSpeed: 2.24,       // ...at up to this, by the stick (m/s)
        slideStick: 0.25,       // stick down past this slides down, spinning
        spinBuild: 0.031,       // spin builds by this x stick per frame...
        slideSpeed: 4.49,       // ...up to sliding this fast (m/s)...
        slideTurn: 11.8,        // ...and turning this fast round the pole (rad/s)
        orbitRate: 2.95,        // stick sideways turns you round the pole (rad/s)
        handstandStick: 0.78,   // stick up past this at the top: handstand on top
        fastGrabSpeed: 2.8,     // catching it faster than this spins you round it
        grabSpinDecay: 0.8,     // the spin x this per frame...
        grabSpinEnd: 5.9,       // ...until it's this slow (rad/s)
        grabTime: 0.25,         // the catch lasts at least this long
        regrabDelay: 0.5,       // after leaving a pole you can't catch the same one again for this long
        letGoSpeed: 0.56,       // crouch lets go, dropping back at this
        handstandTime: 0.45,    // the move up into the handstand on top, and back down
        handstandRoom: 1.4      // needs this much clear over the top
    },

    // ---- crouch slide: crouching while moving slides (PlatformerAttackActions.slide) ----
    crouchSlide: {
        stopSpeed: 1.1,         // stops on flat ground below this
        longJumpWindow: 1.0,    // a long jump only in the first second of the slide...
        longJumpMinSpeed: 2.8   // ...and only while going faster than this
    },

    // ---- bonk ----
    // Running into a wall never bonks (you stop / push). Airborne: hitting a wall facing it (within 45 deg) faster than
    // minSpeed puts you flat against it for hitWallTime - a jump then is a wall kick; otherwise a soft bonk (knocked back a
    // little, fall, land normally; a late kick is still allowed for lateKickTime), or the big knockback if very fast.
    // Dive / slide kick into a wall: always the big knockback. Slides and skids into a wall: knocked onto your backside.
    bonk: {
        airMinSpeed: 4.5,       // m/s along your facing
        groundMinSpeed: 4.5,    // slides / braking; slower ones just stop. (A skid-turn never bonks.)
        bigSpeed: 10.6,         // at least this fast: the big knockback instead of a soft bonk
        faceDot: 0.707,         // must be facing within 45 deg of straight into the wall
        airActions: ["jump", "doubleJump", "tripleJump", "backflip", "sideFlip", "longJump", "fall", "wallKick", "steepJump", "cartwheel"],
        bigActions: ["dive", "slideKick"],                       // these always take the big knockback
        groundActions: ["bellySlide", "slideKickSlide", "crouchSlide"],         // + sliding to a stop with the stick let go
        hitWallTime: 0.067,     // flat against the wall: a jump in here is a wall kick
        lateKickTime: 0.167,    // ...and a jump this soon after the hit still kicks during the soft bonk
        softBackSpeed: 2.2,     // soft bonk: knocked back this fast
        bigBackSpeed: 4.5,      // big knockback, landing on your backside
        stunTime: 0.55,         // on your backside after the big knockback / a ground bonk
        damage: 0               // > 0: big bonks hurt
    },

    // ---- squish: crushed by something you can't get out of (a lift coming down on you) ----
    squish: {
        damage: 1,
        crushGap: 0.1,          // the damage lands when the gap under whatever is on top of you closes to this (m)
        freeGap: 0.3,           // with at least this much room again...
        releaseTime: 0.25,      // ...for this long, and room to stand, you spring back up
        stunTime: 0.8,
        recoverTime: 0.9,       // seconds for the flattened character to spring back
        escapeRadius: 3.0       // you're popped out to the nearest spot with room, up to this far away
    },

    // ---- the character's shadow (see shadow.js) ----
    shadow: {
        mode: "drop",           // "drop": a disc straight under you | "sun": the scene light's shadow | "hybrid": both (disc in the air)
        radius: 0.42,           // disc radius on the ground (m)
        opacity: 0.55,
        fadeHeight: 12,         // by this height above the ground the disc has shrunk / faded to its minimum...
        minScale: 0.45,
        minOpacity: 0.3,
        maxDistance: 60,        // no surface within this far below: no disc
        hybridMinHeight: 0.25,  // hybrid: the disc only shows once you're this high (on the ground the sun shadow does the job)
        hybridOpacity: 0.8,
        lift: 0.02              // raised off the surface this much (no z-fighting)
    },

    // ---- animation feel (the drawn character only; physics is unaffected) ----
    animation: {
        baseRate: 11,           // how fast joints ease toward each pose (1/s): lower = floatier
        airRate: 20,            // jumps, flips, kicks, dives
        attackRate: 60,         // attacks are key-posed clips: follow them nearly exactly so the snaps stay snappy
        climbHipHeight: 0.67,   // climbing a slope: the body tips onto it about the feet; the hips are this high above them
        hangLift: 0.32,         // hanging from a ceiling: the model is raised this far in its box (the arms are short)
        hangHandDrop: 0.07,     // ...and the holding wrist is pinned this far under the ceiling (palm on it)
        hangTilt: 0.55,         // ...shoulders tilt this much (rad), holding side high: the body dangles off the hand
        hangRate: 16,           // ledge hang, wall push
        blendDefault: 0.14,     // crossfade (seconds) when the action changes...
        blendLand: 0.12,        // ...landing from the air
        blendFlip: 0.07,        // ...into a flip or a launch
        blendAttack: 0.05,      // ...into an attack
        faceRate: 16,           // how fast the drawn body turns to the facing (1/s)
        footIK: true,           // put each foot on the ground under it (slopes, steps, edges)
        footIKMaxStep: 0.35,    // ...correcting by at most this much (m)
        footIKRate: 14,         // ...easing at this rate (1/s)
        armFold: 1.1,           // the arms hang this far down from straight out (radians; a little out, clear of the wide hips)
        poleTopRootY: 0.11      // pole handstand: how high the (upside-down) body sits above the pole top (m)
    },

    // ---- attacks (X). Hit spheres: reach = how far in front, height above the feet, radius. Times in seconds. ----
    attack: {
        comboQueueAfter: 0.05,  // a press this long into a punch queues the next hit (s)
        punch: { time: 0.3, hitStart: 0.06, hitEnd: 0.17, reach: 0.55, height: 1.0, radius: 0.32, lunge: 1.6 },
        kick: { time: 0.45, hitStart: 0.1, hitEnd: 0.26, reach: 0.65, height: 0.75, radius: 0.38, lunge: 2.2 },
        comboMaxSpeed: 3.0,     // the combo carries at most this much speed
        comboDecel: 14,
        jumpKick: { hitStart: 0.04, hitEnd: 0.32, reach: 0.5, radius: 0.42, upSpeed: 3.0, airAccel: 5 },
        dive: { minSpeed: 5.5, minAirSpeed: 5.0, speed: 9.0, upSpeed: 3.2, airUpSpeed: 1.5, airAccel: 3, radius: 0.45,
                stopSpeed: 2.2, hitMinSpeed: 2.5, rolloutAfter: 0.1, settleTime: 0.25 },   // belly slide: see actions_attack.js slide; stops below 2.2 m/s on flat ground
        rollout: { height: 1.3, maxSpeed: 7 },
        slideKick: { minSpeed: 2.8, speed: 9.0, upSpeed: 3.0, radius: 0.42, stopSpeed: 0.3, hitMinSpeed: 2.5, rolloutAfter: 0.1, settleTime: 0.2 },   // slide kick slide: stops below 0.3 m/s on flat ground
        sweep: { time: 0.5, hitStart: 0.08, hitEnd: 0.38, radius: 0.85 },
        stomp: { bounceHeight: 1.7 },
        groundPoundRadius: 1.3,
        strength: { punch: 1, kick: 1.5, dive: 1.5, slideKick: 1.5, sweep: 1, stomp: 1, groundPound: 2 }   // passed to onHit
    },

    // ---- gravity. value: null = use the physics world's gravity ----
    gravity: {
        value: 24,
        terminalSpeed: 55,
    },

    // ---- ground movement ----
    ground: {
        walkSpeed: 4.8,
        runSpeed: 7.4,
        accel: 22,            // m/s^2 toward target speed
        decel: 16,            // m/s^2 when above target speed while still steering
        stopFriction: 28,     // m/s^2 when no input
        // on slippery ground (a surface's `slippery`, 0..1), at full slipperiness; in between it's mixed with normal ground
        iceSlideKeep: 0.98,   // slides keep this much speed per 1/30 s (normal ground: 0.92)
        iceSlidePull: 3.1,    // the slope's pull on a slide, times this
        iceStop: 0.1,         // braking (skids, stopping in an attack or carrying move) times this
        turnRateSlow: 18,     // rad/s facing turn at standstill
        turnRateFast: 6,      // rad/s facing turn at run speed
        maxSlopeDeg: 50,      // steeper than this is not standable
        stepHeight: 0.35,     // walk up ledges this high without jumping (0 disables)
        stepDown: 0.4,        // snap to ground when walking off a lip this small
        groundTolerance: 0.1, // how close counts as "touching ground"
        // skid: pushing the stick against your motion above skidMinSpeed brakes hard instead of turning
        skidMinSpeed: 5.9,
        skidAngleDeg: 110,
        skidDecel: 26,
        crawlSpeed: 2.2,      // crouch + stick
        crouchDecel: 14       // sliding to a stop when you crouch at speed
    },

    // ---- jump ----
    jump: {
        height: 2.6,          // apex above takeoff, full-held jump
        releaseCut: 0.45,     // vertical-speed multiplier when jump is released early (1 = no variable height)
        coyoteTime: 0.12,
        bufferTime: 0.13,
        speedCarry: 1.0,      // share of ground speed carried into the air
        // chained jumps: jump again within chainWindow of landing (while moving) for a higher jump
        chainWindow: 0.22,
        doubleHeight: 3.2,
        tripleHeight: 4.2,
        tripleMinSpeed: 6.0,
        // crouch variants
        backflip: { height: 4.6, backSpeed: 4.2, airAccel: 6 },
        longJump: { height: 1.7, speed: 13.4, speedMult: 1.5, airAccel: 30 },   // launch = speed x1.5, capped at 13.4 m/s
        // a backward leap (nothing triggers it by default: a jump out of a skid is the side flip)
        cartwheel: { height: 3.4, backSpeed: 7.5, airAccel: 8 },
        // jump out of a skid, or right after a sharp turn at low speed
        sideFlip: { height: 3.4, speed: 5.5, airAccel: 10, angleDeg: 150 }
    },

    // ---- ground pound: C while airborne ----
    groundPound: {
        minHeight: 1.0,       // must be this far above the ground to start one
        hoverTime: 0.48,
        slamSpeed: 26,
        recovery: 0.4
    },

    // ---- air ----
    air: {
        accel: 14,            // steering m/s^2
        maxSpeed: 7.4,        // steer-toward speed cap at full stick
        drag: 0.6,            // 1/s horizontal drag with no stick
        turnRate: 8,
        canTurn: false          // false: you cannot turn around in the air; steering only changes your velocity
    },

    // ---- swimming ----
    swim: {
        reenterDelay: 0.3,      // after hopping out, no swimming again for this long (s)
        waterJumpChecksAfter: 0.15, // the hop out: wall / ledge checks only after this long (s)
        strokeInterval: 0.45,   // swimming on the surface: a stroke (event / sound) this often (s)
        diveStrokeInterval: 0.6, // ...underwater (s)
        enterDepth: 1.0,        // water this deep (over the feet) and you swim; shallower you wade
        exitDepth: 0.55,
        wadeDepth: 0.25,
        wadeSpeedMult: 0.75,
        floatDepth: 1.15,       // at the surface the feet hang this far below the water line (chest at the surface)
        surfaceSpeed: 3.6,
        surfaceRunSpeed: 5.2,
        surfaceAccel: 9,
        turnRate: 7,
        drag: 8,
        buoyancy: 7,
        maxBuoyVel: 3.5,
        diveSpeed: 3.0,         // initial downward speed when you dive from the surface
        control: "camera",      // underwater steering: "camera" (stick = direction, jump up, crouch down) or "tank"
        underSpeed: 4.2,
        underRunMult: 1.35,
        underAccel: 8,
        verticalSpeed: 3.4,
        vertAccel: 10,
        sink: 0.5,              // how fast you drift down when idle underwater
        pitchRate: 1.6, yawRate: 2.4, maxPitch: 1.3, invertPitch: false, strokeBoost: 3.5, strokeDecay: 5,   // tank-style only
        breath: 30,             // seconds of air
        breathRefill: 8,
        drownInterval: 1.0,
        exitJumpHeight: 2.2,    // hop out of the water
        exitJumpSpeed: 3.5
    },

    // ---- walls ----
    wall: {
        kickClearTime: 0.12,    // after a wall kick: this long before wall / ledge checks run (s)
        slideLoseTime: 0.1,     // wall slide: the wall may be lost this long before you fall (s)
        maxNormalY: 0.35,       // |normal.y| below this counts as a wall
        probeDist: 0.16,
        slideMaxSpeed: 2.6,     // wall slide: fastest you may fall
        slideMinFall: -0.3,     // must be falling at least this fast to start sliding
        kickHeight: 3.6,
        kickSpeed: 3.2,         // push-off speed away from the wall
        kickTangentKeep: 0.25,  // share of your speed along the wall you keep
        kickWindow: 0.14,       // seconds after touching a wall in the air that a jump still kicks
        kickAirAccel: 12,
        kickRequiresFacing: true, // a wall only counts for a kick (or slide) if you hit it facing it (no climbing one wall)
        pushAngleDeg: 35,       // pushing a wall: the stick may be this far off straight-in before you shimmy instead
        pushHysteresisDeg: 10,  // ...and must come this much closer to straight-in to go back to pushing (no flicker)
        pushMaxSpeed: 1.5,      // must be this slow to be "pushing" against a wall
        pushEnterDot: 0.94,     // push only when the stick points almost straight into the wall (within ~20 deg)
        pushExitDot: 0.7,       // ...and stop pushing once it swings more than ~45 deg off (glancing: you just walk along it)
        pushDelay: 0.12,        // ...and only after being blocked by it this long (brushing a wall never grabs you)
        shimmySpeed: 2.4,
        wrapSpeed: 2.4
    },

    // ---- ledges ----
    ledge: {
        grabDelay: 0.08,        // an air action must be this old before a ledge can be grabbed (s)
        probeDist: 0.3,         // how far ahead a ledge can be grabbed
        reachMin: 0.75,         // ledge top must be at least this fraction of your height above your feet
        reachAbove: 0.35,       // ...and at most this far above your head
        maxHangSlopeDeg: 45,    // steepest ledge top you can grab and hang from (degrees from flat); climbing up still needs standable ground
        requireEdge: true,      // only real edges can be grabbed (not the curve of a sphere or a capsule's end)
        minEdgeDeg: 20,         // the top must meet the wall at a corner at least this sharp (rounded shapes like spheres have none)
        edgeProbeDepth: 0.08,   // ...measured on the face this far under the lip
        hangDrop: 1.15,         // feet hang this far below the ledge top (matches the short arms)
        hangGap: 0.03,          // gap between you and the wall while hanging
        standInset: 0.15,       // where you end up on top, measured in from the edge
        shimmySpeed: 2.0,
        mantleTime: 0.5,
        maxStepWhileHanging: 0.2, // shimmying only follows a ledge whose height changes by less than this per step
        grabCooldown: 0.35,     // after dropping, can't re-grab for this long
        climbDown: true,        // walking slowly off a tall edge turns you round into a hang
        climbDownMaxSpeed: 2.8, // ...only below this ground speed ; faster and you just fall
        climbDownMinDrop: 1.5,  // ...and only if the drop is at least this deep (about your height)
        standingRoom: true
    },

    // ---- climbing faces tagged `climbable` (actions_climb.js) ----
    climb: {
        speed: 1.4,             // up / down along the face (m/s, full stick)
        sideSpeed: 1.1,         // sideways along it
        stick: 0.25,            // stick past this moves
        grabDelay: 0.15,        // walking into a climbable face this long starts the climb (brushing past one doesn't)
        grabReach: 0.35,        // a face this far beyond your box can be grabbed
        reach: 0.4,             // while climbing, the face may be this far off your box before it counts as gone
        gap: 0.03,              // gap kept between you and the face
        drawIn: 0.1,            // the body is drawn this much closer to the face than the collision box (the box is deeper than the body)
        cornerTime: 0.4,        // swinging round a corner takes at least this long (s)
        maxOverhang: 0.05,      // faces leaning out over you by more than this (normal.y below -this) aren't climbable
        regrabDelay: 0.35,      // after letting go or kicking off, no grabbing again for this long (s)
        topReach: 0.35,         // the top must be standable this far in from the face to pull yourself up
        climbOnMaxSpeed: 2.8,   // walking off the top of a climbable face slower than this climbs down onto it...
        climbOnMinDrop: 1.0,    // ...when the drop is at least this deep
        climbOnDepth: 0.85,     // ...ending with your feet this many heights under the top
        onTime: 0.5             // how long the climb down from the top takes (s)
    },

    // ---- hanging from ceilings tagged `hangable` (actions_hang.js) ----
    hang: {
        grabFrom: "jumps",      // "jumps": only a single or double jump catches a ceiling (rising into it); "rising": any upward air move
        grabReach: 0.35,        // a hangable underside this close above your head catches you
        hangDrop: 1.5,          // feet hang this far below the ceiling: the body's height, so its top touches the ceiling
        settleTime: 1.0,        // after catching on, you can't move for this long (s)
        holdToStay: false,      // true: keep holding jump to stay on, let go to drop. false: press jump to drop
        speed: 0.93,            // hand over hand top speed (m/s)
        accel: 6.9,             // ...reached at this rate (m/s per s); stops at the same rate when you let go of the stick
        turnRate: 5.9,          // turning toward the stick while moving (rad/s)
        stepLength: 0.45,       // distance per hand step (one hand-step sound each)
        minRoom: 1.55,          // the floor must be at least this far below the ceiling or you can't move there
        regrabDelay: 0.35       // after dropping, can't catch a ceiling again for this long (s)
    },

    // ---- steep slopes (too steep to stand on) ----
    steep: {
        loseTime: 0.12,         // steep slide: the slope may be lost this long before you fall (s)
        accel: 6,               // extra downhill acceleration while sliding
        steerAccel: 4,
        maxSpeed: 14,
        jumpHeight: 1.2,        // the steep jump: a low hop...
        jumpPush: 2.5,          // ...shoved off the slope (downhill, m/s)...
        jumpAirControl: 0.35    // ...with weak air control (fraction of normal), so slopes can't be hopped up
    },

    // ---- pushing dynamic props ----
    push: {
        animHold: 0.25,         // after a push the character counts as pushing (the pushing pose) this long (s)
        speed: 2.4,             // how fast a light prop goes when you push it (m/s)
        referenceMass: 10,      // props up to this heavy go at full speed; heavier ones slower (by the square root of the mass)
        maxMass: 100,           // heavier than this and it doesn't budge: it's a wall
        noSpin: true,           // a pushed prop doesn't spin
        stopOnRelease: true,    // ...and stops when you stop pushing
        releaseGrace: 0.12      // ...after this long without touching it (it pulls ahead of you between ticks)
    },

    // ---- moving platforms (anything kinematic or dynamic you stand on) ----
    platform: {
        inheritVelocity: 1.0,   // share of the platform's surface velocity kept when you leave it (0 = none)
        turnWithPlatform: 1.0   // share of the platform's yaw rotation applied to your facing
    },

    // ---- camera ----
    camera: {
        // Orbit camera (see camera.js). Distances in metres, angles in radians, rates per second.
        startAngle: "far",        // "far" or "near"; F toggles
        angles: {
            far:  { dist: 7.0, pitch: 0.30, zoomOutDist: 3.0 },     // pitch: how far above the focus it sits (elevation)
            near: { dist: 4.5, pitch: 0.22, zoomOutDist: 3.0 }      // zoomOutDist: added while zoomed out (Z)
        },
        fov: 0.78,
        focusHeight: 1.1,         // the focus sits this far above the feet
        // manual control
        stickDeadzone: 0.3,       // right stick: ignore it below this tilt (worn sticks rest off centre)
        stickYawRate: 3.0,        // right stick
        stickPitchRate: 1.8,
        keyYawRate: 2.2,          // Q / E held
        mouseSensitivity: 0.006,  // radians per pixel of mouse movement (cursor locked)
        invertX: false,
        invertY: false,
        pitchMin: -0.35,
        pitchMax: 1.3,
        // aiming (hold aim): close behind the shoulder, the character left of centre, the crosshair in the middle
        aimDistance: 4.4,         // how far back
        aimShoulder: 0.85,        // how far to the right of the character (negative: over the left shoulder)
        aimHeight: 0.35,          // raised this much above the usual focus
        aimFov: 0.66,             // a little narrower than fov
        aimBlend: 0.2,            // seconds to ease in and out
        aimTurnScale: 0.67,       // turning (mouse and stick) is this much of the usual speed while aiming
        aimPitchMin: -1.0,        // aiming can look further up...
        aimPitchMax: 1.2,         // ...and down than the usual camera
        aimRange: 200,            // the aim point: where the screen centre hits the world, at most this far
        stillBehind: true,        // standing still (idle, on a pole): the camera swings round behind you
        stillBehindRate: 0.55,    // ...this fast with the move stick let go (rad/s)
        stillBehindRateStick: 0.09, // ...and this slowly while it's held
        poleView: "face",         // on a pole the camera swings round to: "face" (in front: you see where a jump off goes) or
                                  // "back" (behind you)
        // after you turn it yourself, the automatic behaviours leave the angle alone until BOTH:
        manualMoveDistance: 2.0,  // ...the character has travelled this far across the ground (m; jumping in place doesn't count)
        manualHold: 2.5,          // ...and this many seconds have passed since you stopped turning it
        manualFade: 1.0,          // then they fade back in over this many seconds (camera zones never wait)
        climbExtraDist: 2.5,      // climbing: the camera sits this much further back...
        climbTurnRate: 1.6,       // ...and swings round behind you, square to the face you're on, this fast (rad/s)
        // automatic behaviour
        followRate: 0.45,         // drift behind your direction of travel (scaled by speed and how sideways you move); gentle,
                                  // or the camera swings in behind every turn and running sideways never looks sideways
        followMinSpeed: 1.0,
        pitchReturnRate: 1.2,     // back to the preset pitch
        airLookDown: 0.35,        // extra downward tilt while falling from high up...
        airLookDownHeight: 2.0,   // ...more than this above the ground
        lookAheadTime: 0.3,       // the focus leads you by this many seconds of travel...
        lookAheadMax: 1.8,        // ...at most this far
        lookAheadRate: 2.5,
        lookAheadVelRate: 5,      // the velocity the lookahead uses is filtered this much (1/s)
        airRise: 2.2,             // the view doesn't lift for a jump until you're this far above the floor you left
        focusRiseRate: 4,
        focusFallRate: 10,
        focusHRate: 16,
        hangPitch: 0.15,          // a little higher while hanging from a ledge
        hangDistScale: 0.8,
        // walls and tight spaces
        wallMaxAngleDeg: 88,      // against a wall, the camera stays within this angle of its outward normal (never behind it)
        wallTurnRate: 5.0,
        blockedMargin: 0.05,      // pulled in by more than this (m): blocked, the automatic angle changes stop until it's clear
        collisionProbe: "sphere", // how the camera feels for walls: "sphere" (a real sphere sweep: exact) or "rays" (a cone of rays)
        collisionRays: 8,         // rays round the edge of the cone (plus one down the middle)
        collisionRadius: 0.3,
        minDistance: 0.9,
        collisionRecover: 4.0,    // m/s it eases back out after geometry pulled it in
        pullInRate: 20,           // how fast geometry pulls it in (1/s); fast, but never a one-frame jump
        outputSmooth: 30,         // final filter on the shown camera (1/s): removes frame-to-frame noise; higher = tighter
        underwaterTint: "rgba(10, 70, 125, 0.5)",   // the screen is tinted this colour while the camera is under water (null: off)
        minHeightAboveFloor: 0.4,
        inputYawRate: 6.0,        // how fast the stick-to-world frame catches up with the camera once you let go
        stickResyncDeg: 20,       // changing the held direction by more than this re-syncs the stick frame to the camera
        tight: {                  // low ceilings (crawl spaces, tunnels): the camera comes in low and looks along them
            enabled: true,
            ceilingBelow: 2.1,    // a ceiling less than this far above your feet counts
            pitch: 0.06,          // nearly level
            dist: 3.0,
            focusFrac: 0.5,       // aim this far up the gap
            pitchRate: 6,
            blendRate: 5,
            lookAhead: 0.4        // ...also checked this many seconds of travel ahead, so it starts coming down before you're under it
        },
        zones: true,              // camera zones (objects tagged cameraZone): off = ignore them
        zoneBlend: 0.6,           // seconds to blend into / out of a zone (a zone can set its own)
        zoneTurnRate: 3.0,        // how fast an "angle" zone turns the camera (rad/s)
        lookSensitivity: 0.0035,  // first-person look (V / R3 toggle)
        lookMaxPitch: 1.3,
        nudge: { longJumpDist: 1.8, tripleHeight: 1.2, decay: 2.5 },
        shake: { groundPound: 0.22, hardLand: 0.08, decay: 7 }
    }
};

// Deep merge of plain objects into a FRESH copy (never aliases `base`, so two controllers never share config and tuning
// one never touches the defaults): `over` wins, arrays and primitives replace.
function platformerMergeConfig(base, over) {
    const out = {};
    for (const k of Object.keys(base)) {
        const b = base[k], o = over ? over[k] : undefined;
        if (b && typeof b === "object" && !Array.isArray(b)) out[k] = platformerMergeConfig(b, (o && typeof o === "object") ? o : undefined);
        else out[k] = o !== undefined ? o : (Array.isArray(b) ? b.slice() : b);
    }
    if (over) for (const k of Object.keys(over)) if (!(k in base)) out[k] = over[k];
    return out;
}

// The settings that are one of a few words, and the words they can be (the tuning panel shows these as drop-downs).
const PLATFORMER_CHOICES = {
    "body.collider": ["box", "split"],
    "shadow.mode": ["drop", "sun", "hybrid"],
    "swim.control": ["camera", "tank"],
    "camera.startAngle": ["far", "near"],
    "camera.poleView": ["face", "back"],
    "camera.collisionProbe": ["sphere", "rays"],
    "hang.grabFrom": ["jumps", "rising"]
};
