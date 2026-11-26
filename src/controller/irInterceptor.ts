import Phaser from 'phaser';
import type { Radar } from '../radar/systems/radar';
import { IR_SEEKER_GIMBAL_DEG, IRST_FIELD_OF_REGARD_DEG } from '../radar/data/radarGameSettings';

// The silent hunter's sensor discipline (docs/improvement-ideas D.2). A hull
// with an IRST and a VIM-90 aboard searches, locks and shoots without the
// transmitter ever radiating: the target's RWR hears no search strobe and no
// lock warning, the round simply arrives. This class owns what that hunter does
// with the IRST head; the controller still owns the state machine and the
// flying. It never touches the radar's transmitter modes except to go dark.
//
// What a passive head gives: bearings, no range. So the approach is a pursuit
// by bearing (nose on the contact, which also keeps it inside the seeker's
// gimbal), and the shot gate mirrors FireControl.fireVim90's cues: an IRST
// lock held, and its bearing within IR_SEEKER_GIMBAL_DEG of the nose. Whether
// the seeker finds enough heat is the seeker's call at the rail, so a refused
// shot is retried at SHOT_RETRY_MS, not every frame.

// A silent hunter that has seen nothing for this long (the target is cold, or
// behind gas, or out of the head's reach) falls back to the radar doctrine for
// FALLBACK_MS rather than patrolling blind, then tries the head again.
const BLIND_MS = 30000;
const FALLBACK_MS = 20000;
const SHOT_RETRY_MS = 300;

export class IrInterceptor {
    private blindSince = 0;
    private fallbackUntil = 0;
    private nextShotTryAt = 0;

    constructor(private readonly radar: Radar | null, private readonly now: () => number) {}

    // An interceptor: a head fitted and a heat round on the rail.
    equipped(): boolean {
        return !!this.radar?.getIrst() && this.radar.getWeaponLoad('VIM-90') > 0;
    }

    // Flying the silent doctrine this frame (equipped and not in a fallback).
    active(): boolean {
        return this.equipped() && this.now() >= this.fallbackUntil;
    }

    // Does the head hold anything: a lock, or a live search contact?
    holding(): boolean {
        const irst = this.radar?.getIrst();
        if (!irst) return false;
        return irst.isLocked() || irst.getContacts().some(c => c.missedScans === 0);
    }

    // Keep the head on the scope and the transmitter off. Called every frame the
    // doctrine is active; also tracks how long the head has seen nothing.
    keepSilent(): void {
        const radar = this.radar;
        if (!radar) return;
        const now = this.now();
        if (radar.getMode() !== 'irst') radar.enterIrst();
        if (this.holding() || this.blindSince === 0) {
            this.blindSince = this.holding() ? 0 : now;
            return;
        }
        if (now - this.blindSince >= BLIND_MS) {
            this.fallbackUntil = now + FALLBACK_MS;
            this.blindSince = 0;
        }
    }

    // The bearing to fly: the lock if there is one, else the contact nearest the
    // nose. Null with nothing held. Takes the lock once a contact is inside the
    // head's field of regard.
    bearingToFly(noseDeg: number): number | null {
        const radar = this.radar;
        const irst = radar?.getIrst();
        if (!radar || !irst) return null;
        const lock = irst.getLock();
        if (lock) return lock.bearingDeg;
        let best: number | null = null;
        let bestOff = Infinity;
        for (const c of irst.getContacts()) {
            if (c.missedScans > 0) continue;
            const off = Math.abs(Phaser.Math.Angle.WrapDegrees(c.bearingDeg - noseDeg));
            if (off < bestOff) { best = c.bearingDeg; bestOff = off; }
        }
        if (best !== null && bestOff <= IRST_FIELD_OF_REGARD_DEG / 2) radar.lockIrst();
        return best;
    }

    // The VIM-90 shot gate: lock held, and its line of sight inside the seeker's
    // gimbal. Pulls the trigger (at most every SHOT_RETRY_MS) when open and
    // returns whether a round left the rail.
    tryShoot(noseDeg: number): boolean {
        const radar = this.radar;
        const lock = radar?.getIrst()?.getLock();
        if (!radar || !lock) return false;
        if (Math.abs(Phaser.Math.Angle.WrapDegrees(lock.bearingDeg - noseDeg)) > IR_SEEKER_GIMBAL_DEG) return false;
        const now = this.now();
        if (now < this.nextShotTryAt) return false;
        this.nextShotTryAt = now + SHOT_RETRY_MS;
        radar.selectWeapon('VIM-90');
        return radar.shoot();
    }
}
