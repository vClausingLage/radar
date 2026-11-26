import Phaser from 'phaser';
import { Ray } from '../physics/ray';
import { Terrain, GasVolume } from '../radar/data/types';
import { gasTransmission } from '../radar/data/signalPath';
import { CFAR_REFERENCE_CELLS, CLUTTER_CELL_PX } from '../radar/data/radarGameSettings';
import { WorldSize, Vector2 } from '../types';

// Tuning, all in game units. Kept here with the module (the pilot's chart is
// its own subsystem), not in settings.ts.
const settings = {
    // px: where an RWR bearing is assumed to put the emitter. A shadow is a cone
    // behind a rock, so the exact range matters little; this is about a display
    // radius out.
    ASSUMED_THREAT_RANGE_PX: 600,
    // deg: spacing of candidate headings.
    HEADING_STEP_DEG: 15,
    // px: how far out along a heading a cover point is looked for, nearest first.
    SAMPLE_REACH_PX: [120, 240, 400],
    // px: half-width of the corridor a hull sweeps; a leg is blocked if a rock
    // comes within this of the centreline or the end.
    CLEARANCE_PX: 40,
    // deg: the turn a hull must be able to make inside its lookahead; px bounds
    // of that lookahead.
    TURN_AWAY_DEG: 90,
    MIN_LOOKAHEAD_PX: 120,
    MAX_LOOKAHEAD_PX: 500,
    // px: waypoints this close to the world edge are refused (the border sense
    // would turn the hull straight back out of cover).
    WORLD_MARGIN_PX: 60,
    // One-way fraction of the threat's energy surviving the gas, at or below
    // which the band counts as cover (the echo, paying twice, keeps the square:
    // 0.5 one way is 0.25 on the round trip).
    GAS_MAX_TRANSMISSION: 0.5,
    // Spine samples per band, and how heavily a thin shield is penalised in the
    // route cost (cost = frames * (1 + weight * transmission)).
    GAS_SPINE_SAMPLES: 6,
    GAS_THICKNESS_WEIGHT: 2,
    // px beyond the rim where a band's far-side exit lies.
    GAS_EXIT_MARGIN_PX: 60,
    // deg: the most terrain avoidance may bend a beam heading before it is no
    // longer a beam.
    NOTCH_MAX_DEVIATION_DEG: 25,
    // px: a chaff cloud of the pilot's own counts as clutter within this.
    CHAFF_CLUTTER_PX: 80,
};

// The pilot's chart: where the rocks and the gas are, and which way to turn to
// put them to use. A cruiser flying blind of the scenery crashes into it
// (above MAX_TOUCHDOWN_SPEED every contact is a crash) and never learns that
// the occlusion rule - the nearest return wins - hands the defender a free
// shield. This module answers geometry questions only; it holds no state
// between calls, steers nothing and never touches a radar. The controller
// decides *whether* to hide (it is being searched, it has been locked) and
// uses these answers for *where*.
//
// What it is allowed to know. Scenery is on everyone's chart (the scene's
// terrainBodies() and gasVolumes()), the pilot's own position, speed and turn
// rate are its own, and the threat arrives as a BEARING: an RWR gives a line
// and a strength, never a range. So the threat is placed at an assumed range
// down that bearing (ASSUMED_THREAT_RANGE_PX). If the real emitter is nearer or
// further the cover is a little off, which is how it is for a real pilot too -
// a rock that shields you from a threat at 600 px shields you from one at 900
// on the same bearing, because a shadow is a cone, not a point.
//
// Cost. A query casts a few hundred short rays against the Matter parts of
// the nearby bodies (a broad-phase on each body's bounds drops the rest). That
// is fine at a decision cadence and wrong per frame: call a method at most
// every COVER_REFRESH_MS (a few hundred ms) and keep the answer between calls;
// a hull turns only a few degrees in that time.
//
// Geometry has one source of truth. Shadow is the same test the radars use
// (Ray.isOccluded: a strike on any convex part of a body, nearer than the
// target, blocks the line; a body the observer stands inside cannot) and gas is
// priced by signalPath.gasTransmission - the Beer-Lambert the receivers use -
// not a guess at "inside the band".

// What the scene must offer. Game satisfies it as it stands (terrainBodies(),
// gasVolumes(), world); a scene without them - a bare test scene, an old level -
// yields an empty chart and every query answers null or "no change", so the old
// behaviour falls out.
export type CoverSource = {
    terrainBodies?: () => readonly Terrain[];
    gasVolumes?: () => GasVolume[];
    world?: WorldSize;
};

// The pilot's own state, in game units: px, degrees, px per step, degrees per step.
export type CoverSelf = {
    x: number;
    y: number;
    headingDeg: number;
    speed: number;
    turnRateDeg: number;
};

// Where a threat is. A bearing is all an RWR gives; a position is for the cases
// the controller has a track or a datalink report (the flight's group).
export type CoverThreat = Vector2 | { bearingDeg: number; rangePx?: number };

export type CoverKind = 'shadow' | 'gas' | 'clutter';

// A way into cover: the heading to fly now, the point it leads to, and how long
// the leg is. `inCover` means the pilot is there already: hold the position
// (heading is then its own).
export type CoverPlan = {
    kind: CoverKind;
    headingDeg: number;
    waypoint: Vector2;
    arrivalFrames: number;
    inCover: boolean;
    // Gas only: the far side of the band from the threat, where the pilot comes
    // out for the follow-up shot (B.2).
    exit?: Vector2;
};

export class CoverScout {
    private readonly ray = new Ray();

    constructor(private readonly source: CoverSource) {}

    // True when the chart has anything on it. A controller may skip the whole
    // cover branch cheaply when it has not.
    hasCover(): boolean {
        return this.terrain().length > 0 || this.gas().length > 0;
    }

    // Where a threat is, as a point: the bearing projected down at the assumed
    // range. A position passes through.
    threatPoint(self: Vector2, threat: CoverThreat): Vector2 {
        if ('bearingDeg' in threat) {
            const rad = Phaser.Math.DegToRad(threat.bearingDeg);
            const range = threat.rangePx ?? settings.ASSUMED_THREAT_RANGE_PX;
            return { x: self.x + Math.cos(rad) * range, y: self.y + Math.sin(rad) * range };
        }
        return threat;
    }

    // Is a rock standing between `from` and the threat? The occlusion rule of
    // every radar in the scene: the nearer return wins, so a hull behind a rock
    // is not painted by a beam from the far side.
    inShadow(from: Vector2, threat: CoverThreat): boolean {
        return this.shadowed(from, this.threatPoint(from, threat));
    }

    // B.1: the heading that puts a rock between the pilot and the threat, flown
    // without hitting the rock. Candidates are headings every HEADING_STEP_DEG,
    // each sampled at several distances out; a sample is cover if the threat's
    // line to it strikes a rock, and a leg is flyable if its swept corridor
    // (the hull's clearance either side) strikes nothing. The cheapest wins:
    // frames to turn onto the heading plus frames to fly the leg, because a hull
    // that needs 180 degrees of turn to reach the nearest rock is under the beam
    // the whole time. Null: no rock offers cover within reach.
    shadowHeading(self: CoverSelf, threat: CoverThreat): CoverPlan | null {
        const bodies = this.terrain();
        if (bodies.length === 0) return null;
        const threatAt = this.threatPoint(self, threat);
        if (this.shadowed(self, threatAt)) return this.holding(self, 'shadow');

        let best: CoverPlan | null = null;
        let bestCost = Infinity;
        for (let offset = 0; offset < 360; offset += settings.HEADING_STEP_DEG) {
            const heading = self.headingDeg + offset;
            for (const reach of settings.SAMPLE_REACH_PX) {
                const point = this.along(self, heading, reach);
                if (!this.inWorld(point) || !this.shadowed(point, threatAt)) continue;
                if (!this.corridorClear(self, point)) continue;
                const cost = this.frames(self, heading, reach);
                if (cost < bestCost) {
                    bestCost = cost;
                    best = { kind: 'shadow', headingDeg: Phaser.Math.Angle.WrapDegrees(heading), waypoint: point, arrivalFrames: cost, inCover: false };
                }
                break; // nearer sample on this heading is cheaper than a further one
            }
        }
        return best;
    }

    // B.2: a waypoint in the gas whose line to the threat is priced down by it.
    // The price is signalPath.gasTransmission one way (the energy an RWR hears;
    // an echo pays it twice, so the radar sees the square). A point qualifies when
    // the one-way price is at or below GAS_MAX_TRANSMISSION; the spine of each
    // band is sampled, because the spine is the thickest path and always inside
    // the capsule. Costed by flight time, weighted so a thicker shield beats a
    // slightly nearer thin one. Null when no band is reachable and shielding.
    gasRoute(self: CoverSelf, threat: CoverThreat): CoverPlan | null {
        const volumes = this.gas();
        if (volumes.length === 0) return null;
        const threatAt = this.threatPoint(self, threat);
        const here = gasTransmission(threatAt, self, volumes);
        if (here <= settings.GAS_MAX_TRANSMISSION) return this.holding(self, 'gas');

        let best: CoverPlan | null = null;
        let bestCost = Infinity;
        for (const volume of volumes) {
            const spine = volume.line;
            for (let i = 0; i <= settings.GAS_SPINE_SAMPLES; i++) {
                const t = i / settings.GAS_SPINE_SAMPLES;
                const point = { x: Phaser.Math.Linear(spine.x1, spine.x2, t), y: Phaser.Math.Linear(spine.y1, spine.y2, t) };
                const transmission = gasTransmission(threatAt, point, volumes);
                if (transmission > settings.GAS_MAX_TRANSMISSION || !this.inWorld(point)) continue;
                if (!this.corridorClear(self, point)) continue;
                const headingDeg = Phaser.Math.RadToDeg(Math.atan2(point.y - self.y, point.x - self.x));
                const distance = Phaser.Math.Distance.Between(self.x, self.y, point.x, point.y);
                const frames = this.frames(self, headingDeg, distance);
                const cost = frames * (1 + settings.GAS_THICKNESS_WEIGHT * transmission);
                if (cost >= bestCost) continue;
                bestCost = cost;
                // Out the far side: from the threat, through the spine point, past the rim.
                const awayRad = Math.atan2(point.y - threatAt.y, point.x - threatAt.x);
                const outPx = volume.radius + settings.GAS_EXIT_MARGIN_PX;
                best = {
                    kind: 'gas',
                    headingDeg: Phaser.Math.Angle.WrapDegrees(headingDeg),
                    waypoint: point,
                    arrivalFrames: frames,
                    inCover: false,
                    exit: { x: point.x + Math.cos(awayRad) * outPx, y: point.y + Math.sin(awayRad) * outPx },
                };
            }
        }
        return best;
    }

    // B.3: the heading that puts the threat on the wingline, but only where it
    // pays - inside clutter, where the search modes' Doppler notch (CfarDetector
    // .notchGain) takes a hull flying across the beam down with the clutter.
    // Clutter is anywhere the radar's own clutter map would hold a cell: within
    // the CFAR reference window of a rock, inside a gas band, or in a chaff
    // cloud of the pilot's own (`chaff`, positions the pilot has dropped). Null
    // outside clutter - in clear air the beam buys nothing against a search
    // radar - and null when terrain avoidance will not let the pilot fly the
    // beam. It must NOT be used against a lock: the notch is a search-mode
    // filter and a lock (STT) tracks a crossing hull regardless; there the cold
    // or beam-and-crank evade stays. The side is the one needing least turn.
    notchHeading(self: CoverSelf, threat: CoverThreat, chaff: readonly Vector2[] = []): CoverPlan | null {
        if (!this.inClutter(self, chaff)) return null;
        const threatAt = this.threatPoint(self, threat);
        const bearing = Phaser.Math.RadToDeg(Math.atan2(threatAt.y - self.y, threatAt.x - self.x));
        const left = Phaser.Math.Angle.WrapDegrees(bearing - 90);
        const right = Phaser.Math.Angle.WrapDegrees(bearing + 90);
        const turn = (heading: number): number => Math.abs(Phaser.Math.Angle.WrapDegrees(heading - self.headingDeg));
        const beam = turn(left) <= turn(right) ? left : right;
        const flown = this.clearHeading(self, beam);
        if (Math.abs(Phaser.Math.Angle.WrapDegrees(flown - beam)) > settings.NOTCH_MAX_DEVIATION_DEG) return null;
        return {
            kind: 'clutter',
            headingDeg: flown,
            waypoint: this.along(self, flown, settings.SAMPLE_REACH_PX[0]),
            arrivalFrames: 0,
            inCover: false,
        };
    }

    // Terrain avoidance: the heading to fly instead of `desiredDeg` so the hull
    // does not ram a rock. Returns `desiredDeg` itself when the corridor ahead
    // (hull clearance either side, a lookahead long enough to turn away at this
    // speed and turn rate) is clear, so it can wrap every steer. Otherwise the
    // nearest clear heading, alternating sides outward; if the whole circle is
    // blocked the one that runs furthest before a strike.
    clearHeading(self: CoverSelf, desiredDeg: number): number {
        if (this.terrain().length === 0) return desiredDeg;
        const lookahead = this.lookaheadPx(self);
        if (this.legClear(self, desiredDeg, lookahead)) return desiredDeg;
        for (let off = settings.HEADING_STEP_DEG; off <= 180; off += settings.HEADING_STEP_DEG) {
            const sides = [off, -off].sort((a, b) =>
                Math.abs(Phaser.Math.Angle.WrapDegrees(desiredDeg + a - self.headingDeg))
                - Math.abs(Phaser.Math.Angle.WrapDegrees(desiredDeg + b - self.headingDeg)));
            for (const side of sides) {
                const heading = desiredDeg + side;
                if (this.legClear(self, heading, lookahead)) return Phaser.Math.Angle.WrapDegrees(heading);
            }
        }
        let bestHeading = desiredDeg;
        let bestRun = -1;
        for (let off = 0; off < 360; off += settings.HEADING_STEP_DEG) {
            const run = this.freeRun(self, self.headingDeg + off, lookahead);
            if (run > bestRun) { bestRun = run; bestHeading = self.headingDeg + off; }
        }
        return Phaser.Math.Angle.WrapDegrees(bestHeading);
    }

    // ---- internals ----

    private terrain(): readonly Terrain[] {
        return this.source.terrainBodies?.() ?? [];
    }

    private gas(): GasVolume[] {
        return this.source.gasVolumes?.() ?? [];
    }

    private holding(self: CoverSelf, kind: CoverKind): CoverPlan {
        return { kind, headingDeg: self.headingDeg, waypoint: { x: self.x, y: self.y }, arrivalFrames: 0, inCover: true };
    }

    private along(from: Vector2, headingDeg: number, px: number): Vector2 {
        const rad = Phaser.Math.DegToRad(headingDeg);
        return { x: from.x + Math.cos(rad) * px, y: from.y + Math.sin(rad) * px };
    }

    private inWorld(p: Vector2): boolean {
        const world = this.source.world;
        if (!world) return true;
        const m = settings.WORLD_MARGIN_PX;
        return p.x >= m && p.y >= m && p.x <= world.width - m && p.y <= world.height - m;
    }

    // Frames to fly a leg: turn onto the heading (the hull keeps moving while it
    // turns), then the distance at its speed.
    private frames(self: CoverSelf, headingDeg: number, px: number): number {
        const turn = Math.abs(Phaser.Math.Angle.WrapDegrees(headingDeg - self.headingDeg));
        const turnFrames = self.turnRateDeg > 0 ? turn / self.turnRateDeg : 0;
        const speed = Math.max(self.speed, 1e-3);
        return turnFrames + px / speed;
    }

    // How far ahead a hull must look: the distance it covers while turning
    // through TURN_AWAY_DEG, plus the clearance.
    private lookaheadPx(self: CoverSelf): number {
        const turnFrames = self.turnRateDeg > 0 ? settings.TURN_AWAY_DEG / self.turnRateDeg : 0;
        return Phaser.Math.Clamp(
            self.speed * turnFrames + settings.CLEARANCE_PX,
            settings.MIN_LOOKAHEAD_PX,
            settings.MAX_LOOKAHEAD_PX,
        );
    }

    // The threat's line to `point` strikes a rock.
    private shadowed(point: Vector2, threatAt: Vector2): boolean {
        const bodies = this.terrain();
        return this.ray.isOccluded(threatAt, point, bodies as (Terrain & { active: boolean })[])
            && !bodies.some(body => body.active && body.body && this.ray.contains(body, point));
    }

    private legClear(self: Vector2, headingDeg: number, px: number): boolean {
        return this.corridorClear(self, this.along(self, headingDeg, px));
    }

    // The swept corridor from `a` to `b`: the centreline and two rays offset
    // CLEARANCE_PX to either side, each extended CLEARANCE_PX past the end. A
    // hull is not a point; a ray down its centre misses a rock it would clip with
    // a wingtip. A rock the pilot stands inside (the pad) is skipped.
    private corridorClear(a: Vector2, b: Vector2): boolean {
        return this.firstStrike(a, b) === Infinity;
    }

    private freeRun(self: Vector2, headingDeg: number, px: number): number {
        const run = this.firstStrike(self, this.along(self, headingDeg, px));
        return run === Infinity ? px : run;
    }

    // Distance along a->b to the first strike of any rock by the corridor, or
    // Infinity when clear.
    private firstStrike(a: Vector2, b: Vector2): number {
        const bodies = this.terrain();
        if (bodies.length === 0) return Infinity;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const length = Math.hypot(dx, dy) || 1;
        const ux = dx / length;
        const uy = dy / length;
        const clearance = settings.CLEARANCE_PX;
        const endX = b.x + ux * clearance;
        const endY = b.y + uy * clearance;
        let nearest = Infinity;
        for (const body of bodies) {
            if (!body.active || !body.body) continue;
            if (!this.nearSegment(body, a.x, a.y, endX, endY, clearance)) continue;
            if (this.ray.contains(body, a)) continue;
            for (const side of [0, -clearance, clearance]) {
                const ox = -uy * side;
                const oy = ux * side;
                const line = new Phaser.Geom.Line(a.x + ox, a.y + oy, endX + ox, endY + oy);
                const hit = this.ray.nearestPartHit(line, body);
                if (hit) nearest = Math.min(nearest, Phaser.Math.Distance.Between(a.x, a.y, hit.point.x, hit.point.y));
            }
        }
        return nearest;
    }

    // Broad phase: the body's bounds, grown by `pad`, against the segment's box.
    private nearSegment(body: Terrain, x1: number, y1: number, x2: number, y2: number, pad: number): boolean {
        const bounds = (body.body as MatterJS.BodyType | null)?.bounds;
        if (!bounds) return true;
        return !(Math.max(x1, x2) + pad < bounds.min.x || Math.min(x1, x2) - pad > bounds.max.x
            || Math.max(y1, y2) + pad < bounds.min.y || Math.min(y1, y2) - pad > bounds.max.y);
    }

    // Is the pilot where its own radar would log clutter? Within the CFAR
    // reference window of a rock, inside a gas capsule, or in one of its own
    // chaff clouds. The window is the detector's: the notch is switched in by the
    // clutter map around the echo, and a hull inside that window is notched.
    private inClutter(self: Vector2, chaff: readonly Vector2[]): boolean {
        const reachPx = (Math.floor(CFAR_REFERENCE_CELLS / 2) + 1) * CLUTTER_CELL_PX;
        for (const body of this.terrain()) {
            if (!body.active || !body.body) continue;
            const bounds = (body.body as MatterJS.BodyType).bounds;
            if (!bounds) continue;
            if (self.x >= bounds.min.x - reachPx && self.x <= bounds.max.x + reachPx
                && self.y >= bounds.min.y - reachPx && self.y <= bounds.max.y + reachPx) return true;
        }
        for (const volume of this.gas()) {
            if (this.distanceToSpine(self, volume) <= volume.radius) return true;
        }
        return chaff.some(c => Phaser.Math.Distance.Between(self.x, self.y, c.x, c.y) <= settings.CHAFF_CLUTTER_PX);
    }

    private distanceToSpine(p: Vector2, volume: GasVolume): number {
        const { x1, y1, x2, y2 } = volume.line;
        const ex = x2 - x1;
        const ey = y2 - y1;
        const lenSq = ex * ex + ey * ey || 1;
        const t = Phaser.Math.Clamp(((p.x - x1) * ex + (p.y - y1) * ey) / lenSq, 0, 1);
        return Phaser.Math.Distance.Between(p.x, p.y, x1 + ex * t, y1 + ey * t);
    }
}
