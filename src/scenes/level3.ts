import Phaser from "phaser";
import CampaignLevel, { PAD_POSITION, STATION_POSITION } from "./campaignLevel";
import { Target } from "../entities/ship";
import { targetShipSettings } from "../settings";
import { RadioLineKey } from "../audio/radioNet";
import { Vector2 } from "../types";
import { FlightDatalink } from "../radar/systems/modules/flightDatalink";

// Mule 2-3 comes through the middle of the band, heading for the pad. It is a
// hauler with a dead transponder: to every sensor it is a bogey, exactly like
// what follows it.
const MULE_ALONG_PX = 1650;
const MULE_SPEED = 0.13;
const MULE_LANDING: Vector2 = { x: PAD_POSITION.x - 100, y: PAD_POSITION.y + 30 };
// It comes out this long after the player is off the pad.
const MULE_DELAY_MS = 20000;

// The raid: two cruisers in separate lanes, far enough apart along the band that
// neither has the other in its cone, a little deeper in the gas than Mule —
// they are chasing him. They enter the band once he has a lead on them: the
// gas soaks up their radar as well as Disco's, so from the far side of it
// they cannot hold him, and he comes out with the length of the band between
// them. (Much less, and they shoot him down inside it, before the dish has
// a picture or the player a chance.) If he is held up, they come anyway.
// Separate ingress corridors keep the two approaches on opposite sides
// of the Mule. The second raider can take a wider flank.
const RAID_OFFSETS = [[-260, -170], [280, 440]];
const RAID_DEPTH_PX = 120;
// Give the Mule a head start even on veteran. The deadline only
// overrides distance if the Mule is held up. The stagger is measured
// from the actual first launch, so a late lead never compresses the pair.
const RAID_TIMING = {
    rookie:  { leadPx: 680, latestMs: 110000, staggerMs: 85000 },
    regular: { leadPx: 600, latestMs: 100000, staggerMs: 55000 },
    veteran: { leadPx: 550, latestMs:  90000, staggerMs: 22000 },
};
// One goes for the pad, one for the dish. Their route ends short of the
// target: a raider over the target is the loss, not one parked on it.
const RAID_TARGETS: Vector2[] = [
    { x: PAD_POSITION.x, y: PAD_POSITION.y - 120 },
    { x: STATION_POSITION.x - 250, y: STATION_POSITION.y },
];
// Any raider this close to the pad or the dish has reached it.
const RAID_TARGET_RADIUS_PX = 260;

// Weather: before the raid the band slides back off the pad, so whatever comes out
// of it has further to come in the open.
const GAS_DRIFT_PX_PER_S = 0.6;
const GAS_DRIFT_LIMIT_PX = 120;

// The trickster: for this long raider 1 puts a participant on the raid's net that
// is not there, this far abeam of itself - outside the dish's resolution of the
// pair, close enough to be believed.
const TRICK_MS = 12000;
const TRICK_OFFSET_PX = 220;

// Campaign — Level 3, "Backdoor". The picket line behind the gas has gone
// dark; the player holds a CAP between the gas and the pad. First out of the
// cloud is Mule 2-3, the straggler, transponder dead — a bogey until the
// player looks. Behind him come two raiders, declared hostile by Disco the
// moment the dish holds them. Neither may reach the pad or the dish, and the
// hauler has to make it down.
export default class Level3 extends CampaignLevel {
    private mule?: Target;
    private raiders: Target[] = [];
    private muleSpawnAt?: number;
    private muleStart?: Vector2;
    private raidDueAt?: number;
    private muleSeen = false;
    private readonly raidSeen = new Set<number>();
    // The raiders' common net, and how many of the raid have been launched.
    private raidNet?: FlightDatalink;
    private raidersLaunched = 0;
    // The trickster's lie: not yet told, on the air until this time, or over.
    private trickUntil?: number;
    private trickExposed = false;

    constructor() {
        super('Level3');
    }

    protected levelTitle(): string {
        return 'LEVEL 3 — BACKDOOR';
    }

    protected briefingMessage(): string {
        return 'LEVEL 3 — BACKDOOR. The picket line behind the gas has gone dark. Hold between the gas and the pad. Mule 2-3 is overdue with a dead transponder — whatever comes out of the gas is a bogey until you have eyes on it. Nothing hostile reaches the pad or the dish, and Mule 2-3 has to make it down.';
    }

    protected buildMission(): void {
        this.mule = undefined;
        this.raiders = [];
        this.muleSpawnAt = undefined;
        this.muleStart = undefined;
        this.raidDueAt = undefined;
        this.muleSeen = false;
        this.raidSeen.clear();
        this.raidNet = undefined;
        this.raidersLaunched = 0;
        this.trickUntil = undefined;
        this.trickExposed = false;
        // Leave the Mule's path down the middle clear. Each flank has
        // a rock for breaking a lock before turning back toward the raid.
        this.placeCover({ x: 980, y: 2450 }, 65);
        this.placeCover({ x: 1790, y: 2380 }, 75);
    }

    protected missionStatus(): string {
        if (!this.mule) return 'TASKING — HOLD BETWEEN THE GAS AND THE PAD';
        const splashed = this.raiders.filter(r => !r.active).length;
        const mule = this.landed.has(this.mule.id) ? 'DOWN' : this.identified.has(this.mule.id) ? 'IDENTIFIED' : 'BOGEY';
        const raid = this.raiders.length > 0 ? `   RAIDERS SPLASHED ${splashed}/${RAID_TARGETS.length}` : '';
        return `TASKING — MULE 2-3: ${mule}${raid}`;
    }

    protected openingTransmissions(): RadioLineKey[] {
        return ['l3-brief-1', 'l3-brief-2', 'l3-checkin'];
    }

    protected onAirborne(): void {
        this.radio?.say('l3-airborne', 'l3-tasking', 'l3-gas');
        this.recedeGas(GAS_DRIFT_PX_PER_S, GAS_DRIFT_LIMIT_PX);
        this.muleSpawnAt = this.time.now + MULE_DELAY_MS;
    }

    protected onFriendlyIdentified(ship: Target): void {
        if (ship !== this.mule) return;
        this.radio?.say('l3-mule23-1', 'l3-vid-mule', 'l3-mule23-2');
    }

    protected onFriendlyLost(): void {
        this.failMission('MULE 2-3 LOST', 'l3-fail-lost');
    }

    protected onFriendlyLanded(): void {
        this.radio?.say('l3-mule-landed');
        this.checkComplete();
    }

    protected onHostileDestroyed(): void {
        const left = this.raiders.filter(r => r.active).length;
        this.radio?.say('splash', left > 0 ? 'l3-one-left' : 'splash-ack');
        this.checkComplete();
    }

    private checkComplete(): void {
        if (!this.mule || !this.landed.has(this.mule.id)) return;
        if (this.raidersLaunched < RAID_TARGETS.length || this.raiders.some(r => r.active)) return;
        this.completeMission('THE DOOR HELD', 'l3-complete', 'l3-complete-2');
    }

    protected updateMission(): void {
        const now = this.time.now;

        if (!this.mule && this.muleSpawnAt !== undefined && now >= this.muleSpawnAt) {
            this.spawnMule();
            this.raidDueAt = now + RAID_TIMING[this.difficulty].latestMs;
        }
        if (this.raidersLaunched === 0 && this.raidDueAt !== undefined && this.raidIsDue(now)) {
            this.launchRaider(0);
            this.raidDueAt = now + RAID_TIMING[this.difficulty].staggerMs;
        } else if (this.raidersLaunched === 1 && this.raidDueAt !== undefined && now >= this.raidDueAt) {
            this.launchRaider(1);
            this.raidDueAt = undefined;
        }

        // Pop-ups: Disco calls what the dish can hold, when it can hold it —
        // unless the player has already put eyes on it.
        if (this.mule && !this.muleSeen && this.stationTracks(this.mule)) {
            this.muleSeen = true;
            if (!this.identified.has(this.mule.id)) {
                this.showCommsHud('DISCO — POP-UP, SINGLE, NO SQUAWK — BOGEY. VID, DO NOT ENGAGE');
                this.radio?.say('l3-popup-mule');
            }
        }
        // Launch spacing and detection spacing differ. Announce each new
        // track once, even if the dish later loses and reacquires it.
        const held = this.raiders.filter(r => r.active && this.stationTracks(r));
        const first = this.raidSeen.size === 0;
        const fresh = held.filter(r => !this.raidSeen.has(r.id));
        for (const r of fresh) {
            this.raidSeen.add(r.id);
            this.declaredHostile.add(r.id);
        }
        if (fresh.length) {
            const call = fresh.length === 2 ? 'TWO CONTACTS' : first ? 'SINGLE' : 'NEW CONTACT';
            this.showCommsHud(`DISCO — ${call} — HOSTILE. CLEARED HOT`);
            if (fresh.length === 2) this.radio?.say('l3-popup-raid');
            if (first) {
                this.radio?.say('l3-condition-red');
                if (this.raidNet) this.station?.interceptNet(this.raidNet);
            }
        }
        this.runTrick(now, held.length);

        for (const ship of this.raiders) {
            if (!ship.active || !ship.body) continue;
            const overPad = Phaser.Math.Distance.Between(ship.x, ship.y, PAD_POSITION.x, PAD_POSITION.y) <= RAID_TARGET_RADIUS_PX;
            const overDish = Phaser.Math.Distance.Between(ship.x, ship.y, STATION_POSITION.x, STATION_POSITION.y) <= RAID_TARGET_RADIUS_PX;
            if (overPad || overDish) {
                this.failMission(`RAIDERS REACHED ${overPad ? 'THE PAD' : 'THE DISH'}`, 'l3-fail-raid');
                return;
            }
        }
    }

    // The Compact's trick (F.2): one lie, told once. Only when the pair has nothing
    // to lose by it: both flying and armed, the player already hunting them (one of
    // them hears its radar), and Disco reading the net. The story event is here;
    // the lie itself lives on the net, where only an eavesdropper sees it.
    private runTrick(now: number, held: number): void {
        if (this.trickUntil !== undefined) {
            if (now < this.trickUntil || this.trickExposed) return;
            this.trickExposed = true;
            this.radio?.say('l3-trick-over');
            return;
        }
        const lead = this.raiders[0];
        if (!this.raidNet || held < RAID_TARGETS.length || !lead) return;
        const key = String(this.player?.id);
        const armed = (ship: Target) => ship.active && ship.body
            && ship.radar.getWeaponLoad('VIM-220') + ship.radar.getWeaponLoad('VIM-177') > 0;
        if (!this.raiders.every(armed)) return;
        if (!this.raiders.some(r => r.radar.rwrReceiver.getRwrSources().includes(key))) return;

        const abeam = Phaser.Math.DegToRad(lead.angle + 90);
        this.trickUntil = now + TRICK_MS;
        this.raidNet.startDeception(
            lead.id, { x: Math.cos(abeam) * TRICK_OFFSET_PX, y: Math.sin(abeam) * TRICK_OFFSET_PX }, this.trickUntil,
        );
        this.showCommsHud('DISCO — THEIR NET SHOWS THREE. I HOLD TWO. TRUST THE ECHO');
        this.radio?.say('l3-trick');
    }

    private raidIsDue(now: number): boolean {
        if (now >= (this.raidDueAt ?? Infinity)) return true;
        const mule = this.mule;
        if (!mule?.active || !mule.body || !this.muleStart) return true;
        return Phaser.Math.Distance.Between(mule.x, mule.y, this.muleStart.x, this.muleStart.y) >= RAID_TIMING[this.difficulty].leadPx;
    }

    private spawnMule(): void {
        const inward = this.shadowNormal();
        const start = this.spinePoint(MULE_ALONG_PX, 0);
        this.muleStart = start;
        const exit = this.spinePoint(MULE_ALONG_PX, -300);
        this.mule = this.addFriendly(this.add.target({
            x: start.x,
            y: start.y,
            direction: Phaser.Math.RadToDeg(Math.atan2(-inward.y, -inward.x)),
            speed: MULE_SPEED,
            type: 'cargo',
            side: 'friendly',
            route: [exit, MULE_LANDING],
        }), 'MULE 2-3', MULE_LANDING);
    }

    private launchRaider(i: number): void {
        const destination = RAID_TARGETS[i];
        const [min, max] = RAID_OFFSETS[i];
        const along = MULE_ALONG_PX + this.layout.between(min, max);
        // Rookie gets a deliberate lead pilot who holds his track and
        // leaves his jammer off. The flanker keeps its usual doctrine.
        const rookieLead = i === 0 && this.difficulty === 'rookie';
        const ship = this.spawnRaider(along, RAID_DEPTH_PX, destination, rookieLead ? 'grinder' : undefined);
        // At full commit range the first TWS shot often arrives before
        // the player can respond. Teach the lock warning on the lead;
        // the second ship still carries fire-and-forget rounds.
        if (i === 0 && this.difficulty === 'regular') {
            ship.radar.setLoadout({
                'VIM-177': { ...targetShipSettings.LOADOUT['VIM-177'], active: true },
                'VIM-220': { load: 0, active: false },
            });
        }
        this.setCallsign(ship, `RAIDER ${i + 1}`);
        this.raiders.push(ship);
        this.raidersLaunched++;
        this.raidNet = this.linkElement([ship], this.raidNet);
    }
}
