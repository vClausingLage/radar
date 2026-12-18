import Phaser from 'phaser';
import { viableShot } from '../radar/systems/modules/launchEnvelope';
import { Radar } from '../radar/systems/radar';
import { Ship, Target } from '../entities/ship';
import { Track } from '../radar/data/track';
import { archetypeSettings, difficultySettings, world, fragSettings } from '../settings';
import type { ArchetypeDoctrine, DifficultyLevel } from '../settings';
import { rwrHorizonPx } from '../radar/data/signalPath';
import { ANTENNA_AZIMUTH_DEG_BY_MODE, ANTENNA_SWEEP_STEP_DEG, RADAR_DEFAULT_RANGE_PX, RWR_TWS_REVISIT_MS } from '../radar/data/radarGameSettings';
import type { WorldSize } from '../types';
import type { Archetype, Difficulty } from './pilot';
import { Flight, FlightRole, Orders } from './flight';
import { PilotTiming, rollTiming } from './pilotTiming';
import { MissileDefense } from './missileDefense';
import { Countermeasures, JAM_AIM_RANGE_PX } from './countermeasures';
import { Ambush } from './ambush';
import { BearingHunt } from './bearingHunt';
import { EmitterLocator } from '../radar/systems/modules/emitterLocator';
import type { RwrContact } from '../radar/systems/modules/rwr';
import { CoverPilot } from './coverPilot';
import type { CoverPlan, CoverThreat } from './coverScout';
import { IrInterceptor } from './irInterceptor';
import { PlayerModel } from './playerModel';

// Behaviour states. The engagement flow is a cycle rather than a single state:
//   (HUNT →) INVESTIGATE → ENGAGE (shoot) → CRANK (support + open range) → SKATE (bug out)
// EVADE pre-empts everything the moment an enemy fire-control lock is detected.
// A wingman has one more: FORMATION, flying on its lead instead of any of the
// above (see decision_tree.md, "Flights").
enum AIState {
    PATROL,      // No contacts — flying a search ladder
    INVESTIGATE, // Radar contact, closing to lock
    ENGAGE,      // STT lock held — shooting
    CRANK,       // Just fired: turn target to the cone edge to open range (F-pole)
    SKATE,       // Missile away/spent: break lock and run
    EVADE,       // Being locked by an enemy — defend the shot
    HUNT,        // No contact, but an enemy radar was heard — fly down its bearing
    FORMATION,   // Wingman: hold station on the flight lead
    REACQUIRE,   // Flight member lost its own contact mid-attack — turn back to where it was
    AMBUSH,      // Stalker: waits in EMCON, in cover, and pops the transmitter for one shot
}

type Personality = 'aggressive' | 'defensive';

// Whether the unit is under way. An 'inactive' unit is a stationary emplacement:
// it holds position and heading, but its radar, jammer and weapons work normally.
export type UnitActivity = 'active' | 'inactive';

// ── Tunables ───────────────────────────────────────────────────────────────
// Start the engagement inside the coast limit, leaving room to steer.
// The trigger checks the current shot again after the pilot's commit delay.
const FIRE_RANGE_FRACTION = 0.8;
const SHOT_RECHECK_MS = 250;
const INVESTIGATE_STT_MIN_AGE = 2;    // wait ~2 scans of a track before locking it
// Whenever a pilot turns its nose off a contact it holds on its own radar - a
// crank, a bracket's split - it keeps the contact this far (deg) inside the
// edge of the cone the radar can hold it in (Radar.holdingHalfAzimuthDeg): 30°
// in RWS and STT, 22.5° in TWS. Not right on the edge, because the bearing it
// steers by is the track's, a scan old, and a crossing target walks on while
// the ship's own turn rate lags behind the command. Past the edge the beam
// never visits the contact again, the track ages out and the attack stops.
const SCOPE_EDGE_MARGIN_DEG = 6;
// A flight member that loses its own contact anyway (it out-turned the cone,
// chaff, a rock) remembers where it last saw it and turns back in towards
// that point for this long, radar in wide search, rather than giving up the
// attack: the contact was there a moment ago and has not gone far.
const REACQUIRE_MEMORY_MS = 10000;
// ... and stops looking once it has flown this close to the remembered point:
// whatever was there has moved on and the search found nothing.
const REACQUIRE_ARRIVAL_PX = 150;
const PATROL_LEG_PX = 500;            // straight leg of the search ladder
const PATROL_STEP_PX = 150;           // sideways step between legs
const PATROL_MARGIN_PX = 300;         // keep the ladder this far off the world edge
const ROUTE_ARRIVAL_PX = 60;          // a fixed route's destination counts as reached this close
// An RWR gives a bearing, never a range, and hears an enemy radar far beyond
// the range our own radar can paint it at (emission falls with range², the
// echo with range⁴ — data/signalPath.ts). But it could not have heard it from
// beyond the one-way horizon either, so a heard emitter is remembered as a
// line segment: from where we stood when we heard it, down the bearing, as far
// as that horizon (or the world edge, if nearer). The hunt flies the segment
// until the radar makes a real track or the whole segment has been searched —
// not on a clock: at cruise speed a timer short of the horizon turns back
// before the emitter could even be reached.
const HUNT_LOOKAHEAD_PX = 200;        // steer for a point this far down the line, to fly onto it

// ── Pilot doctrine (decision_tree.md, "Archetypes") ────────────────────────
// The timings above are the base figures; each pilot scales them by its own
// band (settings.archetypeSettings x difficultySettings). What follows is
// doctrine shared by every pilot that uses it.

// How far a feint swings: a gambler's crank runs normally to FEINT_START of its
// length, then holds the far side of the beam until FEINT_BACK, then returns
// to its own side for the rest - across the target's beam and back.
const FEINT_START = 0.25;
const FEINT_BACK = 0.75;
// Approach shaping (closeOn). A VIM-177 is guided on the shooter's own lock to
// the end, so it comes in on a collision course: the aim point leads a moving
// track by this share of the range. A VIM-220 is fire-and-forget, so it comes
// in 'lagging' to one side of the line of sight, which keeps the closing rate
// moderate and the contact inside the TWS cone as the track matures inside the
// ring rather than arriving at it.
const APPROACH_LEAD_FRACTION = 0.2;
const APPROACH_220_OFFSET_DEG = 12;
const APPROACH_220_SLOW_FACTOR = 0.7;     // throttle while a track is still maturing short of reach
const COVER_HOLD_SPEED = 0;            // throttle fraction while sheltering: hold station (a drifting hull would fly on into the rock it hides behind)
const BREAK_ARRIVAL_PX = 80;          // a break's cover point counts as reached this close
// The player model's memory of "just before": a lock heard this recently makes a
// following missile a shot off a lock; an emitter heard this recently makes a
// seeker an announced one.
const SHOT_ORIGIN_MEMORY_MS = 6000;
// A contact within this much (deg) of nose-on that makes no sound on the RWR for
// this long is taken to be closing on a passive sensor.
const SILENT_CLOSER_ASPECT_DEG = 45;
const SILENT_CLOSER_MS = 15000;
// Heard, not held (BearingHunt). The baseline leg: this far off the bearing, most
// of the way across it (the fix comes from the sideways part) but still closing.
const CROSS_OFFSET_DEG = 70;
// A fix is crossed as if the emitter stood still: search this much past it.
const FIX_SEARCH_MARGIN = 1.3;
// Working a track (TrackWork). A contact heading within this much of us is
// closing; a holder waits this long for one to come, and inside reach comes no
// nearer than this share of it.
const HOLD_CLOSING_ASPECT_DEG = 60;
const HOLD_WAIT_MS = 30000;
const HOLD_INSIDE_FRACTION = 0.9;
// An ambusher in cover turns to the last track it saw, from memory: this long
// before it is stale, or until it has come this close.
const STALK_MEMORY_MS = 60000;
const STALK_ARRIVAL_PX = 150;
// Lying in wait (B.4): arrived on the ground this close (px), and patient for
// this long there.
const LAIR_ARRIVAL_PX = 25;
const LAIR_WAIT_MS = 45000;
const OWN_CLOUD_PX = 150;             // a cloud this close to one of ours, or to a mate, is ours
const ASPECT_SAMPLE_MS = 2000;        // one approach-aspect observation per this

export class AiUnitController {
    private state: AIState = AIState.PATROL;
    private readonly personality: Personality;
    private readonly archetype: Archetype;
    private readonly doctrine: ArchetypeDoctrine;
    private readonly level: DifficultyLevel;
    private readonly difficulty: Difficulty;
    private recheckAt = 0;
    private closeUntil = 0;
    // Per-ship variance comes from here, seeded by the ship's id so a scene
    // replays: the global Math.random stream the seeded tests share is never
    // drawn from by a pilot's timing.
    private readonly rng: Phaser.Math.RandomDataGenerator;
    private readonly timing: PilotTiming;
    // A scene's rubber band on how fast the pilots react (1 = as drawn).
    private reactionBias = 1;

    private readonly scene: Phaser.Scene;
    private readonly ship: Target;
    private turnRate: number;
    private readonly radar: Radar | null;
    private readonly activity: UnitActivity;

    private debugText?: Phaser.GameObjects.Text;

    // Engagement timing.
    private nextShotAt = 0;
    private sttLockAcquiredAt: number | null = null;
    private currentSttTargetId: number | null = null;
    private crankUntil = 0;
    private crankSide = 1;             // +1/−1: which way to crank the nose
    private skateUntil = 0;
    private evadeSide = 1;
    private readonly missileDefense = new MissileDefense();
    private primaryWarning: RwrContact | null = null;
    // Are we being locked by an enemy fire-control radar? Refreshed from our
    // own RWR every frame before the state rules read it.
    private sttTracked = false;

    // The flight this ship belongs to, and which half of it. A wingman flies
    // FORMATION on its lead for as long as the lead lives; if it dies the wing
    // drops back to the ordinary doctrine as a single ship.
    private flight: Flight<Ship> | null = null;
    private flightRole: FlightRole = 'lead';
    private wasInFormation = false;
    // Fraction of cruise speed the throttle is set to this frame (a wingman
    // regaining or giving up station); 1 for everyone else.
    private speedFactor = 1;
    // This frame's chosen contact is the lead's datalinked track, not one of
    // our own: we are cued onto it but hold nothing ourselves (a silent wing).
    private contactViaLink = false;
    // ... or the contact is the wing's track and only a cue: the lead is
    // pointed at it to go and look, but holds no track of its own to shoot on.
    private contactCueOnly = false;
    // What the flight's tactic lets this ship do this frame (decision_tree.md,
    // "Flights"). Outside a flight: no limits.
    private orders: Orders = { tactic: 'formation', mayShoot: true, silent: false };
    // Last known contact position, so SKATE/EVADE can flee a direction even after
    // the lock (and thus the live track) is gone.
    private lastTargetPos: { x: number; y: number } | null = null;
    // Where our own radar last held a matured contact, and when: what REACQUIRE
    // turns back to. Only our own track counts - a link cue was never ours to
    // lose - and it is forgotten on purpose when we turn away (SKATE, EVADE).
    private lastOwnContact: { pos: { x: number; y: number }; seenAt: number } | null = null;
    // When the current lock warning was first heard (reaction latency counts
    // from it), or null with no lock.
    private lockHeardAt: number | null = null;
    // When this engagement began, for the VIM-220 commit delay.
    private engageSince = 0;
    // Which side a VIM-220 approach lags to (+1/-1).
    private approachSide = 1;

    // The pilot's hardware doctrine and senses, each its own subsystem class:
    // chaff and jammer, the chart (B.1-B.3), what this fight has taught it about
    // the opponent (A.2), and the silent IR sensor discipline (D.2).
    private readonly cm: Countermeasures;
    private readonly ambush: Ambush;
    private readonly bearingHunt: BearingHunt;
    private readonly locator = new EmitterLocator();
    // Where a stalker last held a contact on its own radar, course and speed
    // (px/ms) then: what it closes on in the dark.
    private datum: { pos: { x: number; y: number }; dirDeg: number; speed: number; at: number } | null = null;
    // The ground an ambush waits on: picked on entry and kept, with when the
    // wait is over (it starts on arrival).
    private lair: { plan: CoverPlan; until: number; arrived: boolean; looks: number } | null = null;
    private holdWaitSince: number | null = null;
    private crossSide: number | null = null;
    private holdSeenAt = -Infinity;
    private readonly cover: CoverPilot;
    private readonly model = new PlayerModel();
    private readonly interceptor: IrInterceptor;
    // Flying the silent IR doctrine this frame (D.2).
    private irMode = false;
    // Which seeker is being heard and since when, for the player model.
    private modelSarhSeen = false;
    private modelSeekerSeen = false;
    private modelJamSeen = false;
    private lastAspectAt = 0;
    // How far the chaff sightings have been counted, and how long a contact has
    // closed on us without a sound on the RWR.
    private chaffCountedTo = 0;
    private silentCloserSince: number | null = null;
    private lastLockSeenAt = -Infinity;
    private evadeSawSeeker = false;
    // The beam heading while searched in clutter (B.3), or null.
    private notchHeading: number | null = null;
    // Crippled by a blast (G.4), and the parting cloud already laid.
    private limping = false;

    // Last enemy platform radar the RWR heard: the bearing, when, and the line
    // segment it must lie on (from where we heard it, `lengthPx` down the
    // bearing — see HUNT_LOOKAHEAD_PX above).
    private heardEmitter: {
        bearingDeg: number;
        heardAt: number;
        from: { x: number; y: number };
        lengthPx: number;
        kind: RwrContact['kind'];
        tracked: boolean;
    } | null = null;
    private huntStartedAt = 0;

    // Patrol search ladder.
    private patrolRoute: { x: number; y: number }[] = [];
    private patrolIndex = 0;
    private cargoWaypoints: { x: number; y: number }[] = [];
    private cargoWaypointIndex = 0;
    // A generated cargo route is a loop; a route handed in via setRoute() is a
    // flight with a destination, after which the ship holds where it stopped.
    private routeLoops = true;
    private arrived = false;

    constructor(params: {
        scene: Phaser.Scene;
        ship: Target;
        turnRate?: number;
        radar?: Radar | null;
        activity?: UnitActivity;
        // The doctrine this pilot flies; unset, the coin flip picks one.
        archetype?: Archetype;
        difficulty?: Difficulty;
    }) {
        this.scene = params.scene;
        this.ship = params.ship;
        this.turnRate = params.turnRate ?? 0;
        this.radar = params.radar ?? null;
        this.activity = params.activity ?? 'active';
        // Cargo is always a grinder (defensive, never feints or ambushes). A
        // cruiser flies the archetype its scene gave it; with none, the one
        // coin flip that has always decided its personality now picks between
        // the two doctrines that personality used to mean: aggressive is the
        // hunter, defensive the grinder. That is the only draw from the global
        // random stream; a scene that names the archetype draws nothing.
        this.archetype = this.ship.shipType === 'cargo'
            ? 'grinder'
            : params.archetype ?? (Phaser.Math.Between(0, 1) === 0 ? 'hunter' : 'grinder');
        this.doctrine = archetypeSettings[this.archetype];
        this.personality = this.doctrine.personality;
        this.difficulty = params.difficulty ?? 'regular';
        this.level = difficultySettings[this.difficulty];
        this.rng = new Phaser.Math.RandomDataGenerator([`pilot-${this.ship.id}`]);
        this.timing = rollTiming(this.doctrine, this.level, this.rng);
        this.approachSide = this.rng.pick([-1, 1]);
        this.cm = new Countermeasures({
            scene: this.scene, ship: this.ship, radar: this.radar, doctrine: this.doctrine, level: this.level,
            turnRate: this.turnRate, jittered: ms => this.jittered(ms), missilesLeft: () => this.missilesLeft(),
            reactionMs: () => this.reactionMs(),
        });
        this.ambush = new Ambush(this.radar, ms => this.jittered(ms));
        this.bearingHunt = new BearingHunt(this.doctrine.rwrResponse, ms => this.jittered(ms));
        this.cover = new CoverPilot(this.ship, this.scene, this.turnRate);
        this.interceptor = new IrInterceptor(this.radar, () => this.scene.time.now);

        this.createDebugText();
        // A stationary unit has no route to fly.
        if (this.activity === 'active') {
            if (this.ship.shipType === 'cargo') {
                this.cargoWaypoints = this.generateCargoRoute();
            } else {
                this.patrolRoute = this.generatePatrolRoute();
            }
        }
    }

    // Release what the controller owns in the scene (the DEV state label). The
    // ship itself belongs to the scene, so it is left alone — this only detaches
    // the brain, e.g. when a scenario wants an inert prop instead of an opponent.
    destroy(): void {
        this.debugText?.destroy();
        this.debugText = undefined;
    }

    // Fly as one half of a flight. Radar wiring (the datalink) is the
    // factory's job; this only gives the controller its role.
    public joinFlight(flight: Flight<Ship>, role: FlightRole): void {
        this.flight = flight;
        this.flightRole = role;
        // The lead's chart is the flight's, for the wing's break (F.1).
        if (role === 'lead') {
            flight.setCoverScout(this.cover.scout);
            flight.setLeadArchetype(this.archetype);
        }
    }

    // This pilot's drawn timings, and the doctrine it flies (tests, DEV label).
    public getTiming(): Readonly<PilotTiming> {
        return this.timing;
    }

    // What this fight has taught the pilot about its opponent (tests, DEV label).
    public getPlayerModel(): PlayerModel {
        return this.model;
    }

    public getArchetype(): Archetype {
        return this.archetype;
    }

    // A scene's rubber band: scales the reaction and commit delays (1 = as drawn)
    // when the win rate skews. Nothing else about the pilot moves.
    public setReactionBias(bias: number): void {
        this.reactionBias = Math.max(0.25, bias);
    }

    private reactionMs(): number {
        return this.timing.reactionMs * this.reactionBias;
    }

    // A decision's own jitter: the interval times a draw within the archetype's
    // band, so two shots from one pilot are never the same distance apart.
    private jittered(ms: number): number {
        return ms * this.rng.realInRange(1 - this.doctrine.shotJitter, 1 + this.doctrine.shotJitter);
    }

    // The state the controller is in, by name (tests and the DEV label).
    public getStateName(): keyof typeof AIState {
        return AIState[this.state] as keyof typeof AIState;
    }

    // A wingman with a living lead. Everything else - the lead, a lone ship,
    // a wing whose lead has been shot down - flies the ordinary doctrine.
    private inFormation(): boolean {
        return this.flight !== null && this.flightRole === 'wing' && this.flight.leadAlive();
    }

    // Replace the generated loop with a fixed itinerary whose last point is the
    // destination (a landing pad, a station). Cargo flies it as a delivery; a
    // cruiser flies it as an ingress route — a raid — leaving it to engage
    // whatever it finds and rejoining it afterwards (see executePatrol).
    public setRoute(waypoints: { x: number; y: number }[]): void {
        this.cargoWaypoints = waypoints.map(p => ({ x: p.x, y: p.y }));
        this.cargoWaypointIndex = 0;
        this.routeLoops = false;
        this.arrived = false;
    }

    // True once a routed ship has reached its destination and stopped.
    public hasArrived(): boolean {
        return this.arrived;
    }

    private createDebugText(): void {
        if (!import.meta.env.DEV) return;
        this.debugText = this.scene.add.text(this.ship.x, this.ship.y - 24, '', {
            fontSize: '11px',
            color: '#00ff88',
            backgroundColor: '#001a11',
        }).setOrigin(0.5, 1);
    }

    private updateDebugText(): void {
        if (!this.debugText) return;
        const stateNames = ['PATROL', 'INVESTIGATE', 'ENGAGE', 'CRANK', 'SKATE', 'EVADE', 'HUNT', 'FORMATION', 'REACQ', 'AMBUSH'];
        const lock = this.sttLockAcquiredAt !== null
            ? `L:${Math.floor((this.scene.time.now - this.sttLockAcquiredAt) / 1000)}s`
            : 'L:--';
        const w220 = this.radar?.getWeaponLoad('VIM-220') ?? 0;
        const w177 = this.radar?.getWeaponLoad('VIM-177') ?? 0;
        const activity = this.activity === 'inactive' ? ' STATIC' : '';
        this.debugText.setText(
            `AI ${this.ship.id} ${this.archetype[0].toUpperCase()}${activity} [${stateNames[this.state]}] ${lock} D:${this.ship.getRemainingDecoys()} M:${w220}/${w177}`,
        );
        this.debugText.setPosition(this.ship.x, this.ship.y - 24);
    }

    // Called every frame.
    updateContinuous(): void {
        if (!this.ship.active || !this.ship.body) {
            this.destroy();
            return;
        }

        const radar = this.radar;
        this.speedFactor = 1;
        // Losing the lead puts the wing back on its own: its old patrol ladder
        // was laid out around the spawn point, so lay a fresh one from here.
        const inFormation = this.inFormation();
        if (this.wasInFormation && !inFormation) this.patrolRoute = [];
        this.wasInFormation = inFormation;

        const now = this.scene.time.now;
        if (this.flight?.leadAlive()) this.orders = this.flight.ordersFor(this.ship, now);
        else this.orders = { tactic: 'formation', mayShoot: true, silent: false };

        const preferredTrack = this.selectContact(radar?.getHostileTracks() ?? []);
        const sttTrack = radar?.getSttTrack() ?? null;
        this.rememberOwnContact(preferredTrack, now);

        // Weapon doctrine: spend the fire-and-forget VIM-220s first (TWS shots,
        // no lock needed), then fall back to the SARH VIM-177 (needs STT).
        const weapon = this.engagementWeapon();
        // The track the current weapon engages with: the STT lock for the 177,
        // any maintained TWS track for the 220.
        const engagementTrack = weapon === 'VIM-220' ? (preferredTrack ?? null) : sttTrack;

        // Are we being locked by an enemy fire-control radar? (from our RWR)
        const signals = radar?.rwrReceiver.getRwrSignals() ?? [];
        this.primaryWarning = this.missileDefense.observe(signals, now)
            ?? signals.find(c => c.isLocked) ?? signals[0] ?? null;
        this.sttTracked = this.primaryWarning?.isLocked ?? false;
        const platform = radar?.rwrReceiver.getPlatformContact();
        if (platform && this.worthHunting(platform)) this.hearEmitter(platform);
        // The reaction latency runs from the moment the warning first sounded.
        if (!this.sttTracked) this.lockHeardAt = null;
        else if (this.lockHeardAt === null) this.lockHeardAt = now;
        this.senseOpponent(now, preferredTrack, signals);
        this.cm.defendAgainstSeeker(
            now, this.state === AIState.EVADE,
            signals.some(c => c.missile !== undefined && !c.isLocked),
        );
        // Thermal discipline against a weapon that arrives unannounced (A.2/D.1).
        if (this.model.expectsSilentShot() && this.state !== AIState.EVADE) this.runCold();
        this.irMode = this.interceptor.active();
        if (this.irMode) this.interceptor.keepSilent();
        this.notchHeading = this.searchedNotch(now);

        this.updateSttLockTracking(sttTrack?.id ?? null);
        this.updateState(preferredTrack, weapon, engagementTrack);

        switch (this.state) {
            case AIState.EVADE: this.executeEvade(); break;
            case AIState.SKATE: this.executeSkate(); break;
            case AIState.CRANK: this.executeCrank(weapon, engagementTrack); break;
            case AIState.ENGAGE: this.executeEngage(weapon, engagementTrack); break;
            case AIState.INVESTIGATE: this.executeInvestigate(preferredTrack, weapon); break;
            case AIState.HUNT: this.executeHunt(); break;
            case AIState.PATROL: this.executePatrol(); break;
            case AIState.FORMATION: this.executeFormation(); break;
            case AIState.REACQUIRE: this.executeReacquire(); break;
            case AIState.AMBUSH: this.executeAmbush(preferredTrack); break;
        }
        // Damage sets the pace whatever the state asks for, the hauler's included.
        if (this.ship.isCrippled()) this.limp();
        // Whatever the state, a wingman too close to its lead breaks away from
        // it (Flight.guidance): EVADE or the border turn must not fly it into
        // the lead either.
        this.guardSeparation();
        this.publishStatus();

        // Border avoidance overrides state steering at the world edge. A
        // stationary unit can never reach an edge, so it skips both — and so
        // does a ship that has reached its destination and is holding there.
        if (this.activity === 'active' && !this.arrived) {
            this.avoidBorder();
            this.applyMovement();
        } else {
            this.ship.setVelocity(0, 0);
        }
        this.updateDebugText();
    }

    // The contact this pilot works. A wingman's own track (tagged by the flight
    // datalink) is never one: it is left out of what is investigated or engaged.
    //
    // Alone, tracks are geometry-only (no entity id): take the highest-confidence
    // one. In a flight the shared picture is sorted (Flight.assignmentFor) and
    // each member works its own group: the lead the left-most, the wing the
    // right-most. The lead falls back to its best track if its group is not one
    // it holds; the wing has no business beyond its group, so with none it
    // stays on the lead. A wing with no track of its own on its group but the
    // lead's report of it is cued onto that (contactViaLink), and holds EMCON
    // while it closes.
    private selectContact(tracks: Track[]): Track | undefined {
        this.contactViaLink = false;
        this.contactCueOnly = false;
        const best = tracks.reduce<Track | undefined>(
            (top, t) => (!top || t.confidence > top.confidence ? t : top),
            undefined,
        );
        if (!this.flight || !this.flight.leadAlive()) return best;

        const assignment = this.flight.assignmentFor(this.ship, this.scene.time.now);
        // A wing ordered silent works from the link alone; whatever it still
        // holds of its own is a leftover of the last time it radiated.
        const own = assignment && !(this.flightRole === 'wing' && this.orders.silent)
            ? this.flight.ownTrackOn(assignment, tracks)
            : undefined;
        if (this.flightRole === 'lead') {
            // Its own group is not on its radar (a dropout, a sweep not yet
            // round): any other contact will do, but not the one the sort gave
            // the wing - that would double up on one target and leave the
            // lead's own unengaged.
            const now = this.scene.time.now;
            const fallback = own ? undefined : tracks.reduce<Track | undefined>(
                (top, t) => this.flight!.onPartnersGroup(this.ship, t, now) ? top
                    : (!top || t.confidence > top.confidence ? t : top),
                undefined,
            );
            if (own ?? fallback) return own ?? fallback;
            // Nothing of its own: the wing's track on the group is a cue to
            // point the radar and go and look. It is never a firing solution -
            // only the wing has launch-on-remote.
            if (assignment?.remote) {
                this.contactCueOnly = true;
                return assignment.remote;
            }
            return undefined;
        }

        // A wing with empty rails has nothing to prosecute: it stays on the lead.
        if (this.missilesLeft() === 0) return undefined;
        if (own) return own;
        if (assignment?.remote) {
            this.contactViaLink = true;
            return assignment.remote;
        }
        return undefined;
    }

    // ── State machine ──────────────────────────────────────────────────────

    // Which weapon the next engagement uses: fire-and-forget VIM-220s first,
    // then the SARH VIM-177s.
    private engagementWeapon(): 'VIM-220' | 'VIM-177' {
        return (this.radar?.getWeaponLoad('VIM-220') ?? 0) > 0 ? 'VIM-220' : 'VIM-177';
    }

    // Pick the next state: what the doctrine says, unless the hull is out of the fight.
    private updateState(
        track: Track | undefined,
        weapon: 'VIM-220' | 'VIM-177',
        engagementTrack: Track | null,
    ): void {
        // A crippled warship is out of the fight: it defends against a lock and
        // otherwise breaks contact.
        if (this.ship.isCrippled() && this.ship.shipType !== 'cargo') {
            this.enter(this.sttTracked ? AIState.EVADE : AIState.SKATE);
            return;
        }
        const readyToEngage = this.isReadyToEngage(weapon, engagementTrack);
        const next = this.scriptedState(track, readyToEngage, engagementTrack);
        if (next !== null) this.enter(next);
    }

    // Ready to shoot? The 177 needs its STT lock; the 220 just needs a matured
    // TWS track (radar mode is set up during INVESTIGATE).
    // A cued wing needs no TWS track: a 220 on the lead's link track just needs
    // that track fresh, inside our ring and a round on the rail. The 177 has no
    // such option - it rides our own illumination - so it never counts here.
    private isReadyToEngage(weapon: 'VIM-220' | 'VIM-177', engagementTrack: Track | null): boolean {
        // The tactic can hold fire (the cover, the bracket not yet formed, the
        // grinder's member without the shot token), and a cue is no solution.
        if (!this.orders.mayShoot || this.contactCueOnly) return false;
        // ... and so can a flight mate standing where the round would look.
        if (engagementTrack && !this.deconflicted(engagementTrack)) return false;
        if (this.contactViaLink) {
            return weapon === 'VIM-220' && engagementTrack !== null
                && engagementTrack.age >= INVESTIGATE_STT_MIN_AGE
                && Boolean(this.radar?.canShootOnRemote(engagementTrack));
        }
        if (engagementTrack !== null && !this.inReach(weapon, engagementTrack)) return false;
        return weapon === 'VIM-220'
            ? engagementTrack !== null
                && engagementTrack.age >= INVESTIGATE_STT_MIN_AGE
                && this.radar?.getMode() === 'tws'
            : engagementTrack !== null;
    }

    // Is the track inside the share of the weapon's reach worth firing at?
    private inReach(weapon: 'VIM-220' | 'VIM-177', track: Track): boolean {
        return track.dist <= this.reachPx(weapon);
    }

    // How far out this pilot will shoot the weapon (px).
    private reachPx(weapon: 'VIM-220' | 'VIM-177'): number {
        const reach = this.radar?.getMissileRange(weapon) ?? 0;
        return reach * FIRE_RANGE_FRACTION * this.level.commitRangeFraction * this.model.commitRangeFactor();
    }

    // A shot at `track` is clear of the flight mate (Flight.clearToFire). Outside
    // a flight there is no one to check.
    private deconflicted(track: Track): boolean {
        return !this.flight?.leadAlive() || this.flight.clearToFire(this.ship, track.pos, this.scene.time.now);
    }

    // The hand-written doctrine (decision_tree.md). Null means carry on: a
    // post-shot manoeuvre is still running.
    private scriptedState(
        track: Track | undefined,
        readyToEngage: boolean,
        engagementTrack: Track | null,
    ): AIState | null {
        const now = this.scene.time.now;

        // Highest priority: an enemy has a fire-control lock on us → defend,
        // once the pilot has taken in the warning (reaction latency: a pilot
        // already defending does not wait again when the lock flickers).
        if (this.sttTracked && (this.state === AIState.EVADE
            || now - (this.lockHeardAt ?? now) >= this.reactionMs())) return AIState.EVADE;

        // The plan has been called off: the lead turns away and the wing leaves
        // with it.
        if (this.orders.leave && this.ship.shipType !== 'cargo') {
            return this.flightRole === 'wing' ? AIState.FORMATION : AIState.SKATE;
        }

        // A wingman with nothing sorted to it stays on its lead - unless it is
        // still working through a shot it took (crank, skate), which runs to
        // completion before it rejoins.
        if (this.inFormation() && !track && !this.finishingShot(now) && !this.canReacquire()) return AIState.FORMATION;

        // Cargo never prosecutes an attack; it just flies its route (evade above
        // still applies).
        if (this.ship.shipType === 'cargo') return AIState.PATROL;

        // Post-shot maneuvers run to completion before re-evaluating.
        if (this.state === AIState.SKATE && now < this.skateUntil) return null;
        if (this.state === AIState.CRANK) {
            // Keep cranking while the window is open and the engagement source
            // (STT lock / TWS track) survives. A flight member that lost it with
            // the window still open turns back in to find it - the shot needs
            // supporting and the partner is still pressing; otherwise bug out.
            if (now < this.crankUntil && engagementTrack) return null;
            if (now < this.crankUntil && !track && this.canReacquire()) return AIState.REACQUIRE;
            return AIState.SKATE;
        }

        // An ambush runs its course (wait, pop, wait...) unless the pop gives
        // a firing solution: then the shot is taken.
        if (this.state === AIState.AMBUSH && this.ambushRunning()) {
            return readyToEngage ? AIState.ENGAGE : null;
        }

        // The silent interceptor works whatever its head holds: bearings, no track.
        if (this.irMode && this.interceptor.holding()) return AIState.INVESTIGATE;
        if (readyToEngage) return AIState.ENGAGE;
        // A hunt is only broken off for a real track: one confirmed by a second
        // paint (age ≥ INVESTIGATE_STT_MIN_AGE). A single return may be a
        // thermal false alarm (RADAR_PFA) or a sidelobe flicker, and chasing it
        // throws away the one solid lead we have — the bearing. The beam keeps
        // sweeping down that bearing, so a real target ahead is painted again
        // within a scan or two and matures on its own.
        const confirmed = track !== undefined && track.age >= INVESTIGATE_STT_MIN_AGE;
        // A stalker with a range and cover at hand does not walk in radiating: it
        // remembers the track, goes dark and lets it come.
        if (track && confirmed && this.stalks(track) && this.pickLair(track.pos)) {
            this.setDatum(track);
            return AIState.AMBUSH;
        }
        if (track && (confirmed || !this.canHunt())) return AIState.INVESTIGATE;
        // A contact of our own, lost a moment ago, is a better lead than a
        // heard bearing: it had a range.
        if (!track && this.canReacquire()) return AIState.REACQUIRE;
        if (this.canHunt()) {
            const heard = this.heardEmitter;
            return heard && this.canAmbush() && this.pickLair({ bearingDeg: heard.bearingDeg }) ? AIState.AMBUSH : AIState.HUNT;
        }
        return AIState.PATROL;
    }

    // A stalker alone, with a fire-and-forget round on the rail, and not already
    // held in somebody's track-while-scan (there is nothing left to hide then).
    // It also needs ground to wait on (pickLair): dark in the open it is a hull
    // in somebody's beam that has given up its own radar. A flight has its own
    // tactics and does not ambush; a raider with a route has somewhere to be.
    private canAmbush(): boolean {
        return this.doctrine.ambushes
            && this.ship.shipType !== 'cargo'
            && this.free()
            && !this.irMode && !this.sttTracked && !this.trackedNow()
            && (this.radar?.getWeaponLoad('VIM-220') ?? 0) > 0
            && !this.ambush.coolingDown(this.scene.time.now);
    }

    // A narrowed scan on us, heard a moment ago.
    private trackedNow(): boolean {
        const heard = this.heardEmitter;
        return heard !== null && heard.tracked && this.scene.time.now - heard.heardAt < SHOT_ORIGIN_MEMORY_MS;
    }

    // Outside reach, and an ambush is possible: the track is let come.
    private stalks(track: Track): boolean {
        return this.doctrine.trackWork === 'stalk' && this.canAmbush() && !this.inReach('VIM-220', track);
    }

    // Choose the ground to wait on, out of sight of the threat; false in the open.
    private pickLair(threat: CoverThreat): boolean {
        const now = this.scene.time.now;
        const plan = this.cover.lair(threat, now);
        if (!plan) return false;
        const flightMs = plan.arrivalFrames * 1000 / 60;
        this.lair = { plan, until: now + flightMs + LAIR_WAIT_MS, arrived: plan.inCover, looks: 0 };
        return true;
    }

    private setDatum(track: Track): void {
        // Track speed is px per radar update, one sweep leg of the mode it is in.
        const mode = this.radar?.getMode() === 'tws' ? 'tws' : 'rws';
        const sweepMs = ANTENNA_AZIMUTH_DEG_BY_MODE[mode] / ANTENNA_SWEEP_STEP_DEG * 1000 / 60;
        this.datum = {
            pos: { x: track.pos.x, y: track.pos.y }, dirDeg: track.dir,
            speed: track.speed / sweepMs, at: this.scene.time.now,
        };
        this.lastTargetPos = { ...this.datum.pos };
    }

    // The remembered track carried forward on its course, while it is fresh and
    // not yet flown up to.
    private liveDatum(): { x: number; y: number } | null {
        if (!this.datum) return null;
        const dt = this.scene.time.now - this.datum.at;
        const rad = Phaser.Math.DegToRad(this.datum.dirDeg);
        const pos = {
            x: this.datum.pos.x + Math.cos(rad) * this.datum.speed * dt,
            y: this.datum.pos.y + Math.sin(rad) * this.datum.speed * dt,
        };
        if (dt > STALK_MEMORY_MS || this.isNearPosition(pos, STALK_ARRIVAL_PX)) {
            this.datum = null;
            return null;
        }
        return pos;
    }

    // Free to choose its own plan: a lone ship that can move, with no route to
    // fly. A flight's plan is the Flight's, and a raid does not stop to listen.
    private free(): boolean {
        return this.flight === null && this.activity === 'active' && this.routeLoops;
    }

    // A fixed early-warning dish shoots at nobody and cannot be killed. Only the
    // hunter goes to it, for the fighters it is talking to.
    private worthHunting(contact: RwrContact): boolean {
        return contact.kind !== 'surveillance' || contact.isLocked || this.doctrine.rwrResponse === 'chase';
    }

    // The ambush goes on while its looks and its patience last and nobody has
    // found it. Ended, it fights on in the open for a while.
    private ambushRunning(): boolean {
        const now = this.scene.time.now;
        if (this.lair && now < this.lair.until && this.ambush.hasLooks() && this.canAmbush()) return true;
        this.ambush.giveUp(now);
        return false;
    }

    // Remember where our own radar holds the contact we work. A cue off the
    // link is not remembered (it was never ours to lose), nor a contact seen
    // while turning away from it on purpose.
    private rememberOwnContact(track: Track | undefined, now: number): void {
        if (!track || this.contactViaLink || this.contactCueOnly) return;
        if (track.age < INVESTIGATE_STT_MIN_AGE) return;
        if (this.state === AIState.SKATE || this.state === AIState.EVADE) return;
        this.lastOwnContact = { pos: { x: track.pos.x, y: track.pos.y }, seenAt: now };
    }

    // A contact we held and lost recently enough to be worth turning back for.
    // In a flight only: a lone ship's doctrine after losing the track is the
    // skate (decision_tree.md), while a pair that loses a contact mid-bracket
    // has a partner still pressing and a geometry worth keeping.
    private canReacquire(): boolean {
        return this.flight !== null && this.flight.leadAlive()
            && this.ship.shipType !== 'cargo'
            && this.activity === 'active'
            // A wing with empty rails has nothing to prosecute: it stays on
            // the lead (selectContact), and so does not go looking either.
            && !(this.flightRole === 'wing' && this.missilesLeft() === 0)
            && this.lastOwnContact !== null
            && this.scene.time.now - this.lastOwnContact.seenAt < REACQUIRE_MEMORY_MS;
    }

    private finishingShot(now: number): boolean {
        return this.state === AIState.CRANK || (this.state === AIState.SKATE && now < this.skateUntil);
    }

    // A remembered emitter bearing is worth flying down — by a warship, not
    // by cargo, and not by an emplacement that cannot move — until we have
    // flown past the far end of the segment it must lie on.
    private canHunt(): boolean {
        return this.ship.shipType !== 'cargo'
            && this.activity === 'active'
            && this.heardEmitter !== null
            && this.alongHeardLine() < this.heardEmitter.lengthPx;
    }

    // Record a bearing the RWR just heard as the segment the emitter lies on:
    // from here, down the bearing, out to the RWR horizon of a standard search
    // radar or the world edge, whichever is nearer — nothing beyond either
    // could have been heard. Every new hearing redraws it from where we are now,
    // so a moving emitter keeps pulling the line after it.
    private hearEmitter(contact: RwrContact): void {
        const { bearingDeg } = contact;
        const now = this.scene.time.now;
        const from = { x: this.ship.x, y: this.ship.y };
        const rad = Phaser.Math.DegToRad(bearingDeg);
        const dx = Math.cos(rad);
        const dy = Math.sin(rad);
        const { width, height } = this.worldSize();
        // Distance along the bearing to the world edge (slab method, one exit).
        const toEdgeX = dx > 0 ? (width - from.x) / dx : dx < 0 ? -from.x / dx : Infinity;
        const toEdgeY = dy > 0 ? (height - from.y) / dy : dy < 0 ? -from.y / dy : Infinity;
        // A cruiser that has crossed the bearing knows roughly how far down it.
        this.locator.observe(contact.key, from, bearingDeg, now);
        const fixPx = this.fixRangePx();
        const lengthPx = Math.max(0, Math.min(
            rwrHorizonPx(RADAR_DEFAULT_RANGE_PX), toEdgeX, toEdgeY, fixPx === null ? Infinity : fixPx * FIX_SEARCH_MARGIN));
        const tracked = contact.revisitMs !== undefined && contact.revisitMs <= RWR_TWS_REVISIT_MS;
        this.heardEmitter = { bearingDeg, heardAt: now, from, lengthPx, kind: contact.kind, tracked };
    }

    // Range (px) to where the heard bearings cross, or null with no fix. Only the
    // pilot who flies a baseline for it uses one.
    private fixRangePx(): number | null {
        if (this.doctrine.rwrResponse !== 'cross') return null;
        const fix = this.locator.fix(rwrHorizonPx(RADAR_DEFAULT_RANGE_PX), this.scene.time.now);
        return fix ? Phaser.Math.Distance.BetweenPoints(this.ship, fix.pos) : null;
    }

    // How far down the heard line we have come: our position projected onto it.
    private alongHeardLine(): number {
        if (!this.heardEmitter) return 0;
        const { from, bearingDeg } = this.heardEmitter;
        const rad = Phaser.Math.DegToRad(bearingDeg);
        return (this.ship.x - from.x) * Math.cos(rad) + (this.ship.y - from.y) * Math.sin(rad);
    }

    // ── Opponent model (A.2) ───────────────────────────────────────────────

    // Feed PlayerModel from what the RWR and the tracks hand us, nothing else:
    // the weapon's signature, whether a lock was heard first, a jamming strobe,
    // and the aspect the contact's track shows it approaching at.
    private senseOpponent(now: number, track: Track | undefined, signals: RwrContact[]): void {
        this.model.tick(now);
        if (this.sttTracked) this.lastLockSeenAt = now;
        const seeker = signals.some(c => c.missile !== undefined && c.missile !== '7');
        const sarh = signals.some(c => c.missile === '7');
        const jam = signals.some(c => c.isJammer);
        const emitterRecent = this.heardEmitter !== null && now - this.heardEmitter.heardAt < SHOT_ORIGIN_MEMORY_MS;
        if (seeker && !this.modelSeekerSeen) {
            // A seeker with no emitter heard before it came off nothing we heard.
            this.model.observeWeaponHeard(emitterRecent ? 'ARH' : 'none', now);
            this.model.observeShot(now - this.lastLockSeenAt < SHOT_ORIGIN_MEMORY_MS ? 'lock' : 'search', now);
        }
        if (sarh && !this.modelSarhSeen) {
            this.model.observeWeaponHeard('SARH', now);
            this.model.observeShot('lock', now);
        }
        if (jam && !this.modelJamSeen) this.model.observeJamming(now);
        if (seeker && this.state === AIState.EVADE) this.evadeSawSeeker = true;
        this.modelSeekerSeen = seeker;
        this.modelSarhSeen = sarh;
        this.modelJamSeen = jam;
        // Clouds our own beam lit that neither we nor a flight mate laid.
        for (const cloud of this.radar?.getChaffSightings() ?? []) {
            if (cloud.firstSeen <= this.chaffCountedTo) continue;
            const near = (p: { x: number; y: number }): boolean =>
                Phaser.Math.Distance.BetweenPoints(p, cloud) < OWN_CLOUD_PX;
            const ours = this.cm.recentClouds(now).some(near)
                || (this.flight?.members().some(m => m !== this.ship && m.active && near(m)) ?? false);
            if (!ours) this.model.observeChaffCloud(now);
        }
        this.chaffCountedTo = now;
        if (!track) this.silentCloserSince = null;
        if (track && track.speed > 0 && track.age >= INVESTIGATE_STT_MIN_AGE && now - this.lastAspectAt >= ASPECT_SAMPLE_MS) {
            this.lastAspectAt = now;
            const toUs = Phaser.Math.RadToDeg(Math.atan2(this.ship.y - track.pos.y, this.ship.x - track.pos.x));
            // Nose on us, under way, and nothing on the RWR: a ship that closes
            // with its transmitter off is hunting on a passive head.
            const toUsDeg = Phaser.Math.Angle.WrapDegrees(track.dir - toUs);
            const silent = !emitterRecent && Math.abs(toUsDeg) <= SILENT_CLOSER_ASPECT_DEG;
            if (!silent) this.silentCloserSince = null;
            else if (this.silentCloserSince === null) this.silentCloserSince = now;
            else if (now - this.silentCloserSince >= SILENT_CLOSER_MS) this.model.observeSilentCloser(now);
            this.model.observeApproachAspect(Phaser.Math.Angle.WrapDegrees(track.dir - toUs), now);
        }
    }

    // B.3: a defensive pilot searched (green RWR, not locked) - on patrol, hunting
    // the emitter it heard or closing on a contact - flies the
    // beam, but only in clutter, where the search modes' Doppler notch takes a
    // hull flying across the beam down with the clutter. Null otherwise.
    private searchedNotch(now: number): number | null {
        if (this.personality !== 'defensive' || this.ship.shipType === 'cargo') return null;
        const searching = this.state === AIState.PATROL || this.state === AIState.INVESTIGATE || this.state === AIState.HUNT;
        if (!searching) return null;
        const threat = this.threat();
        if (threat.kind !== 'search') return null;
        return this.cover.notch({ bearingDeg: threat.bearingDeg }, this.cm.recentClouds(now), now)?.headingDeg ?? null;
    }

    // B.2: after a shot or when searched from across a gas band, the way out is
    // the far side of it. True while this frame was spent flying there.
    private reemerge(): boolean {
        if (this.irMode || this.missilesLeft() === 0 || this.threat().kind === 'lock') return false;
        const point = this.cover.reemergePoint(this.scene.time.now);
        if (!point) return false;
        if (this.radar?.getMode() !== 'rws') this.radar?.enterRws();
        this.turnToward(point);
        return true;
    }

    // What this ship tells the flight about itself on the link, every frame: the
    // wingman's status page that the lead's picture is read from.
    private publishStatus(): void {
        if (!this.flight) return;
        const stance = this.state === AIState.EVADE ? 'defending'
            : this.state === AIState.FORMATION || this.state === AIState.PATROL ? 'in formation' : 'engaged';
        this.flight.datalink.publishStatus(this.ship.id, { stance, missiles: this.missilesLeft() }, this.scene.time.now);
    }

    private missilesLeft(): number {
        return (this.radar?.getWeaponLoad('VIM-220') ?? 0) + (this.radar?.getWeaponLoad('VIM-177') ?? 0)
            + (this.radar?.getWeaponLoad('VIM-90') ?? 0);
    }

    // Transition with logging + entry side effects.
    private enter(state: AIState): void {
        if (this.state === state) return;
        // Turning away is a decision to let the contact go: nothing to come
        // back for afterwards.
        if (state === AIState.SKATE || state === AIState.EVADE) this.lastOwnContact = null;
        if (state === AIState.SKATE) {
            this.skateUntil = this.scene.time.now + this.skateDurationMs();
        }
        // Only a hunt begun from patrol opens silent. One resumed after losing
        // a contact keeps radiating: the enemy already knows we are there,
        // and going quiet would only throw away the picture.
        if (state === AIState.HUNT) {
            this.crossSide = null;
            this.huntStartedAt = this.state === AIState.PATROL
                ? this.scene.time.now
                : this.scene.time.now - this.timing.huntPassiveMs;
        }
        if (state === AIState.EVADE) {
            this.evadeSide = Phaser.Math.Between(0, 1) === 0 ? 1 : -1;
            // A pilot that has seen its own break go the same way twice without
            // a clean win takes the other (PlayerModel).
            this.evadeSide = this.model.preferredEvadeSide() ?? this.evadeSide;
            this.model.observeEvade(this.evadeSide === 1 ? 1 : -1, this.scene.time.now);
            this.beginEvade();
        }
        // An evade that ended after a seeker was heard and went away defeated that
        // missile; one that ended with no missile ever heard proved nothing, and
        // stays open (PlayerModel counts it as no clean win).
        if (this.state === AIState.EVADE && state !== AIState.EVADE && this.evadeSawSeeker) {
            this.model.closeEvade('defeated', this.scene.time.now);
        }
        if (state === AIState.EVADE) this.evadeSawSeeker = false;
        if (state === AIState.AMBUSH) {
            this.ambush.begin(this.scene.time.now);
        }
        if (state === AIState.ENGAGE) this.engageSince = this.scene.time.now;
        // The crank side turns the nose toward open space (world centre), off
        // the last target position: the track just fired on (executeEngage).
        if (state === AIState.CRANK && this.lastTargetPos) {
            this.crankSide = this.crankSideFor(this.lastTargetPos);
        }
        this.state = state;
    }

    private skateDurationMs(): number {
        return this.timing.skateMs;
    }

    private updateSttLockTracking(sttTargetId: number | null): void {
        if (sttTargetId !== null) {
            if (this.currentSttTargetId !== sttTargetId) {
                this.sttLockAcquiredAt = this.scene.time.now;
                this.currentSttTargetId = sttTargetId;
            }
        } else {
            this.sttLockAcquiredAt = null;
            this.currentSttTargetId = null;
        }
    }

    // ── State behaviours ───────────────────────────────────────────────────

    private executePatrol(): void {
        // The silent interceptor searches with its heat head, transmitter dark.
        if (this.irMode) this.interceptor.keepSilent();
        else if (this.listensOnPatrol()) this.ambush.patrolListening(this.scene.time.now);
        else if (this.radar?.getMode() !== 'rws') this.radar?.enterRws();
        if (this.reemerge()) return;

        if (this.ship.shipType === 'cargo') {
            this.followCargoRoute();
            return;
        }

        // A raider handed an ingress route flies it instead of a search ladder:
        // the route is its search. Whatever its radar finds on the way pulls it
        // off into the engagement cycle, and it rejoins the route afterwards.
        if (!this.routeLoops) {
            this.followCargoRoute();
            return;
        }

        this.followPatrolLadder();
    }

    // A stalker that can ambush searches silent: the transmitter is dark except
    // for a two-sweep look every STALKER_PATROL_LISTEN_MS, so between looks its
    // own RWR is the sensor and it gives the target nothing to hear.
    private listensOnPatrol(): boolean {
        return this.doctrine.ambushes && this.ship.shipType !== 'cargo' && this.flight === null
            && (this.radar?.getWeaponLoad('VIM-220') ?? 0) > 0;
    }

    // Hold station on the flight lead. By default the wing keeps a search radar
    // running (RWS) so the flight has a second pair of eyes; the flight can
    // order it silent instead (Flight.wingRadar). The geometry - where the
    // station is, how fast to close - is the Flight's.
    private executeFormation(): void {
        if (!this.flight) return;
        const mode = this.flight.wingRadar === 'silent' || this.orders.silent ? 'emcon' : 'rws';
        if (this.radar?.getMode() !== mode) {
            if (mode === 'emcon') this.radar?.enterEmcon(); else this.radar?.enterRws();
        }
        const guidance = this.flight.guidance(this.ship);
        this.speedFactor = guidance.speedFactor;
        this.turnTowardAngle(guidance.headingDeg);
    }

    // The lead is never to be flown into, in any state: inside the break-away
    // radius the wing overrides its steering and runs directly away from it.
    private guardSeparation(): void {
        if (this.flightRole !== 'wing' || !this.flight?.leadAlive()) return;
        const guidance = this.flight.guidance(this.ship);
        if (!guidance.breakaway) return;
        this.speedFactor = guidance.speedFactor;
        this.turnTowardAngle(guidance.headingDeg);
    }

    // Fly down the bearing an enemy radar was heard on, to bring it inside our
    // own radar's reach — the RWR heard it far beyond that. The aggressive
    // pilot searches all the way in; the defensive one listens in EMCON
    // first, so the hunted ship's RWR has nothing to hear, then radiates.
    // A confirmed track turns the hunt into INVESTIGATE (scriptedState).
    //
    // The ship steers onto the line, not parallel to it: a border turn or an
    // evade may have pushed it off, and flying the bare bearing from there
    // would search a strip beside the one the emitter is on.
    private executeHunt(): void {
        if (!this.heardEmitter) return;
        if (this.reemerge()) return;
        const { kind, tracked, heardAt, bearingDeg } = this.heardEmitter;
        const fixPx = this.fixRangePx();
        const phase = this.irMode ? 'hunt' : this.bearingHunt.phase(
            this.scene.time.now, { kind, tracked, heardAt, hasFix: fixPx !== null, free: this.free() },
        );
        if (phase !== 'hunt') {
            const mode = phase === 'look' ? 'rws' : 'emcon';
            if (this.radar?.getMode() !== mode) {
                if (mode === 'rws') this.radar?.enterRws(); else this.radar?.enterEmcon();
            }
            if (phase === 'cross') {
                // Across the bearing, to the side with room for the baseline.
                // One side for the whole leg: turning back would fold the baseline up.
                this.crossSide ??= this.sideTowardCenter(this.pointDown(bearingDeg, JAM_AIM_RANGE_PX));
                this.turnTowardAngle(bearingDeg + this.crossSide * CROSS_OFFSET_DEG);
                return;
            }
            // Nose on the line, so the look and the shot start from here; still,
            // so the range stays what it was when the radar was first heard.
            // (Beaming in clutter instead, it keeps its way on: B.3.)
            if (this.notchHeading === null) this.speedFactor = 0;
            this.turnTowardAngle(bearingDeg);
            return;
        }
        // A scan narrowed onto us is the only warning a TWS shot gives: the pilot
        // who jams on the approach rewrites that picture now, down the bearing.
        if (tracked) this.cm.tryJam(this.pointDown(bearingDeg, JAM_AIM_RANGE_PX));
        // With a range, the approach stays dark until it is inside our own ring.
        if (!tracked && kind !== 'transport' && fixPx !== null && fixPx > RADAR_DEFAULT_RANGE_PX) {
            if (this.radar?.getMode() !== 'emcon') this.radar?.enterEmcon();
            this.steerDownHeardLine();
            return;
        }
        const passive = this.personality === 'defensive' && !tracked
            && this.scene.time.now - this.huntStartedAt < this.timing.huntPassiveMs;
        if (this.irMode) {
            this.interceptor.keepSilent();
        } else if (passive) {
            if (this.radar?.getMode() !== 'emcon') this.radar?.enterEmcon();
            this.runCold();
        } else if (this.radar?.getMode() !== 'rws') {
            this.radar?.enterRws();
        }
        this.steerDownHeardLine();
    }

    // Steer onto the heard line (a point HUNT_LOOKAHEAD_PX ahead on it).
    private steerDownHeardLine(): void {
        if (!this.heardEmitter) return;
        const { from, bearingDeg, lengthPx } = this.heardEmitter;
        const ahead = Math.min(Math.max(this.alongHeardLine(), 0) + HUNT_LOOKAHEAD_PX, lengthPx);
        const rad = Phaser.Math.DegToRad(bearingDeg);
        this.turnToward({ x: from.x + Math.cos(rad) * ahead, y: from.y + Math.sin(rad) * ahead });
    }

    // Throttle back to the archetype's cold setting. The plume's heat scales
    // with throttle (Ship.irIntensityToward), so a ship that is hiding from
    // radar by keeping its transmitter off hides from a passive heat sensor
    // too. Only ever used when the ship is silent and free to choose its speed:
    // a wingman holding station keeps the flight's throttle.
    private runCold(): void {
        // A flight member's throttle is the flight's: a silent wing that cut
        // its speed would fall off the station it is closing on with the lead.
        if (this.flight?.leadAlive()) return;
        this.speedFactor = Math.min(this.speedFactor, this.doctrine.coldThrottle);
    }

    // The ambush. First to the ground: transmitter dark, at full cruise, because
    // the way there is the part with nothing to hide behind. Then it lies still,
    // nose on where the target is thought to be, throttle off, and waits.
    //
    // The rock's shadow cuts both ways: a look from inside it paints the rock. So
    // it looks when the line opens, which it reads off its chart - the rock no
    // longer stands on the bearing it hears (or the plot it remembers) - and that
    // is also when the target's sweep can first find it. If a look yields a mature
    // track inside the weapon's reach, scriptedState hands over to ENGAGE and the
    // round goes with no lock warning ever sounding on the target.
    private executeAmbush(track: Track | undefined): void {
        if (!this.lair) return;
        const now = this.scene.time.now;
        if (track && track.age >= INVESTIGATE_STT_MIN_AGE) this.setDatum(track);
        const { plan } = this.lair;
        if (!this.lair.arrived) {
            if (this.isNearPosition(plan.waypoint, LAIR_ARRIVAL_PX)) {
                this.lair.arrived = true;
            } else {
                this.ambush.waitDark();
                this.turnToward(plan.waypoint);
                return;
            }
        }
        this.speedFactor = 0;
        const plot = this.liveDatum();
        if (this.heardEmitter) this.turnTowardAngle(plot ? this.bearingTo(plot) : this.heardEmitter.bearingDeg);
        else if (plot) this.turnToward(plot);

        const threat = plot ?? (this.heardEmitter ? { bearingDeg: this.heardEmitter.bearingDeg } : null);
        const open = threat !== null && !this.cover.shadowed(threat, now);
        if (!open && !this.ambush.looking()) { this.ambush.waitDark(); return; }
        const looking = this.ambush.looking();
        // The first look is instant: waiting counts from the last one.
        this.ambush.step(now, this.lair.looks === 0 ? 0 : this.timing.relookMs);
        if (!looking && this.ambush.looking()) this.lair.looks++;
    }

    // Turn back in towards where our own radar last held the contact, in wide
    // search (RWS: the widest cone, and no lock to keep), until it is back on
    // the scope (INVESTIGATE takes over), the memory runs out, or we arrive
    // and it is not there.
    private executeReacquire(): void {
        const memory = this.lastOwnContact;
        if (!memory) return;
        if (this.reemerge()) return;
        if (this.radar?.getMode() !== 'rws') this.radar?.enterRws();
        if (this.isNearPosition(memory.pos, REACQUIRE_ARRIVAL_PX)) {
            this.lastOwnContact = null;
            return;
        }
        this.lastTargetPos = { ...memory.pos };
        this.turnToward(memory.pos);
    }

    // D.2: the silent variant of the approach. The nose goes on the head's
    // bearing (which also keeps the heat inside the seeker's gimbal), the head
    // locks what is near the nose, and the VIM-90 leaves when the gate opens.
    // The transmitter stays off throughout.
    private executeIrInvestigate(): void {
        const bearing = this.interceptor.bearingToFly(this.ship.angle);
        if (bearing === null) return;
        this.lastTargetPos = this.pointDown(bearing, JAM_AIM_RANGE_PX);
        this.turnTowardAngle(bearing);
        if (this.orders.mayShoot && this.scene.time.now >= this.nextShotAt && this.interceptor.tryShoot(this.ship.angle)) {
            this.nextShotAt = this.scene.time.now + this.jittered(this.timing.cooldownMs);
            this.enter(AIState.SKATE);
        }
    }

    private executeInvestigate(track: Track | undefined, weapon: 'VIM-220' | 'VIM-177'): void {
        if (this.irMode && this.interceptor.holding()) { this.executeIrInvestigate(); return; }
        if (!track) return;
        // B.2: searched from across a gas band, come in through it (silent while
        // inside) and out the far side for the shot.
        if (this.hideInGas()) return;
        this.lastTargetPos = { x: track.pos.x, y: track.pos.y };
        this.closeOn(track.pos, track, weapon);
        this.cm.tryJam(track.pos);
        // A silent approach is a cold one (see runCold).
        if (this.radar?.getMode() === 'emcon') this.runCold();

        // A lead cued by the wing's track radiates to find the target itself.
        if (this.contactCueOnly) {
            if (this.radar?.getMode() === 'emcon') this.radar.enterRws();
            return;
        }

        // Cued by the lead's link track, we hold nothing ourselves. With a 220
        // we close in silence (a transmitter would only announce us) until the
        // track is inside our ring and ENGAGE can launch on it; without one we
        // must radiate to find the target ourselves.
        if (this.contactViaLink) {
            // ... unless the tactic has both radiate: a bracket (or grinder) is
            // pressure on the target's scope, and its RWR is meant to hear two
            // emitters on two bearings. Only the cover and the sort's own
            // remote shots stay quiet.
            const quiet = this.orders.tactic === 'formation' || this.orders.silent;
            const wanted = weapon === 'VIM-220' && quiet ? 'emcon' : 'rws';
            if (this.radar?.getMode() !== wanted) {
                if (wanted === 'emcon') this.radar?.enterEmcon(); else this.radar?.enterRws();
            }
            return;
        }

        // Wait until the track has matured (~2 scans), then set up the radar for
        // the chosen weapon: TWS for the fire-and-forget 220 (no lock needed),
        // STT lock for the SARH 177 — but only once the shot is in reach.
        // A lock is the loudest thing a radar can do: the target's RWR turns
        // it into a red spike and a reason to defend. Spiking it from outside
        // missile range only hands it the warning early, so the attack is
        // planned in TWS (heard as a plain search) and the lock is the last step
        // before the trigger.
        if (track.age >= INVESTIGATE_STT_MIN_AGE && this.radar) {
            // Holding fire (the cover) keeps the track in TWS, never the lock
            // the 177 needs: STT would collapse the flight's picture.
            // Only the *taking* of the lock waits for reach. Leaving STT throws
            // the whole picture away, so a lock already held is kept even if
            // the target opens past reach again — no flicker at the boundary.
            const mode = this.radar.getMode();
            const holdInTws = weapon === 'VIM-220' || !this.orders.mayShoot
                || (mode !== 'stt' && !this.inReach(weapon, track));
            if (holdInTws) {
                if (mode !== 'tws') this.radar.enterTws();
            } else if (mode !== 'stt') {
                this.radar.enterStt();
            }
        }
    }

    private executeEngage(weapon: 'VIM-220' | 'VIM-177', track: Track | null): void {
        if (!track) return;
        this.lastTargetPos = { x: track.pos.x, y: track.pos.y };
        this.closeOn(track.pos, track, weapon);

        this.cm.tryJam(track.pos);

        // The 177 shot is gated on holding the lock; the 220 track matured
        // during INVESTIGATE and is fired once the pilot's commit delay has run
        // (a hunter's is nil, a grinder waits to be sure).
        const now = this.scene.time.now;
        const lockHeld = this.sttLockAcquiredAt !== null ? now - this.sttLockAcquiredAt : 0;
        // A pilot who has watched the opponent shoot from search tracks trusts
        // a TWS firing solution in half the time (PlayerModel).
        const commit = this.timing.commitMs * this.reactionBias * (this.model.trustTwsShotEarly() ? 0.5 : 1);
        const gateOpen = weapon === 'VIM-220' ? now - this.engageSince >= commit : lockHeld >= this.timing.lockDelayMs;
        if (gateOpen && now >= this.nextShotAt && this.tryShoot(weapon, track)) {
            this.nextShotAt = now + this.jittered(this.timing.cooldownMs);
            this.cm.dropChaff('elective');

            // The ambusher's gadget goes down the moment the round is away: a
            // fire-and-forget 220 needs no support, and a transmitter left up
            // to crank is the one thing that would give the shooter away.
            if (this.doctrine.ambushes && weapon === 'VIM-220') {
                this.crankUntil = 0;
                this.enter(AIState.SKATE);
                return;
            }
            // Enter the crank through enter() so its entry side-effects can't
            // be skipped: it picks the crank side off lastTargetPos (set above
            // from this track), turning the nose toward open space.
            this.crankUntil = now + this.timing.crankMs;
            this.enter(AIState.CRANK);
        }
    }

    private executeCrank(weapon: 'VIM-220' | 'VIM-177', track: Track | null): void {
        // Lost the engagement source (cone exit, chaff, …) → let updateState skate.
        if (!track) return;
        this.lastTargetPos = { x: track.pos.x, y: track.pos.y };

        this.cm.tryJam(track.pos);

        // Hold the target at the cone edge, less the margin: as far off the
        // nose as the radar can still keep it (TWS cranks tighter, its cone is
        // 45° against the 60° search cone), so it stays illuminated while we
        // build lateral separation and slow the closure.
        const bearing = this.bearingTo(track.pos);
        const now = this.scene.time.now;
        this.turnTowardAngle(bearing + this.crankSideNow(now) * this.scopeEdgeOffsetDeg());

        // Follow-up shot while cranking — this is where the 220s get "spammed"
        // (fireVim220 walks outward across un-engaged tracks by itself).
        if (this.orders.mayShoot && now >= this.nextShotAt && this.tryShoot(weapon, track)) {
            this.nextShotAt = now + this.jittered(this.timing.cooldownMs);
            this.cm.dropChaff('elective');
        }
    }

    // The side of the beam the crank holds right now. A gambler's feint takes
    // the nose from its own cone edge across to the far one for the middle of
    // the crank and back. What it buys is aspect and expectation, not a starved
    // lock: the line of sight from a target to a hull flying 6 px/s swings at
    // speed / range, which only passes the antenna servo's 20 deg/s (ANTENNA_
    // SLEW_RATE_DEG_PER_SEC) inside ~17 px, inside the hull itself (the test
    // "the feint swings the line of sight far slower than the lock servo follows"
    // measures it). The contact stays inside the cone throughout, so the crank
    // itself never loses it.
    private crankSideNow(now: number): number {
        if (!this.doctrine.feints || this.ship.shipType === 'cargo') return this.crankSide;
        const span = Math.max(1, this.timing.crankMs);
        const done = 1 - (this.crankUntil - now) / span;
        return done >= FEINT_START && done < FEINT_BACK ? -this.crankSide : this.crankSide;
    }

    // Select the weapon and pull the trigger. Returns true only if a missile
    // actually left the rail — the radar answers that directly, so a refused
    // shot (all tracks engaged, wrong radar mode, ...) reads as no shot rather
    // than being inferred from the load count. A cued wing launches on the
    // lead's link track (shootOnRemote); everyone else shoots from their own
    // picture.
    private tryShoot(weapon: 'VIM-220' | 'VIM-177', track: Track): boolean {
        if (!this.radar) return false;
        this.radar.selectWeapon(weapon);
        if (this.radar.getWeaponLoad(weapon) <= 0 || !this.deconflicted(track)) return false;
        // Rookie pilots trust the range gate. Regulars require an intercept,
        // veterans also reserve 10% flight time against an immediate break.
        const now = this.scene.time.now;
        if (now < this.recheckAt) return false;
        this.recheckAt = now + SHOT_RECHECK_MS;
        const frames = this.contactViaLink
            ? track.velocityFrames ?? ANTENNA_AZIMUTH_DEG_BY_MODE.tws / ANTENNA_SWEEP_STEP_DEG
            : this.radar.trackVelocityFrames();
        if (this.difficulty !== 'rookie' && !viableShot(weapon, this.ship.getPosition(), this.ship.getDirection(),
            track, frames, this.difficulty === 'veteran')) {
            // A holding pilot must keep closing while the shot is marginal.
            this.closeUntil = this.recheckAt + 50;
            return false;
        }
        this.closeUntil = 0;
        // Don't let automatic TWS selection redirect a screened shot.
        const fired = this.contactViaLink ? this.radar.shootOnRemote(track) : this.radar.shoot(track);
        if (fired) this.flight?.recordShot(this.ship);
        return fired;
    }

    private limp(): void {
        this.speedFactor = Math.min(this.speedFactor, fragSettings.CRIPPLED_THROTTLE);
        // Breaking off, it leaves a cloud behind it the moment it is hurt; from
        // then on Countermeasures keeps no reserve.
        if (!this.limping) this.cm.dropChaff('elective');
        this.limping = true;
    }

    private executeSkate(): void {
        // An ambusher goes dark and cold, the transmitter it popped up for one
        // shot off again. Everyone else breaks their own lock and goes back to
        // searching while they run.
        if (this.doctrine.ambushes) {
            if (this.radar?.getMode() !== 'emcon') this.radar?.enterEmcon();
            this.runCold();
        } else if (this.radar?.getMode() === 'stt') {
            this.radar.enterRws();
        }
        if (!this.lastTargetPos) return;
        // B.1 / B.2: bug out behind a rock or into the gas if one is close, and
        // go dark while hidden; the follow-up shot comes out the far side.
        const hide = this.irMode ? null : this.cover.hide(this.lastTargetPos, ['shadow', 'gas'], this.scene.time.now);
        if (hide) {
            if (hide.inCover) this.goDark();
            this.turnTowardAngle(hide.headingDeg);
            return;
        }
        this.turnAwayFrom(this.lastTargetPos);
    }

    // INVESTIGATE while being searched: route through gas between us and the
    // search radar. Returns true while it steered this frame.
    private hideInGas(): boolean {
        const now = this.scene.time.now;
        const threat = this.threat();
        if (threat.kind !== 'search' || this.flight !== null || this.irMode || this.cover.resting(now)) return false;
        const hide = this.cover.hide({ bearingDeg: threat.bearingDeg }, ['gas'], now);
        if (!hide) return false;
        if (hide.inCover) this.goDark();
        this.turnTowardAngle(hide.headingDeg);
        return true;
    }

    // What the RWR says is on us: the bearing it points down, and what kind of
    // emission it is. A lock (STT, or a missile's pitbull) is the only kind the
    // EVADE state answers: the Doppler notch protects against a search radar's
    // sweep but not against a dwell on one target (decision_tree.md). Kept
    // apart so the evade heading can ask what it is evading.
    private threat(): { bearingDeg: number; kind: 'none' | 'search' | 'lock' | 'missile' } {
        const rwr = this.primaryWarning;
        const bearingDeg = rwr?.bearingDeg
            ?? (this.lastTargetPos ? this.bearingTo(this.lastTargetPos) : this.ship.angle);
        if (!rwr) return { bearingDeg, kind: 'none' };
        if (!rwr.isLocked) return { bearingDeg, kind: 'search' };
        // A '7' is a shooter's own radar holding us for its SARH round: that is
        // a lock on a ship, and a jammer reaches it. A '22' is a seeker in the
        // air, which no jammer of ours can touch.
        return { bearingDeg, kind: rwr.missile !== undefined && rwr.missile !== '7' ? 'missile' : 'lock' };
    }

    // Entry side effects of an evade (jam turn, chaff reference: Countermeasures).
    private beginEvade(): void {
        this.cm.beginEvade(this.threat());
    }

    private executeEvade(): void {
        const now = this.scene.time.now;
        // Chaff first - in this sim that is what actually defeats a track - but
        // into the turn (Countermeasures.evadeChaff).
        this.cm.evadeChaff();

        // Break our own lock and search while defending.
        if (this.radar?.getMode() === 'stt') this.radar.enterRws();

        // Threat bearing from the RWR (points at the emitter).
        const threat = this.threat();
        const threatBearing = threat.bearingDeg;

        // F.1: a wing whose flight is defending as one peels off to the point the
        // flight ordered (a rock's shadow, the gas, or its own outboard side) so
        // the pair reads as two contacts, one of them hidden.
        if (this.orders.breakTo && this.flightRole === 'wing') {
            this.executeBreak(this.orders.breakTo);
            return;
        }

        // Defending with the jammer: nose on the shooter until the burst has
        // had its dwell. The aim point is projected down the bearing.
        if (threat.kind === 'lock' && this.cm.jamWindowOpen()) {
            this.turnTowardAngle(threatBearing);
            this.cm.jam(this.pointDown(threatBearing, JAM_AIM_RANGE_PX));
            return;
        }

        // B.1 / B.2: under a lock a rock between us and the shooter, or the gas,
        // is a shield (the occlusion rule); inside it the transmitter goes dark.
        // A lock is never answered with the beam: the Doppler notch is a search
        // filter, and STT tracks a crossing hull regardless.
        if (threat.kind !== 'search') {
            const hide = this.cover.hide({ bearingDeg: threatBearing }, ['shadow', 'gas'], now);
            if (hide) {
                if (hide.inCover) this.goDark();
                this.turnTowardAngle(hide.headingDeg);
                return;
            }
        } else if (this.personality === 'defensive') {
            // Chosen EVADE under a mere search: beam in the clutter if there is some.
            const notch = this.cover.notch({ bearingDeg: threatBearing }, this.cm.recentClouds(now), now);
            if (notch) { this.turnTowardAngle(notch.headingDeg); return; }
        }

        if (this.ship.shipType !== 'cargo' && !this.ship.isCrippled()) {
            const turn = this.missileDefense.heading(now, this.ship.angle, this.evadeSide, this.difficulty);
            if (turn !== null) {
                this.turnTowardAngle(turn);
                return;
            }
        }

        // Defensive runs cold; aggressive beams (perpendicular) to keep the
        // fight closer.
        const heading = this.personality === 'defensive'
            ? threatBearing + 180
            : threatBearing + 90 * this.evadeSide;
        this.turnTowardAngle(heading);
    }

    // Fly the break: toward its waypoint through terrain avoidance, and once in
    // cover (shadow or gas, not the open outboard heading) go dark and hold.
    private executeBreak(order: NonNullable<Orders['breakTo']>): void {
        const arrived = this.isNearPosition(order.waypoint, BREAK_ARRIVAL_PX);
        if (order.kind !== 'outboard' && arrived) this.goDark();
        this.turnTowardAngle(arrived && order.kind !== 'outboard' ? this.ship.angle : order.headingDeg);
    }

    // Transmitter off and throttle cold: hidden behind terrain or in gas, where
    // a lit radar would only give the shooter a lock to come back to.
    private goDark(): void {
        if (this.radar?.getMode() !== 'emcon') this.radar?.enterEmcon();
        this.runCold();
        // Hold the shelter: stop, rather than fly on into the rock or out of the band.
        this.speedFactor = Math.min(this.speedFactor, COVER_HOLD_SPEED);
    }

    // A point `distPx` from us down a bearing: all an RWR bearing can give.
    private pointDown(bearingDeg: number, distPx: number): { x: number; y: number } {
        const rad = Phaser.Math.DegToRad(bearingDeg);
        return { x: this.ship.x + Math.cos(rad) * distPx, y: this.ship.y + Math.sin(rad) * distPx };
    }

    // The extent of the world this ship flies in: the scene's own (Game.world),
    // read structurally so the controller does not import the scene it is
    // driven from; the default square for a scene that does not say.
    private worldSize(): WorldSize {
        return (this.scene as Phaser.Scene & { world?: WorldSize }).world
            ?? { width: world.WIDTH, height: world.HEIGHT };
    }

    // ── Routes ─────────────────────────────────────────────────────────────

    // Boustrophedon search ladder around the current position, clamped to world.
    private generatePatrolRoute(): { x: number; y: number }[] {
        const clampX = (x: number) => Phaser.Math.Clamp(x, PATROL_MARGIN_PX, this.worldSize().width - PATROL_MARGIN_PX);
        const clampY = (y: number) => Phaser.Math.Clamp(y, PATROL_MARGIN_PX, this.worldSize().height - PATROL_MARGIN_PX);

        const points: { x: number; y: number }[] = [];
        let x = this.ship.x;
        let y = this.ship.y;
        let dir = Phaser.Math.Between(0, 1) === 0 ? 1 : -1;
        for (let rung = 0; rung < 4; rung++) {
            x += dir * PATROL_LEG_PX;
            points.push({ x: clampX(x), y: clampY(y) });
            y += PATROL_STEP_PX;
            points.push({ x: clampX(x), y: clampY(y) });
            dir *= -1;
        }
        return points;
    }

    private followPatrolLadder(): void {
        if (this.patrolRoute.length === 0) this.patrolRoute = this.generatePatrolRoute();
        if (this.isNearPosition(this.patrolRoute[this.patrolIndex], 120)) {
            this.patrolIndex++;
            if (this.patrolIndex >= this.patrolRoute.length) {
                this.patrolRoute = this.generatePatrolRoute();
                this.patrolIndex = 0;
            }
        }
        this.turnToward(this.patrolRoute[this.patrolIndex]);
    }

    private generateCargoRoute(): { x: number; y: number }[] {
        const cx = this.ship.x;
        const cy = this.ship.y;
        const r = 800;
        return [
            { x: cx + r, y: cy },
            { x: cx, y: cy + r },
            { x: cx - r, y: cy },
            { x: cx, y: cy - r },
        ];
    }

    private followCargoRoute(): void {
        if (this.cargoWaypoints.length === 0 || this.arrived) return;
        const last = this.cargoWaypointIndex === this.cargoWaypoints.length - 1;
        // Intermediate turn points are passed wide; the destination of a fixed
        // route has to be reached, so it is flown closer before we call it.
        const threshold = last && !this.routeLoops ? ROUTE_ARRIVAL_PX : 150;
        if (this.isNearPosition(this.cargoWaypoints[this.cargoWaypointIndex], threshold)) {
            if (last && !this.routeLoops) {
                this.arrived = true;
                return;
            }
            this.cargoWaypointIndex = (this.cargoWaypointIndex + 1) % this.cargoWaypoints.length;
        }
        this.turnToward(this.cargoWaypoints[this.cargoWaypointIndex]);
    }

    // ── Steering / helpers ─────────────────────────────────────────────────

    // If within BORDER_MARGIN of an edge and heading further toward it, steer back.
    private avoidBorder(): boolean {
        const margin = world.BORDER_MARGIN;
        const { x, y } = this.ship;
        const rad = Phaser.Math.DegToRad(this.ship.angle);
        const dirX = Math.cos(rad);
        const dirY = Math.sin(rad);

        let steerX = 0;
        if (x < margin && dirX < 0) steerX = 1;
        else if (x > this.worldSize().width - margin && dirX > 0) steerX = -1;

        let steerY = 0;
        if (y < margin && dirY < 0) steerY = 1;
        else if (y > this.worldSize().height - margin && dirY > 0) steerY = -1;

        if (steerX === 0 && steerY === 0) return false;

        this.turnToward({
            x: x + (steerX !== 0 ? steerX : dirX) * 1000,
            y: y + (steerY !== 0 ? steerY : dirY) * 1000,
        });
        return true;
    }

    private bearingTo(pos: { x: number; y: number }): number {
        return Phaser.Math.RadToDeg(Math.atan2(pos.y - this.ship.y, pos.x - this.ship.x));
    }

    // +1 or −1: which crank side turns the nose from the target bearing toward the
    // world centre (keeps the ship from cranking itself into a wall).
    private sideTowardCenter(targetPos: { x: number; y: number }): number {
        const toCenter = Phaser.Math.RadToDeg(
            Math.atan2(this.worldSize().height / 2 - this.ship.y, this.worldSize().width / 2 - this.ship.x),
        );
        const delta = Phaser.Math.Angle.WrapDegrees(toCenter - this.bearingTo(targetPos));
        return delta >= 0 ? 1 : -1;
    }

    // Close on a contact. Alone that is straight at it; in a flight the tactic
    // shapes the approach (Flight.closing): the bracket's split, the cover's
    // station. The geometry is the flight's, the throttle and turn are ours.
    //
    // A heading the flight asks for that would put a contact we hold on our
    // own radar outside our cone is clamped to the cone's edge, less the
    // margin: the bracket opens as wide as our scope allows and no wider. A
    // contact we work off the link, or with the transmitter off, has no cone
    // of ours to keep.
    private closeOn(position: { x: number; y: number }, track?: Track, weapon?: 'VIM-220' | 'VIM-177'): void {
        const los = this.bearingTo(position);
        if (!this.flight?.leadAlive() || this.contactCueOnly) {
            this.turnTowardAngle(track && weapon ? this.approachHeading(los, track, weapon) : los);
            if (track && weapon && this.doctrine.trackWork === 'hold' && this.free()) this.holdRange(track, weapon);
            return;
        }
        const closing = this.flight.closing(this.ship, los, this.scene.time.now);
        this.speedFactor = closing.speedFactor;
        let heading = closing.headingDeg;
        if (!this.contactViaLink && this.radar?.holdingHalfAzimuthDeg() != null) {
            const limit = this.scopeEdgeOffsetDeg();
            heading = los + Phaser.Math.Clamp(Phaser.Math.Angle.WrapDegrees(heading - los), -limit, limit);
        }
        this.turnTowardAngle(heading);
    }

    // A holder's throttle. Out of reach, a contact coming to us is let come: the
    // closing costs it its own separation and us nothing, and a hull standing
    // still with its nose on the target shows its smallest echo. Inside reach it
    // stops short, at the range where the missile works and the target's own
    // lock is at its weakest. A contact that does not come is closed on.
    private holdRange(track: Track, weapon: 'VIM-220' | 'VIM-177'): void {
        const now = this.scene.time.now;
        if (now < this.closeUntil) return;
        if (now - this.holdSeenAt > HOLD_WAIT_MS) this.holdWaitSince = null;
        this.holdSeenAt = now;
        const reach = this.reachPx(weapon);
        if (track.dist <= reach) {
            if (track.dist <= reach * HOLD_INSIDE_FRACTION) this.speedFactor = 0;
            return;
        }
        const aspect = Phaser.Math.Angle.WrapDegrees(track.dir - (this.bearingTo(track.pos) + 180));
        if (track.speed <= 0 || Math.abs(aspect) > HOLD_CLOSING_ASPECT_DEG) return;
        this.holdWaitSince ??= now;
        if (now - this.holdWaitSince < HOLD_WAIT_MS) this.speedFactor = 0;
    }

    // How a lone ship comes in on a contact, by the weapon it will shoot
    // (docs/improvement-ideas A.3). The straight line down a scan-old track
    // position is what every ship did; this shapes it.
    //  - VIM-177: semi-active, guided on our own lock to the impact, so it wants
    //    a collision course: the aim point leads a moving track along its course
    //    and the lock is taken with the target near the nose.
    //  - VIM-220: fire-and-forget. It lags to one side of the line of sight, which
    //    keeps the target inside the TWS cone, and holds the throttle back while
    //    the track is still maturing short of reach so it matures inside the ring
    //    instead of being arrived at.
    private approachHeading(losDeg: number, track: Track, weapon: 'VIM-220' | 'VIM-177'): number {
        // The gambler comes in from the side: the contact at the edge of its scope
        // until in reach, so the target's track has a crossing course to follow.
        if (this.doctrine.trackWork === 'flank' && this.free() && !this.inReach(weapon, track)) {
            return losDeg + this.approachSide * this.scopeEdgeOffsetDeg();
        }
        // The hunter flies the collision course whatever it carries.
        if (weapon === 'VIM-177' || this.doctrine.trackWork === 'press') {
            if (track.speed <= 0) return losDeg;
            const lead = track.dist * APPROACH_LEAD_FRACTION;
            const course = Phaser.Math.DegToRad(track.dir);
            return this.bearingTo({
                x: track.pos.x + Math.cos(course) * lead,
                y: track.pos.y + Math.sin(course) * lead,
            });
        }
        if (this.inReach(weapon, track)) return losDeg;
        if (track.age < INVESTIGATE_STT_MIN_AGE) this.speedFactor = Math.min(this.speedFactor, APPROACH_220_SLOW_FACTOR);
        return losDeg + this.approachSide * APPROACH_220_OFFSET_DEG;
    }

    // How far (deg) the nose may point off a contact we hold for the radar, in
    // its present mode, to keep it: the cone's half-width less the margin.
    // With no cone (transmitter silent) there is nothing to keep, and the
    // search cone's figure stands in.
    private scopeEdgeOffsetDeg(): number {
        const half = this.radar?.holdingHalfAzimuthDeg() ?? ANTENNA_AZIMUTH_DEG_BY_MODE.rws / 2;
        return Math.max(0, half - SCOPE_EDGE_MARGIN_DEG);
    }

    // Which way to crank: in a flight, outboard - away from the partner - so a
    // pair that fires together does not turn across each other. Alone, toward
    // the world centre.
    private crankSideFor(targetPos: { x: number; y: number }): number {
        return this.flight?.leadAlive() ? this.flight.outboardSide(this.ship) : this.sideTowardCenter(targetPos);
    }

    private turnToward(position: { x: number; y: number }): void {
        this.turnTowardAngle(this.bearingTo(position));
    }

    private turnAwayFrom(position: { x: number; y: number }): void {
        this.turnTowardAngle(this.bearingTo(position) + 180);
    }

    private turnTowardAngle(desiredAngleDeg: number): void {
        // A stationary unit holds its heading — every state still computes its
        // desired bearing, it just cannot act on it. Same for a ship that has
        // landed at the end of its route.
        if (this.activity === 'inactive' || this.arrived) return;
        // Searched in clutter, a defensive pilot flies the beam instead (B.3);
        // every steer then goes through the chart's terrain avoidance.
        const beamed = this.notchHeading !== null
            && (this.state === AIState.PATROL || this.state === AIState.INVESTIGATE || this.state === AIState.HUNT);
        const desired = this.cover.clear(beamed ? this.notchHeading! : desiredAngleDeg, this.scene.time.now);
        const angleDelta = Phaser.Math.Angle.WrapDegrees(desired - this.ship.angle);
        const turnStep = Phaser.Math.Clamp(angleDelta, -this.turnRate, this.turnRate);
        this.ship.setAngle(this.ship.angle + turnStep);
    }

    private applyMovement(): void {
        const angleRad = Phaser.Math.DegToRad(this.ship.angle);
        const speed = this.ship.getSpeed() * this.speedFactor;
        // The throttle is the ship's current speed, which is what its heat
        // signature reads (Ship.irIntensityToward): a velocity set behind its
        // back would leave a cold-running ship glowing at full power.
        this.ship.setCurrentSpeed(speed);
        this.ship.setVelocity(Math.cos(angleRad) * speed, Math.sin(angleRad) * speed);
    }

    private isNearPosition(pos: { x: number; y: number }, threshold: number): boolean {
        return Phaser.Math.Distance.Between(pos.x, pos.y, this.ship.x, this.ship.y) < threshold;
    }
}
