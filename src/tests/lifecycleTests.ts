import Phaser from 'phaser';
import { GameTest, TestContext } from './testHarness';
import { Target } from '../entities/ship';
import { SARHMissile } from '../entities/missiles';

// In-game tests for the missile's life after the rail: that a round whose
// motor runs out says so, and where; that a VIM-177 whose STT lock breaks says
// it is flying ballistic (once, and only when the lock - not the target - was
// lost); and that the round keeps the flight it always had, with the lifecycle
// events changing nothing about it.
// Every ship here is a drone; nobody manoeuvres but the missile.

// A 60-degree RWS cone stepped 1 degree per frame: one sweep leg per 60 frames.
const FRAMES_PER_SWEEP = 60;

// Burn time of a VIM-177 is 14 s at 0.6 px per step and 60 steps a second:
// a round that outlives its motor (age ticks past 14) has flown about
// 15 x 36 = 540 px. A tolerance, not a figure to the pixel: the age clock is
// the guidance's own once-a-second tick.
const SARH_BURNOUT_RANGE_PX = 540;
const SARH_BURNOUT_TOLERANCE_PX = 90;
const SARH_BURNOUT_FRAMES = 60 * 18;

type Point = { x: number; y: number };

type Shot = {
    drone: Target;
    missile: SARHMissile | null;
    launch: Point;
    lost: { weaponType: string; reason: string; pos: Point }[];
    ballistic: string[];
    stop: () => void;
};

// Hand the test a VIM-177 in flight on an STT lock of a cargo drone `rangePx`
// ahead, with the lifecycle events recorded.
async function fireVim177(ctx: TestContext, rangePx: number, offNoseDeg = 0): Promise<Shot | null> {
    const radar = ctx.player.radar;
    const boresight = ctx.player.getDirection();
    // Broadside, the loudest the hull gets: these tests are about the round, and
    // a lock that starves at long range would end it for them.
    const drone = ctx.scene.spawnDrone({
        bearingDeg: boresight + offNoseDeg, rangePx, hull: 'cargo', facingDeg: boresight + offNoseDeg + 90,
    });
    ctx.scene.muteFalseAlarms();
    // A first lock may be a dud: try until one holds.
    let locked = false;
    for (let tries = 0; tries < 6 && !locked; tries++) {
        await ctx.waitUntil(() => radar.getTracks().length > 0, FRAMES_PER_SWEEP * 6);
        radar.enterStt();
        await ctx.waitUntil(() => radar.getSttTrack() !== null, 60);
        await ctx.frames(30);
        locked = radar.getSttTrack() !== null;
    }
    ctx.check('the radar holds an STT lock', locked);
    if (!locked) return null;

    const shot: Shot = {
        drone, missile: null, launch: { x: ctx.player.x, y: ctx.player.y }, lost: [], ballistic: [], stop: () => undefined,
    };
    const onLost = (weaponType: unknown, reason: unknown, pos: unknown) =>
        shot.lost.push({ weaponType: weaponType as string, reason: reason as string, pos: pos as Point });
    const onBallistic = (weaponType: unknown) => shot.ballistic.push(weaponType as string);
    const onSpawn = (m: unknown) => { if (m instanceof SARHMissile) shot.missile = m; };
    radar.eventEmitter.on('missile-lost', onLost);
    radar.eventEmitter.on('sarh-ballistic', onBallistic);
    ctx.scene.events.on('missile-spawned', onSpawn);
    shot.stop = () => {
        radar.eventEmitter.off('missile-lost', onLost);
        radar.eventEmitter.off('sarh-ballistic', onBallistic);
        ctx.scene.events.off('missile-spawned', onSpawn);
    };

    radar.selectWeapon('VIM-177');
    ctx.scene.input.keyboard?.emit('keydown-SPACE');
    ctx.check('a VIM-177 leaves the rail', shot.missile !== null, `load ${radar.getWeaponLoad('VIM-177')}`);
    return shot.missile ? shot : (shot.stop(), null);
}

// The burnout bursts still on screen, asked of the fire control that owns them
// (the HUD's own notices share their depth).
function liveBursts(ctx: TestContext): number {
    return (ctx.player.radar as unknown as { fireControl: { bursts: Set<unknown> } }).fireControl.bursts.size;
}

const BURST_GONE_MAX_FRAMES = 3000;

// (a) Lock held to the end at a range the motor cannot cover: the round runs
// out of motor short of the hull, says so at the point it died, and - the lock
// never broke - says nothing about ballistic flight.
const burnoutIsAnnouncedWhereItDied: GameTest = {
    name: 'Missile life: a VIM-177 that runs out of motor reports burnout at the point it died',
    description: 'STT lock on a cargo drone 640 px out, beyond the 540 px the round can fly. One missile-lost '
        + 'event (VIM-177, burnout) carries the round\'s last position, about 540 px from the rail, a '
        + 'small burst is drawn there and gone again, and no ballistic call is made because the lock held.',
    async run(ctx) {
        const baseline = liveBursts(ctx);
        const shot = await fireVim177(ctx, 640);
        if (!shot) return;
        let last: Point = { x: shot.missile!.x, y: shot.missile!.y };
        const done = await ctx.waitUntil(() => {
            const m = shot.missile!;
            if (m.active) last = { x: m.x, y: m.y };
            return shot.lost.length > 0;
        }, SARH_BURNOUT_FRAMES);
        ctx.check('burnout is reported', done);
        const event = shot.lost[0];
        ctx.check('the event names the weapon and the reason',
            event?.weaponType === 'VIM-177' && event?.reason === 'burnout',
            `${event?.weaponType} ${event?.reason}`);
        const fromRail = event ? Phaser.Math.Distance.Between(shot.launch.x, shot.launch.y, event.pos.x, event.pos.y) : 0;
        ctx.check('it died about a motor-burn from the rail',
            Math.abs(fromRail - SARH_BURNOUT_RANGE_PX) <= SARH_BURNOUT_TOLERANCE_PX, `${fromRail.toFixed(0)} px`);
        const offLast = event ? Phaser.Math.Distance.Between(last.x, last.y, event.pos.x, event.pos.y) : Infinity;
        ctx.check('the point is where the missile was last seen', offLast <= 10, `${offLast.toFixed(1)} px`);
        ctx.check('the round is gone', !shot.missile!.active);
        ctx.check('the drone it never reached is untouched', shot.drone.active);
        ctx.check('a held lock is not a ballistic call', shot.ballistic.length === 0, `${shot.ballistic.length} calls`);
        ctx.check('a burst marks the spot', liveBursts(ctx) > baseline, `${liveBursts(ctx) - baseline} new objects`);
        // A tween clears it, and tweens run on wall-clock time: when frames are
        // fed by hand faster than real time, 90 of them are not long enough.
        await ctx.waitUntil(() => liveBursts(ctx) === baseline, BURST_GONE_MAX_FRAMES);
        ctx.check('and is destroyed again', liveBursts(ctx) === baseline, `${liveBursts(ctx) - baseline} left`);
        shot.stop();
    },
};

// (b) The tension moment: lock broken with a VIM-177 in the air. One call, at
// the moment of loss; the round holds its heading from then on, and still
// expires at burnout like any other.
const lockLostMakesItBallistic: GameTest = {
    name: 'Missile life: a broken STT lock with a VIM-177 in the air is announced once and the round flies straight',
    description: 'Fire at a drone 420 px out and 15 degrees off the nose, then drop out of STT. Exactly one sarh-ballistic event, on the '
        + 'frame the lock goes; the missile holds the heading it had then; the round still ends at burnout.',
    async run(ctx) {
        // 15 degrees off the nose: the round, once ballistic, flies past it
        // rather than into it, so only the motor ends its flight.
        const shot = await fireVim177(ctx, 420, 15);
        if (!shot) return;
        await ctx.frames(30);
        ctx.check('while the lock holds there is no ballistic call', shot.ballistic.length === 0);

        ctx.player.radar.enterRws();
        await ctx.frames(2);
        ctx.check('losing the lock is announced', shot.ballistic.length === 1 && shot.ballistic[0] === 'VIM-177',
            `${shot.ballistic.length} calls`);
        const missile = shot.missile!;
        const heading = { x: missile.direction.x, y: missile.direction.y };
        await ctx.frames(150);
        ctx.check('it is announced once, not every frame', shot.ballistic.length === 1, `${shot.ballistic.length} calls`);
        ctx.check('the round is still flying', missile.active);
        const held = Math.hypot(missile.direction.x - heading.x, missile.direction.y - heading.y);
        ctx.check('and holds the heading it had when the lock went', held < 1e-6, `drift ${held.toExponential(1)}`);

        const done = await ctx.waitUntil(() => shot.lost.length > 0, SARH_BURNOUT_FRAMES);
        ctx.check('a ballistic round still ends at burnout', done && shot.lost[0]?.reason === 'burnout');
        ctx.check('burnout adds no second ballistic call', shot.ballistic.length === 1);
        shot.stop();
    },
};

// (c) The target dying is not the lock breaking: the track ends because there
// is nothing left to track, and that is a kill, not a tension moment.
const aKillIsNotALostLock: GameTest = {
    name: 'Missile life: a VIM-177 that kills its target does not call ballistic',
    description: 'Fire at a drone 200 px out and let the round hit it. The track vanishes with the hull; '
        + 'no sarh-ballistic and no missile-lost follow.',
    async run(ctx) {
        const shot = await fireVim177(ctx, 200);
        if (!shot) return;
        const hit = await ctx.waitUntil(() => !shot.drone.active, 60 * 12);
        ctx.check('the drone is hit', hit);
        await ctx.frames(120);
        ctx.check('a kill is not a ballistic call', shot.ballistic.length === 0, `${shot.ballistic.length} calls`);
        ctx.check('and not a burnout', shot.lost.length === 0, `${shot.lost.length} events`);
        shot.stop();
    },
};

export const lifecycleTests: GameTest[] = [
    burnoutIsAnnouncedWhereItDied,
    lockLostMakesItBallistic,
    aKillIsNotALostLock,
];
