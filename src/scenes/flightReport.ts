// The post-flight report: what a sortie cost, as a letter. A reader of the
// numbers the owning modules already keep (see flightRecorder.ts), never a
// system of its own - and the one place the best result per level and the
// "campaign flown" flag are persisted.
//
// Grade thresholds (score out of 100, then the letter):
//   A 90+   B 75+   C 60+   D 40+   F below
// The score starts at WON_SCORE for a win and LOST_SCORE for a loss (so a
// lost sortie can be no better than a D), then pays for what the report
// counts against the pilot:
//   each time heard      -HEARD_PENALTY  (to a cap: being found is the
//                                          cost of searching, not a sin)
//   each round that killed nothing hostile
//                        -MISSED_SHOT_PENALTY (to a cap)
//   each shot at a ghost -GHOST_SHOT_PENALTY
//   each fratricide      -FRATRICIDE_PENALTY  (a win with a friendly on the
//                                          conscience is a D at best)
export const WON_SCORE = 100;
export const LOST_SCORE = 45;
export const HEARD_PENALTY = 3;
export const HEARD_PENALTY_CAP = 24;
export const MISSED_SHOT_PENALTY = 5;
export const MISSED_SHOT_PENALTY_CAP = 20;
export const GHOST_SHOT_PENALTY = 10;
export const FRATRICIDE_PENALTY = 45;
export const GRADE_THRESHOLDS: ReadonlyArray<{ grade: Grade; minScore: number }> = [
    { grade: 'A', minScore: 90 },
    { grade: 'B', minScore: 75 },
    { grade: 'C', minScore: 60 },
    { grade: 'D', minScore: 40 },
];

// A win is drawn in this colour; Game.showOutcome reads it as the verdict.
export const VERDICT_WON_COLOR = '#00ff00';
// The last campaign level: winning it opens the escalated free play (J.1).
export const CAMPAIGN_FINAL_SCENE = 'Level3';

export type Grade = 'A' | 'B' | 'C' | 'D' | 'F';

// Everything the recorder counted over one sortie.
export type FlightStats = {
    elapsedMs: number;
    shotsFired: number;
    // Hostile hulls a round of the player's brought down.
    hostileKills: number;
    chaffDropped: number;
    jamBursts: number;
    // How often a hostile radar picked the player up anew (an RWR contact on
    // an AI's receiver, one per listening episode).
    timesHeard: number;
    // Enemy rounds that passed close to the player and did not kill.
    nearMisses?: number;
    // A friendly hull a round of the player's brought down.
    fratricides: number;
    // Rounds launched on a track that had no hull behind it.
    ghostShots: number;
};

export type FlightReport = {
    score: number;
    grade: Grade;
    lines: string[];
};

type Best = { score: number; grade: Grade };

export function gradeOf(score: number): Grade {
    return GRADE_THRESHOLDS.find(t => score >= t.minScore)?.grade ?? 'F';
}

export function scoreOf(stats: FlightStats, won: boolean): number {
    const missed = Math.max(0, stats.shotsFired - stats.ghostShots - stats.hostileKills - stats.fratricides);
    const score = (won ? WON_SCORE : LOST_SCORE)
        - Math.min(HEARD_PENALTY_CAP, stats.timesHeard * HEARD_PENALTY)
        - Math.min(MISSED_SHOT_PENALTY_CAP, missed * MISSED_SHOT_PENALTY)
        - stats.ghostShots * GHOST_SHOT_PENALTY
        - stats.fratricides * FRATRICIDE_PENALTY;
    return Math.max(0, score);
}

function clock(ms: number): string {
    const total = Math.round(ms / 1000);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

// The browser's storage, or nothing: a private window or a blocked-storage
// build must still get a report, only not a remembered one.
function browserStorage(): Storage | null {
    try {
        return window.localStorage;
    } catch {
        return null;
    }
}

const BEST_KEY_PREFIX = 'radar.best.';
const CAMPAIGN_FLAG_KEY = 'radar.campaignFlown';

export function bestOf(levelKey: string, store: Storage | null = browserStorage()): Best | null {
    try {
        const raw = store?.getItem(BEST_KEY_PREFIX + levelKey);
        if (!raw) return null;
        const best = JSON.parse(raw) as Best;
        return typeof best.score === 'number' ? best : null;
    } catch {
        return null;
    }
}

// Keep the better of the stored and the new result. Returns whether this one
// is the new best (the first ever result counts).
export function recordBest(levelKey: string, score: number, store: Storage | null = browserStorage()): boolean {
    const previous = bestOf(levelKey, store);
    if (previous && previous.score >= score) return false;
    try {
        store?.setItem(BEST_KEY_PREFIX + levelKey, JSON.stringify({ score, grade: gradeOf(score) }));
    } catch {
        // Unwritable storage: the report still shows, it just is not kept.
    }
    return true;
}

// The campaign has been flown to its end: free play brings out the opposition
// the story introduced (interceptors, IR hunters).
export function markCampaignFlown(store: Storage | null = browserStorage()): void {
    try {
        store?.setItem(CAMPAIGN_FLAG_KEY, '1');
    } catch {
        // see recordBest
    }
}

export function campaignFlown(store: Storage | null = browserStorage()): boolean {
    try {
        return store?.getItem(CAMPAIGN_FLAG_KEY) === '1';
    } catch {
        return false;
    }
}

// Grade a finished sortie and lay it out for the verdict panel. Stores the
// best for `levelKey` (pass null to only compute, as a test does).
export function buildReport(
    stats: FlightStats,
    won: boolean,
    levelKey: string | null,
    store: Storage | null = browserStorage(),
): FlightReport {
    const score = scoreOf(stats, won);
    const grade = gradeOf(score);
    const lines = [
        `FLIGHT REPORT   GRADE ${grade}  (${score})`,
        `time        ${clock(stats.elapsedMs)}`,
        `rounds      ${stats.shotsFired} fired, ${stats.hostileKills} hostile down`,
        `chaff / jam ${stats.chaffDropped} / ${stats.jamBursts}`,
        `heard       ${stats.timesHeard}x on enemy RWR`,
    ];
    if (stats.nearMisses) lines.push(`near misses ${stats.nearMisses}`);
    if (stats.ghostShots > 0) lines.push(`ghost shots ${stats.ghostShots}  (no hull behind the track)`);
    if (stats.fratricides > 0) lines.push(`FRATRICIDE  ${stats.fratricides}  (friendly hull destroyed)`);
    if (levelKey) {
        const previous = bestOf(levelKey, store);
        const isBest = recordBest(levelKey, score, store);
        lines.push(isBest ? 'NEW BEST' : `best        ${previous?.grade ?? '-'}  (${previous?.score ?? 0})`);
    }
    return { score, grade, lines };
}
