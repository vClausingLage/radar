import type { EmitterKind } from '../radar/systems/modules/rwr';
import type { RwrResponse } from './pilot';

// What a pilot does with half a picture: a bearing off the RWR and no range
// (decision_tree.md, "Heard, not held"). The controller owns the steering and
// the radar; this owns the plan and how long the pilot's patience lasts.
//
//   cross  the gambler turns across the bearing with the transmitter off and
//          flies a baseline, so a second bearing crosses the first (a range)
//   hold   the grinder stops where it heard the radar and lets it come: an RWR
//          hears a radar (range^2) well beyond where that radar's echo off us
//          can be tracked (range^4), so standing still out there is free
//   look   a holder's two-sweep look down the bearing
//   hunt   fly down the bearing (the hunter from the first moment, the others
//          once their plan has run out or been overtaken)
export type HuntPhase = 'cross' | 'hold' | 'look' | 'hunt';

const CROSS_MAX_MS = 45000;
// A baseline needs bearings: an emitter silent this long gives none.
const CROSS_SILENT_MS = 10000;
const HOLD_MS = 45000;
const HOLD_DARK_MS = 12000;
const HOLD_LOOK_MS = 2400;         // two RWS sweep legs and a little, as an ambush's pop
// A plan that has run out is not started again on the same fight: a pilot that
// dropped to HUNT from a flickering track would otherwise stop and wait afresh.
const REPEAT_AFTER_MS = 60000;
// A plan broken off for longer than this (a track, a lock) is over, not paused.
const RESUME_WITHIN_MS = 10000;

export class BearingHunt {
    private startedAt: number | null = null;
    private askedAt = -Infinity;
    private doneAt = -Infinity;
    private patienceMs = HOLD_MS;

    constructor(private readonly response: RwrResponse, private readonly jittered: (ms: number) => number) {}

    phase(now: number, heard: {
        kind: EmitterKind;
        // Our own sweep interval on it says it has narrowed its scan onto us.
        tracked: boolean;
        heardAt: number;
        hasFix: boolean;
        // Free to choose its own plan: a lone ship with no route to fly.
        free: boolean;
    }): HuntPhase {
        if (this.response !== 'cross' && this.response !== 'hold') return 'hunt';
        // A transport's set is no threat to wait for; and a radar that already
        // has us on its track-while-scan cannot be hidden from by listening.
        if (!heard.free || heard.kind === 'transport') return 'hunt';
        if (now - this.askedAt > RESUME_WITHIN_MS) this.startedAt = null;
        this.askedAt = now;
        if (heard.tracked) return this.finish(now);
        if (this.startedAt === null) {
            if (now - this.doneAt < REPEAT_AFTER_MS) return 'hunt';
            this.startedAt = now;
            this.patienceMs = this.jittered(HOLD_MS);
        }
        const elapsed = now - this.startedAt;
        if (this.response === 'cross') {
            const over = heard.hasFix || elapsed > CROSS_MAX_MS || now - heard.heardAt > CROSS_SILENT_MS;
            return over ? this.finish(now) : 'cross';
        }
        if (elapsed > this.patienceMs) return this.finish(now);
        return elapsed % (HOLD_DARK_MS + HOLD_LOOK_MS) < HOLD_DARK_MS ? 'hold' : 'look';
    }

    private finish(now: number): HuntPhase {
        this.startedAt = null;
        this.doneAt = now;
        return 'hunt';
    }
}
