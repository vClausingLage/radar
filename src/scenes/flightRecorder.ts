import Phaser from 'phaser';
import { Target, type PlayerShip } from '../entities/ship';
import type { Missile } from '../entities/missiles';
import { MISSILE_SPAWNED_EVENT } from '../entities/missileFactory';
import type { FlightStats } from './flightReport';

// The flight recorder: counts, never decides. Every number is read off the
// module that already owns it - the Fox call off the player's radar emitter,
// the chaff off the ship's magazine, the jammer off its HUD status, "heard"
// off the AI's own RWR - so the report cannot disagree with what the sim did.

// A hostile radar that goes quiet for this long and then paints the player
// again is a new hearing; a set whose beam merely comes round again (the RWR
// contact outlives a sweep by RWR_CONTACT_TTL_MS) is the same one.
const HEARD_EPISODE_GAP_MS = 5000;
// A hull that vanished is the player's kill when one of the player's rounds
// ended this close to where it last was, this recently.
const KILL_ATTRIBUTION_PX = 160;
const KILL_ATTRIBUTION_MS = 800;
// A track is on a hull when one lies this close to it. Track positions are the
// centroid of scattered hits, so the margin is a hull's length, not a point.
const GHOST_MATCH_PX = 160;

// An enemy round that came this close to the player's position and ended without
// taking the ship is a near miss; one that ended this recently when the ship was
// lost is the one that did it.
const NEAR_MISS_PX = 60;
const FATAL_ROUND_MS = 200;

type Spot = { x: number; y: number };

export class FlightRecorder {
    private readonly startedAt: number;
    private readonly startingDecoys: number;
    private lastDecoys: number;

    private shotsFired = 0;
    private hostileKills = 0;
    private fratricides = 0;
    private ghostShots = 0;
    private jamBursts = 0;
    private timesHeard = 0;

    private jammerWasActive = false;
    // When each listener last had the player on its RWR (scene ms), and whether
    // it has now. A listener that is gone keeps its entry: harmless.
    private lastHeardAt = new Map<Target, number>();
    private hearingNow = new Set<Target>();
    // Every AI hull seen, with where it was last frame: a hull that is no
    // longer active has been destroyed, and the spot says by what.
    private seen = new Map<Target, Spot>();
    private flying = new Map<Missile, Spot>();
    // Closest the player's ship has been to each enemy round in flight.
    private incoming = new Map<Missile, number>();
    private closePasses: number[] = [];
    private ended: { x: number; y: number; at: number }[] = [];

    private readonly onFired = (_type: unknown, aim: unknown) => this.recordShot((aim as { x: number; y: number } | null) ?? null);
    private readonly onSpawned = (missile: Missile) => this.followMissile(missile);

    constructor(private readonly scene: Phaser.Scene, private readonly player: PlayerShip) {
        this.startedAt = scene.time.now;
        this.startingDecoys = player.getRemainingDecoys();
        this.lastDecoys = this.startingDecoys;
        player.radar.eventEmitter.on('missile-fired', this.onFired);
        scene.events.on(MISSILE_SPAWNED_EVENT, this.onSpawned);
    }

    // Listeners come off at shutdown: the scene's bus outlives a restart.
    destroy(): void {
        this.player.radar.eventEmitter.off('missile-fired', this.onFired);
        this.scene.events.off(MISSILE_SPAWNED_EVENT, this.onSpawned);
    }

    // Once per frame, after the radar ticks, with the scene's live AI hulls.
    update(targets: readonly Target[]): void {
        const now = this.scene.time.now;
        if (this.player.active && this.player.body) {
            this.lastDecoys = this.player.getRemainingDecoys();
            // The jammer's HUD label is the only public trace of a burst; the
            // edge from "not transmitting" to "XMIT n s" is one activation.
            const jamming = /^XMIT \d/.test(this.player.radar.getJammerHudStatus().label);
            if (jamming && !this.jammerWasActive) this.jamBursts++;
            this.jammerWasActive = jamming;
        }
        this.measureIncoming();
        this.listenForHeard(targets, now);
        this.settleKills(targets, now);
    }

    // The AI listens to the player the way the player's RWR listens to it:
    // a contact on an AI set keyed by the player's id is "you were heard".
    private listenForHeard(targets: readonly Target[], now: number): void {
        const key = String(this.player.id);
        for (const target of targets) {
            if (!target.active || target.side !== 'hostile') continue;
            const heard = target.radar.rwrReceiver.getRwrSources().includes(key);
            if (heard) {
                const last = this.lastHeardAt.get(target);
                if (!this.hearingNow.has(target) && (last === undefined || now - last > HEARD_EPISODE_GAP_MS)) {
                    this.timesHeard++;
                }
                this.hearingNow.add(target);
                this.lastHeardAt.set(target, now);
            } else {
                this.hearingNow.delete(target);
            }
        }
    }

    private followMissile(missile: Missile): void {
        if (missile.owner instanceof Target && missile.owner.side === 'hostile') this.watchIncoming(missile);
        if (missile.owner !== this.player) return;
        this.flying.set(missile, { x: missile.x, y: missile.y });
        missile.once(Phaser.GameObjects.Events.DESTROY, () => {
            const spot = this.flying.get(missile) ?? { x: missile.x, y: missile.y };
            this.flying.delete(missile);
            // Where it was last frame is the best record of where it struck:
            // the hull it hit was within a frame's travel of it.
            this.ended.push({ ...spot, at: this.scene.time.now });
        });
    }

    private watchIncoming(missile: Missile): void {
        this.incoming.set(missile, Infinity);
        missile.once(Phaser.GameObjects.Events.DESTROY, () => {
            if ((this.incoming.get(missile) ?? Infinity) <= NEAR_MISS_PX) this.closePasses.push(this.scene.time.now);
            this.incoming.delete(missile);
        });
    }

    // Rounds that came close and did not kill: the fatal one is no miss.
    private nearMisses(): number {
        const now = this.scene.time.now;
        const lost = !this.player.active;
        return this.closePasses.filter(at => !lost || now - at > FATAL_ROUND_MS).length;
    }

    private measureIncoming(): void {
        if (!this.player.active) return;
        for (const [missile, closest] of this.incoming) {
            if (!missile.active) continue;
            this.incoming.set(missile, Math.min(closest, Phaser.Math.Distance.Between(missile.x, missile.y, this.player.x, this.player.y)));
        }
    }

    private settleKills(targets: readonly Target[], now: number): void {
        for (const [missile, spot] of this.flying) {
            if (missile.active) { spot.x = missile.x; spot.y = missile.y; }
        }
        for (const target of targets) {
            if (target.active && target.body) this.seen.set(target, { x: target.x, y: target.y });
        }
        for (const [target, spot] of this.seen) {
            if (target.active && target.body) { spot.x = target.x; spot.y = target.y; continue; }
            this.seen.delete(target);
            this.hearingNow.delete(target);
            const strike = this.ended.find(e =>
                now - e.at <= KILL_ATTRIBUTION_MS
                && Phaser.Math.Distance.Between(e.x, e.y, spot.x, spot.y) <= KILL_ATTRIBUTION_PX);
            if (!strike) continue;
            if (target.side === 'friendly') this.fratricides++;
            else this.hostileKills++;
        }
        this.ended = this.ended.filter(e => now - e.at <= KILL_ATTRIBUTION_MS);
    }

    // A round left the rail on the player's trigger. If it went out on a track
    // with no hull under it, it was a shot at a ghost. The launch itself says
    // which track, so a TWS shot the radar picked counts like a designated one;
    // a round that rode no track (a VIM-90, a route shot) cannot be one.
    private recordShot(aim: { x: number; y: number } | null): void {
        this.shotsFired++;
        if (!aim) return;
        const onAHull = [...this.seen.keys()].some(ship =>
            ship.active && Phaser.Math.Distance.Between(ship.x, ship.y, aim.x, aim.y) <= GHOST_MATCH_PX);
        if (!onAHull) this.ghostShots++;
    }

    stats(): FlightStats {
        return {
            elapsedMs: this.scene.time.now - this.startedAt,
            shotsFired: this.shotsFired,
            hostileKills: this.hostileKills,
            chaffDropped: this.startingDecoys - this.lastDecoys,
            jamBursts: this.jamBursts,
            timesHeard: this.timesHeard,
            nearMisses: this.nearMisses(),
            fratricides: this.fratricides,
            ghostShots: this.ghostShots,
        };
    }
}

