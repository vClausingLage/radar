import Phaser from 'phaser';
import type { ArchetypeDoctrine, DifficultyLevel } from '../settings';

// One pilot's own reaction and timing figures, drawn once at construction
// (rollTiming): the base figures below scaled by its archetype's band and the
// scene's difficulty. Exposed by the controller (getTiming) for the tests and
// the DEV label. Drawn in a fixed order from the ship's id-seeded generator, so
// the same ship in the same scene is the same pilot every run.
export type PilotTiming = {
    lockDelayMs: number;      // STT lock held this long before a VIM-177 leaves
    cooldownMs: number;       // gap between shots
    crankMs: number;          // how long to support/crank after a shot
    skateMs: number;
    huntPassiveMs: number;    // listening-only part of a defensive hunt
    relookMs: number;         // an ambush's silent wait between looks, once the line is open
    reactionMs: number;       // lock warning heard -> acted on
    commitMs: number;         // TWS firing solution formed -> VIM-220 away
};

const FIRE_COOLDOWN_MS = 2500;
const STT_LOCK_DELAY_MS = 2500;
const CRANK_DURATION_MS = 6000;
const SKATE_MS_AGGRESSIVE = 3000;
const SKATE_MS_DEFENSIVE = 6000;
// A defensive hunter approaches with its transmitter off - listening is silent,
// radiating would give it away - and only turns its radar on this long into the
// hunt, hopefully close enough to paint what it heard.
const HUNT_PASSIVE_MS = 8000;
const AMBUSH_RELOOK_MS = 2000;

export function rollTiming(
    doctrine: ArchetypeDoctrine, level: DifficultyLevel, rng: Phaser.Math.RandomDataGenerator,
): PilotTiming {
    const { timing, reactionMs, commitMs } = doctrine;
    const band = (base: number): number =>
        base * timing.centre * level.timingScale * rng.realInRange(1 - timing.spread, 1 + timing.spread);
    const between = ([lo, hi]: [number, number]): number => rng.realInRange(lo, hi) * level.reactionScale;
    return {
        lockDelayMs: band(STT_LOCK_DELAY_MS),
        cooldownMs: band(FIRE_COOLDOWN_MS),
        crankMs: band(CRANK_DURATION_MS),
        skateMs: band(doctrine.personality === 'aggressive' ? SKATE_MS_AGGRESSIVE : SKATE_MS_DEFENSIVE),
        huntPassiveMs: band(HUNT_PASSIVE_MS),
        relookMs: band(AMBUSH_RELOOK_MS),
        reactionMs: between(reactionMs),
        commitMs: between(commitMs),
    };
}
