// What this encounter has taught an AI pilot about the person it is fighting:
// the doctrine's memory. "The AI notices what you do and stops falling for the
// same trick twice" - it is habit, not physics. Nothing here changes a sensor,
// a range or a missile; it only nudges the controller's *decisions* (how early
// to commit, whether to trust a TWS shot, which way to turn), the way a pilot
// who has watched you for a minute leans on what he has seen.
//
// INPUTS COME FROM THE PILOT'S OWN SENSES ONLY. The controller feeds it what an
// RWR and its own tracks already hand it: the signature of a weapon it heard
// (the tone of a SARH illuminator, the seeker of an ARH round, or nothing at all
// when something arrived unannounced), chaff clouds its radar saw, jamming
// strobes on its RWR, the aspect its track shows the opponent approaching at,
// whether a missile came off a lock or off a mere search track, and which way
// its own evade turn went. There is no read of the player's loadout, throttle,
// radar mode or intentions, and no peek at `Game.player`: a model that did would
// be a cheat dressed as learning.
//
// Per encounter and bounded: one model per AI pilot (or per flight - the
// integrator's call), thrown away by reset() when the fight is over. Every
// memory is a short ring of the last few events inside MEMORY_MS, so the model
// forgets, never grows, and is a pure function of what was observed: the same
// observations give the same answers, no dice (the seeded tests share
// Math.random, and a learning pilot must be reproducible).

// Tuning, in the units named. Kept with the module, not in settings.ts.
const settings = {
    // ms: events older than this are forgotten when the model next hears the time.
    MEMORY_MS: 180000,
    // Ring length per memory (events).
    RING: 8,
    // Chaff clouds / jamming strobes seen within the memory before the player
    // counts as chaff-happy / a jammer.
    CHAFF_HAPPY_COUNT: 2,
    JAMMER_COUNT: 2,
    // Commit range multipliers (<1 = the AI waits and commits from closer, where
    // chaff cannot walk its lock off and a notch has less room).
    COMMIT_CHAFF_FACTOR: 0.8,
    COMMIT_JAMMER_FACTOR: 0.9,
    COMMIT_FACTOR_MIN: 0.7,
    // Shots from a mere track (TWS, no lock heard) needed, and the share of all
    // shots they must be, before the AI believes the next one will come early.
    TWS_SHOTS_NEEDED: 2,
    TWS_SHARE_MIN: 0.5,
    // Unannounced arrivals (no tone on the RWR) needed before the AI expects
    // the next shot to be silent too (a passive or off-axis shot: IR, EMCON).
    SILENT_SHOTS_NEEDED: 1,
    // ms: how long a silent closer stays a worry once it stops being one.
    SILENT_CLOSER_MEMORY_MS: 20000,
};

export type WeaponSignature = 'SARH' | 'ARH' | 'none';

// How a missile came to be in the air, as the target can tell: off a lock (the
// STT tone was heard first) or off a search/track-while-scan picture (no lock
// warning before the launch).
export type ShotOrigin = 'lock' | 'search';

type Evade = { side: 1 | -1; ended: 'defeated' | 'hit' | 'open' };

export class PlayerModel {
    private now = 0;
    private weapons: { sig: WeaponSignature; at: number }[] = [];
    private chaff: number[] = [];
    private jamming: number[] = [];
    private aspects: { deg: number; at: number }[] = [];
    private shots: { origin: ShotOrigin; at: number }[] = [];
    private evades: (Evade & { at: number })[] = [];
    private silentCloserAt: number | null = null;

    // A contact held on the radar closes with its transmitter off: the next shot
    // may be a heat round.
    observeSilentCloser(now: number): void {
        this.advance(now);
        this.silentCloserAt = now;
    }

    // A new encounter: nothing carries over.
    reset(): void {
        this.now = 0;
        this.weapons = [];
        this.chaff = [];
        this.jamming = [];
        this.aspects = [];
        this.shots = [];
        this.evades = [];
        this.silentCloserAt = null;
    }

    // The clock, so old memories fade when nothing new is seen.
    tick(now: number): void {
        if (now - this.now >= 1000) this.advance(now);
    }

    // ---- observations (the controller calls these as it senses) ----

    // A weapon was heard, or arrived unannounced ('none').
    observeWeaponHeard(signature: WeaponSignature, now: number): void {
        this.push(this.weapons, { sig: signature, at: now }, now);
    }

    // A chaff cloud the pilot's radar saw laid by the opponent. One call per
    // new cloud, not per frame.
    observeChaffCloud(now: number): void {
        this.push(this.chaff, now, now);
    }

    // A jamming stroke on the RWR. One call per new onset, not per frame.
    observeJamming(now: number): void {
        this.push(this.jamming, now, now);
    }

    // The aspect the opponent presents to the pilot on the approach, as its
    // track shows it: degrees off the opponent's nose (0 = head-on, 180 =
    // running away), from the track's velocity against the line of sight.
    observeApproachAspect(aspectDeg: number, now: number): void {
        this.push(this.aspects, { deg: Math.abs(aspectDeg), at: now }, now);
    }

    // A missile came off the opponent's rail, and whether a lock was heard first.
    observeShot(origin: ShotOrigin, now: number): void {
        this.push(this.shots, { origin, at: now }, now);
    }

    // The pilot's own evade turn: which way it broke (+1 right, -1 left, screen
    // frame), and how it ended, once known. 'open' while in progress: call
    // again with the result via closeEvade().
    observeEvade(side: 1 | -1, now: number): void {
        this.push(this.evades, { side, ended: 'open' as const, at: now }, now);
    }

    // The latest evade ended: the missile was defeated (it died or lost the
    // pilot) or it hit. Only meaningful for the last 'open' one.
    closeEvade(ended: 'defeated' | 'hit', now: number): void {
        this.advance(now);
        const last = this.evades[this.evades.length - 1];
        if (last && last.ended === 'open') last.ended = ended;
    }

    // ---- doctrine questions ----

    // Multiplier on the AI's commit range. 1 = no opinion. Below 1 the AI holds
    // off and commits from closer: a chaff-happy or jamming player walks a
    // distant lock off the hull (the radar's energy gate follows the louder
    // echo), so the AI waits for the range where burn-through beats the cloud.
    commitRangeFactor(): number {
        let factor = 1;
        if (this.chaff.length >= settings.CHAFF_HAPPY_COUNT) factor *= settings.COMMIT_CHAFF_FACTOR;
        if (this.jamming.length >= settings.JAMMER_COUNT) factor *= settings.COMMIT_JAMMER_FACTOR;
        return Math.max(settings.COMMIT_FACTOR_MIN, factor);
    }

    // Does this player shoot from a search track, never waiting for a lock tone?
    // Then the first the AI hears is the missile: it trusts a TWS shot early
    // rather than waiting for a red RWR spike that will not come.
    trustTwsShotEarly(): boolean {
        const search = this.shots.filter(s => s.origin === 'search').length;
        return search >= settings.TWS_SHOTS_NEEDED && search / this.shots.length >= settings.TWS_SHARE_MIN;
    }

    // Has a weapon already come at the pilot unannounced? Then the next one may
    // too (EMCON, IRST and a 90): manage throttle and keep the aspect cold
    // before it is heard.
    expectsSilentShot(): boolean {
        const closer = this.silentCloserAt !== null && this.now - this.silentCloserAt < settings.SILENT_CLOSER_MEMORY_MS;
        return closer || this.weapons.filter(w => w.sig === 'none').length >= settings.SILENT_SHOTS_NEEDED;
    }

    // The side to break to, or null for no preference. If the last two evades
    // went the same way and neither was a clean win (the player has seen it,
    // and shoots at where the turn goes), take the other way. A defeated missile
    // on that side twice is taken as the player's miss, and the habit stands.
    preferredEvadeSide(): 1 | -1 | null {
        if (this.evades.length < 2) return null;
        const [a, b] = this.evades.slice(-2);
        if (a.side !== b.side) return null;
        const repeatedAndFailed = a.ended !== 'defeated' || b.ended !== 'defeated';
        return repeatedAndFailed ? (a.side === 1 ? -1 : 1) : null;
    }

    // The opponent's usual approach aspect (deg off its nose), or null with too
    // few looks. Read-only context for the approach (A.3): a pilot who comes in
    // beam-on is a notch problem, one who comes head-on is a lock problem.
    typicalApproachAspectDeg(): number | null {
        if (this.aspects.length < 3) return null;
        return this.aspects.reduce((sum, a) => sum + a.deg, 0) / this.aspects.length;
    }

    // The last weapon signature heard, for the HUD of a debug overlay or a test.
    lastWeaponHeard(): WeaponSignature | null {
        return this.weapons.length > 0 ? this.weapons[this.weapons.length - 1].sig : null;
    }

    // ---- bounded memory ----

    private advance(now: number): void {
        if (now > this.now) this.now = now;
        const cutoff = this.now - settings.MEMORY_MS;
        this.weapons = this.weapons.filter(e => e.at >= cutoff);
        this.chaff = this.chaff.filter(t => t >= cutoff);
        this.jamming = this.jamming.filter(t => t >= cutoff);
        this.aspects = this.aspects.filter(e => e.at >= cutoff);
        this.shots = this.shots.filter(e => e.at >= cutoff);
        this.evades = this.evades.filter(e => e.at >= cutoff);
    }

    private push<T>(ring: T[], entry: T, now: number): void {
        ring.push(entry);
        if (ring.length > settings.RING) ring.shift();
        this.advance(now);
    }
}
