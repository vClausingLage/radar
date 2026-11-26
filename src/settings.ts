import type { Archetype, Difficulty, RwrResponse, TrackWork } from './controller/pilot';

// PERFORMANCE PROFILING
// Enable profiling by setting DEBUG_PERFORMANCE in src/performance/profiler.ts
// When enabled, logs system timing metrics every 60 frames

// CAMERA (scenes/cameraRig.ts) — an offset scope: the view leads the radar cone
// so the cone's far edge stays on screen on a short laptop display, instead of
// spending half the screen on the empty space behind the ship.
export const cameraSettings = {
    // Zoom is fitted to the canvas so this much world (px) beyond the ring and
    // MIN_BEHIND_PX behind the ship fit along the screen's shorter side, then
    // clamped: below MIN_ZOOM ships and chaff stop being readable, above
    // MAX_ZOOM a big monitor would just magnify instead of showing more.
    // MIN_BEHIND_PX keeps the ship-mounted button panel (mode column down to
    // SHOOT, ~220 px aft of the hull) on screen.
    RING_MARGIN_PX: 60,
    MIN_BEHIND_PX: 240,
    MIN_ZOOM: .55,
    MAX_ZOOM: 1,
    // Fraction of the way to the wanted offset covered per 60 Hz sim tick. Low
    // enough that a hard turn swings the view instead of whipping it.
    LEAD_LERP: .05,
}

// WORLD bounds (the scene sets matter.world.setBounds from these in Game.create()).
export const world = {
    WIDTH: 2500,
    HEIGHT: 2500,
    // How close (px) to an edge a ship may get before AI steers away from it.
    BORDER_MARGIN: 300,
}

// STARFIELD — the sky (entities/starfield.ts). Scenery, invisible to every sensor.
export const starfieldSettings = {
    // The source picture is stretched over the scene's world, this much larger
    // than the world's longer side, so its edge never shows at the border.
    NEBULA_OVERSCAN: 1.024,
    // Canvas filter applied to the source: hides its blocky pixels and baked-in
    // stars, and holds the nebula well below the brightness of the radar's phosphor
    // lines. The hue turn keeps the dimmed core red: dimmed yellow reads as olive,
    // too near the scope's green.
    NEBULA_CANVAS_FILTER: 'blur(16px) hue-rotate(-32deg) saturate(0.9) brightness(0.42)',
    // How far past the canvas edge the picture is drawn, so the blur leaves no rim.
    NEBULA_EDGE_BLEED_PX: 48,
    // Far to near. scrollFactor is how fast a layer follows the camera (1 = the
    // world itself); the nearest layer moves most, as parallax does.
    LAYERS: [
        { scrollFactor: 0.2, count: 520, minRadiusPx: 0.5, maxRadiusPx: 1.1 },
        { scrollFactor: 0.5, count: 50, minRadiusPx: 1.0, maxRadiusPx: 1.7 },
    ],
}

// EXPLOSION — a hull breaking up (physics/renderer/physicsRenderer.ts).
export const explosionSettings = {
    // Above ships and terrain, as the old explosion sprite was.
    DEPTH: 1000,
    FLASH_SCALE: 3.2,
    FLASH_MS: 320,
    SHELL_RADIUS_PX: 90,
    SHELL_COLOR: 0xffd9a0,
    SHELL_MS: 650,
    FRAGMENT_COUNT: 48,
    // Px per second at the fastest; fragments keep flying straight in vacuum.
    FRAGMENT_SPEED: 170,
    FRAGMENT_MS: 1100,
    // Camera jolt, at full strength on top of the view centre, none beyond the range.
    SHAKE_RANGE_PX: 500,
    SHAKE_MS: 220,
    SHAKE_INTENSITY: 0.006,
}

// PLAYER SHIP
export const playerShipSettings = {
    SPEED: .1,
    TURN_SPEED: .08,
    DIRECTION: 270,
    START_POSITION: { 
        x: 1600, 
        y: 2385
    },
    LOADOUT: {
        'VIM-177': {
            load: 4,
            active: true
        },
        'VIM-220': {
            load: 2,
            active: false
        },
        // Infrared, short range, on an STT or IRST lock (FireControl.fireVim90).
        'VIM-90': {
            load: 2,
            active: false
        },
    }
}

// GAMEPAD
export const gamepadSettings = {
    // Stick deflection (0..1) below which it counts as centred: a worn stick
    // does not rest at exactly zero, and that drift must not steer the ship.
    STICK_DEADZONE: .2,
    // Trigger travel (0..1) at which L2 counts as pressed, well short of the
    // full pull a worn or slightly-off trigger may never report.
    TRIGGER_PRESS_THRESHOLD: .5,
    // Stick deflection (0..1) that counts as one step through the menu, well
    // past the deadzone so resting a thumb on the stick does not move the cursor.
    MENU_STICK_THRESHOLD: .5,
}

// RADAR
// How far an RWR hears a radar is not a number set here: it falls out of the
// energy in the pulse (see radar/data/signalPath.ts and RWR_NOISE_FLOOR), which
// is why the old RWR_RANGE_MULTIPLICATOR is gone rather than wired up. The
// figure it named — about 1.7x the emitter's rated range — is what the current
// noise floor happens to work out to.

// VISUAL RANGE — limited eyesight: objects beyond this fade out of sight
// rather than popping. Distinct from (and usually shorter than) radar
// detection range — you can be tracked on radar long before you can be seen.
// Measured to the nearest edge of each object's bounds, not its centre, so
// large scenery doesn't fade out while the player is still over part of it.
export const VISIBILITY_RANGE_PX = 300;
// Width of the fade transition, measured inward from VISIBILITY_RANGE_PX: an
// object is fully transparent at the range and fully opaque once this much
// closer than that.
export const VISIBILITY_FADE_BAND_PX = 100;

// VISUAL IDENTIFICATION — how close the player must get to a contact to
// identify it by eye ("visual"/"tally" in the brevity code): the range at
// which the other ship is drawn fully opaque, so what can be identified is
// exactly what can be seen clearly. Radar never answers the identity question.
export const VID_RANGE_PX = VISIBILITY_RANGE_PX - VISIBILITY_FADE_BAND_PX;

// LANDING — what happens when a hull meets terrain (see physics/landing.ts).
// Above MAX_TOUCHDOWN_SPEED any contact is a crash, whatever was hit. Below
// it an obstacle (rock, tower) merely stops the ship, and ground (pad,
// surface) is a landing only if the ship comes in on its tail: travelling
// astern, within TAIL_CONE_DEG of straight back. REVERSE_SPEED is the
// throttle's one astern setting, kept under the limit so a ship backing in is
// slow enough by construction; the player's 1/3 ahead is under it too, which
// is why a nose-first arrival is the crash, not the speed.
export const landingSettings = {
    MAX_TOUCHDOWN_SPEED: 0.06,
    TAIL_CONE_DEG: 30,
    REVERSE_SPEED: 0.04,
}

// FRAGMENTATION DAMAGE (physics/blast.ts) — off unless a scenario turns it on
// (Game.fragDamage()); everywhere else a hit is a kill. Damage is a share of a
// hull's integrity (1 = whole). Only the fragmentation warheads (VIM-220, VIM-90)
// chip; the VIM-177's high explosive still kills on contact.
export const fragSettings = {
    BLAST_RADIUS_PX: 60,
    BLAST_MAX_DAMAGE: 0.5,       // at the hull's skin, falling to 0 at the radius
    FUZE_RANGE_PX: 25,           // closest approach inside this sets the round off
    DIRECT_HIT_DAMAGE: 0.6,      // a warship takes two
    CARGO_DIRECT_HIT_DAMAGE: 1,  // a hauler has no armour to take one
    CRIPPLED_BELOW: 0.7,         // integrity under which a ship limps and breaks off
    CRIPPLED_THROTTLE: 1 / 3,
}

// TARGETS
export const targetShipSettings = {
    LOADOUT: {
        'VIM-177': {
            load: 4,
            active: true
        },
        'VIM-220': {
            load: 2,
            active: false
        },
    },
    TURN_RATE_CRUISER: 0.3,  // degrees per frame (at 60fps = 18°/sec)
    TURN_RATE_CARGO: 0.15,   // degrees per frame (at 60fps = 9°/sec)
}


// PILOTS — who sits in an AI cockpit (controller/aiUnitController.ts,
// controller/pilot.ts, decision_tree.md "Archetypes"). Doctrine and reaction
// times only: no archetype or difficulty flies faster, sees further or carries
// more than another - the simulation stays the referee.

// A per-ship timing band: each ship draws one multiplier uniformly from
// centre x (1 +- spread) when it is built (from an RNG seeded by its id, so a
// scene replays) and keeps it. Tight for a pilot who is the same every time,
// wide for one who is not - the tell a player would otherwise learn once and
// count down to the red spike.
export type TimingBand = { centre: number; spread: number };

export type ArchetypeDoctrine = {
    // The two-way word the beam-or-run evade carries
    // (TacticalPicture.personality); derived from the doctrine, not drawn.
    personality: 'aggressive' | 'defensive';
    // Multiplies the controller's base timings: STT lock delay, shot cooldown,
    // crank length, skate length, the silent part of a hunt. The base figures
    // are today's constants, so a band centred on 1 keeps them.
    timing: TimingBand;
    // Delay (ms) between hearing a lock warning and acting on it, and between a
    // TWS firing solution forming and the VIM-220 leaving: drawn per ship.
    reactionMs: [number, number];
    commitMs: [number, number];
    // Jitter on each shot and chaff decision (fraction of the interval).
    shotJitter: number;
    // Keeps the jammer running on the approach (its strobe is the tell, and it
    // wants to rewrite the target's sweep into a false track, so a TWS shot
    // flies to the wrong place); the hunter and the gambler. The others hold it
    // for their own defence.
    jamOnApproach: boolean;
    // Chaff clouds kept back from elective drops (after a shot, against a
    // seeker still searching) so the lock defence has one: scaled by caution.
    chaffReserve: number;
    // Spends chaff freely: any seeker strobe at any range, reserve ignored.
    chaffEager: boolean;
    // Throttle (fraction of cruise) when the transmitter is silent: the plume's
    // heat scales with it (Ship.irIntensityToward), so a cold approach is a
    // dimmer one to a passive sensor.
    coldThrottle: number;
    // Breaks off a crank with a hard turn across the target's beam (C.4).
    feints: boolean;
    // Listens on patrol, and with cover at hand waits in it, in EMCON, for one
    // shot (B.4).
    ambushes: boolean;
    // A radar heard but not held, and a track held outside reach (pilot.ts).
    rwrResponse: RwrResponse;
    trackWork: TrackWork;
};

export const archetypeSettings: Record<Archetype, ArchetypeDoctrine> = {
    hunter: {
        personality: 'aggressive', timing: { centre: 1, spread: 0.08 },
        reactionMs: [80, 220], commitMs: [0, 100], shotJitter: 0.08,
        jamOnApproach: true, chaffReserve: 1, chaffEager: false, coldThrottle: 1,
        feints: false, ambushes: false, rwrResponse: 'chase', trackWork: 'press',
    },
    stalker: {
        personality: 'defensive', timing: { centre: 1.1, spread: 0.15 },
        reactionMs: [250, 550], commitMs: [0, 300], shotJitter: 0.1,
        jamOnApproach: false, chaffReserve: 2, chaffEager: false, coldThrottle: 1 / 3,
        feints: false, ambushes: true, rwrResponse: 'ambush', trackWork: 'stalk',
    },
    gambler: {
        // Its trigger is the widest-spread of the four but capped at 0.6 s: between
        // equal ships the first VIM-220 at ~440 px usually decides it, so a 1.5 s
        // hesitation was a handicap rather than a personality. It jams on the
        // approach like the hunter: without a false track in the target's sweep
        // a loud, chaff-hungry pilot that loses the detection race has nothing
        // left when the seeker comes (duels: -0.35 -> -0.03 in open space).
        personality: 'aggressive', timing: { centre: 1, spread: 0.35 },
        reactionMs: [80, 900], commitMs: [0, 600], shotJitter: 0.25,
        jamOnApproach: true, chaffReserve: 0, chaffEager: true, coldThrottle: 1,
        feints: true, ambushes: false, rwrResponse: 'cross', trackWork: 'flank',
    },
    grinder: {
        personality: 'defensive', timing: { centre: 1, spread: 0.12 },
        reactionMs: [250, 600], commitMs: [400, 1000], shotJitter: 0.1,
        jamOnApproach: false, chaffReserve: 2, chaffEager: false, coldThrottle: 2 / 3,
        feints: false, ambushes: false, rwrResponse: 'hold', trackWork: 'hold',
    },
};

// DIFFICULTY — shifts the mix of pilots and how fast they react, never the
// physics. A scene hands every ship the same level (Game.difficulty).
export type DifficultyLevel = {
    // Multiplies the archetype's timing band (lock delay, cooldown, crank...).
    timingScale: number;
    // Multiplies reactionMs / commitMs: how long a pilot sits on a warning.
    reactionScale: number;
    // Share of a weapon's reach the pilot commits a shot at (1 = all of it).
    commitRangeFraction: number;
    // Clouds a pilot will spend in one fight, and whether it flies its jammer.
    chaffCap: number;
    jammer: boolean;
    // Relative weight of each archetype in a scene's population.
    mix: Record<Archetype, number>;
};

export const difficultySettings: Record<Difficulty, DifficultyLevel> = {
    rookie: {
        timingScale: 1.3, reactionScale: 1.6, commitRangeFraction: 0.75, chaffCap: 2, jammer: false,
        mix: { hunter: 0.1, stalker: 0, gambler: 0.3, grinder: 0.6 },
    },
    regular: {
        timingScale: 1, reactionScale: 1, commitRangeFraction: 1, chaffCap: 5, jammer: true,
        mix: { hunter: 0.35, stalker: 0.15, gambler: 0.2, grinder: 0.3 },
    },
    veteran: {
        timingScale: 0.8, reactionScale: 0.6, commitRangeFraction: 1, chaffCap: 5, jammer: true,
        mix: { hunter: 0.3, stalker: 0.3, gambler: 0.15, grinder: 0.25 },
    },
};

// RUBBER BAND — each win (loss) of a session shortens (lengthens) the pilots'
// reaction and commit delays by STEP, at most MAX_STREAK steps.
export const rubberBandSettings = { STEP: 0.08, MAX_STREAK: 3 };

// The archetype a scene gives its next ship: `roll` in [0, 1) is the scene's
// own draw (it owns the seed), walked down the difficulty's mix.
export function archetypeForRoll(difficulty: Difficulty, roll: number): Archetype {
    const mix = difficultySettings[difficulty].mix;
    const order = Object.keys(mix) as Archetype[];
    let rest = roll * order.reduce((sum, a) => sum + mix[a], 0);
    for (const archetype of order) {
        rest -= mix[archetype];
        if (rest < 0) return archetype;
    }
    return order[order.length - 1];
}


// FORMATION — how a two-ship flight holds station (controller/flight.ts).
// The wing flies a point fixed in the lead's body frame: SPACING_PX off to one
// side, TRAIL_PX behind. Spacing is a compromise between radar and flying. Two
// ships abreast at S px merge into one contact on a nose-on radar only beyond
// ~S / tan(RADAR_BEAM_WIDTH_DEG) = 19 S, so a tight pair reads as one ship
// further out; but a cruiser's turn radius is only speed / turn rate (about
// 19 px at the 0.1 patrol speed), so the lead pivots tightly and its hull
// sweeps through a close wingman's airspace. 80 px leaves a clear gap of
// roughly 50 px between hulls (each is ~28 px across).
export const formationSettings = {
    SPACING_PX: 80,            // lateral offset of the wing from the lead
    TRAIL_PX: 0,               // how far behind the lead the wing sits (0 = line abreast)
    // Inside this distance of its station the wing stops pointing at it and
    // flies the lead's heading, nudged by its lateral error, so it settles
    // instead of circling the point.
    CAPTURE_PX: 40,
    CAPTURE_ANGLE_DEG: 50,     // largest heading correction off the lead's while capturing
    // Throttle follows how far the station is ahead (+) or behind (-) along the
    // lead's heading: factor = 1 + along * GAIN, clamped to the two limits.
    SPEED_GAIN_PER_PX: 0.01,
    MIN_SPEED_FACTOR: 0.4,     // slowest the wing will fly to let a lead that is ahead of station pull back
    CATCHUP_SPEED_FACTOR: 1.5, // fastest it will fly to regain station
    // Closer than this to the lead and the wing abandons its station and
    // breaks away from it, whatever the lead is doing. It is sized to the time
    // the wing needs to turn out of the way (a 90 degree break at the cruiser
    // turn rate is 300 frames, during which a lead swinging toward it closes
    // ~30 px) plus the two hull radii.
    BREAKAWAY_PX: 65,
    // A wing this far over to the side its station is not on takes that side
    // as its station instead of crossing behind the lead (see Flight.guidance).
    // Half the spacing: clear of the lead's own centreline, so the swap is not
    // triggered by the wiggle of holding station.
    SWAP_BEYOND_PX: 40,
    // Look-ahead collision guard (Flight.onCollisionCourse): if holding present
    // headings brings the hulls inside PREDICT_CLEAR_PX within the horizon (a
    // few seconds - the wing's turn is 0.3 deg a frame, so it needs that much
    // warning to open the gap), the wing sidesteps. The clearance sits just
    // above BREAKAWAY_PX and below the 80 px station spacing, so holding
    // station abeam never trips it.
    PREDICT_CLEAR_PX: 70,
    PREDICT_HORIZON_FRAMES: 240,
    PREDICT_RANGE_PX: 300,
    SIDESTEP_DEG: 70,          // how far off the lead's heading the wing leaves its path
    // And not again for this long, so a pair turning through each other's
    // frames cannot swap back and forth.
    SWAP_COOLDOWN_MS: 10000,
}

// TACTICS — how a two-ship flight divides the work on one group of targets
// (controller/flight.ts, decision_tree.md "Flights"). Gameplay, not radar: the
// radar facts these lean on (the RWS half-azimuth, the ring) are cited, not set.
export const tacticSettings = {
    // The doctrine is looked at this often, not every frame, and a new answer
    // must stand for DWELL_MS before the flight acts on it. A radar picture
    // flickers (a track starved for a sweep, a group merging with its neighbour);
    // a flight that re-planned on every flicker would swing its wing from one
    // station to another and back. 500 ms is half a sweep leg; 1500 ms is three
    // looks in a row.
    REVIEW_MS: 500,
    DWELL_MS: 1500,
    // A group that blinks out of the shared picture keeps its place in the sort
    // (and the flight keeps its tactic) for this long. A target near the
    // detection knee drops out for a sweep or two at a time, so the hold is a
    // couple of sweep legs - long enough to bridge that, short enough that a
    // destroyed target frees the pair within seconds.
    PICTURE_HOLD_MS: 1500,
    // The hold once rounds have been fired: a pair that has shot cranks and
    // skates with its noses off the group (the skate alone runs 3-6 s), and
    // that is when its radars lose it. The group is kept for the length of the
    // manoeuvre rather than the length of a blink, so the engagement is not
    // abandoned and restarted between shots.
    ENGAGED_HOLD_MS: 8000,
    // A flight that has fired and then lost the group (the target ran, or the
    // pair skated out of sight) and finds it again within this long is in the
    // same fight: it resumes as the grinder, not as a fresh opener, and the
    // turn at the trigger is where it was left. A minute is longer than any
    // crank-and-skate and shorter than a patrol leg.
    ENGAGEMENT_MEMORY_MS: 60000,

    // Bracket: each member flies along a ray this many degrees either side of
    // the axis from the flight to the group, so the target sees the two
    // 2 x this apart at the end. 60 degrees is well past the 30 degree
    // half-azimuth of an RWS search cone (the widest a target has): the target
    // cannot keep both inside one scan, and while it points at one the other
    // is outside the beam altogether.
    // A flight working a group closes no nearer than this (px) to it: hold
    // station there. Outside the hull radii and the missile seeker's 250 px
    // activation range (a round that misses a group this close has already lit
    // its seeker), inside any shot the flight can take.
    STANDOFF_PX: 200,

    BRACKET_HALF_ANGLE_DEG: 60,
    // How far a member may point off the line of sight to the group while it
    // swings out to its ray. The member's own radar looks along its nose, and a
    // TWS cone is only 22.5 degrees either side, so the split is made just
    // inside that edge: the group stays in the cone while the pair opens out.
    // The angle opens by tan(offset) per e-fold of range closed, which is why a
    // bracket needs room to run (below).
    BRACKET_MAX_LOS_OFFSET_DEG: 22,
    // Steering gain: line-of-sight offset per degree still to open (saturates
    // at the maximum above, falls to zero as the member reaches its ray).
    BRACKET_OFFSET_GAIN: 0.5,
    // A bracket is picked only when the group is at least this far off. A hull
    // is first held around the 700 px ring and the flight needs DWELL_MS to
    // settle on a plan, so a group seen at the edge arrives here with ~600 px
    // to go. Closing at 22 degrees opens the pair by tan(22 deg) = 0.40 rad per
    // e-fold of range, so the 35 degree split below, from 80 px abeam, needs the
    // range to fall by about a factor of 1.8: done around 330 px. A group first
    // held nearer than this has no room left for it, and the flight takes the
    // quiet shot from where it is (shooter/cover).
    BRACKET_ENTRY_PX: 450,
    // The pair is "bracketed" once the target sees them this far apart: past
    // the 30 degree RWS half-azimuth with a few degrees in hand. Nobody shoots
    // from a bracket before this (the point of the geometry is that the target
    // cannot answer both) ...
    BRACKET_SPLIT_DEG: 35,
    // ... unless the group is this close to either of them, when there is no
    // room left to finish the split and the flight shoots from where it is.
    BRACKET_ABANDON_PX: 250,
}
