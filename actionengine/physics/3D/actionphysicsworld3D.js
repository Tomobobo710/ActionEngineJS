//actionengine/physics/actionphysicsworld3D.js
class ActionPhysicsWorld3D {
    /**
     * @param {number} [fixedTimestep=1/60]
     *
     * The physics backend is an app-wide choice, set once at startup (PhysicsBackend.use, driven by
     * Game.PHYSICS_BACKEND). A world just inherits whatever is active — there is no per-world knob.
     */
    constructor(fixedTimestep = 1 / 60) {
        const parts = PhysicsBackend.createWorld();
        this.broadphase = parts.broadphase;
        this.narrowphase = parts.narrowphase;
        this.solver = parts.solver;
        this.world = parts.world;

        this.world.gravity = new PhysicsBackend.Vector3(0, -9.81, 0);

        this.objects = new Set();

        // Physics timing variables
        this.fixedTimeStep = fixedTimestep;
        this.physicsAccumulator = 0;
        this.lastPhysicsTime = performance.now();
        this.isPaused = false;

        // World-level contact listeners
        this._contactListeners = [];
    }

    /**
     * Register a callback: fn(manifold) called for each active contact.
     * @param {Function} fn - Called with (manifold) for each contact manifold
     */
    onContact(fn) {
        this._contactListeners.push(fn);
    }

    fixed_update(fixedDeltaTime) {
        if (!this.world || this.isPaused) return;

        // Step physics with the fixed timestep
        this.world.step(fixedDeltaTime);

        // Invoke world-level contact listeners
        if (this._contactListeners.length > 0) {
            PhysicsBackend.eachManifold(this.world, (manifold) => {
                for (let i = 0; i < this._contactListeners.length; i++) {
                    this._contactListeners[i](manifold);
                }
            });
        }

        // Update visual state for all objects
        this.objects.forEach((object) => {
            if (typeof object.updateVisual === "function") {
                object.updateVisual();
            }
        });
    }

    update(deltaTime) {
        // This is now a lightweight wrapper for backward compatibility
        // Physics is now handled in fixed_update()
        if (!this.world || this.isPaused) return;

        // Update any non-physics related components here that need variable timestep
        // (none currently, all physics moved to fixed_update)
    }

    addConstraint(constraint) {
        if (!constraint) {
            console.warn("[PhysicsWorld] Attempted to add null constraint");
            return;
        }
        //console.log("[PhysicsWorld] Adding constraint:", constraint);
        this.world.addConstraint(constraint);
    }

    addObject(object) {
        this.objects.add(object);
        if (object.body) {
            //console.log("[PhysicsWorld] Adding object body:", object.body);
            // Handle both ActionRigidBody3D wrappers and raw backend bodies
            const body = object.body instanceof ActionRigidBody3D ? object.body.backendBody : object.body;
            this.world.addRigidBody(body);
        }
        if (object.rigidBodies) {
            object.rigidBodies.forEach((body) => {
                //console.log("[PhysicsWorld] Adding object body:", body);
                const backendBody = body instanceof ActionRigidBody3D ? body.backendBody : body;
                this.world.addRigidBody(backendBody);
            });
        }
        if (object.constraints) {
            object.constraints.forEach((constraint) => {
                //console.log("[PhysicsWorld] Adding object constraint:", constraint);
                this.world.addConstraint(constraint);
            });
        }
    }

    addRigidBody(body, group = 0, mask = 0) {
        /* //disable masking for now
        if (group !== undefined || mask !== undefined) {
            body.collision_groups = group || 1;
            body.collision_mask = mask || -1;
        }
        */
        this.world.addRigidBody(body);
    }

    addTerrainBody(body, group = 0, mask = 0) {
        //console.log("[PhysicsWorld] Adding terrain body:", body);
        if (this.terrainBody) {
            //console.log("[PhysicsWorld] Removing old terrain body");
            this.world.removeRigidBody(this.terrainBody);
        }
        this.terrainBody = body;

        //disable masking for now
        //body.collision_groups = group;
        //body.collision_mask = mask;

        //console.log("[PhysicsWorld] Adding to world with groups:", group, "mask:", mask);
        this.world.addRigidBody(body);
    }

    removeRigidBody(body) {
        this.world.removeRigidBody(body);
    }

    removeConstraint(constraint) {
        if (!constraint) {
            console.warn("[PhysicsWorld] Attempted to remove null constraint");
            return;
        }
        this.world.removeConstraint(constraint);
    }

    removeObject(object) {
        if (object.body) {
            const body = object.body instanceof ActionRigidBody3D ? object.body.backendBody : object.body;
            this.world.removeRigidBody(body);
        }
        if (object.rigidBodies) {
            object.rigidBodies.forEach((body) => {
                //console.log("[PhysicsWorld] Removing object body:", body);
                const backendBody = body instanceof ActionRigidBody3D ? body.backendBody : body;
                this.world.removeRigidBody(backendBody);
            });
        }
        if (object.constraints) {
            object.constraints.forEach((constraint) => {
                //console.log("[PhysicsWorld] Removing object constraint:", constraint);
                this.world.removeConstraint(constraint);
            });
        }
        this.objects.delete(object);
    }

    pause() {
        this.isPaused = true;
    }

    resume() {
        this.isPaused = false;
        this.lastPhysicsTime = performance.now();
        this.physicsAccumulator = 0;
    }

    reset() {
        // nuke it
        this.broadphase = new PhysicsBackend.SAPBroadphase();
        this.narrowphase = new PhysicsBackend.NarrowPhase();
        this.solver = PhysicsBackend.createSolver();

        // Clear the backend's global object pools (no-op on backends that don't have any).
        PhysicsBackend.clearPools();

        if (this.terrainBody) {
            this.world.removeRigidBody(this.terrainBody);
            this.terrainBody = null;
        }

        this.objects.forEach((obj) => {
            this.removeObject(obj);
        });

        this.objects.clear();
    }

    getWorld() {
        return this.world;
    }
}
