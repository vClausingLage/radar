import { EngineeringEvent, RadarEventEmitter } from '../systems/game/radarEventEmitter';
import { ENGINEERING_LOG_MAX_EVENTS, ENGINEERING_LOG_WINDOW_MS } from './radarGameSettings';

// The last minute of a radar's narration: what the receiver, tracker, antenna
// and jammer decided, in the numbers they decided on. Two readers share it:
// the engineering console (the last few lines, live) and the post-mortem at a
// verdict (everything in the final 60 s: why each shot lived or died).
//
// Constructing one subscribes to the radar's 'engineering' event, and a
// subscription is what makes the radar build the lines at all — so only the
// player's radar owns one by default (Radar.setRadarRenderer); an AI radar
// has no listener and its signal path never formats a string. The log is
// bounded twice over, by age (ENGINEERING_LOG_WINDOW_MS, measured from the
// newest event) and by count (ENGINEERING_LOG_MAX_EVENTS), so it can listen
// for a whole sortie without growing.
export class EngineeringLog {
    private events: EngineeringEvent[] = [];
    private readonly onEvent = (event: unknown): void => this.push(event as EngineeringEvent);

    constructor(private readonly emitter: RadarEventEmitter) {
        emitter.on('engineering', this.onEvent);
    }

    // Everything logged at or after `sinceMs` (scene time), oldest first. The
    // verdict panel asks `eventsSince(now - 60000)`; a request reaching further
    // back than the window simply gets the whole window.
    eventsSince(sinceMs: number): EngineeringEvent[] {
        let first = 0;
        while (first < this.events.length && this.events[first].at < sinceMs) first++;
        return this.events.slice(first);
    }

    // The newest `count` events, oldest first: the console's live view.
    recent(count: number): EngineeringEvent[] {
        return this.events.slice(Math.max(0, this.events.length - count));
    }

    // Events held right now.
    size(): number {
        return this.events.length;
    }

    // Monotone count of events ever logged: lets a reader tell "nothing new"
    // from "same number of lines" without comparing text.
    private seq = 0;
    revision(): number {
        return this.seq;
    }

    clear(): void {
        this.events = [];
    }

    destroy(): void {
        this.emitter.off('engineering', this.onEvent);
        this.events = [];
    }

    private push(event: EngineeringEvent): void {
        this.events.push(event);
        this.seq++;
        const oldest = event.at - ENGINEERING_LOG_WINDOW_MS;
        let drop = Math.max(0, this.events.length - ENGINEERING_LOG_MAX_EVENTS);
        while (drop < this.events.length && this.events[drop].at < oldest) drop++;
        if (drop > 0) this.events.splice(0, drop);
    }
}
