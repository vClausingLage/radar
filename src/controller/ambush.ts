import type { Radar } from '../radar/systems/radar';

// The stalker's ambush (decision_tree.md): from cover, in EMCON, it pops the
// transmitter in TWS for about two sweeps (a TWS leg is 45 frames; the track
// needs two paints and a few frames to settle). A pop that finds nothing in
// reach goes back dark and tries again, until the budget below is spent. This
// owns the wait / pop cycle and the look budget; the controller owns where the
// ship waits, how long, and whether an ambush is possible at all.
const AMBUSH_POP_MS = 2400;
const AMBUSH_MAX_POPS = 4;
const AMBUSH_COOLDOWN_MS = 30000;         // after a spent budget or a wait given up, no new ambush for this long
// A stalker on patrol listens too: transmitter off, a two-sweep look every so
// often, so it finds a target without announcing itself between looks.
const STALKER_PATROL_LISTEN_MS = 20000;

export class Ambush {
    private phase: 'wait' | 'pop' = 'wait';
    private since = 0;
    private pops = 0;
    private cooldownUntil = 0;
    private nextPatrolPopAt = 0;
    private patrolPopUntil = 0;

    constructor(private readonly radar: Radar | null, private readonly jittered: (ms: number) => number) {}

    begin(now: number): void {
        this.phase = 'wait';
        this.since = now;
        this.pops = 0;
    }

    coolingDown(now: number): boolean {
        return now < this.cooldownUntil;
    }

    // The look budget is not yet spent.
    hasLooks(): boolean {
        return this.pops < AMBUSH_MAX_POPS;
    }

    // The wait is off: too long, or found.
    giveUp(now: number): void {
        this.cooldownUntil = now + AMBUSH_COOLDOWN_MS;
    }

    // Nothing to look at yet: stay dark, and let the wait count from the next look.
    waitDark(): void {
        if (this.phase === 'pop') return;
        if (this.radar?.getMode() !== 'emcon') this.radar?.enterEmcon();
    }

    looking(): boolean {
        return this.phase === 'pop';
    }

    // One frame of the wait / pop cycle: dark for darkMs, then TWS for the pop.
    step(now: number, darkMs: number): void {
        if (this.phase === 'wait') {
            if (this.radar?.getMode() !== 'emcon') this.radar?.enterEmcon();
            if (now - this.since >= darkMs) { this.phase = 'pop'; this.since = now; }
            return;
        }
        if (this.radar?.getMode() !== 'tws') this.radar?.enterTws();
        if (now - this.since < AMBUSH_POP_MS) return;
        this.pops++;
        this.phase = 'wait';
        this.since = now;
        if (this.pops >= AMBUSH_MAX_POPS) this.cooldownUntil = now + AMBUSH_COOLDOWN_MS;
    }

    // Patrol while listening: dark except for a two-sweep look now and then.
    patrolListening(now: number): void {
        if (this.nextPatrolPopAt === 0) this.nextPatrolPopAt = now + this.jittered(STALKER_PATROL_LISTEN_MS);
        if (now >= this.nextPatrolPopAt) {
            this.patrolPopUntil = now + AMBUSH_POP_MS;
            this.nextPatrolPopAt = now + this.jittered(STALKER_PATROL_LISTEN_MS);
        }
        if (now < this.patrolPopUntil) {
            if (this.radar?.getMode() !== 'rws') this.radar?.enterRws();
        } else if (this.radar?.getMode() !== 'emcon') {
            this.radar?.enterEmcon();
        }
    }
}
