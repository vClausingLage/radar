import Phaser from 'phaser';
import type { Target } from '../entities/ship';
import { targetShipSettings } from '../settings';
import { CoverScout, CoverSource, CoverPlan, CoverSelf, CoverThreat, CoverKind } from './coverScout';

// The pilot's use of its chart: when to ask CoverScout, how often, and what it
// remembers between answers. CoverScout answers geometry; this decides cadence.
// A query is a few hundred short rays, so one ship asks at most every
// COVER_REFRESH_MS and flies the last answer in between (a hull turns only a
// few degrees in that time).

const COVER_REFRESH_MS = 400;
// A hide is worth the flight only if cover is this close (frames at 60 Hz): at
// patrol speed a cruiser covers ~6 px a second, so a lock that goes on for
// twenty seconds is worth a hide that takes most of it.
const COVER_MAX_FRAMES = 1200;
// An ambusher picks its ground before the fight: it may fly this long to it.
const LAIR_MAX_FRAMES = 2400;
// How long the exit of a gas plan stays worth flying to for the follow-up shot.
const REEMERGE_MS = 25000;
const REEMERGE_ARRIVAL_PX = 90;
// After coming out of a band the pilot does not hide in it again for this long,
// or a search that goes on would drive it round and round the band.
const REST_MS = 20000;

export type HidePlan = CoverPlan & { threat: CoverThreat };

export class CoverPilot {
    readonly scout: CoverScout;
    private clearCache: { at: number; desired: number; result: number } | null = null;
    // The hide and the notch are asked in the same tick (INVESTIGATE asks both),
    // so each keeps its own answer: one shared slot would be evicted every tick
    // and the rays cast at 60 Hz.
    private hideCache: { at: number; key: string; plan: HidePlan | null } | null = null;
    private notchCache: { at: number; key: string; plan: CoverPlan | null } | null = null;
    private lairCache: { at: number; plan: CoverPlan | null } | null = null;
    private shadowCache: { at: number; shadowed: boolean } | null = null;
    private restUntil = 0;
    private exit: { point: { x: number; y: number }; until: number } | null = null;

    constructor(private readonly ship: Target, scene: Phaser.Scene, private readonly turnRate: number) {
        // The scene is read structurally for its chart (Game.terrainBodies(),
        // gasVolumes(), world): a scene without them has an empty chart.
        this.scout = new CoverScout(scene as unknown as CoverSource);
    }

    private self(): CoverSelf {
        return {
            x: this.ship.x, y: this.ship.y, headingDeg: this.ship.angle,
            speed: this.ship.getSpeed(),
            turnRateDeg: this.turnRate > 0 ? this.turnRate : targetShipSettings.TURN_RATE_CRUISER,
        };
    }

    // Is there anything on the chart at all? Without it every answer is the old
    // behaviour.
    hasCover(): boolean {
        return this.scout.hasCover();
    }

    // Terrain avoidance on any steer: the heading to fly instead of `desired`.
    clear(desired: number, now: number): number {
        if (!this.scout.hasCover()) return desired;
        const c = this.clearCache;
        if (c && now - c.at < COVER_REFRESH_MS && Math.abs(Phaser.Math.Angle.WrapDegrees(desired - c.desired)) < 10) {
            return c.result;
        }
        const result = this.scout.clearHeading(this.self(), desired);
        this.clearCache = { at: now, desired, result };
        return result;
    }

    // B.1 / B.2: the way into cover from a threat, shadow first, then gas, for
    // whichever kinds are allowed; null when there is none close enough.
    hide(threat: CoverThreat, kinds: CoverKind[], now: number): HidePlan | null {
        const key = kinds.join() + ('bearingDeg' in threat ? `b${Math.round(threat.bearingDeg / 5)}` : `p${Math.round(threat.x / 40)},${Math.round(threat.y / 40)}`);
        if (this.hideCache && this.hideCache.key === key && now - this.hideCache.at < COVER_REFRESH_MS) {
            return this.hideCache.plan;
        }
        let plan: CoverPlan | null = null;
        if (this.scout.hasCover()) {
            const me = this.self();
            for (const kind of kinds) {
                const found = kind === 'shadow' ? this.scout.shadowHeading(me, threat)
                    : kind === 'gas' ? this.scout.gasRoute(me, threat) : null;
                if (found && (found.inCover || found.arrivalFrames <= COVER_MAX_FRAMES)) { plan = found; break; }
            }
        }
        const hidden = plan ? { ...plan, threat } : null;
        this.hideCache = { at: now, key, plan: hidden };
        if (hidden?.exit) this.exit = { point: hidden.exit, until: now + REEMERGE_MS };
        return hidden;
    }

    // B.4: ground to wait on, out of sight of the threat: a rock's shadow. Null
    // in the open, or with none near enough. Not the gas: it hides a hull, but it
    // taxes the waiting ship's own look out and back just the same.
    lair(threat: CoverThreat, now: number): CoverPlan | null {
        if (!this.scout.hasCover()) return null;
        if (this.lairCache && now - this.lairCache.at < COVER_REFRESH_MS) return this.lairCache.plan;
        const me = this.self();
        const found = this.scout.shadowHeading(me, threat);
        const plan = found && (found.inCover || found.arrivalFrames <= LAIR_MAX_FRAMES) ? found : null;
        this.lairCache = { at: now, plan };
        return plan;
    }

    // Does a rock still stand between us and the threat?
    shadowed(threat: CoverThreat, now: number): boolean {
        if (this.shadowCache && now - this.shadowCache.at < COVER_REFRESH_MS) return this.shadowCache.shadowed;
        const shadowed = this.scout.inShadow(this.ship, threat);
        this.shadowCache = { at: now, shadowed };
        return shadowed;
    }

    // B.3: the beam heading in clutter, against a search radar.
    notch(threat: CoverThreat, chaff: readonly { x: number; y: number }[], now: number): CoverPlan | null {
        if (!this.scout.hasCover() && chaff.length === 0) return null;
        const key = 'bearingDeg' in threat ? `b${Math.round(threat.bearingDeg / 5)}` : `p${Math.round(threat.x / 40)},${Math.round(threat.y / 40)}`;
        if (this.notchCache && this.notchCache.key === key && now - this.notchCache.at < COVER_REFRESH_MS) {
            return this.notchCache.plan;
        }
        const plan = this.scout.notchHeading(this.self(), threat, chaff);
        this.notchCache = { at: now, key, plan };
        return plan;
    }

    // B.2: where to come out of the gas for the follow-up shot, while it is
    // still worth it. Null once reached or expired.
    reemergePoint(now: number): { x: number; y: number } | null {
        if (!this.exit) return null;
        if (now > this.exit.until) { this.exit = null; return null; }
        const d = Phaser.Math.Distance.Between(this.ship.x, this.ship.y, this.exit.point.x, this.exit.point.y);
        if (d < REEMERGE_ARRIVAL_PX) { this.exit = null; this.restUntil = now + REST_MS; return null; }
        return this.exit.point;
    }

    resting(now: number): boolean {
        return now < this.restUntil;
    }

    forgetExit(): void {
        this.exit = null;
    }
}
