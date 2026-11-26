import Phaser from 'phaser';
import type { Radar } from '../radar/systems/radar';
import type { Target } from '../entities/ship';
import { missileSettings } from '../entities/entitySettings';
import type { ArchetypeDoctrine, DifficultyLevel } from '../settings';
import { decoySettings } from '../radar/data/radarGameSettings';

// The pilot's electronic and expendable defences: the chaff dispenser and the
// jammer, and the rules for when each is worth using. The controller decides
// WHEN a threat exists (the RWR's words); this decides what to do about it with
// the hardware on board. Owned apart from the flight controller because it has
// its own state (reserve, cooldowns, a jam window) and its own physics:
//  - chaff is a cloud the seeker's range gate may follow instead of the hull,
//    so it is laid into the turn and rationed (reserve, per-fight cap);
//  - a jammer only works inside the 20 degree cone on the nose, so using it on
//    a shooter means pointing the nose at the bearing the RWR gave.

const JAM_TURN_LIMIT_AGGRESSIVE_DEG = 60;
const JAM_TURN_LIMIT_DEFENSIVE_DEG = 35;
const JAM_DWELL_MS = 2500;            // keep the nose on the shooter this long once on it
export const JAM_AIM_RANGE_PX = 300;  // the point projected down the threat bearing
const CHAFF_TURN_LEAD_DEG = 15;       // lay chaff once the nose is this far off the heading the lock was heard on
const CHAFF_LEAD_MAX_MS = 1500;       // ... or after this long, for a long turn
const SEEKER_REDROP_MS = 4000;        // gap between clouds against one searching seeker
const CHAFF_SEEKER_MIN_RANGE_PX = 100; // inside this a seeker burns through any cloud
const DECOY_COOLDOWN_MS = 1200;       // min gap between chaff drops

export type ChaffKind = 'urgent' | 'elective';

type Params = {
    scene: Phaser.Scene;
    ship: Target;
    radar: Radar | null;
    doctrine: ArchetypeDoctrine;
    level: DifficultyLevel;
    turnRate: number;
    // The controller's own jittered clock and stores, so the seeded stream is
    // drawn in the same order as before.
    jittered: (ms: number) => number;
    missilesLeft: () => number;
    reactionMs: () => number;
};

export class Countermeasures {
    private nextDecoyAt = 0;
    private readonly chaffAtStart: number;
    private jamWindowUntil = 0;
    private evadeStartAngle = 0;
    private evadeStartedAt = 0;
    private seekerHeardAt: number | null = null;
    private nextSeekerDropAt = 0;
    // Where the pilot's own clouds were laid, for the notch's clutter test.
    private laid: { x: number; y: number; at: number }[] = [];

    constructor(private readonly p: Params) {
        this.chaffAtStart = p.ship.getRemainingDecoys();
    }

    // ── Chaff ──────────────────────────────────────────────────────────────

    // Would a cloud be released now? 'urgent' is the lock defence and may spend
    // the last cloud; 'elective' keeps the archetype's reserve back for it,
    // unless nothing is left to shoot, when a lone ship lays it dense and runs.
    // The difficulty caps the clouds one fight may use.
    mayDropChaff(kind: ChaffKind): boolean {
        const now = this.p.scene.time.now;
        const left = this.p.ship.getRemainingDecoys();
        if (now < this.nextDecoyAt || left <= 0) return false;
        if (this.chaffAtStart - left >= this.p.level.chaffCap) return false;
        const reserve = this.p.missilesLeft() === 0 || this.p.ship.isCrippled() ? 0 : this.p.doctrine.chaffReserve;
        return !(kind === 'elective' && left <= reserve);
    }

    dropChaff(kind: ChaffKind): boolean {
        if (!this.mayDropChaff(kind)) return false;
        this.p.ship.deployDecoy();
        this.laid.push({ x: this.p.ship.x, y: this.p.ship.y, at: this.p.scene.time.now });
        if (this.laid.length > 6) this.laid.shift();
        const gap = this.p.doctrine.chaffEager || this.p.ship.isCrippled() ? DECOY_COOLDOWN_MS * 0.6 : DECOY_COOLDOWN_MS;
        this.nextDecoyAt = this.p.scene.time.now + this.p.jittered(gap);
        return true;
    }

    // Reckoned range of a seeker heard searching: it wakes at its activation
    // range, the nearest it can be when first heard, and closes at its speed.
    private seekerRangeEstimatePx(now: number): number {
        const seeker = missileSettings['VIM-220'];
        const closedPx = seeker.SPEED * 60 * (now - (this.seekerHeardAt ?? now)) / 1000;
        return Math.max(0, seeker.ACTIVE_RADAR_ACTIVATION_RANGE - closedPx);
    }

    // Would a cloud against a seeker still searching be worth laying now (not
    // inside its burn-through range, unless the pilot is the eager kind)?
    seekerCloudWorthIt(now: number): boolean {
        return this.p.doctrine.chaffEager || this.seekerRangeEstimatePx(now) >= CHAFF_SEEKER_MIN_RANGE_PX;
    }

    // A seeker heard searching (RWR: a missile designation, not locked) is not
    // yet on the hull. A cloud now, while the weapon is still far enough out for
    // it to matter; never against a platform's search radar, which no cloud
    // defeats.
    defendAgainstSeeker(now: number, evading: boolean, heard: boolean): void {
        if (!heard) {
            this.seekerHeardAt = null;
            return;
        }
        if (this.seekerHeardAt === null) this.seekerHeardAt = now;
        if (evading) return;
        if (now < this.seekerHeardAt + this.p.reactionMs()) return;
        if (now < this.nextSeekerDropAt || !this.seekerCloudWorthIt(now)) return;
        if (this.dropChaff('elective')) this.nextSeekerDropAt = now + SEEKER_REDROP_MS;
    }

    // The clouds still hanging where they were laid (a cloud thins out in time).
    recentClouds(now: number): { x: number; y: number }[] {
        return this.laid.filter(c => now - c.at < decoySettings.LIFETIME_MS);
    }

    // ── Evade ──────────────────────────────────────────────────────────────

    // Entry of an evade: whether the nose is turned on the shooter to jam it,
    // and the reference for timing the chaff into the turn.
    beginEvade(threat: { bearingDeg: number; kind: string }): void {
        const { ship, level, doctrine, turnRate, scene } = this.p;
        const now = scene.time.now;
        this.evadeStartAngle = ship.angle;
        this.evadeStartedAt = now;
        this.jamWindowUntil = 0;
        if (threat.kind !== 'lock' || !level.jammer) return;
        const off = Math.abs(Phaser.Math.Angle.WrapDegrees(threat.bearingDeg - ship.angle));
        const limit = doctrine.personality === 'aggressive'
            ? JAM_TURN_LIMIT_AGGRESSIVE_DEG : JAM_TURN_LIMIT_DEFENSIVE_DEG;
        const degPerMs = turnRate * 60 / 1000;
        if (off > limit || degPerMs <= 0) return;
        // A ship that was listening in the dark has been found: the jammer needs
        // the transmitter, and silence hides nothing from a lock already held.
        if (this.p.radar?.getMode() === 'emcon') this.p.radar.enterRws();
        if (!this.p.radar?.isJammerReady()) return;
        this.jamWindowUntil = now + off / degPerMs + JAM_DWELL_MS;
    }

    // Chaff into the turn: once the nose is off the heading the lock was heard
    // on, or after a short wait.
    evadeChaff(): void {
        const now = this.p.scene.time.now;
        const turned = Math.abs(Phaser.Math.Angle.WrapDegrees(this.p.ship.angle - this.evadeStartAngle));
        if (turned >= CHAFF_TURN_LEAD_DEG || now - this.evadeStartedAt >= CHAFF_LEAD_MAX_MS) {
            this.dropChaff('urgent');
        }
    }

    jamWindowOpen(): boolean {
        return this.p.scene.time.now < this.jamWindowUntil;
    }

    // ── Jammer ─────────────────────────────────────────────────────────────

    // Is a burst at `pos` possible now: ready, and `pos` inside the cone the
    // nose projects (jamming only spoofs radars inside it).
    private ready(pos: { x: number; y: number }): boolean {
        const radar = this.p.radar;
        return this.p.level.jammer && !!radar && radar.isJammerReady() && radar.isJammerAimedAt(pos);
    }

    jam(pos: { x: number; y: number }): void {
        if (this.ready(pos)) this.p.radar?.activateJammer();
    }

    // The jammer on the approach: a hunter keeps it running while it closes;
    // the other doctrines hold it for their own defence, since a running jammer
    // shows as a strobe on every victim's RWR.
    tryJam(pos: { x: number; y: number }): void {
        if (this.p.doctrine.jamOnApproach) this.jam(pos);
    }
}
