import { MissileDefense } from '../controller/missileDefense';
import { MissileGuidance } from '../radar/systems/modules/missileGuidance';
import { RwrReceiver } from '../radar/systems/modules/rwr';
import { ActiveRadarMissile } from '../entities/missiles';
import type { JammingContest } from '../radar/systems/modules/jammer';
import Phaser from 'phaser';
import { GameTest, TestContext } from './testHarness';
import { Target } from '../entities/ship';
import { AiUnitController } from '../controller/aiUnitController';
import type { Archetype, Difficulty } from '../controller/pilot';
import { archetypeForRoll, archetypeSettings, difficultySettings, targetShipSettings } from '../settings';
import { missileSettings } from '../entities/entitySettings';
import { CoverScout } from '../controller/coverScout';
import { ANTENNA_SLEW_RATE_DEG_PER_SEC, SIM_STEP_MS } from '../radar/data/radarGameSettings';

// In-game tests for the pilots: that an AI ship's doctrine is an archetype with
// timings of its own rather than constants every ship shares, and that each
// doctrine does what it says - the hunter jams on the approach and the grinder
// holds the jammer, a pilot turns its jammer on the ship that is locking it,
// chaff goes against a seeker still searching but not a platform's search
// radar, the gambler feints, the stalker waits in EMCON and pops up for one
// shot, a cold approach is a dim one to a heat sensor. The difficulty shifts how
// fast they react and how much they carry, never the physics.
//
// The ships mostly stand still: a shooter with
// speed 0 still turns, tracks, locks and fires, but the geometry holds so the
// test can state it. What the pilots hear is sometimes injected into their RWR
// directly (the same call the radars make), so a test can hold a lock warning
// or a seeker strobe exactly as long as it wants.

// A 60-degree RWS cone stepped 1 degree per frame: one sweep leg per 60 frames.
const FRAMES_PER_SWEEP = 60;

// Where the duels are fought: far from the player (who sits in EMCON in the
// bottom right) and from each other, so nobody's radar paints the wrong pair.
const LANES_X = [500, 500, 500, 1400, 1400, 1400];
const LANES_Y = [500, 1100, 1700, 500, 1100, 1700];
const DUEL_RANGE_PX = 330;       // inside both weapons' nominal reach, even a rookie's 0.75 of a 177's
// Where the player holds its lock on an AI ship. Inside this the lock burns
// through the jamming (J/S falls with the square of range, the echo with the
// fourth power); out at 550 px a nose-on hull's lock starves on its own.
const LOCK_RANGE_PX = 450;
const OUT_OF_REACH_PX = 600;     // inside the ring but beyond both pilots' commit ranges

type Duel = {
    archetype: Archetype;
    difficulty?: Difficulty;
    // 'VIM-177' or 'VIM-220': the one weapon the shooter carries.
    weapon: 'VIM-177' | 'VIM-220';
    rangePx?: number;
    // Cruise speed, px per step: a shooter that moves (default: holds station).
    speed?: number;
};

// Everything a duel records about one shooter, in scene milliseconds.
type DuelLog = {
    shooter: Target;
    controller: AiUnitController;
    victim: Target;
    warnedAt: number | null;      // the victim's RWR first heard a lock
    engagedAt: number | null;     // the shooter entered ENGAGE
    shotAt: number | null;        // a round left the rail
    jamAt: number | null;         // the jammer was started
    states: Set<string>;
    // Nose offset from the line of sight to the victim, sampled while cranking.
    crankOffsets: number[];
    // Nose offset from the line of sight while investigating.
    investigateOffsets: number[];
};

function newBrain(
    ctx: TestContext, ship: Target,
    opts: { archetype?: Archetype; difficulty?: Difficulty; activity?: 'active' | 'inactive'; turnRate?: number },
): AiUnitController {
    ship.controller?.destroy();
    const controller = new AiUnitController({
        scene: ctx.scene,
        ship,
        turnRate: opts.turnRate ?? targetShipSettings.TURN_RATE_CRUISER,
        radar: ship.radar,
        activity: opts.activity ?? 'inactive',
        archetype: opts.archetype,
        difficulty: opts.difficulty,
    });
    ship.controller = controller;
    return controller;
}

// A hull that only reflects: AI detached, transmitter off, holding station.
function propAt(ctx: TestContext, x: number, y: number, facingDeg: number): Target {
    const prop = ctx.scene.spawnAiShip({ x, y, direction: facingDeg, speed: 0, side: 'hostile' });
    prop.controller?.destroy();
    prop.controller = undefined;
    prop.radar.setMode('emcon');
    return prop;
}

// Set up one shooter on `lane`, facing its victim `rangePx` away, with one
// weapon on the rail. Active but at speed 0: it turns and flies its route (a
// route to the victim, so the search starts nose-on) but does not move. It
// is the player's friend, so its racket never involves the player's side.
function armedShooter(ctx: TestContext, lane: number, duel: Duel): DuelLog {
    const range = duel.rangePx ?? DUEL_RANGE_PX;
    const x = LANES_X[lane];
    const y = LANES_Y[lane];
    const shooter = ctx.scene.spawnAiShip({ x, y, direction: 0, speed: duel.speed ?? 0, side: 'friendly' });
    const victim = propAt(ctx, x + range, y, 90);
    shooter.radar.setLoadout({
        'VIM-177': { load: duel.weapon === 'VIM-177' ? 4 : 0, active: duel.weapon === 'VIM-177' },
        'VIM-220': { load: duel.weapon === 'VIM-220' ? 2 : 0, active: duel.weapon === 'VIM-220' },
    });
    const controller = newBrain(ctx, shooter, { archetype: duel.archetype, difficulty: duel.difficulty, activity: 'active' });
    controller.setRoute([{ x: victim.x, y: victim.y }]);
    return {
        shooter, controller, victim, warnedAt: null, engagedAt: null, shotAt: null, jamAt: null,
        states: new Set(), crankOffsets: [], investigateOffsets: [],
    };
}

// Run the logs forward until every shooter has fired or `maxFrames` pass.
async function fight(ctx: TestContext, logs: DuelLog[], maxFrames: number, waitForShot = true): Promise<void> {
    const weapon = (log: DuelLog): string => log.shooter.radar.getWeaponLoad('VIM-177') > 0 ? 'VIM-177' : 'VIM-220';
    const full = logs.map(log => log.shooter.radar.getWeaponLoad(weapon(log)));
    await ctx.waitUntil(() => {
        const now = ctx.scene.time.now;
        logs.forEach((log, i) => {
            const { shooter, controller, victim } = log;
            if (!shooter.active || !shooter.body) return;
            const state = controller.getStateName();
            log.states.add(state);
            if (log.warnedAt === null && victim.radar.rwrReceiver.getRwrSignals().some(c => c.isLocked)) log.warnedAt = now;
            if (log.engagedAt === null && state === 'ENGAGE') log.engagedAt = now;
            if (log.jamAt === null && !shooter.radar.isJammerReady()) log.jamAt = now;
            if (log.shotAt === null && shooter.radar.getWeaponLoad(weapon(log)) < full[i]) {
                log.shotAt = now;
                // Engaged and fired in one frame (a permitted shot): the wait was nil.
                if (log.engagedAt === null) log.engagedAt = now;
            }
            // A victim that has been hit is gone (a destroyed Matter sprite has no body).
            if (!victim.active || !victim.body) return;
            const los = Phaser.Math.RadToDeg(Math.atan2(victim.y - shooter.y, victim.x - shooter.x));
            const offset = Phaser.Math.Angle.WrapDegrees(shooter.angle - los);
            if (state === 'CRANK') log.crankOffsets.push(offset);
            // Only while the victim is all it holds: a false alarm (one paint, up to
            // a sweep on the scope) turns the nose too, and is not the approach.
            const held = shooter.radar.getTracks();
            const onlyVictim = held.length === 1 && Phaser.Math.Distance.BetweenPoints(held[0].pos, victim) < 60;
            if (state === 'INVESTIGATE' && onlyVictim) log.investigateOffsets.push(offset);
        });
        return waitForShot && logs.every(log => log.shotAt !== null);
    }, maxFrames);
}

// Hold a fake emission in a ship's RWR for as long as the callback keeps being
// called: the call a radar makes, made by the test. Returns a stop function.
function emit(
    ctx: TestContext, ship: Target,
    what: { key: string; bearingDeg: number; locked: boolean; signature?: 'ship-radar' | 'vim177-illuminator' | 'vim220-seeker' },
): () => void {
    const feed = (): void => {
        ship.radar.rwrReceiver.receive(
            what.key, what.bearingDeg, what.locked, ctx.scene.time.now, false, what.signature ?? 'ship-radar',
        );
    };
    feed();
    ctx.scene.events.on(Phaser.Scenes.Events.UPDATE, feed);
    return () => { ctx.scene.events.off(Phaser.Scenes.Events.UPDATE, feed); };
}

const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

// (a) The one coin flip. A cruiser given no archetype draws exactly the
// Phaser.Math.Between(0, 1) it always has: heads a hunter (aggressive), tails a
// grinder (defensive). Given one it draws nothing, and cargo is always a
// grinder with no draw. Timing variance never touches Math.random: the draws
// are compared between two constructions, so whatever else a brain creates
// (its DEV label draws its own) cancels out.
const archetypeDraw: GameTest = {
    name: 'Pilots: an unset archetype costs one coin flip, a named one none, and personality follows doctrine',
    description: 'Two controllers on the same cruiser, one with an archetype and one without, differ by exactly one '
        + 'Math.random draw; cargo draws none and is a grinder; each archetype carries its '
        + 'personality.',
    async run(ctx) {
        const ship = ctx.scene.spawnAiShip({ x: 900, y: 900, direction: 0, speed: 0, side: 'friendly' });
        const draws = (make: () => AiUnitController): number => {
            const real = Math.random;
            let n = 0;
            Math.random = () => { n++; return real(); };
            try { make().destroy(); } finally { Math.random = real; }
            return n;
        };
        const named = draws(() => newBrain(ctx, ship, { archetype: 'stalker' }));
        const unset = draws(() => newBrain(ctx, ship, {}));
        ctx.check('an unset archetype draws exactly one more value than a named one', unset - named === 1,
            `named ${named}, unset ${unset}`);

        const cargo = ctx.scene.spawnDrone({ bearingDeg: 0, rangePx: 800, hull: 'cargo' });
        const cargoDraws = draws(() => newBrain(ctx, cargo, { archetype: 'hunter' }));
        ctx.check('cargo draws nothing more than a named archetype and is a grinder',
            cargoDraws === named && newBrain(ctx, cargo, { archetype: 'hunter' }).getArchetype() === 'grinder',
            `cargo ${cargoDraws}, named ${named}`);

        const heads = newBrain(ctx, ship, {});
        const unsetArchetype = heads.getArchetype();
        ctx.check('the coin flip lands on hunter or grinder', unsetArchetype === 'hunter' || unsetArchetype === 'grinder', unsetArchetype);

        const seen = Object.fromEntries(Object.entries(archetypeSettings).map(([name, d]) => [name, d.personality]));
        ctx.check('hunter and gambler read aggressive, stalker and grinder defensive',
            seen.hunter === 'aggressive' && seen.gambler === 'aggressive'
            && seen.stalker === 'defensive' && seen.grinder === 'defensive',
            JSON.stringify(seen));
    },
};

// (b) Timing is a band per ship, not a constant. Same ship, same pilot, every
// run; different ships differ; the hunter's band is tight and centred on the
// base constants and the gambler's is wide; the difficulty shifts the lot.
const timingBands: GameTest = {
    name: 'Pilots: timings are per-ship bands, centred on the base constants and shifted by difficulty',
    description: 'Controllers on eight ships per archetype: a ship rolls the same pilot twice, the ships differ, a '
        + 'hunter stays within its tight band around 2500 ms of lock delay, a gambler spreads far wider, and a '
        + 'veteran is quicker and a rookie slower than a regular pilot on the same ship.',
    async run(ctx) {
        const ships: Target[] = [];
        for (let i = 0; i < 8; i++) ships.push(propAt(ctx, 300 + i * 150, 300, 0));
        const timingOf = (ship: Target, archetype: Archetype, difficulty: Difficulty = 'regular') => {
            const c = newBrain(ctx, ship, { archetype, difficulty });
            const t = { ...c.getTiming() };
            c.destroy();
            return t;
        };

        const first = timingOf(ships[0], 'gambler');
        const again = timingOf(ships[0], 'gambler');
        ctx.check('the same ship rolls the same pilot', JSON.stringify(first) === JSON.stringify(again));

        const lockDelays = (a: Archetype) => ships.map(s => timingOf(s, a).lockDelayMs);
        const hunter = lockDelays('hunter');
        const gambler = lockDelays('gambler');
        const spread = (xs: number[]) => (Math.max(...xs) - Math.min(...xs)) / 2500;
        const band = archetypeSettings.hunter.timing.spread;
        ctx.check('ships differ from one another', new Set(hunter.map(x => Math.round(x))).size > 4,
            `${new Set(hunter.map(x => Math.round(x))).size} distinct of 8`);
        ctx.check("a hunter's lock delay stays inside its band around today's 2500 ms",
            hunter.every(x => Math.abs(x - 2500) <= 2500 * band + 1), hunter.map(x => Math.round(x)).join(' '));
        ctx.check("a gambler's lock delay spreads at least twice as wide as a hunter's",
            spread(gambler) > 2 * spread(hunter), `gambler ${spread(gambler).toFixed(2)}, hunter ${spread(hunter).toFixed(2)}`);

        const skates = (a: Archetype) => mean(ships.map(s => timingOf(s, a).skateMs));
        ctx.check("skate is today's 3 s for the aggressive doctrine and 6 s for the defensive, to within the band",
            Math.abs(skates('hunter') - 3000) < 400 && Math.abs(skates('grinder') - 6000) < 800,
            `hunter ${Math.round(skates('hunter'))}, grinder ${Math.round(skates('grinder'))}`);

        const regular = timingOf(ships[1], 'hunter');
        const veteran = timingOf(ships[1], 'hunter', 'veteran');
        const rookie = timingOf(ships[1], 'hunter', 'rookie');
        ctx.check('a veteran is quicker than a regular pilot, a rookie slower',
            veteran.lockDelayMs < regular.lockDelayMs && regular.lockDelayMs < rookie.lockDelayMs
            && veteran.reactionMs < regular.reactionMs && regular.reactionMs < rookie.reactionMs,
            `lock ${Math.round(veteran.lockDelayMs)}/${Math.round(regular.lockDelayMs)}/${Math.round(rookie.lockDelayMs)}`
            + `, reaction ${Math.round(veteran.reactionMs)}/${Math.round(regular.reactionMs)}/${Math.round(rookie.reactionMs)}`);

        const mix = (d: Difficulty) => [0.05, 0.3, 0.6, 0.9].map(r => archetypeForRoll(d, r));
        ctx.check('the mix is a population: a rookie field has no stalker, a veteran field has one',
            !mix('rookie').includes('stalker') && mix('veteran').includes('stalker'),
            `rookie ${mix('rookie').join(',')}; veteran ${mix('veteran').join(',')}`);
        ctx.check('the difficulty table moves reaction, chaff and jammer, not speed or sensors',
            difficultySettings.rookie.jammer === false && difficultySettings.rookie.chaffCap < difficultySettings.veteran.chaffCap
            && Object.keys(difficultySettings.regular).every(k => ['timingScale', 'reactionScale', 'commitRangeFraction', 'chaffCap', 'jammer', 'mix'].includes(k)));
    },
};

// (c) The difficulty axis, fought: the same shot at the same victim, a veteran
// against a rookie, side by side. The veteran's lock warning is shorter and it
// reaches the trigger sooner - the player gets less warning and less time.
const difficultyDuel: GameTest = {
    name: 'Pilots: a veteran fires sooner after the lock warning than a rookie',
    description: 'Two VIM-177 shooters of the same doctrine, a veteran and a rookie, each lock a drone 330 px off. '
        + "The drone's RWR hears the lock; the round leaves a shorter time after it for the veteran.",
    async run(ctx) {
        ctx.player.radar.enterEmcon();
        const vet = armedShooter(ctx, 0, { archetype: 'hunter', difficulty: 'veteran', weapon: 'VIM-177' });
        const rookie = armedShooter(ctx, 1, { archetype: 'hunter', difficulty: 'rookie', weapon: 'VIM-177' });
        await fight(ctx, [vet, rookie], FRAMES_PER_SWEEP * 40);

        const warning = (log: DuelLog) => log.shotAt !== null && log.warnedAt !== null ? log.shotAt - log.warnedAt : NaN;
        ctx.check('both shooters fired', vet.shotAt !== null && rookie.shotAt !== null,
            `veteran ${vet.shotAt}, rookie ${rookie.shotAt}`);
        ctx.check('the veteran fired sooner after the warning, by a clear margin',
            warning(vet) + 500 < warning(rookie),
            `veteran ${Math.round(warning(vet))} ms, rookie ${Math.round(warning(rookie))} ms`);
        ctx.check('each waited at least its own lock delay',
            warning(vet) >= vet.controller.getTiming().lockDelayMs - 120
            && warning(rookie) >= rookie.controller.getTiming().lockDelayMs - 120,
            `veteran ${vet.controller.getTiming().lockDelayMs | 0}, rookie ${rookie.controller.getTiming().lockDelayMs | 0}`);
    },
};

// (d) The VIM-220's commit delay. Same TWS picture, a hunter and a grinder: the
// hunter's round goes within a fraction of a second of the solution, the
// grinder sits on it.
const commitDelays: GameTest = {
    name: 'Pilots: a hunter commits a VIM-220 at once, a grinder sits on the solution',
    description: 'Two VIM-220 shooters at a drone 330 px off. Both go to ENGAGE on the same kind of track; the '
        + "hunter's round is away within 150 ms of it, the grinder's no sooner than 400 ms.",
    async run(ctx) {
        ctx.player.radar.enterEmcon();
        const hunter = armedShooter(ctx, 0, { archetype: 'hunter', weapon: 'VIM-220' });
        const grinder = armedShooter(ctx, 1, { archetype: 'grinder', weapon: 'VIM-220' });
        await fight(ctx, [hunter, grinder], FRAMES_PER_SWEEP * 40);
        const wait = (log: DuelLog) => log.shotAt !== null && log.engagedAt !== null ? log.shotAt - log.engagedAt : NaN;
        ctx.check('both fired', hunter.shotAt !== null && grinder.shotAt !== null);
        ctx.check('the hunter shoots almost the moment it engages', wait(hunter) <= 150 + 100, `${Math.round(wait(hunter))} ms`);
        ctx.check('the grinder waits at least 400 ms', wait(grinder) >= 400 - 20, `${Math.round(wait(grinder))} ms`);
        ctx.check("each waited as long as it was drawn to",
            wait(grinder) >= grinder.controller.getTiming().commitMs - 20,
            `drawn ${Math.round(grinder.controller.getTiming().commitMs)} ms`);
    },
};

// (e) Jammer discretion. The same approach to the same drone: the hunter
// starts its jammer on the way in, the grinder keeps it cold, and a rookie
// hunter has no jammer to fly at all (the difficulty owns that).
const jammerDiscretion: GameTest = {
    name: 'Pilots: a hunter jams on the approach, a grinder and a rookie hold the jammer',
    description: 'Three shooters close on a drone in the jammer cone, the third a rookie: the hunter starts its '
        + 'jammer before the shot, the grinder does not, and neither does the rookie hunter.',
    async run(ctx) {
        ctx.player.radar.enterEmcon();
        const hunter = armedShooter(ctx, 0, { archetype: 'hunter', weapon: 'VIM-177' });
        const grinder = armedShooter(ctx, 1, { archetype: 'grinder', weapon: 'VIM-177' });
        const rookie = armedShooter(ctx, 2, { archetype: 'hunter', difficulty: 'rookie', weapon: 'VIM-177' });
        await fight(ctx, [hunter, grinder, rookie], FRAMES_PER_SWEEP * 40);
        ctx.check('all three took the shot', [hunter, grinder, rookie].every(l => l.shotAt !== null));
        ctx.check('the hunter started its jammer before the shot',
            hunter.jamAt !== null && hunter.shotAt !== null && hunter.jamAt <= hunter.shotAt);
        ctx.check('the grinder never did, at any point of the approach', grinder.jamAt === null,
            `jam at ${grinder.jamAt}`);
        ctx.check("a rookie hunter has no jammer to fly", rookie.jamAt === null, `jam at ${rookie.jamAt}`);
    },
};

// (f) Approach shaping. Outside reach, a VIM-177 shooter points at the contact
// (a static drone has no course to lead), a VIM-220 shooter lags to one side.
const approachByWeapon: GameTest = {
    name: 'Pilots: the approach differs by the weapon loaded, and both weapons still fire',
    description: 'Two shooters 600 px from a static drone (outside reach, inside the ring) while investigating: the '
        + 'VIM-177 points within 4 degrees of the line of sight, the VIM-220 holds a lag of about 12 degrees. '
        + 'At 330 px both take their shot.',
    async run(ctx) {
        ctx.player.radar.enterEmcon();
        const sarh = armedShooter(ctx, 0, { archetype: 'hunter', weapon: 'VIM-177', rangePx: OUT_OF_REACH_PX });
        const fnf = armedShooter(ctx, 1, { archetype: 'grinder', weapon: 'VIM-220', rangePx: OUT_OF_REACH_PX });
        ctx.scene.muteFalseAlarms();
        // Long enough for a slow first detection to still leave the approach to measure.
        await fight(ctx, [sarh, fnf], FRAMES_PER_SWEEP * 24, false);

        const settled = (log: DuelLog) => log.investigateOffsets.slice(-60).map(Math.abs);
        ctx.check('both reached INVESTIGATE', sarh.states.has('INVESTIGATE') && fnf.states.has('INVESTIGATE'),
            `${[...sarh.states].join('/')} | ${[...fnf.states].join('/')}`);
        ctx.check('the VIM-177 shooter points at the contact', settled(sarh).length > 0 && mean(settled(sarh)) < 4,
            `mean offset ${mean(settled(sarh)).toFixed(1)} deg`);
        ctx.check('the VIM-220 shooter lags the line of sight', settled(fnf).length > 0
            && mean(settled(fnf)) > 8 && mean(settled(fnf)) < 16, `mean offset ${mean(settled(fnf)).toFixed(1)} deg`);

        // In reach: a fresh pair of each (moving the first drones in would show
        // their shooters a contact that jumped, which is a course). The first
        // pair is taken off the field, so its radars cannot draw the new
        // shooters off their own drones.
        for (const log of [sarh, fnf]) { log.shooter.destroy(); log.victim.destroy(); }
        const sarhNear = armedShooter(ctx, 3, { archetype: 'hunter', weapon: 'VIM-177' });
        const fnfNear = armedShooter(ctx, 4, { archetype: 'hunter', weapon: 'VIM-220' });
        ctx.scene.muteFalseAlarms();
        await fight(ctx, [sarhNear, fnfNear], FRAMES_PER_SWEEP * 80);
        ctx.check('both shooters fire at a static drone', sarhNear.shotAt !== null && fnfNear.shotAt !== null,
            `177 ${sarhNear.shotAt}, 220 ${fnfNear.shotAt}`);
    },
};

// (g) Jamming the attacker. The player holds an STT lock on an AI ship facing
// it. A defending pilot turns its jammer on the shooter: the lock's starved
// frames climb and the player's RWR shows the AI's own jamming strobe. A
// rookie, who has no jammer, is the control: the same lock stays clean. The AI
// carries no chaff here (a cloud walks a lock off on its own).
async function lockAndWatch(ctx: TestContext, difficulty: Difficulty): Promise<{
    swallowed: number; contested: number; jamToSignal: number; jamming: boolean; jammerStarted: boolean;
}> {
    const radar = ctx.player.radar;
    const boresight = ctx.player.getDirection();
    const rad = Phaser.Math.DegToRad(boresight);
    const ai = ctx.scene.spawnAiShip({
        x: ctx.player.x + Math.cos(rad) * LOCK_RANGE_PX, y: ctx.player.y + Math.sin(rad) * LOCK_RANGE_PX,
        direction: boresight + 180, speed: 0, side: 'hostile',
    });
    // No chaff aboard: a cloud starves a lock on its own, and this measures the
    // jammer. (Set before the brain, which counts its clouds at construction.)
    (ai as unknown as { remainingDecoys: number }).remainingDecoys = 0;
    // A grinder: holds its jammer on the approach, so the only burst there can
    // be is the one it fires in its own defence.
    newBrain(ctx, ai, { archetype: 'grinder', difficulty, activity: 'active' });
    ai.radar.setLoadout({ 'VIM-177': { load: 0, active: true }, 'VIM-220': { load: 0, active: false } });

    radar.enterRws();
    const onAi = (): boolean => radar.getTracks().some(t => t.age >= 1 && Phaser.Math.Distance.Between(t.pos.x, t.pos.y, ai.x, ai.y) < 60);
    // A first lock may be a dud (acquisition is a dice roll): try until one holds.
    ctx.scene.muteFalseAlarms();
    for (let tries = 0; tries < 10 && radar.getMode() !== 'stt'; tries++) {
        await ctx.waitUntil(onAi, FRAMES_PER_SWEEP * 12);
        radar.enterStt();
        await ctx.frames(5);
    }

    // The lock's own verdict on every dwell (the J/S contest the receiver video
    // draws): a lock also drops the odd frame by chance, so a bare count of
    // missed frames cannot tell the burst's work from the dice.
    const video = (radar as unknown as { receiverVideoRenderer: { update(...args: unknown[]): void } }).receiverVideoRenderer;
    const update = video.update.bind(video);
    const ratios: number[] = [];
    let swallowed = 0;
    video.update = (...args: unknown[]): void => {
        const contest = args[1] as JammingContest | null;
        if (contest && radar.getMode() === 'stt') {
            if (contest.echoSignal > 0) ratios.push(contest.jammerSignal / contest.echoSignal);
            if (contest.jammed) swallowed++;
        }
        update(...args);
    };
    // Asked of the jammer itself: isJammerReady() is also false in EMCON.
    const jammer = (ai.radar as unknown as { jammer: { isActive(): boolean } }).jammer;
    let started = false;
    let jamming = false;
    for (let i = 0; i < FRAMES_PER_SWEEP * 5 && ratios.length < FRAMES_PER_SWEEP * 3; i++) {
        await ctx.frames(1);
        if (jammer.isActive()) started = true;
        if (radar.rwrReceiver.getRwrSignals().some(c => c.isJammer)) jamming = true;
    }
    video.update = update;
    return {
        swallowed, contested: ratios.length, jamToSignal: ratios.length ? mean(ratios) : 0,
        jamming, jammerStarted: started,
    };
}

const jamTheAttacker: GameTest = {
    name: 'Pilots: a locked pilot jams its attacker; the player sees the strobe and the lock starves',
    description: 'The player locks an AI ship nose-on at 450 px. The AI turns its jammer on the lock: most of the '
        + 'lock\'s dwells drown in it (how long that takes to break the lock is radarTests\' business: it is dice) and the AI shows as a jamming strobe on the player RWR. A rookie, with no jammer, is '
        + 'the control: no dwell is contested.',
    async run(ctx) {
        const jammed = await lockAndWatch(ctx, 'regular');
        ctx.check('the AI started its jammer in defence', jammed.jammerStarted);
        ctx.check('the burst swallows most of the lock\'s echoes', jammed.swallowed > jammed.contested / 2,
            `${jammed.swallowed} of ${jammed.contested} dwells, J/S ${jammed.jamToSignal.toFixed(2)}`);
        ctx.check("the AI's own jamming strobe is on the player's RWR", jammed.jamming);
    },
};

const jamTheAttackerControl: GameTest = {
    name: 'Pilots: without a jammer the same lock is not starved',
    description: 'The same lock on a rookie (no jammer): no burst, no strobe, no contested dwell.',
    async run(ctx) {
        const clean = await lockAndWatch(ctx, 'rookie');
        ctx.check('the rookie never started a jammer', !clean.jammerStarted);
        ctx.check('no jamming strobe', !clean.jamming);
        ctx.check('no dwell was contested', clean.contested === 0 && clean.swallowed === 0, `${clean.contested} contested`);
    },
};

// (h) Chaff against what is hunting us. A platform's search radar earns no
// cloud (the V0 lesson); a seeker heard searching earns one now and another
// later, until the reckoned range puts it inside burn-through; a lock earns the
// full defence; the difficulty caps the lot; and a lock is acted on after the
// pilot's own reaction time, not before.
const chaffEconomy: GameTest = {
    name: 'Pilots: chaff goes against a searching seeker at range, never a platform search, and waits out the reaction time',
    description: 'A drone with a brain hears (injected) a platform search strobe, then a VIM-220 seeker searching, then '
        + 'a lock. No cloud for the search; a cloud and later a second for the seeker, none once it is reckoned '
        + 'inside the burn-through zone; the lock is answered no sooner than the pilot\'s reaction time.',
    async run(ctx) {
        const drone = propAt(ctx, 900, 900, 0);
        const brain = newBrain(ctx, drone, { archetype: 'hunter' });
        drone.radar.setMode('emcon');
        const start = drone.getRemainingDecoys();
        const used = () => start - drone.getRemainingDecoys();

        // A platform's search radar: nothing to spend a cloud on.
        let stop = emit(ctx, drone, { key: 'platform', bearingDeg: 120, locked: false });
        await ctx.frames(FRAMES_PER_SWEEP * 4);
        ctx.check('no chaff against a platform search radar', used() === 0, `used ${used()}`);
        stop();
        await ctx.waitUntil(() => drone.radar.rwrReceiver.getRwrSignals().length === 0, FRAMES_PER_SWEEP * 4);

        // A seeker that is only searching, held for longer than its own flight
        // from the activation range to the hull.
        const seekerStart = ctx.scene.time.now;
        stop = emit(ctx, drone, { key: 'missile-test', bearingDeg: 200, locked: false, signature: 'vim220-seeker' });
        const reaction = brain.getTiming().reactionMs;
        await ctx.waitUntil(() => used() >= 1, FRAMES_PER_SWEEP * 4);
        const firstAt = ctx.scene.time.now - seekerStart;
        ctx.check('a seeker strobe draws a cloud, after the reaction time', used() >= 1 && firstAt >= reaction - 40,
            `first cloud at ${Math.round(firstAt)} ms, reaction ${Math.round(reaction)} ms`);
        const closing = missileSettings['VIM-220'];
        const burnThroughAt = (closing.ACTIVE_RADAR_ACTIVATION_RANGE - 100) / (closing.SPEED * 60) * 1000;
        await ctx.waitUntil(() => ctx.scene.time.now - seekerStart > burnThroughAt + 6000, FRAMES_PER_SWEEP * 40);
        ctx.check('a second cloud while the seeker is still far, and none once it is reckoned inside burn-through',
            used() === 2, `used ${used()} of ${start} after ${Math.round(ctx.scene.time.now - seekerStart)} ms`);
        stop();
        await ctx.waitUntil(() => drone.radar.rwrReceiver.getRwrSignals().length === 0, FRAMES_PER_SWEEP * 4);

        // The lock: acted on after the reaction time.
        const before = used();
        const lockStart = ctx.scene.time.now;
        stop = emit(ctx, drone, { key: 'shooter', bearingDeg: 120, locked: true });
        let evadeAt: number | null = null;
        await ctx.waitUntil(() => {
            if (evadeAt === null && brain.getStateName() === 'EVADE') evadeAt = ctx.scene.time.now - lockStart;
            return evadeAt !== null;
        }, FRAMES_PER_SWEEP * 6);
        ctx.check('the lock is acted on after the pilot reaction time, not before',
            evadeAt !== null && evadeAt >= reaction - 40 && evadeAt <= reaction + 200,
            `EVADE after ${evadeAt === null ? 'never' : Math.round(evadeAt)} ms, drawn ${Math.round(reaction)} ms`);
        // The drone cannot turn (an emplacement), so the cloud waits out the
        // short lead it gives the turn; a ship that can turn drops it as the
        // nose comes off the heading it had.
        const cloudAt = await ctx.waitUntil(() => used() > before, FRAMES_PER_SWEEP * 4);
        const cloudDelay = ctx.scene.time.now - lockStart - (evadeAt ?? 0);
        ctx.check('and lays a cloud into the turn, not on the spot', cloudAt && cloudDelay >= 1300,
            `cloud ${Math.round(cloudDelay)} ms after the evade began`);
        stop();
    },
};

const chaffCaps: GameTest = {
    name: 'Pilots: the difficulty caps the clouds a pilot will spend',
    description: 'Two drones under a held lock for ten seconds: the rookie stops at its cap, the veteran spends more.',
    async run(ctx) {
        const rookie = propAt(ctx, 900, 900, 0);
        const veteran = propAt(ctx, 1500, 900, 0);
        newBrain(ctx, rookie, { archetype: 'grinder', difficulty: 'rookie' });
        newBrain(ctx, veteran, { archetype: 'grinder', difficulty: 'veteran' });
        const stopA = emit(ctx, rookie, { key: 'shooter', bearingDeg: 120, locked: true });
        const stopB = emit(ctx, veteran, { key: 'shooter', bearingDeg: 120, locked: true });
        const start = ctx.scene.time.now;
        await ctx.waitUntil(() => ctx.scene.time.now - start > 11000, FRAMES_PER_SWEEP * 60);
        stopA();
        stopB();
        const spent = (d: Target) => 5 - d.getRemainingDecoys();
        ctx.check('the rookie stops at its cap', spent(rookie) === difficultySettings.rookie.chaffCap, `spent ${spent(rookie)}`);
        ctx.check('the veteran spends more', spent(veteran) > difficultySettings.rookie.chaffCap, `spent ${spent(veteran)}`);
    },
};

// (i) The feint. A gambler's crank takes the nose across to the far edge of
// the beam and back; a hunter's crank stays on one side.
const gamblerFeint: GameTest = {
    name: 'Pilots: a gambler feints across the beam during the crank, a hunter does not',
    description: 'Two VIM-177 shooters fire at a drone and crank. The hunter holds one side of the line of '
        + 'sight throughout; the gambler crosses to the other and comes back.',
    async run(ctx) {
        ctx.player.radar.enterEmcon();
        const hunter = armedShooter(ctx, 0, { archetype: 'hunter', weapon: 'VIM-177' });
        const gambler = armedShooter(ctx, 1, { archetype: 'gambler', weapon: 'VIM-177' });
        await fight(ctx, [hunter, gambler], FRAMES_PER_SWEEP * 40);
        // Keep sampling while the cranks run their course (at most 8.1 s for a
        // gambler at the top of its band).
        await fight(ctx, [hunter, gambler], FRAMES_PER_SWEEP * 10, false);
        // The nose's swing across the line of sight: how many times its direction
        // reverses during the crank (compared six samples apart, to ride over the
        // track's jitter). A crank swings the nose out to its cone edge once and
        // holds; a feint reverses it across the beam and again to come back.
        // Where the swing starts and stops depends on the length of the crank, so
        // the claim is the reversals, not an angle.
        const reversals = (log: DuelLog) => {
            let last = 0;
            let count = 0;
            for (let i = 6; i < log.crankOffsets.length; i++) {
                const d = log.crankOffsets[i] - log.crankOffsets[i - 6];
                if (Math.abs(d) < 1.5) continue;
                if (last !== 0 && Math.sign(d) !== last) count++;
                last = Math.sign(d);
            }
            return count;
        };
        const h = reversals(hunter);
        const g = reversals(gambler);
        ctx.check('both cranked', hunter.crankOffsets.length > 30 && gambler.crankOffsets.length > 30,
            `hunter ${hunter.crankOffsets.length}, gambler ${gambler.crankOffsets.length}`);
        ctx.check('the hunter swings out once and holds', h === 0, `${h} reversals`);
        ctx.check('the gambler reverses across the beam and back', g >= 2, `${g} reversals`);
    },
};

// (j) The ambush, and the standard picture that tells the doctrines apart. Each
// pilot hears the player's search radar on one bearing and has no contact of
// its own. The hunter goes hunting with the transmitter on; the gambler crosses
// the bearing and the grinder holds, both in EMCON; the stalker, in the open, hunts silent.
// With a rock to lie behind it waits there instead, pops its radar for a look when
// the line opens and, with the player in reach, shoots
// a VIM-220 - and the player's RWR never heard a lock, nor a search from it
// before the pop.
const standardPicture: GameTest = {
    name: 'Pilots: given the same heard emitter the archetypes take different first actions',
    description: 'Four drones with brains each hear a search emitter on one bearing. The hunter hunts with the '
        + 'radar on, the gambler flies a silent baseline, the grinder holds silent; the stalker, with no cover on the chart, '
        + 'listens its way down the bearing.',
    async run(ctx) {
        const cast: [Archetype, Target][] = (['hunter', 'gambler', 'grinder', 'stalker'] as Archetype[])
            .map((a, i) => [a, propAt(ctx, 500 + i * 400, 900, 0)]);
        const brains = new Map<Archetype, AiUnitController>();
        for (const [a, ship] of cast) {
            ship.radar.setMode('emcon');
            brains.set(a, newBrain(ctx, ship, { archetype: a, activity: 'active' }));
        }
        const stops = cast.map(([, ship]) => emit(ctx, ship, { key: 'emitter', bearingDeg: 90, locked: false }));
        await ctx.frames(FRAMES_PER_SWEEP);
        const act = (a: Archetype) => ({
            state: brains.get(a)?.getStateName(),
            mode: cast.find(([x]) => x === a)?.[1].radar.getMode(),
        });
        stops.forEach(s => s());
        ctx.check('the hunter hunts with the radar on', act('hunter').state === 'HUNT' && act('hunter').mode === 'rws', JSON.stringify(act('hunter')));
        ctx.check('the gambler crosses the bearing silent', act('gambler').state === 'HUNT' && act('gambler').mode === 'emcon', JSON.stringify(act('gambler')));
        ctx.check('the grinder hunts silent', act('grinder').state === 'HUNT' && act('grinder').mode === 'emcon', JSON.stringify(act('grinder')));
        ctx.check('the stalker in the open hunts silent, no ambush', act('stalker').state === 'HUNT' && act('stalker').mode === 'emcon', JSON.stringify(act('stalker')));
    },
};

const stalkerAmbush: GameTest = {
    name: 'Pilots: a stalker waits dark behind a rock, pops up when the line opens, and the target never hears a lock',
    description: 'The player searches in RWS; a stalker 400 px off hears it, flies dark into the shadow of a rock and lies still. '
        + 'When the line opens (the rock is taken away) it pops up in TWS at once and fires a VIM-220. The player\'s RWR holds no '
        + 'emission from it before that and never a lock; the stalker is back in EMCON as soon as the round is away.',
    async run(ctx) {
        const player = ctx.player;
        player.radar.enterRws();
        const boresight = player.getDirection();
        const at = (bearingDeg: number, px: number) => ({
            x: player.x + Math.cos(Phaser.Math.DegToRad(bearingDeg)) * px,
            y: player.y + Math.sin(Phaser.Math.DegToRad(bearingDeg)) * px,
        });
        const rock = ctx.scene.spawnAsteroid({ bearingDeg: boresight - 20, rangePx: 320, radiusPx: 60 });
        const stalker = ctx.scene.spawnAiShip({
            ...at(boresight, 400), direction: boresight - 90, speed: 0.2, side: 'hostile',
        });
        stalker.radar.setLoadout(targetShipSettings.LOADOUT);
        stalker.radar.setMode('emcon');
        const brain = newBrain(ctx, stalker, { archetype: 'stalker', activity: 'active' });
        const rwr = player.radar.rwrReceiver;
        const loadStart = stalker.radar.getWeaponLoad('VIM-220');

        let heardBeforePop = false;
        let everLocked = false;
        let popAt: number | null = null;
        let shotAt: number | null = null;
        const watch = (): void => {
            const now = ctx.scene.time.now;
            if (stalker.radar.isTransmitting() && popAt === null) popAt = now;
            const heard = rwr.getRwrSignals();
            if (popAt === null && heard.length > 0) heardBeforePop = true;
            if (heard.some(c => c.isLocked && !c.missile)) everLocked = true;
            if (shotAt === null && stalker.radar.getWeaponLoad('VIM-220') < loadStart) shotAt = now;
        };
        const ambushed = await ctx.waitUntil(() => { watch(); return brain.getStateName() === 'AMBUSH'; }, FRAMES_PER_SWEEP * 5);
        ctx.check('the stalker entered the ambush on hearing the player', ambushed, brain.getStateName());
        const still = await ctx.waitUntil(() => { watch(); return stalker.getCurrentSpeed() === 0; }, FRAMES_PER_SWEEP * 40);
        ctx.check('it lies still on its ground, throttle off', still && brain.getStateName() === 'AMBUSH', brain.getStateName());
        ctx.check('the rock stands between it and the player', Math.abs(Phaser.Math.Angle.WrapDegrees(
            Phaser.Math.RadToDeg(Math.atan2(stalker.y - player.y, stalker.x - player.x)) - (boresight - 20))) < 15);
        await ctx.waitUntil(() => { watch(); return false; }, FRAMES_PER_SWEEP * 5);
        ctx.check('behind the rock it stays dark', popAt === null && stalker.radar.getMode() === 'emcon',
            `${stalker.radar.getMode()}, at ${Math.round(stalker.x - player.x)}, ${Math.round(stalker.y - player.y)}; rock ${Math.round(rock.x - player.x)}, ${Math.round(rock.y - player.y)}`);
        ctx.check('nothing of it was heard', !heardBeforePop);

        rock.setPosition(rock.x, rock.y - 4000);
        const openedAt = ctx.scene.time.now;
        const fired = await ctx.waitUntil(() => { watch(); return shotAt !== null; }, FRAMES_PER_SWEEP * 30);
        ctx.check('the line open, it looks within a few sweeps', popAt !== null && popAt - openedAt < 5000,
            popAt === null ? 'never' : `${Math.round(popAt - openedAt)} ms`);
        ctx.check('it fired a VIM-220', fired);
        const dark = await ctx.waitUntil(() => { watch(); return stalker.radar.getMode() === 'emcon'; }, FRAMES_PER_SWEEP);
        ctx.check('the radar went dark the moment the round was away', dark);
        ctx.check('the player never heard a lock on the way', !everLocked);
    },
};

// (k) Thermal discipline. A silent approach throttles back, so the plume - and
// the heat a passive sensor sees from astern - falls with it.
const coldApproach: GameTest = {
    name: 'Pilots: a cold approach presents under half the hot-hull signature to a heat sensor',
    description: 'A stalker listening in EMCON (one third throttle) and a grinder holding silent (stopped) against a hunter '
        + 'that flies full throttle: read from dead astern at 300 px, the stalker shows under half the hunter\'s '
        + 'heat and the grinder no more than the stalker.',
    async run(ctx) {
        ctx.player.radar.enterEmcon();
        let row = 0;
        const heat = async (archetype: Archetype): Promise<number> => {
            const ship = ctx.scene.spawnAiShip({ x: 1200, y: 600 + 400 * row++, direction: 0, speed: 0.1, side: 'hostile' });
            ship.radar.setMode('emcon');
            newBrain(ctx, ship, { archetype, activity: 'active' });
            const stop = emit(ctx, ship, { key: 'emitter', bearingDeg: 0, locked: false });
            await ctx.frames(FRAMES_PER_SWEEP);
            stop();
            // Dead astern at 300 px.
            return ship.irIntensityToward({ x: ship.x - 300, y: ship.y });
        };
        const hunter = await heat('hunter');
        const grinder = await heat('grinder');
        const stalker = await heat('stalker');
        ctx.check('the stalker presents under half the hunter signature', stalker < 0.5 * hunter,
            `stalker ${stalker.toFixed(2)}, hunter ${hunter.toFixed(2)}`);
        ctx.check('a grinder holding still is the dimmest of the three',
            grinder < stalker, `grinder ${grinder.toFixed(2)}`);
    },
};


// ── Wave 2: the chart, the opponent model, the silent hunter, the calls ─────

const deg = (rad: number): number => Phaser.Math.RadToDeg(rad);

// A solid rock at a world position (the scene places them relative to the player).
function rockAt(ctx: TestContext, x: number, y: number, radiusPx: number): void {
    ctx.scene.spawnAsteroid({
        bearingDeg: deg(Math.atan2(y - ctx.player.y, x - ctx.player.x)),
        rangePx: Math.hypot(x - ctx.player.x, y - ctx.player.y),
        radiusPx,
    });
}

function gasAt(ctx: TestContext, x: number, y: number, alongDeg: number, lengthPx: number, radius: number): void {
    ctx.scene.spawnGasCloud({
        bearingDeg: deg(Math.atan2(y - ctx.player.y, x - ctx.player.x)),
        rangePx: Math.hypot(x - ctx.player.x, y - ctx.player.y),
        alongDeg, lengthPx, radius, density: 1,
    });
}

// A scripted AI ship under way, brain on.
function flyer(
    ctx: TestContext, x: number, y: number, direction: number, archetype: Archetype, speed = 0.1,
): { ship: Target; brain: AiUnitController } {
    const ship = ctx.scene.spawnAiShip({ x, y, direction, speed, side: 'friendly' });
    const brain = newBrain(ctx, ship, { archetype, difficulty: 'veteran', activity: 'active' });
    return { ship, brain };
}

// (h) C.3, the other half: does the cloud do anything? A VIM-220 is shot at an
// emplacement that lays chaff against the seeker it hears, and at one with no
// brain (the control). Give each trial its own clear lane and one launch
// at the same range. The defending pilot still reacts to the actual seeker.
const chaffAgainstSeeker: GameTest = {
    name: 'Pilots: chaff laid against an incoming 220 seeker costs it lock time',
    description: 'Three VIM-220 shots at a pilot that answers the seeker with chaff and three at a bare hull, one pair at a '
        + 'time (same range, tail toward the shooter so the cloud falls in the seeker\'s line). The share of the seeker\'s '
        + 'live frames it holds the hull is lower against chaff. Whether the round then misses is the geometry\'s business: '
        + 'a hull that stands still is hit on the coasted estimate.',
    async run(ctx) {
        ctx.player.radar.enterEmcon();
        const trial = async (chaff: boolean, lane: number): Promise<{ held: number; live: number; clouds: number; hit: boolean }> => {
            const x = LANES_X[lane];
            const y = LANES_Y[lane];
            const shooter = propAt(ctx, x, y, 0);
            const victim = propAt(ctx, x + 400, y, 0);
            if (chaff) newBrain(ctx, victim, { archetype: 'gambler', difficulty: 'veteran', activity: 'inactive' });
            const clouds = victim.getRemainingDecoys();
            const radar = shooter.radar;
            radar.setLoadout({ 'VIM-177': { load: 0, active: false }, 'VIM-220': { load: 1, active: true } });
            radar.enterTws();
            radar.selectWeapon('VIM-220');
            radar.setTracks([{ id: 1, pos: { x: victim.x, y }, dist: 400, dir: 0, speed: 0,
                age: 5, lastUpdate: 0, confidence: 1, history: [] }]);
            ctx.check('VIM-220 fired', radar.shoot());
            radar.enterEmcon();
            const missile = ctx.scene.children.list.find((obj): obj is ActiveRadarMissile =>
                obj instanceof ActiveRadarMissile && obj.owner === shooter);
            const out = { held: 0, live: 0, clouds: 0, hit: false };
            for (let i = 0; missile?.active && i < FRAMES_PER_SWEEP * 50; i++) {
                await ctx.frames(1);
                if (!victim.active) { out.hit = true; break; }
                out.clouds = clouds - victim.getRemainingDecoys();
                const seeker = missile.missileRadar;
                if (!missile.active || !seeker.isActive()) continue;
                out.live++;
                // The seeker names a target only on a frame whose echo it heard;
                // a coasted frame keeps the id, so the miss counter is asked.
                const missed = (seeker as unknown as { missedLockFrames: number }).missedLockFrames;
                if (seeker.getLockedTargetId() === victim.id && missed === 0) out.held++;
            }
            victim.controller?.destroy();
            if (victim.active) victim.destroy();
            shooter.destroy();
            return out;
        };
        const chaffed: Awaited<ReturnType<typeof trial>>[] = [];
        const bare: Awaited<ReturnType<typeof trial>>[] = [];
        for (let i = 0; i < 3; i++) {
            chaffed.push(await trial(true, 2 * i));
            bare.push(await trial(false, 2 * i + 1));
        }
        const share = (xs: { held: number; live: number }[]): number =>
            xs.reduce((n, x) => n + x.held, 0) / Math.max(1, xs.reduce((n, x) => n + x.live, 0));
        const hits = (xs: { hit: boolean }[]): number => xs.filter(x => x.hit).length;
        ctx.check('seekers went live on both sides', [...chaffed, ...bare].every(x => x.live > 30),
            [...chaffed, ...bare].map(x => x.live).join('/'));
        ctx.check('the pilots laid chaff', chaffed.every(x => x.clouds > 0), chaffed.map(x => x.clouds).join('/'));
        ctx.check('the chaffed hull is held clearly less', share(chaffed) < share(bare) - 0.15,
            `${(share(chaffed) * 100).toFixed(0)}% against ${(share(bare) * 100).toFixed(0)}%; hits ${hits(chaffed)} vs ${hits(bare)} of 3`);
    },
};

// (i) C.4, with the numbers. A feint can starve the player's lock only by
// swinging the line of sight faster than the antenna servo follows (the lock
// must be at its gate: ANTENNA_SLEW_RATE_DEG_PER_SEC). The line-of-sight rate
// of a hull is its crossing speed over its range; the cruiser's 0.1 px/step is
// 6 px/s, so the rate would exceed the servo only inside ~17 px: inside the
// hull itself. So the gambler's feint cannot starve a lock, and the test says
// so by measurement instead of claiming it.
const feintCannotOutrunServo: GameTest = {
    name: 'Pilots: the feint swings the line of sight far slower than the lock servo follows (C.4, by the numbers)',
    description: 'A gambler and a hunter crank at a drone 330 px off while moving at cruise speed. The peak line-of-sight '
        + 'rate seen from the drone stays below the antenna servo rate for both, and the range inside which a cruiser '
        + 'could exceed it is smaller than its own hull.',
    async run(ctx) {
        ctx.player.radar.enterEmcon();
        const gambler = armedShooter(ctx, 0, { archetype: 'gambler', weapon: 'VIM-177', speed: 0.1 });
        const hunter = armedShooter(ctx, 1, { archetype: 'hunter', weapon: 'VIM-177', speed: 0.1 });
        const peak: number[] = [0, 0];
        const last: (number | null)[] = [null, null];
        const cranks = [0, 0];
        await ctx.waitUntil(() => {
            [gambler, hunter].forEach((log, i) => {
                if (!log.victim.active || !log.victim.body) return;
                const los = deg(Math.atan2(log.shooter.y - log.victim.y, log.shooter.x - log.victim.x));
                if (last[i] !== null && log.controller.getStateName() === 'CRANK') {
                    cranks[i]++;
                    peak[i] = Math.max(peak[i], Math.abs(Phaser.Math.Angle.WrapDegrees(los - (last[i] as number))) * 60);
                }
                last[i] = los;
            });
            return cranks[0] > 180 && cranks[1] > 180;
        }, FRAMES_PER_SWEEP * 50);
        const speedPxPerSec = gambler.shooter.getSpeed() * 60;
        const rExceed = speedPxPerSec / Phaser.Math.DegToRad(ANTENNA_SLEW_RATE_DEG_PER_SEC);
        ctx.check('both pilots cranked long enough to measure', cranks[0] > 180 && cranks[1] > 180, `${cranks.join('/')}`);
        ctx.check('the line of sight never swings as fast as the servo follows (gambler, hunter)',
            peak[0] < ANTENNA_SLEW_RATE_DEG_PER_SEC && peak[1] < ANTENNA_SLEW_RATE_DEG_PER_SEC,
            `${peak[0].toFixed(2)} / ${peak[1].toFixed(2)} deg/s against ${ANTENNA_SLEW_RATE_DEG_PER_SEC}`);
        ctx.check('a cruiser could outrun the servo only inside its own hull',
            rExceed < gambler.shooter.getCircle().radius, `${rExceed.toFixed(1)} px against hull ${gambler.shooter.getCircle().radius.toFixed(0)} px`);
    },
};

// (j) A.3, lead pursuit: against a moving contact a VIM-177 shooter aims ahead
// of the line of sight, toward where the track is going; against a static one
// it points straight at it (approachByWeapon).
const leadsAMovingTarget: GameTest = {
    name: 'Pilots: a VIM-177 shooter leads a crossing contact',
    description: 'A drone crosses at cruise speed 600 px ahead of a VIM-177 shooter: the nose settles several degrees '
        + 'off the line of sight, on the side the drone is going. (A static drone, the control, is in the approach-by-weapon test.)',
    async run(ctx) {
        ctx.player.radar.enterEmcon();
        const moving = armedShooter(ctx, 0, { archetype: 'hunter', weapon: 'VIM-177', rangePx: OUT_OF_REACH_PX });
        // Cruise speed southward, held every frame (the hull has no brain to fly it).
        const crossing = (): void => { if (moving.victim.active) moving.victim.setVelocity(0, 0.1); };
        ctx.scene.events.on(Phaser.Scenes.Events.UPDATE, crossing);
        // The tracker claims no course until the motion shows through the glint (a
        // hull at cruise moves 6 px a sweep); then the nose settles on the lead.
        for (let i = 0; i < 12; i++) {
            await fight(ctx, [moving], FRAMES_PER_SWEEP * 4, false);
            if (moving.investigateOffsets.length > 60 && mean(moving.investigateOffsets.slice(-60)) > 4) break;
        }
        ctx.scene.events.off(Phaser.Scenes.Events.UPDATE, crossing);
        const settled = (log: DuelLog) => log.investigateOffsets.slice(-60);
        ctx.check('it investigated', settled(moving).length > 20, `${settled(moving).length}`);
        ctx.check('the nose is led toward the drone\'s course (southward = positive)',
            mean(settled(moving)) > 4 && mean(settled(moving)) < 18, `mean ${mean(settled(moving)).toFixed(1)} deg`);
    },
};

// (k) B.1: locked among rocks, the pilot turns into a rock's shadow and goes
// dark; with no rocks the same pilot runs the old cold/beam evade.
const hidesBehindARock: GameTest = {
    name: 'Pilots: a locked pilot turns into a rock shadow and goes dark; with no rocks it runs the old evade',
    description: 'A grinder is held under a (injected) lock from the east. Without scenery it ends up lit and in the open. '
        + 'With a rock off its flank it ends up in the rock\'s shadow, transmitter off.',
    async run(ctx) {
        ctx.player.radar.enterEmcon();
        const scout = new CoverScout(ctx.scene);
        const trial = async (x: number, y: number): Promise<{ shadowed: boolean; mode: string; ship: Target }> => {
            // Cruise speed (0.1 px/step, 19 px turn radius), heading north along the rock's flank.
            const { ship } = flyer(ctx, x, y, -90, 'grinder');
            const stop = emit(ctx, ship, { key: 'shooter', bearingDeg: 0, locked: true });
            await ctx.frames(900);
            stop();
            return { shadowed: scout.inShadow({ x: ship.x, y: ship.y }, { bearingDeg: 0 }), mode: ship.radar.getMode(), ship };
        };
        const open = await trial(1400, 1700);
        ctx.check('with no scenery there is nothing to hide behind', !open.shadowed, `mode ${open.mode}`);
        rockAt(ctx, 1500, 1100, 40);
        const planAt = scout.shadowHeading({ x: 1400, y: 1210, headingDeg: -90, speed: 0.1, turnRateDeg: targetShipSettings.TURN_RATE_CRUISER }, { bearingDeg: 0 });
        const hidden = await trial(1400, 1210);
        ctx.check('with a rock to hide behind it ends in the shadow', hidden.shadowed, `at ${hidden.ship.x | 0},${hidden.ship.y | 0}; plan ${planAt ? planAt.kind + ' ' + planAt.headingDeg.toFixed(0) + 'deg in ' + planAt.arrivalFrames + ' frames' : 'none'}`);
        ctx.check('and the transmitter is off while it holds there', hidden.mode === 'emcon', hidden.mode);
    },
};

// (l) B.2: the gas band as cover, and the follow-up shot out of its far side.
const hidesInTheGas: GameTest = {
    name: 'Pilots: a locked pilot goes into a gas band toward the shooter and sits dark inside it',
    description: 'A band between a grinder and the east: under a lock from there it ends inside the band, transmitter off, '
        + 'and a re-emerge point on the far side is remembered for the follow-up shot.',
    async run(ctx) {
        ctx.player.radar.enterEmcon();
        gasAt(ctx, 1750, 1100, 90, 400, 90);
        const scout = new CoverScout(ctx.scene);
        const { ship, brain } = flyer(ctx, 1550, 1100, 0, 'grinder');
        const stop = emit(ctx, ship, { key: 'shooter', bearingDeg: 0, locked: true });
        await ctx.frames(540);
        stop();
        const plan = scout.gasRoute({ x: ship.x, y: ship.y, headingDeg: ship.angle, speed: ship.getSpeed(), turnRateDeg: 1 }, { bearingDeg: 0 });
        ctx.check('it ends in cover in the band', plan?.inCover === true, `at ${ship.x | 0},${ship.y | 0}, ${plan ? 'plan ' + plan.kind : 'no plan'}`);
        ctx.check('transmitter off inside it', ship.radar.getMode() === 'emcon', ship.radar.getMode());
        ctx.check('still alive and EVADE-ing the lock', ship.active && brain.getStateName() === 'EVADE', brain.getStateName());
    },
};

// (m) B.3: searched (not locked) in clutter, a defensive pilot beams; in clear
// air it flies on (the notch buys nothing there).
const beamsInClutter: GameTest = {
    name: 'Pilots: searched in clutter a defensive pilot beams the search radar; in clear air it does not',
    description: 'A grinder patrolling east hears a search radar dead ahead. Beside a rock it turns across the bearing '
        + '(a beam); with no rock it holds its patrol heading. A hunter in the same clutter does not beam.',
    async run(ctx) {
        ctx.player.radar.enterEmcon();
        const across = (ship: Target): number => Math.abs(Math.abs(Phaser.Math.Angle.WrapDegrees(ship.angle)) - 90);
        const trial = async (x: number, y: number, archetype: Archetype): Promise<number> => {
            const { ship } = flyer(ctx, x, y, 0, archetype);
            const stop = emit(ctx, ship, { key: 'search', bearingDeg: 0, locked: false });
            await ctx.frames(300);
            stop();
            return across(ship);
        };
        const clear = await trial(1500, 1900, 'grinder');
        rockAt(ctx, 1000, 940, 40);
        const clutter = await trial(1000, 820, 'grinder');
        const hunter = await trial(1090, 820, 'hunter');
        ctx.check('in clear air the pilot is not beamed across the threat', clear > 45, `${clear.toFixed(0)} deg off the beam`);
        ctx.check('in clutter the grinder flies the beam', clutter < 30, `${clutter.toFixed(0)} deg off the beam`);
        ctx.check('the hunter does not (defensive archetypes only)', hunter > 45, `${hunter.toFixed(0)} deg off the beam`);
    },
};

const defensiveWarnings: GameTest = {
    name: 'Pilots: fresh missile locks drive the late break',
    description: 'Search and ordinary locks do not start a weave. A new locked seeker gets a new clock.',
    async run(ctx) {
        const receiver = new RwrReceiver();
        const plan = new MissileDefense();
        const observe = (now: number) => plan.observe(receiver.getRwrSignals(), now);
        receiver.receive('ship', 90, true, 0);
        receiver.receive('missile-a', 0, false, 0, false, 'vim220-seeker');
        ctx.check('no break from a searching seeker or platform lock', observe(0) === null);
        receiver.receive('ship', 90, true, 100, false, 'vim177-illuminator');
        ctx.check('illumination is a missile cue', observe(100)?.missile === '7');
        receiver.receive('missile-a', 0, true, 200, false, 'vim220-seeker');
        ctx.check('active seeker takes priority', observe(200)?.key === 'missile-a');
        ctx.check('rookie keeps ordinary evade', plan.heading(200, 180, 1, 'rookie') === null);
        const first = plan.heading(200, 180, 1, 'regular')!;
        for (let now = 400; now <= 5200; now += 200) {
            receiver.receive('missile-a', 0, true, now, false, 'vim220-seeker');
            observe(now);
        }
        ctx.check('regular holds first leg before the break', plan.heading(5200, first, 1, 'regular') === first);
        receiver.receive('missile-a', 0, false, 5300, false, 'vim220-seeker');
        ctx.check('no steering on a brief search sweep', observe(5300) === null
            && plan.heading(5300, first, 1, 'regular') === null);
        receiver.receive('missile-a', 0, true, 5400, false, 'vim220-seeker');
        observe(5400);
        receiver.receive('missile-b', 90, true, 5600, false, 'vim220-seeker');
        receiver.receive('missile-a', 0, true, 5600, false, 'vim220-seeker');
        ctx.check('salvo keeps current threat', observe(5600)?.key === 'missile-a');
        const late = plan.heading(5600, first, 1, 'regular')!;
        ctx.check('late turn reverses across the tail', first > 180 && late < 120);
        ctx.check('break stays committed across centre', plan.heading(5610, 170, 1, 'regular') === late);
        receiver.receive('missile-b', 90, true, 6200, false, 'vim220-seeker');
        ctx.check('fresh seeker replaces stale lock with its own clock', observe(6200)?.key === 'missile-b'
            && Math.abs(plan.heading(6200, 270, 1, 'regular')! - 270) < 30);
        ctx.check('retained RWR symbol cannot sustain the break', observe(6700) === null
            && plan.heading(6700, 270, 1, 'regular') === null);
    },
};

const lateSeekerBreak: GameTest = {
    name: 'Pilots: a regular breaks late across a locked seeker bearing',
    description: 'Both threats paint the ship. The missile bearing wins, then its clock triggers one hard reversal.',
    async run(ctx) {
        ctx.player.radar.enterEmcon();
        const ship = ctx.scene.spawnAiShip({ x: 1200, y: 1200, direction: 180, speed: 0.1, side: 'friendly' });
        const pilot = newBrain(ctx, ship, { archetype: 'grinder', difficulty: 'regular', activity: 'active' });
        const platform = emit(ctx, ship, { key: 'platform', bearingDeg: 90, locked: true });
        const lock = emit(ctx, ship, { key: 'missile-a', bearingDeg: 0, locked: true, signature: 'vim220-seeker' });
        const offset = () => Phaser.Math.Angle.WrapDegrees(ship.angle - 180);
        await ctx.frames(270);
        const early = offset();
        ctx.check('evades the missile on an outbound diagonal', pilot.getStateName() === 'EVADE'
            && Math.abs(Math.abs(early) - 25) < 1, 'offset ' + early);
        await ctx.frames(300);
        const late = offset();
        ctx.check('crosses to the opposite side', early * late < 0 && Math.abs(late) > 40, 'offset ' + late);
        lock();
        platform();
        await ctx.frames(180);
        ctx.check('leaves evade after the warnings expire', pilot.getStateName() !== 'EVADE');
    },
};

const defensiveWeave: GameTest = {
    name: 'Pilots: a veteran reverses and forces extra steering under illumination',
    description: 'Replay the veteran and rookie flight paths through the same VIM-177 guidance with continuous support.',
    async run(ctx) {
        ctx.player.radar.enterEmcon();
        const pilots = (['rookie', 'veteran'] as const).map((difficulty, i) => {
            const ship = ctx.scene.spawnAiShip({ x: 1100, y: 800 + i * 700, direction: 180, speed: 0.1, side: 'friendly' });
            const brain = newBrain(ctx, ship, { archetype: 'grinder', difficulty, activity: 'active' });
            brain.setRoute([{ x: 400, y: ship.y }]);
            const stop = emit(ctx, ship, { key: 'launcher', bearingDeg: 0, locked: true, signature: 'vim177-illuminator' });
            return { ship, brain, stop, path: [] as number[] };
        });
        // The first lock starts the reaction timer. During that delay the
        // pilots can still turn to investigate the emitter.
        await ctx.waitUntil(() => pilots.every(p => p.brain.getStateName() === 'EVADE'), 120);
        await ctx.frames(120);
        const record = () => {
            for (const p of pilots) p.path.push(Phaser.Math.Angle.WrapDegrees(p.ship.angle - 180));
        };
        ctx.scene.events.on(Phaser.Scenes.Events.UPDATE, record);
        await ctx.frames(600);
        ctx.scene.events.off(Phaser.Scenes.Events.UPDATE, record);
        for (const p of pilots) p.stop();
        const [rookie, veteran] = pilots.map(p => p.path);
        ctx.check('both heard the lock', pilots.every(p => p.brain.getStateName() === 'EVADE'));
        ctx.check('rookie runs straight away', rookie.every(a => Math.abs(a) < 1),
            'peak offset ' + Math.max(...rookie.map(Math.abs)));
        ctx.check('veteran crosses the outbound course repeatedly',
            Math.min(...veteran) < -20 && Math.max(...veteran) > 20
            && veteran.filter((a, i) => i > 0 && (a > 0) !== (veteran[i - 1] > 0)).length >= 3);
        ctx.check('reversals obey normal turn limits', veteran.every((a, i) =>
            i === 0 || Math.abs(a - veteran[i - 1]) <= targetShipSettings.TURN_RATE_CRUISER + 1e-6));

        // Isolate steering from decoys and radar noise. Replay each measured
        // heading from the same starting geometry, with a perfect track.
        const cost = (path: number[]) => {
            const m = ctx.scene.add.sarhMissile({ x: 900, y: 300, dirX: -1, dirY: 0 });
            const guidance = new MissileGuidance();
            m.targetId = 12;
            const pos = { x: 500, y: 300 };
            for (const offset of path) {
                const dir = 180 + offset;
                pos.x += 0.1 * Math.cos(Phaser.Math.DegToRad(dir));
                pos.y += 0.1 * Math.sin(Phaser.Math.DegToRad(dir));
                guidance.update([m], SIM_STEP_MS, {
                    sttTrack: { id: 12, pos, dist: 400, dir, speed: 0.1,
                        age: 5, lastUpdate: 0, confidence: 1, history: [] },
                    tracks: [], remoteTracks: [], targets: [], irSources: [], decoyCircles: [],
                    gasVolumes: [], terrain: [], datalink: null, now: ctx.scene.time.now,
                });
                m.setPosition(m.x + m.direction.x * m.missileSpeed, m.y + m.direction.y * m.missileSpeed);
            }
            const spent = m.motor.turnBurnSeconds;
            m.destroy();
            return spent;
        };
        const straight = cost(rookie), weave = cost(veteran);
        ctx.check('more steering fuel spent against reversals', weave > straight + 0.1,
            'straight ' + straight.toFixed(3) + ', weave ' + weave.toFixed(3));
    },
};

const shotDiscipline: GameTest = {
    name: 'Pilots: veterans reserve flight time against an immediate turn away',
    description: 'At 450 px the regular has a VIM-220 intercept. The veteran waits for a closer shot.',
    async run(ctx) {
        ctx.player.radar.enterEmcon();
        const trial = (lane: number, difficulty: Difficulty, rangePx: number) =>
            armedShooter(ctx, lane, { archetype: 'hunter', weapon: 'VIM-220', difficulty, rangePx });
        const regular = trial(0, 'regular', 450);
        const careful = trial(1, 'veteran', 450);
        const near = trial(2, 'veteran', 330);
        await fight(ctx, [regular, careful, near], FRAMES_PER_SWEEP * 16);
        ctx.check('regular takes the steady intercept', regular.shotAt !== null);
        ctx.check('veteran waits at long range', careful.shotAt === null && careful.engagedAt !== null);
        ctx.check('veteran fires inside the margin', near.shotAt !== null);
    },
};

// (n) A.2: what the fight has taught the pilot changes what it does.
const remembersTheOpponent: GameTest = {
    name: 'Pilots: a chaff-happy opponent makes a pilot commit later, a repeated break side is not repeated',
    description: 'Two identical 220 shooters 400 px from a target: the one whose model has seen the opponent lay chaff holds '
        + 'fire until it is nearer, the control fires. A pilot that broke the same way twice breaks the other way.',
    async run(ctx) {
        ctx.player.radar.enterEmcon();
        const trained = armedShooter(ctx, 0, { archetype: 'hunter', weapon: 'VIM-220', rangePx: 400 });
        const control = armedShooter(ctx, 1, { archetype: 'hunter', weapon: 'VIM-220', rangePx: 400 });
        const now = ctx.scene.time.now;
        trained.controller.getPlayerModel().observeChaffCloud(now);
        trained.controller.getPlayerModel().observeChaffCloud(now + 1);
        ctx.check('the model reads a smaller commit range', trained.controller.getPlayerModel().commitRangeFactor() < 1);
        await fight(ctx, [trained, control], FRAMES_PER_SWEEP * 20);
        ctx.check('the control fires from 400 px', control.shotAt !== null);
        ctx.check('the pilot that has seen chaff holds fire at 400 px', trained.shotAt === null,
            `shot at ${trained.shotAt}`);

        const drone = propAt(ctx, 1800, 1800, 0);
        const brain = newBrain(ctx, drone, { archetype: 'gambler', difficulty: 'veteran' });
        const model = brain.getPlayerModel();
        model.observeEvade(1, ctx.scene.time.now);
        model.observeEvade(1, ctx.scene.time.now + 10);

        const stop = emit(ctx, drone, { key: 'shooter', bearingDeg: 90, locked: true });
        await ctx.waitUntil(() => brain.getStateName() === 'EVADE', FRAMES_PER_SWEEP * 6);
        stop();
        const sideSeen = (brain as unknown as { evadeSide: number }).evadeSide;
        ctx.check('having broken right twice without a clean win it breaks left', sideSeen === -1, `side ${sideSeen}`);
    },
};

// (o) A.2, the shot origin and the silent shot, fed only by the RWR.
const modelListensToTheRwr: GameTest = {
    name: 'Pilots: the opponent model is fed by the RWR alone (seekers off a search track, jamming strobes)',
    description: 'A drone with a brain hears two seekers with no lock before them: its model trusts a TWS shot early. '
        + 'A drone that heard the lock first does not. A jamming strobe is counted.',
    async run(ctx) {
        const search = propAt(ctx, 900, 1800, 0);
        const lockFirst = propAt(ctx, 1500, 1800, 0);
        const a = newBrain(ctx, search, { archetype: 'grinder', difficulty: 'veteran' });
        const b = newBrain(ctx, lockFirst, { archetype: 'grinder', difficulty: 'veteran' });
        const seekerBurst = async (ship: Target, lockFirstToo: boolean): Promise<void> => {
            for (let i = 0; i < 2; i++) {
                let stopLock = (): void => {};
                if (lockFirstToo) { stopLock = emit(ctx, ship, { key: 'shooter', bearingDeg: 90, locked: true }); await ctx.frames(30); }
                const stop = emit(ctx, ship, { key: 'missile-x' + i, bearingDeg: 90, locked: false, signature: 'vim220-seeker' });
                await ctx.frames(20);
                stop();
                stopLock();
                await ctx.waitUntil(() => ship.radar.rwrReceiver.getRwrSignals().length === 0, FRAMES_PER_SWEEP * 8);
            }
        };
        await seekerBurst(search, false);
        await seekerBurst(lockFirst, true);
        ctx.check('seekers heard with no lock before them: a TWS shooter, trusted early', a.getPlayerModel().trustTwsShotEarly());
        ctx.check('seekers that followed a lock warning: not', !b.getPlayerModel().trustTwsShotEarly());

        // Chaff reaches the model through the pilot's own beam: two clouds laid
        // by the ship it searches, well apart, shorten its commit range.
        const watcher = armedShooter(ctx, 0, { archetype: 'hunter', weapon: 'VIM-177', rangePx: 330 });
        const layer = watcher.victim;
        watcher.shooter.radar.setLoadout({ 'VIM-177': { load: 0, active: true }, 'VIM-220': { load: 0, active: false } });
        layer.deployDecoy();
        layer.setPosition(layer.x, layer.y + 130);
        layer.deployDecoy();
        const saw = await ctx.waitUntil(() => watcher.controller.getPlayerModel().commitRangeFactor() < 1, FRAMES_PER_SWEEP * 7);
        ctx.check('clouds the pilot\'s own beam lit are counted', saw,
            `${watcher.shooter.radar.getChaffSightings().length} sighted`);
    },
};

// (p) D.2: the silent hunter.
const silentHunter: GameTest = {
    name: 'Pilots: an interceptor with an IRST and a VIM-90 kills without ever radiating, and gas stops it',
    description: 'An interceptor faces a hot hull 280 px off. Its radar stays in IRST mode the whole time, the target\'s '
        + 'RWR never hears it, and a VIM-90 leaves. With a gas band across the line the head sees nothing and no round goes.',
    async run(ctx) {
        ctx.player.radar.enterEmcon();
        const trial = async (y: number, withGas: boolean) => {
            const x = 600;
            const rangePx = 280;     // inside the seeker's rated range (IR_SEEKER_RATED_RANGE_PX)
            const shooter = ctx.scene.add.target({ x, y, direction: 0, speed: 0, type: 'cruiser', hull: 'interceptor', side: 'friendly' });
            (ctx.scene as unknown as { targets: Target[] }).targets.push(shooter);
            shooter.radar.enterIrst();     // dark from the first frame, as a hunter is launched
            const victim = propAt(ctx, x + rangePx, y, 0);
            victim.setCurrentSpeed(0.1);
            if (withGas) gasAt(ctx, x + 140, y, 90, 260, 50);
            const heard = { rwr: false, what: '', modes: new Set<string>() };
            const settleAt = ctx.scene.time.now + 600;
            const full = shooter.radar.getWeaponLoad('VIM-90');
            await ctx.waitUntil(() => {
                if (ctx.scene.time.now > settleAt && victim.radar.rwrReceiver.getRwrSignals().length > 0) {
                    heard.rwr = true;
                    heard.what = JSON.stringify(victim.radar.rwrReceiver.getRwrSignals().map(c => [c.bearingDeg | 0, c.isLocked, c.isJammer, c.missile]));
                }
                if (ctx.scene.time.now > settleAt) heard.modes.add(shooter.radar.getMode());
                return shooter.radar.getWeaponLoad('VIM-90') < full;
            }, FRAMES_PER_SWEEP * 20);
            return { fired: shooter.radar.getWeaponLoad('VIM-90') < full, heard, controller: shooter.controller };
        };
        const open = await trial(300, false);
        ctx.check('the interceptor fires a VIM-90', open.fired);
        ctx.check('the target\'s RWR heard nothing, at any frame', !open.heard.rwr);
        ctx.check('the radar was in IRST (or EMCON) the whole time, never radiating',
            [...open.heard.modes].every(m => m === 'irst' || m === 'emcon'), [...open.heard.modes].join(','));
        const gassed = await trial(1300, true);
        ctx.check('with gas across the line the head is blind and no round goes', !gassed.fired);
        ctx.check('and still it never radiated', !gassed.heard.rwr, gassed.heard.what);
    },
};

// (q) F.1 executed: the wing peels off when both members are locked.
const wingBreaksAway: GameTest = {
    name: 'Pilots: a flight whose members are both locked splits, the wing flying the break away from its lead',
    description: 'Two flights under (injected) locks from the east: in one only the lead is locked and the pair holds '
        + 'formation; in the other both are, and the wing peels off to its outboard side while the lead flies on. '
        + 'Both hulls survive.',
    async run(ctx) {
        ctx.player.radar.enterEmcon();
        // 0.25 px/step: a turn radius of ~50 px.
        const control = ctx.scene.spawnFlight({ x: 1200, y: 1900, direction: 0, speed: 0.25 });
        const flight = ctx.scene.spawnFlight({ x: 1200, y: 1100, direction: 0, speed: 0.25 });
        const stops = [
            emit(ctx, control.lead, { key: 'shooter', bearingDeg: 0, locked: true }),
            emit(ctx, flight.lead, { key: 'shooter', bearingDeg: 0, locked: true }),
            emit(ctx, flight.wing, { key: 'shooter2', bearingDeg: 0, locked: true }),
        ];
        const peak = { control: 0, split: 0 };
        let alive = true;
        let sawBreak = false;
        for (let i = 0; i < 1800; i++) {
            await ctx.frames(1);
            const all = [control.lead, control.wing, flight.lead, flight.wing];
            if (!all.every(ship => ship.active && ship.body)) { alive = false; break; }
            peak.control = Math.max(peak.control, Phaser.Math.Distance.Between(control.lead.x, control.lead.y, control.wing.x, control.wing.y));
            peak.split = Math.max(peak.split, Phaser.Math.Distance.Between(flight.lead.x, flight.lead.y, flight.wing.x, flight.wing.y));
            if (flight.ordersFor(flight.wing, ctx.scene.time.now).breakTo) sawBreak = true;
        }
        stops.forEach(stop => stop());
        ctx.check('all four hulls survive', alive);
        ctx.check('the wing was ordered to break', sawBreak);
        ctx.check('the wing opens clearly further from its lead than a wing holding formation',
            peak.split > peak.control + 100, `split ${peak.split.toFixed(0)} px, formation ${peak.control.toFixed(0)} px`);
    },
};

// (r) An RWR warning is a lead, not a passing scare. The player's search beam
// sweeps a drone whose nose points away — its own radar cannot see the player,
// only its RWR hears him. Then the player goes silent: the RWR contact ages
// out, but the drone keeps hunting down the bearing it heard instead of
// dropping back into its patrol.
const rwrBearingIsHunted: GameTest = {
    name: 'Pilots: a heard radar is hunted after the warning fades',
    description: 'A drone facing away from the player hears his search radar and hunts; after the player '
        + 'goes to EMCON and the RWR falls silent, it is still hunting that bearing.',
    async run(ctx) {
        const boresight = ctx.player.getDirection();
        const drone = ctx.scene.spawnDrone({
            bearingDeg: boresight,
            rangePx: 300,
            facingDeg: boresight,
            emitting: true,
        });
        // 'active' so the hunt is allowed; at speed 0 and turn rate 0 the
        // drone still cannot move or turn, so its radar never finds the player.
        // A hunter: a named archetype keeps the stalker's ambush out of it.
        const pilot = newBrain(ctx, drone, { archetype: 'hunter', activity: 'active', turnRate: 0 });

        const hunting = await ctx.waitUntil(() => pilot.getStateName() === 'HUNT', FRAMES_PER_SWEEP * 6);
        ctx.check('hearing the player, the drone hunts', hunting, `last state ${pilot.getStateName()}`);

        ctx.player.radar.enterEmcon();
        const silent = await ctx.waitUntil(() => drone.radar.rwrReceiver.getRwrSignals().length === 0, 400);
        const after = new Set<string>();
        for (let i = 0; i < 30; i++) {
            await ctx.frames(1);
            after.add(pilot.getStateName());
        }
        // The claim is "never back to PATROL", not "only HUNT": a thermal
        // false alarm painted twice is a confirmed track and may still pull it
        // into INVESTIGATE — that is the doctrine working. A single
        // paint no longer does (scriptedState).
        ctx.check('the RWR has gone silent', silent);
        ctx.check('it keeps after the bearing instead of patrolling', !after.has('PATROL'),
            `states after the warning faded: ${[...after].join(', ')}`);
        ctx.player.radar.enterRws();
    },
};

export const pilotTests: GameTest[] = [
    archetypeDraw,
    timingBands,
    difficultyDuel,
    commitDelays,
    jammerDiscretion,
    approachByWeapon,
    jamTheAttacker,
    jamTheAttackerControl,
    chaffEconomy,
    chaffCaps,
    gamblerFeint,
    standardPicture,
    stalkerAmbush,
    coldApproach,
    chaffAgainstSeeker,
    feintCannotOutrunServo,
    leadsAMovingTarget,
    hidesBehindARock,
    hidesInTheGas,
    beamsInClutter,
    defensiveWarnings, lateSeekerBreak, defensiveWeave, shotDiscipline, remembersTheOpponent,
    modelListensToTheRwr,
    silentHunter,
    wingBreaksAway,
    rwrBearingIsHunted,
];
