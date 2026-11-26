import Phaser from 'phaser';
import { PlayerShip } from '../entities/ship';
import { Track } from '../radar/data/track';
import { AudioPlayer } from './audioPlayer';
import { GameMath, Aspect } from '../math';
import { Vector2 } from '../types';
import { ANTENNA_SWEEP_STEP_DEG, SIM_STEP_MS, TRACK_MAX_MISSED_SCANS } from '../radar/data/radarGameSettings';

// Spoken digits 0–9, one clip set per speaker: the GCI voice (ElevenLabs) and
// the player's own radio voice (GPT) are separate recordings, so shared words
// need separate clip keys — 'gci-' for the station, unprefixed for the player
// (reusing RadarVoice's existing GPT digit/number clips).
const DIGIT_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const GCI_DIGIT_WORDS = DIGIT_WORDS.map(w => `gci-${w}`);

// Range is read from the available bucket clips (100.mp3 … 1000.mp3); contacts
// farther than the top bucket get bearing only, since there is no clip for them.
const RANGE_STEP_PX = 100;
const RANGE_MIN_PX = 100;
const RANGE_MAX_PX = 1000;

// Speed-order thresholds (world px), keyed to range-to-contact: inside GATE_MAX
// the GCI wants max-afterburner closure, inside BUSTER_MAX max continuous speed,
// beyond that SAUNTER (conserve). See docs/gci-comms.md "Routing / vectoring /
// speed" — Buster/Gate/Saunter.
const SPEED_GATE_MAX_PX = 300;
const SPEED_BUSTER_MAX_PX = 700;
type SpeedOrder = 'gate' | 'buster' | 'saunter';

// Unprompted calls: a track is passed once it has matured this many scans (so
// its velocity, and therefore the aspect, means something), and the controller
// leaves at least this gap between any two unprompted calls so the picture is
// passed one call at a time rather than as a burst.
const NEW_CONTACT_MIN_AGE = 2;
const NEW_CONTACT_GAP_MS = 12000;

// A group is contacts within this of each other, chained: the dish cannot
// resolve them to separate blips for routing, and the controller calls one
// group, not four contacts (docs/gci-comms.md "Group").
const GROUP_RADIUS_PX = 150;

// Bearings are spoken as absolute (world) degrees 000-359: the dish is fixed,
// so its bullseye needs no reference heading.
const COMPASS_DEGREES = 360;

// The dish's search tracks are fitted per scan (one revolution of the dome),
// and a ship's speed is per simulation tick, so a track's velocity is divided
// by the ticks in a revolution before it is compared with the player's.
const DISH_SCAN_TICKS = COMPASS_DEGREES / ANTENNA_SWEEP_STEP_DEG;

// Vectoring. A heading within this of the player's own is "on the vector":
// the controller confirms it (or says COMMIT) rather than ordering a turn.
const VECTOR_TOLERANCE_DEG = 10;
// A turn up to this is ordered "come left/right <hdg>"; a bigger one is an
// outright "vector <hdg>" (alter heading to).
const COME_TURN_MAX_DEG = 60;
// On the vector and inside this range of the contact: COMMIT, the go order.
const COMMIT_RANGE_PX = 900;

// SPIKE: the player's RWR says an emitter is locked on them, on some bearing.
// The dish can only vouch for it if it holds a (non-friendly) track within
// this many degrees of that bearing, as seen from the player; with no track
// there the controller has nothing to say and the RWR is on its own.
const SPIKE_BEARING_TOLERANCE_DEG = 15;
// A lock that persists is called again this often, not every frame.
const SPIKE_REPEAT_MS = 15000;

// THREAT: an unengaged non-friendly track inside this range of the player.
const THREAT_RANGE_PX = 500;

// A track that drops out within this of a splash, soon after it, is a kill and
// not a fade. The window covers the dome coasting a dead track (missed scans
// times one revolution) plus a margin.
const SPLASH_MATCH_PX = 250;
const SPLASH_WINDOW_MS = (TRACK_MAX_MISSED_SCANS + 1) * DISH_SCAN_TICKS * SIM_STEP_MS;

// Low-priority picture ticks ("two contacts, bullseye ..."): one at most this
// often, only after the net and the controller have been quiet for the
// quiet windows below, and only when the picture changed since the last tick.
// STORY_QUIET_MS is measured from the last moment RadioNet was busy: the net
// cannot be asked what it will say next, so a gap after story traffic stands
// in for "none pending".
const PICTURE_TICK_PERIOD_MS = 60000;
const PICTURE_QUIET_MS = 25000;
const STORY_QUIET_MS = 10000;

// The declaration and picture words the scene preloads beside the bogey-dope
// vocabulary (tools/generateClips.js). Only list a key whose file is in
// public/audio: a word without one is skipped by the AudioPlayer and the HUD
// carries the call, but preloading it would 404.
export const GCI_CLIPS_RECORDED = [
    'gci-bogey', 'gci-friendly', 'gci-bandit', 'gci-contact', 'gci-faded', 'gci-group',
    'gci-bullseye', 'gci-vector', 'gci-come-left', 'gci-come-right', 'gci-commit',
    'gci-spike', 'gci-threat',
];

// "<to>, <from>, <message>" per docs/gci-comms.md §1. Each speaker says both
// callsigns in their own voice.
const PLAYER_TO_GCI = ['plr-disco', 'plr-flatspin', 'one', 'one'];
const GCI_TO_PLAYER = ['gci-flatspin', 'gci-one', 'gci-one', 'gci-disco'];

// What the controller declares a contact to be. Radar gives geometry, not
// identity: a contact is a bogey until something else settles it — the
// player's own eyes, or a datalink declaration — so the scene, which knows what
// has been identified, supplies the answer per track.
// 'bandit' is an enemy identified by eye (the player's tally); 'hostile' is an
// enemy the controller has declared and cleared for engagement.
export type ContactIdentity = 'bogey' | 'friendly' | 'bandit' | 'hostile';
export type IdentifyContact = (track: Track) => ContactIdentity;

// How the controller tells the player to fly: VECTOR alters heading, COME LEFT
// / RIGHT is a directed turn, COMMIT is the go order once the player is on the
// vector and inside COMMIT_RANGE_PX.
export type VectorKind = 'vector' | 'comeLeft' | 'comeRight' | 'commit';
export type VectorCall = {
    kind: VectorKind;
    // Heading to fly (world degrees 0-359) for the earliest meeting.
    headingDeg: number;
    // Turn needed from the player's present heading, signed: positive is right.
    turnDeg: number;
    // Frames to contact flying that heading at the player's speed.
    timeToContactTicks: number | null;
};

export type ContactCall = {
    // Bearing to the contact relative to the player's nose (0 = ahead).
    bearing: number;
    // Straight-line range to the contact in world px.
    rangePx: number;
    aspect: Aspect;
    speedOrder: SpeedOrder;
    identity: ContactIdentity;
    // Present for anything not friendly: where to fly to meet it.
    vector?: VectorCall;
};

// A position from the dish: absolute bearing 000-359 and range from the
// bullseye, which is the dish itself.
export type BullseyePosition = { bearing: number; rangePx: number };

export type UnpromptedKind = 'contact' | 'faded' | 'spike' | 'threat' | 'picture';
// An unprompted transmission: what was said (the HUD echoes `text`) and
// whether it went out on the air or was held to the HUD because the net was busy.
export type UnpromptedCall = { kind: UnpromptedKind; text: string; voiced: boolean };

// What the controller needs each frame to decide whether to speak.
export type GciContext = {
    player: PlayerShip;
    // The dish's tracks, and the dish's position: the bullseye.
    tracks: Track[];
    bullseye: Vector2;
    identify: IdentifyContact;
    now: number;
    // Scripted story traffic is on the air or waiting to go out.
    radioBusy: boolean;
};

// ── Pure call building (no scene, no audio: tested directly) ──

function wrap360(deg: number): number {
    return ((deg % COMPASS_DEGREES) + COMPASS_DEGREES) % COMPASS_DEGREES;
}

// Absolute bearing and range of `pos` from `origin`, the way a bullseye call is
// read: the same arithmetic as BRA, anchored on the fixed dish instead of the
// moving player.
export function bullseyeOf(origin: Vector2, pos: Vector2): BullseyePosition {
    const bearing = Math.round(wrap360(Phaser.Math.RadToDeg(Math.atan2(pos.y - origin.y, pos.x - origin.x)))) % COMPASS_DEGREES;
    return { bearing, rangePx: Math.hypot(pos.x - origin.x, pos.y - origin.y) };
}

// A track's velocity in px per simulation tick, from the dish's per-scan fit.
export function trackVelocity(track: Track): Vector2 {
    const perTick = track.speed / DISH_SCAN_TICKS;
    const rad = Phaser.Math.DegToRad(track.dir);
    return { x: Math.cos(rad) * perTick, y: Math.sin(rad) * perTick };
}

// The minimum-time intercept: the earliest t at which a shooter flying straight
// at `speed` from `from` meets a target holding `pos` + `velocity` * t. A
// collision-course heading, not a pointer at where the target is now: aimed at
// the contact itself the player ends up in a tail chase behind it. Solves
// |R + V t| = s t for the smallest positive t, R = pos - from. Null when the
// target outruns the shooter and is opening, so no heading ever meets it.
export function interceptCourse(
    from: Vector2, speed: number, pos: Vector2, velocity: Vector2,
): { headingDeg: number; timeTicks: number } | null {
    const rx = pos.x - from.x;
    const ry = pos.y - from.y;
    const a = velocity.x * velocity.x + velocity.y * velocity.y - speed * speed;
    const b = 2 * (rx * velocity.x + ry * velocity.y);
    const c = rx * rx + ry * ry;
    let t: number | null = null;
    if (Math.abs(a) < 1e-9) {
        // Equal speeds: linear, and only a closing target can be met.
        if (b < 0) t = -c / b;
    } else {
        const disc = b * b - 4 * a * c;
        if (disc >= 0) {
            const root = Math.sqrt(disc);
            const roots = [(-b - root) / (2 * a), (-b + root) / (2 * a)].filter(r => r >= 0);
            if (roots.length > 0) t = Math.min(...roots);
        }
    }
    if (t === null || !Number.isFinite(t)) return null;
    const headingDeg = wrap360(Phaser.Math.RadToDeg(Math.atan2(ry + velocity.y * t, rx + velocity.x * t)));
    return { headingDeg, timeTicks: t };
}

// The vector order for a contact, relative to where the player is pointing.
// When no heading meets the target, fall back to flying straight at it: better
// than silence, and the contact is then not one the player can catch.
export function buildVectorCall(
    playerPos: Vector2, playerHeadingDeg: number, playerSpeed: number, track: Track,
): VectorCall {
    const course = interceptCourse(playerPos, playerSpeed, track.pos, trackVelocity(track));
    const headingDeg = course
        ? course.headingDeg
        : wrap360(Phaser.Math.RadToDeg(Math.atan2(track.pos.y - playerPos.y, track.pos.x - playerPos.x)));
    const turnDeg = Phaser.Math.Angle.WrapDegrees(headingDeg - playerHeadingDeg);
    const range = Math.hypot(track.pos.x - playerPos.x, track.pos.y - playerPos.y);

    let kind: VectorKind = 'vector';
    if (Math.abs(turnDeg) <= VECTOR_TOLERANCE_DEG) {
        if (range <= COMMIT_RANGE_PX) kind = 'commit';
    } else if (Math.abs(turnDeg) <= COME_TURN_MAX_DEG) {
        // Positive turn is clockwise on the screen (y down): a right turn.
        kind = turnDeg > 0 ? 'comeRight' : 'comeLeft';
    }
    return { kind, headingDeg: Math.round(headingDeg) % COMPASS_DEGREES, turnDeg, timeToContactTicks: course?.timeTicks ?? null };
}

// Contacts within GROUP_RADIUS_PX of one another, chained: single-linkage, so a
// line of ships is one group, as it is one blip to route against.
export function groupTracks(tracks: Track[]): Track[][] {
    const groups: Track[][] = [];
    const seen = new Set<number>();
    const rSq = GROUP_RADIUS_PX * GROUP_RADIUS_PX;
    for (const seed of tracks) {
        if (seen.has(seed.id)) continue;
        const group = [seed];
        seen.add(seed.id);
        for (let i = 0; i < group.length; i++) {
            for (const other of tracks) {
                if (seen.has(other.id)) continue;
                const dx = other.pos.x - group[i].pos.x;
                const dy = other.pos.y - group[i].pos.y;
                if (dx * dx + dy * dy <= rSq) {
                    seen.add(other.id);
                    group.push(other);
                }
            }
        }
        groups.push(group);
    }
    return groups;
}

// The bearing of a lock the dish can vouch for, or null. `lockBearings` are
// the player's own RWR locks (absolute degrees, towards the emitter), reported
// over the datalink; the dish adds its own evidence only if it holds a track
// that could be that emitter: roughly on that bearing from the player. A lock
// on a bearing where the dish sees nothing (behind the gas, beyond its reach)
// is not something the controller can know about.
export function plausibleSpike(lockBearings: number[], playerPos: Vector2, tracks: Track[]): number | null {
    for (const lock of lockBearings) {
        const backed = tracks.some(t => {
            const to = Phaser.Math.RadToDeg(Math.atan2(t.pos.y - playerPos.y, t.pos.x - playerPos.x));
            return Math.abs(Phaser.Math.Angle.WrapDegrees(to - lock)) <= SPIKE_BEARING_TOLERANCE_DEG;
        });
        if (backed) return Math.round(wrap360(lock)) % COMPASS_DEGREES;
    }
    return null;
}

// The words for a declared identity. A bandit with no recording of its own
// falls back to the hostile clip, which says the same enemy at the cost of
// the "positively identified" nuance.
export function identityKey(identity: ContactIdentity, hasClip: (key: string) => boolean): string {
    if (identity === 'bandit' && !hasClip('gci-bandit')) return 'gci-hostile';
    return `gci-${identity}`;
}

// Off-board comms for the support dish radar/GCI station ("Disco"). Two kinds
// of traffic. On request the player transmits a "bogey dope" call (GPT voice)
// and the station replies with the nearest shared contact's BRAA picture, a
// vector to meet it and a speed order (ElevenLabs voice), or "clean" if the
// datalink has nothing. Unprompted, the station passes each new contact group
// its dish forms (bullseye), calls a contact that fades, a lock on the player
// it can corroborate (spike), a close threat, and a quiet picture tick. All of
// it is built from the dish's own tracks and the player's own RWR: never from
// the scene's ship lists. The visual half of the datalink is the cyan contacts
// the radar itself draws.
export class SupportRadarComms {
    // What the dish has shown, by track id, kept to notice a track going away
    // (faded) and to call each contact, group and threat once. Track ids are
    // never reused.
    private known = new Map<number, KnownTrack>();
    private lastUnpromptedAt = -Infinity;
    private lastPictureAt = -Infinity;
    private lastPictureSignature = '';
    private lastRadioBusyAt = -Infinity;
    private lastSpikeAt = -Infinity;
    private splashes: { pos: Vector2; at: number }[] = [];
    private pendingFaded: KnownTrack[] = [];

    constructor(
        private readonly audio: AudioPlayer,
        // Whether a clip has loaded. Lets a word with a fallback (bandit ->
        // hostile) pick the one that will actually be heard.
        private readonly hasClip: (key: string) => boolean = () => true,
    ) {}

    // The scene saw a hostile die here: its track dropping out soon after is a
    // kill, not a fade.
    noteSplash(pos: Vector2, now: number): void {
        this.splashes.push({ pos: { x: pos.x, y: pos.y }, at: now });
    }

    // Fires the two-part exchange (player request, then GCI response chained on
    // its completion) and returns the computed picture so the caller can mirror
    // it on the HUD immediately — null if the datalink is clean.
    requestBogeyDope(player: PlayerShip, tracks: Track[], identify: IdentifyContact): ContactCall | null {
        const nearest = this.nearestTrack(player, tracks);
        const call = nearest ? this.buildContactCall(player, nearest, identify) : null;

        this.audio.playMessage([...PLAYER_TO_GCI, 'plr-bogey-dope'], () => {
            this.audio.playMessage(this.buildGciResponse(call));
        });

        return call;
    }

    // Call once per frame. Speaks at most one thing, in priority order: a lock
    // on the player (spike), a track gone (faded), a close threat, a new
    // contact group, and last a quiet picture tick. Returns what was said so
    // the caller can echo it on the HUD, or null if nothing went out.
    //
    // Spike and faded are urgent: with the net busy they are not dropped but
    // returned unvoiced, for the HUD alone. Everything else waits for a clear
    // net and the gap since the last unprompted call, and the picture tick
    // additionally for the quiet windows.
    update(ctx: GciContext): UnpromptedCall | null {
        const { player, tracks, now } = ctx;
        if (ctx.radioBusy) this.lastRadioBusyAt = now;
        this.splashes = this.splashes.filter(s => now - s.at <= SPLASH_WINDOW_MS);
        this.trackLedger(ctx);

        const urgent = this.urgentCall(ctx);
        if (urgent) return urgent;

        if (ctx.radioBusy || this.audio.isPlaying() || now - this.lastUnpromptedAt < NEW_CONTACT_GAP_MS) return null;

        const mature = tracks.filter(t => t.age >= NEW_CONTACT_MIN_AGE);
        const pos = player.getPosition();

        const threat = mature.find(t => {
            const k = this.known.get(t.id);
            return k && !k.threatCalled && k.identity !== 'friendly'
                && this.rangeSq(pos, t.pos) <= THREAT_RANGE_PX * THREAT_RANGE_PX;
        });
        if (threat) {
            const k = this.known.get(threat.id)!;
            const message = this.buildThreatMessage(bullseyeOf(ctx.bullseye, threat.pos));
            const call = this.speak('threat', message, now, ctx.radioBusy);
            if (call) k.threatCalled = true;
            return call;
        }

        const fresh = mature.filter(t => !this.known.get(t.id)?.announced);
        if (fresh.length > 0) {
            const group = this.leadGroup(player, fresh, tracks);
            const lead = this.nearestTrack(player, group)!;
            const identity = ctx.identify(lead);
            const message = this.buildContactMessage(group.length, bullseyeOf(ctx.bullseye, lead.pos),
                GameMath.getAspect(lead.dir, lead.pos, pos), identity);
            const call = this.speak('contact', message, now, ctx.radioBusy);
            if (call) {
                for (const t of group) {
                    const k = this.known.get(t.id);
                    if (k) k.announced = true;
                    if (k && this.rangeSq(pos, t.pos) <= THREAT_RANGE_PX * THREAT_RANGE_PX) k.threatCalled = true;
                }
            }
            return call;
        }

        return this.pictureTick(ctx, mature);
    }

    // Bring the ledger of known tracks up to date and queue a faded call for
    // each announced, non-friendly track that has gone, unless it was shot down.
    private trackLedger(ctx: GciContext): void {
        const live = new Set(ctx.tracks.map(t => t.id));
        for (const [id, k] of this.known) {
            if (live.has(id)) continue;
            this.known.delete(id);
            const killed = this.splashes.some(s => this.rangeSq(s.pos, k.pos) <= SPLASH_MATCH_PX * SPLASH_MATCH_PX);
            if (k.announced && k.identity !== 'friendly' && !killed) this.pendingFaded.push(k);
        }
        for (const t of ctx.tracks) {
            const identity = ctx.identify(t);
            const known = this.known.get(t.id);
            if (known) {
                known.pos = { x: t.pos.x, y: t.pos.y };
                known.identity = identity;
            } else {
                this.known.set(t.id, { id: t.id, pos: { x: t.pos.x, y: t.pos.y }, identity, announced: false, threatCalled: false });
            }
        }
        this.pendingFaded = this.pendingFaded.slice(-4);
    }

    private urgentCall(ctx: GciContext): UnpromptedCall | null {
        const { player, tracks, now } = ctx;

        if (now - this.lastSpikeAt >= SPIKE_REPEAT_MS) {
            const locks = player.radar.rwrReceiver.getRwrSignals().filter(c => c.isLocked).map(c => c.bearingDeg);
            const hostile = tracks.filter(t => ctx.identify(t) !== 'friendly');
            const bearing = plausibleSpike(locks, player.getPosition(), hostile);
            if (bearing !== null) {
                this.lastSpikeAt = now;
                return this.speakUrgent('spike', this.buildSpikeMessage(bearing), now, ctx.radioBusy);
            }
        }

        const gone = this.pendingFaded.shift();
        if (gone) {
            return this.speakUrgent('faded', this.buildFadedMessage(bullseyeOf(ctx.bullseye, gone.pos)), now, ctx.radioBusy);
        }
        return null;
    }

    // The picture tick: how many non-friendly contacts, and where the one
    // nearest the player is, in bullseye. Only on a change of picture.
    private pictureTick(ctx: GciContext, mature: Track[]): UnpromptedCall | null {
        const { player, now } = ctx;
        if (now - this.lastPictureAt < PICTURE_TICK_PERIOD_MS) return null;
        if (now - this.lastUnpromptedAt < PICTURE_QUIET_MS || now - this.lastRadioBusyAt < STORY_QUIET_MS) return null;

        const live = mature.filter(t => ctx.identify(t) !== 'friendly');
        if (live.length === 0) return null;
        const signature = live.map(t => t.id).sort((a, b) => a - b).join(',');
        if (signature === this.lastPictureSignature) return null;

        const nearest = this.nearestTrack(player, live)!;
        const message = this.buildPictureMessage(live.length, bullseyeOf(ctx.bullseye, nearest.pos));
        const call = this.speak('picture', message, now, ctx.radioBusy);
        if (call) {
            this.lastPictureAt = now;
            this.lastPictureSignature = signature;
        }
        return call;
    }

    // Voice an unprompted call if the net takes it; null (and nothing consumed)
    // if it does not.
    private speak(kind: UnpromptedKind, message: GciMessage, now: number, radioBusy: boolean): UnpromptedCall | null {
        if (radioBusy || !this.audio.playMessage(message.keys)) return null;
        this.lastUnpromptedAt = now;
        return { kind, text: message.text, voiced: true };
    }

    // An urgent call is always returned: voiced if the net is free, else HUD-only.
    private speakUrgent(kind: UnpromptedKind, message: GciMessage, now: number, radioBusy: boolean): UnpromptedCall {
        const voiced = !radioBusy && this.audio.playMessage(message.keys);
        if (voiced) this.lastUnpromptedAt = now;
        return { kind, text: message.text, voiced };
    }

    // The group to call next: the one holding the fresh track nearest the player.
    private leadGroup(player: PlayerShip, fresh: Track[], all: Track[]): Track[] {
        const lead = this.nearestTrack(player, fresh)!;
        return groupTracks(all).find(g => g.some(t => t.id === lead.id)) ?? [lead];
    }

    private nearestTrack(player: PlayerShip, tracks: Track[]): Track | null {
        if (tracks.length === 0) return null;
        const pos = player.getPosition();
        return tracks.reduce((a, b) =>
            this.rangeSq(pos, b.pos) < this.rangeSq(pos, a.pos) ? b : a,
        );
    }

    private buildContactCall(player: PlayerShip, track: Track, identify: IdentifyContact): ContactCall {
        const pos = player.getPosition();
        const worldBearing = Phaser.Math.RadToDeg(
            Math.atan2(track.pos.y - pos.y, track.pos.x - pos.x),
        );
        const bearing = Math.round(this.wrap360(worldBearing - player.getDirection())) % 360;
        const rangePx = Math.sqrt(this.rangeSq(pos, track.pos));
        const identity = identify(track);

        return {
            bearing,
            rangePx,
            aspect: GameMath.getAspect(track.dir, track.pos, pos),
            speedOrder: this.speedOrder(rangePx),
            identity,
            // A friendly is not met, it is escorted: no intercept order.
            // The player's rated speed is what the intercept assumes: the
            // order is for a pilot who flies it at buster/gate.
            vector: identity === 'friendly'
                ? undefined
                : buildVectorCall(pos, player.getDirection(), Math.abs(player.getSpeed()), track),
        };
    }

    private buildGciResponse(call: ContactCall | null): string[] {
        if (!call) return [...GCI_TO_PLAYER, 'gci-clean'];

        const message = [...GCI_TO_PLAYER, 'gci-bra', ...this.gciDigits(call.bearing, 3)];
        message.push(...this.rangeWords(call.rangePx));
        // Identity is declared after the aspect. A missing clip is skipped by
        // the AudioPlayer, so a declaration with no recording reaches the
        // player on the HUD only.
        message.push(`gci-${call.aspect}`, identityKey(call.identity, this.hasClip));
        if (call.vector) message.push(...this.vectorWords(call.vector));
        message.push(`gci-${call.speedOrder}`);
        return message;
    }

    private vectorWords(v: VectorCall): string[] {
        const heading = this.gciDigits(v.headingDeg, 3);
        switch (v.kind) {
            case 'commit': return ['gci-commit', 'gci-vector', ...heading];
            case 'comeLeft': return ['gci-come-left', ...heading];
            case 'comeRight': return ['gci-come-right', ...heading];
            default: return ['gci-vector', ...heading];
        }
    }

    // Only speak range when it lands within the available bucket clips.
    private rangeWords(rangePx: number): string[] {
        if (rangePx > RANGE_MAX_PX) return [];
        const bucket = Phaser.Math.Clamp(
            Math.round(rangePx / RANGE_STEP_PX) * RANGE_STEP_PX,
            RANGE_MIN_PX,
            RANGE_MAX_PX,
        );
        return ['gci-for', `gci-${bucket}`];
    }

    private bullseyeWords(at: BullseyePosition): string[] {
        return ['gci-bullseye', ...this.gciDigits(at.bearing, 3), ...this.rangeWords(at.rangePx)];
    }

    private buildContactMessage(count: number, at: BullseyePosition, aspect: Aspect, identity: ContactIdentity): GciMessage {
        const keys = [...GCI_TO_PLAYER, ...(count > 1 ? ['gci-group', ...this.gciDigits(count, 1)] : ['gci-contact']),
            ...this.bullseyeWords(at), `gci-${aspect}`, identityKey(identity, this.hasClip)];
        return { keys, text: `${count > 1 ? `GROUP OF ${count}` : 'CONTACT'}, ${describeBullseye(at)}, ${aspect.toUpperCase()}, ${identity.toUpperCase()}` };
    }

    private buildFadedMessage(at: BullseyePosition): GciMessage {
        return { keys: [...GCI_TO_PLAYER, 'gci-faded', 'gci-bullseye', ...this.gciDigits(at.bearing, 3), ...this.rangeWords(at.rangePx)],
            text: `FADED, LAST ${describeBullseye(at)}` };
    }

    private buildSpikeMessage(bearing: number): GciMessage {
        return { keys: [...GCI_TO_PLAYER, 'gci-spike', ...this.gciDigits(bearing, 3)],
            text: `SPIKE ${String(bearing).padStart(3, '0')}` };
    }

    private buildThreatMessage(at: BullseyePosition): GciMessage {
        return { keys: [...GCI_TO_PLAYER, 'gci-threat', ...this.bullseyeWords(at)], text: `THREAT, ${describeBullseye(at)}` };
    }

    private buildPictureMessage(count: number, at: BullseyePosition): GciMessage {
        return { keys: [...GCI_TO_PLAYER, ...this.gciDigits(count, 1), 'gci-contact', ...this.bullseyeWords(at)],
            text: `${count} CONTACT${count > 1 ? 'S' : ''}, ${describeBullseye(at)}` };
    }

    private speedOrder(rangePx: number): SpeedOrder {
        if (rangePx <= SPEED_GATE_MAX_PX) return 'gate';
        if (rangePx <= SPEED_BUSTER_MAX_PX) return 'buster';
        return 'saunter';
    }

    private gciDigits(value: number, width: number): string[] {
        return [...String(Math.max(0, value)).padStart(width, '0')].map(d => GCI_DIGIT_WORDS[Number(d)]);
    }

    private rangeSq(a: { x: number; y: number }, b: { x: number; y: number }): number {
        return Phaser.Math.Distance.Squared(a.x, a.y, b.x, b.y);
    }

    private wrap360(deg: number): number {
        return wrap360(deg);
    }
}

type GciMessage = { keys: string[]; text: string };
type KnownTrack = {
    id: number;
    pos: Vector2;
    identity: ContactIdentity;
    announced: boolean;
    threatCalled: boolean;
};

// "BULLSEYE 045 FOR 800" for the HUD echo (range is shown whole, even where the
// voice has no clip for it).
export function describeBullseye(at: BullseyePosition): string {
    return `BULLSEYE ${String(at.bearing).padStart(3, '0')} FOR ${Math.round(at.rangePx)}`;
}

// The HUD echo of a bogey-dope reply.
export function describeContactCall(call: ContactCall): string {
    const vector = call.vector ? `, ${describeVector(call.vector)}` : '';
    return `BRA ${String(call.bearing).padStart(3, '0')} FOR ${Math.round(call.rangePx)}, `
        + `${call.aspect.toUpperCase()}, ${call.identity.toUpperCase()}${vector} — ${call.speedOrder.toUpperCase()}`;
}

export function describeVector(v: VectorCall): string {
    const hdg = String(v.headingDeg).padStart(3, '0');
    switch (v.kind) {
        case 'commit': return `COMMIT, VECTOR ${hdg}`;
        case 'comeLeft': return `COME LEFT ${hdg}`;
        case 'comeRight': return `COME RIGHT ${hdg}`;
        default: return `VECTOR ${hdg}`;
    }
}
