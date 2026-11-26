import Phaser from 'phaser';
import { GameTest, TestContext } from './testHarness';
import { CoverScout, CoverSelf } from '../controller/coverScout';
import { PlayerModel } from '../controller/playerModel';
import { gasTransmission } from '../radar/data/signalPath';
import { Asteroid } from '../entities/asteroid';

// Tests for the pilot's chart (CoverScout) and the opponent model (PlayerModel).
// The scout is pure geometry against the scene's rocks and gas, so these place
// scenery beside the player's ship, ask questions from where it sits, and check
// the answers against the same occlusion and Beer-Lambert tests the radars use.
// Nobody flies: no controller is involved. The player model is a plain object,
// exercised without the scene.

const HEADING_TOLERANCE_DEG = 16;

function selfAt(ctx: TestContext, headingDeg: number): CoverSelf {
    // Hull speed and turn rate as a cruiser has them (px and deg per frame).
    return { x: ctx.player.x, y: ctx.player.y, headingDeg, speed: 0.1, turnRateDeg: 0.3 };
}

// A rock placed at an offset from the player (the scene helper takes bearing/range).
function rockAt(ctx: TestContext, dx: number, dy: number, radiusPx: number): Asteroid {
    return ctx.scene.spawnAsteroid({
        bearingDeg: Phaser.Math.RadToDeg(Math.atan2(dy, dx)),
        rangePx: Math.hypot(dx, dy),
        radiusPx,
    });
}

const bearingBetween = (a: { x: number; y: number }, b: { x: number; y: number }): number =>
    Phaser.Math.RadToDeg(Math.atan2(b.y - a.y, b.x - a.x));

const angleOff = (a: number, b: number): number => Math.abs(Phaser.Math.Angle.WrapDegrees(a - b));

const emptyChartChangesNothing: GameTest = {
    name: 'Cover: with no scenery on the chart every query declines and avoidance is the identity',
    description: 'A scout over an empty scene (and over a source with no chart at all) offers no shadow, no gas, '
        + 'no notch, and hands the desired heading back unchanged: the old behaviour falls out.',
    async run(ctx) {
        const scout = new CoverScout(ctx.scene);
        const bare = new CoverScout({});
        const me = selfAt(ctx, 0);
        for (const [name, s] of [['scene', scout], ['bare', bare]] as const) {
            ctx.check(`${name}: no cover on the chart`, !s.hasCover());
            ctx.check(`${name}: no shadow heading`, s.shadowHeading(me, { bearingDeg: 90 }) === null);
            ctx.check(`${name}: no gas route`, s.gasRoute(me, { bearingDeg: 90 }) === null);
            ctx.check(`${name}: no notch heading`, s.notchHeading(me, { bearingDeg: 90 }) === null);
            ctx.check(`${name}: avoidance returns the desired heading`, s.clearHeading(me, 37) === 37);
        }
    },
};

const shadowIsBehindARock: GameTest = {
    name: 'Cover: the shadow heading leads to a point where a rock is between the pilot and the threat',
    description: 'A rock off to one side, a threat bearing to the east. The plan names a waypoint that is '
        + 'occluded from the threat (the radars\' own test), on a heading that flies to it, with the way clear.',
    async run(ctx) {
        const scout = new CoverScout(ctx.scene);
        const me = selfAt(ctx, 0);
        const threat = { bearingDeg: 0 };
        ctx.check('in the open to begin with', !scout.inShadow(me, threat));

        rockAt(ctx, 200, -110, 40);
        const plan = scout.shadowHeading(me, threat);
        ctx.check('a plan was found', plan !== null);
        if (!plan) return;
        ctx.check('it is a shadow plan', plan.kind === 'shadow' && !plan.inCover);
        ctx.check('the waypoint is in the rock\'s shadow', scout.inShadow(plan.waypoint, threat));
        ctx.check('the heading flies to the waypoint',
            angleOff(plan.headingDeg, bearingBetween(me, plan.waypoint)) < HEADING_TOLERANCE_DEG,
            `${plan.headingDeg.toFixed(0)} vs ${bearingBetween(me, plan.waypoint).toFixed(0)}`);
        ctx.check('avoidance leaves that heading alone', scout.clearHeading(me, plan.headingDeg) === plan.headingDeg);

        // Standing in the waypoint, the pilot is told to hold.
        const there: CoverSelf = { ...me, x: plan.waypoint.x, y: plan.waypoint.y };
        const held = scout.shadowHeading(there, threat);
        ctx.check('inside the shadow the plan is to hold', held?.inCover === true);
    },
};

const avoidanceTurnsOffARock: GameTest = {
    name: 'Cover: terrain avoidance turns a heading that would ram a rock, and leaves a clear one alone',
    description: 'A rock dead ahead. The desired heading into it is bent to one that runs clear; a heading across '
        + 'open space is returned as it was.',
    async run(ctx) {
        const scout = new CoverScout(ctx.scene);
        const me = selfAt(ctx, 0);
        rockAt(ctx, 160, 0, 50);
        const bent = scout.clearHeading(me, 0);
        ctx.check('the head-on heading is changed', angleOff(bent, 0) >= 15, `${bent.toFixed(0)}`);
        ctx.check('the new heading is itself clear', scout.clearHeading(me, bent) === bent);
        ctx.check('a heading away from the rock is untouched', scout.clearHeading(me, 180) === 180);
    },
};

const gasRouteIsPriced: GameTest = {
    name: 'Cover: the gas route lands in the band, priced by the same Beer-Lambert the radars use',
    description: 'A thick band east of the pilot, the threat to the west. The waypoint is in the gas, the one-way '
        + 'transmission from the threat to it is at or below the cover threshold, and the exit lies on the far side.',
    async run(ctx) {
        const scout = new CoverScout(ctx.scene);
        const me = selfAt(ctx, 0);
        const threat = { bearingDeg: 180 };
        ctx.scene.spawnGasCloud({ bearingDeg: 0, rangePx: 300, alongDeg: 90, lengthPx: 400, radius: 100, density: 1 });

        const threatAt = scout.threatPoint(me, threat);
        const here = gasTransmission(threatAt, me, ctx.scene.gasVolumes());
        ctx.check('in the clear to begin with', here > 0.9, `${here.toFixed(2)}`);

        const plan = scout.gasRoute(me, threat);
        ctx.check('a gas route was found', plan !== null);
        if (!plan || !plan.exit) { ctx.check('the route carries an exit', false); return; }
        ctx.check('it is a gas plan', plan.kind === 'gas');
        const tx = gasTransmission(threatAt, plan.waypoint, ctx.scene.gasVolumes());
        ctx.check('the waypoint is shielded from the threat', tx <= 0.5, `${tx.toFixed(2)} one way`);
        ctx.check('the exit is on the far side from the threat', plan.exit.x > plan.waypoint.x + 50,
            `${plan.exit.x.toFixed(0)} vs ${plan.waypoint.x.toFixed(0)}`);

        const inside: CoverSelf = { ...me, x: plan.waypoint.x, y: plan.waypoint.y };
        ctx.check('inside the band the plan is to hold', scout.gasRoute(inside, threat)?.inCover === true);
    },
};

const notchNeedsClutter: GameTest = {
    name: 'Cover: the beam heading is offered only inside clutter, with the threat on the wingline',
    description: 'In clear air the notch heading declines. With a rock beside the pilot it names a heading 90 '
        + 'degrees off the threat bearing; and the same pilot, clear of the clutter window, is declined again.',
    async run(ctx) {
        const scout = new CoverScout(ctx.scene);
        const me = selfAt(ctx, 0);
        const threat = { bearingDeg: 0 };
        ctx.check('clear air: no notch heading', scout.notchHeading(me, threat) === null);

        rockAt(ctx, -90, 0, 40);
        const plan = scout.notchHeading(me, threat);
        ctx.check('beside a rock: a notch heading', plan !== null);
        if (!plan) return;
        const offBeam = Math.min(angleOff(plan.headingDeg, 90), angleOff(plan.headingDeg, -90));
        ctx.check('the threat is on the wingline', offBeam < 2, `${plan.headingDeg.toFixed(0)}`);

        const far: CoverSelf = { ...me, x: me.x + 4000, y: me.y };
        ctx.check('far from any clutter: declined', scout.notchHeading(far, threat) === null);

        // Own chaff counts as clutter wherever the pilot has laid it.
        ctx.check('own chaff makes clutter',
            scout.notchHeading(far, threat, [{ x: far.x + 20, y: far.y }]) !== null);
    },
};

const modelLearnsHabits: GameTest = {
    name: 'PlayerModel: a player who repeats a tactic is countered, one who varies is not',
    description: 'Fed what an RWR hears: chaff clouds make the commit range shorter, shots from search tracks '
        + 'make a TWS shot trusted early, an unannounced arrival expects another, a repeated evade side is '
        + 'switched, an alternating one is left; the model forgets, and the same inputs give the same answers.',
    async run(ctx) {
        const fresh = new PlayerModel();
        ctx.check('a stranger: no opinion on commit range', fresh.commitRangeFactor() === 1);
        ctx.check('a stranger: no TWS trust', !fresh.trustTwsShotEarly());
        ctx.check('a stranger: no silent shot expected', !fresh.expectsSilentShot());
        ctx.check('a stranger: no evade side', fresh.preferredEvadeSide() === null);

        const chaffy = new PlayerModel();
        chaffy.observeChaffCloud(1000);
        chaffy.observeChaffCloud(9000);
        chaffy.observeJamming(10000);
        chaffy.observeJamming(12000);
        ctx.check('chaff and jamming: commit from closer', chaffy.commitRangeFactor() < 0.8, `${chaffy.commitRangeFactor()}`);
        ctx.check('the factor has a floor', chaffy.commitRangeFactor() >= 0.7);

        const twsShooter = new PlayerModel();
        twsShooter.observeShot('search', 1000);
        twsShooter.observeShot('search', 20000);
        ctx.check('two shots off search tracks: trust the next TWS shot', twsShooter.trustTwsShotEarly());
        const locker = new PlayerModel();
        locker.observeShot('lock', 1000);
        locker.observeShot('lock', 20000);
        locker.observeShot('search', 30000);
        ctx.check('a lock-first player is not trusted early', !locker.trustTwsShotEarly());

        const quiet = new PlayerModel();
        quiet.observeWeaponHeard('SARH', 1000);
        ctx.check('a heard SARH does not predict silence', !quiet.expectsSilentShot());
        quiet.observeWeaponHeard('none', 2000);
        ctx.check('an unannounced arrival does', quiet.expectsSilentShot());
        ctx.check('the last signature is remembered', quiet.lastWeaponHeard() === 'none');

        const repeats = new PlayerModel();
        repeats.observeEvade(1, 1000);
        repeats.closeEvade('hit', 5000);
        repeats.observeEvade(1, 20000);
        ctx.check('the same side twice, not clean: the other way', repeats.preferredEvadeSide() === -1);
        const varies = new PlayerModel();
        varies.observeEvade(1, 1000);
        varies.observeEvade(-1, 20000);
        ctx.check('alternating sides: no preference', varies.preferredEvadeSide() === null);
        const clean = new PlayerModel();
        clean.observeEvade(-1, 1000);
        clean.closeEvade('defeated', 5000);
        clean.observeEvade(-1, 20000);
        clean.closeEvade('defeated', 25000);
        ctx.check('a side that keeps working is kept', clean.preferredEvadeSide() === null);

        const old = new PlayerModel();
        old.observeChaffCloud(0);
        old.observeChaffCloud(1000);
        old.observeChaffCloud(1000000);
        ctx.check('old chaff is forgotten', old.commitRangeFactor() === 1);
        for (let i = 0; i < 1000; i++) old.observeShot('search', 1000000 + i);
        ctx.check('memory is bounded and still answers', old.trustTwsShotEarly());

        const a = new PlayerModel();
        const b = new PlayerModel();
        for (const m of [a, b]) {
            m.observeApproachAspect(10, 100);
            m.observeApproachAspect(-20, 200);
            m.observeApproachAspect(30, 300);
        }
        ctx.check('the approach aspect is the mean off the nose', a.typicalApproachAspectDeg() === 20);
        ctx.check('the same inputs give the same answers', a.typicalApproachAspectDeg() === b.typicalApproachAspectDeg());
        a.reset();
        ctx.check('a new encounter starts clean', a.typicalApproachAspectDeg() === null);
    },
};

export const coverTests: GameTest[] = [
    emptyChartChangesNothing,
    shadowIsBehindARock,
    avoidanceTurnsOffARock,
    gasRouteIsPriced,
    notchNeedsClutter,
    modelLearnsHabits,
];
