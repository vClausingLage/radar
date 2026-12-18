import { Vector2 } from "../../types";
// One dwell in a contact's history: what the receiver brought the tracker and
// what the tracker did with it. Kept only where somebody reads it (the
// player's radar); see Track.scanLog.
export interface TrackScanEntry {
    scan: number             // tracker update index (one per sweep, or per STT frame)
    at: number               // scene ms
    // 'born': plot with no track to join. 'hit': plot associated and believed.
    // 'clutter': associated but judged clutter-like (MTI), measured not believed.
    // 'coast': nothing associated, the track ran on its filter.
    outcome: 'born' | 'hit' | 'clutter' | 'coast'
    signal: number | null    // the plot's effective signal ratio; null when nothing came
    confidence: number       // after this dwell
    note?: string            // the decision's numbers, e.g. MTI rate against the notch
}

export interface Track {
    id: number
    pos: Vector2
    dist: number
    dir: number
    speed: number
    velocityFrames?: number // source sweep length for datalink snapshots
    age: number
    lastUpdate: number
    confidence: number
    // Recent past positions, oldest first, for the rendered dot trail. Capped to
    // RADAR_TRACK_HISTORY_LENGTH; updated once per scan in TrackingComputer.
    history: Vector2[]
    // Set by a radar that shares a flight datalink when this track lies on a
    // flight member's PPLI position: the echo is real (it still masks what is
    // behind it) but it is a wingman, so nothing may be fired at, locked or
    // hunted on it. Absent = no identification, i.e. treated as hostile.
    friendly?: boolean
    // What the last interrogation of this track found, and when (scene ms).
    // Absent = 'not interrogated' (never asked, or the answer has aged out).
    iff?: { state: 'friendly' | 'unknown'; at: number }
    // Per-dwell detection history, oldest first, capped to TRACK_SCAN_LOG_LENGTH.
    // Written by TrackingComputer only while its scan log is switched on (the
    // player's radar: the engineering console's contact page reads it). Absent
    // on every AI track, which pays nothing for it.
    scanLog?: TrackScanEntry[]
}

// The IFF state of a track, in words. 'unknown' means asked and unanswered -
// not a declaration of hostility: a transponder that is out of range, gassed
// out or on another code reads the same.
export type IffState = 'friendly' | 'unknown' | 'not interrogated';

export function iffStateOf(track: Track): IffState {
    return track.iff?.state ?? 'not interrogated';
}

// The whole lifecycle of the IFF verdict on a track: the interrogator stamps
// an answer, and it is cleared when the answer ages out or the scene switches
// IFF off. Both ops live here so the write sites share one spelling.
export function stampIff(track: Track, state: 'friendly' | 'unknown', at: number): void {
    track.iff = { state, at };
}

export function clearIff(track: Track): void {
    delete track.iff;
}
